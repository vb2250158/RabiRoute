import type {
  MessageEndpointSendVariant,
  MessageEndpointVariantSendInput,
  MessageEndpointVariantSendResult
} from "@rabiroute/plugin-sdk";
import {
  GOOGLECHAT_DEFAULT_API_BASE_URL,
  sendGoogleChatMessage,
  type GoogleChatEndpoint,
  type GoogleChatSendResult
} from "./googlechat.js";

export type GooglechatVariantDependencies = {
  /** 端点配置默认从宿主 config 读取；测试可注入固定端点。 */
  endpoint?: GoogleChatEndpoint;
  send?: (endpoint: GoogleChatEndpoint, params: { spaceName: string; text: string }) => Promise<GoogleChatSendResult>;
};

function readStringField(source: Record<string, unknown>, field: string, envName: string): string {
  const projected = typeof source[field] === "string" ? String(source[field]).trim() : "";
  return projected || (process.env[envName] ?? "").trim();
}

/**
 * 与 adapter 的 start() 同一配置来源：宿主 config 按 route-config.json 投影路由字段，
 * 字段名、环境变量与默认值三处都必须一致，否则出站会读到另一份凭据或接口地址。
 * 动态导入让离线单测在注入端点时完全绕开宿主模块。
 */
async function endpointFromHostConfig(): Promise<GoogleChatEndpoint> {
  const hostConfig = await import("@rabiroute/host-api/config");
  const source = hostConfig.config as unknown as Record<string, unknown>;
  return {
    serviceAccountJson: readStringField(source, "googlechatServiceAccountJson", "GOOGLECHAT_SERVICE_ACCOUNT_JSON"),
    apiBaseUrl: readStringField(source, "googlechatApiBaseUrl", "GOOGLECHAT_API_BASE_URL") || GOOGLECHAT_DEFAULT_API_BASE_URL
  };
}

/**
 * Agent 主动发送的最小文本形态。宿主 `listAgentSendVariants` 只认 egress 服务的
 * `sendVariants`，没有它 Agent 既不能主动发消息，也不能回复 Google Chat。
 */
export const googlechatTextVariant: MessageEndpointSendVariant = Object.freeze({
  type: "googlechat.text",
  contractVersion: 1,
  description: "向指定 Google Chat 会话发送纯文本。需要确切的会话 ID（spaces/<id>）。",
  operation: "sendGooglechatTextVariant",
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

/**
 * conversationId 就是 space 资源名（`spaces/AAAA`）；发送路径由 sendGoogleChatMessage
 * 统一拼成 `{apiBaseUrl}/{spaceName}/messages`，这里不重复处理 URL。
 */
export async function sendGooglechatTextVariant(
  input: MessageEndpointVariantSendInput,
  dependencies: GooglechatVariantDependencies = {}
): Promise<MessageEndpointVariantSendResult> {
  const conversationId = String(input.target.conversationId ?? "").trim();
  const text = String(input.data.text ?? "");
  if (!conversationId) throw new Error("Missing googlechat conversation id.");
  if (!text.trim()) throw new Error("Missing googlechat message text.");
  const endpoint = dependencies.endpoint ?? await endpointFromHostConfig();
  const result = await (dependencies.send ?? sendGoogleChatMessage)(endpoint, { spaceName: conversationId, text });
  const messageId = String(result.messageId ?? "").trim();
  if (!messageId) throw new Error("googlechat returned no message ID.");
  return { messageId, conversationKey: conversationId };
}
