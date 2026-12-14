import fs from "node:fs";
import http from "node:http";
import { once } from "node:events";
import path from "node:path";
import { config } from "@rabiroute/host-api/config";
import { forwardMessageWithCompletion } from "@rabiroute/host-api/forwarding";
import { appendAdapterLogToDir, type EndpointMessageRecord } from "@rabiroute/host-api/history";
import type { MessageAdapter } from "@rabiroute/host-api/adapters/messageAdapter";
import type { ApiExternalListenerRegistration } from "@rabiroute/host-api/manager/apiExternalListenerBinding";
import { getGatewayListenerRuntime } from "@rabiroute/host-api/runtime/gatewayListenerRuntime";
import { atomicWriteFileSync } from "@rabiroute/host-api/shared/filePersistence";
import { createCredentialStore } from "./credentials.js";
import { conversationKey, defaultWebhookPath, endpointType, parseDirectMessage, verifySignature, type InboundMessage } from "./protocol.js";

const listenHost = "127.0.0.1";
const maxBodySize = 1024 * 1024;
const maxPendingMessages = 128;
const maxSeenMessages = 4_096;

function respond(response: http.ServerResponse, status: number, value = ""): void {
  if (response.destroyed || response.writableEnded) return;
  response.writeHead(status, { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" });
  response.end(value);
}

async function bodyBytes(request: http.IncomingMessage): Promise<Buffer | undefined> {
  const declared = Number(request.headers["content-length"]);
  if (declared > maxBodySize) { request.resume(); return undefined; }
  const chunks: Buffer[] = [];
  let size = 0;
  // Preserve the response socket when rejecting an oversized chunked request.
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    const bytes = Buffer.from(chunk);
    size += bytes.length;
    if (size > maxBodySize) { request.resume(); return undefined; }
    chunks.push(bytes);
  }
  return Buffer.concat(chunks, size);
}

function statusWriter(dataDir: string) {
  const statusFile = path.join(dataDir, "gateway-status.json");
  const generation = process.env.RABIROUTE_GATEWAY_GENERATION_ID?.trim() ?? "";
  return (next: Record<string, unknown>) => {
    try {
      let status: Record<string, any> = {};
      try { status = JSON.parse(fs.readFileSync(statusFile, "utf8")); }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
      const now = new Date().toISOString();
      const previousAdapter = status.messageAdapters?.[endpointType];
      const adapter = { ...(previousAdapter?.gatewayGenerationId === generation ? previousAdapter : {}),
        ...next, type: endpointType, gatewayGenerationId: generation, updatedAt: now };
      const callback = Number(adapter.callbackPort) > 0 && adapter.listenerReady === true
        ? { port: adapter.callbackPort, path: adapter.callbackPath, url: `http://${listenHost}:${adapter.callbackPort}${adapter.callbackPath}` }
        : undefined;
      fs.mkdirSync(dataDir, { recursive: true });
      atomicWriteFileSync(statusFile, JSON.stringify({
        ...status, pid: process.pid, gatewayGenerationId: generation, updatedAt: now,
        messageAdapters: { ...status.messageAdapters, [endpointType]: adapter },
        [endpointType]: adapter,
        httpCallbacks: { ...status.httpCallbacks, [endpointType]: callback }
      }));
    } catch {
      console.error("TikTok Business runtime status could not be written.");
    }
  };
}

function messageRecord(message: InboundMessage, businessId: string): EndpointMessageRecord {
  const conversationId = conversationKey(businessId, message.conversationId);
  return {
    adapterType: endpointType, endpointType, instanceId: businessId, time: message.time,
    rawMessage: message.text, messageId: message.id, conversationId, chatId: conversationId,
    userId: message.senderId, senderId: message.senderId, senderStableId: message.senderId,
    senderIdentityTrusted: true, identityNamespace: `business:${businessId}`,
    messageType: message.kind, repliedMessageId: message.replyTo, botUserId: businessId, isSelf: false
  };
}

type AdapterDependencies = Readonly<{
  dataDir?: string;
  port?: number;
  webhookPath?: string;
  credentials?: Pick<ReturnType<typeof createCredentialStore>, "resolve">;
  listeners?: typeof getGatewayListenerRuntime | null;
  forward?: typeof forwardMessageWithCompletion;
  writeStatus?(update: Record<string, unknown>): void;
}>;

export function createTikTokBusinessAdapter(deps: AdapterDependencies = {}): MessageAdapter {
  return { type: endpointType, async start(startup) {
    const dataDir = deps.dataDir ?? config.dataDir;
    const projected = config as unknown as Record<string, unknown>;
    const webhookPath = deps.webhookPath ?? (String(projected.tikTokBusinessWebhookPath ?? "").trim() || defaultWebhookPath);
    const port = deps.port ?? Number(projected.tikTokBusinessWebhookPort ?? 0);
    if (!/^\/(?:[A-Za-z0-9._~-]+\/)*[A-Za-z0-9._~-]*$/.test(webhookPath) || !Number.isInteger(port) || port < 0 || port > 65535) {
      throw new Error("TikTok Business 回调端口或路径无效。");
    }
    const credentials = deps.credentials ?? createCredentialStore(dataDir);
    const status = deps.writeStatus ?? statusWriter(dataDir);
    const forward = deps.forward ?? forwardMessageWithCompletion;
    const pending = new Set<Promise<void>>();
    const seen = new Set<string>();
    let active = true;
    let listener: ApiExternalListenerRegistration | undefined;
    let stopping: Promise<void> | undefined;

    function log(event: string, message: string): void {
      try { appendAdapterLogToDir(endpointType, { level: "warning", event, message }, dataDir); }
      catch { console.error(message); }
    }

    function enqueue(messages: InboundMessage[], businessId: string): boolean {
      const batch = new Map<string, InboundMessage>();
      for (const message of messages) {
        const key = JSON.stringify([businessId, message.conversationId, message.id]);
        if (!seen.has(key)) batch.set(key, message);
      }
      if (pending.size + batch.size > maxPendingMessages) return false;
      for (const [key, message] of batch) {
        seen.add(key);
        if (seen.size > maxSeenMessages) seen.delete(seen.values().next().value!);
        const record = messageRecord(message, businessId);
        const work = Promise.resolve().then(() => forward("endpoint_message", record, {
          tikTokBusinessId: businessId, tikTokBusinessSenderId: message.senderId,
          tikTokBusinessConversationId: record.conversationId, tikTokBusinessMessageId: message.id
        })).catch(() => log("inbound_forward_failed", "已经接纳的 TikTok Business 消息投递未确认。"));
        pending.add(work);
        void work.finally(() => pending.delete(work));
      }
      return true;
    }

    async function handle(request: http.IncomingMessage, response: http.ServerResponse): Promise<void> {
      const url = new URL(request.url ?? "/", "http://127.0.0.1");
      if (url.pathname !== webhookPath) { respond(response, 404, "not found"); return; }
      if (request.method !== "POST") { respond(response, 405, "method not allowed"); return; }
      if (!active) { respond(response, 503, "endpoint stopped"); return; }
      const credential = await credentials.resolve();
      if (!active || !credential) { respond(response, 503, "business account credentials unavailable"); return; }
      const body = await bodyBytes(request);
      if (!body) { respond(response, 413, "payload too large"); return; }
      const signature = request.headers["tiktok-signature"];
      if (typeof signature !== "string" || !verifySignature(body, signature, credential.appSecret)) {
        respond(response, 401, "invalid signature"); return;
      }
      const current = await credentials.resolve();
      if (!active || !current || current.endpointAccountId !== credential.endpointAccountId
        || current.appSecret !== credential.appSecret) { respond(response, 503, "business account credentials changed"); return; }
      let payload: unknown;
      try { payload = JSON.parse(body.toString("utf8")); }
      catch { respond(response, 400, "invalid json"); return; }
      const message = parseDirectMessage(payload, credential);
      const messages = message ? [message] : [];
      if (!enqueue(messages, credential.businessId)) { respond(response, 503, "message queue busy"); return; }
      respond(response, 200, "EVENT_RECEIVED");
      if (messages.length) status({ status: "ready", connected: true, authenticated: true, webhookVerified: true,
        lastMessageAt: new Date().toISOString(), message: "已接收 TikTok 企业号的签名消息。" });
    }

    const server = http.createServer({ requestTimeout: 15_000, headersTimeout: 8_000 }, (request, response) => {
      void handle(request, response).catch(() => {
        log("callback_failed", "TikTok Business 回调未能完成。");
        respond(response, 503, "callback unavailable");
      });
    });
    function stop(): Promise<void> {
      return stopping ??= (async () => {
        active = false;
        try { listener?.stopAccepting(); }
        finally {
          const closeServer = new Promise<void>((resolve, reject) => {
            if (!server.listening) { resolve(); return; }
            server.close(error => error ? reject(error) : resolve());
            server.closeAllConnections();
          });
          const outcomes = await Promise.allSettled([closeServer, listener?.dispose(), ...pending]);
          status({ status: "disabled", connected: false, authenticated: false, listenerReady: false, webhookVerified: false,
            callbackPort: 0, message: "TikTok Business 回调已停止。" });
          const errors = outcomes.filter((item): item is PromiseRejectedResult => item.status === "rejected");
          if (errors.length) throw new AggregateError(errors.map(item => item.reason), "TikTok Business 回调未能完全退出。");
        }
      })();
    }
    startup?.onFailure(stop);
    server.listen(port, listenHost);
    try {
      await once(server, "listening");
      const address = server.address();
      if (!address || typeof address === "string") throw new Error("TikTok Business 回调未获得端口。");
      const runtime = deps.listeners === null ? undefined : (deps.listeners ?? getGatewayListenerRuntime)();
      listener = runtime?.registerExternalListener("endpoint.tiktok-business", {
        listenerId: runtime.operationId("tiktok-business.callback"),
        address: { protocol: "http", hostname: listenHost, port: address.port },
        protocol: "tiktok-business-v1", invocation: "discovery-only",
        authentication: { kind: "native", description: "TikTok-Signature HMAC-SHA256 and verified business account envelope." }
      });
      server.on("error", () => status({ status: "error", connected: false, authenticated: false, listenerReady: false,
        message: "TikTok Business 回调监听失败。" }));
      status({ status: "running", connected: true, authenticated: false, listenerReady: true, webhookVerified: false,
        listenerLeaseId: listener?.binding.leaseId ?? "", callbackPort: address.port, callbackPath: webhookPath,
        message: "等待配置 TikTok 企业号授权和回调。" });
      return stop;
    } catch (error) {
      await stop();
      status({ status: "error", connected: false, authenticated: false, listenerReady: false,
        message: "TikTok Business 回调未能启动。" });
      throw error;
    }
  } };
}
