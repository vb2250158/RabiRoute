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
import { defaultWebhookPath, endpointType, parsePageMessages, secretEquals, verifySignature, type InboundMessage } from "./protocol.js";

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
      console.error("Facebook Messenger runtime status could not be written.");
    }
  };
}

function messageRecord(message: InboundMessage, pageId: string): EndpointMessageRecord {
  const conversationId = `fbm:${pageId}:${message.senderId}`;
  return {
    adapterType: endpointType, endpointType, instanceId: pageId, time: message.time,
    rawMessage: message.text, messageId: message.id, conversationId, chatId: conversationId,
    userId: message.senderId, senderId: message.senderId, senderStableId: message.senderId,
    senderIdentityTrusted: true, identityNamespace: `page:${pageId}`,
    messageType: message.kind, repliedMessageId: message.replyTo, botUserId: pageId, isSelf: false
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

export function createFacebookMessengerAdapter(deps: AdapterDependencies = {}): MessageAdapter {
  return { type: endpointType, async start(startup) {
    const dataDir = deps.dataDir ?? config.dataDir;
    const projected = config as unknown as Record<string, unknown>;
    const webhookPath = deps.webhookPath ?? (String(projected.facebookMessengerWebhookPath ?? "").trim() || defaultWebhookPath);
    const port = deps.port ?? Number(projected.facebookMessengerWebhookPort ?? 0);
    if (!/^\/(?:[A-Za-z0-9._~-]+\/)*[A-Za-z0-9._~-]*$/.test(webhookPath) || !Number.isInteger(port) || port < 0 || port > 65535) {
      throw new Error("Facebook Messenger 回调端口或路径无效。");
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

    function enqueue(messages: InboundMessage[], pageId: string): boolean {
      const batch = new Map<string, InboundMessage>();
      for (const message of messages) {
        const key = `${pageId}:${message.id}`;
        if (!seen.has(key)) batch.set(key, message);
      }
      if (pending.size + batch.size > maxPendingMessages) return false;
      for (const [key, message] of batch) {
        seen.add(key);
        if (seen.size > maxSeenMessages) seen.delete(seen.values().next().value!);
        const record = messageRecord(message, pageId);
        const work = Promise.resolve().then(() => forward("endpoint_message", record, {
          facebookMessengerPageId: pageId, facebookMessengerSenderId: message.senderId,
          facebookMessengerConversationId: record.conversationId, facebookMessengerMessageId: message.id
        })).catch(() => log("inbound_forward_failed", "已经接纳的 Facebook Messenger 消息投递未确认。"));
        pending.add(work);
        void work.finally(() => pending.delete(work));
      }
      return true;
    }

    async function handle(request: http.IncomingMessage, response: http.ServerResponse): Promise<void> {
      const url = new URL(request.url ?? "/", "http://127.0.0.1");
      if (url.pathname !== webhookPath) { respond(response, 404, "not found"); return; }
      if (request.method !== "GET" && request.method !== "POST") { respond(response, 405, "method not allowed"); return; }
      if (!active) { respond(response, 503, "endpoint stopped"); return; }
      const credential = await credentials.resolve();
      if (!active || !credential) { respond(response, 503, "page credentials unavailable"); return; }
      if (request.method === "GET") {
        const token = url.searchParams.get("hub.verify_token") ?? "";
        const challenge = url.searchParams.get("hub.challenge") ?? "";
        if (url.searchParams.get("hub.mode") !== "subscribe" || !/^\d{1,32}$/.test(challenge)
          || !secretEquals(token, credential.verifyToken)) { respond(response, 403, "challenge rejected"); return; }
        status({ webhookVerified: true, message: "回调校验已完成，等待 Facebook 主页的签名事件。" });
        respond(response, 200, challenge);
        return;
      }
      const body = await bodyBytes(request);
      if (!body) { respond(response, 413, "payload too large"); return; }
      const signature = request.headers["x-hub-signature-256"];
      if (typeof signature !== "string" || !verifySignature(body, signature, credential.appSecret)) {
        respond(response, 401, "invalid signature"); return;
      }
      const current = await credentials.resolve();
      if (!active || !current || current.endpointAccountId !== credential.endpointAccountId
        || !secretEquals(current.appSecret, credential.appSecret)) { respond(response, 503, "page credentials changed"); return; }
      let payload: unknown;
      try { payload = JSON.parse(body.toString("utf8")); }
      catch { respond(response, 400, "invalid json"); return; }
      const messages = parsePageMessages(payload, credential.pageId);
      if (!enqueue(messages, credential.pageId)) { respond(response, 503, "message queue busy"); return; }
      respond(response, 200, "EVENT_RECEIVED");
      if (messages.length) status({ status: "ready", connected: true, authenticated: true, webhookVerified: true,
        lastMessageAt: new Date().toISOString(), message: "已接收 Facebook 主页的签名消息。" });
    }

    const server = http.createServer({ requestTimeout: 15_000, headersTimeout: 8_000 }, (request, response) => {
      void handle(request, response).catch(() => {
        log("callback_failed", "Facebook Messenger 回调未能完成。");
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
            callbackPort: 0, message: "Facebook Messenger 回调已停止。" });
          const errors = outcomes.filter((item): item is PromiseRejectedResult => item.status === "rejected");
          if (errors.length) throw new AggregateError(errors.map(item => item.reason), "Facebook Messenger 回调未能完全退出。");
        }
      })();
    }
    startup?.onFailure(stop);
    server.listen(port, listenHost);
    try {
      await once(server, "listening");
      const address = server.address();
      if (!address || typeof address === "string") throw new Error("Facebook Messenger 回调未获得端口。");
      const runtime = deps.listeners === null ? undefined : (deps.listeners ?? getGatewayListenerRuntime)();
      listener = runtime?.registerExternalListener("endpoint.facebook-messenger", {
        listenerId: runtime.operationId("facebook-messenger.callback"),
        address: { protocol: "http", hostname: listenHost, port: address.port },
        protocol: "facebook-messenger-v1", invocation: "discovery-only",
        authentication: { kind: "native", description: "Meta challenge verify token and X-Hub-Signature-256." }
      });
      server.on("error", () => status({ status: "error", connected: false, authenticated: false, listenerReady: false,
        message: "Facebook Messenger 回调监听失败。" }));
      status({ status: "running", connected: true, authenticated: false, listenerReady: true, webhookVerified: false,
        listenerLeaseId: listener?.binding.leaseId ?? "", callbackPort: address.port, callbackPath: webhookPath,
        message: "等待配置 Facebook 主页授权和平台回调。" });
      return stop;
    } catch (error) {
      await stop();
      status({ status: "error", connected: false, authenticated: false, listenerReady: false,
        message: "Facebook Messenger 回调未能启动。" });
      throw error;
    }
  } };
}
