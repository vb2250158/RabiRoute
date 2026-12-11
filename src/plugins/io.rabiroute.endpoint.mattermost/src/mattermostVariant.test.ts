import assert from "node:assert/strict";
import { test } from "node:test";
import type { MessageEndpointVariantSendInput } from "@rabiroute/plugin-sdk";
import {
  mattermostTextVariant,
  parseMattermostConversationKey,
  sendMattermostTextVariant
} from "./mattermostVariant.js";

const endpoint = { baseUrl: "http://localhost:8065", token: "token-1", teamId: "team-1" };

function input(patch: Partial<MessageEndpointVariantSendInput> = {}): MessageEndpointVariantSendInput {
  return {
    deliveryId: "delivery-1",
    gatewayId: "gateway-1",
    routeId: "route-1",
    target: { target: "group", conversationId: "channel-1" },
    data: { text: "你好" },
    sourceDataDirs: [],
    ...patch
  } as MessageEndpointVariantSendInput;
}

test("declares a channel-qualified text variant", () => {
  assert.equal(mattermostTextVariant.type, "mattermost.text");
  assert.equal(mattermostTextVariant.operation, "sendMattermostTextVariant");
  assert.equal(mattermostTextVariant.contractVersion, 1);
  assert.equal(mattermostTextVariant.readText({ text: "hi" }), "hi");
  assert.equal(mattermostTextVariant.readText({}), "");
  assert.deepEqual(mattermostTextVariant.paramsSchema, {
    type: "object",
    additionalProperties: false,
    required: ["target", "conversationId"],
    properties: {
      target: { enum: ["private", "group"] },
      conversationId: { type: "string", pattern: "\\S" },
      rootId: { type: "string", pattern: "\\S" }
    }
  });
});

test("rejects a missing conversation id", async () => {
  await assert.rejects(
    () => sendMattermostTextVariant(input({ target: { target: "group" } }), { endpoint: () => endpoint }),
    /conversationId/
  );
});

test("rejects empty text", async () => {
  await assert.rejects(
    () => sendMattermostTextVariant(input({ data: { text: "   " } }), { endpoint: () => endpoint }),
    /正文/
  );
});

test("sends through the injected transport and returns the message id", async () => {
  const calls: Array<{ channelId: string; text: string; rootId?: string }> = [];
  const result = await sendMattermostTextVariant(input(), {
    endpoint: () => endpoint,
    send: async (_endpoint, params) => {
      calls.push({ channelId: params.channelId, text: params.text, rootId: params.rootId });
      return { postId: "post-9" };
    }
  });
  assert.deepEqual(calls, [{ channelId: "channel-1", text: "你好", rootId: undefined }]);
  assert.deepEqual(result, { messageId: "post-9", conversationKey: "channel-1" });
});

test("reuses the thread root carried by the adapter's conversation key", async () => {
  assert.deepEqual(parseMattermostConversationKey("channel:channel-1#root-9"), {
    channelId: "channel-1",
    rootId: "root-9"
  });
  assert.deepEqual(parseMattermostConversationKey("channel:channel-1"), { channelId: "channel-1" });
  assert.deepEqual(parseMattermostConversationKey(" channel-1 "), { channelId: "channel-1" });

  const calls: Array<{ channelId: string; text: string; rootId?: string }> = [];
  await sendMattermostTextVariant(input({ target: { target: "group", conversationId: "channel:channel-1#root-9" } }), {
    endpoint: () => endpoint,
    send: async (_endpoint, params) => {
      calls.push({ channelId: params.channelId, text: params.text, rootId: params.rootId });
      return { postId: "post-10" };
    }
  });
  assert.deepEqual(calls, [{ channelId: "channel-1", text: "你好", rootId: "root-9" }]);
});

test("fails when Mattermost reports no post id", async () => {
  await assert.rejects(
    () => sendMattermostTextVariant(input(), { endpoint: () => endpoint, send: async () => ({}) }),
    /消息 ID/
  );
});
