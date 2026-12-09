import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  detectClaudeCliBins,
  encodeClaudeProjectDirectoryName,
  isClaudeCliHelpOutput,
  isClaudeCliVersionOutput,
  probeClaudeCli,
  readClaudeAuthStatus,
  readClaudeCliVersion,
  readClaudeProjects,
  readClaudeSessions,
  resolveClaudeCli,
  resolveClaudeHome,
  summarizeClaudeTranscript,
  type ClaudeCommandRunner
} from "./claudeCodeSessions.js";

const sessionOne = "550e8400-e29b-41d4-a716-446655440000";
const sessionTwo = "11111111-1111-1111-1111-111111111111";
const sessionThree = "22222222-2222-2222-2222-222222222222";

const root = fs.mkdtempSync(path.join(os.tmpdir(), "rabi-claude-sessions-"));
test.after(() => { fs.rmSync(root, { recursive: true, force: true }); });

function write(filePath: string, lines: unknown[], mtimeSeconds: number): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, lines.map(line => JSON.stringify(line)).join("\n") + "\n", "utf8");
  fs.utimesSync(filePath, mtimeSeconds, mtimeSeconds);
}

const home = path.join(root, "home");
const projects = path.join(home, ".claude", "projects");
const alphaDir = path.join(projects, "C--work-alpha");
const betaDir = path.join(projects, "C--work-beta");

write(path.join(alphaDir, `${sessionOne}.jsonl`), [
  { type: "user", cwd: "C:\\work\\alpha", sessionId: sessionOne, timestamp: "2027-01-01T00:00:00.000Z",
    message: { role: "user", content: "把登录流程改成 OAuth" } },
  { type: "assistant", message: { role: "assistant", content: [{ type: "text", text: "ok" }] } },
  { type: "custom-title", customTitle: "OAuth 重构" }
], 1_700_000_300);

write(path.join(alphaDir, `${sessionTwo}.jsonl`), [
  { type: "user", cwd: "C:\\work\\alpha", sessionId: sessionTwo, timestamp: "2027-01-02T00:00:00.000Z",
    message: { role: "user", content: [{ type: "text", text: "修一下 flaky test" }] } },
  { type: "summary", summary: "稳定 CI" }
], 1_700_000_200);

write(path.join(betaDir, `${sessionThree}.jsonl`), [
  { type: "user", isSidechain: true, cwd: "C:\\work\\beta", message: { role: "user", content: "<command-name>x</command-name>" } },
  { type: "user", cwd: "C:\\work\\beta", timestamp: "2027-01-03T00:00:00.000Z",
    message: { role: "user", content: "检查发布脚本" } }
], 1_700_000_100);

test("The Claude home follows CLAUDE_CONFIG_DIR and the documented default", () => {
  assert.deepEqual(resolveClaudeHome({}, "C:\\Users\\test"), {
    root: path.join("C:\\Users\\test", ".claude"),
    projectsRoot: path.join("C:\\Users\\test", ".claude", "projects"),
    source: "home"
  });
  const relocated = resolveClaudeHome({ CLAUDE_CONFIG_DIR: path.join(root, "config") }, "C:\\Users\\test");
  assert.equal(relocated.root, path.join(root, "config"));
  assert.equal(relocated.source, "CLAUDE_CONFIG_DIR");
});

test("Project directory names follow the documented replacement rule", () => {
  assert.equal(encodeClaudeProjectDirectoryName("C:\\work\\alpha"), "C--work-alpha");
  assert.equal(encodeClaudeProjectDirectoryName("C:\\home\\me\\proj"), "C--home-me-proj");
  const long = encodeClaudeProjectDirectoryName(`C:\\${"a".repeat(400)}`);
  assert.equal(long.length, 217);
  assert.match(long, /-[0-9a-f]{16}$/);
});

test("Session discovery reads tolerant facts from the CLI transcript store", async () => {
  const scan = await readClaudeSessions(projects, { limit: 10 });
  assert.equal(scan.total, 3);
  assert.equal(scan.hasMore, false);
  assert.deepEqual(scan.sessions.map(session => session.id), [sessionOne, sessionTwo, sessionThree]);
  assert.equal(scan.sessions[0]!.name, "OAuth 重构");
  assert.equal(scan.sessions[0]!.nameSource, "custom-title");
  assert.equal(scan.sessions[0]!.projectPath, "C:\\work\\alpha");
  // The CLI labels a row with the name, then the generated title/summary, then a prompt.
  assert.equal(scan.sessions[1]!.name, "稳定 CI");
  assert.equal(scan.sessions[1]!.nameSource, "summary");
  assert.equal(scan.sessions[2]!.name, "检查发布脚本");
  assert.equal(scan.sessions[2]!.id, sessionThree, "the file name stays the authoritative ID");
  assert.ok(scan.sessions.every(session => typeof session.updatedAt === "string"));
});

test("Session discovery filters by query and paginates without truncating silently", async () => {
  const filtered = await readClaudeSessions(projects, { query: "oauth" });
  assert.deepEqual(filtered.sessions.map(session => session.id), [sessionOne]);

  const page = await readClaudeSessions(projects, { limit: 1, offset: 0 });
  assert.equal(page.sessions.length, 1);
  assert.equal(page.hasMore, true);
  assert.equal(page.nextOffset, 1);
  const second = await readClaudeSessions(projects, { limit: 1, offset: page.nextOffset! });
  assert.equal(second.sessions[0]!.id, sessionTwo);
  assert.equal(second.hasMore, true);
});

test("A missing transcript root is an empty scan, not an exception", async () => {
  const scan = await readClaudeSessions(path.join(root, "missing"), {});
  assert.deepEqual({ sessions: scan.sessions.length, total: scan.total, hasMore: scan.hasMore }, { sessions: 0, total: 0, hasMore: false });
});

test("Projects merge CLI transcript cwds with ~/.claude.json project records", async () => {
  const claudeJsonPath = path.join(root, ".claude.json");
  fs.writeFileSync(claudeJsonPath, JSON.stringify({ projects: { "C:\\work\\zeta": {}, "C:\\work\\alpha": {} } }), "utf8");
  const records = await readClaudeProjects({
    claudeJsonPath,
    sessionProjects: ["C:\\work\\alpha", "C:\\work\\beta"],
    isDirectory: candidate => candidate === "C:\\work\\alpha" || candidate === "C:\\work\\beta"
  });
  assert.deepEqual(records, [
    { path: "C:\\work\\alpha", exists: true },
    { path: "C:\\work\\beta", exists: true },
    { path: "C:\\work\\zeta", exists: false }
  ]);
});

test("The transcript summarizer prefers a user title over a generated one", () => {
  const facts = summarizeClaudeTranscript([
    JSON.stringify({ type: "user", cwd: "C:\\w", sessionId: sessionOne, message: { role: "user", content: "first prompt" } }),
    JSON.stringify({ type: "summary", summary: "generated summary" }),
    JSON.stringify({ type: "custom-title", customTitle: "人给的标题" })
  ]);
  assert.equal(facts.sessionId, sessionOne);
  assert.equal(facts.cwd, "C:\\w");
  assert.equal(facts.name, "人给的标题");
  assert.equal(facts.nameSource, "custom-title");
});

test("The transcript summarizer skips command wrappers and sidechains", () => {
  const facts = summarizeClaudeTranscript([
    JSON.stringify({ type: "user", isSidechain: true, message: { role: "user", content: "subagent prompt" } }),
    JSON.stringify({ type: "user", message: { role: "user", content: "<command-name>/compact</command-name>" } }),
    JSON.stringify({ type: "user", message: { role: "user", content: [{ type: "text", text: "真正的问题" }] } })
  ]);
  assert.equal(facts.name, "真正的问题");
  assert.equal(facts.nameSource, "first-prompt");
});

test("CLI detection reports only existing executables and ignores PowerShell shims", async () => {
  const runner: ClaudeCommandRunner = async (command, args) => {
    if (command !== "where.exe") return { code: null, signal: null, stdout: "", stderr: "" };
    if (args[0] === "claude.exe") return { code: 1, signal: null, stdout: "", stderr: "" };
    return { code: 0, signal: null, stdout: "C:\\bin\\claude.exe\r\nC:\\bin\\claude.ps1\r\n", stderr: "" };
  };
  const found = await detectClaudeCliBins({
    env: { LOCALAPPDATA: "C:\\no", APPDATA: "C:\\no" },
    platform: "win32",
    homedir: path.join(root, "nobody"),
    run: runner,
    isFile: () => false
  });
  assert.deepEqual(found, ["C:\\bin\\claude.exe"]);
});

test("Version and login state come from the CLI's own commands", async () => {
  const runner: ClaudeCommandRunner = async (_command, args) => {
    if (args[0] === "--version") return { code: 0, signal: null, stdout: "2.1.337 (Claude Code)\n", stderr: "" };
    if (args[0] === "auth") return {
      code: 0, signal: null, stderr: "",
      stdout: JSON.stringify({ loggedIn: true, authMethod: "claude.ai", configDirectory: "C:\\Users\\test\\.claude", loginExpiresAt: "2027-05-01T00:00:00.000Z" })
    };
    return { code: 1, signal: null, stdout: "", stderr: "" };
  };
  assert.equal(await readClaudeCliVersion("claude", runner), "2.1.337");
  const auth = await readClaudeAuthStatus({ bin: "claude", home: resolveClaudeHome({}, root), run: runner });
  assert.equal(auth.loggedIn, true);
  assert.equal(auth.authMethod, "claude.ai");
  assert.equal(auth.source, "auth-status");
});

test("Login state falls back to the documented credentials file when auth status is unavailable", async () => {
  const runner: ClaudeCommandRunner = async () => ({ code: 1, signal: null, stdout: "", stderr: "unknown command" });
  const auth = await readClaudeAuthStatus({
    bin: "claude",
    home: resolveClaudeHome({}, path.join(root, "credentials-home")),
    run: runner,
    isFile: candidate => candidate.endsWith(".credentials.json")
  });
  assert.equal(auth.loggedIn, true);
  assert.equal(auth.source, "credentials-file");
  const missing = await readClaudeAuthStatus({
    bin: "claude",
    home: resolveClaudeHome({}, path.join(root, "credentials-home")),
    run: runner,
    isFile: () => false
  });
  assert.equal(missing.loggedIn, false);
  assert.match(missing.message, /auth login/);
});

test("A Claude Desktop launcher version is never accepted as the CLI", async () => {
  assert.equal(isClaudeCliVersionOutput("1.52386.3"), false);
  assert.equal(isClaudeCliVersionOutput("2.1.337"), true);
  assert.equal(isClaudeCliVersionOutput("2.1.337 (Claude Code)"), true);
  assert.equal(isClaudeCliHelpOutput("--print --resume --output-format"), true);
  assert.equal(isClaudeCliHelpOutput("--version --help"), false);

  const desktop: ClaudeCommandRunner = async (_command, args) => args[0] === "--version"
    ? { code: 0, signal: null, stdout: "1.52386.3\n", stderr: "" }
    : { code: 1, signal: null, stdout: "", stderr: "" };
  assert.equal(await probeClaudeCli("C:\\Users\\me\\AppData\\Local\\AnthropicClaude\\claude.exe", desktop), null);

  const cli: ClaudeCommandRunner = async (_command, args) => args[0] === "--version"
    ? { code: 0, signal: null, stdout: "2.1.337 (Claude Code)\n", stderr: "" }
    : { code: 1, signal: null, stdout: "", stderr: "" };
  const probe = await probeClaudeCli("C:\\bin\\claude.exe", cli);
  assert.equal(probe?.version, "2.1.337");
  assert.equal(probe?.confirmedBy, "version");
});

test("Candidate resolution reports rejected executables instead of trusting the first one", async () => {
  const runner: ClaudeCommandRunner = async (command, args) => {
    if (command === "C:\\Desktop\\claude.exe") return args[0] === "--version"
      ? { code: 0, signal: null, stdout: "1.52386.3", stderr: "" }
      : { code: 1, signal: null, stdout: "", stderr: "" };
    return args[0] === "--version"
      ? { code: 0, signal: null, stdout: "2.1.337 (Claude Code)", stderr: "" }
      : { code: 1, signal: null, stdout: "", stderr: "" };
  };
  const { probe, rejected } = await resolveClaudeCli(["C:\\Desktop\\claude.exe", "C:\\bin\\claude.exe"], runner);
  assert.equal(probe?.bin, "C:\\bin\\claude.exe");
  assert.deepEqual(rejected, ["C:\\Desktop\\claude.exe"]);
  const none = await resolveClaudeCli(["C:\\Desktop\\claude.exe"], runner);
  assert.equal(none.probe, null);
  assert.deepEqual(none.rejected, ["C:\\Desktop\\claude.exe"]);
});
