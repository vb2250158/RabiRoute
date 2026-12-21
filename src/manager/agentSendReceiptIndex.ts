import fs from "node:fs/promises";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { AgentSendResult } from "../agentSend.js";
import type { AgentSendReceipt, AgentSendTrace } from "./agentSendIdempotency.js";
import { durableDeliveryReceiptPath } from "./durableDeliveryIdempotency.js";

export const AGENT_SEND_RECEIPT_NAMESPACE = "agent-send-idempotency";
const REPLY_WINDOW_MS = 10 * 60_000;
const MAX_IDLE_ROOTS = 4;
const READ_BATCH = 16;

export function quotedGroupKey({ channel, routeId, target }: Pick<AgentSendResult, "channel" | "routeId" | "target">): string | undefined {
  if (channel !== "napcat" || target?.target !== "group") return;
  const group = String(target.groupId ?? "").trim();
  const quote = String(target.replyToMessageId ?? "").trim();
  if (typeof routeId === "string" && routeId.trim() && group && quote) return JSON.stringify([routeId.trim(), group, quote]);
}

async function readTrace(file: string): Promise<AgentSendTrace | undefined> {
  try {
    const receipt = JSON.parse(await fs.readFile(file, "utf8")) as AgentSendReceipt;
    const { deliveryId, createdAt, updatedAt, result } = receipt;
    if (receipt.state !== "completed" || !result || typeof result !== "object"
      || typeof deliveryId !== "string" || typeof createdAt !== "string" || typeof updatedAt !== "string"
      || !Number.isFinite(Date.parse(updatedAt))) return;
    return { deliveryId, createdAt, updatedAt, result };
  } catch (error) {
    // An unrelated damaged or retired receipt must not hide other completed deliveries.
    if (error instanceof SyntaxError || error instanceof TypeError || (error as NodeJS.ErrnoException).code === "ENOENT") return;
    throw error;
  }
}

// A temporary SQLite database spills to disk as needed. Keep only lookup columns and
// filenames here. The original JSON remains authoritative and unchanged, including
// legacy receipts written before the canonical filename was introduced.
class ReceiptIndex {
  readonly db = new DatabaseSync("");
  readonly directory: string;
  readonly ready: Promise<void>;
  private readonly insert;
  users = 0;

  constructor(root: string) {
    this.directory = path.join(root, "data", AGENT_SEND_RECEIPT_NAMESPACE);
    this.db.exec(`
      PRAGMA cache_size=-2048;
      CREATE TABLE receipts(file TEXT PRIMARY KEY, quote TEXT, channel TEXT, message TEXT, route TEXT, updated TEXT) WITHOUT ROWID;
      CREATE INDEX quoted ON receipts(quote, updated DESC) WHERE quote IS NOT NULL;
      CREATE INDEX messages ON receipts(channel, message, updated DESC);
      CREATE INDEX routed ON receipts(channel, message, route, updated DESC);
    `);
    this.insert = this.db.prepare("INSERT OR REPLACE INTO receipts VALUES(?,?,?,?,?,?)");
    this.ready = this.build();
  }

  add(file: string, trace: AgentSendTrace): void {
    const { result, updatedAt } = trace;
    const quote = result.status === "sent" && Date.parse(updatedAt) + REPLY_WINDOW_MS > Date.now()
      && typeof result.routeId === "string" ? quotedGroupKey(result) : undefined;
    const message = typeof result.sentMessageId === "string" ? result.sentMessageId : undefined;
    if (!quote && !message) return;
    this.insert.run(file, quote ?? null, typeof result.channel === "string" ? result.channel : null,
      message ?? null, typeof result.routeId === "string" ? result.routeId : null, updatedAt);
  }

  private async build(): Promise<void> {
    let directory;
    try { directory = await fs.opendir(this.directory); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
      throw error;
    }
    // One shared asynchronous pass, with bounded outstanding file reads. A settlement
    // or send added while this pass is running can only add a terminal receipt.
    const batch: string[] = [];
    const flush = async () => {
      const files = batch.splice(0);
      const rows = await Promise.all(files.map(file => readTrace(path.join(this.directory, file))));
      rows.forEach((row, i) => { if (row) this.add(files[i], row); });
    };
    for await (const entry of directory) {
      if (!entry.isFile() || !entry.name.endsWith(".json")) continue;
      batch.push(entry.name);
      if (batch.length === READ_BATCH) await flush();
    }
    if (batch.length) await flush();
  }
}

// The Manager instance lock admits one state-writing process. A replacement
// Manager starts with no indexes and rebuilds from the durable receipts.
const indexes = new Map<string, ReceiptIndex>();

async function withIndex<T>(rootDir: string, read: (index: ReceiptIndex) => Promise<T>): Promise<T> {
  const root = path.resolve(rootDir);
  const index = indexes.get(root) ?? new ReceiptIndex(root);
  indexes.delete(root);
  indexes.set(root, index);
  index.users++;
  try {
    await index.ready;
    const value = await read(index);
    // A failed concurrent commit notification discards this index. Do not use
    // a potentially stale negative answer to permit another quoted reply.
    if (indexes.get(root) !== index) throw new Error("Receipt index changed during lookup. Retry the original request.");
    return value;
  } catch (error) {
    if (indexes.get(root) === index) indexes.delete(root);
    throw error;
  } finally {
    index.users--;
    if (!index.users && indexes.get(root) !== index) index.db.close();
    for (const [key, item] of indexes) {
      if (indexes.size <= MAX_IDLE_ROOTS) break;
      if (item.users) continue;
      indexes.delete(key);
      item.db.close();
    }
  }
}

/** Called by both terminal writers. A derived-index failure must never turn an
 * already committed delivery into a failed response or authorize a new send. */
export function noteAgentSendCompletion(rootDir: string, receipt: Readonly<AgentSendReceipt>): void {
  const root = path.resolve(rootDir);
  const index = indexes.get(root);
  if (!index) return;
  try {
    if (receipt.state === "completed" && receipt.result) {
      const file = path.basename(durableDeliveryReceiptPath(root, AGENT_SEND_RECEIPT_NAMESPACE, receipt.deliveryId));
      index.add(file, { ...receipt, result: receipt.result });
      return;
    }
  } catch { /* Discard and rebuild below. */ }
  indexes.delete(root);
  if (!index.users) index.db.close();
}

export function recentQuotedReply(root: string, key: string): Promise<string | undefined> {
  return withIndex(root, async index => {
    const query = index.db.prepare("SELECT file FROM receipts WHERE quote=? AND updated>? ORDER BY updated DESC LIMIT 1 OFFSET ?");
    const cutoff = new Date(Date.now() - REPLY_WINDOW_MS).toISOString();
    for (let offset = 0; ; offset++) {
      const row = query.get(key, cutoff, offset);
      if (!row) return;
      const trace = await readTrace(path.join(index.directory, String(row.file)));
      if (trace?.result.status === "sent" && quotedGroupKey(trace.result) === key
        && Date.parse(trace.updatedAt) + REPLY_WINDOW_MS > Date.now()) return trace.deliveryId;
    }
  });
}

export function indexedAgentSendTraces(root: string, channel: string, message: string, route?: string): Promise<AgentSendTrace[]> {
  return withIndex(root, async index => {
    const sql = "SELECT file FROM receipts WHERE channel=? AND message=?" + (route ? " AND route=?" : "")
      + " ORDER BY updated DESC LIMIT 100 OFFSET ?";
    const query = index.db.prepare(sql);
    const matches: AgentSendTrace[] = [];
    for (let offset = 0; matches.length < 100; offset += 100) {
      const rows = route ? query.all(channel, message, route, offset) : query.all(channel, message, offset);
      for (let i = 0; i < rows.length && matches.length < 100; i += READ_BATCH) {
        const traces = await Promise.all(rows.slice(i, i + READ_BATCH).map(row => readTrace(path.join(index.directory, String(row.file)))));
        for (const trace of traces) {
          const result = trace?.result;
          if (trace && result?.channel === channel && result.sentMessageId === message && (!route || result.routeId === route)) matches.push(trace);
        }
      }
      if (rows.length < 100) break;
    }
    return matches.slice(0, 100);
  });
}
