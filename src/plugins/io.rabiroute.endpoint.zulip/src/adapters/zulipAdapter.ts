import fs from "node:fs";
import path from "node:path";
import { config } from "@rabiroute/host-api/config";
import { forwardMessageWithCompletion, recordMessageContextOnly } from "@rabiroute/host-api/forwarding";
import { appendAdapterLogToDir, type EndpointMessageRecord } from "@rabiroute/host-api/history";
import { recordDataMutationAudit } from "@rabiroute/host-api/observability/dataMutationAudit";
import type { ForwardTemplateValues } from "@rabiroute/host-api/routing/types";
import type { MessageAdapter, MessageAdapterDispose } from "@rabiroute/host-api/adapters/messageAdapter";
import {
  assertZulipEndpoint,
  createZulipDeduplicator,
  fetchZulipEvents,
  isFatalZulipError,
  isSelfZulipMessage,
  normalizeZulipError,
  redactZulipText,
  registerZulipQueue,
  sessionKeyFromZulipMessage,
  shouldRebuildZulipQueue,
  textFromZulipMessage,
  zulipIdentityNamespace,
  zulipMessageFromEvent,
  zulipMessageId,
  zulipSenderName,
  type ZulipEndpoint,
  type ZulipEventsPayload,
  type ZulipQueue
} from "../zulip.js";
import { zulipEndpointFromConfig, zulipInstanceIdFromConfig } from "../zulipVariant.js";

type GatewayStatus = {
  messageAdapters?: Record<string, Record<string, unknown>>;
  zulip?: Record<string, unknown>;
};

/**
 * 一次失败轮询后等待多久再试。Zulip 的事件队列能保留约 10 分钟，
 * 这个间隔既不会打满接口，也不会让队列在重试期间过期。
 */
const POLL_RETRY_DELAY_MS = 3000;
/** 连续网络失败到这个次数就重建队列，避免卡在一个已经不可用的队列上。 */
const MAX_FAILURES_BEFORE_REBUILD = 3;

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
    recordDataMutationAudit({ group: "gateway", event: "zulip_adapter_status_committed", owner: "zulip-adapter", action: "write-runtime-status", target: { type: "message-adapter", id: "zulip" }, dataSource: { kind: "runtime", id: "gateway-status" }, outcome: "committed" });
  } catch (error) {
    recordDataMutationAudit({ level: "error", group: "gateway", event: "zulip_adapter_status_write_failed", owner: "zulip-adapter", action: "write-runtime-status", target: { type: "message-adapter", id: "zulip" }, dataSource: { kind: "runtime", id: "gateway-status" }, outcome: "failed", error });
    throw error;
  }
}

/** 同时写 `messageAdapters.zulip` 与顶层 `zulip`，与 wecom/matrix 的读取方保持兼容。 */
function patchZulipStatus(
  patch: Record<string, unknown>,
  dataDir = config.dataDir,
  now = new Date()
): void {
  const status = readGatewayStatus(dataDir);
  const current = status.messageAdapters?.zulip ?? {};
  const next = {
    ...current,
    ...patch,
    type: "zulip",
    updatedAt: now.toISOString()
  };
  writeGatewayStatus({
    ...status,
    zulip: {
      ...status.zulip,
      ...next
    },
    messageAdapters: {
      ...status.messageAdapters,
      zulip: next
    }
  }, dataDir);
}

function normalizeEndpoint(endpoint: ZulipEndpoint): ZulipEndpoint {
  return {
    siteUrl: typeof endpoint.siteUrl === "string" ? endpoint.siteUrl.trim() : "",
    botEmail: typeof endpoint.botEmail === "string" ? endpoint.botEmail.trim() : "",
    apiKey: typeof endpoint.apiKey === "string" ? endpoint.apiKey.trim() : "",
    ...(endpoint.defaultTopic ? { defaultTopic: endpoint.defaultTopic.trim() } : {})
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

export type ZulipRecordOptions = {
  endpoint: ZulipEndpoint;
  instanceId?: string;
  selfUserId?: string;
  now: Date;
};

/**
 * 把一条 message 事件翻译成宿主记录。
 *
 * `message.id` 是平台幂等键；频道与私聊走不同的会话前缀，避免同一个数字
 * 在两种会话里撞键。`sender_email` 决定的自身消息由适配器先过滤，
 * 这里的 `isSelf` 只作为再入站一层保险。
 */
export function recordFromZulipEvent(event: Record<string, unknown>, options: ZulipRecordOptions): EndpointMessageRecord | null {
  const message = zulipMessageFromEvent(event);
  if (!message) return null;
  const conversationId = sessionKeyFromZulipMessage(message, {
    ...(options.selfUserId ? { selfUserId: options.selfUserId } : {}),
    selfEmail: options.endpoint.botEmail
  });
  if (!conversationId) return null;
  const text = textFromZulipMessage(message);
  const platformId = zulipMessageId(message);
  const messageId = platformId || `zulip-${options.now.getTime()}`;
  const senderId = String(message.sender_id ?? "").trim();
  const senderEmail = String(message.sender_email ?? "").trim();
  const isStream = String(message.type ?? "").trim() === "stream";
  const streamId = String(message.stream_id ?? "").trim();
  const channelName = isStream ? String(message.display_recipient ?? "").trim() : "";
  const senderName = zulipSenderName(message);
  const timestamp = Number(message.timestamp);
  // 频道记录用频道名当 chatId（发送接口认名字），私聊记录用会话键。
  const chatId = isStream ? channelName || streamId : conversationId;
  return {
    time: Number.isFinite(timestamp) ? Math.trunc(timestamp) : Math.floor(options.now.getTime() / 1000),
    adapterType: "zulip",
    endpointType: "zulip",
    ...(options.instanceId ? { instanceId: options.instanceId } : {}),
    // 空正文只留占位，避免一条无文字消息被宿主当成空消息丢弃。
    rawMessage: text || "[消息]",
    messageId,
    conversationId,
    ...(chatId ? { chatId } : {}),
    ...(isStream ? { groupId: conversationId } : {}),
    ...(senderId ? { userId: senderId, senderId } : {}),
    // Zulip 一定会给 sender_email；缺 sender_id 时用邮箱兜底，身份仍然可定位。
    ...(senderId || senderEmail ? { senderStableId: senderId || senderEmail } : {}),
    senderIdentityTrusted: true,
    ...(senderName ? { senderName } : {}),
    identityNamespace: zulipIdentityNamespace(options.endpoint.siteUrl),
    messageType: "text",
    isSelf: isSelfZulipMessage(message, options.endpoint.botEmail, options.selfUserId),
    segments: [{ type: "text", data: { text } }],
    ...(options.selfUserId ? { botUserId: options.selfUserId } : {}),
    raw: event
  };
}

export type ZulipRecordDisposition = "forwarded" | "record_only";

/**
 * 记录与投递解耦：自己发出的回环消息只留证据，不唤醒 Agent；
 * 其他消息走宿主通用路由类型 `endpoint_message`。
 */
export async function dispatchZulipRecord(
  record: EndpointMessageRecord,
  values: ForwardTemplateValues,
  handlers: {
    forward?: (...args: Parameters<typeof forwardMessageWithCompletion>) => unknown;
    recordOnly?: typeof recordMessageContextOnly;
  } = {}
): Promise<ZulipRecordDisposition> {
  if (record.isSelf) {
    await (handlers.recordOnly ?? recordMessageContextOnly)("endpoint_message", record);
    return "record_only";
  }
  await (handlers.forward ?? forwardMessageWithCompletion)("endpoint_message", record, values);
  return "forwarded";
}

export type ZulipAdapterDependencies = {
  endpoint?: () => ZulipEndpoint;
  instanceId?: () => string;
  dataDir?: () => string;
  now?: () => Date;
  sleep?: (milliseconds: number, signal: AbortSignal) => Promise<void>;
  registerQueue?: typeof registerZulipQueue;
  fetchEvents?: typeof fetchZulipEvents;
  dispatchHandlers?: Parameters<typeof dispatchZulipRecord>[2];
  dedupeLimit?: number;
};

type ZulipLifecycle = {
  active: boolean;
  dataDir(): string;
  now(): Date;
  sleep(milliseconds: number, signal: AbortSignal): Promise<void>;
  instanceId(): string;
};

function appendZulipRuntimeLog(
  lifecycle: Pick<ZulipLifecycle, "dataDir">,
  record: Parameters<typeof appendAdapterLogToDir>[1]
): void {
  appendAdapterLogToDir("zulip", record, lifecycle.dataDir());
}

export function createZulipAdapter(dependencies: ZulipAdapterDependencies = {}): MessageAdapter {
  return {
    type: "zulip",
    start(startup) {
      const lifecycle: ZulipLifecycle = {
        active: true,
        dataDir: dependencies.dataDir ?? (() => config.dataDir),
        now: dependencies.now ?? (() => new Date()),
        sleep: dependencies.sleep ?? abortableSleep,
        instanceId: dependencies.instanceId ?? zulipInstanceIdFromConfig
      };
      const configured = dependencies.endpoint?.();
      // 变体模块持有唯一配置读取器，发送与轮询因此读到同一份站点与凭据。
      const endpoint = normalizeEndpoint(configured ?? zulipEndpointFromConfig());
      try {
        assertZulipEndpoint(endpoint);
      } catch (error) {
        // 缺凭据不是异常路径：写一条可读状态后安静退出，等用户补配置。
        lifecycle.active = false;
        const message = `Zulip 消息端配置不完整，${normalizeZulipError(error)}`;
        patchZulipStatus({ status: "error", connected: false, authenticated: false, message, lastError: message }, lifecycle.dataDir(), lifecycle.now());
        try { appendZulipRuntimeLog(lifecycle, { level: "error", event: "missing_config", message }); }
        catch (logError) { console.error("Zulip 配置错误日志写入失败", logError); }
        console.error(message);
        return () => {};
      }

      const abort = new AbortController();
      const pending = new Set<Promise<ZulipRecordDisposition>>();
      const dedupe = createZulipDeduplicator(dependencies.dedupeLimit);
      const startupSignal = startup?.signal;
      const safeError = (error: unknown): string => redactZulipText(normalizeZulipError(error), endpoint.apiKey);
      let selfUserId: string | undefined;
      let queue: ZulipQueue | undefined;
      let lastEventId = -1;
      let failures = 0;
      let closing: Promise<void> | undefined;

      // 建连前登记清理，任何一次提前失败都能沿同一条路径释放资源。
      const closeTransport = () => closing ??= (async () => {
        lifecycle.active = false;
        abort.abort();
        await Promise.allSettled([...pending]);
      })();
      startup?.onFailure(closeTransport);
      const onStartupAbort = (): void => { void closeTransport(); };
      startupSignal?.addEventListener("abort", onStartupAbort, { once: true });

      const handleEvent = (event: Record<string, unknown>): void => {
        if (!lifecycle.active) return;
        const message = zulipMessageFromEvent(event);
        if (!message) return;
        // 机器人自己的消息不进消息流：否则每次回复都会再触发一轮路由。
        if (isSelfZulipMessage(message, endpoint.botEmail, selfUserId)) return;
        const record = recordFromZulipEvent(event, {
          endpoint,
          instanceId: lifecycle.instanceId(),
          ...(selfUserId ? { selfUserId } : {}),
          now: lifecycle.now()
        });
        if (!record) return;
        const messageId = String(record.messageId);
        if (!dedupe.admit(messageId)) {
          try { appendZulipRuntimeLog(lifecycle, { level: "warning", event: "duplicate_message", message: messageId }); }
          catch (logError) { console.error("Zulip 重复消息日志写入失败", logError); }
          return;
        }
        try {
          appendZulipRuntimeLog(lifecycle, {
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
          console.error("Zulip 入站日志写入失败", logError);
        }
        const current = readGatewayStatus(lifecycle.dataDir()).messageAdapters?.zulip as Record<string, unknown> | undefined;
        patchZulipStatus({
          status: "ready",
          connected: true,
          authenticated: true,
          lastMessageAt: lifecycle.now().toISOString(),
          messageCount: Number(current?.messageCount ?? 0) + 1
        }, lifecycle.dataDir(), lifecycle.now());
        const senderEmail = String(message.sender_email ?? "").trim();
        const streamId = String(message.stream_id ?? "").trim();
        const topic = String(message.subject ?? "").trim();
        const admitted = dispatchZulipRecord(record, {
          zulipMessageId: record.messageId,
          zulipConversationId: record.conversationId,
          zulipChatId: record.chatId,
          zulipSenderId: record.senderId,
          zulipSenderEmail: senderEmail || undefined,
          zulipStreamId: streamId || undefined,
          zulipTopic: topic || undefined,
          repliedMessageId: record.repliedMessageId
        }, dependencies.dispatchHandlers);
        // 接收循环不阻塞在投递上：长轮询要继续取消息，停止时统一等待在途投递。
        pending.add(admitted);
        void admitted.then(() => {
          pending.delete(admitted);
        }, error => {
          pending.delete(admitted);
          try { appendZulipRuntimeLog(lifecycle, { level: "error", event: "record_context_failed", message: safeError(error) }); }
          catch (logError) { console.error("Zulip 路由错误记录失败", logError); }
        });
      };

      const run = async (): Promise<void> => {
        while (lifecycle.active) {
          try {
            if (!queue) {
              queue = await (dependencies.registerQueue ?? registerZulipQueue)(endpoint, { signal: abort.signal });
              if (!lifecycle.active) return;
              selfUserId = queue.userId;
              lastEventId = queue.lastEventId;
              failures = 0;
              patchZulipStatus({ status: "ready", connected: true, authenticated: true, lastError: "", message: "Zulip 已注册事件队列。" }, lifecycle.dataDir(), lifecycle.now());
              try { appendZulipRuntimeLog(lifecycle, { event: "connected", message: "Zulip event queue registered" }); }
              catch (logError) { console.error("Zulip 连接日志写入失败", logError); }
            }
            const batch: ZulipEventsPayload = await (dependencies.fetchEvents ?? fetchZulipEvents)(endpoint, {
              queueId: queue.queueId,
              lastEventId,
              signal: abort.signal
            });
            if (!lifecycle.active) return;
            failures = 0;
            for (const event of batch.events) {
              if (!lifecycle.active) return;
              // 先推进游标再处理事件，同一批次内重复的事件不会二次入站。
              const eventId = Number(event.id);
              if (Number.isFinite(eventId) && Math.trunc(eventId) > lastEventId) lastEventId = Math.trunc(eventId);
              handleEvent(event);
            }
            if (batch.lastEventId > lastEventId) lastEventId = batch.lastEventId;
          } catch (error) {
            if (!lifecycle.active || abort.signal.aborted || isAbortError(error)) return;
            const message = safeError(error);
            failures += 1;
            const fatal = isFatalZulipError(error);
            // 队列过期只能重建；连续网络失败到上限也重建，避免永远卡在坏队列上。
            const rebuild = shouldRebuildZulipQueue(error) || failures >= MAX_FAILURES_BEFORE_REBUILD;
            patchZulipStatus({
              status: fatal ? "error" : "ready",
              connected: false,
              lastError: message,
              message: fatal ? `Zulip 连接已停止：${message}` : `Zulip 事件轮询失败，稍后重试：${message}`
            }, lifecycle.dataDir(), lifecycle.now());
            try {
              appendZulipRuntimeLog(lifecycle, { level: fatal ? "error" : "warning", event: fatal ? "poll_fatal" : "poll_failed", message });
            } catch (logError) {
              console.error("Zulip 轮询错误日志写入失败", logError);
            }
            // 401/404 与无效 API Key 重试不会自愈，留在 error 状态等用户改配置。
            if (fatal) return;
            if (rebuild) {
              queue = undefined;
              lastEventId = -1;
              failures = 0;
              try { appendZulipRuntimeLog(lifecycle, { level: "warning", event: "queue_rebuild", message: "Zulip event queue will be rebuilt" }); }
              catch (logError) { console.error("Zulip 队列重建日志写入失败", logError); }
            }
            await lifecycle.sleep(POLL_RETRY_DELAY_MS, abort.signal);
          }
        }
      };

      let disposal: Promise<void> | undefined;
      const dispose: MessageAdapterDispose = () => disposal ??= (async () => {
        try {
          await closeTransport();
        } catch (error) {
          const message = safeError(error);
          patchZulipStatus({ status: "error", connected: false, authenticated: false, lastError: message, message }, lifecycle.dataDir(), lifecycle.now());
          try { appendZulipRuntimeLog(lifecycle, { level: "error", event: "disconnect_error", message }); }
          catch (logError) { console.error("Zulip 停止错误日志写入失败", logError); }
          throw error;
        } finally {
          startupSignal?.removeEventListener("abort", onStartupAbort);
        }
        patchZulipStatus({ status: "disabled", connected: false, authenticated: false, message: "Zulip 消息端已停止。" }, lifecycle.dataDir(), lifecycle.now());
        try { appendZulipRuntimeLog(lifecycle, { event: "disabled", message: "Zulip adapter disabled" }); }
        catch (logError) { console.error("Zulip 停止日志写入失败", logError); }
      })();

      try {
        patchZulipStatus({ status: "starting", connected: false, authenticated: false, message: "Zulip 消息端启动中。" }, lifecycle.dataDir(), lifecycle.now());
        try { appendZulipRuntimeLog(lifecycle, { event: "starting", message: "Starting Zulip adapter" }); }
        catch (logError) { console.error("Zulip 启动日志写入失败", logError); }
        void run().catch(error => {
          // run() 自己吞掉可恢复错误；这里只兜住漏网异常，避免未处理的 Promise 拒绝。
          if (!lifecycle.active) return;
          const message = safeError(error);
          patchZulipStatus({ status: "error", connected: false, authenticated: false, lastError: message, message }, lifecycle.dataDir(), lifecycle.now());
          try { appendZulipRuntimeLog(lifecycle, { level: "error", event: "runtime_failed", message }); }
          catch (logError) { console.error("Zulip 运行时错误日志写入失败", logError); }
        });
        return dispose;
      } catch (error) {
        void closeTransport().catch(() => { /* 启动失败时由同一个清理路径回收传输。 */ });
        const message = safeError(error);
        patchZulipStatus({ status: "error", connected: false, authenticated: false, lastError: message, message }, lifecycle.dataDir(), lifecycle.now());
        try { appendZulipRuntimeLog(lifecycle, { level: "error", event: "activation_failed", message, error }); }
        catch (logError) { console.error("Zulip 启动失败日志写入失败", logError); }
        throw error;
      }
    }
  };
}
