import type {
  MessageEndpointSendVariant,
  MessageEndpointVariantSendInput,
  MessageEndpointVariantSendResult
} from "@rabiroute/plugin-sdk";
import {
  sendWhatsappMessage,
  WHATSAPP_DEFAULT_GRAPH_BASE_URL,
  type WhatsappEndpoint,
  type WhatsappSendResult
} from "./whatsapp.js";

export type WhatsappVariantDependencies = {
  /** 端点配置默认从宿主 config 读取；测试可注入固定端点。 */
  endpoint?: WhatsappEndpoint;
  send?: (endpoint: WhatsappEndpoint, params: { to: string; text: string }) => Promise<WhatsappSendResult>;
};

function readStringField(source: Record<string, unknown>, field: string, envName: string): string {
  const projected = typeof source[field] === "string" ? String(source[field]).trim() : "";
  return projected || (process.env[envName] ?? "").trim();
}

/**
 * 与 adapter 的 start() 同一配置来源：宿主 config 按 route-config.json 投影路由字段。
 * 动态导入让离线单测可以在注入端点时完全绕开宿主模块。
 */
async function endpointFromHostConfig(): Promise<WhatsappEndpoint> {
  const hostConfig = await import("@rabiroute/host-api/config");
  const source = hostConfig.config as unknown as Record<string, unknown>;
  return {
    phoneNumberId: readStringField(source, "whatsappPhoneNumberId", "WHATSAPP_PHONE_NUMBER_ID"),
    accessToken: readStringField(source, "whatsappAccessToken", "WHATSAPP_ACCESS_TOKEN"),
    graphBaseUrl: readStringField(source, "whatsappGraphBaseUrl", "WHATSAPP_GRAPH_BASE_URL") || WHATSAPP_DEFAULT_GRAPH_BASE_URL
  };
}

/** Cloud API 的文本发送目标是号码；本端的群会话键只用于入站归类。 */
function recipientFromConversation(conversationId: string): string {
  if (/^group:/i.test(conversationId)) {
    throw new Error("WhatsApp Cloud API text sends require a phone-number conversation id (wa:<number>), not a group id.");
  }
  const recipient = conversationId.replace(/^wa:/i, "").trim();
  if (!recipient) throw new Error("Missing whatsapp conversation id.");
  return recipient;
}

export const whatsappTextVariant: MessageEndpointSendVariant = Object.freeze({
  type: "whatsapp.text",
  contractVersion: 1,
  description: "向指定 WhatsApp 会话发送纯文本。需要确切的会话 ID（wa:<号码> 或号码）。",
  operation: "sendWhatsappTextVariant",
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

export async function sendWhatsappTextVariant(
  input: MessageEndpointVariantSendInput,
  dependencies: WhatsappVariantDependencies = {}
): Promise<MessageEndpointVariantSendResult> {
  const conversationId = String(input.target.conversationId ?? "").trim();
  const text = String(input.data.text ?? "");
  if (!conversationId) throw new Error("Missing whatsapp conversation id.");
  if (!text.trim()) throw new Error("Missing whatsapp message text.");
  const recipient = recipientFromConversation(conversationId);
  const endpoint = dependencies.endpoint ?? await endpointFromHostConfig();
  const result = await (dependencies.send ?? sendWhatsappMessage)(endpoint, { to: recipient, text });
  const messageId = String(result.messageId ?? "").trim();
  if (!messageId) throw new Error("WhatsApp returned no message ID.");
  return { messageId, conversationKey: conversationId };
}
