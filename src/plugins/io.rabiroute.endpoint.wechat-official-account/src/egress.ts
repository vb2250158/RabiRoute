import type { MessageEndpointSendVariant, MessageEndpointVariantSendAckResult, MessageEndpointVariantSendInput } from "@rabiroute/plugin-sdk";
import { config } from "@rabiroute/host-api/config";
import { configuredAppId, isAppId, isOpenId, readCredentials } from "./protocol.js";

const tokenUrl = "https://api.weixin.qq.com/cgi-bin/stable_token";
const sendUrl = "https://api.weixin.qq.com/cgi-bin/message/custom/send";

type WechatReply = { errcode?: number; access_token?: string; expires_in?: number };
type AccessToken = { value: string; usableUntil: number };

async function postWechat(url: string, body: Record<string, unknown>, request: typeof fetch): Promise<WechatReply> {
  const response = await request(url, {
    method: "POST", redirect: "error", signal: AbortSignal.timeout(12_000),
    headers: { "content-type": "application/json; charset=utf-8" },
    body: JSON.stringify(body)
  });
  if (!response.ok) throw new Error(`WeChat HTTP ${response.status}.`);
  const reply: unknown = await response.json();
  if (!reply || typeof reply !== "object" || Array.isArray(reply)) throw new Error("Invalid WeChat response.");
  return reply as WechatReply;
}

export function createWechatOfficialAccountEgress(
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
      const result = await postWechat(tokenUrl, {
        grant_type: "client_credential", appid: appId, secret, force_refresh: false
      }, request).catch(() => { throw new Error("微信公众号令牌请求失败，消息尚未请求发送。"); });
      if ((result.errcode != null && result.errcode !== 0) || typeof result.access_token !== "string"
          || !result.access_token || typeof result.expires_in !== "number"
          || !Number.isFinite(result.expires_in) || result.expires_in <= 0) {
        const code = Number.isInteger(result.errcode) ? result.errcode : "invalid_response";
        throw new Error(`微信公众号令牌不可用（${code}）。请核对 AppSecret、IP 白名单和应用权限。`);
      }
      const token = { value: result.access_token, usableUntil: Date.now() + Math.max(0, result.expires_in - 60) * 1000 };
      tokens.set(appId, token);
      return token;
    })().finally(() => pending.delete(appId));
    pending.set(appId, refresh);
    return refresh;
  }

  async function sendWechatOfficialAccountTextVariant(
    input: MessageEndpointVariantSendInput
  ): Promise<MessageEndpointVariantSendAckResult> {
    const conversation = typeof input.target.conversationId === "string" ? input.target.conversationId : "";
    const [appId, to, extra] = conversation.split(":");
    const text = typeof input.data.text === "string" ? input.data.text : "";
    if (input.target.target !== "private" || extra !== undefined || !isAppId(appId) || !isOpenId(to ?? "")
        || appId !== appForRoute(input) || !text.trim() || Buffer.byteLength(text, "utf8") > 2048) {
      throw new Error("微信公众号回复要求该 Route 的私聊会话 ID 和不超过 2048 字节的文本。");
    }
    const credentials = readCredentials(appId);
    if (!credentials?.appSecret) throw new Error("微信公众号凭据缺少 AppSecret。");
    const token = await accessToken(appId, credentials.appSecret);
    if (appId !== appForRoute(input)) throw new Error("微信公众号 Route 已变更，消息尚未请求发送。");
    const url = new URL(sendUrl);
    url.searchParams.set("access_token", token.value);
    let reply: WechatReply;
    try {
      reply = await postWechat(url.href, { touser: to, msgtype: "text", text: { content: text } }, request);
    } catch {
      // The POST may have reached WeChat. Never replay after a network or protocol failure.
      throw new Error("微信公众号发送结果待确认，请先查询原回执与会话。");
    }
    if (reply.errcode !== 0) {
      if (!Number.isInteger(reply.errcode)) throw new Error("微信公众号发送结果待确认，平台响应没有错误码。");
      if ([40001, 40014, 42001].includes(reply.errcode!)) tokens.delete(appId);
      throw new Error(`微信公众号拒绝客服消息（${reply.errcode}）。`);
    }
    // This API acknowledges acceptance and does not return a message ID.
    return { acknowledged: true, target: { targetType: "private", userId: to, instanceId: appId } };
  }

  async function dispose() {
    await Promise.allSettled(pending.values());
    tokens.clear();
  }
  return { sendWechatOfficialAccountTextVariant, dispose };
}

export const wechatOfficialAccountTextVariant: MessageEndpointSendVariant = Object.freeze({
  type: "wechat-official-account.text",
  contractVersion: 1,
  description: "向指定微信公众号的原私聊会话发送客服文本。需要已授权的账号及平台允许的回复窗口。",
  operation: "sendWechatOfficialAccountTextVariant",
  paramsSchema: {
    type: "object", additionalProperties: false, required: ["target", "conversationId"],
    properties: { target: { const: "private" }, conversationId: { type: "string", pattern: "^wx[a-fA-F0-9]{16}:[A-Za-z0-9_-]{1,128}$" } }
  },
  dataSchema: {
    type: "object", additionalProperties: false, required: ["text"],
    properties: { text: { type: "string", pattern: "\\S", maxLength: 2048 } }
  },
  readText: data => String(data.text ?? "")
});
