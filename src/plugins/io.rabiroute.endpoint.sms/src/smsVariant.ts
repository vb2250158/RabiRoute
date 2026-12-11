import type {
  MessageEndpointSendVariant,
  MessageEndpointVariantSendInput,
  MessageEndpointVariantSendResult
} from "@rabiroute/plugin-sdk";
import {
  sendSmsMessage,
  SMS_DEFAULT_API_BASE_URL,
  type SmsEndpoint,
  type SmsSendResult
} from "./sms.js";

export type SmsVariantDependencies = {
  /** 端点配置默认从宿主 config 读取；测试可注入固定端点。 */
  endpoint?: SmsEndpoint;
  send?: (endpoint: SmsEndpoint, params: { to: string; text: string }) => Promise<SmsSendResult>;
};

function readStringField(source: Record<string, unknown>, field: string, envName: string): string {
  const projected = typeof source[field] === "string" ? String(source[field]).trim() : "";
  return projected || (process.env[envName] ?? "").trim();
}

/**
 * 与 adapter 的 start() 同一配置来源：宿主 config 按 route-config.json 投影路由字段。
 * 动态导入让离线单测在注入端点时完全绕开宿主模块。
 */
async function endpointFromHostConfig(): Promise<SmsEndpoint> {
  const hostConfig = await import("@rabiroute/host-api/config");
  const source = hostConfig.config as unknown as Record<string, unknown>;
  return {
    accountSid: readStringField(source, "smsAccountSid", "SMS_ACCOUNT_SID"),
    authToken: readStringField(source, "smsAuthToken", "SMS_AUTH_TOKEN"),
    from: readStringField(source, "smsFrom", "SMS_FROM"),
    apiBaseUrl: readStringField(source, "smsApiBaseUrl", "SMS_API_BASE_URL") || SMS_DEFAULT_API_BASE_URL
  };
}

/** 会话键 `sms:<号码>` 里的号码就是发送目标；也接受裸号码。 */
function recipientFromConversation(conversationId: string): string {
  const recipient = conversationId.replace(/^sms:/i, "").trim();
  if (!recipient) throw new Error("Missing sms conversation id.");
  return recipient;
}

export const smsTextVariant: MessageEndpointSendVariant = Object.freeze({
  type: "sms.text",
  contractVersion: 1,
  description: "向指定短信会话发送纯文本。需要确切的会话 ID（sms:<号码> 或裸号码）。",
  operation: "sendSmsTextVariant",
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

export async function sendSmsTextVariant(
  input: MessageEndpointVariantSendInput,
  dependencies: SmsVariantDependencies = {}
): Promise<MessageEndpointVariantSendResult> {
  const conversationId = String(input.target.conversationId ?? "").trim();
  const text = String(input.data.text ?? "");
  if (!conversationId) throw new Error("Missing sms conversation id.");
  if (!text.trim()) throw new Error("Missing sms message text.");
  const recipient = recipientFromConversation(conversationId);
  const endpoint = dependencies.endpoint ?? await endpointFromHostConfig();
  const result = await (dependencies.send ?? sendSmsMessage)(endpoint, { to: recipient, text });
  const messageId = String(result.messageId ?? "").trim();
  if (!messageId) throw new Error("SMS gateway returned no message ID.");
  return { messageId, conversationKey: conversationId };
}
