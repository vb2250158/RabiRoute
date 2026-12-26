import assert from "node:assert/strict";
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import WebSocket from "ws";
import { createHash, randomUUID } from "node:crypto";
import { once } from "node:events";
import { configureTimeouts, readTimeoutOverrides, getTimeoutMs } from "../shared/timeoutSettings.js";
import { LanAgentRegistry, LanAgentNodeNameConflictError, type LanAgentTask } from "./lanAgentRegistry.js";
import { agentInstanceDisplayName } from "../shared/agentInstance.js";
import { LanAgentAuthority } from "./lanAgentAuthority.js";

type ConnectedClient = {
  socket: WebSocket;
  messages: Array<Record<string, unknown>>;
  waitFor: (type: string) => Promise<Record<string, unknown>>;
};

test("authenticated connect advertises current release content without creating a task", async () => {
  const statePath = temporaryStatePath();
  const observed: string[] = [];
  const registry = new LanAgentRegistry({ statePath, currentRelease: nodeId => {
    observed.push(nodeId); return { version: "0.1.0", releaseDigest: (nodeId === "alpha" ? "a" : "b").repeat(64) };
  } });
  const server = http.createServer();
  registry.attach(server, { enabled: () => true, getToken: () => "fixture" });
  const port = await listen(server);
  let client: ConnectedClient | undefined;
  let other: ConnectedClient | undefined;
  try {
    client = await connectNode(port, "fixture", "alpha");
    assert.deepEqual((await client.waitFor("connected")).release, { version: "0.1.0", releaseDigest: "a".repeat(64) });
    other = await connectNode(port, "fixture", "beta");
    assert.deepEqual((await other.waitFor("connected")).release, { version: "0.1.0", releaseDigest: "b".repeat(64) });
    assert.deepEqual(observed, ["alpha", "beta"]);
    assert.equal(registry.listTasks().length, 0);
  } finally {
    client?.socket.close(); other?.socket.close(); registry.close(); await closeServer(server);
    fs.rmSync(path.dirname(statePath), { recursive: true, force: true });
  }
});

test("heartbeats refresh live presence without rewriting the task registry and shutdown retains the latest observation", async t => {
  const statePath = temporaryStatePath();
  const registry = new LanAgentRegistry({ statePath });
  const server = http.createServer();
  registry.attach(server, { enabled: () => true, getToken: () => "fixture" });
  const port = await listen(server);
  let client: ConnectedClient | undefined;
  let closed = false;
  try {
    client = await connectNode(port, "fixture", "alpha");
    const original = fs.readFileSync(statePath, "utf8");
    const start = Date.parse(registry.getNode("alpha")!.lastSeenAt!);
    t.mock.timers.enable({ apis: ["Date"], now: start });
    for (let beat = 1; beat <= 4; beat++) {
      t.mock.timers.tick(15_000);
      client.socket.send(JSON.stringify({ type: "heartbeat" }));
      // A pong on the same socket follows processing of the preceding frame.
      const pong = once(client.socket, "pong");
      client.socket.ping();
      await pong;
      assert.equal(registry.getNode("alpha")?.lastSeenAt, new Date(start + beat * 15_000).toISOString());
      assert.equal(registry.listNodes()[0].connected, true);
    }
    assert.equal(client.messages.some(message => message.type === "error"), false);
    assert.equal(fs.readFileSync(statePath, "utf8"), original);
    registry.close();
    closed = true;
    const restored = new LanAgentRegistry({ statePath });
    try {
      assert.equal(restored.listNodes()[0].connected, false);
      assert.equal(restored.getNode("alpha")?.lastSeenAt, new Date(start + 60_000).toISOString());
    } finally { restored.close(); }
  } finally {
    client?.socket.close();
    if (!closed) registry.close();
    await closeServer(server);
    fs.rmSync(path.dirname(statePath), { recursive: true, force: true });
  }
});

test("node aliases persist offline and survive connector reconnects without changing Agent identities", async () => {
  const statePath = temporaryStatePath();
  const registry = new LanAgentRegistry({ statePath });
  const readyInstances: string[] = [];
  const unsubscribe = registry.onInstanceReady(instanceId => readyInstances.push(instanceId));
  const server = http.createServer();
  registry.attach(server, { enabled: () => true, getToken: () => "fixture" });
  const port = await listen(server);
  let client: ConnectedClient | undefined;
  try {
    const agents = [{ agentId: "first", name: "Worker", provider: "codex-desktop", enabled: true }];
    client = await connectNode(port, "fixture", "alpha", agents);
    const closed = new Promise<void>(resolve => client!.socket.once("close", () => resolve()));
    client.socket.close();
    await closed;
    registry.setNodeName("alpha", "  Build computer  ", "");
    assert.equal(registry.listInstances()[1]?.name, "Build computer");
    assert.equal(registry.listNodes()[0]?.connected, false);
    const lastSeenAt = registry.getNode("alpha")?.lastSeenAt;
    assert.ok(lastSeenAt);
    assert.equal((await registry.listComputers()).computers.find(row => row.instanceId === "alpha")?.lastSeenAt, lastSeenAt);
    assert.throws(() => registry.setNodeName("alpha", "Other", ""), LanAgentNodeNameConflictError);
    for (const value of [42, "x".repeat(81), "multi\nline"]) {
      assert.throws(() => registry.setNodeName("alpha", value, "Build computer"));
    }
    assert.throws(() => registry.setNodeName("missing", "Other", ""));
    const restored = new LanAgentRegistry({ statePath });
    assert.equal(restored.listInstances()[1]?.name, "Build computer");
    assert.equal(restored.listInstances()[1]?.lastSeenAt, lastSeenAt);
    restored.close();
    client = await connectNode(port, "fixture", "alpha", agents);
    assert.deepEqual(readyInstances, ["alpha", "alpha"]);
    assert.equal(registry.listInstances()[1]?.name, "Build computer");
    assert.deepEqual(registry.listInstances()[1]?.agents.map(({ agentId, name, provider, enabled }) => ({ agentId, name, provider, enabled })), agents);
    assert.equal(registry.listInstances()[1]?.instanceId, "alpha");
    registry.setNodeName("alpha", " ", "Build computer");
    assert.equal(registry.listInstances()[1]?.name, undefined);
    assert.equal(JSON.parse(fs.readFileSync(statePath, "utf8")).nodes[0].name, undefined);
  } finally {
    unsubscribe();
    client?.socket.close(); registry.close(); await closeServer(server);
    fs.rmSync(path.dirname(statePath), { recursive: true, force: true });
  }
});

test("reported computer names survive reload, follow OS renames and never overwrite aliases", async () => {
  const statePath = temporaryStatePath();
  const registry = new LanAgentRegistry({ statePath });
  const server = http.createServer();
  registry.attach(server, { enabled: () => true, getToken: () => "fixture" });
  const port = await listen(server);
  let client: ConnectedClient | undefined;
  try {
    client = await connectNode(port, "fixture", "alpha", [], "explicit-session-v1", "  Workstation-A  ");
    assert.equal(agentInstanceDisplayName(registry.listInstances()[1]!), "Workstation-A");
    assert.equal(registry.getNode("alpha")?.name, undefined);
    registry.setNodeName("alpha", "My build machine", "");
    client.socket.close();
    await new Promise<void>(resolve => client!.socket.once("close", resolve));
    client = await connectNode(port, "fixture", "alpha", [], "explicit-session-v1", "Workstation-B");
    assert.equal(agentInstanceDisplayName(registry.listInstances()[1]!), "My build machine");
    assert.equal(registry.listInstances()[1]?.hostname, "Workstation-B");
    registry.setNodeName("alpha", "", "My build machine");
    assert.equal(agentInstanceDisplayName(registry.listInstances()[1]!), "Workstation-B");
    const restored = new LanAgentRegistry({ statePath });
    assert.equal(agentInstanceDisplayName(restored.listInstances()[1]!), "Workstation-B");
    assert.equal(restored.listInstances()[1]?.connected, false);
    restored.close();
    client.socket.close();
    await new Promise<void>(resolve => client!.socket.once("close", resolve));
    client = await connectNode(port, "fixture", "alpha");
    assert.equal(agentInstanceDisplayName(registry.listInstances()[1]!), "Workstation-B");
    assert.equal(agentInstanceDisplayName({ instanceId: "legacy-offline" }), "legacy-offline");
  } finally {
    client?.socket.close(); registry.close(); await closeServer(server);
    fs.rmSync(path.dirname(statePath), { recursive: true, force: true });
  }
});

test("instance identity survives restart and management replies stay on their authenticated connection", async () => {
  const statePath = temporaryStatePath();
  const registry = new LanAgentRegistry({ statePath });
  const server = http.createServer();
  registry.attach(server, { enabled: () => true, getToken: () => "fixture" });
  const port = await listen(server);
  let alpha: ConnectedClient | undefined;
  let beta: ConnectedClient | undefined;
  try {
    const agents = [{ agentId: "first", name: "Agent", provider: "codex-desktop", enabled: true }];
    alpha = await connectNode(port, "fixture", "alpha", agents);
    beta = await connectNode(port, "fixture", "beta", agents);
    assert.equal(registry.listInstances()[0]?.local, true);
    assert.equal(registry.listInstances()[1]?.agents[0]?.agentId, "first");
    const pending = registry.manageAgent("alpha", "scan", {});
    const request = await alpha.waitFor("manageAgent");
    beta.socket.send(JSON.stringify({ type: "managementResult", requestId: request.requestId, result: "wrong-owner" }));
    alpha.socket.send(JSON.stringify({ type: "managementResult", requestId: request.requestId, result: "right-owner" }));
    assert.equal(await pending, "right-owner");
    const restored = new LanAgentRegistry({ statePath });
    assert.equal(restored.localInstanceId, registry.localInstanceId);
    restored.close();
    const disconnected = registry.manageAgent("alpha", "scan", {});
    alpha.socket.close();
    await assert.rejects(disconnected, /disconnected/);
  } finally {
    alpha?.socket.close(); beta?.socket.close(); registry.close();
    await closeServer(server);
    fs.rmSync(path.dirname(statePath), { recursive: true, force: true });
  }
});

test("node credentials authenticate the computer and its single instance switch gates execution", async () => {
  const statePath = temporaryStatePath();
  let credentialValid = true;
  let enabled = false;
  const registry = new LanAgentRegistry({ statePath,
    nodeEnabled: () => enabled,
    authenticateNode: token => credentialValid && token === "node-fixture" ? { nodeId: "alpha" } : null,
  });
  const server = http.createServer();
  registry.attach(server, { enabled: () => true, getToken: () => "admin-fixture" });
  const port = await listen(server);
  let client: ConnectedClient | undefined;
  try {
    client = await connectNode(port, "node-fixture", "alpha", [{ agentId: "first", name: "Worker", provider: "codex-desktop", enabled: true }]);
    assert.equal(registry.listInstances()[1]?.enabled, false);
    assert.throws(() => registry.assignTask({ nodeId: "alpha", agentId: "first", targetAgent: "codex-desktop", threadId: "explicit-thread", message: "fixture" }), /disabled/);
    enabled = true;
    assert.equal(registry.listInstances()[1]?.agents[0]?.enabled, true);
    assert.doesNotThrow(() => registry.assignTask({ nodeId: "alpha", targetAgent: "codex-desktop", threadId: "explicit-thread", message: "fixture" }));
    const closed = new Promise<void>(resolve => client!.socket.once("close", () => resolve()));
    credentialValid = false;
    client.socket.send(JSON.stringify({ type: "heartbeat" }));
    await closed;
  } finally {
    client?.socket.close(); registry.close(); await closeServer(server);
    fs.rmSync(path.dirname(statePath), { recursive: true, force: true });
  }
});

test("backend catalogs never register sessions or change computer authority", async () => {
 const statePath=temporaryStatePath(); const authority=new LanAgentAuthority({statePath:path.join(path.dirname(statePath),"authority.json")});
 const credential=authority.enroll(authority.issueBootstrapTicket().ticket,"alpha");const registry=new LanAgentRegistry({statePath,authenticateNode:token=>authority.authenticate(token)});const server=http.createServer();registry.attach(server,{enabled:()=>true,getToken:()=>"unused"});const port=await listen(server);
 let client:ConnectedClient|undefined;
 try {client=await connectNode(port,credential.token,"alpha",[{agentId:"backend",name:"Backend",provider:"dsh",sessionId:"old-session",enabled:true}]);
 assert.equal(registry.getInstanceAgent("alpha","backend")?.sessionId,undefined);assert.deepEqual(authority.getSnapshot().nodes,[{nodeId:"alpha",enabled:true}]);
 const task=registry.assignTask({nodeId:"alpha",targetAgent:"dsh",threadId:"unregistered-session",message:"fixture"});await client.waitFor("assignTask");assert.equal(task.threadId,"unregistered-session");
 client.socket.send(JSON.stringify({type:"agentCatalog",agents:[]}));client.socket.send(JSON.stringify({type:"not-supported"}));await client.waitFor("error");
 assert.ok(authority.authenticate(credential.token));assert.equal(registry.listInstances()[1]?.agents.length,0);
 }finally{client?.socket.close();registry.close();await closeServer(server);fs.rmSync(path.dirname(statePath),{recursive:true,force:true});}
});

function temporaryStatePath(): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "rabiroute-lan-agent-registry-"));
  return path.join(root, "state.json");
}

test("bad registry rows retain original bytes and identities while a healthy node works and reloads", async () => {
  const statePath = temporaryStatePath();
  const badNode = { nodeId: "damaged", version: "0.1.0", platform: "win32", agents: [null] };
  const badTask = { taskId: "broken-task", nodeId: "alpha", idempotencyKey: "reserved-key", status: "unknown", original: "keep me" };
  const badReceipt = { taskId: "broken-result", nodeId: "alpha", idempotencyKey: "reserved-result", eventId: "reserved-event", resultHash: "bad" };
  const original = JSON.stringify({ schemaVersion: 2, nodes: [null, badNode], tasks: [null, badTask], resultReceipts: [null, badReceipt] }, null, 3);
  fs.writeFileSync(statePath, original);
  const registry = new LanAgentRegistry({ statePath });
  const backups = () => fs.readdirSync(path.dirname(statePath)).filter(name => name.includes(".before-record-isolation-"));
  assert.equal(backups().length, 1); assert.equal(fs.readFileSync(path.join(path.dirname(statePath), backups()[0]), "utf8"), original);
  assert.equal(registry.storageDiagnostics().length, 6);
  const server = http.createServer(); registry.attach(server, { enabled: () => true, getToken: () => "fixture" }); const port = await listen(server);
  let healthy: ConnectedClient | undefined, damaged: ConnectedClient | undefined;
  try {
    damaged = await connectNode(port, "fixture", "damaged", undefined, "explicit-session-v1", undefined, "error");
    assert.match(String((await damaged.waitFor("error")).error), /identity is isolated/);
    assert.equal(registry.getNode("damaged"), undefined);
    healthy = await connectNode(port, "fixture", "alpha");
    const input = { nodeId: "alpha", targetAgent: "codex-desktop", threadId: "exact-session", message: "normal", taskId: "fresh", idempotencyKey: "fresh-key" };
    for (const conflicting of [{ taskId: "broken-task" }, { taskId: " broken-task " }, { idempotencyKey: " reserved-key " }, { taskId: "broken-result" }]) {
      assert.throws(() => registry.assignTask({ ...input, ...conflicting }), /evidence is isolated/);
    }
    const task = registry.assignTask(input); await healthy.waitFor("assignTask");
    healthy.socket.send(JSON.stringify({ type: "taskResult", taskId: task.taskId, eventId: "reserved-event", status: "completed", summary: "done" }));
    assert.match(String((await healthy.waitFor("error")).error), /result evidence is isolated/);
    assert.equal(healthy.messages.some(message => message.type === "resultAck"), false);
    healthy.socket.send(JSON.stringify({ type: "taskResult", taskId: task.taskId, eventId: "fresh-event", status: "completed", summary: "done" }));
    await healthy.waitFor("resultAck");
    const saved = JSON.parse(fs.readFileSync(statePath, "utf8"));
    assert.deepEqual(saved.nodes.slice(-2), [null, badNode]); assert.deepEqual(saved.tasks.slice(-2), [null, badTask]);
    assert.deepEqual(saved.resultReceipts.slice(-2), [null, badReceipt]);
    const restored = new LanAgentRegistry({ statePath });
    try {
      assert.equal(restored.assignTask(input).status, "completed");
      assert.equal(restored.getNode("alpha")?.connected, false);
      assert.throws(() => restored.assignTask({ ...input, taskId: "broken-result", idempotencyKey: "new" }), /evidence is isolated/);
    } finally { restored.close(); }
    assert.equal(backups().length, 1, "unchanged isolated records retain one original snapshot across healthy writes/restarts");
    assert.equal(fs.readFileSync(path.join(path.dirname(statePath), backups()[0]), "utf8"), original);
  } finally {
    healthy?.socket.close(); damaged?.socket.close(); registry.close(); await closeServer(server);
    fs.rmSync(path.dirname(statePath), { recursive: true, force: true });
  }
});

test("duplicate scopes, result events and inconsistent task receipts isolate their complete identity group", () => {
  const statePath = temporaryStatePath(), now = new Date().toISOString();
  const task = (taskId: string, key = taskId): LanAgentTask => ({ taskId, nodeId: "alpha", idempotencyKey: key,
    targetAgent: "codex-desktop", threadId: "session", message: "original", status: "completed", result: "done", createdAt: now, updatedAt: now });
  const hash = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
  const receipt = (value: LanAgentTask, eventId?: string) => ({ taskId: value.taskId, nodeId: value.nodeId, idempotencyKey: value.idempotencyKey,
    status: value.status, createdAt: now, updatedAt: now,
    assignmentHash: hash({ targetAgent: value.targetAgent, threadId: value.threadId, message: value.message }),
    resultHash: hash({ status: value.status, result: value.result }), ...(eventId ? { eventId, payloadHash: "a".repeat(64) } : {}) });
  const healthy = task("healthy"), a = task("scope-a", "shared"), b = task("scope-b", "shared"), c = task("event-a"), d = task("event-b"), mismatch = task("mismatch");
  const rawTasks = [healthy, a, b, c, d, mismatch], rawReceipts = [receipt(healthy), receipt(a), receipt(b), receipt(c, "same-event"), receipt(d, "same-event"), { ...receipt(mismatch), assignmentHash: "b".repeat(64) }];
  fs.writeFileSync(statePath, JSON.stringify({ schemaVersion: 2, nodes: [], tasks: rawTasks, resultReceipts: rawReceipts }));
  let registry = new LanAgentRegistry({ statePath });
  try {
    assert.deepEqual(registry.listTasks().map(value => value.taskId), ["healthy"]);
    for (const item of [a, b, c, d, mismatch]) assert.throws(() => registry.assignTask(item), /evidence is isolated/);
    assert.equal(registry.assignTask(healthy).taskId, "healthy");
    registry.close(); registry = new LanAgentRegistry({ statePath });
    assert.deepEqual(registry.listTasks().map(value => value.taskId), ["healthy"]);
    const stored = JSON.parse(fs.readFileSync(statePath, "utf8"));
    for (const row of rawTasks) assert.ok(stored.tasks.some((value: unknown) => JSON.stringify(value) === JSON.stringify(row)));
    for (const row of rawReceipts) assert.ok(stored.resultReceipts.some((value: unknown) => JSON.stringify(value) === JSON.stringify(row)));
  } finally { registry.close(); fs.rmSync(path.dirname(statePath), { recursive: true, force: true }); }
});

function listen(server: http.Server): Promise<number> {
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      server.off("error", reject);
      const address = server.address();
      if (!address || typeof address === "string") return reject(new Error("test server did not return a TCP port"));
      resolve(address.port);
    });
  });
}

function closeServer(server: http.Server): Promise<void> {
  return new Promise(resolve => server.close(() => resolve()));
}

async function connectNode(port: number, token: string, nodeId: string, agents?: Array<Record<string, unknown>>, taskTargeting: string | null = "explicit-session-v1", hostname?: string, helloReply = "connected", socketOptions: WebSocket.ClientOptions = {}, agentPresence?: unknown): Promise<ConnectedClient> {
  const socket = new WebSocket(`ws://127.0.0.1:${port}/api/lan-agent/connect`, socketOptions);
  const messages: Array<Record<string, unknown>> = [];
  const waiters = new Map<string, Array<(message: Record<string, unknown>) => void>>();
  const waitFor = (type: string): Promise<Record<string, unknown>> => new Promise((resolve, reject) => {
    const existing = messages.find(message => message.type === type);
    if (existing) return resolve(existing);
    const timer = setTimeout(() => reject(new Error(`timed out waiting for ${type}`)), getTimeoutMs("agent.remote.authentication", 10_000));
    const queued = waiters.get(type) ?? [];
    queued.push(message => { clearTimeout(timer); resolve(message); });
    waiters.set(type, queued);
  });
  socket.on("message", value => {
    const message = JSON.parse(value.toString()) as Record<string, unknown>;
    messages.push(message);
    const pending = waiters.get(String(message.type ?? ""));
    waiters.delete(String(message.type ?? ""));
    pending?.forEach(resolve => resolve(message));
  });
  await new Promise<void>((resolve, reject) => { socket.once("open", () => resolve()); socket.once("error", reject); });
  socket.send(JSON.stringify({ type: "authenticate", token }));
  await waitFor("authenticated");
  socket.send(JSON.stringify({ type: "hello", node: { nodeId, hostname, version: "0.1.0", platform: "win32-x64", agentTypes: [...new Set(["codex-desktop", ...(agents ?? []).map(agent => agent.provider)])], allowedWorkspaces: ["C:/work"], agents, taskTargeting, agentPresence } }));
  await waitFor(helloReply);
  return { socket, messages, waitFor };
}

test("node installation evidence belongs to the current live catalog, not its persisted agents", async t => {
  const statePath = temporaryStatePath();
  const registry = new LanAgentRegistry({ statePath });
  const server = http.createServer();
  registry.attach(server, { enabled: () => true, getToken: () => 'fixture' });
  const port = await listen(server);
  const first = { agentId: 'one', provider: 'codex' }, second = { agentId: 'two', provider: 'codex' };
  const disabled = { agentId: 'disabled', provider: 'codex', enabled: false };
  const agents = [first, second, disabled];
  const expected = { version: 1, verified: [first] };
  const evidence = () => registry.listInstances()[1]?.agentPresence;
  let client: ConnectedClient | undefined;
  try {
    client = await connectNode(port, 'fixture', 'alpha', agents, undefined, undefined, 'connected', {}, {
      version: 1, verified: [null, disabled, { ...first, arbitrary: 'discard' }, first, { ...second, provider: 'codex-desktop' }, { ...first, agentId: 'other' }]
    });
    assert.deepEqual(evidence(), expected);
    evidence()!.verified.pop();
    assert.deepEqual(evidence(), expected);
    assert.equal(registry.listInstances()[1]?.agents.length, 3);
    assert.equal(Object.hasOwn(registry.listNodes()[0]!, 'agentPresence'), false);
    assert.equal(fs.readFileSync(statePath, 'utf8').includes('agentPresence'), false);
    const catalog = async (agentPresence?: unknown) => {
      const changed = new Promise<void>(resolve => {
        const off = registry.onDeliveryRecoveryEvent(() => { off(); resolve(); });
      });
      client!.socket.send(JSON.stringify({ type: 'agentCatalog', agents, agentPresence }));
      await changed;
    };
    await catalog();
    assert.equal(evidence(), undefined);
    await catalog({ version: 1, verified: [] });
    assert.deepEqual(evidence(), { version: 1, verified: [] });
    await catalog({ version: 2, verified: [first] });
    assert.equal(evidence(), undefined);
    await catalog(expected);
    assert.deepEqual(evidence(), expected);
    let wakeups = 0;
    const unsubscribe = registry.onDeliveryRecoveryEvent(() => { wakeups++; });
    const refresh = async (extra: Record<string, unknown> = {}) => {
      client!.socket.send(JSON.stringify({ type: 'agentCatalog', presenceOnly: true, agentPresence: expected, ...extra }));
      client!.socket.ping();
      await once(client!.socket, 'pong');
    };
    await refresh({ agents: [second] });
    assert.equal(evidence(), undefined);
    assert.equal(registry.listInstances()[1]?.agents.length, 3);
    await refresh({ agentPresence: { version: 1, verified: [disabled, { ...first, provider: 'dsh' }] } });
    assert.deepEqual(evidence(), { version: 1, verified: [] });
    await refresh();
    assert.deepEqual(evidence(), expected);
    unsubscribe();
    assert.equal(wakeups, 0);
    const later = performance.now() + 100_001;
    const clock = t.mock.method(performance, 'now', () => later);
    assert.equal(evidence(), undefined);
    clock.mock.restore();
    await catalog(expected);
    assert.deepEqual(evidence(), expected);
    client = await connectNode(port, 'fixture', 'alpha', agents);
    assert.equal(evidence(), undefined);
    await catalog(expected);
    assert.deepEqual(evidence(), expected);
    client.socket.close();
    await once(client.socket, 'close');
    assert.equal(evidence(), undefined);
  } finally {
    client?.socket.close(); registry.close(); await closeServer(server);
    fs.rmSync(path.dirname(statePath), { recursive: true, force: true });
  }
});

test("LAN Agent registry authenticates, persists state, routes updates, and protects task ownership", async () => {
  const statePath = temporaryStatePath();
  const root = path.dirname(statePath);
  const registry = new LanAgentRegistry({ statePath });
  const server = http.createServer((_request, response) => response.end("ok"));
  const detach = registry.attach(server, { enabled: () => true, getToken: () => "lan-token" });
  const port = await listen(server);
  let alpha: ConnectedClient | undefined;
  let beta: ConnectedClient | undefined;
  try {
    const invalid = new WebSocket(`ws://127.0.0.1:${port}/api/lan-agent/connect`);
    await new Promise<void>((resolve, reject) => { invalid.once("open", resolve); invalid.once("error", reject); });
    invalid.send(JSON.stringify({ type: "authenticate", token: "wrong-token" }));
    await new Promise<void>(resolve => invalid.once("close", () => resolve()));

    alpha = await connectNode(port, "lan-token", "node-alpha", [{ agentId: "worker", name: "Worker", provider: "codex-desktop", enabled: true }]);
    assert.deepEqual(registry.listNodes().map(node => node.nodeId), ["node-alpha"]);
    const update = registry.requestUpdate("node-alpha", "0.2.0");
    assert.equal(update.updateState, "requested");
    assert.equal((await alpha.waitFor("updateAvailable")).version, "0.2.0");

    const task = registry.assignTask({ nodeId: "node-alpha", agentId: "worker", targetAgent: "codex-desktop", threadId: "explicit-thread", message: "Inspect the workspace", cwd: "C:/work", idempotencyKey: "task-key" });
    assert.equal(task.status, "delivered");
    assert.throws(() => registry.assignTask({ nodeId: "node-alpha", agentId: "worker", targetAgent: "codex-desktop", threadId: "explicit-thread", message: "Different payload", cwd: "C:/work", idempotencyKey: "task-key" }), /different message/);
    assert.throws(() => registry.assignTask({ nodeId: "node-alpha", agentId: "worker", targetAgent: "codex-desktop", threadId: "other-thread", message: "Inspect the workspace", cwd: "C:/work", idempotencyKey: "task-key" }), /different message/);
    await assert.rejects(registry.waitForTaskAcceptance(task.taskId, 5), /not confirmed/);
    assert.equal(((await alpha.waitFor("assignTask")).task as { taskId?: unknown } | undefined)?.taskId, task.taskId);
    alpha.socket.send(JSON.stringify({ type: "ackTask", taskId: task.taskId }));
    await new Promise(resolve => setTimeout(resolve, 20));
    assert.equal(registry.listTasks()[0]?.status, "acknowledged");
    const accepted = registry.waitForTaskAcceptance(task.taskId);
    alpha.socket.send(JSON.stringify({ type: "progress", taskId: task.taskId, summary: "owner accepted" }));
    assert.equal((await accepted).status, "progress");

    beta = await connectNode(port, "lan-token", "node-beta", [{ agentId: "worker", name: "Old connector", provider: "codex-desktop", enabled: true }], null);
    assert.throws(() => registry.assignTask({ nodeId: "node-beta", agentId: "worker", targetAgent: "codex-desktop", threadId: "explicit-thread", message: "must not fall back" }), /Upgrade.*explicit-session-v1/);
    assert.equal(registry.listTasks().length, 1);
    assert.equal(registry.requestUpdate("node-beta", "0.2.3").targetVersion, "0.2.3");
    beta.socket.send(JSON.stringify({ type: "taskResult", taskId: task.taskId, status: "completed", summary: "not allowed" }));
    await beta.waitFor("error");
    assert.equal(registry.listTasks().find(item => item.taskId === task.taskId)?.status, "progress");

    alpha.socket.send(JSON.stringify({ type: "taskResult", taskId: task.taskId, status: "completed", summary: "done" }));
    await new Promise(resolve => setTimeout(resolve, 20));
    assert.equal(registry.listTasks().find(item => item.taskId === task.taskId)?.status, "completed");
    alpha.socket.send(JSON.stringify({ type: "updateResult", status: "updating" }));
    await new Promise(resolve => setTimeout(resolve, 20));
    assert.equal(registry.listNodes().find(node => node.nodeId === "node-alpha")?.updateState, "updating");
    alpha.socket.send(JSON.stringify({ type: "updateResult", status: "updated" }));
    await new Promise(resolve => setTimeout(resolve, 20));
    assert.equal(registry.listNodes().find(node => node.nodeId === "node-alpha")?.updateState, "updated");

    const restored = new LanAgentRegistry({ statePath });
    assert.equal(restored.listNodes().find(node => node.nodeId === "node-alpha")?.connected, false);
    assert.equal(restored.listTasks().find(item => item.taskId === task.taskId)?.status, "completed");
    restored.close();
  } finally {
    alpha?.socket.close();
    beta?.socket.close();
    detach();
    registry.close();
    await closeServer(server);
    fs.rmSync(root, { recursive: true, force: true });
  }
});

function waitForMessageCount(client: ConnectedClient, type: string, count: number): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const cleanup = () => { clearTimeout(timer); client.socket.off("message", check); };
    const check = () => {
      const messages = client.messages.filter(message => message.type === type);
      if (messages.length >= count) { cleanup(); resolve(messages[count - 1]); }
    };
    const timer = setTimeout(() => { cleanup(); reject(new Error(`Timed out waiting for ${type} #${count}`)); }, 2_000);
    client.socket.on("message", check); check();
  });
}

test("task results ACK only a persisted result and deduplicate across reconnects and Manager restarts", async () => {
  const statePath = temporaryStatePath();
  let registry = new LanAgentRegistry({ statePath });
  let server = http.createServer();
  registry.attach(server, { enabled: () => true, getToken: () => "fixture" });
  let port = await listen(server);
  let alpha: ConnectedClient | undefined; let beta: ConnectedClient | undefined;
  try {
    alpha = await connectNode(port, "fixture", "alpha");
    beta = await connectNode(port, "fixture", "beta");
    const task = registry.assignTask({ nodeId: "alpha", targetAgent: "codex-desktop", threadId: "exact-session", message: "Fixture task", idempotencyKey: "stable-assignment" });
    await alpha.waitFor("assignTask");
    let changed = 0; registry.onDeliveryRecoveryEvent(() => changed++);
    const result = { type: "taskResult", eventId: "stable-result-event", taskId: task.taskId, status: "completed", summary: "e".repeat(12_001) };
    alpha.socket.send(JSON.stringify(result));
    assert.deepEqual(await alpha.waitFor("resultAck"), { type: "resultAck", eventId: result.eventId, taskId: task.taskId });
    const accepted = registry.listTasks()[0];
    const committedFile = fs.readFileSync(statePath, "utf8");
    const persisted = JSON.parse(committedFile);
    assert.equal(persisted.tasks[0].status, "completed");
    assert.equal(persisted.resultReceipts[0].eventId, result.eventId);
    assert.equal(accepted.result?.length, 12_000);
    assert.equal(changed, 1);
    alpha.socket.send(JSON.stringify(result));
    await waitForMessageCount(alpha, "resultAck", 2);
    assert.equal(JSON.stringify(registry.listTasks()[0]), JSON.stringify(accepted));
    assert.equal(fs.readFileSync(statePath, "utf8"), committedFile);
    assert.equal(changed, 1);
    alpha.socket.send(JSON.stringify({ type: "progress", taskId: task.taskId, summary: "late progress" }));
    alpha.socket.send(JSON.stringify({ type: "ackTask", taskId: task.taskId }));
    alpha.socket.send(JSON.stringify({ ...result, summary: "e".repeat(12_000) + "changed beyond display cutoff" }));
    assert.match(String((await alpha.waitFor("error")).error), /conflicts/);
    assert.equal(JSON.stringify(registry.listTasks()[0]), JSON.stringify(accepted));
    assert.equal(changed, 1);
    beta.socket.send(JSON.stringify({ ...result, nodeId: "alpha" }));
    assert.match(String((await beta.waitFor("error")).error), /does not own/);
    assert.equal(beta.messages.filter(message => message.type === "resultAck").length, 0);
    const closed = new Promise<void>(resolve => alpha!.socket.once("close", () => resolve()));
    alpha.socket.close(); await closed;
    alpha = await connectNode(port, "fixture", "alpha");
    alpha.socket.send(JSON.stringify(result)); await alpha.waitFor("resultAck");
    assert.equal(JSON.stringify(registry.listTasks()[0]), JSON.stringify(accepted));
    alpha.socket.close(); beta.socket.close(); registry.close(); await closeServer(server);
    alpha = undefined; beta = undefined;
    registry = new LanAgentRegistry({ statePath }); server = http.createServer();
    registry.attach(server, { enabled: () => true, getToken: () => "fixture" }); port = await listen(server);
    alpha = await connectNode(port, "fixture", "alpha");
    let restoredChanges = 0; registry.onDeliveryRecoveryEvent(() => restoredChanges++);
    alpha.socket.send(JSON.stringify(result));
    await alpha.waitFor("resultAck");
    assert.equal(JSON.stringify(registry.listTasks()[0]), JSON.stringify(accepted));
    assert.equal(restoredChanges, 0);
  } finally {
    alpha?.socket.close(); beta?.socket.close(); registry.close(); await closeServer(server);
    fs.rmSync(path.dirname(statePath), { recursive: true, force: true });
  }
});

test("task result persistence failure returns no ACK and restores the original task and receipt reservation", async t => {
  const statePath = temporaryStatePath(); const registry = new LanAgentRegistry({ statePath }); const server = http.createServer();
  registry.attach(server, { enabled: () => true, getToken: () => "fixture" }); const port = await listen(server);
  let client: ConnectedClient | undefined;
  try {
    client = await connectNode(port, "fixture", "alpha");
    const task = registry.assignTask({ nodeId: "alpha", targetAgent: "codex-desktop", threadId: "exact-session", message: "Fixture task" });
    await client.waitFor("assignTask"); const before = registry.listTasks()[0]; const saved = fs.readFileSync(statePath, "utf8");
    const rename = fs.renameSync; let fail = true;
    t.mock.method(fs, "renameSync", (from: fs.PathLike, to: fs.PathLike) => {
      if (fail && String(to) === statePath) throw Object.assign(new Error("fixture disk unavailable"), { code: "EIO" });
      return rename(from, to);
    });
    const result = { type: "taskResult", eventId: "durable-result", taskId: task.taskId, status: "completed", summary: "Exact result" };
    client.socket.send(JSON.stringify(result));
    assert.match(String((await client.waitFor("error")).error), /fixture disk unavailable/);
    assert.equal(client.messages.filter(message => message.type === "resultAck").length, 0);
    assert.deepEqual(registry.listTasks()[0], before);
    assert.equal(fs.readFileSync(statePath, "utf8"), saved);
    fail = false; client.socket.send(JSON.stringify(result));
    await client.waitFor("resultAck");
    assert.equal(registry.listTasks()[0].status, "completed");
    assert.equal(JSON.parse(fs.readFileSync(statePath, "utf8")).resultReceipts[0].eventId, result.eventId);
  } finally {
    t.mock.restoreAll(); client?.socket.close(); registry.close(); await closeServer(server);
    fs.rmSync(path.dirname(statePath), { recursive: true, force: true });
  }
});

test("registry retains every unfinished task and durable result/idempotency markers after completed history compaction", async () => {
  const statePath = temporaryStatePath();
  const task = (id: string, status: LanAgentTask["status"], index: number): LanAgentTask => ({ taskId: id, idempotencyKey: `key-${id}`,
    nodeId: "alpha", targetAgent: "codex-desktop", threadId: "exact-session", message: `Fixture ${id}`, status,
    result: status === "completed" ? "done" : undefined, createdAt: new Date(index).toISOString(), updatedAt: new Date(index).toISOString() });
  const active = Array.from({ length: 600 }, (_, index) => task(`active-${index}`, "progress", index));
  const terminal = Array.from({ length: 510 }, (_, index) => task(`complete-${index}`, "completed", index + 1_000));
  fs.writeFileSync(statePath, JSON.stringify({ schemaVersion: 2, nodes: [], tasks: [...active, ...terminal] }));
  let registry = new LanAgentRegistry({ statePath }); registry.close();
  const compacted = JSON.parse(fs.readFileSync(statePath, "utf8"));
  assert.equal(compacted.tasks.filter((item: LanAgentTask) => item.status === "progress").length, 600);
  assert.equal(compacted.tasks.filter((item: LanAgentTask) => item.status === "completed").length, 500);
  assert.equal(compacted.resultReceipts.length, 510);
  assert.equal(compacted.tasks.some((item: LanAgentTask) => item.taskId === terminal[0].taskId), false);
  registry = new LanAgentRegistry({ statePath });
  const server = http.createServer(); registry.attach(server, { enabled: () => true, getToken: () => "fixture" }); const port = await listen(server);
  let client: ConnectedClient | undefined;
  try {
    client = await connectNode(port, "fixture", "alpha");
    const original = terminal[0];
    assert.equal(registry.assignTask(original).taskId, original.taskId);
    assert.equal((await registry.waitForTaskAcceptance(original.taskId)).status, "completed");
    assert.equal(client.messages.filter(message => message.type === "assignTask").length, 0);
    assert.throws(() => registry.assignTask({ ...original, message: "Changed" }), /different message/);
    client.socket.send(JSON.stringify({ type: "taskResult", eventId: "compacted-result", taskId: original.taskId, status: "completed", summary: "done" }));
    await client.waitFor("resultAck");
    const receipt = JSON.parse(fs.readFileSync(statePath, "utf8")).resultReceipts.find((item: { taskId: string }) => item.taskId === original.taskId);
    assert.equal(receipt.eventId, "compacted-result");
    client.socket.send(JSON.stringify({ type: "progress", taskId: original.taskId, summary: "late" }));
    client.socket.send(JSON.stringify({ type: "taskResult", eventId: "compacted-result", taskId: original.taskId, status: "completed", summary: "done" }));
    await waitForMessageCount(client, "resultAck", 2);
    assert.equal(registry.listTasks(500).find(item => item.taskId === original.taskId)?.status, undefined);
  } finally {
    client?.socket.close(); registry.close(); await closeServer(server);
    fs.rmSync(path.dirname(statePath), { recursive: true, force: true });
  }
});

for (const action of ["management", "assignment"] as const) {
test(`retiring connection rejects ${action} without a frame or a false delivered state`, async t => {
  const statePath = temporaryStatePath();
  const registry = new LanAgentRegistry({ statePath });
  const server = http.createServer();
  registry.attach(server, { enabled: () => true, getToken: () => "fixture" });
  const port = await listen(server);
  let retired: ConnectedClient | undefined;
  let healthy: ConnectedClient | undefined;
  try {
    retired = await connectNode(port, "fixture", "retired");
    healthy = await connectNode(port, "fixture", "healthy");
    // Inject the transport-owned lifecycle signal after the real handshake.
    const internals = registry as unknown as {
      connections: Map<string, { socket: WebSocket }>;
      protocolGuards: WeakMap<WebSocket, { signal: AbortSignal }>;
      managementRequests: Map<string, { timer: ReturnType<typeof setTimeout> }>;
    };
    const controller = new AbortController();
    const reason = new Error("fixture connection retired");
    controller.abort(reason);
    internals.protocolGuards.set(internals.connections.get("retired")!.socket, { signal: controller.signal });
    const closed = new Promise<void>(resolve => retired!.socket.once("close", () => resolve()));
    if (action === "management") {
      const setPending = t.mock.method(internals.managementRequests, "set");
      const clearTimer = t.mock.method(globalThis, "clearTimeout");
      const pending = registry.manageAgent("retired", "threads", { action: "read" });
      // Assert synchronous cleanup, before any socket close callback or deadline.
      assert.equal(internals.managementRequests.size, 0);
      const timer = setPending.mock.calls[0].arguments[1].timer;
      assert.ok(clearTimer.mock.calls.some(call => call.arguments[0] === timer));
      await assert.rejects(pending, error => {
        assert.match((error as Error).message, /connection is retiring; frame was not sent/);
        assert.equal((error as Error).cause, reason);
        assert.equal((error as { code?: string }).code, "LAN_AGENT_MANAGEMENT_NOT_SENT");
        assert.equal((error as { deliveryFrameSent?: boolean }).deliveryFrameSent, false);
        return true;
      });
      setPending.mock.restore(); clearTimer.mock.restore();
    } else {
      assert.throws(() => registry.assignTask({ nodeId: "retired", taskId: "retired-task",
        targetAgent: "codex-desktop", threadId: "fixture-thread", message: "fixture" }), /connection is retiring/);
      assert.equal(registry.listTasks().find(task => task.taskId === "retired-task")?.status, "queued");
      const saved = JSON.parse(fs.readFileSync(statePath, "utf8"));
      assert.equal(saved.tasks.find((task: LanAgentTask) => task.taskId === "retired-task").status, "queued");
    }
    await closed;
    assert.equal(retired.messages.filter(message => ["manageAgent", "assignTask"].includes(String(message.type))).length, 0);
    // An unrelated connection still completes both ordinary public operations.
    const pending = registry.manageAgent("healthy", "threads", { action: "read" });
    const request = await healthy.waitFor("manageAgent");
    healthy.socket.send(JSON.stringify({ type: "managementResult", requestId: request.requestId, result: { threadId: "fixture-thread" } }));
    assert.deepEqual(await pending, { threadId: "fixture-thread" });
    const task = registry.assignTask({ nodeId: "healthy", targetAgent: "codex-desktop", threadId: "fixture-thread", message: "fixture" });
    assert.equal(task.status, "delivered");
    assert.equal(((await healthy.waitFor("assignTask")).task as LanAgentTask).taskId, task.taskId);
  } finally {
    retired?.socket.close(); healthy?.socket.close(); registry.close(); await closeServer(server);
    fs.rmSync(path.dirname(statePath), { recursive: true, force: true });
  }
});
}

test("management exposes no-frame proof only when the original connection is unavailable before sending", async () => {
  const statePath = temporaryStatePath(); const registry = new LanAgentRegistry({ statePath });
  const server = http.createServer(); registry.attach(server, { enabled: () => true, getToken: () => "fixture" }); const port = await listen(server);
  let client: ConnectedClient | undefined;
  try {
    assert.throws(() => registry.manageAgent("alpha", "prepared_delivery", {}), error => {
      assert.equal((error as { code: string }).code, "LAN_AGENT_MANAGEMENT_NOT_SENT");
      assert.equal((error as { deliveryFrameSent: boolean }).deliveryFrameSent, false); return true;
    });
    client = await connectNode(port, "fixture", "alpha");
    const timedOut = registry.manageAgent("alpha", "prepared_delivery", {}, 10);
    await client.waitFor("manageAgent");
    await assert.rejects(timedOut, error => { assert.equal((error as { deliveryFrameSent?: boolean }).deliveryFrameSent, undefined); return true; });
    const disconnected = registry.manageAgent("alpha", "prepared_delivery", {}, 1_000);
    client.socket.close();
    await assert.rejects(disconnected, error => { assert.equal((error as { deliveryFrameSent?: boolean }).deliveryFrameSent, undefined); return true; });
  } finally {
    client?.socket.close(); registry.close(); await closeServer(server);
    fs.rmSync(path.dirname(statePath), { recursive: true, force: true });
  }
});

for (const [operation, parameters] of [["delivery_records", { limit: 10 }], ["scan", {}], ["threads", { action: "read" }], ["threads", { action: "list" }]] as const) {
test(`read-only ${operation}/${"action" in parameters ? parameters.action : "query"} management results do not trigger delivery recovery`, async () => {
  const statePath = temporaryStatePath(); const registry = new LanAgentRegistry({ statePath });
  const server = http.createServer(); registry.attach(server, { enabled: () => true, getToken: () => "fixture" }); const port = await listen(server);
  let client: ConnectedClient | undefined;
  try {
    client = await connectNode(port, "fixture", "alpha");
    let changes = 0; registry.onDeliveryRecoveryEvent(() => changes++);
    const pending = registry.manageAgent("alpha", operation, parameters);
    const request = await client.waitFor("manageAgent");
    client.socket.send(JSON.stringify({ type: "managementResult", requestId: request.requestId, result: { records: [] } }));
    assert.deepEqual(await pending, { records: [] });
    assert.equal(changes, 0);
  } finally {
    client?.socket.close(); registry.close(); await closeServer(server);
    fs.rmSync(path.dirname(statePath), { recursive: true, force: true });
  }
});
}

test("unknown registry schemas retain their original bytes without guessed migration", () => {
  for (const schemaVersion of [999, 1, "2", null]) {
    const statePath = temporaryStatePath();
    const original = JSON.stringify({ schemaVersion, nodes: [], tasks: [], future: { retained: true } }, null, 3);
    fs.writeFileSync(statePath, original);
    try {
      assert.throws(() => new LanAgentRegistry({ statePath }), /Invalid remote computer registry/);
      assert.equal(fs.readFileSync(statePath, "utf8"), original);
      assert.deepEqual(fs.readdirSync(path.dirname(statePath)).filter(name => name.startsWith(path.basename(statePath))), [path.basename(statePath)]);
    } finally { fs.rmSync(path.dirname(statePath), { recursive: true, force: true }); }
  }
});
test("historical nodes and tasks stay readable without invented assignment receipts or compaction loss", () => {
  const statePath = temporaryStatePath(), time = "2020-01-01T00:00:00.000Z";
  const tasks = Array.from({length: 501}, (_, index) => ({taskId:`legacy-${index}`,nodeId:"legacy",status:"completed",createdAt:time,updatedAt:time}));
  fs.writeFileSync(statePath,JSON.stringify({schemaVersion:2,nodes:[{nodeId:"legacy",connected:false,extension:"kept"}],tasks}));
  const registry = new LanAgentRegistry({statePath});
  try {
    assert.equal(registry.getNode("legacy")?.version,undefined);
    assert.equal(registry.listTasks()[0].threadId,undefined);
    assert.throws(()=>registry.assignTask({nodeId:"legacy",taskId:"legacy-0",idempotencyKey:"new",targetAgent:"dsh",threadId:"session",message:"new"}),/task ID already belongs/);
    registry.setNodeName("legacy","Old device","");
    const stored=JSON.parse(fs.readFileSync(statePath,"utf8"));
    assert.equal(stored.tasks.length,501); assert.deepEqual(stored.resultReceipts,[]);
    assert.equal(stored.nodes[0].extension,"kept"); assert.equal(stored.nodes[0].version,undefined);
    for(const task of stored.tasks) assert.equal(task.threadId,undefined);
  } finally {registry.close(); fs.rmSync(path.dirname(statePath),{recursive:true,force:true});}
});
test("missing legacy node fields remain valid while present malformed public fields are isolated", () => {
  const statePath=temporaryStatePath();
  const invalid=[{name:{}},{remoteAddress:[]},{agentTypes:{}},{allowedWorkspaces:[null]},{terminalShells:1},{computerCapabilities:[false]},{lastSeenAt:"not-a-date"},{connectedAt:17},{lastUpdateAt:null},{updateState:{}},{updateState:["idle"]}];
  const nodes=[{nodeId:"healthy",connected:false},...invalid.map((fields,index)=>({nodeId:`bad-${index}`,connected:false,...fields}))];
  fs.writeFileSync(statePath,JSON.stringify({schemaVersion:2,nodes,tasks:[]}));
  const owner=new LanAgentRegistry({statePath});
  try {
    assert.deepEqual(owner.listNodes().map(node=>node.nodeId),["healthy"]);
    assert.equal(owner.listInstances().filter(instance=>!instance.local).length,1);
    owner.setNodeName("healthy","Still available","");
    const retained=JSON.parse(fs.readFileSync(statePath,"utf8"));
    for(const row of nodes.slice(1)) assert.deepEqual(retained.nodes.find((node:any)=>node.nodeId===row.nodeId),row);
  } finally {owner.close();fs.rmSync(path.dirname(statePath),{recursive:true,force:true});}
});


test("terminal unknown, disabled, disconnected and unsupported admissions leave no empty replay sessions", async t => {
  const statePath = temporaryStatePath();
  t.after(() => fs.rmSync(path.dirname(statePath), { recursive: true, force: true }));
  fs.writeFileSync(statePath, JSON.stringify({ schemaVersion: 2, nodes: [
    { nodeId: "disabled", connected: false, terminalShells: ["cmd"] },
    { nodeId: "disconnected", connected: false, terminalShells: ["cmd"] },
    { nodeId: "unsupported", connected: false, terminalShells: [] }
  ], tasks: [] }));
  const registry = new LanAgentRegistry({ statePath, nodeEnabled: nodeId => nodeId !== "disabled" });
  t.after(() => registry.close());
  for (let index = 0; index < 160; index++) {
    for (const nodeId of ["unknown", "disabled", "disconnected", "unsupported"]) {
      const terminalId = randomUUID();
      await assert.rejects(registry.terminals.execute(nodeId, { action: "open", terminalId, shell: "cmd" }));
      assert.throws(() => registry.terminals.subscribe(nodeId, terminalId, 0, () => {}), /not found/);
    }
  }
});

async function managementFixture(t: test.TestContext) {
  const statePath = temporaryStatePath(), registry = new LanAgentRegistry({ statePath });
  const server = http.createServer(); registry.attach(server, { enabled: () => true, getToken: () => "fixture" });
  const port = await listen(server), clients: ConnectedClient[] = [];
  t.after(async () => {
    registry.close(); for (const client of clients) client.socket.close();
    await closeServer(server); fs.rmSync(path.dirname(statePath), { recursive: true, force: true });
  });
  const connect = async (id: string, autoPong = true) => {
    const client = await connectNode(port, "fixture", id, undefined, "explicit-session-v1", undefined, "connected", { autoPong });
    clients.push(client); return client;
  };
  return { registry, port, connect, internals: registry as unknown as {
    managementRequests: Map<string, unknown>;
    lateManagementRequests: Map<string, { connection: unknown; operation: string; expiresAt: number }>;
    connections: Map<string, { socket: WebSocket; livenessTimer?: NodeJS.Timeout; awaitingPong?: string }>;
    protocolGuards: WeakMap<WebSocket, { signal: AbortSignal; validateOutgoing(payload: unknown, size: number): void }>;
  } };
}

/** The server processes preceding data frames before acknowledging this control ping. */
async function flushManagement(client: ConnectedClient): Promise<void> {
  const acknowledged = once(client.socket, "pong"); client.socket.ping(); await acknowledged;
}

test('workspace error code survives the original authenticated management response without remote guidance', async t => {
  const f = await managementFixture(t), original = await f.connect('original');
  const pending = f.registry.manageAgent('original', 'prepared_delivery', {}, 5_000);
  const checked = assert.rejects(pending, (error: any) => {
    assert.equal(error.code, 'AGENT_WORKSPACE_MISMATCH');
    assert.equal(error.repair, undefined); assert.equal(error.privateDirectory, undefined); return true;
  });
  const request = await original.waitFor('manageAgent');
  original.socket.send(JSON.stringify({ type: 'managementResult', requestId: request.requestId, error: 'Workspace conflict',
    errorCode: 'AGENT_WORKSPACE_MISMATCH', repair: '/private/remote', privateDirectory: '/private/remote' }));
  await checked;
});

test("late mutation replies wake original reconciliation once without reviving the expired caller", async t => {
  const f = await managementFixture(t), original = await f.connect("original"), other = await f.connect("other");
  let changes = 0, authorized = true; f.registry.onDeliveryRecoveryEvent(() => changes++);
  const pending = f.registry.manageAgent("original", "prepared_delivery", { delivery: { deliveryId: "original-id" } }, 20,
    () => { if (!authorized) throw new Error("Expired caller cannot consume a result."); });
  let requestId = "";
  const expired = assert.rejects(pending, error => {
    const value = error as Error & { code: string; requestId: string; commitState: string; deliveryFrameSent?: boolean };
    requestId = value.requestId; assert.equal(value.code, "LAN_AGENT_MANAGEMENT_TIMEOUT"); assert.equal(value.commitState, "unknown");
    assert.equal(value.deliveryFrameSent, undefined); return true;
  });
  const request = await original.waitFor("manageAgent"); await expired; authorized = false;
  assert.equal(requestId, request.requestId); assert.equal(f.internals.managementRequests.size, 0);
  assert.equal(f.internals.lateManagementRequests.size, 1);
  assert.deepEqual(Object.keys(f.internals.lateManagementRequests.get(requestId)!).sort(), ["connection", "expiresAt", "operation"]);
  other.socket.send(JSON.stringify({ type: "managementResult", requestId, result: { action: "started" } })); await flushManagement(other);
  assert.equal(changes, 0); assert.equal(f.internals.lateManagementRequests.size, 1);
  original.socket.send(JSON.stringify({ type: "managementResult", requestId, result: { action: "started" } })); await flushManagement(original);
  assert.equal(changes, 1); assert.equal(f.internals.lateManagementRequests.size, 0);
  original.socket.send(JSON.stringify({ type: "managementResult", requestId, result: { action: "started" } })); await flushManagement(original);
  assert.equal(changes, 1); assert.equal(original.messages.filter(message => message.type === "manageAgent").length, 1, "the command is never resent");
});

test("late reads, reconciliation and positive no-frame replies do not create recovery loops", async t => {
  const f = await managementFixture(t), client = await f.connect("original");
  let changes = 0; f.registry.onDeliveryRecoveryEvent(() => changes++);
  const cases: Array<[string, Record<string, unknown>]> = [["scan", {}], ["threads", { action: "list" }], ["threads", { action: "read" }],
    ["threads", { action: "creation_status" }], ["reconcile_prepared_delivery", {}], ["delivery_records", {}], ["terminal", {}], ["computer", { action: "control.status" }]];
  for (const [operation, params] of cases) {
    const before = client.messages.filter(message => message.type === "manageAgent").length;
    const expired = assert.rejects(f.registry.manageAgent("original", operation, params, 10), /timed out/);
    await expired; await flushManagement(client);
    const request = client.messages.filter(message => message.type === "manageAgent")[before]!;
    client.socket.send(JSON.stringify({ type: "managementResult", requestId: request.requestId, result: {} })); await flushManagement(client);
  }
  const expired = assert.rejects(f.registry.manageAgent("original", "prepared_delivery", {}, 10), /timed out/);
  await expired; await flushManagement(client);
  const request = client.messages.filter(message => message.type === "manageAgent").at(-1)!;
  client.socket.send(JSON.stringify({ type: "managementResult", requestId: request.requestId, result: { status: "not_sent" } })); await flushManagement(client);
  assert.equal(changes, 0); assert.equal(f.internals.lateManagementRequests.size, 0);
});

test("late reply correlation is bounded, expires and is discarded when its connection is replaced", async t => {
  const f = await managementFixture(t), client = await f.connect("original");
  const expired: Promise<void>[] = [];
  for (let index = 0; index < 257; index++) expired.push(assert.rejects(f.registry.manageAgent("original", "prepared_delivery", {}, 10), /timed out/));
  await Promise.all(expired); await flushManagement(client);
  assert.equal(f.internals.lateManagementRequests.size, 256);
  let changes = 0; f.registry.onDeliveryRecoveryEvent(() => changes++);
  const [requestId] = [...f.internals.lateManagementRequests][0]!;
  const expiry = Math.max(...[...f.internals.lateManagementRequests.values()].map(marker => marker.expiresAt));
  const clock = t.mock.method(Date, "now", () => expiry + 1);
  client.socket.send(JSON.stringify({ type: "managementResult", requestId, result: {} })); await flushManagement(client);
  clock.mock.restore(); assert.equal(changes, 0);
  const pending = assert.rejects(f.registry.manageAgent("original", "prepared_delivery", {}, 10), /timed out/); await pending;
  assert.equal(f.internals.lateManagementRequests.size, 1);
  const replacement = await f.connect("original");
  assert.equal(f.internals.lateManagementRequests.size, 0);
  assert.equal(f.registry.listNodes().find(node => node.nodeId === "original")?.connected, true);
  await flushManagement(replacement);
  assert.equal(changes, 1, "only the existing reconnect event wakes original recovery");
});

for (const failure of ["encoding", "protocol", "buffer", "send-attempt"] as const) {
test(`management ${failure} failure identifies only proven pre-frame errors`, async t => {
  const f = await managementFixture(t), client = await f.connect("original");
  const socket = f.internals.connections.get("original")!.socket;
  let params: Record<string, unknown> = {};
  if (failure === "encoding") params.self = params;
  if (failure === "protocol") f.internals.protocolGuards.set(socket, { signal: new AbortController().signal,
    validateOutgoing: () => { throw new Error("Fixture protocol preflight rejected the frame."); } });
  if (failure === "buffer") Object.defineProperty(socket, "bufferedAmount", { configurable: true, get: () => 300 * 1024 * 1024 });
  if (failure === "send-attempt") t.mock.method(socket, "send", () => { throw new Error("Fixture write attempt has an uncertain outcome."); });
  await assert.rejects(f.registry.manageAgent("original", "prepared_delivery", params), error => {
    const value = error as { code?: string; deliveryFrameSent?: boolean };
    assert.equal(value.code, failure === "send-attempt" ? undefined : "LAN_AGENT_MANAGEMENT_NOT_SENT");
    assert.equal(value.deliveryFrameSent, failure === "send-attempt" ? undefined : false); return true;
  });
  assert.equal(f.internals.managementRequests.size, 0); assert.equal(f.internals.lateManagementRequests.size, 0);
  assert.equal(client.messages.filter(message => message.type === "manageAgent").length, 0);
  f.internals.protocolGuards.delete(socket);
});
}

test("real WS probes retain healthy connections, retire a silent socket and permit original-node reconnect", { timeout: 15_000 }, async t => {
  const timeouts = readTimeoutOverrides();
  configureTimeouts({ ...timeouts, "agent.remote.connectionProbeInterval": 100, "agent.remote.connectionPongTimeout": 800 });
  t.after(() => configureTimeouts(timeouts));
  const f = await managementFixture(t), healthy = await f.connect("healthy"), silent = await f.connect("silent", false);
  let pings = 0; healthy.socket.on("ping", () => pings++);
  const oldConnection = f.internals.connections.get("silent")!;
  const pending = assert.rejects(f.registry.manageAgent("silent", "prepared_delivery", {}, 5_000), error => {
    assert.match((error as Error).message, /disconnected/); assert.equal((error as { deliveryFrameSent?: boolean }).deliveryFrameSent, undefined); return true;
  });
  await once(silent.socket, "close"); await pending;
  assert.equal(f.registry.listNodes().find(node => node.nodeId === "silent")?.connected, false);
  assert.equal(f.registry.listNodes().find(node => node.nodeId === "healthy")?.connected, true);
  assert.ok(pings >= 2); assert.equal(oldConnection.livenessTimer, undefined); assert.equal(oldConnection.awaitingPong, undefined);
  const replacement = await f.connect("silent"); await once(replacement.socket, "ping");
  await flushManagement(replacement);
  assert.equal(f.registry.listNodes().find(node => node.nodeId === "silent")?.connected, true);
  const remaining = [...f.internals.connections.values()]; f.registry.close();
  assert.ok(remaining.every(connection => connection.livenessTimer === undefined && connection.awaitingPong === undefined));
  assert.equal(f.internals.managementRequests.size, 0); assert.equal(f.internals.lateManagementRequests.size, 0);
});

test("deliveryRecovery is only an authenticated wake-up hint and never creates a task or receipt", async t => {
  const f = await managementFixture(t), client = await f.connect("original");
  let changes = 0; f.registry.onDeliveryRecoveryEvent(() => changes++);
  const anonymous = new WebSocket(`ws://127.0.0.1:${f.port}/api/lan-agent/connect`);
  await once(anonymous, "open"); anonymous.send(JSON.stringify({ type: "deliveryRecovery", deliveryId: "original-id", generation: "original-generation" }));
  await once(anonymous, "close"); assert.equal(changes, 0);
  client.socket.send(JSON.stringify({ type: "deliveryRecovery", deliveryId: "original-id", generation: "original-generation" })); await flushManagement(client);
  assert.equal(changes, 1); assert.deepEqual(f.registry.listTasks(), []);
  client.socket.send(JSON.stringify({ type: "deliveryRecovery", deliveryId: "", generation: "original-generation" })); await flushManagement(client);
  assert.equal(changes, 1); assert.deepEqual(f.registry.listTasks(), []);
});

test("management admission failures before transport dispatch also retain positive no-frame proof", async t => {
  const f = await managementFixture(t), client = await f.connect("original");
  for (const rejectAt of [1, 2]) {
    let checks = 0;
    await assert.rejects(Promise.resolve().then(() => f.registry.manageAgent("original", "prepared_delivery", {}, 1_000,
      () => { if (++checks === rejectAt) throw new Error("Fixture original admission ended."); })), error => {
      const value = error as { code?: string; deliveryFrameSent?: boolean };
      assert.equal(value.code, "LAN_AGENT_MANAGEMENT_NOT_SENT"); assert.equal(value.deliveryFrameSent, false); return true;
    });
  }
  await flushManagement(client);
  assert.equal(client.messages.filter(message => message.type === "manageAgent").length, 0);
  assert.equal(f.internals.managementRequests.size, 0); assert.equal(f.internals.lateManagementRequests.size, 0);
});
