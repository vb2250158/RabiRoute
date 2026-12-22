import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  listWorkbuddySessionDescriptors,
  listWorkbuddyTasks,
  listWorkbuddyWorkspaces,
  normalizeWorkbuddyWorkspace,
  parseWorkbuddySessionDescriptor,
  resolveWorkbuddyTask,
  readWorkbuddyTask,
  sameWorkbuddyWorkspace,
  workbuddyProjectId,
  WORKBUDDY_SESSION_STALE_MS
} from "./workbuddySessionStore.js";

function createTaskDatabase(rows: Array<Record<string, unknown>>): { root: string; databasePath: string } {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "rabiroute-workbuddy-"));
  const databasePath = path.join(root, "workbuddy.db");
  const database = new DatabaseSync(databasePath);
  database.exec(`
    CREATE TABLE sessions (
      id TEXT PRIMARY KEY,
      cwd TEXT NOT NULL,
      user_id TEXT,
      title TEXT,
      custom_title TEXT,
      status TEXT,
      created_at INTEGER,
      updated_at INTEGER,
      last_activity_at INTEGER,
      deleted_at INTEGER,
      is_playground INTEGER,
      source_mode TEXT,
      is_background_automation INTEGER,
      mode TEXT,
      model TEXT
    )
  `);
  const insert = database.prepare(`
    INSERT INTO sessions (
      id, cwd, title, custom_title, status, created_at, updated_at,
      last_activity_at, deleted_at, is_playground, is_background_automation, mode, model
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 0, ?, ?)
  `);
  database.exec("BEGIN");
  for (const row of rows) {
    insert.run(
      String(row.id), String(row.cwd), String(row.title ?? ""),
      row.custom_title == null ? null : String(row.custom_title),
      String(row.status ?? "pending"),
      Number(row.created_at ?? 1_000), Number(row.updated_at ?? 1_000),
      Number(row.last_activity_at ?? row.updated_at ?? 1_000),
      Number(row.deleted_at ?? 0), String(row.mode ?? "craft"), String(row.model ?? "m")
    );
  }
  database.exec("COMMIT");
  database.close();
  return { root, databasePath };
}

function writeDescriptor(root: string, name: string, value: unknown): string {
  const dir = path.join(root, "sessions");
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, name), JSON.stringify(value));
  return dir;
}

test("normalizeWorkbuddyWorkspace treats drive case and separators as one workspace", () => {
  assert.equal(
    normalizeWorkbuddyWorkspace("C:\\work\\example"),
    "c:\\work\\example"
  );
  assert.equal(
    normalizeWorkbuddyWorkspace("c:/work/example/"),
    "c:\\work\\example"
  );
  assert.equal(normalizeWorkbuddyWorkspace("d:\\"), "d:\\");
  assert.equal(normalizeWorkbuddyWorkspace("  "), "");
  assert.ok(sameWorkbuddyWorkspace("C:\\Data\\Project", "c:\\Data\\Project\\"));
  assert.ok(sameWorkbuddyWorkspace(
    "C:\\work\\example",
    "c:\\work\\example"
  ));
  assert.ok(!sameWorkbuddyWorkspace("C:\\Data\\Project", "C:\\Data\\Other"));
  assert.ok(!sameWorkbuddyWorkspace("", "C:\\Data\\Project"));
});

test("workbuddyProjectId keeps path case and matches the desktop project directory", () => {
  assert.equal(workbuddyProjectId("C:\\work\\example"), "c-work-example");
  assert.equal(workbuddyProjectId("c:\\work\\example\\"), "c-work-example");
  assert.equal(workbuddyProjectId("D:/Work/Demo"), "d-Work-Demo");
  assert.equal(workbuddyProjectId(""), "");
});

test("parseWorkbuddySessionDescriptor marks only live endpoint sessions deliverable", () => {
  const now = 1_700_000_000_000;
  const live = parseWorkbuddySessionDescriptor({
    pid: 63808,
    sessionId: "eb2cb408-703a-45ad-88f8-35d0c7c4aa0e",
    cwd: "C:\\work\\example",
    kind: "interactive",
    endpoint: "http://127.0.0.1:6762",
    lastHeartbeat: now - 1_000
  }, { now, alive: () => true });
  assert.equal(live?.deliverable, true);
  assert.equal(live?.endpoint, "http://127.0.0.1:6762");

  // Verified on a real machine: this shape has no endpoint at all.
  const noEndpoint = parseWorkbuddySessionDescriptor({
    pid: 24616,
    sessionId: "eb2cb408-703a-45ad-88f8-35d0c7c4aa0e",
    cwd: "C:\\work\\example",
    kind: "interactive",
    lastHeartbeat: now - 1_000
  }, { now, alive: () => true });
  assert.equal(noEndpoint?.deliverable, false);

  const stale = parseWorkbuddySessionDescriptor({
    pid: 63808,
    sessionId: "x",
    kind: "interactive",
    endpoint: "http://127.0.0.1:6762",
    lastHeartbeat: now - WORKBUDDY_SESSION_STALE_MS - 1
  }, { now, alive: () => true });
  assert.equal(stale?.stale, true);
  assert.equal(stale?.deliverable, false);

  const prewarm = parseWorkbuddySessionDescriptor({
    pid: 44672,
    sessionId: "prewarm-wb-pool-1",
    kind: "prewarm",
    endpoint: "http://127.0.0.1:1",
    lastHeartbeat: now,
    meta: { socketPath: "\\\\.\\pipe\\codebuddy-prewarm-wb-pool-1", status: "idle" }
  }, { now, alive: () => true });
  assert.equal(prewarm?.deliverable, false);
  assert.equal(prewarm?.socketPath, "\\\\.\\pipe\\codebuddy-prewarm-wb-pool-1");

  const dead = parseWorkbuddySessionDescriptor({
    pid: 1,
    sessionId: "x",
    kind: "interactive",
    endpoint: "http://127.0.0.1:6762",
    lastHeartbeat: now
  }, { now, alive: () => false });
  assert.equal(dead?.deliverable, false);
  assert.equal(parseWorkbuddySessionDescriptor({ sessionId: "no-pid" }), null);
});

test("listWorkbuddySessionDescriptors tolerates heterogeneous and broken files", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "rabiroute-workbuddy-sessions-"));
  const dir = writeDescriptor(root, "1.json", { pid: 1, sessionId: "a", kind: "interactive", endpoint: "http://127.0.0.1:1", lastHeartbeat: Date.now() });
  fs.writeFileSync(path.join(dir, "2.json"), "{ not json");
  fs.writeFileSync(path.join(dir, "3.json"), JSON.stringify({ sessionId: "missing-pid" }));
  fs.writeFileSync(path.join(dir, "notes.txt"), "ignored");
  const descriptors = listWorkbuddySessionDescriptors({ sessionsDir: dir, alive: () => true });
  assert.equal(descriptors.length, 1);
  assert.equal(descriptors[0].sessionId, "a");
  writeDescriptor(root, "4.json", { pid: 4, sessionId: "other", lastHeartbeat: Date.now() });
  const checkedPids: number[] = [];
  const selected = listWorkbuddySessionDescriptors({ sessionsDir: dir, sessionId: "a", alive: pid => {
    checkedPids.push(pid);
    return true;
  } });
  assert.deepEqual(selected.map(owner => owner.sessionId), ["a"]);
  assert.deepEqual(checkedPids, [1]);
});

test("resolveWorkbuddyTask follows the standard order for a saved ID", () => {
  const { databasePath } = createTaskDatabase([
    { id: "task-live", cwd: "C:\\Data\\Project", title: "auto title", custom_title: "用户命名", updated_at: 5_000 },
    { id: "task-archived", cwd: "C:\\Data\\Project", title: "old", deleted_at: 9_999, updated_at: 4_000 }
  ]);
  const descriptors = [
    parseWorkbuddySessionDescriptor(
      { pid: 10, sessionId: "task-live", kind: "interactive", endpoint: "http://127.0.0.1:5555", lastHeartbeat: Date.now() },
      { alive: () => true }
    )!
  ];

  const bound = resolveWorkbuddyTask({
    sessionId: "task-live", workspace: "c:\\data\\project", databasePath, descriptors
  });
  assert.equal(bound.outcome, "bound");
  assert.equal(bound.outcome === "bound" && bound.task.name, "用户命名");
  assert.equal(bound.outcome === "bound" && bound.task.userNamed, true);
  assert.equal(bound.outcome === "bound" && bound.task.live?.endpoint, "http://127.0.0.1:5555");

  const archived = resolveWorkbuddyTask({ sessionId: "task-archived", databasePath, descriptors });
  assert.deepEqual(archived, { outcome: "archived", taskId: "task-archived" });

  const unknown = resolveWorkbuddyTask({ sessionId: "does-not-exist", databasePath, descriptors });
  assert.equal(unknown.outcome, "invalid");

  const conflict = resolveWorkbuddyTask({
    sessionId: "task-live", workspace: "C:\\Data\\Other", databasePath, descriptors
  });
  assert.equal(conflict.outcome, "invalid");
  assert.match(conflict.outcome === "invalid" ? conflict.reason : "", /不一致/);
});

test("a restarted task uses its live owner even when older descriptors sort first", t => {
  const sessionId = "restarted";
  const { root, databasePath } = createTaskDatabase([{ id: sessionId, cwd: process.cwd() }]);
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const descriptor = (pid: number, kind = "interactive", lastHeartbeat = Date.now()) =>
    parseWorkbuddySessionDescriptor({
      pid, sessionId, kind, lastHeartbeat, endpoint: `http://127.0.0.1:${5000 + pid}`
    }, { alive: value => value !== 1 })!;
  const previous = [descriptor(1), descriptor(2, "interactive", 1), descriptor(3, "prewarm")];
  const current = descriptor(4);
  const task = readWorkbuddyTask(sessionId, { databasePath, descriptors: [...previous, current] });
  assert.equal(task?.live?.endpoint, current.endpoint);
  assert.equal(readWorkbuddyTask(sessionId, { databasePath, descriptors: previous })?.live, null);
});

test("resolveWorkbuddyTask picks the newest name match and asks on a tie", () => {
  const { databasePath } = createTaskDatabase([
    { id: "newer", cwd: "C:\\Data\\Project", custom_title: "RabiRoute", updated_at: 8_000 },
    { id: "older", cwd: "C:\\Data\\Project", custom_title: "RabiRoute", updated_at: 7_000 },
    { id: "other-cwd", cwd: "C:\\Data\\Other", custom_title: "RabiRoute", updated_at: 9_000 },
    { id: "tie-a", cwd: "C:\\Data\\Tie", custom_title: "Tied", updated_at: 6_000 },
    { id: "tie-b", cwd: "C:\\Data\\Tie", custom_title: "Tied", updated_at: 6_000 }
  ]);
  const bound = resolveWorkbuddyTask({ sessionName: "RabiRoute", workspace: "C:\\Data\\Project", databasePath });
  assert.equal(bound.outcome, "bound");
  assert.equal(bound.outcome === "bound" && bound.task.id, "newer");

  const tied = resolveWorkbuddyTask({ sessionName: "Tied", workspace: "C:\\Data\\Tie", databasePath });
  assert.equal(tied.outcome, "candidates");
  assert.equal(tied.outcome === "candidates" && tied.candidates.length, 2);

  const missing = resolveWorkbuddyTask({ sessionName: "Not There", workspace: "C:\\Data\\Project", databasePath });
  assert.deepEqual(missing, { outcome: "missing", requestedName: "Not There", workspace: "C:\\Data\\Project" });

  const noName = resolveWorkbuddyTask({ databasePath });
  assert.equal(noName.outcome, "invalid");
});

test("auto title never drives the visible name or name lookup", () => {
  const { databasePath } = createTaskDatabase([
    { id: "auto-only", cwd: "C:\\Data\\Project", title: "首条 prompt 自动标题", updated_at: 3_000 }
  ]);
  const tasks = listWorkbuddyTasks({ databasePath, descriptors: [] });
  assert.equal(tasks[0].name, "首条 prompt 自动标题");
  assert.equal(tasks[0].userNamed, false);
  assert.equal(tasks[0].autoTitle, "首条 prompt 自动标题");
  assert.deepEqual(listWorkbuddyWorkspaces(databasePath), ["C:\\Data\\Project"]);
});

test("listWorkbuddyTasks intersects workspace selectors before stable pagination", (t) => {
  const { root, databasePath } = createTaskDatabase([
    { id: "outside", cwd: "C:\\work\\outside", title: "shared", updated_at: 9_000 },
    { id: "z", cwd: "C:\\work\\one", title: "shared", updated_at: 8_000 },
    { id: "a", cwd: "C:\\work\\two", title: "shared", updated_at: 8_000 },
    { id: "older", cwd: "C:\\work\\one", title: "shared", updated_at: 7_000 },
    { id: "not-query", cwd: "C:\\work\\one", title: "different", updated_at: 10_000 }
  ]);
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const request = { databasePath, descriptors: [], query: "shared", limit: 1, allowedWorkspaces: ["c:/work/one/", "C:\\WORK\\TWO"] };
  assert.deepEqual(listWorkbuddyTasks(request).map(task => task.id), ["a"]);
  assert.deepEqual(listWorkbuddyTasks({ ...request, offset: 1 }).map(task => task.id), ["z"]);
  assert.deepEqual(listWorkbuddyTasks({ ...request, offset: 2 }).map(task => task.id), ["older"]);
  assert.deepEqual(listWorkbuddyTasks({ ...request, workspace: "C:\\work\\one", limit: 10 }).map(task => task.id), ["z", "older"]);
  assert.deepEqual(listWorkbuddyTasks({ ...request, workspace: "C:\\work\\outside" }), []);
  assert.deepEqual(listWorkbuddyTasks({ ...request, allowedWorkspaces: [] }).map(task => task.id), ["outside"]);
  assert.deepEqual(listWorkbuddyTasks({ ...request, allowedWorkspaces: undefined, workspace: "C:\\work\\one" }).map(task => task.id), ["z"]);
  assert.deepEqual(listWorkbuddyTasks({ ...request, allowedWorkspaces: ["C:\\work\\missing"] }), []);
});

test("SQL workspace selection reuses normalization and treats quoted paths as data", (t) => {
  const { root, databasePath } = createTaskDatabase([
    { id: "quoted", cwd: "C:\\work\\user's-project", title: "same" },
    { id: "unicode", cwd: "C:\\WORK\\Ärea", title: "same" },
    { id: "other", cwd: "C:\\work\\other", title: "same" }
  ]);
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  assert.deepEqual(listWorkbuddyTasks({ databasePath, descriptors: [], allowedWorkspaces: ["c:/work/user's-project/", " c:/work/ärea/ "] }).map(task => task.id), ["quoted", "unicode"]);
});

test("workspace selection happens before the 10000-row inventory cap", (t) => {
  const rows = Array.from({ length: 10_001 }, (_, index) => ({
    id: `outside-${index}`, cwd: "C:\\work\\outside", title: "same", updated_at: 20_000 + index
  }));
  rows.push({ id: "allowed-old", cwd: "C:\\work\\one", title: "same", updated_at: 1_000 });
  const { root, databasePath } = createTaskDatabase(rows);
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const request = { databasePath, descriptors: [], limit: 10_000 };
  assert.equal(listWorkbuddyTasks(request).length, 10_000);
  assert.deepEqual(listWorkbuddyTasks({ ...request, allowedWorkspaces: ["c:/work/one/"] }).map(task => task.id), ["allowed-old"]);
  assert.deepEqual(listWorkbuddyTasks({ ...request, workspace: "c:/work/one/" }).map(task => task.id), ["allowed-old"]);
  assert.equal(readWorkbuddyTask("allowed-old", request)?.id, "allowed-old");
  assert.equal(readWorkbuddyTask("missing", request), null);
  assert.equal(readWorkbuddyTask("allowed-old' OR 1=1 --", request), null);
  const resolved = resolveWorkbuddyTask({ ...request, sessionId: "allowed-old", workspace: "c:/work/one/" });
  assert.equal(resolved.outcome, "bound");
  assert.equal(resolved.outcome === "bound" && resolved.task.id, "allowed-old");
  assert.equal(resolveWorkbuddyTask({ ...request, sessionId: "allowed-old", workspace: "C:\\work\\outside" }).outcome, "invalid");
  assert.equal(resolveWorkbuddyTask({ ...request, sessionId: "allowed-old' OR 1=1 --" }).outcome, "invalid");
});

test("listWorkbuddyTasks filters archived and reports workspace candidates", () => {
  const { databasePath } = createTaskDatabase([
    { id: "live", cwd: "C:\\Data\\Project", custom_title: "Live", updated_at: 2_000 },
    { id: "archived", cwd: "C:\\Data\\Project", custom_title: "Archived", deleted_at: 3_000, updated_at: 1_000 }
  ]);
  assert.deepEqual(listWorkbuddyTasks({ databasePath, descriptors: [] }).map(task => task.id), ["live"]);
  assert.equal(listWorkbuddyTasks({ databasePath, descriptors: [], includeArchived: true }).length, 2);
  assert.deepEqual(listWorkbuddyTasks({ databasePath, descriptors: [], workspace: "c:\\data\\project" }).length, 1);
  assert.deepEqual(listWorkbuddyTasks({ databasePath, descriptors: [], query: "archive", includeArchived: true }).length, 1);
});
