import type { MessageEndpointSendVariant, MessageEndpointVariantSendInput } from "@rabiroute/plugin-sdk";
import { config } from "@rabiroute/host-api/config";
import { sendSlackMessage, type SlackEndpoint } from "./slack.js";

/** Slack 字段由本包的 route-config.json 经 route 投影注入宿主的 config 端口。 */
type SlackRouteConfig = {
  slackBotToken?: string;
  slackAppToken?: string;
  slackApiBaseUrl?: string;
};

/**
 * 声明 Agent 主动发送形态。宿主只从各端点 egress 服务的 `sendVariants` 生成
 * Agent 可用的发送变体，因此这一项缺失时 Slack 收得到消息、却回不出去。
 */
export const slackTextVariant: MessageEndpointSendVariant = Object.freeze({
  type: "slack.text",
  contractVersion: 1,
  description: "向指定 Slack 频道或私聊发送纯文本。需要确切的频道 ID。",
  operation: "sendSlackTextVariant",
  paramsSchema: {
    type: "object",
    additionalProperties: false,
    required: ["target", "conversationId"],
    properties: {
      target: { enum: ["private", "group"] },
      conversationId: { type: "string", pattern: "\\S" },
      threadTs: { type: "string", pattern: "\\S" }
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

/** 与适配器的 start() 读同一份配置，避免主动发送和接收走两套凭据。 */
export function slackEndpointFromConfig(): SlackEndpoint {
  const route = config as unknown as SlackRouteConfig;
  return {
    botToken: String(route.slackBotToken ?? "").trim(),
    appToken: String(route.slackAppToken ?? "").trim(),
    apiBaseUrl: route.slackApiBaseUrl
  };
}

export async function sendSlackTextVariant(
  input: MessageEndpointVariantSendInput,
  dependencies: { send?: typeof sendSlackMessage; endpoint?: () => SlackEndpoint } = {}
) {
  const conversationId = String(input.target.conversationId ?? "").trim();
  if (!conversationId) throw new Error("缺少 Slack 会话 ID（conversationId）。");
  const text = String(input.data.text ?? "");
  if (!text.trim()) throw new Error("缺少 Slack 消息正文。");
  const threadTs = typeof input.target.threadTs === "string" ? input.target.threadTs.trim() : "";
  const endpoint = dependencies.endpoint?.() ?? slackEndpointFromConfig();
  const result = await (dependencies.send ?? sendSlackMessage)(endpoint, {
    channel: conversationId,
    text,
    threadTs: threadTs || undefined
  });
  const messageId = String(result.messageId ?? "").trim();
  if (!messageId) throw new Error("Slack 未返回消息 ID。");
  return { messageId, conversationKey: conversationId };
}
