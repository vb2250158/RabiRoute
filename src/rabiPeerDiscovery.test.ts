import assert from "node:assert/strict";
import http from "node:http";
import { test } from "node:test";
import { configureTimeouts, readTimeoutOverrides } from "./shared/timeoutSettings.js";
import { discoverRabiPeers, peerDeviceKind, peerDiscoveryPage } from "./rabiPeerDiscovery.js";

test("device types remain extensible and legacy names or capabilities never imply a PC", () => {
  assert.equal(peerDeviceKind(" PC "), "pc");
  assert.equal(peerDeviceKind("sensor"), "sensor");
  assert.equal(peerDeviceKind(undefined), "unknown");
  assert.equal(peerDeviceKind("invalid/type"), "unknown");
  const peers = [
    { id: "a", deviceKind: "pc", online: true },
    { id: "b", deviceKind: "phone", online: false },
    { id: "c", deviceKind: "glasses", online: true },
    { id: "rabi-pc-legacy", online: true, capabilities: ["tasks"] }
  ];
  const all = peerDiscoveryPage(peers, new URLSearchParams());
  assert.equal(all.summary.total, 4);
  assert.equal(all.summary.online, 3);
  assert.equal(all.summary.byDeviceKind.pc, 1);
  assert.equal(all.summary.byDeviceKind.unknown, 1);
  assert.deepEqual(peerDiscoveryPage(peers, new URLSearchParams("deviceKind=pc&online=true")).peers.map(peer => peer.id), ["a"]);
  assert.deepEqual(peerDiscoveryPage(peers, new URLSearchParams("online=false")).peers.map(peer => peer.id), ["b"]);
  assert.equal(peerDiscoveryPage(peers, new URLSearchParams("deviceKind=watch")).summary.total, 0);
  assert.throws(() => peerDiscoveryPage(peers, new URLSearchParams("online=yes")));
  assert.throws(() => peerDiscoveryPage(peers, new URLSearchParams("deviceKind=bad/type")));
  assert.equal(peers[3].deviceKind, undefined);
});

test("discovery normalizes missing types from an older Relay without guessing from IDs", async () => {
  const server = http.createServer((_req, res) => {
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({ peers: [
      { id: "rabi-phone", name: "rabi-phone", online: false, capabilities: [], peerUrls: [] },
      { id: "explicit", name: "explicit", deviceKind: "pc", online: true, capabilities: [], peerUrls: [] }
    ] }));
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  try {
    const address = server.address() as { port: number };
    const peers = await discoverRabiPeers({ url: `http://127.0.0.1:${address.port}`, token: "fixture", deviceId: "self", deviceGuid: "self-guid" });
    assert.equal(peers[0].deviceKind, "unknown");
    assert.equal(peers[1].deviceKind, "pc");
  } finally { server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())); }
});

test("peer discovery derives each remote PC version from its own advertisement", async t => {
  const server = http.createServer((_req, res) => {
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({ peers: [
      { id: "remote", name: "Remote", deviceKind: "pc", online: true, capabilities: ["rabi-pc-version-0.3.17"], peerUrls: [] },
      { id: "old", name: "Old", deviceKind: "pc", online: true, capabilities: [], peerUrls: [], rabiPcVersion: "99.9.9" },
      { id: "conflict", name: "Conflict", deviceKind: "pc", online: true, capabilities: ["rabi-pc-version-0.3.18", "rabi-pc-version-0.3.19"], peerUrls: [] },
      { id: "phone", name: "Phone", deviceKind: "phone", online: true, capabilities: ["rabi-pc-version-0.3.19"], peerUrls: [] }
    ] }));
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const { port } = server.address() as { port: number };
  const peers = await discoverRabiPeers({ url: `http://127.0.0.1:${port}`, token: "fixture", deviceId: "self", deviceGuid: "self-guid" });
  assert.deepEqual(peers.map(peer => peer.rabiPcVersion), ["0.3.17", null, null, null]);
  assert.deepEqual(peerDiscoveryPage(peers, new URLSearchParams("deviceKind=pc")).peers.map(peer => peer.rabiPcVersion), ["0.3.17", null, null]);
});


test("capability directory keeps the connected local ASR computer", async t => {
  const server = http.createServer((req, res) => {
    const url = new URL(req.url!, "http://fixture");
    const local = { id: "local-pc", guid: "local-guid", name: "Local", deviceKind: "pc", online: true, capabilities: ["asr"], peerUrls: [] };
    const remote = { ...local, id: "remote-pc", guid: "remote-guid", name: "Remote" };
    const peers = [local, remote].filter(peer => peer.id !== url.searchParams.get("deviceId") && peer.guid !== url.searchParams.get("deviceGuid"));
    assert.equal(req.headers["x-rabilink-token"], "fixture");
    res.setHeader("content-type", "application/json"); res.end(JSON.stringify({ peers }));
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const { port } = server.address() as { port: number };
  const peers = await discoverRabiPeers({ url: `http://127.0.0.1:${port}`, token: "fixture", deviceId: "local-pc", deviceGuid: "local-guid" });
  assert.deepEqual(peers.filter(peer => peer.capabilities.includes("asr")).map(peer => peer.id), ["local-pc", "remote-pc"]);
});

test("discovery preserves valid peers around a malformed record and rejects a malformed directory", async t => {
  const healthy = { id: "healthy", name: "Healthy", online: true, deviceKind: "pc", capabilities: ["asr"], peerUrls: [] };
  let payload: unknown = { peers: [healthy, null, { id: 42, online: true }, { id: "bad-online", online: "true" },
    { id: "partial", online: true, capabilities: [null, "tasks"], peerUrls: false }, { ...healthy, id: "last" }] };
  const server = http.createServer((_req, res) => { res.end(JSON.stringify(payload)); });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const { port } = server.address() as { port: number };
  const relay = { url: `http://127.0.0.1:${port}`, token: "fixture", deviceId: "self", deviceGuid: "self-guid" };
  const peers = await discoverRabiPeers(relay);
  assert.deepEqual(peers.map(peer => peer.id), ["healthy", "partial", "last"]);
  assert.deepEqual(peers[0].capabilities, ["asr"]);
  assert.deepEqual(peers[1].capabilities, ["tasks"]);
  assert.deepEqual(peers[1].peerUrls, []);
  payload = { peers: [] };
  assert.deepEqual(await discoverRabiPeers(relay), []);
  payload = null;
  await assert.rejects(discoverRabiPeers(relay), /device discovery failed/);
});

for (const phase of ["headers", "body"]) {
  test("peer discovery releases the shared read if " + phase + " ignore cancellation", async t => {
    const previous = readTimeoutOverrides();
    t.after(() => configureTimeouts(previous));
    configureTimeouts({ ...previous, "backend.rabiPeerDiscovery.discoverRabiPeers.AbortSignal.timeout.request": 30 });
    const relay = { url: "https://relay.example.invalid", token: "fixture", deviceId: "self", deviceGuid: "local" };
    let release!: () => void;
    const held = new Promise<void>(resolve => { release = resolve; });
    let signal: AbortSignal | null | undefined;
    let calls = 0;
    t.mock.method(globalThis, "fetch", async (_url: string, options: RequestInit) => {
      if (++calls !== 1) return Response.json({ peers: [] });
      signal = options.signal;
      if (phase === "headers") await held;
      return { ok: true, json: async () => { await held; return { peers: [] }; } };
    });
    // The old implementation returns the late result although its signal expired.
    const fallback = setTimeout(release, 500);
    try {
      await assert.rejects(discoverRabiPeers(relay), { name: "TimeoutError" });
      assert.equal(signal?.aborted, true);
      assert.deepEqual(await discoverRabiPeers(relay), []);
      assert.equal(calls, 2);
    } finally {
      clearTimeout(fallback);
      release();
    }
  });
}
