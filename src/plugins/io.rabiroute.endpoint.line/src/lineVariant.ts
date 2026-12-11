import type {
  MessageEndpointSendVariant,
  MessageEndpointVariantSendInput,
  MessageEndpointVariantSendResult
} from "@rabiroute/plugin-sdk";
import {
  LINE_DEFAULT_API_BASE_URL,
  sendLineMessage,
  type LineEndpoint,
  type LineSendResult
} from "./line.js";

export type LineVariantDependencies = {
  /** 端点配置默认从宿主 config 读取；测试可注入固定端点。 */
  endpoint?: LineEndpoint;
  send?: (endpoint: LineEndpoint, params: { to: string; text: string }) => Promise<LineSendResult>;
};

function readStringField(source: Record<string, unknown>, field: string, envName: string): string {
  const projected = typeof source[field] === "string" ? String(source[field]).trim() : "";
  return projected || (process.env[envName] ?? "").trim();
}

/**
 * 与 adapter 的 start() 同一配置来源：宿主 config 按 route-config.json 投影路由字段。
 * 动态导入让离线单测可以在注入端点时完全绕开宿主模块。
 */
async function endpointFromHostConfig(): Promise<LineEndpoint> {
  const hostConfig = await import("@rabiroute/host-api/config");
  const source = hostConfig.config as unknown as Record<string, unknown>;
  return {
    channelAccessToken: readStringField(source, "lineChannelAccessToken", "LINE_CHANNEL_ACCESS_TOKEN"),
    channelSecret: readStringField(source, "lineChannelSecret", "LINE_CHANNEL_SECRET"),
    botUserId: readStringField(source, "lineBotUserId", "LINE_BOT_USER_ID"),
    apiBaseUrl: readStringField(source, "lineApiBaseUrl", "LINE_API_BASE_URL") || LINE_DEFAULT_API_BASE_URL
  };
}

/**
 * 本端会话键带 `dm:` / `group:` / `room:` 前缀，LINE push 只认裸 ID。
 * 前缀同时是唯一能区分 groupId 与 roomId 的信息，所以必须在发送前剥掉而不能丢。
 */
export function recipientFromLineConversation(conversationId: string): string {
  const key = String(conversationId ?? "").trim();
  const recipient = key.replace(/^(dm|group|room):/i, "").trim();
  if (!recipient) throw new Error("Missing line conversation id.");
  return recipient;
}

export const lineTextVariant: MessageEndpointSendVariant = Object.freeze({
  type: "line.text",
  contractVersion: 1,
  description: "向指定 LINE 会话发送纯文本。需要确切的会话 ID（dm:<userId>、group:<groupId> 或 room:<roomId>）。",
  operation: "sendLineTextVariant",
  paramsSchema: {
    type: "object",
    additionalProperties: false,
    required: ["target", "conversationId"],
    properties: {
      target: { enum: ["private", "group"] },
      conversationId: { type: "string", pattern: "\\S" }
    }
  },
  dataSchema: {
    type: "object",
    additionalProperties: false,
    required: ["text"],
    properties: {
      text: { type: "string", pattern: "\\S" }
    }
  },
  // 宿主用完整待发送文本做长度与风格校验，必须保持纯投影。
  readText: data => String(data.text ?? "")
});

export async function sendLineTextVariant(
  input: MessageEndpointVariantSendInput,
  dependencies: LineVariantDependencies = {}
): Promise<MessageEndpointVariantSendResult> {
  const conversationId = String(input.target.conversationId ?? "").trim();
  const text = String(input.data.text ?? "");
  if (!conversationId) throw new Error("Missing line conversation id.");
  if (!text.trim()) throw new Error("Missing line message text.");
  const recipient = recipientFromLineConversation(conversationId);
  const endpoint = dependencies.endpoint ?? await endpointFromHostConfig();
  const result = await (dependencies.send ?? sendLineMessage)(endpoint, { to: recipient, text });
  const messageId = String(result.messageId ?? "").trim();
  if (!messageId) throw new Error("LINE returned no message ID.");
  return { messageId, conversationKey: conversationId };
}
