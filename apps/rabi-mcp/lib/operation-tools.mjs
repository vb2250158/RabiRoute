import { createApiTools, combineMcpTools } from './api-tools.mjs';
import { operationResult, OperationSdkError } from '../../rabi-agent/lib/operation-sdk.mjs';

import { OPERATION_TOOL_DEFINITIONS } from '../../rabi-agent/lib/operation-tool-definitions.mjs';

const threadDirectoryPath = '/api/agent/thread-directory';
const threadLookup = [
  {
    name: 'list_threads', operation: 'manager.agent.list_threads', path: threadDirectoryPath, readOnly: true,
    description: 'List Agent threads on computers connected to Rabi. Use first to find what Codex, DSH or another Agent is working on, including sessions last observed running (state=running). See sourceState for connectivity. Returns sourceId and threadId (id) for read_thread. 查其他 Agent 正在做什么、哪些任务在运行。',
    inputSchema: { type: 'object', additionalProperties: false, properties: {
      q: { type: 'string' }, provider: { type: 'string' }, deviceId: { type: 'string' },
      state: { enum: ['running', 'waiting', 'idle'] },
      limit: { type: 'integer', minimum: 1, maximum: 200 }, offset: { type: 'integer', minimum: 0, maximum: 999999 }
    } }
  }, {
    name: 'read_thread', operation: 'manager.agent.read_thread', path: threadDirectoryPath + '/read', readOnly: true,
    description: 'Read one exact Agent thread using sourceId and threadId from Rabi list_threads or search. Always returns available metadata and activity. Set historyLimit to also read recent messages from its original owner. 读取其他 Agent 的指定会话、运行状态和聊天记录。',
    inputSchema: { type: 'object', additionalProperties: false, required: ['sourceId', 'threadId'], properties: {
      sourceId: { type: 'string' }, threadId: { type: 'string' },
      historyLimit: { type: 'integer', minimum: 1, maximum: 200 }, historyCursor: { type: 'string' }
    } }
  }
];
const definitions = [...OPERATION_TOOL_DEFINITIONS, ...threadLookup];

function argumentError(name, field, properties, message) {
  return new OperationSdkError(message, undefined, { errorCode: 'TOOL_ARGUMENTS_INVALID', field,
    repair: `Read ${name} input schema. Accepted fields: ${Object.keys(properties ?? {}).join(', ')}.` });
}

/** Session budgets belong to the MCP host's launch configuration. */
export function readOperationSessionSettings(env = process.env) {
  const read = (name, fallback) => {
    if (env[name] === undefined) return fallback;
    const value = Number(env[name]);
    if (!env[name].trim() || !Number.isSafeInteger(value) || value < 1)
      throw new TypeError(`${name} must be a positive safe integer in the MCP launch environment.`);
    return value;
  };
  return { maxSessions: read('RABI_MCP_MAX_SESSIONS', 16), maxSessionBytes: read('RABI_MCP_MAX_SESSION_BYTES', 1024 * 1024) };
}

/** MCP owns tool presentation and live stream sessions, while the SDK owns discovery and invocation. */
export function createOperationTools({ client, ...policy }) {
  const sdk = client?.operations;
  if (!sdk) throw new TypeError('The shared operation SDK is required.');
  const nativeOptions = options => {
    const { path, body, ...rest } = options;
    let value = body;
    if (typeof body === 'string') { try { value = JSON.parse(body); } catch { return { ...rest, pathParams: path, bodyText: body }; } }
    return { ...rest, pathParams: path, ...(body === undefined ? {} : { body: value }) };
  };
  const sessions = createApiTools({ ...policy, progressive: true, client: {
    ...client, operations: sdk,
    invokeOperation: (id, options) => sdk.invokeOperation(id, nativeOptions(options)),
    openOperation: (id, options) => sdk.openOperation(id, nativeOptions(options))
  } });
  async function call(name, args = {}, context = {}) {
    const definition = definitions.find(item => item.name === name);
    if (!definition || !args || typeof args !== 'object' || Array.isArray(args)) throw argumentError(name, 'arguments', definition?.inputSchema.properties, 'Use a listed Rabi tool with an argument object.');
    const fields = definition.inputSchema.properties;
    const unknown = Object.keys(args).find(key => !Object.hasOwn(fields, key));
    if (unknown) throw argumentError(name, unknown, fields, `Unknown ${name} argument ${unknown}.`);
    const missing = (definition.inputSchema.required ?? []).find(key => args[key] === undefined);
    if (missing) throw argumentError(name, missing, fields, `${name} requires ${missing}.`);
    for (const [key, value] of Object.entries(args)) {
      const field = fields[key];
      if (field.type === 'string' && typeof value !== 'string' || field.type === 'object' && (!value || typeof value !== 'object' || Array.isArray(value))
        || field.type === 'integer' && (!Number.isInteger(value) || value < field.minimum || value > field.maximum)
        || field.enum && !field.enum.includes(value)) throw argumentError(name, key, fields, `Invalid ${name} argument ${key}.`);
    }

    if ('path' in definition) {
      const query = new URLSearchParams(Object.entries(args).map(([key, value]) => [key, String(value)]));
      if (context.onOperationEffect) context.onOperationEffect(false);
      const receipt = await client.request('GET', definition.path + (query.size ? '?' + query : ''), { signal: context.signal });
      const result = operationResult(receipt, definition.operation);
      return result.ok && result.data?.code === 0 ? { ...result, data: result.data.data } : result;
    }
    if (name === 'rabi_categories') return { ok: true, data: await sdk.categories({ signal: context.signal }) };
    if (name === 'rabi_list') return { ok: true, data: await sdk.list(args, { signal: context.signal }) };
    if (name === 'rabi_search') { const { query, ...filters } = args; return { ok: true, data: await sdk.search(query, filters, { signal: context.signal }) }; }
    if (name === 'rabi_describe') return { ok: true, data: await sdk.describe(args.operation, { view: args.view ?? 'input', signal: context.signal }) };
    if (name === 'rabi_session') return sessions.call('rabi_api_session', args, context);
    if (name !== 'rabi_call') throw new Error('Unknown Rabi operation tool.');
    const options = { ...(args.input ?? {}) };
    if (Object.hasOwn(options, 'body')) options.body = JSON.stringify(options.body);
    if (options.pathParams !== undefined) { options.path = options.pathParams; delete options.pathParams; }
    const headers = { ...(options.headers ?? {}) };
    const key = args.idempotencyKey ?? args.requestId;
    if (key !== undefined) {
      const previous = Object.keys(headers).find(name => name.toLowerCase() === 'idempotency-key');
      if (previous && headers[previous] !== key) throw new Error('Conflicting original request identities.');
      headers[previous ?? 'idempotency-key'] = key;
    }
    if (args.expectedRevision !== undefined) headers['if-match'] = args.expectedRevision;
    options.headers = headers;
    const receipt = await sessions.call('rabi_api_call', { operationId: args.operation, options }, context);
    return typeof receipt.statusCode === 'number' ? operationResult(receipt, args.operation, args.requestId ?? args.idempotencyKey) : receipt;
  }
  return Object.freeze({ list: () => definitions.map(({ name, description, readOnly, inputSchema }) =>
    ({ name, description, readOnly, inputSchema: structuredClone(inputSchema) })), call, close: () => sessions.close() });
}
export { combineMcpTools };
