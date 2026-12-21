import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import test from "node:test";
import {
  buildGooseSessionListArgs,
  discoverGoose,
  gooseFailureFromError,
  gooseProjectsFromSessions,
  mergeGooseSessions,
  readGooseSessionsFromCli,
  readGooseSessionsFromSqlite,
  sqliteTimestampToIso,
  type GooseProbeRunner,
  type GooseProcessOutcome
} from "./gooseDiscovery.js";
import type { GooseSessionRow } from "./gooseContract.js";

const winEnv = { APPDATA: "C:\\Users\\tester\\AppData\\Roaming", USERPROFILE: "C:\\Users\\tester", PATH: "" };

function row(id: string, overrides: Partial<GooseSessionRow> = {}): GooseSessionRow {
  return { id, name: id, source: "cli", userNamed: false, ...overrides };
}

function outcome(overrides: Partial<GooseProcessOutcome> = {}): GooseProcessOutcome {
  return { stdout: "", stderr: "", code: 0, signal: null, timedOut: false, ...overrides };
}

test("SQLite 时间归一：CURRENT_TIMESTAMP 文本按 UTC 处理", () => {
  assert.equal(sqliteTimestampToIso("2026-12-01 10:00:00"), "2026-12-01T10:00:00.000Z");
  assert.equal(sqliteTimestampToIso("2026-12-01 10:00:00.123"), "2026-12-01T10:00:00.123Z");
  assert.equal(sqliteTimestampToIso("2026-12-01T10:00:00Z"), "2026-12-01T10:00:00.000Z");
  assert.equal(sqliteTimestampToIso(""), undefined);
  assert.equal(sqliteTimestampToIso(null), undefined);
});

test("会话库只读读取：真实 node:sqlite 临时库", () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "rabi-goose-db-"));
  const file = path.join(directory, "sessions.db");
  try {
    const { DatabaseSync } = createRequireForSqlite();
    const database = new DatabaseSync(file);
    database.exec(`CREATE TABLE sessions (
      id TEXT PRIMARY KEY,
      name TEXT,
      user_set_name TEXT,
      working_dir TEXT NOT NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      last_message_at TIMESTAMP
    )`);
    const insert = database.prepare("insert into sessions (id, name, user_set_name, working_dir, updated_at, last_message_at) values (?, ?, ?, ?, ?, ?)");
    insert.run("20251201_1", "older", "older", "C:\\work\\a", "2025-12-01 09:00:00", null);
    insert.run("20251202_2", "", null, "C:\\work\\b", "2025-12-02 09:00:00", "2025-12-03 09:00:00");
    database.close();

    const read = readGooseSessionsFromSqlite(file, { limit: 10 });
    assert.equal(read.rows.length, 2);
    assert.equal(read.skipped, 0);
    const first = read.rows.find(item => item.id === "20251202_2")!;
    assert.equal(first.name, "20251202_2");
    assert.equal(first.workingDir, "C:\\work\\b");
    assert.equal(first.updatedAt, "2025-12-03T09:00:00.000Z");
    assert.equal(first.source, "sqlite");
    assert.equal(first.userNamed, false);
    assert.equal(read.rows.find(item => item.id === "20251201_1")!.userNamed, true);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test("会话库读取：文件不存在时明确报错，不返回空清单", () => {
  assert.throws(() => readGooseSessionsFromSqlite(path.join(os.tmpdir(), "definitely-missing-goose.db")), /会话库不存在/);
});

test("会话库读取：列缺失时降级而不是整盘失败", () => {
  const read = readGooseSessionsFromSqlite("C:\\fake\\sessions.db", {
    isFile: () => true,
    open: () => ({
      prepare(sql: string) {
        if (/PRAGMA table_info/.test(sql)) return { all: () => [{ name: "id" }, { name: "working_dir" }] };
        return { all: () => [{ id: "only-id", working_dir: "C:\\work\\c" }] };
      },
      close() { /* read-only handle */ }
    })
  });
  assert.equal(read.rows.length, 1);
  assert.equal(read.rows[0]!.name, "only-id");
  assert.equal(read.rows[0]!.updatedAt, undefined);
});

test("CLI 会话列表参数使用官方 --format json", () => {
  assert.deepEqual(buildGooseSessionListArgs(), ["session", "list", "--format", "json"]);
  assert.deepEqual(buildGooseSessionListArgs(10), ["session", "list", "--format", "json", "--limit", "10"]);
  assert.deepEqual(buildGooseSessionListArgs(0), ["session", "list", "--format", "json"]);
});

test("CLI 读取：成功解析、非零退出与超时分别报错", async () => {
  const okRunner: GooseProbeRunner = async () => outcome({ stdout: JSON.stringify([{ id: "a1", name: "one" }]) });
  const ok = await readGooseSessionsFromCli("goose", { runner: okRunner, timeoutMs: 1000 });
  assert.equal(ok.rows.length, 1);

  await assert.rejects(
    readGooseSessionsFromCli("goose", { runner: async () => outcome({ code: 1, stderr: "No sessions found" }), timeoutMs: 1000 }),
    /No sessions found/
  );
  await assert.rejects(
    readGooseSessionsFromCli("goose", { runner: async () => outcome({ timedOut: true }), timeoutMs: 1000 }),
    /超时/
  );
});

test("合并会话：CLI 优先，SQLite 补缺，按 updatedAt 降序", () => {
  const merged = mergeGooseSessions(
    [row("a", { updatedAt: "2026-01-01T00:00:00.000Z" }), row("b", { updatedAt: "2026-03-01T00:00:00.000Z" })],
    [row("a", { name: "from-sqlite", updatedAt: "2026-01-01T00:00:00.000Z", source: "sqlite" }), row("c", { source: "sqlite" })]
  );
  assert.deepEqual(merged.map(item => item.id), ["b", "a", "c"]);
  assert.equal(merged.find(item => item.id === "a")!.source, "cli");
});

test("项目来自会话自己的 working_dir", () => {
  const projects = gooseProjectsFromSessions([
    row("1", { workingDir: "C:\\work\\repo-a" }),
    row("2", { workingDir: "C:\\work\\repo-a\\" }),
    row("3", { workingDir: "C:\\work\\repo-b" }),
    row("4")
  ]);
  assert.equal(projects.length, 2);
  assert.equal(projects.some(project => project.path === "C:\\work\\repo-a"), true);
});

test("扫描：未安装时不 spawn，并给出安装命令与警告", async () => {
  let spawned = 0;
  const runner: GooseProbeRunner = async () => { spawned += 1; return outcome(); };
  const discovery = await discoverGoose({ env: winEnv, platform: "win32", isFile: () => false, runner });
  assert.equal(discovery.installed, false);
  assert.equal(spawned, 0);
  assert.equal(discovery.sessions.length, 0);
  assert.match(discovery.installCommand, /download_cli\.ps1/);
  assert.equal(discovery.warnings.some(warning => warning.includes("未找到 goose 可执行文件")), true);
});

test("扫描：已安装时用 CLI 读会话、读版本、报告 provider", async () => {
  const bin = path.join("C:\\Users\\tester", ".local", "bin", "goose.exe");
  const sessionsJson = JSON.stringify([{ id: "20251201_1", name: "my-project", working_dir: "C:\\work\\repo-a", updated_at: "2025-12-01 09:00:00" }]);
  const calls: string[][] = [];
  const runner: GooseProbeRunner = async input => {
    calls.push(input.args);
    if (input.args[0] === "--version") return outcome({ stdout: "goose 1.22.3\n" });
    if (input.args[0] === "session") return outcome({ stdout: sessionsJson });
    return outcome();
  };
  const discovery = await discoverGoose({
    env: winEnv,
    platform: "win32",
    isFile: file => path.resolve(file).toLowerCase() === path.resolve(bin).toLowerCase() || path.resolve(file).endsWith("config.yaml"),
    runner
  });
  assert.equal(discovery.installed, true);
  assert.equal(discovery.version, "1.22.3");
  assert.equal(discovery.sessions.length, 1);
  assert.equal(discovery.sessionSource, "cli");
  assert.equal(discovery.paths.sessionsDb.endsWith(path.join("data", "sessions", "sessions.db")), true);
  assert.equal(calls.some(args => args[0] === "session" && args.includes("json")), true);
});

test("扫描：CLI 失败时回退 SQLite 并保留可见告警", async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "rabi-goose-scan-"));
  const binDir = path.join(directory, "bin");
  fs.mkdirSync(binDir, { recursive: true });
  const bin = path.join(binDir, "goose.exe");
  fs.writeFileSync(bin, "fake");
  const dataDir = path.join(directory, "data");
  const sessionsDir = path.join(dataDir, "sessions");
  fs.mkdirSync(sessionsDir, { recursive: true });
  const dbPath = path.join(sessionsDir, "sessions.db");
  try {
    const { DatabaseSync } = createRequireForSqlite();
    const database = new DatabaseSync(dbPath);
    database.exec("CREATE TABLE sessions (id TEXT PRIMARY KEY, name TEXT, user_set_name TEXT, working_dir TEXT, created_at TIMESTAMP, updated_at TIMESTAMP)");
    database.prepare("insert into sessions values (?, ?, ?, ?, ?, ?)").run("db-1", "from-db", null, "C:\\work\\db", "2025-12-01 09:00:00", "2025-12-01 09:00:00");
    database.close();

    const runner: GooseProbeRunner = async input => input.args[0] === "session"
      ? outcome({ code: 1, stderr: "boom from cli" })
      : outcome({ stdout: "goose 1.22.3" });
    const discovery = await discoverGoose({
      env: { ...winEnv, GOOSE_PATH_ROOT: directory },
      platform: "win32",
      isFile: file => fs.existsSync(file) && fs.statSync(file).isFile(),
      runner,
      bin
    });
    assert.equal(discovery.installed, true);
    assert.equal(discovery.sessionSource, "sqlite");
    assert.equal(discovery.sessions.length, 1);
    assert.equal(discovery.sessions[0]!.name, "from-db");
    assert.equal(discovery.warnings.some(warning => warning.includes("boom from cli")), true);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test("失败码映射给出可行动说明", () => {
  assert.equal(gooseFailureFromError(Object.assign(new Error("x"), { code: "GOOSE_SESSION_NOT_FOUND" })).class, "session");
  assert.match(gooseFailureFromError(Object.assign(new Error("x"), { code: "GOOSE_SESSION_NOT_FOUND" })).repair, /刷新扫描/);
  assert.equal(gooseFailureFromError(Object.assign(new Error("x"), { code: "GOOSE_TIMEOUT" })).class, "timeout");
  assert.equal(gooseFailureFromError(new Error("plain")).class, "turn");
});

/** `node:sqlite` is loaded through the same builtin require used by the adapter. */
function createRequireForSqlite(): { DatabaseSync: new (file: string) => {
  exec(sql: string): void;
  prepare(sql: string): { run(...params: unknown[]): void };
  close(): void;
} } {
  return createRequire(import.meta.url)("node:sqlite") as { DatabaseSync: new (file: string) => {
    exec(sql: string): void;
    prepare(sql: string): { run(...params: unknown[]): void };
    close(): void;
  } };
}

test("PATH 缺少 goose 时，同一路径只查一次，显式配置不回退", async () => {
  const root = path.resolve("qa-empty-goose");
  const env = { USERPROFILE: root, HOME: root, PATH: [root, root, '"' + root + '"'].join(";") };
  const files: string[] = [];
  const scan = await discoverGoose({ env, platform: "win32", isFile: file => { files.push(file); return false; } });
  assert.equal(scan.installed, false);
  assert.equal(scan.launchKind, "command");
  for (const name of ["goose.exe", "goose.cmd", "goose.bat", "goose"]) {
    assert.equal(files.filter(file => file === path.join(root, name)).length, 1);
  }
  const explicit = path.join(root, "configured.exe");
  const missing = await discoverGoose({ env, platform: "win32", bin: explicit, isFile: file => file === path.join(root, "goose.exe") });
  assert.equal(missing.installed, false);
  assert.equal(missing.binPath, explicit);
});

test("异步检查优先选择安装目录，同一轮并行不改变顺序，取消后停止读取", async () => {
  const root = path.resolve("qa-path-goose");
  const local = path.join(root, ".local", "bin", "goose.exe");
  const env = { USERPROFILE: root, HOME: root, PATH: path.join(root, "other") };
  let peak = 0, jobs = 0;
  const result = await discoverGoose({ env, platform: "win32", isFile: async file => {
    peak = Math.max(peak, ++jobs);
    await new Promise(resolve => setTimeout(resolve, file === local ? 20 : 1));
    jobs--;
    return file === local || file.endsWith("goose.cmd");
  } });
  assert.equal(result.binPath, local);
  assert.equal(result.installed, true);
  assert.ok(peak > 1 && peak <= 4, "bounded file reads");
  const controller = new AbortController();
  const reads: string[] = [];
  await assert.rejects(discoverGoose({
    env, platform: "win32", signal: controller.signal, runner: async () => assert.fail("cancelled after probe"),
    isFile: async file => { reads.push(file); controller.abort(); return false; }
  }), { name: "AbortError" });
  assert.ok(reads.length >= 1 && reads.length <= 4);
  await assert.rejects(discoverGoose({ env, signal: controller.signal, isFile: () => assert.fail("pre-cancelled") }),
    { name: "AbortError" });
});
