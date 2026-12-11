import type {
  MessageEndpointSendVariant,
  MessageEndpointVariantSendInput,
  MessageEndpointVariantSendResult
} from "@rabiroute/plugin-sdk";
import { config } from "@rabiroute/host-api/config";
import {
  normalizeMatrixHomeserver,
  sendMatrixMessage,
  type MatrixEndpoint,
  type MatrixSendResult
} from "./matrix.js";

/** Route-owned Matrix fields are injected into the host config namespace. */
export type MatrixRouteFields = {
  matrixHomeserverUrl?: string;
  matrixAccessToken?: string;
  matrixPassword?: string;
  matrixUserId?: string;
};

/**
 * The single config reader for this endpoint.
 *
 * Inbound sync and Agent-initiated sends must observe exactly the same Route
 * values; a second lookup path would let a reply leave from a different account
 * than the one that received the conversation.
 */
export function matrixRouteFields(): MatrixRouteFields {
  return config as unknown as MatrixRouteFields;
}

export function matrixEndpointFromConfig(fields: MatrixRouteFields = matrixRouteFields()): MatrixEndpoint {
  return {
    homeserverUrl: normalizeMatrixHomeserver(fields.matrixHomeserverUrl),
    accessToken: (fields.matrixAccessToken ?? "").trim(),
    password: (fields.matrixPassword ?? "").trim(),
    userId: (fields.matrixUserId ?? "").trim()
  };
}

/**
 * Declares the one send shape the host needs to let an Agent message a Matrix
 * room. Without it the endpoint can receive messages but never answer.
 */
export const matrixTextVariant: MessageEndpointSendVariant = Object.freeze({
  type: "matrix.text",
  contractVersion: 1,
  description: "向指定 Matrix 会话发送纯文本。需要确切的房间 ID。",
  operation: "sendMatrixTextVariant",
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
    properties: { text: { type: "string", pattern: "\\S" } }
  },
  readText: data => String(data.text ?? "")
});

export type MatrixTextVariantDependencies = {
  endpoint?: () => MatrixEndpoint;
  send?: (endpoint: MatrixEndpoint, params: { roomId: string; text: string }) => Promise<MatrixSendResult>;
};

export async function sendMatrixTextVariant(
  input: MessageEndpointVariantSendInput,
  dependencies: MatrixTextVariantDependencies = {}
): Promise<MessageEndpointVariantSendResult> {
  const conversationId = String(input.target?.conversationId ?? "").trim();
  const text = String(input.data?.text ?? "");
  if (!conversationId) throw new Error("缺少 Matrix 目标会话 conversationId。");
  if (!text.trim()) throw new Error("缺少 Matrix 消息正文。");
  const endpoint = dependencies.endpoint?.() ?? matrixEndpointFromConfig();
  const result = await (dependencies.send ?? sendMatrixMessage)(endpoint, { roomId: conversationId, text });
  // The room event id is the durable platform message id; the transaction id
  // only stands in when the homeserver accepted the send without echoing it.
  const messageId = String(result.eventId ?? "").trim() || String(result.txnId ?? "").trim();
  if (!messageId) throw new Error("Matrix 未返回消息 ID。");
  return { messageId, conversationKey: conversationId };
}
