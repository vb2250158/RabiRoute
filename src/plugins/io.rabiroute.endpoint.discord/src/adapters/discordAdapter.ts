import fs from "node:fs";
import path from "node:path";
import { config } from "@rabiroute/host-api/config";
import { forwardMessage, forwardMessageWithCompletion, recordMessageContextOnly } from "@rabiroute/host-api/forwarding";
import { appendAdapterLogToDir } from "@rabiroute/host-api/history";
import type { AdapterLogInput, EndpointMessageRecord } from "@rabiroute/host-api/history";
import type { ForwardTemplateValues } from "@rabiroute/host-api/routing/types";
import type { MessageAdapter, MessageAdapterDispose } from "@rabiroute/host-api/adapters/messageAdapter";
import { recordDataMutationAudit } from "@rabiroute/host-api/observability/dataMutationAudit";
import {
  assertDiscordEndpoint,
  createDiscordDedupe,
  discordEndpointFromValues,
  discordGatewaySocketUrl,
  discordIdentifyPayload,
  discordReconnectDelayMs,
  discordResumePayload,
  fetchDiscordGateway,
  initialDiscordGatewayState,
  nextGatewayAction,
  normalizeDiscordError,
  normalizeDiscordMessage,
  type DiscordEndpoint,
  type DiscordGatewayAction,
  type DiscordGatewayEvent,
  type DiscordGatewayPayload,
  type DiscordGatewayState
} from "../discord.js";

type GatewayStatus = {
  messageAdapters?: Record<string, Record<string, unknown>>;
  discord?: Record<string, unknown>;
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
    recordDataMutationAudit({ group: "gateway", event: "discord_adapter_status_committed", owner: "discord-adapter", action: "write-runtime-status", target: { type: "message-adapter", id: "discord" }, dataSource: { kind: "runtime", id: "gateway-status" }, outcome: "committed" });
  } catch (error) {
    recordDataMutationAudit({ level: "error", group: "gateway", event: "discord_adapter_status_write_failed", owner: "discord-adapter", action: "write-runtime-status", target: { type: "message-adapter", id: "discord" }, dataSource: { kind: "runtime", id: "gateway-status" }, outcome: "failed", error });
    throw error;
  }
}

/**
 * 每个端口写两处：messageAdapters 供新读取方，顶层同名字段兼容旧读取方。
 * 与 wecom 保持一致，避免管理卡片因端点不同而读不到状态。
 */
function patchDiscordStatus(patch: Record<string, unknown>, dataDir = config.dataDir, now = new Date()): void {
  const status = readGatewayStatus(dataDir);
  const current = status.messageAdapters?.discord ?? {};
  const next = { ...current, ...patch, type: "discord", updatedAt: now.toISOString() };
  writeGatewayStatus({
    ...status,
    discord: { ...status.discord, ...next },
    messageAdapters: { ...status.messageAdapters, discord: next }
  }, dataDir);
}

function appendDiscordRuntimeLog(
  lifecycle: Pick<DiscordAdapterLifecycle, "dataDir">,
  record: AdapterLogInput
): void {
  appendAdapterLogToDir("discord", record, lifecycle.dataDir());
}

function discordMessagesPath(dataDir: string): string {
  return path.join(dataDir, "discord-messages.jsonl");
}

/** 与 wecom-messages.jsonl 同构：按实例私有运行目录追加，便于排障与重放。 */
function appendDiscordMessageToDir(record: EndpointMessageRecord, dataDir: string): void {
  try {
    fs.mkdirSync(dataDir, { recursive: true });
    fs.appendFileSync(discordMessagesPath(dataDir), `${JSON.stringify(record)}\n`, "utf8");
  } catch (error) {
    recordDataMutationAudit({ level: "error", group: "conversation", event: "discord_message_history_append_failed", owner: "discord-adapter", action: "append", target: { type: "message", id: String(record.messageId) }, dataSource: { kind: "ledger", id: "route-data/discord-messages.jsonl" }, outcome: "failed", error });
  }
}

export type DiscordRecordDisposition = "forwarded" | "record_only";

/**
 * 记录与唤醒分开：自身回声、以及无法识别的空消息只留上下文，不惊动 Agent；
 * 普通用户消息走宿主转发入口，由宿主决定 Route、角色与自动化。
 */
export async function dispatchDiscordRecord(
  record: EndpointMessageRecord,
  values: ForwardTemplateValues,
  handlers: {
    forward?: (...args: Parameters<typeof forwardMessage>) => unknown;
    recordOnly?: typeof recordMessageContextOnly;
  } = {}
): Promise<DiscordRecordDisposition> {
  if (record.isSelf || record.messageType === "unknown" || !record.rawMessage.trim()) {
    await (handlers.recordOnly ?? recordMessageContextOnly)("endpoint_message", record);
    return "record_only";
  }
  await (handlers.forward ?? forwardMessageWithCompletion ?? forwardMessage)("endpoint_message", record, values);
  return "forwarded";
}

/** 本文件不依赖 ws 包：Node 22+ 的全局 WebSocket 足够，且 Discord 不需要自定义请求头。 */
type DiscordSocketLike = {
  readonly readyState: number;
  send(data: string): void;
  close(code?: number, reason?: string): void;
  addEventListener(type: "open", listener: () => void): void;
  addEventListener(type: "message", listener: (event: { data: unknown }) => void): void;
  addEventListener(type: "close", listener: (event: { code?: number; reason?: string }) => void): void;
  addEventListener(type: "error", listener: (event: unknown) => void): void;
};

type DiscordSocketConstructor = new (url: string) => DiscordSocketLike;

type DiscordAdapterLifecycle = {
  active: boolean;
  dataDir(): string;
  memoryDataDir(): string;
  now(): Date;
};

export type DiscordAdapterDependencies = {
  endpoint?: () => DiscordEndpoint;
  dataDir?: () => string;
  memoryDataDir?: () => string;
  now?: () => Date;
  fetch?: typeof fetch;
  createSocket?: (url: string) => DiscordSocketLike;
  dispatchHandlers?: Parameters<typeof dispatchDiscordRecord>[2];
};

function endpointFromConfig(): DiscordEndpoint {
  // 端点拥有的 Route 字段通过宿主 config 端口注入，与 src/discordVariant.ts 同一归一入口。
  return discordEndpointFromValues(config as unknown as Readonly<Record<string, unknown>>);
}

function resolveSocketFactory(): (url: string) => DiscordSocketLike {
  const constructor = (globalThis as { WebSocket?: DiscordSocketConstructor }).WebSocket;
  if (typeof constructor !== "function") {
    throw new Error("当前 Node 运行时没有全局 WebSocket；Discord 消息端需要 Node 22 或更新版本。");
  }
  return url => new constructor(url);
}

function namedFrame(frame: unknown): { name: string; data: Record<string, unknown> } | null {
  if (!frame || typeof frame !== "object" || Array.isArray(frame)) return null;
  const record = frame as Record<string, unknown>;
  if (record.op !== 0) return null;
  const name = typeof record.t === "string" ? record.t : "";
  const data = record.d && typeof record.d === "object" && !Array.isArray(record.d)
    ? record.d as Record<string, unknown>
    : {};
  return name ? { name, data } : null;
}

export function createDiscordAdapter(dependencies: DiscordAdapterDependencies = {}): MessageAdapter {
  return {
    type: "discord",
    start(startup) {
      const endpoint = dependencies.endpoint?.() ?? endpointFromConfig();
      const lifecycle: DiscordAdapterLifecycle = {
        active: true,
        dataDir: dependencies.dataDir ?? (() => config.dataDir),
        memoryDataDir: dependencies.memoryDataDir ?? (() => config.memoryDataDir),
        now: dependencies.now ?? (() => new Date())
      };
      const log = (record: AdapterLogInput): void => appendDiscordRuntimeLog(lifecycle, record);

      // 配置缺失只写状态与日志，不抛异常：抛异常会让整个 Gateway 换代失败。
      try {
        assertDiscordEndpoint(endpoint);
      } catch (error) {
        lifecycle.active = false;
        const message = normalizeDiscordError(error);
        patchDiscordStatus({ status: "error", connected: false, authenticated: false, message, lastError: message }, lifecycle.dataDir(), lifecycle.now());
        log({ level: "error", event: "missing_config", message });
        console.error(message);
        return () => {};
      }

      let socketFactory: (url: string) => DiscordSocketLike;
      try {
        socketFactory = dependencies.createSocket ?? resolveSocketFactory();
      } catch (error) {
        lifecycle.active = false;
        const message = normalizeDiscordError(error);
        patchDiscordStatus({ status: "error", connected: false, authenticated: false, message, lastError: message }, lifecycle.dataDir(), lifecycle.now());
        log({ level: "error", event: "missing_websocket", message });
        console.error(message);
        return () => {};
      }

      const dedupe = createDiscordDedupe(500);
      const pending = new Set<Promise<DiscordRecordDisposition>>();
      let gatewayState: DiscordGatewayState = initialDiscordGatewayState();
      let socket: DiscordSocketLike | undefined;
      let socketClosed = true;
      let heartbeat: ReturnType<typeof setInterval> | undefined;
      let reconnectTimer: ReturnType<typeof setTimeout> | undefined;
      let closing: Promise<void> | undefined;

      function clearHeartbeat(): void {
        if (heartbeat !== undefined) {
          clearInterval(heartbeat);
          heartbeat = undefined;
        }
      }

      function clearReconnect(): void {
        if (reconnectTimer !== undefined) {
          clearTimeout(reconnectTimer);
          reconnectTimer = undefined;
        }
      }

      function sendFrame(payload: DiscordGatewayPayload): boolean {
        const current = socket;
        // readyState 1 === OPEN；未连上时丢帧而不是排队，重连后会重新握手。
        if (!current || current.readyState !== 1) return false;
        try {
          current.send(JSON.stringify(payload));
          return true;
        } catch (error) {
          log({ level: "warning", event: "gateway_send_failed", message: normalizeDiscordError(error) });
          return false;
        }
      }

      function closeSocket(reason: string): void {
        clearHeartbeat();
        const current = socket;
        if (!current) return;
        try {
          current.close(4000, reason.slice(0, 100));
        } catch (error) {
          log({ level: "warning", event: "gateway_close_failed", message: normalizeDiscordError(error) });
          if (socket === current) {
            socket = undefined;
            socketClosed = true;
            scheduleReconnect(discordReconnectDelayMs(gatewayState.failures + 1), gatewayState.failures + 1, reason);
          }
        }
      }

      /** 退避延迟由状态机给出，这里只负责调度与状态回写。 */
      function scheduleReconnect(delayMs: number, failures: number, reason: string): void {
        if (!lifecycle.active || reconnectTimer !== undefined) return;
        clearHeartbeat();
        const delay = Math.max(0, Math.min(30_000, Math.floor(delayMs) || 0));
        if (lifecycle.active) {
          patchDiscordStatus({
            status: "running",
            connected: false,
            authenticated: false,
            reconnectAttempt: failures,
            message: `Discord 消息端重连中：${reason}（${delay} 毫秒后重试）`
          }, lifecycle.dataDir(), lifecycle.now());
        }
        log({ level: "warning", event: "reconnecting", message: reason, data: { delay, failures } });
        reconnectTimer = setTimeout(() => {
          reconnectTimer = undefined;
          if (!lifecycle.active) return;
          const resumeUrl = gatewayState.resumeGatewayUrl;
          // 只对第一次重连复用 READY 的恢复地址；连续失败后重新查询 /gateway/bot，
          // 避免一直撞在已失效的 resume_gateway_url 上。
          if (gatewayState.sessionId && resumeUrl && gatewayState.failures <= 1) {
            openSocket(discordGatewaySocketUrl(resumeUrl), undefined);
          } else {
            beginConnect("重连");
          }
        }, delay);
      }

      function beginConnect(reason: string): void {
        void connect(reason).catch(error => {
          log({ level: "error", event: "connect_failed", message: normalizeDiscordError(error) });
        });
      }

      function runAction(action: DiscordGatewayAction): void {
        if (!lifecycle.active && action.kind !== "stop") return;
        switch (action.kind) {
          case "start_heartbeat":
            clearHeartbeat();
            // 心跳间隔由服务端在 HELLO 给出；下限 1 秒防止异常值把接口打爆。
            // event-driven-allow: transport heartbeat keepalive
            heartbeat = setInterval(() => dispatch({ kind: "heartbeat_tick" }), Math.max(1_000, action.intervalMs));
            if (lifecycle.active) {
              patchDiscordStatus({ status: "running", connected: true, authenticated: false, reconnectAttempt: 0, message: "Discord Gateway 已连接，心跳已启动。", lastError: "" }, lifecycle.dataDir(), lifecycle.now());
            }
            return;
          case "stop_heartbeat":
            clearHeartbeat();
            return;
          case "send_heartbeat":
            sendFrame(action.payload);
            return;
          case "identify":
            sendFrame(discordIdentifyPayload(endpoint.token));
            log({ event: "identify", message: "Discord Gateway IDENTIFY 已发送。" });
            if (lifecycle.active) {
              patchDiscordStatus({ status: "running", connected: true, message: "Discord Gateway 已发送 IDENTIFY，等待 READY。" }, lifecycle.dataDir(), lifecycle.now());
            }
            return;
          case "resume":
            if (gatewayState.sessionId && gatewayState.sequence !== null) {
              sendFrame(discordResumePayload(endpoint.token, gatewayState.sessionId, gatewayState.sequence));
              log({ event: "resume", message: "Discord Gateway RESUME 已发送。" });
              if (lifecycle.active) {
                patchDiscordStatus({ status: "running", connected: true, message: "Discord Gateway 正在恢复会话。" }, lifecycle.dataDir(), lifecycle.now());
              }
            } else {
              sendFrame(discordIdentifyPayload(endpoint.token));
            }
            return;
          case "ready":
            log({ event: action.resumed ? "resumed" : "ready", message: action.resumed ? "Discord Gateway 会话已恢复。" : "Discord Gateway 已鉴权。" });
            if (lifecycle.active) {
              patchDiscordStatus({
                status: "ready",
                connected: true,
                authenticated: true,
                reconnectAttempt: 0,
                message: action.resumed ? "Discord Gateway 会话已恢复。" : "Discord Gateway 已鉴权。",
                lastError: ""
              }, lifecycle.dataDir(), lifecycle.now());
            }
            return;
          case "close":
            closeSocket(action.reason);
            return;
          case "reconnect":
            scheduleReconnect(action.delayMs, gatewayState.failures, action.reason);
            return;
          case "stop":
            clearHeartbeat();
            clearReconnect();
            closeSocket(action.reason);
            log({ level: "error", event: "gateway_stopped", message: action.reason });
            if (lifecycle.active) {
              patchDiscordStatus({ status: "error", connected: false, authenticated: false, message: action.reason, lastError: action.reason }, lifecycle.dataDir(), lifecycle.now());
            }
            return;
        }
      }

      function dispatch(event: DiscordGatewayEvent): void {
        const transition = nextGatewayAction({ ...gatewayState, active: lifecycle.active }, event);
        gatewayState = transition.state;
        for (const action of transition.actions) {
          try {
            runAction(action);
          } catch (error) {
            log({ level: "error", event: "gateway_action_failed", message: normalizeDiscordError(error), data: { action: action.kind } });
          }
        }
      }

      function admitMessage(event: Record<string, unknown>): void {
        if (!lifecycle.active) return;
        const normalized = normalizeDiscordMessage(event, {
          applicationId: endpoint.applicationId,
          botUserId: gatewayState.botUserId ?? undefined,
          now: Math.floor(lifecycle.now().getTime() / 1000)
        });
        if (!normalized) {
          log({ level: "warning", event: "inbound_ignored", message: "Discord 消息缺少 id 或 channel_id。" });
          return;
        }
        if (!dedupe.admit(normalized.messageId)) {
          log({ event: "inbound_duplicate", message: "重复的 Discord 消息已忽略。", data: { messageId: normalized.messageId } });
          return;
        }
        const record: EndpointMessageRecord = { ...normalized, instanceId: endpoint.applicationId };
        log({
          event: "inbound_message",
          message: record.rawMessage.slice(0, 500),
          data: {
            messageId: record.messageId,
            conversationId: record.conversationId,
            chatId: record.chatId,
            groupId: record.groupId,
            userId: record.userId,
            messageType: record.messageType,
            isSelf: record.isSelf
          }
        });
        appendDiscordMessageToDir(record, lifecycle.memoryDataDir());
        const current = readGatewayStatus(lifecycle.dataDir()).messageAdapters?.discord as Record<string, unknown> | undefined;
        patchDiscordStatus({
          lastMessageAt: lifecycle.now().toISOString(),
          messageCount: Number(current?.messageCount ?? 0) + 1,
          connected: gatewayState.connected
        }, lifecycle.dataDir(), lifecycle.now());
        const admitted = dispatchDiscordRecord(record, {
          discordChannelId: record.chatId,
          discordMessageId: record.messageId,
          discordGuildId: record.groupId,
          discordAuthorId: record.senderId,
          discordMessageType: record.messageType,
          repliedMessageId: record.repliedMessageId
        }, dependencies.dispatchHandlers);
        pending.add(admitted);
        void admitted.then(() => { pending.delete(admitted); }, error => {
          pending.delete(admitted);
          try {
            log({ level: "error", event: "record_context_failed", message: normalizeDiscordError(error) });
          } catch (logError) {
            console.error("Failed to record the Discord routing error", logError);
          }
        });
      }

      function handleFrame(current: DiscordSocketLike, frame: unknown): void {
        dispatch({ kind: "frame", frame });
        const named = namedFrame(frame);
        if (!named || socket !== current || !lifecycle.active) return;
        if (named.name === "MESSAGE_CREATE") {
          admitMessage(named.data);
          return;
        }
        if (named.name === "READY" || named.name === "RESUMED") {
          // session_id 属于可恢复凭据，日志只记录事件名。
          log({ event: "gateway_dispatch", message: named.name });
        }
      }

      function openSocket(url: string, shardCount?: number): void {
        if (!lifecycle.active) return;
        let current: DiscordSocketLike;
        try {
          current = socketFactory(url);
        } catch (error) {
          const message = normalizeDiscordError(error);
          log({ level: "error", event: "gateway_open_failed", message });
          scheduleReconnect(discordReconnectDelayMs(gatewayState.failures + 1), gatewayState.failures + 1, message);
          return;
        }
        socket = current;
        socketClosed = false;
        log({ event: "gateway_connecting", message: "正在连接 Discord Gateway。", data: { shardCount } });

        current.addEventListener("open", () => {
          if (socket !== current || !lifecycle.active) return;
          log({ event: "connected", message: "Discord Gateway WebSocket 已连接。" });
          dispatch({ kind: "opened" });
        });
        current.addEventListener("message", event => {
          if (socket !== current || !lifecycle.active) return;
          let frame: unknown;
          try {
            frame = JSON.parse(String(event.data));
          } catch (error) {
            log({ level: "warning", event: "gateway_invalid_frame", message: normalizeDiscordError(error) });
            return;
          }
          handleFrame(current, frame);
        });
        current.addEventListener("close", event => {
          if (socket !== current || socketClosed) return;
          socket = undefined;
          socketClosed = true;
          clearHeartbeat();
          const reason = typeof event.reason === "string" && event.reason.trim()
            ? event.reason.trim()
            : typeof event.code === "number" ? `关闭码 ${event.code}` : "连接已关闭";
          log({ level: "warning", event: "closed", message: reason, data: { code: event.code } });
          dispatch({ kind: "closed", code: event.code, reason });
        });
        current.addEventListener("error", event => {
          if (socket !== current || !lifecycle.active) return;
          // 大多数运行时随后会给出 close 事件，这里只留证据，重连交给 close 统一驱动。
          log({ level: "error", event: "socket_error", message: normalizeDiscordError(event) });
        });
      }

      async function connect(reason: string): Promise<void> {
        if (!lifecycle.active) return;
        log({ event: "gateway_lookup", message: `查询 Discord Gateway 地址：${reason}` });
        let gateway;
        try {
          gateway = await fetchDiscordGateway(endpoint, { fetch: dependencies.fetch });
        } catch (error) {
          const message = normalizeDiscordError(error);
          log({ level: "error", event: "gateway_lookup_failed", message });
          if (!lifecycle.active) return;
          gatewayState = { ...gatewayState, connected: false, awaitingHeartbeatAck: false, failures: gatewayState.failures + 1 };
          if (lifecycle.active) {
            patchDiscordStatus({ status: "error", connected: false, authenticated: false, message, lastError: message }, lifecycle.dataDir(), lifecycle.now());
          }
          scheduleReconnect(discordReconnectDelayMs(gatewayState.failures), gatewayState.failures, message);
          return;
        }
        if (!lifecycle.active) return;
        try {
          openSocket(discordGatewaySocketUrl(gateway.url), gateway.shardCount);
        } catch (error) {
          const message = normalizeDiscordError(error);
          log({ level: "error", event: "gateway_url_failed", message });
          scheduleReconnect(discordReconnectDelayMs(gatewayState.failures + 1), gatewayState.failures + 1, message);
        }
      }

      const closeTransport = () => closing ??= (async () => {
        lifecycle.active = false;
        gatewayState = { ...gatewayState, active: false };
        clearHeartbeat();
        clearReconnect();
        const current = socket;
        socket = undefined;
        try {
          if (current && current.readyState <= 1) current.close(1000, "RabiRoute 消息端停止。");
        } catch (error) {
          log({ level: "warning", event: "gateway_close_failed", message: normalizeDiscordError(error) });
        } finally {
          await Promise.allSettled([...pending]);
        }
      })();
      // 先登记清理再建连：连接阶段失败时宿主需要同一个清理动作。
      startup?.onFailure(closeTransport);

      let disposal: Promise<void> | undefined;
      const dispose: MessageAdapterDispose = () => disposal ??= (async () => {
        try {
          await closeTransport();
        } catch (error) {
          const message = normalizeDiscordError(error);
          patchDiscordStatus({ status: "error", connected: false, authenticated: false, lastError: message, message }, lifecycle.dataDir(), lifecycle.now());
          log({ level: "error", event: "disconnect_error", message });
          throw error;
        }
        patchDiscordStatus({
          status: "disabled",
          connected: false,
          authenticated: false,
          message: "Discord 消息端已停止。"
        }, lifecycle.dataDir(), lifecycle.now());
        log({ event: "disabled", message: "Discord adapter disabled." });
      })();

      patchDiscordStatus({ status: "running", connected: false, authenticated: false, message: "Discord 消息端启动中。" }, lifecycle.dataDir(), lifecycle.now());
      log({ event: "starting", message: "Starting Discord adapter." });
      beginConnect("启动");
      return dispose;
    }
  };
}
