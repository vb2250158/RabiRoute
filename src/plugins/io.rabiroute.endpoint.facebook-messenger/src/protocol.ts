import { createHmac, timingSafeEqual } from "node:crypto";

export const endpointType = "facebook-messenger";
export const defaultWebhookPath = "/facebook-messenger";
const graphBase = "https://graph.facebook.com/v27.0";
const graphTimeout = 12_000;
const numericId = /^[1-9]\d{0,40}$/;

export function secretEquals(actual: string, expected: string): boolean {
  const left = Buffer.from(actual);
  const right = Buffer.from(expected);
  return right.length > 0 && left.length === right.length && timingSafeEqual(left, right);
}

export function verifySignature(body: Buffer, signature: string | undefined, secret: string): boolean {
  if (!signature || !/^sha256=[a-f0-9]{64}$/.test(signature) || !secret) return false;
  return secretEquals(signature, "sha256=" + createHmac("sha256", secret).update(body).digest("hex"));
}

export function isPageId(value: unknown): value is string {
  return typeof value === "string" && numericId.test(value);
}

type JsonObject = Record<string, unknown>;

function object(value: unknown): JsonObject {
  return value && typeof value === "object" && !Array.isArray(value) ? value as JsonObject : {};
}

function array(value: unknown): readonly unknown[] {
  return Array.isArray(value) ? value : [];
}

export type InboundMessage = Readonly<{
  id: string;
  senderId: string;
  text: string;
  time: number;
  kind: string;
  replyTo?: string;
}>;

export function parsePageMessages(value: unknown, pageId: string, now = Date.now()): InboundMessage[] {
  const payload = object(value);
  if (payload.object !== "page" || !isPageId(pageId)) return [];
  const messages: InboundMessage[] = [];
  for (const candidate of array(payload.entry)) {
    const entry = object(candidate);
    if (entry.id !== pageId) continue;
    for (const item of array(entry.messaging)) {
      const event = object(item);
      const sender = object(event.sender).id;
      const recipient = object(event.recipient).id;
      const message = object(event.message);
      const id = message.mid;
      if (!isPageId(sender) || sender === pageId || recipient !== pageId || message.is_echo === true
        || message.is_deleted === true || typeof id !== "string" || !id.trim() || id.length > 512) continue;
      const text = typeof message.text === "string" ? message.text.trim() : "";
      const hasAttachments = array(message.attachments).length > 0;
      if (!text && !hasAttachments) continue;
      const received = typeof event.timestamp === "number" && Number.isSafeInteger(event.timestamp)
        && event.timestamp > 0 ? event.timestamp : now;
      const reply = object(message.reply_to).mid;
      messages.push({
        id, senderId: sender, text: text || "[附件]", time: Math.floor(received / 1000),
        kind: text ? "text" : "attachment",
        ...(typeof reply === "string" && reply.trim() ? { replyTo: reply } : {})
      });
    }
  }
  return messages;
}

type GraphOptions = Readonly<{ fetch?: typeof fetch; signal?: AbortSignal }>;

async function graphRequest(
  path: string, token: string, payload: unknown | undefined, options: GraphOptions
): Promise<JsonObject> {
  const deadline = AbortSignal.timeout(graphTimeout);
  const signal = options.signal ? AbortSignal.any([deadline, options.signal]) : deadline;
  try {
    const response = await (options.fetch ?? fetch)(graphBase + path, {
      method: payload === undefined ? "GET" : "POST",
      headers: { authorization: `Bearer ${token}`, ...(payload === undefined ? {} : { "content-type": "application/json" }) },
      ...(payload === undefined ? {} : { body: JSON.stringify(payload) }),
      redirect: "error", signal
    });
    const data = object(await response.json().catch(() => null));
    if (!response.ok || data.error) throw new GraphError(response.status, object(data.error).code);
    return data;
  } catch (error) {
    if (error instanceof GraphError) throw error;
    // Transport errors may happen after Meta received a send. Never retry automatically.
    throw new Error(payload === undefined ? "Facebook Graph API 无法完成身份核对。"
      : "Facebook Messenger 发送结果待确认，连接在回执返回前中断。");
  }
}

export class GraphError extends Error {
  constructor(readonly status: number, readonly platformCode: unknown) {
    super(`Facebook Graph API 拒绝请求（HTTP ${status}${typeof platformCode === "number" ? `，代码 ${platformCode}` : ""}）。`);
  }
}

export async function verifyPageIdentity(token: string, pageId: string, options: GraphOptions = {}): Promise<string> {
  if (!isPageId(pageId)) throw new Error("Facebook Page ID 无效。");
  const page = await graphRequest("/me?fields=id,name", token, undefined, options);
  if (page.id !== pageId) throw new Error("Page Access Token 所属主页与填写的 Page ID 不一致。");
  return typeof page.name === "string" ? page.name.slice(0, 120) : "";
}

export async function sendPageText(
  credential: Readonly<{ pageId: string; accessToken: string }>, recipientId: string, text: string,
  options: GraphOptions = {}
): Promise<string> {
  if (!isPageId(recipientId) || recipientId === credential.pageId || !isPageId(credential.pageId)
    || !text.trim() || [...text].length > 2000) throw new Error("Facebook Messenger 文本或接收人无效。");
  const result = await graphRequest(`/${credential.pageId}/messages`, credential.accessToken, {
    recipient: { id: recipientId }, messaging_type: "RESPONSE", message: { text }
  }, options);
  if (result.recipient_id !== recipientId || typeof result.message_id !== "string" || !result.message_id.trim()) {
    throw new Error("Facebook Messenger 发送结果待确认，平台未返回可核对的消息回执。");
  }
  return result.message_id;
}
