import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter, once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import net from "node:net";
import { setTimeout as delay } from "node:timers/promises";
import { GenerationRuntime } from "../plugin-kernel/generationRuntime.js";
import type { PluginCandidate } from "../plugin-kernel/types.js";
import { createPeerRuntimeOwner } from "./pluginRuntime.js";
import { PeerTunnelRuntime } from "./runtime.js";
import { TunnelSession, establishTunnel } from "./session.js";
import { loadTunnelIdentity } from "./security.js";
import type { TunnelChannel } from "./channel.js";
import { serveTunnel, proxyTunnel } from "./http.js";
import { PeerConnections } from "./connections.js";
import { TunnelRtc } from "./rtc.js";
import { canonicalManagerPluginFixture } from "../manager/canonicalManagerPlugin.fixture.js";
import { PeerLanServer } from "../manager/peerLanServer.js";
import { RabiLinkAccountTunnel } from "../manager/rabiLinkAccountTunnel.js";

function gate() {
  let release!: () => void;
  return { promise: new Promise<void>(resolve => { release = resolve; }), release: () => release() };
}

test("one Manager keeps old Peer on failed candidate and publishes replacement before old drain", async t => {
  const oldDrain = gate();
  const oldTunnelClosed = gate();
  const lanUpgraded = gate();
  let lanSocket: net.Socket | undefined;
  const peerLan = new PeerLanServer({ host: "127.0.0.1", peerHandler: () => false,
    peerUpgrade: (_request, socket) => { lanSocket = socket as net.Socket; lanUpgraded.release(); return true; } });
  let active: number | undefined, created = 0, failing = false, failPublication = false, sharedStops = 0, publications = 0, initialSync: unknown;
  const peers: { id: number; stopped: boolean; closed: boolean; publish(): void; stopAccepting(): void; stop(): Promise<void>; operations: []; httpOperations: []; upgradeOperation: {} }[] = [];
  const host = {
    managerListenerReady: true,
    syncActiveRabiLinkRelay: async () => {},
    syncRabiLinkRelayRuntime: async () => {},
    peerLanServer: { stop: async () => { sharedStops++; await peerLan.stop(); } },
    rabiLinkRelayRuntime: { stop: async () => { sharedStops++; } },
    rabiLinkAccountRuntime: { stop: async () => { sharedStops++; } },
    createDirectVideoReceiver: () => ({ stop: async () => {} }),
    createDirectVideoOperations: () => [], createRabiLinkAgentDeviceOperations: () => [],
    createRabiLinkMobileOperations: () => [], createDeviceAgentOperations: () => [],
    createPeerRuntime() {
      const id = ++created;
      let previous: number | undefined;
      const peer = { id, stopped: false, closed: false, operations: [] as [], httpOperations: [] as [], upgradeOperation: {},
        start() {},
        ...createPeerRuntimeOwner({
          publish: () => { previous = active; active = id; publications++; if (failPublication) throw new Error("controlled pointer publication failure"); },
          rollback: () => { if (active === id) active = previous; },
          unpublish: () => { if (active === id) active = undefined; },
          stopAccepting: () => { peer.stopped = true; },
          stop: async () => {
            if (id === 1) oldTunnelClosed.release();
            if (id === 5) lanSocket?.destroy();
            peer.closed = true;
          }
        })
      };
      peers.push(peer); return peer;
    },
    managerPluginRoutes: {
      registerOperationsAsync: async () => {
        if (failing) throw new Error("controlled candidate registration failure");
        const id = created;
        return { stopAccepting() {}, dispose: async () => { if (id === 1) await oldDrain.promise; } };
      },
      registerUpgrades: () => ({ stopAccepting() {}, dispose: async () => {} }),
      registerHttpProxies: () => {
        const id = created;
        return { dispose: async () => { if (id === 1) await oldTunnelClosed.promise; } };
      }
    }
  };
  const fixture = await canonicalManagerPluginFixture("rabilink-relay", host);
  const plugin = fixture.module;
  const kernel = new GenerationRuntime({ host: "manager", readyRequires: ["manager.rabilink-relay@1"],
    hostServices: [{ capability: "host.manager.rabilink-relay@2", value: fixture.ports },
      { capability: "manager.core@1", value: {} }, { capability: "manager.persona@1", value: {} }],
    executor: { prepare: async () => plugin }
  });
  t.after(() => { oldDrain.release(); oldTunnelClosed.release(); return kernel.dispose(); });
  const candidate = (revision: string): PluginCandidate => ({ instanceId: "fixture:peer", revision, config: {},
    manifest: fixture.manifest,
    entry: { execution: "in_process", path: fixture.entry }
  });
  await kernel.switch([candidate("one")]);
  assert.equal(active, 1); initialSync = host.syncActiveRabiLinkRelay;
  failing = true;
  await kernel.switch([candidate("bad")]).catch(() => {});
  assert.equal(active, 1); assert.equal(publications, 1); assert.equal(sharedStops, 0);
  assert.equal(host.syncActiveRabiLinkRelay, initialSync); assert.equal(peers[1].closed, true);
  assert.equal(peers[0].stopped, false);
  failing = false;
  failPublication = true;
  await assert.rejects(kernel.switch([candidate("publish-failed")]), /controlled pointer publication failure/);
  assert.equal(active, 1); assert.equal(host.syncActiveRabiLinkRelay, initialSync);
  assert.equal(peers[0].stopped, false); assert.equal(peers[2].closed, true); assert.equal(sharedStops, 0);
  failPublication = false;
  const replacement = kernel.switch([candidate("two")]);
  // Publication is observable while the old accepted operation is still draining.
  const publishedPeer = () => active;
  for (let turn = 0; publishedPeer() !== 4 && turn < 30; turn++) await new Promise<void>(resolve => setImmediate(resolve));
  assert.equal(active, 4); assert.equal(peers[0].closed, false); assert.equal(sharedStops, 0);
  oldDrain.release();
  assert.equal(await Promise.race([replacement.then(() => true), delay(1200, false, { ref: false })]), true,
    "the old tunnel must close before joining proxy requests that use it");
  assert.equal(peers[0].closed, true); assert.equal(active, 4); assert.equal(sharedStops, 0);
  await kernel.switch([candidate("one")]); // Fresh candidate for an explicit rollback.
  assert.equal(active, 5); assert.equal(publications, 4); assert.equal(sharedStops, 0);
  await peerLan.start();
  const client = net.connect(peerLan.boundAddress()!.port, "127.0.0.1");
  client.write("GET /fixture HTTP/1.1\r\nHost: localhost\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n");
  await lanUpgraded.promise;
  const retiring = kernel.dispose();
  try {
    assert.equal(await Promise.race([retiring.then(() => true), delay(1200, false, { ref: false })]), true,
      "the native Peer owner must close the upgraded socket that the shared LAN listener is draining");
  } finally {
    client.destroy(); lanSocket?.destroy();
    await retiring;
  }
  assert.equal(active, undefined); assert.equal(sharedStops, 3);
});

test("Relay keeps an accepted operation fenced across disposal timeout and recovers only after late close",
  { timeout: 20_000 }, async t => {
  const accepted = gate(), closing = gate(), closed = gate();
  const starts: number[] = [], stops: number[] = [];
  let created = 0, published: number | undefined;
  const idle = () => ({ stopAccepting() {}, async dispose() {} });
  const shared = { async stop() {} };
  const fixture = await canonicalManagerPluginFixture("rabilink-relay", {
    managerListenerReady: true, async syncActiveRabiLinkRelay() {}, async syncRabiLinkRelayRuntime() {},
    peerLanServer: shared, rabiLinkRelayRuntime: shared, rabiLinkAccountRuntime: shared,
    createDirectVideoReceiver: () => shared, createDirectVideoOperations: () => [], createRabiLinkAgentDeviceOperations: () => [],
    createPeerRuntime() {
      const id = ++created;
      return {
        operations: [{ id }], httpOperations: [], upgradeOperation: {}, start() { starts.push(id); },
        ...createPeerRuntimeOwner({
          publish() { published = id; }, rollback() {}, stopAccepting() {},
          unpublish() { if (published === id) published = undefined; },
          async stop() {
            stops.push(id);
            if (id === 1) { closing.release(); await closed.promise; }
          }
        })
      };
    },
    managerPluginRoutes: {
      registerUpgrades: idle, registerHttpProxies: idle,
      async registerOperationsAsync(_instance: string, operations: { id: number }[]) {
        return operations[0]?.id === 1 ? { ...idle(), dispose: () => accepted.promise } : idle();
      }
    }
  });
  const instanceId = "manager:rabilink-relay";
  const kernel = new GenerationRuntime({ host: "manager",
    hostServices: [{ capability: "host.manager.rabilink-relay@2", value: fixture.ports },
      { capability: "manager.core@1", value: {} }, { capability: "manager.persona@1", value: {} }],
    executor: { prepare: async () => fixture.module }
  });
  t.after(async () => {
    accepted.release(); closed.release();
    await kernel.dispose();
  });
  const change = (revision: string) => kernel.switch([{ instanceId, revision, config: {}, manifest: fixture.manifest,
    entry: { execution: "in_process", path: fixture.entry } }]);
  await change("first");
  const original = (await kernel.settle()).records.find(r => r.identity.instanceId === instanceId)!.identity.activationId;
  await change("superseding");
  await assert.rejects(kernel.settle(instanceId), /retirement is unconfirmed/);
  const pending = () => kernel.pendingRetirements().find(r => r.identity.activationId === original);
  assert.equal(pending()?.status, "retirement_unconfirmed");
  assert.match(kernel.current().cleanupDiagnostics.find(d => d.activationId === original)!.message,
    /disposal timed out: prepared Manager RabiLink Relay owner/);
  assert.equal(stops.includes(1), false);
  assert.deepEqual(starts, [1]);
  accepted.release();
  await closing.promise;
  const blocked = await change("before-native-close");
  assert.equal(blocked.generation.records.find(r => r.identity.instanceId === instanceId)?.status, "failed");
  assert.equal(created, 2, "a timed-out owner still excludes another preparation");
  assert.equal(pending()?.status, "retirement_unconfirmed");
  closed.release();
  await new Promise<void>(resolve => setImmediate(resolve));
  const settled = await kernel.settle(instanceId);
  assert.equal(pending(), undefined);
  assert.ok(settled.cleanupDiagnostics.some(d => d.activationId === original && d.lateConfirmed));
  assert.deepEqual(starts, [1], "late completion cannot revive a superseded startup");
  await change("recovered");
  await kernel.settle(instanceId);
  assert.equal(published, 3);
  assert.deepEqual(starts, [1, 3]);
  assert.equal(stops.filter(id => id === 1).length, 1);
});

test("old Relay probes and directory reads retire without waiting on shared discovery", async t => {
  const root = mkdtempSync(path.join(os.tmpdir(), "peer-retire-probe-"));
  const started = gate(), release = gate();
  let calls = 0, status = 0;
  const peer = new PeerTunnelRuntime({
    dataDir: root, deviceId: "local", generation: "old", readOnly: false,
    relay: () => ({ url: "http://127.0.0.1", token: "fixture" }),
    accountRelay: () => ({ url: "http://127.0.0.1", token: "fixture", accountId: "fixture" }),
    discover: async () => { calls++; started.release(); await release.promise; return []; },
    allowApplicationConnection: () => true, services: () => ({}), onStatus: () => { status++; },
    signal: async () => { throw new Error("Unexpected signal"); }
  });
  t.after(async () => { release.release(); await peer.stop(); rmSync(root, { recursive: true, force: true }); });
  const probe = peer.probe(["remote"]);
  await started.promise;
  const read = peer.directory(false, "observation");
  peer.stopObservations();
  const drain = Promise.all([assert.rejects(probe, { name: "AbortError" }), assert.rejects(read, { name: "AbortError" })]);
  const retirement = drain.then(() => peer.stop());
  assert.equal(await Promise.race([retirement.then(() => true), delay(1000, false, { ref: false })]), true);
  release.release();
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.equal(calls, 1);
  assert.equal(status, 0);
});

test("retirement aborts a stalled account probe response without publishing a failed status", { timeout: 5000 }, async t => {
  const root = mkdtempSync(path.join(os.tmpdir(), "peer-probe-body-"));
  const started = gate(), closed = gate();
  const server = http.createServer((request, response) => {
    request.resume();
    response.once("close", closed.release);
    response.writeHead(200, { "content-type": "application/json" });
    response.write('{"data":');
    started.release();
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const relay = { url: "http://127.0.0.1:" + address.port, accountId: "fixture", token: "fixture" };
  const statuses: unknown[] = [];
  const peer = new PeerTunnelRuntime({
    dataDir: root, deviceId: "local", generation: "old", relay: () => relay, accountRelay: () => relay,
    discover: async () => [{ id: "remote", name: "remote", deviceKind: "pc", online: true,
      capabilities: ["host-account-http-v1"], peerUrls: [] }],
    allowApplicationConnection: () => true, services: () => ({}), onStatus: value => statuses.push(value),
    signal: async () => { throw new Error("Unexpected signal"); }
  });
  t.after(async () => {
    server.close(); server.closeAllConnections();
    await peer.stop();
    rmSync(root, { recursive: true, force: true });
  });
  const probe = peer.probe(["remote"]);
  await started.promise;
  peer.stopObservations();
  await assert.rejects(probe, { name: "AbortError" });
  await closed.promise;
  assert.deepEqual(statuses, []);
});

test("session retirement joins accepted writes and native producer cleanup", async () => {
  const sendGate = gate(), producerGate = gate();
  const channel = new EventEmitter() as TunnelChannel;
  channel.send = async () => { await sendGate.promise; };
  channel.close = () => { channel.emit("close"); };
  const session = new TunnelSession({} as never, {} as never, channel, { encode: () => Buffer.from("fixture"), decode: () => ({}) }, true);
  const stream = session.open({ service: "fixture", method: "GET", path: "/slow", headers: {} });
  await new Promise<void>(resolve => setImmediate(resolve));
  session.trackProducer(producerGate.promise);
  let done = false;
  const closing = session.close().then(() => { done = true; });
  assert.equal(session.closed, true); assert.equal(stream.destroyed, true);
  await new Promise<void>(resolve => setImmediate(resolve)); assert.equal(done, false);
  sendGate.release(); await new Promise<void>(resolve => setImmediate(resolve)); assert.equal(done, false);
  producerGate.release(); await closing; assert.equal(stream.closed, true);
  await session.close();
});

test("connection retirement cancels and joins a real pending connection producer", async () => {
  const cleanup = gate(), entered = gate(); let cancelled = false;
  const connections = new PeerConnections(async (_peer, _transport, signal) => {
    entered.release();
    await new Promise<void>(resolve => signal.addEventListener("abort", () => { cancelled = true; resolve(); }, { once: true }));
    await cleanup.promise;
    throw new Error("cancelled fixture producer");
  });
  const pending = connections.get({ id: "fixture", name: "fixture", online: true, trusted: true, supported: true, peerUrls: [] }).catch(() => {});
  await entered.promise; let stopped = false;
  const stopping = connections.stop().then(() => { stopped = true; });
  await new Promise<void>(resolve => setImmediate(resolve)); assert.equal(cancelled, true); assert.equal(stopped, false);
  cleanup.release(); await Promise.all([pending, stopping]);
  await assert.rejects(connections.get({ id: "fixture", name: "fixture", online: true, trusted: true, supported: true, peerUrls: [] }), /stopped/);
});

test("a connection returned after cancellation is closed and joined before retirement completes", async () => {
  const entered = gate(), nativeClose = gate();
  const channel = new EventEmitter() as TunnelChannel;
  channel.send = async () => {};
  channel.close = async () => { await nativeClose.promise; channel.emit("close"); };
  const late = new TunnelSession({} as never, {} as never, channel, { encode: () => Buffer.alloc(0), decode: () => ({}) }, true);
  const connections = new PeerConnections(async (_peer, _transport, signal) => {
    entered.release();
    await new Promise<void>(resolve => signal.addEventListener("abort", () => resolve(), { once: true }));
    return late;
  });
  const acquiring = connections.get({ id: "late", name: "late", online: true, trusted: true, supported: true, peerUrls: [] }).catch(() => {});
  await entered.promise;
  let done = false;
  const stopping = connections.stop().then(() => { done = true; });
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.equal(late.closed, true); assert.equal(done, false);
  nativeClose.release(); await Promise.all([stopping, acquiring]); assert.equal(done, true);
});

test("RTC retirement joins the accepted signalling producer after cancellation", { timeout: 15000 }, async () => {
  const rtc = new TunnelRtc([]), signalling = gate(), cleanup = gate(), controller = new AbortController();
  const connecting = rtc.connect(async () => {
    signalling.release(); await cleanup.promise;
    throw new Error("cancelled signalling producer");
  }, controller.signal).catch(() => {});
  await signalling.promise; controller.abort();
  let stopped = false;
  const stopping = rtc.stop().then(() => { stopped = true; });
  await new Promise<void>(resolve => setImmediate(resolve)); assert.equal(stopped, false);
  cleanup.release(); await Promise.all([connecting, stopping]); assert.equal(stopped, true);
});

test("signed in-memory Peer handles native HEAD and retires real served HTTP producer", async t => {
  const folder = mkdtempSync(path.join(os.tmpdir(), "peer-retirement-"));
  t.after(() => rmSync(folder, { force: true, recursive: true }));
  const a = loadTunnelIdentity(path.join(folder, "a.json"), "a", "fixture"), b = loadTunnelIdentity(path.join(folder, "b.json"), "b", "fixture");
  const ac = new EventEmitter() as TunnelChannel, bc = new EventEmitter() as TunnelChannel;
  let disconnected = false;
  ac.send = async bytes => { setImmediate(() => { if (!disconnected) bc.emit("data", bytes); }); };
  bc.send = async bytes => { setImmediate(() => { if (!disconnected) ac.emit("data", bytes); }); };
  ac.close = bc.close = () => { if (!disconnected) { disconnected = true; ac.emit("close"); bc.emit("close"); } };
  const [caller, receiver] = await Promise.all([
    establishTunnel(ac, a, { deviceId: b.deviceId, publicKey: b.publicKey, services: ["fixture"] }, true, AbortSignal.timeout(2000)),
    establishTunnel(bc, b, { deviceId: a.deviceId, publicKey: a.publicKey, services: ["fixture"] }, false, AbortSignal.timeout(2000))
  ]);
  t.after(async () => { await Promise.all([caller.close(), receiver.close()]); });
  const started = gate(), remoteClosed = gate();
  const server = http.createServer((request, response) => {
    if (request.method === "HEAD") { request.resume(); response.writeHead(200, { "x-fixture": "head" }); response.end("no HEAD bytes"); return; }
    response.once("close", remoteClosed.release); started.release(); response.writeHead(200); response.write("pending");
    request.resume();
  });
  server.listen(0, "127.0.0.1"); await once(server, "listening");
  t.after(() => { server.closeAllConnections(); server.close(); });
  serveTunnel(receiver, () => ({ fixture: { baseUrl: `http://127.0.0.1:${(server.address() as import("node:net").AddressInfo).port}` } }));
  const front = http.createServer((request, response) => { void proxyTunnel(caller, "fixture", "/head", request, response); });
  front.listen(0, "127.0.0.1"); await once(front, "listening");
  t.after(() => { front.closeAllConnections(); front.close(); });
  await new Promise<void>((resolve, reject) => {
    const request = http.request(`http://127.0.0.1:${(front.address() as import("node:net").AddressInfo).port}`, { method: "HEAD" }, response => {
      assert.equal(response.statusCode, 200); assert.equal(response.headers["x-fixture"], "head");
      response.on("data", () => reject(new Error("HEAD emitted response bytes"))); response.once("end", resolve); response.resume();
    }); request.once("error", reject); request.end();
  });
  const stream = caller.open({ service: "fixture", method: "GET", path: "/slow", headers: {} }); stream.end();
  await started.promise;
  await receiver.close();
  await remoteClosed.promise;
  assert.equal(stream.destroyed, true);
});

test("Peer publication cleanup preserves falsy failures and joins the original stop", async () => {
  const cleanup = gate(); const calls: string[] = [];
  let reentrant: Promise<void> | undefined;
  const owner = createPeerRuntimeOwner({ publish() {}, rollback() {},
    stopAccepting() { calls.push("fence"); reentrant = owner.stop(); throw undefined; },
    unpublish() { calls.push("unpublish"); },
    async stop() { calls.push("stop"); await cleanup.promise; }
  });
  owner.publish(); const stopping = owner.stop();
  assert.equal(stopping, reentrant); assert.equal(stopping, owner.stop());
  let settled = false; void stopping.then(() => { settled = true; }, () => { settled = true; });
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.deepEqual(calls, ["fence", "unpublish", "stop"]); assert.equal(settled, false);
  cleanup.release(); await assert.rejects(stopping, error => error === undefined);
});
test("one native channel close failure is retained while other sessions and producers join", async () => {
  const producer = gate(), healthyClose = gate(); let healthyClosed = false;
  const make = (close: () => Promise<void>) => {
    const channel = new EventEmitter() as TunnelChannel; channel.send = async () => {}; channel.close = close;
    return new TunnelSession({} as never, {} as never, channel, {encode:()=>Buffer.alloc(0),decode:()=>({})},true);
  };
  const bad = make(async () => { throw undefined; }); bad.trackProducer(producer.promise);
  const healthy = make(async () => { await healthyClose.promise; healthyClosed = true; });
  const pool = new PeerConnections(async () => { throw new Error("no new connections"); });
  const own = Reflect.get(pool,"own"); own.call(pool,bad,"bad"); own.call(pool,healthy,"healthy");
  const stopped = pool.stop(); assert.equal(stopped,pool.stop());
  let settled = false; void stopped.then(()=>{settled=true;},()=>{settled=true;});
  await new Promise<void>(resolve=>setImmediate(resolve)); assert.equal(settled,false);
  producer.release(); await new Promise<void>(resolve=>setImmediate(resolve)); assert.equal(settled,false);
  healthyClose.release(); await assert.rejects(stopped,error=>error===undefined); assert.equal(healthyClosed,true);
  assert.equal(bad.close(),bad.close()); await assert.rejects(bad.close(),error=>error===undefined);
});

for (const previous of [false, true]) {
  test("account retirement preserves a failed socket close " + (previous ? "after invalidation" : "during stop"), { timeout: 10_000 }, async t => {
    const folder = mkdtempSync(path.join(os.tmpdir(), "peer-account-stop-"));
    const account = new RabiLinkAccountTunnel({
      dataDir: folder, generation: "fixture",
      relay: () => ({ url: "http://127.0.0.1", token: "fixture", accountId: "fixture", deviceId: "fixture" }),
      discover: async () => [], services: () => ({}), onStatus() {}
    });
    const server = net.createServer(socket => socket.on("error", () => socket.destroy()));
    server.listen(0, "127.0.0.1"); await once(server, "listening");
    const socket = net.connect((server.address() as net.AddressInfo).port, "127.0.0.1");
    const cleanup = gate();
    t.after(async () => {
      cleanup.release(); socket.destroy(); server.close();
      await account.stop().catch(() => {});
      rmSync(folder, { recursive: true, force: true });
    });
    await once(socket, "connect");
    const channel = new EventEmitter() as TunnelChannel;
    const failure = new Error("controlled socket failure");
    let closes = 0;
    channel.send = async () => {};
    channel.close = () => new Promise<void>((resolve, reject) => {
      closes++;
      socket.once("error", reject);
      socket.once("close", hadError => { channel.emit("close"); if (!hadError) resolve(); });
      socket.destroy(failure);
    });
    const session = new TunnelSession({} as never, {} as never, channel, { encode: () => Buffer.alloc(0), decode: () => ({}) }, true);
    const tunnel = account.runtime()!;
    Reflect.get(tunnel.connections, "own").call(tunnel.connections, session, "remote", "lan");
    session.trackProducer(cleanup.promise);
    if (previous) {
      account.invalidateAll();
      cleanup.release();
      await assert.rejects(tunnel.stop(), error => error === failure);
      await new Promise<void>(resolve => setImmediate(resolve));
    }
    const retirement = account.stop();
    let returned = false;
    void retirement.then(() => { returned = true; }, () => { returned = true; });
    if (!previous) {
      await new Promise<void>(resolve => setImmediate(resolve));
      assert.equal(returned, false, "must join the producer even on socket failure");
      cleanup.release();
    }
    await assert.rejects(retirement, error => error === failure);
    await assert.rejects(account.stop(), error => error === failure);
    assert.equal(closes, 1);
  });
}

test("RTC stop retains a native close failure observed before final retirement", async () => {
  const rtc = new TunnelRtc([]), current = Reflect.get(rtc,"create").call(rtc);
  const original = current.peer.close.bind(current.peer);
  current.peer.close = async () => { await original(); throw false; };
  await assert.rejects(current.close(),error=>error===false);
  const stopped = rtc.stop(); assert.equal(stopped,rtc.stop()); await assert.rejects(stopped,error=>error===false);
});
