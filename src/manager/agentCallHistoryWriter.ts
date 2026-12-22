import { on } from "node:events";
import { DatabaseSync } from "node:sqlite";
import { parentPort, workerData, Worker } from "node:worker_threads";

export const progress = "device_call_search_progress";

/** Only derived rows and their watermark are written in this transaction.
 * The SQL is a fixed projection supplied by the call recorder. */
export function advanceBatch(db: DatabaseSync, projection: string, limit: number): boolean {
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 512) throw new RangeError("Invalid device history batch size.");
  db.exec("BEGIN IMMEDIATE");
  try {
    const row = db.prepare(`SELECT through, target FROM ${progress} WHERE id = 1`).get();
    if (!row) throw new Error("Missing device history search progress.");
    const target = Number(row.target);
    const rows = db.prepare(projection).all(row.through, target, limit);
    const through = rows.length < limit ? target : Math.max(...rows.map(item => Number(item.call_sequence)));
    db.prepare(`UPDATE ${progress} SET through = ? WHERE id = 1`).run(through);
    db.exec("COMMIT");
    return through < target;
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

export type CallHistoryRow = {
  callId: string;
  spanId: string;
  boundary: string;
  startedAt: string;
  relative: string;
  values: (string | number | null)[];
};
type RecordWrite = { type: "record"; rows: CallHistoryRow[]; dropped: number; conflicts: number };
type Write = RecordWrite | { type: "advance" } |
  { type: "title"; agentName: string; callId: string; agentType: string; sessionId: string };
export type CallHistoryReceipt = { stored: true; duplicate?: true; conflict?: boolean };
type Results = (CallHistoryReceipt | null)[];

function recorder(db: DatabaseSync, projection: string) {
  const duplicate = db.prepare("SELECT payload_path FROM spans WHERE call_id=? AND span_id=? AND boundary=?");
  const health = db.prepare("INSERT OR REPLACE INTO recording_state(id, dropped, conflicts) VALUES (1,?,?)");
  const title = db.prepare("UPDATE calls SET agent_name=? WHERE call_id=? AND agent_type=? AND session_id=? AND agent_name IS NOT ?");
  const span = db.prepare(`INSERT INTO spans(call_id, span_id, boundary, started_at, payload_path) VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(call_id, span_id, boundary) DO UPDATE SET payload_path=excluded.payload_path`);
  const upsert = db.prepare(`INSERT INTO calls(call_id, started_at, updated_at, source, agent_type, session_id, tool_name, operation_id,
    method, pathname, status, status_code, duration_ms, response_bytes, truncated, boundary, request_id, summary, capture_state, business_code, intent, target_key, controller_device_id, agent_name, execution_key, execution_intent)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
    ON CONFLICT(call_id) DO UPDATE SET updated_at=excluded.updated_at,
    source=CASE WHEN excluded.source='http' THEN calls.source ELSE excluded.source END,
    agent_type=COALESCE(NULLIF(excluded.agent_type,''), calls.agent_type), session_id=COALESCE(NULLIF(excluded.session_id,''), calls.session_id),
    tool_name=COALESCE(NULLIF(excluded.tool_name,''),calls.tool_name), operation_id=COALESCE(NULLIF(excluded.operation_id,''),calls.operation_id),
    method=COALESCE(NULLIF(excluded.method,''),calls.method), pathname=COALESCE(NULLIF(excluded.pathname,''),calls.pathname),
    status=excluded.status, status_code=COALESCE(excluded.status_code,calls.status_code), duration_ms=excluded.duration_ms,
    response_bytes=COALESCE(excluded.response_bytes,calls.response_bytes), truncated=MAX(calls.truncated,excluded.truncated),
    boundary=excluded.boundary, request_id=COALESCE(NULLIF(excluded.request_id,''),calls.request_id),
    summary=COALESCE(NULLIF(excluded.summary,''),calls.summary), capture_state=excluded.capture_state,
    business_code=COALESCE(excluded.business_code,calls.business_code),
    intent=COALESCE(excluded.intent,calls.intent), target_key=COALESCE(excluded.target_key,calls.target_key),
    controller_device_id=COALESCE(excluded.controller_device_id,calls.controller_device_id), agent_name=COALESCE(excluded.agent_name,calls.agent_name),
    execution_key=COALESCE(excluded.execution_key,calls.execution_key), execution_intent=COALESCE(excluded.execution_intent,calls.execution_intent)`);

  function persist(row: CallHistoryRow): CallHistoryReceipt {
    const { callId, spanId, boundary, startedAt, relative, values } = row;
    if (boundary !== "server") {
      const previous = duplicate.get(callId, spanId, boundary);
      if (previous) return { stored: true, duplicate: true, conflict: previous.payload_path !== relative };
    }
    span.run(callId, spanId, boundary, startedAt, relative);
    upsert.run(...values);
    return { stored: true };
  }

  function isolated(row: CallHistoryRow): CallHistoryReceipt | null {
    db.exec("SAVEPOINT observation");
    try { return persist(row); }
    catch {
      db.exec("ROLLBACK TO observation");
      return null;
    } finally { db.exec("RELEASE observation"); }
  }

  return (request: Write): Results | boolean => {
    if (request.type === "advance") return advanceBatch(db, projection, 512);
    if (request.type === "title") {
      const { agentName, callId, agentType, sessionId } = request;
      return Boolean(title.run(agentName, callId, agentType, sessionId, agentName).changes);
    }
    const { rows, dropped, conflicts } = request;
    db.exec("BEGIN IMMEDIATE");
    try {
      const results = rows.map(rows.length === 1 ? persist : isolated);
      health.run(dropped + results.filter(r => !r).length, conflicts + results.filter(r => r?.conflict).length);
      db.exec("COMMIT");
      return results;
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  };
}

// This module has only built-in imports so the source and packaged workers use
// the same entry. No request bodies, response bodies or credentials cross here.
if (parentPort && workerData?.kind === "call-history-writer") {
  const port = parentPort;
  const db = new DatabaseSync(workerData.file);
  const write = recorder(db, workerData.projection);
  port.on("message", (request: Write | "close") => {
    if (request === "close") {
      db.close();
      port.close();
      return;
    }
    try { port.postMessage({ result: write(request) }); }
    catch (error) { port.postMessage({ failed: true, code: (error as NodeJS.ErrnoException)?.code }); }
  });
}

/** AgentCallHistory serializes requests and drains them before closing. Never
 * replay a write when the worker exits before returning its commit receipt. */
export class CallHistoryWriter {
  private active?: { worker: Worker; replies: ReturnType<typeof on>; exited: Promise<void> };
  private writing = false;
  private readonly file: string;
  private readonly projection: string;

  constructor(file: string, projection: string) {
    this.file = file;
    this.projection = projection;
  }

  private start() {
    const source = new URL(import.meta.url).pathname.endsWith(".ts");
    const worker = new Worker(new URL(source ? "./agentCallHistoryWriter.ts" : "./agentCallHistoryWriter.js", import.meta.url), {
      execArgv: source ? ["--experimental-strip-types"] : [],
      workerData: { kind: "call-history-writer", file: this.file, projection: this.projection }
    });
    const replies = on(worker, "message", { close: ["exit"] });
    const exited = new Promise<void>(resolve => worker.once("exit", () => {
      if (this.active?.worker === worker) this.active = undefined;
      resolve();
    }));
    return { worker, replies, exited };
  }

  write(request: RecordWrite): Promise<Results>;
  write(request: Exclude<Write, RecordWrite>): Promise<boolean>;
  async write(request: Write): Promise<Results | boolean> {
    if (this.writing) throw new Error("Concurrent call-history writes must use the recorder queue.");
    const { worker, replies } = this.active ??= this.start();
    this.writing = true;
    worker.ref();
    try {
      worker.postMessage(request);
      const { value, done } = await replies.next();
      if (done) throw new Error("Call-history writer exited before acknowledging the transaction.");
      const reply = value[0];
      if (reply.failed) throw Object.assign(new Error("Call-history transaction failed."), { code: reply.code });
      return reply.result;
    } finally {
      this.writing = false;
      worker.unref();
    }
  }

  async close() {
    const current = this.active;
    if (!current) return;
    current.worker.ref();
    current.worker.postMessage("close");
    await current.exited;
  }
}
