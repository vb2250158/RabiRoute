import fs from "node:fs";
import http from "node:http";
import { once } from "node:events";
import { join } from "node:path";
import { config } from "@rabiroute/host-api/config";
import type { MessageAdapter } from "@rabiroute/host-api/adapters/messageAdapter";
import { forwardMessageWithCompletion } from "@rabiroute/host-api/forwarding";
import { getGatewayListenerRuntime } from "@rabiroute/host-api/runtime/gatewayListenerRuntime";
import {
  configuredAppId, conversationKey, decryptMessage, defaultCallbackPath, endpointType, readCredentials,
  readJsonObject, readMessage, verifySignature, type Credentials
} from "./protocol.js";

const host = "127.0.0.1";
const maxBytes = 128 * 1024;
const replayWindowSeconds = 10 * 60;
const maxRecent = 8192;
const maxPending = 128;

function readSettings() {
  const source = config as unknown as Record<string, unknown>;
  const path = typeof source.xiaohongshuMiniappWebhookPath === "string" ? source.xiaohongshuMiniappWebhookPath.trim() : "";
  return {
    credentials: readCredentials(configuredAppId(source)),
    port: Number(source.xiaohongshuMiniappWebhookPort ?? 0),
    pathname: path || defaultCallbackPath
  };
}

type Settings = { credentials?: Credentials; port: number; pathname: string };
type AdapterDependencies = {
  settings?: () => Settings;
  dataDir?: () => string;
  now?: () => number;
  forward?: typeof forwardMessageWithCompletion;
  listenerRuntime?: typeof getGatewayListenerRuntime;
};

function patchStatus(dataDir: string, status: Record<string, unknown>) {
  try {
    const file = join(dataDir, "gateway-status.json");
    const current = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) as {
      messageAdapters?: Record<string, Record<string, unknown>>;
      httpCallbacks?: Record<string, unknown>;
    } : {};
    const gatewayGenerationId = process.env.RABIROUTE_GATEWAY_GENERATION_ID ?? "";
    const next = { ...current.messageAdapters?.[endpointType], ...status, type: endpointType, gatewayGenerationId,
      updatedAt: new Date().toISOString() };
    const callbacks = { ...current.httpCallbacks };
    if (typeof status.callbackUrl === "string") {
      if (status.callbackUrl) {
        callbacks[endpointType] = { port: status.callbackPort, path: status.callbackPath, url: status.callbackUrl };
      } else {
        delete callbacks[endpointType];
      }
    }
    fs.mkdirSync(dataDir, { recursive: true });
    const staged = file + ".xiaohongshu-miniapp.tmp";
    fs.writeFileSync(staged, JSON.stringify({
      ...current, pid: process.pid, gatewayGenerationId,
      updatedAt: next.updatedAt, messageAdapters: { ...current.messageAdapters, [endpointType]: next },
      [endpointType]: next, httpCallbacks: callbacks
    }), "utf8");
    fs.renameSync(staged, file);
  } catch {
    console.error("Failed to update Xiaohongshu Mini Program Support status");
  }
}

function respond(response: http.ServerResponse, status: number, body: string, close = false) {
  if (response.destroyed || response.writableEnded) return;
  response.writeHead(status, {
    "Cache-Control": "no-store", "Content-Type": "text/plain; charset=utf-8",
    ...(close ? { Connection: "close" } : {})
  });
  response.end(body);
}

async function readBody(request: http.IncomingMessage): Promise<string | undefined> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    const bytes = Buffer.from(chunk);
    size += bytes.length;
    if (size > maxBytes) return undefined;
    chunks.push(bytes);
  }
  return new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks));
}

export function createXiaohongshuMiniappAdapter(dependencies: AdapterDependencies = {}): MessageAdapter {
  return {
    type: endpointType,
    async start(startup) {
      const { credentials, port, pathname } = (dependencies.settings ?? readSettings)();
      const dataDir = (dependencies.dataDir ?? (() => config.dataDir))();
      const update = (status: Record<string, unknown>) => patchStatus(dataDir, status);
      const offline = { connected: false, authenticated: false, listenerReady: false, callbackUrl: "" };
      if (!credentials || !Number.isInteger(port) || port < 0 || port > 65535 || !/^\/[A-Za-z0-9/_-]+$/.test(pathname)) {
        update({ ...offline, status: "error", lastError: "小红书小程序客服缺少有效的 AppID、回调凭据或监听配置。" });
        return () => {};
      }
      const now = dependencies.now ?? Date.now;
      const forward = dependencies.forward ?? forwardMessageWithCompletion;
      const recent = new Map<string, number>();
      const pending = new Map<string, Promise<void>>();
      let running = true;
      let verified = false;
      let messageCount = 0;
      let closing: Promise<void> | undefined;
      let lease: ReturnType<ReturnType<typeof getGatewayListenerRuntime>["registerExternalListener"]> | undefined;

      const accept = (request: http.IncomingMessage, response: http.ServerResponse) => {
        void handle(request, response).catch(() => respond(response, 400, "bad request", true));
      };
      const server = http.createServer({ requestTimeout: 10_000, headersTimeout: 5_000 }, accept);
      async function handle(request: http.IncomingMessage, response: http.ServerResponse) {
        if (!running) return respond(response, 503, "stopping");
        const url = new URL(request.url ?? "", "http://localhost");
        if (url.pathname !== pathname) return respond(response, 404, "not found");
        if (request.method !== "GET" && request.method !== "POST") return respond(response, 405, "method not allowed");
        const currentTime = Math.floor(now() / 1000);
        const validNonce = (ts: string, nonce: string) => /^\d{1,12}$/.test(ts)
          && Math.abs(currentTime - Number(ts)) <= replayWindowSeconds && nonce.length > 0 && nonce.length <= 128;
        if (request.method === "GET") {
          const ts = url.searchParams.get("timestamp") ?? "";
          const nonce = url.searchParams.get("nonce") ?? "";
          if (!validNonce(ts, nonce) || !verifySignature(url.searchParams.get("signature"), credentials!.token, ts, nonce)) {
            return respond(response, 401, "invalid signature", true);
          }
          const echo = url.searchParams.get("echostr") ?? "";
          if (!/^[A-Za-z0-9_-]{1,256}$/.test(echo)) return respond(response, 400, "invalid challenge");
          markVerified();
          return respond(response, 200, echo);
        }
        const body = await readBody(request);
        if (body === undefined) return respond(response, 413, "payload too large", true);
        if (!running) return respond(response, 503, "stopping");
        const { Nonce, Timestamp, Encrypt, MsgSignature } = readJsonObject(body);
        const ts = typeof Timestamp === "number" && Number.isSafeInteger(Timestamp) ? String(Timestamp) : "";
        if (typeof Nonce !== "string" || !validNonce(ts, Nonce) || typeof Encrypt !== "string"
            || typeof MsgSignature !== "string" || !verifySignature(MsgSignature, credentials!.token, ts, Nonce, Encrypt)) {
          return respond(response, 401, "invalid message signature", true);
        }
        const appId = credentials!.appId;
        const message = readMessage(decryptMessage(Encrypt, credentials!), appId);
        markVerified();
        if (!message) return respond(response, 200, "success");
        for (const [id, expires] of recent) {
          if (expires > currentTime) break;
          recent.delete(id);
        }
        const id = message.messageId;
        if (recent.has(id) || pending.has(id)) return respond(response, 200, "success");
        if (pending.size >= maxPending || recent.size >= maxRecent) return respond(response, 503, "busy");

        const conversationId = conversationKey(appId, message.senderId);
        const task = Promise.resolve().then(async () => {
          await forward("endpoint_message", {
            time: message.time, rawMessage: message.text, messageId: id, adapterType: endpointType,
            endpointType, instanceId: appId, conversationId, chatId: conversationId, userId: message.senderId,
            senderId: message.senderId, senderStableId: message.senderId, senderIdentityTrusted: true,
            botUserId: appId, identityNamespace: appId, messageType: message.type,
            isSelf: false,
            ...(message.reference ? { segments: [{ type: message.type, data: message.reference }] } : {})
          }, { xiaohongshuMiniappConversationId: conversationId, xiaohongshuMiniappSenderId: message.senderId,
            xiaohongshuMiniappMessageId: id, xiaohongshuMiniappAppId: appId });
          recent.set(id, Math.floor(now() / 1000) + replayWindowSeconds * 2);
          messageCount += 1;
          update({ messageCount, lastMessageAt: new Date(now()).toISOString(), lastError: "" });
        }).catch(() => {
          update({ lastError: "小红书小程序客服消息转交角色失败；请检查路由和原消息记录。" });
        }).finally(() => pending.delete(id));
        pending.set(id, task);
        // Acknowledge reception within the platform's five-second callback window.
        return respond(response, 200, "success");
      }

      function markVerified() {
        if (verified) return;
        verified = true;
        update({ status: "ready", connected: true, authenticated: true, message: "小红书小程序客服回调已验证。" });
      }

      function close() {
        return closing ??= (async () => {
          running = false;
          const closeServer = new Promise<void>((resolve, reject) => {
            if (!server.listening) return resolve();
            server.close(error => error ? reject(error) : resolve());
            server.closeAllConnections();
          });
          const outcomes = await Promise.allSettled([
            closeServer, Promise.resolve().then(() => lease?.dispose()), ...pending.values()
          ]);
          update({ ...offline, status: "disabled" });
          const failures = outcomes.flatMap(result => result.status === "rejected" ? [result.reason] : []);
          if (failures.length) throw new AggregateError(failures, "Xiaohongshu Mini Program Support callback did not retire.");
        })();
      }
      startup?.onFailure(close);
      const listening = once(server, "listening");
      server.listen(port, host);
      try {
        await listening;
        const address = server.address();
        if (!address || typeof address === "string") throw new Error("Xiaohongshu callback has no TCP port.");
        const runtime = (dependencies.listenerRuntime ?? getGatewayListenerRuntime)();
        lease = runtime.registerExternalListener(`endpoint.${endpointType}`, {
          listenerId: runtime.operationId("xiaohongshu-miniapp.callback"),
          address: { protocol: "http", hostname: host, port: address.port },
          protocol: "xiaohongshu-miniapp-v1", invocation: "discovery-only",
          authentication: { kind: "native", description: "Xiaohongshu Mini Program signed and encrypted callbacks." }
        });
        server.on("error", () => update({ ...offline, status: "error", lastError: "小红书小程序客服回调监听发生错误。" }));
        update({ status: "running", connected: false, authenticated: false, listenerReady: true,
          callbackPort: address.port, callbackPath: pathname, callbackUrl: `http://${host}:${address.port}${pathname}`,
          listenerLeaseId: lease.binding.leaseId, lastError: "", message: "等待小红书小程序开放平台验证回调。" });
      } catch (error) {
        await close();
        update({ ...offline, status: "error", lastError: "小红书小程序客服回调监听未启动。" });
        throw error;
      }
      return close;
    }
  };
}
