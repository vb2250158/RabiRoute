import { createHmac, timingSafeEqual } from "node:crypto";

export const endpointType = "tiktok-business";
export const defaultWebhookPath = "/tiktok-business";
const apiBase = "https://business-api.tiktok.com/open_api/v1.3";
const opaqueId = /^[A-Za-z0-9_@.+=/~:-]{1,512}$/;
const accountId = /^[A-Za-z0-9_+=/-]{1,160}$/;
const replayWindowSeconds = 300;

export function isAccountId(value: unknown): value is string {
  return typeof value === "string" && accountId.test(value);
}

export function verifySignature(body: Buffer, header: string | undefined, secret: string, now = Date.now()): boolean {
  if (!header || !secret) return false;
  const parts = header.split(",").map(part => part.trim());
  const timestamps = parts.filter(part => /^t=\d{1,12}$/.test(part));
  const signatures = parts.filter(part => /^s=[a-f0-9]{64}$/.test(part));
  if (timestamps.length !== 1 || signatures.length !== 1) return false;
  const timestamp = timestamps[0]!.slice(2);
  if (Math.abs(Math.floor(now / 1000) - Number(timestamp)) > replayWindowSeconds) return false;
  const digest = createHmac("sha256", secret).update(timestamp + ".").update(body).digest();
  return timingSafeEqual(digest, Buffer.from(signatures[0]!.slice(2), "hex"));
}

type JsonObject = Record<string, unknown>;

function object(value: unknown): JsonObject {
  return value && typeof value === "object" && !Array.isArray(value) ? value as JsonObject : {};
}

function id(value: unknown): value is string {
  return typeof value === "string" && opaqueId.test(value);
}

export type TikTokIdentity = Readonly<{ appId: string; businessId: string }>;
export type TikTokCredential = TikTokIdentity & Readonly<{ accessToken: string; appSecret: string }>;
export type InboundMessage = Readonly<{
  id: string; senderId: string; conversationId: string; text: string; time: number; kind: string; replyTo?: string;
}>;

export function parseDirectMessage(value: unknown, identity: TikTokIdentity): InboundMessage | undefined {
  const event = object(value);
  if (event.event !== "im_receive_msg" || event.client_key !== identity.appId
    || event.user_openid !== identity.businessId || typeof event.content !== "string") return;
  let data: JsonObject;
  try { data = object(JSON.parse(event.content)); }
  catch { return; }
  const from = object(data.from_user);
  const to = object(data.to_user);
  if (!id(from.id) || from.id === identity.businessId || from.role !== "personal_account"
    || to.role !== "business_account" || to.id !== identity.businessId || !id(data.conversation_id)
    || !id(data.message_id) || !Number.isSafeInteger(data.timestamp) || Number(data.timestamp) <= 0) return;
  const kind = typeof data.type === "string" ? data.type.toLowerCase() : "";
  const rawText = object(data.text).body;
  const text = kind === "text" && typeof rawText === "string" ? rawText.trim() : "";
  if (!text && !["image", "video", "sticker", "emoji", "voice"].includes(kind)) return;
  return {
    id: data.message_id, senderId: from.id, conversationId: data.conversation_id, text: text || `[${kind}]`,
    time: Math.floor(Number(data.timestamp) / 1000), kind,
    ...(id(data.referenced_message_id) ? { replyTo: data.referenced_message_id } : {})
  };
}

export function conversationKey(businessId: string, conversationId: string): string {
  return "ttb:" + Buffer.from(businessId).toString("base64url") + ":" + Buffer.from(conversationId).toString("base64url");
}

export const conversationPattern = /^ttb:[A-Za-z0-9_-]+:[A-Za-z0-9_-]+$/;

export function sourceConversation(value: string): { businessId: string; conversationId: string } | undefined {
  if (value.length > 950 || !conversationPattern.test(value)) return;
  const [, account, conversation] = value.split(":");
  const businessId = Buffer.from(account!, "base64url").toString("utf8");
  const conversationId = Buffer.from(conversation!, "base64url").toString("utf8");
  if (!isAccountId(businessId) || !id(conversationId) || conversationKey(businessId, conversationId) !== value) return;
  return { businessId, conversationId };
}

type ApiOptions = Readonly<{ fetch?: typeof fetch; signal?: AbortSignal }>;

async function businessRequest(
  pathname: string, accessToken: string, payload: unknown | undefined, options: ApiOptions
): Promise<JsonObject> {
  const timeout = AbortSignal.timeout(12_000);
  const signal = options.signal ? AbortSignal.any([timeout, options.signal]) : timeout;
  let response: Response;
  let result: JsonObject;
  try {
    response = await (options.fetch ?? fetch)(apiBase + pathname, {
      method: payload === undefined ? "GET" : "POST",
      headers: { "access-token": accessToken, ...(payload === undefined ? {} : { "content-type": "application/json" }) },
      ...(payload === undefined ? {} : { body: JSON.stringify(payload) }),
      redirect: "error", signal
    });
    result = object(await response.json());
  } catch {
    throw new Error(payload === undefined ? "TikTok 授权核对未完成。"
      : "TikTok 私信发送结果待确认，连接在回执返回前中断。");
  }
  if (!response.ok || result.code !== 0) {
    throw new Error(`TikTok Business API 拒绝请求（HTTP ${response.status}${typeof result.code === "number" ? `，代码 ${result.code}` : ""}）。`);
  }
  return object(result.data);
}

export async function verifyBusinessIdentity(accessToken: string, businessId: string, options: ApiOptions = {}): Promise<void> {
  if (!isAccountId(businessId)) throw new Error("TikTok Business ID 无效。");
  const query = new URLSearchParams({ business_id: businessId });
  const result = await businessRequest("/business/message/conversation/list/?" + query, accessToken, undefined, options);
  if (!Array.isArray(result.conversations)) throw new Error("TikTok 未返回此账号的会话列表。");
}

export async function sendBusinessText(
  credential: Pick<TikTokCredential, "businessId" | "accessToken">, conversationId: string, text: string,
  options: ApiOptions = {}
): Promise<string> {
  if (!id(conversationId) || !text.trim() || [...text].length > 6000) throw new Error("TikTok 私信内容或会话 ID 无效。");
  const result = await businessRequest("/business/message/send/", credential.accessToken, {
    business_id: credential.businessId, recipient_type: "CONVERSATION", recipient: conversationId,
    message_type: "TEXT", text: { body: text }
  }, options);
  const messageId = object(result.message).message_id;
  if (!id(messageId)) throw new Error("TikTok 私信发送结果待确认，平台未返回真实消息 ID。");
  return messageId;
}
