import { createDecipheriv, createHash, timingSafeEqual } from "node:crypto";

export const endpointType = "xiaohongshu-miniapp";
export const defaultCallbackPath = "/xiaohongshu-miniapp";
export const isAppId = (value: string) => /^[A-Za-z0-9]{24}$/.test(value);
export const isOpenId = (value: string) => /^[A-Za-z0-9_+/=-]{1,256}$/.test(value);

export type Credentials = { appId: string; token: string; aesKey: Buffer; appSecret: string };

export function configuredAppId(source: Record<string, unknown>): string {
  return typeof source.xiaohongshuMiniappAppId === "string" ? source.xiaohongshuMiniappAppId.trim() : "";
}

/** Only a public AppID is persisted in a Route. The Host supplies secrets to its process. */
export function readCredentials(appId: string, env = process.env): Credentials | undefined {
  if (!isAppId(appId)) return undefined;
  const prefix = `RABI_XHS_MINIAPP_${appId.toUpperCase()}_`;
  const token = env[prefix + "TOKEN"]?.trim() ?? "";
  const aes = env[prefix + "AES_KEY"]?.trim() ?? "";
  const appSecret = env[prefix + "APP_SECRET"]?.trim() ?? "";
  if (!token || token.length > 128 || !/^[A-Za-z0-9+/]{43}$/.test(aes)) return undefined;
  const aesKey = Buffer.from(aes + "=", "base64");
  if (aesKey.toString("base64") !== aes + "=") return undefined;
  return { token, aesKey, appId, appSecret };
}

export function verifySignature(signature: string | null, ...fields: string[]): boolean {
  if (!signature || !/^[a-f0-9]{40}$/i.test(signature)) return false;
  const expected = createHash("sha1").update(fields.sort().join(""), "utf8").digest();
  return timingSafeEqual(expected, Buffer.from(signature, "hex"));
}

/** Official envelope: random[16] + length[4] + UTF-8 JSON + AppID, padded to 32 bytes. */
export function decryptMessage(ciphertext: string, credentials: Credentials): string {
  if (!/^[A-Za-z0-9+/]+={0,2}$/u.test(ciphertext) || ciphertext.length % 4 !== 0) {
    throw new Error("Invalid Xiaohongshu ciphertext.");
  }
  const cipher = createDecipheriv("aes-256-cbc", credentials.aesKey, credentials.aesKey.subarray(0, 16));
  cipher.setAutoPadding(false);
  const plain = Buffer.concat([cipher.update(Buffer.from(ciphertext, "base64")), cipher.final()]);
  const padding = plain.at(-1) ?? 0;
  if (padding < 1 || padding > 32 || plain.length - padding < 20
      || plain.subarray(-padding).some(byte => byte !== padding)) {
    throw new Error("Invalid Xiaohongshu message padding.");
  }
  const end = 20 + plain.readUInt32BE(16);
  const payloadEnd = plain.length - padding;
  const appId = plain.subarray(end, payloadEnd);
  const expectedAppId = Buffer.from(credentials.appId);
  if (end > payloadEnd || appId.length !== expectedAppId.length || !timingSafeEqual(appId, expectedAppId)) {
    throw new Error("Xiaohongshu recipient AppID does not match.");
  }
  return new TextDecoder("utf-8", { fatal: true }).decode(plain.subarray(20, end));
}

export function readJsonObject(body: string): Record<string, unknown> {
  const object: unknown = JSON.parse(body);
  if (!object || typeof object !== "object" || Array.isArray(object)) throw new Error("Expected a Xiaohongshu JSON object.");
  return object as Record<string, unknown>;
}

const messageTypes: Readonly<Record<string, readonly [string, string]>> = {
  text: ["", "Content"], image: ["[图片]", "PicUrl"], video: ["[视频]", "VideoUrl"],
  item: ["[商品]", "OutProductId"], order: ["[订单]", "OutOrderId"]
};

export function readMessage(json: string, appId: string) {
  const fields = readJsonObject(json);
  const { MsgId: messageId, FromOpenId: senderId, ToAppId, CreateTime: time, MsgType: type } = fields;
  if (typeof type !== "string" || !Object.hasOwn(messageTypes, type)) return undefined;
  const [prefix, key] = messageTypes[type];
  const value = fields[key];
  if (ToAppId !== appId || typeof messageId !== "string" || !messageId || messageId.length > 256
      || typeof senderId !== "string" || !isOpenId(senderId) || typeof time !== "number"
      || !Number.isSafeInteger(time) || time <= 0 || typeof value !== "string" || !value.trim()) {
    throw new Error("Incomplete Xiaohongshu support message.");
  }
  return { messageId, senderId, type, text: type === "text" ? value : prefix, time,
    ...(type !== "text" ? { reference: { [key]: value } } : {}) };
}

export function conversationKey(appId: string, userId: string): string {
  return `${appId}:${userId}`;
}
