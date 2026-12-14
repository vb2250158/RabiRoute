import assert from "node:assert/strict";
import { createHash, createHmac } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { deflateSync } from "node:zlib";
import { createBilibiliLiveAdapter } from "./liveAdapter.js";
import { createBilibiliLiveClient, decodeLivePackets, encodeLivePacket, op, parseLiveEvent, readBilibiliLiveSettings,
  signLiveRequest, type BilibiliLiveSession } from "./protocol.js";

const settings = readBilibiliLiveSettings({ bilibiliLiveAppId: "9223372036854775806", bilibiliLiveCredentialRef: "ROOM_A" }, {
  RABIROUTE_BILIBILI_LIVE_ROOM_A_ACCESS_KEY: "fixture-key",
  RABIROUTE_BILIBILI_LIVE_ROOM_A_ACCESS_SECRET: "fixture-secret",
  RABIROUTE_BILIBILI_LIVE_ROOM_A_ANCHOR_CODE: "fixture-code"
});
assert.ok(settings);

function event(cmd: string, msgId: string, extra = {}) {
  return { cmd, data: { room_id: 25, open_id: "viewer", uname: "Viewer", timestamp: 1734670000, msg_id: msgId, ...extra } };
}

test("official v1 project signature preserves int64 app ID and uses the original session for heartbeat and end", async () => {
  const calls: Array<{ pathname: string; body: string }> = [];
  const request: typeof fetch = async (url, init) => {
    const parsed = new URL(String(url));
    const body = String(init?.body);
    calls.push({ pathname: parsed.pathname, body });
    assert.equal(parsed.origin, "https://live-open.biliapi.com");
    assert.equal(init?.redirect, "error");
    const headers = init?.headers as Record<string, string>;
    assert.equal(headers["x-bili-signature-version"], "1.0");
    assert.equal(headers["x-bili-content-md5"], createHash("md5").update(body).digest("hex"));
    const canonical = Object.entries(headers).filter(([key]) => key.startsWith("x-bili-")).sort()
      .map(([key, value]) => key + ":" + value).join("\n");
    assert.equal(headers.authorization, createHmac("sha256", settings.accessSecret).update(canonical).digest("hex"));
    return Response.json({ code: 0, data: parsed.pathname.endsWith("/start") ? {
      game_info: { game_id: "fixture-game" }, anchor_info: { room_id: 25, open_id: "anchor" },
      websocket_info: { auth_body: "{}", wss_link: [
        "wss://127.0.0.1/sub", "wss://broadcastlv.chat.bilibili.com/sub", "wss://bilibili.com.example.org/sub"
      ] }
    } : {} });
  };
  const client = createBilibiliLiveClient(settings, request);
  const session = await client.start();
  assert.deepEqual(session.urls, ["wss://broadcastlv.chat.bilibili.com/sub"]);
  await client.heartbeat(session);
  await client.end(session);
  assert.deepEqual(calls, [
    { pathname: "/v2/app/start", body: '{"app_id":9223372036854775806,"code":"fixture-code"}' },
    { pathname: "/v2/app/heartbeat", body: '{"game_id":"fixture-game"}' },
    { pathname: "/v2/app/end", body: '{"app_id":9223372036854775806,"game_id":"fixture-game"}' }
  ]);
  assert.equal(signLiveRequest(settings, "{}", 1000)["x-bili-timestamp"], "1");
});

test("compressed and batched live frames are decoded within limits", () => {
  const inner = Buffer.concat([encodeLivePacket(op.event, "one"), encodeLivePacket(op.event, "two")]);
  const compressed = Buffer.concat([encodeLivePacket(op.event).subarray(0, 16), deflateSync(inner)]);
  compressed.writeUInt32BE(compressed.length);
  compressed.writeUInt16BE(2, 6);
  assert.deepEqual(decodeLivePackets(new Uint8Array(compressed).buffer).map(packet => packet.body.toString()), ["one", "two"]);
  assert.throws(() => decodeLivePackets(new ArrayBuffer(1024 * 1024)), /limits/);
  assert.throws(() => decodeLivePackets(new Uint8Array(compressed.subarray(0, -1)).buffer), /Malformed/);
});

test("official danmaku, gift, likes, and live state events are scoped to the resolved room", () => {
  assert.equal(parseLiveEvent(event("LIVE_OPEN_PLATFORM_DM", "one", { msg: "hello" }), "25")?.type, "danmaku");
  assert.equal(parseLiveEvent(event("OPEN_LIVEROOM_DM", "two", { msg: "hello", room_id: 99 }), "25"), undefined);
  assert.equal(parseLiveEvent(event("OPEN_LIVEROOM_LIKE", "like", { like_count: 5 }), "25")?.count, "5");
  assert.equal(parseLiveEvent(event("OPEN_LIVEROOM_SEND_GIFT", "gift", { gift_name: "Gift", gift_num: 2 }), "25")?.message, "赠送礼物 Gift × 2");
  const stopped = parseLiveEvent(event("OPEN_LIVEROOM_LIVE_END", "", { title: "test" }), "25");
  assert.equal(stopped?.type, "live_end");
  assert.equal(stopped?.messageId, "live_end:1734670000");
  assert.equal(parseLiveEvent(event("OPEN_LIVEROOM_INTERACTION_END", "end"), "25"), undefined);
});

class SocketFixture extends EventTarget {
  binaryType = "";
  sent: Array<{ operation: number; body: Buffer }> = [];
  closed = false;

  send(payload: Uint8Array) {
    this.sent.push(...decodeLivePackets(new Uint8Array(payload).buffer));
  }

  packet(operation: number, body = "") {
    this.dispatchEvent(new MessageEvent("message", { data: new Uint8Array(encodeLivePacket(operation, body)).buffer }));
  }

  close() { this.closed = true; }
}

async function until(check: () => boolean, message: string) {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    if (check()) return;
    await delay(10);
  }
  assert.fail(message);
}

test("adapter gates on WSS authorization, deduplicates, reconnects the original session, and retires once", async t => {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), "rabi-bilibili-live-"));
  t.after(() => rm(dataDir, { recursive: true, force: true }));
  const sockets: Array<{ url: string; value: SocketFixture }> = [];
  const calls = { start: 0, heartbeat: 0, end: 0 };
  const delivered: Array<{ kind: string; record: object }> = [];
  const session: BilibiliLiveSession = { gameId: "owned-game", roomId: "25", anchorId: "owner",
    authBody: "{}", urls: ["wss://first.bilibili.com/sub", "wss://second.bilibili.com/sub"] };
  const adapter = createBilibiliLiveAdapter({ settings: () => settings, dataDir, client: {
    async start() { calls.start += 1; return session; },
    async heartbeat(value) { assert.equal(value.gameId, "owned-game"); calls.heartbeat += 1; return {}; },
    async end(value) { assert.equal(value.gameId, "owned-game"); calls.end += 1; return {}; }
  }, timings: { retryMs: 5, projectHeartbeatMs: 15, socketHeartbeatMs: 1000 }, socket(url) {
    const socket = new SocketFixture();
    sockets.push({ url, value: socket });
    return socket as unknown as WebSocket;
  }, async forward(kind, record) { delivered.push({ kind, record }); } });
  const dispose = await adapter.start();
  assert.ok(dispose);
  t.after(dispose);

  await until(() => sockets.length === 1, "initial socket did not open");
  const first = sockets[0]!.value;
  first.dispatchEvent(new Event("open"));
  assert.deepEqual(first.sent.map(packet => packet.operation), [op.auth]);
  const danmaku = JSON.stringify(event("LIVE_OPEN_PLATFORM_DM", "test", { msg: "A" }));
  first.packet(op.event, danmaku);
  assert.equal(delivered.length, 0);
  first.packet(op.authReply, '{"code":0}');
  first.packet(op.event, danmaku);
  first.packet(op.event, danmaku);
  first.packet(op.event, JSON.stringify(event("OPEN_LIVEROOM_LIKE", "like", { like_count: 2 })));
  await until(() => delivered.length === 2 && calls.heartbeat > 0, "authenticated socket did not forward messages or heartbeat");
  assert.equal(delivered[0]!.kind, "endpoint_message");
  assert.equal((delivered[0]!.record as { conversationId: string }).conversationId, "bilibili-live:25");
  first.dispatchEvent(new Event("close"));
  await until(() => sockets.length > 1, "fallback websocket did not open");
  assert.equal(sockets[1]!.url, session.urls[1]);
  const second = sockets[1]!.value;
  second.dispatchEvent(new Event("open"));
  second.packet(op.authReply, '{"code":0}');
  second.packet(op.event, danmaku);
  await delay(20);
  assert.equal(delivered.length, 2);
  await dispose();
  await dispose();
  assert.equal(calls.start, 1);
  assert.equal(calls.end, 1);
  assert.equal(second.closed, true);
  const status = JSON.parse(await readFile(path.join(dataDir, "gateway-status.json"), "utf8"));
  assert.equal(status.bilibili.status, "disabled");
  assert.equal(status.bilibili.authenticated, false);
});
