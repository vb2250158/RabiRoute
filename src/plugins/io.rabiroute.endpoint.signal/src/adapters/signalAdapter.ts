import fs from "node:fs";
import path from "node:path";
import { config } from "@rabiroute/host-api/config";
import { forwardMessageWithCompletion, recordMessageContextOnly } from "@rabiroute/host-api/forwarding";
import { appendAdapterLogToDir, type EndpointMessageRecord } from "@rabiroute/host-api/history";
import type { ForwardTemplateValues } from "@rabiroute/host-api/routing/types";
import type { MessageAdapter, MessageAdapterDispose } from "@rabiroute/host-api/adapters/messageAdapter";
import { recordDataMutationAudit } from "@rabiroute/host-api/observability/dataMutationAudit";
import {
  createSignalDedupe,
  isFatalSignalError,
  isSelfSignalEnvelope,
  normalizeSignalBaseUrl,
  normalizeSignalError,
  normalizeSignalNumber,
  receiveSignalEnvelopes,
  repliedMessageIdFromSignalEnvelope,
  segmentsFromSignalEnvelope,
  sessionKeyFromSignalEnvelope,
  signalAttachmentRecords,
  signalDedupeKey,
  signalEnvelopeTime,
  signalGroupId,
  signalMessageId,
  signalMessageKind,
  signalSenderId,
  signalSenderName,
  textFromSignalEnvelope,
  type SignalEndpoint,
  type SignalEnvelopeLike,
  type SignalFetch
} from "../signal.js";
import { signalEndpointFromConfig } from "../signalVariant.js";

type GatewayStatus = {
  messageAdapters?: Record<string, Record<string, unknown>>;
  signal?: Record<string, unknown>;
};

/** 一次失败的 receive 之后等多久再拉；signal-cli 没起来时本地 1 秒足够。 */
const POLL_RETRY_DELAY_MS = 1000;
/** 一次 receive 由服务端挂起的上限，和处理完立刻再拉的节奏一致。 */
const RECEIVE_TIMEOUT_SECONDS = 30;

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
    recordDataMutationAudit({ group: "gateway", event: "signal_adapter_status_committed", owner: "signal-adapter", action: "write-runtime-status", target: { type: "message-adapter", id: "signal" }, dataSource: { kind: "runtime", id: "gateway-status" }, outcome: "committed" });
  } catch (error) {
    recordDataMutationAudit({ level: "error", group: "gateway", event: "signal_adapter_status_write_failed", owner: "signal-adapter", action: "write-runtime-status", target: { type: "message-adapter", id: "signal" }, dataSource: { kind: "runtime", id: "gateway-status" }, outcome: "failed", error });
    throw error;
  }
}

function patchSignalStatus(patch: Record<string, unknown>, dataDir = config.dataDir, now = new Date()): void {
  const status = readGatewayStatus(dataDir);
  const current = status.messageAdapters?.signal ?? {};
  const next = {
    ...current,
    ...patch,
    type: "signal",
    updatedAt: now.toISOString()
  };
  writeGatewayStatus({
    ...status,
    signal: {
      ...status.signal,
      ...next
    },
    messageAdapters: {
      ...status.messageAdapters,
      signal: next
    }
  }, dataDir);
}

function normalizeEndpoint(endpoint: SignalEndpoint): SignalEndpoint {
  return {
    baseUrl: normalizeSignalBaseUrl(endpoint.baseUrl),
    number: normalizeSignalNumber(endpoint.number)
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

export type SignalRecordDisposition = "forwarded" | "record_only";

/**
 * 记录与投递解耦：自己发出的回环消息只留证据，不唤醒 Agent；
 * 其他消息走宿主通用路由类型 `endpoint_message`。
 */
export async function dispatchSignalRecord(
  record: EndpointMessageRecord,
  values: ForwardTemplateValues,
  handlers: {
    forward?: (...args: Parameters<typeof forwardMessageWithCompletion>) => unknown;
    recordOnly?: typeof recordMessageContextOnly;
  } = {}
): Promise<SignalRecordDisposition> {
  if (record.isSelf) {
    await (handlers.recordOnly ?? recordMessageContextOnly)("endpoint_message", record);
    return "record_only";
  }
  await (handlers.forward ?? forwardMessageWithCompletion)("endpoint_message", record, values);
  return "forwarded";
}

export type SignalAdapterDependencies = {
  endpoint?: () => SignalEndpoint;
  dataDir?: () => string;
  now?: () => Date;
  fetchImpl?: SignalFetch;
  receive?: typeof receiveSignalEnvelopes;
  dispatchHandlers?: Parameters<typeof dispatchSignalRecord>[2];
  dedupeLimit?: number;
};

type SignalLifecycle = {
  active: boolean;
  dataDir(): string;
  now(): Date;
};

function appendSignalRuntimeLog(
  lifecycle: Pick<SignalLifecycle, "dataDir">,
  record: Parameters<typeof appendAdapterLogToDir>[1]
): void {
  appendAdapterLogToDir("signal", record, lifecycle.dataDir());
}

/**
 * 把一条 envelope 变成宿主的入站记录。
 *
 * 没有 `dataMessage` 的 envelope（回执、输入状态、同步消息）不算消息，
 * 返回 null 让调用方丢弃，避免把协议层事件当聊天正文。
 */
export function recordFromSignalEnvelope(
  envelope: SignalEnvelopeLike,
  endpoint: SignalEndpoint,
  now: Date
): EndpointMessageRecord | null {
  const conversationId = sessionKeyFromSignalEnvelope(envelope, endpoint.number);
  if (!conversationId) return null;
  const kind = signalMessageKind(envelope);
  const groupId = signalGroupId(envelope);
  const senderId = signalSenderId(envelope);
  const text = textFromSignalEnvelope(envelope);
  const chatId = groupId || senderId || undefined;
  const attachments = signalAttachmentRecords(envelope);
  const fallbackType = kind === "unknown" ? "消息" : kind;
  return {
    time: signalEnvelopeTime(envelope, Math.floor(now.getTime() / 1000)),
    adapterType: "signal",
    endpointType: "signal",
    instanceId: endpoint.number || undefined,
    // 空正文只保留类型占位，避免一条只有附件的消息被宿主当成空消息丢弃。
    rawMessage: text || `[${fallbackType}]`,
    messageId: signalMessageId(envelope) || `signal-${now.getTime()}`,
    conversationId,
    chatId,
    groupId: groupId || undefined,
    userId: senderId || undefined,
    senderId: senderId || undefined,
    senderStableId: senderId || undefined,
    senderIdentityTrusted: true,
    senderName: signalSenderName(envelope),
    identityNamespace: endpoint.number ? `number:${endpoint.number}` : undefined,
    messageType: kind,
    repliedMessageId: repliedMessageIdFromSignalEnvelope(envelope),
    isSelf: isSelfSignalEnvelope(envelope, endpoint.number),
    segments: segmentsFromSignalEnvelope(envelope),
    ...(attachments.length > 0 ? { attachments } : {}),
    botUserId: endpoint.number || undefined,
    raw: envelope
  };
}

export function createSignalAdapter(dependencies: SignalAdapterDependencies = {}): MessageAdapter {
  return {
    type: "signal",
    start(startup) {
      const lifecycle: SignalLifecycle = {
        active: true,
        dataDir: dependencies.dataDir ?? (() => config.dataDir),
        now: dependencies.now ?? (() => new Date())
      };
      const configured = dependencies.endpoint?.();
      // 主动发送与入站共用同一个配置读取点，避免回复从另一个号码发出。
      const endpoint = normalizeEndpoint(configured ?? signalEndpointFromConfig());
      if (!endpoint.number) {
        lifecycle.active = false;
        const message = "Signal 消息端配置不完整，缺少 Signal 配置 signalNumber。";
        patchSignalStatus({ status: "error", connected: false, authenticated: false, message, lastError: message }, lifecycle.dataDir(), lifecycle.now());
        try { appendSignalRuntimeLog(lifecycle, { level: "error", event: "missing_config", message }); }
        catch (logError) { console.error("Signal 配置错误日志写入失败", logError); }
        console.error(message);
        return () => {};
      }

      const abort = new AbortController();
      const pending = new Set<Promise<SignalRecordDisposition>>();
      const dedupe = createSignalDedupe(dependencies.dedupeLimit ?? 500);
      const startupSignal = startup?.signal;
      let closing: Promise<void> | undefined;
      // 先登记清理，再发第一个请求：启动失败也要回收到同一批资源。
      const closeTransport = () => closing ??= (async () => {
        lifecycle.active = false;
        abort.abort();
        await Promise.allSettled([...pending]);
      })();
      startup?.onFailure(closeTransport);
      const onStartupAbort = (): void => { void closeTransport(); };
      startupSignal?.addEventListener("abort", onStartupAbort, { once: true });

      const handleEnvelope = (envelope: SignalEnvelopeLike): void => {
        if (!lifecycle.active) return;
        const key = signalDedupeKey(envelope);
        if (!dedupe.admit(key)) {
          try { appendSignalRuntimeLog(lifecycle, { level: "warning", event: "duplicate_envelope", message: key }); }
          catch (logError) { console.error("Signal 去重日志写入失败", logError); }
          return;
        }
        const record = recordFromSignalEnvelope(envelope, endpoint, lifecycle.now());
        if (!record) return;
        try {
          appendSignalRuntimeLog(lifecycle, {
            event: "inbound_message",
            message: record.rawMessage.slice(0, 500),
            data: {
              messageId: record.messageId,
              conversationId: record.conversationId,
              senderId: record.senderId,
              messageType: record.messageType,
              isSelf: record.isSelf
            }
          });
        } catch (logError) {
          console.error("Signal 入站日志写入失败", logError);
        }
        const current = readGatewayStatus(lifecycle.dataDir()).messageAdapters?.signal as Record<string, unknown> | undefined;
        patchSignalStatus({
          status: "ready",
          connected: true,
          authenticated: true,
          lastMessageAt: lifecycle.now().toISOString(),
          messageCount: Number(current?.messageCount ?? 0) + 1
        }, lifecycle.dataDir(), lifecycle.now());
        const admitted = dispatchSignalRecord(record, {
          signalConversationId: record.conversationId,
          signalMessageId: record.messageId,
          signalSenderId: record.senderId,
          signalMessageType: record.messageType,
          signalGroupId: record.groupId,
          repliedMessageId: record.repliedMessageId
        }, dependencies.dispatchHandlers);
        // 取消息的循环不阻塞在投递上：停止时统一等待在途投递。
        pending.add(admitted);
        void admitted.then(() => {
          pending.delete(admitted);
        }, error => {
          pending.delete(admitted);
          try { appendSignalRuntimeLog(lifecycle, { level: "error", event: "record_context_failed", message: normalizeSignalError(error) }); }
          catch (logError) { console.error("Signal 路由错误记录失败", logError); }
        });
      };

      const run = async (): Promise<void> => {
        // 连接状态单独记：瞬时失败置 false 后，下一次成功必须能恢复状态行。
        let connected = false;
        let announced = false;
        while (lifecycle.active) {
          let envelopes: SignalEnvelopeLike[];
          try {
            envelopes = await (dependencies.receive ?? receiveSignalEnvelopes)(endpoint, {
              timeoutSeconds: RECEIVE_TIMEOUT_SECONDS,
              signal: abort.signal,
              fetchImpl: dependencies.fetchImpl
            });
          } catch (error) {
            // 停止后到达的错误一律吞掉：此时 active 已为 false，不得再发请求。
            if (!lifecycle.active || abort.signal.aborted || isAbortError(error)) return;
            const message = normalizeSignalError(error);
            const fatal = isFatalSignalError(error);
            connected = false;
            patchSignalStatus({
              status: fatal ? "error" : "ready",
              connected: false,
              lastError: message,
              message: fatal ? `Signal 接收已停止：${message}` : `Signal 接收失败，稍后重试：${message}`
            }, lifecycle.dataDir(), lifecycle.now());
            try { appendSignalRuntimeLog(lifecycle, { level: fatal ? "error" : "warning", event: fatal ? "receive_fatal" : "receive_failed", message }); }
            catch (logError) { console.error("Signal 接收错误日志写入失败", logError); }
            // 号码或路径配错重试不会自愈，留在 error 状态等用户改配置。
            if (fatal) return;
            await abortableSleep(POLL_RETRY_DELAY_MS, abort.signal);
            continue;
          }
          if (!lifecycle.active) return;
          if (!connected) {
            connected = true;
            patchSignalStatus({
              status: "ready",
              connected: true,
              authenticated: true,
              lastError: "",
              message: announced ? "Signal 已恢复接收。" : "Signal 已连接 signal-cli 并完成鉴权。"
            }, lifecycle.dataDir(), lifecycle.now());
            if (!announced) {
              announced = true;
              try { appendSignalRuntimeLog(lifecycle, { event: "connected", message: "Signal receive connected" }); }
              catch (logError) { console.error("Signal 连接日志写入失败", logError); }
            }
          }
          for (const envelope of envelopes) {
            if (!lifecycle.active) return;
            handleEnvelope(envelope);
          }
        }
      };

      let disposal: Promise<void> | undefined;
      const dispose: MessageAdapterDispose = () => disposal ??= (async () => {
        try {
          await closeTransport();
        } catch (error) {
          const message = normalizeSignalError(error);
          patchSignalStatus({ status: "error", connected: false, authenticated: false, lastError: message, message }, lifecycle.dataDir(), lifecycle.now());
          try { appendSignalRuntimeLog(lifecycle, { level: "error", event: "disconnect_error", message }); }
          catch (logError) { console.error("Signal 停止错误日志写入失败", logError); }
          throw error;
        } finally {
          startupSignal?.removeEventListener("abort", onStartupAbort);
        }
        patchSignalStatus({ status: "disabled", connected: false, authenticated: false, message: "Signal 消息端已停止。" }, lifecycle.dataDir(), lifecycle.now());
        try { appendSignalRuntimeLog(lifecycle, { event: "disabled", message: "Signal adapter disabled" }); }
        catch (logError) { console.error("Signal 停止日志写入失败", logError); }
      })();

      try {
        patchSignalStatus({ status: "starting", connected: false, authenticated: false, message: "Signal 消息端启动中。" }, lifecycle.dataDir(), lifecycle.now());
        try { appendSignalRuntimeLog(lifecycle, { event: "starting", message: "Starting Signal adapter" }); }
        catch (logError) { console.error("Signal 启动日志写入失败", logError); }
        void run().catch(error => {
          if (!lifecycle.active) return;
          const message = normalizeSignalError(error);
          patchSignalStatus({ status: "error", connected: false, authenticated: false, lastError: message, message }, lifecycle.dataDir(), lifecycle.now());
          try { appendSignalRuntimeLog(lifecycle, { level: "error", event: "runtime_failed", message }); }
          catch (logError) { console.error("Signal 运行时错误日志写入失败", logError); }
        });
        return dispose;
      } catch (error) {
        void closeTransport().catch(() => { /* 启动失败时由同一个清理路径回收传输。 */ });
        const message = normalizeSignalError(error);
        patchSignalStatus({ status: "error", connected: false, authenticated: false, lastError: message, message }, lifecycle.dataDir(), lifecycle.now());
        try { appendSignalRuntimeLog(lifecycle, { level: "error", event: "activation_failed", message, error }); }
        catch (logError) { console.error("Signal 启动失败日志写入失败", logError); }
        throw error;
      }
    }
  };
}
