import assert from "node:assert/strict";
import test from "node:test";
import { setTimeout as pause } from "node:timers/promises";
import { createBilibiliAdapter } from "./adapter.js";
import { accountGuard, roomOwner } from "./roomIdentity.js";

test("matches a verified room owner only by UID, caches one successful lookup and fails closed on an unrelated room", async () => {
  let calls = 0;
  const signal = new AbortController().signal;
  const guard = accountGuard(async (room, abort) => roomOwner(room, abort, async (url, init) => {
    calls++;
    assert.equal(init?.credentials, "omit");
    assert.equal(init?.redirect, "error");
    assert.equal(new URL(String(url)).searchParams.get("id"), room);
    return Response.json({ code: 0, data: { room_id: 10, uid: 20 } });
  }));
  await guard.open("10", "20", signal);
  await guard.check("20", signal);
  assert.equal(calls, 1);
  await assert.rejects(guard.check("21", signal), /主播 UID/);
  guard.close();
  await assert.rejects(guard.open("11", "20", signal), /核对/);
});

for (const mode of ["inbox", "live", "both", "mismatch"]) {
  test("a single Bilibili endpoint owns " + mode, async t => {
    const hasInbox = mode !== "live";
    const hasLive = mode !== "inbox";
    const account = { uid: "10", endpointAccountId: "fixture", accountLabel: "fixture", sessdata: "fixture", verifiedAt: new Date().toISOString() };
    let opened = 0, closed = 0, lookups = 0, sockets = 0;
    const states: Record<string, unknown>[] = [];
    const { mkdtemp, rm } = await import("node:fs/promises");
    const dir = await mkdtemp((await import("node:path")).join((await import("node:os")).tmpdir(), "bili-endpoint-"));
    t.after(() => rm(dir, { recursive: true, force: true }));
    const endpoint = createBilibiliAdapter({
      dataDir: dir, route: hasLive ? { bilibiliLiveAppId: "9" } : {},
      writeStatus: state => states.push(state),
      lookup: async () => { lookups++; return mode === "mismatch" ? "11" : "10"; },
      inbox: {
        credentials: { resolve: async () => hasInbox ? account : undefined, summary: () => hasInbox ? account : undefined },
        verify: async () => "fixture", poll: async () => ({ events: [], failures: [] })
      },
      live: {
        settings: () => ({ appId: "9", anchorCode: "fixture", accessKey: "test", accessSecret: "test" }),
        client: {
          start: async () => { opened++; return { roomId: "20", gameId: "g", anchorId: "opaque", authBody: "{}", urls: ["wss://test"] }; },
          heartbeat: async () => ({}), end: async () => { closed++; return {}; }
        },
        socket: () => {
          sockets++;
          return Object.assign(new EventTarget(), { close() {} }) as unknown as WebSocket;
        }
      }
    });
    assert.equal(endpoint.type, "bilibili");
    const stop = await endpoint.start();
    assert.ok(stop);
    t.after(stop);
    for (let n = 0; n < 100 && !states.some(s => (s.inbox as { status?: string }).status); n++) await pause(10);
    assert.equal(opened, Number(hasLive));
    assert.equal(sockets, Number(hasLive && mode !== "mismatch"));
    assert.equal(lookups, Number(hasInbox && hasLive));
    if (hasInbox) assert.ok(states.some(s => s.authenticated && s.nickname === "fixture"));
    if (mode === "mismatch") assert.ok(states.some(s => s.status === "degraded" && String(s.message).includes("主播 UID")));
    await Promise.all([stop(), stop()]);
    assert.equal(closed, opened);
    assert.equal(states.at(-1)?.connected, false);
  });
}
