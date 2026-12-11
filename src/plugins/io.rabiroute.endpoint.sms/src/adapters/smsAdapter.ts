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
  createSmsDedupe,
  isSelfSmsMessage,
  normalizeSmsError,
  parseSmsCallbackBody,
  sessionKeyFromSmsNumber,
  SMS_DEFAULT_API_BASE_URL,
  SMS_DEFAULT_WEBHOOK_PATH,
  textFromSmsCallback,
  verifyTwilioSignature,
  type SmsCallbackParams,
  type SmsInboundMessage
} from "../sms.js";

const MAX_CALLBACK_BYTES = 1024 * 1024;
/** 空 TwiML：确认收到，同时阻止 Twilio 自动回复或重试。 */
const EMPTY_TWIML = '<?xml version="1.0" encoding="UTF-8"?><Response></Response>';

type GatewayStatus = {
  pid?: number;
  updatedAt?: string;
  gatewayGenerationId?: string;
  messageAdapters?: Record<string, Record<string, unknown>>;
  sms?: Record<string, unknown>;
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
 * `messageAdapters.sms` 是权威形状，顶层 `sms` 同步镜像一份兼容旧读取方；
 * `httpCallbacks.sms` 只发布已确认的监听地址，供卡片显示实际回调 URL。
 */
export function patchSmsStatus(
  patch: Record<string, unknown>,
  dataDir = config.dataDir,
  now = new Date()
): void {
  const status = readGatewayStatus(dataDir);
  const current = status.messageAdapters?.sms ?? {};
  const next: Record<string, unknown> = {
    ...current,
    ...patch,
    type: "sms",
    updatedAt: now.toISOString()
  };
  const callbackPort = Number(next.callbackPort ?? 0);
  const callbackPath = typeof next.callbackPath === "string" ? next.callbackPath : "";
  writeGatewayStatus({
    ...status,
    pid: process.pid,
    updatedAt: now.toISOString(),
    gatewayGenerationId: process.env.RABIROUTE_GATEWAY_GENERATION_ID?.trim() ?? "",
    sms: { ...status.sms, ...next },
    httpCallbacks: {
      ...status.httpCallbacks,
      sms: {
        ...status.httpCallbacks?.sms,
        ...(callbackPort > 0 && callbackPath
          ? { port: callbackPort, path: callbackPath, url: `http://127.0.0.1:${callbackPort}${callbackPath}` }
          : {})
      }
    },
    messageAdapters: { ...status.messageAdapters, sms: next }
  }, dataDir);
}

export type SmsAdapterSettings = {
  accountSid: string;
  authToken: string;
  from: string;
  apiBaseUrl: string;
  webhookPort: number;
  webhookPath: string;
  /** Twilio 实际访问的完整地址；只有它能与签名串对上。 */
  publicWebhookUrl: string;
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
  const trimmed = value.trim() || SMS_DEFAULT_WEBHOOK_PATH;
  return trimmed.startsWith("/") ? trimmed : `/${trimmed}`;
}

export function readSmsSettings(): SmsAdapterSettings {
  return {
    accountSid: readStringField("smsAccountSid", "SMS_ACCOUNT_SID"),
    authToken: readStringField("smsAuthToken", "SMS_AUTH_TOKEN"),
    from: readStringField("smsFrom", "SMS_FROM"),
    apiBaseUrl: readStringField("smsApiBaseUrl", "SMS_API_BASE_URL") || SMS_DEFAULT_API_BASE_URL,
    webhookPort: readPortField("smsWebhookPort", "SMS_WEBHOOK_PORT"),
    webhookPath: normalizeWebhookPath(readStringField("smsWebhookPath", "SMS_WEBHOOK_PATH")),
    publicWebhookUrl: readStringField("smsPublicWebhookUrl", "SMS_PUBLIC_WEBHOOK_URL"),
    host: (process.env.SMS_WEBHOOK_HOST ?? "").trim() || "127.0.0.1"
  };
}

export type SmsAdapterDependencies = {
  settings?: () => SmsAdapterSettings;
  dataDir?: () => string;
  now?: () => Date;
  createServer?: (listener: http.RequestListener) => http.Server;
  forward?: typeof forwardMessageWithCompletion;
  recordOnly?: typeof recordMessageContextOnly;
  appendLog?: (record: AdapterLogInput, dataDir: string) => void;
  listeners?: typeof getGatewayListenerRuntime;
};

function closeSmsServer(server: http.Server): Promise<void> {
  server.closeAllConnections?.();
  if (!server.listening) return Promise.resolve();
  return new Promise<void>((resolve, reject) => {
    server.close(error => error ? reject(error) : resolve());
  });
}

/** MessageSid 与 From 同时存在才能安全去重并定位会话，缺失条目直接丢弃。 */
function inboundFromParams(params: SmsCallbackParams, smsFrom: string): SmsInboundMessage | undefined {
  const messageId = String(params.MessageSid ?? "").trim();
  const from = String(params.From ?? "").trim();
  if (!messageId || !from) return undefined;
  const declared = Number.parseInt(String(params.NumMedia ?? "").trim(), 10);
  const mediaCount = Number.isFinite(declared) && declared > 0 ? declared : 0;
  return {
    messageId,
    from,
    to: String(params.To ?? "").trim() || smsFrom,
    text: textFromSmsCallback(params),
    mediaCount,
    conversationId: sessionKeyFromSmsNumber(from),
    messageType: mediaCount > 0 ? "media" : "text"
  };
}

function recordFromInbound(inbound: SmsInboundMessage, smsFrom: string, now: Date): EndpointMessageRecord {
  const businessNumber = smsFrom || inbound.to;
  const text = inbound.text.trim();
  return {
    time: Math.floor(now.getTime() / 1000),
    adapterType: "sms",
    endpointType: "sms",
    instanceId: businessNumber || undefined,
    // 纯媒体短信的 Body 为空，必须保留占位，否则会被下游当成空消息丢弃。
    rawMessage: text || "[message]",
    messageId: inbound.messageId,
    conversationId: inbound.conversationId,
    chatId: inbound.conversationId,
    userId: inbound.from,
    senderId: inbound.from,
    senderStableId: inbound.from,
    senderIdentityTrusted: true,
    // 短信没有昵称，用号码本身作为显示名，避免下游出现空发送者。
    senderName: inbound.from,
    identityNamespace: `number:${businessNumber}`,
    messageType: inbound.messageType,
    isSelf: isSelfSmsMessage(inbound.from, businessNumber),
    segments: [{ type: inbound.messageType, data: { numMedia: inbound.mediaCount } }],
    botUserId: businessNumber || undefined,
    // 号码本身已在身份字段中，摘要只保留排障必需的元数据。
    raw: { messageSid: inbound.messageId, to: inbound.to, numMedia: inbound.mediaCount }
  };
}

function headerValue(value: string | string[] | undefined): string | undefined {
  if (Array.isArray(value)) return value[0];
  return value;
}

export function createSmsAdapter(dependencies: SmsAdapterDependencies = {}): MessageAdapter {
  return {
    type: "sms",
    start(startup): MessageAdapterDispose | Promise<MessageAdapterDispose> {
      const settings = dependencies.settings?.() ?? readSmsSettings();
      const lifecycle = {
        active: true,
        dataDir: dependencies.dataDir ?? (() => config.dataDir),
        now: dependencies.now ?? (() => new Date())
      };
      const appendRuntimeLog = (record: AdapterLogInput) => {
        try {
          (dependencies.appendLog ?? ((entry, dataDir) => appendAdapterLogToDir("sms", entry, dataDir)))(record, lifecycle.dataDir());
        } catch (error) {
          console.error("Failed to append SMS runtime log", error);
        }
      };
      const patchStatus = (patch: Record<string, unknown>, now = lifecycle.now()) => {
        try {
          patchSmsStatus(patch, lifecycle.dataDir(), now);
        } catch (error) {
          console.error("Failed to update SMS runtime status", error);
        }
      };
      patchStatus({
        listenerReady: false,
        listenerLeaseId: "",
        gatewayGenerationId: process.env.RABIROUTE_GATEWAY_GENERATION_ID?.trim() ?? ""
      });

      const missing = [
        settings.accountSid ? "" : "smsAccountSid",
        settings.authToken ? "" : "smsAuthToken",
        settings.from ? "" : "smsFrom"
      ].filter(Boolean);
      if (missing.length > 0) {
        lifecycle.active = false;
        const message = `短信消息端未启动：缺少 ${missing.join("、")}。请在消息端卡片填写 Twilio 账号与发送号码。`;
        patchStatus({ status: "error", connected: false, authenticated: false, listenerReady: false, lastError: message, message, missing });
        appendRuntimeLog({ level: "error", event: "missing_config", message, data: { missing } });
        console.error(message);
        return () => {};
      }

      // 只有 Twilio 实际访问的地址能与签名串对上；缺公网地址时无法校验，状态会标 signatureVerified=false。
      const signatureEnforced = Boolean(settings.authToken && settings.publicWebhookUrl);
      const dedupe = createSmsDedupe(500);
      const pending = new Set<Promise<unknown>>();
      const forward = dependencies.forward ?? forwardMessageWithCompletion;
      const recordOnly = dependencies.recordOnly ?? recordMessageContextOnly;
      let duplicateCount = 0;
      let rejectedCount = 0;
      let ignoredCount = 0;

      const track = (task: Promise<unknown>, onError: AdapterLogInput) => {
        pending.add(task);
        void task.then(() => pending.delete(task), error => {
          pending.delete(task);
          appendRuntimeLog({ ...onError, message: normalizeSmsError(error) });
        });
      };

      const processParams = (params: SmsCallbackParams, signatureVerified: boolean) => {
        const inbound = inboundFromParams(params, settings.from);
        if (!inbound) {
          ignoredCount += 1;
          appendRuntimeLog({
            level: "warning",
            event: "invalid_callback_ignored",
            message: "已忽略缺少 MessageSid 或 From 的短信回调。"
          });
          patchStatus({ ignoredCount, lastIgnoredAt: lifecycle.now().toISOString() });
          return;
        }
        if (!lifecycle.active) return;
        const record = recordFromInbound(inbound, settings.from, lifecycle.now());
        if (!dedupe.admit(String(record.messageId))) {
          duplicateCount += 1;
          patchStatus({ duplicateCount, lastDuplicateAt: lifecycle.now().toISOString() });
          appendRuntimeLog({
            event: "duplicate_ignored",
            message: `忽略重复的短信回调消息 ${record.messageId}。`,
            data: { messageId: record.messageId }
          });
          return;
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
        const current = readGatewayStatus(lifecycle.dataDir()).messageAdapters?.sms ?? {};
        patchStatus({
          status: "ready",
          connected: true,
          authenticated: signatureEnforced,
          signatureVerified,
          webhookVerified: true,
          lastMessageAt: lifecycle.now().toISOString(),
          messageCount: Number(current.messageCount ?? 0) + 1
        });
        const values: ForwardTemplateValues = {
          smsConversationId: record.conversationId,
          smsChatId: record.chatId,
          smsSenderId: record.senderId,
          smsMessageId: record.messageId,
          smsMessageType: record.messageType,
          smsFrom: settings.from,
          repliedMessageId: record.repliedMessageId
        };
        // 自身回声和普通入站走同一记录口径，但只有真实对方消息唤醒 Agent。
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

      const respondTwiml = (response: http.ServerResponse) =>
        respond(response, 200, EMPTY_TWIML, "text/xml; charset=utf-8");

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
          appendRuntimeLog({ level: "warning", event: "request_rejected", message: `短信回调读取失败（${read.status}）。` });
          respond(response, read.status, "bad request");
          return;
        }
        if (!lifecycle.active) {
          respond(response, 503, "adapter stopped");
          return;
        }
        const params = parseSmsCallbackBody(read.body);
        // Twilio 把实际访问地址签进摘要：只有公网地址与网关一致时结果才可信。
        // 未配置公网地址时仍按本机回退地址算一次，但匹配与否都不采信，否则真实回调会被全拒。
        const address = server.address();
        const fallbackUrl = `http://127.0.0.1:${address && typeof address === "object" ? address.port : 0}${settings.webhookPath}`;
        const callbackUrl = settings.publicWebhookUrl || fallbackUrl;
        const signatureVerified = signatureEnforced
          && verifyTwilioSignature(
            callbackUrl,
            params,
            headerValue(request.headers["x-twilio-signature"]),
            settings.authToken
          );
        if (signatureEnforced && !signatureVerified) {
          rejectedCount += 1;
          patchStatus({
            lastSignatureRejectedAt: lifecycle.now().toISOString(),
            signatureRejectedCount: rejectedCount,
            // 签名失败不改变运行状态，避免任意请求把已正常工作的入口标成故障。
            lastSignatureError: "回调签名校验失败，请求已拒绝。"
          });
          appendRuntimeLog({
            level: "warning",
            event: "signature_rejected",
            message: "已拒绝 X-Twilio-Signature 不匹配的短信回调。请核对公网回调地址与 Twilio 控制台一致。"
          });
          respond(response, 401, "invalid signature");
          return;
        }
        // 先回空 TwiML 确认，再异步去重与投递；Twilio 只要求 2xx，超时会重试同一 MessageSid。
        respondTwiml(response);
        const task = (async () => {
          await new Promise<void>(resolve => setImmediate(resolve));
          if (!lifecycle.active) return;
          processParams(params, signatureVerified);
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
          // Twilio 只用 POST 回调；其他方法明确拒绝，避免误把探活当消息。
          if (request.method !== "POST") {
            respond(response, 405, "method not allowed");
            return;
          }
          await handleCallback(request, response);
        })().catch(error => {
          appendRuntimeLog({ level: "error", event: "request_failed", message: normalizeSmsError(error) });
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
          appendRuntimeLog({ level: "warning", event: "listener_stop_failed", message: normalizeSmsError(error) });
        }
        const closing = await Promise.allSettled([
          closeSmsServer(server),
          Promise.resolve().then(() => listener?.dispose())
        ]);
        const failures = closing.flatMap(result => result.status === "rejected" ? [result.reason] : []);
        // 已受理的投递必须在本端释放前完成；循环排空以防止处理期间再登记新任务。
        while (pending.size > 0) {
          const drained = await Promise.allSettled([...pending]);
          failures.push(...drained.flatMap(result => result.status === "rejected" ? [result.reason] : []));
        }
        if (failures.length === 1) throw failures[0];
        if (failures.length) throw new AggregateError(failures, "SMS listener cleanup failed.");
      })();
      startup?.onFailure(closeTransport);

      const registerHttpListener = (port: number): ApiExternalListenerRegistration | undefined => {
        try {
          const runtime = dependencies.listeners ? dependencies.listeners() : getGatewayListenerRuntime();
          if (!runtime) return undefined;
          return runtime.registerExternalListener("endpoint.sms", {
            listenerId: runtime.operationId("sms.callback"),
            address: { protocol: "http", hostname: settings.host, port },
            protocol: "twilio-sms-v1",
            invocation: "discovery-only",
            authentication: { kind: "native", description: "Twilio X-Twilio-Signature HMAC-SHA1 over the public callback URL." }
          });
        } catch (error) {
          // 监听器发布不可用时回调入口仍可工作，只是卡片拿不到租约信息。
          appendRuntimeLog({ level: "warning", event: "listener_publication_skipped", message: normalizeSmsError(error) });
          return undefined;
        }
      };

      return new Promise<MessageAdapterDispose>((resolve, reject) => {
        let startupSettled = false;

        const reportServerError = (error: Error, event: "listen_error" | "server_error") => {
          if (!lifecycle.active && event === "server_error") return;
          const message = event === "listen_error"
            ? `短信回调入口未启动：${error.message}`
            : `短信回调入口错误：${error.message}`;
          patchStatus({ status: "error", connected: false, authenticated: false, listenerReady: false, lastError: error.message, message });
          appendRuntimeLog({ level: "error", event, message });
        };

        const onStartupError = (error: Error) => {
          if (startupSettled) return;
          startupSettled = true;
          lifecycle.active = false;
          reportServerError(error, "listen_error");
          void closeTransport().then(() => reject(error), cleanupError =>
            reject(new AggregateError([error, cleanupError], "SMS startup and listener cleanup failed.")));
        };

        server.once("error", onStartupError);
        server.listen(settings.webhookPort, settings.host, async () => {
          if (startupSettled) return;
          server.off("error", onStartupError);
          const onServerError = (error: Error) => reportServerError(error, "server_error");
          server.on("error", onServerError);
          try {
            const address = server.address();
            if (!address || typeof address === "string") throw new Error("短信回调端口没有可用的 TCP 地址。");
            listener = registerHttpListener(address.port);
            const message = signatureEnforced
              ? "短信回调入口已监听，入站回调会校验 X-Twilio-Signature。"
              : "短信回调入口已监听，但未配置公网回调地址（或令牌为空），入站签名不会被校验。";
            patchStatus({
              status: "running",
              connected: true,
              authenticated: signatureEnforced,
              signatureVerified: false,
              webhookVerified: false,
              listenerReady: true,
              listenerLeaseId: listener?.binding.leaseId ?? "",
              gatewayGenerationId: process.env.RABIROUTE_GATEWAY_GENERATION_ID?.trim() ?? "",
              callbackPort: address.port,
              callbackPath: settings.webhookPath,
              publicWebhookUrl: settings.publicWebhookUrl,
              apiBaseUrl: settings.apiBaseUrl,
              from: settings.from,
              message,
              lastError: ""
            });
            appendRuntimeLog({
              event: "listening",
              message: `短信回调入口监听于 ${settings.host}:${address.port}${settings.webhookPath}`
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
                message: "短信消息端已停止。"
              });
              appendRuntimeLog({ event: "disabled", message: "SMS adapter disabled" });
            })());
          } catch (error) {
            startupSettled = true;
            server.off("error", onServerError);
            let startupError = error instanceof Error ? error : new Error(String(error));
            try {
              await closeTransport();
            } catch (cleanupError) {
              startupError = new AggregateError([error, cleanupError], "SMS startup and listener cleanup failed.");
            }
            reportServerError(startupError, "listen_error");
            reject(startupError);
          }
        });
      });
    }
  };
}
