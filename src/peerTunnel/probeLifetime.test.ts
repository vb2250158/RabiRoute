import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import http from "node:http";
import test from "node:test";
import { setImmediate as turn } from "node:timers/promises";
import { listenManagerEndpoint } from "../managerEndpointPolicy.js";
import type { TunnelChannel } from "./channelContract.js";
import { PeerConnections } from "./connections.js";
import { proxyTunnel, serveTunnel } from "./http.js";
import { TunnelSession } from "./session.js";

const peer = { id: "fixture", name: "Fixture", online: true, supported: true, trusted: true, peerUrls: [] };

// Delay all return frames together, preserving order, while the caller's clock advances.
async function fixture(t: test.TestContext) {
  const a = new EventEmitter() as TunnelChannel, b = new EventEmitter() as TunnelChannel;
  let closed = false, blocked = false, dials = 0;
  const held: Buffer[] = [];
  const deliver = (channel: TunnelChannel, bytes: Buffer) => {
    setImmediate(() => { if (!closed) channel.emit("data", bytes); });
  };
  a.send = async bytes => deliver(b, bytes);
  b.send = async bytes => { if (blocked) held.push(bytes); else deliver(a, bytes); };
  a.close = b.close = () => { if (!closed) { closed = true; a.emit("close"); b.emit("close"); } };
  const codec = { encode: (frame: unknown) => Buffer.from(JSON.stringify(frame)), decode: (bytes: Buffer) => JSON.parse(bytes.toString()) };
  const hello = { deviceId: peer.id, generation: "test", publicKey: "test", ephemeral: "test", nonce: "test", target: "caller", signature: "test" };
  const grant = { deviceId: peer.id, publicKey: "test", services: ["manager"] };
  const caller = new TunnelSession(hello, grant, a, codec, true);
  const receiver = new TunnelSession(hello, grant, b, codec, false);
  const pool = new PeerConnections(async () => { dials++; return caller; });
  t.after(async () => { await pool.stop(); await receiver.close(); });
  await pool.get(peer);
  const requests: string[] = [];
  let accept!: (response: http.ServerResponse) => void;
  const server = async (handler: http.RequestListener) => {
    const listener = http.createServer(handler);
    const { baseUrl } = await listenManagerEndpoint({ server: listener, host: "127.0.0.1", policy: { mode: "auto" } });
    t.after(() => { listener.closeAllConnections(); listener.close(); });
    return baseUrl;
  };
  const baseUrl = await server((req, res) => {
    req.resume();
    req.once("end", () => { requests.push(req.method!); accept(res); });
  });
  serveTunnel(receiver, () => ({ manager: { baseUrl } }));
  const front = await server((req, res) => {
    void proxyTunnel(caller, "manager", req.url!, req, res).catch(() => res.destroy());
  });
  async function open(method: "GET" | "POST") {
    const accepted = new Promise<http.ServerResponse>(resolve => { accept = resolve; });
    const path = method === "POST" ? "/api/test-write" : "/api/agent/thread-directory?scope=local&provider=codex&limit=1&offset=0";
    const result = fetch(front + path, { method, body: method === "POST" ? "test" : undefined })
      .then(async response => ({ status: response.status, body: await response.text() }));
    return { backend: await accepted, result };
  }
  return {
    pool, caller, open, requests, dials: () => dials, disconnect: () => b.close(),
    pause() { blocked = true; },
    resume() { blocked = false; for (const bytes of held.splice(0)) deliver(a, bytes); }
  };
}

test("a late shared latency probe preserves pending HTTP reads and accepted writes without replay", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const f = await fixture(t);
  const read = await f.open("GET"), write = await f.open("POST");
  f.pause();
  const observation = f.pool.refreshLatency([peer.id]);
  await turn();
  t.mock.timers.tick(3_000);
  await observation;
  t.mock.timers.tick(3_514);
  f.resume();
  read.backend.end("read");
  write.backend.end("receipt");
  const replies = await Promise.all([read.result, write.result]);
  assert.deepEqual(f.requests, ["GET", "POST"]);
  assert.deepEqual(replies, [{ status: 200, body: "read" }, { status: 200, body: "receipt" }]);
  t.mock.timers.tick(6_000);
  assert.equal(f.dials(), 1);
  assert.equal(f.caller.closed, false);
});

test("an explicit stale probe forgets the old RTT, shares the read and does not dial again", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const f = await fixture(t);
  const read = await f.open("GET");
  const measuredAt = f.pool.snapshot(peer).measuredAt!;
  t.mock.method(Date, "now", () => measuredAt + 6_000);
  f.pause();
  const probe = f.pool.get(peer, true);
  await turn();
  t.mock.timers.tick(3_000);
  assert.equal(await probe, f.caller);
  f.resume();
  read.backend.end("ready");
  assert.deepEqual(await read.result, { status: 200, body: "ready" });
  assert.deepEqual(f.requests, ["GET"]);
  assert.equal(f.dials(), 1);
  assert.equal(f.pool.snapshot(peer).latencyMs, null);
  assert.equal(f.pool.snapshot(peer).measuredAt, null);
  await f.pool.refreshLatency([peer.id]);
  assert.equal(typeof f.pool.snapshot(peer).latencyMs, "number");
});

test("a silent stream closes at the original deadline despite further probe timeouts", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const f = await fixture(t);
  const write = await f.open("POST");
  f.pause();
  for (let i = 0; i < 2; i++) {
    const pending = f.pool.refreshLatency([peer.id]);
    await turn();
    t.mock.timers.tick(3_000);
    await pending;
  }
  t.mock.timers.tick(2_999);
  assert.equal(f.caller.closed, false);
  t.mock.timers.tick(1);
  assert.equal(f.caller.closed, true);
  const failed = await write.result;
  assert.equal(failed.status, 502);
  assert.match(failed.body, /unknown/);
  assert.deepEqual(f.requests, ["POST"]);
  assert.equal(f.dials(), 1);
});

test("a silent idle session still closes on the first probe timeout", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const f = await fixture(t);
  f.pause();
  const pending = f.pool.refreshLatency([peer.id]);
  await turn();
  t.mock.timers.tick(3_000);
  await pending;
  assert.equal(f.caller.closed, true);
  assert.equal(f.pool.snapshot(peer).state, "idle");
});

for (const cause of ["revoke", "disconnect", "shutdown"]) {
  test("a delayed probe never defers " + cause, async t => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const f = await fixture(t);
    const read = await f.open("GET");
    f.pause();
    const pending = f.pool.refreshLatency([peer.id]);
    await turn();
    t.mock.timers.tick(3_000);
    await pending;
    assert.equal(f.caller.closed, false);
    if (cause === "revoke") f.pool.revoke(peer.id);
    else if (cause === "disconnect") f.disconnect();
    else void f.pool.stop();
    assert.equal(f.caller.closed, true);
    f.resume();
    read.backend.end("never disclose this");
    const failed = await read.result;
    assert.equal(failed.status, 502);
    assert.doesNotMatch(failed.body, /never disclose/);
    assert.deepEqual(f.requests, ["GET"]);
    assert.equal(f.caller.streams.size, 0);
  });
}
