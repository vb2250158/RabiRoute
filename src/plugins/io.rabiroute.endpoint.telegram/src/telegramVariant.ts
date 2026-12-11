import type { MessageEndpointSendVariant } from "@rabiroute/plugin-sdk";
import { createTelegramTextVariantSender, sendTelegramMessage } from "./telegram.js";
import { telegramEndpointFromConfig } from "./telegramEndpoint.js";

/**
 * Agent 主动发送的最小文本形态。宿主 `listAgentSendVariants` 只认 egress 服务的
 * `sendVariants`，没有它 Agent 既不能主动发消息也不能回复 Telegram。
 */
export const telegramTextVariant: MessageEndpointSendVariant = Object.freeze({
  type: "telegram.text",
  contractVersion: 1,
  description: "向指定 Telegram 会话发送纯文本。需要确切的会话 ID。",
  operation: "sendTelegramTextVariant",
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
  readText: data => String(data.text ?? "")
});

/**
 * operation 名与 egress-runtime.build.json 的导出名一致；端点配置与入站适配器
 * 同源，避免出站读到另一份令牌或接口地址。
 */
export const sendTelegramTextVariant = createTelegramTextVariantSender({
  endpoint: telegramEndpointFromConfig,
  send: sendTelegramMessage
});
