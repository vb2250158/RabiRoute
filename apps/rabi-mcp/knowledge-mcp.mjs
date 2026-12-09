import { createManagerClient } from './lib/manager-client.mjs';
import { createHostEndpointSession } from './lib/host-endpoint.mjs';
import { createKnowledgeTools } from './lib/knowledge-tools.mjs';
import { createOperationTools, readOperationSessionSettings } from './lib/operation-tools.mjs';
import { startKnowledgeMcpStdio } from './lib/knowledge-mcp-server.mjs';
import { startKnowledgeHttpServer } from './lib/knowledge-http-server.mjs';
import { readComputerHandoff } from './lib/computer-handoff.mjs';

// Configuration belongs to the launching MCP host, never to tool arguments.
async function main() {
  const rawRoles = process.env.RABI_MCP_ALLOWED_ROLES;
  const allowedRoles = rawRoles === undefined ? undefined : JSON.parse(rawRoles);
  const writeSetting = process.env.RABI_MCP_ALLOW_WRITES ?? 'true';
  if (!['true', 'false'].includes(writeSetting)) throw new Error('Invalid write setting.');
  const endpointSession = createHostEndpointSession({ hostExecutable: process.env.RABIROUTE_HOST_EXE });
  const endpoint = await endpointSession.ensure({ diagnostic: true });
  const client = createManagerClient({ managerUrl: endpoint.managerUrl, endpointSession, localHost: true, timeoutMs: 12000,
    callHistory: { source: 'mcp', targetKey: endpoint.meta.rabiGuid || `instance:${endpoint.meta.managerInstanceId}` } });
  const policy = { client, allowedRoles, allowWrites: writeSetting === 'true' };
  const operations = createOperationTools({ ...policy, ...readOperationSessionSettings() });
  const legacyKnowledge = createKnowledgeTools(policy);
  // Existing knowledge tool names remain callable during client migration.
  const operationToolNames = new Set(operations.list().map(tool => tool.name));
  const tools = { list: operations.list, close: operations.close,
    observeCall: (name, args, action) => client.observeCall(name, args, action), call(name, args, context) {
    return operationToolNames.has(name) || name.startsWith('rabi_')
      ? operations.call(name, args, context) : legacyKnowledge.call(name, args, context);
  } };
  const closeTools = async () => { try { await tools.close(); } finally { await client.close(); } };
  const transport = process.env.RABI_MCP_TRANSPORT || 'stdio';
  if (transport === 'stdio') {
    const server = await startKnowledgeMcpStdio({ tools, readHandoff: (args, signal) => readComputerHandoff(args, signal, {
      client, endpointSession, webGuiOrigin: process.env.RABI_MCP_WEBGUI_ORIGIN
    }) });
    const close = () => { closeTools().finally(() => server.close()).catch(() => { process.exitCode = 1; }); };
    process.once('SIGINT', close); process.once('SIGTERM', close); process.stdin.once('end', close);
  } else if (transport === 'http') {
    const portText = process.env.RABI_MCP_HTTP_PORT || '0';
    if (!/^(0|[1-9][0-9]{0,4})$/.test(portText)) throw new Error('Invalid port.');
    const server = await startKnowledgeHttpServer({ tools, token: process.env.RABI_MCP_HTTP_TOKEN, port: Number(portText),
      host: process.env.RABI_MCP_HTTP_HOST || '127.0.0.1',
      allowedOrigins: process.env.RABI_MCP_ALLOWED_ORIGINS === undefined ? undefined : JSON.parse(process.env.RABI_MCP_ALLOWED_ORIGINS),
      maxBodyBytes: process.env.RABI_MCP_HTTP_MAX_BODY_BYTES === undefined ? undefined : Number(process.env.RABI_MCP_HTTP_MAX_BODY_BYTES) });
    process.stdout.write(JSON.stringify({ event: 'READY', transport: 'http', address: server.address }) + '\n');
    const close = () => { closeTools().finally(() => server.close()).catch(() => { process.exitCode = 1; }); };
    process.once('SIGINT', close);
    process.once('SIGTERM', close);
  } else throw new Error('Unsupported transport.');
}
main().catch(error => {
  const field = error instanceof TypeError && /^(RABI_MCP_MAX_SESSIONS|RABI_MCP_MAX_SESSION_BYTES) must be a positive safe integer in the MCP launch environment\.$/.exec(error.message)?.[1];
  process.stderr.write(field ? `${field} must be a positive safe integer in the MCP launch environment. No business operation was sent.\n` : 'Rabi knowledge MCP could not start. Check Host readiness, the configured executable, allowed roles and write setting. No business operation was sent.\n');
  process.exitCode = 1;
});
