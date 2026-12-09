import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { AgentManagerApiContext } from "@rabiroute/host-api/agentAdapters/managerTypes";
import {
  rooCodeFailureTaxonomy,
  scanRooCodeAgentAdapter,
  type RooCodeScanDeps
} from "./rooCodeManagerApi.js";
import { buildRooCodeEnvironment, type RooCodeDiscoveryFacts } from "../rooCodeDiscovery.js";
import type { RooCodeSessionRecord } from "../rooCodeSessions.js";

const UUID_A = "018f7fc8-7c96-7f7c-98aa-2ec4ff7f6d87";

const MANIFEST = {
  type: "rooCode",
  label: "Roo Code",
  maturity: "experimental",
  transport: { protocol: "process", mode: "roo-code-cli-print" },
  capabilities: {}
} as unknown as NonNullable<AgentManagerApiContext["manifest"]>;

function baseFacts(overrides: RooCodeDiscoveryFacts = {}): RooCodeDiscoveryFacts {
  return { platform: "win32", arch: "x64", homedir: "C:\\Users\\tester", env: {}, nodeVersion: "24.1.0", ...overrides };
}

function record(sessionId: string, overrides: Partial<RooCodeSessionRecord> = {}): RooCodeSessionRecord {
  return {
    sessionId,
    name: "任务一",
    workspace: "",
    updatedAt: "2026-12-01T00:00:00.000Z",
    updatedAtMs: Date.parse("2026-12-01T00:00:00.000Z"),
    mode: "code",
    status: "completed",
    userNamed: false,
    ...overrides
  };
}

function context(rootDir: string, definition: Record<string, unknown> = {}): AgentManagerApiContext {
  return { rootDir, manifest: MANIFEST, runtimes: [{ definition }] };
}

function workspaceDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), "rabi-roo-scan-"));
}

function discoverFrom(facts: RooCodeDiscoveryFacts) {
  return async () => buildRooCodeEnvironment(facts);
}

function readOk(records: RooCodeSessionRecord[], workspace: string) {
  return async () => ({ ok: true as const, list: { workspace, records } });
}

test("无 CLI 时：不渲染会话、能力为不可投递、警告说明平台与替代入口", async () => {
  const root = workspaceDir();
  const deps: RooCodeScanDeps = { discover: discoverFrom(baseFacts()) };
  const response = await scanRooCodeAgentAdapter(context(root), {}, deps);
  const scan = response.agents.rooCode;
  assert.equal(scan.type, "rooCode");
  assert.equal(scan.label, "Roo Code");
  assert.equal(scan.maturity, "experimental");
  assert.equal(scan.installed, false);
  assert.deepEqual(scan.sessions, []);
  assert.equal(scan.rooCode.capabilities.canDeliver, false);
  assert.equal(scan.rooCode.capabilities.runtimeMaturity, "stub");
  assert.equal(scan.rooCode.capabilities.canListSessions, false);
  assert.equal(scan.rooCode.capabilities.canListAllSessions, false);
  assert.equal(scan.rooCode.sessionsRead.attempted, false);
  assert.equal(scan.rooCode.blocker?.kind, "platform-unsupported");
  assert.ok(scan.warnings?.some(item => item.includes("发布只带 darwin-arm64 / linux-arm64 / linux-x64")));
  assert.ok(scan.installCandidates?.some(item => item.url?.includes("/releases")));
  assert.ok(scan.installCandidates?.some(item => item.label.includes("安装命令")));
  assert.equal(scan.transport?.mode, "roo-code-cli-print");
  assert.equal(scan.host?.name, "Roo Code CLI");
});

test("CLI 可用且工作区可列出会话时：会话按工作区归属进入扫描结果", async () => {
  const workspace = workspaceDir();
  const deps: RooCodeScanDeps = {
    discover: discoverFrom(baseFacts({
      platform: "linux",
      arch: "x64",
      pathBin: "/usr/local/bin/roo",
      cliIdentityConfirmed: true,
      cliVersion: "0.1.17",
      env: { OPENROUTER_API_KEY: "k" }
    })),
    readSessions: readOk([record(UUID_A, { workspace })], workspace)
  };
  const response = await scanRooCodeAgentAdapter(context(workspace, { rooCwd: workspace }), {}, deps);
  const scan = response.agents.rooCode;
  assert.equal(scan.installed, true);
  assert.equal(scan.rooCode.capabilities.canDeliver, true);
  assert.equal(scan.rooCode.capabilities.runtimeMaturity, "experimental");
  assert.equal(scan.auth?.loggedIn, true);
  assert.equal(scan.rooCode.sessionsRead.ok, true);
  assert.equal(scan.rooCode.sessionsRead.returned, 1);
  assert.deepEqual(scan.rooCode.sessionsRead.workspaces, [workspace]);
  assert.equal(scan.sessions?.length, 1);
  assert.equal(scan.sessions?.[0].id, UUID_A);
  assert.equal(scan.sessions?.[0].projectPath, workspace);
  assert.equal(scan.sessions?.[0].userNamed, false);
  assert.ok(scan.projects?.some(project => project.path === workspace));
});

test("会话读取失败时不冒充空列表：sessions 为空且有可行动警告", async () => {
  const workspace = workspaceDir();
  const deps: RooCodeScanDeps = {
    discover: discoverFrom(baseFacts({
      platform: "linux",
      arch: "x64",
      pathBin: "/usr/local/bin/roo",
      cliIdentityConfirmed: true
    })),
    readSessions: async () => ({ ok: false as const, error: "roo list sessions 退出码 1：Extension bundle not found" })
  };
  const response = await scanRooCodeAgentAdapter(context(workspace, { rooCwd: workspace }), {}, deps);
  const scan = response.agents.rooCode;
  assert.deepEqual(scan.sessions, []);
  assert.equal(scan.rooCode.sessionsRead.attempted, true);
  assert.equal(scan.rooCode.sessionsRead.ok, false);
  assert.match(scan.rooCode.sessionsRead.error, /Extension bundle not found/);
  assert.ok(scan.warnings?.some(item => item.includes("读取 Roo Code 会话列表失败")));
  // 列表读不到不影响「已安装」与投递能力声明。
  assert.equal(scan.installed, true);
  assert.equal(scan.rooCode.capabilities.canDeliver, true);
});

test("没有工作目录时说明会话列表需要工作区，而不是给出全局列表", async () => {
  const emptyRoot = fs.mkdtempSync(path.join(os.tmpdir(), "rabi-roo-empty-"));
  const deps: RooCodeScanDeps = {
    discover: discoverFrom(baseFacts({
      platform: "linux",
      arch: "x64",
      pathBin: "/usr/local/bin/roo",
      cliIdentityConfirmed: true
    })),
    readSessions: async () => {
      throw new Error("scan 不应在没有工作区时读取会话");
    }
  };
  // 用 projects 直接注入以避开 collectAgentCwdOptions 的兄弟目录启发式。
  const ctx: AgentManagerApiContext = { rootDir: emptyRoot, manifest: MANIFEST, runtimes: [], projects: [] };
  const response = await scanRooCodeAgentAdapter(ctx, {}, deps);
  const scan = response.agents.rooCode;
  assert.deepEqual(scan.sessions, []);
  assert.equal(scan.rooCode.sessionsRead.attempted, false);
  assert.ok(scan.warnings?.some(item => item.includes("会话列表按工作区读取")));
});

test("扩展只作查看入口：不会因为装了扩展就把 installed 或投递能力算成立", async () => {
  const root = workspaceDir();
  const deps: RooCodeScanDeps = {
    discover: discoverFrom(baseFacts({
      extensionDirs: ["C:\\Users\\tester\\.vscode\\extensions\\RooVeterinaryInc.roo-cline-3.53.0"],
      editors: ["C:\\Users\\tester\\AppData\\Roaming\\Code\\User\\globalStorage\\rooveterinaryinc.roo-cline"],
      taskDirs: ["C:\\Users\\tester\\AppData\\Roaming\\Code\\User\\globalStorage\\rooveterinaryinc.roo-cline\\tasks"],
      taskCount: 2
    }))
  };
  const response = await scanRooCodeAgentAdapter(context(root), {}, deps);
  const scan = response.agents.rooCode;
  assert.equal(scan.installed, false);
  assert.equal(scan.rooCode.capabilities.canOpenIde, true);
  assert.equal(scan.rooCode.capabilities.canDeliver, false);
  assert.equal(scan.rooCode.extension.taskCount, 2);
  assert.ok(scan.rooCode.install.extensionId === "RooVeterinaryInc.roo-cline");
  assert.ok(scan.warnings?.some(item => item.includes("扩展只作为查看入口")));
});

test("失败分类覆盖每一类可行动结果", () => {
  const kinds = rooCodeFailureTaxonomy().map(item => item.kind);
  for (const kind of ["not-installed", "platform-unsupported", "no-api-key", "extension-bundle-missing", "workspace-missing", "session-not-found", "timeout"]) {
    assert.ok(kinds.includes(kind), `缺少失败分类 ${kind}`);
  }
});
