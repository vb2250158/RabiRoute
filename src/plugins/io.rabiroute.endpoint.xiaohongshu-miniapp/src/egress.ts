import type { MessageEndpointSendVariant, MessageEndpointVariantSendAckResult, MessageEndpointVariantSendInput } from "@rabiroute/plugin-sdk";
import { config } from "@rabiroute/host-api/config";
import { configuredAppId, isAppId, isOpenId, readCredentials } from "./protocol.js";

const tokenUrl = "https://miniapp.xiaohongshu.com/api/rmp/token";
const sendUrl = "https://miniapp.xiaohongshu.com/api/rmp/message/custom";

type XiaohongshuReply = { code?: number; success?: boolean; data?: { access_token?: string; expire_in?: number } };
type AccessToken = { value: string; usableUntil: number };

async function postXiaohongshu(url: string, body: Record<string, unknown>, request: typeof fetch): Promise<XiaohongshuReply> {
  const response = await request(url, {
    method: "POST", redirect: "error", signal: AbortSignal.timeout(12_000),
    headers: { "content-type": "application/json; charset=utf-8" },
    body: JSON.stringify(body)
  });
  if (!response.ok) throw new Error(`Xiaohongshu HTTP ${response.status}.`);
  const reply: unknown = await response.json();
  if (!reply || typeof reply !== "object" || Array.isArray(reply)) throw new Error("Invalid Xiaohongshu response.");
  return reply as XiaohongshuReply;
}

export function createXiaohongshuMiniappEgress(
  request = globalThis.fetch,
  appForRoute = (_input: MessageEndpointVariantSendInput) => configuredAppId(config as unknown as Record<string, unknown>)
) {
  const tokens = new Map<string, AccessToken>();
  const pending = new Map<string, Promise<AccessToken>>();

  async function accessToken(appId: string, secret: string): Promise<AccessToken> {
    const cached = tokens.get(appId);
    if (cached && cached.usableUntil > Date.now()) return cached;
    const refreshing = pending.get(appId);
    if (refreshing) return refreshing;
    const refresh = (async () => {
      const result = await postXiaohongshu(tokenUrl, {
        appid: appId, secret
      }, request).catch(() => { throw new Error("小红书小程序客服令牌请求失败，消息尚未请求发送。"); });
      const value = result.data?.access_token;
      const expiresIn = result.data?.expire_in;
      if (result.success !== true || result.code !== 0 || typeof value !== "string" || !value
          || typeof expiresIn !== "number" || !Number.isFinite(expiresIn) || expiresIn <= 0) {
        const code = Number.isInteger(result.code) ? result.code : "invalid_response";
        throw new Error(`小红书小程序客服令牌不可用（${code}）。请核对 AppSecret 和应用权限。`);
      }
      const token = { value, usableUntil: Date.now() + Math.max(0, expiresIn - 60) * 1000 };
      tokens.set(appId, token);
      return token;
    })().finally(() => pending.delete(appId));
    pending.set(appId, refresh);
    return refresh;
  }

  async function sendXiaohongshuMiniappTextVariant(
    input: MessageEndpointVariantSendInput
  ): Promise<MessageEndpointVariantSendAckResult> {
    const conversation = typeof input.target.conversationId === "string" ? input.target.conversationId : "";
    const [appId, to, extra] = conversation.split(":");
    const text = typeof input.data.text === "string" ? input.data.text : "";
    if (input.target.target !== "private" || extra !== undefined || !isAppId(appId) || !isOpenId(to ?? "")
        || appId !== appForRoute(input) || !text.trim()) {
      throw new Error("小红书小程序客服回复要求该 Route 的私聊会话 ID 和非空文本。");
    }
    const credentials = readCredentials(appId);
    if (!credentials?.appSecret) throw new Error("小红书小程序客服凭据缺少 AppSecret。");
    const token = await accessToken(appId, credentials.appSecret);
    if (appId !== appForRoute(input)) throw new Error("小红书小程序客服 Route 已变更，消息尚未请求发送。");
    const url = new URL(sendUrl);
    url.searchParams.set("app_id", appId);
    url.searchParams.set("access_token", token.value);
    let reply: XiaohongshuReply;
    try {
      reply = await postXiaohongshu(url.href, { openid: to, msg_type: "text", content: text }, request);
    } catch {
      // The POST may have reached Xiaohongshu. Never replay after a network or protocol failure.
      throw new Error("小红书小程序客服发送结果待确认，请先查询原回执与会话。");
    }
    if (reply.success !== true || reply.code !== 0) {
      if (!Number.isInteger(reply.code) || reply.code === 0) throw new Error("小红书小程序客服发送结果待确认，平台响应不完整。");
      throw new Error(`小红书小程序客服拒绝客服消息（${reply.code}）。`);
    }
    // This API acknowledges acceptance and does not return a message ID.
    return { acknowledged: true, target: { targetType: "private", userId: to, instanceId: appId } };
  }

  async function dispose() {
    await Promise.allSettled(pending.values());
    tokens.clear();
  }
  return { sendXiaohongshuMiniappTextVariant, dispose };
}

export const xiaohongshuMiniappTextVariant: MessageEndpointSendVariant = Object.freeze({
  type: "xiaohongshu-miniapp.text",
  contractVersion: 1,
  description: "向指定小红书小程序的原客服会话回复文本。需要已授权的小程序及平台允许的回复窗口。",
  operation: "sendXiaohongshuMiniappTextVariant",
  paramsSchema: {
    type: "object", additionalProperties: false, required: ["target", "conversationId"],
    properties: { target: { const: "private" }, conversationId: { type: "string", pattern: "^[A-Za-z0-9]{24}:[A-Za-z0-9_+/=-]{1,256}$" } }
  },
  dataSchema: {
    type: "object", additionalProperties: false, required: ["text"],
    properties: { text: { type: "string", pattern: "\\S", maxLength: 2048 } }
  },
  readText: data => String(data.text ?? "")
});
