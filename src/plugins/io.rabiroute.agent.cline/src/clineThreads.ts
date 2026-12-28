import fs from "node:fs/promises";
import path from "node:path";
import { EndpointDeliveryNotSentError } from "@rabiroute/host-api/agentRequests/deliveryFailure";
import { notifyCline, readClineHistory, type ClineHistoryReadResult, type HistoryRunner } from "./clineCli.js";
import { resolveClineDataDir } from "./clineDiscovery.js";
import { normalizeClinePath, type ClineHistoryRecord } from "./clineSessions.js";
import { createClineDirectory, createHistoryWorkerQueue } from "./clineThreadHistory.js";

const NATIVE_HISTORY_LIMIT = 1000;

function sessionSummary(item: ClineHistoryRecord) {
  return { id: item.sessionId, title: item.name || item.sessionId, cwd: item.workspace, updatedAt: item.updatedAt,
    status: item.status, model: item.model };
}

export function createClineThreads(options: {
  sessionsDir?: string;
  list?: typeof readClineHistory;
  run?: HistoryRunner;
  notify?: typeof notifyCline;
} = {}) {
  const sessionsDir = () => options.sessionsDir ?? (process.env.CLINE_SESSION_DATA_DIR?.trim() || path.join(resolveClineDataDir(process.env), "sessions"));
  const run = createHistoryWorkerQueue(options.run);
  const directory = createClineDirectory(run, options.list);
  function sessions(result: ClineHistoryReadResult) {
    if (!result.ok) throw new Error(result.error);
    return result.records.filter(item => !item.isSubagent);
  }

  async function read(threadId: string, signal?: AbortSignal) {
    if (!/^[A-Za-z0-9_-]+$/.test(threadId)) throw new Error("An exact Cline CLI session ID is required.");
    const result = await (options.list ?? readClineHistory)({ limit: NATIVE_HISTORY_LIMIT, signal, run });
    const item = sessions(result).find(record => record.sessionId === threadId);
    if (!item) throw new Error(`Cline CLI did not return the original session ${threadId}.`);
    return sessionSummary(item);
  }

  return {
    async list({ query, limit, offset, allowedWorkspaces }: { query: string; limit: number; offset: number; allowedWorkspaces: string[] }, signal?: AbortSignal) {
      const workspaces = new Set(allowedWorkspaces.map(normalizeClinePath));
      const needle = query.trim().toLowerCase();
      return sessions(await directory(Math.max(NATIVE_HISTORY_LIMIT, limit + offset), signal))
        .filter(item => !workspaces.size || workspaces.has(normalizeClinePath(item.workspace)))
        .filter(item => `${item.name}\n${item.sessionId}\n${item.workspace}`.toLowerCase().includes(needle))
        .slice(offset, offset + limit).map(sessionSummary);
    },
    read,
    async history({ sessionId, cursor, limit }: { sessionId: string; cursor?: string; limit?: number }, signal?: AbortSignal) {
      await read(sessionId, signal);
      const file = path.join(sessionsDir(), sessionId, `${sessionId}.messages.json`);
      let stored: { version?: unknown; sessionId?: unknown; messages?: unknown };
      try { stored = JSON.parse(await fs.readFile(file, { encoding: "utf8", signal })); }
      catch (error) {
        signal?.throwIfAborted();
        throw new Error(`Cline CLI session ${sessionId} has no readable local messages artifact.`, { cause: error });
      }
      if (stored?.version !== 1 || stored.sessionId !== sessionId || !Array.isArray(stored.messages)) {
        throw new Error(`Cline CLI session ${sessionId} has an invalid or mismatched messages artifact.`);
      }
      const end = cursor === undefined ? stored.messages.length : Number(cursor);
      if (!Number.isSafeInteger(end) || end < 0 || end > stored.messages.length) throw new Error("Invalid Cline history cursor.");
      const entries = [];
      let start = end;
      while (start > 0 && entries.length < (limit ?? 50)) {
        const message = stored.messages[--start];
        const role = message?.role;
        if (role !== "user" && role !== "assistant") continue;
        const content = typeof message.content === "string" ? message.content : (Array.isArray(message.content) ? message.content : [])
          .filter((part: { type?: string; text?: string } | null) => part?.type === "text" && typeof part.text === "string")
          .map((part: { text: string }) => part.text).join("\n");
        if (content.trim()) entries.push({ sequence: start + 1, record: { type: "message", role, content } });
      }
      return { source: "cline-cli-messages-artifact", sessionId, entries: entries.reverse(), direction: "older" as const, nextCursor: start > 0 ? String(start) : undefined };
    },
    async send({ threadId, prompt, cwd }: { threadId: string; prompt: string; cwd?: string }, assertAuthorized?: () => void | Promise<void>) {
      let workspace: string;
      try {
        const session = await read(threadId);
        if (!session.cwd || (cwd && normalizeClinePath(cwd) !== normalizeClinePath(session.cwd))) {
          throw new Error(`Cline CLI session ${threadId} does not belong to the requested workspace.`);
        }
        workspace = session.cwd;
      } catch (error) { throw new EndpointDeliveryNotSentError(error); }
      await (options.notify ?? notifyCline)(prompt, { sessionId: threadId, cwd: workspace, assertAuthorized });
      return { threadId, action: "started" as const, openedThread: false, transport: "process" as const, acceptedBy: "cline_cli" };
    }
  };
}
