import { createHash } from "node:crypto";
import { AgentSendConversationQueue } from "../agentSendConversationQueue.js";
import { AGENT_SEND_RECEIPT_NAMESPACE as RECEIPT_NAMESPACE, indexedAgentSendTraces, noteAgentSendCompletion,
  quotedGroupKey, recentQuotedReply } from "./agentSendReceiptIndex.js";
import path from "node:path";
import { agentSendIdempotencyPayload, prepareAgentSendRequest, type AgentSendRequest, type AgentSendResult } from "../agentSend.js";
import { scopedAgentSendVariant } from "../agentSendVariant.js";
import {
  durableDeliveryRequestDigest,
  durableDeliveryReceiptPath,
  executeDurableDelivery,
  normalizeDurableDeliveryId,
  readDurableDeliveryReceipt,
  receiptExecutionActive,
  type DurableDeliveryOptions,
  type DurableDeliveryReceipt
} from "./durableDeliveryIdempotency.js";

export type AgentSendReceipt = DurableDeliveryReceipt<AgentSendResult>;

export type AgentSendTrace = {
  deliveryId: string;
  createdAt: string;
  updatedAt: string;
  result: AgentSendResult;
};

export type AgentSendTraceQuery = {
  channel?: unknown;
  sentMessageId?: unknown;
  routeId?: unknown;
};

export type AgentSendIdempotencyInfo = {
  deliveryId: string;
  state: "completed" | "missing" | "in_progress" | "uncertain" | "conflict";
  duplicate: boolean;
};

export type IdempotentAgentSendBody = AgentSendResult & {
  idempotency: AgentSendIdempotencyInfo;
  originalDeliveryId?: string;
};

export type IdempotentAgentSendResponse = {
  statusCode: number;
  body: IdempotentAgentSendBody;
};

type ExecuteOptions = {
  rootDir: string;
  requestAuthority?: () => void;
  deliver: () => Promise<AgentSendResult>;
  recover?: DurableDeliveryOptions<AgentSendResult>["recover"];
  waitForCompletionMs?: number;
};

export { RECEIPT_NAMESPACE as AGENT_SEND_RECEIPT_NAMESPACE };
const MESSAGE_PROCESSING_CONTENT_DEDUPE_MS = 2 * 60 * 1_000;

type RecentContentSend = {
  promise: Promise<AgentSendResult>;
  expiresAt: number;
};

const recentMessageProcessingSends = new Map<string, RecentContentSend>();
const quotedReplies = new AgentSendConversationQueue();
type ProcessingReply = { deliveryId: string; attempted: boolean };
const activeProcessingReplies = new Map<string, ProcessingReply>();

function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(item => stableJson(item)).join(",")}]`;
  if (value && typeof value === "object") {
    const record = value as Record<string, unknown>;
    return `{${Object.keys(record)
      .filter(key => record[key] !== undefined)
      .sort()
      .map(key => `${JSON.stringify(key)}:${stableJson(record[key])}`)
      .join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

function normalizedContentPayload(value: unknown): unknown {
  if (!value || typeof value !== "object" || Array.isArray(value)) return value;
  const payload = value as Record<string, unknown>;
  if (payload.type !== "text" || typeof payload.text !== "string") return payload;
  return {
    ...payload,
    text: payload.text.trim().replace(/\s+/g, " ")
  };
}

function messageProcessingContentKey(
  rootDir: string,
  prepared: ReturnType<typeof prepareAgentSendRequest>,
  request: AgentSendRequest
): string | undefined {
  if (prepared.sender.agentType !== "message_processing") return undefined;
  const fingerprint = stableJson({
    routeId: prepared.routeId,
    channel: prepared.channel,
    target: prepared.target,
    payload: normalizedContentPayload(request.payload)
  });
  return `${path.resolve(rootDir)}:${createHash("sha256").update(fingerprint, "utf8").digest("hex")}`;
}

async function coalesceMessageProcessingContent(
  key: string | undefined,
  deliver: () => Promise<AgentSendResult>,
  requestAuthority?: () => void
): Promise<{ duplicate: boolean; result: AgentSendResult }> {
  requestAuthority?.();
  if (!key) {
    const result = await deliver();
    requestAuthority?.();
    return { duplicate: false, result };
  }
  const now = Date.now();
  const existing = recentMessageProcessingSends.get(key);
  if (existing && existing.expiresAt > now) {
    const result = await existing.promise;
    requestAuthority?.();
    return { duplicate: true, result };
  }
  if (existing) recentMessageProcessingSends.delete(key);

  // Observe synchronous failures and revocation in the same promise as delivery.
  const promise = Promise.resolve().then(() => {
    requestAuthority?.();
    return deliver();
  });
  const entry: RecentContentSend = {
    promise,
    expiresAt: now + MESSAGE_PROCESSING_CONTENT_DEDUPE_MS
  };
  recentMessageProcessingSends.set(key, entry);
  const cleanupTimer = setTimeout(() => {
    if (recentMessageProcessingSends.get(key) === entry) recentMessageProcessingSends.delete(key);
  }, MESSAGE_PROCESSING_CONTENT_DEDUPE_MS);
  cleanupTimer.unref?.();
  try {
    const result = await promise;
    requestAuthority?.();
    if (result.status !== "sent" && recentMessageProcessingSends.get(key) === entry) {
      recentMessageProcessingSends.delete(key);
    }
    return { duplicate: false, result };
  } catch (error) {
    // Revocation cannot delete another request's cache or authorize an automatic replay.
    requestAuthority?.();
    if (recentMessageProcessingSends.get(key) === entry) recentMessageProcessingSends.delete(key);
    throw error;
  }
}

export function agentSendReceiptPath(rootDir: string, deliveryId: string): string {
  return durableDeliveryReceiptPath(rootDir, RECEIPT_NAMESPACE, deliveryId);
}

export function readAgentSendReceipt(rootDir: string, deliveryId: string): AgentSendReceipt | null {
  return readDurableDeliveryReceipt<AgentSendResult>(rootDir, RECEIPT_NAMESPACE, deliveryId);
}

function requiredTraceText(value: unknown, field: string): string {
  const text = String(value ?? "").trim();
  if (!text) throw new Error(`Missing ${field}.`);
  if (text.length > 500 || /[\u0000-\u001f\u007f]/.test(text)) throw new Error(`Invalid ${field}.`);
  return text;
}

export async function findAgentSendTraces(rootDir: string, query: AgentSendTraceQuery): Promise<AgentSendTrace[]> {
  const channel = requiredTraceText(query.channel, "channel");
  const sentMessageId = requiredTraceText(query.sentMessageId, "sentMessageId");
  const routeId = query.routeId == null || String(query.routeId).trim() === ""
    ? undefined
    : requiredTraceText(query.routeId, "routeId");
  return indexedAgentSendTraces(rootDir, channel, sentMessageId, routeId);
}

function statusCodeFor(result: AgentSendResult): number {
  if (result.status === "sent" || result.status === "acknowledged") return 202;
  if (result.status === "draft") return 200;
  if (result.status === "failed") return 502;
  return 403;
}

function completedResponse(deliveryId: string, result: AgentSendResult, duplicate: boolean): IdempotentAgentSendResponse {
  return {
    statusCode: statusCodeFor(result),
    body: { ...result, idempotency: { deliveryId, state: "completed", duplicate } }
  };
}

function nonTerminalResponse(
  deliveryId: string,
  state: "missing" | "in_progress" | "uncertain" | "conflict",
  reason: string,
  statusCode: number,
  duplicate = true
): IdempotentAgentSendResponse {
  return {
    statusCode,
    body: {
      ok: false,
      status: "failed",
      reason,
      idempotency: { deliveryId, state, duplicate }
    }
  };
}

export async function executeIdempotentAgentSend(
  request: AgentSendRequest,
  options: ExecuteOptions
): Promise<IdempotentAgentSendResponse> {
  const prepared = prepareAgentSendRequest(request);
  const deliveryId = normalizeDurableDeliveryId(request.deliveryId);
  const variant = scopedAgentSendVariant(request);
  const acknowledgementOnly = variant?.receipt.receiptMode === "ack-only";
  // Acknowledgements are evidence for this operation only, never for a different delivery ID.
  const replyTargetKey = acknowledgementOnly || prepared.allowAdditionalReply ? undefined : quotedGroupKey(prepared);
  const contentKey = acknowledgementOnly ? undefined : messageProcessingContentKey(options.rootDir, prepared, request);
  options.requestAuthority?.();
  // Conversation review is optional. Even when it is disabled, two new IDs for
  // the same quoted source must not both pass the check before either commits.
  if (!replyTargetKey || readAgentSendReceipt(options.rootDir, deliveryId)) return send();
  // Capture the actual concurrent leader before waiting. Each joined receipt
  // becomes newer than the first, but must not displace it for other participants.
  const leader = contentKey ? activeProcessingReplies.get(contentKey) : undefined;
  const owner = contentKey && !leader ? { deliveryId, attempted: false } : undefined;
  if (contentKey && owner) activeProcessingReplies.set(contentKey, owner);
  try {
    return await quotedReplies.run(JSON.stringify([path.resolve(options.rootDir), replyTargetKey]),
      () => send(replyTargetKey, leader, owner));
  } finally {
    if (contentKey && owner) activeProcessingReplies.delete(contentKey);
  }

  async function send(quote?: string, participant?: ProcessingReply, attempt?: ProcessingReply): Promise<IdempotentAgentSendResponse> {
    options.requestAuthority?.();
    let joined: AgentSendResult | undefined;
    // The durable owner decides exact-ID replay, conflicts and uncertain recovery.
    // The recent-quote guard applies only to a new delivery ID, even after restart.
    if (quote) {
      if (participant?.attempted && participant.deliveryId !== deliveryId && !readAgentSendReceipt(options.rootDir, deliveryId)) {
        const source = readAgentSendReceipt(options.rootDir, participant.deliveryId);
        options.requestAuthority?.();
        if (source?.state === "completed" && source.result?.status === "sent" && quotedGroupKey(source.result) === quote) {
          joined = source.result;
        } else {
          // A timeout is not evidence the first delivery failed. A waiting copy
          // must not become a second network attempt when no success was indexed.
          const conflict = nonTerminalResponse(deliveryId, "conflict",
            "A concurrent reply has no confirmed sent receipt. Inspect the original delivery before retrying.", 409);
          conflict.body.originalDeliveryId = participant.deliveryId;
          return conflict;
        }
      } else {
        const originalDeliveryId = await recentQuotedReply(options.rootDir, quote);
        options.requestAuthority?.();
        if (originalDeliveryId && originalDeliveryId !== deliveryId && !readAgentSendReceipt(options.rootDir, deliveryId)) {
          const conflict = nonTerminalResponse(deliveryId, "conflict",
            `The quoted group message already received a recent reply via deliveryId ${originalDeliveryId}. `
              + "Inspect the original receipt. Set params.allowAdditionalReply=true only for intentionally new information.", 409);
          conflict.body.originalDeliveryId = originalDeliveryId;
          return conflict;
        }
      }
    }
    let contentDuplicate = false;
    const payload = agentSendIdempotencyPayload(request);
    const outcome = await executeDurableDelivery<AgentSendResult>({
      rootDir: options.rootDir,
      namespace: RECEIPT_NAMESPACE,
      deliveryId,
      payload,
      ...(variant ? { audit: { sendVariant: variant.receipt, routeId: prepared.routeId, channel: prepared.channel,
        sender: prepared.sender, target: prepared.target } } : prepared.internal.questionOptions ? {
        audit: { mobileQuestion: { sender: prepared.sender, routeId: prepared.routeId,
          target: prepared.target, text: prepared.internal.text, options: prepared.internal.questionOptions } }
      } : {}),
      deliver: async () => {
        if (attempt) attempt.attempted = true;
        const coalesced = joined ? { duplicate: true, result: joined }
          : await coalesceMessageProcessingContent(contentKey, options.deliver, options.requestAuthority);
        contentDuplicate = coalesced.duplicate;
        return {
          ...coalesced.result,
          deliveryId,
          sender: prepared.sender,
          channel: prepared.channel,
          routeId: prepared.routeId,
          target: prepared.target
        };
      },
      recover: variant ? undefined : options.recover,
      waitForCompletionMs: options.waitForCompletionMs,
      onCompletionCommitted: receipt => noteAgentSendCompletion(options.rootDir, receipt),
      requestAuthority: options.requestAuthority
    });
    if (outcome.state === "completed") {
      options.requestAuthority?.();
      return completedResponse(deliveryId, outcome.result, outcome.duplicate || contentDuplicate);
    }
    return nonTerminalResponse(
      deliveryId,
      outcome.state,
      outcome.reason,
      outcome.state === "uncertain" && !outcome.duplicate ? 503 : 409,
      outcome.duplicate
    );
  }
}

export function replayAgentSendReceipt(rootDir: string, request: AgentSendRequest): IdempotentAgentSendResponse | undefined {
  const deliveryId = normalizeDurableDeliveryId(request.deliveryId);
  const receipt = readAgentSendReceipt(rootDir, deliveryId);
  if (!receipt) return undefined;
  if (receipt.requestDigest !== durableDeliveryRequestDigest(agentSendIdempotencyPayload(request))) {
    return nonTerminalResponse(deliveryId, "conflict", "The original delivery ID belongs to a different send request.", 409);
  }
  return agentSendReceiptResponse(rootDir, deliveryId);
}

export function agentSendReceiptResponse(rootDir: string, deliveryId: string): IdempotentAgentSendResponse {
  const normalized = normalizeDurableDeliveryId(deliveryId);
  const receipt = readAgentSendReceipt(rootDir, normalized);
  if (!receipt) return nonTerminalResponse(normalized, "missing", "No idempotency receipt exists for this deliveryId.", 404, false);
  if (receipt.state === "completed") {
    const result = receipt.result ?? {
      ok: false,
      status: "failed",
      reason: "Completed idempotency receipt has no result."
    } satisfies AgentSendResult;
    return completedResponse(normalized, result, true);
  }
  if (receipt.state === "uncertain") {
    return nonTerminalResponse(normalized, "uncertain", receipt.error || "The send result is uncertain; do not resend automatically.", 409);
  }
  if (!receiptExecutionActive(receipt)) {
    return nonTerminalResponse(normalized, "uncertain", "The original send execution is no longer active and has no terminal receipt; verify the original delivery before any retry.", 409);
  }
  return nonTerminalResponse(normalized, "in_progress", "The send is reserved or running; query again before any retry.", 202);
}
