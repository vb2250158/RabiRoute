import { isIPv4 } from 'node:net';

const path = '/api/model-services/codex-subscription-accounts';
const empty = { type: 'object', additionalProperties: false };
const text = { type: 'string', minLength: 1 };
const id = { type: 'string', pattern: '^[a-f0-9]{64}$' };
const identityHeader = {
  generation: 'x-rabiroute-expected-application-generation-id',
  manager: 'x-rabiroute-expected-manager-instance-id',
};
const account = {
  type: 'object', required: ['id', 'username', 'authorizationRequired'], additionalProperties: false,
  properties: { id, username: { type: ['string', 'null'] }, authorizationRequired: { type: 'boolean' } },
};
const data = {
  type: 'object', required: ['accounts', 'available', 'writable', 'identity'], additionalProperties: false,
  properties: {
    accounts: { type: 'array', items: account },
    available: { type: 'array', items: account },
    writable: { type: 'boolean' },
    identity: {
      type: 'object', required: ['applicationGenerationId', 'managerInstanceId'], additionalProperties: false,
      properties: { applicationGenerationId: text, managerInstanceId: text },
    },
  },
};
const statuses = {
  MODEL_SERVICE_NOTE_CHANGED: 409,
  MODEL_SERVICE_ACCESS_DENIED: 403,
  MODEL_SERVICE_MANAGER_CHANGED: 409,
  MODEL_SERVICE_SUBSCRIPTION_ACCOUNT_NOT_FOUND: 409,
  MODEL_SERVICE_SUBSCRIPTION_SIGNIN_REQUIRED: 409,
  MODEL_SERVICE_SUBSCRIPTION_MANAGEMENT_UNAVAILABLE: 503,
  MODEL_SERVICE_DSH_SUBSCRIPTION_SNAPSHOT_INVALID: 503,
};
const headers = { 'cache-control': 'no-store' };
const json = schema => ({ mediaType: 'application/json', schema });
const errorResponse = json({ type: 'object', properties: { code: { type: 'integer' }, message: text } });

const forwardingHeaders = [
  'x-rabilink-internal-hop', 'x-rabiroute-peer-proxy', 'x-rabiroute-relay-proxy',
  'x-rabilink-computer-webgui', 'x-rabilink-tunnel-local', 'x-rabilink-tunnel-device-id',
  'forwarded', 'x-forwarded-for', 'x-forwarded-host', 'x-forwarded-proto', 'x-real-ip',
];
const address = value => value?.replace(/^::ffff:/i, '');

// Manager admission alone also covers other computers. Require a direct connection to this PC.
function localNoteRequest({ socket, headers }) {
  if (forwardingHeaders.some(key => headers[key] !== undefined)) return false;
  const remote = address(socket?.remoteAddress);
  if (remote === '127.0.0.1' || remote === '::1') return true;
  if (!isIPv4(remote) || remote !== address(socket?.localAddress) || !socket.localPort) return false;
  const scheme = socket.encrypted ? 'https' : 'http';
  const origin = new URL(`${scheme}://${remote}:${socket.localPort}`);
  return headers.host === origin.host
    && (headers.origin === undefined || headers.origin === origin.origin)
    && (headers['sec-fetch-site'] === undefined || headers['sec-fetch-site'] === 'same-origin');
}

export function codexSubscriptionAccountOperations(owner, run, identity, authorizeRequest) {
  const manager = {
    applicationGenerationId: identity?.applicationGenerationId,
    managerInstanceId: identity?.managerInstanceId,
  };
  return [
    ['read', 'GET', '读取 Codex API 账号', 'List saved Codex accounts and optional local imports.'],
    ['add', 'POST', '添加 Codex API 账号', 'Add a locally authorized DSH account by its opaque ID.'],
    ['remove', 'DELETE', '移除 Codex API 账号', 'Remove an account from RabiRoute and stop offering its models.'],
    ['note-read', 'GET', '读取本机 Codex 账号备注', 'Read private Markdown on this PC only.'],
    ['note-save', 'PUT', '保存本机 Codex 账号备注', 'Update private Markdown using its current revision.'],
  ].map(([action, method, title, description]) => {
    const note = action.startsWith('note-');
    const payload = { ...empty, required:['revision','markdown'], properties:{revision:text,markdown:{type:'string',maxLength:8192}} };
    const read = method === 'GET';
    const remove = action === 'remove';
    return {
      discovery: { title, category: { id: 'model-services', title: '模型服务' }, provider: 'voice-assistant' },
      contract: {
        operationId: 'manager.model-services.codex-subscription-accounts.' + action,
        contractVersion: '1.0.0', method, pathTemplate: note ? path + '/:id/note' : remove ? path + '/:id' : path,
        exposure: 'public', transport: 'http', description,
        request: {
          path: remove || note ? { ...empty, required: ['id'], properties: { id } } : empty,
          query: empty,
          headers: read ? { type: 'object' } : {
            type: 'object', required: [identityHeader.generation, identityHeader.manager],
            properties: { [identityHeader.generation]: text, [identityHeader.manager]: text },
          },
          body: note && !read ? { kind:'json', maxBytes:65536, schema:payload } : action === 'add' ? {
            kind: 'json', maxBytes: 128, schema: { ...empty, required: ['id'], properties: { id } },
          } : { kind: 'none' },
        },
        responses: {
          200: json({ type: 'object', required: ['code', 'data'], properties: { code: { const: 0 }, data: note ? {...payload, required:[...payload.required,'identity'], properties:{...payload.properties,identity:data.properties.identity}} : data } }),
          400: errorResponse, 403: errorResponse, 409: errorResponse, 503: errorResponse,
        },
        effects: {
          mode: read ? 'read' : 'native-model-account-update',
          description: note ? description : 'Returns account metadata only. Writes change the private RabiRoute account roster.',
        },
        recovery: { strategy: 'read-back', description: 'Read the roster to confirm the account state before retrying.' },
        validators: [{ id: 'codex-subscription-account-access', description: 'Check access and match the current Manager identity for writes.' }],
      },
      async handler(input) {
        const authorize = () => {
          authorizeRequest(input);
          if (note && !localNoteRequest(input.request)) throw Error('MODEL_SERVICE_ACCESS_DENIED');
          if (!read && (!manager.applicationGenerationId || !manager.managerInstanceId ||
            input.request.headers[identityHeader.generation] !== manager.applicationGenerationId ||
            input.request.headers[identityHeader.manager] !== manager.managerInstanceId)) {
            throw Error('MODEL_SERVICE_MANAGER_CHANGED');
          }
        };
        try {
          return await run(async () => {
            authorize();
            const roster = note ? await owner.codexAccountNote(input.path.id, read ? undefined : input.body, authorize)
              : read ? await owner.codexSubscriptionAccounts()
              : await owner.updateCodexSubscriptionAccount(action, remove ? input.path.id : input.body.id, authorize);
            if (read) authorize();
            return { status: 200, headers, body: { code: 0, data: { ...roster, identity: manager } } };
          });
        } catch (error) {
          if (input.signal?.aborted) throw error;
          const message = Object.hasOwn(statuses, error?.message) ? error.message : 'MODEL_SERVICE_CODEX_ACCOUNTS_UNAVAILABLE';
          return { status: statuses[message] ?? 503, headers, body: { code: -1, message } };
        }
      },
    };
  });
}
