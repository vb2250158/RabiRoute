import { config } from "@rabiroute/host-api/config";
import type { MessageEndpointSendVariant, MessageEndpointVariantSendInput, MessageEndpointVariantSendOutcome } from "@rabiroute/plugin-sdk";
import { readDouyinSettings, sendDouyinDm } from "./douyin.js";

export const douyinTextVariant: MessageEndpointSendVariant = Object.freeze({
  type: "douyin.text",
  contractVersion: 1,
  receiptMode: "ack-only",
  description: "Reply to a Douyin private conversation using its original enterprise account.",
  operation: "sendDouyinTextVariant",
  paramsSchema: {
    type: "object", additionalProperties: false, required: ["target", "conversationId"],
    properties: {
      target: { enum: ["private"] },
      conversationId: { type: "string", pattern: "^douyin:[A-Za-z0-9_-]+:[A-Za-z0-9_-]+$" }
    }
  },
  dataSchema: {
    type: "object", additionalProperties: false, required: ["text"],
    properties: { text: { type: "string", pattern: "\\S" } }
  },
  readText: data => String(data.text ?? "")
});

export function createDouyinTextSender(
  routeFor: (input: MessageEndpointVariantSendInput) => Record<string, unknown> | undefined,
  send = sendDouyinDm
) {
  return async function sendDouyinTextVariant(input: MessageEndpointVariantSendInput): Promise<MessageEndpointVariantSendOutcome> {
    const route = routeFor(input);
    if (!route) throw new Error("The selected Douyin message endpoint is unavailable.");
    const conversationKey = String(input.target.conversationId ?? "");
    const settings = readDouyinSettings(route);
    await send(settings, conversationKey, douyinTextVariant.readText(input.data));
    const userId = conversationKey.split(":")[2];
    return { acknowledged: true, target: { targetType: "private", userId, instanceId: settings.openId } };
  };
}

export const sendDouyinTextVariant = createDouyinTextSender(() => config as unknown as Record<string, unknown>);
