import { randomBytes as replacementCredentialBytes } from "node:crypto";
import assert from "node:assert/strict";
import { once } from "node:events";
import { randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { WebSocket } from "ws";
import { createManagerClient, type ManagerOperationOptions } from "../../apps/rabi-agent/lib/manager-client.mjs";
import { createLanAgentTerminalOperations } from "../plugins/io.rabiroute.manager.core/src/manager/lanAgentTerminalRoutes.js";
import { createLanAgentComputerOperations } from "../plugins/io.rabiroute.manager.core/src/manager/lanAgentComputerRoutes.js";
import { LanAgentRegistry } from "./lanAgentRegistry.js";
import { LanAgentAuthority } from "./lanAgentAuthority.js";
import { evaluateLanAgentRequest, assertTrustedLanAgentPrincipal } from "./lanAgentRequestAccess.js";
import { markAuthenticatedConnectionRequest } from "./connectionRequestAccess.js";
import { registerLanAgentBodyGuard } from "./lanAgentBodyAuthority.js";
import { ManagerPluginRouteRegistry } from "./managerPluginRouteRegistry.js";
import { createApiDiscoveryOperations } from "../plugins/io.rabiroute.manager.agent-communication/src/manager/apiDiscoveryRoutes.js";
import { LanAgentTerminals } from "./lanAgentTerminals.js";
import { openTerminalEventStream } from "../plugins/io.rabiroute.manager.core/src/manager/lanAgentTerminalStream.js";
import { TERMINAL_LIMITS } from "../../apps/rabi-agent/lib/interactive-protocol.mjs";
import { COMPUTER_CAPTURE_TRANSPORT_HEADER } from "../shared/peerTunnelContract.js";

async function fixture(t: import("node:test").TestContext) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "interactive-operations-"));
  t.after(async () => { assert.equal(path.dirname(path.resolve(root)), path.resolve(os.tmpdir())); await fs.rm(root, { recursive: true, force: true }); });
  const authority = new LanAgentAuthority({ statePath: path.join(root, "authority.json") });
  const credential = authority.enroll(authority.issueBootstrapTicket().ticket, "fixture-interactive-node");
  const computers = new LanAgentRegistry({ statePath: path.join(root, "nodes.json"), authenticateNode: token => authority.authenticate(token) });
  const meta = { applicationGenerationId: "interactive-app", managerInstanceId: "interactive-manager", pluginGenerationId: "interactive-plugins", health: { live: true, requiredReady: true, state: "healthy" } };
  const api = new ManagerPluginRouteRegistry(undefined, { identity: () => meta });
  const context = { registry: computers, isManagementRequestAuthorized: () => false };
  const registration = api.registerOperations("interactive", [...createLanAgentTerminalOperations(context), ...createLanAgentComputerOperations(context)]);
  const discovery = api.registerOperations("discovery", createApiDiscoveryOperations(api));
  const server = http.createServer((request, response) => {
    const admitted = evaluateLanAgentRequest(request, authority, true);
    if (admitted.kind === "denied") { response.writeHead(admitted.status).end(); return; }
    if (admitted.kind === "agent") markAuthenticatedConnectionRequest(request, () => { assertTrustedLanAgentPrincipal(request); });
    if (request.headers.authorization === "Bearer fixture-link") markAuthenticatedConnectionRequest(request);
    if (request.url === "/meta") { response.setHeader("content-type", "application/json"); response.end(JSON.stringify(meta)); return; }
    const url = new URL(request.url!, "http://localhost");
    registerLanAgentBodyGuard(request, () => {});
    if (!api.handle(request, url, response)) response.writeHead(404).end();
  });
  const detach = computers.attach(server, { getToken: () => "", enabled: () => true });
  server.listen(0, "127.0.0.1"); await once(server, "listening");
  const address = server.address(); assert.ok(address && typeof address !== "string"); const base = `http://127.0.0.1:${address.port}`;
  const socket = new WebSocket(base.replace("http:", "ws:") + "/api/lan-agent/connect");
  const sessions = new Map<string, Record<string, unknown>>(), calls: Array<{ requestId: string; operation: string; params: Record<string, unknown> }> = [];
  let intercept: ((message: typeof calls[number]) => boolean) | undefined;
  const reply = (message: typeof calls[number]) => {
    const input = message.params, id = String(input.terminalId);
    let result: unknown;
    if (message.operation === "computer") result = { path: input.path, size: 7, version: "fixture-version", chunkBytes: 65536 };
    else if (input.action === "list") result = { shells: ["cmd"], sessions: [...sessions.values()] };
    else {
      if (input.action === "open") sessions.set(id, { terminalId: id, shell: "cmd", cwd: "fixture-private-cwd", state: "running", createdAt: new Date().toISOString(), nextInputSequence: 1, pid: 1 });
      const session = sessions.get(id)!;
      if (input.action === "input") { session.nextInputSequence = Number(input.sequence) + 1; socket.send(JSON.stringify({ type: "terminalEvent", event: { terminalId: id, type: "output", data: "fixture terminal output 汉字" } })); }
      if (input.action === "close") { session.state = "exited"; session.exitCode = 0; socket.send(JSON.stringify({ type: "terminalEvent", event: { terminalId: id, type: "exit", exitCode: 0 } })); }
      result = session;
    }
    socket.send(JSON.stringify({ type: "managementResult", requestId: message.requestId, result }));
  };
  const connected = new Promise<void>((resolve, reject) => {
    const deadline = setTimeout(() => reject(new Error("Fixture node did not connect.")), 5000);
    socket.on("open", () => socket.send(JSON.stringify({ type: "authenticate", token: credential.token })));
    socket.on("message", raw => {
      const message = JSON.parse(raw.toString());
      if (message.type === "authenticated") socket.send(JSON.stringify({ type: "hello", node: { nodeId: "fixture-interactive-node", version: "fixture", platform: "fixture", agents: [], terminalShells: ["cmd"], computerCapabilities: ["files"] } }));
      if (message.type === "connected") { clearTimeout(deadline); resolve(); }
      if (message.type === "manageAgent") { calls.push(message); if (!intercept?.(message)) reply(message); }
    });
    socket.once("error", reject);
  });
  t.after(async () => { socket.terminate(); detach(); computers.close(); server.closeAllConnections(); await Promise.all([registration.dispose(), discovery.dispose()]); await new Promise<void>(resolve => server.close(() => resolve())); });
  await connected;
  const client = createManagerClient({ managerUrl: base, credential: credential.token, agentType: "dsh", sessionId: "full-unregistered-interactive-session" });
  const instanceId = "fixture-interactive-node", terminalId = randomUUID(), target = { instanceId, terminalId };
  const execute = (body: Record<string, unknown>, options: ManagerOperationOptions = {}) => client.invokeOperation("manager.lan-agent.terminals.execute", { path: { instanceId }, body: { terminalId, ...body }, ...options });
  return { root, authority, credential, computers, api, registration, socket, base, client, instanceId, terminalId, target, calls, reply, sessions, execute,
    intercept: (value: typeof intercept) => { intercept = value; } };
}

test("desktop video uses the existing WebGUI admission and joins its original producer", { timeout: 15000 }, async t => {
  const f = await fixture(t);
  const streamId = randomUUID();
  const commands: string[] = [];
  const prefix = Buffer.from("video init");
  t.mock.method(f.computers, "computerExecutionSource", (request: http.IncomingMessage) => ({
    sourceId: request.headers.authorization === "Bearer fixture-link" ? "webgui:fixture" : "manager:fixture"
  }));
  let transport: Parameters<NonNullable<Parameters<LanAgentRegistry["manageAgent"]>[6]>>[0] = "agent-websocket";
  t.mock.method(f.computers, "manageAgent", async (...[_instance, _operation, params, _timeout, _guard, execution, onTransport]: Parameters<LanAgentRegistry["manageAgent"]>) => {
    onTransport?.(transport);
    const command = params as { controlSessionId: string; desktopStream: { streamId: string; action: string; sequence: number } };
    assert.equal(execution?.sourceId, "webgui:fixture");
    assert.equal(command.controlSessionId, "active-control");
    const stream = command.desktopStream;
    assert.equal(stream.streamId, streamId);
    commands.push(stream.action);
    if (stream.action === "open") return { state: "streaming", streamId, mimeType: "video/mp4" };
    if (stream.action === "close") return { state: "closed", streamId };
    assert.ok(stream.sequence === 0 || stream.sequence === 1);
    return { state: "chunk", streamId, sequence: stream.sequence,
      data: stream.sequence ? "" : prefix.toString("base64"), eof: stream.sequence === 1 };
  });
  const url = `${f.base}/api/lan-agent/instances/${f.instanceId}/desktop-video`;
  const request = { method: "POST", body: JSON.stringify({ webSessionToken: randomUUID(), controlSessionId: "active-control", streamId, fps: 60 }),
    headers: { "content-type": "application/json", origin: f.base } };
  const denied = await fetch(url, request);
  assert.ok([401, 403].includes(denied.status), await denied.text());
  assert.deepEqual(commands, []);
  const admitted = { ...request, headers: { ...request.headers, authorization: "Bearer fixture-link" } };
  const unverifiedHop = await fetch(url, admitted);
  assert.equal(unverifiedHop.status, 503, await unverifiedHop.text());
  assert.deepEqual(commands, []);
  transport = "local";
  const allowed = await fetch(url, admitted);
  assert.equal(allowed.status, 200);
  assert.match(allowed.headers.get("content-type") ?? "", /^video\/mp4/);
  assert.equal(allowed.headers.get(COMPUTER_CAPTURE_TRANSPORT_HEADER), "local");
  assert.deepEqual(Buffer.from(await allowed.arrayBuffer()), prefix);
  assert.deepEqual(commands, ["open", "read", "read", "close"]);
  transport = "lan";
  const admittedLan = await fetch(url, admitted);
  assert.equal(admittedLan.status, 200);
  assert.equal(admittedLan.headers.get(COMPUTER_CAPTURE_TRANSPORT_HEADER), "lan");
  assert.deepEqual(Buffer.from(await admittedLan.arrayBuffer()), prefix);
});

test('remote file lookup transport failure is not a parameter or missing-file result', { timeout: 15000 }, async t => {
  const f = await fixture(t);
  t.mock.method(f.computers, 'manageAgent', () => Promise.reject(Object.assign(new Error('Fixture remote transport failed'), { code: 'LAN_AGENT_MANAGEMENT_NOT_SENT' })));
  const failed = await f.client.invokeOperation('manager.lan-agent.computer.execute', {
    path: { instanceId: f.instanceId }, body: { action: 'file.stat', path: 'fixture-path', intent: 'Check the test file metadata' } });
  assert.equal(failed.statusCode, 503, String(failed.body));
  const body = JSON.parse(String(failed.body)); assert.equal(body.errorCode, 'LAN_AGENT_MANAGEMENT_NOT_SENT');
  assert.equal(body.reason, 'remote_query_failed'); assert.equal(body.uncertain, undefined); assert.equal(f.calls.length, 0);
});

test('a fresh Manager restores an existing SDK terminal through GET without opening or replaying input', { timeout: 15000 }, async t => {
  const f = await fixture(t);
  f.sessions.set(f.terminalId, { terminalId: f.terminalId, shell: 'cmd', cwd: 'fixture-private-cwd', state: 'running',
    createdAt: new Date().toISOString(), nextInputSequence: 431, pid: 384 });
  const response = await f.client.invokeOperation('manager.lan-agent.terminals.read', { path: f.target, query: { after: 0, waitMs: 0 } });
  assert.equal(response.statusCode, 200, String(response.body));
  const body = JSON.parse(String(response.body));
  assert.equal(body.data.terminal.terminalId, f.terminalId); assert.equal(body.data.terminal.pid, 384);
  assert.equal(body.data.terminal.nextInputSequence, 431); assert.equal(body.data.truncated, true);
  assert.equal(body.data.nextOutputSequence, 0); assert.deepEqual(body.data.outputEvents, []);
  assert.equal(f.calls.length, 1); assert.deepEqual(f.calls[0]!.params, { action: 'get', terminalId: f.terminalId });
  assert.equal(f.sessions.size, 1);
});

test('a fresh Manager returns the original SDK missing-terminal error without opening a replacement', { timeout: 15000 }, async t => {
  const f = await fixture(t);
  f.intercept(message => {
    f.socket.send(JSON.stringify({ type: 'managementResult', requestId: message.requestId, error: 'Original SDK terminal not found' }));
    return true;
  });
  const response = await f.client.invokeOperation('manager.lan-agent.terminals.read', { path: f.target, query: { after: 0, waitMs: 0 } });
  assert.equal(response.statusCode, 400, String(response.body));
  assert.match(String(response.body), /Original SDK terminal not found/);
  assert.equal(f.calls.length, 1); assert.equal(f.calls[0]!.params.action, 'get'); assert.equal(f.sessions.size, 0);
});

test('terminal cursor and wait errors survive registered HTTP with no extra connector actions', { timeout: 15000 }, async t => {
  const f = await fixture(t); await f.execute({ action: 'open', shell: 'cmd' });
  const before = f.calls.length;
  for (const [operation, query, field, code] of [
    ['manager.lan-agent.terminals.read', { after: -1 }, 'query.after', 'TERMINAL_OUTPUT_CURSOR_INVALID'],
    ['manager.lan-agent.terminals.read', { waitMs: -1 }, 'query.waitMs', 'TERMINAL_WAIT_INVALID'],
    ['manager.lan-agent.terminals.events', { after: -1 }, 'query.after', 'TERMINAL_OUTPUT_CURSOR_INVALID']
  ] as const) {
    let output = '';
    const response = await f.client.invokeOperation(operation, { path: f.target, query,
      ...(operation.endsWith('.events') ? { onChunk: (bytes: Uint8Array) => { output += Buffer.from(bytes).toString(); } } : {}) });
    assert.equal(response.statusCode, 400, String(response.body));
    const body = JSON.parse(response.body === undefined ? output : String(response.body)); assert.equal(body.errorCode, code); assert.equal(body.field, field);
    assert.ok(body.repair.includes(`/instances/${f.instanceId}/terminals/${f.terminalId}?after=0&waitMs=0`));
    assert.equal(body.retryable, false); assert.doesNotMatch(JSON.stringify(body), /fixture-private-cwd/);
  }
  assert.equal(f.calls.length, before); assert.equal(f.sessions.size, 1);
});

test("discovered operations use the original authenticated node, ordered terminal events and computer transport", { timeout: 15000 }, async t => {
  const f = await fixture(t);
  assert.deepEqual(f.api.catalogSnapshot().operations.map(row => row.contract.operationId)
    .filter(id => /manager\.lan-agent\.(terminals|computer)\./.test(id)).sort(), [
      "manager.lan-agent.computer.desktop-video", "manager.lan-agent.computer.execute", "manager.lan-agent.terminals.events",
      "manager.lan-agent.terminals.execute", "manager.lan-agent.terminals.list", "manager.lan-agent.terminals.read"
    ]);
  const terminalOperations = f.api.catalogSnapshot().operations.filter(item => item.contract.operationId.startsWith("manager.lan-agent.terminals."));
  for (const item of terminalOperations) {
    assert.equal(item.discovery?.category?.id, "devices.terminal");
    assert.match(item.discovery?.title ?? "", /终端/);
    assert.doesNotMatch(JSON.stringify([item.contract.recovery, item.contract.effects, item.contract.validators]), /uploadId|upload|offset|hash/i);
    assert.match(item.contract.recovery.description, /terminalId/);
  }
  assert.match(terminalOperations.find(item => item.contract.operationId.endsWith(".execute"))!.discovery!.summary!, /detached.*PID/);
  assert.equal((await fetch(`${f.base}/api/lan-agent/instances/${f.instanceId}/terminals`)).status, 401);
  const opened = await f.execute({ action: "open", shell: "cmd" });
  assert.equal(opened.statusCode, 200, String(opened.body));
  const listed = await f.client.invokeOperation("manager.lan-agent.terminals.list", { path: { instanceId: f.instanceId } });
  assert.equal(listed.statusCode, 200); assert.equal(JSON.parse(String(listed.body)).data.sessions.length, 1);
  let ready!: () => void; const started = new Promise<void>(resolve => { ready = resolve; }); let output = "";
  const stream = f.client.invokeOperation("manager.lan-agent.terminals.events", { path: f.target, onChunk: bytes => { output += bytes.toString(); ready(); } });
  await started; assert.equal((await f.execute({ action: "input", sequence: 1, data: "fixture input" })).statusCode, 200);
  const read = await f.client.invokeOperation("manager.lan-agent.terminals.read", { path: f.target, query: { after: 0, waitMs: 0 } });
  assert.equal(read.statusCode, 200); assert.equal(JSON.parse(String(read.body)).data.nextOutputSequence, 1);
  const stat = await f.client.invokeOperation("manager.lan-agent.computer.execute", { path: { instanceId: f.instanceId }, body: { action: "file.stat", path: "fixture-remote-path", intent: "Check the remote test file" } });
  assert.equal(stat.statusCode, 200); assert.equal(JSON.parse(String(stat.body)).data.chunkBytes, 65536);
  await f.execute({ action: "close" }); assert.equal((await stream).statusCode, 200);
  assert.match(output, /id: 1\ndata: .*fixture terminal output 汉字/); assert.match(output, /"type":"exit"/);
  assert.equal((await fetch(`${f.base}/api/lan-agent/instances/${f.instanceId}/terminals`, { headers: { authorization: "Bearer fixture-link" } })).status, 200);
  assert.deepEqual(f.computers.getNode(f.instanceId)!.agents, []);
});

test("registration retirement cancels a terminal viewer without closing or re-executing the remote session", { timeout: 15000 }, async t => {
  const f = await fixture(t); await f.execute({ action: "open", shell: "cmd" });
  let ready!: () => void; const started = new Promise<void>(resolve => { ready = resolve; });
  const stream = f.client.invokeOperation("manager.lan-agent.terminals.events", { path: f.target, onChunk: () => ready() });
  await started; await f.registration.dispose(); await stream;
  assert.equal(f.registration.activeOperationCount(), 0); assert.equal(f.sessions.get(f.terminalId)!.state, "running");
  assert.equal(f.calls.filter(call => call.params.action === "close").length, 0);
  let delivered = 0; const nativeCalls = f.calls.length;
  const remove = Array.from({ length: 5 }, () => f.computers.terminals.subscribe(f.instanceId, f.terminalId, 0, () => { delivered++; }));
  f.computers.terminals.receive(f.instanceId, { terminalId: f.terminalId, type: "output", data: "all current viewers" });
  assert.equal(delivered, 5, "All subscribers receive output without a hidden viewer quota.");
  remove.forEach(fn => fn());
  f.computers.terminals.receive(f.instanceId, { terminalId: f.terminalId, type: "output", data: "after unsubscribe" });
  assert.equal(delivered, 5, "Every viewer subscription was removed.");
  assert.equal(f.calls.length, nativeCalls); assert.equal(f.sessions.get(f.terminalId)!.state, "running");
});

test("aborted terminal input retains its operation lease until the original remote response settles", { timeout: 15000 }, async t => {
  const f = await fixture(t); await f.execute({ action: "open", shell: "cmd" });
  let sent!: () => void, held!: typeof f.calls[number]; const entered = new Promise<void>(resolve => { sent = resolve; });
  f.intercept(message => { held = message; sent(); return true; });
  const controller = new AbortController(); const request = f.execute({ action: "input", sequence: 1, data: "once" }, { signal: controller.signal });
  await entered; controller.abort(); await request;
  let retired = false; const stopped = f.registration.dispose().then(() => { retired = true; });
  await new Promise<void>(resolve => setImmediate(resolve)); assert.equal(retired, false); assert.ok(f.registration.activeOperationCount() > 0);
  f.reply(held); await stopped; assert.equal(f.calls.filter(call => call.params.action === "input").length, 1);
});

test("an old admission cannot disclose a terminal result after disable and re-enable", { timeout: 15000 }, async t => {
  const f = await fixture(t); let sent!: () => void, held!: typeof f.calls[number]; const entered = new Promise<void>(resolve => { sent = resolve; });
  f.intercept(message => { held = message; sent(); return true; });
  const request = f.execute({ action: "open", shell: "cmd" }); await entered;
  f.authority.enroll(f.authority.issueBootstrapTicket().ticket, f.instanceId, replacementCredentialBytes(32).toString("base64url")); f.reply(held);
  const response = await request; assert.equal(response.statusCode, 403); assert.equal(response.uncertain, true);
  assert.equal(String(response.body).includes("fixture-private-cwd"), false); assert.equal(f.calls.length, 1);
});

test("revocation after stream creation removes its subscription before returning the denial", { timeout: 15000 }, async t => {
  const f = await fixture(t); await f.execute({ action: "open", shell: "cmd" });
  const original = f.computers.terminals.subscribe.bind(f.computers.terminals);
  t.mock.method(f.computers.terminals, "subscribe", (...args: Parameters<typeof original>) => {
    const remove = original(...args); f.authority.enroll(f.authority.issueBootstrapTicket().ticket, f.instanceId, replacementCredentialBytes(32).toString("base64url")); return remove;
  });
  const response = await f.client.invokeOperation("manager.lan-agent.terminals.events", { path: f.target, onChunk: () => { throw new Error("Revoked output must not escape."); } });
  assert.equal(response.statusCode, 403); t.mock.restoreAll();
  const remove = Array.from({ length: 4 }, () => original(f.instanceId, f.terminalId, 0, () => {})); remove.forEach(fn => fn());
});

test("terminal stream replay emits gap, completes on exit and releases overloaded viewers", { timeout: 15000 }, async () => {
  const owner = new LanAgentTerminals(async () => ({})), terminalId = randomUUID(); await owner.execute("fixture", { action: "open", terminalId });
  for (let index = 0; index < 100; index++) owner.receive("fixture", { terminalId, type: "output", data: "x".repeat(8192) });
  owner.receive("fixture", { terminalId, type: "exit", exitCode: 0 });
  const stream = openTerminalEventStream(owner, "fixture", terminalId, 0, () => {}); const frames: unknown[] = [];
  for await (const frame of stream.frames) frames.push(frame);
  assert.equal((frames[1] as { data: { type: string } }).data.type, "gap"); assert.equal((frames.at(-1) as { data: { type: string } }).data.type, "exit");
  const overloadedId = randomUUID(); await owner.execute("fixture", { action: "open", terminalId: overloadedId });
  for (let index = 0; index < 16; index++) owner.receive("fixture", { terminalId: overloadedId, type: "output", data: "\u0000".repeat(16384) });
  const overloaded = openTerminalEventStream(owner, "fixture", overloadedId, 0, () => {}); assert.equal(overloaded.signal!.aborted, true); await overloaded.cancel(undefined);
  const remove = Array.from({ length: 4 }, () => owner.subscribe("fixture", overloadedId, 16, () => {})); remove.forEach(fn => fn());
});

test("terminal exit stops keepalive while accepted output is waiting for its consumer", { timeout: 15000 }, async t => {
  const owner = new LanAgentTerminals(async () => ({})), terminalId = randomUUID();
  await owner.execute("fixture", { action: "open", terminalId });
  t.mock.timers.enable({ apis: ["setInterval"] });
  const stream = openTerminalEventStream(owner, "fixture", terminalId, 0, () => {});
  const iterator = stream.frames[Symbol.asyncIterator]();
  t.after(async () => { await stream.cancel(undefined); await iterator.return?.(); });
  assert.equal((await iterator.next()).done, false);
  owner.receive("fixture", { terminalId, type: "exit", exitCode: 0 });
  t.mock.timers.tick(TERMINAL_LIMITS.heartbeatMs);
  const exit = await iterator.next(); assert.equal((exit.value as { data: { type: string } }).data.type, "exit");
  assert.equal((await iterator.next()).done, true, "Terminal EOF must not be delayed by keepalive frames queued after exit.");
});

test("device list attribution stays confined to bounded WebGUI captures", async t => {
  const f = await fixture(t);
  const calls: string[] = [];
  t.mock.method(f.computers, "computerExecutionSource", (_request: http.IncomingMessage, body?: Record<string, unknown>) =>
    ({ sourceId: body?.webSessionToken ? "webgui:fixture" : "manager:fixture" }));
  t.mock.method(f.computers, "manageAgent", async (...[, , , , , execution]: Parameters<LanAgentRegistry["manageAgent"]>) => {
    assert.ok(execution?.sourceId);
    calls.push(execution.sourceId);
    return { mimeType: "image/png", data: "aW1hZ2U=", width: 320, height: 180, capturedAt: new Date().toISOString(), bounds: { x: 0, y: 0, width: 320, height: 180 } };
  });
  const url = `${f.base}/api/lan-agent/instances/${f.instanceId}/computer`;
  const card = { action: "screen.capture", webSessionToken: randomUUID(), maxWidth: 320, intent: "设备列表预览" };
  for (const body of [card, { ...card, intent: "普通截图" }, { ...card, maxWidth: 640 }, { ...card, scope: "virtual" },
    { ...card, webSessionToken: undefined }]) {
    const result = await fetch(url, { method: "POST", headers: { "content-type": "application/json", origin: f.base, authorization: "Bearer fixture-link" },
      body: JSON.stringify(body) });
    assert.equal(result.status, 200, await result.text());
  }
  assert.deepEqual(calls, ["webgui:device-card:fixture", "webgui:fixture", "webgui:fixture", "webgui:fixture", "manager:fixture"]);
});
