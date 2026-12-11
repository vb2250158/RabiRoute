import fs from "node:fs";
import path from "node:path";
import type { MessageAdapter, MessageAdapterDispose } from "@rabiroute/host-api/adapters/messageAdapter";
import { config } from "@rabiroute/host-api/config";
import { forwardMessage, forwardMessageWithCompletion, recordMessageContextOnly } from "@rabiroute/host-api/forwarding";
import { appendAdapterLogToDir, type AdapterLogInput, type EndpointMessageRecord } from "@rabiroute/host-api/history";
import { recordDataMutationAudit } from "@rabiroute/host-api/observability/dataMutationAudit";
import type { ForwardTemplateValues } from "@rabiroute/host-api/routing/types";
import {
  createDingtalkDeduplicator,
  createDingtalkStreamSocket,
  DINGTALK_USER_AGENT,
  describeDingtalkMessage,
  dingtalkStreamUrl,
  interpretDingtalkFrame,
  isRoutableDingtalkMessage,
  isSelfDingtalkMessage,
  normalizeDingtalkError,
  openDingtalkStream,
  parseDingtalkFrame,
  type DingtalkAck,
  type DingtalkEndpoint,
  type DingtalkStreamOpenResult,
  type DingtalkStreamSocket,
  type DingtalkStreamSocketOptions
} from "../dingtalk.js";

type GatewayStatus = {
  messageAdapters?: Record<string, Record<string, unknown>>;
  dingtalk?: Record<string, unknown>;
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
    recordDataMutationAudit({ group: "gateway", event: "dingtalk_adapter_status_committed", owner: "dingtalk-adapter", action: "write-runtime-status", target: { type: "message-adapter", id: "dingtalk" }, dataSource: { kind: "runtime", id: "gateway-status" }, outcome: "committed" });
  } catch (error) {
    recordDataMutationAudit({ level: "error", group: "gateway", event: "dingtalk_adapter_status_write_failed", owner: "dingtalk-adapter", action: "write-runtime-status", target: { type: "message-adapter", id: "dingtalk" }, dataSource: { kind: "runtime", id: "gateway-status" }, outcome: "failed", error });
    throw error;
  }
}

/** 同时写 messageAdapters.dingtalk 与顶层 dingtalk，兼容旧读取方。 */
function patchDingtalkStatus(
  patch: Record<string, unknown>,
  dataDir = config.dataDir,
  now = new Date()
): void {
  const status = readGatewayStatus(dataDir);
  const current = status.messageAdapters?.dingtalk ?? {};
  const next = {
    ...current,
    ...patch,
    type: "dingtalk",
    updatedAt: now.toISOString()
  };
  writeGatewayStatus({
    ...status,
    dingtalk: {
      ...status.dingtalk,
      ...next
    },
    messageAdapters: {
      ...status.messageAdapters,
      dingtalk: next
    }
  }, dataDir);
}

/**
 * dingtalkClientId 等字段由 route-config.json 声明，宿主把它们投影到 config。
 * 读取实现放在 dingtalkEndpoint.ts，与 sendVariants 出站路径同源。
 */
import { dingtalkEndpointFromConfig } from "../dingtalkEndpoint.js";

function recordFromDingtalkData(
  data: Record<string, unknown>,
  endpoint: DingtalkEndpoint,
  now: Date
): EndpointMessageRecord {
  const fields = describeDingtalkMessage(data);
  const senderStableId = fields.senderStaffId || fields.senderId;
  const messageId = fields.msgId || `dingtalk-${now.getTime()}`;
  const isGroup = fields.sessionKey.startsWith("group:");
  return {
    time: fields.createAt > 0 ? Math.floor(fields.createAt / 1000) : Math.floor(now.getTime() / 1000),
    adapterType: "dingtalk",
    endpointType: "dingtalk",
    instanceId: endpoint.clientId,
    rawMessage: fields.text.trim() || `[${fields.msgType || "unknown"}]`,
    messageId,
    conversationId: fields.sessionKey,
    chatId: fields.conversationId || undefined,
    groupId: isGroup ? fields.conversationId : undefined,
    userId: fields.senderStaffId || fields.senderId || undefined,
    senderId: fields.senderId || undefined,
    senderStableId: senderStableId || undefined,
    senderIdentityTrusted: true,
    senderName: fields.senderName || senderStableId || undefined,
    identityNamespace: `bot:${endpoint.clientId}`,
    messageType: fields.msgType || "unknown",
    repliedMessageId: fields.repliedMessageId || undefined,
    isSelf: isSelfDingtalkMessage(data, { clientId: endpoint.clientId, robotCode: endpoint.robotCode }),
    segments: [{ type: fields.msgType || "unknown", data }],
    botUserId: fields.chatbotUserId || undefined,
    raw: data
  };
}

export type DingtalkDispatchHandlers = {
  forward?: (...args: Parameters<typeof forwardMessage>) => unknown;
  recordOnly?: typeof recordMessageContextOnly;
};

export type DingtalkRecordDisposition = "forwarded" | "record_only";

/**
 * 入站记录与 Agent 唤醒分开：自身回显和语音/视频只留作会话证据，
 * 普通文本、富文本与文件消息继续走标准投递。
 */
export async function dispatchDingtalkRecord(
  record: EndpointMessageRecord,
  values: ForwardTemplateValues,
  handlers: DingtalkDispatchHandlers = {}
): Promise<DingtalkRecordDisposition> {
  const routable = isRoutableDingtalkMessage({
    msgType: record.messageType || "",
    isSelf: Boolean(record.isSelf)
  });
  if (!routable) {
    await (handlers.recordOnly ?? recordMessageContextOnly)("endpoint_message", record);
    return "record_only";
  }
  await (handlers.forward ?? forwardMessageWithCompletion)("endpoint_message", record, values);
  return "forwarded";
}

export type DingtalkAdapterDependencies = {
  endpoint?: () => DingtalkEndpoint;
  dataDir?: () => string;
  now?: () => Date;
  openStream?: (endpoint: DingtalkEndpoint) => Promise<DingtalkStreamOpenResult>;
  createSocket?: (options: DingtalkStreamSocketOptions) => DingtalkStreamSocket;
  dispatchHandlers?: DingtalkDispatchHandlers;
  /** 重连间隔；测试可设为 0。 */
  reconnectDelayMs?: number;
};

type DingtalkLifecycle = {
  active: boolean;
  dataDir(): string;
  now(): Date;
};

function appendDingtalkLog(
  lifecycle: Pick<DingtalkLifecycle, "dataDir">,
  record: AdapterLogInput
): void {
  appendAdapterLogToDir("dingtalk", record, lifecycle.dataDir());
}

export function createDingtalkAdapter(
  dependencies: DingtalkAdapterDependencies = {}
): MessageAdapter {
  return {
    type: "dingtalk",
    start(startup) {
      const endpoint = dependencies.endpoint?.() ?? dingtalkEndpointFromConfig();
      const lifecycle: DingtalkLifecycle = {
        active: true,
        dataDir: dependencies.dataDir ?? (() => config.dataDir),
        now: dependencies.now ?? (() => new Date())
      };
      const log = (record: AdapterLogInput): void => appendDingtalkLog(lifecycle, record);
      const status = (patch: Record<string, unknown>): void => patchDingtalkStatus(patch, lifecycle.dataDir(), lifecycle.now());

      if (!endpoint.clientId || !endpoint.clientSecret) {
        lifecycle.active = false;
        const message = "钉钉消息端缺少 dingtalkClientId / dingtalkClientSecret。";
        status({ status: "error", connected: false, authenticated: false, message, lastError: message });
        log({ level: "error", event: "missing_config", message });
        console.error(message);
        return () => {};
      }

      const openStream = dependencies.openStream ?? openDingtalkStream;
      const createSocket = dependencies.createSocket ?? createDingtalkStreamSocket;
      const reconnectDelayMs = dependencies.reconnectDelayMs ?? 3000;
      const pending = new Set<Promise<DingtalkRecordDisposition>>();
      const dedupe = createDingtalkDeduplicator(500);
      let socket: DingtalkStreamSocket | undefined;
      let reconnectTimer: ReturnType<typeof setTimeout> | undefined;
      let generation = 0;
      let closing: Promise<void> | undefined;

      const clearReconnect = (): void => {
        if (reconnectTimer !== undefined) {
          clearTimeout(reconnectTimer);
          reconnectTimer = undefined;
        }
      };

      const closeTransport = (): Promise<void> => closing ??= (async () => {
        lifecycle.active = false;
        generation += 1;
        clearReconnect();
        const current = socket;
        socket = undefined;
        if (current) {
          try {
            current.close();
          } catch {
            // 连接已经不可用时关闭会抛错，缓存清空即达到目的。
          }
        }
        await Promise.allSettled([...pending]);
      })();

      // 必须在建连前登记，否则失败路径会漏掉已在途的连接。
      startup?.onFailure(closeTransport);

      const sendAck = (ack: DingtalkAck): void => {
        const current = socket;
        if (!current) return;
        try {
          current.send(JSON.stringify(ack));
        } catch (error) {
          log({ level: "warning", event: "ack_failed", message: normalizeDingtalkError(error) });
        }
      };

      const handleMessage = (data: Record<string, unknown>): void => {
        const fields = describeDingtalkMessage(data);
        if (!fields.sessionKey) {
          log({ level: "warning", event: "inbound_unroutable", message: "钉钉入站消息缺少会话键，已忽略。", data: { msgId: fields.msgId, msgType: fields.msgType } });
          return;
        }
        const messageId = fields.msgId || `dingtalk-${lifecycle.now().getTime()}`;
        if (!dedupe(fields.msgId || messageId)) {
          log({ event: "inbound_duplicate", message: messageId });
          return;
        }
        const record = recordFromDingtalkData(data, endpoint, lifecycle.now());
        log({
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
        const current = readGatewayStatus(lifecycle.dataDir()).messageAdapters?.dingtalk as Record<string, unknown> | undefined;
        status({
          status: "running",
          connected: true,
          authenticated: true,
          lastMessageAt: lifecycle.now().toISOString(),
          messageCount: Number(current?.messageCount ?? 0) + 1,
          message: "钉钉消息端运行中。"
        });
        const admitted = dispatchDingtalkRecord(record, {
          dingtalkConversationId: record.conversationId,
          dingtalkMsgId: messageId,
          dingtalkSenderId: record.senderId,
          dingtalkMessageType: record.messageType,
          repliedMessageId: record.repliedMessageId
        }, dependencies.dispatchHandlers);
        pending.add(admitted);
        void admitted.then(() => { pending.delete(admitted); }, error => {
          pending.delete(admitted);
          try {
            log({ level: "error", event: "record_context_failed", message: normalizeDingtalkError(error) });
          } catch (logError) {
            console.error("Failed to record the DingTalk routing error", logError);
          }
        });
      };

      const scheduleReconnect = (reason: string): void => {
        if (!lifecycle.active) return;
        clearReconnect();
        const expected = generation;
        reconnectTimer = setTimeout(() => {
          reconnectTimer = undefined;
          if (!lifecycle.active || expected !== generation) return;
          void connect();
        }, reconnectDelayMs);
        log({ level: "warning", event: "reconnect_scheduled", message: reason, data: { delayMs: reconnectDelayMs } });
      };

      const handleFramePayload = (payload: unknown): void => {
        if (!lifecycle.active) return;
        const frame = parseDingtalkFrame(payload);
        if (!frame) {
          log({ level: "warning", event: "frame_unparsable" });
          return;
        }
        const interpretation = interpretDingtalkFrame(frame);
        try {
          if (interpretation.kind === "disconnect") {
            log({ level: "warning", event: "server_disconnect", message: "钉钉服务端下发断开通知。" });
            scheduleReconnect("server_disconnect");
            return;
          }
          if (interpretation.kind === "message" && interpretation.data) {
            handleMessage(interpretation.data);
            return;
          }
          if (interpretation.kind === "unknown") log({ event: "frame_unknown" });
        } catch (error) {
          log({ level: "error", event: "inbound_failed", message: normalizeDingtalkError(error), error });
        } finally {
          // 同步处理完成后立刻回执，Agent 投递在 pending 里继续；慢投递不会拖住心跳帧。
          if (interpretation.ack) sendAck(interpretation.ack);
        }
      };

      const connect = async (): Promise<void> => {
        if (!lifecycle.active) return;
        const attempt = ++generation;
        status({ status: "starting", connected: false, authenticated: false, message: "钉钉 Stream 连接中。" });
        log({ event: "connecting", message: `Opening DingTalk Stream (${DINGTALK_USER_AGENT})` });
        let opened: DingtalkStreamOpenResult;
        try {
          opened = await openStream(endpoint);
        } catch (error) {
          if (!lifecycle.active || attempt !== generation) return;
          const message = normalizeDingtalkError(error);
          status({ status: "error", connected: false, authenticated: false, lastError: message, message });
          log({ level: "error", event: "stream_open_failed", message, error });
          scheduleReconnect("stream_open_failed");
          return;
        }
        if (!lifecycle.active || attempt !== generation) return;
        let next: DingtalkStreamSocket;
        try {
          // ticket 只用于握手，绝不写日志。
          next = createSocket({ url: dingtalkStreamUrl(opened.endpoint, opened.ticket) });
        } catch (error) {
          const message = normalizeDingtalkError(error);
          status({ status: "error", connected: false, authenticated: false, lastError: message, message });
          log({ level: "error", event: "socket_create_failed", message, error });
          scheduleReconnect("socket_create_failed");
          return;
        }
        const previous = socket;
        socket = next;
        // 两次 connect 交错时先关掉上一条连接，避免留下无人关闭的孤儿 socket。
        if (previous) {
          try {
            previous.close();
          } catch {
            // 旧连接已经不可用时关闭会抛错，新连接仍然可以继续工作。
          }
        }
        next.on("open", () => {
          if (!lifecycle.active || attempt !== generation) return;
          status({
            status: "ready",
            connected: true,
            authenticated: true,
            reconnectAttempt: 0,
            lastError: "",
            message: "钉钉 Stream 已连接并完成鉴权。"
          });
          log({ event: "connected", message: "DingTalk Stream connected" });
        });
        next.on("message", (payload) => handleFramePayload(payload));
        next.on("error", (error) => {
          if (!lifecycle.active || attempt !== generation) return;
          const message = normalizeDingtalkError(error);
          status({ status: "error", connected: false, authenticated: false, lastError: message, message });
          log({ level: "error", event: "socket_error", message });
        });
        next.on("close", () => {
          if (!lifecycle.active || attempt !== generation) return;
          status({ status: "running", connected: false, authenticated: false, message: "钉钉 Stream 已断开，正在重连。" });
          log({ level: "warning", event: "closed", message: "DingTalk Stream closed" });
          scheduleReconnect("closed");
        });
      };

      let disposal: Promise<void> | undefined;
      const dispose: MessageAdapterDispose = () => disposal ??= (async () => {
        try {
          await closeTransport();
        } catch (error) {
          const message = normalizeDingtalkError(error);
          status({ status: "error", connected: false, authenticated: false, lastError: message, message });
          log({ level: "error", event: "disconnect_error", message });
          throw error;
        }
        status({ status: "disabled", connected: false, authenticated: false, message: "钉钉消息端已停止。" });
        log({ event: "disabled", message: "DingTalk adapter disabled" });
      })();

      status({ status: "starting", connected: false, authenticated: false, message: "钉钉消息端启动中。" });
      log({ event: "starting", message: "Starting DingTalk adapter" });
      // 连接失败由状态与重连承接，不让 start 抛出，避免宿主把整个端点判为配置错误。
      void connect();
      return dispose;
    }
  };
}
