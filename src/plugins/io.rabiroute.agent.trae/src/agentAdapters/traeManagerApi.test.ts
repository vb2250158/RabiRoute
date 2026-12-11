import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import type { AgentManagerApiContext } from "@rabiroute/host-api/agentAdapters/managerTypes";
import { scanTraeAgentAdapter, type TraeScanDeps } from "./traeManagerApi.js";
import { buildTraeEnvironment, TRAE_INSTALL_DOC_URL, type TraeEnvironment } from "../traeDiscovery.js";

const manifest = {
  type: "trae",
  label: "Trae（字节跳动）",
  maturity: "experimental" as const,
  transport: { protocol: "process", mode: "traecode-cli-exec" },
  capabilities: {}
};

/**
 * A dedicated parent directory keeps the shared cwd collector's sibling scan cheap:
 * `collectAgentCwdOptions` lists `dirname(rootDir)`, so pointing it at os.tmpdir() would
 * enumerate the whole machine temp folder on every scan.
 */
function workspace(t: { after(fn: () => void): void }): string {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "rabi-trae-scan-"));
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

function environment(overrides: Parameters<typeof buildTraeEnvironment>[0]): TraeEnvironment {
  return buildTraeEnvironment({
    platform: "win32",
    homedir: "C:\\Users\\tester",
    env: { LOCALAPPDATA: "C:\\Users\\tester\\AppData\\Local" },
    cwd: "C:\\state",
    stateRoot: "C:\\state",
    ...overrides
  });
}

function discovering(overrides: Parameters<typeof buildTraeEnvironment>[0]): TraeScanDeps {
  return {
    discover: async (input?: { routeCwdOptions?: readonly string[]; stateRoot?: string }) => environment({
      ...overrides,
      routeCwdOptions: input?.routeCwdOptions ?? [],
      stateRoot: input?.stateRoot ?? overrides.stateRoot
    })
  };
}

test("扫描结构：无会话、能力字段与真实可做的一致", async t => {
  const project = workspace(t);
  const scan = await scanTraeAgentAdapter(
    context(project, { traeCwd: project }),
    {},
    discovering({ nativeExeExists: true, stateVersion: "2.1.3" })
  );
  const agent = scan.agents.trae;
  assert.equal(agent.type, "trae");
  assert.equal(agent.maturity, "experimental");
  assert.deepEqual(agent.sessions, []);
  assert.equal(agent.installed, true);
  assert.equal(agent.auth?.required, true);
  assert.equal(agent.auth?.loggedIn, false);
  assert.equal(agent.trae.capabilities.canDeliver, true);
  assert.equal(agent.trae.capabilities.canListSessions, false);
  assert.equal(agent.trae.capabilities.canCreateSession, false);
  assert.equal(agent.trae.capabilities.canResumeSession, false);
  assert.equal(agent.trae.capabilities.runtimeMaturity, "experimental");
  assert.ok(agent.installCandidates?.some(candidate => candidate.url === TRAE_INSTALL_DOC_URL));
  assert.ok(agent.warnings?.some(warning => warning.includes("traecli acp serve")));
  assert.ok(agent.warnings?.some(warning => warning.includes("本适配器尚未在本机完成真实端到端烟测")));
  // The Route workspace is the only project surface, even though no session exists.
  assert.ok(scan.cwdOptions.includes(project));
  assert.ok(agent.projects?.some(entry => entry.path === project));
  assert.equal(agent.trae.paths.stateDir, path.join("C:\\Users\\tester\\AppData\\Local", "TraeCLI"));
});

test("扫描结构：只有 IDE 时 installed=false，能力仍是 stub 且没有假下拉来源", async t => {
  const scan = await scanTraeAgentAdapter(
    context(workspace(t)),
    {},
    discovering({ ideExecutables: ["C:\\Program Files\\Trae\\TRAE.exe"] })
  );
  const agent = scan.agents.trae;
  assert.equal(agent.installed, false);
  assert.deepEqual(agent.sessions, []);
  assert.equal(agent.trae.ide.detected, true);
  assert.equal(agent.trae.capabilities.canOpenIde, true);
  assert.equal(agent.trae.capabilities.canDeliver, false);
  assert.equal(agent.trae.capabilities.runtimeMaturity, "stub");
  assert.ok(agent.warnings?.some(warning => warning.includes("只能打开 IDE 人工接力")));
});

test("扫描不创建、不登录、不执行：只调用只读发现并提供安装入口", async t => {
  const rootDir = workspace(t);
  let calls = 0;
  const scan = await scanTraeAgentAdapter(context(rootDir), {}, {
    discover: async (input: { stateRoot?: string } | undefined) => {
      calls += 1;
      assert.equal(input?.stateRoot, rootDir);
      return environment({});
    }
  });
  assert.equal(calls, 1);
  assert.equal(scan.agents.trae.sessions?.length ?? 0, 0);
  assert.equal(scan.agents.trae.trae.install.command, "irm https://trae.cn/trae-cli/install_v2.ps1 | iex");
});

test("Route 指定的 CLI 路径不存在时给出可行动告警", async t => {
  const scan = await scanTraeAgentAdapter(
    context(workspace(t), { traeBin: "D:\\missing\\traecli.exe" }),
    {},
    discovering({})
  );
  assert.ok(scan.agents.trae.warnings?.some(warning => warning.includes("当前 Route 指定的 TraeCode CLI 路径不存在")));
  assert.ok(scan.agents.trae.installCandidates?.some(candidate => candidate.path === "D:\\missing\\traecli.exe"));
});
