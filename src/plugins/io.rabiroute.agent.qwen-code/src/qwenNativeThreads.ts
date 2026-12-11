import fs from "node:fs/promises";
import type { AgentThreadSummary } from "@rabiroute/host-api/agentThreads";
import { filterNativeAgentThreads, pageNativeAgentThreadMessages, type AgentOwnedManager } from "@rabiroute/host-api/agentAdapters/managerNativeOperations";
import { normalizeComparablePath } from "@rabiroute/host-api/agentAdapters/managerScanShared";
import { notifyQwenCode } from "./qwenCode.js";
import { isValidSessionId, readQwenSessions, resolveQwenRuntimeBaseDir } from "./qwenCodeContract.js";

export function listQwenNativeThreads(home = resolveQwenRuntimeBaseDir()) {
  const sessions = readQwenSessions(home, { includeConflicts: true, includeArchived: true }).sessions;
  return sessions.filter(session => isValidSessionId(session.id)).map(session => ({
    summary: { id: session.id, title: session.name, cwd: session.projectPath, updatedAt: session.updatedAt, archived: session.archived } satisfies AgentThreadSummary,
    transcriptPath: session.transcriptPath!
  }));
}

/** Qwen stores Gemini-shaped message parts in native user and assistant records. */
export async function readQwenNativeMessages(thread: ReturnType<typeof listQwenNativeThreads>[number], signal?: AbortSignal) {
  const text = await fs.readFile(thread.transcriptPath, { encoding: "utf8", signal });
  const lines = text.split(/\r?\n/);
  return lines.flatMap((line, index) => {
    if (!line.trim()) return [];
    let row;
    try { row = JSON.parse(line); }
    catch {
      if (index === lines.length - 1) return [];
      throw new Error("Qwen Code native history contains an unreadable record.");
    }
    if (!row || row.sessionId !== thread.summary.id || (row.type !== "user" && row.type !== "assistant")) return [];
    const parts = row.message?.parts;
    if (!Array.isArray(parts)) return [];
    const content = parts.map(part => typeof part?.text === "string" && part.thought !== true ? part.text : "").join("");
    if (!content.trim()) return [];
    const role: "user" | "assistant" = row.type;
    return [{ sequence: index + 1, record: { type: "message" as const, role, content, timestamp: typeof row.timestamp === "string" ? row.timestamp : undefined } }];
  });
}
export function createQwenNativeThreadOperations(readOnly: () => boolean): AgentOwnedManager["operations"] {
  const list = () => {
    const records = listQwenNativeThreads();
    const counts = new Map<string, number>();
    for (const { summary } of records) counts.set(summary.id, (counts.get(summary.id) ?? 0) + 1);
    return records.filter(({ summary }) => counts.get(summary.id) === 1);
  };
  const find = (id: string) => list().find(thread => thread.summary.id === id);
  return {
    "threads.list": input => filterNativeAgentThreads(list().map(thread => thread.summary), input),
    "threads.read": ({ threadId }) => find(threadId)?.summary,
    "threads.history": async ({ sessionId, cursor, limit }, invocation) => {
      const thread = find(sessionId);
      if (!thread) throw Object.assign(new Error("Qwen Code session is unavailable or has conflicting records."), { statusCode: 404 });
      const entries = await readQwenNativeMessages(thread, invocation?.signal);
      return pageNativeAgentThreadMessages(sessionId, "qwen-code-native-transcript", entries, { cursor, limit });
    },
    "threads.send": async ({ threadId, prompt, cwd, imagePaths }, invocation) => {
      if (imagePaths?.length) throw new Error("Qwen Code session delivery currently accepts text.");
      const assertTarget = () => {
        invocation?.signal?.throwIfAborted();
        invocation?.assertCurrent?.();
        if (readOnly()) throw new Error("Manager is read-only.");
        const target = find(threadId)?.summary as AgentThreadSummary | undefined;
        if (!target?.cwd || target.archived || normalizeComparablePath(target.cwd) !== normalizeComparablePath(cwd)) {
          throw new Error("Qwen Code session is unavailable in the selected workspace.");
        }
      };
      assertTarget();
      await notifyQwenCode(prompt, { threadId, workspace: cwd }, assertTarget);
      return { threadId, acceptedBy: "qwen_code_cli", transport: "process" as const };
    }
  };
}
