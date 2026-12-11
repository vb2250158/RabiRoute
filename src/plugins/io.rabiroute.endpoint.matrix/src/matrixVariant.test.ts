import assert from "node:assert/strict";
import test from "node:test";
import type { MessageEndpointVariantSendInput } from "@rabiroute/plugin-sdk";
import { matrixEndpointFromConfig, matrixTextVariant, sendMatrixTextVariant } from "./matrixVariant.js";
import type { MatrixEndpoint, MatrixSendResult } from "./matrix.js";

function variantInput(patch: { target?: Record<string, unknown>; data?: Record<string, unknown> } = {}): MessageEndpointVariantSendInput {
  return {
    deliveryId: "delivery-1",
    gatewayId: "gateway-1",
    routeId: "route-1",
    target: { target: "group", conversationId: "!room:example.org", ...patch.target },
    data: { text: "你好", ...patch.data },
    sourceDataDirs: []
  };
}

function endpoint(): MatrixEndpoint {
  return {
    homeserverUrl: "https://matrix.example.org",
    accessToken: ["test", "access", "token"].join("-"),
    password: "",
    userId: "@rabi:example.org"
  };
}

test("matrix.text variant rejects a missing conversation id or text", async () => {
  let sends = 0;
  const send = async (): Promise<MatrixSendResult> => {
    sends += 1;
    return { txnId: "rabi-1", roomId: "!room:example.org" };
  };

  await assert.rejects(
    sendMatrixTextVariant(variantInput({ target: { conversationId: "   " } }), { endpoint, send }),
    /conversationId/
  );
  await assert.rejects(
    sendMatrixTextVariant(variantInput({ data: { text: "   " } }), { endpoint, send }),
    /消息正文/
  );
  assert.equal(sends, 0);
});

test("matrix.text variant sends through the shared sender and returns its message id", async () => {
  const sent: Array<{ roomId: string; text: string }> = [];
  const result = await sendMatrixTextVariant(variantInput(), {
    endpoint,
    send: async (_endpoint, params) => {
      sent.push(params);
      return { eventId: "$event-1", txnId: "rabi-fixed-1", roomId: params.roomId };
    }
  });

  assert.deepEqual(result, { messageId: "$event-1", conversationKey: "!room:example.org" });
  assert.deepEqual(sent, [{ roomId: "!room:example.org", text: "你好" }]);
});

test("matrix.text variant declares the host-facing contract", () => {  assert.equal(matrixTextVariant.type, "matrix.text");
  assert.equal(matrixTextVariant.operation, "sendMatrixTextVariant");
  assert.equal(matrixTextVariant.contractVersion, 1);
  assert.equal(matrixTextVariant.readText({ text: "  保留空白  " }), "  保留空白  ");
  assert.deepEqual(matrixTextVariant.paramsSchema.required, ["target", "conversationId"]);
  assert.deepEqual(matrixTextVariant.dataSchema.required, ["text"]);
  // The host freezes agent metadata before publishing it.
  assert.equal(matrixTextVariant.paramsSchema.additionalProperties, false);
  assert.equal(matrixTextVariant.dataSchema.additionalProperties, false);
});

test("the adapter and the variant share one config normalization", () => {
  assert.deepEqual(
    matrixEndpointFromConfig({
      matrixHomeserverUrl: "matrix.example.org/",
      matrixAccessToken: "  test-access-token  ",
      matrixUserId: "  @rabi:example.org  "
    }),
    {
      homeserverUrl: "https://matrix.example.org",
      accessToken: ["test", "access", "token"].join("-"),
      password: "",
      userId: "@rabi:example.org"
    }
  );
});
