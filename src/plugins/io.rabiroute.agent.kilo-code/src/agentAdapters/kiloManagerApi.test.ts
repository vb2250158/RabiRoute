import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import type { AgentManagerApiContext } from "@rabiroute/host-api/agentAdapters/managerTypes";
import { scanKiloAgentAdapter, type KiloScanDeps } from "./kiloManagerApi.js";
import { buildKiloEnvironment, type KiloDiscoveryFacts } from "../kiloDiscovery.js";
import { parseKiloSessionListJson, type KiloSessionRecord } from "../kiloSessions.js";
import type { KiloSessionListResult } from "../kiloCli.js";

const manifest = {
  type: "kiloCode",
  label: "Kilo Code",
  maturity: "experimental" as const,
  transport: { protocol: "process", mode: "kilo-cli-one-shot" },
  host: { name: "Kilo Code CLI", required: true },
  capabilities: {}
};

/**
 * A dedicated parent directory keeps the shared cwd collector's sibling scan cheap:
 * `collectAgentCwdOptions` lists `dirname(rootDir)`.
 */
function workspace(t: { after(fn: () => void): void }): string {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "rabi-kilo-scan-"));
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

const windowsFacts = {
  platform: "win32" as const,
  homedir: "C:\\Users\\tester",
  env: { APPDATA: "C:\\Users\\tester\\AppData\\Roaming", LOCALAPPDATA: "C:\\Users\\tester\\AppData\\Local" }
};

function environment(overrides: KiloDiscoveryFacts) {
  return buildKiloEnvironment({ ...windowsFacts, ...overrides });
}

function records(entries: Array<Record<string, unknown>>): KiloSessionRecord[] {
  const parsed = parseKiloSessionListJson(JSON.stringify(entries.map(entry => ({
    updated: 1_700_000_000_000,
    created: 1_699_999_000_000,
    projectId: "prj_1",
    directory: "C:\\work\\repo-a",
    status: { type: "idle" },
    ...entry
  }))));
  assert.ok(parsed);
  return parsed;
}

function deps(input: Readonly<{ overrides?: KiloDiscoveryFacts; rows?: readonly KiloSessionRecord[]; listError?: string }>): KiloScanDeps {
  return {
    discover: async () => environment(input.overrides ?? {}),
    readSessions: async (): Promise<KiloSessionListResult> => {
      if (input.listError) return { ok: false, error: input.listError };
      return { ok: true, records: input.rows ?? [] };
    }
  };
}

const extensionDir = "C:\\Users\\tester\\.vscode\\extensions\\kilocode.kilo-code-7.8.44";
const npmBin = "C:\\Users\\tester\\AppData\\Roaming\\npm\\kilo.cmd";

test("路径1 未安装：installed=false、无会话、能力全部降级为 stub", async t => {
  const scan = await scanKiloAgentAdapter(context(workspace(t)), {}, deps({}));
  const agent = scan.agents.kiloCode;
  assert.equal(agent.type, "kiloCode");
  assert.equal(agent.installed, false);
  assert.deepEqual(agent.sessions, []);
  assert.equal(agent.kilo.capabilities.canDeliver, false);
  assert.equal(agent.kilo.capabilities.canListSessions, false);
  assert.equal(agent.kilo.capabilities.canResumeSession, false);
  assert.equal(agent.kilo.capabilities.canOpenIde, false);
  assert.equal(agent.kilo.capabilities.runtimeMaturity, "stub");
  assert.equal(agent.kilo.extension.detected, false);
  // Sessions are not even read without a CLI: there is nothing to read from.
  assert.equal(agent.kilo.sessions.attempted, false);
  assert.equal(agent.kilo.sessions.ok, false);
  assert.ok(agent.warnings?.some(warning => warning.includes("未检测到 Kilo Code CLI")));
});

test("路径2 仅扩展：可打开 IDE，但 installed=false 且绝不渲染会话", async t => {
  const scan = await scanKiloAgentAdapter(context(workspace(t)), {}, deps({ overrides: { extensionDirs: [extensionDir] } }));
  const agent = scan.agents.kiloCode;
  assert.equal(agent.installed, false);
  assert.deepEqual(agent.sessions, []);
  assert.equal(agent.kilo.extension.detected, true);
  assert.equal(agent.kilo.capabilities.canOpenIde, true);
  assert.equal(agent.kilo.capabilities.canDeliver, false);
  assert.equal(agent.kilo.capabilities.runtimeMaturity, "stub");
  assert.ok(agent.warnings?.some(warning => warning.includes("只检测到 Kilo Code 编辑器扩展")));
  assert.ok(agent.installCandidates?.some(candidate => candidate.path === extensionDir));
  // The extension shares storage but is never the delivery entry.
  assert.equal(agent.kilo.capabilities.extensionSharesStoreWithCli, true);
});

test("路径3 CLI 可用：会话来自真实 session list，能力与可做的事一致", async t => {
  const scan = await scanKiloAgentAdapter(
    context(workspace(t)),
    {},
    deps({
      overrides: {
        npmGlobalBin: npmBin,
        cliVersion: "7.8.40",
        extensionDirs: [extensionDir],
        authText: JSON.stringify({ anthropic: { type: "api", key: "sk-secret" } })
      },
      rows: records([
        { id: "ses-1", title: "登录修复" },
        { id: "ses-2", title: "别的项目", directory: "C:\\work\\repo-b" }
      ])
    })
  );
  const agent = scan.agents.kiloCode;
  assert.equal(agent.installed, true);
  assert.equal(agent.maturity, "experimental");
  assert.equal(agent.kilo.capabilities.canDeliver, true);
  assert.equal(agent.kilo.capabilities.canListSessions, true);
  assert.equal(agent.kilo.capabilities.canCreateSession, true);
  assert.equal(agent.kilo.capabilities.canResumeSession, true);
  assert.equal(agent.kilo.capabilities.runtimeMaturity, "experimental");
  assert.equal(agent.kilo.sessions.ok, true);
  assert.equal(agent.kilo.sessions.scope, "all-projects");
  assert.deepEqual(agent.sessions?.map(session => session.id), ["ses-1", "ses-2"]);
  assert.equal(agent.sessions?.[0].name, "登录修复");
  assert.ok(agent.projects?.some(project => project.path === "C:\\work\\repo-a"));
  assert.ok(agent.installCandidates?.some(candidate => candidate.path === npmBin));
  assert.ok(agent.installCandidates?.some(candidate => typeof candidate.url === "string" && candidate.url.includes("npmjs.com")));
  assert.equal(agent.kilo.interfaces.localServer.isDeliveryPath, false);
  assert.equal(agent.kilo.interfaces.acp.isDeliveryPath, false);
  assert.equal(agent.kilo.interfaces.mcp.direction, "outbound-tools");
  assert.ok(!JSON.stringify(agent).includes("sk-secret"), "凭据值不得进入扫描结果");
  assert.equal(agent.auth?.loggedIn, true);
});

test("路径4 降级：manifest 仍为 experimental，运行时能力逐项降为 stub", async t => {
  const degraded = await scanKiloAgentAdapter(context(workspace(t)), {}, deps({ overrides: { extensionDirs: [extensionDir] } }));
  assert.equal(degraded.agents.kiloCode.maturity, "experimental");
  assert.equal(degraded.agents.kiloCode.kilo.capabilities.runtimeMaturity, "stub");
  assert.equal(degraded.agents.kiloCode.kilo.capabilities.canDeliver, false);
  assert.deepEqual(degraded.agents.kiloCode.sessions, []);
  assert.ok(degraded.agents.kiloCode.warnings?.some(warning => warning.includes("尚未在本机完成真实端到端烟测")));
});

test("会话读取失败：不伪造会话，ok=false 并给出可行动告警", async t => {
  const scan = await scanKiloAgentAdapter(
    context(workspace(t)),
    {},
    deps({ overrides: { npmGlobalBin: npmBin }, listError: "kilo session list 退出码 1：boom" })
  );
  const agent = scan.agents.kiloCode;
  assert.equal(agent.installed, true);
  assert.deepEqual(agent.sessions, []);
  assert.equal(agent.kilo.sessions.attempted, true);
  assert.equal(agent.kilo.sessions.ok, false);
  assert.equal(agent.kilo.sessions.error, "kilo session list 退出码 1：boom");
  assert.ok(agent.warnings?.some(warning => warning.includes("读取 Kilo Code 会话列表失败")));
  // Delivery is still declared possible: only the listing failed.
  assert.equal(agent.kilo.capabilities.canDeliver, true);
});

test("CLI 可用但会话为空：明确提示先手动跑一次，而不是沉默空列表", async t => {
  const scan = await scanKiloAgentAdapter(context(workspace(t)), {}, deps({ overrides: { npmGlobalBin: npmBin }, rows: [] }));
  assert.deepEqual(scan.agents.kiloCode.sessions, []);
  assert.ok(scan.agents.kiloCode.warnings?.some(warning => warning.includes("还没有任何会话")));
  assert.equal(scan.agents.kiloCode.kilo.sessions.ok, true);
});

test("扫描只读：只调用一次 discover 与一次会话读取，不创建、不登录、不执行提示词", async t => {
  let discoverCalls = 0;
  let listCalls = 0;
  const scan = await scanKiloAgentAdapter(context(workspace(t)), {}, {
    discover: async () => {
      discoverCalls += 1;
      return environment({ npmGlobalBin: npmBin });
    },
    readSessions: async () => {
      listCalls += 1;
      return { ok: true as const, records: [] };
    }
  });
  assert.equal(discoverCalls, 1);
  assert.equal(listCalls, 1);
  assert.equal(scan.agents.kiloCode.installed, true);
});

test("Route 指定的 CLI 路径不存在时给出可行动告警", async t => {
  const scan = await scanKiloAgentAdapter(context(workspace(t), { kiloBin: "D:\\missing\\kilo.exe" }), {}, deps({}));
  assert.ok(scan.agents.kiloCode.warnings?.some(warning => warning.includes("当前 Route 指定的 Kilo Code CLI 路径不存在")));
  assert.ok(scan.agents.kiloCode.installCandidates?.some(candidate => candidate.path === "D:\\missing\\kilo.exe"));
});

test("扫描 detail 暴露真实数据目录、库文件与安装入口，便于用户自查", async t => {
  const scan = await scanKiloAgentAdapter(context(workspace(t)), {}, deps({ overrides: { npmGlobalBin: npmBin } }));
  const detail = scan.agents.kiloCode.kilo;
  const dataDir = "C:\\Users\\tester\\.local\\share\\kilo";
  assert.equal(detail.paths.dataDir, dataDir);
  assert.equal(detail.paths.dbPath, path.join(dataDir, "kilo.db"));
  assert.equal(detail.paths.authPath, path.join(dataDir, "auth.json"));
  assert.equal(detail.install.command, "npm install -g @kilocode/cli");
  assert.equal(detail.install.npmPackage, "@kilocode/cli");
  assert.equal(detail.install.extensionId, "kilocode.kilo-code");
  assert.equal(detail.sessions.limit, 200);
});

test("sessionPage 如实报告分页上限与是否还有更多", async t => {
  const rows = records(Array.from({ length: 3 }, (_, index) => ({ id: `ses-${index}`, title: `t${index}` })));
  const scan = await scanKiloAgentAdapter(context(workspace(t)), {}, deps({ overrides: { npmGlobalBin: npmBin }, rows }));
  assert.deepEqual(scan.agents.kiloCode.sessionPage, { offset: 0, limit: 200, returned: 3, hasMore: false });
});
