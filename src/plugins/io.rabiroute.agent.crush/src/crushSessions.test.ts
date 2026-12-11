import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { DatabaseSync } from "node:sqlite";
import { createCrushNativeThreads } from "./crushNativeThreads.js";
import {
  CRUSH_SESSION_QUERY, locateCrushSession, readCrushSessionDatabase, resolveCrushSession, sessionRowFromRecord,
  sortCrushSessions, type CrushSessionRow
} from "./crushSessions.js";

/** The owner's own `sessions` table, taken from migration 20250424200609_initial.sql. */
const SESSIONS_SCHEMA = `
CREATE TABLE IF NOT EXISTS sessions (
    id TEXT PRIMARY KEY,
    parent_session_id TEXT,
    title TEXT NOT NULL,
    message_count INTEGER NOT NULL DEFAULT 0 CHECK (message_count >= 0),
    prompt_tokens  INTEGER NOT NULL DEFAULT 0 CHECK (prompt_tokens >= 0),
    completion_tokens  INTEGER NOT NULL DEFAULT 0 CHECK (completion_tokens>= 0),
    cost REAL NOT NULL DEFAULT 0.0 CHECK (cost >= 0.0),
    updated_at INTEGER NOT NULL,
    created_at INTEGER NOT NULL
);
`;

type SeedRow = {
  id: string;
  title: string;
  parent?: string;
  created: number;
  updated: number;
};

function seedProject(root: string, rows: readonly SeedRow[]): { projectPath: string; dataDir: string } {
  const projectPath = path.join(root, "project");
  const dataDir = path.join(projectPath, ".crush");
  fs.mkdirSync(dataDir, { recursive: true });
  const database = new DatabaseSync(path.join(dataDir, "crush.db"));
  try {
    database.exec(SESSIONS_SCHEMA);
    const insert = database.prepare(
      "insert into sessions (id, parent_session_id, title, message_count, prompt_tokens, completion_tokens, cost, updated_at, created_at)"
      + " values (?, ?, ?, 0, 0, 0, 0, ?, ?)"
    );
    for (const row of rows) {
      insert.run(row.id, row.parent ?? null, row.title, row.updated, row.created);
    }
  } finally {
    database.close();
  }
  return { projectPath, dataDir };
}

function scratch(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), "rabiroute-crush-sessions-"));
}

test("Manager operations page Crush's original messages and continue only the original project session", async t => {
  const root = scratch();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const sessionId = "11111111-1111-4111-8111-111111111111";
  const otherId = "22222222-2222-4222-8222-222222222222";
  const childId = "33333333-3333-4333-8333-333333333333";
  const { projectPath, dataDir } = seedProject(root, [...[sessionId, otherId].map(id => ({ id, title: id, created: 1, updated: 2 })),
    { id: childId, parent: sessionId, title: "Native child", created: 1, updated: 2 }]);
  const projectsFile = path.join(root, "projects.json");
  fs.writeFileSync(projectsFile, JSON.stringify({ projects: [{ path: projectPath, data_dir: dataDir }] }));
  const database = new DatabaseSync(path.join(dataDir, "crush.db"));
  database.exec("create table messages(session_id text, role text, parts text, created_at integer, is_summary_message integer default 0)");
  const insert = database.prepare("insert into messages values (?, ?, ?, 2, ?)");
  const textParts = (message: string, hidden = false) => JSON.stringify([{ type: "text", data: { text: message, hidden } }]);
  insert.run(sessionId, "user", textParts("question"), 0);
  insert.run(otherId, "assistant", textParts("different owner"), 0);
  insert.run(sessionId, "assistant", textParts("summary"), 1);
  insert.run(sessionId, "user", textParts("hidden", true), 0);
  insert.run(sessionId, "assistant", textParts("answer"), 0);
  insert.run(childId, "assistant", textParts("child answer"), 0);
  database.close();
  let sent = 0;
  const operations = createCrushNativeThreads({ projectsFile, async send(input, options) {
    await options?.beforeDispatch?.();
    ++sent;
    assert.equal(input.sessionId, sessionId);
    assert.equal(input.projectPath, projectPath);
    return { sessionId, sessionName: sessionId, projectPath, statePath: path.join(root, "state.json") };
  } });
  assert.deepEqual((await operations["threads.list"]({ query: sessionId, allowedWorkspaces: [], limit: 1, offset: 0 }) as { id: string }[]).map(row => row.id), [sessionId]);
  assert.equal((await operations["threads.read"]({ threadId: sessionId }) as { cwd: string }).cwd, projectPath);
  type History = { entries: { record: { content: string } }[]; nextCursor?: string };
  const newest = await operations["threads.history"]({ sessionId, limit: 1 }) as History;
  assert.deepEqual(newest.entries.map(entry => entry.record.content), ["answer"]);
  const older = await operations["threads.history"]({ sessionId, limit: 1, cursor: newest.nextCursor }) as History;
  assert.deepEqual(older.entries.map(entry => entry.record.content), ["question"]);
  const children = await operations["threads.members"]({ parentThreadId: sessionId, query: "", allowedWorkspaces: [], limit: 2, offset: 0 });
  assert.deepEqual(children, [{ id: childId, title: "Native child", cwd: projectPath, updatedAt: new Date(2000).toISOString(),
    parentThreadId: sessionId, readOnly: true }]);
  const childHistory = await operations["threads.history"]({ sessionId: childId }) as History;
  assert.deepEqual(childHistory.entries.map(entry => entry.record.content), ["child answer"]);
  await assert.rejects(async () => operations["threads.send"]({ threadId: childId, prompt: "fixture" }), /子会话支持读取/);
  await assert.rejects(async () => operations["threads.history"]({ sessionId: otherId, cursor: newest.nextCursor }), /会话不匹配/);
  await assert.rejects(async () => operations["threads.send"]({ threadId: sessionId, prompt: "fixture", cwd: root }), { code: "DELIVERY_NOT_SENT" });
  assert.equal(sent, 0);
  const receipt = await operations["endpoint.execute"]({}, { nativeArgs: [{ target: { sessionId }, prompt: "fixture", executionOptions: { cwd: projectPath } }, {}, () => {}] });
  assert.deepEqual(receipt, { threadId: sessionId, action: "started", transport: "process", openedThread: false, acceptedBy: "crush_cli_session" });
  assert.equal(sent, 1);
});

test("top-level sessions are read newest first with their project", async () => {
  const root = scratch();
  try {
    const older = Date.parse("2026-12-01T08:00:00Z") / 1000;
    const newer = Date.parse("2026-12-09T12:00:00Z") / 1000;
    const seeded = seedProject(root, [
      { id: "11111111-1111-4111-8111-111111111111", title: "Rabi 长任务", created: older, updated: newer },
      { id: "22222222-2222-4222-8222-222222222222", title: "子会话", parent: "11111111-1111-4111-8111-111111111111", created: older, updated: newer },
      { id: "33333333-3333-4333-8333-333333333333", title: "另一个会话", created: older, updated: older }
    ]);
    const read = await readCrushSessionDatabase(seeded.dataDir, seeded.projectPath);
    assert.equal(read.ok, true);
    assert.equal(read.ok && read.dropped, 0);
    const rows = read.ok ? read.rows : [];
    assert.equal(rows.length, 2, "child sessions cannot be continued by `crush run --session`");
    assert.deepEqual(rows.map(row => row.title), ["Rabi 长任务", "另一个会话"]);
    assert.equal(rows[0]?.projectPath, seeded.projectPath);
    assert.equal(rows[0]?.dataDir, seeded.dataDir);
    assert.equal(rows[0]?.updatedAt, "2026-12-09T12:00:00.000Z");
    assert.equal(rows[0]?.updatedAtEpoch, newer);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("the query only selects the columns the reader needs and never writes", () => {
  assert.match(CRUSH_SESSION_QUERY, /^select /);
  assert.match(CRUSH_SESSION_QUERY, /from sessions/);
  assert.doesNotMatch(CRUSH_SESSION_QUERY, /\b(insert|update|delete|drop|alter)\b/i);
});

test("a project without a database is empty, and reading never creates one", async () => {
  const root = scratch();
  try {
    const projectPath = path.join(root, "project");
    fs.mkdirSync(projectPath, { recursive: true });
    const dataDir = path.join(projectPath, ".crush");
    const read = await readCrushSessionDatabase(dataDir, projectPath);
    assert.equal(read.ok, true);
    assert.equal(read.ok && read.rows.length, 0);
    assert.equal(fs.existsSync(path.join(dataDir, "crush.db")), false);
    assert.equal(fs.existsSync(dataDir), false);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("an unreadable database is reported, not treated as an empty project", async () => {
  const root = scratch();
  try {
    const projectPath = path.join(root, "project");
    const dataDir = path.join(projectPath, ".crush");
    fs.mkdirSync(dataDir, { recursive: true });
    fs.writeFileSync(path.join(dataDir, "crush.db"), "this is not sqlite", "utf8");
    const read = await readCrushSessionDatabase(dataDir, projectPath);
    assert.equal(read.ok, false);
    assert.match(read.ok === false ? read.error : "", /只读打开/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("rows without an id are dropped instead of invented", () => {
  const context = { projectPath: "C:\\p", dataDir: "C:\\p\\.crush", databasePath: "C:\\p\\.crush\\crush.db" };
  assert.equal(sessionRowFromRecord({ title: "no id" }, context), undefined);
  assert.equal(sessionRowFromRecord(null, context), undefined);
  const row = sessionRowFromRecord({ id: "abc", title: "  ", created_at: 0, updated_at: 0 }, context);
  assert.equal(row?.title, "abc");
  assert.equal(row?.updatedAt, undefined);
});

test("the session is located in the project that owns it", async () => {
  const root = scratch();
  try {
    const seeded = seedProject(root, [
      { id: "11111111-1111-4111-8111-111111111111", title: "one", created: 1, updated: 2 }
    ]);
    const other = path.join(root, "empty-project");
    fs.mkdirSync(other, { recursive: true });
    const found = await locateCrushSession("11111111-1111-4111-8111-111111111111", [
      { projectPath: other, dataDir: path.join(other, ".crush") },
      { projectPath: seeded.projectPath, dataDir: seeded.dataDir }
    ]);
    assert.equal(found.state, "found");
    assert.equal(found.state === "found" ? found.row.projectPath : "", seeded.projectPath);

    const missing = await locateCrushSession("99999999-9999-4999-8999-999999999999", [
      { projectPath: seeded.projectPath, dataDir: seeded.dataDir }
    ]);
    assert.equal(missing.state, "missing");
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("an exact id is identity; the title is only a fallback lookup", () => {
  const row = (id: string, title: string, updatedAtEpoch: number): CrushSessionRow => ({
    id, title, projectPath: "C:\\p", dataDir: "C:\\p\\.crush", databasePath: "C:\\p\\.crush\\crush.db", updatedAtEpoch
  });
  const rows = [row("a", "同一个名字", 300), row("b", "同一个名字", 200), row("c", "别的", 100)];
  assert.equal(resolveCrushSession(rows, { id: "b" }).state, "found");
  assert.equal(resolveCrushSession(rows, { id: "b", name: "别的" }).state, "found");
  assert.equal(resolveCrushSession(rows, { id: "zzz" }).state, "missing");
  const byName = resolveCrushSession(rows, { name: "同一个名字" });
  assert.equal(byName.state, "found");
  assert.equal(byName.state === "found" ? byName.row.id : "", "a", "the most recently updated same-named session wins");
  assert.equal(resolveCrushSession(rows, { name: "不存在" }).state, "missing");
});

test("a tie on the newest update time asks the user instead of guessing", () => {
  const row = (id: string): CrushSessionRow => ({
    id, title: "同名", projectPath: "C:\\p", dataDir: "C:\\p\\.crush", databasePath: "C:\\p\\.crush\\crush.db", updatedAtEpoch: 500
  });
  const resolved = resolveCrushSession([row("a"), row("b")], { name: "同名" });
  assert.equal(resolved.state, "ambiguous");
  assert.equal(resolved.state === "ambiguous" ? resolved.candidates.length : 0, 2);
});

test("sorting is newest first and stable for rows without a timestamp", () => {
  const rows: CrushSessionRow[] = [
    { id: "old", title: "old", projectPath: "p", dataDir: "d", databasePath: "x", updatedAtEpoch: 10 },
    { id: "none", title: "none", projectPath: "p", dataDir: "d", databasePath: "x" },
    { id: "new", title: "new", projectPath: "p", dataDir: "d", databasePath: "x", updatedAtEpoch: 20 }
  ];
  assert.deepEqual(sortCrushSessions(rows).map(item => item.id), ["new", "old", "none"]);
});
