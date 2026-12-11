import fs from "node:fs";
import path from "node:path";
import { config } from "@rabiroute/host-api/config";
import { forwardMessageWithCompletion, recordMessageContextOnly } from "@rabiroute/host-api/forwarding";
import { appendAdapterLogToDir, type EndpointMessageRecord } from "@rabiroute/host-api/history";
import { recordDataMutationAudit } from "@rabiroute/host-api/observability/dataMutationAudit";
import type { ForwardTemplateValues } from "@rabiroute/host-api/routing/types";
import type { MessageAdapter, MessageAdapterDispose } from "@rabiroute/host-api/adapters/messageAdapter";
import {
  assertMatrixEndpoint,
  createMatrixDeduplicator,
  loginMatrixWithPassword,
  normalizeMatrixError,
  normalizeMatrixHomeserver,
  repliedEventIdFromMatrixEvent,
  requestMatrixSync,
  sessionKeyFromMatrixRoom,
  textFromMatrixEvent,
  type MatrixEndpoint,
  type MatrixIncomingEvent,
  type MatrixSyncResult
} from "../matrix.js";
import { matrixEndpointFromConfig } from "../matrixVariant.js";

type GatewayStatus = {
  messageAdapters?: Record<string, Record<string, unknown>>;
  matrix?: Record<string, unknown>;
};

function gatewayStatusPath(dataDir: string): string {
  return path.join(dataDir, "gateway-status.json");
}

function readGatewayStatus(dataDir = config.dataDir): GatewayStatus {
  const statusPath = gatewayStatusPath(dataDir);
  if (!fs.existsSync(statusPath)) {
    return {};
  }

  try {
    return JSON.parse(fs.readFileSync(statusPath, "utf8")) as GatewayStatus;
  } catch {
    return {};
  }
}

function writeGatewayStatus(nextStatus: GatewayStatus, dataDir = config.dataDir): void {
  const statusPath = gatewayStatusPath(dataDir);
  try {
    fs.mkdirSync(dataDir, { recursive: true });
    fs.writeFileSync(statusPath, JSON.stringify(nextStatus, null, 2), "utf8");
    recordDataMutationAudit({ group: "gateway", event: "matrix_adapter_status_committed", owner: "matrix-adapter", action: "write-runtime-status", target: { type: "message-adapter", id: "matrix" }, dataSource: { kind: "runtime", id: "gateway-status" }, outcome: "committed" });
  } catch (error) {
    recordDataMutationAudit({ level: "error", group: "gateway", event: "matrix_adapter_status_write_failed", owner: "matrix-adapter", action: "write-runtime-status", target: { type: "message-adapter", id: "matrix" }, dataSource: { kind: "runtime", id: "gateway-status" }, outcome: "failed", error });
    throw error;
  }
}

function patchMatrixStatus(patch: Record<string, unknown>, dataDir = config.dataDir, now = new Date()): void {
  const status = readGatewayStatus(dataDir);
  const current = status.messageAdapters?.matrix ?? {};
  const next = {
    ...current,
    ...patch,
    type: "matrix",
    updatedAt: now.toISOString()
  };
  writeGatewayStatus({
    ...status,
    matrix: {
      ...status.matrix,
      ...next
    },
    messageAdapters: {
      ...status.messageAdapters,
      matrix: next
    }
  }, dataDir);
}

function normalizeEndpoint(endpoint: MatrixEndpoint): MatrixEndpoint {
  return {
    homeserverUrl: normalizeMatrixHomeserver(endpoint.homeserverUrl),
    accessToken: (endpoint.accessToken ?? "").trim(),
    password: (endpoint.password ?? "").trim(),
    userId: (endpoint.userId ?? "").trim()
  };
}

function isAbortError(error: unknown): boolean {
  return Boolean(error && typeof error === "object" && (error as { name?: unknown }).name === "AbortError");
}

function abortableSleep(milliseconds: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.resolve();
  return new Promise<void>(resolve => {
    const finish = (): void => {
      clearTimeout(timer);
      signal.removeEventListener("abort", finish);
      resolve();
    };
    const timer = setTimeout(finish, milliseconds);
    signal.addEventListener("abort", finish, { once: true });
  });
}

/**
 * Builds the host record for one Matrix event.
 *
 * `event_id` is the platform idempotency key; a reused timeline event after a
 * reconnect must never reach the Agent twice. Self echoes stay in the record so
 * the conversation keeps its own outgoing context without waking an Agent.
 */
export function recordFromMatrixEvent(incoming: MatrixIncomingEvent, matrixUserId: string, now: Date): EndpointMessageRecord {
  const event = incoming.event;
  const content = event.content && typeof event.content === "object" ? event.content as Record<string, unknown> : {};
  const msgtype = typeof content.msgtype === "string" ? content.msgtype : "";
  const sender = typeof event.sender === "string" ? event.sender : "";
  const roomId = incoming.roomId || (typeof event.room_id === "string" ? event.room_id : "");
  const eventId = typeof event.event_id === "string" ? event.event_id : "";
  const origin = typeof event.origin_server_ts === "number" && Number.isFinite(event.origin_server_ts)
    ? Math.floor(event.origin_server_ts / 1000)
    : Math.floor(now.getTime() / 1000);
  const text = textFromMatrixEvent(event).trim();
  return {
    time: origin,
    adapterType: "matrix",
    endpointType: "matrix",
    instanceId: matrixUserId || undefined,
    rawMessage: text || `[${msgtype || "消息"}]`,
    messageId: eventId || `matrix-${now.getTime()}`,
    conversationId: sessionKeyFromMatrixRoom(roomId),
    chatId: roomId,
    groupId: roomId,
    userId: sender,
    senderId: sender,
    senderStableId: sender,
    senderIdentityTrusted: true,
    senderName: sender,
    identityNamespace: matrixUserId ? `user:${matrixUserId}` : undefined,
    messageType: msgtype,
    repliedMessageId: repliedEventIdFromMatrixEvent(event),
    isSelf: Boolean(matrixUserId && sender === matrixUserId),
    segments: [content],
    botUserId: matrixUserId || undefined,
    raw: event
  };
}

export type MatrixRecordDisposition = "forwarded" | "record_only";

/**
 * Keeps endpoint recording independent from Agent delivery. Own messages stay
 * conversation evidence without waking an Agent; ordinary messages continue
 * through the generic `endpoint_message` route kind.
 */
export async function dispatchMatrixRecord(
  record: EndpointMessageRecord,
  values: ForwardTemplateValues,
  handlers: {
    forward?: (...args: Parameters<typeof forwardMessageWithCompletion>) => unknown;
    recordOnly?: typeof recordMessageContextOnly;
  } = {}
): Promise<MatrixRecordDisposition> {
  if (record.isSelf) {
    await (handlers.recordOnly ?? recordMessageContextOnly)("endpoint_message", record);
    return "record_only";
  }
  await (handlers.forward ?? forwardMessageWithCompletion)("endpoint_message", record, values);
  return "forwarded";
}

export type MatrixAdapterDependencies = {
  endpoint?: () => MatrixEndpoint;
  dataDir?: () => string;
  memoryDataDir?: () => string;
  now?: () => Date;
  sleep?: (milliseconds: number, signal: AbortSignal) => Promise<void>;
  requestSync?: typeof requestMatrixSync;
  login?: typeof loginMatrixWithPassword;
  dispatchHandlers?: Parameters<typeof dispatchMatrixRecord>[2];
  dedupeLimit?: number;
};

type MatrixLifecycle = {
  active: boolean;
  dataDir(): string;
  memoryDataDir(): string;
  now(): Date;
  sleep(milliseconds: number, signal: AbortSignal): Promise<void>;
};

function appendMatrixRuntimeLog(
  lifecycle: Pick<MatrixLifecycle, "dataDir">,
  record: Parameters<typeof appendAdapterLogToDir>[1]
): void {
  appendAdapterLogToDir("matrix", record, lifecycle.dataDir());
}

export function createMatrixAdapter(dependencies: MatrixAdapterDependencies = {}): MessageAdapter {
  return {
    type: "matrix",
    start(startup) {
      const lifecycle: MatrixLifecycle = {
        active: true,
        dataDir: dependencies.dataDir ?? (() => config.dataDir),
        memoryDataDir: dependencies.memoryDataDir ?? (() => config.memoryDataDir),
        now: dependencies.now ?? (() => new Date()),
        sleep: dependencies.sleep ?? abortableSleep
      };
      const configured = dependencies.endpoint?.();
      // The variant module owns the one config reader so sends and sync agree.
      const endpoint = configured ? normalizeEndpoint(configured) : matrixEndpointFromConfig();
      try {
        assertMatrixEndpoint(endpoint);
      } catch (error) {
        lifecycle.active = false;
        const message = `Matrix 消息端配置不完整，${normalizeMatrixError(error)}`;
        patchMatrixStatus({ status: "error", connected: false, authenticated: false, message, lastError: message }, lifecycle.dataDir(), lifecycle.now());
        try { appendMatrixRuntimeLog(lifecycle, { level: "error", event: "missing_config", message }); }
        catch (logError) { console.error("Matrix 配置错误日志写入失败", logError); }
        console.error(message);
        return () => {};
      }

      const abort = new AbortController();
      const pending = new Set<Promise<MatrixRecordDisposition>>();
      const dedupe = createMatrixDeduplicator(dependencies.dedupeLimit);
      const startupSignal = startup?.signal;
      let closing: Promise<void> | undefined;
      // Register cleanup before any request so a failed start always releases the same resources.
      const closeTransport = () => closing ??= (async () => {
        lifecycle.active = false;
        abort.abort();
        await Promise.allSettled([...pending]);
      })();
      startup?.onFailure(closeTransport);
      const onStartupAbort = (): void => { void closeTransport(); };
      startupSignal?.addEventListener("abort", onStartupAbort, { once: true });

      const handleIncoming = (incoming: MatrixIncomingEvent): void => {
        if (!lifecycle.active) return;
        if (incoming.event.type !== "m.room.message") return;
        const record = recordFromMatrixEvent(incoming, endpoint.userId, lifecycle.now());
        if (!dedupe.admit(String(record.messageId))) return;
        try {
          appendMatrixRuntimeLog(lifecycle, {
            event: "inbound_message",
            message: record.rawMessage.slice(0, 500),
            data: {
              messageId: record.messageId,
              roomId: record.chatId,
              senderId: record.senderId,
              messageType: record.messageType,
              isSelf: record.isSelf
            }
          });
        } catch (logError) {
          console.error("Matrix 入站日志写入失败", logError);
        }
        const current = readGatewayStatus(lifecycle.dataDir()).messageAdapters?.matrix as Record<string, unknown> | undefined;
        patchMatrixStatus({
          status: "ready",
          connected: true,
          authenticated: true,
          lastMessageAt: lifecycle.now().toISOString(),
          messageCount: Number(current?.messageCount ?? 0) + 1
        }, lifecycle.dataDir(), lifecycle.now());
        const admitted = dispatchMatrixRecord(record, {
          matrixRoomId: record.chatId,
          matrixEventId: record.messageId,
          matrixSenderId: record.senderId,
          matrixMessageType: record.messageType,
          repliedMessageId: record.repliedMessageId
        }, dependencies.dispatchHandlers);
        pending.add(admitted);
        void admitted.then(() => {
          pending.delete(admitted);
        }, error => {
          pending.delete(admitted);
          try { appendMatrixRuntimeLog(lifecycle, { level: "error", event: "record_context_failed", message: normalizeMatrixError(error) }); }
          catch (logError) { console.error("Matrix 路由错误记录失败", logError); }
        });
      };

      const run = async (): Promise<void> => {
        let accessToken = endpoint.accessToken;
        if (!accessToken) {
          // The password is only exchanged for a token; the token stays in memory.
          const login = await (dependencies.login ?? loginMatrixWithPassword)(endpoint);
          if (!lifecycle.active) return;
          accessToken = login.accessToken;
          try { appendMatrixRuntimeLog(lifecycle, { event: "authenticated", message: "Matrix 密码登录成功，访问令牌仅保存在内存" }); }
          catch (logError) { console.error("Matrix 登录日志写入失败", logError); }
          patchMatrixStatus({ status: "ready", connected: true, authenticated: true, message: "Matrix 已通过密码登录完成鉴权。", lastError: "" }, lifecycle.dataDir(), lifecycle.now());
        }
        let since: string | undefined;
        let timelineLimit: number | undefined = 20;
        let announced = false;
        while (lifecycle.active) {
          let result: MatrixSyncResult;
          try {
            result = await (dependencies.requestSync ?? requestMatrixSync)({ ...endpoint, accessToken }, {
              ...(since === undefined ? {} : { since }),
              ...(timelineLimit === undefined ? {} : { timelineLimit }),
              timeoutMs: 30000,
              signal: abort.signal
            });
          } catch (error) {
            if (!lifecycle.active || abort.signal.aborted || isAbortError(error)) return;
            const message = normalizeMatrixError(error);
            patchMatrixStatus({ status: "error", connected: false, lastError: message, message }, lifecycle.dataDir(), lifecycle.now());
            try { appendMatrixRuntimeLog(lifecycle, { level: "error", event: "sync_failed", message }); }
            catch (logError) { console.error("Matrix 同步错误日志写入失败", logError); }
            await lifecycle.sleep(3000, abort.signal);
            continue;
          }
          if (!lifecycle.active) return;
          if (result.nextBatch) since = result.nextBatch;
          // The small timeline window only matters for the initial sync.
          timelineLimit = undefined;
          if (!announced) {
            announced = true;
            patchMatrixStatus({ status: "ready", connected: true, authenticated: true, message: "Matrix 已连接并完成鉴权。", lastError: "" }, lifecycle.dataDir(), lifecycle.now());
            try { appendMatrixRuntimeLog(lifecycle, { event: "connected", message: "Matrix sync connected" }); }
            catch (logError) { console.error("Matrix 连接日志写入失败", logError); }
          }
          for (const incoming of result.events) handleIncoming(incoming);
        }
      };

      let disposal: Promise<void> | undefined;
      const dispose: MessageAdapterDispose = () => disposal ??= (async () => {
        try {
          await closeTransport();
        } catch (error) {
          const message = normalizeMatrixError(error);
          patchMatrixStatus({ status: "error", connected: false, authenticated: false, lastError: message, message }, lifecycle.dataDir(), lifecycle.now());
          try { appendMatrixRuntimeLog(lifecycle, { level: "error", event: "disconnect_error", message }); }
          catch (logError) { console.error("Matrix 停止错误日志写入失败", logError); }
          throw error;
        } finally {
          startupSignal?.removeEventListener("abort", onStartupAbort);
        }
        patchMatrixStatus({ status: "disabled", connected: false, authenticated: false, message: "Matrix 消息端已停止。" }, lifecycle.dataDir(), lifecycle.now());
        try { appendMatrixRuntimeLog(lifecycle, { event: "disabled", message: "Matrix adapter disabled" }); }
        catch (logError) { console.error("Matrix 停止日志写入失败", logError); }
      })();

      try {
        patchMatrixStatus({ status: "starting", connected: false, authenticated: false, message: "Matrix 消息端启动中。" }, lifecycle.dataDir(), lifecycle.now());
        try { appendMatrixRuntimeLog(lifecycle, { event: "starting", message: "Starting Matrix adapter" }); }
        catch (logError) { console.error("Matrix 启动日志写入失败", logError); }
        void run().catch(error => {
          if (!lifecycle.active) return;
          const message = normalizeMatrixError(error);
          patchMatrixStatus({ status: "error", connected: false, authenticated: false, lastError: message, message }, lifecycle.dataDir(), lifecycle.now());
          try { appendMatrixRuntimeLog(lifecycle, { level: "error", event: "runtime_failed", message }); }
          catch (logError) { console.error("Matrix 运行时错误日志写入失败", logError); }
        });
        return dispose;
      } catch (error) {
        void closeTransport().catch(() => { /* The startup owner observes the same cleanup flight. */ });
        const message = normalizeMatrixError(error);
        patchMatrixStatus({ status: "error", connected: false, authenticated: false, lastError: message, message }, lifecycle.dataDir(), lifecycle.now());
        try { appendMatrixRuntimeLog(lifecycle, { level: "error", event: "activation_failed", message, error }); }
        catch (logError) { console.error("Matrix 启动失败日志写入失败", logError); }
        throw error;
      }
    }
  };
}
