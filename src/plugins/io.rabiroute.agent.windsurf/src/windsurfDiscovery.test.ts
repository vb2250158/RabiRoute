import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import {
  buildWindsurfEnvironment,
  classifyWindsurfFailure,
  resolveWindsurfHome,
  windsurfExecutableCandidates,
  windsurfInstallDirectories,
  windsurfUserDataDirectories
} from "./windsurfDiscovery.js";

/**
 * These cases pin the honest degradation of a documentation-only adapter: Windsurf has
 * no Agent CLI and no programmable Cascade entry, so the environment builder must never
 * advertise a delivery or session capability, whatever it finds on disk.
 */

const winEnv = {
  LOCALAPPDATA: "C:\\Users\\tester\\AppData\\Local",
  APPDATA: "C:\\Users\\tester\\AppData\\Roaming",
  ProgramFiles: "C:\\Program Files",
  "ProgramFiles(x86)": "C:\\Program Files (x86)"
} as const;

test("documented Windows install and user-data folders are both searched", () => {
  const installs = windsurfInstallDirectories(winEnv, "win32", "C:\\Users\\tester").map(item => item.replace(/\//g, "\\"));
  assert.ok(installs.includes("C:\\Program Files\\Windsurf"));
  assert.ok(installs.includes("C:\\Users\\tester\\AppData\\Local\\Programs\\Windsurf"));
  const data = windsurfUserDataDirectories(winEnv, "win32", "C:\\Users\\tester").map(item => item.replace(/\//g, "\\"));
  assert.ok(data.includes("C:\\Users\\tester\\AppData\\Roaming\\Windsurf"));
  const executables = windsurfExecutableCandidates(installs, "win32").map(item => item.replace(/\//g, "\\"));
  assert.ok(executables.some(item => item.endsWith("\\Windsurf.exe")));
});

test("macOS executable candidate lives under the app bundle", () => {
  const executables = windsurfExecutableCandidates(["/Applications/Windsurf.app"], "darwin");
  assert.ok(executables.some(item => item.endsWith(path.join("Contents", "MacOS", "Windsurf"))));
});

test("Windsurf home defaults to ~/.codeium/windsurf and honours an override", () => {
  assert.equal(resolveWindsurfHome({}, "/home/tester"), path.join("/home/tester", ".codeium", "windsurf"));
  assert.equal(resolveWindsurfHome({ WINDSURF_HOME: "/opt/ws" }, "/home/tester"), path.resolve("/opt/ws"));
  assert.equal(resolveWindsurfHome({ CODEIUM_HOME: "/opt/codeium" }, "/home/tester"), path.resolve("/opt/codeium"));
});

test("an absent editor reports not-installed and claims no capability", () => {
  const environment = buildWindsurfEnvironment({ platform: "win32", homedir: "C:\\Users\\tester", env: winEnv, stateRoot: "C:\\work" });
  assert.equal(environment.ide.detected, false);
  assert.equal(environment.blocker?.kind, "not-installed");
  assert.equal(environment.capabilities.maturity, "stub");
  assert.equal(environment.capabilities.canDeliverPrompt, false);
  assert.equal(environment.capabilities.canListSessions, false);
  assert.equal(environment.capabilities.canReadSessions, false);
  assert.equal(environment.capabilities.canCreateSession, false);
  assert.equal(environment.capabilities.canResumeSession, false);
  assert.equal(environment.capabilities.canOpenIde, false);
  assert.equal(environment.capabilities.handoffOnly, true);
  assert.ok(environment.warnings.some(warning => warning.includes("占位级（stub）")));
  assert.ok(environment.warnings.some(warning => warning.includes("未检测到 Windsurf 编辑器")));
});

test("user data without a launcher keeps the handoff possible but flags the missing program", () => {
  const environment = buildWindsurfEnvironment({
    platform: "win32",
    homedir: "C:\\Users\\tester",
    env: winEnv,
    userDataDirs: ["C:\\Users\\tester\\AppData\\Roaming\\Windsurf"]
  });
  assert.equal(environment.ide.detected, true);
  // The handoff itself is not blocked: the shell:AppsFolder fallback and a manual
  // launch can still reach the editor. Only the prompt channel stays closed.
  assert.equal(environment.blocker, null);
  assert.equal(environment.capabilities.canDeliverPrompt, false);
  assert.ok(environment.warnings.some(warning => warning.includes("没有找到主程序")));
});

test("a detected editor enables opening only, never a prompt path", () => {
  const environment = buildWindsurfEnvironment({
    platform: "win32",
    homedir: "C:\\Users\\tester",
    env: winEnv,
    executables: ["C:\\Users\\tester\\AppData\\Local\\Programs\\Windsurf\\Windsurf.exe"],
    stateRoot: "C:\\work"
  });
  assert.equal(environment.ide.detected, true);
  assert.equal(environment.blocker, null);
  assert.equal(environment.capabilities.canOpenIde, true);
  assert.equal(environment.capabilities.canDeliverPrompt, false);
  assert.deepEqual(environment.ide.executables, ["C:\\Users\\tester\\AppData\\Local\\Programs\\Windsurf\\Windsurf.exe"]);
});

test("clipboard support is declared per platform and its absence is a warning", () => {
  const mac = buildWindsurfEnvironment({ platform: "darwin", homedir: "/Users/tester", executables: ["/Applications/Windsurf.app/Contents/MacOS/Windsurf"] });
  assert.equal(mac.capabilities.canCopyPrompt, true);
  const linux = buildWindsurfEnvironment({ platform: "linux", homedir: "/home/tester", executables: ["/usr/share/windsurf/Windsurf"] });
  assert.equal(linux.capabilities.canCopyPrompt, false);
  assert.ok(linux.warnings.some(warning => warning.includes("剪贴板写入未实现")));
});

test("observed Cascade evidence is reported as counts, never as an addressable session", () => {
  const environment = buildWindsurfEnvironment({
    platform: "win32",
    homedir: "C:\\Users\\tester",
    env: winEnv,
    executables: ["C:\\Program Files\\Windsurf\\Windsurf.exe"],
    cascadeHistoryEntries: 7,
    cascadeHistoryUpdatedAt: "2026-12-09T00:00:00.000Z",
    transcriptCount: 2,
    hooksConfigured: true,
    mcpConfigured: true
  });
  assert.equal(environment.codeium.cascadeHistoryEntries, 7);
  assert.equal(environment.codeium.transcriptCount, 2);
  assert.ok(environment.warnings.some(warning => warning.includes("只统计数量")));
  assert.ok(environment.warnings.some(warning => warning.includes("不能把 prompt 注入 Cascade")));
  assert.ok(environment.warnings.some(warning => warning.includes("不是 RabiRoute 向 Cascade 投递消息的通道")));
  // The capability surface stays closed no matter how much local evidence exists.
  assert.equal(environment.capabilities.canListSessions, false);
  assert.equal(environment.capabilities.canDeliverPrompt, false);
});

test("hook and transcript folders resolve to the documented locations", () => {
  const environment = buildWindsurfEnvironment({ platform: "win32", homedir: "C:\\Users\\tester", env: winEnv });
  assert.equal(environment.codeium.windsurfHome, path.join("C:\\Users\\tester", ".codeium", "windsurf"));
  assert.equal(environment.codeium.hooksConfigPath, path.join("C:\\Users\\tester", ".codeium", "windsurf", "hooks.json"));
  assert.equal(environment.codeium.mcpConfigPath, path.join("C:\\Users\\tester", ".codeium", "windsurf", "mcp_config.json"));
  assert.equal(environment.codeium.transcriptsDir, path.join("C:\\Users\\tester", ".windsurf", "transcripts"));
});

test("failure classification is actionable for every documented class", () => {
  assert.equal(classifyWindsurfFailure({ code: "not-installed" }).kind, "not-installed");
  assert.equal(classifyWindsurfFailure({ code: "no-injection-entry" }).kind, "no-injection-entry");
  assert.equal(classifyWindsurfFailure({ code: "workspace-missing", message: "工作目录不存在：C:\\nope" }).kind, "workspace-missing");
  assert.equal(classifyWindsurfFailure({ code: "clipboard-unavailable" }).kind, "clipboard-unavailable");
  assert.equal(classifyWindsurfFailure({ timedOut: true }).kind, "open-failed");
  assert.ok(classifyWindsurfFailure({ timedOut: true }).message.includes("超时"));
  assert.ok(classifyWindsurfFailure({ code: "workspace-missing" }).message.includes("工作目录"));
});
