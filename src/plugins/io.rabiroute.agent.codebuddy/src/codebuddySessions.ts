import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { codebuddyProjectsDir } from "./codebuddyHome.js";

/**
 * CodeBuddy keeps one NDJSON transcript per conversation under
 * `<home>/projects/<workspace-slug>/<sessionId>.jsonl`. The file name is the
 * session identity the CLI accepts for `--resume`/`--session-id`; each record
 * also repeats `sessionId` and `cwd`. Discovery reads those two native fields
 * instead of reconstructing the slug, so mapped drives, UNC paths and non-ASCII
 * directory names resolve exactly as CodeBuddy wrote them.
 *
 * Only a bounded head and tail of every transcript is read. A workspace can hold
 * more than a thousand multi-megabyte histories, so a full parse is not an
 * acceptable scan cost.
 */

const HEAD_BYTES = 8 * 1024;
const TAIL_BYTES = 32 * 1024;
const DEFAULT_MAX_FILES = 2000;
const SESSION_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;

export type CodebuddySessionSummary = Readonly<{
  /** Full opaque native session ID (the CLI `--resume` argument). */
  id: string;
  /** Visible title: CodeBuddy's own `ai-title`, else the first user message. */
  name: string;
  /** Native `cwd` recorded in the transcript. */
  projectPath?: string;
  /** Last record timestamp as ISO-8601. */
  updatedAt?: string;
  /** File modification time as ISO-8601; used for ordering and paging. */
  fileUpdatedAt: string;
  /** True when CodeBuddy has named the conversation itself. */
  titled: boolean;
  transcriptPath: string;
  size: number;
}>;

type TranscriptRecord = Record<string, unknown> & { type?: unknown; timestamp?: unknown; sessionId?: unknown; cwd?: unknown };

function decodeLines(chunk: Buffer): string[] {
  return chunk.toString("utf8").split(/\r?\n/);
}

function parseRecord(line: string): TranscriptRecord | undefined {
  const trimmed = line.trim();
  if (!trimmed.startsWith("{")) return undefined;
  try {
    const value = JSON.parse(trimmed) as unknown;
    return value && typeof value === "object" && !Array.isArray(value) ? value as TranscriptRecord : undefined;
  } catch {
    return undefined;
  }
}

/** Bounded head and tail of one transcript, with partial edge lines dropped. */
export function readTranscriptEdges(filePath: string): { head: string[]; tail: string[]; size: number } | undefined {
  let handle: number | undefined;
  try {
    const stat = fs.statSync(filePath);
    if (!stat.isFile()) return undefined;
    const size = stat.size;
    handle = fs.openSync(filePath, "r");
    const headLength = Math.min(size, HEAD_BYTES);
    const headBuffer = Buffer.alloc(headLength);
    if (headLength > 0) fs.readSync(handle, headBuffer, 0, headLength, 0);
    const tailStart = Math.max(0, size - TAIL_BYTES);
    const tailLength = size - tailStart;
    const tailBuffer = Buffer.alloc(tailLength);
    if (tailLength > 0) fs.readSync(handle, tailBuffer, 0, tailLength, tailStart);
    const headLines = decodeLines(headBuffer);
    const tailLines = decodeLines(tailBuffer);
    // The first tail line is incomplete unless the tail starts exactly at 0.
    if (tailStart > 0) tailLines.shift();
    // The last head line is incomplete when the file continues past the head window.
    if (headLength < size) headLines.pop();
    return { head: headLines, tail: tailLines, size };
  } catch {
    return undefined;
  } finally {
    if (handle !== undefined) {
      try { fs.closeSync(handle); } catch { /* already closed */ }
    }
  }
}

function messageText(record: TranscriptRecord): string | undefined {
  const content = record.content;
  if (!Array.isArray(content)) return undefined;
  const parts: string[] = [];
  for (const block of content) {
    if (!block || typeof block !== "object") continue;
    const item = block as { type?: unknown; text?: unknown };
    if (typeof item.text === "string" && (item.type === "input_text" || item.type === "output_text" || item.type === undefined)) {
      parts.push(item.text);
    }
  }
  const text = parts.join("\n").trim();
  return text || undefined;
}

function titleFromSessionMeta(record: TranscriptRecord): string | undefined {
  const meta = record.meta;
  if (!meta || typeof meta !== "object") return undefined;
  const titles = (meta as Record<string, unknown>)["codebuddy.ai/sessionTitle"];
  if (!Array.isArray(titles)) return undefined;
  for (let index = titles.length - 1; index >= 0; index -= 1) {
    const item = titles[index];
    if (item && typeof item === "object" && typeof (item as { aiTitle?: unknown }).aiTitle === "string") {
      const value = ((item as { aiTitle: string }).aiTitle).trim();
      if (value) return value;
    }
  }
  return undefined;
}

/** One pass over the bounded edges: identity, cwd, title, last time. */
export function readCodebuddySession(filePath: string): CodebuddySessionSummary | undefined {
  const edges = readTranscriptEdges(filePath);
  if (!edges) return undefined;
  const fileName = path.basename(filePath, ".jsonl");
  let id = SESSION_ID_PATTERN.test(fileName) ? fileName : undefined;
  let projectPath: string | undefined;
  let firstUserText: string | undefined;
  let sessionMetaTitle: string | undefined;
  let aiTitle: string | undefined;
  let lastTimestamp = 0;
  let records = 0;

  for (const line of edges.head) {
    const record = parseRecord(line);
    if (!record) continue;
    records += 1;
    if (typeof record.sessionId === "string" && SESSION_ID_PATTERN.test(record.sessionId)) id = record.sessionId;
    if (typeof record.cwd === "string" && record.cwd.trim()) projectPath = record.cwd;
    if (typeof record.timestamp === "number" && record.timestamp > lastTimestamp) lastTimestamp = record.timestamp;
    if (!firstUserText && record.type === "message" && record.role === "user") firstUserText = messageText(record);
    if (!aiTitle && record.type === "ai-title" && typeof record.aiTitle === "string") aiTitle = record.aiTitle.trim();
  }
  for (let index = edges.tail.length - 1; index >= 0; index -= 1) {
    const record = parseRecord(edges.tail[index] as string);
    if (!record) continue;
    records += 1;
    if (typeof record.timestamp === "number" && record.timestamp > lastTimestamp) lastTimestamp = record.timestamp;
    if (!projectPath && typeof record.cwd === "string" && record.cwd.trim()) projectPath = record.cwd;
    if (!sessionMetaTitle) sessionMetaTitle = titleFromSessionMeta(record);
    if (!aiTitle && record.type === "ai-title" && typeof record.aiTitle === "string") aiTitle = record.aiTitle.trim();
    // The tail is scanned backwards, so the first non-meta record carries the
    // newest message role; nothing else is needed from it.
  }
  // Forward pass over the tail keeps the newest `ai-title` authoritative.
  for (const line of edges.tail) {
    const record = parseRecord(line);
    if (record?.type === "ai-title" && typeof record.aiTitle === "string") aiTitle = record.aiTitle.trim();
  }
  // A zero-byte or unparseable file is not a conversation, even when its name
  // looks like a session ID: interrupted CLI runs leave those behind.
  if (!id || records === 0) return undefined;
  let fileUpdatedAt = new Date(0).toISOString();
  try { fileUpdatedAt = fs.statSync(filePath).mtime.toISOString(); } catch { /* keep epoch */ }
  const name = sessionMetaTitle || aiTitle || firstUserText?.replace(/\s+/g, " ").slice(0, 60)
    || `CodeBuddy ${id.slice(0, 8)}`;
  return Object.freeze({
    id,
    name,
    ...(projectPath ? { projectPath } : {}),
    ...(lastTimestamp ? { updatedAt: new Date(lastTimestamp).toISOString() } : {}),
    fileUpdatedAt,
    titled: Boolean(sessionMetaTitle || aiTitle),
    transcriptPath: filePath,
    size: edges.size
  });
}

function listTranscriptFiles(home: string, maxFiles: number): Array<{ filePath: string; mtimeMs: number }> {
  const root = codebuddyProjectsDir(home);
  let projectDirectories: fs.Dirent[];
  try {
    projectDirectories = fs.readdirSync(root, { withFileTypes: true });
  } catch {
    return [];
  }
  const files: Array<{ filePath: string; mtimeMs: number }> = [];
  for (const directory of projectDirectories) {
    if (!directory.isDirectory()) continue;
    const directoryPath = path.join(root, directory.name);
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(directoryPath, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (!entry.isFile() || !entry.name.endsWith(".jsonl")) continue;
      const filePath = path.join(directoryPath, entry.name);
      try {
        const stat = fs.statSync(filePath);
        if (stat.size === 0) continue;
        files.push({ filePath, mtimeMs: stat.mtimeMs });
      } catch {
        // A transcript removed between listing and stat is simply absent.
      }
    }
  }
  files.sort((left, right) => right.mtimeMs - left.mtimeMs);
  return files.slice(0, Math.max(1, maxFiles));
}

/** Yield between transcript batches so a large profile cannot starve Manager requests. */
export async function readCodebuddyDirectory(home: string, limit: number, signal?: AbortSignal) {
  const files = listTranscriptFiles(home, limit + 1);
  const sessions: CodebuddySessionSummary[] = [];
  for (const [index, file] of files.slice(0, limit).entries()) {
    if (index % 8 === 0) await new Promise<void>(resolve => setImmediate(resolve));
    signal?.throwIfAborted();
    const session = readCodebuddySession(file.filePath);
    if (session) sessions.push(session);
  }
  return { sessions, complete: files.length <= limit };
}

export type CodebuddySessionListing = Readonly<{
  sessions: CodebuddySessionSummary[];
  /** Total transcripts found before the parse cap. */
  totalFiles: number;
  truncated: boolean;
  projects: string[];
}>;

/**
 * Discovery is read-only: it never creates a session, never starts a turn and
 * never rewrites a transcript.
 */
export function listCodebuddySessions(home: string, options: { maxFiles?: number } = {}): CodebuddySessionListing {
  const maxFiles = Math.max(1, Math.min(5000, Math.floor(options.maxFiles ?? DEFAULT_MAX_FILES)));
  const files = listTranscriptFiles(home, maxFiles);
  const sessions: CodebuddySessionSummary[] = [];
  const projects = new Set<string>();
  for (const file of files) {
    const summary = readCodebuddySession(file.filePath);
    if (!summary) continue;
    sessions.push(summary);
    if (summary.projectPath) projects.add(summary.projectPath);
  }
  sessions.sort((left, right) => (right.updatedAt ?? right.fileUpdatedAt).localeCompare(left.updatedAt ?? left.fileUpdatedAt));
  return Object.freeze({
    sessions,
    totalFiles: files.length,
    truncated: files.length >= maxFiles,
    projects: [...projects]
  });
}

export function isCodebuddySessionId(value: string | undefined): boolean {
  return Boolean(value && SESSION_ID_PATTERN.test(value.trim()));
}

/** Locate one transcript by exact native session ID, across every workspace. */
export function findCodebuddySession(home: string, sessionId: string): CodebuddySessionSummary | undefined {
  const id = sessionId.trim();
  if (!isCodebuddySessionId(id)) return undefined;
  const root = codebuddyProjectsDir(home);
  let projectDirectories: fs.Dirent[];
  try {
    projectDirectories = fs.readdirSync(root, { withFileTypes: true });
  } catch {
    return undefined;
  }
  for (const directory of projectDirectories) {
    if (!directory.isDirectory()) continue;
    const filePath = path.join(root, directory.name, `${id}.jsonl`);
    if (!fs.existsSync(filePath)) continue;
    const summary = readCodebuddySession(filePath);
    if (summary?.id === id) return summary;
  }
  return undefined;
}

export function normalizeWorkspacePath(value: string | undefined): string {
  if (!value) return "";
  const normalized = path.resolve(value).replace(/\\/g, "/").replace(/\/+$/, "");
  return process.platform === "win32" ? normalized.toLowerCase() : normalized;
}

export function sameWorkspace(left: string | undefined, right: string | undefined): boolean {
  const a = normalizeWorkspacePath(left);
  const b = normalizeWorkspacePath(right);
  return Boolean(a && b && a === b);
}

/**
 * A name lookup never guesses: it requires the configured name and workspace and
 * returns the newest match, so a retry binds the same conversation.
 */
export function findCodebuddySessionByName(
  sessions: readonly CodebuddySessionSummary[],
  name: string,
  workspace: string | undefined
): CodebuddySessionSummary | undefined {
  const wanted = name.trim();
  if (!wanted) return undefined;
  const matches = sessions.filter(session => session.name === wanted
    && (!workspace || !session.projectPath || sameWorkspace(session.projectPath, workspace)));
  if (matches.length <= 1) return matches[0];
  const sorted = [...matches].sort((left, right) => (right.updatedAt ?? right.fileUpdatedAt).localeCompare(left.updatedAt ?? left.fileUpdatedAt));
  return sorted[0];
}

/**
 * Deterministic session identity for a named binding, so concurrent or repeated
 * creates land on the same conversation instead of a duplicate.
 */
export function codebuddySessionIdFor(name: string, workspace: string | undefined): string {
  const digest = createHash("sha256")
    .update("codebuddy\0")
    .update(name.trim())
    .update("\0")
    .update(normalizeWorkspacePath(workspace))
    .digest("hex")
    .slice(0, 20);
  return `rabi-${digest}`;
}

/** Total records in a transcript; used to prove a delivery appended to it. */
export function countTranscriptRecords(filePath: string): number {
  try {
    const stat = fs.statSync(filePath);
    if (!stat.isFile() || stat.size === 0) return 0;
    let handle: number | undefined;
    try {
      handle = fs.openSync(filePath, "r");
      const buffer = Buffer.alloc(1024 * 1024);
      let lineFeeds = 0;
      let position = 0;
      let bytes = 0;
      for (;;) {
        bytes = fs.readSync(handle, buffer, 0, buffer.length, position);
        if (bytes <= 0) break;
        for (let index = 0; index < bytes; index += 1) if (buffer[index] === 0x0a) lineFeeds += 1;
        position += bytes;
      }
      // A trailing newline already counted the final record.
      const lastByte = Buffer.alloc(1);
      fs.readSync(handle, lastByte, 0, 1, Math.max(0, position - 1));
      return lastByte[0] === 0x0a ? lineFeeds : lineFeeds + 1;
    } finally {
      if (handle !== undefined) fs.closeSync(handle);
    }
  } catch {
    return 0;
  }
}

export type CodebuddyDeliveryObservation = Readonly<{
  /** True when the delivered text is present as a user record in the transcript. */
  observed: boolean;
  recordCount: number;
  /** Assistant text written after the matched user record, when present. */
  replyText?: string;
  /** Native provider error text recorded for that turn, when present. */
  errorText?: string;
  errorCode?: number;
  status?: string;
}>;

function recordError(record: TranscriptRecord): { message?: string; code?: number } {
  const providerData = record.providerData;
  if (!providerData || typeof providerData !== "object") return {};
  const error = (providerData as Record<string, unknown>).error;
  if (!error || typeof error !== "object") return {};
  const detail = error as { message?: unknown; status?: unknown; code?: unknown };
  const code = typeof detail.code === "number" ? detail.code : typeof detail.status === "number" ? detail.status : undefined;
  return { ...(typeof detail.message === "string" ? { message: detail.message } : {}), ...(code === undefined ? {} : { code }) };
}

/**
 * Read the owner's own record of the turn after the CLI process exits. The
 * transcript is the durable receipt: the message text proves acceptance, and the
 * following assistant record carries either the reply or the native error.
 */
export function observeCodebuddyDelivery(
  transcriptPath: string,
  message: string,
  previousRecordCount: number
): CodebuddyDeliveryObservation {
  const recordCount = countTranscriptRecords(transcriptPath);
  const probe = message.trim().slice(0, 200);
  if (!probe) return { observed: false, recordCount };
  let lines: string[];
  try {
    lines = fs.readFileSync(transcriptPath, "utf8").split(/\r?\n/);
  } catch {
    return { observed: false, recordCount };
  }
  let matchedIndex = -1;
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    const record = parseRecord(lines[index] as string);
    if (!record || record.type !== "message" || record.role !== "user") continue;
    const text = messageText(record)?.trim();
    if (text && text.slice(0, probe.length) === probe) {
      matchedIndex = index;
      break;
    }
  }
  if (matchedIndex < 0) return { observed: false, recordCount };
  for (let index = matchedIndex + 1; index < lines.length; index += 1) {
    const record = parseRecord(lines[index] as string);
    if (!record || record.type !== "message" || record.role !== "assistant") continue;
    const error = recordError(record);
    return {
      observed: true,
      recordCount,
      ...(typeof record.status === "string" ? { status: record.status } : {}),
      ...(messageText(record) ? { replyText: messageText(record) } : {}),
      ...(error.message ? { errorText: error.message } : {}),
      ...(error.code === undefined ? {} : { errorCode: error.code })
    };
  }
  // The user record landed but the turn produced no assistant record yet.
  return { observed: recordCount > previousRecordCount, recordCount };
}
