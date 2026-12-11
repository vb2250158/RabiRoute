import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import type { DatabaseSync } from "node:sqlite";
import type { AgentThreadSummary } from "@rabiroute/host-api/agentThreads";
import { filterNativeAgentThreads, pageNativeAgentThreadMessages, type AgentOwnedManager } from "@rabiroute/host-api/agentAdapters/managerNativeOperations";
import { notifyCursorCli } from "./cursorCli.js";
import { isCursorChatId, normalizeCursorWorkspace } from "./cursorCliDiscovery.js";

const require = createRequire(import.meta.url);

function sessionRoot() {
  return process.env.CURSOR_CONFIG_DIR?.trim() || (process.env.XDG_CONFIG_HOME?.trim()
    ? path.join(process.env.XDG_CONFIG_HOME.trim(), "cursor") : path.join(os.homedir(), ".cursor"));
}

function directories(directory: string): string[] {
  try { return fs.readdirSync(directory, { withFileTypes: true }).filter(entry => entry.isDirectory()).map(entry => entry.name); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return []; throw error; }
}

function workspaceHashes(cwd: string): string[] {
  if (!cwd || !path.isAbsolute(cwd)) return [];
  let physical = path.resolve(cwd);
  try { physical = fs.realpathSync.native(physical); } catch { /* Missing directories can still own old history metadata. */ }
  return [...new Set([path.resolve(cwd), physical])].map(value => createHash("md5").update(value).digest("hex"));
}

function readCursorMetadata(file: string, id: string): AgentThreadSummary | undefined {
  if (!fs.existsSync(file)) return;
  let database: DatabaseSync | undefined;
  try {
    const { DatabaseSync } = require("node:sqlite") as typeof import("node:sqlite");
    database = new DatabaseSync(file, { readOnly: true });
    const raw = database.prepare("SELECT value FROM meta WHERE key = ?").get("0")?.value;
    if (typeof raw !== "string" || !/^(?:[a-f0-9]{2})+$/i.test(raw)) return;
    const metadata = JSON.parse(Buffer.from(raw, "hex").toString("utf8"));
    if (metadata?.agentId !== id) return;
    const updatedAt = fs.statSync(file).mtime.toISOString();
    return { id, title: typeof metadata.name === "string" && metadata.name.trim() ? metadata.name : id, updatedAt };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ERR_UNKNOWN_BUILTIN_MODULE") {
      throw new Error("Cursor native session listing needs the SQLite support of the RabiRoute runtime.");
    }
    return;
  } finally { database?.close(); }
}

/** Cursor's CLI persists per-chat stores under the hash of its workspace; the adapter's delivery ledger is separate. */
export function listCursorNativeThreads(configRoot: string, workspaces: readonly string[]) {
  const workspaceByHash = new Map<string, string>();
  for (const cwd of workspaces) {
    for (const hash of workspaceHashes(cwd)) workspaceByHash.set(hash, cwd);
  }
  const chats = path.join(configRoot, "chats");
  return directories(chats).filter(hash => /^[a-f0-9]{32}$/.test(hash)).flatMap(hash => directories(path.join(chats, hash)).flatMap(id => {
    if (!isCursorChatId(id)) return [];
    const summary = readCursorMetadata(path.join(chats, hash, id, "store.db"), id);
    return summary ? [{ summary: { ...summary, cwd: workspaceByHash.get(hash) }, hash }] : [];
  }));
}

async function findCursorTranscript(id: string, roots: readonly string[]) {
  const matches = new Set<string>();
  for (const root of roots) {
    const projects = path.join(root, "projects");
    for (const project of directories(projects)) {
      const transcripts = path.join(projects, project, "agent-transcripts");
      for (const file of [path.join(transcripts, id, `${id}.jsonl`), path.join(transcripts, `${id}.jsonl`)]) {
        try {
          if ((await fsp.lstat(file)).isFile()) matches.add(await fsp.realpath(file));
        } catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
      }
    }
  }
  if (matches.size !== 1) throw new Error("Cursor Agent CLI has no unambiguous readable transcript for this local session.");
  return [...matches][0];
}

export async function readCursorNativeMessages(id: string, roots: readonly string[], signal?: AbortSignal) {
  if (!isCursorChatId(id) || id.trim() !== id) throw new Error("Cursor Agent CLI requires the original full chat ID.");
  const text = await fsp.readFile(await findCursorTranscript(id, roots), { encoding: "utf8", signal });
  const lines = text.split(/\r?\n/);
  return lines.flatMap((line, index) => {
    if (!line.trim()) return [];
    let row;
    try { row = JSON.parse(line); }
    catch {
      if (index === lines.length - 1) return [];
      throw new Error("Cursor Agent CLI native history contains an unreadable record.");
    }
    const role = row?.role ?? row?.message?.role;
    if (role !== "user" && role !== "assistant") return [];
    const parts = row?.message?.content ?? row?.content;
    const content = typeof parts === "string" ? parts : Array.isArray(parts)
      ? parts.filter(part => part?.type === "text" && typeof part.text === "string").map(part => part.text).join("\n") : "";
    if (!content.trim()) return [];
    return [{ sequence: index + 1, record: { type: "message" as const, role: role as "user" | "assistant", content, timestamp: typeof row.timestamp === "string" ? row.timestamp : undefined } }];
  });
}

/** Headless Cursor prints the final result as JSON or the last record in stream-json. */
export function confirmCursorNativeResult(stdout: string, threadId: string): string | undefined {
  let records: any[];
  try { records = [JSON.parse(stdout)]; }
  catch {
    records = stdout.split(/\r?\n/).flatMap(line => {
      if (!line.trim()) return [];
      try { return [JSON.parse(line)]; } catch { return []; }
    });
  }
  const result = records.reverse().find(record => record?.type === "result");
  if (result?.session_id !== threadId || result?.subtype !== "success" || result.is_error === true) {
    throw Object.assign(new Error("Cursor Agent CLI did not confirm success for the requested session. Check the original chat."), {
      code: "AGENT_DELIVERY_UNCONFIRMED", sessionId: threadId
    });
  }
  return typeof result.request_id === "string" ? result.request_id : undefined;
}

export function createCursorNativeThreadOperations(readOnly: () => boolean, knownWorkspaces: () => readonly string[]): AgentOwnedManager["operations"] {
  const list = (extras: readonly string[] = []) => {
    const records = listCursorNativeThreads(sessionRoot(), [...knownWorkspaces(), ...extras]);
    const counts = new Map<string, number>();
    for (const { summary } of records) counts.set(summary.id, (counts.get(summary.id) ?? 0) + 1);
    return records.filter(({ summary }) => counts.get(summary.id) === 1);
  };
  const find = (id: string, extras?: readonly string[]) => list(extras).find(thread => thread.summary.id === id);
  return {
    "threads.list": input => filterNativeAgentThreads(list(input.allowedWorkspaces).map(thread => thread.summary), input),
    "threads.read": ({ threadId }) => find(threadId)?.summary,
    "threads.history": async ({ sessionId, cursor, limit }, invocation) => {
      if (!find(sessionId)) throw Object.assign(new Error("Cursor Agent CLI native session is unavailable."), { statusCode: 404 });
      const roots = [...new Set([sessionRoot(), path.join(os.homedir(), ".cursor")])];
      const entries = await readCursorNativeMessages(sessionId, roots, invocation?.signal);
      return pageNativeAgentThreadMessages(sessionId, "cursor-agent-native-transcript", entries, { cursor, limit });
    },
    "threads.send": async ({ threadId, prompt, cwd, imagePaths }, invocation) => {
      if (imagePaths?.length) throw new Error("Cursor Agent CLI session delivery currently accepts text.");
      const assertTarget = () => {
        invocation?.signal?.throwIfAborted();
        invocation?.assertCurrent?.();
        if (readOnly()) throw new Error("Manager is read-only.");
        const thread = find(threadId, [cwd]);
        if (!thread || !workspaceHashes(cwd).includes(thread.hash) || normalizeCursorWorkspace(thread.summary.cwd) !== normalizeCursorWorkspace(cwd)) {
          throw new Error("Cursor Agent CLI did not find this native session in the selected workspace.");
        }
      };
      assertTarget();
      let nativeReceiptId: string | undefined;
      await notifyCursorCli(prompt, { chatId: threadId, workspace: cwd, confirmOutput: stdout => {
        nativeReceiptId = confirmCursorNativeResult(stdout, threadId);
      } }, assertTarget);
      return { threadId, nativeReceiptId, acceptedBy: "cursor_agent_cli", transport: "process" as const };
    }
  };
}
