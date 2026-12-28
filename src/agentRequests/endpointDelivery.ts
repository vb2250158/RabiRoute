import { readNativeReceiptId, type NativeOwnerDeliveryEvidence } from "./nativeOwnerDelivery.js";
import { createHash, randomUUID } from "node:crypto";
import { agentSessionUsesOwnerDirectory, withoutAgentManagerInvocation } from "../agentAdapters/managerInvocation.js";
import { endpointExecutionOptionsHash, normalizeEndpointExecutionOptions, type EndpointExecutionOptions } from "./executionOptions.js";
import type { AgentThreadRequest, AgentThreadRequestResult } from "../agentThreads.js";
import { RABI_MESSAGE_UNKNOWN, renderRabiDelivery, normalizeRabiMessageSource, type RabiMessageSource, type RabiMessageAdapterSource } from "../shared/rabiMessage.js";
import { renderAgentReplyParameters } from "./replyParameters.js";
import { renderAgentResponseContent } from "./responseContent.js";
import { agentDeliveryPromptHash, type AgentRequestStore, type AgentRequestParty, type AgentCommunicationPreparation } from "./store.js";
import { normalizeAgentRequestEndpoint, normalizeAgentDeliverySource, agentDeliverySourceForParty, stableAgentEndpointIdentity, agentDeliverySourceIdentity, agentDeliveryCallerSourceIdentity, sourceScopedAgentDeliveryId, sameAgentEndpoint, sameAgentParty, sameAgentPartyAddress, type AgentRequestEndpoint, type AgentDeliverySource } from "./endpoint.js";
export { sourceScopedAgentDeliveryId } from "./endpoint.js";
import { AgentThreadContractError, agentThreadContractFailure, agentWorkspaceMismatch, callerAgentDeliveryId, completeAgentSessionId, normalizeAgentThreadSourceType } from "./requestValidation.js";
import { EndpointDeliveryNotSentError, type EndpointDeliveryNoFrameProof } from "./deliveryFailure.js";
import { WEB_CHAT_ADAPTER, webChatHostCanReadUploads } from '../shared/agentWebChat.js';
import { decodeWebChatAttachments } from '../manager/agentWebChatAttachments.js';

export type PreparedEndpointDelivery = {
  deliveryId: string;
  generation: string;
  source: AgentDeliverySource;
  target: AgentRequestEndpoint;
  prompt: string;
  promptHash: string;
  executionOptionsHash: string;
  executionOptions: EndpointExecutionOptions;
  preparation: AgentCommunicationPreparation;
  state: "prepared" | "dispatching" | "committed" | "cancelled" | "frozen";
  createdAt?: string;
  updatedAt?: string;
  lastAttemptAt?: string;
  nextAttemptAt?: string;
  attemptCount?: number;
  retryCount?: number;
  dispatchAttemptId?: string;
  lastNoFrameProof?: EndpointDeliveryNoFrameProof;
  lastError?: { code?: string; message: string; nativeReceiptId?: string };
  blockedReason?: string;
  recoverMobileChat?: true;
  /** Original caller key (when supplied) and semantic input proof; absent on legacy deliveries. */
  callerDeliveryId?: string;
  requestHash?: string;
  receipt?: EndpointDeliveryReceipt;
};
export type EndpointDeliveryReceipt = {
  deliveryId: string;
  generation: string;
  endpoint: AgentRequestEndpoint;
  promptHash: string;
  executionOptionsHash: string;
  accepted: true;
  action: string;
  transport: string;
  nativeReceiptId?: string;
};

/** Resolvers and authorizer are Manager-owned callbacks; request bodies never supply authority. */
export type EndpointVerificationPhase = "prepare" | "dispatch" | "reconcile" | "finalize";

export type EndpointDeliveryOptions = {
  readMobileSource?: (callerId: string, target: AgentRequestEndpoint, prompt: string, messageId: string) => RabiMessageAdapterSource | undefined;
  store: AgentRequestStore;
  managerInstanceId: string;
  resolveSource: (request: AgentThreadRequest) => Promise<AgentRequestParty> | AgentRequestParty;
  resolveTarget: (request: AgentThreadRequest) => Promise<AgentRequestParty> | AgentRequestParty;
  admitPeerSend?: (request: AgentThreadRequest, source: AgentRequestParty) => Promise<AgentThreadRequestResult | undefined>;
  readPeerIntake?: (deliveryId: string) => import("../../apps/rabi-agent/lib/delivery-store.mjs").StoredDeliveryRecord | undefined;
  peerIntakeNonce?: string;
  resolveExecutionOptions: (request: AgentThreadRequest, target: AgentRequestParty, declaredSourceType?: RabiMessageSource["type"]) => EndpointExecutionOptions;
  storeWebChatAttachments?: (attachments: ReturnType<typeof decodeWebChatAttachments>) => Promise<string>;
  /** Captured from the original HTTP body before Manager defaults; never read as a body authority object. */
  callerExecutionOptions?: Pick<AgentThreadRequest, "cwd" | "model" | "reasoningEffort" | "sandbox" | "deliveryMode" | "dshDeliveryMode" | "codexDeliveryMode" | "workbuddyDeliveryMode" | "minimaxCodeDeliveryMode">;
  /** Original request-lifetime fence; background recovery has no HTTP request. */
  assertRequestCurrent?: () => void;
  authorize: (endpoint: AgentRequestEndpoint, role?: "source" | "target") => void;
  refreshEndpoints?: (identities: Pick<PreparedEndpointDelivery, "source" | "target">, phase?: EndpointVerificationPhase) => Promise<void>;
  dispatch: (delivery: PreparedEndpointDelivery, assertAuthorized: () => void) => Promise<EndpointDeliveryReceipt>;
  onCommitted?: (delivery: PreparedEndpointDelivery) => Promise<void>;
  reconcile: (delivery: PreparedEndpointDelivery, assertAuthorized: () => void) => Promise<EndpointDeliveryReceipt | undefined>;
};

/** Identifies which original endpoint failed a fresh owner proof, so pre-send failures report an exact stage. */
export class EndpointVerificationError extends Error {
  readonly role: "source" | "target";
  constructor(role: "source" | "target", cause: unknown) {
    super(cause instanceof Error ? cause.message : String(cause));
    this.name = "EndpointVerificationError";
    this.role = role;
    if (cause instanceof Error && (cause as { code?: unknown }).code !== undefined) (this as { code?: unknown }).code = (cause as { code?: unknown }).code;
  }
}

function verificationRole(error: unknown): "source" | "target" | undefined {
  return error instanceof EndpointVerificationError ? error.role
    : error && typeof error === "object" && ((error as { role?: unknown }).role === "source" || (error as { role?: unknown }).role === "target")
      ? (error as { role: "source" | "target" }).role : undefined;
}

async function refreshEndpointIdentities(identities: Pick<PreparedEndpointDelivery, "source" | "target">, options: EndpointDeliveryOptions,
  phase: EndpointVerificationPhase): Promise<void> {
  await options.refreshEndpoints?.({ source: Object.freeze({ ...identities.source }), target: Object.freeze({ ...identities.target }) }, phase);
  try { options.authorize(identities.target, "target"); } catch (error) { throw verificationRole(error) ? error : new EndpointVerificationError("target", error); }
}

export function validateEndpointReceipt(delivery: NativeOwnerDeliveryEvidence, receipt: EndpointDeliveryReceipt): void {
  if (!receipt || receipt.accepted !== true || receipt.deliveryId !== delivery.deliveryId
    || receipt.generation !== delivery.generation || receipt.promptHash !== delivery.promptHash
    || receipt.executionOptionsHash !== delivery.executionOptionsHash
    || !sameAgentEndpoint(receipt.endpoint, delivery.target) || !receipt.action || !receipt.transport) {
    throw new Error("Prepared delivery receipt does not match the original endpoint, incarnation, generation and prompt hash.");
  }
}

function guard(delivery: PreparedEndpointDelivery, options: EndpointDeliveryOptions): () => void {
  return () => {
    options.authorize(delivery.target, "target");
    options.store.assertEndpointDeliveryActive(delivery.deliveryId);
  };
}

/** Nothing crossed the execution boundary: the delivery stays prepared and the same deliveryId may safely retry. */
function notSentResult(delivery: PreparedEndpointDelivery, error: unknown): AgentThreadRequestResult {
  const stage = "target_verification";
  const retryable = delivery.executionOptions.workbuddyDeliveryMode !== "steer";
  return { statusCode: 503, data: {
    action: "send", ok: false, status: "failed", threadId: delivery.target.sessionId,
    delivery: { deliveryId: delivery.deliveryId, generation: delivery.generation,
      status: "prepared", targetThreadId: delivery.target.sessionId, retryable },
    communication: { deliveryId: delivery.deliveryId, requestId: delivery.preparation.requestId,
      inReplyToRequestId: delivery.preparation.inReplyToRequestId, responsePolicy: delivery.preparation.responsePolicy },
    error: { stage, code: "DELIVERY_NOT_SENT", commitState: "not_started",
      message: error instanceof Error ? error.message : String(error), retryable }
  } };
}

function result(delivery: Omit<PreparedEndpointDelivery, "prompt">, confirmed: boolean, error?: unknown): AgentThreadRequestResult {
  error ??= !confirmed && delivery.lastError?.code === "AGENT_WORKSPACE_MISMATCH" ? agentWorkspaceMismatch(delivery.target) : undefined;
  const failure = agentThreadContractFailure(error);
  const nativeReceiptId = confirmed ? readNativeReceiptId(delivery.receipt) : readNativeReceiptId(error) ?? readNativeReceiptId(delivery.lastError);
  return { statusCode: confirmed ? 200 : 202, data: {
    action: "send", ok: confirmed, status: confirmed ? "delivered" : "delivery_unconfirmed",
    threadId: delivery.target.sessionId,
    delivery: { deliveryId: delivery.deliveryId, generation: delivery.generation,
      status: confirmed ? "accepted" : "unconfirmed", targetThreadId: delivery.target.sessionId, retryable: false,
      ...(nativeReceiptId ? { nativeReceiptId } : {}) },
    communication: { deliveryId: delivery.deliveryId, requestId: delivery.preparation.requestId,
      inReplyToRequestId: delivery.preparation.inReplyToRequestId, responsePolicy: delivery.preparation.responsePolicy },
    ...(failure ? { errorCode: failure.code, field: failure.field, repair: failure.repair } : {}),
    ...(error ? { error: { stage: "target_delivery", message: error instanceof Error ? error.message : String(error), retryable: false, ...failure } } : {})
  } };
}

function requestInputHash(request: AgentThreadRequest, source: AgentRequestParty, target: AgentRequestParty,
  callerExecutionOptions?: EndpointDeliveryOptions["callerExecutionOptions"],
  sourceFormat: "current" | "previous-metadata" | "previous-aliases" | "previous-address" = "current"): string {
  const messageSource = normalizeRabiMessageSource(request.messageSource);
  const explicit = callerExecutionOptions ?? request;
  const legacyAliases = sourceFormat === "previous-aliases";
  const legacySourceMetadata = sourceFormat === "previous-metadata" || legacyAliases;
  const sourceAddress = agentDeliverySourceForParty(source)!;
  return createHash("sha256").update(JSON.stringify({
    source: legacySourceMetadata && sourceAddress.kind !== "connection" ? (legacyAliases ? normalizeAgentRequestEndpoint : stableAgentEndpointIdentity)(sourceAddress)
      : JSON.parse((sourceFormat === "previous-address" ? agentDeliverySourceIdentity : agentDeliveryCallerSourceIdentity)(sourceAddress)),
    target: (legacyAliases ? normalizeAgentRequestEndpoint : stableAgentEndpointIdentity)(target.endpoint!),
    ...(legacySourceMetadata ? { sourceAgentType: source.agentType } : {}), targetAgentType: target.agentType,
    messageSource: messageSource.type === "plan" ? { type: messageSource.type, planId: messageSource.planId, planName: messageSource.planName } : { type: messageSource.type },
    prompt: request.prompt, contextBlocks: request.contextBlocks ?? [], controlBlocks: request.controlBlocks ?? [],
    ...(request.imagePaths?.length ? { imagePaths: request.imagePaths } : {}),
    ...(request.webChatAttachments?.length ? { webChatAttachments: request.webChatAttachments.map(({ name, contentBase64 }) => ({
      name, sha256: createHash('sha256').update(contentBase64).digest('hex')
    })) } : {}),
    responsePolicy: request.responsePolicy, responseInstruction: request.responseInstruction,
    inReplyToRequestId: request.inReplyToRequestId, result: request.result, nextAction: request.nextAction,
    messageProcessing: request.messageProcessing ? { requirementId: request.messageProcessing.requirementId, outcome: request.messageProcessing.outcome,
      targetAgentType: request.messageProcessing.targetAgentType, planId: request.messageProcessing.planId, planTitle: request.messageProcessing.planTitle } : undefined,
    // Unspecified defaults belong to the original frozen delivery, not the retry's current Route configuration.
    execution: { cwd: explicit.cwd, model: explicit.model, reasoningEffort: explicit.reasoningEffort, sandbox: explicit.sandbox, deliveryMode: explicit.deliveryMode, dshDeliveryMode: explicit.dshDeliveryMode,
      codexDeliveryMode: explicit.codexDeliveryMode, workbuddyDeliveryMode: explicit.workbuddyDeliveryMode,
      minimaxCodeDeliveryMode: explicit.minimaxCodeDeliveryMode,
      dshBaseUrl: request.dshBaseUrl?.trim().replace(/\/+$/, "") || undefined,
      ...(request.grokBotDelivery === undefined ? {} : { grokBotDelivery: request.grokBotDelivery }) }
  })).digest("hex");
}

function matchesRequestHash(original: PreparedEndpointDelivery, request: AgentThreadRequest, options: EndpointDeliveryOptions): boolean {
  const { source, target } = original.preparation;
  return (["current", "previous-metadata", "previous-aliases", "previous-address"] as const).some(format =>
    requestInputHash(request, source, target, options.callerExecutionOptions, format) === original.requestHash);
}

async function resumeCallerDelivery(request: AgentThreadRequest, source: AgentRequestParty, target: AgentRequestParty,
  deliveryId: string | undefined, options: EndpointDeliveryOptions): Promise<AgentThreadRequestResult | undefined> {
  if (!deliveryId) return undefined;
  let original: PreparedEndpointDelivery | undefined;
  try { original = await options.store.readCallerEndpointDelivery(agentDeliverySourceForParty(source)!, request.deliveryId!); }
  catch (error) {
    // Only the durable intake owner can ask the store to reattach a prepared
    // request whose executable envelope has never been committed.
    if (options.peerIntakeNonce && (error as { code?: unknown })?.code === "AGENT_DELIVERY_RESERVATION_EXISTS") return undefined;
    throw error;
  }
  if (!original) return undefined;
  if (original.callerDeliveryId !== request.deliveryId
    || !sameAgentParty(target, original.preparation.target)
    || !matchesRequestHash(original, request, options)) {
    throw new AgentThreadContractError("deliveryId conflicts with the original complete endpoints or request content.", "deliveryId", "validation",
      "Keep the original endpoints and payload on retries; use a new deliveryId only for a new operation.", "AGENT_DELIVERY_ID_CONFLICT");
  }
  return resumeReservedDelivery(original, options);
}

export function resumeReservedDelivery(original: PreparedEndpointDelivery, options: EndpointDeliveryOptions): Promise<AgentThreadRequestResult> {
  guard(original, options)();
  if (original.state === "prepared" && original.executionOptions.workbuddyDeliveryMode === "steer") {
    const failure = notSentResult(original, new Error("原 WorkBuddy 引导已停止派发，请保留原编号。需要引导当前会话时，请显式发送一条新消息。"));
    return Promise.resolve({ statusCode: 409, data: { ...failure.data, errorCode: "WORKBUDDY_STEER_INTENT_EXPIRED" } });
  }
  if (original.state === "prepared") return dispatchPreparedDelivery(original, options);
  if (original.state === "dispatching") return reconcileEndpointDelivery(original.deliveryId, options).then(() => {
    const current = options.store.getEndpointDelivery(original.deliveryId)!;
    return result(current, current.state === "committed");
  });
  return Promise.resolve(result(original, original.state === "committed"));
}

function sourceDescription(value: unknown, limit: number): string | undefined {
  return typeof value === "string" ? value.replace(/[\r\n\u2028\u2029]/g, " ").trim().slice(0, limit) || undefined : undefined;
}

function resolvedSourceMetadata(source: AgentRequestParty) {
  return { agentAdapter: source.agentAdapter!, sessionId: source.threadId,
    sessionName: sourceDescription(source.threadName, 500) || sourceDescription(source.endpoint?.agentId, 500) || "Agent",
    workspace: sourceDescription(source.workspace, 2_000), agentType: normalizeAgentThreadSourceType(source.agentType) };
}

function resolvedMessageSource(request: AgentThreadRequest, source: AgentRequestParty, deliveryId?: string): RabiMessageSource {
  if (source.connection && request.messageSource?.type === 'message_adapter' && request.messageSource.messageAdapter === WEB_CHAT_ADAPTER) {
    const threadId = request.threadId!;
    const conversationId = threadId.length <= 300 ? threadId : `sha256:${createHash('sha256').update(threadId).digest('hex')}`;
    return { type: 'message_adapter' as const, messageAdapter: WEB_CHAT_ADAPTER, conversationType: 'agent_session',
      conversationId, messageId: request.deliveryId!, senderName: 'WebChat 用户' };
  }
  if (source.connection && deliveryId && source.agentAdapter && source.threadId) return {
    ...resolvedSourceMetadata(source), type: "agent",
    sessionName: sourceDescription(source.threadName, 500) ?? RABI_MESSAGE_UNKNOWN
  };
  if (source.connection) return { type: "system" as const, eventType: "agent_connection", eventName: "Connected sender",
    eventId: deliveryId ?? source.connection.id.slice(0, 300), actorType: source.connection.transport,
    actorId: source.connection.id.slice(0, 300), actorName: sourceDescription(source.threadName, 500) };
  const identity = resolvedSourceMetadata(source), declared = request.messageSource;
  if (declared?.type === "plan") {
    const planId = sourceDescription(declared.planId, 500);
    if (planId) return { type: "plan" as const, planId, planName: sourceDescription(declared.planName, 500) || planId, sourceAgent: identity };
  }
  return { ...identity, type: declared?.type === "agent_hook" ? "agent_hook" as const : "agent" as const };
}

function renderEndpointPrompt(request: AgentThreadRequest, source: AgentRequestParty, preparation: AgentCommunicationPreparation,
  executionOptions: EndpointExecutionOptions, verifiedMessageSource?: RabiMessageAdapterSource,
  presentation: { sentAt?: string; previousDeliveryAt?: string; replyParameters?: string; legacySystemSource?: "legacy" } = {}): string {
  const { sentAt, previousDeliveryAt, replyParameters = renderAgentReplyParameters(preparation), legacySystemSource } = presentation;
  const content = preparation.inReplyToRequestId ? renderAgentResponseContent(request.prompt || "", preparation.result || "", preparation.nextAction || "") : request.prompt;
  if (typeof content !== "string" || !content.trim() || content.length > 200_000) throw new Error("Endpoint delivery requires a non-empty bounded prompt.");
  const messageSource = verifiedMessageSource ?? resolvedMessageSource(request, source, legacySystemSource ? undefined : preparation.deliveryId);
  return preparation.target.endpoint!.kind === "service" && preparation.target.endpoint!.provider === "grokBot" && executionOptions.grokBotDelivery
    ? content
    : renderRabiDelivery({ messageSource, messageContent: content, sentAt, previousDeliveryAt,
      contextBlocks: request.contextBlocks, controlBlocks: [...(request.controlBlocks ?? []), replyParameters] }, legacySystemSource);
}

/** Old snapshots can prove the original payload without inventing a missing semantic input hash. */
function matchesLegacyReply(request: AgentThreadRequest, delivery: PreparedEndpointDelivery, options: EndpointDeliveryOptions): boolean {
  const preparation = delivery.preparation;
  if ((options.callerExecutionOptions ?? request).deliveryMode !== undefined) return false;
  if (request.responsePolicy !== preparation.responsePolicy || (request.responseInstruction?.trim() || undefined) !== preparation.responseInstruction
    || request.messageProcessing?.requirementId !== preparation.messageProcessingRequirementId || request.messageProcessing?.planId !== preparation.planId) return false;
  const explicit = options.callerExecutionOptions ?? request;
  const execution = { ...delivery.executionOptions };
  for (const key of ["cwd", "model", "reasoningEffort", "sandbox", "dshDeliveryMode", "codexDeliveryMode", "workbuddyDeliveryMode", "minimaxCodeDeliveryMode", "grokBotDelivery"] as const) {
    const value = key === "grokBotDelivery" ? request.grokBotDelivery : explicit[key];
    if (value !== undefined) Object.assign(execution, { [key]: value });
  }
  if (endpointExecutionOptionsHash(execution) !== delivery.executionOptionsHash) return false;
  const frozen = delivery.prompt.replace(/\r\n/g, "\n");
  const sentAt = /^(?:- )?(?:投递时间|消息包发送时间)：(.+)$/m.exec(frozen)?.[1];
  const footerAt = frozen.lastIndexOf("[回传参数]\n");
  const direct = delivery.target.kind === "service" && delivery.target.provider === "grokBot" && !!execution.grokBotDelivery;
  if (!direct && (!sentAt || footerAt < 0)) return false;
  // Preserve the original machine-generated footer and timestamp, including historical template versions.
  let prompt = renderEndpointPrompt(request, preparation.source, { ...preparation, result: request.result, nextAction: request.nextAction },
    delivery.executionOptions, undefined, { sentAt, replyParameters: footerAt < 0 ? "" : frozen.slice(footerAt), legacySystemSource: "legacy" });
  // Old frozen snapshots must still be compared byte-for-byte using their original envelope.
  if (frozen.startsWith("[消息源]\n") && prompt.startsWith("## 消息源\n")) {
    const boundary = prompt.indexOf("\n\n## 消息内容\n");
    if (boundary >= 0) {
      const header = prompt.slice(0, boundary).split("\n").slice(1).map(line => line.replace(/^- /, ""));
      prompt = ["[消息源]", ...header].join("\n") + "\n\n[消息内容]\n" + prompt.slice(boundary + "\n\n## 消息内容\n".length);
    }
  }
  return agentDeliveryPromptHash(prompt) === delivery.promptHash;
}

async function resumeFormalReply(request: AgentThreadRequest, target: AgentRequestParty, options: EndpointDeliveryOptions): Promise<AgentThreadRequestResult | undefined> {
  if (!request.inReplyToRequestId) return undefined;
  const original = options.store.get(request.inReplyToRequestId);
  const deliveryId = original?.pendingResponseDeliveryId ?? original?.response?.deliveryId;
  if (!deliveryId) return undefined;
  const delivery = await options.store.readEndpointDelivery(deliveryId);
  if (!delivery || !sameAgentParty(target, delivery.preparation.target)) {
    throw new Error("Reserved reply lacks exact authenticated endpoint evidence; reconcile the original delivery.");
  }
  if (delivery.requestHash ? !matchesRequestHash(delivery, request, options) : !matchesLegacyReply(request, delivery, options)) {
    throw new AgentThreadContractError("Reply conflicts with its original frozen payload or its legacy evidence cannot establish an exact match.",
      "inReplyToRequestId", "validation", "Keep the original payload and endpoints. Reconcile the original delivery if its legacy evidence is incomplete; do not replace its reservation.",
      "AGENT_DELIVERY_ID_CONFLICT");
  }
  return resumeReservedDelivery(delivery, options);
}

const inflightPreparations = new WeakMap<AgentRequestStore, Map<string, { requestHash: string; result: Promise<AgentThreadRequestResult> }>>();

function prepareSingleDelivery(store: AgentRequestStore, key: string | undefined, requestHash: string,
  prepare: () => Promise<AgentThreadRequestResult>): Promise<AgentThreadRequestResult> {
  if (!key) return prepare();
  let entries = inflightPreparations.get(store);
  if (!entries) inflightPreparations.set(store, entries = new Map());
  const existing = entries.get(key);
  if (existing) {
    if (existing.requestHash !== requestHash) throw new AgentThreadContractError("Concurrent delivery conflicts with the original endpoints or payload.",
      "deliveryId", "validation", "Keep the original endpoints and payload when reconciling the existing delivery.", "AGENT_DELIVERY_ID_CONFLICT");
    return existing.result;
  }
  // Reserve the whole prepare/bind/dispatch workflow before its first async store
  // transaction. Individual durable commands do not form one implicit transaction.
  const pending = Promise.resolve().then(prepare).finally(() => entries!.delete(key));
  entries.set(key, { requestHash, result: pending });
  return pending;
}

export async function executeEndpointAgentDelivery(request: AgentThreadRequest, options: EndpointDeliveryOptions): Promise<AgentThreadRequestResult> {
  await options.store.ready();
  if (request.action === "reconcile_delivery") {
    const deliveryId = callerAgentDeliveryId(request.deliveryId);
    if (!deliveryId) throw new Error("Reconciliation requires the original delivery ID.");
    const delivery = await options.store.readEndpointDelivery(deliveryId);
    if (!delivery) throw new Error("Original endpoint delivery evidence is unavailable; automatic replay is forbidden.");
    options.assertRequestCurrent?.();
    await reconcileEndpointDelivery(delivery.deliveryId, options, { receiptOnly: true });
    const current = options.store.getEndpointDelivery(delivery.deliveryId)!;
    return result(current, current.state === "committed");
  }
  if (request.action !== "send") throw new Error("Endpoint delivery only supports send and reconcile_delivery.");
  const declaredSourceType = request.messageSource?.type;
  const originalConnectionRequest = request.inReplyToRequestId ? options.store.get(request.inReplyToRequestId) : undefined;
  if (originalConnectionRequest?.source.connection) {
    if (request.deliveryMode !== undefined) throw new AgentThreadContractError("只记录回复时没有投递会话。", "deliveryMode", "validation", "发送回复到已有 Agent 会话时才指定发送方式。");
    if (request.workbuddyDeliveryMode !== undefined) {
      throw new AgentThreadContractError("只记录回传结果时无法向 WorkBuddy 引导。", "workbuddyDeliveryMode", "validation",
        "向具体 WorkBuddy 会话发起一条新的引导投递。");
    }
    if (request.responsePolicy !== undefined && request.responsePolicy !== "none" && request.responsePolicy !== "required") throw new AgentThreadContractError("Record-only responsePolicy must be none.",
      "responsePolicy", "validation", "Use none when recording the original request result.");
    if (request.responsePolicy === "required") throw new AgentThreadContractError("A record-only response needs an actual target for a new required follow-up.",
      "responsePolicy", "validation", "Record this response with none; address a new required send to its actual task target.");
    if (originalConnectionRequest.status === "pending_delivery") await reconcileEndpointDelivery(originalConnectionRequest.deliveryId, options, { receiptOnly: true });
    const source = await options.resolveSource({ ...request, sourceAgentType: normalizeAgentThreadSourceType(request.sourceAgentType) });
    const address = agentDeliverySourceForParty(source);
    if (!address) throw new Error("The connected response source is unavailable.");
    const callerId = callerAgentDeliveryId(request.deliveryId) ?? `response:${originalConnectionRequest.id}`;
    const responseId = sourceScopedAgentDeliveryId(address, callerId);
    options.assertRequestCurrent?.();
    const recorded = await options.store.recordConnectionResponse(originalConnectionRequest.id, source, responseId, request.result || "", request.nextAction || "",
      options.assertRequestCurrent);
    try { options.assertRequestCurrent?.(); }
    catch (error) {
      if (error && typeof error === "object") Object.assign(error, { uncertain: true });
      throw error;
    }
    return { statusCode: 200, data: { action: "send", ok: true, status: "response_recorded",
      communication: { deliveryId: recorded.response!.deliveryId, inReplyToRequestId: recorded.id, responsePolicy: "none" }, response: recorded.response } };
  }
  request = { ...request, threadId: completeAgentSessionId(request.threadId, "threadId"),
    sourceAgentType: normalizeAgentThreadSourceType(request.sourceAgentType), responsePolicy: request.responsePolicy === undefined ? "none" : request.responsePolicy };
  const callerDeliveryId = callerAgentDeliveryId(request.deliveryId);
  if (request.workbuddyDeliveryMode === "steer" && !callerDeliveryId) {
    throw new AgentThreadContractError("WorkBuddy 引导需要稳定的 deliveryId。", "deliveryId", "validation",
      "每条新引导使用独立的 deliveryId。出现未确认结果时，用原编号查询投递回执。");
  }
  const webChat = request.messageSource?.type === 'message_adapter' && request.messageSource.messageAdapter === WEB_CHAT_ADAPTER;
  if (webChat && (!callerDeliveryId || request.responsePolicy !== 'none' || request.inReplyToRequestId)) throw new Error('WebChat requires its original message ID and a standalone send.');
  if (!webChat && request.webChatAttachments !== undefined) throw new Error('WebChat attachments require a WebChat message.');
  const webChatAttachments = request.webChatAttachments === undefined ? undefined : decodeWebChatAttachments(request.webChatAttachments);
  if (request.imagePaths !== undefined && !Array.isArray(request.imagePaths)) throw new Error("imagePaths must be an array.");
  const source = await options.resolveSource(request);
  const admitted = await options.admitPeerSend?.(request, source);
  if (admitted) return admitted;
  const resolvedTarget = await options.resolveTarget(request);
  const originalRequest = request.inReplyToRequestId ? options.store.get(request.inReplyToRequestId) : undefined;
  // The original request owns the reply's target role. Fresh resolvers still own its complete endpoint identity.
  const target = originalRequest ? { ...resolvedTarget, agentType: originalRequest.source.agentType } : resolvedTarget;
  if (target.threadId !== request.threadId || (request.agentAdapter && target.agentAdapter !== request.agentAdapter)) {
    throw new AgentThreadContractError("Resolved target does not match the complete requested owner.", "threadId", "validation",
      "Select the exact target adapter and session; a resolver cannot substitute another owner.");
  }
  const sourceAddress = agentDeliverySourceForParty(source);
  if (!sourceAddress || !target.endpoint || target.endpoint.managerInstanceId !== options.managerInstanceId) {
    throw new Error("The current delivery record requires a source address and an exact target endpoint.");
  }
  if (webChat && sourceAddress.kind !== 'connection') throw new Error('WebChat requires a browser connection.');
  if (webChatAttachments?.length && (target.endpoint.kind !== 'local' || request.instanceBinding || !options.storeWebChatAttachments
    || !agentSessionUsesOwnerDirectory(target.endpoint.provider) || !webChatHostCanReadUploads(request.dshBaseUrl))) {
    throw new Error('附件仅支持当前 Manager 上的本机 Agent。');
  }
  const sourceEndpoint = normalizeAgentDeliverySource(sourceAddress), targetEndpoint = target.endpoint;
  const recoverMobileChat = sourceEndpoint.kind === "connection" && sourceEndpoint.transport === "local"
    && targetEndpoint.kind === "local" && /^automation-[a-f0-9]{64}$/.test(callerDeliveryId ?? "")
    && request.messageSource?.type === "message_adapter" && request.messageSource.messageAdapter === "rabilink"
    && /^rabilink-relay-chat-[a-f0-9]{64}$/.test(request.messageSource.messageId ?? "");
  const originalMobileSource = recoverMobileChat && request.messageSource?.type === "message_adapter"
    ? options.readMobileSource?.(callerDeliveryId!, targetEndpoint, request.prompt ?? "", request.messageSource.messageId) : undefined;
  if (request.imagePaths?.length && (sourceEndpoint.kind !== "connection" || sourceEndpoint.transport !== "local"
    || targetEndpoint.kind !== "local" || request.agentTargetId !== `local:${targetEndpoint.provider}`)) {
    throw new Error("Local image attachments require an explicit local target and the local desktop caller; remote requests cannot read PC files.");
  }
  // Source metadata is attached from the resolver snapshot, never compared as a second admission gate.
  request = { ...request, sourceThreadId: source.threadId, sourceAgentType: source.agentType,
    messageSource: resolvedMessageSource(request, source) };
  await refreshEndpointIdentities({ source: sourceEndpoint, target: target.endpoint }, options, "prepare");
  const stableDeliveryId = callerDeliveryId === undefined ? undefined : sourceScopedAgentDeliveryId(sourceEndpoint, callerDeliveryId);
  const requestHash = requestInputHash(request, source, target, options.callerExecutionOptions);
  return prepareSingleDelivery(options.store, stableDeliveryId ? `delivery:${agentDeliveryCallerSourceIdentity(sourceEndpoint)}:${callerDeliveryId}`
    : request.inReplyToRequestId ? `reply:${request.inReplyToRequestId}` : undefined, requestHash, async () => {
    const resumed = await resumeCallerDelivery(request, source, target, stableDeliveryId, options);
    if (resumed) return resumed;
    if (request.inReplyToRequestId) {
      const original = options.store.get(request.inReplyToRequestId);
      if (original?.status === "pending_delivery" && original.source.endpoint && original.target.endpoint) {
        if (!sameAgentPartyAddress(target, original.source)) {
          throw new Error("Formal reply must use the original request target address.");
        }
        await reconcileEndpointDelivery(original.deliveryId, options);
      }
      const reply = await resumeFormalReply(request, target, options);
      if (reply) return reply;
    }
    const executionOptions = normalizeEndpointExecutionOptions(options.resolveExecutionOptions(request, target, declaredSourceType));
    if (executionOptions.workbuddyDeliveryMode === "steer" && !callerDeliveryId) {
      throw new AgentThreadContractError("WorkBuddy 引导需要稳定的 deliveryId。", "deliveryId", "validation", "为本次投递提供唯一且稳定的 deliveryId。");
    }
    if (webChatAttachments?.length && !webChatHostCanReadUploads(executionOptions.dshBaseUrl)) {
      throw new Error('附件仅支持当前 Manager 上的本机 Agent。');
    }
    const executionOptionsHash = endpointExecutionOptionsHash(executionOptions);
    // An awaited formal-reply reconciliation may have allowed another identical caller to reserve this key.
    const reserved = await resumeCallerDelivery(request, source, target, stableDeliveryId, options);
    if (reserved) return reserved;
    options.assertRequestCurrent?.();
    const preparation = await options.store.prepare({ source, target, responsePolicy: request.responsePolicy!,
      ...(stableDeliveryId ? { deliveryId: stableDeliveryId } : {}),
      responseInstruction: request.responseInstruction, inReplyToRequestId: request.inReplyToRequestId,
      result: request.result, nextAction: request.nextAction,
      messageProcessingRequirementId: request.messageProcessing?.requirementId, planId: request.messageProcessing?.planId,
      peerIntakeNonce: options.peerIntakeNonce }, { releaseUnboundOnTimeout: true });
    let delivery: PreparedEndpointDelivery | undefined;
    let phase: "preparing" | "binding" | "bound" = "preparing";
    try {
      const attachmentBlock = webChatAttachments?.length ? await options.storeWebChatAttachments!(webChatAttachments) : undefined;
      const message = attachmentBlock ? { ...request, contextBlocks: [...(request.contextBlocks ?? []), attachmentBlock] } : request;
      const prompt = renderEndpointPrompt(message, source, preparation, executionOptions, originalMobileSource, {
        previousDeliveryAt: options.store.previousEndpointDeliveryAt(sourceEndpoint, targetEndpoint)
      });
      delivery = { deliveryId: preparation.deliveryId, generation: randomUUID(), source: sourceEndpoint,
        target: targetEndpoint, prompt, promptHash: agentDeliveryPromptHash(prompt), executionOptions, executionOptionsHash, preparation, state: "prepared",
        ...(recoverMobileChat && { recoverMobileChat: true as const }),
        ...(executionOptions.workbuddyDeliveryMode === "steer" ? { blockedReason: "WorkBuddy guidance requires a fresh explicit request." } : {}),
        requestHash, ...(callerDeliveryId === undefined ? {} : { callerDeliveryId }) };
      options.assertRequestCurrent?.();
      phase = "binding";
      await options.store.bindEndpointDelivery(delivery);
      phase = "bound";
      guard(delivery, options)();
    } catch (error) {
      // A bind timeout is ambiguous. Its late reply can release only an orphaned
      // reservation. A refusal after a successful bind owns that exact generation.
      const defer = () => !options.peerIntakeNonce && options.store.deferEndpointAbort(
        preparation, phase === "bound" ? delivery?.generation : undefined);
      if (defer() || (phase === "binding" && (error as { commitState?: string })?.commitState === "unknown")) throw error;
      try { await options.store.abort(preparation); }
      catch (cleanup) {
        // The abort itself can have been waiting behind another slow operation.
        if ((cleanup as { commitState?: string })?.commitState !== "not_started" || !defer()) throw cleanup;
      }
      throw error;
    }
    return dispatchPreparedDelivery(delivery, options);
  });
}

// Pre-send verification is async; concurrent retries of one prepared delivery must share a single dispatch.
const inflightDispatches = new WeakMap<object, Map<string, Promise<AgentThreadRequestResult>>>();

/** An unresolved historical receipt does not imply a running transport. */
export function hasActiveEndpointDelivery(store: AgentRequestStore): boolean {
  return !!inflightPreparations.get(store)?.size || !!inflightDispatches.get(store)?.size;
}

function dispatchPreparedDelivery(delivery: PreparedEndpointDelivery, options: EndpointDeliveryOptions): Promise<AgentThreadRequestResult> {
  let byStore = inflightDispatches.get(options.store);
  if (!byStore) inflightDispatches.set(options.store, byStore = new Map());
  const existing = byStore.get(delivery.deliveryId);
  if (existing) return existing;
  const pending = verifyThenDispatch(delivery, options).finally(() => byStore!.delete(delivery.deliveryId));
  byStore.set(delivery.deliveryId, pending);
  return pending;
}

async function verifyThenDispatch(delivery: PreparedEndpointDelivery, options: EndpointDeliveryOptions): Promise<AgentThreadRequestResult> {
  const assertAuthorized = guard(delivery, options);
  // A later WorkBuddy turn is a different target for an explicit guidance request.
  const blockAutomaticRetry = delivery.executionOptions.workbuddyDeliveryMode === "steer";
  // Verify fresh owner proofs before anything is persisted as dispatching. A failure here sent nothing,
  // so the delivery stays prepared and a retry with the same deliveryId really sends.
  try {
    await refreshEndpointIdentities(delivery, options, "dispatch");
    assertAuthorized();
  } catch (error) {
    await options.store.noteEndpointDeliveryFailure(delivery.deliveryId, error, { blocked: blockAutomaticRetry });
    return notSentResult(delivery, error);
  }
  // Persist before crossing the execution boundary. A crash here stays unknown, never resend.
  delivery.dispatchAttemptId = await options.store.markEndpointDispatching(delivery.deliveryId);
  delivery.state = "dispatching";
  try {
    try { assertAuthorized(); }
    catch (error) { throw new EndpointDeliveryNotSentError(error); }
    const receipt = await options.dispatch(delivery, assertAuthorized);
    await refreshEndpointIdentities(delivery, options, "finalize");
    assertAuthorized();
    validateEndpointReceipt(delivery, receipt);
    await options.store.commitEndpointReceipt(delivery.deliveryId, receipt);
    const outcome = result({ ...delivery, receipt }, true);
    try { await options.onCommitted?.(delivery); }
    catch { outcome.data.chatHistoryWarning = "Committed endpoint receipt could not be projected to role chat history."; }
    return outcome;
  } catch (error) {
    if (error instanceof EndpointDeliveryNotSentError) {
      try {
        await options.store.markEndpointNotSent(delivery.deliveryId, error.proof);
        await options.store.noteEndpointDeliveryFailure(delivery.deliveryId, error, { blocked: blockAutomaticRetry });
        delivery.state = "prepared";
        return notSentResult(delivery, error);
      } catch (trackingError) {
        return result(delivery, false, new AggregateError([error, trackingError],
          "Original delivery remains unconfirmed because its no-frame evidence could not be fully recorded. Preserve its existing ID; do not replay."));
      }
    }
    try { await options.store.noteEndpointDeliveryFailure(delivery.deliveryId, error); }
    catch (trackingError) {
      return result(delivery, false, new AggregateError([error, trackingError],
        "Original delivery remains unconfirmed after its execution boundary; secondary tracking failure does not prove that nothing was sent."));
    }
    return result(delivery, false, error);
  }
}

export async function reconcileEndpointDelivery(deliveryId: string, options: EndpointDeliveryOptions, policy: { receiptOnly?: boolean } = {}): Promise<boolean> {
  await options.store.ready();
  const delivery = await options.store.readEndpointDelivery(deliveryId);
  if (!delivery) throw new Error("Original endpoint delivery is unavailable.");
  try {
    const assertAuthorized = guard(delivery, options);
    if (delivery.state !== "dispatching") {
      // A committed receipt already contains the exact owner, generation and hashes.
      assertAuthorized();
      return delivery.state === "committed";
    }
    await refreshEndpointIdentities(delivery, options, "reconcile");
    assertAuthorized();
    const receipt = await options.reconcile(delivery, assertAuthorized);
    if (!receipt) { assertAuthorized(); return false; }
    await refreshEndpointIdentities(delivery, options, "finalize");
    assertAuthorized();
    validateEndpointReceipt(delivery, receipt);
    await options.store.commitEndpointReceipt(deliveryId, receipt);
    // History is secondary to receipt truth. Keep the committed delivery visible through its owner.
    await options.onCommitted?.(delivery).catch(() => undefined);
    return true;
  } catch (error) {
    try {
      if (!policy.receiptOnly && error instanceof EndpointDeliveryNotSentError && options.store.getEndpointDelivery(deliveryId)?.state === "dispatching") {
        await options.store.markEndpointNotSent(deliveryId, error.proof);
      }
      await options.store.noteEndpointDeliveryFailure(deliveryId, error);
    } catch (trackingError) {
      throw Object.assign(new AggregateError([error, trackingError],
        `Original delivery reconciliation remains unconfirmed: ${trackingError instanceof Error ? trackingError.message : String(trackingError)}`), {
        code: "AGENT_REQUEST_COMMIT_UNKNOWN", statusCode: 503, commitState: "unknown", retryable: false
      });
    }
    throw error;
  }
}

/** Events reconcile unknown attempts; a bounded timer retries only prepared host reservations. */
export class EndpointDeliveryRecovery {
  private readonly active = new Map<string, Promise<boolean>>();
  private readonly pendingEvents = new Set<string>();
  private executing = 0;
  private readonly waiters: Array<() => void> = [];
  private timer?: { handle: NodeJS.Timeout; at: number };
  private unsubscribe?: () => void;
  private started = false;
  private starting?: Promise<void>;
  private releaseReadinessWait?: () => void;
  private stopped = false;
  private readonly minimumDelayMs: number;
  private readonly maximumBatchSize: number;
  private awaitingReply?: Promise<void>;
  constructor(private readonly options: EndpointDeliveryOptions, private readonly policy: {
    minimumDelayMs?: number; maximumBatchSize?: number; mobileChatOnly?: boolean
  } = {}) {
    this.minimumDelayMs = Math.max(10, policy.minimumDelayMs ?? 1_000);
    this.maximumBatchSize = Math.max(1, Math.min(16, policy.maximumBatchSize ?? 16));
  }
  start(): Promise<void> {
    if (this.stopped) return Promise.resolve();
    return this.starting ??= (async () => {
      const stopped = new Promise<void>(resolve => { this.releaseReadinessWait = resolve; });
      try {
        const pending = this.options.store.pendingAcknowledgement;
        if (pending) await Promise.race([pending, stopped]);
        if (!this.stopped) await Promise.race([this.options.store.ready(), stopped]);
      } finally { this.releaseReadinessWait = undefined; }
      if (this.started || this.stopped) return;
      this.started = true;
      this.unsubscribe = this.options.store.onEndpointDeliveryChange(() => this.schedule());
      this.schedule();
    })();
  }
  async stop(): Promise<void> {
    this.stopped = true;
    this.releaseReadinessWait?.();
    this.releaseReadinessWait = undefined;
    this.unsubscribe?.();
    this.unsubscribe = undefined;
    this.clearTimer();
    await this.starting?.catch(() => {});
    await Promise.allSettled([...this.active.values()]);
  }
  private retryablePrepared() {
    if (!this.options.store.getEndpointDeliveryEvidenceStatus().available) return [];
    return this.options.store.listEndpointDeliveryMetadata().filter(delivery => delivery.state === "prepared"
      && (delivery.target.kind === "local" || delivery.target.kind === "instance") && !delivery.blockedReason
      && (!this.policy.mobileChatOnly || delivery.recoverMobileChat === true) && !this.active.has(delivery.deliveryId));
  }
  private clearTimer(): void {
    clearTimeout(this.timer?.handle);
    this.timer = undefined;
  }
  private schedule(): void {
    if (!this.started || this.stopped || this.awaitingReply) return;
    if (this.active.size >= this.maximumBatchSize) return this.clearTimer();
    const pending = this.options.store.pendingAcknowledgement;
    if (pending) {
      this.clearTimer();
      this.awaitingReply = pending;
      void pending.then(() => { this.awaitingReply = undefined; this.schedule(); });
      return;
    }
    const records = this.retryablePrepared();
    if (!records.length) return this.clearTimer();
    const now = Date.now();
    const dueAt = records.reduce((earliest, record) => {
      const due = Date.parse(record.nextAttemptAt ?? "");
      return Math.min(earliest, Number.isFinite(due) ? due : now);
    }, Infinity);
    const delay = Math.max(this.minimumDelayMs, Math.min(2_147_483_647, dueAt - now));
    // Unrelated ledger updates must not keep pushing a due retry into the future.
    // Reschedule an obsolete wake if all remaining deadlines are later. Otherwise
    // it could wake empty and add the minimum delay to the next eligible retry.
    if (this.timer && this.timer.at <= now + delay && (dueAt <= now || this.timer.at >= dueAt)) return;
    this.clearTimer();
    const handle = setTimeout(() => {
      this.timer = undefined;
      const due = this.retryablePrepared().filter(record => !record.nextAttemptAt || Date.parse(record.nextAttemptAt) <= Date.now())
        .sort((left, right) => (left.nextAttemptAt ?? "").localeCompare(right.nextAttemptAt ?? ""))
        .slice(0, Math.max(0, this.maximumBatchSize - this.active.size));
      void Promise.allSettled(due.map(record => this.recover(record.deliveryId))).finally(() => this.schedule());
    }, delay);
    this.timer = { handle, at: now + delay };
    handle.unref?.();
  }
  recover(deliveryId: string): Promise<boolean> {
    if (this.stopped) return Promise.resolve(false);
    const existing = this.active.get(deliveryId);
    if (existing) return existing;
    // Publish the single flight before entering it, including synchronous stop/read failures.
    // Store notifications and readiness events can run inside an HTTP request.
    // The persisted delivery is the authority for this independent flight.
    const recovery = withoutAgentManagerInvocation(() => Promise.resolve().then(async () => {
      if (this.executing >= this.maximumBatchSize) await new Promise<void>(resolve => this.waiters.push(resolve));
      else this.executing++;
      try {
        let recovered = false, failed = false, failure: unknown, passes = 0;
        do {
          this.pendingEvents.delete(deliveryId);
          if (this.stopped) return false;
          try {
            const delivery = await this.options.store.readEndpointDelivery(deliveryId);
            if (this.stopped) return false;
            if (delivery?.state === "prepared" && delivery.blockedReason) return false;
            recovered = delivery?.state === "prepared"
              ? await dispatchPreparedDelivery(delivery, this.options).then(value => value.statusCode === 200)
              : await reconcileEndpointDelivery(deliveryId, this.options, { receiptOnly: true });
            failed = false;
          } catch (error) { failed = true; failure = error; }
          // Only external recovery events request another pass. Store failure updates
          // merely schedule prepared work and cannot create an unknown-receipt loop.
        } while (++passes < 2 && !this.stopped && this.pendingEvents.has(deliveryId));
        if (failed) throw failure;
        return recovered;
      } finally {
        // Retire synchronously with the last pass, so an event cannot attach to a
        // completed flight after its pending-event check but before cleanup.
        const pendingEvent = this.pendingEvents.delete(deliveryId);
        this.active.delete(deliveryId);
        const next = this.waiters.shift();
        if (next) next(); else this.executing--;
        this.schedule();
        // A hot target gets one coalesced pass per flight, then releases its slot.
        // Remaining real events requeue once so other targets can make progress.
        if (pendingEvent && !this.stopped) queueMicrotask(() => {
          if (!this.stopped && !this.active.has(deliveryId)) void this.recover(deliveryId).catch(() => {});
        });
      }
    }));
    this.active.set(deliveryId, recovery);
    return recovery;
  }
  async onEvent(endpoint?: AgentRequestEndpoint): Promise<void> {
    if (this.stopped) return;
    const pending = this.options.store.pendingAcknowledgement;
    if (pending) await pending;
    if (this.stopped) return;
    await this.options.store.ready();
    if (this.stopped) return;
    const candidates = this.options.store.listEndpointDeliveryMetadata()
      .filter(delivery => (delivery.state === "dispatching" || delivery.state === "prepared" && !delivery.blockedReason
        && (endpoint || !delivery.nextAttemptAt || Date.parse(delivery.nextAttemptAt) <= Date.now())) && (!endpoint || sameAgentEndpoint(endpoint, delivery.target)))
      .map(delivery => delivery.deliveryId);
    for (let offset = 0; offset < candidates.length && !this.stopped; offset += this.maximumBatchSize) {
      await Promise.allSettled(candidates.slice(offset, offset + this.maximumBatchSize).map(deliveryId => {
        if (this.active.has(deliveryId)) this.pendingEvents.add(deliveryId);
        return this.recover(deliveryId);
      }));
    }
  }
}
