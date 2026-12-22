import { advanceBatch, progress } from "./agentCallHistoryWriter.js";
import type { DatabaseSync } from "node:sqlite";
import { deviceControlOperations } from "./deviceControlCall.js";

// Keep the partial-index predicate literal so SQLite can select it at prepare time.
export const deviceOperationList = deviceControlOperations.map(id => "'" + id.replaceAll("'", "''") + "'").join(", ");
export const deviceOperationFilter = `operation_id IN (${deviceOperationList})`;
export const deviceSequenceIndex = "calls_device_sequence";
export const createDeviceSequenceIndex = `CREATE INDEX ${deviceSequenceIndex} ON calls(sequence DESC) WHERE ${deviceOperationFilter}`;

export const searchTable = "device_call_search";
const createSearchTable = `CREATE TABLE ${searchTable} (call_sequence INTEGER PRIMARY KEY, content TEXT NOT NULL)`;

// The reader and the three triggers use the exact same text, including spaces,
// SQLite case folding and optional fields. Never copy raw request or reply bodies.
export function deviceSearchText(prefix = "") {
  const fields = ["operation_id", "pathname", "tool_name", "call_id", "summary", "intent", "target_key", "request_id", "status"];
  return "lower(" + fields.map(name => `COALESCE(${prefix}${name},'')`).join(" || ' ' || ") + ")";
}

const nextDevice = "NEW." + deviceOperationFilter;
const oldDevice = "OLD." + deviceOperationFilter;
const insert = `INSERT INTO ${searchTable}(call_sequence, content)
  SELECT NEW.sequence, ${deviceSearchText("NEW.")} WHERE ${nextDevice}
  ON CONFLICT(call_sequence) DO UPDATE SET content = excluded.content;`;
const remove = `DELETE FROM ${searchTable} WHERE call_sequence = OLD.sequence;`;
const handlers = {
  insert: `AFTER INSERT ON calls WHEN ${nextDevice} BEGIN ${insert} END`,
  update: `AFTER UPDATE ON calls WHEN (${oldDevice}) OR (${nextDevice}) BEGIN ${remove} ${insert} END`,
  delete: `AFTER DELETE ON calls WHEN ${oldDevice} BEGIN ${remove} END`
};
const declarations = Object.entries(handlers).map(([name, sql]) => `CREATE TRIGGER ${searchTable}_${name} ${sql}`);
type Build = { through: number; target: number };

function state(db: DatabaseSync): Build | undefined {
  const schema = db.prepare("SELECT name, sql FROM sqlite_schema WHERE name IN (?, ?) OR (type='trigger' AND tbl_name='calls')").all(progress, searchTable);
  if (!schema.some(row => row.name === progress) || !schema.some(row => row.sql === createSearchTable)
      || !declarations.every(sql => schema.some(row => row.sql === sql))) return;
  return db.prepare(`SELECT through, target FROM ${progress} WHERE id = 1`).get() as Build | undefined;
}

/** A reader takes this decision inside the same WAL snapshot as its page. */
export function deviceSearchReady(db: DatabaseSync): boolean {
  const row = state(db);
  return !!row && row.through >= row.target;
}

/** Called by the sole call recorder. New and changed rows are covered atomically
 * before any historical work begins. Old readers can keep using the source rows. */
export function prepareDeviceSearch(db: DatabaseSync): boolean {
  const row = state(db);
  if (row) return row.through < row.target;
  // Only replace a projection previously owned by this recorder.
  const existing = db.prepare("SELECT name, sql FROM sqlite_schema WHERE name IN (?, ?)").all(progress, searchTable);
  if (existing.length && (existing.length !== 2 || !existing.some(x => x.sql === createSearchTable))) {
    throw new Error("Unrecognized device history search tables.");
  }
  db.exec("BEGIN IMMEDIATE");
  try {
    db.exec(`CREATE TABLE IF NOT EXISTS ${progress} (id INTEGER PRIMARY KEY CHECK(id=1), through INTEGER NOT NULL,
      target INTEGER NOT NULL);
      DROP TABLE IF EXISTS ${searchTable};
      ${createSearchTable};`);
    for (const name of Object.keys(handlers)) db.exec(`DROP TRIGGER IF EXISTS ${searchTable}_${name}`);
    for (const sql of declarations) db.exec(sql);
    const target = Number(db.prepare(`SELECT max(sequence) AS n FROM calls INDEXED BY ${deviceSequenceIndex}
      WHERE ${deviceOperationFilter}`).get()?.n ?? 0);
    db.prepare(`INSERT OR REPLACE INTO ${progress} (id, through, target) VALUES (1, 0, ?)`).run(target);
    db.exec("COMMIT");
    return target > 0;
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

export const projection = `INSERT INTO ${searchTable}(call_sequence, content)
      SELECT sequence, ${deviceSearchText()} FROM calls INDEXED BY ${deviceSequenceIndex}
      WHERE ${deviceOperationFilter} AND sequence > ? AND sequence <= ? ORDER BY sequence LIMIT ?
      ON CONFLICT(call_sequence) DO UPDATE SET content = excluded.content RETURNING call_sequence`;

export function advanceDeviceSearch(db: DatabaseSync, limit: number): boolean {
  return advanceBatch(db, projection, limit);
}
