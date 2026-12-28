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

function transcriptEdges(head: Buffer, tail: Buffer, size: number) {
  const headLines = decodeLines(head);
  const tailLines = decodeLines(tail);
  // Drop partial lines at the two inner edges of a bounded read.
  if (tail.length < size) tailLines.shift();
  if (head.length < size) headLines.pop();
  return { head: headLines, tail: tailLines, size };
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
    return transcriptEdges(headBuffer, tailBuffer, size);
  } catch {
    return undefined;
  } finally {
    if (handle !== undefined) {
      try { fs.closeSync(handle); } catch { /* already closed */ }
    }
  }
}

export function codebuddyMessageText(record: TranscriptRecord): string | undefined {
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
  let fileUpdatedAt = new Date(0).toISOString();
  try { fileUpdatedAt = fs.statSync(filePath).mtime.toISOString(); } catch { /* keep epoch */ }
  return summarizeTranscript(filePath, edges, fileUpdatedAt);
}

function summarizeTranscript(filePath: string, edges: ReturnType<typeof transcriptEdges>, fileUpdatedAt: string): CodebuddySessionSummary | undefined {
  const fileName = path.basename(filePath, ".jsonl");
  const id = SESSION_ID_PATTERN.test(fileName) ? fileName : undefined;
  if (!id) return undefined;
  const ownRecord = (line: string) => {
    const record = parseRecord(line);
    return record && (record.sessionId === undefined || record.sessionId === id) ? record : undefined;
  };
  let projectPath: string | undefined;
  let firstUserText: string | undefined;
  let sessionMetaTitle: string | undefined;
  let aiTitle: string | undefined;
  let lastTimestamp = 0;
  let records = 0;

  for (const line of edges.head) {
    const record = ownRecord(line);
    if (!record) continue;
    records += 1;
    if (typeof record.cwd === "string" && record.cwd.trim()) projectPath = record.cwd;
    if (typeof record.timestamp === "number" && record.timestamp > lastTimestamp) lastTimestamp = record.timestamp;
    if (!firstUserText && record.type === "message" && record.role === "user") firstUserText = codebuddyMessageText(record);
    if (!aiTitle && record.type === "ai-title" && typeof record.aiTitle === "string") aiTitle = record.aiTitle.trim();
  }
  for (let index = edges.tail.length - 1; index >= 0; index -= 1) {
    const record = ownRecord(edges.tail[index] as string);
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
    const record = ownRecord(line);
    if (record?.type === "ai-title" && typeof record.aiTitle === "string") aiTitle = record.aiTitle.trim();
  }
  // A zero-byte or unparseable file is not a conversation, even when its name
  // looks like a session ID: interrupted CLI runs leave those behind.
  if (records === 0) return undefined;
  const name = sessionMetaTitle || aiTitle || firstUserText?.replace(/\s+/g, " ").slice(0, 60)
    || `CodeBuddy ${id.slice(0, 8)}`;
  return Object.freeze({
    id,
    name,
    ...(projectPath ? { projectPath } : {}),
    ...(lastTimestamp && Number.isFinite(new Date(lastTimestamp).getTime()) ? { updatedAt: new Date(lastTimestamp).toISOString() } : {}),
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

// Manager queries share the process with the relay. Keep at most two filesystem
// operations outstanding across callers, even if an aborted syscall is still pending.
const MAX_DIRECTORY_SCANS = 2;
let activeScans = 0;
const waitingScans = new Set<() => void>();

function runDirectoryScan<T>(signal: AbortSignal | undefined, scan: () => Promise<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    signal?.throwIfAborted();
    const abort = () => {
      waitingScans.delete(start);
      reject(signal?.reason);
    };
    const start = () => {
      waitingScans.delete(start);
      activeScans++;
      void scan().finally(() => {
        signal?.removeEventListener("abort", abort);
        activeScans--;
        waitingScans.values().next().value?.();
      }).then(resolve, reject);
    };
    signal?.addEventListener("abort", abort, { once: true });
    if (activeScans < MAX_DIRECTORY_SCANS) start();
    else waitingScans.add(start);
  });
}

type DirectoryTranscript = { filePath: string; mtimeMs: number; dev: number; ino: number };

async function directoryTranscripts(home: string, signal?: AbortSignal) {
  const root = codebuddyProjectsDir(home);
  const files: DirectoryTranscript[] = [];
  // Only a missing store confirms an empty inventory. A failed scan lets the Host
  // mark this source unavailable while retaining its last successful snapshot.
  const directories = await fs.promises.readdir(root, { withFileTypes: true }).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return [];
    throw error;
  });
  signal?.throwIfAborted();
  let readableProject = false;
  let projectError: NodeJS.ErrnoException | undefined;
  for (const directory of directories) {
    if (!directory.isDirectory()) continue;
    const directoryPath = path.join(root, directory.name);
    const entries = await fs.promises.readdir(directoryPath, { withFileTypes: true }).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "ENOENT") projectError ??= error;
      return undefined;
    });
    signal?.throwIfAborted();
    if (!entries) continue;
    readableProject = true;
    for (const entry of entries) {
      if (!entry.isFile() || !entry.name.endsWith(".jsonl")) continue;
      const filePath = path.join(directoryPath, entry.name);
      const stat = await fs.promises.lstat(filePath).catch(() => undefined);
      signal?.throwIfAborted();
      if (!stat?.isFile() || !stat.size) continue;
      files.push({ filePath, mtimeMs: stat.mtimeMs, dev: stat.dev, ino: stat.ino });
    }
  }
  if (!readableProject && projectError) throw projectError;
  return files.sort((left, right) => right.mtimeMs - left.mtimeMs);
}

async function readDirectoryTranscript(file: DirectoryTranscript, signal?: AbortSignal) {
  const handle = await fs.promises.open(file.filePath, "r");
  try {
    signal?.throwIfAborted();
    const { size, dev, ino, mtime } = await handle.stat();
    signal?.throwIfAborted();
    if (!size || dev !== file.dev || ino !== file.ino) return undefined;
    // One read covers both edges of a short transcript. Never read the middle of a long one.
    const first = Buffer.alloc(size <= HEAD_BYTES + TAIL_BYTES ? size : HEAD_BYTES);
    if ((await handle.read(first, 0, first.length, 0)).bytesRead !== first.length) return undefined;
    signal?.throwIfAborted();
    const tail = first.length === size ? first.subarray(-TAIL_BYTES) : Buffer.alloc(TAIL_BYTES);
    if (first.length !== size && (await handle.read(tail, 0, tail.length, size - tail.length)).bytesRead !== tail.length) return undefined;
    signal?.throwIfAborted();
    const edges = transcriptEdges(first.subarray(0, HEAD_BYTES), tail, size);
    return summarizeTranscript(file.filePath, edges, mtime.toISOString());
  } finally {
    await handle.close();
  }
}

/** Read a filtered page and one matching lookahead in native file order. */
export function readCodebuddyDirectory(home: string, limit: number, signal?: AbortSignal, offset = 0,
  accept?: (session: CodebuddySessionSummary) => boolean) {
  return runDirectoryScan(signal, () => scanDirectory(home, limit, signal, offset, accept));
}

async function scanDirectory(home: string, limit: number, signal: AbortSignal | undefined, offset: number,
  accept?: (session: CodebuddySessionSummary) => boolean) {
  const files = await directoryTranscripts(home, signal);
  const sessions: CodebuddySessionSummary[] = [];
  let matched = 0;
  for (const file of files) {
    signal?.throwIfAborted();
    // Isolate a failed open, read or close to this transcript. Cancellation still ends the page.
    const session = await readDirectoryTranscript(file, signal).catch(() => undefined);
    signal?.throwIfAborted();
    if (!session || session.id !== path.basename(file.filePath, ".jsonl") || (accept && !accept(session))) continue;
    if (matched++ < offset) continue;
    if (sessions.length === limit) return { sessions, complete: false };
    sessions.push(session);
  }
  return { sessions, complete: true };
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
  if (!isCodebuddySessionId(id) || (process.platform === "win32" && id.includes(":"))) return undefined;
  const root = codebuddyProjectsDir(home);
  let projectDirectories: fs.Dirent[];
  try {
    projectDirectories = fs.readdirSync(root, { withFileTypes: true });
  } catch {
    return undefined;
  }
  let found: CodebuddySessionSummary | undefined;
  for (const directory of projectDirectories) {
    if (!directory.isDirectory()) continue;
    const filePath = path.join(root, directory.name, `${id}.jsonl`);
    if (!fs.lstatSync(filePath, { throwIfNoEntry: false })?.isFile()) continue;
    const summary = readCodebuddySession(filePath);
    if (summary?.id !== id) continue;
    if (found) throw new Error("多个 CodeBuddy 工作区含有同一会话 ID，请先核对原会话。");
    found = summary;
  }
  return found;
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

/** Keep the original file identity and a small boundary sample in memory until the CLI exits. */
export function markCodebuddyTranscript(filePath: string) {
  const handle = fs.openSync(filePath, "r");
  try {
    const { dev, ino, size } = fs.fstatSync(handle);
    const boundary = Buffer.alloc(Math.min(size, 512));
    if (fs.readSync(handle, boundary, 0, boundary.length, size - boundary.length) !== boundary.length) {
      throw new Error("CodeBuddy 原会话记录已变化，请刷新后再发送。");
    }
    return { dev, ino, size, boundary };
  } finally { fs.closeSync(handle); }
}

export type CodebuddyDeliveryObservation = Readonly<{
  /** True when the delivered text is present as a user record in the transcript. */
  observed: boolean;
  nativeReceiptId?: string;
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
export async function observeCodebuddyDelivery(
  transcriptPath: string,
  message: string,
  before?: ReturnType<typeof markCodebuddyTranscript>
): Promise<CodebuddyDeliveryObservation> {
  let recordCount = 0;
  const probe = message.trim();
  const sessionId = path.basename(transcriptPath, ".jsonl");
  if (!probe) return { observed: false, recordCount };
  const appended: Buffer[] = [];
  const start = before?.size ?? 0;
  try {
    const handle = await fs.promises.open(transcriptPath, "r");
    try {
      const { dev, ino, size } = await handle.stat();
      if (before) {
        if (before.dev !== dev || before.ino !== ino || size <= start) return { observed: false, recordCount };
        const sample = Buffer.alloc(before.boundary.length);
        const { bytesRead } = await handle.read(sample, 0, sample.length, start - sample.length);
        if (bytesRead !== sample.length || !sample.equals(before.boundary)) return { observed: false, recordCount };
      }
      if (!size) return { observed: false, recordCount };
      // Keep the diagnostic record total without decoding or retaining the previous conversation.
      let position = 0;
      let lastByte = 0;
      for await (const chunk of handle.createReadStream({ autoClose: false, start: 0, end: size - 1 })) {
        const bytes = chunk as Buffer;
        for (let i = bytes.indexOf(10); i >= 0; i = bytes.indexOf(10, i + 1)) recordCount++;
        if (position + bytes.length > start) appended.push(bytes.subarray(Math.max(0, start - position)));
        position += bytes.length;
        lastByte = bytes[bytes.length - 1];
      }
      if (position !== size) return { observed: false, recordCount };
      if (lastByte !== 10) recordCount++;
    } finally { await handle.close(); }
  } catch {
    return { observed: false, recordCount };
  }
  const lines = decodeLines(Buffer.concat(appended));
  if (before?.size && before.boundary.at(-1) !== 10) lines.shift();
  let matchedIndex = -1;
  let nativeReceiptId: string | undefined;
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    const record = parseRecord(lines[index] as string);
    if (!record || record.type !== "message" || record.role !== "user") continue;
    if (record.sessionId !== undefined && record.sessionId !== sessionId) continue;
    if (codebuddyMessageText(record)?.trim() === probe) {
      matchedIndex = index;
      if (typeof record.id === "string" && record.id.trim()) nativeReceiptId = record.id;
      break;
    }
  }
  if (matchedIndex < 0) return { observed: false, recordCount };
  for (let index = matchedIndex + 1; index < lines.length; index += 1) {
    const record = parseRecord(lines[index] as string);
    if (!record || record.type !== "message" || (record.sessionId !== undefined && record.sessionId !== sessionId)) continue;
    if (record.role === "user") break;
    if (record.role !== "assistant") continue;
    const error = recordError(record);
    return {
      observed: true,
      nativeReceiptId,
      recordCount,
      ...(typeof record.status === "string" ? { status: record.status } : {}),
      ...(codebuddyMessageText(record) ? { replyText: codebuddyMessageText(record) } : {}),
      ...(error.message ? { errorText: error.message } : {}),
      ...(error.code === undefined ? {} : { errorCode: error.code })
    };
  }
  // The user record landed but the turn produced no assistant record yet.
  return { observed: true, recordCount, nativeReceiptId };
}
