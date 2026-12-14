import { createDecipheriv, createHash, timingSafeEqual } from "node:crypto";

export const endpointType = "wechat-official-account";
export const defaultCallbackPath = "/wechat-official-account";
export const isAppId = (value: string) => /^wx[a-f0-9]{16}$/i.test(value);
export const isOpenId = (value: string) => /^[A-Za-z0-9_-]{1,128}$/.test(value);

export type Credentials = { appId: string; token: string; aesKey: Buffer; appSecret: string };

export function configuredAppId(source: Record<string, unknown>): string {
  return typeof source.wechatOfficialAccountAppId === "string" ? source.wechatOfficialAccountAppId.trim() : "";
}

/** Only a public AppID is persisted in a Route. The Host supplies secrets to its process. */
export function readCredentials(appId: string, env = process.env): Credentials | undefined {
  if (!isAppId(appId)) return undefined;
  const prefix = `RABI_WECHAT_OA_${appId.toUpperCase()}_`;
  const token = env[prefix + "TOKEN"]?.trim() ?? "";
  const aes = env[prefix + "AES_KEY"]?.trim() ?? "";
  const appSecret = env[prefix + "APP_SECRET"]?.trim() ?? "";
  if (!/^[A-Za-z0-9]{3,32}$/.test(token) || !/^[A-Za-z0-9+/]{43}$/.test(aes)) return undefined;
  const aesKey = Buffer.from(aes + "=", "base64");
  if (aesKey.toString("base64") !== aes + "=") return undefined;
  return { token, aesKey, appId, appSecret };
}

export function verifySignature(signature: string | null, ...fields: string[]): boolean {
  if (!signature || !/^[a-f0-9]{40}$/i.test(signature)) return false;
  const expected = createHash("sha1").update(fields.sort().join(""), "utf8").digest();
  return timingSafeEqual(expected, Buffer.from(signature, "hex"));
}

const xmlEntities: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };

/** WeChat uses one unqualified root with scalar child elements. No external entities or DTD. */
export function readFlatXml(body: string): Record<string, string> {
  const root = /^\s*(?:<\?xml\s+version=(?:"1\.0"|'1\.0')(?:\s+encoding=(?:"UTF-8"|'UTF-8'))?\s*\?>\s*)?<xml\s*>([\s\S]*)<\/xml\s*>\s*$/iu.exec(body);
  if (!root) throw new Error("Invalid WeChat XML document.");
  const content = root[1];
  const fields: Record<string, string> = Object.create(null);
  const element = /\s*<([A-Za-z][A-Za-z0-9_]*)>(<!\[CDATA\[([\s\S]*?)\]\]>|([^<>]*))<\/\1>/gyu;
  let offset = 0;
  while (offset < content.length && /\S/u.test(content.slice(offset))) {
    element.lastIndex = offset;
    const match = element.exec(content);
    if (!match || Object.hasOwn(fields, match[1])) throw new Error("Invalid WeChat XML field.");
    const text = match[4] ?? "";
    if (/&(?!(?:amp|lt|gt|quot|apos);)/u.test(text)) throw new Error("Invalid WeChat XML entity.");
    fields[match[1]] = match[3] ?? text.replace(/&(amp|lt|gt|quot|apos);/gu, (_, name: string) => xmlEntities[name]);
    offset = element.lastIndex;
  }
  return fields;
}

/** Official envelope: random[16] + length[4] + UTF-8 XML + AppID, padded to 32 bytes. */
export function decryptMessage(ciphertext: string, credentials: Credentials): string {
  if (!/^[A-Za-z0-9+/]+={0,2}$/u.test(ciphertext) || ciphertext.length % 4 !== 0) {
    throw new Error("Invalid WeChat ciphertext.");
  }
  const cipher = createDecipheriv("aes-256-cbc", credentials.aesKey, credentials.aesKey.subarray(0, 16));
  cipher.setAutoPadding(false);
  const plain = Buffer.concat([cipher.update(Buffer.from(ciphertext, "base64")), cipher.final()]);
  const padding = plain.at(-1) ?? 0;
  if (padding < 1 || padding > 32 || plain.length - padding < 20
      || plain.subarray(-padding).some(byte => byte !== padding)) {
    throw new Error("Invalid WeChat message padding.");
  }
  const end = 20 + plain.readUInt32BE(16);
  const payloadEnd = plain.length - padding;
  const appId = plain.subarray(end, payloadEnd);
  const expectedAppId = Buffer.from(credentials.appId);
  if (end > payloadEnd || appId.length !== expectedAppId.length || !timingSafeEqual(appId, expectedAppId)) {
    throw new Error("WeChat recipient AppID does not match.");
  }
  return new TextDecoder("utf-8", { fatal: true }).decode(plain.subarray(20, end));
}

export function readMessage(xml: string) {
  const fields = readFlatXml(xml);
  // Subscription and menu events are platform events, not private user messages.
  const placeholders: Record<string, string> = { image: "[图片]", voice: "[语音]", video: "[视频]",
    shortvideo: "[小视频]", location: "[位置]", link: "[链接]" };
  const type = fields.MsgType;
  const text = type === "text" ? fields.Content : (fields.Recognition || placeholders[type]);
  const time = Number(fields.CreateTime);
  if (!Object.hasOwn(placeholders, type) && type !== "text") return undefined;
  if (!fields.MsgId || !/^\d{1,24}$/.test(fields.MsgId) || !isOpenId(fields.FromUserName ?? "")
      || !isOpenId(fields.ToUserName ?? "") || !Number.isSafeInteger(time) || time <= 0 || !text?.trim()) {
    throw new Error("Incomplete WeChat private message.");
  }
  return { messageId: fields.MsgId, senderId: fields.FromUserName, recipientId: fields.ToUserName,
    type, text, time, ...(fields.MediaId ? { mediaId: fields.MediaId } : {}) };
}

export function conversationKey(appId: string, userId: string): string {
  return `${appId}:${userId}`;
}
