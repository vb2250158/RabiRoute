import type {
  MessageEndpointSendVariant,
  MessageEndpointVariantSendInput,
  MessageEndpointVariantSendResult
} from "@rabiroute/plugin-sdk";
import { config } from "@rabiroute/host-api/config";
import {
  DEFAULT_ZULIP_TOPIC,
  normalizeZulipSiteUrl,
  sendZulipMessage,
  type ZulipEndpoint,
  type ZulipSendResult
} from "./zulip.js";

/** Route 上的 Zulip 字段由宿主以只读代理叠加到 `config` 上。 */
export type ZulipRouteFields = {
  zulipSiteUrl?: string;
  zulipBotEmail?: string;
  zulipApiKey?: string;
  zulipDefaultTopic?: string;
  id?: string;
  instanceId?: string;
};

/**
 * 本端唯一的配置读取点。
 *
 * 入站轮询与 Agent 主动发送必须看到同一份站点地址和凭据；另开一条读取路径
 * 会让回复从另一个账号或另一个站点发出。
 */
export function zulipRouteFields(): ZulipRouteFields {
  return config as unknown as ZulipRouteFields;
}

export function zulipEndpointFromConfig(fields: ZulipRouteFields = zulipRouteFields()): ZulipEndpoint {
  const topic = typeof fields.zulipDefaultTopic === "string" ? fields.zulipDefaultTopic.trim() : "";
  const email = typeof fields.zulipBotEmail === "string" ? fields.zulipBotEmail.trim() : "";
  const apiKey = typeof fields.zulipApiKey === "string" ? fields.zulipApiKey.trim() : "";
  return {
    siteUrl: normalizeZulipSiteUrl(fields.zulipSiteUrl),
    botEmail: email,
    apiKey,
    defaultTopic: topic || DEFAULT_ZULIP_TOPIC
  };
}

/** 实例 ID 用于身份命名空间与状态归属，取值顺序与端点配置保持同源。 */
export function zulipInstanceIdFromConfig(fields: ZulipRouteFields = zulipRouteFields()): string {
  const instanceId = typeof fields.instanceId === "string" ? fields.instanceId.trim() : "";
  if (instanceId) return instanceId;
  const id = typeof fields.id === "string" ? fields.id.trim() : "";
  if (id) return id;
  return typeof fields.zulipBotEmail === "string" ? fields.zulipBotEmail.trim() : "";
}

/**
 * Agent 主动发送的最小文本形态。宿主 `listAgentSendVariants` 只认 egress 服务的
 * `sendVariants`，没有它 Agent 既不能主动发消息，也不能回复 Zulip。
 */
export const zulipTextVariant: MessageEndpointSendVariant = Object.freeze({
  type: "zulip.text",
  contractVersion: 1,
  description: "向指定 Zulip 频道或私聊发送纯文本。需要确切的会话 ID。",
  operation: "sendZulipTextVariant",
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

export type ZulipTextVariantDependencies = {
  endpoint?: () => ZulipEndpoint;
  send?: (endpoint: ZulipEndpoint, params: { conversationId: string; text: string }) => Promise<ZulipSendResult>;
};

export async function sendZulipTextVariant(
  input: MessageEndpointVariantSendInput,
  dependencies: ZulipTextVariantDependencies = {}
): Promise<MessageEndpointVariantSendResult> {
  const conversationId = String(input.target?.conversationId ?? "").trim();
  const text = String(input.data?.text ?? "");
  if (!conversationId) throw new Error("缺少 Zulip 目标会话 conversationId。");
  if (!text.trim()) throw new Error("缺少 Zulip 消息正文。");
  const endpoint = dependencies.endpoint?.() ?? zulipEndpointFromConfig();
  const result = await (dependencies.send ?? sendZulipMessage)(endpoint, { conversationId, text });
  // Zulip 发送接口在成功响应里直接返回新消息 ID；拿不到就不能假装投递成功。
  const messageId = String(result.messageId ?? "").trim();
  if (!messageId) throw new Error("Zulip 未返回消息 ID。");
  return { messageId, conversationKey: conversationId };
}
