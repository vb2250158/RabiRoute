import fs from "node:fs/promises";
import path from "node:path";
import type { AgentAdapterInvocation } from "@rabiroute/plugin-sdk";
import type { AgentThreadSummary } from "@rabiroute/host-api/agentThreads";
import { filterNativeAgentThreads, pageNativeAgentThreadMessages, type AgentOwnedManager, type NativeThreadMessageEntry } from "@rabiroute/host-api/agentAdapters/managerNativeOperations";
import { normalizeComparablePath } from "@rabiroute/host-api/agentAdapters/managerScanShared";
import { notifyGeminiCli } from "./geminiCli.js";
import { contentToText, readGeminiSessions, readNativeGeminiSessions, resolveGeminiHome, type GeminiSessionCandidate } from "./geminiCliContract.js";

const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

export function listGeminiNativeThreads(home = resolveGeminiHome()) {
  return nativeThreads(readGeminiSessions(home, { includeConflicts: true }).sessions);
}

export async function listGeminiNativeThreadsAsync(home = resolveGeminiHome(), signal?: AbortSignal) {
  return nativeThreads(await readNativeGeminiSessions(home, signal));
}

function nativeThreads(sessions: readonly GeminiSessionCandidate[]) {
  return sessions.filter(session => uuid.test(session.id)).map(session => ({
    summary: { id: session.id, title: session.name, cwd: session.projectPath, updatedAt: session.updatedAt } satisfies AgentThreadSummary,
    transcriptPath: session.transcriptPath!
  }));
}

function object(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

/** Gemini records visible messages separately from tool activity and can rewind or patch them. */
export async function readGeminiNativeMessages(thread: ReturnType<typeof listGeminiNativeThreads>[number], signal?: AbortSignal) {
  const text = await fs.readFile(thread.transcriptPath, { encoding: "utf8", signal });
  const rows: unknown[] = [];
  if (path.extname(thread.transcriptPath) === ".json") {
    try { rows.push(JSON.parse(text)); }
    catch { throw new Error("Gemini CLI native history is unreadable."); }
  } else {
    const lines = text.split(/\r?\n/);
    for (const [index, line] of lines.entries()) {
      if (!line.trim()) continue;
      try { rows.push(JSON.parse(line)); }
      catch {
        if (index !== lines.length - 1) throw new Error("Gemini CLI native history contains an unreadable record.");
      }
    }
  }
  const header = object(rows.shift());
  if (header?.sessionId !== thread.summary.id || header.kind === "subagent") throw new Error("Gemini CLI session record changed.");
  let sequence = 0;
  let messages: { sequence: number; id: string; row: Record<string, unknown> }[] = [];
  const append = (value: unknown) => {
    const row = object(value);
    if (!row || typeof row.id !== "string" || typeof row.type !== "string") return;
    messages.push({ sequence: ++sequence, id: row.id, row });
  };
  if (Array.isArray(header.messages)) header.messages.forEach(append);
  for (const value of rows) {
    const row = object(value);
    if (!row) continue;
    const patch = object(row.$patch);
    const checkpoint = object(row.$set);
    if (typeof row.$rewindTo === "string") {
      const index = messages.findIndex(message => message.id === row.$rewindTo);
      if (index >= 0) messages.splice(index);
    } else if (checkpoint && Array.isArray(checkpoint.messages)) {
      const preceding = new Map(messages.map(message => [message.id, message.sequence]));
      messages = [];
      for (const value of checkpoint.messages) {
        const record = object(value);
        if (!record || typeof record.id !== "string") continue;
        messages.push({ sequence: preceding.get(record.id) ?? ++sequence, id: record.id, row: record });
      }
    } else if (patch) {
      if (Array.isArray(patch.removeIds)) {
        const removed = new Set(patch.removeIds);
        messages = messages.filter(message => !removed.has(message.id));
      }
      for (const item of Array.isArray(patch.updates) ? patch.updates : [patch]) {
        const update = object(item);
        if (!update || update.content === undefined) continue;
        const message = messages.find(message => message.id === update.id);
        if (message) message.row = { ...message.row, content: update.content };
      }
    } else {
      append(row);
    }
  }
  return messages.flatMap<NativeThreadMessageEntry>(({ sequence: position, row }) => {
    const role = row.type === "user" ? "user" : row.type === "gemini" ? "assistant" : undefined;
    const parts = row.displayContent ?? row.content;
    const content = contentToText(Array.isArray(parts) ? parts.filter(part => object(part)?.thought !== true) : parts);
    if (!role || !content.trim()) return [];
    return [{ sequence: position, record: { type: "message" as const, role, content, timestamp: typeof row.timestamp === "string" ? row.timestamp : undefined } }];
  });
}
export function createGeminiNativeThreadOperations(readOnly: () => boolean): AgentOwnedManager["operations"] {
  const unique = (records: ReturnType<typeof listGeminiNativeThreads>) => {
    const counts = new Map<string, number>();
    for (const { summary } of records) counts.set(summary.id, (counts.get(summary.id) ?? 0) + 1);
    return records.filter(({ summary }) => counts.get(summary.id) === 1);
  };
  const list = async (invocation?: AgentAdapterInvocation) => {
    invocation?.assertCurrent?.();
    const threads = await listGeminiNativeThreadsAsync(resolveGeminiHome(), invocation?.signal);
    invocation?.assertCurrent?.();
    return unique(threads);
  };
  const find = async (id: string, invocation?: AgentAdapterInvocation) => (await list(invocation)).find(thread => thread.summary.id === id);
  return {
    "threads.list": async (input, invocation) => filterNativeAgentThreads((await list(invocation)).map(thread => thread.summary), input),
    "threads.read": async ({ threadId }, invocation) => (await find(threadId, invocation))?.summary,
    "threads.history": async ({ sessionId, cursor, limit }, invocation) => {
      const thread = await find(sessionId, invocation);
      if (!thread) throw Object.assign(new Error("Gemini CLI session is unavailable or has conflicting records."), { statusCode: 404 });
      const entries = await readGeminiNativeMessages(thread, invocation?.signal);
      invocation?.assertCurrent?.();
      return pageNativeAgentThreadMessages(sessionId, "gemini-cli-native-transcript", entries, { cursor, limit });
    },
    "threads.send": async ({ threadId, prompt, cwd, imagePaths }, invocation) => {
      if (imagePaths?.length) throw new Error("Gemini CLI session delivery currently accepts text.");
      const assertTarget = () => {
        invocation?.signal?.throwIfAborted();
        invocation?.assertCurrent?.();
        if (readOnly()) throw new Error("Manager is read-only.");
        // Delivery still checks the live target synchronously at the send boundary.
        const target: AgentThreadSummary | undefined = unique(listGeminiNativeThreads()).find(thread => thread.summary.id === threadId)?.summary;
        if (!target?.cwd || target.archived || normalizeComparablePath(target.cwd) !== normalizeComparablePath(cwd)) {
          throw new Error("Gemini CLI session is unavailable in the selected workspace.");
        }
      };
      assertTarget();
      await notifyGeminiCli(prompt, { sessionId: threadId, workspace: cwd }, assertTarget);
      return { threadId, acceptedBy: "gemini_cli", transport: "process" as const };
    }
  };
}
