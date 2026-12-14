import fs from "node:fs";
import path from "node:path";
import { config } from "@rabiroute/host-api/config";
import type { MessageAdapter } from "@rabiroute/host-api/adapters/messageAdapter";
import { forwardMessageWithCompletion } from "@rabiroute/host-api/forwarding";
import type { EndpointMessageRecord } from "@rabiroute/host-api/history";
import { atomicWriteFileSync } from "@rabiroute/host-api/shared/filePersistence";
import { createCredentialStore, verifyIdentity } from "./credentials.js";
import { RoomIdentityError } from "./roomIdentity.js";
import { pollInbox, type InboxEvent } from "./feed.js";

const type = "bilibili";
const labels = { dm: "私信", like: "收到的赞", reply: "回复", at: "提到了我" };

export function recordFor(uid: string, event: InboxEvent): EndpointMessageRecord {
  const channel = ["bilibili-inbox", uid, event.kind, event.senderId].join(":");
  return {
    adapterType: type, endpointType: type, instanceId: uid, botUserId: uid,
    messageId: [uid, event.kind, event.id].join(":"), conversationId: channel, chatId: channel,
    userId: event.senderId, senderId: event.senderId, senderStableId: event.senderId,
    identityNamespace: "bilibili:" + uid, senderIdentityTrusted: true, isSelf: false,
    time: Math.floor(event.time / 1000), messageType: event.kind,
    rawMessage: "[" + labels[event.kind] + "] " + (event.senderName || event.senderId) + "：" + event.text
  };
}

type Dependencies = {
  dataDir?: string; credentials?: Pick<ReturnType<typeof createCredentialStore>, "resolve" | "summary">;
  checkOwner?: (uid: string, signal: AbortSignal) => Promise<void>;
  poll?: typeof pollInbox; verify?: typeof verifyIdentity; forward?: typeof forwardMessageWithCompletion;
  writeStatus?: (status: Record<string,unknown>) => void;
};

function readJson(file: string) {
  try { return JSON.parse(fs.readFileSync(file, "utf8")); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
}

export function publishStatus(dir: string, update: Record<string, unknown>) {
  const file = path.join(dir, "gateway-status.json");
  const status = readJson(file) ?? {};
  const gatewayGenerationId = process.env.RABIROUTE_GATEWAY_GENERATION_ID || "";
  if (status.gatewayGenerationId && status.gatewayGenerationId !== gatewayGenerationId && status.pid !== process.pid) return;
  const updatedAt = new Date().toISOString();
  const state = { type, gatewayGenerationId, updatedAt, ...update };
  atomicWriteFileSync(file, JSON.stringify({ ...status, pid: process.pid, updatedAt, gatewayGenerationId,
    messageAdapters: { ...status.messageAdapters, [type]: state }, [type]: state }));
}

export function createInboxReader(deps: Dependencies = {}) {
  const dir = deps.dataDir ?? config.dataDir;
  const store = deps.credentials ?? createCredentialStore(dir);
  const file = path.join(dir, ".bilibili-inbox", "checkpoint.json");
  const write = deps.writeStatus ?? (update => publishStatus(dir, update));
  return async (signal: AbortSignal) => {
    const account = await store.resolve();
    if (!account) {
      write({ status: "waiting", authenticated: false, connected: false, message: "请先授权 B 站消息。" });
      return;
    }
    const { endpointAccountId, uid, sessdata, verifiedAt } = account;
    const current = () => {
      signal.throwIfAborted();
      const latest = store.summary();
      if (latest?.endpointAccountId !== endpointAccountId || latest.verifiedAt !== verifiedAt) throw new Error("授权已变更");
    };
    await deps.checkOwner?.(uid, signal);
    current();
    const last = readJson(file);
    const same = last?.account === endpointAccountId && last.uid === uid;
    const since = same ? last.since : Date.parse(verifiedAt);
    if (!Number.isFinite(since)) throw new Error("无效的接收时间");
    const seen = new Set<string>(same ? last.seen : []);
    let uncertain = same ? last.uncertain ?? 0 : 0;
    const save = (cursor: number) => atomicWriteFileSync(file,
      JSON.stringify({ account: endpointAccountId, uid, since: cursor, seen: [...seen], uncertain }), { mode: 0o600 });
    const started = Date.now();
    const nickname = await (deps.verify ?? verifyIdentity)(account, signal);
    current();
    const { events, failures } = await (deps.poll ?? pollInbox)({ uid, sessdata, since, signal });
    for (const event of events.sort((a, b) => a.time - b.time)) {
      current();
      if (event.time < Math.floor(since / 1000) * 1000 || event.senderId === uid) continue;
      const record = recordFor(uid, event);
      const key = JSON.stringify([record.conversationId, record.messageId]);
      if (seen.has(key)) continue;
      if (seen.size >= 8192) throw new Error("消息索引已满，请检查同步状态。");
      seen.add(key);
      // Persist ownership before handing off. Never replay a delivery with an unknown outcome.
      save(since);
      try {
        await (deps.forward ?? forwardMessageWithCompletion)("endpoint_message", record, {
          bilibiliUid: uid, bilibiliEvent: event.kind, bilibiliReadOnly: 1
        });
      } catch { uncertain++; }
    }
    current();
    if (!failures.length) {
      while (seen.size > 4096) seen.delete(seen.values().next().value!);
    }
    const cursor = failures.length ? since : Math.max(since, started - 60_000);
    save(cursor);
    write({ status: failures.length ? "degraded" : "ready", connected: true, authenticated: true, nickname,
      message: (failures.length ? "部分消息未同步，将保留进度重试。" : "正在接收 B 站消息。")
        + (uncertain ? " 有 " + uncertain + " 条消息待核对投递结果。" : "") });
  };
}

export function createBilibiliInboxAdapter(deps: Dependencies = {}): MessageAdapter {
  return { type, async start(startup) {
    const dir = deps.dataDir ?? config.dataDir;
    const write = deps.writeStatus ?? (update => publishStatus(dir, update));
    const interval = Number((config as unknown as Record<string,unknown>).bilibiliInboxInterval);
    const delay = Math.max(30, Math.min(interval || 60, 3600)) * 1000;
    const read = createInboxReader(deps);
    const lifetime = new AbortController();
    let timer: NodeJS.Timeout | undefined;
    let running: Promise<void> | undefined;
    let failures = 0;
    function tick() {
      running = read(lifetime.signal).then(() => { failures = 0; }).catch(error => {
        if (lifetime.signal.aborted) return;
        failures = Math.min(4, failures + 1);
        write({ status: "error", authenticated: false, connected: false, message: error instanceof RoomIdentityError ? error.message : "B 站同步失败，检查授权与连接后自动重试。" });
      }).finally(() => {
        if (!lifetime.signal.aborted) timer = setTimeout(tick, delay * 2 ** failures);
      });
      void running.catch(() => console.error("B 站消息状态写入失败。"));
    }
    async function stop() {
      lifetime.abort();
      clearTimeout(timer);
      await running;
      write({ status: "disabled", authenticated: false, connected: false, message: "B 站同步已停止。" });
    }
    startup?.onFailure(stop);
    tick();
    return stop;
  } };
}
