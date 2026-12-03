import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { acquireFileLockSync, atomicWriteFileSync } from "../shared/filePersistence.js";
import { getTimeoutMs } from "../shared/timeoutSettings.js";
import { JsonFileAgentRequestPersistence, type AgentRequestPersistence, type AgentRequestPersistenceChanges } from "./persistence.js";

type Snapshot = {
  version: 1;
  requests: Record<string, unknown>;
  deliveries?: Record<string, unknown>;
  unavailableDeliveryIds?: string[];
};
type SqlitePointer = { version: 2; storage: "sqlite"; id: string };
type RecordKind = "request" | "delivery";

function sqlitePointer(value: unknown): SqlitePointer | undefined {
  const pointer = value as Partial<SqlitePointer> | undefined;
  if (pointer?.version !== 2 || pointer.storage !== "sqlite") return undefined;
  if (typeof pointer.id !== "string" || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(pointer.id)) {
    throw new Error("Invalid Agent request database identity.");
  }
  return pointer as SqlitePointer;
}

function validSnapshot(value: unknown): Snapshot {
  const object = (input: unknown): input is Record<string, unknown> =>
    input !== null && typeof input === "object" && !Array.isArray(input);
  if (!object(value) || value.version !== 1 || !object(value.requests)
    || (value.deliveries !== undefined && !object(value.deliveries))
    || (value.unavailableDeliveryIds !== undefined && !Array.isArray(value.unavailableDeliveryIds))) {
    throw new Error("A readable version 1 Agent request ledger is required.");
  }
  return value as Snapshot;
}

function databasePath(statePath: string, pointer: SqlitePointer): string {
  return `${statePath}.${pointer.id}.sqlite`;
}

class SqliteAgentRequestPersistence implements AgentRequestPersistence {
  constructor(private readonly db: DatabaseSync, private readonly pointer: SqlitePointer) {}

  read(): Snapshot {
    this.assertIdentity();
    const requests: Record<string, unknown> = Object.create(null);
    const deliveries: Record<string, unknown> = Object.create(null);
    for (const row of this.db.prepare("SELECT kind, id, evidence FROM records ORDER BY rowid").iterate()) {
      if (row.kind !== "request" && row.kind !== "delivery") throw new Error("Unknown Agent request record type.");
      (row.kind === "request" ? requests : deliveries)[String(row.id)] = JSON.parse(String(row.evidence));
    }
    const metadata = this.db.prepare("SELECT unavailable FROM ledger WHERE id = ?").get(this.pointer.id);
    const unavailableDeliveryIds: string[] = JSON.parse(String(metadata?.unavailable));
    return { version: 1, requests, deliveries, ...(unavailableDeliveryIds.length ? { unavailableDeliveryIds } : {}) };
  }

  assertIdentity(): void {
    if (!this.db.prepare("SELECT 1 FROM ledger WHERE id = ?").get(this.pointer.id)) {
      throw new Error("Agent request database identity does not match its owner pointer.");
    }
  }

  write(state: unknown): void {
    const snapshot = validSnapshot(state);
    this.transaction(() => {
      this.db.exec("DELETE FROM records");
      this.updateRecords({
        requests: Object.entries(snapshot.requests), deliveries: Object.entries(snapshot.deliveries ?? {}),
        unavailableDeliveryIds: snapshot.unavailableDeliveryIds ?? []
      });
    });
  }

  writeChanges(changes: AgentRequestPersistenceChanges): boolean {
    this.transaction(() => this.updateRecords(changes));
    return true;
  }

  private updateRecords(changes: AgentRequestPersistenceChanges): void {
    const upsert = this.db.prepare("INSERT INTO records (kind, id, evidence) VALUES (?, ?, ?) ON CONFLICT(kind, id) DO UPDATE SET evidence = excluded.evidence");
    const remove = this.db.prepare("DELETE FROM records WHERE kind = ? AND id = ?");
    const apply = (kind: RecordKind, entries: Array<[string, unknown]>) => {
      for (const [id, evidence] of entries) {
        if (evidence === undefined) remove.run(kind, id);
        else upsert.run(kind, id, JSON.stringify(evidence));
      }
    };
    apply("request", changes.requests);
    apply("delivery", changes.deliveries);
    this.db.prepare("UPDATE ledger SET unavailable = ? WHERE id = ?")
      .run(JSON.stringify(changes.unavailableDeliveryIds), this.pointer.id);
  }

  private transaction(operation: () => void): void {
    this.db.exec("BEGIN IMMEDIATE");
    let committing = false;
    try {
      operation();
      committing = true;
      this.db.exec("COMMIT");
    } catch (error) {
      try { this.db.exec("ROLLBACK"); }
      catch { committing = true; }
      if (committing) throw Object.assign(new Error("Original Agent request database commit requires reconciliation.", { cause: error }), {
        code: "AGENT_REQUEST_COMMIT_UNKNOWN", commitState: "unknown", retryable: false
      });
      throw error;
    }
  }

  close(): void { this.db.close(); }
}

function openDatabase(statePath: string, pointer: SqlitePointer, create = false): SqliteAgentRequestPersistence {
  const file = databasePath(statePath, pointer);
  if (!create && !fs.lstatSync(file).isFile()) throw new Error("Original Agent request database is not a regular file.");
  const db = new DatabaseSync(file);
  try {
    if (create) {
      db.exec(`PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL;
        CREATE TABLE ledger (id TEXT NOT NULL PRIMARY KEY, unavailable TEXT NOT NULL) STRICT;
        CREATE TABLE records (kind TEXT NOT NULL, id TEXT NOT NULL, evidence TEXT NOT NULL, PRIMARY KEY(kind, id)) STRICT;`);
      db.prepare("INSERT INTO ledger VALUES (?, '[]')").run(pointer.id);
    }
    const journal = db.prepare("PRAGMA journal_mode").get()?.journal_mode;
    if (journal !== "wal") throw new Error("Original Agent request database requires WAL.");
    db.exec("PRAGMA synchronous = FULL");
    const persistence = new SqliteAgentRequestPersistence(db, pointer);
    persistence.assertIdentity();
    return persistence;
  } catch (error) {
    db.close();
    throw error;
  }
}

export function createWorkerAgentRequestPersistence(statePath: string) {
  const legacy = new JsonFileAgentRequestPersistence(statePath);
  let sqlite: SqliteAgentRequestPersistence | undefined;
  const migrationMarker = `${statePath}.migrate-sqlite`;
  return {
    read() {
      const snapshot = legacy.read();
      const pointer = sqlitePointer(snapshot);
      if (!pointer) return snapshot;
      sqlite = openDatabase(statePath, pointer);
      return sqlite.read();
    },
    write(state: unknown) {
      if (sqlite) sqlite.write(state);
      else legacy.write(state);
    },
    writeChanges(changes: AgentRequestPersistenceChanges) {
      return sqlite?.writeChanges(changes) ?? false;
    },
    adoptRequestedMigration() {
      if (sqlite || !fs.existsSync(migrationMarker)) return;
      if (!fs.lstatSync(migrationMarker).isFile() || fs.readFileSync(migrationMarker, "utf8").trim() !== "migrate") {
        throw new Error("Invalid Agent request migration marker.");
      }
      const result = migrateLocked(statePath, legacy.read());
      sqlite = openDatabase(statePath, result.pointer);
    },
    close() { sqlite?.close(); }
  };
}

function migrateLocked(statePath: string, current: unknown) {
  const existing = sqlitePointer(current);
  if (existing) return { pointer: existing, changed: false };
  const snapshot = validSnapshot(current);
  const pointer: SqlitePointer = { version: 2, storage: "sqlite", id: randomUUID() };
  const ledger = openDatabase(statePath, pointer, true);
  try { ledger.write(snapshot); }
  finally { ledger.close(); }
  // Keep a byte-for-byte recovery copy of the last legacy ledger.
  const backup = `${statePath}.${pointer.id}.legacy`;
  fs.copyFileSync(statePath, backup, fs.constants.COPYFILE_EXCL);
  const preserved = fs.openSync(backup, "r+");
  try { fs.fsyncSync(preserved); }
  finally { fs.closeSync(preserved); }
  atomicWriteFileSync(statePath, `${JSON.stringify(pointer)}\n`, { mode: 0o600 });
  return { pointer, changed: true, requests: Object.keys(snapshot.requests).length, deliveries: Object.keys(snapshot.deliveries ?? {}).length };
}

/** Run under the stopped owner's existing cross-process lock. An older owner fails closed on the pointer. */
export function changeAgentRequestStorage(statePath: string, action: "migrate" | "restore") {
  const release = acquireFileLockSync(`${statePath}.owner.lock`, { timeoutMs: getTimeoutMs("storage.deliveryOwnerLock", 1000), staleMs: 1000 });
  try {
    const current = new JsonFileAgentRequestPersistence(statePath).read();
    const pointer = sqlitePointer(current);
    if (action === "migrate" && pointer) return { storage: "sqlite", changed: false };
    if (action === "restore" && !pointer) {
      validSnapshot(current);
      return { storage: "json", changed: false };
    }
    if (pointer) {
      const ledger = openDatabase(statePath, pointer);
      try {
        const snapshot = ledger.read();
        new JsonFileAgentRequestPersistence(statePath).write(snapshot);
        return { storage: "json", changed: true, requests: Object.keys(snapshot.requests).length, deliveries: Object.keys(snapshot.deliveries ?? {}).length };
      } finally { ledger.close(); }
    }
    const { pointer: _pointer, ...result } = migrateLocked(statePath, current);
    return { storage: "sqlite", ...result };
  } finally { release(); }
}
