import { agentSessionUsesOwnerDirectory, withAgentManagerInvocation } from "../agentAdapters/managerInvocation.js";
import { createHash } from "node:crypto";
import path from 'node:path';
import { storeWebChatAttachments } from './agentWebChatAttachments.js';
import { resolveEndpointDeliveryModes, resolveEndpointExecutionOptions, type EndpointExecutionOptions } from "../agentRequests/executionOptions.js";
import type { AgentThreadRequest, AgentThreadRequestOptions, AgentThreadRemoteSource, AgentThreadSummary } from "../agentThreads.js";
import type { AgentRequestStore, AgentRequestParty } from "../agentRequests/store.js";
import type { AgentRequestEndpoint } from "../agentRequests/endpoint.js";
import { agentDeliverySourceForParty, sameAgentEndpoint, sourceScopedAgentDeliveryId } from "../agentRequests/endpoint.js";
import { EndpointDeliveryRecovery, EndpointVerificationError, executeEndpointAgentDelivery, reconcileEndpointDelivery, resumeReservedDelivery, type EndpointDeliveryOptions, type EndpointVerificationPhase, type PreparedEndpointDelivery, type EndpointDeliveryReceipt } from "../agentRequests/endpointDelivery.js";
import { PeerDeliveryIntake, type PeerDeliveryIntent, type PeerDeliveryProgress } from "../agentRequests/peerDeliveryIntake.js";
import { executePreparedEndpointDelivery } from "../agentRequests/endpointExecution.js";
import { EndpointTransportReceipts } from "../agentRequests/endpointTransportReceipts.js";
import { assertEndpointOwnerDirectory, executeEndpointOnOwner, recoverEndpointOwnerReceipt } from "../agentRequests/ownerExecution.js";
import type { LanAgentAuthority } from "./lanAgentAuthority.js";
import type { LanAgentRegistry } from "./lanAgentRegistry.js";
import type { RabiGlobalConfigStore } from "./globalConfig.js";
import type { AgentAdapterType } from "../agentAdapters/types.js";
import { agentIdentityForMessageSource } from "../shared/rabiMessage.js";
import type { RabiLinkAgentPrincipal } from "./rabiLinkAgentDevices.js";
import { parseAgentAdapterType } from "../agentAdapters/types.js";
import { AgentThreadContractError, PeerAgentTargetVerificationError, agentWorkspaceMismatch, completeAgentSessionId, normalizeAgentThreadSourceType } from "../agentRequests/requestValidation.js";
import { EndpointDeliveryNotSentError, validateEndpointDeliveryNoFrameProof } from "../agentRequests/deliveryFailure.js";
import type { PeerAgentEndpointBridge } from "./peerAgentEndpointBridge.js";
import { LocalAgentSessionTitles } from "./localAgentSessionTitles.js";

export type AgentServiceSourcePrincipal = {
  provider: AgentAdapterType;
  agentId: string;
  sessionId: string;
  authorizationIncarnation: string;
};
export type AgentServiceEndpointBridge = {
  handlesSource?(request: AgentThreadRequest, principal?: AgentServiceSourcePrincipal): boolean;
  handlesTarget?(request: AgentThreadRequest): boolean;
  owns(endpoint: AgentRequestEndpoint): boolean;
  resolveSource(request: AgentThreadRequest, principal?: AgentServiceSourcePrincipal): Promise<AgentRequestParty | undefined>;
  resolveTarget(request: AgentThreadRequest): Promise<AgentRequestParty | undefined>;
  authorize(endpoint: AgentRequestEndpoint, role?: "source" | "target"): void;
  refresh?(endpoint: AgentRequestEndpoint, role?: "source" | "target"): Promise<void>;
  resolveExecutionOptions(request: AgentThreadRequest, target: AgentRequestParty): EndpointExecutionOptions;
  transport(delivery: PreparedEndpointDelivery, guard: () => void, reconcile: boolean): Promise<EndpointDeliveryReceipt | undefined>;
};

export type AgentDeviceEndpointBridge = {
  handlesThreadRequest?(request: AgentThreadRequest): boolean;
  handlesSource?(request: AgentThreadRequest, principal?: RabiLinkAgentPrincipal): boolean;
  handlesTarget?(request: AgentThreadRequest): boolean;
  resolveSource(request: AgentThreadRequest, principal?: RabiLinkAgentPrincipal): Promise<AgentRequestParty | undefined>;
  resolveTarget(request: AgentThreadRequest): Promise<AgentRequestParty | undefined>;
  authorize(endpoint: AgentRequestEndpoint, role?: "source" | "target"): void;
  refresh?(endpoint: AgentRequestEndpoint, role?: "source" | "target"): Promise<void>;
  transport(delivery: PreparedEndpointDelivery, guard: () => void, reconcile: boolean): Promise<EndpointDeliveryReceipt | undefined>;
};

export type AgentEndpointDeliveryContext = {
  store: AgentRequestStore;
  authority: LanAgentAuthority;
  registry: LanAgentRegistry;
  config: RabiGlobalConfigStore;
  receiptDirectory: string;
  onCommitted?: EndpointDeliveryOptions["onCommitted"];
  readMobileSource?: EndpointDeliveryOptions["readMobileSource"];
  readLocal: (provider: AgentAdapterType, sessionId: string, options: AgentThreadRequestOptions) => Promise<AgentThreadSummary>;
  readLocalSource?: AgentEndpointDeliveryContext["readLocal"];
  localOptions: (request: AgentThreadRequest) => AgentThreadRequestOptions;
  device?: AgentDeviceEndpointBridge;
  service?: AgentServiceEndpointBridge;
  peer?: PeerAgentEndpointBridge;
  sessionTitles?: LocalAgentSessionTitles;
  recoverMobileChatOnly?: boolean;
  peerIntake?: { file: string; onError: (error: unknown) => void };
};
const digest = (parts: unknown[]) => createHash("sha256").update(JSON.stringify(parts)).digest("hex");

/** Manager owns business records; registry/catalog is discovery, never authorization. */
export function createAgentEndpointDelivery(context: AgentEndpointDeliveryContext) {
  const managerInstanceId = context.registry.localInstanceId;
  const receipts = new EndpointTransportReceipts(context.receiptDirectory);
  const sessionTitles = context.sessionTitles ?? new LocalAgentSessionTitles();
  const intake = context.peerIntake && context.peer
    ? new PeerDeliveryIntake(context.peerIntake.file, advancePeerDelivery, context.peerIntake.onError)
    : undefined;

  function awaitingPeerReceipt(record: { lastError?: PreparedEndpointDelivery["lastError"] }): PeerDeliveryProgress {
    return { state: "unknown", code: record.lastError?.code ?? "PEER_DELIVERY_RECEIPT_UNCONFIRMED",
      evidence: { stage: "target_receipt", message: record.lastError?.message ?? "Waiting for the original target receipt." } };
  }

  async function advancePeerDelivery(id: string, intent: PeerDeliveryIntent, active: () => void, signal: AbortSignal): Promise<PeerDeliveryProgress> {
    if (!intent.ownershipNonce) return { state: "blocked", code: "PEER_INTAKE_OWNER_EVIDENCE_MISSING" };
    const address = context.peer?.targetAddress(intent.request);
    if (!address || address.authorizationIncarnation !== intent.bindingScope) {
      return { state: "blocked", code: "PEER_DELIVERY_BINDING_CHANGED" };
    }
    const guard = () => {
      active();
      context.peer!.authorize(address);
    };
    const execution = options(undefined, guard, undefined, undefined, intent.callerExecutionOptions, undefined, intent.defaultDeliveryMode, signal);
    delete execution.admitPeerSend;
    execution.peerIntakeNonce = intent.ownershipNonce;
    execution.resolveSource = () => intent.source;
    try {
      await context.store.ready();
      const original = await context.store.readEndpointDelivery(id);
      if (original) {
        if (!sameAgentEndpoint(original.target, address)) return { state: "blocked", code: "AGENT_DELIVERY_ID_CONFLICT" };
        if (original.state === "frozen" || original.state === "cancelled") return { state: "cancelled" };
        await resumeReservedDelivery(original, execution);
      } else {
        await executeEndpointAgentDelivery(intent.request, execution);
      }
      const current = context.store.getEndpointDelivery(id);
      if (current?.state === "committed" && current.receipt?.accepted) return { state: "delivered", evidence: current.receipt };
      if (current?.state === "prepared" && !current.blockedReason) return { state: "pending", code: current.lastError?.code ?? "PEER_DELIVERY_WAITING_TO_DISPATCH",
        ...(current.lastError?.message ? { evidence: { stage: "target_dispatch", message: current.lastError.message } } : {}) };
      if (current?.state === "dispatching") return awaitingPeerReceipt(current);
      return { state: "blocked", code: current?.lastError?.code ?? "PEER_DELIVERY_RESERVATION_UNAVAILABLE" };
    } catch (error) {
      const current = context.store.getEndpointDelivery(id);
      if (current?.state === "dispatching") return awaitingPeerReceipt(current);
      if (error instanceof EndpointDeliveryNotSentError && current?.state === "prepared" && !current.blockedReason) {
        return { state: "pending", code: error.code, evidence: { stage: "target_dispatch", message: error.message } };
      }
      if (error instanceof PeerAgentTargetVerificationError) return { state: error.retryable ? "pending" : "blocked", code: error.code,
        evidence: { stage: "target_verification", step: error.step, peerStatus: error.peerStatus,
          peerRequestId: error.peerRequestId, peerErrorCode: error.peerErrorCode, message: error.message } };
      if (error instanceof AgentThreadContractError) return { state: "blocked", code: error.code, evidence: { stage: error.stage, field: error.field, message: error.message } };
      throw error;
    }
  }
  function remoteEndpoint(nodeId: string, agentId: string, sessionId: string, explicitProvider?: string, authorizationIncarnation?: string): AgentRequestEndpoint {
    return { kind: "instance", managerInstanceId, instanceId: nodeId, nodeId, agentId,
      provider: explicitProvider === "codex-desktop" ? "codex" : explicitProvider!, sessionId,
      authorizationIncarnation: authorizationIncarnation! };
  }
  function remoteTargetEndpoint(nodeId: string, agentId: string, sessionId: string, explicitProvider?: string): AgentRequestEndpoint {
    const policy = context.config.getLanAgentDeliveryPolicy();
    const lease = context.authority.getNodeAuthorization(nodeId);
    const provider = explicitProvider;
    if (!policy.enabled || !lease || !provider) {
      throw new Error("Original remote endpoint is disabled, revoked or unapproved.");
    }
    return { kind: "instance", managerInstanceId, instanceId: nodeId, nodeId, agentId,
      provider: provider === "codex-desktop" ? "codex" : provider, sessionId,
      authorizationIncarnation: digest([lease.incarnation, policy.incarnation]) };
  }
  function authorize(endpoint: AgentRequestEndpoint, role?: "source" | "target"): void {
    if (role === "source") return;
    if (endpoint.managerInstanceId !== managerInstanceId) throw new Error("Endpoint belongs to another Manager authority.");
    if (context.peer?.owns(endpoint)) { context.peer.authorize(endpoint); return; }
    if (context.service?.owns(endpoint)) {
      context.service.authorize(endpoint, role);
      return;
    }
    if (endpoint.kind === "device") {
      if (!context.device) throw new Error("Device endpoint owner is unavailable.");
      context.device.authorize(endpoint, role);
      return;
    }
    if (endpoint.kind === "instance") {
      if (endpoint.instanceId !== endpoint.nodeId || !sameAgentEndpoint(endpoint, remoteTargetEndpoint(endpoint.nodeId!, endpoint.agentId, endpoint.sessionId, endpoint.provider))) {
        throw new Error("Original endpoint incarnation was revoked or rebound.");
      }
    } else if (endpoint.agentId !== `local:${endpoint.provider}` || endpoint.authorizationIncarnation !== digest([managerInstanceId, endpoint.agentId, endpoint.provider, endpoint.sessionId])) {
      throw new Error("Invalid local endpoint authority.");
    }
  }
  async function refreshEndpoints(identities: Pick<PreparedEndpointDelivery, "source" | "target">, phase: EndpointVerificationPhase = "dispatch"): Promise<void> {
    const endpoint = identities.target;
    try {
      if (context.peer?.owns(endpoint)) {
        // The receiver revalidates the exact owner at its native send boundary.
        // A second metadata read here would also couple receipts to a live session.
        context.peer.authorize(endpoint);
        return;
      }
      if (phase !== "prepare" && endpoint.kind === "instance"
        && !context.registry.listNodes().some(node => node.nodeId === endpoint.nodeId && node.connected)) {
        throw new Error("The original computer is offline. Its prepared delivery will resume when it reconnects.");
      }
      if (phase !== "finalize" && context.service?.owns(endpoint)) await context.service.refresh?.(Object.freeze({ ...endpoint }), "target");
      if (endpoint.kind === "device") {
        if (!context.device) throw new Error("Device endpoint owner is unavailable.");
        // Target resolution and the completed transport attest device ownership.
        if (phase === "dispatch" || phase === "reconcile") await context.device.refresh?.(Object.freeze({ ...endpoint }), "target");
      }
      authorize(endpoint, "target");
    } catch (error) {
      throw error instanceof EndpointVerificationError ? error : new EndpointVerificationError("target", error);
    }
  }
  async function localTargetParty(provider: AgentAdapterType, sessionId: string, type: string, request: AgentThreadRequest): Promise<AgentRequestParty> {
    const summary = await context.readLocal(provider, sessionId, context.localOptions({ ...request, threadId: sessionId, agentAdapter: provider }));
    if (summary.id !== sessionId || summary.archived) throw new Error("Exact local task owner is unavailable.");
    if (summary.readOnly) throw new Error("This native Agent session is read-only.");
    // An exact local Codex ID identifies the Desktop owner. The configured execution
    // directory can be a current drive mapping even if the saved cwd is stale.
    if (agentSessionUsesOwnerDirectory(provider)) {
      if (provider !== "codex") assertEndpointOwnerDirectory(summary.cwd);
      else if (!(typeof request.cwd === "string" && request.cwd.trim()) && !summary.cwd?.trim()) {
        throw new Error("Endpoint execution requires an existing absolute owner directory.");
      }
    }
    const agentId = `local:${provider}`;
    return { agentAdapter: provider, agentType: type, threadId: sessionId, threadName: summary.title, workspace: summary.cwd,
      endpoint: { kind: "local", managerInstanceId, agentId, provider, sessionId,
        ...((request.instanceBinding?.ownerDeviceId || request.ledgerOwnerDeviceId) && context.peer ? { ownerDeviceId: context.peer.localDeviceId() } : {}),
        authorizationIncarnation: digest([managerInstanceId, agentId, provider, sessionId]) } };
  }
  async function readLocalSourceDetails(provider: AgentAdapterType, sessionId: string, requireLive = false) {
    const lookup = { action: "read" as const, agentAdapter: provider, threadId: sessionId };
    try {
      const options = provider === "dsh" ? context.localOptions(lookup) : undefined;
      const ownerScope = options?.dshBaseUrl ? digest([options.dshBaseUrl]) : "";
      const read = context.readLocalSource ?? context.readLocal;
      return await sessionTitles.resolve(provider, sessionId, ownerScope,
        requestSignal => read(provider, sessionId, { ...(options ?? context.localOptions(lookup)), requestSignal }),
        requireLive);
    } catch {
      return undefined;
    }
  }
  function remoteTargetParty(nodeId: string, agentId: string, sessionId: string, type: string, provider?: string): AgentRequestParty {
    const endpoint = remoteTargetEndpoint(nodeId, agentId, sessionId, provider);
    const catalog = context.registry.getInstanceAgent(nodeId, agentId);
    if (catalog && (catalog.provider === "codex-desktop" ? "codex" : catalog.provider) !== endpoint.provider) throw new Error("Requested backend type does not match the explicit target.");
    return { endpoint, agentAdapter: endpoint.provider as AgentAdapterType, agentType: type, threadId: sessionId,
      threadName: catalog?.name || sessionId, workspace: catalog?.workspace };
  }
  async function connectorTargetParty(request: AgentThreadRequest, nodeId: string, agentId: string, sessionId: string,
    type: string, provider: string | undefined, assertCurrent: () => void): Promise<AgentRequestParty> {
    const party = remoteTargetParty(nodeId, agentId, sessionId, type, provider);
    // The reply sender describes this delivery's explicit workspace instead of the Agent profile default.
    party.workspace = request.cwd || party.workspace;
    if (!party.workspace && !request.cwd) {
      const result = await context.registry.manageAgent(nodeId, "threads", {
        agentId, agentAdapter: party.agentAdapter, action: "read", threadId: sessionId
      }, 30_000, assertCurrent) as { statusCode?: number; data?: { thread?: AgentThreadSummary } };
      assertCurrent();
      if (result.statusCode !== 200 || result.data?.thread?.id !== sessionId || result.data.thread.archived) throw new Error("Exact connector target owner is unavailable.");
      party.workspace = result.data.thread.cwd;
    }
    return party;
  }
  async function transport(delivery: PreparedEndpointDelivery, assertAuthorized: () => void, reconcile: boolean, signal?: AbortSignal): Promise<EndpointDeliveryReceipt | undefined> {
    assertAuthorized();
    if (context.peer?.owns(delivery.target)) return context.peer.transport(delivery, assertAuthorized, reconcile, signal);
    if (context.service?.owns(delivery.target)) return context.service.transport(delivery, assertAuthorized, reconcile);
    if (delivery.target.kind === "device") {
      if (!context.device) throw new Error("Device endpoint owner is unavailable.");
      return context.device.transport(delivery, assertAuthorized, reconcile);
    }
    if (delivery.target.kind === "instance") {
      let receipt: unknown;
      try {
        receipt = await context.registry.manageAgent(delivery.target.instanceId!, reconcile ? "reconcile_prepared_delivery" : "prepared_delivery",
          { agentId: delivery.target.agentId, agentAdapter: delivery.target.provider, delivery }, 30_000, assertAuthorized);
      } catch (error) {
        // Rebuild guidance from the admitted original target, never from remote paths or arbitrary error properties.
        if ((error as { code?: unknown })?.code === "AGENT_WORKSPACE_MISMATCH") throw agentWorkspaceMismatch(delivery.target);
        if (!reconcile && error && typeof error === "object"
          && (error as { code?: unknown }).code === "LAN_AGENT_MANAGEMENT_NOT_SENT"
          && (error as { deliveryFrameSent?: unknown }).deliveryFrameSent === false) throw new EndpointDeliveryNotSentError(error);
        throw error;
      }
      assertAuthorized();
      if (receipt && typeof receipt === "object" && (receipt as { status?: unknown }).status === "in_progress") return undefined;
      if (receipt && typeof receipt === "object" && (receipt as { status?: unknown }).status === "not_sent") {
        const proof = (receipt as { proof?: unknown }).proof;
        validateEndpointDeliveryNoFrameProof(delivery, proof);
        throw new EndpointDeliveryNotSentError("Authenticated endpoint owner proved that its original attempt wrote no prompt frame.", proof);
      }
      return receipt as EndpointDeliveryReceipt | undefined;
    }
    const options = context.localOptions({ threadId: delivery.target.sessionId, agentAdapter: delivery.target.provider as AgentAdapterType,
      dshBaseUrl: delivery.executionOptions.dshBaseUrl });
    return withAgentManagerInvocation(options, () => executePreparedEndpointDelivery(delivery, { endpoint: delivery.target, assertAuthorized,
      readReceipt: value => receipts.readReceipt(value), writeReceipt: (value, receipt) => receipts.writeReceipt(value, receipt),
      readNotSent: value => receipts.readNotSentProof(value), writeNotSent: (value, proof) => receipts.writeNotSent(value, proof),
      beginAttempt: value => receipts.beginAttempt(value),
      recoverReceipt: (value, guard) => withAgentManagerInvocation(options,
        () => recoverEndpointOwnerReceipt(value, guard, receipts.readSelectedTransport(value))),
      send: (value, guard) => {
        // The original receipt/reconcile branches above stay readable after a
        // user disables new tasks. Check only at this target's new-send boundary.
        try { context.registry.assertComputerFeature(context.registry.localInstanceId, "agentTasks"); }
        catch (error) { throw new EndpointDeliveryNotSentError(error); }
        return executeEndpointOnOwner(value, options, guard, {
          selectTransport: selected => receipts.selectTransport(value, selected)
        });
      } }, reconcile));
  }
  function options(remoteSource?: AgentThreadRemoteSource, requestAuthority?: () => void, deviceSource?: RabiLinkAgentPrincipal,
    serviceSource?: AgentServiceSourcePrincipal, callerExecutionOptions?: EndpointDeliveryOptions["callerExecutionOptions"],
    localSourceSession?: AgentThreadRequestOptions["localSourceSession"], defaultDeliveryMode?: AgentThreadRequest["deliveryMode"],
    peerIntakeSignal?: AbortSignal): EndpointDeliveryOptions {
    if ((remoteSource || deviceSource || serviceSource) && !requestAuthority) throw new Error("Remote source requires original HTTP admission authority.");
    if ([remoteSource, deviceSource, serviceSource].filter(Boolean).length > 1) throw new Error("A request cannot assert two authenticated source owners.");
    const originalDeviceSource = deviceSource ? Object.freeze({ ...deviceSource }) : undefined;
    const originalServiceSource = serviceSource ? Object.freeze({ ...serviceSource }) : undefined;
    const originalCallerExecutionOptions = callerExecutionOptions === undefined ? undefined : Object.freeze({ ...callerExecutionOptions });
    let resolvedServiceTarget: AgentRequestEndpoint | undefined;
    requestAuthority?.();
    const originalRemoteSource = remoteSource ? Object.freeze({ ...remoteSource }) : undefined;
    const localProvider = parseAgentAdapterType(localSourceSession?.provider);
    const localSessionId = localSourceSession?.sessionId;
    const assertRequest = () => { requestAuthority?.(); };
    const requestDefaultMode = (request: AgentThreadRequest, declaredSourceType = request.messageSource?.type) =>
      originalCallerExecutionOptions && !request.messageProcessing
      && (declaredSourceType === undefined || declaredSourceType === "agent" || declaredSourceType === "agent_hook" || declaredSourceType === "system")
        ? defaultDeliveryMode ?? context.config.getAgentDeliveryMode?.() : undefined;
    const withLedgerAddress = (source: AgentRequestParty, request: AgentThreadRequest): AgentRequestParty => {
      if (source.endpoint && context.peer && (request.instanceBinding?.ownerDeviceId || request.ledgerOwnerDeviceId || source.endpoint.ownerDeviceId)) {
        return { ...source, endpoint: { ...source.endpoint, ledgerOwnerDeviceId: context.peer.localDeviceId() } };
      }
      if (source.connection && context.peer && (request.instanceBinding?.ownerDeviceId || request.ledgerOwnerDeviceId)) {
        return { ...source, connection: { ...source.connection, ledgerOwnerDeviceId: context.peer.localDeviceId() } };
      }
      return source;
    };
    const deliveryOptions: EndpointDeliveryOptions = { store: context.store, managerInstanceId, callerExecutionOptions: originalCallerExecutionOptions,
      assertRequestCurrent: requestAuthority,
      readMobileSource: context.readMobileSource,
      storeWebChatAttachments: attachments => storeWebChatAttachments(path.join(path.dirname(context.receiptDirectory), 'webchat-attachments'), attachments, requestAuthority),
      authorize: (endpoint, role) => { assertRequest(); authorize(endpoint, role); },
      refreshEndpoints: async (identities, phase) => {
        assertRequest();
        if (phase === "prepare" && sameAgentEndpoint(identities.target, resolvedServiceTarget)) {
          resolvedServiceTarget = undefined;
          return; // The shared prepare stage calls authorize with the original target after this hook.
        }
        await refreshEndpoints(identities, phase);
        assertRequest();
      },
      resolveExecutionOptions: (request, target, declaredSourceType) => {
        assertRequest();
        const exactRequest = { ...request, agentAdapter: target.agentAdapter, threadId: target.threadId };
        if (target.endpoint && context.service?.owns(target.endpoint)) {
          if (request.deliveryMode !== undefined) throw new Error("This Agent provider does not support selecting a delivery mode.");
          return context.service.resolveExecutionOptions(exactRequest, target);
        }
        const localOptions = target.endpoint?.kind === "local" ? context.localOptions(exactRequest) : undefined;
        return resolveEndpointExecutionOptions({ ...exactRequest,
          dshBaseUrl: target.agentAdapter === "dsh" ? localOptions?.dshBaseUrl : undefined
        }, target.workspace, localOptions?.codexDefaults, requestDefaultMode(request, declaredSourceType));
      },
      resolveSource: async request => {
        assertRequest();
        const sourceAgentType = normalizeAgentThreadSourceType(request.sourceAgentType);
        const metadata = request.messageSource ? agentIdentityForMessageSource(request.messageSource) : undefined;
        const provider = parseAgentAdapterType(metadata?.agentAdapter);
        const sessionId = request.sourceThreadId || metadata?.sessionId;
        const connection = (transport: "lan-agent" | "rabilink" | "local" | "service", id: string, authorizationIncarnation?: string): AgentRequestParty => ({
          threadId: "", agentType: sourceAgentType, connection: { kind: "connection", managerInstanceId, transport, id,
            ...(authorizationIncarnation ? { authorizationIncarnation } : {}) }
        });
        if (originalRemoteSource) {
          const source = originalRemoteSource, sourceProvider = provider ?? source.provider, sourceSession = sessionId || source.sessionId;
          if (!sourceProvider || !sourceSession) return connection("lan-agent", source.nodeId, source.authorizationIncarnation);
          return { agentAdapter: sourceProvider, agentType: sourceAgentType, threadId: sourceSession,
            threadName: metadata?.sessionName || source.sessionName || sourceSession, workspace: metadata?.workspace ?? source.workspace,
            endpoint: remoteEndpoint(source.nodeId, source.agentId ?? sourceProvider, sourceSession, sourceProvider, source.authorizationIncarnation) };
        }
        if (originalDeviceSource && (!provider || !sessionId)) return connection("rabilink", originalDeviceSource.sourceDeviceId);
        if (originalServiceSource && !sessionId) return connection("service", originalServiceSource.agentId, originalServiceSource.authorizationIncarnation);
        if (!originalDeviceSource && !originalServiceSource && (!provider || !sessionId)) {
          const party = connection("local", managerInstanceId);
          if (request.messageSource && request.messageSource.type !== "agent" && request.messageSource.type !== "agent_hook") return party;
          if (!localProvider || !localSessionId || localSessionId !== localSessionId.trim() || localSessionId.length > 4_096
            || /[\0\r\n\u2028\u2029]/.test(localSessionId) || (sessionId && sessionId !== localSessionId)
            || (provider && provider !== localProvider)) return party;

          // Keep the original connection address for receipts and formal replies.
          const details = await readLocalSourceDetails(localProvider, localSessionId, localSourceSession?.lookupRequired);
          assertRequest();
          if (!details?.summary && localSourceSession?.lookupRequired) return party;
          return { ...party, agentAdapter: localProvider, threadId: localSessionId,
            threadName: details?.title || metadata?.sessionName,
            workspace: metadata?.workspace ?? details?.summary?.cwd ?? details?.displayWorkspace };
        }
        const peerSource = await context.peer?.resolveSource(request, originalDeviceSource);
        assertRequest();
        if (peerSource) return peerSource;
        const device = await context.device?.resolveSource(request, originalDeviceSource);
        assertRequest();
        if (device) return device;
        const service = await context.service?.resolveSource(request, originalServiceSource);
        assertRequest();
        if (service) return service;
        if (!provider || !sessionId) return connection("local", managerInstanceId);
        const details = provider === localProvider && sessionId === localSessionId
          ? await readLocalSourceDetails(provider, sessionId) : undefined;
        assertRequest();
        const agentId = "local:" + provider;
        return { agentAdapter: provider, agentType: sourceAgentType, threadId: sessionId,
          threadName: details?.title || metadata?.sessionName || sessionId, workspace: metadata?.workspace ?? details?.summary?.cwd,
          endpoint: { kind: "local", managerInstanceId, agentId, provider, sessionId,
            ...((request.instanceBinding?.ownerDeviceId || request.ledgerOwnerDeviceId) && context.peer ? { ownerDeviceId: context.peer.localDeviceId() } : {}),
            authorizationIncarnation: digest([managerInstanceId, agentId, provider, sessionId]) } };
      },
      resolveTarget: async request => {
        assertRequest();
        const originalSource = request.inReplyToRequestId ? context.store.get(request.inReplyToRequestId)?.source : undefined;
        if (originalSource?.endpoint) {
          const endpoint = originalSource.endpoint;
          const exactTarget = { ...request, threadId: originalSource.threadId, agentAdapter: originalSource.agentAdapter,
            ...(endpoint.kind === "device" || endpoint.kind === "instance" ? {
              instanceBinding: { instanceId: endpoint.instanceId!, agentId: endpoint.agentId,
                ...(endpoint.ownerDeviceId ? { ownerDeviceId: endpoint.ownerDeviceId } : {}) }
            } : { instanceBinding: undefined, agentTargetId: `local:${endpoint.provider}` }) };
          if (context.peer?.owns(endpoint)) {
            const target = await context.peer.resolveStoredTarget(originalSource);
            assertRequest();
            return target;
          }
          if (context.service?.owns(endpoint)) {
            const target = await context.service.resolveTarget(exactTarget);
            assertRequest();
            if (target) return target;
          }
          if (endpoint.kind === "device" && context.device) {
            const target = await context.device.resolveTarget(exactTarget);
            assertRequest();
            if (target) return target;
          }
          if (endpoint.kind === "instance") return connectorTargetParty(exactTarget, endpoint.instanceId!, endpoint.agentId,
            endpoint.sessionId, originalSource.agentType, endpoint.provider, assertRequest);
          if (endpoint.kind === "local" && !originalSource.workspace && !request.cwd) {
            const target = await localTargetParty(endpoint.provider as AgentAdapterType, endpoint.sessionId, originalSource.agentType, exactTarget);
            assertRequest();
            return { ...target, endpoint };
          }
          return originalSource;
        }
        const id = completeAgentSessionId(request.threadId, "threadId");
        const peerTarget = await context.peer?.resolveTarget(request, peerIntakeSignal ? { signal: peerIntakeSignal } : undefined);
        assertRequest();
        if (peerTarget) return peerTarget;
        const service = await context.service?.resolveTarget(request);
        assertRequest();
        if (service) {
          if (!service.endpoint || !context.service?.owns(service.endpoint)) throw new Error("Service target has no registered owner.");
          resolvedServiceTarget = Object.freeze({ ...service.endpoint });
          return service;
        }
        const device = await context.device?.resolveTarget(request);
        assertRequest();
        if (device) return device;
        const binding = request.instanceBinding;
        if (binding && binding.instanceId !== managerInstanceId) {
          return connectorTargetParty(request, binding.instanceId, binding.agentId, id,
            request.messageProcessing?.targetAgentType || "agent", request.agentAdapter, assertRequest);
        }
        const provider = request.agentAdapter;
        if (!provider) throw new Error("Explicit target provider is required for endpoint delivery.");
        if (binding && binding.agentId !== `local:${provider}`) throw new Error("Local binding provider mismatch.");
        if (request.agentTargetId && request.agentTargetId !== `local:${provider}`) throw new Error("Explicit local provider mismatch.");
        const party = await localTargetParty(provider, id, request.messageProcessing?.targetAgentType || "agent",
          originalDeviceSource?.deviceOwner && context.peer ? { ...request, ledgerOwnerDeviceId: context.peer.localDeviceId() } : request);
        assertRequest();
        return party;
      },
      onCommitted: context.onCommitted,
      dispatch: async (delivery, guard) => {
        const receipt = await transport(delivery, guard, false, peerIntakeSignal);
        if (!receipt) throw new Error("No exact owner receipt; original attempt must not be replayed.");
        return receipt;
      }, reconcile: (delivery, guard) => transport(delivery, guard, true, peerIntakeSignal) };
    const resolveSource = deliveryOptions.resolveSource;
    deliveryOptions.resolveSource = async request => withLedgerAddress(await resolveSource(request), request);
    if (intake && !remoteSource && !deviceSource && !serviceSource && context.peer) {
      deliveryOptions.admitPeerSend = async (request, source) => {
        const callerId = request.deliveryId;
        const sourceAddress = agentDeliverySourceForParty(source);
        if (!callerId || !sourceAddress) return undefined;
        const id = sourceScopedAgentDeliveryId(sourceAddress, callerId);
        const known = intake.read(id);
        const destination = context.peer!.targetAddress(request);
        const mode = requestDefaultMode(request);
        const modes = destination && resolveEndpointDeliveryModes(request, mode);
        const steering = modes && Object.values(modes).includes("steer");
        const eligible = destination && !request.inReplyToRequestId && !request.messageProcessing && (known || !steering);
        if (!eligible) {
          if (known) throw new AgentThreadContractError("This delivery ID already belongs to a queued peer request.", "deliveryId", "validation",
            "Query the original delivery with this ID and preserve its target and payload.", "AGENT_DELIVERY_ID_CONFLICT");
          return undefined;
        }
        if (!known) {
          const previous = await context.store.readCallerEndpointDelivery(sourceAddress, callerId);
          assertRequest();
          if (previous || context.store.hasEndpointDeliveryReservation(id)) return undefined;
        }
        if (request.responsePolicy === "required" && !request.responseInstruction?.trim()) throw new Error("responseInstruction is required when responsePolicy is required.");
        assertRequest();
        if (!known) context.peer!.authorize(destination);
        let record;
        try {
          record = intake.accept(id, { request, source, callerExecutionOptions: originalCallerExecutionOptions, defaultDeliveryMode: mode,
            bindingScope: destination.authorizationIncarnation });
        } catch (error) {
          if (!(error instanceof Error) || !error.message.startsWith("DELIVERY_INTENT_CONFLICT:")) throw error;
          throw new AgentThreadContractError("deliveryId conflicts with the original queued target or payload.", "deliveryId", "validation",
            "Query the original delivery with this ID and preserve its target and payload.", "AGENT_DELIVERY_ID_CONFLICT");
        }
        const accepted = context.store.getEndpointDelivery(id)?.receipt?.accepted === true;
        const status = accepted || record.state === "delivered" ? "delivered" : record.state === "blocked" ? "failed"
          : record.state === "unknown" ? "delivery_unconfirmed" : record.state === "cancelled" ? "cancelled" : "queued";
        return { statusCode: status === "delivered" ? 200 : status === "failed" || status === "cancelled" ? 409 : 202, data: {
          action: "send", ok: status === "queued" || status === "delivered", status, acceptance: "manager-durable", callerDeliveryId: callerId,
          delivery: { deliveryId: id, status, targetThreadId: destination.sessionId },
          ...(status !== "delivered" && record.error ? { errorCode: record.error } : {})
        } };
      };
    }
    if (intake) deliveryOptions.readPeerIntake = id => intake.read(id);
    return deliveryOptions;
  }
  const recovery = new EndpointDeliveryRecovery(options(), { mobileChatOnly: context.recoverMobileChatOnly });
  return { options, authorize, refreshEndpoints, recovery, remoteEndpoint, stopSessionTitles: () => sessionTitles.stop(),
    startPeerIntake: () => {
      if (!intake) return;
      context.store.peerIntakeRecords = intake;
      intake.start();
    }, stopPeerIntake: () => {
      if (context.store.peerIntakeRecords === intake) context.store.peerIntakeRecords = undefined;
      return intake?.stop();
    },
    reconcileRecord: (deliveryId: string, assertCurrent: () => void) =>
      reconcileEndpointDelivery(deliveryId, options(undefined, assertCurrent), { receiptOnly: true }) };
}
