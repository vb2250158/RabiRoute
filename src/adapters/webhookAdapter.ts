import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { config } from "../config.js";
import { forwardMessage, forwardMessageAndWait, recordMessageContextOnly } from "../forwarding.js";
import { appendAdapterLog, appendVoiceTranscriptEventForAdapter, type VoiceTranscriptEventRecord } from "../history.js";
import { isRabiLinkRecordFirstSource, recordRabiLinkVoiceObservation } from "../rabilinkObservationRecorder.js";
import type { ForwardRouteKind } from "../routing/types.js";
import type { GatewayMessageAdapterType, MessageAdapter, MessageAdapterDispose, MessageAdapterType } from "./messageAdapter.js";
import { createWebhookHttpOwner, createWebhookRequestProducer, type WebhookHttpReply } from "./webhookHttpOwner.js";
import { createWebhookNativeOperations, webhookListenerBinding } from "./webhookNativeOperations.js";
import { getGatewayListenerRuntime } from "../runtime/gatewayListenerRuntime.js";
import type { ManagerApiOperationsService } from "../manager/apiOperationContract.js";
import type { ApiExternalListenerPublication, ApiExternalListenerRegistration } from "../manager/apiExternalListenerBinding.js";

export type WebhookPayload = {
  type?: string;
  source?: string;
  sender?: string;
  context?: string;
  sourceDeviceId?: string;
  sourceDeviceName?: string;
  sourceDeviceKind?: string;
  transport?: string;
  sourceArea?: string;
  deviceId?: string;
  deviceName?: string;
  area?: string;
  sessionId?: string;
  routeProfileId?: string;
  identityNamespace?: string;
  senderStableId?: string;
  configurationRequested?: boolean;
  text?: string;
  message?: string;
  content?: string;
  query?: string;
  prompt?: string;
  input?: string;
  question?: string;
  data?: unknown;
  messages?: unknown;
  id?: string;
  messageId?: string;
  time?: number;
  startedAt?: string;
  endedAt?: string;
  durationSeconds?: number;
  peak?: number;
  speaker_id?: string;
  speakerId?: string;
  speaker_name?: string;
  speakerName?: string;
  speaker_kind?: string;
  speakerKind?: string;
  speaker_confidence?: number;
  speakerConfidence?: number;
  speaker_decision?: string;
  speakerDecision?: string;
  sourceHostId?: string;
  sourceHostName?: string;
  voiceprintId?: string;
  segments?: unknown[];
};

type GatewayStatus = {
  pid?: number;
  updatedAt?: string;
  gatewayGenerationId?: string;
  messageAdapters?: Record<string, {
    type?: MessageAdapterType;
    status?: "running" | "error" | "disabled";
    message?: string;
    updatedAt?: string;
    path?: string;
    port?: number;
    lastEventAt?: string;
    eventCount?: number;
    listenerReady?: boolean;
    listenerLeaseId?: string;
    gatewayGenerationId?: string;
    relayUrl?: string;
    relayDeviceId?: string;
    relayWorker?: "connecting" | "running" | "disabled" | "error";
  }>;
  webhook?: {
    path?: string;
    port?: number;
    lastEventAt?: string;
    eventCount?: number;
  };
  httpCallbacks?: Record<string, {
    label?: string;
    path?: string;
    port?: number;
    url?: string;
    lastEventAt?: string;
    eventCount?: number;
  }>;
};

export type WebhookAdapterProfile = {
  type: GatewayMessageAdapterType;
  label: string;
  source: string;
  path: string;
  port: number;
  host?: string;
  acceptedTypes: string[];
  routeKind: ForwardRouteKind;
  missingTextMessage: string;
};

type WebhookAdapterListeningContext = {
  webhookPath: string;
  profile: WebhookAdapterProfile;
  server: http.Server;
};

export type WebhookAdapterOptions = {
  apiOperations?: Pick<ManagerApiOperationsService, "registerExternalListener">;
  operationId?(name: string): string;
  publishListener?(publication: ApiExternalListenerPublication | undefined): void;
  readReplies?(url: URL): Record<string, unknown>;
  acceptPayload?(profile: WebhookAdapterProfile, webhookPath: string, payload: WebhookPayload, bodyBytes: number): VoiceTranscriptEventRecord | Promise<VoiceTranscriptEventRecord>;
  acceptedResponse?(record: VoiceTranscriptEventRecord, payload: WebhookPayload): WebhookHttpReply;
  onListening?(context: WebhookAdapterListeningContext): void | MessageAdapterDispose | Promise<void | MessageAdapterDispose>;
};

function gatewayStatusPath(): string {
  return path.join(config.dataDir, "gateway-status.json");
}

function readGatewayStatus(): GatewayStatus {
  if (!fs.existsSync(gatewayStatusPath())) {
    return {};
  }

  try {
    return JSON.parse(fs.readFileSync(gatewayStatusPath(), "utf8")) as GatewayStatus;
  } catch {
    return {};
  }
}

function writeGatewayStatus(nextStatus: GatewayStatus): void {
  fs.mkdirSync(config.dataDir, { recursive: true });
  fs.writeFileSync(gatewayStatusPath(), JSON.stringify(nextStatus, null, 2), "utf8");
}

function patchWebhookStatus(profile: WebhookAdapterProfile, patch: NonNullable<GatewayStatus["webhook"]> & {
  status?: "running" | "error" | "disabled"; message?: string;
  listenerReady?: boolean; listenerLeaseId?: string;
}): void {
  const status = readGatewayStatus();
  const current = status.messageAdapters?.[profile.type] ?? {};
  const shouldKeepGenericWebhook = profile.type === "webhook" || config.messageEndpointTypes.includes("webhook");
  const bindHost = profile.host || "127.0.0.1";
  const host = ["0.0.0.0", "::", "[::]"].includes(bindHost) ? "127.0.0.1"
    : bindHost.includes(":") && !bindHost.startsWith("[") ? `[${bindHost}]` : bindHost;
  const nextCallback = {
    ...status.httpCallbacks?.[profile.type],
    label: profile.label,
    path: patch.path ?? status.httpCallbacks?.[profile.type]?.path,
    port: patch.port ?? status.httpCallbacks?.[profile.type]?.port,
    url: patch.path && patch.port ? `http://${host}:${patch.port}${patch.path}` : status.httpCallbacks?.[profile.type]?.url,
    lastEventAt: patch.lastEventAt ?? status.httpCallbacks?.[profile.type]?.lastEventAt,
    eventCount: patch.eventCount ?? status.httpCallbacks?.[profile.type]?.eventCount
  };
  const nextMessageAdapters: NonNullable<GatewayStatus["messageAdapters"]> = {
    ...status.messageAdapters,
    [profile.type]: {
      ...current,
      type: profile.type,
      status: patch.status ?? "running",
      message: patch.message,
      updatedAt: new Date().toISOString(),
      path: patch.path,
      port: patch.port,
      listenerReady: patch.listenerReady ?? current.listenerReady ?? false,
      listenerLeaseId: patch.listenerLeaseId ?? current.listenerLeaseId,
      gatewayGenerationId: process.env.RABIROUTE_GATEWAY_GENERATION_ID?.trim() ?? "",
      relayUrl: current.relayUrl,
      relayDeviceId: current.relayDeviceId,
      relayWorker: current.relayWorker,
      lastEventAt: patch.lastEventAt,
      eventCount: patch.eventCount
    }
  };
  const nextHttpCallbacks: NonNullable<GatewayStatus["httpCallbacks"]> = {
    ...status.httpCallbacks,
    [profile.type]: nextCallback
  };

  if (!shouldKeepGenericWebhook) {
    delete nextMessageAdapters.webhook;
    delete nextHttpCallbacks.webhook;
  }

  const nextStatus: GatewayStatus = {
    ...status,
    pid: process.pid,
    updatedAt: new Date().toISOString(),
    gatewayGenerationId: process.env.RABIROUTE_GATEWAY_GENERATION_ID?.trim() ?? "",
    messageAdapters: nextMessageAdapters,
    httpCallbacks: nextHttpCallbacks
  };

  if (profile.type === "webhook") {
    nextStatus.webhook = {
      ...status.webhook,
      path: patch.path ?? status.webhook?.path,
      port: patch.port ?? status.webhook?.port,
      lastEventAt: patch.lastEventAt ?? status.webhook?.lastEventAt,
      eventCount: patch.eventCount ?? status.webhook?.eventCount
    };
  } else if (shouldKeepGenericWebhook) {
    nextStatus.webhook = status.webhook;
  } else {
    delete nextStatus.webhook;
  }

  writeGatewayStatus(nextStatus);
}

export function patchRelayStatus(profile: WebhookAdapterProfile, patch: {
  status?: "running" | "error";
  message?: string;
  relayWorker?: "connecting" | "running" | "disabled" | "error";
  relayUrl?: string;
  relayDeviceId?: string;
}): void {
  const status = readGatewayStatus();
  const current = status.messageAdapters?.[profile.type] ?? {};
  writeGatewayStatus({
    ...status,
    messageAdapters: {
      ...status.messageAdapters,
      [profile.type]: {
        ...current,
        type: profile.type,
        status: patch.status ?? current.status ?? "running",
        message: patch.message ?? current.message,
        updatedAt: new Date().toISOString(),
        path: current.path,
        port: current.port,
        lastEventAt: current.lastEventAt,
        eventCount: current.eventCount,
        relayUrl: patch.relayUrl ?? current.relayUrl,
        relayDeviceId: patch.relayDeviceId ?? current.relayDeviceId,
        relayWorker: patch.relayWorker ?? current.relayWorker
      }
    }
  });
}

export function normalizeWebhookPath(rawPath: string): string {
  const trimmed = rawPath.trim() || "/webhook";
  return trimmed.startsWith("/") ? trimmed : `/${trimmed}`;
}

export function stringPayloadField(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

export function nestedTextFromData(data: unknown): string {
  if (!data || typeof data !== "object" || Array.isArray(data)) {
    return "";
  }
  const source = data as Record<string, unknown>;
  return stringPayloadField(source.text)
    || stringPayloadField(source.message)
    || stringPayloadField(source.content)
    || stringPayloadField(source.query)
    || stringPayloadField(source.prompt)
    || stringPayloadField(source.input)
    || stringPayloadField(source.question);
}

function textFromMessages(messages: unknown): string {
  if (!Array.isArray(messages)) {
    return "";
  }
  for (const item of [...messages].reverse()) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const message = item as Record<string, unknown>;
    const text = stringPayloadField(message.content) || stringPayloadField(message.text);
    if (text) return text;
  }
  return "";
}

function textFromPayload(payload: WebhookPayload): string {
  return stringPayloadField(payload.text)
    || stringPayloadField(payload.message)
    || stringPayloadField(payload.content)
    || stringPayloadField(payload.query)
    || stringPayloadField(payload.prompt)
    || stringPayloadField(payload.input)
    || stringPayloadField(payload.question)
    || nestedTextFromData(payload.data)
    || textFromMessages(payload.messages);
}

function recordFromPayload(payload: WebhookPayload, profile: WebhookAdapterProfile): VoiceTranscriptEventRecord | null {
  const rawMessage = textFromPayload(payload);
  if (!rawMessage) {
    return null;
  }

  return {
    time: payload.time ?? Math.floor(Date.now() / 1000),
    rawMessage,
    messageId: payload.messageId ?? payload.id,
    senderName: payload.sender ?? payload.source ?? profile.label,
    adapterType: profile.type,
    identityNamespace: payload.identityNamespace,
    senderStableId: payload.senderStableId,
    source: payload.source ?? payload.sender ?? profile.source,
    speakerId: payload.speakerId ?? payload.speaker_id,
    speakerName: payload.speakerName ?? payload.speaker_name,
    speakerKind: payload.speakerKind ?? payload.speaker_kind,
    speakerConfidence: payload.speakerConfidence ?? payload.speaker_confidence,
    speakerDecision: payload.speakerDecision ?? payload.speaker_decision,
    voiceprintId: payload.voiceprintId,
    sourceDeviceId: payload.sourceDeviceId ?? payload.deviceId,
    sourceDeviceName: payload.sourceDeviceName ?? payload.deviceName,
    sourceDeviceKind: payload.sourceDeviceKind,
    sourceHostId: payload.sourceHostId,
    sourceHostName: payload.sourceHostName,
    transport: payload.transport,
    sourceArea: payload.sourceArea ?? payload.area,
    sessionId: payload.sessionId ?? payload.context,
    routeProfileId: payload.routeProfileId,
    configurationRequested: payload.configurationRequested === true,
    startedAt: payload.startedAt,
    endedAt: payload.endedAt,
    durationSeconds: payload.durationSeconds,
    peak: payload.peak,
    segments: Array.isArray(payload.segments) ? payload.segments as VoiceTranscriptEventRecord["segments"] : undefined
  };
}

export type RabiLinkChatDeliveryStatus = "host_received" | "delivered" | "desktop_unavailable"
  | "agent_unavailable" | "route_unavailable" | "delivery_unconfirmed";

export async function acceptWebhookPayload(
  profile: WebhookAdapterProfile,
  webhookPath: string,
  payload: WebhookPayload,
  bodyBytes: number,
  options: { forward?: boolean; recordFirst?: boolean; trustedSenderIdentity?: boolean; trustedVoiceIdentity?: boolean;
    builtinRabiLinkChat?: boolean; rabiLinkAnswerTarget?: import("../shared/agentDeliveryTarget.js").AgentSessionDestination;
    signal?: AbortSignal;
    onRabiLinkChatStatus?: (status: RabiLinkChatDeliveryStatus, pendingReceiptId?: string) => Promise<void> | void } = {}
): Promise<VoiceTranscriptEventRecord> {
  const eventType = payload.type ?? "voice_transcript";
  appendAdapterLog(profile.type, {
    event: "inbound_request",
    message: textFromPayload(payload).slice(0, 500),
    data: {
      adapterType: profile.type,
      label: profile.label,
      path: webhookPath,
      eventType,
      bodyBytes,
      payload
    }
  });
  if (!profile.acceptedTypes.includes(eventType)) {
    appendAdapterLog(profile.type, {
      level: "warning",
      event: "unsupported_type",
      message: `Unsupported ${profile.label} type: ${eventType}`,
      data: { path: webhookPath, eventType }
    });
    throw new Error(`Unsupported ${profile.label} type`);
  }

  const record = recordFromPayload(payload, profile);
  if (!record) {
    appendAdapterLog(profile.type, {
      level: "warning",
      event: "missing_text",
      message: profile.missingTextMessage,
      data: { path: webhookPath, eventType, payload }
    });
    throw new Error("Missing text");
  }
  if (options.trustedSenderIdentity === true) record.senderIdentityTrusted = true;
  if (options.trustedVoiceIdentity === true) record.voiceIdentityTrusted = true;

  const recordFirst = options.recordFirst ?? isRabiLinkRecordFirstSource(profile.type, record.source);
  if (recordFirst) {
    recordRabiLinkVoiceObservation(record);
  }

  appendVoiceTranscriptEventForAdapter(profile.type, record);
  const status = readGatewayStatus().messageAdapters?.[profile.type];
  patchWebhookStatus(profile, {
    path: webhookPath,
    port: profile.port,
    lastEventAt: new Date().toISOString(),
    eventCount: (status?.eventCount ?? 0) + 1
  });
  if (options.forward !== false && !recordFirst) {
    const templateValues = {
      webhookPath,
      inputAdapter: profile.type,
      voiceSource: record.source,
      configurationRequested: record.configurationRequested ? "true" : undefined
    };
    if (options.builtinRabiLinkChat && options.onRabiLinkChatStatus) {
      await options.onRabiLinkChatStatus("host_received");
      let delivered = false;
      const result = await forwardMessageAndWait(profile.routeKind, record, templateValues, {
        builtinRabiLinkChat: true, signal: options.signal, onRabiLinkChatDelivered: () => { delivered = true; }
      });
      const unavailable = result.adapterOutcomes.find(outcome => outcome.deliveryWasNotStarted);
      await options.onRabiLinkChatStatus(delivered ? "delivered"
        : unavailable ? unavailable.adapter === "codex" ? "desktop_unavailable" : "agent_unavailable"
        : result.sentPacketCount === 0 ? "route_unavailable"
        : "delivery_unconfirmed", delivered ? undefined : result.adapterOutcomes.find(outcome => outcome.pendingReceiptId)?.pendingReceiptId);
    } else if (options.rabiLinkAnswerTarget) {
      const result = await forwardMessageAndWait(profile.routeKind, record, templateValues,
        { builtinRabiLinkChat: true, rabiLinkAnswerTarget: options.rabiLinkAnswerTarget });
      if (result.sentPacketCount === 0 || result.status !== "delivered") {
        throw new Error(result.adapterOutcomes.find(item => item.error)?.error || "The original Agent session could not receive the answer.");
      }
    } else {
      forwardMessage(profile.routeKind, record, templateValues, { builtinRabiLinkChat: options.builtinRabiLinkChat });
    }
  } else {
    await recordMessageContextOnly(profile.routeKind, record);
  }
  appendAdapterLog(profile.type, {
    event: "accepted",
    message: record.rawMessage.slice(0, 500),
    data: {
      adapterType: profile.type,
      label: profile.label,
      path: webhookPath,
      messageId: record.messageId,
      source: record.source,
      sessionId: record.sessionId,
      forwarding: recordFirst || options.forward === false ? "record_only" : "direct"
    }
  });
  return record;
}

export function createWebhookAdapter(profile: WebhookAdapterProfile, options: WebhookAdapterOptions = {}): MessageAdapter {
  return {
    type: profile.type,
    start(startup): Promise<MessageAdapterDispose> {
      // Bound metadata belongs to this activation, never to the saved port preference.
      const activeProfile = { ...profile };
      const webhookPath = normalizeWebhookPath(activeProfile.path);
      patchWebhookStatus(activeProfile, { listenerReady: false, listenerLeaseId: "" });
      let listener: ApiExternalListenerRegistration | undefined;
      const writeReply = (response: http.ServerResponse, reply: WebhookHttpReply) => {
        if (!response.destroyed && !response.writableEnded) response.writeHead(reply.statusCode, reply.headers).end(reply.body);
      };
      const server = http.createServer((request, response) => {
        if (!producer.accepting()) {
          writeReply(response, owner.stopping());
          return;
        }
        const requestUrl = new URL(request.url ?? "/", "http://127.0.0.1");
        if (!listener) { writeReply(response, owner.stopping()); return; }
        if (!listener.handle(request, requestUrl, response)) writeReply(response, owner.rejected(request));
      });
      const producer = createWebhookRequestProducer(server);
      const owner = createWebhookHttpOwner({
        profile: activeProfile, webhookPath, accepting: producer.accepting,
        acceptPayload: (payload, bodyBytes) => (options.acceptPayload ?? acceptWebhookPayload)(activeProfile, webhookPath, payload, bodyBytes),
        acceptedResponse: options.acceptedResponse,
        readReplies: options.readReplies,
        reportRejected(method, url) {
          appendAdapterLog(activeProfile.type, { level: "warning", event: "rejected_request",
            message: `Unsupported ${activeProfile.label} request`, data: { method, url, expectedPath: webhookPath } });
        },
        reportError(message) {
          patchWebhookStatus(activeProfile, {
            status: "error",
            message,
            path: webhookPath,
            port: activeProfile.port
          });
          appendAdapterLog(activeProfile.type, {
            level: "error",
            event: "error",
            message,
            data: {
              path: webhookPath,
              port: activeProfile.port
            }
          });
        }
      });
      let nativeClosing: Promise<void> | undefined;
      const closeNative = () => nativeClosing ??= (async () => {
        let statusFailure: unknown;
        try { patchWebhookStatus(activeProfile, { listenerReady: false }); } catch (error) { statusFailure = error; }
        listener?.stopAccepting();
        let publicationFailure: unknown;
        try { options.publishListener?.(undefined); } catch (error) { publicationFailure = error; }
        const closed = producer.close();
        const settled = await Promise.allSettled([closed, ...(listener ? [listener.dispose()] : [])]);
        const failure = settled.find(result => result.status === "rejected");
        if (failure?.status === "rejected") throw failure.reason;
        if (publicationFailure !== undefined) throw publicationFailure;
        if (statusFailure !== undefined) throw statusFailure;
      })();

      let listeningDispose: MessageAdapterDispose | undefined;
      let cleanupFlight: Promise<void> | undefined;
      const cleanup = () => cleanupFlight ??= (async () => {
        const disposeErrors: unknown[] = [];
        try { await closeNative(); } catch (error) { disposeErrors.push(error); }
        try { await listeningDispose?.(); } catch (error) { disposeErrors.push(error); }
        if (disposeErrors.length === 1) throw disposeErrors[0];
        if (disposeErrors.length > 1) throw new AggregateError(disposeErrors, `${activeProfile.label} cleanup failed.`);
      })();
      startup?.onFailure(cleanup);

      const host = activeProfile.host || "127.0.0.1";
      return new Promise<MessageAdapterDispose>((resolve, reject) => {
        let startupSettled = false;

        const reportServerError = (error: Error) => {
          const message = error.message;
          try {
            patchWebhookStatus(activeProfile, {
              status: "error",
              message,
              path: webhookPath,
              port: activeProfile.port,
              listenerReady: false
            });
          } catch (statusError) {
            console.error(`Failed to update ${activeProfile.label} status`, statusError);
          }
          try {
            appendAdapterLog(activeProfile.type, {
              level: "error",
              event: startupSettled ? "server_error" : "listen_error",
              message,
              data: {
                path: webhookPath,
                port: activeProfile.port,
                host
              }
            });
          } catch (logError) {
            console.error(`Failed to append ${activeProfile.label} error log`, logError);
          }
        };

        const onStartupError = (error: Error) => {
          reportServerError(error);
          if (startupSettled) return;
          startupSettled = true;
          void cleanup().then(() => reject(error), () => reject(error));
        };

        server.once("error", onStartupError);
        server.listen(activeProfile.port, host, async () => {
          if (startupSettled) return;
          server.off("error", onStartupError);
          server.on("error", reportServerError);
          try {
            const address = server.address();
            if (!address || typeof address === "string") throw new Error("Webhook listener has no bound TCP address.");
            activeProfile.port = address.port;
            const gateway = options.apiOperations ? undefined : getGatewayListenerRuntime();
            const operationId = (name: string) => options.operationId?.(`webhook.${activeProfile.type}.${name}`)
              ?? gateway?.operationId(`webhook.${activeProfile.type}.${name}`) ?? `webhook.${activeProfile.type}.${address.port}.${name}`;
            const definition = webhookListenerBinding(activeProfile, address.port, operationId("listener"));
            listener = options.apiOperations ? options.apiOperations.registerExternalListener(definition)
              : gateway!.registerExternalListener(operationId("owner"), definition);
            listener.registerHttpProxies(createWebhookNativeOperations({ profile: activeProfile, webhookPath, replies: Boolean(options.readReplies), owner, producer, operationId }));
            options.publishListener?.(listener.publication());
            patchWebhookStatus(activeProfile, {
              status: "running",
              message: `${activeProfile.label} 消息端已启动。`,
              path: webhookPath,
              port: activeProfile.port,
              listenerReady: true,
              listenerLeaseId: listener.binding.leaseId
            });
            const acquiredDispose = await options.onListening?.({ webhookPath, profile: activeProfile, server });
            if (typeof acquiredDispose === "function") listeningDispose = acquiredDispose;
            const url = `http://${host}:${activeProfile.port}${webhookPath}`;
            appendAdapterLog(activeProfile.type, {
              event: "listening",
              message: `${activeProfile.label} listening on ${url}`,
              data: {
                path: webhookPath,
                port: activeProfile.port,
                host,
                url
              }
            });
            console.log(`RabiRoute ${activeProfile.label} adapter listening on ${url}`);
            startupSettled = true;
            let disposeFlight: Promise<void> | undefined;
            resolve(() => disposeFlight ??= (async () => {
              server.off("error", reportServerError);
              try { await cleanup(); }
              finally {
                patchWebhookStatus(activeProfile, {
                  status: "disabled",
                  message: `${activeProfile.label} 消息端已停止。`,
                  path: webhookPath,
                  port: activeProfile.port
                });
              }
            })());
          } catch (error) {
            startupSettled = true;
            server.off("error", reportServerError);
            await cleanup().catch(() => {});
            const startupError = error instanceof Error ? error : new Error(String(error));
            reportServerError(startupError);
            reject(startupError);
          }
        });
      });
    }
  };
}
