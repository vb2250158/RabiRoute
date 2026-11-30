import { config } from "@rabiroute/host-api/config";
import type { MessageAdapter } from "@rabiroute/host-api/adapters/messageAdapter";
import { localRabiLinkReplies } from "./rabilinkReplies.js";
import { acquireRabiLinkRelayWorker } from "./rabilinkRelayWorker.js";
import { createWebhookAdapter, type WebhookAdapterOptions, type WebhookAdapterProfile } from "@rabiroute/host-api/adapters/webhookAdapter";

export function rabiLinkAdapterProfile(): WebhookAdapterProfile {
  return {
    type: "rabilink",
    label: "RabiLink / Relay 直连",
    source: "rabilink",
    path: config.rabiLinkWebhookPath,
    port: config.rabiLinkWebhookPort,
    host: config.rabiLinkWebhookHost,
    acceptedTypes: ["voice_transcript", "rabilink", "rabilink.text", "rabilink.message", "webhook.text"],
    routeKind: "rabilink",
    missingTextMessage: "RabiLink payload has no text/message/content/query/input"
  };
}

export function rabiLinkWebhookOptions(): WebhookAdapterOptions {
  return {
    readReplies: localRabiLinkReplies,
    acceptedResponse(record) {
      const replyText = "已转交 Codex 处理。";
      return {
        statusCode: 200,
        headers: { "content-type": "application/json; charset=utf-8" },
        body: JSON.stringify({
          ok: true,
          status: "accepted",
          messageId: record.messageId,
          text: replyText,
          answer: replyText,
          reply: replyText,
          content: replyText
        })
      };
    },
    async onListening({ profile, webhookPath }) {
      const lease = await acquireRabiLinkRelayWorker(profile, webhookPath, true);
      return () => lease.release();
    }
  };
}

export function createRabiLinkAdapter(dependencies: Pick<WebhookAdapterOptions, "apiOperations" | "operationId" | "publishListener"> = {}): MessageAdapter {
  const profile = rabiLinkAdapterProfile();
  if (process.env.GATEWAY_ID && !config.messageEndpointTypes.includes("rabilink")) {
    return { type: "rabilink", async start() {
      const lease = await acquireRabiLinkRelayWorker(profile, profile.path, false);
      return () => lease.release();
    } };
  }
  return createWebhookAdapter(profile, { ...rabiLinkWebhookOptions(), ...dependencies });
}
