import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import type { AgentAdapterDescriptor } from "@rabiroute/plugin-sdk";
import type { AgentManagerApiContext } from "@rabiroute/host-api/agentAdapters/managerTypes";
import {
  claudeCodeInstallCommand,
  getClaudeCodeStatus,
  scanClaudeCodeAgentAdapter,
  type ClaudeCodeDiscoveryOptions
} from "./claudeCodeManagerApi.js";
import type { ClaudeCommandRunner } from "../claudeCodeSessions.js";

const manifest: AgentAdapterDescriptor = {
  type: "claudeCode",
  label: "Claude Code（CLI）",
  maturity: "experimental",
  transport: { protocol: "process", mode: "claude-cli" },
  host: { name: "Claude Code CLI", required: true },
  capabilities: {}
};

const root = fs.mkdtempSync(path.join(os.tmpdir(), "rabi-claude-scan-"));
test.after(() => { fs.rmSync(root, { recursive: true, force: true }); });

const home = path.join(root, "home");
const claudeConfigDir = path.join(home, ".claude");
const projectsRoot = path.join(home, ".claude", "projects");
const projectDir = path.join(root, "work", "alpha");
const sessionId = "550e8400-e29b-41d4-a716-446655440000";
const emptyAppData = { LOCALAPPDATA: path.join(root, "no-local"), APPDATA: path.join(root, "no-roaming") };

fs.mkdirSync(projectDir, { recursive: true });
fs.mkdirSync(path.join(projectsRoot, "C--work-alpha"), { recursive: true });
fs.writeFileSync(path.join(root, ".claude.json"), JSON.stringify({ projects: { [projectDir]: {} } }), "utf8");
fs.writeFileSync(
  path.join(projectsRoot, "C--work-alpha", `${sessionId}.jsonl`),
  `${JSON.stringify({ type: "user", cwd: projectDir, sessionId, timestamp: "2027-01-05T00:00:00.000Z", message: { role: "user", content: "扫描这个仓库" } })}\n`,
  "utf8"
);

const installedRunner: ClaudeCommandRunner = async (command, args) => {
  if (command === "where.exe") {
    return args[0] === "claude.exe"
      ? { code: 0, signal: null, stdout: "C:\\bin\\claude.exe\r\n", stderr: "" }
      : { code: 1, signal: null, stdout: "", stderr: "" };
  }
  if (args[0] === "--version") return { code: 0, signal: null, stdout: "2.1.337 (Claude Code)\n", stderr: "" };
  if (args[0] === "auth") {
    return { code: 0, signal: null, stdout: JSON.stringify({ loggedIn: true, authMethod: "claude.ai" }), stderr: "" };
  }
  return { code: 1, signal: null, stdout: "", stderr: "" };
};

const missingRunner: ClaudeCommandRunner = async () => ({ code: 1, signal: null, stdout: "", stderr: "" });

const context = { rootDir: root, manifest } as unknown as AgentManagerApiContext;

function installedDiscovery(): ClaudeCodeDiscoveryOptions {
  return {
    env: { ...emptyAppData, CLAUDE_CONFIG_DIR: claudeConfigDir },
    homedir: root,
    platform: "win32",
    run: installedRunner,
    isFile: candidate => candidate === "C:\\bin\\claude.exe",
    isDirectory: candidate => candidate === projectDir || candidate === claudeConfigDir
  };
}

test("An absent CLI scan stays actionable instead of pretending to be usable", async () => {
  const scan = await scanClaudeCodeAgentAdapter(context, {
    discovery: {
      env: emptyAppData,
      homedir: path.join(root, "nobody"),
      platform: "win32",
      run: missingRunner,
      isFile: () => false,
      isDirectory: () => false
    }
  });
  const row = scan.agents.claudeCode;
  assert.equal(row.installed, false);
  assert.equal(row.maturity, "experimental");
  assert.equal(row.hasSession, true);
  assert.equal(row.hasProject, true);
  assert.deepEqual(row.sessions, []);
  assert.ok(row.warnings?.some(warning => warning.includes(claudeCodeInstallCommand)));
  assert.ok(row.installCandidates?.some(candidate => candidate.url?.includes("npmjs.com/package/@anthropic-ai/claude-code")));
  assert.ok(row.warnings?.some(warning => warning.includes("未完成端到端验证")));
  assert.deepEqual(scan.cwdOptions, []);
});

test("An installed and signed-in CLI scans projects and sessions read-only", async () => {
  const scan = await scanClaudeCodeAgentAdapter(context, { discovery: installedDiscovery() });
  const row = scan.agents.claudeCode;
  assert.equal(row.installed, true);
  assert.equal(row.auth?.loggedIn, true);
  assert.equal(row.cli.version, "2.1.337");
  assert.equal(row.cli.binPath, "C:\\bin\\claude.exe");
  assert.deepEqual(row.sessions?.map(session => session.id), [sessionId]);
  assert.equal(row.sessions?.[0]?.name, "扫描这个仓库");
  assert.deepEqual(row.projects?.map(project => project.path), [projectDir]);
  assert.equal(row.sessionPage.returned, 1);
  assert.equal(row.sessionPage.hasMore, false);
  assert.deepEqual(scan.cwdOptions, [projectDir]);
});

test("A paged scan reports where the next page starts", async () => {
  for (const id of ["11111111-1111-1111-1111-111111111111", "22222222-2222-2222-2222-222222222222"]) {
    fs.writeFileSync(
      path.join(projectsRoot, "C--work-alpha", `${id}.jsonl`),
      `${JSON.stringify({ type: "user", cwd: projectDir, sessionId: id, message: { role: "user", content: `prompt ${id}` } })}\n`,
      "utf8"
    );
  }
  const scan = await scanClaudeCodeAgentAdapter(context, { claudeLimit: 1, claudeOffset: 1, discovery: installedDiscovery() });
  const row = scan.agents.claudeCode;
  assert.equal(row.sessionPage.returned, 1);
  assert.equal(row.sessionPage.hasMore, true);
  assert.equal(typeof row.sessionPage.nextOffset, "number");
  fs.rmSync(path.join(projectsRoot, "C--work-alpha", "11111111-1111-1111-1111-111111111111.jsonl"));
  fs.rmSync(path.join(projectsRoot, "C--work-alpha", "22222222-2222-2222-2222-222222222222.jsonl"));
});

test("Manager status reports install, login and session-store facts", async () => {
  const status = await getClaudeCodeStatus(installedDiscovery());
  assert.equal(status.installed, true);
  assert.equal(status.loggedIn, true);
  assert.equal(status.binPath, "C:\\bin\\claude.exe");
  assert.equal(status.claudeHome, claudeConfigDir);
  assert.equal(status.sessionRoot, projectsRoot);
  assert.equal(status.sessionCount, 1);
  assert.ok(status.warnings.some(warning => warning.includes("未完成端到端验证")));
});

test("A Claude Desktop launcher on PATH is rejected instead of being reported as the CLI", async () => {
  const launcher = "C:\\Users\\me\\AppData\\Local\\AnthropicClaude\\claude.exe";
  const launcherRunner: ClaudeCommandRunner = async (command, args) => {
    if (command === "where.exe") return args[0] === "claude.exe"
      ? { code: 0, signal: null, stdout: `${launcher}\r\n`, stderr: "" }
      : { code: 1, signal: null, stdout: "", stderr: "" };
    if (args[0] === "--version") return { code: 0, signal: null, stdout: "1.52386.3\n", stderr: "" };
    return { code: 1, signal: null, stdout: "", stderr: "" };
  };
  const scan = await scanClaudeCodeAgentAdapter(context, {
    discovery: {
      env: emptyAppData,
      homedir: path.join(root, "launcher-home"),
      platform: "win32",
      run: launcherRunner,
      isFile: candidate => candidate === launcher,
      isDirectory: () => false
    }
  });
  const row = scan.agents.claudeCode;
  assert.equal(row.installed, false);
  assert.equal(row.cli.binPath, "");
  assert.deepEqual(row.cli.rejectedCandidates, [launcher]);
  assert.ok(row.warnings?.some(warning => warning.includes("不是 Claude Code CLI")));
});
