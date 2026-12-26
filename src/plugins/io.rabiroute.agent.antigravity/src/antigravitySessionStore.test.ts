import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { DatabaseSync } from "node:sqlite";
import { parseAgentAdapterPackageDescriptor } from "@rabiroute/plugin-sdk";
import type { AgentManagerImplementationOptions } from "@rabiroute/host-api/manager/agentManagerHostPorts";
import { scanAntigravityAgentAdapter, scanAntigravitySessionIndex } from "./agentAdapters/antigravityManagerApi.js";
import { createManager } from "./agentAdapters/antigravityManagerProvider.js";
import {
  antigravitySummariesDatabasePath,
  listAntigravitySessions,
  listAntigravityWorkspaces,
  normalizeAntigravityWorkspace,
  readAntigravitySession,
  readAntigravitySessions
} from "./antigravitySessionStore.js";

type Row = {
  conversation_id: string;
  title: string;
  preview?: string;
  step_count?: number;
  last_modified_time?: string;
  workspace_uris?: string;
  status?: string;
  project_id?: string;
  app_data_dir?: string;
  last_user_input_step_index?: number;
};

/** Build a conversation index with the columns the store reads. */
function makeDatabase(rows: Row[]): { root: string; databasePath: string } {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "agy-index-"));
  const databasePath = path.join(root, "conversation_summaries.db");
  const db = new DatabaseSync(databasePath);
  db.exec(`CREATE TABLE conversation_summaries (
    conversation_id TEXT PRIMARY KEY, title TEXT NOT NULL DEFAULT '', preview TEXT NOT NULL DEFAULT '',
    step_count INTEGER NOT NULL DEFAULT 0, last_modified_time datetime NOT NULL, workspace_uris TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT '', source TEXT NOT NULL DEFAULT '', project_id TEXT NOT NULL DEFAULT '',
    agent_name TEXT NOT NULL DEFAULT '', parent_conversation_id TEXT NOT NULL DEFAULT '',
    nesting_depth INTEGER NOT NULL DEFAULT 0, battle_id TEXT NOT NULL DEFAULT '',
    winning_conversation_id TEXT NOT NULL DEFAULT '', not_fully_idle numeric NOT NULL DEFAULT false,
    killed numeric NOT NULL DEFAULT false, last_user_input_time datetime,
    last_user_input_step_index INTEGER NOT NULL DEFAULT -1, app_data_dir TEXT NOT NULL DEFAULT '',
    raw_summary BLOB, group_id TEXT NOT NULL DEFAULT '')`);
  const insert = db.prepare(`INSERT INTO conversation_summaries
    (conversation_id, title, preview, step_count, last_modified_time, workspace_uris, status, project_id,
     app_data_dir, last_user_input_step_index)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  db.exec("BEGIN");
  for (const row of rows) {
    insert.run(
      row.conversation_id,
      row.title,
      row.preview ?? "",
      row.step_count ?? 0,
      row.last_modified_time ?? "2026-09-17 03:00:00+00:00",
      row.workspace_uris ?? "[]",
      row.status ?? "CASCADE_RUN_STATUS_IDLE",
      row.project_id ?? "outside-of-project",
      row.app_data_dir ?? "antigravity",
      row.last_user_input_step_index ?? -1
    );
  }
  db.exec("COMMIT");
  db.close();
  return { root, databasePath };
}

function indexManager(root: string, runScan: AgentManagerImplementationOptions["host"]["runScan"]) {
  const descriptor = parseAgentAdapterPackageDescriptor(JSON.parse(fs.readFileSync(new URL("../agent-adapter.json", import.meta.url), "utf8")));
  const lifecycle = new AbortController();
  const scannerEntry = path.join(root, "workers", "scan.mjs");
  const host = {
    rootDir: root, packageRoot: root, getRuntimes: () => [], runScan,
    managerInstanceId: () => "fixture", readOnly: () => true, publishManagerEvent() {},
    async registerOperations(): Promise<never> { throw new Error("Unexpected API registration"); }
  };
  const manager = createManager({ manifest: descriptor.manifest, capability: descriptor.capability,
    scannerEntry, scannerExport: "scanAntigravityAgentAdapter", host }, descriptor, lifecycle.signal);
  return { list: manager.operations["native.listAntigravitySessions"], lifecycle, scannerEntry };
}

test("native Antigravity inventory waits for the isolated index reader and never falls back to a synchronous query", async t => {
  const { root, databasePath } = makeDatabase([{ conversation_id: "local", title: "Local", last_user_input_step_index: 0 }]);
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const busy = Object.assign(new Error("worker queue is full"), { code: "busy" });
  let submissions = 0;
  const { list, scannerEntry } = indexManager(root, async (task, invocation) => {
    submissions++;
    assert.equal(task.entry, scannerEntry);
    assert.notEqual(task.exportName, "scanAntigravityAgentAdapter");
    assert.equal(invocation?.signal?.aborted, false);
    assert.deepEqual(task.runtimes, []);
    if (submissions === 1) throw busy;
    assert.equal((task.options as { databasePath?: string }).databasePath, databasePath);
    return scanAntigravitySessionIndex({}, task.options);
  });
  const input = { databasePath, offset: 0, limit: 200 };
  const invoke = async () => list({}, { nativeArgs: [input] });
  await assert.rejects(invoke, error => error === busy);
  assert.equal(submissions, 1);
  assert.deepEqual(await invoke(), listAntigravitySessions(input));
  assert.equal(submissions, 2);
  await assert.rejects(async () => list({ databasePath }), /native invocation arguments/);
});

test("a directory read reuses one bounded Antigravity window and never shares it with another request or filter", async t => {
  const { root, databasePath } = makeDatabase(Array.from({ length: 803 }, (_, index) => ({
    conversation_id: `row-${index}`, title: `Title ${index}`, last_user_input_step_index: 2,
    last_modified_time: new Date(1_720_000_000_000 + index * 1000).toISOString(),
    workspace_uris: JSON.stringify(["file:///C:/Work/ExampleProject"])
  })));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const windows: number[] = [];
  const { list } = indexManager(root, async task => {
    assert.equal(task.exportName, "scanAntigravitySessionIndex");
    assert.equal((task.options as { databasePath?: string }).databasePath, databasePath);
    const result = scanAntigravitySessionIndex({}, structuredClone(task.options));
    windows.push(result.sessions.length);
    return result;
  });
  const signal = new AbortController().signal;
  const page = async (offset: number, request = signal, query = {}) => {
    const input = { databasePath, offset, limit: 200, ...query };
    const actual = await list({ query: "untrusted" }, { nativeArgs: [input], signal: request });
    assert.deepEqual(actual, listAntigravitySessions(input));
  };
  for (const offset of [0, 200, 400, 600, 800]) await page(offset);
  assert.deepEqual(windows, [800, 3]);
  await page(0);
  await page(200, new AbortController().signal);
  await page(200, signal, { query: "title", workspace: "c:\\work\\exampleproject" });
  await page(0);
  await page(400);
  assert.deepEqual(windows, [800, 3, 800, 200, 200, 800, 200]);
});

test("index failures, changing database paths, product filters and workspace searches retain native semantics", async t => {
  const { root, databasePath } = makeDatabase([
    { conversation_id: "other", title: "Plan", workspace_uris: "C:/outside", last_user_input_step_index: 3 },
    { conversation_id: "desktop", title: "Work", preview: "PLAN", workspace_uris: "C:/project", last_user_input_step_index: 1 },
    { conversation_id: "empty", title: "Plan", workspace_uris: "C:/project", app_data_dir: "agy" }
  ]);
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const bad = path.join(root, "invalid.db");
  fs.writeFileSync(bad, "invalid database");
  const { list } = indexManager(root, async task => {
    assert.equal(path.dirname((task.options as { databasePath: string }).databasePath), root);
    return scanAntigravitySessionIndex({}, task.options);
  });
  const signal = new AbortController().signal;
  const input = { databasePath, workspace: "c:\\Project", query: "plan", limit: 1, offset: 0 };
  const invoke = async (query: object) => list({}, { nativeArgs: [query], signal });
  await assert.rejects(() => invoke({ databasePath: bad }), /Could not read the Antigravity conversation index/);
  for (const options of [input, { ...input, appDataDir: "agy", includeEmpty: true },
    { ...input, limit: 5000, offset: 999 }, { databasePath: path.join(root, "absent.db") }]) {
    assert.deepEqual(await invoke(options), listAntigravitySessions(options));
  }
});

test("Antigravity rejects cancelled and retired index reads even when a worker replies late", async () => {
  let active: AbortSignal | undefined;
  let release!: () => void;
  const { list, lifecycle } = indexManager(os.tmpdir(), async (_task, invocation) => {
    active = invocation?.signal;
    await new Promise<void>(resolve => { release = resolve; });
    return { sessions: [], hasMore: false, total: 0 };
  });
  for (const owner of [new AbortController(), lifecycle]) {
    const invoke = async () => list({}, { nativeArgs: [{ databasePath: "fixture.db" }],
      signal: owner === lifecycle ? undefined : owner.signal });
    const late = invoke();
    assert.equal(active?.aborted, false);
    owner.abort();
    assert.equal(active?.aborted, true);
    release();
    await assert.rejects(late, { name: "AbortError" });
    await assert.rejects(invoke, { name: "AbortError" });
  }
});

test("automatic inventory skips a missing installation and shares one slow probe across cancelled refreshes", async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "agy-probe-"));
  const previous = process.env.ANTIGRAVITY_DATA_HOME;
  process.env.ANTIGRAVITY_DATA_HOME = root;
  t.after(() => {
    if (previous === undefined) delete process.env.ANTIGRAVITY_DATA_HOME;
    else process.env.ANTIGRAVITY_DATA_HOME = previous;
    fs.rmSync(root, { recursive: true, force: true });
  });
  const databasePath = path.join(root, "conversation_summaries.db");
  let probes = 0, workers = 0;
  let finishProbe!: () => void;
  const access = fs.promises.access;
  t.mock.method(fs.promises, "access", async (file: string) => {
    if (file !== databasePath) return access(file);
    if (++probes === 1) return access(file);
    return new Promise<void>(resolve => { finishProbe = resolve; });
  });
  const empty = { sessions: [], total: 0, hasMore: false };
  const { list } = indexManager(root, async task => {
    assert.equal((task.options as { databasePath?: string }).databasePath, databasePath);
    workers++;
    return empty;
  });
  const inventory = async (signal = new AbortController().signal) =>
    list({}, { nativeArgs: [{ offset: 0, limit: 200 }], signal });
  assert.deepEqual(await inventory(), empty);
  assert.equal(workers, 0);
  const first = new AbortController();
  const pending = inventory(first.signal);
  first.abort();
  await assert.rejects(pending, { name: "AbortError" });
  const next = inventory();
  assert.equal(probes, 2);
  finishProbe();
  assert.deepEqual(await next, empty);
  assert.deepEqual(await inventory(), empty);
  assert.equal(probes, 2);
  assert.equal(workers, 2);
});

test("the index path follows the per-user data directory", () => {
  assert.equal(
    antigravitySummariesDatabasePath({ ANTIGRAVITY_DATA_HOME: "D:\\agy" }),
    path.join("D:\\agy", "conversation_summaries.db")
  );
});

test("Antigravity filters without matches do not report an empty account", t => {
  const { root, databasePath } = makeDatabase([
    { conversation_id: "conv-a", title: "An existing task", last_user_input_step_index: 2 }
  ]);
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const context = { antigravityDatabasePath: databasePath, antigravityHostRunning: () => true, antigravityCliPath: "agy" };
  const { agents: { antigravity } } = scanAntigravityAgentAdapter(context, { antigravityQuery: "no match" });
  assert.equal(scanAntigravityAgentAdapter(context).agents.antigravity.sessions?.length, 1);
  assert.deepEqual(antigravity.sessions, []);
  assert.ok(antigravity.warnings?.every(warning => !warning.includes("未发现 Antigravity 会话")));
});

test("conversations are read with their title, workspace and recency", () => {
  const { root, databasePath } = makeDatabase([
    {
      conversation_id: "conv-a",
      title: "Named conversation",
      preview: "first words",
      step_count: 12,
      last_modified_time: "2026-09-17 04:00:00+00:00",
      workspace_uris: JSON.stringify(["file:///C:/Work/ExampleProject"]),
      last_user_input_step_index: 4
    },
    {
      conversation_id: "conv-b",
      title: "Older conversation",
      step_count: 3,
      last_modified_time: "2026-09-17 01:00:00+00:00",
      last_user_input_step_index: 1
    }
  ]);
  try {
    const sessions = readAntigravitySessions({ databasePath });
    // Newest first, which is the order the desktop sidebar shows.
    assert.deepEqual(sessions.map((session) => session.id), ["conv-a", "conv-b"]);
    assert.equal(sessions[0]?.title, "Named conversation");
    assert.equal(sessions[0]?.preview, "first words");
    assert.equal(sessions[0]?.stepCount, 12);
    assert.deepEqual(sessions[0]?.workspaceUris, ["file:///C:/Work/ExampleProject"]);
    assert.equal(sessions[0]?.empty, false);
    assert.equal(readAntigravitySession("conv-b", { databasePath, appDataDir: "antigravity" }).title, "Older conversation");
    assert.throws(() => readAntigravitySession("conv-b", { databasePath, appDataDir: "agy" }), /not found/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("conversations with no user turn are excluded unless explicitly requested", () => {
  // `last_user_input_step_index` stays at -1 until a real user turn lands, so it
  // is the reliable emptiness signal.
  const { root, databasePath } = makeDatabase([
    { conversation_id: "used", title: "Has a turn", last_user_input_step_index: 2 },
    { conversation_id: "untouched", title: "No turn yet", last_user_input_step_index: -1 }
  ]);
  try {
    assert.deepEqual(readAntigravitySessions({ databasePath }).map((session) => session.id), ["used"]);
    assert.deepEqual(
      readAntigravitySessions({ databasePath, includeEmpty: true }).map((session) => session.id).sort(),
      ["untouched", "used"]
    );
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("a missing index reads as empty rather than throwing", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "agy-noindex-"));
  try {
    assert.deepEqual(readAntigravitySessions({ databasePath: path.join(root, "absent.db") }), []);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("attribution filters out conversations owned by another product", () => {
  // The index is shared by the desktop app and the CLI, so an unfiltered read
  // would list conversations that belong to a different host.
  const { root, databasePath } = makeDatabase([
    { conversation_id: "desktop", title: "Desktop convo", app_data_dir: "antigravity", last_user_input_step_index: 3 },
    { conversation_id: "cli", title: "CLI convo", app_data_dir: "agy", last_user_input_step_index: 3 }
  ]);
  try {
    assert.deepEqual(
      readAntigravitySessions({ databasePath, appDataDir: "antigravity" }).map((session) => session.id),
      ["desktop"]
    );
    assert.equal(readAntigravitySessions({ databasePath }).length, 2);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("search matches title and preview but stays case-insensitive", () => {
  const { root, databasePath } = makeDatabase([
    { conversation_id: "a", title: "Plan review", preview: "", last_user_input_step_index: 1 },
    { conversation_id: "b", title: "Other", preview: "mentions plan review too", last_user_input_step_index: 1 },
    { conversation_id: "c", title: "Unrelated", preview: "", last_user_input_step_index: 1 }
  ]);
  try {
    const result = listAntigravitySessions({ databasePath, query: "PLAN REVIEW" });
    assert.deepEqual(result.sessions.map((session) => session.id), ["a", "b"]);
    assert.equal(result.total, 2);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("paging reports whether more conversations remain", () => {
  const { root, databasePath } = makeDatabase(
    Array.from({ length: 5 }, (_unused, index) => ({
      conversation_id: `conv-${index}`,
      title: `Conversation ${index}`,
      last_modified_time: `2026-09-17 0${index}:00:00+00:00`,
      last_user_input_step_index: 1
    }))
  );
  try {
    const first = listAntigravitySessions({ databasePath, limit: 2, offset: 0 });
    assert.equal(first.sessions.length, 2);
    assert.equal(first.total, 5);
    assert.equal(first.hasMore, true);
    const last = listAntigravitySessions({ databasePath, limit: 2, offset: 4 });
    assert.equal(last.sessions.length, 1);
    assert.equal(last.hasMore, false);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("workspace filtering compares Windows paths case-insensitively", () => {
  const { root, databasePath } = makeDatabase([
    {
      conversation_id: "in-scope",
      title: "In scope",
      workspace_uris: JSON.stringify(["file:///C:/Work/ExampleProject"]),
      last_user_input_step_index: 2
    },
    {
      conversation_id: "out-of-scope",
      title: "Out of scope",
      workspace_uris: JSON.stringify(["file:///C:/Work/OtherProject"]),
      last_user_input_step_index: 2
    }
  ]);
  try {
    const result = listAntigravitySessions({ databasePath, workspace: "c:\\work\\exampleproject" });
    assert.deepEqual(result.sessions.map((session) => session.id), ["in-scope"]);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("workspaces are listed once each, decoded from their file URIs", () => {
  const { root, databasePath } = makeDatabase([
    {
      conversation_id: "a",
      title: "A",
      workspace_uris: JSON.stringify(["file:///C:/Work/ExampleProject"]),
      last_user_input_step_index: 1
    },
    {
      conversation_id: "b",
      title: "B",
      workspace_uris: JSON.stringify(["file:///C:/Work/ExampleProject"]),
      last_user_input_step_index: 1
    },
    {
      conversation_id: "c",
      title: "C",
      workspace_uris: JSON.stringify(["file:///C:/Work/Second%20Project"]),
      last_user_input_step_index: 1
    }
  ]);
  try {
    const workspaces = listAntigravityWorkspaces({ databasePath }).sort();
    assert.deepEqual(workspaces, ["C:/Work/ExampleProject", "C:/Work/Second Project"]);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("a plain-text workspace value is accepted for rows older than the array format", () => {
  const { root, databasePath } = makeDatabase([
    { conversation_id: "legacy", title: "Legacy", workspace_uris: "C:\\Work\\LegacyProject", last_user_input_step_index: 1 }
  ]);
  try {
    assert.deepEqual(readAntigravitySessions({ databasePath })[0]?.workspaceUris, ["C:\\Work\\LegacyProject"]);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("workspace normalization makes Windows path comparisons reliable", () => {
  assert.equal(
    normalizeAntigravityWorkspace("C:\\Work\\ExampleProject\\"),
    normalizeAntigravityWorkspace("c:/work/exampleproject")
  );
});
