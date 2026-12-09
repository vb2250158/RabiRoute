import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import type { AgentManagerApiContext, AgentScanRuntimeSnapshot } from "@rabiroute/host-api/agentAdapters/managerTypes";
import type { AgentAdapterDescriptor } from "@rabiroute/plugin-sdk";
import { scanWindsurfAgentAdapter, windsurfFailureTaxonomy } from "./windsurfManagerApi.js";
import { buildWindsurfEnvironment } from "../windsurfDiscovery.js";

const manifest: AgentAdapterDescriptor = {
  type: "windsurf",
  label: "Windsurf（Codeium）",
  maturity: "stub",
  transport: { protocol: "manual", mode: "open-or-copy" },
  capabilities: {}
};

const detectedExecutable = process.platform === "win32"
  ? "C:\\Users\\tester\\AppData\\Local\\Programs\\Windsurf\\Windsurf.exe"
  : "/Applications/Windsurf.app/Contents/MacOS/Windsurf";

async function fixture(t: test.TestContext): Promise<AgentManagerApiContext> {
  const root = await mkdtemp(path.join(os.tmpdir(), "windsurf-scan-"));
  t.after(async () => {
    assert.equal(path.dirname(path.resolve(root)), path.resolve(os.tmpdir()));
    await rm(root, { recursive: true, force: true });
  });
  await mkdir(path.join(root, "project"), { recursive: true });
  return {
    rootDir: root,
    manifest,
    // `windsurfCwd`/`windsurfExe` are this package's route fields; the shared
    // GatewayDefinitionLike type does not enumerate every adapter's keys.
    runtimes: [{ definition: { windsurfCwd: path.join(root, "project") } }] as unknown as AgentScanRuntimeSnapshot[]
  };
}

test("scan declares stub maturity, reports the editor and never invents sessions", async t => {
  const ctx = await fixture(t);
  const response = await scanWindsurfAgentAdapter(ctx, {}, {
    discover: async options => buildWindsurfEnvironment({
      platform: process.platform,
      homedir: os.homedir(),
      executables: [detectedExecutable],
      stateRoot: options?.stateRoot
    })
  });
  const scan = response.agents.windsurf;
  assert.equal(scan.type, "windsurf");
  assert.equal(scan.label, "Windsurf（Codeium）");
  assert.equal(scan.maturity, "stub");
  assert.equal(scan.installed, true);
  assert.deepEqual(scan.sessions, []);
  assert.equal(scan.auth?.required, true);
  assert.equal(Object.hasOwn(scan.auth ?? {}, "loggedIn"), false);
  assert.ok((scan.auth?.message ?? "").includes("没有公开的本地登录状态查询接口"));
  assert.equal(scan.windsurf.capabilities.canDeliverPrompt, false);
  assert.equal(scan.windsurf.capabilities.handoffOnly, true);
  assert.equal(scan.windsurf.capabilities.maturity, "stub");
  assert.equal(scan.windsurf.blocker, null);
  assert.ok(scan.windsurf.ide.executables.includes(detectedExecutable));
  assert.ok((scan.installCandidates ?? []).some(candidate => candidate.url === scan.windsurf.install.downloadUrl));
  assert.ok(Array.isArray(response.cwdOptions));
});

test("an uninstalled machine reports not-installed with an actionable blocker", async t => {
  const ctx = await fixture(t);
  const response = await scanWindsurfAgentAdapter(ctx, {}, {
    discover: async () => buildWindsurfEnvironment({ platform: process.platform, homedir: os.homedir(), stateRoot: ctx.rootDir })
  });
  const scan = response.agents.windsurf;
  assert.equal(scan.installed, false);
  assert.deepEqual(scan.sessions, []);
  assert.equal(scan.windsurf.blocker?.kind, "not-installed");
  assert.ok((scan.warnings ?? []).some(warning => warning.includes("未检测到 Windsurf 编辑器")));
  assert.ok((scan.warnings ?? []).some(warning => warning.includes("占位级（stub）")));
});

test("route workspace and executable are carried into the scan candidates", async t => {
  const ctx = await fixture(t);
  const routeExecutable = process.platform === "win32" ? "D:\\tools\\Windsurf.exe" : "/opt/Windsurf/Windsurf";
  const withRoute: AgentManagerApiContext = {
    ...ctx,
    runtimes: [{ definition: { windsurfCwd: path.join(ctx.rootDir, "project"), windsurfExe: routeExecutable } }] as unknown as AgentScanRuntimeSnapshot[]
  };
  const response = await scanWindsurfAgentAdapter(withRoute, {}, {
    discover: async options => {
      assert.equal(options?.routeExe, routeExecutable);
      return buildWindsurfEnvironment({
        platform: process.platform,
        homedir: os.homedir(),
        executables: [detectedExecutable],
        routeExe: options?.routeExe,
        stateRoot: options?.stateRoot
      });
    }
  });
  assert.ok(response.agents.windsurf.windsurf.ide.executables.includes(routeExecutable));
  assert.ok((response.agents.windsurf.installCandidates ?? []).some(candidate => candidate.label === "Route 指定主程序"));
});

test("the failure taxonomy covers every class this adapter can report", () => {
  const kinds = windsurfFailureTaxonomy().map(item => item.kind);
  assert.deepEqual(kinds, ["not-installed", "not-logged-in", "no-injection-entry", "workspace-missing", "timeout"]);
  for (const item of windsurfFailureTaxonomy()) {
    assert.ok(item.message.length > 0);
  }
});
