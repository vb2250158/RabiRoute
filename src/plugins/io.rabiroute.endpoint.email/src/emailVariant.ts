import type { MessageEndpointSendVariant, MessageEndpointVariantSendInput } from "@rabiroute/plugin-sdk";
import { messageAdapterPolicyFor, type GatewayDefinition } from "@rabiroute/host-api/shared/gatewayConfigModel";
import { createEmailTextVariantSender, sendEmailMessage } from "./email.js";
import { emailEndpointFromConfig, emailEndpointFromSettings, sharedMailReference } from "./emailEndpoint.js";

const nonemptyLine = { type: "string", pattern: "^(?=.*\\S)[^\\r\\n\\u0000]+$" };

export const emailTextVariant: MessageEndpointSendVariant = Object.freeze({
  type: "email.text",
  contractVersion: 1,
  description: "从所选 Route 的邮箱发送纯文本邮件。conversationId 填本人或他人的收件地址，也可沿用 mail:地址。可用 subject 指定主题。",
  operation: "sendEmailTextVariant",
  paramsSchema: {
    type: "object",
    additionalProperties: false,
    required: ["target", "conversationId"],
    properties: {
      target: { enum: ["private", "group"] },
      conversationId: nonemptyLine
    }
  },
  dataSchema: {
    type: "object",
    additionalProperties: false,
    required: ["text"],
    properties: {
      text: { type: "string", pattern: "\\S" },
      subject: { ...nonemptyLine, description: "单行主题，省略时使用 RabiRoute。" }
    }
  },
  readText(data) {
    const text = String(data.text ?? "");
    const subject = String(data.subject ?? "").trim();
    return subject ? [subject, text].join("\n") : text;
  }
});

type EmailRoute = GatewayDefinition & { emailLinkRef?: string };

function requireSendingAccount(linkRef?: string): void {
  if (linkRef?.trim()) {
    throw new Error("当前 Route 关联的邮箱只支持收件。请在邮件消息端配置可发信的账号。");
  }
}

/** Manager 共享多个邮箱。宿主审核结束后按原 gatewayId 回读当前邮箱和发送规则。 */
export function createManagerEmailSender(
  readRoute: (gatewayId: string) => EmailRoute | undefined,
  send = sendEmailMessage
) {
  return async (input: MessageEndpointVariantSendInput) => {
    const { gatewayId, routeId } = input;
    const route = readRoute(gatewayId);
    const ownsRoute = route?.routeProfiles?.length
      ? route.routeProfiles.some(profile => profile.id === routeId && profile.enabled !== false)
      : routeId === gatewayId;
    if (!route || route.id !== gatewayId || route.enabled === false || !ownsRoute
      || !route.messageAdapters?.includes("email") || route.messageAdaptersDisabled?.includes("email")) {
      throw new Error("所选 Route 的邮件消息端不可用，请检查 Route 和消息端是否已启用。");
    }
    requireSendingAccount(route.emailLinkRef);
    const policy = messageAdapterPolicyFor(route, "email");
    if (!policy.outputEnabled || !policy.supportedOutputs.includes("text")) {
      throw new Error("当前 Route 不允许邮件文本输出，请检查邮件消息端的发送规则。");
    }
    return createEmailTextVariantSender({ endpoint: () => emailEndpointFromSettings(route), send })(input);
  };
}

/** Gateway 激活时已将本实例的邮箱配置叠加到 config。 */
export const sendEmailTextVariant = createEmailTextVariantSender({
  endpoint: () => {
    requireSendingAccount(sharedMailReference());
    return emailEndpointFromConfig();
  },
  send: sendEmailMessage
});
