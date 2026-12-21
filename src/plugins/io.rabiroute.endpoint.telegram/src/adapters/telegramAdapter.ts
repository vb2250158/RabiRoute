import fs from "node:fs";
import path from "node:path";
import { config } from "@rabiroute/host-api/config";
import { forwardMessageWithCompletion, recordMessageContextOnly } from "@rabiroute/host-api/forwarding";
import { appendAdapterLogToDir, type EndpointMessageRecord } from "@rabiroute/host-api/history";
import type { ForwardTemplateValues } from "@rabiroute/host-api/routing/types";
import type { MessageAdapter, MessageAdapterDispose } from "@rabiroute/host-api/adapters/messageAdapter";
import { recordDataMutationAudit } from "@rabiroute/host-api/observability/dataMutationAudit";
import {
  createTelegramUpdateDedupe,
  fetchTelegramBotIdentity,
  fetchTelegramUpdates,
  isFatalTelegramError,
  normalizeTelegramError,
  redactTelegramText,
  replyToMessageIdFromTelegramEvent,
  segmentsFromTelegramEvent,
  telegramConversationId,
  telegramDedupeKey,
  telegramIdentityNamespace,
  telegramMessageFromEvent,
  telegramMessageType,
  telegramSenderName,
  textFromTelegramEvent,
  type TelegramEndpoint,
  type TelegramFetch,
  type TelegramUpdateLike
} from "../telegram.js";
import { telegramEndpointFromConfig, telegramInstanceIdFromConfig } from "../telegramEndpoint.js";

type GatewayStatus = {
  messageAdapters?: Record<string, Record<string, unknown>>;
  telegram?: Record<string, unknown>;
};

/** 一次失败轮询后等待多久再试；Telegram 没有退避约定，本地 1 秒足够避免打满接口。 */
const POLL_RETRY_DELAY_MS = 1000;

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
    recordDataMutationAudit({ group: "gateway", event: "telegram_adapter_status_committed", owner: "telegram-adapter", action: "write-runtime-status", target: { type: "message-adapter", id: "telegram" }, dataSource: { kind: "runtime", id: "gateway-status" }, outcome: "committed" });
  } catch (error) {
    recordDataMutationAudit({ level: "error", group: "gateway", event: "telegram_adapter_status_write_failed", owner: "telegram-adapter", action: "write-runtime-status", target: { type: "message-adapter", id: "telegram" }, dataSource: { kind: "runtime", id: "gateway-status" }, outcome: "failed", error });
    throw error;
  }
}

function patchTelegramStatus(
  patch: Record<string, unknown>,
  dataDir = config.dataDir,
  now = new Date()
): void {
  const status = readGatewayStatus(dataDir);
  const current = status.messageAdapters?.telegram ?? {};
  const next = {
    ...current,
    ...patch,
    type: "telegram",
    updatedAt: now.toISOString()
  };
  writeGatewayStatus({
    ...status,
    telegram: {
      ...status.telegram,
      ...next
    },
    messageAdapters: {
      ...status.messageAdapters,
      telegram: next
    }
  }, dataDir);
}

/**
 * 端点配置与出站 sendVariants 共用 telegramEndpoint.ts，
 * 避免入站与主动发送读到两份不同的令牌或接口地址。
 */
function wait(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise(resolve => {
    if (signal.aborted) {
      resolve();
      return;
    }
    const finish = (): void => {
      clearTimeout(timer);
      signal.removeEventListener("abort", finish);
      resolve();
    };
    const timer = setTimeout(finish, ms);
    signal.addEventListener("abort", finish, { once: true });
  });
}

/** offset 恒为「已确认的最大 update_id + 1」，批量入站后立即推进，避免重放已受理的更新。 */
function nextTelegramOffset(current: number | undefined, updates: readonly TelegramUpdateLike[]): number | undefined {
  let highest: number | undefined;
  for (const update of updates) {
    const id = update?.update_id;
    if (typeof id === "number" && Number.isFinite(id) && (highest === undefined || id > highest)) highest = id;
  }
  if (highest === undefined) return current;
  return highest + 1;
}

export type TelegramRecordDisposition = "forwarded" | "record_only";

/**
 * 记录与投递解耦：自己发出的回环消息只留证据，不唤醒 Agent；
 * 其他消息走宿主通用路由类型 `endpoint_message`。
 */
export async function dispatchTelegramRecord(
  record: EndpointMessageRecord,
  values: ForwardTemplateValues,
  handlers: {
    forward?: (...args: Parameters<typeof forwardMessageWithCompletion>) => unknown;
    recordOnly?: typeof recordMessageContextOnly;
  } = {}
): Promise<TelegramRecordDisposition> {
  if (record.isSelf) {
    await (handlers.recordOnly ?? recordMessageContextOnly)("endpoint_message", record);
    return "record_only";
  }
  await (handlers.forward ?? forwardMessageWithCompletion)("endpoint_message", record, values);
  return "forwarded";
}

export type TelegramAdapterDependencies = {
  endpoint?: () => TelegramEndpoint;
  instanceId?: () => string;
  dataDir?: () => string;
  now?: () => Date;
  fetchImpl?: TelegramFetch;
  dispatchHandlers?: Parameters<typeof dispatchTelegramRecord>[2];
};

type TelegramLifecycle = {
  active: boolean;
  dataDir(): string;
  now(): Date;
  instanceId(): string;
};

function appendTelegramRuntimeLog(
  lifecycle: Pick<TelegramLifecycle, "dataDir">,
  record: Parameters<typeof appendAdapterLogToDir>[1]
): void {
  appendAdapterLogToDir("telegram", record, lifecycle.dataDir());
}

export function createTelegramAdapter(
  dependencies: TelegramAdapterDependencies = {}
): MessageAdapter {
  return {
    type: "telegram",
    start(startup) {
      const endpoint = dependencies.endpoint?.() ?? telegramEndpointFromConfig();
      const lifecycle: TelegramLifecycle = {
        active: true,
        dataDir: dependencies.dataDir ?? (() => config.dataDir),
        now: dependencies.now ?? (() => new Date()),
        instanceId: dependencies.instanceId ?? telegramInstanceIdFromConfig
      };
      if (!endpoint.token?.trim()) {
        lifecycle.active = false;
        const message = "Telegram 消息端缺少 telegramBotToken。";
        patchTelegramStatus({ status: "error", connected: false, authenticated: false, message, lastError: message }, lifecycle.dataDir(), lifecycle.now());
        appendTelegramRuntimeLog(lifecycle, { level: "error", event: "missing_config", message });
        console.error(message);
        return () => {};
      }

      const controller = new AbortController();
      const dedupe = createTelegramUpdateDedupe(500);
      const pending = new Set<Promise<TelegramRecordDisposition>>();
      const safeError = (error: unknown): string => redactTelegramText(normalizeTelegramError(error), endpoint.token);
      let offset: number | undefined;
      let botId: number | undefined;
      let botUsername: string | undefined;
      let connected = false;
      let closing: Promise<void> | undefined;

      const closeTransport = () => closing ??= (async () => {
        lifecycle.active = false;
        controller.abort();
        await Promise.allSettled([...pending]);
      })();
      startup?.onFailure(closeTransport);

      const recordFromUpdate = (update: TelegramUpdateLike): EndpointMessageRecord | null => {
        const message = telegramMessageFromEvent(update);
        if (!message) return null;
        const conversationId = telegramConversationId(message.chat);
        if (!conversationId) return null;
        const from = message.from;
        const senderId = from?.id === undefined ? "" : String(from.id);
        const rawMessage = textFromTelegramEvent(update);
        const messageType = telegramMessageType(message);
        const updateId = update.update_id;
        const messageId = typeof message.message_id === "number"
          ? String(message.message_id)
          : typeof updateId === "number" ? `telegram-update-${updateId}` : `telegram-${lifecycle.now().getTime()}`;
        const chatId = message.chat?.id === undefined ? undefined : String(message.chat.id);
        return {
          time: typeof message.date === "number" ? message.date : Math.floor(lifecycle.now().getTime() / 1000),
          adapterType: "telegram",
          endpointType: "telegram",
          instanceId: lifecycle.instanceId() || undefined,
          // 空正文只保留类型占位，避免一条无文字消息被宿主当成空消息丢弃。
          rawMessage: rawMessage || `[${messageType}]`,
          messageId,
          conversationId,
          chatId,
          groupId: conversationId.startsWith("group:") ? chatId : undefined,
          userId: senderId || undefined,
          senderId: senderId || undefined,
          senderStableId: senderId || undefined,
          senderIdentityTrusted: true,
          senderName: telegramSenderName(from),
          identityNamespace: telegramIdentityNamespace({ botUsername, instanceId: lifecycle.instanceId() }),
          messageType,
          repliedMessageId: replyToMessageIdFromTelegramEvent(update),
          isSelf: from?.is_bot === true || (botId !== undefined && from?.id === botId),
          segments: segmentsFromTelegramEvent(update),
          botUserId: botId === undefined ? undefined : String(botId),
          raw: update
        };
      };

      const handleUpdate = (update: TelegramUpdateLike): void => {
        if (!lifecycle.active) return;
        const key = telegramDedupeKey(update);
        if (!dedupe.admit(key)) {
          appendTelegramRuntimeLog(lifecycle, { level: "warning", event: "duplicate_update", message: key });
          return;
        }
        const record = recordFromUpdate(update);
        if (!record) return;
        appendTelegramRuntimeLog(lifecycle, {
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
        const current = readGatewayStatus(lifecycle.dataDir()).messageAdapters?.telegram as Record<string, unknown> | undefined;
        patchTelegramStatus({
          status: "ready",
          connected: true,
          authenticated: true,
          lastMessageAt: lifecycle.now().toISOString(),
          messageCount: Number(current?.messageCount ?? 0) + 1
        }, lifecycle.dataDir(), lifecycle.now());
        const admitted = dispatchTelegramRecord(record, {
          telegramChatId: record.chatId,
          telegramConversationId: record.conversationId,
          telegramMessageId: record.messageId,
          telegramSenderId: record.senderId,
          telegramMessageType: record.messageType,
          repliedMessageId: record.repliedMessageId
        }, dependencies.dispatchHandlers);
        // 接收循环不阻塞在投递上：长轮询要继续取消息，清理时统一等待在途投递。
        pending.add(admitted);
        void admitted.then(() => { pending.delete(admitted); }, error => {
          pending.delete(admitted);
          try {
            appendTelegramRuntimeLog(lifecycle, { level: "error", event: "record_context_failed", message: safeError(error) });
          } catch (logError) {
            console.error("Failed to record the Telegram routing error", logError);
          }
        });
      };

      const run = async (): Promise<void> => {
        // A temporary network failure during getMe needs the same recovery as a failed poll.
        // Keep the retry scope on the request so a local status/log failure cannot spin here.
        while (lifecycle.active) {
          let identity;
          try {
            identity = await fetchTelegramBotIdentity(endpoint, { fetchImpl: dependencies.fetchImpl, signal: controller.signal });
          } catch (error) {
            if (!lifecycle.active || controller.signal.aborted) return;
            const message = safeError(error);
            const fatal = isFatalTelegramError(error);
            patchTelegramStatus({
              status: fatal ? "error" : "running",
              connected: false,
              authenticated: false,
              lastError: message,
              message: fatal ? `Telegram 连接失败：${message}` : `Telegram 暂时无法连接，稍后重试：${message}`
            }, lifecycle.dataDir(), lifecycle.now());
            appendTelegramRuntimeLog(lifecycle, {
              level: fatal ? "error" : "warning",
              event: fatal ? "activate_failed" : "activate_retry",
              message
            });
            if (fatal) return;
            await wait(POLL_RETRY_DELAY_MS, controller.signal);
            continue;
          }
          if (!lifecycle.active) return;
          botId = identity?.id;
          botUsername = identity?.username;
          connected = true;
          patchTelegramStatus({
            status: "ready",
            connected: true,
            authenticated: true,
            lastError: "",
            // 身份命名空间决定跨账号身份隔离，状态里给出可核对的非密钥标识。
            message: botUsername ? `Telegram 机器人已连接：@${botUsername}` : "Telegram 机器人已连接。"
          }, lifecycle.dataDir(), lifecycle.now());
          appendTelegramRuntimeLog(lifecycle, { event: "ready", message: "Telegram bot authenticated" });
          break;
        }

        while (lifecycle.active) {
          try {
            const updates = await fetchTelegramUpdates(endpoint, {
              offset,
              timeoutSeconds: endpoint.pollTimeoutSeconds,
              signal: controller.signal,
              fetchImpl: dependencies.fetchImpl
            });
            if (!lifecycle.active) return;
            if (!connected) {
              connected = true;
              patchTelegramStatus({ status: "ready", connected: true, authenticated: true, lastError: "" }, lifecycle.dataDir(), lifecycle.now());
            }
            offset = nextTelegramOffset(offset, updates);
            for (const update of updates) {
              if (!lifecycle.active) return;
              handleUpdate(update);
            }
          } catch (error) {
            if (!lifecycle.active || controller.signal.aborted) return;
            const message = safeError(error);
            const fatal = isFatalTelegramError(error);
            connected = false;
            patchTelegramStatus({
              status: fatal ? "error" : "ready",
              connected: false,
              lastError: message,
              message: fatal ? `Telegram 长轮询已停止：${message}` : `Telegram 长轮询失败，稍后重试：${message}`
            }, lifecycle.dataDir(), lifecycle.now());
            appendTelegramRuntimeLog(lifecycle, { level: fatal ? "error" : "warning", event: fatal ? "poll_fatal" : "poll_failed", message });
            // 401/404/409 重试不会自愈，留在 error 状态等用户改配置。
            if (fatal) return;
            await wait(POLL_RETRY_DELAY_MS, controller.signal);
          }
        }
      };

      let disposal: Promise<void> | undefined;
      const dispose: MessageAdapterDispose = () => disposal ??= (async () => {
        try {
          await closeTransport();
        } catch (error) {
          const message = safeError(error);
          patchTelegramStatus({ status: "error", connected: false, authenticated: false, lastError: message, message }, lifecycle.dataDir(), lifecycle.now());
          appendTelegramRuntimeLog(lifecycle, { level: "error", event: "disconnect_error", message });
          throw error;
        }
        patchTelegramStatus({
          status: "disabled",
          connected: false,
          authenticated: false,
          message: "Telegram 消息端已停止。"
        }, lifecycle.dataDir(), lifecycle.now());
        appendTelegramRuntimeLog(lifecycle, { event: "disabled", message: "Telegram adapter disabled" });
      })();

      try {
        patchTelegramStatus({ status: "running", connected: false, authenticated: false, message: "Telegram 消息端启动中。" }, lifecycle.dataDir(), lifecycle.now());
        appendTelegramRuntimeLog(lifecycle, { event: "starting", message: "Starting Telegram adapter" });
        void run().catch(error => {
          // run() 自己吞掉可恢复错误；这里只兜住漏网异常，避免未处理的 Promise 拒绝。
          try {
            appendTelegramRuntimeLog(lifecycle, { level: "error", event: "poll_crashed", message: safeError(error) });
          } catch (logError) {
            console.error("Failed to log the Telegram poll failure", logError);
          }
        });
        return dispose;
      } catch (error) {
        void closeTransport().catch(() => { /* 启动失败时由同一个清理路径回收传输。 */ });
        const message = safeError(error);
        patchTelegramStatus({ status: "error", connected: false, authenticated: false, lastError: message, message }, lifecycle.dataDir(), lifecycle.now());
        appendTelegramRuntimeLog(lifecycle, { level: "error", event: "activation_failed", message, error });
        throw error;
      }
    }
  };
}
