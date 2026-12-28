import fs from "node:fs/promises";
import path from "node:path";
import type { AgentThreadSummary } from "@rabiroute/host-api/agentThreads";
import { filterNativeAgentThreads, pageNativeAgentThreadMessages, type AgentOwnedManager, type NativeThreadMessageEntry } from "@rabiroute/host-api/agentAdapters/managerNativeOperations";
import { normalizeComparablePath } from "@rabiroute/host-api/agentAdapters/managerScanShared";
import { notifyCopilotCli } from "./copilotCli.js";
import { copilotSessionHome, readCopilotSessions } from "./copilotSessions.js";

export async function listCopilotNativeThreads(home = copilotSessionHome(), signal?: AbortSignal, threadId?: string) {
  const sessions = await readCopilotSessions(home, signal, threadId);
  return sessions.flatMap(session => session.id ? [{
    summary: { id: session.id, title: session.name, cwd: session.cwd, updatedAt: session.updatedAt } satisfies AgentThreadSummary,
    transcriptPath: path.join(home, "session-state", session.directory ?? session.id, "events.jsonl")
  }] : []);
}

/** Copilot writes numbered-by-position events under the same workspace.yaml-owned session. */
export async function readCopilotNativeMessages(thread: Awaited<ReturnType<typeof listCopilotNativeThreads>>[number], signal?: AbortSignal) {
  const text = await fs.readFile(thread.transcriptPath, { encoding: "utf8", signal });
  const lines = text.split(/\r?\n/);
  return lines.flatMap<NativeThreadMessageEntry>((line, index) => {
    if (!line.trim()) return [];
    let row;
    try { row = JSON.parse(line); }
    catch {
      if (index === lines.length - 1) return [];
      throw new Error("GitHub Copilot CLI native history contains an unreadable record.");
    }
    if (row?.type === "session.start" && typeof row.data?.sessionId === "string" && row.data.sessionId !== thread.summary.id) {
      throw new Error("GitHub Copilot CLI session record changed.");
    }
    const role = row?.type === "user.message" ? "user" : row?.type === "assistant.message" ? "assistant" : undefined;
    const content = row?.data?.content;
    if (!role || typeof content !== "string" || !content.trim()) return [];
    return [{ sequence: index + 1, record: { type: "message" as const, role, content, timestamp: typeof row.timestamp === "string" ? row.timestamp : undefined } }];
  });
}
export function createCopilotNativeThreadOperations(readOnly: () => boolean, lifecycle: AbortSignal): AgentOwnedManager["operations"] {
  const signalFor = (request?: AbortSignal) => request ? AbortSignal.any([lifecycle, request]) : lifecycle;
  const list = async (signal: AbortSignal, threadId?: string) => {
    const records = await listCopilotNativeThreads(undefined, signal, threadId);
    const counts = new Map<string, number>();
    for (const { summary } of records) counts.set(summary.id, (counts.get(summary.id) ?? 0) + 1);
    return records.filter(({ summary }) => counts.get(summary.id) === 1);
  };
  const find = async (id: string, signal: AbortSignal) => (await list(signal, id)).find(thread => thread.summary.id === id);
  return {
    "threads.list": async (input, invocation) => {
      const threads = await list(signalFor(invocation?.signal));
      return filterNativeAgentThreads(threads.map(thread => thread.summary), input);
    },
    "threads.read": async ({ threadId }, invocation) => (await find(threadId, signalFor(invocation?.signal)))?.summary,
    "threads.history": async ({ sessionId, cursor, limit }, invocation) => {
      const signal = signalFor(invocation?.signal);
      const thread = await find(sessionId, signal);
      if (!thread) throw Object.assign(new Error("GitHub Copilot CLI session is unavailable or has conflicting records."), { statusCode: 404 });
      const entries = await readCopilotNativeMessages(thread, signal);
      return pageNativeAgentThreadMessages(sessionId, "copilot-cli-native-events", entries, { cursor, limit });
    },
    "threads.send": async ({ threadId, prompt, cwd, imagePaths }, invocation) => {
      if (imagePaths?.length) throw new Error("GitHub Copilot CLI session delivery currently accepts text.");
      const signal = signalFor(invocation?.signal);
      const assertCurrent = () => {
        signal.throwIfAborted();
        invocation?.assertCurrent?.();
        if (readOnly()) throw new Error("Manager is read-only.");
      };
      const assertResolved = (target?: Pick<AgentThreadSummary, "id" | "cwd" | "archived">) => {
        if (!target?.cwd || target.id !== threadId || target.archived || normalizeComparablePath(target.cwd) !== normalizeComparablePath(cwd)) {
          throw new Error("GitHub Copilot CLI session is unavailable in the selected workspace.");
        }
      };
      const assertTarget = async () => {
        assertCurrent();
        const target = await find(threadId, signal);
        assertCurrent();
        assertResolved(target?.summary);
      };
      await assertTarget();
      await notifyCopilotCli(prompt, { sessionId: threadId, workspace: cwd }, { signal, assertCurrent, assertTarget, assertResolved });
      return { threadId, acceptedBy: "github_copilot_cli", transport: "process" as const };
    }
  };
}
