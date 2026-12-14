import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { config } from "@rabiroute/host-api/config";
import { forwardMessageWithCompletion } from "@rabiroute/host-api/forwarding";
import { appendAdapterLogToDir } from "@rabiroute/host-api/history";
import type { MessageAdapter } from "@rabiroute/host-api/adapters/messageAdapter";
import { getGatewayListenerRuntime } from "@rabiroute/host-api/runtime/gatewayListenerRuntime";
import { canReceiveDouyinDm, DOUYIN_CALLBACK_PATH, douyinConversation, parseDouyinCallback, readDouyinSettings } from "./douyin.js";

const HOST = "127.0.0.1";
const MAX_BODY = 256 * 1024;
const MAX_PENDING = 128;
const MAX_SEEN = 2048;
const DEDUPE_MS = 10 * 60 * 1000;

type Dependencies = {
  settings?: () => ReturnType<typeof readDouyinSettings>;
  dataDir?: string;
  forward?: typeof forwardMessageWithCompletion;
  listenerRuntime?: () => ReturnType<typeof getGatewayListenerRuntime> | undefined;
};

async function readBody(request: http.IncomingMessage): Promise<Buffer | undefined> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const raw of request.iterator({ destroyOnReturn: false })) {
    const chunk = Buffer.isBuffer(raw) ? raw : Buffer.from(raw);
    size += chunk.length;
    if (size > MAX_BODY) return undefined;
    chunks.push(chunk);
  }
  return Buffer.concat(chunks, size);
}

export function createDouyinAdapter(dependencies: Dependencies = {}): MessageAdapter {
  return {
    type: "douyin",
    async start(startup) {
      const settings = dependencies.settings?.() ?? readDouyinSettings(config as unknown as Record<string, unknown>);
      const dataDir = dependencies.dataDir ?? config.dataDir;
      const statusFile = path.join(dataDir, "gateway-status.json");
      const logFailure = (event: string, message: string) => {
        try { appendAdapterLogToDir("douyin", { event, level: "error", message }, dataDir); }
        catch { console.error("Could not write Douyin endpoint diagnostics."); }
      };
      const patchStatus = (patch: Record<string, unknown>) => {
        try {
          let current: { messageAdapters?: Record<string, unknown>; httpCallbacks?: Record<string, unknown> } = {};
          try { current = JSON.parse(fs.readFileSync(statusFile, "utf8")); }
          catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
          const updatedAt = new Date().toISOString();
          const next = { type: "douyin", ...patch, updatedAt };
          const httpCallbacks = { ...current.httpCallbacks };
          if (typeof patch.callbackPort === "number" && patch.callbackPort > 0) {
            httpCallbacks.douyin = { port: patch.callbackPort, path: DOUYIN_CALLBACK_PATH,
              url: "http://" + HOST + ":" + String(patch.callbackPort) + DOUYIN_CALLBACK_PATH };
          } else delete httpCallbacks.douyin;
          fs.mkdirSync(dataDir, { recursive: true });
          fs.writeFileSync(statusFile, JSON.stringify({
            ...current, pid: process.pid, gatewayGenerationId: process.env.RABIROUTE_GATEWAY_GENERATION_ID?.trim() ?? "",
            updatedAt, douyin: next, httpCallbacks, messageAdapters: { ...current.messageAdapters, douyin: next }
          }), "utf8");
        } catch { logFailure("status_write_failed", "Could not update Douyin endpoint status."); }
      };
      if (!canReceiveDouyinDm(settings)) {
        const message = "Configure the Douyin Client Key, enterprise Open ID, Client Secret reference and callback port.";
        patchStatus({ status: "error", connected: false, authenticated: false, lastError: message, message });
        return () => {};
      }

      let active = true;
      let callbackPort = 0;
      let messageCount = 0;
      let authenticated = false;
      let lastMessageAt: string | undefined;
      let listener: ReturnType<ReturnType<typeof getGatewayListenerRuntime>["registerExternalListener"]> | undefined;
      const pending = new Map<string, Promise<void>>();
      const seen = new Map<string, number>();
      const forward = dependencies.forward ?? forwardMessageWithCompletion;
      const respond = (response: http.ServerResponse, status: number, body = "") => {
        if (response.destroyed || response.writableEnded) return;
        response.writeHead(status, { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" }).end(body);
      };
      const updateActiveStatus = () => patchStatus({
        status: authenticated ? "ready" : "running", connected: true, authenticated, listenerReady: true,
        callbackPort, callbackPath: DOUYIN_CALLBACK_PATH, messageCount, lastMessageAt,
        listenerLeaseId: listener?.binding.leaseId ?? "",
        gatewayGenerationId: process.env.RABIROUTE_GATEWAY_GENERATION_ID?.trim() ?? "",
        message: authenticated ? "Received a signed Douyin private message." : "Waiting for a signed Douyin private message."
      });
      const handle = async (request: http.IncomingMessage, response: http.ServerResponse) => {
        if (request.url !== DOUYIN_CALLBACK_PATH) { respond(response, 404); return; }
        if (request.method !== "POST") { respond(response, 405); return; }
        const rawBody = await readBody(request);
        if (!rawBody) { response.setHeader("connection", "close"); respond(response, 413); return; }
        if (!active) { respond(response, 503); return; }
        const signature = request.headers["x-douyin-signature"];
        const msgId = request.headers["msg-id"];
        const event = parseDouyinCallback(rawBody, typeof signature === "string" ? signature : "",
          typeof msgId === "string" ? msgId : "", settings);
        if (event.kind === "reject") { respond(response, event.status); return; }
        if (event.kind === "challenge") { respond(response, 200, JSON.stringify({ challenge: event.value })); return; }
        if (event.kind === "ignore") { respond(response, 200); return; }

        const now = Date.now();
        const expiration = seen.get(event.id);
        if (pending.has(event.id) || (expiration !== undefined && expiration > now)) { respond(response, 200); return; }
        if (pending.size >= MAX_PENDING) { respond(response, 503); return; }
        if (expiration !== undefined) seen.delete(event.id);
        const conversationId = douyinConversation(settings.openId, event.sender);
        const task = Promise.resolve().then(() => forward("endpoint_message", {
          time: Math.floor(now / 1000),
          rawMessage: event.text,
          messageId: "douyin:" + settings.openId + ":" + event.id,
          adapterType: "douyin", endpointType: "douyin", instanceId: settings.openId,
          conversationId, chatId: conversationId, senderId: event.sender, senderStableId: event.sender,
          userId: event.sender, botUserId: settings.openId,
          identityNamespace: "douyin:" + settings.clientKey + ":" + settings.openId,
          senderIdentityTrusted: true, messageType: "text", isSelf: false
        }, { conversationId, douyinConversationId: conversationId }));
        pending.set(event.id, task);
        seen.set(event.id, now + DEDUPE_MS);
        if (seen.size > MAX_SEEN) {
          const oldest = seen.keys().next().value;
          if (oldest !== undefined) seen.delete(oldest);
        }
        void task.then(() => pending.delete(event.id), () => {
          pending.delete(event.id);
          logFailure("inbound_handoff_failed", "An admitted Douyin private message did not complete the host handoff.");
        });
        respond(response, 200);
        authenticated = true;
        messageCount += 1;
        lastMessageAt = new Date(now).toISOString();
        updateActiveStatus();
      };
      const server = http.createServer({ requestTimeout: 4000, headersTimeout: 4000 }, (request, response) => {
        void handle(request, response).catch(() => respond(response, 400));
      });
      let retiring: Promise<void> | undefined;
      const dispose = () => retiring ??= (async () => {
        active = false;
        let withdrawalError: unknown;
        try { listener?.stopAccepting(); } catch (error) { withdrawalError = error; }
        const closing = new Promise<void>((resolve, reject) => {
          if (!server.listening) { resolve(); return; }
          server.close(error => error ? reject(error) : resolve());
          server.closeAllConnections();
        });
        const results = await Promise.allSettled([closing, Promise.resolve().then(() => listener?.dispose()), ...pending.values()]);
        patchStatus({ status: "disabled", connected: false, authenticated: false, listenerReady: false });
        const failures = results.flatMap(result => result.status === "rejected" ? [result.reason] : []);
        if (withdrawalError) failures.push(withdrawalError);
        if (failures.length) throw new AggregateError(failures, "Douyin endpoint retirement failed.");
      })();
      startup?.onFailure(dispose);

      try {
        await new Promise<void>((resolve, reject) => {
          server.once("error", reject);
          server.listen(settings.webhookPort, HOST, () => {
            server.off("error", reject);
            resolve();
          });
        });
        server.on("error", () => logFailure("listener_error", "Douyin callback listener reported an error."));
        const address = server.address();
        if (!address || typeof address === "string") throw new Error("Douyin callback has no TCP listener.");
        callbackPort = address.port;
        const runtime = dependencies.listenerRuntime ? dependencies.listenerRuntime() : getGatewayListenerRuntime();
        listener = runtime?.registerExternalListener("endpoint.douyin", {
          listenerId: runtime.operationId("douyin.callback"), address: { protocol: "http", hostname: HOST, port: callbackPort },
          protocol: "douyin-callback-v1", invocation: "discovery-only",
          authentication: { kind: "native", description: "Douyin X-Douyin-Signature over the original callback body." }
        });
        updateActiveStatus();
        return dispose;
      } catch (error) {
        try { await dispose(); }
        catch (cleanupError) { throw new AggregateError([error, cleanupError], "Douyin callback startup cleanup failed."); }
        const message = "Douyin callback listener could not start.";
        patchStatus({ status: "error", connected: false, authenticated: false, lastError: message });
        throw error;
      }
    }
  };
}
