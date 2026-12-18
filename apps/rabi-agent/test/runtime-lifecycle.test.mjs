import test from "node:test";
import { createHash, randomUUID } from "node:crypto";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { WebSocketServer } from "ws";
import { withoutSessionBindings } from "../lib/instance-agents.mjs";
import { __test } from "../rabi-agent.mjs";
import { DeliveryOwner } from "../lib/delivery-owner.mjs";
import { createApiCatalogClient } from "../lib/api-catalog-client.mjs";
import { collectReleaseAssetPaths, readReleaseAsset } from "../lib/release-assets.mjs";

const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
const entrypoint = fileURLToPath(new URL("../rabi-agent.mjs", import.meta.url));
const connectionPath = "/fixture/discovered-agent-channel";
function materializeCandidateRelease(releaseRoot, { headless = false } = {}) {
  const agentRoot = path.dirname(entrypoint), options = { pluginSourceRoot: fileURLToPath(new URL("../../../", import.meta.url)) };
  fs.mkdirSync(releaseRoot, { recursive: true });
  for (const relative of collectReleaseAssetPaths(agentRoot, "", options)) {
    if (headless && ["desktop/tray.ps1", "dist/native/RabiAgent.Tray.exe"].includes(relative)) continue;
    const destination = path.join(releaseRoot, ...relative.split("/"));
    fs.mkdirSync(path.dirname(destination), { recursive: true });
    fs.writeFileSync(destination, readReleaseAsset(agentRoot, relative, options));
  }
  fs.symlinkSync(fileURLToPath(new URL("../../../node_modules", import.meta.url)), path.join(releaseRoot, "node_modules"), "junction");
}
function observeCandidate(child) {
  let failure;
  // Candidate stdio is ignored/inherited. Its original exit is the owned process proof;
  // IPC has deliberately disconnected by the successful handoff stage.
  const exited = new Promise(resolve => { child.once("exit", resolve); child.once("error", () => { if (!child.pid) resolve(); }); });
  child.on("error", error => { failure = error; });
  child.once("exit", (code, signal) => { failure = new Error(`Fixture candidate exited before the awaited stage (code=${code}, signal=${signal ?? "none"}).`); });
  return {
    wait(check, timeout) { return waitFor(() => { if (check()) return true; if (failure) throw failure; return false; }, timeout); },
    async stop() {
      if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
      await exited;
    }
  };
}
function connectionCatalog(identity) {
  const frame = { type: "object", required: ["type"], properties: { type: { type: "string" } }, additionalProperties: true };
  const contract = { operationId: "manager.lan-agent.connect", method: "GET", contractVersion: "1.0.0", transport: "websocket", pathTemplate: connectionPath,
    websocket: { protocol: "native-fixture", framing: "json", maxMessageBytes: 104857600, maxBufferedBytes: 209715200,
      incomingSchema: frame, outgoingSchema: frame, closeGraceMs: 100 } };
  return { code: 0, data: { schemaVersion: "2", ...identity, pluginGenerationId: "fixture-plugins", catalogRevision: 1, catalogDigest: "sha256:" + "c".repeat(64), nextCursor: "",
    operations: [{ id: contract.operationId, contractDigest: "sha256:" + "d".repeat(64), contract }] } };
}
const connectionHelp = "/api/agent/help?operationId=manager.lan-agent.connect";
function attachNativeChannel(ws, events, omitReply = () => false) {
  ws.on("connection", (socket, request) => {
    assert.equal(request.url, connectionPath); assert.equal(request.headers["x-rabiroute-api-contract"], "sha256:" + "d".repeat(64));
    socket.on("message", bytes => {
      const event = JSON.parse(bytes); events.push(event);
      if (omitReply(event.type)) return;
      if (event.type === "authenticate") socket.send(JSON.stringify({ type: "authenticated" }));
      if (event.type === "hello") socket.send(JSON.stringify({ type: "connected" }));
    });
  });
}
function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "rabi-lifecycle-"));
  const configPath = path.join(root, "config.json");
  const config = { nodeId: "fixture-node", nodeCredential: "fixture-only", managerUrl: "http://manager.invalid", agents: [{ agentId: "worker", enabled: false, sessionId: "bound-task", workspace: root }] };
  fs.writeFileSync(configPath, JSON.stringify(config));
  const runtime = new __test.RabiAgentRuntime(config, configPath);
  runtime.connected = true;
  return { root, configPath, config, runtime };
}

test("connector stop reports completion only after its resource owners close", async () => {
  const f = fixture();
  const summaries = [];
  const publish = f.runtime.publishDesktop.bind(f.runtime);
  f.runtime.publishDesktop = summary => { summaries.push(summary); return publish(summary); };
  let release;
  f.runtime.computer.stop = () => new Promise(resolve => { release = resolve; });
  try {
    const stopping = f.runtime.stop();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(summaries.at(-1), "正在停止连接器");
    assert.equal(summaries.includes("连接器已停止"), false);
    release();
    await stopping;
    assert.equal(summaries.at(-1), "连接器已停止");
  } finally {
    release?.(); await f.runtime.stop();
    fs.rmSync(f.root, { recursive: true, force: true });
  }
});

test("connector stop keeps cleanup failure visible without declaring success", async () => {
  const f = fixture();
  const previousExitCode = process.exitCode;
  const summaries = [];
  f.runtime.publishDesktop = summary => { summaries.push(summary); };
  f.runtime.computer.stop = async () => { throw new Error("fixture close unconfirmed"); };
  try {
    await assert.rejects(f.runtime.stop(), /resource cleanup failed/);
    assert.deepEqual(summaries, ["正在停止连接器", "连接器停止未确认"]);
  } finally {
    process.exitCode = previousExitCode;
    fs.rmSync(f.root, { recursive: true, force: true });
  }
});

test("handoff pause deadline rejects a hung original transport and restores the original owner", { timeout: 15000 }, async () => {
  const f = fixture(), c = candidate(f.root);
  const oldEntry = path.join(f.root, "old.mjs"); fs.writeFileSync(oldEntry, "");
  __test.writeCurrentRelease(f.configPath, oldEntry, "a".repeat(64)); __test.writeLauncher(f.configPath);
  const pointer = fs.readFileSync(path.join(f.root, "current-release.json"));
  let release, entered, requests = 0;
  const waiting = new Promise(resolve => { release = resolve; });
  const started = new Promise(resolve => { entered = resolve; });
  const owner = new DeliveryOwner({ configPath: f.configPath, config: { ...f.config, managerGuid: "fixture-guid" },
    client: () => ({ request: async method => {
      requests++; assert.equal(method, "POST"); entered(); await waiting;
      return { ok: false, statusCode: 503, body: "{}" };
    } }), sendEvent: () => false });
  owner.store.submit("original-observer", "agent-delivery", { nodeId: f.config.nodeId, agentType: "codex", sessionId: "fixture-source",
    request: { action: "send", deliveryId: "original-observer", sourceThreadId: "fixture-source", threadId: "fixture-target", agentAdapter: "codex", prompt: "unchanged original" } },
    { managerGuid: "fixture-guid" });
  const running = owner.tick(); await started; f.runtime.deliveryOwner = owner;
  const timeout = f.runtime.timeout;
  f.runtime.timeout = (key, fallback) => key === "agent.update.drain" ? 40 : timeout(key, fallback);
  const active = owner.active.get("original-observer"), record = owner.store.raw("original-observer");
  try {
    await assert.rejects(f.runtime.handoffRelease(c.filename, "b".repeat(64)), { code: "DELIVERY_OWNER_DRAIN_TIMEOUT" });
    assert.equal(f.runtime.draining, false); assert.equal(f.runtime.stopped, false); assert.equal(f.runtime.connected, true);
    assert.equal(owner.paused, false, "failed adoption restores the original scheduler");
    assert.equal(owner.active.get("original-observer"), active);
    assert.deepEqual(owner.store.raw("original-observer"), record);
    assert.deepEqual(fs.readFileSync(path.join(f.root, "current-release.json")), pointer);
    assert.deepEqual(c.events().map(event => event.type), ["prepared"]);
    assert.equal(requests, 1, "failure must not replay the original request");
  } finally {
    release(); await running; await f.runtime.stop();
    await fs.promises.rm(f.root, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  }
});

test("handoff stops if the final queued task settles past the drain deadline", { timeout: 15000 }, async t => {
  const f = fixture(), c = candidate(f.root);
  const timeout = f.runtime.timeout;
  f.runtime.timeout = (key, fallback) => key === "agent.update.drain" ? 40 : timeout(key, fallback);
  t.mock.timers.enable({ apis: ["Date"], now: 1000 });
  const task = Promise.withResolvers();
  f.runtime.taskQueue = task.promise;
  const drain = f.runtime.drainTasks.bind(f.runtime);
  f.runtime.drainTasks = deadline => {
    const pending = drain(deadline);
    t.mock.timers.tick(41);
    task.resolve();
    return pending;
  };
  const disconnect = t.mock.method(f.runtime, "pauseConnection", async () => { throw new Error("unexpected disconnect"); });
  try {
    await assert.rejects(f.runtime.handoffRelease(c.filename, "b".repeat(64)), /configured timeout/);
    assert.equal(disconnect.mock.callCount(), 0);
    assert.equal(f.runtime.connected, true);
    assert.equal(f.runtime.draining, false);
    assert.deepEqual(c.events().map(event => event.type), ["prepared"]);
  } finally {
    t.mock.timers.reset();
    await f.runtime.stop();
    await fs.promises.rm(f.root, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  }
});

test("handoff shares one deadline from pending terminal open through pause and task draining", { timeout: 15000 }, async t => {
  const f = fixture(), c = candidate(f.root);
  const oldEntry = path.join(f.root, "old.mjs"); fs.writeFileSync(oldEntry, "");
  __test.writeCurrentRelease(f.configPath, oldEntry, "a".repeat(64)); __test.writeLauncher(f.configPath);
  const pointer = fs.readFileSync(path.join(f.root, "current-release.json"));
  let pauseDeadline, drainDeadline, resumed = 0, waiting = false;
  f.runtime.terminals.pendingOpens = 1;
  const timeout = f.runtime.timeout;
  f.runtime.timeout = (key, fallback) => {
    if (key !== "agent.update.drain") return timeout(key, fallback);
    waiting = true;
    return 40;
  };
  t.mock.timers.enable({ apis: ["Date"], now: 1000 });
  f.runtime.deliveryOwner = { pause: async ({ deadline }) => { pauseDeadline = deadline; t.mock.timers.tick(21); },
    resume: () => { resumed++; }, close: async () => {} };
  const drain = f.runtime.drainTasks.bind(f.runtime);
  f.runtime.drainTasks = deadline => { drainDeadline = deadline; return drain(deadline); };
  try {
    const expired = assert.rejects(f.runtime.handoffRelease(c.filename, "b".repeat(64)), /configured timeout/);
    await waitFor(() => waiting);
    assert.equal(f.runtime.draining, false);
    t.mock.timers.tick(20);
    f.runtime.terminals.sessions.set("opening", { state: "running" });
    f.runtime.terminals.pendingOpens = 0;
    await delay(60);
    assert.equal(pauseDeadline, undefined);
    f.runtime.terminals.sessions.delete("opening");
    await expired;
    assert.equal(pauseDeadline, 1040); assert.equal(drainDeadline, pauseDeadline, "task draining must not start a new budget");
    assert.equal(resumed, 1); assert.equal(f.runtime.draining, false); assert.equal(f.runtime.stopped, false);
    assert.deepEqual(fs.readFileSync(path.join(f.root, "current-release.json")), pointer);
    assert.deepEqual(c.events().map(event => event.type), ["prepared"]);
  } finally {
    f.runtime.terminals.pendingOpens = 0; f.runtime.terminals.sessions.delete("opening");
    t.mock.timers.reset(); await f.runtime.stop();
    await fs.promises.rm(f.root, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  }
});
function candidate(root, mode = "ready") {
  const filename = path.join(root, "candidate.mjs");
  const marker = path.join(root, "candidate-events.jsonl");
  fs.writeFileSync(filename, `import fs from 'node:fs';
const log = value => fs.appendFileSync(${JSON.stringify(marker)}, JSON.stringify(value)+'\\n');
log({type:'prepared',pid:process.pid});
process.send({type:'candidatePrepared',nodeId:'fixture-node'});
let committed = false;
process.on('message', message => {
 log({type:message.type});
 if(message.type==='activateCandidate') ${mode === "exit" ? "process.exit(1);" : "process.send({type:'candidateConnected',nodeId:'fixture-node'});"}
 if(message.type==='commitCandidate') {committed=true;process.send({type:'candidateCommitted',nodeId:'fixture-node'});}
});
process.on('disconnect',()=>{log({type:committed?'updated':'aborted'});process.exit(0);});`);
  return { filename, marker, events: () => fs.existsSync(marker) ? fs.readFileSync(marker, "utf8").trim().split("\n").map(JSON.parse) : [] };
}
async function waitFor(check, timeout = 15000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) { if (check()) return; await delay(10); }
  throw new Error("Fixture did not reach expected state.");
}

test("offline reconnect timer remains referenced until explicit stop", () => {
  const f = fixture();
  try {
    f.runtime.scheduleReconnect();
    assert.equal(f.runtime.retryTimer.hasRef(), true);
    f.runtime.stop();
    assert.equal(f.runtime.stopped, true);
  } finally { f.runtime.stop(); fs.rmSync(f.root, { recursive: true, force: true }); }
});

test("draining and uncommitted candidates reject new execution without changing bindings", () => {
  const f = fixture(); const events = [];
  f.runtime.send = event => events.push(event);
  try {
    for (const state of ["draining", "candidatePending"]) {
      f.runtime[state] = true;
      f.runtime.handleManagerMessage(JSON.stringify({ type: "assignTask", task: { taskId: "fixture-new" } }));
      f.runtime.handleManagerMessage(JSON.stringify({ type: "manageAgent", requestId: "fixture-request", operation: "configure", params: { agentId: "worker", enabled: true } }));
      f.runtime[state] = false;
    }
    assert.equal(events.length, 4);
    assert.equal(events.every(item => item.error.includes("not accepted")), true);
    assert.deepEqual(JSON.parse(fs.readFileSync(f.configPath)), f.config);
    assert.deepEqual(f.runtime.stateStore.state.tasks, {});
  } finally { f.runtime.stop(); fs.rmSync(f.root, { recursive: true, force: true }); }
});

test("connected publication triggers automatic content updates unless explicitly disabled or pending", async () => {
  const f = fixture(); const versions = [];
  f.runtime.update = async version => { versions.push(version); };
  const message = JSON.stringify({ type: "connected", release: { version: "0.2.0", releaseDigest: "f".repeat(64) } });
  try {
    f.runtime.handleManagerMessage(message);
    assert.deepEqual(versions, ["0.2.0"]);
    f.runtime.config.autoUpdate = false;
    f.runtime.handleManagerMessage(message);
    f.runtime.config.autoUpdate = true;
    f.runtime.candidatePending = true;
    f.runtime.handleManagerMessage(message);
    assert.deepEqual(versions, ["0.2.0"]);
  } finally { f.runtime.stop(); fs.rmSync(f.root, { recursive: true, force: true }); }
});

test("update is single-flight and permits a later attempt after failure", async () => {
  const f = fixture();
  let release;
  let calls = 0;
  f.runtime.performUpdate = async () => { calls++; await new Promise(resolve => { release = resolve; }); throw new Error("fixture failure"); };
  try {
    const first = f.runtime.update("one");
    const second = f.runtime.update("one");
    assert.equal(first, second);
    release();
    await assert.rejects(first, /fixture failure/);
    assert.equal(calls, 1);
    const next = f.runtime.update("one"); release();
    await assert.rejects(next, /fixture failure/);
    assert.equal(calls, 2);
  } finally { f.runtime.stop(); fs.rmSync(f.root, { recursive: true, force: true }); }
});

test("handoff waits for queue and active threads, closes old socket before candidate activation", async () => {
  const f = fixture();
  const c = candidate(f.root);
  let finishQueue;
  const oldEntry = path.join(f.root, "old.mjs"); fs.writeFileSync(oldEntry, "");
  __test.writeCurrentRelease(f.configPath, oldEntry, "a".repeat(64));
  __test.writeLauncher(f.configPath);
  f.runtime.taskQueue = new Promise(resolve => { finishQueue = resolve; });
  f.runtime.taskByThread.set("bound-task", "fixture-task");
  const oldSocket = new EventTarget(); oldSocket.readyState = WebSocket.OPEN;
  oldSocket.close = () => { oldSocket.readyState = WebSocket.CLOSED; oldSocket.dispatchEvent(new Event("close")); f.runtime.scheduleReconnect(); };
  f.runtime.socket = oldSocket;
  try {
    const update = f.runtime.handoffRelease(c.filename, "b".repeat(64));
    await waitFor(() => f.runtime.draining);
    assert.deepEqual(c.events().map(item => item.type), ["prepared"]);
    assert.equal(f.runtime.connected, true);
    finishQueue(); await delay(40);
    assert.equal(oldSocket.readyState, WebSocket.OPEN);
    assert.deepEqual(c.events().map(item => item.type), ["prepared"]);
    f.runtime.taskByThread.clear();
    await update;
    assert.equal(oldSocket.readyState, WebSocket.CLOSED);
    assert.equal(f.runtime.retryTimer, null);
    await waitFor(() => c.events().some(item => item.type === "updated"));
    assert.deepEqual(c.events().map(item => item.type), ["prepared", "activateCandidate", "commitCandidate", "updated"]);
    assert.equal(JSON.parse(fs.readFileSync(path.join(f.root, "current-release.json"))).entrypoint, c.filename);
    assert.deepEqual(JSON.parse(fs.readFileSync(f.configPath)), f.config);
    assert.equal(f.runtime.stopped, true);
    const candidatePid = c.events().find(item => item.type === "prepared").pid;
    await waitFor(() => { try { process.kill(candidatePid, 0); return false; } catch (error) { return error.code === "ESRCH"; } });
  } finally { finishQueue?.(); f.runtime.stop(); await fs.promises.rm(f.root, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 }); }
});

test("pointer failure after READY kills candidate, restores shared bytes and resumes old owner", async () => {
  const f = fixture(); const c = candidate(f.root);
  const oldEntry = path.join(f.root, "old.mjs"); fs.writeFileSync(oldEntry, "");
  __test.writeCurrentRelease(f.configPath, oldEntry, "a".repeat(64)); __test.writeLauncher(f.configPath);
  const names = ["current-release.json", "hook-client.mjs", "rabi-agent-launcher.mjs"];
  const previous = names.map(name => fs.readFileSync(path.join(f.root, name)));
  const rename = fs.renameSync;
  let fail = true;
  let resumed = 0;
  f.runtime.pauseConnection = async () => { f.runtime.connectionPaused = true; f.runtime.connected = false; };
  f.runtime.scheduleReconnect = () => { resumed++; assert.equal(f.runtime.connectionPaused, false); };
  fs.renameSync = (source, destination) => {
    if (fail && destination === path.join(f.root, "current-release.json")) { fail = false; throw new Error("fixture pointer failure"); }
    return rename(source, destination);
  };
  try {
    await assert.rejects(f.runtime.handoffRelease(c.filename, "b".repeat(64)), /fixture pointer failure/);
    assert.deepEqual(c.events().map(item => item.type), ["prepared", "activateCandidate"]);
    const pid = c.events()[0].pid;
    assert.throws(() => process.kill(pid, 0), { code: "ESRCH" });
    names.forEach((name, i) => assert.deepEqual(fs.readFileSync(path.join(f.root, name)), previous[i]));
    assert.deepEqual(JSON.parse(fs.readFileSync(f.configPath)), f.config);
    assert.equal(resumed, 1); assert.equal(f.runtime.draining, false); assert.equal(f.runtime.stopped, false);
  } finally { fs.renameSync = rename; f.runtime.stop(); fs.rmSync(f.root, { recursive: true, force: true }); }
});

test("candidate connection failure restores old owner without updated notification", async () => {
  const f = fixture(); const c = candidate(f.root, "exit");
  let resumed = 0;
  f.runtime.pauseConnection = async () => { f.runtime.connectionPaused = true; f.runtime.connected = false; };
  f.runtime.scheduleReconnect = () => { resumed++; };
  try {
    await assert.rejects(f.runtime.handoffRelease(c.filename, "b".repeat(64)), /did not connect/);
    assert.equal(resumed, 1); assert.equal(f.runtime.draining, false);
    assert.deepEqual(c.events().map(item => item.type), ["prepared", "activateCandidate"]);
    assert.equal(fs.existsSync(path.join(f.root, "current-release.json")), false);
  } finally { f.runtime.stop(); fs.rmSync(f.root, { recursive: true, force: true }); }
});

test("real CLI stdin above 1 MiB reaches only ephemeral HTTP fixture unchanged", async () => {
  const f = fixture();
  const body = JSON.stringify({ text: "x".repeat(1024 * 1024 + 17) });
  let received, requests = 0;
  const identity = { applicationGenerationId: "fixture-generation", managerInstanceId: "fixture-instance", health: { live: true, requiredReady: true, state: "healthy" } };
  const server = http.createServer(async (req, res) => {
    const chunks = []; for await (const chunk of req) chunks.push(chunk);
    res.setHeader("content-type", "application/json");
    if (req.url === "/meta") res.end(JSON.stringify(identity));
    else if (req.url === "/api/diagnostics/calls/client") res.end('{"code":0,"data":{"stored":true}}');
    else if (req.url === "/api/fixture") { requests++; received = Buffer.concat(chunks).toString(); assert.equal(req.headers["x-rabiroute-expected-manager-instance-id"], identity.managerInstanceId); res.end('{"code":0}'); }
    else res.end('{"code":0}');
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const input = path.join(f.root, "stdin.json"); const output = path.join(f.root, "stdout.json");
  fs.writeFileSync(input, body);
  const stdin = fs.openSync(input, "r"); const stdout = fs.openSync(output, "w");
  try {
    fs.writeFileSync(f.configPath, JSON.stringify({ ...f.config, managerUrl: `http://127.0.0.1:${server.address().port}`, agents: [{ agentId: "worker", enabled: true }] }));
    const child = spawn(process.execPath, [entrypoint, "--config", f.configPath, "--api", "POST", "/api/fixture", "--agent-type", "dsh", "--id", "fixture-session", "--body-stdin"], { stdio: [stdin, stdout, "inherit"] });
    const code = await new Promise((resolve, reject) => { child.once("error", reject); child.once("exit", resolve); });
    const receipt = JSON.parse(fs.readFileSync(output));
    assert.equal(code, 0, JSON.stringify({ requests, status: receipt.statusCode, uncertain: receipt.uncertain, error: receipt.errorCode }));
    assert.equal(requests, 1); assert.equal(received, body);
    assert.equal(receipt.ok, true);
  } finally { fs.closeSync(stdin); fs.closeSync(stdout); await new Promise(resolve => server.close(resolve)); f.runtime.stop(); fs.rmSync(f.root, { recursive: true, force: true }); }
});

test("production candidate over ephemeral WebSocket sends updated only after pointer commit", { timeout: 90000 }, async () => {
  const f = fixture();
  const releaseRoot = path.join(f.root, "release");
  // Publish the production closure through the same canonical-owner projection as signed releases.
  // Only an isolated Manager fixture is started; native desktop helpers and business runtimes stay idle.
  materializeCandidateRelease(releaseRoot);
  const digest = "b".repeat(64);
  fs.writeFileSync(path.join(releaseRoot, "release-identity.json"), JSON.stringify({ digest }));
  const releaseEntry = path.join(releaseRoot, "rabi-agent.mjs");
  const identity = { guid: "fixture-guid", applicationGenerationId: "fixture-generation", managerInstanceId: "fixture-instance" };
  const meta = { ...identity, rabiGuid: identity.guid, health: { live: true, requiredReady: true, state: "healthy" } };
  const events = [];
  const server = http.createServer((req, res) => {
    res.setHeader("content-type", "application/json");
    if (req.url === "/.well-known/rabiroute-manager") res.end(JSON.stringify({ code: 0, data: { ...identity, protocolVersion: 1 } }));
    else if (req.url === connectionHelp) res.end(JSON.stringify(connectionCatalog(identity)));
    else if (req.url === "/api/lan-agent/self") res.end(JSON.stringify({ code: 0, data: { ...identity, nodeId: "fixture-node" } }));
    else if (req.url === "/meta") res.end(JSON.stringify(meta));
    else { res.statusCode = 404; res.end('{}'); }
  });
  const ws = new WebSocketServer({ server });
  attachNativeChannel(ws, events);
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const config = { ...f.config, schemaVersion: 1, managerUrl: `http://127.0.0.1:${server.address().port}`, releasePublicKeySha256: "a".repeat(64), defaultWorkspace: f.root, allowedWorkspaces: [f.root], agentType: "codex-desktop", codexDesktop: { threadId: "fixture-thread" } };
  fs.writeFileSync(f.configPath, JSON.stringify(config));
  const before = fs.readFileSync(f.configPath);
  const launcher = __test.writeLauncher(f.configPath);
  const expectedLauncher = fs.readFileSync(launcher, 'utf8');
  fs.writeFileSync(launcher, 'old launcher fixture');
  const child = spawn(process.execPath, [releaseEntry, "--run", "--config", f.configPath], { env: { ...process.env, RABI_AGENT_UPDATE_CANDIDATE: "1" }, stdio: ["ignore", "ignore", "inherit", "ipc"] });
  const observed = observeCandidate(child);
  const messages = [];
  child.on("message", message => messages.push(message));
  try {
    // Cold production imports use the actual candidate preparation budget.
    await observed.wait(() => messages.some(item => item.type === "candidatePrepared"), f.runtime.timeout("agent.update.candidate", 30000));
    assert.equal(events.length, 0);
    // Simulate completed old-queue changes: candidate must reload this binding at ACTIVATE.
    const latest = { ...config, agents: [{ ...config.agents[0], sessionId: "latest-task" }] };
    fs.writeFileSync(f.configPath, JSON.stringify(latest));
    child.send({ type: "activateCandidate" });
    await observed.wait(() => messages.some(item => item.type === "candidateConnected"));
    assert.equal(events.some(item => item.status === "updated"), false);
    assert.equal(events.find(item => item.type === "hello").node.agents[0].sessionId, undefined);
    assert.equal(events.find(item => item.type === "hello").node.hostname, os.hostname());
    __test.writeCurrentRelease(f.configPath, releaseEntry, digest);
    child.send({ type: "commitCandidate" });
    await observed.wait(() => messages.some(item => item.type === "candidateCommitted"));
    assert.equal(events.some(item => item.status === "updated"), false);
    assert.equal(fs.readFileSync(launcher, 'utf8'), 'old launcher fixture');
    child.disconnect();
    await observed.wait(() => events.some(item => item.status === "updated"));
    assert.equal(fs.readFileSync(launcher, 'utf8'), expectedLauncher);
    assert.deepEqual(JSON.parse(fs.readFileSync(f.configPath)).agents, withoutSessionBindings(latest).agents);
    assert.equal(JSON.parse(before).nodeCredential, JSON.parse(fs.readFileSync(f.configPath)).nodeCredential);
  } finally {
    await observed.stop();
    for (const socket of ws.clients) socket.terminate();
    await new Promise(resolve => ws.close(resolve));
    await new Promise(resolve => server.close(resolve));
    await f.runtime.stop(); fs.rmSync(f.root, { recursive: true, force: true });
  }
});

async function productionCandidateFixture() {
  const f = fixture();
  const releaseRoot = path.join(f.root, "candidate-release");
  materializeCandidateRelease(releaseRoot);
  const digest = "b".repeat(64);
  fs.writeFileSync(path.join(releaseRoot, "release-identity.json"), JSON.stringify({ digest }));
  const releaseEntry = path.join(releaseRoot, "rabi-agent.mjs");
  const identity = { guid: "fixture-guid", applicationGenerationId: "fixture-generation", managerInstanceId: "fixture-instance" };
  const events = []; const requests = [];
  const server = http.createServer((req, res) => {
    requests.push(req.url); res.setHeader("content-type", "application/json");
    if (req.url === "/.well-known/rabiroute-manager") res.end(JSON.stringify({ code: 0, data: { ...identity, protocolVersion: 1 } }));
    else if (req.url === connectionHelp) res.end(JSON.stringify(connectionCatalog(identity)));
    else if (req.url === "/api/lan-agent/self") res.end(JSON.stringify({ code: 0, data: { ...identity, nodeId: f.config.nodeId } }));
    else if (req.url === "/meta") res.end(JSON.stringify({ ...identity, rabiGuid: identity.guid, health: { live: true, requiredReady: true, state: "healthy" } }));
    else { res.statusCode = 404; res.end('{}'); }
  });
  const ws = new WebSocketServer({ server });
  attachNativeChannel(ws, events);
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const config = { ...f.config, schemaVersion: 1, autoUpdate: false, managerUrl: `http://127.0.0.1:${server.address().port}`, releasePublicKeySha256: "a".repeat(64), defaultWorkspace: f.root, allowedWorkspaces: [f.root], agentType: "codex-desktop", codexDesktop: { threadId: "fixture-thread" } };
  fs.writeFileSync(f.configPath, JSON.stringify(config));
  return { ...f, config, releaseEntry, digest, events, requests, ws, async close() {
    for (const socket of ws.clients) socket.terminate();
    await new Promise(resolve => ws.close(resolve)); await new Promise(resolve => server.close(resolve));
    await f.runtime.stop(); fs.rmSync(f.root, { recursive: true, force: true });
  } };
}

for (const failure of ["socket", "pointer", "digest", "launcher"]) {
  test(`production candidate exits nonzero and releases IPC when ${failure} fails after commit ACK`, async () => {
    const f = await productionCandidateFixture();
    const child = spawn(process.execPath, [f.releaseEntry, "--run", "--config", f.configPath], { env: { ...process.env, RABI_AGENT_UPDATE_CANDIDATE: "1", RABI_AGENT_SUPERVISED: "1" }, stdio: ["ignore", "ignore", "inherit", "ipc"] });
    const observed = observeCandidate(child);
    const messages = []; child.on("message", message => messages.push(message));
    let exit; child.once("exit", (code, signal) => { exit = { code, signal }; });
    try {
      await observed.wait(() => messages.some(item => item.type === "candidatePrepared"), f.runtime.timeout("agent.update.candidate", 30000));
      child.send({ type: "activateCandidate" });
      await observed.wait(() => messages.some(item => item.type === "candidateConnected"));
      __test.writeCurrentRelease(f.configPath, f.releaseEntry, f.digest);
      child.send({ type: "commitCandidate" });
      await observed.wait(() => messages.some(item => item.type === "candidateCommitted"));
      const before = fs.readFileSync(f.configPath);
      if (failure === "socket") {
        await Promise.all([...f.ws.clients].map(socket => new Promise(resolve => { socket.once("close", resolve); socket.close(); })));
        await delay(50); // Let the production close handler observe the broken connection before opening the fence.
      } else if (failure === "launcher") fs.mkdirSync(path.join(f.root, "rabi-agent-launcher.mjs"));
      else __test.writeCurrentRelease(f.configPath, failure === "pointer" ? entrypoint : f.releaseEntry, failure === "digest" ? "c".repeat(64) : f.digest);
      child.send({ type: "launcherCommitted" });
      await waitFor(() => exit !== undefined);
      assert.equal(exit.signal, null); assert.equal(exit.code, 1);
      assert.equal(child.connected, false);
      assert.equal(f.events.some(item => item.status === "updated"), false);
      assert.deepEqual(fs.readFileSync(f.configPath), before);
      assert.equal(f.requests.some(url => url.includes("enroll")), false);
      assert.equal(f.events.filter(item => item.type === "hello").length, 1);
      assert.equal(fs.existsSync(path.join(f.root, "state.json")), false);
    } finally {
      await observed.stop();
      await f.close();
    }
  });
}

for (const failure of ["socket", "pointer"]) {
  test(`stable launcher recovers production successor after post-ACK ${failure} failure without replay`, async () => {
    const f = await productionCandidateFixture();
    const ack = path.join(f.root, "ack.json"); const gate = path.join(f.root, "release-gate");
    const recovered = path.join(f.root, "recovered.json");
    const recoveryEntry = path.join(f.root, "recovery.mjs");
    fs.writeFileSync(recoveryEntry, `import fs from 'node:fs';fs.writeFileSync(${JSON.stringify(recovered)},JSON.stringify({pid:process.pid}));setInterval(()=>{},1000);`);
    const oldEntry = path.join(f.root, "old-owner.mjs");
    fs.writeFileSync(oldEntry, `import fs from 'node:fs';
const requestId='fixture-release';
process.send({type:'launcherSpawnCandidate',requestId,entrypoint:${JSON.stringify(f.releaseEntry)}});
process.on('message',message=>{
 if(message.type!=='launcherCandidateEvent')return;
 if(message.event.type==='candidatePrepared')process.send({type:'launcherCandidateCommand',requestId,command:'activateCandidate'});
 if(message.event.type==='candidateConnected'){
  fs.writeFileSync(${JSON.stringify(path.join(f.root, "current-release.json"))},JSON.stringify({entrypoint:${JSON.stringify(f.releaseEntry)},digest:${JSON.stringify(f.digest)}}));
  process.send({type:'launcherCandidateCommand',requestId,command:'commitCandidate'});
 }
 if(message.event.type==='candidateCommitted'){
  const watcher=fs.watch(${JSON.stringify(f.root)},()=>{if(!fs.existsSync(${JSON.stringify(gate)}))return;watcher.close();process.send({type:'launcherReleaseCandidate',requestId},()=>{process.disconnect();process.exit(0);});});
  fs.writeFileSync(${JSON.stringify(ack)},'{}');
 }
});`);
    __test.writeCurrentRelease(f.configPath, oldEntry);
    const launcher = __test.writeLauncher(f.configPath, { baseDelayMs: 100, maxDelayMs: 200, maxRestarts: 2, stableMs: 60000 });
    const child = spawn(process.execPath, [launcher, "--config", f.configPath], { stdio: "inherit", windowsHide: true });
    const stop = async () => {
      if (child.exitCode !== null) return;
      const stopper = spawn(process.execPath, [launcher, "--config", f.configPath, "--stop"], { stdio: "inherit" });
      assert.equal(await new Promise(resolve => stopper.once("exit", resolve)), 0);
      await waitFor(() => child.exitCode !== null);
    };
    try {
      await waitFor(() => fs.existsSync(ack));
      const before = fs.readFileSync(f.configPath);
      if (failure === "socket") {
        await Promise.all([...f.ws.clients].map(socket => new Promise(resolve => { socket.once("close", resolve); socket.close(); })));
        await delay(50);
      } else __test.writeCurrentRelease(f.configPath, recoveryEntry);
      fs.writeFileSync(gate, "release");
      await waitFor(() => failure === "socket" ? f.events.filter(item => item.type === "hello").length === 2 : fs.existsSync(recovered));
      assert.equal(child.exitCode, null);
      assert.equal(f.events.some(item => item.status === "updated"), false);
      assert.equal(f.requests.some(url => url.includes("enroll")), false);
      assert.deepEqual(fs.readFileSync(f.configPath), before);
      assert.equal(fs.existsSync(path.join(f.root, "state.json")), false);
      await stop();
      assert.equal(fs.existsSync(path.join(f.root, "launcher-owner.json")), false);
    } finally { await stop(); await f.close(); }
  });
}

test("Windows startup command preserves spaced and expansion-sensitive paths in a temporary batch", { skip: process.platform !== "win32" }, async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "rabi-startup-"));
  const directory = path.join(root, "space & ! %PATH%"); fs.mkdirSync(directory);
  const script = path.join(directory, "argv.mjs"); const config = path.join(directory, "config.json");
  const output = path.join(root, "args.json"); const batch = path.join(root, "fixture.cmd");
  fs.writeFileSync(script, `import fs from 'node:fs';fs.writeFileSync(${JSON.stringify(output)},JSON.stringify(process.argv.slice(2)));`);
  fs.writeFileSync(batch, __test.startupCommand("win32", process.execPath, script, config));
  try {
    const child = spawn(process.env.ComSpec, ["/d", "/c", batch], { stdio: "inherit", windowsHide: true });
    const code = await new Promise((resolve, reject) => { child.once("error", reject); child.once("exit", resolve); });
    assert.equal(code, 0); assert.deepEqual(JSON.parse(fs.readFileSync(output)), ["--config", config]);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test("startup rendering escapes Windows expansion, plist XML and desktop Exec arguments", () => {
  const unusual = '/fixture space/a&b<q>"$`\\100%/config.json';
  const plist = __test.startupCommand("darwin", "/node path/node", unusual, unusual);
  const strings = [...plist.split("<array>")[1].split("</array>")[0].matchAll(/<string>(.*?)<\/string>/g)].map(match => match[1].replace(/&apos;/g, "'").replace(/&quot;/g, '"').replace(/&gt;/g, ">").replace(/&lt;/g, "<").replace(/&amp;/g, "&"));
  assert.deepEqual(strings, ["/node path/node", unusual, "--config", unusual]);
  const desktop = __test.startupCommand("linux", "/node path/node", unusual, unusual);
  const exec = desktop.split("\n").find(line => line.startsWith("Exec=")).slice(5).replace(/\\([\\nrt])/g, (_, value) => ({ n: "\n", r: "\r", t: "\t", "\\": "\\" })[value]);
  const args = [...exec.matchAll(/"((?:\\.|[^"\\])*)"/g)].map(match => match[1].replace(/\\([\\"`$])/g, "$1").replace(/%%/g, "%"));
  assert.deepEqual(args, ["/node path/node", unusual, "--config", unusual]);
  const windows = __test.startupCommand("win32", "C:\\node path\\node.exe", "C:\\a&b!%PATH%\\agent.mjs", "C:\\config space\\config.json");
  assert.match(windows, /DisableDelayedExpansion/); assert.match(windows, /%%PATH%%/);
  assert.throws(() => __test.startupCommand("win32", "node", 'bad"path', "config"), /Invalid Windows/);
});


async function temporaryManagerReconnectFixture(t, { supervised = false, legacyDiscovery = false, omitReply } = {}) {
  const f = fixture(), events = [], sockets = [], handshakes = [], discoveryRequests = [];
  f.runtime.connected = false;
  let identity = { guid: "fixture-guid", applicationGenerationId: "fixture-generation-one", managerInstanceId: "fixture-manager-one" };
  let rejectUpgrade = false, rejectedUpgrades = 0;
  const server = http.createServer((request, response) => {
    response.setHeader("content-type", "application/json");
    if (request.url !== "/.well-known/rabiroute-manager") assert.equal(request.headers.authorization, "Bearer fixture-only");
    if (request.url === "/.well-known/rabiroute-manager") response.end(JSON.stringify({ code: 0, data: { ...identity, protocolVersion: 1 } }));
    else if (request.url === "/meta") response.end(JSON.stringify({ ...identity, rabiGuid: identity.guid, health: { live: true, requiredReady: true, state: "healthy" } }));
    else if (request.url === "/api/lan-agent/self") response.end(JSON.stringify({ code: 0, data: { ...identity, nodeId: "fixture-node" } }));
    else if (request.url === connectionHelp || request.url === "/api/agent/help") {
      discoveryRequests.push(request.url);
      if ((request.url === "/api/agent/help") === legacyDiscovery) response.end(JSON.stringify(connectionCatalog(identity)));
      else {
        response.statusCode = legacyDiscovery ? 404 : 500;
        response.end(JSON.stringify({ code: -1 }));
      }
    }
    else { response.statusCode = 404; response.end("{}"); }
  });
  const ws = new WebSocketServer({ server, verifyClient: (_info, done) => {
    if (rejectUpgrade) { rejectUpgrade = false; rejectedUpgrades++; done(false, 503, "Fixture reconnect failure"); }
    else done(true);
  } });
  attachNativeChannel(ws, events, omitReply);
  ws.on("connection", (socket, request) => {
    assert.equal(request.headers.authorization, "Bearer fixture-only");
    assert.equal(request.headers["x-rabiroute-expected-application-generation-id"], identity.applicationGenerationId);
    assert.equal(request.headers["x-rabiroute-expected-manager-instance-id"], identity.managerInstanceId);
    handshakes.push({ generation: identity.applicationGenerationId, instance: identity.managerInstanceId }); sockets.push(socket);
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  Object.assign(f.config, { schemaVersion: 1, managerGuid: identity.guid, managerUrl: "http://127.0.0.1:" + server.address().port,
    releasePublicKeySha256: "a".repeat(64), defaultWorkspace: f.root, allowedWorkspaces: [f.root], agents: [], autoUpdate: false });
  fs.writeFileSync(f.configPath, JSON.stringify(f.config));
  let owner, command;
  if (supervised) {
    const releaseRoot = path.join(f.root, "release");
    materializeCandidateRelease(releaseRoot, { headless: true });
    __test.writeCurrentRelease(f.configPath, path.join(releaseRoot, "rabi-agent.mjs"), "a".repeat(64));
    const launcher = __test.writeLauncher(f.configPath);
    const args = [launcher, "--config", f.configPath];
    const env = { ...process.env, APPDATA: f.root, USERPROFILE: f.root };
    owner = spawn(process.execPath, args, { env, windowsHide: true, stdio: ["ignore", "ignore", "inherit"] });
    command = async action => {
      const child = spawn(process.execPath, [...args, "--command", action], { env, windowsHide: true, stdio: ["ignore", "pipe", "inherit"] });
      let output = "";
      child.stdout.setEncoding("utf8");
      child.stdout.on("data", chunk => { output += chunk; });
      const code = await new Promise((resolve, reject) => { child.once("error", reject); child.once("close", resolve); });
      return { code, ...JSON.parse(output) };
    };
    t.after(async () => {
      if (owner.exitCode !== null) return;
      const closed = new Promise(resolve => owner.once("close", resolve));
      const stopper = spawn(process.execPath, [...args, "--stop"], { env, windowsHide: true, stdio: "ignore" });
      await new Promise(resolve => stopper.once("close", resolve));
      await closed;
    });
  }
  t.after(async () => {
    await f.runtime.stop();
    for (const socket of ws.clients) socket.terminate();
    await new Promise(resolve => ws.close(resolve)); server.closeAllConnections(); await new Promise(resolve => server.close(resolve));
    fs.rmSync(f.root, { recursive: true, force: true });
  });
  if (!supervised) f.runtime.start();
  await waitFor(() => (supervised || f.runtime.connected) && events.some(item => item.type === "hello"));
  const sendRequest = (params, operation = "terminal") => {
    const requestId = randomUUID(); sockets.at(-1).send(JSON.stringify({ type: "manageAgent", requestId, operation, params })); return requestId;
  };
  const responseFor = async requestId => { await waitFor(() => events.some(item => item.type === "managementResult" && item.requestId === requestId)); return events.find(item => item.type === "managementResult" && item.requestId === requestId); };
  return { ...f, events, sockets, handshakes, discoveryRequests, sendRequest, responseFor, command, rpc: async (params, operation) => {
    const reply = await responseFor(sendRequest(params, operation)); assert.equal(reply.error, undefined, JSON.stringify(reply)); return reply.result;
  }, nextGeneration() { identity = { ...identity, applicationGenerationId: "fixture-generation-two", managerInstanceId: "fixture-manager-two" }; },
    rejectOneUpgrade() { rejectUpgrade = true; }, rejectedUpgrades: () => rejectedUpgrades };
}

async function startUploadForHandoff(t) {
  const f = await temporaryManagerReconnectFixture(t);
  const data = Buffer.from("upload during node update"), uploadId = randomUUID();
  const sha256 = createHash("sha256").update(data).digest("hex");
  const target = path.join(f.root, "received.bin");
  const upload = (action, params = {}) => f.rpc({ action: "upload." + action, uploadId, ...params }, "computer");
  await upload("begin", { path: target, size: data.length, sha256 });
  assert.equal(f.runtime.computer.activeUploads(), 1);
  return { ...f, finish: async () => {
    await upload("write", { offset: 0, data: data.toString("base64"), sha256 });
    await upload("commit");
    assert.deepEqual(fs.readFileSync(target), data);
    assert.equal(f.runtime.computer.activeUploads(), 0);
  } };
}

test("handoff keeps the original connection serving the same upload until commit", { timeout: 15000 }, async t => {
  const f = await startUploadForHandoff(t), c = candidate(f.root);
  const timeout = f.runtime.timeout;
  let waiting = false;
  f.runtime.timeout = (key, fallback) => {
    if (key !== "agent.update.drain") return timeout(key, fallback);
    waiting = true;
    return 6000;
  };
  const update = f.runtime.handoffRelease(c.filename, "b".repeat(64));
  try {
    await waitFor(() => waiting);
    assert.deepEqual(c.events().map(event => event.type), ["prepared"]);
    await f.finish();
    await update;
    await waitFor(() => c.events().some(event => event.type === "updated"));
    assert.deepEqual(c.events().map(event => event.type), ["prepared", "activateCandidate", "commitCandidate", "updated"]);
  } finally {
    await update.catch(() => undefined);
  }
});

test("handoff timeout leaves the original upload and delivery owner usable without a pause", { timeout: 15000 }, async t => {
  const f = await startUploadForHandoff(t), c = candidate(f.root), socket = f.runtime.socket;
  const timeout = f.runtime.timeout;
  f.runtime.timeout = (key, fallback) => key === "agent.update.drain" ? 100 : timeout(key, fallback);
  const pause = t.mock.method(f.runtime.deliveryOwner, "pause");
  const resume = t.mock.method(f.runtime.deliveryOwner, "resume");
  await assert.rejects(f.runtime.handoffRelease(c.filename, "b".repeat(64)), /configured timeout/);
  assert.equal(f.runtime.socket, socket);
  assert.equal(f.runtime.connected, true);
  assert.equal(f.runtime.draining, false);
  assert.deepEqual(c.events().map(event => event.type), ["prepared"]);
  await f.finish();
  assert.equal(pause.mock.callCount(), 0);
  assert.equal(resume.mock.callCount(), 0);
});

test("SDK connects to a legacy Manager that rejects filtered discovery without losing its identity", async t => {
  const legacy = await temporaryManagerReconnectFixture(t, { legacyDiscovery: true });
  assert.deepEqual(legacy.discoveryRequests, [connectionHelp, "/api/agent/help"]);
  assert.deepEqual(legacy.handshakes, [{ generation: "fixture-generation-one", instance: "fixture-manager-one" }]);
});

test("filtered SDK discovery refuses authorization failures and an identity change on fallback", async () => {
  const identity = { applicationGenerationId: "fixture-generation", managerInstanceId: "fixture-manager" };
  for (const rejection of [{ statusCode: 401 }, { statusCode: 403 }, { statusCode: 404, identityChanged: true },
    { statusCode: 404, identityUnconfirmed: true }, { statusCode: 404, uncertain: true }, { statusCode: 404, noReplay: true }]) {
    const calls = [];
    const client = createApiCatalogClient({ discoveryOperationId: "manager.lan-agent.connect",
      request: async (_method, target) => {
        calls.push(target);
        return { ok: false, identity, body: '{"code":-1}', ...rejection };
      } });
    await assert.rejects(client.refresh(), /not confirmed/);
    assert.deepEqual(calls, [connectionHelp]);
  }
  const otherIdentity = { ...identity, managerInstanceId: "other-fixture-manager" };
  const calls = [];
  const client = createApiCatalogClient({ discoveryOperationId: "manager.lan-agent.connect",
    request: async (_method, target) => {
      calls.push(target);
      return target === connectionHelp ? { statusCode: 400, ok: false, body: '{"code":-1}', identity }
        : { statusCode: 200, ok: true, identity: otherIdentity, body: JSON.stringify(connectionCatalog(otherIdentity)) };
    } });
  await assert.rejects(client.refresh(), /different or unconfirmed Manager identity/);
  assert.deepEqual(calls, [connectionHelp, "/api/agent/help"]);
});

test("Manager reconnect preserves the real native terminal, ID and input receipts until explicit stop", { skip: process.platform !== "win32", timeout: 90000 }, async t => {
  const f = await temporaryManagerReconnectFixture(t), runtime = f.runtime;
  let closeAllCalls = 0, childCloses = 0, inputWrites = 0;
  const closeAll = runtime.terminals.closeAll.bind(runtime.terminals), write = runtime.terminals.write.bind(runtime.terminals);
  runtime.terminals.closeAll = () => { closeAllCalls++; return closeAll(); };
  runtime.terminals.write = (item, value) => { if (value.action === "input") inputWrites++; return write(item, value); };
  const terminalId = randomUUID(), opened = await f.rpc({ action: "open", terminalId, shell: "powershell", cwd: f.root });
  const item = runtime.terminals.sessions.get(terminalId); item.child.once("close", () => { childCloses++; });
  const firstInput = "[Console]::WriteLine('BEFORE_' + (40+2))\r";
  assert.equal((await f.rpc({ action: "input", terminalId, sequence: 1, data: firstInput })).nextInputSequence, 2);
  await waitFor(() => f.events.some(event => event.type === "terminalEvent" && event.event.data?.includes("BEFORE_42")));
  let releaseOldRead, oldReadStarted = false;
  const execute = runtime.terminals.execute.bind(runtime.terminals);
  runtime.terminals.execute = params => {
    if (params.action === "get" && !oldReadStarted) { oldReadStarted = true; return new Promise(resolve => { releaseOldRead = () => resolve(execute(params)); }); }
    return execute(params);
  };
  const oldReadId = f.sendRequest({ action: "get", terminalId }); await waitFor(() => oldReadStarted);
  f.nextGeneration(); f.sockets[0].close(1001, "Fixture Host generation switch");
  await waitFor(() => !runtime.connected && runtime.retryTimer);
  const offline = await execute({ action: "get", terminalId });
  assert.equal(offline.pid, opened.pid); assert.equal(offline.state, "running"); assert.equal(offline.nextInputSequence, 2);
  assert.equal((await execute({ action: "input", terminalId, sequence: 1, data: firstInput })).nextInputSequence, 2);
  await assert.rejects(execute({ action: "input", terminalId, sequence: 1, data: "different bytes" }), /conflict/);
  assert.equal(inputWrites, 1);
  const closedTransport = runtime.socket;
  runtime.socket = { readyState: WebSocket.CLOSED, bufferedAmount: 2 * 1024 * 1024 };
  runtime.terminals.emit({ terminalId, type: "output", data: "fixture offline output gap" });
  runtime.socket = closedTransport;
  assert.equal(item.state, "running", "stale closed transport backpressure cannot close a native session");
  await waitFor(() => runtime.connected && f.handshakes.length === 2);
  releaseOldRead(); await new Promise(resolve => setImmediate(resolve));
  assert.equal(f.events.some(event => event.requestId === oldReadId), false, "an old-channel response cannot disclose on the new channel");
  runtime.terminals.execute = execute;
  assert.deepEqual(f.handshakes.map(value => value.generation), ["fixture-generation-one", "fixture-generation-two"]);
  assert.equal(runtime.config.applicationGenerationId, "fixture-generation-two");
  const recovered = await f.rpc({ action: "get", terminalId });
  assert.equal(recovered.pid, opened.pid); assert.equal(recovered.state, "running"); assert.equal(recovered.nextInputSequence, 2);
  assert.equal(runtime.terminals.sessions.get(terminalId), item); assert.equal(closeAllCalls, 0); assert.equal(childCloses, 0);
  runtime.reconnect(); await waitFor(() => runtime.connected && f.handshakes.length === 3);
  assert.equal((await f.rpc({ action: "get", terminalId })).pid, opened.pid);
  assert.equal(closeAllCalls, 0); assert.equal(childCloses, 0);
  const secondInput = "[Console]::WriteLine('AFTER_' + (90+7))\r";
  assert.equal((await f.rpc({ action: "input", terminalId, sequence: 2, data: secondInput })).nextInputSequence, 3);
  await waitFor(() => f.events.some(event => event.type === "terminalEvent" && event.event.data?.includes("AFTER_97")));
  assert.equal(inputWrites, 2, "reconnect never replays native input");
  const stopping = runtime.stop(); assert.equal(runtime.stop(), stopping); await stopping; await item.closed;
  assert.equal(closeAllCalls, 1); assert.equal(childCloses, 1); assert.equal(item.state, "exited");
});

test("launcher reconnect keeps the busy worker and its native terminal across a Manager change", { skip: process.platform !== "win32", timeout: 90000 }, async t => {
  const f = await temporaryManagerReconnectFixture(t, { supervised: true });
  const terminalId = randomUUID();
  const opened = await f.rpc({ action: "open", terminalId, shell: "powershell", cwd: f.root });
  const input = "[Console]::WriteLine('BEFORE_' + (40+2)); Start-Sleep -Seconds 5; [Console]::WriteLine('AFTER_' + (90+7))\r";
  assert.equal((await f.rpc({ action: "input", terminalId, sequence: 1, data: input })).nextInputSequence, 2);
  const outputContains = marker => f.events.some(event => event.type === "terminalEvent" && event.event.data?.includes(marker));
  await waitFor(() => outputContains("BEFORE_42"));
  const before = await f.command("status");
  assert.equal(before.busy, true);
  assert.equal(before.canReconnect, true);
  assert.equal((await f.command("pause")).ok, false);
  assert.equal((await f.command("restart")).ok, false);
  f.nextGeneration();
  const reconnect = await f.command("reconnect");
  assert.equal(reconnect.ok, true);
  assert.equal(reconnect.workerPid, before.workerPid);
  await waitFor(() => f.handshakes.length === 2 && f.events.filter(item => item.type === "hello").length === 2);
  assert.equal(f.handshakes[1].generation, "fixture-generation-two");
  const state = await f.rpc({ action: "get", terminalId });
  assert.equal(state.terminalId, terminalId);
  assert.equal(state.pid, opened.pid);
  assert.equal(state.nextInputSequence, 2);
  assert.equal((await f.command("status")).workerPid, before.workerPid);
  await waitFor(() => outputContains("AFTER_97"));
});

test("registration retries missing authentication and hello replies without closing terminals or dropping a confirmed link", { timeout: 30000 }, async t => {
  let withhold;
  const f = await temporaryManagerReconnectFixture(t, { omitReply(type) {
    if (type !== withhold) return false;
    withhold = undefined;
    return true;
  } });
  const runtime = f.runtime;
  const timeout = runtime.timeout;
  runtime.timeout = (key, fallback) => key === "agent.client.request" ? 1000 : timeout(key, fallback);
  let terminalCloses = 0;
  const closeAll = runtime.terminals.closeAll.bind(runtime.terminals);
  runtime.terminals.closeAll = () => { terminalCloses++; return closeAll(); };
  for (const type of ["authenticate", "hello"]) {
    const before = f.handshakes.length;
    withhold = type;
    runtime.reconnect();
    await waitFor(() => !withhold && !runtime.connected);
    const waiting = f.sockets.at(-1);
    await waitFor(() => runtime.connected && f.handshakes.length === before + 2);
    assert.equal(waiting.readyState, WebSocket.CLOSED);
    assert.equal(runtime.retryTimer, null);
  }
  const confirmed = runtime.socket;
  await delay(1200);
  assert.equal(runtime.socket, confirmed);
  assert.equal(runtime.connected, true);
  assert.equal(terminalCloses, 0);
});

test("a node probes only after registration and ignores a retired channel deadline", { timeout: 10000 }, async t => {
  let holding = false;
  const f = await temporaryManagerReconnectFixture(t, { omitReply: type => holding && type === "hello" });
  const { runtime } = f, timeout = runtime.timeout;
  runtime.timeout = (key, fallback) => ({
    "agent.remote.connectionProbeInterval": 60, "agent.remote.connectionPongTimeout": 350
  })[key] ?? timeout(key, fallback);
  holding = true;
  runtime.reconnect();
  await waitFor(() => f.events.filter(msg => msg.type === "hello").length === 2);
  const pending = f.sockets.at(-1);
  let pings = 0;
  pending.on("ping", () => pings++);
  await delay(250);
  assert.equal(runtime.connected, false);
  assert.equal(pings, 0);
  holding = false;
  pending.send(JSON.stringify({ type: "connected" }));
  await waitFor(() => runtime.connected && pings >= 1);
  pending.pause();
  try {
    await delay(150);
    runtime.reconnect();
    await waitFor(() => runtime.connected && f.handshakes.length === 3);
    const replacement = runtime.socket;
    await delay(600);
    assert.equal(runtime.socket, replacement);
    assert.equal(runtime.connected, true);
    assert.equal(f.handshakes.length, 3);
  } finally { pending.resume(); }
});

test("a confirmed but silent connector reconnects without retiring the terminal owner", { timeout: 20000 }, async t => {
  const f = await temporaryManagerReconnectFixture(t), { runtime } = f;
  const timeout = runtime.timeout;
  runtime.timeout = (key, fallback) => ({
    "agent.remote.connectionProbeInterval": 80, "agent.remote.connectionPongTimeout": 400
  })[key] ?? timeout(key, fallback);
  const closeAll = t.mock.method(runtime.terminals, "closeAll");
  runtime.reconnect();
  await waitFor(() => runtime.connected && f.handshakes.length === 2);
  const stalled = f.sockets.at(-1);
  let pings = 0;
  stalled.on("ping", () => pings++);
  await waitFor(() => pings >= 2, 3000);
  assert.equal(f.handshakes.length, 2);
  stalled.pause();
  try {
    await waitFor(() => runtime.connected && f.handshakes.length === 3, 8000);
    assert.notEqual(f.sockets.at(-1), stalled);
    assert.equal(runtime.retryTimer, null);
    assert.equal(closeAll.mock.callCount(), 0);
  } finally { stalled.resume(); }
  const restored = runtime.socket;
  await delay(700);
  assert.equal(runtime.socket, restored);
  assert.equal(runtime.connected, true);
  assert.equal(f.handshakes.length, 3);
});

test("a failed reconnect retries without invoking or waiting for terminal cleanup", { timeout: 20000 }, async t => {
  const f = await temporaryManagerReconnectFixture(t), runtime = f.runtime;
  const closeAll = runtime.terminals.closeAll.bind(runtime.terminals); let cleanupCalls = 0;
  runtime.terminals.closeAll = () => { cleanupCalls++; return new Promise(() => {}); };
  try {
    f.rejectOneUpgrade(); f.sockets[0].close(1001, "Fixture transient disconnect");
    await waitFor(() => runtime.connected && f.handshakes.length === 2);
    assert.equal(f.rejectedUpgrades(), 1); assert.equal(cleanupCalls, 0);
    assert.equal(f.events.filter(event => event.type === "hello").length, 2);
  } finally { runtime.terminals.closeAll = closeAll; }
});

test("only a registered transport loss opens a brief recovery window", { timeout: 30000 }, async t => {
  const f = await temporaryManagerReconnectFixture(t);
  const runtime = f.runtime;
  const scheduled = [];
  const schedule = runtime.scheduleReconnect.bind(runtime);
  runtime.scheduleReconnect = (...args) => {
    scheduled.push(Boolean(runtime.recovery));
    schedule(...args);
  };
  for (const code of [1008, 4000, 1000, 1006]) {
    const n = f.handshakes.length;
    if (code === 1006) f.sockets.at(-1).terminate();
    else f.sockets.at(-1).close(code);
    await waitFor(() => runtime.connected && f.handshakes.length > n);
    assert.equal(runtime.recovery, null);
    assert.equal(runtime.retryTimer, null);
  }
  assert.deepEqual(scheduled, [false, false, false, true]);
});

test("only failure of the public transport can shorten a registered node's backoff", async t => {
  const config = { managerUrl: "http://127.0.0.1:1", managerGuid: "original", nodeId: "node", nodeCredential: "fixture" };
  const identity = { guid: "original", applicationGenerationId: "one", managerInstanceId: "one", protocolVersion: 1 };
  let reads = 0, discoveries = 0, failure;
  const empty = async () => { discoveries++; return null; };
  const unreachable = async (_url, init) => {
    reads++;
    assert.equal(init.headers.authorization, undefined);
    throw new TypeError("unreachable", { cause: { code: "ENETUNREACH" } });
  };
  await assert.rejects(__test.verifyNodeIdentity(config, unreachable, undefined, empty), error => {
    failure = error;
    return /Registered Manager is unreachable/.test(error.message);
  });
  assert.equal(reads, 1);
  assert.equal(discoveries, 1);
  for (const status of [401, 403]) {
    const rejected = async (url, init) => {
      if (url.endsWith("/.well-known/rabiroute-manager")) return Response.json({ code: 0, data: identity });
      assert.equal(init.headers.authorization, "Bearer fixture");
      return new Response(null, { status });
    };
    await assert.rejects(__test.verifyNodeIdentity(config, rejected, undefined, empty), /credential rejected/);
  }
  assert.equal(discoveries, 1);
  assert.equal(config.managerGuid, "original");
  assert.equal(config.nodeCredential, "fixture");

  t.mock.timers.enable({ apis: ["setTimeout"] });
  let attempts = 0;
  const runtime = Object.assign(Object.create(__test.RabiAgentRuntime.prototype), {
    publishDesktop() {}, connect() { attempts++; }, retryMs: 4000,
    recovery: { until: performance.now() + 20000 }
  });
  // A completed discovery consumed three seconds of a four-second period.
  runtime.scheduleReconnect(failure, performance.now() - 3000);
  runtime.scheduleReconnect(failure, performance.now());
  t.mock.timers.tick(999);
  assert.equal(attempts, 0);
  t.mock.timers.tick(1);
  assert.equal(attempts, 1);
  runtime.recovery.until = performance.now() - 1;
  for (const ms of [8000, 16000, 30000, 30000]) {
    const previous = attempts;
    runtime.scheduleReconnect(failure, performance.now() - 3000);
    assert.equal(runtime.recovery, null);
    t.mock.timers.tick(ms - 1);
    assert.equal(attempts, previous);
    t.mock.timers.tick(1);
    assert.equal(attempts, previous + 1);
  }
});
