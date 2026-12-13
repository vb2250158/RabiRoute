import { getTimeoutMs } from "./shared/timeoutSettings.js";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { historyPageScope, historyPageCursor, readHistoryPageCursor } from './messageHistoryPageCursor.js';
import type { QqConversation } from './shared/qqConversationHistory.js';
import { refreshManagedMessageIndex, quarantineMessageIndexProjection } from "./messageHistoryIndexLifecycle.js";
import { openMessageHistoryReader } from "./messageHistoryIndexReaders.js";
import { atomicWriteFileSync } from "./shared/filePersistence.js";
import { normalizeSearchText, searchTerms } from './manager/searchText.js';
import { readMessageHistoryTail, verifyMessageHistoryPrefix, hasNormalizedMessageHistoryRecord, MESSAGE_HISTORY_TAIL_FORMAT, MESSAGE_HISTORY_INDEX_RECORD_BYTES, type MessageHistoryCursor, type MessageHistoryTailRow } from "./messageHistoryTail.js";
import { messageHistoryFileVersion as fingerprint, messageHistoryLayoutVersion, messageHistoryObservationProven, messageHistoryCatalogObservationProven,
  type MessageHistoryAppendProof, type MessageHistoryOwnerTarget } from "./messageHistorySourceVersion.js";
import { messageHistoryStorage, MESSAGE_CONTEXT_RECORD_OVERHEAD_CHARS, messageContextCurrentPath, messageContextArchiveIndexPath,
  messageContextArchiveDir, type MessageContextRecord, type RecentMessageContextQuery } from "./messageContextStore.js";

const SCHEMA_VERSION = "8";
const ANALYZER_VERSION = `utf16-grams-v1:${process.versions.unicode}:${Intl.DateTimeFormat().resolvedOptions().locale}`;
export type MessageHistorySearchResult = {
  entries: MessageContextRecord[];
  page?: { nextCursor: string | null; adapters?: string[]; conversations?: QqConversation[]; nextConversationCursor?: string | null; sourceSnapshot?: string };
  coverage: { indexVersion: string; sourceVersion: string; indexedAt: string; sourceSnapshotIndexed: boolean;
    indexCoverage?: "complete" | "partial"; sourceRecordsSkipped?: number; pendingRecordBytes?: number; maxIndexedRecordBytes?: number;
    legacyCoverageUnknown?: boolean;
    sourceRecordIssues?: { malformed: number; oversized: number; unrecognized: number } };
  metrics: { strategy: "postings" | "ordered"; candidates: number; elapsedMs: number; snapshotMs?: number; projectionMs?: number; candidateMs?: number };
};
type Source = { file: string; current: number; ordinal: number; first: number; last: number; start: number; end: number; fingerprint: string };
type Snapshot = { sources: Source[]; guards: Record<string, string>; legacy: boolean; layoutVersion: string };
export type MessageHistorySearchTarget = { guards: Record<string, string>; currentEpoch?: string;
  owner?: MessageHistoryOwnerTarget; observedStamp?: string; observedAt?: number; observedCatalogStamp?: string; observedCatalogAt?: number };
export type MessageHistorySearchProbe = { ready: true; result: MessageHistorySearchResult }
  | { ready: false; reason: string; target?: MessageHistorySearchTarget; diagnostic?: string;
      externalTarget?: MessageHistorySearchTarget; elapsedMs?: number };
class MessageHistoryIndexLag extends Error {
  constructor(readonly target: MessageHistorySearchTarget, readonly diagnostic = "source_checkpoint",
    readonly externalTarget?: MessageHistorySearchTarget) { super("MESSAGE_HISTORY_INDEX_LAGGING"); }
}
type SearchRow = { rowid: number; recordKey: string; seq: number; time: number; id: string; sourceOrder: number; position: number; chars: number };
export type MessageHistoryIndexRefreshResult = { records: number; filesRead: number; walBytes: number; sourceFiles: number;
  currentRecords?: number; currentVersion: string; layoutVersion: string };

function writeProgress(database: string, value: { phase: string; records: number; completedSources: number; totalSources: number }, force = false): void {
  const file = path.join(path.dirname(database), "index-progress.json");
  let due = true;
  try { due = Date.now() - fs.statSync(file).mtimeMs >= 5_000; }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
  if (force || due) atomicWriteFileSync(file, JSON.stringify({ ...value, updatedAt: new Date().toISOString() }), { mode: 0o600 });
}

function describeRefresh(db: DatabaseSync, database: string, captured: Snapshot, records: number, filesRead: number): MessageHistoryIndexRefreshResult {
  const source = captured.sources.find(item => item.current)!;
  const cursor = db.prepare("SELECT cursor FROM cursors WHERE file=?").get(source.file)?.cursor;
  let walBytes = 0;
  try { walBytes = fs.statSync(database + "-wal").size; }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
  writeProgress(database, { phase: "ready", records, completedSources: captured.sources.length, totalSources: captured.sources.length });
  return { records, filesRead, walBytes, sourceFiles: captured.sources.length, currentVersion: source.fingerprint,
    currentRecords: cursor ? (JSON.parse(String(cursor)) as MessageHistoryCursor).records : undefined, layoutVersion: captured.layoutVersion };
}

export function messageHistoryIndexPath(directory: string): string {
  const root = process.env.LOCALAPPDATA || path.join(os.homedir(), ".cache");
  const identity = process.platform === "win32" ? path.resolve(directory).toLowerCase() : path.resolve(directory);
  return path.join(root, "RabiRoute", "Cache", "message-search", createHash("sha256").update(identity).digest("hex") + ".sqlite");
}

function snapshot(directory: string): Snapshot {
  const current = messageContextCurrentPath(directory);
  const catalog = messageContextArchiveIndexPath(directory);
  const archiveDirectory = messageContextArchiveDir(directory);
  const catalogBefore = fingerprint(catalog);
  const currentBefore = catalogBefore === "missing" ? fingerprint(current) : undefined;
  const archiveDirectoryBefore = catalogBefore === "missing" ? fingerprint(archiveDirectory) : undefined;
  const archives = messageHistoryStorage.readArchives(directory);
  const legacy = catalogBefore === "missing" && (currentBefore === "missing" || Number(currentBefore?.split(":")[2]) === 0
    || !hasNormalizedMessageHistoryRecord(current));
  const sources: Source[] = archives.map((item, ordinal) => ({ file: path.join(messageContextArchiveDir(directory), item.file),
    current: 0, ordinal, first: item.firstSequence, last: item.lastSequence,
    start: Date.parse(item.startedAt) / 1000, end: Date.parse(item.endedAt) / 1000, fingerprint: "" }));
  sources.push({ file: current, current: 1, ordinal: sources.length, first: 0, last: 0, start: 0, end: 0, fingerprint: "" });
  const guards: Record<string, string> = {};
  const guarded = [current, messageContextArchiveIndexPath(directory), messageContextArchiveDir(directory), ...sources.map(item => item.file)];
  if (legacy) {
    guarded.push(...["message-context.jsonl", "group-messages.jsonl", "private-messages.jsonl", "wecom-messages.jsonl", "weixin-messages.jsonl",
      "feishu-messages.jsonl", "voice-transcripts.jsonl", "heartbeat-events.jsonl", "manual-trigger-events.jsonl", "outbox-adapter.log.jsonl",
      "role-panel/messages.jsonl", "rabilink-conversation.jsonl", "rabilink-conversations"].map(file => path.join(directory, file)));
  }
  for (const file of guarded) guards[file] = fingerprint(file);
  if (guards[catalog] !== catalogBefore || (catalogBefore === "missing"
    && (guards[current] !== currentBefore || guards[archiveDirectory] !== archiveDirectoryBefore))) {
    throw new Error("MESSAGE_HISTORY_INDEX_LAGGING");
  }
  for (const item of sources) item.fingerprint = guards[item.file];
  return { sources, guards, legacy, layoutVersion: messageHistoryLayoutVersion(archives) };
}

function currentGuards(guards: Record<string, string>): boolean {
  return Object.entries(guards).every(([file, stamp]) => fingerprint(file) === stamp);
}

/** Encode UTF-16 grams as ASCII tokens: punctuation, short CJK and surrogates stay literal. */
export function messageSearchGrams(text: string, length: number): string {
  const grams: string[] = [];
  for (let i = 0; i + length <= text.length; i++) {
    let token = "x";
    for (let offset = 0; offset < length; offset++) token += text.charCodeAt(i + offset).toString(16).padStart(4, "0");
    grams.push(token);
  }
  return [...new Set(grams)].join(" ");
}

function initialize(db: DatabaseSync): void {
  db.exec(`PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL; PRAGMA busy_timeout=${getTimeoutMs("history.sqliteWriteWait", 100)};
    CREATE TABLE IF NOT EXISTS meta(key TEXT PRIMARY KEY,value TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS sources(file TEXT PRIMARY KEY,current INTEGER,ordinal INTEGER,first REAL,last REAL,start REAL,end REAL,fingerprint TEXT);
    CREATE TABLE IF NOT EXISTS cursors(file TEXT PRIMARY KEY,cursor TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS documents(rowid INTEGER PRIMARY KEY,source TEXT,position INTEGER,sourceOrder INTEGER NOT NULL DEFAULT 0,recordKey TEXT,seq REAL,time REAL,id TEXT,
      adapter TEXT,channel TEXT,kind TEXT,sender TEXT,target TEXT,conversationKey TEXT,chars INTEGER,payload TEXT);
    CREATE INDEX IF NOT EXISTS document_source ON documents(source);
    CREATE INDEX IF NOT EXISTS document_identity ON documents(recordKey);
    CREATE INDEX IF NOT EXISTS document_exact_id ON documents(lower(id));
    CREATE INDEX IF NOT EXISTS document_exact_message_id ON documents(lower(CAST(json_extract(payload,'$.messageId') AS TEXT)));
    CREATE INDEX IF NOT EXISTS document_sequence ON documents(seq DESC,time DESC);
    CREATE INDEX IF NOT EXISTS document_conversation ON documents(conversationKey,seq DESC);
    CREATE INDEX IF NOT EXISTS document_time ON documents(time,seq DESC);
    CREATE INDEX IF NOT EXISTS document_adapter ON documents(adapter);
    CREATE VIRTUAL TABLE IF NOT EXISTS terms USING fts5(g1,g2,g3,content='',contentless_delete=1,detail=column,tokenize='ascii');`);
  const version = db.prepare("SELECT value FROM meta WHERE key='schema'").get()?.value;
  if (version && version !== SCHEMA_VERSION && version !== "4" && version !== "5" && version !== "6" && version !== "7") throw new Error("MESSAGE_HISTORY_INDEX_VERSION_MISMATCH");
  const analyzer = db.prepare("SELECT value FROM meta WHERE key='analyzer'").get()?.value;
  if (version && analyzer !== ANALYZER_VERSION) throw new Error("MESSAGE_HISTORY_INDEX_VERSION_MISMATCH");
  if (!db.prepare("PRAGMA table_info(documents)").all().some(column => column.name === "sourceOrder")) {
    db.exec("ALTER TABLE documents ADD COLUMN sourceOrder INTEGER NOT NULL DEFAULT 0");
  }
  db.exec('CREATE INDEX IF NOT EXISTS document_conversation_order ON documents(adapter,conversationKey,sourceOrder DESC,position DESC)');
  if (version && version !== SCHEMA_VERSION) {
    // Repeat safely after interruption between adding the derived column and
    // publishing the new schema. Original payloads and ledgers never change.
    db.exec("UPDATE documents SET sourceOrder=COALESCE((SELECT ordinal FROM sources WHERE sources.file=documents.source),0)");
  }
  db.exec("CREATE INDEX IF NOT EXISTS document_write_order ON documents(sourceOrder DESC,position DESC,rowid DESC)");
  if (version === "4" || version === "5" || version === "6") {
    // Metadata-only upgrades retain documents/postings; obsolete vocabulary
    // statistics are retired without a source or posting rebuild.
    db.exec("BEGIN IMMEDIATE; DROP TABLE IF EXISTS term_counts");
    try { db.prepare("INSERT OR REPLACE INTO meta VALUES('schema',?)").run(SCHEMA_VERSION);
      db.prepare("INSERT OR REPLACE INTO meta VALUES('comparator','source-write-order-v2')").run(); db.exec("COMMIT"); }
    catch (error) { db.exec("ROLLBACK"); throw error; }
  }
}

/** Background-only indexing. Changed source bodies and their checkpoints commit together. */
export function refreshMessageHistoryIndex(directory: string, indexPath = messageHistoryIndexPath(directory), options: { rebuild?: boolean } = {}): MessageHistoryIndexRefreshResult {
  return refreshManagedMessageIndex(indexPath, databasePath => refreshMessageHistoryDatabase(directory, databasePath), options);
}

function refreshMessageHistoryDatabase(directory: string, indexPath: string): MessageHistoryIndexRefreshResult {
  fs.mkdirSync(path.dirname(indexPath), { recursive: true });
  const db = new DatabaseSync(indexPath);
  try {
    initialize(db);
    const captured = snapshot(directory);
    const previous = new Map(db.prepare("SELECT file,fingerprint FROM sources").all().map(row => [String(row.file), String(row.fingerprint)]));
    const oldGuards = db.prepare("SELECT value FROM meta WHERE key='snapshot'").get()?.value;
    const publishedCount = db.prepare("SELECT value FROM meta WHERE key='records'").get()?.value;
    const checkpointCount = db.prepare("SELECT value FROM meta WHERE key='checkpointRecords'").get()?.value;
    if (oldGuards && publishedCount === undefined) throw new Error("MESSAGE_HISTORY_INDEX_INTEGRITY: missing record count");
    for (const count of [publishedCount, checkpointCount]) if (count !== undefined && (!Number.isSafeInteger(Number(count)) || Number(count) < 0)) {
      throw new Error("MESSAGE_HISTORY_INDEX_INTEGRITY: invalid record count");
    }
    const layoutChanged = db.prepare("SELECT value FROM meta WHERE key='layout'").get()?.value !== captured.layoutVersion;
    const tailFormatChanged = db.prepare("SELECT value FROM meta WHERE key='tailFormat'").get()?.value !== String(MESSAGE_HISTORY_TAIL_FORMAT);
    if (!tailFormatChanged && oldGuards === JSON.stringify(captured.guards)) {
      const sources = db.prepare("SELECT file,fingerprint FROM sources").all();
      if (sources.length === captured.sources.length && sources.every(row => captured.guards[String(row.file)] === row.fingerprint)) {
        db.prepare("INSERT OR REPLACE INTO meta VALUES('layout',?)").run(captured.layoutVersion);
        if (checkpointCount === undefined) db.prepare("INSERT OR REPLACE INTO meta VALUES('checkpointRecords',?)").run(String(publishedCount));
        return describeRefresh(db, indexPath, captured, Number(publishedCount), 0);
      }
    }
    const legacyChanged = captured.legacy && (!oldGuards || String(oldGuards) !== JSON.stringify(captured.guards));
    let filesRead = 0;
    let recordsCount = checkpointCount === undefined ? Number(db.prepare("SELECT count(*) AS n FROM documents").get()!.n) : Number(checkpointCount);
    let currentPrefix: ReturnType<typeof readMessageHistoryTail>["snapshot"] | undefined;
    db.exec("BEGIN IMMEDIATE");
    try {
      const removeTerms = db.prepare("DELETE FROM terms WHERE rowid IN (SELECT rowid FROM documents WHERE source=?)");
      const removeDocs = db.prepare("DELETE FROM documents WHERE source=?");
      const remove = (file: string) => { removeTerms.run(file); recordsCount -= Number(removeDocs.run(file).changes); db.prepare("DELETE FROM sources WHERE file=?").run(file); db.prepare("DELETE FROM cursors WHERE file=?").run(file); };
      const insert = db.prepare("INSERT INTO documents(source,position,sourceOrder,recordKey,seq,time,id,adapter,channel,kind,sender,target,conversationKey,chars,payload) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)");
      const insertTerms = db.prepare("INSERT INTO terms(rowid,g1,g2,g3) VALUES(?,?,?,?)");
      for (const file of previous.keys()) if (!captured.sources.some(item => item.file === file)) remove(file);
      for (const source of captured.sources) {
        const oldCursor = db.prepare("SELECT cursor FROM cursors WHERE file=?").get(source.file)?.cursor;
        const cursor = oldCursor ? JSON.parse(String(oldCursor)) as MessageHistoryCursor : undefined;
        const sourceChanged = previous.get(source.file) !== source.fingerprint || (source.current && legacyChanged)
          || (tailFormatChanged && (!cursor || cursor.format !== MESSAGE_HISTORY_TAIL_FORMAT));
        if (sourceChanged) {
          const tail = !(source.current && captured.legacy) ? readMessageHistoryTail(source.file,
            cursor, source.fingerprint, source.current ? "valid" : true, Boolean(source.current)) : undefined;
          const legacyDiagnostics = source.current && captured.legacy ? readMessageHistoryTail(source.file, undefined, source.fingerprint, "valid") : undefined;
          if (tail && source.current) currentPrefix = tail.snapshot;
          const priorRows = !tail && source.current && previous.has(source.file)
            ? db.prepare("SELECT rowid,position,payload FROM documents WHERE source=?").all(source.file) : [];
          const prior = new Map(priorRows.map(row => [Number(row.position), row]));
          if (tail?.reset || !previous.has(source.file)) remove(source.file);
          const rows: MessageHistoryTailRow[] = tail?.rows ?? (captured.legacy && source.current ? messageHistoryStorage.readLegacy(directory) : messageHistoryStorage.readRecords(source.file))
            .map((record, position) => ({ record, position }));
          filesRead++;
          for (const { position, record, checkpoint } of rows) {
            const serialized = JSON.stringify(record);
            const old = prior.get(position);
            prior.delete(position);
            if (old && old.payload === serialized) continue;
            if (old) {
              db.prepare("DELETE FROM terms WHERE rowid=?").run(old.rowid!);
              recordsCount -= Number(db.prepare("DELETE FROM documents WHERE rowid=?").run(old.rowid!).changes);
            }
            const result = insert.run(source.file, position, source.ordinal, messageHistoryStorage.recordKey(record), record.sequence ?? 0, record.time, record.id ?? "",
              record.adapter, record.channel ?? "", record.kind ?? "", record.sender ?? "", record.target ?? "", record.conversationKey ?? "",
              messageHistoryStorage.charCost(record), serialized);
            recordsCount++;
            const normalized = [record.text, record.sender, record.target].filter(Boolean).join(" ").toLocaleLowerCase();
            insertTerms.run(result.lastInsertRowid, messageSearchGrams(normalized, 1), messageSearchGrams(normalized, 2), messageSearchGrams(normalized, 3));
            if (rows.length > 5000 && position !== rows.at(-1)!.position && (checkpoint || (!tail && (position + 1) % 5000 === 0))) {
              if (checkpoint) db.prepare("INSERT OR REPLACE INTO cursors VALUES(?,?)").run(source.file, JSON.stringify(checkpoint));
              db.prepare("INSERT OR REPLACE INTO sources VALUES(?,?,?,?,?,?,?,?)")
                .run(source.file, source.current, source.ordinal, source.first, source.last, source.start, source.end, `pending:${source.fingerprint}`);
              db.prepare("INSERT OR REPLACE INTO meta VALUES('unpublished','1')").run();
              db.prepare("INSERT OR REPLACE INTO meta VALUES('checkpointRecords',?)").run(String(recordsCount));
              db.exec("COMMIT; BEGIN IMMEDIATE");
              writeProgress(indexPath, { phase: "building", records: recordsCount, completedSources: source.ordinal, totalSources: captured.sources.length }, true);
            }
          }
          for (const old of prior.values()) {
            db.prepare("DELETE FROM terms WHERE rowid=?").run(old.rowid!);
            recordsCount -= Number(db.prepare("DELETE FROM documents WHERE rowid=?").run(old.rowid!).changes);
          }
          if (tail) db.prepare("INSERT OR REPLACE INTO cursors VALUES(?,?)").run(source.file, JSON.stringify(tail.cursor));
          // Legacy rows are supplied by the existing legacy owner, not this byte cursor.
          // Retain current-file diagnostics without permitting it to resume legacy row positions.
          if (legacyDiagnostics) db.prepare("INSERT OR REPLACE INTO cursors VALUES(?,?)").run(source.file, JSON.stringify({ ...legacyDiagnostics.cursor, format: 0 }));
        }
        if (sourceChanged || layoutChanged) db.prepare("INSERT OR REPLACE INTO sources VALUES(?,?,?,?,?,?,?,?)")
          .run(source.file, source.current, source.ordinal, source.first, source.last, source.start, source.end, source.fingerprint);
        if (layoutChanged) db.prepare("UPDATE documents SET sourceOrder=? WHERE source=? AND sourceOrder<>?").run(source.ordinal, source.file, source.ordinal);
        // Checkpoint each immutable source independently. A changing current file
        // must not discard minutes of completed historical indexing.
        if (!source.current && (sourceChanged || layoutChanged)) {
          db.prepare("INSERT OR REPLACE INTO meta VALUES('unpublished','1')").run();
          db.prepare("INSERT OR REPLACE INTO meta VALUES('checkpointRecords',?)").run(String(recordsCount));
          db.exec("COMMIT; BEGIN IMMEDIATE");
          writeProgress(indexPath, { phase: "building", records: recordsCount, completedSources: source.ordinal + 1, totalSources: captured.sources.length }, true);
        }
      }
      // Reused SHA state saves a duplicate prefix pass; it never substitutes for
      // validating the complete captured bytes before their rows become visible.
      if (currentPrefix && !verifyMessageHistoryPrefix(messageContextCurrentPath(directory), currentPrefix)) {
        throw new Error("MESSAGE_HISTORY_INDEX_LAGGING: captured prefix changed during indexing");
      }
      if (!currentGuards(captured.guards)) {
        const after = captured.legacy ? undefined : snapshot(directory);
        const stableArchives = after && captured.layoutVersion === after.layoutVersion
          && captured.sources.filter(item => !item.current).every(item => item.fingerprint === after.guards[item.file]);
        if (!stableArchives || !currentPrefix) {
          throw new Error("MESSAGE_HISTORY_INDEX_LAGGING: source changed during indexing");
        }
      }
      const set = db.prepare("INSERT OR REPLACE INTO meta VALUES(?,?)");
      if (!Number.isSafeInteger(recordsCount) || recordsCount < 0) throw new Error("MESSAGE_HISTORY_INDEX_INTEGRITY: invalid checkpoint count");
      set.run("schema", SCHEMA_VERSION); set.run("analyzer", ANALYZER_VERSION); set.run("comparator", "source-write-order-v2");
      set.run("tailFormat", String(MESSAGE_HISTORY_TAIL_FORMAT));
      set.run("legacyCoverageUnknown", captured.legacy ? "1" : "0");
      set.run("layout", captured.layoutVersion);
      set.run("records", String(recordsCount)); set.run("checkpointRecords", String(recordsCount));
      set.run("unpublished", "0");
      set.run("snapshot", JSON.stringify(captured.guards)); set.run("updatedAt", new Date().toISOString());
      db.exec("COMMIT");
    } catch (error) { try { db.exec("ROLLBACK"); } catch { /* SQLite may already have rolled back a full disk. */ } throw error; }
    return describeRefresh(db, indexPath, captured, recordsCount, filesRead);
  } finally { db.close(); }
}

function endpointClause(query: RecentMessageContextQuery, alias: string, args: (string | number)[]): string {
  const scope = query.endpointScope;
  if (!scope) return '';
  const gateway = `json_extract(${alias}.payload,'$.gatewayId')`;
  const instance = `json_extract(${alias}.payload,'$.instanceId')`;
  args.push(scope.gatewayId);
  const route = scope.routeOwned ? `(${gateway}=? OR ${gateway} IS NULL)` : `${gateway}=?`;
  if (!scope.instanceId) return ` AND ${route}`;
  args.push(scope.instanceId);
  const account = scope.routeOwned && scope.allowLegacyInstance ? `(${instance}=? OR ${instance} IS NULL)` : `${instance}=?`;
  return ` AND ${route} AND ${account}`;
}

function sourceClause(query: RecentMessageContextQuery, alias: string, _args: (string | number)[]): string {
  // Archive endpoints describe physical writes, not min/max event time or
  // legacy sequence. Filter indexed documents, never prune an entire archive
  // using endpoint timestamps that can run backwards.
  return query.includeArchives ? "1" : `${alias}.current=1`;
}

/** Online path: fingerprints and indexed candidates only; never loads source bodies. */
export function searchMessageHistoryIndex(directory: string, query: RecentMessageContextQuery, indexPath = messageHistoryIndexPath(directory)): MessageContextRecord[] {
  if (query.limit <= 0) return [];
  return searchMessageHistoryIndexResult(directory, query, indexPath).entries;
}

/** Versioned result metadata is separate from the existing entries-only storage helper. */
export function searchMessageHistoryIndexResult(directory: string, query: RecentMessageContextQuery, indexPath = messageHistoryIndexPath(directory),
  options: { target?: MessageHistorySearchTarget; proof?: MessageHistoryAppendProof; visibilityDeadlineAt?: number; ownerTarget?: MessageHistoryOwnerTarget } = {}): MessageHistorySearchResult {
  const began = performance.now();
  let candidates = 0;
  let strategy: "postings" | "ordered" = "postings";
  let projectionMs = 0;
  const reader = openMessageHistoryReader(indexPath);
  const db = reader.db;
  try {
    db.exec(`PRAGMA busy_timeout=${getTimeoutMs("history.sqliteReadWait", 50)}; PRAGMA temp_store=FILE; BEGIN`);
    const meta = new Map(db.prepare("SELECT key,value FROM meta").all().map(row => [String(row.key), String(row.value)]));
    if (meta.get("schema") !== SCHEMA_VERSION || meta.get("analyzer") !== ANALYZER_VERSION || !meta.has("snapshot")
      || meta.get("tailFormat") !== String(MESSAGE_HISTORY_TAIL_FORMAT)) throw new Error("MESSAGE_HISTORY_INDEX_NOT_READY");
    const guards = JSON.parse(meta.get("snapshot")!) as Record<string, string>;
    const currentFile = messageContextCurrentPath(directory);
    const cursorText = db.prepare("SELECT cursor FROM cursors WHERE file=?").get(currentFile)?.cursor;
    const epoch = cursorText ? (JSON.parse(String(cursorText)) as MessageHistoryCursor).epoch : undefined;
    const target = options.target ?? (() => {
      const observedStamp = fingerprint(currentFile); const observedAt = Date.now();
      let observedCatalogStamp: string | undefined; let observedCatalogAt: number | undefined;
      const targetGuards = Object.fromEntries(Object.keys(guards).map(file => {
        if (file === currentFile) return [file, options.ownerTarget?.stamp ?? observedStamp];
        const stamp = fingerprint(file);
        if (file === messageContextArchiveIndexPath(directory)) {
          observedCatalogStamp = stamp; observedCatalogAt = Date.now();
          return [file, options.ownerTarget?.catalogStamp ?? stamp];
        }
        return [file, stamp];
      }));
      return { guards: targetGuards, currentEpoch: epoch, owner: options.ownerTarget,
        observedStamp, observedAt, observedCatalogStamp, observedCatalogAt };
    })();
    if (target.owner) {
      const proof = options.proof;
      const requested = proof?.commits.findIndex(commit => commit.stamp === target.owner!.stamp) ?? -1;
      let pending: string | undefined = "owner_proof_pending";
      if (proof && requested >= 0 && proof.layoutVersion === target.owner.layoutVersion) {
        pending = !messageHistoryObservationProven(proof, target.observedStamp!, target.observedAt!, requested) ? "owner_current_pending"
          : !messageHistoryCatalogObservationProven(proof, target.observedCatalogStamp ?? target.guards[messageContextArchiveIndexPath(directory)],
            target.observedCatalogAt ?? target.observedAt!, requested) ? "owner_catalog_pending" : undefined;
      }
      if (pending) {
        const stale = guards[currentFile] === target.observedStamp && currentGuards(guards);
        const catalogFile = messageContextArchiveIndexPath(directory);
        const sameObservation = stale && Object.entries(target.guards).every(([file, stamp]) => {
          const observed = file === currentFile ? target.observedStamp : file === catalogFile ? target.observedCatalogStamp : stamp;
          return (guards[file] ?? "missing") === observed;
        });
        throw new MessageHistoryIndexLag(target, stale ? "owner_target_stale" : pending,
          sameObservation ? { guards, currentEpoch: epoch } : undefined);
      }
    }
    const sourceRows = db.prepare("SELECT file,fingerprint FROM sources").all();
    if (meta.get("unpublished") === "1") throw new MessageHistoryIndexLag(target);
    const expectedSources = Object.keys(guards).filter(file => file === currentFile
      || (path.dirname(file) === messageContextArchiveDir(directory) && file.endsWith(".jsonl")));
    if (sourceRows.length !== expectedSources.length || sourceRows.some(row => guards[String(row.file)] !== row.fingerprint)) {
      // Archive checkpoints may commit before the global snapshot publishes.
      // Never combine their new rows with the previous snapshot's version tag.
      throw new MessageHistoryIndexLag(target);
    }
    const exact = Object.keys(guards).length === Object.keys(target.guards).length
      && Object.entries(guards).every(([file, stamp]) => target.guards[file] === stamp);
    let currentRecordLimit: number | undefined;
    if (!exact) {
      const proof = options.proof;
      const indexed = proof?.commits.findIndex(commit => commit.stamp === guards[currentFile]) ?? -1;
      const requested = proof?.commits.findIndex(commit => commit.stamp === target.guards[currentFile]) ?? -1;
      const ignored = new Set([currentFile, messageContextArchiveIndexPath(directory), messageContextArchiveDir(directory)]);
      const archiveKeys = Object.keys(guards).filter(file => !ignored.has(file));
      const sameArchives = archiveKeys.length === Object.keys(target.guards).filter(file => !ignored.has(file)).length
        && archiveKeys.every(file => guards[file] === target.guards[file]);
      if (!proof) throw new MessageHistoryIndexLag(target, "unproven_append");
      const diagnostic = !sameArchives ? "archive_changed" : proof.layoutVersion !== meta.get("layout") ? "layout_changed"
        : target.currentEpoch !== epoch ? "epoch_changed" : requested < 0 ? "unproven_target_version" : indexed < 0 ? "unproven_index_version"
        : indexed < requested ? "index_behind" : undefined;
      if (diagnostic) throw new MessageHistoryIndexLag(target, diagnostic);
      currentRecordLimit = proof.commits[requested].records;
    }
    if (options.target && options.visibilityDeadlineAt !== undefined && Date.now() >= options.visibilityDeadlineAt) throw new MessageHistoryIndexLag(target, "target_deadline");
    const snapshotMs = performance.now() - began;
    const terms = messageHistoryStorage.terms(query);
    const issues = db.prepare(`SELECT COALESCE(SUM(json_extract(c.cursor,'$.issues.malformed')),0) AS malformed,
      COALESCE(SUM(json_extract(c.cursor,'$.issues.oversized')),0) AS oversized,
      COALESCE(SUM(json_extract(c.cursor,'$.issues.unrecognized')),0) AS unrecognized,
      COALESCE(SUM(json_extract(c.cursor,'$.pendingBytes')),0) AS pending
      FROM cursors c JOIN sources s ON s.file=c.file WHERE ${sourceClause(query, "s", [])}`).get()!;
    const sourceRecordIssues = { malformed: Number(issues.malformed), oversized: Number(issues.oversized), unrecognized: Number(issues.unrecognized) };
    const sourceRecordsSkipped = sourceRecordIssues.malformed + sourceRecordIssues.oversized + sourceRecordIssues.unrecognized;
    const pendingRecordBytes = Number(issues.pending);
    const legacyCoverageUnknown = meta.get("legacyCoverageUnknown") === "1";
    const partial = sourceRecordsSkipped > 0 || pendingRecordBytes > 0 || legacyCoverageUnknown;
    const stableSources = query.page || query.unified ? JSON.stringify(db.prepare('SELECT file,fingerprint FROM sources WHERE current=0 ORDER BY ordinal').all()) : '';
    let unifiedSnapshot: string | undefined;
    if (query.unified) {
      // Freeze the original append prefix. New messages, including backdated ones,
      // become visible on refresh, while this query keeps stable offset ordering.
      const scope = historyPageScope(query, reader.generation, (meta.get('layout') ?? '') + stableSources, epoch ?? '');
      const visible = currentRecordLimit ?? (cursorText ? (JSON.parse(String(cursorText)) as MessageHistoryCursor).records : 0);
      let prefix = { scope, records: visible };
      if (query.unified.snapshot) {
        try { prefix = JSON.parse(query.unified.snapshot); } catch { prefix = { scope: '', records: -1 }; }
        if (!prefix || prefix.scope !== scope || !Number.isSafeInteger(prefix.records) || prefix.records < 0 || prefix.records > visible) {
          throw Object.assign(new Error('The original message prefix changed. Refresh the search.'), { statusCode: 409, code: 'MESSAGE_HISTORY_CURSOR_EXPIRED' });
        }
      }
      currentRecordLimit = prefix.records;
      unifiedSnapshot = JSON.stringify(prefix);
    }
    const pageScope = query.page ? historyPageScope(query, reader.generation, (meta.get('layout') ?? '') + stableSources, epoch ?? '') : '';
    const before = query.page?.cursor ? readHistoryPageCursor(query.page.cursor, pageScope) : undefined;
    let nextPageCursor: string | null = null;
    const adapters = query.page?.includeAdapters
      ? db.prepare(`SELECT DISTINCT d.adapter FROM documents d JOIN sources s ON s.file=d.source WHERE ${sourceClause(query, 's', [])} ORDER BY d.adapter`).all().map(row => String(row.adapter)).filter(Boolean)
      : undefined;
    let conversations: QqConversation[] | undefined, nextConversationCursor: string | null = null;
    if (query.page?.conversations) {
      const adapter=query.adapter||'napcat';
      const scopeArgs: (string|number)[] = [], scope = sourceClause(query,'s',scopeArgs);
      const visibility = currentRecordLimit === undefined ? '' : ' AND (s.current=0 OR d.position<?)';
      if(currentRecordLimit!==undefined)scopeArgs.push(currentRecordLimit);
      const endpoint = endpointClause(query,'d',scopeArgs);
      const keys = db.prepare(`SELECT DISTINCT d.conversationKey FROM documents d JOIN sources s ON s.file=d.source WHERE ${scope}${visibility}${endpoint} AND d.adapter=? AND d.conversationKey>? ORDER BY d.conversationKey LIMIT 101`).all(...scopeArgs,adapter,query.page.conversationCursor ?? '').map(row => String(row.conversationKey));
      nextConversationCursor = keys.length > 100 ? keys[99]! : null;
      conversations = [];
      const originalArgs: (string|number)[] = [], originalScope = sourceClause(query,'original_source',originalArgs);
      const originalVisibility = currentRecordLimit === undefined ? '' : ' AND (original_source.current=0 OR original.position<?)';
      if(currentRecordLimit!==undefined)originalArgs.push(currentRecordLimit);
      const originalEndpoint = endpointClause(query,'original',originalArgs);
      const latest = db.prepare(`SELECT d.payload FROM documents d JOIN sources s ON s.file=d.source WHERE ${scope}${visibility}${endpoint} AND d.adapter=? AND d.conversationKey=?
        AND d.rowid=(SELECT original.rowid FROM documents original JOIN sources original_source ON original_source.file=original.source
          WHERE original.recordKey=d.recordKey AND ${originalScope}${originalVisibility}${originalEndpoint} ORDER BY original_source.ordinal,original.position,original.rowid LIMIT 1)
        ORDER BY d.sourceOrder DESC,d.position DESC,d.rowid DESC LIMIT 1`);
      for (const key of keys.slice(0,100)) {
        const latestRow = latest.get(...scopeArgs,adapter,key,...originalArgs);
        if(!latestRow)continue;
        const record = JSON.parse(String(latestRow.payload)) as MessageContextRecord;
        if(!record || record.adapter!==adapter || record.conversationKey!==key || typeof record.text!=='string' || !Number.isFinite(record.time))throw new Error('MESSAGE_HISTORY_INDEX_INTEGRITY: invalid_conversation');
        const match = key.match(/:(group|private):([1-9]\d*)$/);
        conversations.push({conversationKey:key,gatewayId:record.gatewayId,instanceId:record.instanceId,
          ...(adapter==='napcat'?{}:{title:record.target||record.sender||key}),
          kind:match ? match[1] as 'group'|'private' : 'unknown',target:match?.[2] ?? record.target ?? key,time:record.time,
          preview:(adapter==='napcat'?qqPartsPreview(record.qqParts??qqMessageParts(record.text)):record.text).slice(0,120),previewFormat:'plain'});
      }
    }
    const finish = (entries: MessageContextRecord[]): MessageHistorySearchResult => ({ entries,
      ...(query.page || query.unified ? { page: { nextCursor: query.unified ? null : nextPageCursor, ...(adapters ? { adapters } : {}), ...(conversations ? {conversations,nextConversationCursor} : {}) } } : {}),
      coverage: {
        indexVersion: createHash("sha256").update(`${reader.generation}:${SCHEMA_VERSION}:${ANALYZER_VERSION}:${meta.get("updatedAt")}:${meta.get("snapshot")}`).digest("hex"),
        sourceVersion: createHash("sha256").update(JSON.stringify({ layout: target.owner?.layoutVersion ?? meta.get("layout"),
          sources: Object.fromEntries(Object.entries(target.guards).filter(([file]) => file !== messageContextArchiveIndexPath(directory) && file !== messageContextArchiveDir(directory))) })).digest("hex"),
        indexedAt: meta.get("updatedAt")!, sourceSnapshotIndexed: !partial,
        indexCoverage: partial ? "partial" : "complete", sourceRecordsSkipped, sourceRecordIssues, pendingRecordBytes,
        maxIndexedRecordBytes: MESSAGE_HISTORY_INDEX_RECORD_BYTES, ...(legacyCoverageUnknown ? { legacyCoverageUnknown } : {})
      }, metrics: { strategy, candidates, elapsedMs: performance.now() - began, snapshotMs, projectionMs,
        candidateMs: Math.max(0, performance.now() - began - snapshotMs - projectionMs) } });
    const matchExpression = terms.map(term => { const size = Math.min(3, term.length); return `(g${size}: (${messageSearchGrams(term, size).split(" ").map(gram => `"${gram}"`).join(" AND ")}))`; }).join(query.queryMatch === "all" ? " AND " : " OR ");
    if (query.page?.catalogOnly) return finish([]);
    const exactIdentifier = terms.length === 1 ? terms[0] : undefined;
    const identifierRows = `SELECT rowid FROM documents WHERE lower(id)=?
      UNION SELECT rowid FROM documents WHERE lower(CAST(json_extract(payload,'$.messageId') AS TEXT))=?`;
    let orderedMembership = false;
    if (terms.length) {
      const corpus = Number(meta.get("records") || 0);
      const threshold = Math.floor(Math.max(512, Math.min(20_000, corpus * .05)));
      const frequency = db.prepare("SELECT count(*) AS n FROM (SELECT rowid FROM terms WHERE terms MATCH ? LIMIT ?)");
      // Count a bounded sample of the complete expression. Individual grams can
      // be common even when their intersection identifies just one document.
      const estimate = Number(frequency.get(matchExpression, threshold + 1)?.n || 0);
      if (!estimate && exactIdentifier === undefined) return finish([]);
      // Ranked unified queries sort their candidate set. A write-order scan with
      // a correlated FTS lookup repeats the postings search for every document.
      if (!query.unified && estimate > threshold) strategy = "ordered";
      else orderedMembership = !query.unified && estimate >= 512;
    } else strategy = "ordered";
    const args: (string | number)[] = [];
    const eligible = sourceClause(query, "s", args);
    const endpoint = endpointClause(query, 'd', args);
    const filters: string[] = [];
    if (currentRecordLimit !== undefined) { filters.push("(s.current=0 OR d.position<?)"); args.push(currentRecordLimit); }
    if (terms.length) {
      const textCandidates = strategy === "ordered"
        ? "EXISTS (SELECT 1 FROM terms WHERE terms MATCH ? AND terms.rowid=d.rowid)"
        : "d.rowid IN (SELECT rowid FROM terms WHERE terms MATCH ?)";
      filters.push(exactIdentifier === undefined ? textCandidates : `(${textCandidates} OR d.rowid IN (${identifierRows}))`);
      args.push(matchExpression);
      if (exactIdentifier !== undefined) args.push(exactIdentifier, exactIdentifier);
    }
    for (const field of ["adapter", "channel", "kind", "sender", "target", "conversationKey"] as const) {
      if (query[field]) { filters.push(`d.${field}=?`); args.push(query[field]!); }
    }
    if (Number.isFinite(query.from)) { filters.push("d.time>=?"); args.push(Number(query.from)); }
    if (Number.isFinite(query.to)) { filters.push("d.time<=?"); args.push(Number(query.to)); }
    if (query.afterSequence !== undefined) { filters.push("d.seq>?"); args.push(query.afterSequence); }
    if (query.beforeSequence !== undefined) { filters.push("d.seq<=?"); args.push(query.beforeSequence); }
    if (before) { filters.push('(d.sourceOrder,d.position,d.rowid)<(?,?,?)'); args.push(before.sourceOrder, before.position, before.rowid); }
    // Mid-sized postings use indexed write-order traversal with a membership set;
    // this avoids sorting every matching document before yielding the first K.
    const select = `SELECT d.rowid,d.recordKey,d.seq,d.time,d.id,s.ordinal AS sourceOrder,d.position,d.chars
      FROM documents d${(orderedMembership || strategy === "ordered") ? " INDEXED BY document_write_order" : ""} JOIN sources s ON s.file=d.source WHERE ${eligible}${endpoint} ${filters.length ? "AND " + filters.join(" AND ") : ""}`;
    const duplicateQueryArgs: (string | number)[] = [];
    const duplicateClause = sourceClause(query, "s", duplicateQueryArgs);
    const duplicateEndpoint = endpointClause(query, 'd', duplicateQueryArgs);
    if (currentRecordLimit !== undefined) duplicateQueryArgs.push(currentRecordLimit);
    const duplicates = db.prepare(`SELECT d.rowid,d.recordKey,d.seq,d.time,d.id,s.ordinal AS sourceOrder,d.position,d.chars
      FROM documents d JOIN sources s ON s.file=d.source WHERE d.recordKey=? AND ${duplicateClause}${duplicateEndpoint}
      ${currentRecordLimit === undefined ? "" : "AND (s.current=0 OR d.position<?)"} ORDER BY s.ordinal,d.position,d.rowid LIMIT 1`);
    const payload = db.prepare("SELECT payload FROM documents WHERE rowid=?");
    const result: MessageContextRecord[] = [];
    let chars = 0;
    const maxChars = Math.max(1, Math.floor(query.maxChars ?? Number.MAX_SAFE_INTEGER));
    // Every record includes the shared storage overhead, even an empty body.
    // Stop when the remaining budget cannot fit another normalized record.
    const complete = () => result.length >= query.limit
      || (result.length > 0 && chars + MESSAGE_CONTEXT_RECORD_OVERHEAD_CHARS > maxChars);
    const collect = (row: SearchRow) => {
      const beganProjection = performance.now();
      try {
      if (result.length && chars + row.chars > maxChars) return;
      let record: MessageContextRecord;
      const serialized = payload.get(row.rowid)?.payload;
      try {
        record = JSON.parse(String(serialized)) as MessageContextRecord;
        if (!record || typeof record.text !== "string" || record.id !== row.id || record.time !== row.time
          || (record.sequence ?? 0) !== row.seq || messageHistoryStorage.recordKey(record) !== row.recordKey
          || messageHistoryStorage.charCost(record) !== row.chars) throw new Error();
      } catch {
        // Never propagate parser excerpts containing private message text.
        throw new Error("MESSAGE_HISTORY_INDEX_INTEGRITY: invalid_projection");
      }
      if (!messageHistoryStorage.matches(record, query, terms)) return;
      result.push(record); chars += row.chars;
      } finally { projectionMs += performance.now() - beganProjection; }
    };
    if (query.unified) {
      // SQLite orders the existing owner view. Only one requested window is projected into JS.
      const unifiedTerms=searchTerms(query.query ?? '');
      db.function('rabi_search_normalize',{deterministic:true},value=>normalizeSearchText(String(value ?? '')));
      const body="rabi_search_normalize(json_extract(d.payload,'$.text') || ' ' || d.sender || ' ' || d.target)";
      const title="rabi_search_normalize(substr(json_extract(d.payload,'$.text'),1,120))";
      const hits=unifiedTerms.map(()=>`(instr(${body},?)>0)`);
      const score=unifiedTerms.length ? '('+hits.join('+')+')*'+Math.max(1000,unifiedTerms.length+1)+'+('+unifiedTerms.map(()=>`(instr(${title},?)>0)`).join('+')+')' : 'CAST(0 AS INTEGER)';
      const idMatch = exactIdentifier === undefined ? '' : ` OR d.rowid IN (${identifierRows})`;
      const exact=hits.length ? ' AND ('+hits.join(query.queryMatch==='all'?' AND ':' OR ')+idMatch+')' : '';
      const kinds=query.unified.kinds.length?' AND d.kind IN ('+query.unified.kinds.map(()=>'?').join(',')+')':'';
      const stableId="COALESCE(NULLIF(d.id,''),CAST(json_extract(d.payload,'$.messageId') AS TEXT),'sequence:'||d.seq)";
      const order=query.unified.sort==='recent'?'d.time DESC':score+' DESC';
      const winnerArgs:(string|number)[]=[],winnerScope=sourceClause(query,'winner_source',winnerArgs);
      if(currentRecordLimit!==undefined)winnerArgs.push(currentRecordLimit);
      const winner=' AND d.rowid=(SELECT winner.rowid FROM documents winner JOIN sources winner_source ON winner_source.file=winner.source WHERE winner.recordKey=d.recordKey AND '+winnerScope
        +(currentRecordLimit===undefined?'':' AND (winner_source.current=0 OR winner.position<?)')+' ORDER BY winner_source.ordinal,winner.position,winner.rowid LIMIT 1)';
      const sql=select+exact+kinds+winner+' ORDER BY '+order+','+stableId+' COLLATE BINARY ASC,d.adapter COLLATE BINARY ASC,d.conversationKey COLLATE BINARY ASC,d.rowid ASC LIMIT ? OFFSET ?';
      const parameters=[...args,...unifiedTerms,...(exactIdentifier === undefined ? [] : [exactIdentifier, exactIdentifier]),...query.unified.kinds,...winnerArgs,...(query.unified.sort==='relevance'?[...unifiedTerms,...unifiedTerms]:[]),query.limit+1,query.unified.offset];
      let more=false;
      for (const row of db.prepare(sql).iterate(...parameters) as Iterable<SearchRow>) {
        candidates++;
        if (result.length>=query.limit || (result.length && chars+row.chars>maxChars)) {more=true;break;}
        collect(row);
      }
      return {...finish(result),page:{nextCursor:more?String(query.unified.offset+result.length):null,sourceSnapshot:unifiedSnapshot}};
    }
    // The source catalog and physical record positions define one stable write
    // order, including legacy rows without a sequence. Duplicate identity belongs
    // to the first write in the eligible source scope, before query filtering.
    // SQLite streams the index (or spills selective posting sorts to disk); JS
    // retains only the requested result window, never a corpus-sized map or array.
    const iterator = db.prepare(select + " ORDER BY d.sourceOrder DESC,d.position DESC,d.rowid DESC").iterate(...args) as Iterable<SearchRow>;
    let pageBudgetReached = false;
    for (const row of iterator) {
      candidates++;
      const winner = duplicates.get(row.recordKey, ...duplicateQueryArgs);
      if (winner?.rowid !== row.rowid) continue;
      // A page must retain an over-budget row for the next page, rather than skip it.
      if (query.page && result.length && chars + row.chars > maxChars) { pageBudgetReached = true; break; }
      collect(row);
      if (query.page) nextPageCursor = historyPageCursor(pageScope, row);
      if (complete()) return finish(result.reverse());
    }
    if (!pageBudgetReached) nextPageCursor = null;
    return finish(result.reverse());
  } catch (error) {
    if (error instanceof SyntaxError || (error instanceof Error && error.message.startsWith("MESSAGE_HISTORY_INDEX_INTEGRITY"))) {
      // Keep the damaged generation as evidence. The ordinary NOT_READY path
      // wakes the single background owner to rebuild from authoritative files.
      quarantineMessageIndexProjection(indexPath, reader.generation);
      throw new Error("MESSAGE_HISTORY_INDEX_NOT_READY: invalid_projection");
    }
    throw error;
  } finally {
    try { db.exec("ROLLBACK"); } catch { /* BEGIN may itself have failed. */ }
    reader.finish();
  }
}

/** Typed IPC response preserves the first target while a bounded service barrier waits for indexing. */
export function probeMessageHistoryIndex(directory: string, query: RecentMessageContextQuery, indexPath = messageHistoryIndexPath(directory),
  options: { target?: MessageHistorySearchTarget; proof?: MessageHistoryAppendProof; visibilityDeadlineAt?: number; ownerTarget?: MessageHistoryOwnerTarget } = {}): MessageHistorySearchProbe {
  const began = performance.now();
  try { return { ready: true, result: searchMessageHistoryIndexResult(directory, query, indexPath, options) }; }
  catch (error) {
    if (error instanceof MessageHistoryIndexLag) return { ready: false, reason: error.message, target: error.target, diagnostic: error.diagnostic,
      ...(error.externalTarget ? { externalTarget: error.externalTarget } : {}), elapsedMs: performance.now() - began };
    if (error instanceof Error && error.message.startsWith("MESSAGE_HISTORY_INDEX_NOT_READY")) return { ready: false, reason: "MESSAGE_HISTORY_INDEX_NOT_READY", target: options.target, elapsedMs: performance.now() - began };
    throw error;
  }
}
import { qqMessageParts, qqPartsPreview } from './shared/qqMessageParts.js';
