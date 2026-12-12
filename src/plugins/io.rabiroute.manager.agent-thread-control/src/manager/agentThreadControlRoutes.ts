import type http from "node:http";
import type { AgentRequestStore } from "@rabiroute/host-api/agentRequests/store";
import type {
  AgentThreadRequest,
  AgentThreadRemoteSource,
  AgentThreadRequestOptions,
  AgentThreadRequestResult
} from "@rabiroute/host-api/agentThreads";
import type {
  MessageProcessingBoardStore,
  MessageProcessingRequirement
} from "@rabiroute/host-api/messageProcessing/board";
import type { ManagerOperationalEvent, ManagerOperationalLog } from "@rabiroute/host-api/manager/operationalLog";
import type { EndpointDeliveryOptions } from "@rabiroute/host-api/agentRequests/endpointDelivery";
import { assertTrustedLanAgentPrincipal } from "@rabiroute/host-api/manager/lanAgentRequestAccess";
import { hasAuthenticatedConnectionRequest } from "@rabiroute/host-api/manager/connectionRequestAccess";
import { isLoopbackRemoteAddress } from "@rabiroute/host-api/manager/webguiLanAccess";
import type { RabiLinkAgentPrincipal } from "@rabiroute/host-api/manager/rabiLinkAgentDevices";
import { sourceScopedAgentDeliveryId } from "@rabiroute/host-api/agentRequests/endpointDelivery";
import { agentDeliverySourceForParty } from "@rabiroute/host-api/agentRequests/endpoint";
import { callerAgentDeliveryId } from "@rabiroute/host-api/agentRequests/requestValidation";
import type { CallerCreationLookup } from "@rabiroute/host-api/callerCreationMetadata";
import type { PeerCallerSource } from "@rabiroute/host-api/manager/peerAgentEndpointBridge";

export type AgentThreadControlRoutesContext = {
  readCallerCreation?: (callerKey: string) => CallerCreationLookup;
  forwardPeerReply?: (request: AgentThreadRequest, guard: () => void) => Promise<AgentThreadRequestResult | undefined>;
  forwardPeerCallerLookup?: (callerId: string, source: PeerCallerSource, guard: () => void) => Promise<{ status: number; body: Record<string, unknown> } | undefined>;
  getTrustedRemoteSource?: (request: http.IncomingMessage) => AgentThreadRemoteSource | undefined;
  getTrustedDeviceSource?: (request: http.IncomingMessage) => RabiLinkAgentPrincipal | undefined;
  assertCurrent?: () => void;
  agentRequests: AgentRequestStore;
  messageProcessingBoard: Pick<MessageProcessingBoardStore, "submitOutcome" | "recordHandoffReturned">;
  applyManagedAgentThreadDefaults: (request: AgentThreadRequest) => AgentThreadRequest;
  agentThreadRequestOptions: (
    request: AgentThreadRequest,
    extra?: Partial<AgentThreadRequestOptions>
  ) => AgentThreadRequestOptions;
  readEndpointDeliveryOptions?: (
    remoteSource: AgentThreadRemoteSource | undefined,
    requestAuthority: () => void,
    deviceSource?: RabiLinkAgentPrincipal
  ) => EndpointDeliveryOptions | undefined;
  handleAgentThreadRequest: (
    request: AgentThreadRequest,
    options: AgentThreadRequestOptions,
    trustedDeviceSource?: RabiLinkAgentPrincipal
  ) => Promise<AgentThreadRequestResult>;
  agentThreadRequestFailureData: (
    error: unknown,
    request?: Pick<AgentThreadRequest, "action" | "sourceAgentType">
  ) => Record<string, unknown>;
  setMessageProcessingPlanBaseline: (
    requirement: MessageProcessingRequirement,
    roleId?: string,
    planId?: string
  ) => void;
  publishManagerEvent: (eventType: string, data: unknown) => void;
  operationalLog: Pick<ManagerOperationalLog, "record">;
  operationalError: (error: unknown) => ManagerOperationalEvent["error"];
};

export type AgentThreadControlResult = { status: number; body: Record<string, unknown>; mutationOutcome?: "unknown" };

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

async function handleAgentThreadBody(
  body: AgentThreadRequest,
  context: AgentThreadControlRoutesContext,
  remoteSource?: AgentThreadRemoteSource,
  requestAuthority?: () => void,
  trustedDeviceSource?: RabiLinkAgentPrincipal,
  requestSignal?: AbortSignal,
  directWebChat = false,
  localSourceSession?: AgentThreadRequestOptions["localSourceSession"]
): Promise<AgentThreadControlResult> {
  // Capture only caller-selected execution fields before Route defaults are applied.
  // The request body cannot supply this internal snapshot itself.
  const callerExecutionOptions = Object.freeze(Object.fromEntries(
    (["cwd", "model", "reasoningEffort", "sandbox", "deliveryMode", "dshDeliveryMode", "codexDeliveryMode", "workbuddyDeliveryMode"] as const)
      .filter(field => Object.prototype.hasOwnProperty.call(body, field))
      .map(field => [field, body[field]])
  )) as NonNullable<AgentThreadRequestOptions["callerExecutionOptions"]>;
  const managedBody = directWebChat ? body : context.applyManagedAgentThreadDefaults(body);
  try {
    const result = await context.handleAgentThreadRequest(
      managedBody,
      context.agentThreadRequestOptions(managedBody, {
        remoteSource, requestAuthority, callerExecutionOptions, localSourceSession,
        ...(body.action === "read" && body.history ? { requestSignal } : {}),
        agentRequests: context.agentRequests,
        onMessageProcessingHandoff: (event) => {
          requestAuthority?.();
          const item = context.messageProcessingBoard.submitOutcome(event.requirementId, {
            decision: "handoff",
            decidedByThreadId: event.sourceThreadId,
            targetAgentType: event.targetAgentType,
            targetThreadId: event.targetThreadId,
            planId: event.planId,
            planTitle: event.planTitle
          });
          context.setMessageProcessingPlanBaseline(item, item.source.roleId, event.planId);
          context.publishManagerEvent("message_processing_board_changed", {
            requirementId: item.id,
            status: item.status
          });
        }
      }),
      trustedDeviceSource
    );

    try { requestAuthority?.(); }
    catch (error) {
      if (managedBody.action !== "list" && managedBody.action !== "read" && error && typeof error === "object") Object.assign(error, { uncertain: true });
      throw error;
    }
    const communication = result.data.communication && typeof result.data.communication === "object"
      ? result.data.communication as Record<string, unknown>
      : undefined;
    const repliedRequestId = String(communication?.inReplyToRequestId || "").trim();
    let handoffReturnWarning = "";
    if (repliedRequestId) {
      try {
        const repliedRequest = context.agentRequests.get(repliedRequestId);
        if (repliedRequest?.status === "responded" && repliedRequest.messageProcessingRequirementId) {
          const item = context.messageProcessingBoard.recordHandoffReturned(
            repliedRequest.messageProcessingRequirementId,
            repliedRequest.target.threadId
          );
          context.publishManagerEvent("message_processing_board_changed", {
            requirementId: item.id,
            status: item.status
          });
        }
      } catch (error) {
        handoffReturnWarning = `Agent response tracking could not resume the message-processing publisher: ${errorMessage(error)}`;
        context.operationalLog.record("warn", "agent_response_handoff_return_failed", {
          result: "tracking_failed", requestId: repliedRequestId, error: context.operationalError(error)
        });
      }
    }

    if (communication) context.publishManagerEvent("agent_requests_changed", communication);
    if (handoffReturnWarning) {
      result.data.ok = false;
      if (result.data.status === "delivered" || result.data.status === "delivered_tracking_failed") result.data.status = "delivered_tracking_failed";
      result.data.warning = [String(result.data.warning || "").trim(), handoffReturnWarning]
        .filter(Boolean)
        .join(" ");
      result.data.handoffReturn = {
        status: "tracking_failed",
        error: {
          stage: "message_processing_return_tracking",
          message: handoffReturnWarning,
          retryable: true
        }
      };
    }

    return { status: result.statusCode, body: { code: result.data.ok === false ? -1 : 0, ...result.data } };
  } catch (error) {
    const unavailable = ["AGENT_REQUEST_STORE_UNAVAILABLE", "AGENT_REQUEST_COMMIT_UNKNOWN"].includes(String((error as { code?: unknown })?.code));
    const unknown = unavailable && (error as { commitState?: string }).commitState === "unknown";
    const failure = context.agentThreadRequestFailureData(error, managedBody);
    const detail = failure.error as { stage?: string; retryable?: boolean } | undefined;
    const targetUnavailable = detail?.stage === "target_verification" && detail.retryable === true;
    return { status: unavailable || targetUnavailable ? 503 : 400, ...(unknown ? { mutationOutcome: "unknown" as const } : {}),
      body: { code: -1, ...failure, ...((error as { uncertain?: boolean })?.uncertain || unknown ? { uncertain: true } : {}) } };
  }
}

export function agentThreadBodyFailure(error: unknown): AgentThreadControlResult {
  const unavailable = ["AGENT_REQUEST_STORE_UNAVAILABLE", "AGENT_REQUEST_COMMIT_UNKNOWN"].includes(String((error as { code?: unknown })?.code));
  const unknown = unavailable && (error as { commitState?: string }).commitState === "unknown";
  return { status: unavailable ? 503 : 400, ...(unknown ? { mutationOutcome: "unknown" as const } : {}),
    body: { code: -1, status: "failed", message: errorMessage(error), error: { stage: unavailable ? "request_store" : "request_body", message: errorMessage(error), retryable: false,
      ...(unavailable ? { code: (error as { code: string }).code, commitState: unknown ? "unknown" : "not_started" } : {}) },
    ...((error as { uncertain?: boolean })?.uncertain || unknown ? { uncertain: true } : {}) } };
}

/** Business orchestration only; HTTP decoding, tracking and discovery belong to executable registration. */
export function createAgentThreadControlOwner(context: AgentThreadControlRoutesContext) {
  return Object.freeze({
    prepare(request: http.IncomingMessage, signal?: AbortSignal) {
      const remote = context.getTrustedRemoteSource?.(request), device = context.getTrustedDeviceSource?.(request);
      const connectionSource = remote ? Object.freeze({ ...remote }) : undefined;
      const devicePrincipal = device ? Object.freeze({ ...device }) : undefined;
      const provider = request.headers["x-rabiroute-agent-type"], sessionId = request.headers["x-rabiroute-session-id"];
      const local = !connectionSource && !devicePrincipal && isLoopbackRemoteAddress(request.socket.remoteAddress);
      const fence = () => {
        context.assertCurrent?.(); signal?.throwIfAborted();
        assertTrustedLanAgentPrincipal(request); hasAuthenticatedConnectionRequest(request);
      };
      fence();
      return Object.freeze({
        async lookupCallerDelivery(callerId: string, source: PeerCallerSource = {}): Promise<AgentThreadControlResult> {
          fence();
          const forwarded = await context.forwardPeerCallerLookup?.(callerId, source, fence);
          if (forwarded) return forwarded;
          const id = callerAgentDeliveryId(callerId);
          if (!id) return { status: 400, body: { code: -1, message: "A valid stable caller delivery ID is required." } };
          const sourceThreadId = source.sourceThreadId ?? connectionSource?.sessionId;
          const messageSource = source.messageSource ?? (connectionSource?.provider && sourceThreadId
            ? { type: "agent" as const, agentAdapter: connectionSource.provider, sessionId: sourceThreadId, sessionName: connectionSource.sessionName || sourceThreadId }
            : undefined);
          const effectiveRemote = connectionSource ? { ...connectionSource, sessionId: sourceThreadId! } : undefined;
          const endpointOptions = context.readEndpointDeliveryOptions?.(effectiveRemote, fence, devicePrincipal?.deviceOwner ? devicePrincipal : undefined);
          if (!endpointOptions) return { status: 503, body: { code: -1, message: "The original delivery owner is unavailable." } };
          const endpoint = agentDeliverySourceForParty(await endpointOptions.resolveSource({ action: "read", ...source,
            sourceThreadId, sourceAgentType: source.sourceAgentType ?? "agent", messageSource }));
          fence();
          if (!endpoint) return { status: 400, body: { code: -1, message: "Source connection coordinates are missing from the delivery record." } };
          const deliveryId = sourceScopedAgentDeliveryId(endpoint, id);
          let creation: CallerCreationLookup;
          try {
            fence();
            creation = context.readCallerCreation?.(deliveryId) ?? { available: false, errorCode: "CREATION_EVIDENCE_UNAVAILABLE" };
          } catch {
            creation = { available: false, errorCode: "CREATION_EVIDENCE_UNAVAILABLE" };
          }
          fence();
          const creationRepair = "The creation resource and prompt delivery resource are separate. Inspect creation.state and intentHash; creation.available=false means its evidence could not be read. "
            + "canSubmitSameIntent describes only the prompt delivery reservation; preserve the same complete frozen create intent and caller ID. Do not change keys, create another task or automatically replay content.";
          let delivery: Awaited<ReturnType<AgentRequestStore["readCallerEndpointDelivery"]>>;
          try { delivery = await context.agentRequests.readCallerEndpointDelivery(endpoint, id); fence(); }
          catch (error) {
            fence();
            if (["AGENT_DELIVERY_RESERVATION_EXISTS", "AGENT_DELIVERY_ID_CONFLICT"].includes(String((error as { code?: unknown })?.code))) return { status: 409, body: {
              code: -1, errorCode: "DELIVERY_EVIDENCE_UNAVAILABLE", canSubmitSameIntent: false, creation, repair: creationRepair,
              message: "Original caller delivery evidence is reserved, damaged or ambiguous. Preserve its ID and inspect the original receipts." } };
            if (!["AGENT_REQUEST_STORE_UNAVAILABLE", "AGENT_REQUEST_COMMIT_UNKNOWN"].includes(String((error as { code?: unknown })?.code))) throw error;
            return { status: 503, body: { code: -1, errorCode: "DELIVERY_EVIDENCE_UNAVAILABLE", canSubmitSameIntent: false, creation, repair: creationRepair,
              message: "The original delivery store cannot prove absence. Preserve the original ID until its evidence is restored." } };
          }
          if (!delivery) {
            try {
              const intake = endpointOptions.readPeerIntake?.(deliveryId);
              fence();
              if (intake) return { status: 200, body: { code: 0, creation, repair: creationRepair, data: {
                deliveryId, state: intake.state === "blocked" || intake.state === "cancelled" ? intake.state : "queued", canSubmitSameIntent: false,
                intake: { attemptCount: intake.attempts, errorCode: intake.error, nextAttemptAt: intake.nextAttemptAt, diagnosis: intake.receipt }
              } } };
            } catch {
              fence();
              return { status: 503, body: { code: -1, errorCode: "DELIVERY_EVIDENCE_UNAVAILABLE", canSubmitSameIntent: false, creation, repair: creationRepair,
                message: "The peer delivery intake could not be read. Keep the original ID and query it again." } };
            }
            if (context.agentRequests.hasEndpointDeliveryReservation(deliveryId)) return { status: 409, body: {
              code: -1, errorCode: "DELIVERY_EVIDENCE_UNAVAILABLE", canSubmitSameIntent: false, creation, repair: creationRepair,
              message: "The original delivery is reserved but its evidence cannot currently be read. Preserve its ID; do not submit another prompt." } };
            if (!context.agentRequests.getEndpointDeliveryEvidenceStatus().available) return { status: 503, body: {
              code: -1, errorCode: "DELIVERY_EVIDENCE_UNAVAILABLE", canSubmitSameIntent: false, creation, repair: creationRepair,
              message: "The original delivery store cannot prove absence. Preserve the original ID until its evidence is restored." } };
            return { status: 404, body: { code: -1, errorCode: "DELIVERY_NOT_RESERVED", canSubmitSameIntent: true, creation, repair: creationRepair,
              message: "No prompt delivery reservation exists for this authenticated source and caller ID. This does not establish whether a creation intent is reserved; inspect creation separately." } };
          }
          fence();
          return { status: 200, body: { code: 0, creation, repair: creationRepair, data: { deliveryId: delivery.deliveryId, state: delivery.state,
            detailPath: `/api/agent/deliveries/${encodeURIComponent(delivery.deliveryId)}`,
            canSubmitSameIntent: delivery.state === "prepared" && delivery.executionOptions.workbuddyDeliveryMode !== "steer",
            ...(delivery.receipt ? { receipt: delivery.receipt } : {}) } } };
        },
        async execute(body: AgentThreadRequest, directWebChat = false): Promise<AgentThreadControlResult> {
          const sourceEvent = body.action === "send" || (body.action === "create" && Boolean(body.prompt));
          let localSource: AgentThreadRequestOptions["localSourceSession"];
          if (local && sourceEvent && !directWebChat) {
            if (typeof provider === "string" && typeof sessionId === "string") localSource = { provider, sessionId };
            else if (typeof body.sourceThreadId === "string") localSource = {
              provider: typeof body.sourceAgentType === "string" && body.sourceAgentType !== "agent" ? body.sourceAgentType : "codex",
              sessionId: body.sourceThreadId, lookupRequired: true
            };
          }
          const deviceSource = devicePrincipal?.deviceOwner ? devicePrincipal : undefined;
          const declaredSource = body.messageSource?.type === "agent" || body.messageSource?.type === "agent_hook"
            ? body.messageSource : body.messageSource?.type === "plan" ? body.messageSource.sourceAgent : undefined;
          const remoteSource = connectionSource && sourceEvent ? { ...connectionSource,
            provider: declaredSource?.agentAdapter || connectionSource.provider,
            sessionId: body.sourceThreadId || declaredSource?.sessionId || connectionSource.sessionId,
            sessionName: declaredSource?.sessionName || connectionSource.sessionName,
            ...(declaredSource?.workspace ? { workspace: declaredSource.workspace } : {})
          } : connectionSource;
          const invocationBody: AgentThreadRequest = sourceEvent && remoteSource?.provider && remoteSource.sessionId ? {
            ...body, sourceThreadId: remoteSource.sessionId, sourceAgentType: body.sourceAgentType ?? "agent",
            messageSource: body.messageSource ?? { type: "agent", agentAdapter: remoteSource.provider,
              sessionId: remoteSource.sessionId, sessionName: remoteSource.sessionName || remoteSource.sessionId, workspace: remoteSource.workspace }
          } : body;
          try {
            fence();
            const forwarded = await context.forwardPeerReply?.(invocationBody, fence);
            if (forwarded) return { status: forwarded.statusCode, body: forwarded.data };
            const result = await handleAgentThreadBody(invocationBody, context, remoteSource, fence, deviceSource, signal, directWebChat,
              localSource);
            try { fence(); }
            catch (error) {
              if (body.action !== "list" && body.action !== "read" && error && typeof error === "object") Object.assign(error, { uncertain: true });
              throw error;
            }
            return result;
          } catch (error) { return agentThreadBodyFailure(error); }
        }
      });
    }
  });
}
export type AgentThreadControlOwner = ReturnType<typeof createAgentThreadControlOwner>;
