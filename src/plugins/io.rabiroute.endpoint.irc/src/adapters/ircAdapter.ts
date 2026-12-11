import fs from "node:fs";
import path from "node:path";
import { config } from "@rabiroute/host-api/config";
import { forwardMessageWithCompletion, recordMessageContextOnly } from "@rabiroute/host-api/forwarding";
import { appendAdapterLogToDir } from "@rabiroute/host-api/history";
import type { ForwardTemplateValues } from "@rabiroute/host-api/routing/types";
import type { MessageAdapter, MessageAdapterDispose } from "@rabiroute/host-api/adapters/messageAdapter";
import { recordDataMutationAudit } from "@rabiroute/host-api/observability/dataMutationAudit";
import {
  createIrcDedupe,
  createIrcTransport,
  ircHandshakeLines,
  ircIdentifyLine,
  ircJoinLines,
  ircPongLine,
  normalizeIrcError,
  parseIrcLine,
  recordFromIrcPrivmsg,
  redactIrcText,
  registerIrcInboundTransport,
  unregisterIrcInboundTransport,
  unrefTimer,
  type IrcEndpoint,
  type IrcMessageRecord,
  type IrcTransport,
  type IrcTransportFactory
} from "../irc.js";
import { ircEndpointFromConfig, ircInstanceIdFromConfig } from "../ircEndpoint.js";

type GatewayStatus = {
  messageAdapters?: Record<string, Record<string, unknown>>;
  irc?: Record<string, unknown>;
};

/** TCP 断开后重连的等待时间；IRC 服务器会因网络抖动主动断开，不重连等于端点失效。 */
const RECONNECT_DELAY_MS = 3000;
/** 单行缓冲上限：正常 IRC 行不超过 512 字节，超过 1 MiB 说明对端在灌流，直接丢弃。 */
const MAX_LINE_BUFFER = 1024 * 1024;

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
    recordDataMutationAudit({ group: "gateway", event: "irc_adapter_status_committed", owner: "irc-adapter", action: "write-runtime-status", target: { type: "message-adapter", id: "irc" }, dataSource: { kind: "runtime", id: "gateway-status" }, outcome: "committed" });
  } catch (error) {
    recordDataMutationAudit({ level: "error", group: "gateway", event: "irc_adapter_status_write_failed", owner: "irc-adapter", action: "write-runtime-status", target: { type: "message-adapter", id: "irc" }, dataSource: { kind: "runtime", id: "gateway-status" }, outcome: "failed", error });
    throw error;
  }
}

function patchIrcStatus(
  patch: Record<string, unknown>,
  dataDir = config.dataDir,
  now = new Date()
): void {
  const status = readGatewayStatus(dataDir);
  const current = status.messageAdapters?.irc ?? {};
  const next = {
    ...current,
    ...patch,
    type: "irc",
    updatedAt: now.toISOString()
  };
  writeGatewayStatus({
    ...status,
    irc: {
      ...status.irc,
      ...next
    },
    messageAdapters: {
      ...status.messageAdapters,
      irc: next
    }
  }, dataDir);
}

export type IrcRecordDisposition = "forwarded" | "record_only";

/**
 * 记录与投递解耦：自己发出的回环消息只留证据，不唤醒 Agent；
 * 其他消息走宿主通用路由类型 `endpoint_message`。
 */
export async function dispatchIrcRecord(
  record: IrcMessageRecord,
  values: ForwardTemplateValues,
  handlers: {
    forward?: (...args: Parameters<typeof forwardMessageWithCompletion>) => unknown;
    recordOnly?: typeof recordMessageContextOnly;
  } = {}
): Promise<IrcRecordDisposition> {
  if (record.isSelf) {
    await (handlers.recordOnly ?? recordMessageContextOnly)("endpoint_message", record);
    return "record_only";
  }
  await (handlers.forward ?? forwardMessageWithCompletion)("endpoint_message", record, values);
  return "forwarded";
}

export type IrcAdapterDependencies = {
  endpoint?: () => IrcEndpoint;
  instanceId?: () => string;
  dataDir?: () => string;
  now?: () => Date;
  transportFactory?: IrcTransportFactory;
  dispatchHandlers?: Parameters<typeof dispatchIrcRecord>[2];
};

type IrcLifecycle = {
  active: boolean;
  dataDir(): string;
  now(): Date;
  instanceId(): string;
};

function appendIrcRuntimeLog(
  lifecycle: Pick<IrcLifecycle, "dataDir">,
  record: Parameters<typeof appendAdapterLogToDir>[1]
): void {
  appendAdapterLogToDir("irc", record, lifecycle.dataDir());
}

export function createIrcAdapter(
  dependencies: IrcAdapterDependencies = {}
): MessageAdapter {
  return {
    type: "irc",
    start(startup) {
      const endpoint = dependencies.endpoint?.() ?? ircEndpointFromConfig();
      const lifecycle: IrcLifecycle = {
        active: true,
        dataDir: dependencies.dataDir ?? (() => config.dataDir),
        now: dependencies.now ?? (() => new Date()),
        instanceId: dependencies.instanceId ?? ircInstanceIdFromConfig
      };
      if (!endpoint.host?.trim() || !endpoint.nick?.trim()) {
        lifecycle.active = false;
        const message = "IRC 消息端缺少 ircHost 或 ircNick。";
        patchIrcStatus({ status: "error", connected: false, authenticated: false, message, lastError: message }, lifecycle.dataDir(), lifecycle.now());
        appendIrcRuntimeLog(lifecycle, { level: "error", event: "missing_config", message });
        console.error(message);
        return () => {};
      }

      const statusLine = `${endpoint.host.trim()}:${endpoint.port}${endpoint.tls ? "（TLS）" : ""}`;
      const dedupe = createIrcDedupe(500);
      const pending = new Set<Promise<IrcRecordDisposition>>();
      const safeError = (error: unknown): string => redactIrcText(normalizeIrcError(error), endpoint.serverPassword, endpoint.nickPassword);

      let transport: IrcTransport | undefined;
      let reconnectTimer: ReturnType<typeof setTimeout> | undefined;
      let buffer = "";
      let connected = false;
      let authenticated = false;
      let closing: Promise<void> | undefined;

      const clearReconnect = (): void => {
        if (!reconnectTimer) return;
        clearTimeout(reconnectTimer);
        reconnectTimer = undefined;
      };

      const closeTransport = (): Promise<void> => closing ??= (async () => {
        lifecycle.active = false;
        clearReconnect();
        unregisterIrcInboundTransport(endpoint, transport);
        try {
          transport?.end();
        } catch (error) {
          // 关闭失败只影响资源回收，不能让 dispose 抛错掩盖真实原因。
          try { appendIrcRuntimeLog(lifecycle, { level: "warning", event: "close_failed", message: safeError(error) }); }
          catch { /* 日志不可写时保持静默，状态里已有原因。 */ }
        }
        await Promise.allSettled([...pending]);
      })();

      const scheduleReconnect = (): void => {
        if (!lifecycle.active || reconnectTimer) return;
        reconnectTimer = setTimeout(() => {
          reconnectTimer = undefined;
          if (!lifecycle.active) return;
          connect();
        }, RECONNECT_DELAY_MS);
        unrefTimer(reconnectTimer);
      };

      const handlePrivmsg = (parsedLine: Parameters<typeof recordFromIrcPrivmsg>[0]): void => {
        const record = recordFromIrcPrivmsg(parsedLine, endpoint, lifecycle.now());
        if (!record) return;
        if (!dedupe.admit(record.messageId)) {
          appendIrcRuntimeLog(lifecycle, { level: "warning", event: "duplicate_message", message: record.messageId });
          return;
        }
        if (lifecycle.instanceId()) record.instanceId = lifecycle.instanceId();
        appendIrcRuntimeLog(lifecycle, {
          event: "inbound_message",
          message: record.rawMessage.slice(0, 500),
          data: {
            messageId: record.messageId,
            conversationId: record.conversationId,
            senderId: record.senderId,
            isSelf: record.isSelf
          }
        });
        const current = readGatewayStatus(lifecycle.dataDir()).messageAdapters?.irc as Record<string, unknown> | undefined;
        patchIrcStatus({
          status: "ready",
          connected: true,
          authenticated: true,
          lastMessageAt: lifecycle.now().toISOString(),
          messageCount: Number(current?.messageCount ?? 0) + 1
        }, lifecycle.dataDir(), lifecycle.now());
        const admitted = dispatchIrcRecord(record, {
          ircConversationId: record.conversationId,
          ircChatId: record.chatId,
          ircSenderId: record.senderId,
          ircSenderNick: record.senderName,
          ircMessageId: record.messageId,
          repliedMessageId: record.repliedMessageId
        }, dependencies.dispatchHandlers);
        // 读循环不阻塞在投递上：后续行还要继续解析，清理时统一等待在途投递。
        pending.add(admitted);
        void admitted.then(() => { pending.delete(admitted); }, error => {
          pending.delete(admitted);
          try { appendIrcRuntimeLog(lifecycle, { level: "error", event: "record_context_failed", message: safeError(error) }); }
          catch (logError) { console.error("Failed to record the IRC routing error", logError); }
        });
      };

      const handleLine = (line: string): void => {
        const parsed = parseIrcLine(line);
        if (!parsed) return;
        if (parsed.command === "PING") {
          // 服务器用 PING 判定连接活性，回晚了会被断开，所以放在任何分支之前。
          const pong = ircPongLine(parsed);
          if (pong) transport?.write(`${pong}\r\n`);
          return;
        }
        if (parsed.command === "001") {
          authenticated = true;
          patchIrcStatus({
            status: "ready",
            connected: true,
            authenticated: true,
            lastError: "",
            message: `IRC 已连接 ${statusLine}，注册昵称 ${endpoint.nick}。`
          }, lifecycle.dataDir(), lifecycle.now());
          appendIrcRuntimeLog(lifecycle, { event: "registered", message: `IRC registered as ${endpoint.nick}` });
          for (const join of ircJoinLines(endpoint.channels)) transport?.write(`${join}\r\n`);
          if (endpoint.channels.length > 0) {
            appendIrcRuntimeLog(lifecycle, { event: "join_sent", message: endpoint.channels.join(",") });
          }
          const identify = ircIdentifyLine(endpoint.nickPassword);
          if (identify) {
            transport?.write(`${identify}\r\n`);
            appendIrcRuntimeLog(lifecycle, { event: "identify_sent", message: "Sent NickServ IDENTIFY" });
          }
          return;
        }
        if (parsed.command === "433" || parsed.command === "432") {
          const message = `IRC 昵称 ${endpoint.nick} 已被占用或无效（${parsed.command}），请换一个昵称。`;
          patchIrcStatus({ status: "error", connected, authenticated: false, lastError: message, message }, lifecycle.dataDir(), lifecycle.now());
          appendIrcRuntimeLog(lifecycle, { level: "error", event: "nick_rejected", message });
          return;
        }
        if (parsed.command === "464") {
          const message = "IRC 服务器拒绝了服务器密码（464），请检查 ircServerPassword。";
          patchIrcStatus({ status: "error", connected, authenticated: false, lastError: message, message }, lifecycle.dataDir(), lifecycle.now());
          appendIrcRuntimeLog(lifecycle, { level: "error", event: "password_rejected", message });
          return;
        }
        if (parsed.command === "NOTICE") {
          // NOTICE 是服务器与 NickServ 的提示通道，不是用户消息，只留日志。
          appendIrcRuntimeLog(lifecycle, { event: "notice", message: redactIrcText(parsed.trailing ?? "", endpoint.nickPassword) });
          return;
        }
        if (parsed.command === "ERROR") {
          const message = redactIrcText(parsed.trailing ?? "", endpoint.serverPassword, endpoint.nickPassword);
          appendIrcRuntimeLog(lifecycle, { level: "warning", event: "server_error", message });
          return;
        }
        if (parsed.command === "PRIVMSG") {
          handlePrivmsg(parsed);
        }
      };

      function connect(): void {
        if (!lifecycle.active) return;
        buffer = "";
        const factory = dependencies.transportFactory ?? createIrcTransport;
        const current = factory(endpoint, {
          onConnect() {
            if (!lifecycle.active || transport !== current) return;
            connected = true;
            patchIrcStatus({
              status: "running",
              connected: true,
              authenticated: false,
              lastError: "",
              message: `IRC 已连上 ${statusLine}，等待服务器注册。`
            }, lifecycle.dataDir(), lifecycle.now());
            appendIrcRuntimeLog(lifecycle, { event: "transport_connected", message: statusLine });
            for (const handshake of ircHandshakeLines(endpoint)) current.write(`${handshake}\r\n`);
          },
          onData(chunk) {
            if (!lifecycle.active || transport !== current) return;
            buffer += chunk;
            let index = buffer.indexOf("\n");
            while (index >= 0) {
              const line = buffer.slice(0, index).replace(/\r$/, "");
              buffer = buffer.slice(index + 1);
              handleLine(line);
              if (!lifecycle.active || transport !== current) return;
              index = buffer.indexOf("\n");
            }
            if (buffer.length > MAX_LINE_BUFFER) {
              buffer = "";
              appendIrcRuntimeLog(lifecycle, { level: "warning", event: "line_buffer_overflow", message: "Dropped an oversized IRC line buffer." });
            }
          },
          onClose(reason) {
            if (transport !== current) return;
            connected = false;
            authenticated = false;
            if (!lifecycle.active) return;
            // 半行残留在断线后没有意义，留着会被拼进重连后的第一条消息。
            buffer = "";
            patchIrcStatus({
              status: "running",
              connected: false,
              authenticated: false,
              message: `IRC 连接已断开：${reason}，${Math.round(RECONNECT_DELAY_MS / 1000)} 秒后重连。`
            }, lifecycle.dataDir(), lifecycle.now());
            appendIrcRuntimeLog(lifecycle, { level: "warning", event: "disconnected", message: reason });
            unregisterIrcInboundTransport(endpoint, current);
            scheduleReconnect();
          },
          onError(error) {
            if (transport !== current) return;
            const message = safeError(error);
            connected = false;
            patchIrcStatus({ status: "error", connected: false, lastError: message, message: `IRC 连接失败：${message}` }, lifecycle.dataDir(), lifecycle.now());
            appendIrcRuntimeLog(lifecycle, { level: "error", event: "error", message });
          }
        });
        transport = current;
        // 出站与入站共用同一个昵称，同进程内必须复用这条已注册连接，否则服务器会踢掉其中一个。
        registerIrcInboundTransport(endpoint, current);
        appendIrcRuntimeLog(lifecycle, { event: "connecting", message: statusLine });
      }

      startup?.onFailure(closeTransport);

      let disposal: Promise<void> | undefined;
      const dispose: MessageAdapterDispose = () => disposal ??= (async () => {
        try {
          await closeTransport();
        } catch (error) {
          const message = safeError(error);
          patchIrcStatus({ status: "error", connected: false, authenticated: false, lastError: message, message }, lifecycle.dataDir(), lifecycle.now());
          appendIrcRuntimeLog(lifecycle, { level: "error", event: "disconnect_error", message });
          throw error;
        }
        patchIrcStatus({
          status: "disabled",
          connected: false,
          authenticated: false,
          message: "IRC 消息端已停止。"
        }, lifecycle.dataDir(), lifecycle.now());
        appendIrcRuntimeLog(lifecycle, { event: "disabled", message: "IRC adapter disabled" });
      })();

      try {
        patchIrcStatus({ status: "running", connected: false, authenticated: false, message: "IRC 消息端启动中。" }, lifecycle.dataDir(), lifecycle.now());
        appendIrcRuntimeLog(lifecycle, { event: "starting", message: "Starting IRC adapter" });
        connect();
        return dispose;
      } catch (error) {
        void closeTransport().catch(() => { /* 启动失败时由同一个清理路径回收传输。 */ });
        const message = safeError(error);
        patchIrcStatus({ status: "error", connected: false, authenticated: false, lastError: message, message }, lifecycle.dataDir(), lifecycle.now());
        appendIrcRuntimeLog(lifecycle, { level: "error", event: "activation_failed", message, error });
        throw error;
      }
    }
  };
}
