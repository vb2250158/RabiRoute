import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import type { AgentManagerApiContext } from "@rabiroute/host-api/agentAdapters/managerTypes";
import { scanClineAgentAdapter, type ClineScanDeps } from "./clineManagerApi.js";
import { buildClineEnvironment, type ClineEnvironment } from "../clineDiscovery.js";
import type { ClineHistoryRecord } from "../clineSessions.js";

const manifest = {
  type: "cline",
  label: "Cline",
  maturity: "experimental" as const,
  transport: { protocol: "process", mode: "cline-cli-headless" },
  capabilities: {}
};

/**
 * A dedicated parent directory keeps the shared cwd collector's sibling scan cheap:
 * `collectAgentCwdOptions` lists `dirname(rootDir)`, so pointing it at os.tmpdir()
 * would enumerate the whole machine temp folder on every scan.
 */
function workspace(t: { after(fn: () => void): void }): string {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "rabi-cline-scan-"));
  const root = path.join(base, "route");
  fs.mkdirSync(root);
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  return root;
}

function context(rootDir: string, definition: Record<string, unknown> = {}): AgentManagerApiContext {
  return {
    rootDir,
    manifest,
    runtimes: [{ definition: { id: "route-1", ...definition } }]
  } as unknown as AgentManagerApiContext;
}

function environment(overrides: Parameters<typeof buildClineEnvironment>[0]): ClineEnvironment {
  return buildClineEnvironment({
    platform: "win32",
    homedir: "C:\\Users\\tester",
    env: { APPDATA: "C:\\Users\\tester\\AppData\\Roaming", LOCALAPPDATA: "C:\\Users\\tester\\AppData\\Local" },
    ...overrides
  });
}

function record(sessionId: string, overrides: Partial<ClineHistoryRecord> = {}): ClineHistoryRecord {
  return {
    sessionId,
    name: sessionId,
    workspace: "C:\\work\\repo-a",
    updatedAt: "2026-12-01T00:00:00.000Z",
    updatedAtMs: Date.parse("2026-12-01T00:00:00.000Z"),
    status: "completed",
    provider: "anthropic",
    model: "claude-sonnet-4-6",
    isSubagent: false,
    userNamed: false,
    ...overrides
  };
}

function deps(input: Readonly<{
  overrides?: Parameters<typeof buildClineEnvironment>[0];
  records?: ClineHistoryRecord[];
  historyError?: string;
}>): ClineScanDeps {
  return {
    discover: async () => environment(input.overrides ?? {}),
    readHistory: async () => {
      if (input.historyError) return { ok: false as const, error: input.historyError };
      return { ok: true as const, records: input.records ?? [] };
    }
  };
}

const extensionDir = "C:\\Users\\tester\\.vscode\\extensions\\saoudrizwan.claude-dev-3.50.0";
const npmBin = "C:\\Users\\tester\\AppData\\Roaming\\npm\\cline.cmd";

test("路径1 未安装：installed=false、无会话、能力全部降级", async t => {
  const scan = await scanClineAgentAdapter(context(workspace(t)), {}, deps({}));
  const agent = scan.agents.cline;
  assert.equal(agent.type, "cline");
  assert.equal(agent.installed, false);
  assert.deepEqual(agent.sessions, []);
  assert.equal(agent.cline.capabilities.canDeliver, false);
  assert.equal(agent.cline.capabilities.canListSessions, false);
  assert.equal(agent.cline.capabilities.canResumeSession, false);
  assert.equal(agent.cline.capabilities.canOpenIde, false);
  assert.equal(agent.cline.capabilities.runtimeMaturity, "stub");
  assert.equal(agent.cline.extension.detected, false);
  // History is not even read without a CLI: there is nothing to read from.
  assert.equal(agent.cline.history.attempted, false);
  assert.equal(agent.cline.history.ok, false);
  assert.ok(agent.warnings?.some(warning => warning.includes("未检测到 Cline CLI")));
});

test("路径2 仅扩展：可打开 IDE，但 installed=false 且绝不渲染会话", async t => {
  const scan = await scanClineAgentAdapter(
    context(workspace(t)),
    {},
    deps({ overrides: { extensionDirs: [extensionDir] } })
  );
  const agent = scan.agents.cline;
  assert.equal(agent.installed, false);
  assert.deepEqual(agent.sessions, []);
  assert.equal(agent.cline.extension.detected, true);
  assert.equal(agent.cline.capabilities.canOpenIde, true);
  assert.equal(agent.cline.capabilities.canDeliver, false);
  assert.equal(agent.cline.capabilities.canListSessions, false);
  assert.equal(agent.cline.capabilities.canResumeSession, false);
  assert.equal(agent.cline.capabilities.runtimeMaturity, "stub");
  assert.ok(agent.warnings?.some(warning => warning.includes("只能打开 IDE 人工接力")));
  assert.ok(agent.installCandidates?.some(candidate => candidate.path === extensionDir));
});

test("路径3 扩展+CLI：installed=true，会话来自真实 history，能力与可做的事一致", async t => {
  const scan = await scanClineAgentAdapter(
    context(workspace(t)),
    {},
    deps({
      overrides: {
        npmGlobalBin: npmBin,
        cliVersion: "3.0.76",
        extensionDirs: [extensionDir],
        providersText: JSON.stringify({ anthropic: { apiKey: "sk-xyz" } })
      },
      records: [
        record("sess-1", { name: "登录修复", userNamed: true }),
        record("sub", { isSubagent: true }),
        record("sess-2", { name: "别的项目", workspace: "C:\\work\\repo-b" })
      ]
    })
  );
  const agent = scan.agents.cline;
  assert.equal(agent.installed, true);
  assert.equal(agent.cline.capabilities.canDeliver, true);
  assert.equal(agent.cline.capabilities.canListSessions, true);
  assert.equal(agent.cline.capabilities.canCreateSession, true);
  assert.equal(agent.cline.capabilities.canResumeSession, true);
  assert.equal(agent.cline.capabilities.runtimeMaturity, "experimental");
  assert.equal(agent.cline.history.ok, true);
  assert.equal(agent.cline.history.returned, 2);
  // subagent rows are never offered as a delivery target.
  assert.deepEqual(agent.sessions?.map(session => session.id), ["sess-1", "sess-2"]);
  assert.equal(agent.sessions?.[0].name, "登录修复");
  assert.equal(agent.sessions?.[0].userNamed, true);
  // Projects come from real session workspaces.
  assert.ok(agent.projects?.some(project => project.path === "C:\\work\\repo-a"));
  assert.ok(agent.installCandidates?.some(candidate => candidate.path === npmBin));
  assert.ok(agent.installCandidates?.some(candidate => typeof candidate.url === "string" && candidate.url.includes("marketplace.visualstudio.com")));
  assert.equal(agent.cline.hub.isDeliveryPath, false);
});

test("路径4 stub 降级：manifest 仍是 experimental，运行时能力逐项降为 stub", async t => {
  const degraded = await scanClineAgentAdapter(
    context(workspace(t)),
    {},
    deps({ overrides: { extensionDirs: [extensionDir] } })
  );
  assert.equal(degraded.agents.cline.maturity, "experimental");
  assert.equal(degraded.agents.cline.cline.capabilities.runtimeMaturity, "stub");
  assert.equal(degraded.agents.cline.cline.capabilities.canDeliver, false);
  assert.deepEqual(degraded.agents.cline.sessions, []);
  assert.ok(degraded.agents.cline.warnings?.some(warning => warning.includes("本适配器尚未在本机完成真实端到端烟测")));
});

test("history 读取失败：会话不伪造，history.ok=false 并给出可行动告警", async t => {
  const scan = await scanClineAgentAdapter(
    context(workspace(t)),
    {},
    deps({ overrides: { npmGlobalBin: npmBin }, historyError: "cline history 退出码 1：boom" })
  );
  const agent = scan.agents.cline;
  assert.equal(agent.installed, true);
  assert.deepEqual(agent.sessions, []);
  assert.equal(agent.cline.history.attempted, true);
  assert.equal(agent.cline.history.ok, false);
  assert.equal(agent.cline.history.error, "cline history 退出码 1：boom");
  assert.ok(agent.warnings?.some(warning => warning.includes("读取 Cline 会话列表失败")));
  // Delivery is still declared possible: only the listing failed.
  assert.equal(agent.cline.capabilities.canDeliver, true);
});

test("CLI 可用但历史为空：明确提示先手动跑一次，而不是沉默空列表", async t => {
  const scan = await scanClineAgentAdapter(context(workspace(t)), {}, deps({ overrides: { npmGlobalBin: npmBin }, records: [] }));
  assert.deepEqual(scan.agents.cline.sessions, []);
  assert.ok(scan.agents.cline.warnings?.some(warning => warning.includes("还没有任何会话")));
});

test("扫描只读：只调用一次 discover，不创建、不登录、不执行提示词", async t => {
  const rootDir = workspace(t);
  let discoverCalls = 0;
  let historyCalls = 0;
  const scan = await scanClineAgentAdapter(context(rootDir), {}, {
    discover: async () => {
      discoverCalls += 1;
      return environment({ npmGlobalBin: npmBin });
    },
    readHistory: async () => {
      historyCalls += 1;
      return { ok: true as const, records: [] };
    }
  });
  assert.equal(discoverCalls, 1);
  assert.equal(historyCalls, 1);
  assert.equal(scan.agents.cline.installed, true);
});

test("Route 指定的 CLI 路径不存在时给出可行动告警", async t => {
  const scan = await scanClineAgentAdapter(
    context(workspace(t), { clineBin: "D:\\missing\\cline.exe" }),
    {},
    deps({})
  );
  assert.ok(scan.agents.cline.warnings?.some(warning => warning.includes("当前 Route 指定的 Cline CLI 路径不存在")));
  assert.ok(scan.agents.cline.installCandidates?.some(candidate => candidate.path === "D:\\missing\\cline.exe"));
});

test("扫描 detail 暴露数据目录与安装入口，便于用户自查", async t => {
  const scan = await scanClineAgentAdapter(context(workspace(t)), {}, deps({ overrides: { npmGlobalBin: npmBin } }));
  const detail = scan.agents.cline.cline;
  assert.equal(detail.paths.dataDir, "C:\\Users\\tester\\.cline\\data");
  assert.equal(detail.paths.sessionsDbPath, path.join("C:\\Users\\tester\\.cline\\data", "db", "sessions.db"));
  assert.equal(detail.install.command, "npm install -g cline");
  assert.equal(detail.install.extensionId, "saoudrizwan.claude-dev");
  assert.equal(detail.hub.dashboardUrl, "http://127.0.0.1:8787");
});
