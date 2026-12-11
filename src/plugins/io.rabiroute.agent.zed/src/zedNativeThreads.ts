import { access } from "node:fs/promises";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { promisify } from "node:util";
import { zstdDecompress } from "node:zlib";
import {
  filterNativeAgentThreads, pageNativeAgentThreadMessages, type NativeThreadMessageEntry
} from "@rabiroute/host-api/agentAdapters/managerNativeOperations";
import { EndpointDeliveryNotSentError } from "@rabiroute/host-api/agentRequests/deliveryFailure";
import type { AgentThreadSummary } from "@rabiroute/host-api/agentThreads";
import { normalizePathForComparison } from "@rabiroute/host-api/shared/pathPolicy";
import type { AgentAdapterInvocation } from "@rabiroute/plugin-sdk";
import { resolveZedDataDir } from "./zedDiscovery.js";

const decompress = promisify(zstdDecompress);
type Value = Record<string, unknown>;

function object(input: unknown): Value {
  return input !== null && typeof input === "object" ? input as Value : {};
}

function folders(value: unknown): string[] {
  return typeof value === "string" ? value.split(/\r?\n/).filter(directory => path.isAbsolute(directory)) : [];
}

function parentId(row: Value): string | undefined {
  return typeof row.parent_id === "string" && row.parent_id && row.parent_id !== row.id ? row.parent_id : undefined;
}

function summary(row: Value, inheritedFolders: string[] = []): AgentThreadSummary {
  const id = String(row.id);
  const parentThreadId = parentId(row);
  return { id, title: typeof row.summary === "string" && row.summary.trim() ? row.summary : id,
    updatedAt: typeof row.updated_at === "string" ? row.updated_at : undefined,
    cwd: folders(row.folder_paths)[0] ?? inheritedFolders[0],
    ...(parentThreadId ? { parentThreadId, readOnly: true } : {}) };
}

function textParts(parts: unknown, field: "text" | "Text"): string {
  if (!Array.isArray(parts)) return "";
  return parts.map(part => (field === "text" && part?.type !== "text") ? undefined : object(part)[field])
    .filter((text): text is string => typeof text === "string").join("\n").trim();
}

async function readEntries(row: Value): Promise<NativeThreadMessageEntry[]> {
  if (row.data_type !== "json" && row.data_type !== "zstd") throw new Error("Zed thread storage uses an unrecognized encoding.");
  let raw: Uint8Array;
  if (typeof row.data === "string" && row.data_type === "json") raw = Buffer.from(row.data);
  else if (row.data instanceof Uint8Array) raw = row.data;
  else throw new Error("Zed thread storage has no transcript bytes.");
  const data = row.data_type === "zstd" ? await decompress(raw, { maxOutputLength: 128 * 1024 * 1024 }) : raw;
  const thread = JSON.parse(Buffer.from(data).toString("utf8"));
  if (!Array.isArray(thread.messages)) throw new Error("Zed thread storage has no recognized messages field.");
  return thread.messages.flatMap((input: unknown, index: number) => {
    const message = object(input);
    const user = object(message.User);
    const agent = object(message.Agent);
    const role = message.User || message.role === "user" ? "user" : message.Agent || message.role === "assistant" ? "assistant" : undefined;
    if (!role || message.is_hidden === true) return [];
    const content = role === "user" && message.User ? textParts(user.content, "Text")
      : role === "assistant" && message.Agent ? textParts(agent.content, "Text")
        : textParts(message.segments, "text");
    if (!content) return [];
    const record: NativeThreadMessageEntry["record"] = { type: "message", role, content };
    if (typeof user.id === "string") record.id = user.id;
    return [{ sequence: index + 1, record }];
  });
}

function missingThread(): Error {
  return Object.assign(new Error("The native Zed Agent thread was not found in this editor profile."), {
    code: "ZED_THREAD_NOT_FOUND", statusCode: 404
  });
}

const manualOnly = () => {
  throw new EndpointDeliveryNotSentError("Zed exposes its saved Agent threads locally. Send the prompt in the original Agent Panel thread.");
};

function metadataProjection(database: DatabaseSync): string {
  const columns = new Set(database.prepare("pragma table_info(threads)").all().map(row => row.name));
  if (!["id", "summary", "updated_at", "data_type", "data"].every(column => columns.has(column))) {
    throw new Error("The Zed Agent thread database has an unrecognized schema.");
  }
  return [
    "id", "summary", "updated_at", columns.has("folder_paths") ? "folder_paths" : "null as folder_paths",
    columns.has("parent_id") ? "parent_id" : "null as parent_id"
  ].join(", ");
}

type ListInput = Parameters<typeof filterNativeAgentThreads>[1];

function matchingThreads(rows: Value[], input: ListInput, inheritedFolders: string[] = []) {
  const wanted = new Set(input.allowedWorkspaces.map(normalizePathForComparison));
  const matching = wanted.size ? rows.filter(row => {
    const owned = folders(row.folder_paths);
    return (owned.length ? owned : inheritedFolders).some(directory => wanted.has(normalizePathForComparison(directory)));
  }) : rows;
  return filterNativeAgentThreads(matching.map(row => summary(row, inheritedFolders)), { ...input, allowedWorkspaces: [] });
}

/** Reads native Zed Agent rows from the exact database the editor owns. */
export function createZedNativeThreads(file = path.join(resolveZedDataDir(process.env, process.platform), "threads", "threads.db")) {
  async function withDatabase<T>(read: (database: DatabaseSync) => T): Promise<T | undefined> {
    try {
      await access(file);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
      throw error;
    }
    const database = new DatabaseSync(file, { readOnly: true });
    try { return read(database); } finally { database.close(); }
  }
  return {
    "threads.list": async (input: ListInput, invocation?: AgentAdapterInvocation) => {
      invocation?.signal?.throwIfAborted();
      const rows = await withDatabase(database => database.prepare(`select ${metadataProjection(database)} from threads order by updated_at desc`).all()) ?? [];
      const ids = new Set(rows.map(row => row.id));
      return matchingThreads(rows.filter(row => {
        const parentThreadId = parentId(row);
        return !parentThreadId || !ids.has(parentThreadId);
      }), input);
    },
    "threads.members": async (input: ListInput & { parentThreadId: string }, invocation?: AgentAdapterInvocation) => {
      invocation?.signal?.throwIfAborted();
      const result = await withDatabase(database => {
        const projection = metadataProjection(database);
        const parent = database.prepare(`select ${projection} from threads where id = ?`).get(input.parentThreadId);
        if (!parent) throw missingThread();
        // Zed writes parent_id specifically from SubagentContext.parent_thread_id.
        const rows = database.prepare(`select * from (select ${projection} from threads) where parent_id = ? and id <> ?`)
          .all(input.parentThreadId, input.parentThreadId);
        return matchingThreads(rows, input, folders(parent.folder_paths));
      });
      if (!result) throw missingThread();
      return result;
    },
    "threads.read": async ({ threadId }: { threadId: string }, invocation?: AgentAdapterInvocation) => {
      invocation?.signal?.throwIfAborted();
      const result = await withDatabase(database => {
        const lookup = database.prepare(`select ${metadataProjection(database)} from threads where id = ?`);
        const row = lookup.get(threadId);
        if (!row) throw missingThread();
        const parentThreadId = parentId(row);
        const inherited = parentThreadId && !folders(row.folder_paths).length ? folders(lookup.get(parentThreadId)?.folder_paths) : [];
        return summary(row, inherited);
      });
      if (!result) throw missingThread();
      return result;
    },
    "threads.history": async ({ sessionId, cursor, limit }: { sessionId: string; cursor?: string; limit?: number }, invocation?: AgentAdapterInvocation) => {
      invocation?.signal?.throwIfAborted();
      const row = await withDatabase(database => database.prepare("select data, data_type from threads where id = ?").get(sessionId));
      if (!row) throw missingThread();
      const entries = await readEntries(row);
      invocation?.signal?.throwIfAborted();
      return pageNativeAgentThreadMessages(sessionId, "zed-native-thread", entries, { cursor, limit });
    },
    "threads.send": manualOnly,
    "endpoint.execute": manualOnly
  };
}
