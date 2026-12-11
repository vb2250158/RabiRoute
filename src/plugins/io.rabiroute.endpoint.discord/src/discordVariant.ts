import type {
  MessageEndpointSendVariant,
  MessageEndpointVariantSendInput,
  MessageEndpointVariantSendResult
} from "@rabiroute/plugin-sdk";
import { config } from "@rabiroute/host-api/config";
import {
  discordEndpointFromValues,
  sendDiscordMessage,
  type DiscordEndpoint,
  type DiscordSendResult
} from "./discord.js";

/**
 * Agent 主动发送的唯一文本形态。宿主 listAgentSendVariants 只认各端点 egress 服务的
 * sendVariants 声明，因此这里既是声明也是 operation 的实现。
 */
export const discordTextVariant: MessageEndpointSendVariant = Object.freeze({
  type: "discord.text",
  contractVersion: 1,
  description: "向指定 Discord 频道发送纯文本。需要确切的频道 ID。",
  operation: "sendDiscordTextVariant",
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
    properties: { text: { type: "string", pattern: "\\S" } }
  },
  // 宿主用返回值做发送前的长度与风格校验，必须是纯函数。
  readText: data => String(data.text ?? "")
});

export async function sendDiscordTextVariant(
  input: MessageEndpointVariantSendInput,
  options: { send?: typeof sendDiscordMessage; endpoint?: DiscordEndpoint } = {}
): Promise<MessageEndpointVariantSendResult> {
  const conversationId = String(input.target?.conversationId ?? "").trim();
  const text = String(input.data?.text ?? "");
  if (!conversationId) throw new Error("Missing discord conversation id.");
  if (!text.trim()) throw new Error("Missing discord message text.");
  // 端点配置与 adapter 的 start() 读同一个宿主 config 端口。
  const endpoint = options.endpoint ?? discordEndpointFromValues(config as unknown as Readonly<Record<string, unknown>>);
  const result: DiscordSendResult = await (options.send ?? sendDiscordMessage)(endpoint, { channelId: conversationId, text });
  const messageId = String(result.messageId ?? "").trim();
  if (!messageId) throw new Error("discord returned no message ID.");
  return { messageId, conversationKey: conversationId };
}
