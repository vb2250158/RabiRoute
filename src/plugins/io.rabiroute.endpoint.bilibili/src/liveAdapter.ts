import fs from "node:fs";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { config } from "@rabiroute/host-api/config";
import type { MessageAdapter } from "@rabiroute/host-api/adapters/messageAdapter";
import { forwardMessageWithCompletion } from "@rabiroute/host-api/forwarding";
import { appendAdapterLogToDir } from "@rabiroute/host-api/history";
import {
  createBilibiliLiveClient, decodeLivePackets, encodeLivePacket, op, parseLiveEvent, parseLiveJson, readBilibiliLiveSettings,
  type BilibiliLiveClient, type BilibiliLiveSession, type BilibiliLiveSettings
} from "./protocol.js";

const PROJECT_HEARTBEAT_MS = 20000;
const SOCKET_HEARTBEAT_MS = 20000;
const RETRY_MS = 3000;
const MAX_WAITING = 128;
const MAX_SEEN = 4096;

type Dependencies = {
  writeStatus?: (status: Record<string, unknown>) => void;
  checkRoom?: (roomId: string, signal: AbortSignal) => Promise<void>;
  settings?: () => BilibiliLiveSettings | undefined;
  client?: BilibiliLiveClient;
  socket?: (url: string) => WebSocket;
  dataDir?: string;
  forward?: typeof forwardMessageWithCompletion;
  timings?: { projectHeartbeatMs?: number; socketHeartbeatMs?: number; retryMs?: number };
};

type SocketOutcome = "retry" | "ended" | "stopped";

function useLiveSocket(options: {
  url: string;
  session: BilibiliLiveSession;
  createSocket: (url: string) => WebSocket;
  signal: AbortSignal;
  heartbeatMs: number;
  authenticated(): void;
  onEvent(event: Record<string, unknown>): void;
}): Promise<SocketOutcome> {
  return new Promise(resolve => {
    let socket: WebSocket;
    try { socket = options.createSocket(options.url); }
    catch { resolve("retry"); return; }
    socket.binaryType = "arraybuffer";
    let finished = false;
    let authorized = false;
    let heartbeat: ReturnType<typeof setInterval> | undefined;
    let lastReply = 0;
    const connectDeadline = setTimeout(() => finish("retry"), 5000);
    function finish(outcome: SocketOutcome) {
      if (finished) return;
      finished = true;
      clearTimeout(connectDeadline);
      clearInterval(heartbeat);
      options.signal.removeEventListener("abort", abort);
      socket.removeEventListener("open", open);
      socket.removeEventListener("message", message);
      socket.removeEventListener("close", closed);
      socket.removeEventListener("error", closed);
      try { socket.close(); } catch { /* already closing */ }
      resolve(outcome);
    }
    function abort() { finish("stopped"); }
    function closed() { finish("retry"); }
    function send(operation: number, data = "") {
      socket.send(new Uint8Array(encodeLivePacket(operation, data)));
    }
    function open() {
      try { send(op.auth, options.session.authBody); }
      catch { finish("retry"); }
    }
    function tick() {
      try {
        if (Date.now() - lastReply > 2 * options.heartbeatMs + 1000) finish("retry");
        else send(op.heartbeat);
      } catch { finish("retry"); }
    }
    function message(event: MessageEvent) {
      if (!(event.data instanceof ArrayBuffer)) { finish("retry"); return; }
      try {
        for (const packet of decodeLivePackets(event.data)) {
          if (finished) break;
          if (packet.operation === op.authReply && !authorized) {
            if (parseLiveJson(packet.body).code !== 0) { finish("retry"); break; }
            clearTimeout(connectDeadline);
            authorized = true;
            lastReply = Date.now();
            tick();
            if (finished) break;
            // event-driven-allow: transport heartbeat keepalive; sends the protocol heartbeat packet only.
            heartbeat = setInterval(tick, options.heartbeatMs);
            options.authenticated();
          } else if (authorized && packet.operation === op.heartbeatReply) {
            lastReply = Date.now();
          } else if (authorized && packet.operation === op.event) {
            const payload = parseLiveJson(packet.body);
            if (payload.cmd === "LIVE_OPEN_PLATFORM_GAME_END" || payload.cmd === "LIVE_OPEN_PLATFORM_INTERACTION_END" ||
                payload.cmd === "OPEN_LIVEROOM_INTERACTION_END") finish("ended");
            else options.onEvent(payload);
          }
        }
      } catch { finish("retry"); }
    }

    options.signal.addEventListener("abort", abort, { once: true });
    socket.addEventListener("open", open);
    socket.addEventListener("message", message);
    socket.addEventListener("close", closed);
    socket.addEventListener("error", closed);
    if (options.signal.aborted) abort();
  });
}

function statusWriter(dataDir: string, logFailure: (event: string, message: string) => void) {
  const filename = path.join(dataDir, "gateway-status.json");
  return (patch: Record<string, unknown>) => {
    try {
      let current: { messageAdapters?: Record<string, unknown> } = {};
      try { current = JSON.parse(fs.readFileSync(filename, "utf8")); }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
      const updatedAt = new Date().toISOString();
      const endpoint = { type: "bilibili", ...patch, updatedAt };
      fs.mkdirSync(dataDir, { recursive: true });
      fs.writeFileSync(filename, JSON.stringify({ ...current, updatedAt, pid: process.pid,
        gatewayGenerationId: process.env.RABIROUTE_GATEWAY_GENERATION_ID?.trim() ?? "",
        bilibili: endpoint, messageAdapters: { ...current.messageAdapters, bilibili: endpoint }
      }), "utf8");
    } catch { logFailure("status_write_failed", "Could not update Bilibili Live status."); }
  };
}

export function createBilibiliLiveAdapter(dependencies: Dependencies = {}): MessageAdapter {
  return {
    type: "bilibili",
    start(startup) {
      const dataDir = dependencies.dataDir ?? config.dataDir;
      const settings = dependencies.settings ? dependencies.settings()
        : readBilibiliLiveSettings(config as unknown as Record<string, unknown>);
      const logFailure = (event: string, message: string) => {
        try { appendAdapterLogToDir("bilibili", { event, level: "error", message }, dataDir); }
        catch { console.error("Could not write Bilibili Live diagnostics."); }
      };
      const writeStatus = dependencies.writeStatus ?? statusWriter(dataDir, logFailure);
      if (!settings) {
        writeStatus({ status: "error", connected: false, authenticated: false,
          message: "请填写 B 站直播项目 ID，并配置对应的本机凭据与主播身份码。" });
        return () => {};
      }
      const client = dependencies.client ?? createBilibiliLiveClient(settings);
      const forward = dependencies.forward ?? forwardMessageWithCompletion;
      const createSocket = dependencies.socket ?? (url => new WebSocket(url));
      const owner = new AbortController();
      const pending = new Set<Promise<void>>();
      const seen = new Set<string>();
      let roomId = "";
      let count = 0;
      let droppedCount = 0;
      let lastMessageAt: string | undefined;
      let lastWrite = 0;
      const report = (status: "starting" | "ready" | "error" | "disabled", message: string) => {
        lastWrite = Date.now();
        writeStatus({ status, connected: status === "ready", authenticated: status === "ready", roomId,
          message, messageCount: count, droppedCount, lastMessageAt });
      };
      const deliver = (payload: Record<string, unknown>, session: BilibiliLiveSession) => {
        if (owner.signal.aborted) return;
        const event = parseLiveEvent(payload, session.roomId);
        if (!event) return;
        const messageId = "bilibili-live:" + session.roomId + ":" + event.messageId;
        if (seen.has(messageId)) return;
        if (pending.size >= MAX_WAITING) {
          droppedCount += 1;
          if (Date.now() - lastWrite >= 1000) report("ready", "弹幕接收正常，部分消息超过并发处理预算。");
          return;
        }
        seen.add(messageId);
        if (seen.size > MAX_SEEN) {
          const oldest = seen.values().next().value;
          if (oldest !== undefined) seen.delete(oldest);
        }
        const conversationId = "bilibili-live:" + session.roomId;
        const senderId = event.senderId;
        const task = Promise.resolve().then(() => forward("endpoint_message", {
          adapterType: "bilibili", endpointType: "bilibili", instanceId: session.roomId, time: event.time,
          rawMessage: event.message, messageId, conversationId, chatId: conversationId, groupId: session.roomId,
          ...(senderId ? { senderId, senderStableId: senderId, userId: senderId,
            senderName: event.name || senderId, senderIdentityTrusted: true } : {}),
          identityNamespace: "bilibili-live:" + settings.appId, botUserId: session.anchorId || undefined,
          messageType: event.type, isSelf: event.type !== "live_start" && event.type !== "live_end" &&
            Boolean(senderId && senderId === session.anchorId)
        }, { bilibiliRoomId: session.roomId, bilibiliEventType: event.type, bilibiliCount: event.count }));
        pending.add(task);
        void task.then(() => pending.delete(task), () => {
          pending.delete(task);
          logFailure("forward_failed", "A Bilibili Live message did not complete host handoff.");
        });
        count += 1;
        lastMessageAt = new Date().toISOString();
        if (Date.now() - lastWrite >= 1000 || count === 1) report("ready", "已认证并接收直播间消息。");
      };

      const run = async () => {
        let session: BilibiliLiveSession | undefined;
        let pulse: Promise<void> | undefined;
        let problem = "";
        try {
          report("starting", "正在开启已授权的 B 站直播项目。");
          // Keep the start call owned through retirement. An acknowledged start needs one end call.
          session = await client.start();
          roomId = session.roomId;
          if (owner.signal.aborted) return;
          await dependencies.checkRoom?.(roomId, owner.signal);
          if (owner.signal.aborted) return;
          const currentSession = session;
          pulse = (async () => {
            try {
              while (!owner.signal.aborted) {
                await delay(dependencies.timings?.projectHeartbeatMs ?? PROJECT_HEARTBEAT_MS, undefined, { signal: owner.signal });
                await client.heartbeat(currentSession);
              }
            } catch (error) {
              if (owner.signal.aborted) return;
              problem = error instanceof Error ? error.message : "Bilibili project heartbeat failed.";
              owner.abort();
            }
          })();

          let consecutiveFailures = 0;
          let nextCluster = 0;
          while (!owner.signal.aborted && consecutiveFailures < Math.max(3, session.urls.length * 2)) {
            const url = session.urls[nextCluster]!;
            nextCluster = (nextCluster + 1) % session.urls.length;
            const outcome = await useLiveSocket({
              url, session, createSocket, signal: owner.signal,
              heartbeatMs: dependencies.timings?.socketHeartbeatMs ?? SOCKET_HEARTBEAT_MS,
              authenticated() {
                consecutiveFailures = 0;
                report("ready", "直播间已认证，等待弹幕及互动事件。");
              },
              onEvent: event => deliver(event, currentSession)
            });
            if (outcome === "ended") { problem = "B 站已结束本场消息推送。"; break; }
            if (outcome === "stopped") break;
            consecutiveFailures += 1;
            report("starting", "直播连接断开，正在重连原项目。");
            await delay(dependencies.timings?.retryMs ?? RETRY_MS, undefined, { signal: owner.signal }).catch(() => {});
          }
          if (!owner.signal.aborted && !problem) problem = "无法连接 B 站直播消息。";
        } catch (error) {
          if (!owner.signal.aborted) problem = error instanceof Error ? error.message : "Bilibili Live connection failed.";
        } finally {
          owner.abort();
          await pulse;
          if (session) {
            try { await client.end(session); }
            catch {
              problem = "B 站尚未确认场次关闭，请先检查原项目的状态。";
              logFailure("project_end_unconfirmed", problem);
            }
          }
          await Promise.allSettled([...pending]);
          report(problem ? "error" : "disabled", problem || "直播消息端已关闭。");
        }
      };
      let completion = Promise.resolve();
      const dispose = () => { owner.abort(); return completion; };
      startup?.onFailure(dispose);
      completion = run();
      return dispose;
    }
  };
}
