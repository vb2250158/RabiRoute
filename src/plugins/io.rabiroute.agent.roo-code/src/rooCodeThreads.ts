import fs from "node:fs/promises";
import path from "node:path";
import { EndpointDeliveryNotSentError } from "@rabiroute/host-api/agentRequests/deliveryFailure";
import { notifyRooCode } from "./rooCodeCli.js";
import { resolveRooCodeCliTasksDir } from "./rooCodeDiscovery.js";
import { isRooCodeSessionId, normalizeRooCodePath, parseRooCodeSessionsJson } from "./rooCodeSessions.js";

const USER_MESSAGES = new Set(["task", "user_feedback"]);
const ASSISTANT_MESSAGES = new Set(["text", "completion_result", "followup"]);

async function optionalJson(file: string): Promise<unknown> {
  try { return JSON.parse(await fs.readFile(file, "utf8")); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined; throw error; }
}

function parseTasks(rows: unknown[]) {
  return parseRooCodeSessionsJson(JSON.stringify({ sessions: rows }))!.records.filter(task => isRooCodeSessionId(task.sessionId));
}

export function createRooCodeThreads(options: { tasksDir?: string; notify?: typeof notifyRooCode } = {}) {
  const tasksDir = () => options.tasksDir ?? resolveRooCodeCliTasksDir(process.env);
  async function read(threadId: string, root = tasksDir()) {
    if (!isRooCodeSessionId(threadId)) throw new Error("An exact Roo Code CLI task UUID is required.");
    const item = await optionalJson(path.join(root, threadId, "history_item.json"));
    const indexed = item === undefined ? await optionalJson(path.join(root, "_index.json")) as { entries?: unknown[] } | undefined : undefined;
    const task = parseTasks(item !== undefined ? [item] : Array.isArray(indexed?.entries) ? indexed.entries : [])
      .find(entry => entry.sessionId === threadId);
    if (!task) throw new Error(`Roo Code CLI task ${threadId} was not found in its native task store.`);
    return { id: task.sessionId, title: task.name || task.sessionId, cwd: task.workspace, updatedAt: task.updatedAt, status: task.status };
  }

  return {
    async list({ query, limit, offset, allowedWorkspaces }: { query: string; limit: number; offset: number; allowedWorkspaces: string[] }) {
      const root = tasksDir();
      const indexed = await optionalJson(path.join(root, "_index.json")) as { entries?: unknown[] } | undefined;
      const tasks = new Map(parseTasks(Array.isArray(indexed?.entries) ? indexed.entries : []).map(item => [item.sessionId, item]));
      const dirs = await fs.readdir(root, { withFileTypes: true });
      for (const dir of dirs) {
        if (!dir.isDirectory() || !isRooCodeSessionId(dir.name) || tasks.has(dir.name)) continue;
        const task = parseTasks([await optionalJson(path.join(root, dir.name, "history_item.json"))])[0];
        if (task?.sessionId === dir.name) tasks.set(task.sessionId, task);
      }
      const needle = query.trim().toLowerCase();
      const workspaces = new Set(allowedWorkspaces.map(normalizeRooCodePath));
      return [...tasks.values()].filter(task => !workspaces.size || workspaces.has(normalizeRooCodePath(task.workspace)))
        .filter(task => `${task.sessionId}\n${task.name}\n${task.workspace}`.toLowerCase().includes(needle))
        .sort((a, b) => b.updatedAtMs - a.updatedAtMs).slice(offset, offset + limit)
        .map(task => ({ id: task.sessionId, title: task.name || task.sessionId, cwd: task.workspace, updatedAt: task.updatedAt, status: task.status }));
    },
    read,
    async history({ sessionId, cursor, limit }: { sessionId: string; cursor?: string; limit?: number }) {
      const root = tasksDir();
      await read(sessionId, root);
      const messages = await optionalJson(path.join(root, sessionId, "ui_messages.json"));
      if (!Array.isArray(messages)) throw new Error(`Roo Code CLI task ${sessionId} has no readable native UI transcript.`);
      const end = cursor === undefined ? messages.length : Number(cursor);
      if (!Number.isSafeInteger(end) || end < 0 || end > messages.length) throw new Error("Invalid Roo Code history cursor.");
      const entries = [];
      let start = end;
      while (start > 0 && entries.length < (limit ?? 50)) {
        const message = messages[--start];
        const kind = message?.type === "say" ? message.say : message?.type === "ask" ? message.ask : undefined;
        const role = USER_MESSAGES.has(kind) ? "user" : ASSISTANT_MESSAGES.has(kind) ? "assistant" : undefined;
        if (!role || typeof message.text !== "string" || !message.text.trim()) continue;
        const time = new Date(message.ts);
        entries.push({ sequence: start + 1, record: { type: "message", role, content: message.text,
          timestamp: Number.isFinite(time.getTime()) ? time.toISOString() : undefined } });
      }
      return { source: "roo-code-cli-ui-transcript", sessionId, entries: entries.reverse(), direction: "older" as const, nextCursor: start > 0 ? String(start) : undefined };
    },
    async send({ threadId, prompt, cwd }: { threadId: string; prompt: string; cwd?: string }, assertAuthorized?: () => void | Promise<void>) {
      let workspace: string;
      try {
        const task = await read(threadId);
        if (!task.cwd || (cwd && normalizeRooCodePath(cwd) !== normalizeRooCodePath(task.cwd))) {
          throw new Error(`Roo Code CLI task ${threadId} does not belong to the requested workspace.`);
        }
        workspace = task.cwd;
        await assertAuthorized?.();
      } catch (error) { throw new EndpointDeliveryNotSentError(error); }
      await (options.notify ?? notifyRooCode)(prompt, { sessionId: threadId, sessionReason: "id", workspace });
      return { threadId, action: "started" as const, openedThread: false, transport: "process" as const, acceptedBy: "roo_code_cli" };
    }
  };
}
