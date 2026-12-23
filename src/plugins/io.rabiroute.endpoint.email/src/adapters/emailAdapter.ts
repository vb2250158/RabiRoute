import fs from "node:fs";
import path from "node:path";
import { config } from "@rabiroute/host-api/config";
import { forwardMessageWithCompletion, recordMessageContextOnly } from "@rabiroute/host-api/forwarding";
import { appendAdapterLogToDir, type EndpointMessageRecord } from "@rabiroute/host-api/history";
import type { ForwardTemplateValues } from "@rabiroute/host-api/routing/types";
import type { MessageAdapter, MessageAdapterDispose } from "@rabiroute/host-api/adapters/messageAdapter";
import { recordDataMutationAudit } from "@rabiroute/host-api/observability/dataMutationAudit";
import {
  assertEmailEndpoint,
  createEmailDedupe,
  emailConversationId,
  emailDedupeKey,
  emailIdentityNamespace,
  emailSenderName,
  isFatalEmailError,
  isSelfEmail,
  normalizeEmailError,
  normalizeEmailMessage,
  redactEmailSecret,
  runImapPoll,
  textFromEmailEvent,
  type EmailEndpoint,
  type NormalizedEmail
} from "../email.js";
import { emailEndpointFromConfig, emailInstanceIdFromConfig, sharedMailReference } from "../emailEndpoint.js";
import { createSharedPoll } from "../sharedAccess.js";

type GatewayStatus = {
  messageAdapters?: Record<string, Record<string, unknown>>;
  email?: Record<string, unknown>;
};

/** IMAP 没有推送通道，30 秒一次足以覆盖个人邮箱，也不会打满服务商的速率限制。 */
const EMAIL_POLL_INTERVAL_MS = 30_000;
/** 一次失败的轮询之后稍等再试，避免服务器短时不可用时连续空转。 */
const EMAIL_RETRY_DELAY_MS = 5_000;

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
    recordDataMutationAudit({ group: "gateway", event: "email_adapter_status_committed", owner: "email-adapter", action: "write-runtime-status", target: { type: "message-adapter", id: "email" }, dataSource: { kind: "runtime", id: "gateway-status" }, outcome: "committed" });
  } catch (error) {
    recordDataMutationAudit({ level: "error", group: "gateway", event: "email_adapter_status_write_failed", owner: "email-adapter", action: "write-runtime-status", target: { type: "message-adapter", id: "email" }, dataSource: { kind: "runtime", id: "gateway-status" }, outcome: "failed", error });
    throw error;
  }
}

export function patchEmailStatus(
  patch: Record<string, unknown>,
  dataDir = config.dataDir,
  now = new Date()
): void {
  const status = readGatewayStatus(dataDir);
  const current = status.messageAdapters?.email ?? {};
  const next = {
    ...current,
    ...patch,
    type: "email",
    updatedAt: now.toISOString()
  };
  writeGatewayStatus({
    ...status,
    email: {
      ...status.email,
      ...next
    },
    messageAdapters: {
      ...status.messageAdapters,
      email: next
    }
  }, dataDir);
}

/** 缺字段时给出中文提示，卡片与日志都直接展示这句话。 */
export function describeMissingEmailConfig(endpoint: EmailEndpoint): string {
  if (!endpoint.smtpHost) return "邮件消息端缺少 SMTP 服务器地址（emailSmtpHost）。";
  if (!endpoint.imapHost) return "邮件消息端缺少 IMAP 服务器地址（emailImapHost）。";
  if (!endpoint.username) return "邮件消息端缺少邮箱账号（emailUsername）。";
  if (!endpoint.password && !endpoint.oauthRef) return "邮件消息端缺少邮箱密码或授权码（emailPassword）。";
  if (!endpoint.from) return "邮件消息端缺少发件人地址（emailFrom）。";
  return "";
}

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

export type EmailRecordDisposition = "forwarded" | "record_only";

/**
 * 记录与投递解耦：自己发出的回环邮件只留证据，不唤醒 Agent；
 * 其他邮件走宿主通用路由类型 `endpoint_message`。
 */
export async function dispatchEmailRecord(
  record: EndpointMessageRecord,
  values: ForwardTemplateValues,
  handlers: {
    forward?: (...args: Parameters<typeof forwardMessageWithCompletion>) => unknown;
    recordOnly?: typeof recordMessageContextOnly;
  } = {}
): Promise<EmailRecordDisposition> {
  if (record.isSelf) {
    await (handlers.recordOnly ?? recordMessageContextOnly)("endpoint_message", record);
    return "record_only";
  }
  await (handlers.forward ?? forwardMessageWithCompletion)("endpoint_message", record, values);
  return "forwarded";
}

export type EmailAdapterDependencies = {
  endpoint?: () => EmailEndpoint;
  instanceId?: () => string;
  dataDir?: () => string;
  now?: () => Date;
  pollIntervalMs?: number;
  dispatchHandlers?: Parameters<typeof dispatchEmailRecord>[2];
  poll?: typeof runImapPoll;
};

type EmailLifecycle = {
  active: boolean;
  dataDir(): string;
  now(): Date;
  instanceId(): string;
};

function appendEmailRuntimeLog(
  lifecycle: Pick<EmailLifecycle, "dataDir">,
  record: Parameters<typeof appendAdapterLogToDir>[1]
): void {
  appendAdapterLogToDir("email", record, lifecycle.dataDir());
}

export function createEmailAdapter(
  dependencies: EmailAdapterDependencies = {}
): MessageAdapter {
  return {
    type: "email",
    start(startup) {
      const endpoint = dependencies.endpoint?.() ?? emailEndpointFromConfig();
      const ref = dependencies.endpoint ? "" : sharedMailReference();
      const lifecycle: EmailLifecycle = {
        active: true,
        dataDir: dependencies.dataDir ?? (() => config.dataDir),
        now: dependencies.now ?? (() => new Date()),
        instanceId: dependencies.instanceId ?? emailInstanceIdFromConfig
      };
      const missing = ref && endpoint.username ? "" : describeMissingEmailConfig(endpoint);
      if (missing) {
        lifecycle.active = false;
        patchEmailStatus({ status: "error", connected: false, authenticated: false, message: missing, lastError: missing }, lifecycle.dataDir(), lifecycle.now());
        appendEmailRuntimeLog(lifecycle, { level: "error", event: "missing_config", message: missing });
        console.error(missing);
        return () => {};
      }

      // 启动前先校验一次，避免协议层抛出未归一的英文错误。
      try {
        if (!ref) assertEmailEndpoint(endpoint);
      } catch (error) {
        lifecycle.active = false;
        const message = normalizeEmailError(error);
        patchEmailStatus({ status: "error", connected: false, authenticated: false, message, lastError: message }, lifecycle.dataDir(), lifecycle.now());
        appendEmailRuntimeLog(lifecycle, { level: "error", event: "invalid_config", message });
        console.error(message);
        return () => {};
      }

      const controller = new AbortController();
      const share = ref ? createSharedPoll(endpoint.username, ref, controller.signal) : undefined;
      const dedupe = createEmailDedupe(500);
      const pending = new Set<Promise<EmailRecordDisposition>>();
      const pollInterval = Number.isFinite(dependencies.pollIntervalMs) && (dependencies.pollIntervalMs ?? 0) > 0
        ? Math.trunc(dependencies.pollIntervalMs as number)
        : EMAIL_POLL_INTERVAL_MS;
      const poll = dependencies.poll ?? runImapPoll;
      const ownAddresses = [endpoint.from, endpoint.username].filter(Boolean);
      // 服务器偶尔会回显认证原文，进入状态文件前先抹掉口令。
      const safeError = (error: unknown): string => redactEmailSecret(normalizeEmailError(error), endpoint.password);
      let lastUid = 0;
      let initialized = false;
      let connected = false;
      let closing: Promise<void> | undefined;

      const closeTransport = () => closing ??= (async () => {
        lifecycle.active = false;
        controller.abort();
        await Promise.allSettled([...pending]);
      })();
      startup?.onFailure(closeTransport);

      const recordFromMessage = (message: NormalizedEmail): EndpointMessageRecord | null => {
        const address = message.from.address;
        if (!address) return null;
        const conversationId = emailConversationId(address);
        if (!conversationId) return null;
        const rawMessage = [address, message.subject, textFromEmailEvent(message)].filter(Boolean).join("\n");
        const senderName = emailSenderName(message.from);
        const fallbackId = emailDedupeKey(message);
        const messageId = message.messageId || fallbackId || `email-${lifecycle.now().getTime()}`;
        return {
          time: message.date ?? Math.floor(lifecycle.now().getTime() / 1000),
          adapterType: "email",
          endpointType: "email",
          instanceId: lifecycle.instanceId() || undefined,
          rawMessage: rawMessage || "[邮件无正文]",
          messageId,
          conversationId,
          chatId: conversationId,
          userId: address,
          senderId: address,
          senderStableId: address,
          senderIdentityTrusted: true,
          senderName,
          identityNamespace: emailIdentityNamespace(endpoint.username),
          messageType: "text",
          repliedMessageId: message.inReplyTo,
          isSelf: isSelfEmail(message.from, ownAddresses),
          segments: rawMessage ? [{ type: "text", data: { text: rawMessage } }] : [],
          raw: {
            from: message.from,
            subject: message.subject,
            messageId: message.messageId,
            inReplyTo: message.inReplyTo
          }
        };
      };

      const handleMessage = (message: NormalizedEmail): void => {
        if (!lifecycle.active) return;
        const key = emailDedupeKey(message);
        if (!dedupe.admit(key)) {
          appendEmailRuntimeLog(lifecycle, { level: "warning", event: "duplicate_message", message: key });
          return;
        }
        const record = recordFromMessage(message);
        if (!record) {
          appendEmailRuntimeLog(lifecycle, { level: "warning", event: "skipped_message", message: "邮件缺少可用的发件人地址。" });
          return;
        }
        appendEmailRuntimeLog(lifecycle, {
          event: "inbound_message",
          message: "收到新邮件。",
          data: {
            messageId: record.messageId,
            conversationId: record.conversationId,
            isSelf: record.isSelf
          }
        });
        const current = readGatewayStatus(lifecycle.dataDir()).messageAdapters?.email as Record<string, unknown> | undefined;
        patchEmailStatus({
          status: "ready",
          connected: true,
          authenticated: true,
          lastMessageAt: lifecycle.now().toISOString(),
          messageCount: Number(current?.messageCount ?? 0) + 1
        }, lifecycle.dataDir(), lifecycle.now());
        const admitted = dispatchEmailRecord(record, {
          emailFrom: record.senderId,
          emailDisplayName: record.senderName,
          emailSubject: message.subject,
          emailMessageId: record.messageId,
          emailConversationId: record.conversationId,
          repliedMessageId: record.repliedMessageId
        }, dependencies.dispatchHandlers);
        // 轮询不阻塞在投递上：下一封邮件要继续处理，清理时统一等待在途投递。
        pending.add(admitted);
        void admitted.then(() => { pending.delete(admitted); }, error => {
          pending.delete(admitted);
          try {
            appendEmailRuntimeLog(lifecycle, { level: "error", event: "record_context_failed", message: safeError(error) });
          } catch (logError) {
            console.error("Failed to record the email routing error", logError);
          }
        });
      };

      const run = async (): Promise<void> => {
        // 先探一次连接，确认账号可用后再进入轮询，状态语义才准确。
        while (lifecycle.active) {
          try {
            const result = share ? await share() : await poll({ endpoint, lastUid, initialized, signal: controller.signal });
            if (!lifecycle.active) return;
            if ("lastUid" in result) lastUid = result.lastUid;
            initialized = true;
            const expired = "expired" in result && result.expired;
            if (!connected || expired) {
              connected = true;
              patchEmailStatus({
                status: "ready",
                connected: true,
                authenticated: true,
                lastError: "",
                account: endpoint.username, readOnly: Boolean(share), expired,
                message: expired ? "分享已过期，仅可查看历史邮件。" : `邮件消息端已连接：${endpoint.username}`
              }, lifecycle.dataDir(), lifecycle.now());
              appendEmailRuntimeLog(lifecycle, { event: "ready", message: "Mailbox authenticated" });
            }
            for (const message of result.messages) {
              if (!lifecycle.active) return;
              handleMessage("headers" in message ? normalizeEmailMessage(message) : message);
            }
            if (expired) return;
          } catch (error) {
            if (!lifecycle.active || controller.signal.aborted) return;
            const message = safeError(error);
            const fatal = isFatalEmailError(error);
            connected = false;
            patchEmailStatus({
              status: fatal ? "error" : "ready",
              connected: false,
              authenticated: false,
              lastError: message,
              message: fatal ? `邮件消息端已停止：${message}` : `邮件轮询失败，稍后重试：${message}`
            }, lifecycle.dataDir(), lifecycle.now());
            appendEmailRuntimeLog(lifecycle, { level: fatal ? "error" : "warning", event: fatal ? "poll_fatal" : "poll_failed", message });
            // 认证失败与 5xx 配置错误重试不会自愈，留在 error 状态等用户改配置。
            if (fatal) return;
            await wait(EMAIL_RETRY_DELAY_MS, controller.signal);
            continue;
          }
          if (!lifecycle.active) return;
          await wait(pollInterval, controller.signal);
        }
      };

      let disposal: Promise<void> | undefined;
      const dispose: MessageAdapterDispose = () => disposal ??= (async () => {
        try {
          await closeTransport();
        } catch (error) {
          const message = safeError(error);
          patchEmailStatus({ status: "error", connected: false, authenticated: false, lastError: message, message }, lifecycle.dataDir(), lifecycle.now());
          appendEmailRuntimeLog(lifecycle, { level: "error", event: "disconnect_error", message });
          throw error;
        }
        patchEmailStatus({
          status: "disabled",
          connected: false,
          authenticated: false,
          message: "邮件消息端已停止。"
        }, lifecycle.dataDir(), lifecycle.now());
        appendEmailRuntimeLog(lifecycle, { event: "disabled", message: "Email adapter disabled" });
      })();

      try {
        patchEmailStatus({ status: "running", connected: false, authenticated: false, message: "邮件消息端启动中。" }, lifecycle.dataDir(), lifecycle.now());
        appendEmailRuntimeLog(lifecycle, { event: "starting", message: "Starting Email adapter" });
        void run().catch(error => {
          // run() 自己吞掉可恢复错误；这里只兜住漏网异常，避免未处理的 Promise 拒绝。
          try {
            appendEmailRuntimeLog(lifecycle, { level: "error", event: "poll_crashed", message: safeError(error) });
          } catch (logError) {
            console.error("Failed to log the email poll failure", logError);
          }
        });
        return dispose;
      } catch (error) {
        void closeTransport().catch(() => { /* 启动失败时由同一个清理路径回收传输。 */ });
        const message = safeError(error);
        patchEmailStatus({ status: "error", connected: false, authenticated: false, lastError: message, message }, lifecycle.dataDir(), lifecycle.now());
        appendEmailRuntimeLog(lifecycle, { level: "error", event: "activation_failed", message, error });
        throw error;
      }
    }
  };
}
