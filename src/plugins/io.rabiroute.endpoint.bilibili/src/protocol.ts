import { createHash, createHmac, randomUUID } from "node:crypto";
import { inflateSync } from "node:zlib";

const ORIGIN = "https://live-open.biliapi.com";
const MAX_FRAME_BYTES = 512 * 1024;
const PACKET_HEADER_BYTES = 16;
const MAX_PACKET_COUNT = 512;
const MAX_INT64 = 9223372036854775807n;

export const op = { heartbeat: 2, heartbeatReply: 3, event: 5, auth: 7, authReply: 8 } as const;

export type BilibiliLiveSettings = {
  appId: string;
  accessKey: string;
  accessSecret: string;
  anchorCode: string;
};

type LiveSession = { gameId: string; roomId: string; anchorId: string; authBody: string; urls: string[] };

function text(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function positiveId(value: unknown): string {
  if (typeof value === "number" && Number.isSafeInteger(value) && value > 0) return String(value);
  if (typeof value !== "string" || !/^[1-9][0-9]{0,18}$/.test(value) || BigInt(value) > MAX_INT64) return "";
  return value;
}

export function readBilibiliLiveSettings(route: Record<string, unknown>, env = process.env): BilibiliLiveSettings | undefined {
  const ref = text(route.bilibiliLiveCredentialRef);
  const appId = positiveId(route.bilibiliLiveAppId);
  if (!/^[A-Z][A-Z0-9_]{0,47}$/.test(ref) || !appId) return undefined;
  const prefix = "RABIROUTE_BILIBILI_LIVE_" + ref;
  const accessKey = text(env[prefix + "_ACCESS_KEY"]);
  const accessSecret = text(env[prefix + "_ACCESS_SECRET"]);
  const anchorCode = text(env[prefix + "_ANCHOR_CODE"]);
  return accessKey && accessSecret && anchorCode ? { appId, accessKey, accessSecret, anchorCode } : undefined;
}

export function signLiveRequest(settings: BilibiliLiveSettings, body: string, now = Date.now(), nonce = randomUUID()) {
  const signed = {
    "x-bili-accesskeyid": settings.accessKey,
    "x-bili-content-md5": createHash("md5").update(body, "utf8").digest("hex"),
    "x-bili-signature-method": "HMAC-SHA256",
    "x-bili-signature-nonce": nonce,
    "x-bili-signature-version": "1.0",
    "x-bili-timestamp": String(Math.floor(now / 1000))
  };
  const canonical = Object.entries(signed).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)
    .map(([key, value]) => key + ":" + value).join("\n");
  return {
    ...signed, accept: "application/json", "content-type": "application/json",
    authorization: createHmac("sha256", settings.accessSecret).update(canonical, "utf8").digest("hex")
  };
}

function allowedSocket(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  try {
    const url = new URL(value);
    if (url.protocol === "wss:" && (!url.port || url.port === "443") && !url.username && !url.password && !url.hash &&
        /(?:^|\.)(?:bilibili\.com|biliapi\.(?:net|com))$/.test(url.hostname)) return url.href;
  } catch { /* malformed provider response */ }
  return undefined;
}

export function createBilibiliLiveClient(settings: BilibiliLiveSettings, request = globalThis.fetch) {
  async function call(action: "start" | "heartbeat" | "end", body: string) {
    let response: Response;
    try {
      response = await request(ORIGIN + "/v2/app/" + action, {
        method: "POST", redirect: "error", headers: signLiveRequest(settings, body), body,
        signal: AbortSignal.timeout(5000)
      });
    } catch { throw new Error("Bilibili did not confirm the " + action + " request."); }
    const result = record(await response.json().catch(() => null));
    const code = result.code;
    if (response.ok && code === 0) return record(result.data);
    if (response.status < 500 && typeof code === "number" && Number.isSafeInteger(code) && code !== 0) {
      throw new Error("Bilibili rejected " + action + " (code " + String(code) + ").");
    }
    throw new Error("Bilibili did not confirm the " + action + " request.");
  }

  const projectBody = (key: string, value: string) =>
    "{\"app_id\":" + settings.appId + "," + JSON.stringify(key) + ":" + JSON.stringify(value) + "}";
  if (positiveId(settings.appId) !== settings.appId) throw new Error("Invalid Bilibili project ID.");

  return {
    async start(): Promise<LiveSession> {
      const result = await call("start", projectBody("code", settings.anchorCode));
      const gameId = text(record(result.game_info).game_id);
      const socketInfo = record(result.websocket_info);
      const anchor = record(result.anchor_info);
      const roomId = positiveId(anchor.room_id);
      const authBody = typeof socketInfo.auth_body === "string" ? socketInfo.auth_body : "";
      const urls = Array.isArray(socketInfo.wss_link)
        ? [...new Set(socketInfo.wss_link.slice(0, 8).flatMap(value => allowedSocket(value) ?? []))] : [];
      if (!gameId || !roomId || !authBody.trim() || Buffer.byteLength(authBody) > 16384 || !urls.length) {
        if (gameId) await call("end", projectBody("game_id", gameId));
        throw new Error("Bilibili did not return a usable project and authenticated websocket.");
      }
      return { gameId, roomId, anchorId: text(anchor.open_id), authBody, urls };
    },
    heartbeat: (session: LiveSession) => call("heartbeat", JSON.stringify({ game_id: session.gameId })),
    end: (session: LiveSession) => call("end", projectBody("game_id", session.gameId))
  };
}

export type BilibiliLiveSession = LiveSession;
export type BilibiliLiveClient = ReturnType<typeof createBilibiliLiveClient>;

export function encodeLivePacket(operation: number, data = ""): Buffer {
  const body = Buffer.from(data, "utf8");
  const packet = Buffer.alloc(PACKET_HEADER_BYTES + body.length);
  packet.writeUInt32BE(packet.length, 0);
  packet.writeUInt16BE(PACKET_HEADER_BYTES, 4);
  packet.writeUInt16BE(1, 6);
  packet.writeUInt32BE(operation, 8);
  packet.writeUInt32BE(1, 12);
  body.copy(packet, PACKET_HEADER_BYTES);
  return packet;
}

export function decodeLivePackets(data: ArrayBuffer) {
  let count = 0;
  let bytesLeft = MAX_FRAME_BYTES;
  const packets: Array<{ operation: number; body: Buffer }> = [];
  const visit = (bytes: Buffer, depth: number) => {
    if (bytes.length > MAX_FRAME_BYTES || depth > 2) throw new Error("Bilibili packet limits exceeded.");
    for (let offset = 0; offset < bytes.length;) {
      if (bytes.length - offset < PACKET_HEADER_BYTES || ++count > MAX_PACKET_COUNT) throw new Error("Malformed Bilibili frame.");
      const length = bytes.readUInt32BE(offset);
      const header = bytes.readUInt16BE(offset + 4);
      const version = bytes.readUInt16BE(offset + 6);
      const operation = bytes.readUInt32BE(offset + 8);
      if (header !== PACKET_HEADER_BYTES || length < header || offset + length > bytes.length) throw new Error("Malformed Bilibili packet.");
      const body = bytes.subarray(offset + header, offset + length);
      if (version === 2) {
        if (bytesLeft <= 0) throw new Error("Bilibili decompression limit exceeded.");
        const inflated = inflateSync(body, { maxOutputLength: bytesLeft });
        bytesLeft -= inflated.byteLength;
        visit(inflated, depth + 1);
      } else if (version === 0 || version === 1) {
        packets.push({ operation, body });
      } else {
        throw new Error("Unsupported Bilibili packet version.");
      }
      offset += length;
    }
  };
  visit(Buffer.from(data), 0);
  return packets;
}

export function parseLiveJson(body: Buffer): Record<string, unknown> {
  try { return record(JSON.parse(body.toString("utf8"))); }
  catch { return {}; }
}

const types = new Map([
  ["LIVE_OPEN_PLATFORM_DM", "danmaku"], ["OPEN_LIVEROOM_DM", "danmaku"],
  ["LIVE_OPEN_PLATFORM_LIKE", "like"], ["OPEN_LIVEROOM_LIKE", "like"],
  ["LIVE_OPEN_PLATFORM_SEND_GIFT", "gift"], ["OPEN_LIVEROOM_SEND_GIFT", "gift"],
  ["LIVE_OPEN_PLATFORM_LIVE", "live_start"], ["OPEN_LIVEROOM_LIVE_START", "live_start"], ["OPEN_PLATFORM_LIVE_START", "live_start"],
  ["LIVE_OPEN_PLATFORM_LIVE_OFF", "live_end"], ["OPEN_LIVEROOM_LIVE_END", "live_end"], ["OPEN_PLATFORM_LIVE_END", "live_end"]
] as const);
type LiveEventType = typeof types extends Map<string, infer EventType> ? EventType : never;
const platformKey = /^[A-Za-z0-9._:-]{1,200}$/;

export function parseLiveEvent(payload: Record<string, unknown>, roomId: string) {
  const type = (types as ReadonlyMap<string, LiveEventType>).get(text(payload.cmd));
  if (!type) return undefined;
  const data = record(payload.data);
  if (positiveId(data.room_id) !== roomId) return undefined;
  const senderId = text(data.open_id);
  const timestamp = data.timestamp ?? (type === "live_start" ? data.live_start_time : data.live_close_time);
  const nativeTime = typeof timestamp === "number" && Number.isSafeInteger(timestamp) && timestamp > 0 ? timestamp : undefined;
  const lifecycle = type === "live_start" || type === "live_end";
  const messageId = text(data.msg_id) || (lifecycle && nativeTime ? type + ":" + String(nativeTime) : "");
  if (!platformKey.test(messageId) || (!lifecycle && !platformKey.test(senderId))) return undefined;
  const gift = text(data.gift_name).slice(0, 120);
  const count = positiveId(type === "gift" ? data.gift_num : data.like_count);
  const title = text(data.title).slice(0, 140);
  const label = type === "live_start" ? "开始直播" : "结束直播";
  const message = type === "danmaku" ? text(data.msg).slice(0, 2048)
    : type === "gift" ? gift && count ? "赠送礼物 " + gift + " × " + count : ""
    : type === "like" ? "直播点赞" + (count ? " × " + count : "")
    : label + (title ? " · " + title : "");
  if (!message || (type === "danmaku" && data.dm_type !== undefined && data.dm_type !== 0)) return undefined;
  return {
    type, messageId, senderId: platformKey.test(senderId) ? senderId : undefined, message,
    name: text(data.uname).slice(0, 100), time: nativeTime ?? Math.floor(Date.now() / 1000),
    ...(count && (type === "gift" || type === "like") ? { count } : {})
  };
}
