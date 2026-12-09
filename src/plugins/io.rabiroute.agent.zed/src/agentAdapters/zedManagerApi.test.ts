import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import type { AgentManagerApiContext, AgentScanRuntimeSnapshot } from "@rabiroute/host-api/agentAdapters/managerTypes";
import type { AgentAdapterDescriptor } from "@rabiroute/plugin-sdk";
import { scanZedAgentAdapter, zedFailureTaxonomy } from "./zedManagerApi.js";
import { buildZedEnvironment } from "../zedDiscovery.js";

const manifest: AgentAdapterDescriptor = {
  type: "zed",
  label: "Zed",
  maturity: "stub",
  transport: { protocol: "manual", mode: "open-or-copy" },
  capabilities: {}
};

const detectedCli = process.platform === "win32"
  ? "C:\\Users\\tester\\AppData\\Local\\Programs\\Zed\\bin\\zed.exe"
  : "/usr/local/bin/zed";

async function fixture(t: test.TestContext): Promise<AgentManagerApiContext> {
  const root = await mkdtemp(path.join(os.tmpdir(), "zed-scan-"));
  t.after(async () => {
    assert.equal(path.dirname(path.resolve(root)), path.resolve(os.tmpdir()));
    await rm(root, { recursive: true, force: true });
  });
  await mkdir(path.join(root, "project"), { recursive: true });
  return {
    rootDir: root,
    manifest,
    // `zedCwd`/`zedExe` are this package's route fields; the shared
    // GatewayDefinitionLike type does not enumerate every adapter's keys.
    runtimes: [{ definition: { zedCwd: path.join(root, "project") } }] as unknown as AgentScanRuntimeSnapshot[]
  };
}

test("scan declares stub maturity, reports the editor and never invents sessions", async t => {
  const ctx = await fixture(t);
  const response = await scanZedAgentAdapter(ctx, {}, {
    discover: async options => buildZedEnvironment({
      platform: process.platform,
      homedir: os.homedir(),
      cliExecutables: [detectedCli],
      cliVersion: "zed 1.5.0",
      stateRoot: options?.stateRoot
    })
  });
  const scan = response.agents.zed;
  assert.equal(scan.type, "zed");
  assert.equal(scan.label, "Zed");
  assert.equal(scan.maturity, "stub");
  assert.equal(scan.installed, true);
  assert.deepEqual(scan.sessions, []);
  assert.equal(scan.auth?.required, true);
  assert.equal(Object.hasOwn(scan.auth ?? {}, "loggedIn"), false);
  assert.ok((scan.auth?.message ?? "").includes("没有公开的本地登录状态查询接口"));
  assert.equal(scan.zed.capabilities.canDeliverPrompt, false);
  assert.equal(scan.zed.capabilities.handoffOnly, true);
  assert.equal(scan.zed.capabilities.acpRole, "client");
  assert.equal(scan.zed.capabilities.acceptsExternalInjection, false);
  assert.equal(scan.zed.capabilities.maturity, "stub");
  assert.equal(scan.zed.blocker, null);
  assert.equal(scan.zed.cli.version, "zed 1.5.0");
  assert.ok(scan.zed.cli.executables.includes(detectedCli));
  assert.ok((scan.installCandidates ?? []).some(candidate => candidate.url === scan.zed.install.downloadUrl));
  assert.ok(Array.isArray(response.cwdOptions));
});

test("an uninstalled machine reports not-installed with an actionable blocker", async t => {
  const ctx = await fixture(t);
  const response = await scanZedAgentAdapter(ctx, {}, {
    discover: async () => buildZedEnvironment({ platform: process.platform, homedir: os.homedir(), stateRoot: ctx.rootDir })
  });
  const scan = response.agents.zed;
  assert.equal(scan.installed, false);
  assert.deepEqual(scan.sessions, []);
  assert.equal(scan.zed.blocker?.kind, "not-installed");
  assert.ok((scan.warnings ?? []).some(warning => warning.includes("未检测到 Zed")));
  assert.ok((scan.warnings ?? []).some(warning => warning.includes("占位级（stub）")));
});

test("route workspace and executable are carried into the scan candidates", async t => {
  const ctx = await fixture(t);
  const routeExecutable = process.platform === "win32" ? "D:\\tools\\zed.exe" : "/opt/zed/bin/zed";
  const withRoute: AgentManagerApiContext = {
    ...ctx,
    runtimes: [{ definition: { zedCwd: path.join(ctx.rootDir, "project"), zedExe: routeExecutable } }] as unknown as AgentScanRuntimeSnapshot[]
  };
  const response = await scanZedAgentAdapter(withRoute, {}, {
    discover: async options => {
      assert.equal(options?.routeExe, routeExecutable);
      return buildZedEnvironment({
        platform: process.platform,
        homedir: os.homedir(),
        cliExecutables: [detectedCli],
        routeExe: options?.routeExe,
        stateRoot: options?.stateRoot
      });
    }
  });
  assert.ok(response.agents.zed.zed.cli.executables.includes(routeExecutable));
  assert.ok((response.agents.zed.installCandidates ?? []).some(candidate => candidate.label === "Route 指定 CLI"));
});

test("a configured agent_servers entry is reported as evidence, not as a delivery channel", async t => {
  const ctx = await fixture(t);
  const response = await scanZedAgentAdapter(ctx, {}, {
    discover: async options => buildZedEnvironment({
      platform: process.platform,
      homedir: os.homedir(),
      cliExecutables: [detectedCli],
      settingsText: JSON.stringify({ agent_servers: { Codex: { type: "registry" } } }),
      stateRoot: options?.stateRoot
    })
  });
  const scan = response.agents.zed;
  assert.equal(scan.zed.agentServers.configured, true);
  assert.deepEqual([...scan.zed.agentServers.ids], ["Codex"]);
  assert.ok((scan.warnings ?? []).some(warning => warning.includes("方向是 Zed → Agent")));
  assert.deepEqual(scan.sessions, []);
});

test("the failure taxonomy covers every class this adapter can report", () => {
  const kinds = zedFailureTaxonomy().map(item => item.kind);
  assert.deepEqual(kinds, ["not-installed", "not-logged-in", "no-injection-entry", "cli-missing", "workspace-missing", "clipboard-unavailable", "timeout"]);
  for (const item of zedFailureTaxonomy()) {
    assert.ok(item.message.length > 0);
  }
});
