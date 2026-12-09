import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import {
  buildWarpEnvironment,
  classifyWarpFailure,
  warpAgentCliPaths,
  warpExecutableCandidates,
  warpHandoffUri,
  warpRootSets,
  WARP_SURFACES
} from "./warpDiscovery.js";

/**
 * These cases pin the honest degradation of a documentation-only adapter: Warp exposes no
 * non-interactive agent entry and no local API/hook/pane surface, so the environment
 * builder must never advertise a delivery or session capability, whatever it finds on disk.
 */

const winEnv = {
  USERPROFILE: "C:\\Users\\tester",
  LOCALAPPDATA: "C:\\Users\\tester\\AppData\\Local",
  APPDATA: "C:\\Users\\tester\\AppData\\Roaming"
} as const;

const toBackslash = (value: string): string => value.replace(/\//g, "\\");

test("documented Windows roots keep portable data and machine state apart", () => {
  const roots = warpRootSets(winEnv, "win32", "C:\\Users\\tester");
  assert.equal(roots.length, 2);
  const [stable, preview] = roots;
  assert.equal(toBackslash(stable.portableData), "C:\\Users\\tester\\AppData\\Roaming\\warp\\Warp\\data");
  assert.equal(toBackslash(stable.config), "C:\\Users\\tester\\AppData\\Local\\warp\\Warp\\config");
  assert.equal(toBackslash(stable.state), "C:\\Users\\tester\\AppData\\Local\\warp\\Warp\\data");
  assert.equal(toBackslash(stable.cache), "C:\\Users\\tester\\AppData\\Local\\warp\\Warp\\cache");
  // Preview swaps the product folder per the documented `\warp\Warp\` -> `\warp\WarpPreview\`.
  assert.equal(preview.product, "WarpPreview");
  assert.ok(toBackslash(preview.config).includes("\\warp\\WarpPreview\\config"));
});

test("macOS roots use the documented app-group state directory", () => {
  const roots = warpRootSets({}, "darwin", "/Users/tester");
  assert.equal(roots[0].portableData, path.join("/Users/tester", ".warp"));
  assert.ok(roots[0].state.includes("2BBY89MBSN.dev.warp"));
  assert.ok(roots[0].state.endsWith(path.join("Application Support", "dev.warp.Warp-Stable")));
  assert.equal(roots[1].portableData, path.join("/Users/tester", ".warp-preview"));
});

test("Linux roots follow XDG variables with the documented fallbacks and overrides", () => {
  const defaults = warpRootSets({}, "linux", "/home/tester");
  assert.equal(defaults[0].portableData, path.join("/home/tester", ".local", "share", "warp-terminal"));
  assert.equal(defaults[0].config, path.join("/home/tester", ".config", "warp-terminal"));
  assert.equal(defaults[0].state, path.join("/home/tester", ".local", "state", "warp-terminal"));
  const overridden = warpRootSets({ XDG_CONFIG_HOME: "/srv/cfg" }, "linux", "/home/tester");
  assert.equal(overridden[0].config, path.join("/srv/cfg", "warp-terminal"));
});

test("no Windows executable path is invented because the vendor publishes none", () => {
  assert.deepEqual(warpExecutableCandidates("win32", "C:\\Users\\tester"), []);
  assert.ok(warpExecutableCandidates("darwin", "/Users/tester").some(candidate =>
    candidate.endsWith(path.join("Warp.app", "Contents", "MacOS", "Warp"))
  ));
  assert.ok(warpExecutableCandidates("linux").some(candidate => candidate.endsWith("warp-terminal")));
});

test("the Warp Agent CLI launcher resolves to the documented locations", () => {
  const win = warpAgentCliPaths(winEnv, "win32", "C:\\Users\\tester");
  assert.equal(toBackslash(win.launcherPath), "C:\\Users\\tester\\AppData\\Local\\Warp\\bin\\warp.cmd");
  assert.equal(toBackslash(win.installRoot), "C:\\Users\\tester\\AppData\\Local\\Warp\\tui");
  const posix = warpAgentCliPaths({}, "linux", "/home/tester");
  assert.equal(posix.launcherPath, path.join("/home/tester", ".local", "bin", "warp"));
  assert.equal(posix.installRoot, path.join("/home/tester", ".warp", "tui"));
});

test("the documented deep link carries the workspace and never adds a command", () => {
  assert.equal(warpHandoffUri(), "warp://action/new_window");
  const uri = warpHandoffUri("C:\\work area");
  assert.ok(uri.startsWith("warp://action/new_window?path="));
  assert.ok(uri.includes(encodeURIComponent("C:\\work area")));
  // The vendor states the scheme runs no prompt; the built URI must carry none either.
  assert.equal(/prompt|command|cmd=/.test(uri), false);
});

test("an absent Warp reports not-installed and claims no capability", () => {
  const environment = buildWarpEnvironment({
    platform: "win32",
    homedir: "C:\\Users\\tester",
    env: winEnv,
    stateRoot: "C:\\work"
  });
  assert.equal(environment.app.detected, false);
  assert.equal(environment.blocker?.kind, "not-installed");
  assert.equal(environment.capabilities.maturity, "stub");
  assert.equal(environment.capabilities.canDeliverPrompt, false);
  assert.equal(environment.capabilities.canListSessions, false);
  assert.equal(environment.capabilities.canReadSessions, false);
  assert.equal(environment.capabilities.canCreateSession, false);
  assert.equal(environment.capabilities.canResumeSession, false);
  assert.equal(environment.capabilities.canOpenApp, false);
  assert.equal(environment.capabilities.handoffOnly, true);
  assert.equal(environment.capabilities.resumeReopensInteractiveTui, true);
  assert.ok(environment.warnings.some(warning => warning.includes("占位级（stub）")));
  assert.ok(environment.warnings.some(warning => warning.includes("未检测到 Warp")));
});

test("a detected Warp enables opening only, never a prompt path", () => {
  const environment = buildWarpEnvironment({
    platform: "win32",
    homedir: "C:\\Users\\tester",
    env: winEnv,
    dataDirs: ["C:\\Users\\tester\\AppData\\Roaming\\warp\\Warp\\data"],
    stateRoot: "C:\\work"
  });
  assert.equal(environment.app.detected, true);
  assert.equal(environment.blocker, null);
  assert.equal(environment.capabilities.canOpenApp, true);
  assert.equal(environment.capabilities.canDeliverPrompt, false);
  // Windows still has no published executable path; the card must say so instead of guessing.
  assert.ok(environment.warnings.some(warning => warning.includes("没有给出 Windows 主程序路径")));
});

test("the Warp Agent CLI is reported as a separate interactive-only install", () => {
  const environment = buildWarpEnvironment({
    platform: "win32",
    homedir: "C:\\Users\\tester",
    env: winEnv,
    cliDetected: true,
    pathLauncher: "C:\\Users\\tester\\AppData\\Local\\Warp\\bin\\warp.cmd"
  });
  assert.equal(environment.cli.detected, true);
  assert.equal(environment.cli.interactiveOnly, true);
  // Presence of the TUI binary is still not a delivery channel.
  assert.equal(environment.capabilities.canDeliverPrompt, false);
  assert.equal(environment.capabilities.canCreateSession, false);
  assert.ok(environment.warnings.some(warning => warning.includes("只提供交互式 TUI")));
  // With no documented app folder there is no evidence the GUI itself is installed.
  assert.ok(environment.warnings.some(warning => warning.includes("只发现 Warp Agent CLI")));
});

test("the surface inventory pins every closed programmatic entry", () => {
  const environment = buildWarpEnvironment({ platform: "linux", homedir: "/home/tester" });
  assert.deepEqual(environment.surfaces, WARP_SURFACES);
  assert.equal(environment.surfaces.agentCli, "interactive-tui-only");
  assert.equal(environment.surfaces.uriScheme, "launcher-only");
  assert.equal(environment.surfaces.hooks, "unavailable");
  assert.equal(environment.surfaces.mcp, "consumed-by-agent");
  assert.equal(environment.surfaces.localApi, "unavailable");
  assert.equal(environment.surfaces.legacyOzCli, "documented-but-not-adopted");
});

test("the legacy Oz CLI is disclosed but never adopted", () => {
  const environment = buildWarpEnvironment({
    platform: "win32",
    homedir: "C:\\Users\\tester",
    env: winEnv,
    pathLauncher: "C:\\Users\\tester\\AppData\\Local\\Warp\\bin\\warp.cmd",
    legacyOzLauncher: "C:\\Tools\\oz.exe"
  });
  assert.equal(environment.cli.legacyOzLauncher, "C:\\Tools\\oz.exe");
  assert.ok(environment.warnings.some(warning => warning.includes("旧云平台 CLI")));
  assert.ok(environment.warnings.some(warning => warning.includes("新开一次运行")));
  // Disclosure must not turn into a capability claim.
  assert.equal(environment.capabilities.canDeliverPrompt, false);
  assert.equal(environment.capabilities.handoffOnly, true);
});

test("MCP and settings files are only reported as existing", () => {
  const environment = buildWarpEnvironment({
    platform: "win32",
    homedir: "C:\\Users\\tester",
    env: winEnv,
    dataDirs: ["C:\\Users\\tester\\AppData\\Roaming\\warp\\Warp\\data"],
    mcpConfigured: true,
    previewDetected: true
  });
  assert.equal(environment.app.mcpConfigured, true);
  assert.ok(environment.warnings.some(warning => warning.includes("不是 RabiRoute 向 Warp 投递消息的通道")));
  assert.ok(environment.warnings.some(warning => warning.includes("Warp Preview")));
  assert.equal(environment.app.mcpConfigPath, path.join("C:\\Users\\tester", ".warp", ".mcp.json"));
  assert.equal(environment.app.agentConfigDir, path.join("C:\\Users\\tester", ".agents"));
});

test("clipboard support is declared per platform and its absence is a warning", () => {
  const mac = buildWarpEnvironment({ platform: "darwin", homedir: "/Users/tester", executables: ["/Applications/Warp.app/Contents/MacOS/Warp"] });
  assert.equal(mac.capabilities.canCopyPrompt, true);
  const windows = buildWarpEnvironment({ platform: "win32", homedir: "C:\\Users\\tester", env: winEnv });
  assert.equal(windows.capabilities.canCopyPrompt, true);
  const linux = buildWarpEnvironment({ platform: "linux", homedir: "/home/tester" });
  assert.equal(linux.capabilities.canCopyPrompt, false);
  assert.ok(linux.warnings.some(warning => warning.includes("剪贴板写入未实现")));
});

test("failure classification is actionable for every documented class", () => {
  assert.equal(classifyWarpFailure({ code: "not-installed" }).kind, "not-installed");
  assert.equal(classifyWarpFailure({ code: "no-injection-entry" }).kind, "no-injection-entry");
  assert.equal(classifyWarpFailure({ code: "workspace-missing", message: "工作目录不存在：C:\\nope" }).kind, "workspace-missing");
  assert.equal(classifyWarpFailure({ code: "clipboard-unavailable" }).kind, "clipboard-unavailable");
  assert.equal(classifyWarpFailure({ timedOut: true }).kind, "open-failed");
  assert.ok(classifyWarpFailure({ timedOut: true }).message.includes("超时"));
  assert.ok(classifyWarpFailure({ code: "workspace-missing" }).message.includes("工作目录"));
});
