import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import type http from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { APPLICATION_ACCESS_CAPABILITY, PeerRequestNotDispatchedError, PeerTunnelRuntime } from "./runtime.js";
import { configureTimeouts, readTimeoutOverrides } from "../shared/timeoutSettings.js";
import { createPeerProxyHttpOperations } from "./apiProxyHttpOperations.js";
import { createPeerControlOperations } from "./apiControlOperations.js";
import { isTunnelPublicKey, loadTunnelIdentity } from "./security.js";

function fixture(t: test.TestContext) {
  const root = mkdtempSync(path.join(os.tmpdir(), "rabi-tunnel-readonly-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

function options(dataDir: string, readOnly = true) {
  return {
    dataDir, deviceId: "test-pc", generation: "test-generation", readOnly,
    allowApplicationConnection: () => true,
    discover: async () => [],
    signal: async () => { throw new Error("Read-only runtime must not signal peers."); },
    relay: () => ({ url: "https://relay.example.test", token: "test-application-token" }),
    services: () => ({}), onStatus: () => {}
  };
}

test("a peer request can time out during discovery without cancelling other callers", async t => {
  let enterDiscovery!: () => void;
  let finishDiscovery!: (peers: []) => void;
  const discoveryStarted = new Promise<void>(resolve => { enterDiscovery = resolve; });
  const discovery = new Promise<[]>(resolve => { finishDiscovery = resolve; });
  const runtime = new PeerTunnelRuntime({
    ...options(fixture(t), false),
    accountRelay: () => ({ url: "https://relay.example.test", token: "test-account-token", accountId: "test-account" }),
    discover: () => { enterDiscovery(); return discovery; }
  });
  t.after(async () => { finishDiscovery([]); await runtime.stop(); });
  const controller = new AbortController();
  const cancelled = runtime.fetchWithTransport("peer", "manager", "/meta", { signal: controller.signal });
  const unsent = runtime.fetchWithTransport("peer", "manager", "/api/agent/prepared-deliveries", { method: "POST", signal: controller.signal });
  const verifiedUnsent = assert.rejects(unsent, error => error instanceof PeerRequestNotDispatchedError && error.stage === "directory");
  await discoveryStarted;
  const shared = runtime.directory();
  const reason = new Error("request deadline");
  controller.abort(reason);
  const observed = await Promise.race([
    cancelled.then(() => "unexpected success", error => error),
    new Promise(resolve => setTimeout(resolve, 100, "still waiting for discovery"))
  ]);
  assert.equal(observed, reason);
  await verifiedUnsent;
  finishDiscovery([]);
  assert.deepEqual((await shared).peers, []);
});

test("an unresponsive bootstrap releases all waiters and cannot pin a late identity", { timeout: 5_000 }, async t => {
  const previous = readTimeoutOverrides();
  t.after(() => configureTimeouts(previous));
  configureTimeouts({ ...previous, "peer.signal": 50 });
  const root = fixture(t);
  const remote = new PeerTunnelRuntime({ ...options(path.join(root, "remote"), false), deviceId: "peer" });
  let calls = 0, release!: (value: unknown) => void;
  const stalled = new Promise<unknown>(resolve => { release = resolve; });
  const runtime = new PeerTunnelRuntime({
    ...options(path.join(root, "local"), false),
    discover: async () => [{ id: "peer", name: "peer", deviceKind: "pc", online: true,
      capabilities: ["peer-tunnel-v1", APPLICATION_ACCESS_CAPABILITY], peerUrls: [] }],
    signal: async call => ++calls === 1 ? stalled : remote.offer(call.input)
  });
  t.after(async () => { release(null); await Promise.allSettled([runtime.stop(), remote.stop()]); });
  const waiting = Promise.allSettled([runtime.ensureApplicationConnection("peer"), runtime.ensureApplicationConnection("peer")]);
  const guard = setTimeout(() => release(null), 1_500);
  const results = await waiting;
  clearTimeout(guard);
  assert.equal(calls, 1);
  for (const result of results) {
    assert.equal(result.status, "rejected");
    assert.equal(result.reason.name, "TimeoutError");
  }
  // A reply arriving after the deadline must never complete the original registration.
  release({ deviceId: "peer", generation: "old", publicKey: runtime.identity.publicKey });
  await new Promise<void>(resolve => setImmediate(resolve));
  await runtime.ensureApplicationConnection("peer");
  await runtime.ensureApplicationConnection("peer");
  assert.equal(calls, 2);
  const config = JSON.parse(readFileSync(path.join(root, "local", "tunnel.json"), "utf8"));
  assert.equal(config.trustedDevices[0].publicKey, remote.identity.publicKey);
});

function request(runtime: PeerTunnelRuntime, action: string, method = "GET") {
  return new Promise<{ status: number; body: unknown }>(resolve => {
    let status = 0, headersSent = false;
    const incoming = { method, socket: { remoteAddress: "127.0.0.1" } } as http.IncomingMessage;
    const response = {
      get headersSent() { return headersSent; },
      writeHead(value: number) { status = value; headersSent = true; },
      end(value: string) { resolve({ status, body: JSON.parse(value) }); }
    } as http.ServerResponse;
    const url = new URL("http://localhost/api/rabilink/peer/" + action);
    if (action.startsWith("http/")) {
      void createPeerProxyHttpOperations(runtime).find(value => value.contract.method === method)!.handler({ request: incoming, response, url,
        path: { deviceId: "peer", service: "manager", path: "meta" }, query: {}, signal: new AbortController().signal, assertCurrent() {}, prepareResponse() {} });
      return;
    }
    const operation = createPeerControlOperations(runtime).find(value => value.contract.method === method && value.contract.pathTemplate === url.pathname);
    assert.ok(operation);
    void Promise.resolve(operation.handler({ request: incoming, response, url, path: {}, query: {},
      get body() { throw new Error("Read-only runtime must not read a mutation body."); }
    })).then(result => resolve({ status: result.status, body: result.body }));
  });
}

test("read-only runtime serves status and denies mutations without creating identity files", async t => {
  const root = fixture(t), dataDir = path.join(root, "missing", "rabilink");
  const runtime = new PeerTunnelRuntime(options(dataDir));
  t.after(() => runtime.stop());
  assert.equal(existsSync(dataDir), false);
  runtime.startLanDiscovery(12345);
  assert.equal(Reflect.get(runtime, "bonjour"), undefined);
  assert.equal(isTunnelPublicKey(runtime.identity.publicKey), true);
  assert.deepEqual(await request(runtime, "identity"), { status: 200, body: {
    deviceId: "test-pc", generation: "test-generation", publicKey: runtime.identity.publicKey
  } });
  assert.deepEqual(await request(runtime, "selection"), { status: 200, body: { selectedDeviceId: "" } });
  assert.deepEqual(await request(runtime, "servers"), { status: 200, body: { selectedDeviceId: "", peers: [] } });
  for (const [action, method] of [["selection", "PUT"], ["probe", "POST"], ["http/peer/manager/meta", "GET"]]) {
    assert.deepEqual(await request(runtime, action, method), { status: 423, body: { error: "manager_read_only" } });
  }
  await assert.rejects(runtime.select(""), /manager_read_only/);
  await assert.rejects(runtime.offer({}), /manager_read_only/);
  await assert.rejects(runtime.ensureApplicationConnection("peer"), /manager_read_only/);
  await assert.rejects(runtime.session("peer"), /manager_read_only/);
  const next = new PeerTunnelRuntime(options(dataDir));
  t.after(() => next.stop());
  assert.notEqual(next.identity.publicKey, runtime.identity.publicKey);
  assert.deepEqual(readdirSync(root), []);
});

test("read-only runtime preserves saved selection when no identity exists", async t => {
  const dataDir = fixture(t), file = path.join(dataDir, "tunnel.json");
  const bytes = JSON.stringify({ selectedDeviceId: "saved-peer", trustedDevices: [], services: {} });
  writeFileSync(file, bytes);
  const runtime = new PeerTunnelRuntime(options(dataDir));
  t.after(() => runtime.stop());
  assert.deepEqual(await request(runtime, "selection"), { status: 200, body: { selectedDeviceId: "saved-peer" } });
  assert.deepEqual(await request(runtime, "servers"), { status: 200, body: { selectedDeviceId: "saved-peer", peers: [] } });
  await assert.rejects(runtime.select(""), /manager_read_only/);
  assert.equal(readFileSync(file, "utf8"), bytes);
  assert.deepEqual(readdirSync(dataDir), ["tunnel.json"]);
});

test("read-only runtime retains and validates an existing identity without rewriting it", async t => {
  const dataDir = fixture(t), file = path.join(dataDir, "tunnel-identity.json");
  const saved = loadTunnelIdentity(file, "old-device", "old-generation");
  const before = readFileSync(file), beforeStat = statSync(file);
  const runtime = new PeerTunnelRuntime(options(dataDir));
  t.after(() => runtime.stop());
  assert.equal(runtime.identity.publicKey, saved.publicKey);
  assert.equal(runtime.identity.privateKey, saved.privateKey);
  assert.equal(runtime.identity.deviceId, "test-pc");
  assert.equal(runtime.identity.generation, "test-generation");
  await request(runtime, "identity");
  assert.deepEqual(readFileSync(file), before);
  assert.equal(statSync(file).mtimeMs, beforeStat.mtimeMs);
  assert.deepEqual(readdirSync(dataDir), ["tunnel-identity.json"]);
});

test("read-only runtime fails closed on corrupt and mismatched persisted identities", t => {
  const dataDir = fixture(t), file = path.join(dataDir, "tunnel-identity.json");
  const a = loadTunnelIdentity(file, "a", "test");
  const b = loadTunnelIdentity(path.join(dataDir, "other.json"), "b", "test");
  for (const [bytes, expected] of [
    ["not-json", SyntaxError],
    [JSON.stringify({ privateKey: a.privateKey, publicKey: b.publicKey }), /Invalid tunnel identity/]
  ] as const) {
    writeFileSync(file, bytes);
    assert.throws(() => new PeerTunnelRuntime(options(dataDir)), expected);
    assert.equal(readFileSync(file, "utf8"), bytes);
  }
});

test("normal runtime still persists and reuses its identity", t => {
  const dataDir = path.join(fixture(t), "normal"), file = path.join(dataDir, "tunnel-identity.json");
  const first = new PeerTunnelRuntime(options(dataDir, false));
  t.after(() => first.stop());
  const bytes = readFileSync(file);
  assert.equal(JSON.parse(bytes.toString()).publicKey, first.identity.publicKey);
  if (process.platform !== "win32") assert.equal(statSync(file).mode & 0o777, 0o600);
  const second = new PeerTunnelRuntime(options(dataDir, false));
  t.after(() => second.stop());
  assert.deepEqual(second.identity, first.identity);
  assert.deepEqual(readFileSync(file), bytes);
});

test("identity loader still fails closed when creation is explicitly disabled", t => {
  const dataDir = path.join(fixture(t), "missing"), file = path.join(dataDir, "tunnel-identity.json");
  assert.throws(() => loadTunnelIdentity(file, "pc", "test", { create: false }), { code: "ENOENT" });
  assert.throws(() => loadTunnelIdentity(file, "pc", "test", { create: false, persist: false }), { code: "ENOENT" });
  assert.equal(existsSync(dataDir), false);
});

test("Peer native stop joins a pending connection even when discovery cleanup fails", async t => {
  const runtime = new PeerTunnelRuntime(options(fixture(t)));
  let enter!: () => void, release!: () => void;
  const entered = new Promise<void>(resolve => { enter = resolve; });
  const cleanup = new Promise<void>(resolve => { release = resolve; });
  const calls: string[] = [];
  Reflect.set(runtime.connections, "connect", async (_peer: unknown, _transport: unknown, signal: AbortSignal) => {
    enter(); await new Promise<void>(resolve => signal.addEventListener("abort", () => resolve(), {once:true}));
    await cleanup; throw new Error("cancelled connection");
  });
  Reflect.set(runtime, "lanBrowser", {stop() {calls.push("browser"); throw undefined;}});
  Reflect.set(runtime, "lanPublication", {stop() {calls.push("publication");}});
  Reflect.set(runtime, "bonjour", {destroy() {calls.push("bonjour");}});
  const connection = runtime.connections.get({id:"test",name:"test",online:true,trusted:true,supported:true,peerUrls:[]}).catch(() => {});
  await entered; const stopped = runtime.stop(); assert.equal(stopped, runtime.stop());
  let settled = false; void stopped.then(() => {settled = true;}, () => {settled = true;});
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.deepEqual(calls,["browser","publication","bonjour"]); assert.equal(settled,false);
  release(); await connection; await assert.rejects(stopped, error => error === undefined);
});
