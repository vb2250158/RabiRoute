import assert from "node:assert/strict";
import { test } from "node:test";
import type { MessageEndpointVariantSendInput } from "@rabiroute/plugin-sdk";
import { sendSlackTextVariant, slackTextVariant } from "./slackVariant.js";

const endpoint = { botToken: "xoxb-test", appToken: "xapp-test", apiBaseUrl: "https://slack.com/api" };

function input(patch: Partial<MessageEndpointVariantSendInput> = {}): MessageEndpointVariantSendInput {
  return {
    deliveryId: "delivery-1",
    gatewayId: "gateway-1",
    routeId: "route-1",
    target: { target: "group", conversationId: "C123" },
    data: { text: "你好" },
    sourceDataDirs: [],
    ...patch
  } as MessageEndpointVariantSendInput;
}

test("declares a channel-qualified text variant", () => {
  assert.equal(slackTextVariant.type, "slack.text");
  assert.equal(slackTextVariant.operation, "sendSlackTextVariant");
  assert.equal(slackTextVariant.readText({ text: "hi" }), "hi");
});

test("rejects a missing conversation id", async () => {
  await assert.rejects(
    () => sendSlackTextVariant(input({ target: { target: "group" } }), { endpoint: () => endpoint }),
    /conversationId/
  );
});

test("rejects empty text", async () => {
  await assert.rejects(
    () => sendSlackTextVariant(input({ data: { text: "   " } }), { endpoint: () => endpoint }),
    /正文/
  );
});

test("sends through the injected transport and returns the message id", async () => {
  const calls: Array<{ channel: string; text: string; threadTs?: string }> = [];
  const result = await sendSlackTextVariant(input({ target: { target: "group", conversationId: "C123", threadTs: "1700.1" } }), {
    endpoint: () => endpoint,
    send: async (_endpoint, params) => {
      calls.push({ channel: params.channel, text: params.text, threadTs: params.threadTs });
      return { messageId: "1700.2" };
    }
  });
  assert.deepEqual(calls, [{ channel: "C123", text: "你好", threadTs: "1700.1" }]);
  assert.deepEqual(result, { messageId: "1700.2", conversationKey: "C123" });
});

test("fails when Slack reports no message id", async () => {
  await assert.rejects(
    () => sendSlackTextVariant(input(), { endpoint: () => endpoint, send: async () => ({}) }),
    /消息 ID/
  );
});
