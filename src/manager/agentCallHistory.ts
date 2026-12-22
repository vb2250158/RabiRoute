import fs from "node:fs/promises";
import { CallHistoryWriter, type CallHistoryRow } from "./agentCallHistoryWriter.js";
import { projection, prepareDeviceSearch } from "./agentCallHistorySearch.js";
import { ManagerReadWorkerPool } from "./managerReadWorkerPool.js";
import {
  actionExpression, controllerExpression, createDeviceSequenceIndex, deviceOperationFilter,
  deviceOperationList, deviceSequenceIndex, facetTable, prepareCallHistoryQuery, type readCallHistoryPage
} from "./agentCallHistoryQuery.js";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { gzip, gunzip } from "node:zlib";
import { promisify } from "node:util";
import type { IncomingMessage, ServerResponse } from "node:http";
import { redactCallValue } from "../../apps/rabi-agent/lib/call-observation.mjs";
import { deviceControlCallMetadata, deviceControlOperations, deviceExecutionKey, observedDeviceControlInput } from "./deviceControlCall.js";

const compress = promisify(gzip);
const decompress = promisify(gunzip);
const identifier = /^[a-zA-Z0-9._:-]{1,160}$/;
const sources = new Set(["mcp", "cli", "http", "sdk", "webgui"]);
const defaults = { enabled: true, captureBodies: true, maxBodyBytes: 4 * 1024 * 1024 };

export type CallObservation = {
  callId: string;
  spanId: string;
  boundary: "server" | "client" | "tool";
  source: string;
  startedAt: string;
  endedAt?: string;
  agentType?: string;
  sessionId?: string;
  toolName?: string;
  operationId?: string;
  requestId?: string;
  controlAction?: string;
  intent?: string;
  targetKey?: string;
  controllerDeviceId?: string;
  agentName?: string;
  executionKey?: string;
  executionIntent?: string;
  method?: string;
  pathname?: string;
  status: string;
  statusCode?: number;
  durationMs?: number;
  responseBytes?: number;
  request?: unknown;
  response?: unknown;
  truncated?: boolean;
};

export type CallHistoryQuery = { limit?: number; cursor?: string; source?: string; status?: string; sessionId?: string; query?: string; from?: string; to?: string; deviceControl?: "1"; grouped?: "1"; groupKey?: string; match?: "any" | "all"; controller?: string; targetKey?: string; action?: string };

function deviceFacetEntries(prefix = "") {
  return {
    controller: `json_array(${controllerExpression(prefix)}, ${prefix}controller_device_id, ${prefix}agent_type, ${prefix}session_id, ${prefix}agent_name, ${prefix}source)`,
    action: `CASE WHEN ${prefix}summary != '' THEN ${actionExpression(prefix + "summary")} END`,
  };
}

function ensureDeviceHistoryIndex(db: DatabaseSync) {
  const index = db.prepare("SELECT sql FROM sqlite_schema WHERE type = 'index' AND name = ?").get(deviceSequenceIndex);
  if (index?.sql === createDeviceSequenceIndex) return;
  const current = deviceFacetEntries();
  const old = deviceFacetEntries("OLD."), next = deviceFacetEntries("NEW.");
  const isDevice = (row: string) => `${row}.operation_id IN (${deviceOperationList})`;
  const add = (kind: string, value: string) => `INSERT INTO ${facetTable}(kind, value, count)
    SELECT '${kind}', ${value}, 1 WHERE ${isDevice("NEW")} AND (${value}) IS NOT NULL
    ON CONFLICT(kind, value) DO UPDATE SET count = count + 1;`;
  const remove = (kind: string, value: string) => `UPDATE ${facetTable} SET count = count - 1
    WHERE kind = '${kind}' AND value = (${value}) AND ${isDevice("OLD")};
    DELETE FROM ${facetTable} WHERE kind = '${kind}' AND value = (${value}) AND count = 0;`;
  db.exec("BEGIN IMMEDIATE");
  try {
    for (const kind of ["controller", "action"] as const) {
      for (const event of ["insert", "update", "delete"]) db.exec(`DROP TRIGGER IF EXISTS calls_device_${kind}_${event}`);
    }
    db.exec(`DROP INDEX IF EXISTS ${deviceSequenceIndex};
      DROP TABLE IF EXISTS ${facetTable};
      CREATE TABLE ${facetTable} (kind TEXT NOT NULL, value TEXT NOT NULL, count INTEGER NOT NULL,
        PRIMARY KEY(kind, value)) WITHOUT ROWID;`);
    for (const kind of ["controller", "action"] as const) {
      db.exec(`INSERT INTO ${facetTable}(kind, value, count)
        SELECT '${kind}', ${current[kind]}, COUNT(*) FROM calls WHERE ${deviceOperationFilter}
          AND (${current[kind]}) IS NOT NULL GROUP BY 2;
        CREATE TRIGGER calls_device_${kind}_insert AFTER INSERT ON calls
          WHEN ${isDevice("NEW")} BEGIN ${add(kind, next[kind])} END;
        CREATE TRIGGER calls_device_${kind}_delete AFTER DELETE ON calls
          WHEN ${isDevice("OLD")} BEGIN ${remove(kind, old[kind])} END;
        CREATE TRIGGER calls_device_${kind}_update AFTER UPDATE ON calls
          WHEN ((${isDevice("OLD")}) IS TRUE OR (${isDevice("NEW")}) IS TRUE)
            AND (((${isDevice("OLD")}) IS TRUE) IS NOT ((${isDevice("NEW")}) IS TRUE)
              OR (${old[kind]}) IS NOT (${next[kind]}))
          BEGIN ${remove(kind, old[kind])} ${add(kind, next[kind])} END;`);
    }
    db.exec(createDeviceSequenceIndex);
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

function boundedText(value: unknown, limit = 500): string {
  return typeof value === "string" ? value.slice(0, limit) : "";
}

function responseStatus(statusCode: number, body: unknown): string {
  const value = body as { code?: number; ok?: boolean; uncertain?: boolean } | null;
  if (value?.uncertain) return "uncertain";
  if (statusCode >= 400 || value?.ok === false || value?.code === -1) return "failed";
  return statusCode === 202 ? "accepted" : "succeeded";
}

function bodyValue(bytes: Buffer[], contentType: string, truncated: boolean): unknown {
  if (!bytes.length) return null;
  if (!/json|text|xml|javascript|form-urlencoded/.test(contentType)) return { mediaType: contentType || "application/octet-stream", captured: "metadata" };
  if (truncated) return { captured: "omitted", reason: "size-limit", truncated: true };
  const text = Buffer.concat(bytes).toString("utf8");
  try { return JSON.parse(text); } catch { return text; }
}

async function storePayload(file: string, bytes: Buffer, createDirectory = true): Promise<void> {
  try { await fs.writeFile(file, bytes, { flag: "wx" }); }
  catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "EEXIST") return;
    if (code !== "ENOENT" || !createDirectory) throw error;
    // Usually only the first observation of the day needs this syscall.
    await fs.mkdir(path.dirname(file), { recursive: true });
    await storePayload(file, bytes, false);
  }
}

/** Original call observations and compressed payloads share this single owner. */
export class AgentCallHistory {
  private database?: DatabaseSync;
  private readers?: ManagerReadWorkerPool;
  private opening?: Promise<void>;
  private readonly writer: CallHistoryWriter;
  private writes: Promise<void> = Promise.resolve();
  private pending = 0;
  private batch?: CallObservation[];
  private closing = false;
  private indexing?: Promise<void>;
  private indexError?: string;
  private lastError?: string;
  private revision = 0;
  private droppedObservations = 0;
  private observationConflicts = 0;
  private listeners = new Set<() => void>();
  private subscriptions = new Set<() => void>();
  private config = { ...defaults };
  readonly directory: string;

  constructor(rootDir: string) {
    this.directory = path.join(rootDir, "data", ".runtime", "call-history");
    this.writer = new CallHistoryWriter(path.join(this.directory, "calls.sqlite"), projection);
  }

  private open(): Promise<void> {
    return this.opening ??= (async () => {
      await fs.mkdir(this.directory, { recursive: true });
      try { this.config = this.validateConfig(JSON.parse(await fs.readFile(path.join(this.directory, "config.json"), "utf8"))); }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
      const database = new DatabaseSync(path.join(this.directory, "calls.sqlite"));
      database.exec(`PRAGMA journal_mode=WAL;
        CREATE TABLE IF NOT EXISTS calls (
          sequence INTEGER PRIMARY KEY AUTOINCREMENT, call_id TEXT UNIQUE NOT NULL,
          started_at TEXT NOT NULL, updated_at TEXT NOT NULL, source TEXT NOT NULL,
          agent_type TEXT, session_id TEXT, tool_name TEXT, operation_id TEXT,
          method TEXT, pathname TEXT, status TEXT NOT NULL, status_code INTEGER,
          duration_ms REAL, response_bytes INTEGER, truncated INTEGER NOT NULL DEFAULT 0,
          boundary TEXT NOT NULL, request_id TEXT, summary TEXT NOT NULL DEFAULT '',
          capture_state TEXT NOT NULL DEFAULT 'complete', business_code TEXT, intent TEXT, target_key TEXT, controller_device_id TEXT, agent_name TEXT
        );
        CREATE INDEX IF NOT EXISTS calls_session ON calls(session_id, sequence DESC);
        CREATE INDEX IF NOT EXISTS calls_source ON calls(source, sequence DESC);
        CREATE INDEX IF NOT EXISTS calls_operation ON calls(operation_id, sequence DESC);
        CREATE TABLE IF NOT EXISTS spans (
          call_id TEXT NOT NULL, span_id TEXT NOT NULL, boundary TEXT NOT NULL,
          started_at TEXT NOT NULL, payload_path TEXT NOT NULL,
          PRIMARY KEY(call_id, span_id, boundary)
        );
        CREATE TABLE IF NOT EXISTS recording_state (id INTEGER PRIMARY KEY, dropped INTEGER NOT NULL, conflicts INTEGER NOT NULL);`);
      const columns = database.prepare("PRAGMA table_info(calls)").all() as { name: string }[];
      if (!columns.some(column => column.name === "capture_state")) database.exec("ALTER TABLE calls ADD COLUMN capture_state TEXT NOT NULL DEFAULT 'complete'");
      if (!columns.some(column => column.name === "business_code")) database.exec("ALTER TABLE calls ADD COLUMN business_code TEXT");
      if (!columns.some(column => column.name === "intent")) database.exec("ALTER TABLE calls ADD COLUMN intent TEXT");
      if (!columns.some(column => column.name === "target_key")) database.exec("ALTER TABLE calls ADD COLUMN target_key TEXT");
      if (!columns.some(column => column.name === "controller_device_id")) database.exec("ALTER TABLE calls ADD COLUMN controller_device_id TEXT");
      if (!columns.some(column => column.name === "agent_name")) database.exec("ALTER TABLE calls ADD COLUMN agent_name TEXT");
      if (!columns.some(column => column.name === "execution_key")) database.exec("ALTER TABLE calls ADD COLUMN execution_key TEXT");
      if (!columns.some(column => column.name === "execution_intent")) database.exec("ALTER TABLE calls ADD COLUMN execution_intent TEXT");
      database.exec("CREATE INDEX IF NOT EXISTS calls_execution ON calls(execution_key, sequence) WHERE execution_key IS NOT NULL");
      try { ensureDeviceHistoryIndex(database); }
      catch (error) { database.close(); throw error; }
      const spanColumns = database.prepare("PRAGMA table_info(spans)").all() as { pk: number }[];
      if (spanColumns.filter(column => column.pk > 0).length === 2) database.exec(`BEGIN IMMEDIATE;
        ALTER TABLE spans RENAME TO previous_spans;
        CREATE TABLE spans (call_id TEXT NOT NULL, span_id TEXT NOT NULL, boundary TEXT NOT NULL, started_at TEXT NOT NULL, payload_path TEXT NOT NULL, PRIMARY KEY(call_id, span_id, boundary));
        INSERT INTO spans SELECT * FROM previous_spans; DROP TABLE previous_spans; COMMIT;`);
      const health = database.prepare("SELECT dropped, conflicts FROM recording_state WHERE id=1").get() as { dropped: number; conflicts: number } | undefined;
      this.droppedObservations += health?.dropped ?? 0;
      this.observationConflicts += health?.conflicts ?? 0;
      this.database = database;
      try {
        if (prepareDeviceSearch(database) && !this.closing) {
          this.indexing = this.indexDeviceHistory().catch(error => this.noteIndexFailure(error));
        }
      } catch (error) { this.noteIndexFailure(error); }
    })();
  }

  // A commit can wait on the filesystem for hundreds of milliseconds. Keep
  // both background work and live writes on one worker, one batch at a time.
  private async indexDeviceHistory() {
    while (!this.closing) {
      const next = this.writes.then(() => this.closing ? false : this.writer.write({ type: "advance" }));
      this.writes = next.then(() => {}, () => {});
      if (!await next) return;
    }
  }

  private noteIndexFailure(error: unknown) {
    const code = (error as NodeJS.ErrnoException)?.code;
    this.indexError = "Device history search index unavailable" + (code ? " (" + code + ")" : "");
  }

  configuration() { return { ...this.config }; }

  private validateConfig(value: any) {
    if (typeof value?.enabled !== "boolean" || typeof value?.captureBodies !== "boolean" || !Number.isSafeInteger(value.maxBodyBytes)
      || value.maxBodyBytes < 1024 || value.maxBodyBytes > 16 * 1024 * 1024) throw new Error("Invalid call-history configuration.");
    return { enabled: value.enabled, captureBodies: value.captureBodies, maxBodyBytes: value.maxBodyBytes };
  }

  async configure(value: unknown) {
    await this.open();
    const config = this.validateConfig(value);
    const file = path.join(this.directory, "config.json");
    const temporary = file + "." + randomUUID() + ".tmp";
    await fs.writeFile(temporary, JSON.stringify(config) + "\n");
    await fs.rename(temporary, file);
    this.config = config;
    this.changed();
    return this.configuration();
  }

  /** Observation failure affects diagnostics only. Calls retain their original result. */
  record(input: CallObservation): void {
    if (this.closing || !this.config.enabled) return;
    if (this.pending >= 256) { this.droppedObservations++; this.lastError = "Call-history write queue is full. Some observations were not captured."; return; }
    this.pending++;
    // Never wait to form a batch. Group small observations only while a write
    // is already pending. Keep large payloads on their own memory budget.
    const headers = (input.request as { headers?: Record<string, unknown> } | undefined)?.headers;
    const bytes = Number(headers?.["content-length"] ?? 0) + (input.responseBytes ?? 0);
    const small = !input.truncated && !headers?.["transfer-encoding"] && bytes >= 0 && bytes <= 64 * 1024;
    if (small && this.batch && this.batch.length < 16) {
      this.batch.push(input);
      return;
    }
    const batch = [input];
    this.batch = small ? batch : undefined;
    this.writes = this.writes.then(async () => {
      if (this.batch === batch) this.batch = undefined;
      await this.open();
      if (!this.config.enabled) return;
      const prepared = await Promise.allSettled(batch.map(item => this.prepareRow(item)));
      const rows = prepared.flatMap(item => item.status === "fulfilled" ? [item.value] : []);
      const omitted = batch.length - rows.length;
      const results = rows.length ? await this.commitRows(rows, omitted) : [];
      const dropped = omitted + results.filter(r => !r).length;
      this.droppedObservations += dropped;
      this.lastError = dropped ? "A call-history observation could not be persisted." : undefined;
      this.changed();
    }).catch(() => { this.droppedObservations += batch.length; this.lastError = "A call-history observation could not be persisted."; })
      .finally(() => { this.pending -= batch.length; });
  }

  async ingest(input: unknown) {
    const value = input as CallObservation;
    if (!value || !identifier.test(value.callId) || !identifier.test(value.spanId) || !["client", "tool"].includes(value.boundary)
      || !Number.isFinite(Date.parse(value.startedAt)) || typeof value.status !== "string") throw Object.assign(new Error("Invalid client observation."), { statusCode: 400 });
    await this.open();
    if (this.closing) throw new Error("Call history is stopping.");
    if (!this.config.enabled) return { stored: true, captured: false, reason: "disabled" };
    // The receipt is acknowledged only after this exact observation is durable.
    this.batch = undefined;
    const write = this.writes.then(async () => {
      const [receipt] = await this.commitRows([await this.prepareRow(value)]);
      if (!receipt) throw new Error("A client observation could not be persisted.");
      return receipt;
    });
    this.writes = write.then(() => {}, () => { this.lastError = "A client observation could not be persisted."; });
    const result = await write;
    this.changed();
    return result;
  }

  private async commitRows(rows: CallHistoryRow[], omitted = 0) {
    const receipts = await this.writer.write({
      type: "record", rows, dropped: this.droppedObservations + omitted, conflicts: this.observationConflicts
    });
    this.observationConflicts += receipts.filter(receipt => receipt?.conflict).length;
    return receipts;
  }

  private async prepareRow(input: CallObservation): Promise<CallHistoryRow> {
    if (!identifier.test(input.callId) || !identifier.test(input.spanId)) throw new Error("Invalid call identity.");
    const headers = (input.request as { headers?: Record<string, unknown> } | undefined)?.headers;
    const secrets = Object.entries(headers ?? {}).flatMap(([key, value]) => {
      if (typeof value !== "string") return [];
      if (key.toLowerCase() === "authorization") return [value.replace(/^Bearer\s+/i, "")];
      return /token|api[-_]?key|secret/i.test(key) ? [value] : [];
    }).filter(value => value.length >= 8);
    const safe = redactCallValue(input, 0, new WeakSet(), secrets) as CallObservation;
    const record = { ...safe, source: sources.has(safe.source) ? safe.source : "http", pathname: boundedText(safe.pathname, 4096),
      toolName: boundedText(safe.toolName), operationId: boundedText(safe.operationId), agentType: boundedText(safe.agentType),
      sessionId: boundedText(safe.sessionId), status: boundedText(safe.status, 40) };
    const operation = deviceControlOperations.includes(record.operationId);
    const metadata = operation && record.boundary === "server"
      ? deviceControlCallMetadata(record.operationId, record.pathname, (record.request as { body?: Record<string, unknown> })?.body ?? {})
      : {};
    const intentValue = operation && record.boundary === "server" ? input.intent ?? metadata.intent : undefined;
    const intent = typeof intentValue === "string" ? (redactCallValue("Intent: " + intentValue, 0, new WeakSet(), secrets) as string).slice(8) : "";
    if (intent) record.intent = intent;
    const targetKey = operation && record.boundary === "server" ? boundedText(record.targetKey ?? metadata.targetKey, 272) : "";
    const controllerDeviceId = operation && record.boundary === "server" ? boundedText(record.controllerDeviceId, 256) : "";
    const agentName = operation && record.boundary === "server" ? boundedText(record.agentName, 240) : "";
    const executionKey = operation && record.boundary === "server" && /^execution:[a-f0-9]{64}$/.test(record.executionKey ?? "") ? record.executionKey : undefined;
    const executionIntent = executionKey ? boundedText(record.executionIntent, 240) : "";
    if (!this.config.captureBodies) { record.request = { captured: "disabled" }; record.response = { captured: "disabled" }; }
    for (const side of ["request", "response"] as const) {
      const bytes = Buffer.byteLength(JSON.stringify(record[side]) ?? "");
      if (bytes > this.config.maxBodyBytes) {
        record[side] = { captured: "omitted", reason: "size-limit", bytes };
        record.truncated = true;
      }
    }
    let payload = JSON.stringify(record);
    if (Buffer.byteLength(payload) > this.config.maxBodyBytes * 3) {
      record.request = { captured: "omitted", reason: "payload-budget" };
      record.response = { captured: "omitted", reason: "payload-budget" };
      record.truncated = true;
      payload = JSON.stringify(record);
    }
    const digest = createHash("sha256").update(payload).digest("hex");
    const date = new Date(input.startedAt).toISOString().slice(0, 10);
    const relative = path.join("payloads", date, digest + ".json.gz");
    const file = path.join(this.directory, relative);
    await storePayload(file, await compress(payload));
    const response = record.response as any;
    const body = response?.body ?? response;
    const result = body?.data ?? body?.bodyJson?.data;
    const items = result?.items;
    const request = record.request as any;
    const query = boundedText(request?.query?.q ?? request?.query?.query, 300);
    const details = operation ? [
      boundedText(record.controlAction ?? request?.body?.action, 80), boundedText(request?.body?.target?.kind, 80),
      boundedText(request?.body?.target?.instanceId ?? request?.body?.target?.deviceId ?? request?.body?.target?.bridgeId, 160),
      boundedText(request?.body?.requestId, 160), boundedText(result?.recording?.recordingId, 40),
    ] : [];
    const summary = [query, Array.isArray(items) ? `${items.length} items${result.coverage?.state ? " · " + boundedText(result.coverage.state, 40) : ""}` : "", ...details].filter(Boolean).join(" · ");
    const omitted = [record.request, request?.body, record.response, response?.body].some(value => value?.captured === "omitted");
    const captureState = !this.config.captureBodies ? "disabled" : record.truncated || omitted ? "partial"
      : response?.body?.captured === "metadata" || response?.bodyBytes?.captured === "metadata" ? "metadata"
      : record.status === "running" ? "pending" : "complete";
    const businessCode = body && typeof body === "object" && Object.hasOwn(body, "code") ? JSON.stringify(body.code).slice(0, 120) : null;
    return {
      callId: record.callId, spanId: record.spanId, boundary: record.boundary,
      startedAt: record.startedAt, relative,
      values: [record.callId, record.startedAt, record.endedAt ?? record.startedAt, record.source, record.agentType || null,
        record.sessionId || null, record.toolName || null, record.operationId || null, record.method ?? null, record.pathname || null,
        record.status, record.statusCode ?? null, record.durationMs ?? null, record.responseBytes ?? null, record.truncated ? 1 : 0,
        record.boundary, record.requestId ?? null, summary, captureState, businessCode, intent || null, targetKey || null, controllerDeviceId || null, agentName || null,
        executionKey ?? null, executionIntent || null]
    };
  }

  async list(query: CallHistoryQuery = {}, signal?: AbortSignal) {
    signal?.throwIfAborted();
    await this.open();
    await this.writes;
    signal?.throwIfAborted();
    if (this.closing) throw new Error("Call history is closing.");
    const latest = this.database!.prepare("SELECT MAX(sequence) AS value FROM calls").get();
    const request = prepareCallHistoryQuery(query, Number(latest?.value ?? 0));
    const revision = this.revision;
    const recording = { ...this.configuration(), pending: this.pending, dropped: this.droppedObservations,
      conflicts: this.observationConflicts, lastError: this.lastError ?? this.indexError ?? null };
    // Keep expensive text scans off the recorder's event loop. One additional
    // reader lets the diagnostics page open during a full-history search.
    const readers = this.readers ??= new ManagerReadWorkerPool({
      maxConcurrency: 2, maxQueue: 8, timeoutKey: "worker.callHistory", timeoutMs: 60_000
    });
    const page = await readers.run<ReturnType<typeof readCallHistoryPage>>({
      type: "agent_call_history_page", databasePath: path.join(this.directory, "calls.sqlite"), request
    }, { signal });
    return { ...page, recording, revision };
  }

  async listStages(callId: string) {
    if (!identifier.test(callId)) return null;
    await this.open(); await this.writes;
    const stages = this.database!.prepare("SELECT span_id AS spanId, boundary, started_at AS startedAt FROM spans WHERE call_id=? ORDER BY started_at, span_id").all(callId);
    return stages.length ? { callId, stages } : null;
  }

  async detail(callId: string, spanId?: string, boundary?: string) {
    if (!identifier.test(callId)) return null;
    if (spanId && (!identifier.test(spanId) || !["server", "client", "tool"].includes(boundary ?? ""))) return null;
    await this.open(); await this.writes;
    const rows = (spanId
      ? this.database!.prepare("SELECT payload_path FROM spans WHERE call_id=? AND span_id=? AND boundary=?").all(callId, spanId, boundary!)
      : this.database!.prepare("SELECT payload_path FROM spans WHERE call_id=? ORDER BY started_at, span_id").all(callId)) as { payload_path: string }[];
    if (!rows.length) return null;
    const stages = await Promise.all(rows.map(async row => {
      try { return JSON.parse((await decompress(await fs.readFile(path.join(this.directory, row.payload_path)))).toString("utf8")); }
      catch { return { status: "unavailable", error: "Stored observation payload is unavailable." }; }
    }));
    return { callId, stages };
  }

  private changed() { this.revision++; for (const listener of this.listeners) listener(); }

  events() {
    let pending = true;
    let heartbeat = false;
    let closed = false;
    let wake: (() => void) | undefined;
    const changed = () => { pending = true; wake?.(); wake = undefined; };
    // event-driven-allow: SSE protocol keepalive; no business state is queried.
    const timer = setInterval(() => { heartbeat = true; wake?.(); wake = undefined; }, 20_000);
    timer.unref?.();
    const cancel = () => { closed = true; clearInterval(timer); this.listeners.delete(changed); this.subscriptions.delete(cancel); wake?.(); wake = undefined; };
    this.listeners.add(changed);
    this.subscriptions.add(cancel);
    const self = this;
    return { cancel, frames: (async function* () {
      try {
        while (!closed) {
          if (!pending && !heartbeat) await new Promise<void>(resolve => { wake = resolve; });
          if (closed) break;
          const changed = pending;
          pending = false;
          heartbeat = false;
          yield changed ? { event: "changed", data: { revision: self.revision } } : { comment: "keepalive" };
        }
      } finally { cancel(); }
    })() };
  }

  observeHttp(request: IncomingMessage, response: ServerResponse, requestId: string, resolveOperation: () => string | undefined,
    resolveController?: () => { deviceId?: string; agentName?: string; title?: Promise<string | undefined> } | undefined): void {
    let url: URL;
    try { url = new URL(request.url ?? "/", "http://manager"); } catch { return; }
    if (!this.config.enabled || url.pathname.startsWith("/api/diagnostics/calls") || url.pathname === "/api/events" || url.pathname.endsWith("/events") || url.pathname === "/meta"
      || !url.pathname.startsWith("/api/") && !url.pathname.startsWith("/gateways/")) return;
    const header = (name: string) => boundedText(request.headers[name], 160);
    // The header only defers the running row. A successfully authorized desktop read
    // is the only outcome eligible to skip persistence entirely.
    const desktopPoll = request.method === "POST" && header("x-rabiroute-web-desktop-poll") === "1"
      && (url.pathname === "/api/device-control/execute" || /^\/api\/lan-agent\/instances\/[^/]+\/computer$/.test(url.pathname));
    const supplied = header("x-rabiroute-call-id");
    const startedAt = new Date().toISOString();
    const source = header("x-rabiroute-call-source");
    const requestChunks: Buffer[] = [], responseChunks: Buffer[] = [];
    let requestBytes = 0, responseBytes = 0;
    const limit = this.config.captureBodies ? this.config.maxBodyBytes : 0;
    if (!desktopPoll) this.record({ callId: identifier.test(supplied) ? supplied : requestId, spanId: requestId, boundary: "server", source,
      startedAt, agentType: header("x-rabiroute-agent-type"), sessionId: header("x-rabiroute-session-id"), toolName: header("x-rabiroute-tool-name"),
      requestId, method: request.method, pathname: url.pathname, status: "running", request: { query: Object.fromEntries(url.searchParams) } });
    const collect = (chunks: Buffer[], chunk: unknown, used: number, encoding?: BufferEncoding) => {
      if (typeof chunk !== "string" && !(chunk instanceof Uint8Array)) return used;
      const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as any, encoding);
      if (used < limit) chunks.push(Buffer.from(bytes.subarray(0, limit - used)));
      return used + bytes.byteLength;
    };
    // Tapping emit preserves the original reader's flow control and body ownership.
    const emit = request.emit;
    request.emit = function(this: IncomingMessage, event: string | symbol, ...args: any[]) {
      if (event === "data") requestBytes = collect(requestChunks, args[0], requestBytes);
      return Reflect.apply(emit, this, [event, ...args]);
    } as typeof request.emit;
    const write = response.write, end = response.end;
    response.write = function(this: ServerResponse, chunk: any, ...args: any[]) {
      responseBytes = collect(responseChunks, chunk, responseBytes, typeof args[0] === "string" ? args[0] as BufferEncoding : undefined);
      return Reflect.apply(write, this, [chunk, ...args]);
    } as typeof response.write;
    response.end = function(this: ServerResponse, chunk?: any, ...args: any[]) {
      responseBytes = collect(responseChunks, chunk, responseBytes, typeof args[0] === "string" ? args[0] as BufferEncoding : undefined);
      return Reflect.apply(end, this, [chunk, ...args]);
    } as typeof response.end;
    let completed = false;
    const finish = (cancelled: boolean) => {
      if (completed) return;
      completed = true;
      const control = observedDeviceControlInput(request);
      const executionKey = deviceExecutionKey(header("x-rabiroute-device-execution"), control)
        ?? deviceExecutionKey(response.getHeader("x-rabiroute-control-session"), control);
      if (desktopPoll && control?.webDesktop && !cancelled && response.statusCode === 200
        && (control.controlAction === "screen.capture" || control.controlAction === "control.status")) return;
      const body = bodyValue(responseChunks, String(response.getHeader("content-type") ?? ""), responseBytes > limit);
      const redactWebInput = control?.webDesktop && control.controlAction === "input.execute";
      const redactApk = control?.controlAction === "adb.install.chunk";
      const redactAdbLogs = control?.controlAction === "adb.logs.read";
      let controller: ReturnType<NonNullable<typeof resolveController>>;
      try { if (control) controller = resolveController?.(); }
      catch { /* Controller attribution can expire while the request is settling. */ }
      this.record({ callId: identifier.test(supplied) ? supplied : requestId, spanId: requestId, boundary: "server", source: control?.webgui ? "webgui" : source,
        startedAt, endedAt: new Date().toISOString(), agentType: control?.agentType ?? header("x-rabiroute-agent-type"), sessionId: control?.sessionId ?? header("x-rabiroute-session-id"),
        controlAction: control?.controlAction, intent: control?.intent, targetKey: control?.targetKey, executionKey,
        agentName: control?.agentName ?? controller?.agentName, controllerDeviceId: control?.controllerDeviceId ?? controller?.deviceId,
        toolName: header("x-rabiroute-tool-name"), operationId: resolveOperation(), requestId, method: request.method, pathname: url.pathname,
        status: cancelled ? "cancelled" : responseStatus(response.statusCode, body), statusCode: response.statusCode,
        durationMs: Math.max(0, Date.now() - Date.parse(startedAt)), responseBytes,
        request: { query: Object.fromEntries(url.searchParams), queryValues: Object.fromEntries([...new Set(url.searchParams.keys())].map(key => [key, url.searchParams.getAll(key)])), headers: { ...request.headers },
          body: redactApk ? { captured: "redacted", reason: "APK bytes" }
            : redactWebInput ? { captured: "redacted", reason: "interactive keyboard and pointer input" }
            : bodyValue(requestChunks, String(request.headers["content-type"] ?? ""), requestBytes > limit) },
        response: { statusCode: response.statusCode, headers: response.getHeaders(),
          body: redactAdbLogs ? { captured: "redacted", reason: "application logs" } : body },
        truncated: limit > 0 && (requestBytes > limit || responseBytes > limit) });
      if (controller?.title && control?.agentType && control.sessionId) {
        const callId = identifier.test(supplied) ? supplied : requestId;
        void controller.title.then(title => {
          if (!title || this.closing || !this.config.enabled) return;
          this.batch = undefined;
          this.writes = this.writes.then(async () => {
            if (!this.config.enabled || !this.database) return;
            const updated = await this.writer.write({ type: "title", agentName: boundedText(redactCallValue(title), 240),
              callId, agentType: control.agentType!, sessionId: control.sessionId! });
            if (updated) this.changed();
          }).catch(() => { /* The recorded adapter is still available. */ });
        }).catch(() => { /* Preserve the recorded adapter when its session title is unavailable. */ });
      }
      requestChunks.length = 0; responseChunks.length = 0;
    };
    response.once("finish", () => finish(false));
    response.once("close", () => finish(!response.writableFinished));
  }

  async close() {
    this.closing = true;
    for (const cancel of [...this.subscriptions]) cancel();
    await this.writes;
    await this.opening?.catch(() => undefined);
    await this.indexing;
    try { await Promise.all([this.writer.close(), this.readers?.stop()]); }
    finally {
      this.database?.close();
      this.database = undefined;
    }
  }
}
