import type { MessageEndpointSendVariant, MessageEndpointVariantSendInput } from "@rabiroute/plugin-sdk";
import { config } from "@rabiroute/host-api/config";
import {
  normalizeMattermostBaseUrl,
  sendMattermostMessage,
  type MattermostEndpoint
} from "./mattermost.js";

/** Mattermost 字段由本包的 route-config.json 经 route 投影注入宿主的 config 端口。 */
type MattermostRouteConfig = {
  mattermostBaseUrl?: string;
  mattermostBotToken?: string;
  mattermostTeamId?: string;
};

/**
 * 声明 Agent 主动发送形态。宿主只从各端点 egress 服务的 `sendVariants` 生成
 * Agent 可用的发送变体，因此这一项缺失时 Mattermost 收得到消息、却回不出去。
 */
export const mattermostTextVariant: MessageEndpointSendVariant = Object.freeze({
  type: "mattermost.text",
  contractVersion: 1,
  description: "向指定 Mattermost 会话发送纯文本。需要确切的频道 ID。",
  operation: "sendMattermostTextVariant",
  paramsSchema: {
    type: "object",
    additionalProperties: false,
    required: ["target", "conversationId"],
    properties: {
      target: { enum: ["private", "group"] },
      conversationId: { type: "string", pattern: "\\S" },
      // 可选：把这条主动消息发进某个线程根帖。
      rootId: { type: "string", pattern: "\\S" }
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
export function mattermostEndpointFromConfig(): MattermostEndpoint {
  const route = config as unknown as MattermostRouteConfig;
  const teamId = String(route.mattermostTeamId ?? "").trim();
  return {
    baseUrl: normalizeMattermostBaseUrl(route.mattermostBaseUrl),
    token: String(route.mattermostBotToken ?? "").trim(),
    ...(teamId ? { teamId } : {})
  };
}

/**
 * 适配器写入的会话键是 `channel:<频道ID>`，线程内再追加 `#<rootId>`。
 * Agent 会把 conversationKey 原样回传，这里还原成 Mattermost 实际需要的
 * channel_id（以及可选的 root_id），否则线程回复会被当成非法频道。
 */
export function parseMattermostConversationKey(
  conversationId: string
): { channelId: string; rootId?: string } {
  const raw = String(conversationId ?? "").trim();
  const withoutPrefix = raw.startsWith("channel:") ? raw.slice("channel:".length) : raw;
  const [channel = "", root = ""] = withoutPrefix.split("#");
  const channelId = channel.trim();
  const rootId = root.trim();
  return rootId ? { channelId, rootId } : { channelId };
}

export async function sendMattermostTextVariant(
  input: MessageEndpointVariantSendInput,
  dependencies: { send?: typeof sendMattermostMessage; endpoint?: () => MattermostEndpoint } = {}
) {
  const conversationId = String(input.target.conversationId ?? "").trim();
  if (!conversationId) throw new Error("缺少 Mattermost 会话 ID（conversationId）。");
  const { channelId, rootId: keyRootId } = parseMattermostConversationKey(conversationId);
  if (!channelId) throw new Error("缺少 Mattermost 频道 ID（conversationId）。");
  const text = String(input.data.text ?? "");
  if (!text.trim()) throw new Error("缺少 Mattermost 消息正文。");
  const explicitRootId = typeof input.target.rootId === "string" ? input.target.rootId.trim() : "";
  const rootId = explicitRootId || keyRootId || "";
  const endpoint = dependencies.endpoint?.() ?? mattermostEndpointFromConfig();
  const result = await (dependencies.send ?? sendMattermostMessage)(endpoint, {
    channelId,
    text,
    ...(rootId ? { rootId } : {})
  });
  const messageId = String(result.postId ?? "").trim();
  if (!messageId) throw new Error("Mattermost 未返回消息 ID。");
  return { messageId, conversationKey: conversationId };
}
