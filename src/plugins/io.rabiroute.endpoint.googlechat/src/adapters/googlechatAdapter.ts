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
  createGoogleChatDedupe,
  GOOGLECHAT_DEFAULT_API_BASE_URL,
  GOOGLECHAT_DEFAULT_WEBHOOK_PATH,
  normalizeGoogleChatError,
  parseGoogleChatEvent,
  parseGoogleChatServiceAccount,
  verifyGoogleChatCallbackAuth,
  type GoogleChatInboundMessage
} from "../googlechat.js";

const MAX_CALLBACK_BYTES = 1024 * 1024;

type GatewayStatus = {
  pid?: number;
  updatedAt?: string;
  gatewayGenerationId?: string;
  messageAdapters?: Record<string, Record<string, unknown>>;
  googlechat?: Record<string, unknown>;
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
 * 兼容旧读取方：`messageAdapters.googlechat` 是权威形状，顶层 `googlechat` 同步镜像一份，
 * `httpCallbacks.googlechat` 只发布已确认的监听地址，供卡片显示实际回调 URL。
 */
export function patchGoogleChatStatus(
  patch: Record<string, unknown>,
  dataDir = config.dataDir,
  now = new Date()
): void {
  const status = readGatewayStatus(dataDir);
  const current = status.messageAdapters?.googlechat ?? {};
  const next: Record<string, unknown> = {
    ...current,
    ...patch,
    type: "googlechat",
    updatedAt: now.toISOString()
  };
  const callbackPort = Number(next.callbackPort ?? 0);
  const callbackPath = typeof next.callbackPath === "string" ? next.callbackPath : "";
  writeGatewayStatus({
    ...status,
    pid: process.pid,
    updatedAt: now.toISOString(),
    gatewayGenerationId: process.env.RABIROUTE_GATEWAY_GENERATION_ID?.trim() ?? "",
    googlechat: { ...status.googlechat, ...next },
    httpCallbacks: {
      ...status.httpCallbacks,
      googlechat: {
        ...status.httpCallbacks?.googlechat,
        ...(callbackPort > 0 && callbackPath
          ? { port: callbackPort, path: callbackPath, url: `http://127.0.0.1:${callbackPort}${callbackPath}` }
          : {})
      }
    },
    messageAdapters: { ...status.messageAdapters, googlechat: next }
  }, dataDir);
}

export type GoogleChatAdapterSettings = {
  /** 服务账号 JSON 原文；解析在启动阶段完成，失败只写状态不抛异常。 */
  serviceAccountJson: string;
  /** 旧式 verification token；为空时不校验事件体，只要求 Bearer 头存在。 */
  verificationToken: string;
  webhookPort: number;
  webhookPath: string;
  apiBaseUrl: string;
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
  const trimmed = value.trim() || GOOGLECHAT_DEFAULT_WEBHOOK_PATH;
  return trimmed.startsWith("/") ? trimmed : `/${trimmed}`;
}

export function readGoogleChatSettings(): GoogleChatAdapterSettings {
  return {
    serviceAccountJson: readStringField("googlechatServiceAccountJson", "GOOGLECHAT_SERVICE_ACCOUNT_JSON"),
    verificationToken: readStringField("googlechatVerificationToken", "GOOGLECHAT_VERIFICATION_TOKEN"),
    webhookPort: readPortField("googlechatWebhookPort", "GOOGLECHAT_WEBHOOK_PORT"),
    webhookPath: normalizeWebhookPath(readStringField("googlechatWebhookPath", "GOOGLECHAT_WEBHOOK_PATH")),
    apiBaseUrl: readStringField("googlechatApiBaseUrl", "GOOGLECHAT_API_BASE_URL") || GOOGLECHAT_DEFAULT_API_BASE_URL,
    host: (process.env.GOOGLECHAT_WEBHOOK_HOST ?? "").trim() || "127.0.0.1"
  };
}

export type GoogleChatAdapterDependencies = {
  settings?: () => GoogleChatAdapterSettings;
  dataDir?: () => string;
  now?: () => Date;
  createServer?: (listener: http.RequestListener) => http.Server;
  forward?: typeof forwardMessageWithCompletion;
  recordOnly?: typeof recordMessageContextOnly;
  appendLog?: (record: AdapterLogInput, dataDir: string) => void;
  listeners?: typeof getGatewayListenerRuntime;
};

function closeGoogleChatServer(server: http.Server): Promise<void> {
  server.closeAllConnections?.();
  if (!server.listening) return Promise.resolve();
  return new Promise<void>((resolve, reject) => {
    server.close(error => error ? reject(error) : resolve());
  });
}

function recordFromInbound(
  inbound: GoogleChatInboundMessage,
  clientEmail: string,
  now: Date
): EndpointMessageRecord {
  const text = inbound.text.trim();
  const isDirectMessage = inbound.spaceType === "DM";
  return {
    time: inbound.timestamp || Math.floor(now.getTime() / 1000),
    adapterType: "googlechat",
    endpointType: "googlechat",
    instanceId: clientEmail || undefined,
    // 空正文也要保留占位，否则纯附件消息会被下游当成空消息丢弃。
    rawMessage: text || `[${inbound.messageType}]`,
    messageId: inbound.messageId,
    conversationId: inbound.conversationId,
    chatId: inbound.spaceName,
    ...(isDirectMessage ? {} : { groupId: inbound.spaceName }),
    userId: inbound.senderStableId,
    senderId: inbound.senderStableId,
    senderStableId: inbound.senderStableId,
    // Google 已签发并签名的回调里的 sender.name 是平台稳定身份，可直接用于身份定位。
    senderIdentityTrusted: true,
    senderName: inbound.senderName || inbound.senderStableId,
    identityNamespace: `bot:${clientEmail}`,
    messageType: inbound.messageType,
    ...(inbound.repliedMessageId ? { repliedMessageId: inbound.repliedMessageId } : {}),
    isSelf: inbound.isBot,
    segments: [{ type: inbound.messageType, data: inbound.raw }],
    botUserId: clientEmail || undefined,
    // 回调正文含会话名与发送者名，只保留已脱敏摘要，不含 verification token。
    raw: inbound.raw
  };
}

function headerValue(value: string | string[] | undefined): string | undefined {
  if (Array.isArray(value)) return value[0];
  return value;
}

/** 事件体里的旧式 verification token；非字符串一律当作缺失，避免被对象绕过比较。 */
function eventTokenOf(payload: unknown): string {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return "";
  const token = (payload as Record<string, unknown>).token;
  return typeof token === "string" ? token.trim() : "";
}

export function createGoogleChatAdapter(dependencies: GoogleChatAdapterDependencies = {}): MessageAdapter {
  return {
    type: "googlechat",
    start(startup): MessageAdapterDispose | Promise<MessageAdapterDispose> {
      const settings = dependencies.settings?.() ?? readGoogleChatSettings();
      const lifecycle = {
        active: true,
        dataDir: dependencies.dataDir ?? (() => config.dataDir),
        now: dependencies.now ?? (() => new Date())
      };
      const appendRuntimeLog = (record: AdapterLogInput) => {
        try {
          (dependencies.appendLog ?? ((entry, dataDir) => appendAdapterLogToDir("googlechat", entry, dataDir)))(record, lifecycle.dataDir());
        } catch (error) {
          console.error("Failed to append Google Chat runtime log", error);
        }
      };
      const patchStatus = (patch: Record<string, unknown>, now = lifecycle.now()) => {
        try {
          patchGoogleChatStatus(patch, lifecycle.dataDir(), now);
        } catch (error) {
          console.error("Failed to update Google Chat runtime status", error);
        }
      };
      patchStatus({
        listenerReady: false,
        listenerLeaseId: "",
        gatewayGenerationId: process.env.RABIROUTE_GATEWAY_GENERATION_ID?.trim() ?? ""
      });

      // 凭据缺失或 JSON 非法都走状态回写：抛异常会让整个 Gateway 启动失败。
      if (!settings.serviceAccountJson) {
        lifecycle.active = false;
        const message = "Google Chat 消息端未启动：缺少 googlechatServiceAccountJson。请在消息端卡片粘贴服务账号 JSON。";
        patchStatus({ status: "error", connected: false, authenticated: false, listenerReady: false, lastError: message, message, missing: ["googlechatServiceAccountJson"] });
        appendRuntimeLog({ level: "error", event: "missing_config", message, data: { missing: ["googlechatServiceAccountJson"] } });
        console.error(message);
        return () => {};
      }
      let clientEmail = "";
      try {
        clientEmail = parseGoogleChatServiceAccount(settings.serviceAccountJson).clientEmail;
      } catch (error) {
        lifecycle.active = false;
        const message = `Google Chat 消息端未启动：${normalizeGoogleChatError(error)}`;
        patchStatus({ status: "error", connected: false, authenticated: false, listenerReady: false, lastError: message, message });
        appendRuntimeLog({ level: "error", event: "invalid_config", message });
        console.error(message);
        return () => {};
      }

      const dedupe = createGoogleChatDedupe(500);
      const pending = new Set<Promise<unknown>>();
      const forward = dependencies.forward ?? forwardMessageWithCompletion;
      const recordOnly = dependencies.recordOnly ?? recordMessageContextOnly;
      let duplicateCount = 0;
      let botIgnoredCount = 0;
      let rejectedCount = 0;

      const track = (task: Promise<unknown>, onError: AdapterLogInput) => {
        pending.add(task);
        void task.then(() => pending.delete(task), error => {
          pending.delete(task);
          appendRuntimeLog({ ...onError, message: normalizeGoogleChatError(error) });
        });
      };

      const processEvent = (payload: unknown, signatureVerified: boolean) => {
        const parsed = parseGoogleChatEvent(payload, lifecycle.now());
        if (!parsed.ok) {
          if (parsed.reason === "bot") {
            botIgnoredCount += 1;
            patchStatus({ botIgnoredCount, lastBotIgnoredAt: lifecycle.now().toISOString() });
            appendRuntimeLog({ event: "bot_ignored", message: "已丢弃 BOT 发送者的 Google Chat 事件，避免回环。", data: { sender: parsed.detail } });
            return;
          }
          if (parsed.reason === "not-message") {
            appendRuntimeLog({ event: "event_ignored", message: `已忽略非消息事件 ${parsed.detail ?? ""}`.trim() });
            return;
          }
          // 外部请求可以触发这条分支，只记时间戳，不覆盖 lastError 以免把正常入口标成故障。
          patchStatus({ lastIgnoredAt: lifecycle.now().toISOString() });
          appendRuntimeLog({ level: "warning", event: "malformed_event", message: "已忽略缺少消息名、会话名或发送者的 Google Chat 事件。", data: { detail: parsed.detail } });
          return;
        }
        if (!lifecycle.active) return;
        const inbound = parsed.message;
        if (!dedupe.admit(inbound.messageId)) {
          duplicateCount += 1;
          patchStatus({ duplicateCount, lastDuplicateAt: lifecycle.now().toISOString() });
          appendRuntimeLog({
            event: "duplicate_ignored",
            message: `忽略重复的 Google Chat 事件 ${inbound.messageId}。`,
            data: { messageId: inbound.messageId }
          });
          return;
        }
        const record = recordFromInbound(inbound, clientEmail, lifecycle.now());
        appendRuntimeLog({
          event: "inbound_message",
          message: String(record.rawMessage).slice(0, 500),
          data: {
            messageId: record.messageId,
            conversationId: record.conversationId,
            spaceName: inbound.spaceName,
            threadName: inbound.threadName,
            senderId: record.senderId,
            messageType: record.messageType
          }
        });
        const current = readGatewayStatus(lifecycle.dataDir()).messageAdapters?.googlechat ?? {};
        patchStatus({
          status: "ready",
          connected: true,
          authenticated: signatureVerified,
          signatureVerified,
          lastMessageAt: lifecycle.now().toISOString(),
          messageCount: Number(current.messageCount ?? 0) + 1
        });
        const values: ForwardTemplateValues = {
          googlechatSpaceName: inbound.spaceName,
          googlechatThreadName: inbound.threadName,
          googlechatConversationId: record.conversationId,
          googlechatSenderId: record.senderId,
          googlechatMessageId: record.messageId,
          googlechatMessageType: record.messageType,
          repliedMessageId: record.repliedMessageId
        };
        // BOT 事件已在上游丢弃；这里保留自身消息只记上下文的分支，防止将来放开回环过滤时唤醒 Agent。
        const task: Promise<unknown> = record.isSelf
          ? recordOnly("endpoint_message", record)
          : forward("endpoint_message", record, values);
        track(task, { level: "error", event: "record_context_failed", message: "" });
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
          appendRuntimeLog({ level: "warning", event: "request_rejected", message: `Google Chat 回调读取失败（${read.status}）。` });
          respond(response, read.status, "bad request");
          return;
        }
        if (!lifecycle.active) {
          respond(response, 503, "adapter stopped");
          return;
        }
        let payload: unknown;
        try {
          payload = JSON.parse(read.body.toString("utf8"));
        } catch {
          appendRuntimeLog({ level: "warning", event: "invalid_json", message: "Google Chat 回调正文不是合法 JSON。" });
          respond(response, 400, "invalid json");
          return;
        }
        const auth = verifyGoogleChatCallbackAuth({
          authorization: headerValue(request.headers.authorization),
          verificationToken: settings.verificationToken,
          eventToken: eventTokenOf(payload)
        });
        if (!auth.ok) {
          rejectedCount += 1;
          patchStatus({
            lastRejectedAt: lifecycle.now().toISOString(),
            rejectedCount,
            // 拒绝外部请求不改变运行状态，避免任意请求把已正常工作的入口标成故障。
            lastRejectionReason: auth.reason
          });
          appendRuntimeLog({
            level: "warning",
            event: "callback_rejected",
            message: auth.reason === "missing-bearer"
              ? "已拒绝缺少 Authorization: Bearer 的 Google Chat 回调。"
              : "已拒绝 verification token 不匹配的 Google Chat 回调。"
          });
          respond(response, auth.status, "unauthorized");
          return;
        }
        // Google Chat 要求 5 秒内确认；先回执，再把解析、去重和投递放到下一个事件循环。
        respond(response, 200, "{}", "application/json; charset=utf-8");
        const task = (async () => {
          await new Promise<void>(resolve => setImmediate(resolve));
          if (!lifecycle.active) return;
          processEvent(payload, auth.signatureVerified);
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
          if (request.method !== "POST") {
            respond(response, 405, "method not allowed");
            return;
          }
          await handleCallback(request, response);
        })().catch(error => {
          appendRuntimeLog({ level: "error", event: "request_failed", message: normalizeGoogleChatError(error) });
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
          appendRuntimeLog({ level: "warning", event: "listener_stop_failed", message: normalizeGoogleChatError(error) });
        }
        const closing = await Promise.allSettled([
          closeGoogleChatServer(server),
          Promise.resolve().then(() => listener?.dispose())
        ]);
        const failures = closing.flatMap(result => result.status === "rejected" ? [result.reason] : []);
        // 已受理的投递必须在本端释放前完成；循环排空以防止处理期间再登记新任务。
        while (pending.size > 0) {
          const drained = await Promise.allSettled([...pending]);
          failures.push(...drained.flatMap(result => result.status === "rejected" ? [result.reason] : []));
        }
        if (failures.length === 1) throw failures[0];
        if (failures.length) throw new AggregateError(failures, "Google Chat listener cleanup failed.");
      })();
      startup?.onFailure(closeTransport);

      const registerHttpListener = (port: number): ApiExternalListenerRegistration | undefined => {
        try {
          const runtime = dependencies.listeners ? dependencies.listeners() : getGatewayListenerRuntime();
          if (!runtime) return undefined;
          return runtime.registerExternalListener("endpoint.googlechat", {
            listenerId: runtime.operationId("googlechat.callback"),
            address: { protocol: "http", hostname: settings.host, port },
            protocol: "google-chat-app-v1",
            invocation: "discovery-only",
            authentication: {
              kind: "native",
              description: settings.verificationToken
                ? "Bearer header plus Google Chat verification token."
                : "Bearer header only; Google OIDC signature is not verified by this version."
            }
          });
        } catch (error) {
          // 监听器发布不可用时，回调入口仍可工作，只是卡片拿不到租约信息。
          appendRuntimeLog({ level: "warning", event: "listener_publication_skipped", message: normalizeGoogleChatError(error) });
          return undefined;
        }
      };

      return new Promise<MessageAdapterDispose>((resolve, reject) => {
        let startupSettled = false;

        const reportServerError = (error: Error, event: "listen_error" | "server_error") => {
          if (!lifecycle.active && event === "server_error") return;
          const message = event === "listen_error"
            ? `Google Chat 回调入口未启动：${error.message}`
            : `Google Chat 回调入口错误：${error.message}`;
          patchStatus({ status: "error", connected: false, authenticated: false, listenerReady: false, lastError: error.message, message });
          appendRuntimeLog({ level: "error", event, message });
        };

        const onStartupError = (error: Error) => {
          if (startupSettled) return;
          startupSettled = true;
          lifecycle.active = false;
          reportServerError(error, "listen_error");
          void closeTransport().then(() => reject(error), cleanupError =>
            reject(new AggregateError([error, cleanupError], "Google Chat startup and listener cleanup failed.")));
        };

        server.once("error", onStartupError);
        server.listen(settings.webhookPort, settings.host, async () => {
          if (startupSettled) return;
          server.off("error", onStartupError);
          const onServerError = (error: Error) => reportServerError(error, "server_error");
          server.on("error", onServerError);
          try {
            const address = server.address();
            if (!address || typeof address === "string") throw new Error("Google Chat 回调端口没有可用的 TCP 地址。");
            listener = registerHttpListener(address.port);
            const verificationTokenConfigured = Boolean(settings.verificationToken);
            const message = verificationTokenConfigured
              ? "Google Chat 回调入口已监听，等待带 Bearer 与 verification token 的事件。"
              : "Google Chat 回调入口已监听，但未配置 verification token：本版不校验事件来源，请在 Google Cloud 侧用服务账号 JWT 校验。";
            patchStatus({
              status: "running",
              connected: true,
              // 未做完整 OIDC 验签前不能声称已鉴权；配置了 token 也只表示可以校验事件体。
              authenticated: false,
              signatureVerified: false,
              verificationTokenConfigured,
              listenerReady: true,
              listenerLeaseId: listener?.binding.leaseId ?? "",
              gatewayGenerationId: process.env.RABIROUTE_GATEWAY_GENERATION_ID?.trim() ?? "",
              callbackPort: address.port,
              callbackPath: settings.webhookPath,
              apiBaseUrl: settings.apiBaseUrl,
              botAccount: clientEmail,
              maturity: "experimental",
              message,
              lastError: ""
            });
            appendRuntimeLog({
              event: "listening",
              message: `Google Chat 回调入口监听于 ${settings.host}:${address.port}${settings.webhookPath}`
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
                signatureVerified: false,
                message: "Google Chat 消息端已停止。"
              });
              appendRuntimeLog({ event: "disabled", message: "Google Chat adapter disabled" });
            })());
          } catch (error) {
            startupSettled = true;
            server.off("error", onServerError);
            let startupError = error instanceof Error ? error : new Error(String(error));
            try {
              await closeTransport();
            } catch (cleanupError) {
              startupError = new AggregateError([error, cleanupError], "Google Chat startup and listener cleanup failed.");
            }
            reportServerError(startupError, "listen_error");
            reject(startupError);
          }
        });
      });
    }
  };
}
