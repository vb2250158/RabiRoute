import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { DatabaseSync } from "node:sqlite";
import {
  assertSafeSessionId, buildProjectsArguments, buildRunArguments, buildSessionListArguments, buildVersionArguments,
  classifyCrushFailure, deliverCrush, isWindowsCommandScript, parseCrushVersion, parseRunReply, parseSessionListJson,
  resolveCrushBin, withAttachmentPaths, type CrushRunEvent, type CrushRunner
} from "./crushCli.js";

const SESSIONS_SCHEMA = `CREATE TABLE IF NOT EXISTS sessions (
  id TEXT PRIMARY KEY, parent_session_id TEXT, title TEXT NOT NULL,
  message_count INTEGER NOT NULL DEFAULT 0, prompt_tokens INTEGER NOT NULL DEFAULT 0,
  completion_tokens INTEGER NOT NULL DEFAULT 0, cost REAL NOT NULL DEFAULT 0.0,
  updated_at INTEGER NOT NULL, created_at INTEGER NOT NULL);`;

const outcome = (patch: Partial<CrushRunEvent> = {}): CrushRunEvent => ({
  stdout: "", stderr: "", code: 0, signal: null, timedOut: false, ...patch
});

function seedProject(root: string, rows: readonly { id: string; title: string; updated?: number }[]): { projectPath: string; dataDir: string } {
  const projectPath = path.join(root, "project");
  const dataDir = path.join(projectPath, ".crush");
  fs.mkdirSync(dataDir, { recursive: true });
  const database = new DatabaseSync(path.join(dataDir, "crush.db"));
  try {
    database.exec(SESSIONS_SCHEMA);
    const insert = database.prepare("insert into sessions (id, parent_session_id, title, updated_at, created_at) values (?, null, ?, ?, ?)");
    for (const row of rows) insert.run(row.id, row.title, row.updated ?? 100, row.updated ?? 100);
  } finally {
    database.close();
  }
  return { projectPath, dataDir };
}

function scratch(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), "rabiroute-crush-cli-"));
}

/** The owner's registry, written the way Crush writes it (atomic replace, most recent first). */
function writeRegistry(root: string, projects: readonly { projectPath: string; dataDir: string }[]): string {
  const file = path.join(root, "projects.json");
  fs.writeFileSync(file, JSON.stringify({
    projects: projects.map(project => ({
      path: project.projectPath,
      data_dir: project.dataDir,
      last_accessed: "2026-12-09T10:00:00Z"
    }))
  }), "utf8");
  return file;
}

const SESSION_ID = "11111111-1111-4111-8111-111111111111";

test("run arguments pin the session and its own project, never a permission flag", () => {
  const args = buildRunArguments({ sessionId: "abc-123", cwd: "C:\\work", model: "anthropic/claude-sonnet-4" });
  assert.deepEqual(args, ["run", "--cwd", "C:\\work", "--session", "abc-123", "--quiet", "--model", "anthropic/claude-sonnet-4"]);
  assert.deepEqual(buildRunArguments({ sessionId: "abc-123", cwd: "/tmp" }), ["run", "--cwd", "/tmp", "--session", "abc-123", "--quiet"]);
  // `crush run` auto-approves permissions itself; the adapter must not add -y/-yy.
  for (const flag of ["-y", "--yolo", "-yy"]) assert.equal(args.includes(flag), false);
});

test("the read-only probe arguments match the documented CLI", () => {
  assert.deepEqual(buildVersionArguments(), ["--version"]);
  assert.deepEqual(buildSessionListArguments("C:\\work"), ["session", "list", "--json", "--cwd", "C:\\work"]);
  assert.deepEqual(buildProjectsArguments(), ["projects", "--json"]);
});

test("session ids are limited to the owner's opaque alphabet", () => {
  assert.equal(assertSafeSessionId(` ${SESSION_ID} `), SESSION_ID);
  assert.equal(assertSafeSessionId("1a2b3c4"), "1a2b3c4");
  assert.throws(() => assertSafeSessionId(""), /请先选择/);
  assert.throws(() => assertSafeSessionId("abc' or 1=1 --"), /只能包含/);
  assert.throws(() => assertSafeSessionId("a b"), /只能包含/);
});

test("version and session-list output are parsed from the CLI's own JSON", () => {
  assert.equal(parseCrushVersion("Crush version 0.44.1"), "0.44.1");
  assert.equal(parseCrushVersion("0.44.1"), "0.44.1");
  assert.equal(parseCrushVersion("Crush dev"), undefined);
  const listed = parseSessionListJson(JSON.stringify([
    { id: "1a2b3c4", uuid: SESSION_ID, title: "Rabi 长任务", created: "2026-12-01T08:00:00Z", modified: "2026-12-09T12:00:00Z" },
    { id: "", uuid: "", title: "no id" },
    "junk"
  ]));
  assert.equal(listed.rows.length, 1);
  assert.equal(listed.dropped, 2);
  assert.equal(listed.rows[0]?.uuid, SESSION_ID);
  assert.equal(listed.rows[0]?.modified, "2026-12-09T12:00:00Z");
  assert.throws(() => parseSessionListJson("{"), /不是可解析的 JSON/);
});

test("only the assistant reply text is kept; control codes are stripped", () => {
  const esc = String.fromCharCode(27);
  assert.equal(parseRunReply(`${esc}[1mRabiRoute injection OK.${esc}[0m\r\n`), "RabiRoute injection OK.");
  assert.equal(parseRunReply("   "), "");
});

test("attachments are stated in the prompt because `crush run` has no file flag", () => {
  const message = withAttachmentPaths("hello", ["C:\\tmp\\a.png", " "]);
  assert.match(message, /hello/);
  assert.match(message, /C:\\tmp\\a\.png/);
  assert.equal(withAttachmentPaths("hello", []), "hello");
});

test("failures map to actionable codes from Crush's real words", () => {
  assert.equal(classifyCrushFailure({ stderr: "session not found: abc", stdout: "", exitCode: 1 }).code, "CRUSH_SESSION_NOT_FOUND");
  assert.equal(classifyCrushFailure({ stderr: 'session "abc" is ambiguous (2 matches)', stdout: "", exitCode: 1 }).code, "CRUSH_SESSION_AMBIGUOUS");
  assert.equal(classifyCrushFailure({ stderr: "cannot continue a child session: abc", stdout: "", exitCode: 1 }).code, "CRUSH_SESSION_IS_CHILD");
  assert.equal(classifyCrushFailure({ stderr: "no providers configured - please run 'crush' to set up a provider interactively", stdout: "", exitCode: 1 }).code, "CRUSH_PROVIDER_REQUIRED");
  assert.equal(classifyCrushFailure({ stderr: "failed to change directory to Z:\\nope", stdout: "", exitCode: 1 }).code, "CRUSH_WORKDIR_MISSING");
  assert.equal(classifyCrushFailure({ stderr: "", stdout: "401 unauthorized", exitCode: 1 }).code, "CRUSH_AUTH_REQUIRED");
  assert.equal(classifyCrushFailure({ stderr: "'crush' is not recognized as an internal or external command", stdout: "", exitCode: 1 }).code, "CRUSH_CLI_MISSING");
  assert.equal(classifyCrushFailure({ stderr: "", stdout: "", exitCode: null, timedOut: true }).code, "CRUSH_TIMEOUT");
  const unknown = classifyCrushFailure({ stderr: "Error: something else", stdout: "", exitCode: 2 });
  assert.equal(unknown.code, "CRUSH_CLI_ERROR");
  assert.match(unknown.message, /something else/);
});

test("the configured binary wins and an empty configuration falls back to discovery", () => {
  const previous = process.env.CRUSH_CLI_BIN;
  try {
    delete process.env.CRUSH_CLI_BIN;
    assert.equal(resolveCrushBin(" C:\\tools\\crush.exe "), "C:\\tools\\crush.exe");
    assert.ok(resolveCrushBin("").length > 0);
    process.env.CRUSH_CLI_BIN = "C:\\env\\crush.exe";
    assert.equal(resolveCrushBin(""), "C:\\env\\crush.exe");
  } finally {
    if (previous === undefined) delete process.env.CRUSH_CLI_BIN;
    else process.env.CRUSH_CLI_BIN = previous;
  }
});

test("Windows command shims are detected so argv never crosses a shell unquoted", () => {
  assert.equal(isWindowsCommandScript("C:\\Users\\x\\AppData\\Roaming\\npm\\crush.cmd"), process.platform === "win32");
  assert.equal(isWindowsCommandScript("C:\\tools\\crush.exe"), false);
});

test("a missing session fails before any model turn runs", async () => {
  const root = scratch();
  try {
    const projectPath = path.join(root, "project");
    fs.mkdirSync(projectPath, { recursive: true });
    const calls: string[][] = [];
    const error = await deliverCrush({
      message: "hello", sessionId: "99999999-9999-4999-8999-999999999999",
      projectPath, bin: "crush", stateFile: path.join(root, "state.json")
    }, { runner: async input => { calls.push(input.args); return outcome(); }, report: () => {}, projectsFile: path.join(root, "none.json") })
      .then(() => undefined, cause => cause);
    assert.equal((error as { code?: string }).code, "CRUSH_SESSION_NOT_FOUND");
    assert.equal(calls.length, 0, "no `crush run` was executed");
    // The lookup must not create a session database as a side effect.
    assert.equal(fs.existsSync(path.join(projectPath, ".crush", "crush.db")), false);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("a delivery uses the session's own project and reads the reply back", async () => {
  const root = scratch();
  const stateFile = path.join(root, "state.json");
  try {
    const seeded = seedProject(root, [{ id: SESSION_ID, title: "Rabi 长任务" }]);
    const registry = writeRegistry(root, [seeded]);
    const other = path.join(root, "other-project");
    fs.mkdirSync(other, { recursive: true });
    const calls: Array<{ args: string[]; stdin?: string; cwd?: string }> = [];
    const reports: Array<Record<string, unknown>> = [];
    const receipt = await deliverCrush({
      message: "RabiRoute injection OK.", sessionId: SESSION_ID, sessionName: "saved name",
      projectPath: other, bin: "crush", stateFile
    }, {
      runner: async input => {
        calls.push({ args: input.args, stdin: input.stdin, cwd: input.cwd });
        return outcome({ stdout: "RabiRoute injection OK.\n" });
      },
      report: state => { reports.push(state as unknown as Record<string, unknown>); },
      projectsFile: registry
    });
    assert.equal(receipt.sessionId, SESSION_ID);
    assert.equal(receipt.projectPath, seeded.projectPath);
    assert.equal(receipt.replyPreview, "RabiRoute injection OK.");
    assert.equal(calls.length, 1);
    assert.equal(calls[0]?.cwd, seeded.projectPath);
    assert.equal(calls[0]?.stdin, "RabiRoute injection OK.");
    assert.deepEqual(calls[0]?.args.slice(0, 5), ["run", "--cwd", seeded.projectPath, "--session", SESSION_ID]);
    // The Route workspace disagreed with the session's project: the session wins, and the state says so.
    assert.equal(reports.at(-1)?.sessionLookup, "degraded");
    assert.equal(reports.at(-1)?.lastReplyPreview, "RabiRoute injection OK.");
    const state = JSON.parse(fs.readFileSync(stateFile, "utf8"));
    assert.equal(state.notificationCount, 1);
    assert.equal(state.bound, true);
    assert.equal(state.lastNotificationError, undefined);
    assert.equal(state.monitorProjectPath, seeded.projectPath);
    if (state.lastPromptPath) fs.rmSync(path.dirname(state.lastPromptPath), { recursive: true, force: true });
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("two deliveries reuse the same session and never create another", async () => {
  const root = scratch();
  const stateFile = path.join(root, "state.json");
  try {
    const seeded = seedProject(root, [{ id: SESSION_ID, title: "Rabi 长任务" }]);
    const registry = writeRegistry(root, [seeded]);
    const sessions: string[] = [];
    const runner: CrushRunner = async input => {
      sessions.push(input.args[input.args.indexOf("--session") + 1] ?? "");
      return outcome({ stdout: "ok" });
    };
    const first = await deliverCrush({ message: "one", sessionId: SESSION_ID, bin: "crush", stateFile }, { runner, report: () => {}, projectsFile: registry });
    const second = await deliverCrush({ message: "two", sessionId: SESSION_ID, bin: "crush", stateFile }, { runner, report: () => {}, projectsFile: registry });
    assert.equal(first.sessionId, second.sessionId);
    assert.deepEqual(sessions, [SESSION_ID, SESSION_ID]);
    assert.equal(JSON.parse(fs.readFileSync(stateFile, "utf8")).notificationCount, 2);
    assert.equal(seeded.projectPath, first.projectPath);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("a rejected run keeps the CLI's own message and records the failure state", async () => {
  const root = scratch();
  const stateFile = path.join(root, "state.json");
  try {
    const seeded = seedProject(root, [{ id: SESSION_ID, title: "Rabi 长任务" }]);
    const registry = writeRegistry(root, [seeded]);
    const error = await deliverCrush({
      message: "hello", sessionId: SESSION_ID, bin: "crush", stateFile
    }, {
      runner: async () => outcome({ code: 1, stderr: "no providers configured - please run 'crush' to set up a provider interactively" }),
      report: () => {},
      projectsFile: registry
    }).then(() => undefined, cause => cause);
    assert.equal((error as { code?: string }).code, "CRUSH_PROVIDER_REQUIRED");
    const state = JSON.parse(fs.readFileSync(stateFile, "utf8"));
    assert.equal(state.lastNotificationErrorCode, "CRUSH_PROVIDER_REQUIRED");
    assert.equal(state.bound, false);
    assert.equal(seeded.projectPath.length > 0, true);
    if (state.lastPromptPath) fs.rmSync(path.dirname(state.lastPromptPath), { recursive: true, force: true });
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("the project registry is searched before the Route workspace", async () => {
  const root = scratch();
  try {
    const registryProject = seedProject(path.join(root, "registry"), [{ id: SESSION_ID, title: "registered" }]);
    const projectsFile = path.join(root, "projects.json");
    fs.writeFileSync(projectsFile, JSON.stringify({
      projects: [{ path: registryProject.projectPath, data_dir: registryProject.dataDir, last_accessed: "2026-12-09T10:00:00Z" }]
    }), "utf8");
    const receipt = await deliverCrush({
      message: "hello", sessionId: SESSION_ID, bin: "crush", stateFile: path.join(root, "state.json")
    }, { runner: async () => outcome({ stdout: "ok" }), report: () => {}, projectsFile });
    assert.equal(receipt.projectPath, registryProject.projectPath);
    const state = JSON.parse(fs.readFileSync(path.join(root, "state.json"), "utf8"));
    if (state.lastPromptPath) fs.rmSync(path.dirname(state.lastPromptPath), { recursive: true, force: true });
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
