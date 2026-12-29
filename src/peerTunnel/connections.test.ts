import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { setImmediate as nextTurn } from "node:timers/promises";
import test from "node:test";
import { PeerConnections, type TunnelCandidate } from "./connections.js";
import type { TunnelSession } from "./session.js";

const peer: TunnelCandidate = { id: "a", name: "A", online: true, supported: true, trusted: true, peerUrls: [] };
const lan = { ...peer, peerUrls: ["http://192.0.2.7:1234"] };

function session(): TunnelSession {
  const events = new EventEmitter();
  return Object.assign(events, {
    closed: false, streams: new Map(), ping: async () => 1,
    async close() {
      if (this.closed) return;
      this.closed = true;
      events.emit("close");
    }
  }) as unknown as TunnelSession;
}

function gate() {
  let release!: () => void;
  const wait = new Promise<void>(resolve => { release = resolve; });
  return { wait, release };
}

for (const route of ["first dial", "LAN upgrade"]) {
  test("a failed close from a late " + route + " is not a harmless dial cancellation", { timeout: 5000 }, async () => {
    const entered = gate(), closing = gate(), release = gate();
    const current = session(), late = session();
    const failure = route === "first dial" ? new Error("controlled late close failure") : false;
    let closes = 0;
    late.close = async () => { closes++; closing.release(); await release.wait; throw failure; };
    const pool = new PeerConnections(async (_peer, transport, signal) => {
      if (route === "LAN upgrade" && transport === "p2p") return current;
      entered.release();
      await new Promise<void>(resolve => signal.addEventListener("abort", () => resolve(), { once: true }));
      return late;
    });
    if (route === "LAN upgrade") await pool.get(peer);
    const attempt = Promise.allSettled([route === "first dial" ? pool.get(peer) : pool.reconsider(lan)]);
    await entered.wait;
    const retirement = pool.stop();
    let settled = false;
    void retirement.then(() => { settled = true; }, () => { settled = true; });
    await closing.wait;
    await nextTurn();
    assert.equal(settled, false);
    release.release();
    await attempt;
    await assert.rejects(retirement, error => error === failure);
    assert.equal(pool.stop(), retirement);
    assert.equal(closes, 1);
    if (route === "LAN upgrade") assert.equal(current.closed, true);
  });
}

test("overlapping stale probes share one measurement and reconnect once after the old session closes", async t => {
  const old = session(), replacement = session();
  let dials = 0;
  const pool = new PeerConnections(async () => {
    if (++dials === 1) return old;
    if (dials === 2) return replacement;
    throw new Error("duplicate reconnect");
  });
  t.after(() => pool.stop());
  const now = Date.now();
  const clock = t.mock.method(Date, "now", () => now);
  await pool.get(peer);
  clock.mock.mockImplementation(() => now + 6_000);

  let measurements = 0;
  old.ping = async () => {
    if (++measurements > 2) throw new Error("Tunnel probe already running.");
    await new Promise<void>(resolve => old.once("close", resolve));
    throw new Error("Tunnel disconnected.");
  };
  const results = Promise.allSettled(Array.from({ length: 8 }, () => pool.get(peer, true)));
  await nextTurn();
  await old.close();
  const settled = await results;
  assert.equal(dials, 2);
  assert.equal(measurements, 1);
  assert.ok(settled.every(result => result.status === "fulfilled" && result.value === replacement));
  assert.equal(pool.snapshot(peer).state, "connected");
});

for (const outcome of ["promote", "revoke", "close", "stop"] as const) {
  test(`a LAN announcement during two other dials is coalesced and revalidated on release: ${outcome}`, async t => {
    const original = session(), direct = session(), busy = gate();
    let active = 0, peak = 0, upgrades = 0;
    const pool = new PeerConnections(async (target, transport, signal) => {
      peak = Math.max(peak, ++active);
      try {
        if (target.id !== peer.id) {
          signal.addEventListener("abort", busy.release, { once: true });
          await busy.wait;
          return session();
        }
        if (transport === "p2p") return original;
        upgrades++;
        return direct;
      } finally { active--; }
    });
    t.after(() => pool.stop());
    await pool.get(peer);
    const calls = Promise.allSettled(["b", "c"].map(id => pool.get({ ...peer, id })));
    await nextTurn();
    assert.equal(active, 2);
    const work = Promise.all(Array.from({ length: 8 }, () => pool.reconsider(lan)));
    // Account directory snapshots need not contain the address learned over mDNS.
    pool.snapshot(peer);
    if (outcome === "revoke") pool.revoke(peer.id);
    if (outcome === "close") await original.close();
    if (outcome === "stop") await pool.stop();
    busy.release();
    await Promise.all([calls, work]);
    assert.equal(peak, 2);
    assert.equal(upgrades, outcome === "promote" ? 1 : 0);
    if (outcome === "promote") assert.equal(pool.establishedDirect(lan).session, direct);
    else assert.ok(original.closed);
  });
}

test("a LAN candidate that disconnects after ping never replaces the live P2P session", async t => {
  const live = session(), candidate = session();
  candidate.ping = async () => { await candidate.close(); return 1; };
  const pool = new PeerConnections(async (_, transport) => transport === "lan" ? candidate : live);
  t.after(() => pool.stop());
  await pool.get(peer);
  await pool.reconsider(lan);
  assert.equal(pool.establishedDirect(lan).session, live);
  assert.equal(pool.snapshot(lan).transport, "p2p");
});

for (const initial of [true, false]) {
  test(`a new address survives a pending ${initial ? "P2P connection" : "LAN upgrade"} and a directory refresh`, async t => {
    const live = session(), direct = session(), pause = gate();
    const next = { ...peer, peerUrls: ["http://192.0.2.8:1234"] };
    const attempts: string[] = [];
    const pool = new PeerConnections(async (target, transport) => {
      if (transport === "p2p") {
        if (initial) await pause.wait;
        return live;
      }
      attempts.push(...target.peerUrls);
      if (target.peerUrls.includes(next.peerUrls[0]!)) return direct;
      await pause.wait;
      throw new Error("stale LAN address");
    });
    t.after(() => pool.stop());
    if (!initial) await pool.get(peer);
    const pending = initial ? pool.get(peer) : pool.reconsider(lan);
    await nextTurn();
    await pool.reconsider(next);
    await pool.reconsider(next);
    pool.snapshot(peer);
    pause.release();
    await pending;
    await nextTurn();
    assert.equal(pool.establishedDirect(next).session, direct);
    assert.deepEqual(attempts, initial ? next.peerUrls : [...lan.peerUrls, ...next.peerUrls]);
  });
}

test("an address discovered while switching from relay to P2P is still checked", async t => {
  const pause = gate(), relay = session(), p2p = session(), direct = session();
  const attempts: string[] = [];
  const pool = new PeerConnections(async (_, transport) => {
    attempts.push(transport);
    if (transport === "lan") return direct;
    if (transport === "relay") return relay;
    if (attempts.length === 1) throw new Error("no P2P route yet");
    await pause.wait;
    return p2p;
  });
  t.after(() => pool.stop());
  assert.equal(await pool.get(peer), relay);
  const upgrade = pool.reconsider(peer);
  await nextTurn();
  await pool.reconsider(lan);
  pause.release();
  await upgrade;
  assert.deepEqual(attempts, ["p2p", "relay", "p2p", "lan"]);
  assert.equal(pool.establishedDirect(lan).session, direct);
});

test("a new LAN address announced during the first dial is tried before P2P", async t => {
  const pause = gate(), direct = session();
  const next = { ...peer, peerUrls: [...lan.peerUrls, "http://192.0.2.8:1234"] };
  const attempts: string[] = [];
  const pool = new PeerConnections(async (target, transport) => {
    if (transport !== "lan") { attempts.push(transport); return session(); }
    attempts.push(...target.peerUrls);
    if (target.peerUrls.includes(next.peerUrls[1]!)) return direct;
    await pause.wait;
    throw new Error("old LAN address failed");
  });
  t.after(() => pool.stop());
  const pending = pool.get(lan);
  await nextTurn();
  await pool.reconsider(next);
  pool.snapshot(peer);
  pause.release();
  assert.equal(await pending, direct);
  assert.deepEqual(attempts, next.peerUrls);
});

test("a LAN address lost during initial verification leaves the verified P2P session usable", async t => {
  const pause = gate(), live = session(), candidate = session();
  candidate.ping = async () => { await candidate.close(); return 1; };
  const pool = new PeerConnections(async (_, transport) => {
    if (transport === "lan") return candidate;
    if (transport !== "p2p") throw new Error("unexpected relay");
    await pause.wait;
    return live;
  });
  t.after(() => pool.stop());
  const pending = pool.get(peer);
  await nextTurn();
  await pool.reconsider(lan);
  pause.release();
  assert.equal(await pending, live);
  assert.equal(live.closed, false);
  assert.equal(pool.snapshot(peer).transport, "p2p");
});
