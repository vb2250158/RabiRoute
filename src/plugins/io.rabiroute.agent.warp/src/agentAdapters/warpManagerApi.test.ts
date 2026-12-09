import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import type { AgentManagerApiContext, AgentScanRuntimeSnapshot } from "@rabiroute/host-api/agentAdapters/managerTypes";
import type { AgentAdapterDescriptor } from "@rabiroute/plugin-sdk";
import { scanWarpAgentAdapter, warpFailureTaxonomy } from "./warpManagerApi.js";
import { buildWarpEnvironment } from "../warpDiscovery.js";

const manifest: AgentAdapterDescriptor = {
  type: "warp",
  label: "Warp",
  maturity: "stub",
  transport: { protocol: "manual", mode: "open-or-copy" },
  capabilities: {}
};

const detectedExecutable = process.platform === "darwin"
  ? "/Applications/Warp.app/Contents/MacOS/Warp"
  : "/usr/bin/warp-terminal";

async function fixture(t: test.TestContext): Promise<AgentManagerApiContext> {
  const root = await mkdtemp(path.join(os.tmpdir(), "warp-scan-"));
  t.after(async () => {
    assert.equal(path.dirname(path.resolve(root)), path.resolve(os.tmpdir()));
    await rm(root, { recursive: true, force: true });
  });
  await mkdir(path.join(root, "project"), { recursive: true });
  return {
    rootDir: root,
    manifest,
    // `warpCwd`/`warpExe` are this package's route fields; the shared
    // GatewayDefinitionLike type does not enumerate every adapter's keys.
    runtimes: [{ definition: { warpCwd: path.join(root, "project") } }] as unknown as AgentScanRuntimeSnapshot[]
  };
}

test("scan declares stub maturity, reports the app and never invents sessions", async t => {
  const ctx = await fixture(t);
  const response = await scanWarpAgentAdapter(ctx, {}, {
    discover: async options => buildWarpEnvironment({
      platform: process.platform,
      homedir: os.homedir(),
      executables: [detectedExecutable],
      stateRoot: options?.stateRoot
    })
  });
  const scan = response.agents.warp;
  assert.equal(scan.type, "warp");
  assert.equal(scan.label, "Warp");
  assert.equal(scan.maturity, "stub");
  assert.equal(scan.installed, true);
  assert.deepEqual(scan.sessions, []);
  assert.equal(scan.auth?.required, true);
  assert.equal(Object.hasOwn(scan.auth ?? {}, "loggedIn"), false);
  assert.ok((scan.auth?.message ?? "").includes("没有公开的本地登录状态查询接口"));
  assert.equal(scan.warp.capabilities.canDeliverPrompt, false);
  assert.equal(scan.warp.capabilities.handoffOnly, true);
  assert.equal(scan.warp.capabilities.maturity, "stub");
  assert.equal(scan.warp.blocker, null);
  assert.ok(scan.warp.app.executables.includes(detectedExecutable));
  assert.equal(scan.warp.surfaces.agentCli, "interactive-tui-only");
  assert.equal(scan.warp.surfaces.uriScheme, "launcher-only");
  assert.equal(scan.warp.surfaces.hooks, "unavailable");
  assert.equal(scan.warp.surfaces.localApi, "unavailable");
  assert.ok((scan.installCandidates ?? []).some(candidate => candidate.url === scan.warp.install.downloadUrl));
  assert.ok(Array.isArray(response.cwdOptions));
});

test("an uninstalled machine reports not-installed with an actionable blocker", async t => {
  const ctx = await fixture(t);
  const response = await scanWarpAgentAdapter(ctx, {}, {
    discover: async () => buildWarpEnvironment({ platform: process.platform, homedir: os.homedir(), stateRoot: ctx.rootDir })
  });
  const scan = response.agents.warp;
  assert.equal(scan.installed, false);
  assert.deepEqual(scan.sessions, []);
  assert.equal(scan.warp.blocker?.kind, "not-installed");
  assert.ok((scan.warnings ?? []).some(warning => warning.includes("未检测到 Warp")));
  assert.ok((scan.warnings ?? []).some(warning => warning.includes("占位级（stub）")));
});

test("route workspace and executable are carried into the scan candidates", async t => {
  const ctx = await fixture(t);
  const routeExecutable = process.platform === "win32" ? "D:\\tools\\Warp.exe" : "/opt/Warp/warp-terminal";
  const withRoute: AgentManagerApiContext = {
    ...ctx,
    runtimes: [{
      definition: { warpCwd: path.join(ctx.rootDir, "project"), warpExe: routeExecutable }
    }] as unknown as AgentScanRuntimeSnapshot[]
  };
  const response = await scanWarpAgentAdapter(withRoute, {}, {
    discover: async options => {
      assert.equal(options?.routeExe, routeExecutable);
      return buildWarpEnvironment({
        platform: process.platform,
        homedir: os.homedir(),
        executables: [detectedExecutable],
        routeExe: options?.routeExe,
        stateRoot: options?.stateRoot
      });
    }
  });
  assert.ok(response.agents.warp.warp.app.executables.includes(routeExecutable));
  assert.ok((response.agents.warp.installCandidates ?? []).some(candidate => candidate.label === "Route 指定主程序"));
});

test("the scan exposes the Warp Agent CLI as a separate, closed surface", async t => {
  const ctx = await fixture(t);
  const response = await scanWarpAgentAdapter(ctx, {}, {
    discover: async () => buildWarpEnvironment({
      platform: process.platform,
      homedir: os.homedir(),
      executables: [detectedExecutable],
      cliDetected: true,
      pathLauncher: "/usr/local/bin/warp",
      legacyOzLauncher: "/usr/local/bin/oz"
    })
  });
  const detail = response.agents.warp.warp;
  assert.equal(detail.cli.detected, true);
  assert.equal(detail.cli.interactiveOnly, true);
  assert.equal(detail.cli.legacyOzLauncher, "/usr/local/bin/oz");
  assert.equal(detail.surfaces.legacyOzCli, "documented-but-not-adopted");
  assert.ok((response.agents.warp.installCandidates ?? []).some(candidate =>
    (candidate.label ?? "").includes("交互式 TUI")
  ));
  // No combination of local binaries may reopen a delivery capability.
  assert.equal(response.agents.warp.installed, true);
  assert.deepEqual(response.agents.warp.sessions, []);
});

test("the failure taxonomy covers every class this adapter can report", () => {
  const kinds = warpFailureTaxonomy().map(item => item.kind);
  assert.deepEqual(kinds, ["not-installed", "not-logged-in", "no-injection-entry", "workspace-missing", "clipboard-unavailable", "timeout"]);
  for (const item of warpFailureTaxonomy()) {
    assert.ok(item.message.length > 0);
  }
});
