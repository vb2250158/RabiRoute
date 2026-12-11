import type { MessageEndpointSendVariant } from "@rabiroute/plugin-sdk";
import { createIrcTextVariantSender, sendIrcMessage } from "./irc.js";
import { ircEndpointFromConfig } from "./ircEndpoint.js";

/**
 * Agent 主动发送的最小文本形态。宿主 `listAgentSendVariants` 只认 egress 服务的
 * `sendVariants`，没有它 Agent 既不能主动发消息也不能回复 IRC。
 *
 * `conversationId` 是本端会话键（`channel:#rabi` 或 `dm:nick`），
 * 与入站归一给出的键完全一致，避免 Agent 需要理解 IRC 私聊 target 的语义。
 */
export const ircTextVariant: MessageEndpointSendVariant = Object.freeze({
  type: "irc.text",
  contractVersion: 1,
  description: "向指定 IRC 频道或私聊发送纯文本。需要确切的会话 ID（channel:#频道 或 dm:昵称）。",
  operation: "sendIrcTextVariant",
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
 * 同源，避免出站读到另一条服务器或另一个昵称。
 */
export const sendIrcTextVariant = createIrcTextVariantSender({
  endpoint: ircEndpointFromConfig,
  send: sendIrcMessage
});
