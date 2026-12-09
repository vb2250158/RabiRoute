import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import type { AgentAdapterDescriptor } from "@rabiroute/plugin-sdk";
import type { AgentScanRuntimeSnapshot } from "@rabiroute/host-api/agentAdapters/managerTypes";
import { scanCursorAgentAdapter, type CursorScanContext } from "./cursorManagerApi.js";

const manifest: AgentAdapterDescriptor = {
  type: "cursorCli",
  label: "Cursor CLI",
  maturity: "experimental",
  transport: { protocol: "process", mode: "cursor-agent-cli" },
  capabilities: {}
};

const CHAT_ID = "e964d630-93fb-4c35-86ce-31b7c0772022";
const BOUND_CHAT_ID = "0f14a1c2-1111-4a2b-9c3d-4e5f60718293";

async function workspace(t: test.TestContext): Promise<string> {
  // A dedicated parent keeps the shared sibling-directory cwd scan cheap and independent
  // of whatever else lives in the machine's temp directory.
  const parent = await fs.mkdtemp(path.join(os.tmpdir(), "rabi-cursor-scan-parent-"));
  const root = path.join(parent, "case-root");
  await fs.mkdir(root);
  t.after(async () => {
    assert.equal(path.dirname(parent), path.resolve(os.tmpdir()));
    assert.ok(path.basename(parent).startsWith("rabi-cursor-scan-parent-"));
    await fs.rm(parent, { recursive: true, force: true });
  });
  return root;
}

function scanOptions(rootDir: string, overrides: Partial<CursorScanContext> = {}): CursorScanContext {
  return {
    rootDir,
    manifest,
    runtimes: [],
    projects: undefined,
    cursorDesktop: { installed: false },
    cursorLedgerDirs: [],
    ...overrides
  };
}

test("未安装：扫描只报告缺失，并给出官方安装命令与重启提示", async t => {
  const root = await workspace(t);
  const result = await scanCursorAgentAdapter(scanOptions(root, {
    cursorProbe: { installed: false, loggedIn: false, message: "未检测到 cursor-agent。" }
  }));
  const agent = result.agents.cursorCli;
  assert.equal(agent.type, "cursorCli");
  assert.equal(agent.label, "Cursor CLI");
  assert.equal(agent.maturity, "experimental");
  assert.equal(agent.installed, false);
  assert.equal(agent.auth?.required, true);
  assert.equal(agent.auth?.loggedIn, false);
  assert.equal(agent.sessions?.length, 0);
  assert.deepEqual(result.cursorBins, []);
  assert.equal(agent.installCommands?.windows, "irm 'https://cursor.com/install?win32=true' | iex");
  assert.equal(agent.installCommands?.posix, "curl https://cursor.com/install -fsS | bash");
  assert.equal(agent.restartManagerAfterInstall, true);
  assert.equal(agent.loginCommand, "cursor-agent login");
  const labels = (agent.installCandidates ?? []).map(item => `${item.label} ${item.url ?? ""}`);
  assert.ok(labels.some(label => label.includes("cursor.com/install?win32=true")));
  assert.ok(labels.some(label => label.includes("cursor.com/docs/cli")));
  assert.ok((agent.warnings ?? []).some(warning => warning.includes("重启 Manager")));
  assert.ok((agent.warnings ?? []).some(warning => warning.includes("experimental")));
});

test("已安装未登录：区分可执行文件与登录态，且不改写安装结论", async t => {
  const root = await workspace(t);
  const binPath = path.join(root, "cursor-agent.cmd");
  await fs.writeFile(binPath, "@echo off\r\n", "utf8");
  const result = await scanCursorAgentAdapter(scanOptions(root, {
    cursorProbe: { installed: true, loggedIn: false, binPath, cliVersion: "2026.12.04-3564be9", message: "Not logged in" },
    cursorBins: [binPath],
    cursorDesktop: { installed: true, path: path.join(root, "Cursor"), cliConfigPath: path.join(root, "Cursor", "cli-config.json") }
  }));
  const agent = result.agents.cursorCli;
  assert.equal(agent.installed, true);
  assert.equal(agent.installedDesktop, true);
  assert.equal(agent.cliVersion, "2026.12.04-3564be9");
  assert.equal(agent.auth?.loggedIn, false);
  assert.equal(agent.auth?.message, "Not logged in");
  assert.equal(agent.authKind, "cursor-account-or-api-key");
  assert.deepEqual(result.cursorBins, [binPath]);
  assert.ok((agent.installCandidates ?? []).some(item => item.path === binPath));
  assert.ok((agent.warnings ?? []).some(warning => warning.includes("cursor-agent login")));
  assert.ok((agent.warnings ?? []).some(warning => warning.includes("桌面端")));
});

test("已安装已登录：会话来自 Rabi 账本与路由绑定，项目目录按工作区聚合", async t => {
  const root = await workspace(t);
  const project = path.join(root, "project");
  await fs.mkdir(project, { recursive: true });
  const routeDataDir = path.join(root, "data", "route", "rabi");
  await fs.mkdir(path.join(routeDataDir, "cursor-cli"), { recursive: true });
  await fs.writeFile(path.join(routeDataDir, "cursor-cli", "chats.json"), JSON.stringify({
    version: 1,
    workspaces: {
      [project.replace(/\\/g, "/").toLowerCase()]: {
        chatId: CHAT_ID, name: "Rabi", workspace: project, updatedAt: "2026-12-09T10:00:00.000Z", deliveries: 3
      }
    }
  }), "utf8");
  const result = await scanCursorAgentAdapter(scanOptions(root, {
    cursorProbe: { installed: true, loggedIn: true, binPath: path.join(root, "cursor-agent"), cliVersion: "2026.12.04-3564be9", message: "Logged in" },
    cursorBins: [path.join(root, "cursor-agent")],
    cursorLedgerDirs: [routeDataDir],
    runtimes: [{
      definition: {
        id: "rabi",
        cursorChatId: BOUND_CHAT_ID,
        cursorThreadName: "规划会话",
        cursorCwd: project
        // Route definitions keep package-owned cursor* keys even though the shared
        // GatewayDefinitionLike type does not name them yet.
      } as unknown as AgentScanRuntimeSnapshot["definition"]
    }]
  }));
  const agent = result.agents.cursorCli;
  assert.equal(agent.installed, true);
  const sessions = agent.sessions ?? [];
  assert.equal(sessions.length, 2);
  const ledger = sessions.find(session => session.id === CHAT_ID);
  assert.equal(ledger?.name, "Rabi");
  assert.equal(ledger?.projectPath, project);
  assert.equal(ledger?.updatedAt, "2026-12-09T10:00:00.000Z");
  const bound = sessions.find(session => session.id === BOUND_CHAT_ID);
  assert.equal(bound?.name, "规划会话");
  assert.equal(bound?.userNamed, true);
  assert.ok((agent.projects ?? []).some(item => item.path === project && item.exists));
  assert.ok(result.cwdOptions.some(item => item === project));
  assert.ok((agent.warnings ?? []).every(warning => !warning.includes("未检测到 cursor-agent")));
  assert.ok((agent.warnings ?? []).every(warning => !warning.includes("未登录。先运行")));
});
