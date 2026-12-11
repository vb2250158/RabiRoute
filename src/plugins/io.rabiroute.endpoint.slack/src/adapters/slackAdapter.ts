import fs from "node:fs";
import path from "node:path";
import { config } from "@rabiroute/host-api/config";
import { forwardMessage, forwardMessageWithCompletion, recordMessageContextOnly } from "@rabiroute/host-api/forwarding";
import { appendAdapterLogToDir } from "@rabiroute/host-api/history";
import type { EndpointMessageRecord } from "@rabiroute/host-api/history";
import type { ForwardTemplateValues } from "@rabiroute/host-api/routing/types";
import type { MessageAdapter } from "@rabiroute/host-api/adapters/messageAdapter";
import { recordDataMutationAudit } from "@rabiroute/host-api/observability/dataMutationAudit";
import {
  createSlackDeduper,
  createSlackSocketMode,
  fetchSlackAuthInfo,
  isSlackUserMessage,
  normalizeSlackError,
  normalizeSlackApiBaseUrl,
  registerSlackDisposer,
  slackConversationKey,
  slackIdentityNamespace,
  slackMessageKey,
  slackMessageType,
  slackReplyThreadTs,
  textFromSlackEvent,
  type SlackEndpoint,
  type SlackEventEnvelope,
  type SlackSocketModeSession
} from "../slack.js";

/**
 * 宿主的 `config` 是各端点共享的运行配置；Slack 字段由本包的 route-config.json
 * 经 route 投影注入，宿主源码不声明它们，所以这里按结构化读取而不改宿主动态。
 */
type SlackRouteConfig = {
  slackBotToken?: string;
  slackAppToken?: string;
  slackApiBaseUrl?: string;
  dataDir?: string;
  memoryDataDir?: string;
};

const routeConfig = config as unknown as SlackRouteConfig;

type GatewayStatus = {
  messageAdapters?: Record<string, Record<string, unknown>>;
  slack?: Record<string, unknown>;
};

function gatewayStatusPath(dataDir: string): string {
  return path.join(dataDir, "gateway-status.json");
}

function readGatewayStatus(dataDir: string): GatewayStatus {
  const statusPath = gatewayStatusPath(dataDir);
  if (!fs.existsSync(statusPath)) return {};
  try {
    return JSON.parse(fs.readFileSync(statusPath, "utf8")) as GatewayStatus;
  } catch {
    return {};
  }
}

function writeGatewayStatus(nextStatus: GatewayStatus, dataDir: string): void {
  try {
    fs.mkdirSync(dataDir, { recursive: true });
    fs.writeFileSync(gatewayStatusPath(dataDir), JSON.stringify(nextStatus, null, 2), "utf8");
    recordDataMutationAudit({ group: "gateway", event: "slack_adapter_status_committed", owner: "slack-adapter", action: "write-runtime-status", target: { type: "message-adapter", id: "slack" }, dataSource: { kind: "runtime", id: "gateway-status" }, outcome: "committed" });
  } catch (error) {
    recordDataMutationAudit({ level: "error", group: "gateway", event: "slack_adapter_status_write_failed", owner: "slack-adapter", action: "write-runtime-status", target: { type: "message-adapter", id: "slack" }, dataSource: { kind: "runtime", id: "gateway-status" }, outcome: "failed", error });
    throw error;
  }
}

/** messageAdapters.slack 与顶层 slack 同步写，兼容仍读旧形状的读取方。 */
function patchSlackStatus(patch: Record<string, unknown>, dataDir: string, now: Date): void {
  const status = readGatewayStatus(dataDir);
  const current = status.messageAdapters?.slack ?? {};
  const next = { ...current, ...patch, type: "slack", updatedAt: now.toISOString() };
  writeGatewayStatus({
    ...status,
    slack: { ...status.slack, ...next },
    messageAdapters: { ...status.messageAdapters, slack: next }
  }, dataDir);
}

export type SlackRecordDisposition = "forwarded" | "record_only";

function shouldRoute(record: EndpointMessageRecord): boolean {
  if (record.isSelf) return false;
  return ["text", "image", "file"].includes(record.messageType ?? "");
}

/**
 * 自身回显与不可路由的消息照样进对话记录，但不唤醒 Agent；普通用户消息走完整投递。
 */
export async function dispatchSlackRecord(
  record: EndpointMessageRecord,
  values: ForwardTemplateValues,
  handlers: {
    forward?: (...args: Parameters<typeof forwardMessage>) => unknown;
    recordOnly?: typeof recordMessageContextOnly;
  } = {}
): Promise<SlackRecordDisposition> {
  if (!shouldRoute(record)) {
    await (handlers.recordOnly ?? recordMessageContextOnly)("endpoint_message", record);
    return "record_only";
  }
  await (handlers.forward ?? forwardMessageWithCompletion ?? forwardMessage)("endpoint_message", record, values);
  return "forwarded";
}

export type SlackRecordContext = {
  envelope: SlackEventEnvelope;
  botUserId?: string;
};

export function recordFromSlackEnvelope(context: SlackRecordContext, now = Date.now()): EndpointMessageRecord | null {
  const { envelope, botUserId } = context;
  const event = envelope.event;
  if (!isSlackUserMessage(event)) return null;
  const channel = String(event.channel ?? "").trim();
  const conversationId = slackConversationKey(event);
  if (!channel || !conversationId) return null;

  const senderId = String(event.user ?? "").trim();
  const messageId = slackMessageKey(event) || `slack-${now}`;
  const messageType = slackMessageType(event);
  const threadTs = slackReplyThreadTs(event);
  const text = textFromSlackEvent(event).trim();
  const channelType = String(event.channel_type ?? "").trim();
  const isDirect = channelType === "im";
  const ts = Number(event.ts);

  const record: EndpointMessageRecord = {
    time: Number.isFinite(ts) && ts > 0 ? Math.floor(ts) : Math.floor(now / 1000),
    adapterType: "slack",
    endpointType: "slack",
    rawMessage: text || `[${messageType}]`,
    messageId,
    conversationId,
    chatId: channel,
    groupId: isDirect ? undefined : channel,
    userId: senderId || undefined,
    senderId: senderId || undefined,
    senderStableId: senderId || undefined,
    senderIdentityTrusted: true,
    senderName: String(event.username ?? "").trim() || senderId || undefined,
    identityNamespace: slackIdentityNamespace(envelope.teamId),
    messageType,
    repliedMessageId: threadTs,
    isSelf: Boolean(botUserId && senderId === botUserId) || Boolean(String(event.bot_id ?? "").trim()),
    segments: Array.isArray(event.files) ? event.files : undefined,
    botUserId,
    raw: envelope.payload
  };
  return record;
}

export function slackTemplateValues(record: EndpointMessageRecord, teamId?: string): ForwardTemplateValues {
  return {
    slackTeamId: teamId,
    slackChannelId: record.chatId,
    slackMessageId: String(record.messageId),
    slackThreadTs: record.repliedMessageId,
    slackUserId: record.senderId,
    slackConversationId: record.conversationId,
    repliedMessageId: record.repliedMessageId
  };
}

export type SlackAdapterDependencies = {
  endpoint?: () => SlackEndpoint;
  dataDir?: () => string;
  now?: () => Date;
  createSession?: typeof createSlackSocketMode;
  authInfo?: typeof fetchSlackAuthInfo;
  dispatchHandlers?: Parameters<typeof dispatchSlackRecord>[2];
};

export function createSlackAdapter(dependencies: SlackAdapterDependencies = {}): MessageAdapter {
  return {
    type: "slack",
    start(startup) {
      const endpoint: SlackEndpoint = dependencies.endpoint?.() ?? {
        botToken: routeConfig.slackBotToken ?? "",
        appToken: routeConfig.slackAppToken ?? "",
        apiBaseUrl: normalizeSlackApiBaseUrl(routeConfig.slackApiBaseUrl)
      };
      const dataDir = dependencies.dataDir ?? (() => routeConfig.dataDir ?? config.dataDir);
      const now = dependencies.now ?? (() => new Date());
      let active = true;
      const pending = new Set<Promise<unknown>>();
      const dedupe = createSlackDeduper();

      const log = (record: Parameters<typeof appendAdapterLogToDir>[1]): void => {
        try {
          appendAdapterLogToDir("slack", record, dataDir());
        } catch (error) {
          console.error("Failed to append the Slack adapter log", error);
        }
      };

      // 凭据缺失只写错误状态，不抛异常：端点停在这一态，其它端点与 Gateway 照常运行。
      if (!endpoint.botToken.trim() || !endpoint.appToken.trim()) {
        const missing = [!endpoint.botToken.trim() ? "slackBotToken" : "", !endpoint.appToken.trim() ? "slackAppToken" : ""].filter(Boolean).join("、");
        const message = `Slack 消息端缺少 ${missing}，请先保存 Bot Token 与 App-Level Token。`;
        try {
          patchSlackStatus({ status: "error", connected: false, authenticated: false, message, lastError: message }, dataDir(), now());
          log({ level: "error", event: "missing_config", message });
        } catch (error) {
          console.error("Failed to record the Slack configuration error", error);
        }
        return () => {};
      }

      let session: SlackSocketModeSession | undefined;
      let botUserId: string | undefined;
      let authenticated = false;
      let messageCount = Number(readGatewayStatus(dataDir()).messageAdapters?.slack?.messageCount ?? 0);
      let closing: Promise<void> | undefined;

      const closeTransport = (): Promise<void> => closing ??= (async () => {
        active = false;
        try {
          await session?.close();
        } finally {
          await Promise.allSettled([...pending]);
        }
      })();

      // 必须在建连前登记：激活被取消或启动失败时宿主用它清理半开的连接。
      startup?.onFailure(() => { void closeTransport(); });
      const unregisterDisposer = registerSlackDisposer(() => { void closeTransport(); });

      const recordInbound = (envelope: SlackEventEnvelope): void => {
        if (!active) return;
        const record = recordFromSlackEnvelope({ envelope, botUserId }, now().getTime());
        if (!record) return;
        if (!dedupe.admit(String(record.messageId))) {
          log({ event: "duplicate_message_skipped", message: String(record.messageId), data: { conversationId: record.conversationId } });
          return;
        }
        messageCount += 1;
        try {
          patchSlackStatus({
            status: authenticated ? "ready" : "running",
            connected: session?.isConnected() ?? false,
            authenticated,
            lastMessageAt: now().toISOString(),
            messageCount
          }, dataDir(), now());
        } catch (error) {
          log({ level: "error", event: "status_write_failed", message: normalizeSlackError(error) });
        }
        log({
          event: "inbound_message",
          message: record.rawMessage.slice(0, 500),
          data: {
            messageId: record.messageId,
            conversationId: record.conversationId,
            senderId: record.senderId,
            messageType: record.messageType,
            repliedMessageId: record.repliedMessageId
          }
        });

        const admitted = dispatchSlackRecord(record, slackTemplateValues(record, envelope.teamId), dependencies.dispatchHandlers);
        pending.add(admitted);
        void admitted.then(() => { pending.delete(admitted); }, error => {
          pending.delete(admitted);
          log({ level: "error", event: "record_context_failed", message: normalizeSlackError(error) });
        });
      };

      try {
        patchSlackStatus({ status: "running", connected: false, authenticated: false, message: "Slack 消息端启动中。" }, dataDir(), now());
        log({ event: "starting", message: "Starting Slack Socket Mode" });
        session = (dependencies.createSession ?? createSlackSocketMode)({
          endpoint,
          onEvent: envelope => recordInbound(envelope),
          onStatus: status => {
            if (!active) return;
            const messages: Record<string, string> = {
              connecting: "Slack Socket Mode 连接中。",
              connected: "Slack Socket Mode 已连接。",
              disconnected: `Slack Socket Mode 已断开：${status.reason ?? "未知原因"}`,
              reconnecting: `Slack Socket Mode 重连中（第 ${status.attempt ?? 1} 次）。`
            };
            try {
              patchSlackStatus({
                status: "running",
                connected: status.connected,
                authenticated: status.connected ? authenticated : false,
                message: messages[status.kind] ?? "Slack 状态更新。",
                lastError: status.kind === "disconnected" ? (status.reason ?? "") : ""
              }, dataDir(), now());
            } catch (error) {
              log({ level: "error", event: "status_write_failed", message: normalizeSlackError(error) });
            }
            log({ level: status.kind === "disconnected" ? "warning" : "info", event: `socket_${status.kind}`, message: status.reason });
          },
          onFrameError: message => log({ level: "error", event: "socket_frame_error", message })
        });

        // hello 只证明 App-Level Token 可用；bot token 由 auth.test 校验。
        void session.ready.then(async () => {
          if (!active) return;
          const info = await (dependencies.authInfo ?? fetchSlackAuthInfo)(endpoint);
          if (!active) return;
          if (info.ok) {
            botUserId = info.botUserId ?? info.botId;
            authenticated = true;
            patchSlackStatus({ status: "ready", connected: session?.isConnected() ?? true, authenticated: true, message: "Slack 机器人已鉴权。", lastError: "" }, dataDir(), now());
            log({ event: "authenticated", message: info.botUserId ?? info.botId ?? "bot" });
          } else {
            const message = `Slack auth.test 失败：${info.error ?? "unknown_error"}`;
            patchSlackStatus({ status: "error", connected: session?.isConnected() ?? false, authenticated: false, lastError: message, message }, dataDir(), now());
            log({ level: "error", event: "auth_failed", message });
          }
        }).catch(error => {
          if (!active) return;
          const message = normalizeSlackError(error);
          try {
            patchSlackStatus({ status: "error", connected: false, authenticated: false, lastError: message, message }, dataDir(), now());
          } catch { /* 状态写入失败已由 writeGatewayStatus 记录 */ }
          log({ level: "error", event: "startup_failed", message });
        });

        let disposal: Promise<void> | undefined;
        return () => disposal ??= (async () => {
          unregisterDisposer();
          try {
            await closeTransport();
          } catch (error) {
            const message = normalizeSlackError(error);
            patchSlackStatus({ status: "error", connected: false, authenticated: false, lastError: message, message }, dataDir(), now());
            log({ level: "error", event: "disconnect_error", message });
            throw error;
          }
          patchSlackStatus({ status: "disabled", connected: false, authenticated: false, message: "Slack 消息端已停止。" }, dataDir(), now());
          log({ event: "disabled", message: "Slack adapter disabled" });
        })();
      } catch (error) {
        void closeTransport().catch(() => { /* 启动失败与清理共用同一条流程 */ });
        const message = normalizeSlackError(error);
        try {
          patchSlackStatus({ status: "error", connected: false, authenticated: false, lastError: message, message }, dataDir(), now());
          log({ level: "error", event: "activation_failed", message, error });
        } catch { /* 已经在失败路径上，不再覆盖原始错误 */ }
        throw error;
      }
    }
  };
}
