import type {
  MessageEndpointSendVariant,
  MessageEndpointVariantSendInput,
  MessageEndpointVariantSendResult
} from "@rabiroute/plugin-sdk";
import { config } from "@rabiroute/host-api/config";
import {
  normalizeSignalBaseUrl,
  normalizeSignalNumber,
  sendSignalMessage,
  signalRecipientFromConversationId,
  type SignalEndpoint,
  type SignalSendResult
} from "./signal.js";

/** 本端声明的路由字段由宿主以只读代理叠加到 `config` 上。 */
export type SignalRouteFields = {
  signalBaseUrl?: string;
  signalNumber?: string;
};

export function signalRouteFields(): SignalRouteFields {
  return config as unknown as SignalRouteFields;
}

/**
 * 入站长轮询与 Agent 主动发送共用的唯一配置读取点。
 *
 * 两条路径若各读一份，回复可能从另一个号码发出，所以这里不提供第二条读取实现。
 */
export function signalEndpointFromConfig(fields: SignalRouteFields = signalRouteFields()): SignalEndpoint {
  return {
    baseUrl: normalizeSignalBaseUrl(typeof fields.signalBaseUrl === "string" ? fields.signalBaseUrl : undefined),
    number: normalizeSignalNumber(fields.signalNumber)
  };
}

/**
 * Agent 主动发送的最小文本形态。宿主 `listAgentSendVariants` 只扫描 egress 的
 * `sendVariants`，缺了它 Agent 只能收 Signal 消息、不能回复。
 */
export const signalTextVariant: MessageEndpointSendVariant = Object.freeze({
  type: "signal.text",
  contractVersion: 1,
  description: "向指定 Signal 会话发送纯文本。需要确切的会话 ID（私聊为 dm:+号码，群聊为 group:<groupId>）。",
  operation: "sendSignalTextVariant",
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
  readText: data => String(data.text ?? "")
});

export type SignalTextVariantDependencies = {
  endpoint?: () => SignalEndpoint;
  send?: (endpoint: SignalEndpoint, params: { recipient: string; text: string }) => Promise<SignalSendResult>;
};

export async function sendSignalTextVariant(
  input: MessageEndpointVariantSendInput,
  dependencies: SignalTextVariantDependencies = {}
): Promise<MessageEndpointVariantSendResult> {
  const conversationId = String(input.target?.conversationId ?? "").trim();
  const text = String(input.data?.text ?? "");
  if (!conversationId) throw new Error("缺少 Signal 目标会话 conversationId。");
  if (!text.trim()) throw new Error("缺少 Signal 消息正文。");
  const recipient = signalRecipientFromConversationId(conversationId);
  if (!recipient) throw new Error("无法从 Signal 会话 ID 解析出收件人。");
  const endpoint = dependencies.endpoint?.() ?? signalEndpointFromConfig();
  const result = await (dependencies.send ?? sendSignalMessage)(endpoint, { recipient, text });
  // Signal 用自己的时间戳当消息 ID；拿不到时宁可报错，也不编造回执。
  const messageId = String(result.messageId ?? "").trim();
  if (!messageId) throw new Error("Signal 未返回消息 ID。");
  return { messageId, conversationKey: conversationId };
}
