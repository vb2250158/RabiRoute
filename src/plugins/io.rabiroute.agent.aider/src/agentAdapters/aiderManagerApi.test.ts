import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import type { AgentManagerApiContext } from "@rabiroute/host-api/agentAdapters/managerTypes";
import { scanAiderAgentAdapter, type AiderScanDeps } from "./aiderManagerApi.js";
import {
  AIDER_INSTALL_DOC_URL,
  AIDER_KEYS_DOC_URL,
  buildAiderEnvironment,
  type AiderDiscoveryFacts
} from "../aiderDiscovery.js";

const manifest = {
  type: "aider",
  label: "Aider",
  maturity: "experimental" as const,
  transport: { protocol: "process", mode: "aider-cli-message-file" },
  capabilities: {}
};

/**
 * A dedicated parent directory keeps the shared cwd collector's sibling scan cheap:
 * `collectAgentCwdOptions` lists `dirname(rootDir)`.
 */
function workspace(t: { after(fn: () => void): void }): string {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "rabi-aider-scan-"));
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

type DiscoverInput = {
  stateRoot?: string;
  routeCwdOptions?: readonly string[];
  routeBin?: string;
  routeModel?: string;
  routeGitMode?: string;
  routeExtraArgs?: string;
};

function discovering(overrides: Partial<AiderDiscoveryFacts> = {}): AiderScanDeps {
  return {
    discover: async (input?: DiscoverInput) => buildAiderEnvironment({
      platform: "win32",
      homedir: "C:\\Users\\tester",
      env: {},
      stateRoot: input?.stateRoot ?? "C:\\state",
      routeCwdOptions: input?.routeCwdOptions ?? [],
      routeBin: input?.routeBin ?? "",
      routeModel: input?.routeModel ?? "",
      routeGitMode: input?.routeGitMode ?? "",
      routeExtraArgs: input?.routeExtraArgs ?? "",
      ...overrides
    })
  };
}

test("扫描结构：sessions 恒为空，能力字段与真实可做的一致", async t => {
  const project = workspace(t);
  const scan = await scanAiderAgentAdapter(
    context(project, { aiderCwd: project, aiderModel: "deepseek/deepseek-chat" }),
    {},
    discovering({ pathBin: "C:\\tools\\aider.exe", cliVersion: "0.86.2", env: { DEEPSEEK_API_KEY: "sk-x" } })
  );
  const agent = scan.agents.aider;
  assert.equal(agent.type, "aider");
  assert.equal(agent.maturity, "experimental");
  // Aider has no session surface: this must never contain an entry.
  assert.deepEqual(agent.sessions, []);
  assert.equal(agent.installed, true);
  assert.equal(agent.auth?.required, true);
  assert.equal(agent.auth?.loggedIn, true);
  assert.equal(agent.auth?.loginUrl, AIDER_KEYS_DOC_URL);
  assert.equal(agent.aider.capabilities.hasSession, false);
  assert.equal(agent.aider.capabilities.canListSessions, false);
  assert.equal(agent.aider.capabilities.canCreateSession, false);
  assert.equal(agent.aider.capabilities.canResumeSession, false);
  assert.equal(agent.aider.capabilities.canListProjects, true);
  assert.equal(agent.aider.capabilities.runtimeMaturity, "experimental");
  assert.equal(agent.aider.model, "deepseek/deepseek-chat");
  assert.equal(agent.aider.gitMode, "auto");
  assert.ok(agent.installCandidates?.some(candidate => candidate.url === AIDER_INSTALL_DOC_URL));
  assert.ok(agent.warnings?.some(warning => warning.includes("Aider 没有会话概念")));
  assert.ok(agent.warnings?.some(warning => warning.includes("本适配器尚未在本机完成真实端到端烟测")));
  assert.ok(scan.cwdOptions.includes(project));
  assert.ok(agent.projects?.some(entry => entry.path === project));
});

test("未安装：installed=false，能力降级为 stub，安装入口可用", async t => {
  const scan = await scanAiderAgentAdapter(context(workspace(t)), {}, discovering());
  const agent = scan.agents.aider;
  assert.equal(agent.installed, false);
  assert.deepEqual(agent.sessions, []);
  assert.equal(agent.auth?.loggedIn, false);
  assert.equal(agent.aider.capabilities.canDeliver, false);
  assert.equal(agent.aider.capabilities.ready, false);
  assert.equal(agent.aider.capabilities.runtimeMaturity, "stub");
  assert.ok(agent.warnings?.some(warning => warning.includes("未发现 aider 可执行入口")));
  assert.equal(agent.aider.install.commands.recommendedStep2, "aider-install");
});

test("扫描只读：只调用一次发现，且传入本 Route 的 stateRoot", async t => {
  const rootDir = workspace(t);
  let calls = 0;
  const scan = await scanAiderAgentAdapter(context(rootDir), {}, {
    discover: async (input?: DiscoverInput) => {
      calls += 1;
      assert.equal(input?.stateRoot, rootDir);
      return buildAiderEnvironment({ platform: "win32", homedir: "C:\\Users\\tester", env: {}, stateRoot: rootDir });
    }
  });
  assert.equal(calls, 1);
  assert.equal(scan.agents.aider.sessions?.length ?? 0, 0);
  assert.equal(scan.agents.aider.aider.install.docsUrl, AIDER_INSTALL_DOC_URL);
});

test("Route 指定的 aider 路径不存在时给出可行动告警", async t => {
  const scan = await scanAiderAgentAdapter(
    context(workspace(t), { aiderBin: "D:\\missing\\aider.exe" }),
    {},
    discovering()
  );
  assert.ok(scan.agents.aider.warnings?.some(warning => warning.includes("当前 Route 指定的 aider 路径不存在")));
  assert.ok(scan.agents.aider.installCandidates?.some(candidate => candidate.path === "D:\\missing\\aider.exe"));
});

test("Route 的额外参数坏 JSON 进入扫描告警，不会静默通过", async t => {
  const scan = await scanAiderAgentAdapter(
    context(workspace(t), { aiderExtraArgs: "{not json}" }),
    {},
    discovering({ pathBin: "C:\\tools\\aider.exe" })
  );
  assert.ok(scan.agents.aider.warnings?.some(warning => warning.includes("JSON 字符串数组")));
  assert.equal(scan.agents.aider.aider.capabilities.ready, false);
});

test("项目列表按历史证据排序：使用过的目录带时间，未使用的靠后", async t => {
  const project = workspace(t);
  const used = path.join(path.dirname(project), "used-project");
  fs.mkdirSync(used, { recursive: true });
  fs.writeFileSync(path.join(used, ".aider.chat.history.md"), "# history\n", "utf8");
  t.after(() => fs.rmSync(used, { recursive: true, force: true }));
  const scan = await scanAiderAgentAdapter(
    context(project, { aiderCwd: project }),
    {},
    discovering({
      pathBin: "C:\\tools\\aider.exe",
      workspaces: [
        { dir: project, exists: true },
        { dir: used, exists: true, chatHistoryPath: path.join(used, ".aider.chat.history.md"), updatedAt: "2026-12-09T00:00:00.000Z" }
      ]
    })
  );
  const projects = scan.agents.aider.aider.projects;
  assert.equal(projects[0]?.path, used);
  assert.equal(projects[0]?.hasChatHistory, true);
  assert.equal(projects[1]?.hasChatHistory, false);
});
