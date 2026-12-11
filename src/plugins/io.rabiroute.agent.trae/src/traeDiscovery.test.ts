import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  buildTraeEnvironment,
  resolveTraeHome,
  traeProjectPathsFromConfig,
  type TraeEnvironment
} from "./traeDiscovery.js";

const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const windows = { platform: "win32" as const, homedir: "C:\\Users\\tester" };
const installedDir = "C:\\Users\\tester\\AppData\\Local\\Programs\\TraeCLI\\bin";
const stateDir = "C:\\Users\\tester\\AppData\\Local\\TraeCLI";
const baseEnv = {
  LOCALAPPDATA: "C:\\Users\\tester\\AppData\\Local",
  APPDATA: "C:\\Users\\tester\\AppData\\Roaming"
};

function build(overrides: Parameters<typeof buildTraeEnvironment>[0]): TraeEnvironment {
  return buildTraeEnvironment({ ...windows, env: baseEnv, cwd: "C:\\work\\route", stateRoot: "C:\\work\\route", ...overrides });
}

/** Path 1: neither TraeCode CLI nor Trae IDE exists on this machine. */
test("未安装：扫描结构完整，能力降级为 stub 且不伪造任何会话", () => {
  const environment = build({});
  assert.equal(environment.cli.detected, false);
  assert.equal(environment.cli.bin, "");
  assert.equal(environment.cli.binSource, "none");
  assert.equal(environment.ide.detected, false);
  assert.equal(environment.auth.required, true);
  assert.equal(environment.auth.loggedIn, false);
  assert.equal(environment.auth.source, "none");
  assert.equal(environment.capabilities.canDeliver, false);
  assert.equal(environment.capabilities.ready, false);
  assert.equal(environment.capabilities.canOpenIde, false);
  assert.equal(environment.capabilities.runtimeMaturity, "stub");
  assert.equal(environment.capabilities.canListSessions, false);
  assert.equal(environment.capabilities.canCreateSession, false);
  assert.equal(environment.capabilities.canResumeSession, false);
  assert.equal(environment.capabilities.ideIsViewEntryOnly, true);
  assert.ok(environment.warnings.some(warning => warning.includes("未检测到 TraeCode CLI")));
  assert.ok(environment.warnings.some(warning => warning.includes("没有可编程投递入口")));
  assert.ok(environment.warnings.some(warning => warning.includes("traecli acp serve")));
  assert.equal(environment.traeHome, "C:\\Users\\tester\\.trae");
  assert.equal(environment.configPath, "C:\\Users\\tester\\.trae\\traecli.toml");
  assert.equal(environment.stateDir, stateDir);
});

/** Path 2: Trae IDE installed, no CLI. Only the view entry exists. */
test("仅 IDE：可打开 IDE，但明确没有可编程投递入口", () => {
  const environment = build({
    ideExecutables: [path.join("C:\\Users\\tester\\AppData\\Local\\Programs\\Trae", "TRAE.exe")],
    ideUserDataDirs: ["C:\\Users\\tester\\AppData\\Roaming\\Trae"]
  });
  assert.equal(environment.ide.detected, true);
  assert.deepEqual([...environment.ide.executables], [path.join("C:\\Users\\tester\\AppData\\Local\\Programs\\Trae", "TRAE.exe")]);
  assert.equal(environment.cli.detected, false);
  assert.equal(environment.capabilities.canDeliver, false);
  assert.equal(environment.capabilities.canOpenIde, true);
  assert.equal(environment.capabilities.ideIsViewEntryOnly, true);
  assert.equal(environment.capabilities.runtimeMaturity, "stub");
  assert.ok(environment.warnings.some(warning => warning.includes("只能打开 IDE 人工接力")));
  assert.ok(environment.warnings.some(warning => warning.includes("Trae IDE 只作为查看入口")));
});

/** Path 3: IDE + TraeCode CLI, logged in through `traecli login status`. */
test("IDE + CLI：以安装目录原生可执行文件投递，声明 experimental 且仍无会话能力", () => {
  const environment = build({
    nativeExeExists: true,
    launcherExists: true,
    stateVersion: "2.1.3\n",
    loginStatusProbe: { checked: true, loggedIn: true, output: "Logged in as tester" },
    ideExecutables: ["C:\\Program Files\\Trae\\TRAE.exe"],
    ideUserDataDirs: [],
    configText: "[projects.\"C:\\\\work\\\\repo-a\"]\ntrust_level = \"trusted\"\n"
  });
  assert.equal(environment.cli.detected, true);
  assert.equal(environment.cli.bin, path.join(installedDir, "traex.exe"));
  assert.equal(environment.cli.binSource, "install-dir");
  assert.equal(environment.cli.version, "2.1.3");
  assert.equal(environment.cli.versionSource, "state-file");
  assert.equal(environment.auth.loggedIn, true);
  assert.equal(environment.auth.source, "login-status");
  assert.equal(environment.capabilities.canDeliver, true);
  assert.equal(environment.capabilities.ready, true);
  assert.equal(environment.capabilities.runtimeMaturity, "experimental");
  assert.equal(environment.capabilities.canListSessions, false);
  assert.equal(environment.capabilities.ideIsViewEntryOnly, true);
  assert.deepEqual([...environment.projectPaths], ["C:\\work\\repo-a", "C:\\work\\route"]);
  assert.ok(environment.warnings.every(warning => !warning.includes("未检测到 TraeCode CLI")));
  assert.ok(environment.warnings.some(warning => warning.includes("traecli acp serve")));
});

/** Path 4: the honest degradation rule — package maturity stays experimental, runtime drops to stub. */
test("stub 降级：包内 manifest 为 experimental，但运行时能力降级为 stub 并可被逐项核对", () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(packageRoot, "agent-adapter.json"), "utf8")) as {
    manifest: { maturity: string; capabilities: Record<string, unknown> };
    sessionBinding: Record<string, string>;
  };
  assert.equal(manifest.manifest.maturity, "experimental");
  assert.deepEqual(manifest.manifest.capabilities, { sessionOperations: {}, managedTasks: { agentThreads: true } });
  assert.deepEqual(manifest.sessionBinding, {});

  const degraded = build({ ideExecutables: ["C:\\Program Files\\Trae\\TRAE.exe"] });
  assert.equal(degraded.capabilities.runtimeMaturity, "stub");
  assert.equal(degraded.capabilities.canDeliver, false);
  assert.equal(degraded.capabilities.ready, false);
  assert.ok(degraded.warnings.some(warning => warning.includes("本适配器尚未在本机完成真实端到端烟测")));
  assert.ok(degraded.warnings.length >= 6);
});

test("CLI 已安装但未确认登录：保持 experimental，并给出可行动的登录说明", () => {
  const environment = build({ nativeExeExists: true });
  assert.equal(environment.cli.detected, true);
  assert.equal(environment.capabilities.runtimeMaturity, "experimental");
  assert.equal(environment.capabilities.ready, false);
  assert.equal(environment.auth.source, "none");
  assert.ok(environment.auth.detail.includes("traecli login"));
  assert.ok(environment.warnings.some(warning => warning.includes("未确认登录")));
});

test("登录状态探针报告未登录时保留原文，便于用户自己判断", () => {
  const environment = build({
    nativeExeExists: true,
    loginStatusProbe: { checked: true, loggedIn: false, output: "Not logged in. Run traecli login." }
  });
  assert.equal(environment.auth.loggedIn, false);
  assert.equal(environment.auth.source, "login-status");
  assert.ok(environment.auth.detail.includes("Not logged in"));
});

test("PAT 环境变量只作为线索，不能冒充已登录", () => {
  const environment = build({ nativeExeExists: true, env: { ...baseEnv, TRAECLI_PERSONAL_ACCESS_TOKEN: "token-value" } });
  assert.equal(environment.auth.loggedIn, false);
  assert.equal(environment.auth.source, "pat-env");
  assert.ok(environment.auth.detail.includes("TRAECLI_PERSONAL_ACCESS_TOKEN"));
});

test("Route 指定的 CLI 路径优先，其次 TRAE_CLI_BIN 与安装目录", () => {
  const route = build({ routeBin: "D:\\tools\\traecli.exe" });
  assert.equal(route.cli.binSource, "route");
  assert.equal(route.cli.bin, "D:\\tools\\traecli.exe");
  const env = build({ routeBin: "", env: { ...baseEnv, TRAE_CLI_BIN: "E:\\bin\\traecli.exe" } });
  assert.equal(env.cli.binSource, "env");
  assert.equal(env.cli.bin, "E:\\bin\\traecli.exe");
  const fromPath = build({ pathBin: "C:\\Users\\tester\\AppData\\Local\\Programs\\TraeCLI\\bin\\traecli.cmd" });
  assert.equal(fromPath.cli.binSource, "path");
});

test("TRAE_HOME 覆盖默认 home，项目信任从 traecli.toml 读出", () => {
  assert.equal(resolveTraeHome({ TRAE_HOME: "D:\\portable\\trae" }, "C:\\Users\\tester"), "D:\\portable\\trae");
  assert.equal(resolveTraeHome({}, "C:\\Users\\tester"), path.join("C:\\Users\\tester", ".trae"));
  assert.deepEqual(traeProjectPathsFromConfig("[projects.\"C:\\\\a\"]\n[projects.\"C:\\\\b b\"]\n"), ["C:\\a", "C:\\b b"]);
  assert.deepEqual(traeProjectPathsFromConfig(""), []);
});
