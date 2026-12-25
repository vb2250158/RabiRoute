import { createHash } from "node:crypto";
import type { ApiOperationDefinition, ApiOperationInput } from "@rabiroute/host-api/manager/apiOperationContract";
import { readCodexDesktopThread, listCodexNativeSessionPage, type CodexDesktopThread } from "../codexDesktopBridge.js";
import { readCodexRolloutBackwards, readCodexRolloutLines, statCodexRollout, type CodexRolloutSource } from "../codexRolloutReader.js";

import { agentMessageText, codexVisibleMessage } from '../../../../shared/agentSessionMessages.js';
import { CodexSessionPreviewReader } from '../codexSessionPreview.js';
import { historyImages, imageRecordBytes, type HistoryEntry } from './codexHistoryImages.js';

type ThreadSource = {
  id: string;
  title?: string;
  cwd?: string;
  updatedAt?: string | number;
  archived?: boolean;
  rolloutPath?: string
};
type Cursor = {
  version: 1;
  sessionId: string;
  source: string;
  offset: number;
  sequence: number;
  size: number;
  modified: number;
  direction?: 'older';
};
type HistoryOptions = { cursor?: string; limit?: number; maxBytes?: number; signal?: AbortSignal; newestFirst?: boolean; includeRecord?: (record: unknown) => boolean; messages?: boolean; includeProgress?: boolean };

function historyEntry(options: HistoryOptions, record: unknown, sequence: number, identity: string, offset: number): HistoryEntry | undefined {
  if (options.messages) {
    const projected = historyImages(record, !!options.includeProgress, identity, offset);
    if (projected) return { sequence, record: projected.record, images: projected.images };
    if (!codexVisibleMessage(record)?.text.trim() && !(options.includeProgress && publicCommentary(record))) return;
  }
  if (options.includeRecord && !options.includeRecord(record)) return;
  return { sequence, record };
}

export class CodexNativeReadError extends Error {
  constructor(readonly status: number, readonly code: string, message: string) { super(message); }
}
function positive(value: number | undefined, fallback: number): number {
  const result = value ?? fallback;
  if (!Number.isSafeInteger(result) || result < 1) throw new CodexNativeReadError(400, "CODEX_HISTORY_PARAMETER_INVALID", "Page limit and maxBytes must be positive safe integers.");
  return result;
}
function sourceIdentity(source: CodexRolloutSource): string {
  return createHash("sha256").update(JSON.stringify([source.physicalPath, source.stat.dev, source.stat.ino, source.stat.birthtimeMs])).digest("hex");
}
function encode(cursor: Cursor): string { return Buffer.from(JSON.stringify(cursor)).toString("base64url"); }
function decode(value: string | undefined, sessionId: string): Cursor | undefined {
  if (!value) return undefined;
  let cursor: Cursor;
  try { cursor = JSON.parse(Buffer.from(value, "base64url").toString("utf8")); }
  catch {
    throw new CodexNativeReadError(400, "CODEX_HISTORY_CURSOR_INVALID", "Use the cursor returned by this exact session history.");
  }
  if (cursor.version !== 1 || cursor.sessionId !== sessionId || typeof cursor.source !== "string" || ![cursor.offset, cursor.sequence, cursor.size, cursor.modified].every(Number.isFinite)
    || !Number.isSafeInteger(cursor.offset) || cursor.offset < 0 || !Number.isSafeInteger(cursor.sequence) || cursor.sequence < 0) {
    throw new CodexNativeReadError(400, "CODEX_HISTORY_CURSOR_INVALID", "Use the cursor returned by this exact session history.");
  }
  return cursor;
}

/** Plain pages seek to returned record boundaries; immutable compressed sources are decoded once per source stamp. */
export class CodexNativeHistoryReader {
  private readonly archives = new Map<string, readonly string[]>();
  constructor(private readonly readThread: (sessionId: string) => ThreadSource | null | undefined = readCodexDesktopThread) { }

  private async archiveRows(source: CodexRolloutSource, sessionId: string, identity: string, signal?: AbortSignal) {
    const stamp = `${identity}:${source.stat.size}:${source.stat.mtimeMs}`;
    const cached = this.archives.get(stamp);
    if (cached) return cached;
    const rows: string[] = [];
    for await (const line of readCodexRolloutLines(source.physicalPath, sessionId, {
      signal, verifyIdentity: true, requireTerminatedRecords: true,
      onSource: opened => {
        if (sourceIdentity(opened) !== identity || opened.stat.size !== source.stat.size || opened.stat.mtimeMs !== source.stat.mtimeMs) {
          throw new CodexNativeReadError(409, 'CODEX_HISTORY_SOURCE_CHANGED', 'The native archive changed before this page was read.');
        }
      }
    })) rows.push(line);
    this.archives.set(stamp, rows);
    while (this.archives.size > 4) this.archives.delete(this.archives.keys().next().value!);
    return rows;
  }

  async image(sessionId: string, id: string, signal?: AbortSignal) {
    const match = /^(\d{1,16})\.(\d{1,8})\.([\w-]{43})$/.exec(id);
    const offset = Number(match?.[1]), index = Number(match?.[2]);
    if (!match || !Number.isSafeInteger(offset)) throw new CodexNativeReadError(400, 'CODEX_IMAGE_INVALID', 'Use an image ID returned by this session.');
    const thread = this.readThread(sessionId);
    const missing = new CodexNativeReadError(404, 'CODEX_IMAGE_UNAVAILABLE', 'The image is no longer available. Refresh this session.');
    if (!thread?.rolloutPath || thread.id !== sessionId) throw missing;
    const source = await statCodexRollout(thread.rolloutPath);
    const identity = sourceIdentity(source);
    let line: string | undefined;
    if (source.physicalPath.endsWith('.zst')) {
      line = (await this.archiveRows(source, sessionId, identity, signal))[offset];
    } else if (offset < source.stat.size) {
      for await (const value of readCodexRolloutLines(source.physicalPath, sessionId, {
        startOffset: offset, verifyIdentity: true, requireTerminatedRecords: true, signal,
        onSource: opened => { if (sourceIdentity(opened) !== identity) throw missing; }
      })) { line = value; break; }
    }
    if (!line) throw missing;
    let record: unknown;
    try { record = JSON.parse(line); } catch { throw missing; }
    const projected = historyImages(record, true, identity, offset);
    const image = projected?.data[index]?.image;
    if (!image || projected?.images[index]?.id !== id) throw missing;
    return { image };
  }

  async read(sessionId: string, options: HistoryOptions = {}) {
    options.signal?.throwIfAborted();
    const thread = this.readThread(sessionId);
    if (!thread || thread.id !== sessionId) throw new CodexNativeReadError(404, "CODEX_SESSION_NOT_FOUND", "The exact Codex session was not found.");
    if (!thread.rolloutPath) throw new CodexNativeReadError(404, "CODEX_HISTORY_UNAVAILABLE", "This Codex session has no recorded native history source.");
    const source = await statCodexRollout(thread.rolloutPath);
    const identity = sourceIdentity(source), cursor = decode(options.cursor, sessionId);
    if (cursor && (cursor.source !== identity || source.stat.size < cursor.size || source.stat.size === cursor.size && source.stat.mtimeMs !== cursor.modified || source.physicalPath.endsWith(".zst") && (cursor.size !== source.stat.size || cursor.modified !== source.stat.mtimeMs))) {
      throw new CodexNativeReadError(409, "CODEX_HISTORY_SOURCE_CHANGED", "The native history source changed. Read a fresh first page for this session.");
    }
    const limit = positive(options.limit, 50), maxBytes = positive(options.maxBytes, 262144);
    const backwards = options.newestFirst;
    if (cursor && Boolean(cursor.direction === 'older') !== Boolean(backwards)) {
      throw new CodexNativeReadError(400, 'CODEX_HISTORY_CURSOR_INVALID', 'Use the cursor from this history direction.');
    }
    if (backwards) return this.readNewest(source, sessionId, identity, cursor, { ...options, limit, maxBytes });
    let offset = cursor?.offset ?? 0, sequence = cursor?.sequence ?? 0, scanned = 0, bytes = 0, hasMore = false, pendingTail = false;
    const entries: HistoryEntry[] = [];
    const warnings: Array<{ sequence: number; errorCode: string }> = [];
    const firstSequence = sequence + 1;
    const filtered = options.includeRecord || options.messages;
    const atPageLimit = () => (filtered ? entries.length + warnings.length : scanned) >= limit;
    const accept = (line: string, nextOffset: number, terminated: boolean): boolean => {
      if (!terminated) { pendingTail = true; hasMore = true; return false; }
      if (atPageLimit()) { hasMore = true; return false; }
      let record: unknown;
      try { record = JSON.parse(line.replace(/^\uFEFF/, "")); }
      catch {
        scanned++;
        sequence++;
        offset = nextOffset;
        warnings.push({ sequence, errorCode: "CODEX_HISTORY_ROW_INVALID" });
        return true;
      }
      const entry = historyEntry(options, record, sequence + 1, identity, offset);
      if (!entry) {
        scanned++;
        sequence++;
        offset = nextOffset;
        return true;
      }
      const size = Buffer.byteLength(entry.images ? JSON.stringify(entry) : line);
      if (bytes + size > maxBytes) {
        if (!(filtered ? entries.length : scanned)) throw new CodexNativeReadError(413, "CODEX_HISTORY_EVENT_TOO_LARGE", `The next complete native event requires ${size} bytes. Set maxBytes to at least that value to read it without truncation.`);
        hasMore = true;
        return false;
      }
      scanned++;
      sequence++;
      bytes += size;
      offset = nextOffset;
      entries.push(entry);
      return true;
    };
    if (source.physicalPath.endsWith(".zst")) {
      const rows = await this.archiveRows(source, sessionId, identity, options.signal);
      options.signal?.throwIfAborted();
      for (let index = offset; index < rows.length; index++) {
        if (!accept(rows[index]!, index + 1, true)) break;
        if (atPageLimit()) { hasMore = offset < rows.length; break; }
      }
    } else {
      let position = { startOffset: offset, nextOffset: offset, terminated: true };
      for await (const line of readCodexRolloutLines(thread.rolloutPath, sessionId, {
        signal: options.signal,
        verifyIdentity: true,
        startOffset: offset,
        onSource: opened => {
          if (sourceIdentity(opened) !== identity || opened.stat.size < source.stat.size || opened.stat.size === source.stat.size && opened.stat.mtimeMs !== source.stat.mtimeMs) throw new CodexNativeReadError(409, "CODEX_HISTORY_SOURCE_CHANGED", "The native history source changed before reading this page.");
        },
        onLine: (_line, value) => { position = value; }
      })) {
        if (!accept(line, position.nextOffset, position.terminated)) break;
        if (atPageLimit()) { hasMore = offset < source.stat.size; break; }
      }
    }
    const resumeCursor = encode({
      version: 1,
      sessionId,
      source: identity,
      offset,
      sequence,
      size: source.stat.size,
      modified: source.stat.mtimeMs
    });
    return {
      provider: "codex",
      sessionId,
      source: "codex-native-rollout",
      entries,
      nextCursor: hasMore ? resumeCursor : null,
      resumeCursor,
      coverage: {
        firstSequence,
        lastSequence: sequence,
        scannedRecords: scanned,
        returnedRecords: entries.length,
        reachedEnd: !hasMore,
        pendingTail,
        partial: warnings.length > 0 || pendingTail
      },
      warnings
    };
  }

  private async readNewest(source: CodexRolloutSource, sessionId: string, identity: string, cursor: Cursor | undefined,
    options: HistoryOptions & { limit: number; maxBytes: number }) {
    const archive = source.physicalPath.endsWith('.zst') ? await this.archiveRows(source, sessionId, identity, options.signal) : undefined;
    const end = cursor?.offset ?? archive?.length ?? source.stat.size;
    let offset = end, bytes = 0, scanned = 0;
    const entries: HistoryEntry[] = [];
    const warnings: { sequence: number; errorCode: string }[] = [];
    function* before(rows: readonly string[]) {
      for (let start = Math.min(end, rows.length) - 1; start >= 0; start--) yield { line: rows[start], start };
    }
    const lines = archive ? before(archive) : readCodexRolloutBackwards(source, sessionId, end, {
      signal: options.signal,
      maxRecordBytes: Math.max(options.maxBytes, options.messages ? imageRecordBytes : 4 * 1024 * 1024),
      onOpen: opened => {
        if (sourceIdentity(opened) !== identity || opened.stat.size < source.stat.size ||
            opened.stat.size === source.stat.size && opened.stat.mtimeMs !== source.stat.mtimeMs) {
          throw new CodexNativeReadError(409, 'CODEX_HISTORY_SOURCE_CHANGED', 'The native history source changed before reading this page.');
        }
      }
    });
    for await (const { line, start } of lines) {
      options.signal?.throwIfAborted();
      const sequence = start + 1;
      let record: unknown;
      try { if (line !== undefined) record = JSON.parse(line.replace(/^\uFEFF/, '')); }
      catch { /* A malformed row consumes only its own position. */ }
      if (record === undefined) {
        warnings.push({ sequence, errorCode: line === undefined ? 'CODEX_HISTORY_EVENT_TOO_LARGE' : 'CODEX_HISTORY_ROW_INVALID' });
      } else {
        const entry = historyEntry(options, record, sequence, identity, start);
        if (entry) {
          const size = Buffer.byteLength(entry.images ? JSON.stringify(entry) : line!);
          if (bytes + size > options.maxBytes && entries.length) break;
          if (size > options.maxBytes) warnings.push({ sequence, errorCode: 'CODEX_HISTORY_EVENT_TOO_LARGE' });
          else { entries.push(entry); bytes += size; }
        }
      }
      offset = start; scanned++;
      if (entries.length + warnings.length >= options.limit || !archive && end - offset >= 16 * 1024 * 1024) break;
    }
    const resumeCursor = encode({ version: 1, sessionId, source: identity, offset,
      sequence: offset, size: cursor?.size ?? source.stat.size, modified: cursor?.modified ?? source.stat.mtimeMs, direction: 'older' });
    const nextCursor = offset > 0 && offset < end ? resumeCursor : null;
    return { provider: 'codex', sessionId, source: 'codex-native-rollout', direction: 'older', entries: entries.reverse(), nextCursor,
      resumeCursor, coverage: { scannedRecords: scanned, returnedRecords: entries.length, reachedEnd: nextCursor === null,
        partial: warnings.length > 0 }, warnings };
  }
}

const sessionSchema = {
  type: "object",
  required: ["id"],
  properties: {
    id: { type: "string" },
    title: { type: "string" },
    cwd: { type: "string" },
    updatedAt: { anyOf: [{ type: "string" }, { type: "number" }] },
    archived: { type: "boolean" },
    active: { type: "boolean" }
  },
  additionalProperties: true
};
function publicCommentary(record: unknown) {
  const row = record as { type?: string; payload?: { type?: string; role?: string; phase?: string; recipient?: string; content?: unknown } } | null;
  const item = row?.payload;
  return row?.type === 'response_item' && item?.type === 'message' && item.role === 'assistant'
    && item.phase === 'commentary' && (item.recipient == null || item.recipient === 'all')
    && Boolean(agentMessageText(item.content).trim());
}

const historySchema = {
  type: "object",
  required: ["provider", "sessionId", "source", "entries", "nextCursor", "resumeCursor", "coverage", "warnings"],
  properties: {
    provider: { const: "codex" },
    sessionId: { type: "string" },
    source: { const: "codex-native-rollout" },
    includesProgress: { type: 'boolean' },
    direction: { const: 'older' },
    entries: {
      type: "array",
      items: {
        type: "object",
        required: ["sequence", "record"],
        properties: {
          sequence: { type: "integer", minimum: 1 },
          record: { description: "Original native JSON event, or a public message with inline images separated in messages view." },
          images: { type: 'array', items: { type: 'object', required: ['mimeType'], properties: {
            id: { type: 'string' }, mimeType: { type: 'string' }
          }, additionalProperties: false } }
        },
        additionalProperties: false
      }
    },
    nextCursor: { type: ["string", "null"] },
    resumeCursor: { type: "string" },
    coverage: {
      type: "object",
      properties: {
        firstSequence: { type: "integer" },
        lastSequence: { type: "integer" },
        scannedRecords: { type: "integer" },
        returnedRecords: { type: "integer" },
        reachedEnd: { type: "boolean" },
        pendingTail: { type: "boolean" },
        partial: { type: "boolean" }
      },
      additionalProperties: false
    },
    warnings: {
      type: "array",
      items: {
        type: "object",
        required: ["sequence", "errorCode"],
        properties: { sequence: { type: "integer" }, errorCode: { type: "string" } },
        additionalProperties: false
      }
    }
  },
  additionalProperties: false
};

export type CodexNativeOperationDependencies = {
  listSessions?: (options: { limit: number; offset: number; query?: string; rootsOnly?:boolean; parentSessionId?:string; previews?:boolean; activity?:boolean; signal?:AbortSignal }) => { items: unknown[]; nextOffset: number | null } | Promise<{ items: unknown[]; nextOffset: number | null }>;
  readSession?: (id: string) => unknown | Promise<unknown>;
  history?: CodexNativeHistoryReader;
  readActivity?: (threads: readonly CodexDesktopThread[], signal?: AbortSignal) => Promise<ReadonlySet<string> | undefined>;
};
const queryNumber = (input: ApiOperationInput, key: string): number | undefined => input.url.searchParams.has(key) ? Number(input.url.searchParams.get(key)) : undefined;
type CodexActivity = {
  activeCount: number;
  idleSessionIds?: string[];
  activeSessions: { id: string; title: string }[];
  source: "desktop-ipc-and-rollout" | "desktop-rollout";
};
export function createCodexDesktopActivityOperation(readActivity: (signal?: AbortSignal) => Promise<CodexActivity>): ApiOperationDefinition {
  const empty = { type: "object", additionalProperties: false };
  return {
    discovery: {
      title: "List active local Codex Desktop tasks",
      category: { id: "native.codex", title: "Codex native sessions", parentId: "agents" },
      provider: "codex",
      tags: ["codex", "sessions", "activity"]
    },
    contract: {
      operationId: "agent.providers.codex.activity.read",
      contractVersion: "1.0.0",
      method: "GET",
      pathTemplate: "/api/agent/providers/codex/activity",
      exposure: "public",
      transport: "http",
      description: "List verified active root tasks in local Windows Codex Desktop. The source indicates whether live IPC observations were available alongside original rollout events.",
      request: { path: empty, query: empty, headers: { type: "object" }, body: { kind: "none" } },
      responses: {
        "200": { mediaType: "application/json", schema: {
          type: "object", required: ["code", "data"], properties: {
            code: { const: 0 },
            data: { type: "object", required: ["activeCount", "activeSessions", "source"], properties: {
              activeCount: { type: "integer", minimum: 0 },
              idleSessionIds: { type: "array", items: { type: "string" }, description: "Only explicit idle observations. Absence does not establish completion." },
              activeSessions: { type: "array", items: { type: "object", required: ["id", "title"], properties: { id: { type: "string" }, title: { type: "string" } } } },
              source: { enum: ["desktop-ipc-and-rollout", "desktop-rollout"] }
            } }
          }
        } },
        "503": { mediaType: "application/json", schema: { type: "object", required: ["code", "errorCode"],
          properties: { code: { const: -1 }, errorCode: { const: "CODEX_DESKTOP_ACTIVITY_UNAVAILABLE" } } } }
      },
      effects: { mode: "read", description: "Reads local task activity without loading, resuming, or sending to tasks." },
      recovery: { strategy: "owner-read", description: "Retry the read against the current Codex Desktop owner." },
      validators: []
    },
    async handler(input) {
      try {
        const activity = await readActivity(input.signal);
        input.signal?.throwIfAborted();
        return { status: 200, body: { code: 0, data: activity } };
      } catch (error) {
        if (input.signal?.aborted) throw error;
        return { status: 503, body: { code: -1, errorCode: "CODEX_DESKTOP_ACTIVITY_UNAVAILABLE" } };
      }
    }
  };
}

export function createCodexNativeOperations(dependencies: CodexNativeOperationDependencies = {}): ApiOperationDefinition[] {
  const history = dependencies.history ?? new CodexNativeHistoryReader();
  const previews = new CodexSessionPreviewReader();
  const list = dependencies.listSessions ?? (async options => {
    const page = listCodexNativeSessionPage(options), items = [];
    const active = options.activity ? await dependencies.readActivity?.(page.items, options.signal) : undefined;
    for (let offset=0;offset<page.items.length;offset+=4) {
      const batch = await Promise.all(page.items.slice(offset,offset+4).map(async row => ({
        id:row.id,title:row.title,cwd:row.cwd,updatedAt:row.updatedAt,archived:row.archived,
        ...(active ? { active: active.has(row.id) } : {}),
        ...(row.parentThreadId ? {parentThreadId:row.parentThreadId} : {}),
        ...(row.agentNickname ? {agentNickname:row.agentNickname} : {}),
        ...(row.agentRole ? {agentRole:row.agentRole} : {}),
        ...(options.previews ? await previews.read(row,options.signal) : {})
      })));
      items.push(...batch);
    }
    return {items,nextOffset:page.nextOffset};
  });
  const read = dependencies.readSession ?? (id => {
    const row = readCodexDesktopThread(id);
    if (!row) throw new CodexNativeReadError(404, "CODEX_SESSION_NOT_FOUND", "The exact Codex session was not found.");
    return { id: row.id, title: row.title, cwd: row.cwd, updatedAt: row.updatedAt, archived: row.archived };
  });
  const specs = [
    {
      id: "list",
      suffix: "",
      title: "List Codex sessions",
      query: {
        limit: { type: "string", pattern: "^[1-9][0-9]*$" },
        offset: { type: "string", pattern: "^[0-9]+$" },
        query: { type: "string" },
        view: { type: "string", enum: ["all","roots"] },
        parentSessionId: { type: "string", minLength: 1, maxLength: 256 },
        previews: { type: "string", enum: ["0","1"] },
        activity: { type: "string", enum: ["0","1"], description: "Include the owning Desktop's current activity for this page when available." }
      },
      run: async (input: ApiOperationInput) => {
        const limit = positive(queryNumber(input, "limit"), 50), offset = queryNumber(input, "offset") ?? 0;
        if (!Number.isSafeInteger(offset) || offset < 0) throw new CodexNativeReadError(400, "CODEX_SESSION_OFFSET_INVALID", "offset must be a non-negative safe integer.");
        const rootsOnly = input.url.searchParams.get('view') === 'roots';
        const parentSessionId = input.url.searchParams.get('parentSessionId') || undefined;
        if (rootsOnly && parentSessionId) throw new CodexNativeReadError(400,'CODEX_SESSION_SCOPE_INVALID','Choose root sessions or one parent session.');
        const rows = await list({
          limit,
          offset,
          query: input.url.searchParams.get("query") ?? undefined,
          ...(rootsOnly ? {rootsOnly:true} : {}),
          ...(parentSessionId ? {parentSessionId} : {}),
          ...(input.url.searchParams.get('previews') === '1' ? {previews:true} : {}),
          ...(input.url.searchParams.get('activity') === '1' ? {activity:true} : {}),
          signal:input.signal
        });
        return { provider: "codex", ...rows };
      }
    },
    {
      id: "read",
      suffix: "/:sessionId",
      title: "Read Codex session metadata",
      query: {},
      run: (input: ApiOperationInput) => read(input.path.sessionId!)
    },
    {
      id: "history.read",
      suffix: "/:sessionId/history",
      title: "Read native Codex conversation events",
      query: {
        limit: { type: "string", pattern: "^[1-9][0-9]*$" },
        maxBytes: { type: "string", pattern: "^[1-9][0-9]*$" },
        view: { type: "string", enum: ["all","messages"] },
        image: { type: 'string', maxLength: 70, description: 'Read one inline raster data URL by an image ID from this session’s messages view.' },
        includeProgress: { type: "string", enum: ["0","1"], description: "Include public assistant updates in the messages view." },
        direction: { type: 'string', enum: ['older'] },
        cursor: { type: "string" }
      },
      run: async (input: ApiOperationInput) => {
        const query = input.url.searchParams;
        if (query.has('image')) return history.image(input.path.sessionId!, query.get('image')!, input.signal);
        const messages = query.get('view') === 'messages';
        const includesProgress = messages && query.get('includeProgress') === '1';
        const page = await history.read(input.path.sessionId!, {
          cursor: query.get("cursor") ?? undefined,
          limit: queryNumber(input, "limit"),
          maxBytes: queryNumber(input, "maxBytes"),
          newestFirst: query.get('direction') === 'older',
          messages, includeProgress: includesProgress,
          signal: input.signal
        });
        return includesProgress ? { ...page, includesProgress } : page;
      }
    }
  ];
  return specs.map(spec => ({
    discovery: {
      title: spec.title,
      summary: spec.title,
      category: { id: "native.codex", title: "Codex native sessions", parentId: "agents" },
      provider: "codex",
      inputSources: spec.suffix ? [{
        field: "path.sessionId",
        operationId: "agent.providers.codex.sessions.list",
        resultPath: "/data/items",
        valuePath: "/id"
      }] : [],
      tags: ["codex", "sessions", "native", ...(spec.id === "history.read" ? ["history", "messages", "tool-events"] : [])]
    },
    contract: {
      operationId: `agent.providers.codex.sessions.${spec.id}`,
      contractVersion: "1.0.0",
      method: "GET",
      pathTemplate: `/api/agent/providers/codex/sessions${spec.suffix}`,
      exposure: "public",
      transport: "http",
      description: `${spec.title}. History contains original native message and tool events with stable sequence/cursor and coverage; Rabi delivery records are a separate source.`,
      request: {
        path: {
          type: "object",
          properties: spec.suffix ? { sessionId: { type: "string", minLength: 1 } } : {},
          required: spec.suffix ? ["sessionId"] : [],
          additionalProperties: false
        },
        query: { type: "object", properties: spec.query, additionalProperties: false },
        headers: { type: "object" },
        body: { kind: "none" }
      },
      responses: {
        ...Object.fromEntries([400, 404, 409, 413, 503].map(status => [String(status), { mediaType: "application/json", schema: { type: "object", additionalProperties: true } }])),
        "200": {
          mediaType: "application/json",
          schema: {
            type: "object",
            required: ["code", "data"],
            properties: {
              code: { const: 0 },
              data: spec.id === "history.read" ? { anyOf: [historySchema, {
                type: 'object', required: ['image'], properties: { image: { type: 'string' } }, additionalProperties: false
              }] } : spec.id === "read" ? sessionSchema : {
                type: "object",
                required: ["provider", "items", "nextOffset"],
                properties: {
                  provider: { const: "codex" },
                  items: { type: "array", items: sessionSchema },
                  nextOffset: { type: ["integer", "null"] }
                },
                additionalProperties: false
              }
            },
            additionalProperties: false
          }
        }
      },
      effects: {
        mode: "read",
        description: "Reads this Codex owner's native state/history without sending prompts or creating sessions."
      },
      recovery: {
        strategy: "owner-read",
        description: "Continue with the returned cursor. Invalid rows remain local warnings. A changed source requires a fresh first page."
      },
      validators: []
    },
    async handler(input: ApiOperationInput) {
      try {
        input.signal?.throwIfAborted();
        const data = await spec.run(input);
        input.signal?.throwIfAborted();
        return { status: 200, body: { code: 0, data } };
      }
      catch (error) {
        if (input.signal?.aborted) throw error;
        return {
          status: error instanceof CodexNativeReadError ? error.status : 503,
          body: {
            code: -1,
            errorCode: error instanceof CodexNativeReadError ? error.code : "CODEX_NATIVE_READ_UNAVAILABLE",
            message: error instanceof CodexNativeReadError ? error.message : "Codex native data is temporarily unavailable.",
            repair: `Read the current contract for agent.providers.codex.sessions.${spec.id}. Preserve the original session ID.`
          }
        };
      }
    }
  }));
}
