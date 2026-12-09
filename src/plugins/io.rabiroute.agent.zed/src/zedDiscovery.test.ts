import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import {
  buildZedEnvironment,
  classifyZedFailure,
  isZedCliExecutable,
  parseZedAgentServers,
  resolveZedConfigDir,
  resolveZedDataDir,
  stripJsonComments,
  zedAppExecutableCandidates,
  zedCliExecutableCandidates,
  zedInstallDirectories,
  zedUserDataDirectories
} from "./zedDiscovery.js";

/**
 * These cases pin the honest degradation of a documentation-only adapter: Zed is the
 * ACP *client* — it spawns agent sub-processes and owns every Agent Panel thread — so
 * the environment builder must never advertise a delivery or session capability,
 * whatever it finds on disk.
 */

const winEnv = {
  LOCALAPPDATA: "C:\\Users\\tester\\AppData\\Local",
  APPDATA: "C:\\Users\\tester\\AppData\\Roaming",
  ProgramFiles: "C:\\Program Files",
  "ProgramFiles(x86)": "C:\\Program Files (x86)"
} as const;

test("Windows install folders follow the per-user Inno Setup default and the machine-wide one", () => {
  const installs = zedInstallDirectories(winEnv, "win32", "C:\\Users\\tester").map(item => item.replace(/\//g, "\\"));
  assert.ok(installs.includes("C:\\Users\\tester\\AppData\\Local\\Programs\\Zed"));
  assert.ok(installs.includes("C:\\Program Files\\Zed"));
  const cli = zedCliExecutableCandidates(installs, "win32").map(item => item.replace(/\//g, "\\"));
  // The installer moves `cli.exe` to `<install>\bin\zed.exe`.
  assert.ok(cli.includes("C:\\Users\\tester\\AppData\\Local\\Programs\\Zed\\bin\\zed.exe"));
  const app = zedAppExecutableCandidates(installs, "win32").map(item => item.replace(/\//g, "\\"));
  assert.ok(app.includes("C:\\Users\\tester\\AppData\\Local\\Programs\\Zed\\Zed.exe"));
});

test("macOS and Linux candidates use the documented CLI names", () => {
  const mac = zedInstallDirectories({}, "darwin", "/Users/tester");
  assert.deepEqual(mac.slice(0, 1), ["/Applications/Zed.app"]);
  const macCli = zedCliExecutableCandidates(["/Applications/Zed.app"], "darwin");
  assert.ok(macCli.some(item => item.endsWith(path.join("Contents", "MacOS", "cli"))));
  const linuxCli = zedCliExecutableCandidates(["/opt/zed"], "linux");
  assert.ok(linuxCli.some(item => item.endsWith(path.join("bin", "zed"))));
  assert.ok(linuxCli.some(item => item.endsWith(path.join("bin", "zeditor"))));
});

test("config and data directories match upstream crates/paths for every platform", () => {
  assert.equal(resolveZedConfigDir(winEnv, "win32", "C:\\Users\\tester"), path.join("C:\\Users\\tester", "AppData", "Roaming", "Zed"));
  assert.equal(resolveZedDataDir(winEnv, "win32", "C:\\Users\\tester"), path.join("C:\\Users\\tester", "AppData", "Local", "Zed"));
  assert.equal(resolveZedConfigDir({}, "darwin", "/Users/tester"), path.join("/Users/tester", ".config", "zed"));
  assert.equal(resolveZedDataDir({}, "darwin", "/Users/tester"), path.join("/Users/tester", "Library", "Application Support", "Zed"));
  assert.equal(resolveZedDataDir({}, "linux", "/home/tester"), path.join("/home/tester", ".local", "share", "zed"));
  assert.equal(resolveZedConfigDir({ XDG_CONFIG_HOME: "/opt/cfg" }, "linux", "/home/tester"), path.resolve("/opt/cfg", "zed"));
  assert.equal(resolveZedDataDir({ ZED_USER_DATA_DIR: "/opt/zed-data" }, "linux", "/home/tester"), path.resolve("/opt/zed-data"));
  assert.ok(zedUserDataDirectories(winEnv, "win32", "C:\\Users\\tester").includes(path.join("C:\\Users\\tester", "AppData", "Local", "Zed")));
});

test("an absent editor reports not-installed and claims no ACP injection path", () => {
  const environment = buildZedEnvironment({ platform: "win32", homedir: "C:\\Users\\tester", env: winEnv, stateRoot: "C:\\work" });
  assert.equal(environment.editor.detected, false);
  assert.equal(environment.cli.detected, false);
  assert.equal(environment.blocker?.kind, "not-installed");
  assert.equal(environment.capabilities.maturity, "stub");
  assert.equal(environment.capabilities.canDeliverPrompt, false);
  assert.equal(environment.capabilities.canListSessions, false);
  assert.equal(environment.capabilities.canReadSessions, false);
  assert.equal(environment.capabilities.canCreateSession, false);
  assert.equal(environment.capabilities.canResumeSession, false);
  assert.equal(environment.capabilities.canOpenEditor, false);
  assert.equal(environment.capabilities.handoffOnly, true);
  assert.equal(environment.capabilities.acpRole, "client");
  assert.equal(environment.capabilities.acceptsExternalInjection, false);
  assert.ok(environment.warnings.some(warning => warning.includes("占位级（stub）")));
  assert.ok(environment.warnings.some(warning => warning.includes("未检测到 Zed")));
});

test("a detected CLI enables opening and carries the documented version", () => {
  const cli = "C:\\Users\\tester\\AppData\\Local\\Programs\\Zed\\bin\\zed.exe";
  const environment = buildZedEnvironment({
    platform: "win32",
    homedir: "C:\\Users\\tester",
    env: winEnv,
    cliExecutables: [cli],
    cliVersion: "zed 1.5.0",
    stateRoot: "C:\\work"
  });
  assert.equal(environment.cli.detected, true);
  assert.equal(environment.editor.detected, true);
  assert.equal(environment.blocker, null);
  assert.equal(environment.capabilities.canOpenEditor, true);
  assert.equal(environment.capabilities.canDeliverPrompt, false);
  assert.equal(environment.capabilities.acceptsExternalInjection, false);
  assert.equal(environment.cli.version, "zed 1.5.0");
  assert.deepEqual(environment.cli.executables, [cli]);
  assert.ok(!environment.warnings.some(warning => warning.includes("无法传入工作目录参数")));
});

test("the GUI binary alone keeps the handoff possible but flags the missing CLI", () => {
  const app = "C:\\Users\\tester\\AppData\\Local\\Programs\\Zed\\Zed.exe";
  const environment = buildZedEnvironment({
    platform: "win32",
    homedir: "C:\\Users\\tester",
    env: winEnv,
    appExecutables: [app]
  });
  assert.equal(environment.editor.detected, true);
  assert.equal(environment.cli.detected, false);
  // The handoff is not blocked: the GUI and the shell fallback can still reach the editor.
  assert.equal(environment.blocker, null);
  assert.equal(environment.capabilities.canOpenEditor, true);
  assert.equal(environment.capabilities.canDeliverPrompt, false);
  assert.ok(environment.warnings.some(warning => warning.includes("无法传入工作目录参数")));
});

test("a PATH launcher without an installed binary keeps the handoff alive", () => {
  const environment = buildZedEnvironment({
    platform: "linux",
    homedir: "/home/tester",
    cliExecutables: ["/usr/local/bin/zed"],
    pathLauncher: "/usr/local/bin/zed"
  });
  assert.equal(environment.editor.detected, true);
  assert.equal(environment.blocker, null);
  assert.ok(environment.warnings.some(warning => warning.includes("未能读取 `zed --version`")));
});

test("clipboard support is declared per platform and its absence is a warning", () => {
  const mac = buildZedEnvironment({ platform: "darwin", homedir: "/Users/tester", cliExecutables: ["/usr/local/bin/zed"] });
  assert.equal(mac.capabilities.canCopyPrompt, true);
  const linux = buildZedEnvironment({ platform: "linux", homedir: "/home/tester", cliExecutables: ["/usr/local/bin/zed"] });
  assert.equal(linux.capabilities.canCopyPrompt, false);
  assert.ok(linux.warnings.some(warning => warning.includes("剪贴板写入未实现")));
});

test("settings comments are stripped without touching string contents", () => {
  const text = '{\n  // a line comment\n  "theme": "https://example.com//not-a-comment",\n  /* block */ "tab_size": 2\n}';
  assert.deepEqual(JSON.parse(stripJsonComments(text)), { theme: "https://example.com//not-a-comment", tab_size: 2 });
  assert.equal(stripJsonComments('{"a":"//keep"}'), '{"a":"//keep"}');
  assert.equal(stripJsonComments('{"a":"\\"//keep"}'), '{"a":"\\"//keep"}');
});

test("agent_servers ids are reported without commands or env blocks", () => {
  const settingsText = JSON.stringify({
    agent_servers: {
      Claude: { type: "registry" },
      "my-agent": { type: "custom", command: "node", args: ["agent.js", "--acp"], env: { OPENAI_API_KEY: "sk-secret" } }
    }
  });
  const servers = parseZedAgentServers(settingsText);
  assert.equal(servers.readable, true);
  assert.equal(servers.configured, true);
  assert.deepEqual([...servers.ids], ["Claude", "my-agent"]);
  assert.deepEqual([...servers.customIds], ["my-agent"]);
  assert.equal(JSON.stringify(servers).includes("sk-secret"), false);
  assert.equal(JSON.stringify(servers).includes("agent.js"), false);
});

test("missing, unparsable and empty settings are distinguished", () => {
  assert.deepEqual(parseZedAgentServers(undefined), { settingsFileExists: false, readable: false, configured: false, ids: [], customIds: [] });
  const broken = parseZedAgentServers("{ not json");
  assert.equal(broken.settingsFileExists, true);
  assert.equal(broken.readable, false);
  const empty = parseZedAgentServers('{"theme":"One Dark"}');
  assert.equal(empty.readable, true);
  assert.equal(empty.configured, false);
  assert.deepEqual([...empty.ids], []);
});

test("observed local evidence is reported as counts, never as an addressable thread", () => {
  const environment = buildZedEnvironment({
    platform: "win32",
    homedir: "C:\\Users\\tester",
    env: winEnv,
    cliExecutables: ["C:\\Users\\tester\\AppData\\Local\\Programs\\Zed\\bin\\zed.exe"],
    databaseFiles: 3,
    databaseUpdatedAt: "2026-12-09T00:00:00.000Z",
    externalAgentEntries: 2,
    settingsText: JSON.stringify({ agent_servers: { Codex: { type: "registry" } } })
  });
  assert.equal(environment.layout.databaseFiles, 3);
  assert.equal(environment.layout.externalAgentEntries, 2);
  assert.equal(environment.agentServers.configured, true);
  assert.ok(environment.warnings.some(warning => warning.includes("只统计文件数量")));
  assert.ok(environment.warnings.some(warning => warning.includes("方向是 Zed → Agent")));
  assert.ok(environment.warnings.some(warning => warning.includes("由 Zed 启动和管理")));
  // The capability surface stays closed no matter how much local evidence exists.
  assert.equal(environment.capabilities.canListSessions, false);
  assert.equal(environment.capabilities.canDeliverPrompt, false);
});

test("documented layout paths resolve inside the config and data directories", () => {
  const environment = buildZedEnvironment({ platform: "win32", homedir: "C:\\Users\\tester", env: winEnv });
  assert.equal(environment.layout.configDir, path.join("C:\\Users\\tester", "AppData", "Roaming", "Zed"));
  assert.equal(environment.layout.settingsFile, path.join("C:\\Users\\tester", "AppData", "Roaming", "Zed", "settings.json"));
  assert.equal(environment.layout.dataDir, path.join("C:\\Users\\tester", "AppData", "Local", "Zed"));
  assert.equal(environment.layout.databaseDir, path.join("C:\\Users\\tester", "AppData", "Local", "Zed", "db"));
  assert.equal(environment.layout.externalAgentsDir, path.join("C:\\Users\\tester", "AppData", "Local", "Zed", "external_agents"));
  assert.equal(environment.layout.logFile, path.join("C:\\Users\\tester", "AppData", "Local", "Zed", "logs", "Zed.log"));
  const mac = buildZedEnvironment({ platform: "darwin", homedir: "/Users/tester" });
  assert.equal(mac.layout.logFile, path.join("/Users/tester", "Library", "Logs", "Zed", "Zed.log"));
});

test("only the CLI binary counts as a CLI entry, never the GUI binary", () => {
  assert.equal(isZedCliExecutable("C:\\Programs\\Zed\\bin\\zed.exe", "win32"), true);
  assert.equal(isZedCliExecutable("C:\\Programs\\Zed\\Zed.exe", "win32"), false);
  // The two Windows names differ only by case; the shipped directory decides.
  assert.equal(isZedCliExecutable("C:\\Programs\\Zed\\BIN\\ZED.EXE", "win32"), true);
  assert.equal(isZedCliExecutable("C:\\Programs\\Zed\\cli.exe", "win32"), true);
  assert.equal(isZedCliExecutable("/usr/local/bin/zed", "linux"), true);
  assert.equal(isZedCliExecutable("/usr/bin/zeditor", "linux"), true);
  assert.equal(isZedCliExecutable("/Applications/Zed.app/Contents/MacOS/cli", "darwin"), true);
  assert.equal(isZedCliExecutable("", "linux"), false);
});

test("failure classification is actionable for every documented class", () => {
  assert.equal(classifyZedFailure({ code: "not-installed" }).kind, "not-installed");
  assert.equal(classifyZedFailure({ code: "cli-missing" }).kind, "cli-missing");
  assert.equal(classifyZedFailure({ code: "no-injection-entry" }).kind, "no-injection-entry");
  assert.equal(classifyZedFailure({ code: "clipboard-unavailable" }).kind, "clipboard-unavailable");
  assert.equal(classifyZedFailure({ code: "workspace-missing", message: "工作目录不存在：C:\\nope" }).kind, "workspace-missing");
  assert.equal(classifyZedFailure({ timedOut: true }).kind, "open-failed");
  assert.ok(classifyZedFailure({ timedOut: true }).message.includes("超时"));
  assert.ok(classifyZedFailure({ code: "cli-missing" }).message.includes("zed"));
  assert.ok(classifyZedFailure({ code: "no-injection-entry" }).message.includes("ACP 客户端"));
});
