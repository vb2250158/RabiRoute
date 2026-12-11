import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { config } from "@rabiroute/host-api/config";
import { appendAdapterLogToDir, type AdapterLogInput, type EndpointMessageRecord } from "@rabiroute/host-api/history";
import { forwardMessageWithCompletion, recordMessageContextOnly } from "@rabiroute/host-api/forwarding";
import type { ForwardTemplateValues } from "@rabiroute/host-api/routing/types";
import type { MessageAdapter, MessageAdapterDispose } from "@rabiroute/host-api/adapters/messageAdapter";
import type { ApiExternalListenerRegistration } from "@rabiroute/host-api/manager/apiExternalListenerBinding";
import { getGatewayListenerRuntime } from "@rabiroute/host-api/runtime/gatewayListenerRuntime";
import {
  createWhatsappDedupe,
  isSelfWhatsappMessage,
  normalizeWhatsappError,
  parseWhatsappPayload,
  verifyWhatsappChallenge,
  verifyWhatsappSignature,
  WHATSAPP_DEFAULT_GRAPH_BASE_URL,
  WHATSAPP_DEFAULT_WEBHOOK_PATH,
  type WhatsappInboundMessage
} from "../whatsapp.js";

const MAX_CALLBACK_BYTES = 1024 * 1024;

type GatewayStatus = {
  pid?: number;
  updatedAt?: string;
  gatewayGenerationId?: string;
  messageAdapters?: Record<string, Record<string, unknown>>;
  whatsapp?: Record<string, unknown>;
  httpCallbacks?: Record<string, Record<string, unknown>>;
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

/**
 * 兼容旧读取方：`messageAdapters.whatsapp` 是权威形状，顶层 `whatsapp` 同步镜像一份，
 * `httpCallbacks.whatsapp` 只发布已确认的监听地址，供卡片显示实际回调 URL。
 */
export function patchWhatsappStatus(
  patch: Record<string, unknown>,
  dataDir = config.dataDir,
  now = new Date()
): void {
  const status = readGatewayStatus(dataDir);
  const current = status.messageAdapters?.whatsapp ?? {};
  const next: Record<string, unknown> = {
    ...current,
    ...patch,
    type: "whatsapp",
    updatedAt: now.toISOString()
  };
  const callbackPort = Number(next.callbackPort ?? 0);
  const callbackPath = typeof next.callbackPath === "string" ? next.callbackPath : "";
  writeGatewayStatus({
    ...status,
    pid: process.pid,
    updatedAt: now.toISOString(),
    gatewayGenerationId: process.env.RABIROUTE_GATEWAY_GENERATION_ID?.trim() ?? "",
    whatsapp: { ...status.whatsapp, ...next },
    httpCallbacks: {
      ...status.httpCallbacks,
      whatsapp: {
        ...status.httpCallbacks?.whatsapp,
        ...(callbackPort > 0 && callbackPath
          ? { port: callbackPort, path: callbackPath, url: `http://127.0.0.1:${callbackPort}${callbackPath}` }
          : {})
      }
    },
    messageAdapters: { ...status.messageAdapters, whatsapp: next }
  }, dataDir);
}

export type WhatsappAdapterSettings = {
  phoneNumberId: string;
  accessToken: string;
  verifyToken: string;
  /** 为空时跳过签名校验，只把状态标记为未校验。 */
  appSecret: string;
  webhookPort: number;
  webhookPath: string;
  graphBaseUrl: string;
  host: string;
};

// 路由字段由本包 route-config.json 投影到宿主 config；这里按名字读取，避免宿主为每个端点新增类型。
const routeConfig = config as unknown as Record<string, unknown>;

function readStringField(field: string, envName: string): string {
  const projected = typeof routeConfig[field] === "string" ? String(routeConfig[field]).trim() : "";
  return projected || (process.env[envName] ?? "").trim();
}

function readPortField(field: string, envName: string): number {
  const projected = Number(routeConfig[field]);
  if (Number.isInteger(projected) && projected >= 0 && projected <= 65535) return projected;
  const fromEnv = Number((process.env[envName] ?? "").trim());
  if (Number.isInteger(fromEnv) && fromEnv >= 0 && fromEnv <= 65535) return fromEnv;
  const gatewayPort = Number(routeConfig.gatewayPort);
  return Number.isInteger(gatewayPort) && gatewayPort >= 0 && gatewayPort <= 65535 ? gatewayPort : 0;
}

function normalizeWebhookPath(value: string): string {
  const trimmed = value.trim() || WHATSAPP_DEFAULT_WEBHOOK_PATH;
  return trimmed.startsWith("/") ? trimmed : `/${trimmed}`;
}

export function readWhatsappSettings(): WhatsappAdapterSettings {
  return {
    phoneNumberId: readStringField("whatsappPhoneNumberId", "WHATSAPP_PHONE_NUMBER_ID"),
    accessToken: readStringField("whatsappAccessToken", "WHATSAPP_ACCESS_TOKEN"),
    verifyToken: readStringField("whatsappVerifyToken", "WHATSAPP_VERIFY_TOKEN"),
    appSecret: readStringField("whatsappAppSecret", "WHATSAPP_APP_SECRET"),
    webhookPort: readPortField("whatsappWebhookPort", "WHATSAPP_WEBHOOK_PORT"),
    webhookPath: normalizeWebhookPath(readStringField("whatsappWebhookPath", "WHATSAPP_WEBHOOK_PATH")),
    graphBaseUrl: readStringField("whatsappGraphBaseUrl", "WHATSAPP_GRAPH_BASE_URL") || WHATSAPP_DEFAULT_GRAPH_BASE_URL,
    host: (process.env.WHATSAPP_WEBHOOK_HOST ?? "").trim() || "127.0.0.1"
  };
}

export type WhatsappAdapterDependencies = {
  settings?: () => WhatsappAdapterSettings;
  dataDir?: () => string;
  now?: () => Date;
  createServer?: (listener: http.RequestListener) => http.Server;
  forward?: typeof forwardMessageWithCompletion;
  recordOnly?: typeof recordMessageContextOnly;
  appendLog?: (record: AdapterLogInput, dataDir: string) => void;
  listeners?: typeof getGatewayListenerRuntime;
};

function closeWhatsappServer(server: http.Server): Promise<void> {
  server.closeAllConnections?.();
  if (!server.listening) return Promise.resolve();
  return new Promise<void>((resolve, reject) => {
    server.close(error => error ? reject(error) : resolve());
  });
}

function recordFromInbound(
  inbound: WhatsappInboundMessage,
  phoneNumberId: string,
  now: Date
): EndpointMessageRecord {
  const businessNumber = inbound.phoneNumberId || phoneNumberId;
  const text = inbound.text.trim();
  return {
    time: inbound.timestamp || Math.floor(now.getTime() / 1000),
    adapterType: "whatsapp",
    endpointType: "whatsapp",
    instanceId: businessNumber || undefined,
    // 空正文也要保留占位，否则图片/语音消息会被下游当成空消息丢弃。
    rawMessage: text || `[${inbound.messageType}]`,
    messageId: inbound.messageId,
    conversationId: inbound.conversationId,
    chatId: inbound.conversationId,
    ...(inbound.groupId ? { groupId: inbound.groupId } : {}),
    userId: inbound.from,
    senderId: inbound.from,
    senderStableId: inbound.from,
    senderIdentityTrusted: true,
    senderName: inbound.senderName || inbound.from,
    identityNamespace: `phone:${businessNumber}`,
    messageType: inbound.messageType,
    ...(inbound.repliedMessageId ? { repliedMessageId: inbound.repliedMessageId } : {}),
    isSelf: isSelfWhatsappMessage(inbound.from, businessNumber),
    segments: [{ type: inbound.messageType, data: inbound.raw }],
    botUserId: businessNumber || undefined,
    // 回调正文包含手机号与联系人名，只保留已脱敏摘要。
    raw: inbound.raw
  };
}

function headerValue(value: string | string[] | undefined): string | undefined {
  if (Array.isArray(value)) return value[0];
  return value;
}

export function createWhatsappAdapter(dependencies: WhatsappAdapterDependencies = {}): MessageAdapter {
  return {
    type: "whatsapp",
    start(startup): MessageAdapterDispose | Promise<MessageAdapterDispose> {
      const settings = dependencies.settings?.() ?? readWhatsappSettings();
      const lifecycle = {
        active: true,
        dataDir: dependencies.dataDir ?? (() => config.dataDir),
        now: dependencies.now ?? (() => new Date())
      };
      const appendRuntimeLog = (record: AdapterLogInput) => {
        try {
          (dependencies.appendLog ?? ((entry, dataDir) => appendAdapterLogToDir("whatsapp", entry, dataDir)))(record, lifecycle.dataDir());
        } catch (error) {
          console.error("Failed to append WhatsApp runtime log", error);
        }
      };
      const patchStatus = (patch: Record<string, unknown>, now = lifecycle.now()) => {
        try {
          patchWhatsappStatus(patch, lifecycle.dataDir(), now);
        } catch (error) {
          console.error("Failed to update WhatsApp runtime status", error);
        }
      };
      patchStatus({
        listenerReady: false,
        listenerLeaseId: "",
        gatewayGenerationId: process.env.RABIROUTE_GATEWAY_GENERATION_ID?.trim() ?? ""
      });

      const missing = [
        settings.phoneNumberId ? "" : "whatsappPhoneNumberId",
        settings.accessToken ? "" : "whatsappAccessToken",
        settings.verifyToken ? "" : "whatsappVerifyToken"
      ].filter(Boolean);
      if (missing.length > 0) {
        lifecycle.active = false;
        const message = `WhatsApp 消息端未启动：缺少 ${missing.join("、")}。请在消息端卡片填写 Meta 应用凭据。`;
        patchStatus({ status: "error", connected: false, authenticated: false, listenerReady: false, lastError: message, message, missing });
        appendRuntimeLog({ level: "error", event: "missing_config", message, data: { missing } });
        console.error(message);
        return () => {};
      }

      const dedupe = createWhatsappDedupe(500);
      const pending = new Set<Promise<unknown>>();
      const forward = dependencies.forward ?? forwardMessageWithCompletion;
      const recordOnly = dependencies.recordOnly ?? recordMessageContextOnly;
      let duplicateCount = 0;
      let signatureRejectedCount = 0;

      const track = (task: Promise<unknown>, onError: AdapterLogInput) => {
        pending.add(task);
        void task.then(() => pending.delete(task), error => {
          pending.delete(task);
          appendRuntimeLog({ ...onError, message: normalizeWhatsappError(error) });
        });
      };

      const processPayload = (rawBody: Buffer, signatureVerified: boolean) => {
        let payload: unknown;
        try {
          payload = JSON.parse(rawBody.toString("utf8"));
        } catch {
          appendRuntimeLog({ level: "warning", event: "invalid_json", message: "WhatsApp 回调正文不是合法 JSON。" });
          patchStatus({ lastError: "回调正文不是合法 JSON。", message: "WhatsApp 回调正文不是合法 JSON。" });
          return;
        }
        const parsed = parseWhatsappPayload(payload);
        if (parsed.ignoredStatuses > 0) {
          const current = readGatewayStatus(lifecycle.dataDir()).messageAdapters?.whatsapp ?? {};
          patchStatus({
            deliveryStatusCount: Number(current.deliveryStatusCount ?? 0) + parsed.ignoredStatuses,
            lastDeliveryStatusAt: lifecycle.now().toISOString()
          });
          appendRuntimeLog({
            event: "statuses_ignored",
            message: `已忽略 ${parsed.ignoredStatuses} 条投递状态回调。`
          });
        }
        if (parsed.ignoredMessages > 0) {
          appendRuntimeLog({
            level: "warning",
            event: "invalid_message_ignored",
            message: `已忽略 ${parsed.ignoredMessages} 条缺少消息 ID 或发送者的回调条目。`
          });
        }
        for (const inbound of parsed.messages) {
          if (!lifecycle.active) return;
          const record = recordFromInbound(inbound, settings.phoneNumberId, lifecycle.now());
          if (!dedupe.admit(String(record.messageId))) {
            duplicateCount += 1;
            patchStatus({ duplicateCount, lastDuplicateAt: lifecycle.now().toISOString() });
            appendRuntimeLog({
              event: "duplicate_ignored",
              message: `忽略重复的 WhatsApp 回调消息 ${record.messageId}。`,
              data: { messageId: record.messageId }
            });
            continue;
          }
          appendRuntimeLog({
            event: "inbound_message",
            message: String(record.rawMessage).slice(0, 500),
            data: {
              messageId: record.messageId,
              conversationId: record.conversationId,
              senderId: record.senderId,
              messageType: record.messageType,
              isSelf: record.isSelf
            }
          });
          const current = readGatewayStatus(lifecycle.dataDir()).messageAdapters?.whatsapp ?? {};
          patchStatus({
            status: "ready",
            connected: true,
            authenticated: signatureVerified || Boolean(settings.appSecret),
            signatureVerified,
            webhookVerified: true,
            lastMessageAt: lifecycle.now().toISOString(),
            messageCount: Number(current.messageCount ?? 0) + 1
          });
          const values: ForwardTemplateValues = {
            whatsappConversationId: record.conversationId,
            whatsappChatId: record.chatId,
            whatsappSenderId: record.senderId,
            whatsappMessageId: record.messageId,
            whatsappMessageType: record.messageType,
            whatsappPhoneNumberId: settings.phoneNumberId,
            repliedMessageId: record.repliedMessageId
          };
          // 自身回声和普通入站走同一记录口径，但只有真实对方消息唤醒 Agent。
          const task: Promise<unknown> = record.isSelf
            ? recordOnly("endpoint_message", record)
            : forward("endpoint_message", record, values);
          track(task, { level: "error", event: "record_context_failed", message: "" });
        }
      };

      const respond = (
        response: http.ServerResponse,
        status: number,
        body = "",
        contentType = "text/plain; charset=utf-8"
      ) => {
        if (response.destroyed || response.writableEnded) return;
        response.writeHead(status, { "content-type": contentType, "cache-control": "no-store" });
        response.end(body);
      };

      const handleChallenge = (url: URL, response: http.ServerResponse) => {
        const verified = verifyWhatsappChallenge({
          mode: url.searchParams.get("hub.mode"),
          token: url.searchParams.get("hub.verify_token"),
          challenge: url.searchParams.get("hub.challenge")
        }, settings.verifyToken);
        if (!verified.ok) {
          appendRuntimeLog({ level: "warning", event: "challenge_rejected", message: "WhatsApp 回调验证挑战被拒绝。" });
          patchStatus({ webhookVerified: false, lastChallengeRejectedAt: lifecycle.now().toISOString() });
          respond(response, 403, "forbidden");
          return;
        }
        patchStatus({
          status: "ready",
          connected: true,
          authenticated: true,
          listenerReady: true,
          webhookVerified: true,
          lastChallengeAt: lifecycle.now().toISOString(),
          lastError: ""
        });
        appendRuntimeLog({ event: "challenge_accepted", message: "WhatsApp 回调验证挑战已通过。" });
        respond(response, 200, verified.challenge);
      };

      const readBody = async (
        request: http.IncomingMessage
      ): Promise<{ ok: true; body: Buffer } | { ok: false; status: number }> => {
        const chunks: Buffer[] = [];
        let size = 0;
        try {
          for await (const chunk of request) {
            const bytes = Buffer.from(chunk as Buffer);
            size += bytes.length;
            if (size > MAX_CALLBACK_BYTES) return { ok: false, status: 413 };
            chunks.push(bytes);
          }
        } catch {
          return { ok: false, status: 400 };
        }
        return { ok: true, body: Buffer.concat(chunks) };
      };

      const handleCallback = async (request: http.IncomingMessage, response: http.ServerResponse) => {
        const read = await readBody(request);
        if (!read.ok) {
          appendRuntimeLog({ level: "warning", event: "request_rejected", message: `WhatsApp 回调读取失败（${read.status}）。` });
          respond(response, read.status, "bad request");
          return;
        }
        if (!lifecycle.active) {
          respond(response, 503, "adapter stopped");
          return;
        }
        const appSecret = settings.appSecret;
        const signatureVerified = Boolean(appSecret)
          && verifyWhatsappSignature(read.body, headerValue(request.headers["x-hub-signature-256"]), appSecret);
        if (appSecret && !signatureVerified) {
          signatureRejectedCount += 1;
          patchStatus({
            lastSignatureRejectedAt: lifecycle.now().toISOString(),
            signatureRejectedCount,
            // 签名失败不改变运行状态，避免任意请求把已正常工作的入口标成故障。
            lastSignatureError: "回调签名校验失败，请求已拒绝。"
          });
          appendRuntimeLog({
            level: "warning",
            event: "signature_rejected",
            message: "已拒绝 X-Hub-Signature-256 不匹配的 WhatsApp 回调。"
          });
          respond(response, 401, "invalid signature");
          return;
        }
        // Meta 要求 5 秒内确认；先回执，再把解析、去重和投递放到下一个事件循环。
        respond(response, 200, "EVENT_RECEIVED");
        const task = (async () => {
          await new Promise<void>(resolve => setImmediate(resolve));
          if (!lifecycle.active) return;
          processPayload(read.body, signatureVerified);
        })();
        track(task, { level: "error", event: "callback_failed", message: "" });
      };

      const server = (dependencies.createServer ?? ((listener: http.RequestListener) => http.createServer(listener)))((request, response) => {
        void (async () => {
          if (!lifecycle.active) {
            respond(response, 503, "adapter stopped");
            return;
          }
          let url: URL;
          try {
            url = new URL(request.url ?? "/", "http://127.0.0.1");
          } catch {
            respond(response, 400, "bad request");
            return;
          }
          if (url.pathname !== settings.webhookPath) {
            respond(response, 404, "not found");
            return;
          }
          if (request.method === "GET") {
            handleChallenge(url, response);
            return;
          }
          if (request.method !== "POST") {
            respond(response, 405, "method not allowed");
            return;
          }
          await handleCallback(request, response);
        })().catch(error => {
          appendRuntimeLog({ level: "error", event: "request_failed", message: normalizeWhatsappError(error) });
          respond(response, 500, "internal error");
        });
      });

      let listener: ApiExternalListenerRegistration | undefined;
      let closing: Promise<void> | undefined;
      const closeTransport = () => closing ??= (async () => {
        lifecycle.active = false;
        try {
          listener?.stopAccepting();
        } catch (error) {
          appendRuntimeLog({ level: "warning", event: "listener_stop_failed", message: normalizeWhatsappError(error) });
        }
        const closing = await Promise.allSettled([
          closeWhatsappServer(server),
          Promise.resolve().then(() => listener?.dispose())
        ]);
        const failures = closing.flatMap(result => result.status === "rejected" ? [result.reason] : []);
        // 已受理的投递必须在本端释放前完成；循环排空以防止处理期间再登记新任务。
        while (pending.size > 0) {
          const drained = await Promise.allSettled([...pending]);
          failures.push(...drained.flatMap(result => result.status === "rejected" ? [result.reason] : []));
        }
        if (failures.length === 1) throw failures[0];
        if (failures.length) throw new AggregateError(failures, "WhatsApp listener cleanup failed.");
      })();
      startup?.onFailure(closeTransport);

      const registerHttpListener = (port: number): ApiExternalListenerRegistration | undefined => {
        try {
          const runtime = dependencies.listeners ? dependencies.listeners() : getGatewayListenerRuntime();
          if (!runtime) return undefined;
          return runtime.registerExternalListener("endpoint.whatsapp", {
            listenerId: runtime.operationId("whatsapp.callback"),
            address: { protocol: "http", hostname: settings.host, port },
            protocol: "whatsapp-cloud-v1",
            invocation: "discovery-only",
            authentication: { kind: "native", description: "Meta X-Hub-Signature-256 HMAC or hub.verify_token challenge." }
          });
        } catch (error) {
          // 监听器发布不可用时，回调入口仍可工作，只是卡片拿不到租约信息。
          appendRuntimeLog({ level: "warning", event: "listener_publication_skipped", message: normalizeWhatsappError(error) });
          return undefined;
        }
      };

      return new Promise<MessageAdapterDispose>((resolve, reject) => {
        let startupSettled = false;

        const reportServerError = (error: Error, event: "listen_error" | "server_error") => {
          if (!lifecycle.active && event === "server_error") return;
          const message = event === "listen_error"
            ? `WhatsApp 回调入口未启动：${error.message}`
            : `WhatsApp 回调入口错误：${error.message}`;
          patchStatus({ status: "error", connected: false, authenticated: false, listenerReady: false, lastError: error.message, message });
          appendRuntimeLog({ level: "error", event, message });
        };

        const onStartupError = (error: Error) => {
          if (startupSettled) return;
          startupSettled = true;
          lifecycle.active = false;
          reportServerError(error, "listen_error");
          void closeTransport().then(() => reject(error), cleanupError =>
            reject(new AggregateError([error, cleanupError], "WhatsApp startup and listener cleanup failed.")));
        };

        server.once("error", onStartupError);
        server.listen(settings.webhookPort, settings.host, async () => {
          if (startupSettled) return;
          server.off("error", onStartupError);
          const onServerError = (error: Error) => reportServerError(error, "server_error");
          server.on("error", onServerError);
          try {
            const address = server.address();
            if (!address || typeof address === "string") throw new Error("WhatsApp 回调端口没有可用的 TCP 地址。");
            listener = registerHttpListener(address.port);
            const message = settings.appSecret
              ? "WhatsApp 回调入口已监听，等待 Meta 验证挑战或签名回调。"
              : "WhatsApp 回调入口已监听，但未配置 App Secret，回调签名不会被校验。";
            patchStatus({
              status: "running",
              connected: true,
              authenticated: Boolean(settings.appSecret),
              signatureVerified: false,
              webhookVerified: false,
              listenerReady: true,
              listenerLeaseId: listener?.binding.leaseId ?? "",
              gatewayGenerationId: process.env.RABIROUTE_GATEWAY_GENERATION_ID?.trim() ?? "",
              callbackPort: address.port,
              callbackPath: settings.webhookPath,
              graphBaseUrl: settings.graphBaseUrl,
              message,
              lastError: ""
            });
            appendRuntimeLog({
              event: "listening",
              message: `WhatsApp 回调入口监听于 ${settings.host}:${address.port}${settings.webhookPath}`
            });
            startupSettled = true;
            let disposal: Promise<void> | undefined;
            resolve(() => disposal ??= (async () => {
              server.off("error", onServerError);
              await closeTransport();
              patchStatus({
                status: "disabled",
                connected: false,
                authenticated: false,
                listenerReady: false,
                webhookVerified: false,
                message: "WhatsApp 消息端已停止。"
              });
              appendRuntimeLog({ event: "disabled", message: "WhatsApp adapter disabled" });
            })());
          } catch (error) {
            startupSettled = true;
            server.off("error", onServerError);
            let startupError = error instanceof Error ? error : new Error(String(error));
            try {
              await closeTransport();
            } catch (cleanupError) {
              startupError = new AggregateError([error, cleanupError], "WhatsApp startup and listener cleanup failed.");
            }
            reportServerError(startupError, "listen_error");
            reject(startupError);
          }
        });
      });
    }
  };
}
