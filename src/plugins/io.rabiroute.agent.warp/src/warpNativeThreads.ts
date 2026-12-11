import { access } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { filterNativeAgentThreads, pageNativeAgentThreadMessages } from "@rabiroute/host-api/agentAdapters/managerNativeOperations";
import { EndpointDeliveryNotSentError } from "@rabiroute/host-api/agentRequests/deliveryFailure";
import type { AgentThreadSummary } from "@rabiroute/host-api/agentThreads";
import type { AgentAdapterInvocation } from "@rabiroute/plugin-sdk";
import { warpRootSets } from "./warpDiscovery.js";
import { projectWarpTranscript } from "./warpNativeTranscript.js";

type SqlRow = Record<string, unknown>;
type Summary = { title?: string; initial_working_directory?: string; is_restorable?: boolean; is_unlisted_auto_code_diff?: boolean };
type ListInput = Parameters<typeof filterNativeAgentThreads>[1];

function parseSummary(value: unknown): Summary {
  try { return typeof value === "string" ? JSON.parse(value) ?? {} : {}; } catch { return {}; }
}

function warpDatabaseFiles(): string[] {
  const roots = warpRootSets(process.env, process.platform).map(root => root.state).filter(Boolean);
  if (process.platform === "darwin") {
    for (const product of ["Warp-Stable", "Warp-Preview"]) {
      roots.push(path.join(os.homedir(), "Library", "Application Support", `dev.warp.${product}`));
    }
    roots.push(path.join(os.homedir(), "Library", "Group Containers", "2BBY89MBSN.dev.warp", "Library",
      "Application Support", "dev.warp.Warp-Preview"));
  }
  return roots.flatMap(root => [path.join(root, "warp.sqlite"), path.join(root, "tui", "warp.sqlite")]);
}

function retainedMetadata(database: DatabaseSync): string | undefined {
  const columns = new Set(database.prepare("pragma table_info(agent_conversations)").all().map(row => row.name));
  if (!columns.size) return undefined; // Older Warp stores can predate on-device conversation persistence.
  if (!columns.has("conversation_id") || !columns.has("last_modified_at")) throw new Error("The native Warp conversation index uses an unrecognized schema.");
  const conversationField = (name: string) => columns.has("conversation_data")
    ? `case when json_valid(conversation_data) then json_extract(conversation_data, '$.${name}') end`
    : "null";
  return [
    "conversation_id", "last_modified_at", columns.has("summary") ? "summary" : "null as summary",
    `${conversationField("parent_conversation_id")} as parent_id`,
    `${conversationField("is_remote_child")} as remote_child`,
    `${conversationField("agent_name")} as agent_name`
  ].join(", ");
}

function readTasks(database: DatabaseSync, threadId: string) {
  const rows = database.prepare("select task_id, task from agent_tasks where conversation_id = ?").all(threadId);
  return projectWarpTranscript(rows.map(row => {
    if (typeof row.task_id !== "string" || !(row.task instanceof Uint8Array)) throw new Error("The native Warp task store contains an invalid record.");
    return { nativeId: row.task_id, bytes: row.task };
  }));
}

function parentConversationId(row: SqlRow): string | undefined {
  return typeof row.parent_id === "string" && row.parent_id && row.parent_id !== row.conversation_id ? row.parent_id : undefined;
}

function threadSummary(row: SqlRow, metadata: Summary, parentCwd?: string): AgentThreadSummary {
  const id = String(row.conversation_id);
  const date = typeof row.last_modified_at === "string" ? row.last_modified_at : "";
  const parentThreadId = parentConversationId(row);
  const agentName = typeof row.agent_name === "string" && row.agent_name.trim() || undefined;
  return {
    id,
    title: typeof metadata.title === "string" && metadata.title.trim() ? metadata.title.trim() : agentName ?? id,
    cwd: typeof metadata.initial_working_directory === "string" && path.isAbsolute(metadata.initial_working_directory)
      ? metadata.initial_working_directory : parentCwd,
    updatedAt: /^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/.test(date) ? date.replace(" ", "T") + "Z" : date || undefined,
    ...(parentThreadId ? { parentThreadId, readOnly: true } : {})
  };
}

function missingConversation(): Error {
  return Object.assign(new Error("Warp could not find that original conversation in its local desktop or CLI history."), {
    code: "WARP_CONVERSATION_NOT_FOUND", statusCode: 404
  });
}

const manualOnly = () => {
  throw new EndpointDeliveryNotSentError("Open the original conversation in Warp and send the prompt there. The local Warp session interface requires an interactive terminal or app.");
};

export function createWarpNativeThreads(files = warpDatabaseFiles()) {
  async function stores<T>(read: (database: DatabaseSync, projection: string) => T, invocation?: AgentAdapterInvocation) {
    const results: T[] = [];
    for (const file of files) {
      invocation?.signal?.throwIfAborted();
      try { await access(file); } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") continue;
        throw error;
      }
      const database = new DatabaseSync(file, { readOnly: true });
      try {
        const projection = retainedMetadata(database);
        if (projection) results.push(read(database, projection));
      } finally { database.close(); }
    }
    return results;
  }

  async function exact<T>(threadId: string, read: (database: DatabaseSync, row: SqlRow, projection: string) => T, invocation?: AgentAdapterInvocation) {
    const matches = (await stores((database, projection) => {
      const row = database.prepare(`select ${projection} from agent_conversations where conversation_id = ?`).get(threadId);
      return row && read(database, row, projection);
    }, invocation)).filter(result => result !== undefined);
    if (matches.length > 1) throw Object.assign(new Error("The original Warp conversation ID occurs in more than one local profile."), {
      code: "WARP_CONVERSATION_AMBIGUOUS", statusCode: 409
    });
    if (!matches.length) throw missingConversation();
    return matches[0];
  }

  function summary(database: DatabaseSync, row: SqlRow) {
    const metadata = parseSummary(row.summary);
    if (typeof row.summary === "string") return metadata;
    try {
      const { title, cwd } = readTasks(database, String(row.conversation_id));
      return { title, initial_working_directory: cwd };
    } catch { return {}; } // List metadata remains usable when only an old transcript payload is damaged.
  }

  return {
    "threads.list": async (input: ListInput, invocation?: AgentAdapterInvocation) => {
      const sessions = (await stores((database, projection) => {
        const rows = database.prepare(`select ${projection} from agent_conversations`).all();
        const ids = new Set(rows.map(row => row.conversation_id));
        return rows.flatMap(row => {
          const parent = parentConversationId(row);
          if (row.remote_child === 1 || (parent && ids.has(parent))) return [];
          const metadata = summary(database, row);
          return metadata.is_unlisted_auto_code_diff || metadata.is_restorable === false ? [] : [threadSummary(row, metadata)];
        });
      }, invocation)).flat();
      const counts = new Map<string, number>();
      for (const session of sessions) counts.set(session.id, (counts.get(session.id) ?? 0) + 1);
      return filterNativeAgentThreads(sessions.filter(session => counts.get(session.id) === 1), input);
    },
    "threads.members": (input: ListInput & { parentThreadId: string }, invocation?: AgentAdapterInvocation) =>
      exact(input.parentThreadId, (database, parent, projection) => {
        const parentCwd = threadSummary(parent, summary(database, parent)).cwd;
        // The orchestrator persists real child agents as independent conversations. agent_tasks
        // dependencies are intra-conversation work, and remote-child rows are parent-side shadows.
        const rows = database.prepare(`select * from (select ${projection} from agent_conversations) as child
          where child.parent_id = ? and child.conversation_id <> ? and coalesce(child.remote_child, 0) = 0
          and exists (select 1 from agent_tasks where agent_tasks.conversation_id = child.conversation_id)`)
          .all(input.parentThreadId, input.parentThreadId);
        return filterNativeAgentThreads(rows.flatMap(row => {
          const metadata = summary(database, row);
          return metadata.is_restorable === false ? [] : [threadSummary(row, metadata, parentCwd)];
        }), input);
      }, invocation),
    "threads.read": ({ threadId }: { threadId: string }, invocation?: AgentAdapterInvocation) =>
      exact(threadId, (database, row, projection) => {
        const metadata = summary(database, row);
        const parentThreadId = parentConversationId(row);
        const parent = parentThreadId && !metadata.initial_working_directory
          ? database.prepare(`select ${projection} from agent_conversations where conversation_id = ?`).get(parentThreadId) : undefined;
        return threadSummary(row, metadata, parent && threadSummary(parent, summary(database, parent)).cwd);
      }, invocation),
    "threads.history": ({ sessionId, cursor, limit }: { sessionId: string; cursor?: string; limit?: number }, invocation?: AgentAdapterInvocation) =>
      exact(sessionId, database => pageNativeAgentThreadMessages(sessionId, "warp-native-conversation",
        readTasks(database, sessionId).entries, { cursor, limit }), invocation),
    "threads.send": manualOnly,
    "endpoint.execute": manualOnly
  };
}
