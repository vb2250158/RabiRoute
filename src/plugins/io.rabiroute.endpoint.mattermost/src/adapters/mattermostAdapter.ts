import fs from "node:fs";
import path from "node:path";
import { config } from "@rabiroute/host-api/config";
import {
  appendAdapterLogToDir,
  type AdapterLogInput,
  type EndpointMessageRecord
} from "@rabiroute/host-api/history";
import { forwardMessageWithCompletion, recordMessageContextOnly } from "@rabiroute/host-api/forwarding";
import type { ForwardTemplateValues } from "@rabiroute/host-api/routing/types";
import type { MessageAdapter, MessageAdapterDispose } from "@rabiroute/host-api/adapters/messageAdapter";
import {
  createMattermostDedupe,
  fetchMattermostBotIdentity,
  isSelfMattermostSender,
  mattermostAuthFrame,
  mattermostIdentityNamespace,
  mattermostWsUrl,
  normalizeMattermostBaseUrl,
  normalizeMattermostError,
  parseMattermostEvent,
  type MattermostBotIdentity,
  type MattermostEndpoint,
  type MattermostInboundMessage
} from "../mattermost.js";

type GatewayStatus = {
  messageAdapters?: Record<string, Record<string, unknown>>;
  mattermost?: Record<string, unknown>;
};

function gatewayStatusPath(dataDir: string): string {
  return path.join(dataDir, "gateway-status.json");
}

function readGatewayStatus(dataDir = config.dataDir): GatewayStatus {
  const statusPath = gatewayStatusPath(dataDir);
  if (!fs.existsSync(statusPath)) return {};
  try {
    return JSON.parse(fs.readFileSync(statusPath, "utf8")) as GatewayStatus;
  } catch {
    return {};
  }
}

function writeGatewayStatus(nextStatus: GatewayStatus, dataDir = config.dataDir): void {
  const statusPath = gatewayStatusPath(dataDir);
  fs.mkdirSync(dataDir, { recursive: true });
  fs.writeFileSync(statusPath, JSON.stringify(nextStatus, null, 2), "utf8");
}

/** 兼容旧读取方：`messageAdapters.mattermost` 是权威形状，顶层同名镜像一份。 */
export function patchMattermostStatus(
  patch: Record<string, unknown>,
  dataDir = config.dataDir,
  now = new Date()
): void {
  const status = readGatewayStatus(dataDir);
  const current = status.messageAdapters?.mattermost ?? {};
  const next: Record<string, unknown> = {
    ...current,
    ...patch,
    type: "mattermost",
    updatedAt: now.toISOString()
  };
  writeGatewayStatus({
    ...status,
    mattermost: { ...status.mattermost, ...next },
    messageAdapters: { ...status.messageAdapters, mattermost: next }
  }, dataDir);
}

export type MattermostAdapterSettings = {
  baseUrl: string;
  token: string;
  teamId: string;
};

// 路由字段由本包 route-config.json 投影到宿主 config；按名字读取，宿主不必为每个端点加类型。
const routeConfig = config as unknown as Record<string, unknown>;

function readStringField(field: string, envName: string): string {
  const projected = typeof routeConfig[field] === "string" ? String(routeConfig[field]).trim() : "";
  return projected || (process.env[envName] ?? "").trim();
}

export function readMattermostSettings(): MattermostAdapterSettings {
  return {
    baseUrl: normalizeMattermostBaseUrl(readStringField("mattermostBaseUrl", "MATTERMOST_BASE_URL")),
    token: readStringField("mattermostBotToken", "MATTERMOST_BOT_TOKEN"),
    teamId: readStringField("mattermostTeamId", "MATTERMOST_TEAM_ID")
  };
}

/** 只描述本端点需要的 WebSocket 表面，便于单测注入假连接。 */
export type MattermostSocketLike = {
  addEventListener(type: string, listener: (event: unknown) => void): void;
  send(data: string): void;
  close(): void;
  readyState?: number;
};

function defaultCreateSocket(url: string): MattermostSocketLike {
  const WebSocketImpl = (globalThis as { WebSocket?: new (url: string) => unknown }).WebSocket;
  if (typeof WebSocketImpl !== "function") {
    throw new Error("Mattermost 消息端需要 Node 22+ 提供的全局 WebSocket。");
  }
  return new WebSocketImpl(url) as MattermostSocketLike;
}

/** W3C WebSocket 的 message 事件把正文放在 event.data；不同实现可能给字符串或二进制。 */
function socketFrameText(event: unknown): string {
  const data = (event as { data?: unknown } | undefined)?.data;
  if (typeof data === "string") return data;
  if (data instanceof ArrayBuffer) return Buffer.from(data).toString("utf8");
  if (ArrayBuffer.isView(data)) {
    return Buffer.from(data.buffer, data.byteOffset, data.byteLength).toString("utf8");
  }
  return "";
}

function socketErrorText(event: unknown): unknown {
  const record = event as { error?: unknown; message?: unknown } | undefined;
  return record?.error ?? record?.message ?? event;
}

function endpointScope(settings: MattermostAdapterSettings): string {
  if (settings.teamId) return settings.teamId;
  try {
    return new URL(normalizeMattermostBaseUrl(settings.baseUrl)).host;
  } catch {
    return "mattermost";
  }
}

function recordFromInbound(
  inbound: MattermostInboundMessage,
  settings: MattermostAdapterSettings,
  bot: MattermostBotIdentity | undefined,
  now: Date
): EndpointMessageRecord {
  const conversationId = inbound.conversationId;
  const self = isSelfMattermostSender(
    { userId: inbound.userId, senderName: inbound.senderName },
    { id: bot?.id, username: bot?.username }
  );
  return {
    time: inbound.createAt || Math.floor(now.getTime() / 1000),
    adapterType: "mattermost",
    endpointType: "mattermost",
    instanceId: endpointScope(settings),
    // 空正文也要留占位，否则纯附件消息会被下游当作空消息丢弃。
    rawMessage: inbound.text || `[${inbound.messageType}]`,
    messageId: inbound.postId,
    conversationId,
    chatId: inbound.channelId,
    groupId: inbound.channelId,
    userId: inbound.userId,
    senderId: inbound.userId,
    senderStableId: inbound.userId,
    senderIdentityTrusted: true,
    senderName: inbound.senderName || inbound.userId,
    identityNamespace: mattermostIdentityNamespace(settings.baseUrl, inbound.teamId || settings.teamId),
    messageType: inbound.messageType,
    ...(inbound.rootId ? { repliedMessageId: inbound.rootId } : {}),
    isSelf: self,
    segments: [{ type: inbound.messageType, data: inbound.raw }],
    botUserId: bot?.id,
    // 事件原文含令牌无关的频道与作者信息，这里只保留已脱敏摘要。
    raw: inbound.raw
  };
}

export type MattermostAdapterDependencies = {
  settings?: () => MattermostAdapterSettings;
  dataDir?: () => string;
  now?: () => Date;
  createSocket?: (url: string) => MattermostSocketLike;
  fetchBotIdentity?: (endpoint: MattermostEndpoint) => Promise<MattermostBotIdentity | undefined>;
  forward?: typeof forwardMessageWithCompletion;
  recordOnly?: typeof recordMessageContextOnly;
  appendLog?: (record: AdapterLogInput, dataDir: string) => void;
};

/**
 * Mattermost 入站走 WebSocket 长连接：先连上 `/api/v4/websocket`，再发首帧
 * `authentication_challenge`。全局 WebSocket 不能带自定义请求头，所以令牌只能走首帧，
 * 鉴权完成的标志是服务端回 `{status:"OK", seq_reply:1}`。
 */
export function createMattermostAdapter(
  dependencies: MattermostAdapterDependencies = {}
): MessageAdapter {
  return {
    type: "mattermost",
    start(startup): MessageAdapterDispose {
      const settings = dependencies.settings?.() ?? readMattermostSettings();
      const lifecycle = {
        active: true,
        dataDir: dependencies.dataDir ?? (() => config.dataDir),
        now: dependencies.now ?? (() => new Date())
      };
      const appendRuntimeLog = (record: AdapterLogInput) => {
        try {
          (dependencies.appendLog ?? ((entry, dataDir) => appendAdapterLogToDir("mattermost", entry, dataDir)))(
            record,
            lifecycle.dataDir()
          );
        } catch (error) {
          console.error("Failed to append Mattermost runtime log", error);
        }
      };
      const patchStatus = (patch: Record<string, unknown>, now = lifecycle.now()) => {
        try {
          patchMattermostStatus(patch, lifecycle.dataDir(), now);
        } catch (error) {
          console.error("Failed to update Mattermost runtime status", error);
        }
      };

      const missing = [
        settings.baseUrl ? "" : "mattermostBaseUrl",
        settings.token ? "" : "mattermostBotToken"
      ].filter(Boolean);
      if (missing.length > 0 || !settings.baseUrl) {
        lifecycle.active = false;
        const message = `Mattermost 消息端未启动：缺少 ${missing.join("、") || "mattermostBaseUrl"}。请在消息端卡片填写服务器地址与机器人令牌。`;
        patchStatus({ status: "error", connected: false, authenticated: false, lastError: message, message, missing });
        appendRuntimeLog({ level: "error", event: "missing_config", message, data: { missing } });
        console.error(message);
        return () => {};
      }

      const endpoint: MattermostEndpoint = {
        baseUrl: settings.baseUrl,
        token: settings.token,
        teamId: settings.teamId
      };
      const dedupe = createMattermostDedupe(500);
      const pending = new Set<Promise<unknown>>();
      const forward = dependencies.forward ?? forwardMessageWithCompletion;
      const recordOnly = dependencies.recordOnly ?? recordMessageContextOnly;
      const lookupIdentity = dependencies.fetchBotIdentity ?? fetchMattermostBotIdentity;

      let socket: MattermostSocketLike | undefined;
      let seq = 0;
      let reconnectAttempt = 0;
      let reconnectTimer: NodeJS.Timeout | undefined;
      let botIdentity: MattermostBotIdentity | undefined;
      let identityLookup: Promise<MattermostBotIdentity | undefined> | undefined;
      let lastIdentityAttemptAt = 0;
      let duplicateCount = 0;

      const track = (task: Promise<unknown>, onError: AdapterLogInput) => {
        pending.add(task);
        void task.then(() => pending.delete(task), error => {
          pending.delete(task);
          appendRuntimeLog({ ...onError, message: normalizeMattermostError(error) });
        });
      };

      /**
       * 自身身份既是防回环依据，也用于回填 botUserId。
       * 查询失败不阻断消息处理：1 分钟内的重复尝试被节流，降级为「身份未知」。
       */
      const ensureBotIdentity = (): Promise<MattermostBotIdentity | undefined> => {
        if (botIdentity) return Promise.resolve(botIdentity);
        if (identityLookup) return identityLookup;
        const nowMs = lifecycle.now().getTime();
        if (nowMs - lastIdentityAttemptAt < 60_000) return Promise.resolve(undefined);
        lastIdentityAttemptAt = nowMs;
        identityLookup = (async () => {
          try {
            const identity = await lookupIdentity(endpoint);
            if (identity) botIdentity = identity;
            if (!identity) {
              patchStatus({ botIdentityKnown: false, message: "Mattermost 机器人身份查询未返回 id，防回环仅依据发送者用户名。" });
            }
            return identity;
          } catch (error) {
            const message = normalizeMattermostError(error);
            patchStatus({ botIdentityKnown: false, lastIdentityError: message });
            appendRuntimeLog({ level: "warning", event: "identity_lookup_failed", message });
            return undefined;
          } finally {
            identityLookup = undefined;
          }
        })();
        return identityLookup;
      };

      const handlePosted = async (inbound: MattermostInboundMessage): Promise<void> => {
        if (!dedupe.admit(inbound.postId)) {
          duplicateCount += 1;
          patchStatus({ duplicateCount, lastDuplicateAt: lifecycle.now().toISOString() });
          appendRuntimeLog({
            event: "duplicate_ignored",
            message: `忽略重复的 Mattermost 消息 ${inbound.postId}。`,
            data: { postId: inbound.postId }
          });
          return;
        }
        const bot = await ensureBotIdentity();
        if (!lifecycle.active) return;
        const record = recordFromInbound(inbound, settings, bot, lifecycle.now());
        const current = readGatewayStatus(lifecycle.dataDir()).messageAdapters?.mattermost ?? {};
        patchStatus({
          status: "ready",
          connected: true,
          authenticated: true,
          botIdentityKnown: Boolean(botIdentity?.id),
          lastMessageAt: lifecycle.now().toISOString(),
          messageCount: Number(current.messageCount ?? 0) + 1
        });
        appendRuntimeLog({
          event: "inbound_message",
          message: String(record.rawMessage).slice(0, 500),
          data: {
            postId: record.messageId,
            conversationId: record.conversationId,
            senderId: record.senderId,
            messageType: record.messageType,
            isSelf: record.isSelf,
            repliedMessageId: record.repliedMessageId
          }
        });
        const values: ForwardTemplateValues = {
          mattermostChannelId: record.chatId,
          mattermostConversationId: record.conversationId,
          mattermostPostId: record.messageId,
          mattermostUserId: record.senderId,
          mattermostTeamId: inbound.teamId || settings.teamId,
          mattermostMessageType: record.messageType,
          repliedMessageId: record.repliedMessageId
        };
        // 自身回声和普通入站都留证据，但只有真实对方消息会唤醒 Agent。
        if (record.isSelf) await recordOnly("endpoint_message", record);
        else await forward("endpoint_message", record, values);
      };

      const handleFrame = (text: string) => {
        if (!text) return;
        let frame: unknown;
        try {
          frame = JSON.parse(text) as unknown;
        } catch {
          appendRuntimeLog({ level: "warning", event: "invalid_frame", message: "Mattermost WebSocket 帧不是合法 JSON。" });
          return;
        }
        const record = (frame && typeof frame === "object" ? frame : {}) as Record<string, unknown>;
        const status = typeof record.status === "string" ? record.status : "";
        if (status === "OK") {
          patchStatus({
            status: "ready",
            connected: true,
            authenticated: true,
            message: "Mattermost 机器人已完成 WebSocket 鉴权。",
            lastError: ""
          });
          appendRuntimeLog({ event: "authenticated", message: "Mattermost websocket authenticated" });
          void ensureBotIdentity();
          return;
        }
        if (status === "FAIL") {
          const detail = normalizeMattermostError(record.error ?? record);
          const message = `Mattermost WebSocket 鉴权失败：${detail}`;
          patchStatus({ status: "error", connected: true, authenticated: false, message, lastError: message });
          appendRuntimeLog({ level: "error", event: "authentication_failed", message });
          return;
        }
        const parsed = parseMattermostEvent(record, { now: () => lifecycle.now().getTime() });
        if (!parsed.ok) {
          if (parsed.reason !== "unsupported_event") {
            appendRuntimeLog({ event: "event_ignored", message: `已忽略 Mattermost 事件：${parsed.reason}` });
          }
          return;
        }
        track(handlePosted(parsed.message), { level: "error", event: "record_context_failed", message: "" });
      };

      const scheduleReconnect = () => {
        if (!lifecycle.active || reconnectTimer) return;
        const delay = Math.min(30_000, 1_000 * 2 ** Math.min(reconnectAttempt, 5));
        reconnectAttempt += 1;
        patchStatus({
          status: "running",
          connected: false,
          authenticated: false,
          reconnectAttempt,
          message: `Mattermost WebSocket 已断开，${Math.round(delay / 1000)} 秒后重连。`
        });
        reconnectTimer = setTimeout(() => {
          reconnectTimer = undefined;
          if (lifecycle.active) connect();
        }, delay);
        reconnectTimer.unref?.();
      };

      const connect = (): void => {
        let next: MattermostSocketLike;
        try {
          next = (dependencies.createSocket ?? defaultCreateSocket)(mattermostWsUrl(settings.baseUrl));
        } catch (error) {
          const message = normalizeMattermostError(error);
          patchStatus({ status: "error", connected: false, authenticated: false, lastError: message, message });
          appendRuntimeLog({ level: "error", event: "socket_create_failed", message });
          return;
        }
        socket = next;
        seq = 0;
        const isCurrent = () => lifecycle.active && socket === next;
        next.addEventListener("open", () => {
          if (!isCurrent()) return;
          seq = 0;
          patchStatus({
            status: "running",
            connected: true,
            authenticated: false,
            message: "Mattermost WebSocket 已连接，正在鉴权。",
            lastError: ""
          });
          appendRuntimeLog({ event: "connected", message: "Mattermost websocket connected" });
          try {
            seq += 1;
            // 全局 WebSocket 无法携带 Authorization 头，鉴权必须走这一帧。
            next.send(JSON.stringify(mattermostAuthFrame(settings.token, seq)));
          } catch (error) {
            const message = normalizeMattermostError(error);
            patchStatus({ status: "error", connected: true, authenticated: false, lastError: message, message });
            appendRuntimeLog({ level: "error", event: "authentication_send_failed", message });
          }
        });
        next.addEventListener("message", event => {
          if (!isCurrent()) return;
          handleFrame(socketFrameText(event));
        });
        next.addEventListener("error", event => {
          if (!isCurrent()) return;
          const message = normalizeMattermostError(socketErrorText(event));
          patchStatus({ status: "error", lastError: message, message });
          appendRuntimeLog({ level: "error", event: "socket_error", message });
        });
        next.addEventListener("close", () => {
          if (!isCurrent()) return;
          socket = undefined;
          patchStatus({
            status: "running",
            connected: false,
            authenticated: false,
            message: "Mattermost WebSocket 连接已关闭。"
          });
          appendRuntimeLog({ level: "warning", event: "disconnected", message: "Mattermost websocket closed" });
          scheduleReconnect();
        });
      };

      let closing: Promise<void> | undefined;
      const closeTransport = () => closing ??= (async () => {
        lifecycle.active = false;
        if (reconnectTimer) {
          clearTimeout(reconnectTimer);
          reconnectTimer = undefined;
        }
        const current = socket;
        socket = undefined;
        try {
          current?.close();
        } finally {
          await Promise.allSettled([...pending]);
        }
      })();
      startup?.onFailure(closeTransport);

      let disposal: Promise<void> | undefined;
      const dispose: MessageAdapterDispose = () => disposal ??= (async () => {
        try {
          await closeTransport();
        } catch (error) {
          const message = normalizeMattermostError(error);
          patchStatus({ status: "error", connected: false, authenticated: false, lastError: message, message });
          appendRuntimeLog({ level: "error", event: "disconnect_error", message });
          throw error;
        }
        patchStatus({
          status: "disabled",
          connected: false,
          authenticated: false,
          message: "Mattermost 消息端已停止。"
        });
        appendRuntimeLog({ event: "disabled", message: "Mattermost adapter disabled" });
      })();

      try {
        patchStatus({
          status: "running",
          connected: false,
          authenticated: false,
          message: "Mattermost 消息端启动中。"
        });
        appendRuntimeLog({ event: "starting", message: "Starting Mattermost adapter" });
        connect();
        return dispose;
      } catch (error) {
        void closeTransport().catch(() => { /* 同一清理飞行由启动方观察 */ });
        const message = normalizeMattermostError(error);
        patchStatus({ status: "error", connected: false, authenticated: false, lastError: message, message });
        appendRuntimeLog({ level: "error", event: "activation_failed", message, error });
        throw error;
      }
    }
  };
}
