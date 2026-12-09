import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { DatabaseSync } from "node:sqlite";
import type { CrushRunEvent, CrushRunner } from "./crushCli.js";
import { detectCrushAuth, discoverCrush, crushActionableError, filterCrushSessions, paginateCrushSessions } from "./crushDiscovery.js";
import { crushSessionDatabasePath, resolveCrushPaths, type CrushPaths } from "./crushPaths.js";

const SESSIONS_SCHEMA = `CREATE TABLE IF NOT EXISTS sessions (
  id TEXT PRIMARY KEY, parent_session_id TEXT, title TEXT NOT NULL,
  message_count INTEGER NOT NULL DEFAULT 0, prompt_tokens INTEGER NOT NULL DEFAULT 0,
  completion_tokens INTEGER NOT NULL DEFAULT 0, cost REAL NOT NULL DEFAULT 0.0,
  updated_at INTEGER NOT NULL, created_at INTEGER NOT NULL);`;

const SESSION_A = "11111111-1111-4111-8111-111111111111";
const SESSION_B = "22222222-2222-4222-8222-222222222222";
const UPDATED_A = Date.parse("2026-12-09T12:00:00Z") / 1000;
const UPDATED_B = Date.parse("2026-12-01T08:00:00Z") / 1000;

const outcome = (patch: Partial<CrushRunEvent> = {}): CrushRunEvent => ({
  stdout: "", stderr: "", code: 0, signal: null, timedOut: false, ...patch
});

type Fixture = {
  root: string;
  paths: CrushPaths;
  bin: string;
  projectPath: string;
  dataDir: string;
};

/** A Windows-shaped home on disk, so the resolved roots are real directories. */
function fixture(options: { sessions?: "data" | "corrupt" | "none"; provider?: boolean } = {}): Fixture {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "rabiroute-crush-discovery-"));
  const env = {
    USERPROFILE: root,
    LOCALAPPDATA: path.join(root, "AppData", "Local"),
    ...(options.provider === false ? {} : { OPENAI_API_KEY: "present-but-never-read" })
  };
  const paths = resolveCrushPaths({ env, platform: "win32" });
  fs.mkdirSync(paths.dataDir, { recursive: true });
  fs.mkdirSync(paths.configDir, { recursive: true });
  const bin = path.join(root, "bin", process.platform === "win32" ? "crush.exe" : "crush");
  fs.mkdirSync(path.dirname(bin), { recursive: true });
  fs.writeFileSync(bin, "", "utf8");

  const projectPath = path.join(root, "work", "one");
  const dataDir = path.join(projectPath, ".crush");
  fs.mkdirSync(projectPath, { recursive: true });
  if (options.sessions !== "none") {
    fs.mkdirSync(dataDir, { recursive: true });
    if (options.sessions === "corrupt") {
      fs.writeFileSync(crushSessionDatabasePath(dataDir), "not sqlite", "utf8");
    } else {
      const database = new DatabaseSync(crushSessionDatabasePath(dataDir));
      try {
        database.exec(SESSIONS_SCHEMA);
        const insert = database.prepare(
          "insert into sessions (id, parent_session_id, title, updated_at, created_at) values (?, ?, ?, ?, ?)"
        );
        insert.run(SESSION_A, null, "Rabi 长任务", UPDATED_A, UPDATED_B);
        insert.run(SESSION_B, null, "另一个会话", UPDATED_B, UPDATED_B);
        insert.run("33333333-3333-4333-8333-333333333333", SESSION_A, "子会话", UPDATED_A + 60, UPDATED_A + 60);
      } finally {
        database.close();
      }
    }
  }
  fs.writeFileSync(paths.projectsFile, JSON.stringify({
    projects: [{ path: projectPath, data_dir: dataDir, last_accessed: "2026-12-09T10:00:00Z" }]
  }), "utf8");
  return { root, paths, bin, projectPath, dataDir };
}

const versionRunner: CrushRunner = async input => {
  if (input.command === "where.exe") return outcome({ stdout: "C:\\tools\\crush.exe\n" });
  if (input.args[0] === "--version") return outcome({ stdout: "Crush version 0.44.1\n" });
  if (input.args[0] === "session") {
    return outcome({
      stdout: JSON.stringify([
        { id: "aaaaaaa", uuid: SESSION_A, title: "Rabi 长任务", created: "2026-12-01T08:00:00Z", modified: "2026-12-09T12:00:00Z" }
      ])
    });
  }
  return outcome({ code: 1, stderr: `unexpected ${input.args.join(" ")}` });
};

test("a Windows scan reads the owner's data root, registry and read-only session database", async () => {
  const created = fixture();
  try {
    fs.writeFileSync(created.paths.globalConfigFile, JSON.stringify({
      providers: { anthropic: { api_key: "$" + "OPENAI_API_KEY" } },
      models: { large: { provider: "anthropic", model: "claude-sonnet-4" } }
    }), "utf8");
    const scan = await discoverCrush({ cliBin: created.bin, runner: versionRunner, paths: created.paths, env: { OPENAI_API_KEY: "x" } });
    assert.equal(scan.type, "crush");
    assert.equal(scan.maturity, "experimental");
    assert.equal(scan.installed, true);
    assert.equal(scan.version, "0.44.1");
    assert.equal(scan.auth?.loggedIn, true);
    assert.deepEqual(scan.authProviders, ["anthropic"]);
    assert.deepEqual(scan.authModels, ["large:anthropic/claude-sonnet-4"]);
    assert.equal(scan.authHeuristic, false);
    assert.equal(scan.sessionSource, "sqlite");
    assert.equal(scan.sessionCount, 2, "the child session is not continuable and is not listed");
    assert.deepEqual(scan.sessions.map(session => session.name), ["Rabi 长任务", "另一个会话"]);
    assert.equal(scan.sessions[0]?.id, SESSION_A);
    assert.equal(scan.sessions[0]?.updatedAt, "2026-12-09T12:00:00.000Z");
    assert.equal(scan.sessions[0]?.projectPath, created.projectPath);
    assert.equal(scan.projects.length, 1);
    assert.equal(scan.projects[0]?.exists, true);
    assert.equal(scan.sessionPage.returned, 2);
    assert.equal(scan.sessionPage.hasMore, false);
    assert.equal(scan.projectsFile, created.paths.projectsFile);
    assert.equal(scan.warnings.some(warning => warning.includes("未找到 Crush")), false);
    assert.equal(scan.warnings.some(warning => warning.includes("provider")), false);
    assert.equal(scan.warnings.some(warning => warning.includes("端到端")), true);
  } finally {
    fs.rmSync(created.root, { recursive: true, force: true });
  }
});

test("a machine without Crush reports install candidates instead of sessions", async () => {
  const created = fixture({ provider: false });
  try {
    const missing = path.join(created.root, "bin", "does-not-exist.exe");
    const scan = await discoverCrush({ cliBin: missing, runner: versionRunner, paths: created.paths, env: {} });
    assert.equal(scan.installed, false);
    assert.equal(scan.version, undefined);
    assert.equal(scan.sessions.length, 0);
    assert.equal(scan.sessionCount, 0);
    assert.equal(scan.sessionSource, "none");
    assert.equal(scan.warnings.some(warning => warning.includes("未找到 Crush 可执行文件")), true);
    assert.equal(scan.warnings.some(warning => warning.includes("未发现 Crush provider 凭据")), true);
    assert.equal((scan.installCandidates ?? []).some(candidate => candidate.label.includes("winget install charmbracelet.crush")), true);
  } finally {
    fs.rmSync(created.root, { recursive: true, force: true });
  }
});

test("provider credentials are detected without reading their values", () => {
  const created = fixture({ provider: false });
  try {
    fs.writeFileSync(created.paths.globalConfigFile, JSON.stringify({
      providers: { openrouter: { api_key: "$" + "OPENROUTER_API_KEY" } }
    }), "utf8");
    const withoutEnv = detectCrushAuth(created.paths, {});
    assert.equal(withoutEnv.configured, false, "an unset $VAR does not count as a credential");
    assert.deepEqual(withoutEnv.providers, []);
    const withEnv = detectCrushAuth(created.paths, { OPENROUTER_API_KEY: "secret-value" });
    assert.equal(withEnv.configured, true);
    assert.deepEqual(withEnv.providers, ["openrouter"]);
    assert.deepEqual(withEnv.sources, ["config-json", "environment"]);
    assert.equal(JSON.stringify(withEnv).includes("secret-value"), false);
  } finally {
    fs.rmSync(created.root, { recursive: true, force: true });
  }
});

test("the Bash crushrc is never executed: a hit stays a labelled hint", () => {
  const created = fixture({ provider: false });
  try {
    fs.writeFileSync(created.paths.globalRcFile, 'provider add anthropic --api-key "$(op read x)"\n', "utf8");
    const auth = detectCrushAuth(created.paths, {});
    assert.equal(auth.configured, false);
    assert.equal(auth.heuristic, true);
    assert.deepEqual(auth.sources, ["crushrc"]);
    assert.match(auth.detail, /未执行/);
  } finally {
    fs.rmSync(created.root, { recursive: true, force: true });
  }
});

test("an unreadable database falls back to the CLI's own read command", async () => {
  const created = fixture({ sessions: "corrupt" });
  try {
    const scan = await discoverCrush({ cliBin: created.bin, runner: versionRunner, paths: created.paths, env: {} });
    assert.equal(scan.sessionSource, "cli");
    assert.equal(scan.sessions.length, 1);
    assert.equal(scan.sessions[0]?.id, SESSION_A);
    assert.equal(scan.sessions[0]?.updatedAt, "2026-12-09T12:00:00.000Z");
  } finally {
    fs.rmSync(created.root, { recursive: true, force: true });
  }
});

test("query and pagination act on the real rows, and a page never claims to be complete", async () => {
  const created = fixture();
  try {
    const page = await discoverCrush({ cliBin: created.bin, runner: versionRunner, paths: created.paths, env: {}, limit: 1 });
    assert.equal(page.sessions.length, 1);
    assert.equal(page.sessionPage.hasMore, true);
    assert.equal(page.sessionPage.nextOffset, 1);
    assert.equal(page.sessionCount, 2);
    const filtered = await discoverCrush({ cliBin: created.bin, runner: versionRunner, paths: created.paths, env: {}, query: "另一个" });
    assert.deepEqual(filtered.sessions.map(session => session.name), ["另一个会话"]);
  } finally {
    fs.rmSync(created.root, { recursive: true, force: true });
  }
});

test("filter and pagination helpers are pure", () => {
  const rows = [
    { id: "a", title: "Alpha", projectPath: "C:\\one", dataDir: "d", databasePath: "x", updatedAtEpoch: 30 },
    { id: "b", title: "Beta", projectPath: "C:\\two", dataDir: "d", databasePath: "x", updatedAtEpoch: 20 }
  ];
  assert.equal(filterCrushSessions(rows, "c:\\two").length, 1);
  assert.equal(filterCrushSessions(rows, undefined).length, 2);
  const page = paginateCrushSessions(rows, 1, 5);
  assert.equal(page.page.length, 1);
  assert.equal(page.hasMore, false);
  assert.equal(paginateCrushSessions(rows, 0, 1).nextOffset, 1);
});

test("failure codes carry the user's next action", () => {
  assert.match(crushActionableError({ code: "CRUSH_CLI_MISSING" }), /安装 Crush/);
  assert.match(crushActionableError({ code: "CRUSH_SESSION_NOT_FOUND" }), /重新选择会话/);
  assert.match(crushActionableError({ code: "CRUSH_PROVIDER_REQUIRED" }), /provider/);
  assert.match(crushActionableError({ code: "CRUSH_WORKDIR_MISSING" }), /目录/);
  assert.equal(crushActionableError(new Error("boom")), "boom");
});
