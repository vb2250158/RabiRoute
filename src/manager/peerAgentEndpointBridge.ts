import { createHash } from "node:crypto";
import type { IncomingMessage } from "node:http";
import type { AgentThreadRequest, AgentThreadRequestOptions, AgentThreadRequestResult, AgentThreadSummary } from "../agentThreads.js";
import type { AgentInstance, AgentInstanceBinding } from "../shared/agentInstance.js";
import type { AgentAdapterType } from "../agentAdapters/types.js";
import { agentIdentityForMessageSource } from "../shared/rabiMessage.js";
import type { AgentRequestStore, AgentRequestParty } from "../agentRequests/store.js";
import { sameAgentEndpoint, type AgentRequestEndpoint } from "../agentRequests/endpoint.js";
import { executePreparedEndpointDelivery } from "../agentRequests/endpointExecution.js";
import { EndpointTransportReceipts } from "../agentRequests/endpointTransportReceipts.js";
import { executeEndpointOnOwner, recoverEndpointOwnerReceipt } from "../agentRequests/ownerExecution.js";
import type { PreparedEndpointDelivery, EndpointDeliveryReceipt } from "../agentRequests/endpointDelivery.js";
import type { RabiLinkAgentPrincipal } from "./rabiLinkAgentDevices.js";
import { EndpointDeliveryNotSentError, validateEndpointDeliveryNoFrameProof } from "../agentRequests/deliveryFailure.js";
import { PeerAgentTargetVerificationError } from "../agentRequests/requestValidation.js";
import { getTimeoutMs } from "../shared/timeoutSettings.js";
import { TunnelDenied } from "../peerTunnel/security.js";
import { PeerRequestNotDispatchedError } from "../peerTunnel/runtime.js";

import type { PeerOriginalChatCompletion } from "../automation/originalChat.js";

export const peerOriginalChatCompletionPath = "/api/agent/prepared-deliveries/original-chat";
export type PeerAgentRequest = (deviceId: string, method: "GET" | "POST", pathname: string, body?: unknown, signal?: AbortSignal) => Promise<unknown>;
export type PeerCallerSource = Pick<AgentThreadRequest, "sourceThreadId" | "sourceAgentType" | "messageSource" | "ledgerOwnerDeviceId" | "inReplyToRequestId">;
export type PeerAgentEndpointOptions = {
  managerInstanceId: string;
  localDeviceId(): string;
  scope(): string;
  request: PeerAgentRequest;
  /** Preserve authoritative status/body for caller receipt diagnostics, including 404 and 409. */
  requestResult?: (deviceId: string, method: "GET" | "POST", pathname: string, body?: unknown, signal?: AbortSignal) =>
    Promise<{ status: number; body: Record<string, unknown>; requestId?: string }>;
  store: AgentRequestStore;
  receiptDirectory: string;
  readLocal(provider: AgentAdapterType, sessionId: string): Promise<AgentThreadSummary>;
  localOptions(request: AgentThreadRequest): AgentThreadRequestOptions;
  /** Original Manager ingress principal, never a source assertion from JSON. */
  principal(request: IncomingMessage): RabiLinkAgentPrincipal | undefined;
  /** Revalidate the account hop only for prepared execution and receipt lookup. */
  preparedAccountPrincipal?(request: IncomingMessage): RabiLinkAgentPrincipal | undefined;
  assertCurrent?(): void;
  executeOwner?: typeof executeEndpointOnOwner;
  recoverOwner?: typeof recoverEndpointOwnerReceipt;
  recordOriginalChat?: (sourceDeviceId: string, delivery: import("../agentRequests/nativeOwnerDelivery.js").NativeOwnerDelivery) => void;
  completeOriginalChat?: (sourceDeviceId: string, proof: PeerOriginalChatCompletion, guard: () => void) => Promise<unknown>;
};

type PeerAgentResponse = Record<string, unknown> & { instances?: AgentInstance[];
  thread?: AgentThreadSummary & { status?: { type?: string } };
  receipt?: EndpointDeliveryReceipt; notSent?: unknown; error?: { message?: string } };
const unwrap = (value: unknown): PeerAgentResponse => {
  if (!value || typeof value !== "object") throw new Error("Peer Manager returned no operation result.");
  const result = value as PeerAgentResponse;
  if (result.code === -1 || result.ok === false) throw new Error(String(result.message || result.error?.message || "Peer Manager operation failed."));
  return result;
};

// Ledger routing metadata is deliberately absent from endpoint identity hashes.
// Check both copies before an account peer can execute or look up a receipt.
function matchesAccountOwner(delivery: PreparedEndpointDelivery, owner: string): boolean {
  const party = delivery?.preparation?.source;
  if (!party || (party.endpoint && party.connection)) return false;
  const direct = (source?: PreparedEndpointDelivery["source"]) => {
    if (!source || !source.managerInstanceId || source.managerInstanceId !== delivery.target?.managerInstanceId) return false;
    if (source.kind === "connection") return source.transport === "local" && source.id === source.managerInstanceId
      && source.ledgerOwnerDeviceId === owner;
    return source.kind === "local" && source.ownerDeviceId === owner
      && (source.ledgerOwnerDeviceId === undefined || source.ledgerOwnerDeviceId === owner);
  };
  return direct(delivery.source) && direct(party.endpoint ?? party.connection);
}

/** Existing application transport supplies trust; this bridge only locates exact execution owners. */
export function createPeerAgentEndpointBridge(options: PeerAgentEndpointOptions) {
  const receipts = new EndpointTransportReceipts(options.receiptDirectory);
  function fence() {
    const scope = options.scope(), device = options.localDeviceId();
    if (!scope || !device) throw new Error("RabiLink connection is unavailable.");
    return () => {
      options.assertCurrent?.();
      if (options.scope() !== scope || options.localDeviceId() !== device) throw new Error("Original RabiLink connection changed.");
    };
  }
  function owns(endpoint: AgentRequestEndpoint): boolean {
    return Boolean(endpoint.ownerDeviceId && endpoint.ownerDeviceId !== options.localDeviceId());
  }
  function endpoint(binding: AgentInstanceBinding, provider: string, sessionId: string): AgentRequestEndpoint {
    return { kind: "instance", managerInstanceId: options.managerInstanceId, instanceId: binding.instanceId, nodeId: binding.instanceId,
      ownerDeviceId: binding.ownerDeviceId, agentId: binding.agentId, provider, sessionId,
      authorizationIncarnation: createHash("sha256").update(JSON.stringify([options.scope(), options.managerInstanceId,
        binding.ownerDeviceId, binding.instanceId, provider, sessionId])).digest("hex") };
  }
  function localEndpoint(ownerDeviceId: string, provider: string, sessionId: string): AgentRequestEndpoint {
    return { kind: 'local', managerInstanceId: options.managerInstanceId, ownerDeviceId,
      agentId: 'local:' + provider, provider, sessionId,
      authorizationIncarnation: createHash('sha256').update(JSON.stringify([options.scope(), options.managerInstanceId,
        ownerDeviceId, provider, sessionId])).digest('hex') };
  }
  function authorize(value: AgentRequestEndpoint) {
    if (!owns(value) || !options.scope() || !sameAgentEndpoint(value, value.kind === "local" ? localEndpoint(value.ownerDeviceId!, value.provider, value.sessionId)
      : endpoint({ ownerDeviceId: value.ownerDeviceId, instanceId: value.instanceId!, agentId: value.agentId }, value.provider, value.sessionId))) throw new Error("Original peer execution owner changed.");
  }
  async function readTarget(deviceId: string, step: "instance" | "session", method: "GET" | "POST",
    pathname: string, signal: AbortSignal, body?: unknown) {
    let response: unknown;
    let peerStatus: number | undefined;
    let peerRequestId: string | undefined;
    let peerErrorCode: string | undefined;
    try {
      if (options.requestResult) {
        const result = await options.requestResult(deviceId, method, pathname, body, signal);
        peerStatus = result.status;
        if (result.requestId && /^[a-zA-Z0-9_.:-]{1,128}$/.test(result.requestId)) peerRequestId = result.requestId;
        const code = result.body?.errorCode ?? result.body?.error;
        if (typeof code === "string" && /^[A-Z][A-Z0-9_]{2,79}$/.test(code)) peerErrorCode = code;
        response = result.body;
      } else {
        response = await options.request(deviceId, method, pathname, body, signal);
      }
    } catch (cause) {
      const status = (cause as { statusCode?: unknown } | null)?.statusCode;
      if (status === 401 || status === 403 || cause instanceof TunnelDenied) {
        throw new PeerAgentTargetVerificationError(step, "PEER_TARGET_ACCESS_DENIED", "Access to the original remote execution owner was denied.", false,
          typeof status === "number" ? status : undefined, { cause });
      }
      throw new PeerAgentTargetVerificationError(step, signal.aborted || (cause instanceof Error && cause.name === "TimeoutError")
        ? "PEER_TARGET_LOOKUP_TIMEOUT" : "PEER_TARGET_TRANSPORT_UNAVAILABLE",
      "The remote Manager did not complete the execution owner lookup.", true, undefined, { cause });
    }
    if (peerStatus === 401 || peerStatus === 403) {
      throw new PeerAgentTargetVerificationError(step, "PEER_TARGET_ACCESS_DENIED", "Access to the original remote execution owner was denied.", false,
        peerStatus, undefined, peerRequestId, peerErrorCode);
    }
    if (peerStatus !== undefined && peerStatus >= 500) {
      throw new PeerAgentTargetVerificationError(step, "PEER_TARGET_MANAGER_UNAVAILABLE", "The remote execution owner lookup returned a service error.",
        true, peerStatus, undefined, peerRequestId, peerErrorCode);
    }
    const envelope = response as { code?: unknown; data?: unknown; ok?: unknown } | undefined;
    if (peerStatus === 404) {
      const exactMissing = step === "session" && (peerErrorCode === "AGENT_THREAD_NOT_FOUND"
        || (envelope as { resolution?: unknown } | undefined)?.resolution === "missing");
      throw new PeerAgentTargetVerificationError(step, exactMissing ? "PEER_TARGET_SESSION_MISSING" : "PEER_TARGET_INTERFACE_UNAVAILABLE",
        exactMissing ? "The remote Manager confirmed that the original session is missing."
          : "The remote Manager did not expose the required lookup interface.", !exactMissing, peerStatus, undefined, peerRequestId, peerErrorCode);
    }
    if (!envelope || typeof envelope !== "object" || envelope.code === -1 || envelope.ok === false || peerStatus !== undefined && peerStatus >= 400) {
      throw new PeerAgentTargetVerificationError(step, "PEER_TARGET_LOOKUP_REJECTED", "The remote Manager rejected the execution owner lookup.", false,
        peerStatus, undefined, peerRequestId, peerErrorCode);
    }
    return { data: unwrap(envelope.data ?? envelope), peerStatus, peerRequestId };
  }
  async function readRemote(value: AgentRequestEndpoint, verifyInstance = false, queue?: { signal: AbortSignal }): Promise<AgentThreadSummary> {
    const guard = fence(); authorize(value);
    const timeout = AbortSignal.timeout(getTimeoutMs("backend.manager.peerAgentEndpointBridge.targetLookup", 30_000));
    const signal = queue ? AbortSignal.any([queue.signal, timeout]) : timeout;
    if (verifyInstance) {
      const { data: catalog } = await readTarget(value.ownerDeviceId!, "instance", "GET", "/api/lan-agent/instances", signal); guard();
      if (!Array.isArray(catalog.instances)) throw new PeerAgentTargetVerificationError("instance", "PEER_TARGET_INVALID_RESPONSE", "The remote Manager returned an invalid instance catalog.", true);
      if (!catalog.instances.some(row => row.local && row.instanceId === value.instanceId)) {
        throw new PeerAgentTargetVerificationError("instance", "PEER_TARGET_INSTANCE_CHANGED", "The connected remote Manager has a different execution instance.", false);
      }
    }
    const { data: response, peerStatus, peerRequestId } = await readTarget(value.ownerDeviceId!, "session", "POST", "/api/agent/threads", signal, {
      action: "read", agentAdapter: value.provider, agentTargetId: `local:${value.provider}`, threadId: value.sessionId }); guard();
    if (!response.thread || response.thread.id !== value.sessionId) {
      throw new PeerAgentTargetVerificationError("session", "PEER_TARGET_SESSION_UNCONFIRMED", "The remote Manager did not confirm the exact session.", false);
    }
    if (response.thread.archived) {
      throw new PeerAgentTargetVerificationError("session", "PEER_TARGET_SESSION_ARCHIVED", "The original remote session is archived.", false);
    }
    if (queue && value.provider === "codex" && response.thread.status?.type === "unavailable") {
      throw new PeerAgentTargetVerificationError("session", "PEER_TARGET_CODEX_OWNER_UNAVAILABLE",
        "The remote session exists, but its Codex Desktop connection is unavailable.", true, peerStatus, undefined, peerRequestId);
    }
    authorize(value); return response.thread;
  }
  function targetAddress(request: AgentThreadRequest): AgentRequestEndpoint | undefined {
    const binding = request.instanceBinding;
    if (!binding?.ownerDeviceId || binding.ownerDeviceId === options.localDeviceId()) return undefined;
    if (!request.agentAdapter || !request.threadId) throw new Error("Peer delivery requires an explicit provider and complete session ID.");
    return endpoint(binding, request.agentAdapter, request.threadId);
  }
  async function resolveTarget(request: AgentThreadRequest, queue?: { signal: AbortSignal }): Promise<AgentRequestParty | undefined> {
    const value = targetAddress(request);
    if (!value) return undefined;
    const summary = await readRemote(value, true, queue);
    return { endpoint: value, agentAdapter: request.agentAdapter, agentType: request.messageProcessing?.targetAgentType || "agent",
      threadId: summary.id, threadName: summary.title, workspace: summary.cwd };
  }
  /** The stored return address becomes an execution target only when a reply is sent. */
  async function resolveStoredTarget(party: AgentRequestParty): Promise<AgentRequestParty> {
    if (!party.endpoint || !owns(party.endpoint)) throw new Error("An explicit peer target address is required.");
    const address = party.endpoint;
    const target = address.kind === "local" ? localEndpoint(address.ownerDeviceId!, address.provider, address.sessionId)
      : endpoint({ ownerDeviceId: address.ownerDeviceId, instanceId: address.instanceId!, agentId: address.agentId }, address.provider, address.sessionId);
    const summary = await readRemote(target);
    return { ...party, endpoint: target, threadName: summary.title, workspace: summary.cwd };
  }
  async function routeThread(binding: AgentInstanceBinding, request: AgentThreadRequest): Promise<AgentThreadRequestResult> {
    if (!binding.ownerDeviceId) throw new Error("An explicit peer Manager address is required.");
    if (request.action === "send" || request.action === "reconcile_delivery") throw new Error("Peer sends must use the original Manager endpoint ledger.");
    const current = fence();
    const catalog = unwrap(await options.request(binding.ownerDeviceId, "GET", "/api/lan-agent/instances")); current();
    if (!catalog.instances?.some(row => row.local && row.instanceId === binding.instanceId)) throw new Error("Peer instance belongs to another Manager.");
    const { instanceBinding: _outer, ...body } = request;
    const data = unwrap(await options.request(binding.ownerDeviceId, "POST", "/api/agent/threads", {
      ...body, agentTargetId: `local:${request.agentAdapter}` })); current();
    return { statusCode: 200, data };
  }
  async function resolveSource(request: AgentThreadRequest, principal?: RabiLinkAgentPrincipal): Promise<AgentRequestParty | undefined> {
    const identity = request.messageSource && agentIdentityForMessageSource(request.messageSource);
    if (!principal || !identity || identity.agentAdapter === "deviceAgent") return undefined;
    const sessionId = request.sourceThreadId || identity.sessionId;
    return { endpoint: localEndpoint(principal.sourceDeviceId, identity.agentAdapter, sessionId),
      agentAdapter: identity.agentAdapter, agentType: request.sourceAgentType || 'agent',
      threadId: sessionId, threadName: identity.sessionName, ...(identity.workspace ? { workspace: identity.workspace } : {}) };
  }
  async function transport(delivery: PreparedEndpointDelivery, guard: () => void, reconcile: boolean, signal?: AbortSignal): Promise<EndpointDeliveryReceipt | undefined> {
    const current = fence(); guard(); authorize(delivery.target);
    let result: PeerAgentResponse;
    try {
      result = unwrap(await options.request(delivery.target.ownerDeviceId!, "POST", "/api/agent/prepared-deliveries" + (reconcile ? "/reconcile" : ""),
        { ledgerOwnerDeviceId: options.localDeviceId(), delivery }, signal));
    } catch (error) {
      if (!reconcile && error instanceof PeerRequestNotDispatchedError) throw new EndpointDeliveryNotSentError(error);
      throw error;
    }
    current(); guard();
    if (result.notSent) {
      validateEndpointDeliveryNoFrameProof(delivery, result.notSent);
      throw new EndpointDeliveryNotSentError("Peer execution owner proved no prompt frame was sent.", result.notSent);
    }
    return result.receipt;
  }
  async function forwardReply(request: AgentThreadRequest, guard: () => void): Promise<AgentThreadRequestResult | undefined> {
    if (!request.ledgerOwnerDeviceId || request.ledgerOwnerDeviceId === options.localDeviceId()) return undefined;
    const current = fence(); guard();
    const response = await options.request(request.ledgerOwnerDeviceId, "POST", "/api/agent/threads", request); current(); guard();
    const data = response as Record<string, unknown>;
    if (!data || typeof data !== "object") throw new Error("Ledger owner returned no formal reply result.");
    return { statusCode: data.code === -1 ? 400 : data.status === "delivery_unconfirmed" ? 202 : 200, data };
  }
  async function forwardCallerLookup(callerId: string, source: PeerCallerSource, guard: () => void) {
    if (!source.ledgerOwnerDeviceId || source.ledgerOwnerDeviceId === options.localDeviceId()) return undefined;
    const current = fence(); guard();
    const identity = source.messageSource && agentIdentityForMessageSource(source.messageSource);
    const query = new URLSearchParams();
    for (const [name, value] of Object.entries({ sourceThreadId: source.sourceThreadId, sourceAgentType: source.sourceAgentType,
      agentAdapter: identity?.agentAdapter, inReplyToRequestId: source.inReplyToRequestId, ledgerOwnerDeviceId: source.ledgerOwnerDeviceId })) {
      if (value !== undefined) query.set(name, value);
    }
    const pathname = "/api/agent/deliveries/caller/" + encodeURIComponent(callerId) + "?" + query;
    if (options.requestResult) {
      const result = await options.requestResult(source.ledgerOwnerDeviceId, "GET", pathname); current(); guard();
      return result;
    }
    const result = await options.request(source.ledgerOwnerDeviceId, "GET", pathname); current(); guard();
    const body = result as Record<string, unknown>;
    return { status: body.code === -1 ? body.errorCode === "DELIVERY_NOT_RESERVED" ? 404 : 409 : 200, body };
  }
  function preparePeerRequest(request: IncomingMessage, signal?: AbortSignal, accountSource?: PeerAgentEndpointOptions["preparedAccountPrincipal"]) {
    const current = fence(), legacy = options.principal(request);
    // Pin the verifier before reading the body. Never switch credentials mid-request.
    const account = legacy ? undefined : accountSource;
    const principal = account ? account(request) : legacy;
    if (!principal?.deviceOwner || !principal.scope || (!account && principal.scope !== options.scope()))
      throw new Error("An authenticated peer Manager connection is required.");
    const guard = () => {
      current(); signal?.throwIfAborted();
      const now = account ? account(request) : options.principal(request);
      if (!now?.deviceOwner || now.scope !== principal.scope || now.sourceDeviceId !== principal.sourceDeviceId) throw new Error("Original peer caller changed.");
    };
    guard();
    return { principal, guard, viaAccount: Boolean(account) };
  }
  function prepareOriginalChatCompletion(request: IncomingMessage, signal?: AbortSignal) {
    const { principal, guard } = preparePeerRequest(request, signal);
    return async (proof: PeerOriginalChatCompletion) => {
      guard();
      const result = await options.completeOriginalChat?.(principal.sourceDeviceId, proof, guard);
      guard();
      return result ?? [];
    };
  }
  function prepareExecution(request: IncomingMessage, signal?: AbortSignal) {
    const { principal, guard, viaAccount } = preparePeerRequest(request, signal, options.preparedAccountPrincipal);
    return async (input: { ledgerOwnerDeviceId: string; delivery: PreparedEndpointDelivery }, reconcile: boolean) => {
      guard(); const delivery = input.delivery;
      if (viaAccount && (input.ledgerOwnerDeviceId !== principal.sourceDeviceId || !matchesAccountOwner(delivery, principal.sourceDeviceId)))
        throw new Error("Prepared account delivery does not match the authenticated owner.");
      if (!delivery?.target || delivery.target.ownerDeviceId !== options.localDeviceId()
        || !(delivery.target.kind === 'local' || delivery.target.kind === 'instance'
          && delivery.target.instanceId === options.managerInstanceId && delivery.target.nodeId === options.managerInstanceId))
        throw new Error("Prepared delivery does not target this Manager's exact execution instance.");
      const result = await executePreparedEndpointDelivery(delivery, { endpoint: delivery.target, assertAuthorized: guard,
        readReceipt: value => receipts.readReceipt(value), writeReceipt: (value, receipt) => receipts.writeReceipt(value, receipt),
        readNotSent: value => receipts.readNotSentProof(value), writeNotSent: (value, error) => receipts.writeNotSent(value, error),
        beginAttempt: value => receipts.beginAttempt(value), recoverReceipt: options.recoverOwner ?? recoverEndpointOwnerReceipt,
        send: (value, authorized) => {
          if (input.ledgerOwnerDeviceId === principal.sourceDeviceId) options.recordOriginalChat?.(principal.sourceDeviceId, value);
          return (options.executeOwner ?? executeEndpointOnOwner)(value,
            { ...options.localOptions({ agentAdapter: value.target.provider as AgentAdapterType, threadId: value.target.sessionId }), requestSignal: signal }, authorized);
        } }, reconcile);
      guard(); return result;
    };
  }
  return { owns, authorize, targetAddress, resolveTarget, resolveSource, transport, forwardReply, forwardCallerLookup, prepareExecution, prepareOriginalChatCompletion, routeThread,
    localDeviceId: options.localDeviceId, resolveStoredTarget };
}
export type PeerAgentEndpointBridge = ReturnType<typeof createPeerAgentEndpointBridge>;
