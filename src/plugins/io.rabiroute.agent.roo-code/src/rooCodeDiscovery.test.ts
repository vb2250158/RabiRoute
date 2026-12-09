import assert from "node:assert/strict";
import test from "node:test";
import path from "node:path";
import {
  buildRooCodeEnvironment,
  classifyRooCodeFailure,
  readCustomStoragePath,
  readRooCodeCliSettings,
  resolveRooCodeCliTasksDir,
  rooCodeEditorDataRoots,
  rooCodeManualCommands,
  rooCodePlatformId,
  rooCodeProvider,
  rooCodeProviderEnvVar,
  type RooCodeDiscoveryFacts
} from "./rooCodeDiscovery.js";

const HOME = "C:\\Users\\tester";

function base(overrides: RooCodeDiscoveryFacts = {}): RooCodeDiscoveryFacts {
  return { platform: "win32", arch: "x64", homedir: HOME, env: {}, nodeVersion: "24.1.0", ...overrides };
}

test("平台识别只承认官方发布过的三个 tarball", () => {
  assert.equal(rooCodePlatformId("darwin", "arm64"), "darwin-arm64");
  assert.equal(rooCodePlatformId("linux", "x64"), "linux-x64");
  assert.equal(rooCodePlatformId("linux", "arm64"), "linux-arm64");
  assert.equal(rooCodePlatformId("win32", "x64"), "");
  assert.equal(rooCodePlatformId("darwin", "x64"), "");
});

test("Windows 无 CLI 时：platform-unsupported、runtimeMaturity=stub、不可投递", () => {
  const environment = buildRooCodeEnvironment(base());
  assert.equal(environment.cli.detected, false);
  assert.equal(environment.capabilities.canDeliver, false);
  assert.equal(environment.capabilities.runtimeMaturity, "stub");
  assert.equal(environment.capabilities.cliPlatformSupported, false);
  assert.equal(environment.blocker?.kind, "platform-unsupported");
  assert.ok(environment.warnings.some(item => item.includes("darwin-arm64 / linux-arm64 / linux-x64")));
});

test("Linux 上检测到 CLI 且有密钥：experimental、可投递、凭据按 provider 环境变量判定", () => {
  const environment = buildRooCodeEnvironment(base({
    platform: "linux",
    arch: "x64",
    pathBin: "/usr/local/bin/roo",
    cliVersion: "0.1.17",
    cliIdentityConfirmed: true,
    env: { OPENROUTER_API_KEY: "sk-or-test" }
  }));
  assert.equal(environment.cli.detected, true);
  assert.equal(environment.cli.binSource, "path");
  assert.equal(environment.cli.version, "0.1.17");
  assert.equal(environment.capabilities.canDeliver, true);
  assert.equal(environment.capabilities.runtimeMaturity, "experimental");
  assert.equal(environment.capabilities.canListAllSessions, false);
  assert.equal(environment.capabilities.extensionIsViewEntryOnly, true);
  assert.equal(environment.auth.loggedIn, true);
  assert.equal(environment.auth.envVar, "OPENROUTER_API_KEY");
  assert.equal(environment.blocker, null);
});

test("同名但不是 Roo Code 的 roo 会被拒绝（npm 上的 roo-cli 陷阱）", () => {
  const environment = buildRooCodeEnvironment(base({
    platform: "linux",
    arch: "x64",
    pathBin: "/usr/bin/roo",
    cliVersion: "0.2.17",
    cliHelpText: "Usage: roo [options]  # roo.land database tooling",
    cliIdentityConfirmed: false
  }));
  assert.equal(environment.cli.detected, false);
  assert.equal(environment.cli.identityConfirmed, false);
  assert.equal(environment.auth.loggedIn, false);
  assert.ok(environment.warnings.some(item => item.includes("roo-cli")));
});

test("ROO_BIN 与安装脚本路径都可作为 CLI 来源，Route 优先", () => {
  const fromEnv = buildRooCodeEnvironment(base({
    platform: "linux",
    arch: "x64",
    pathBin: "/usr/local/bin/roo",
    env: { ROO_BIN: "/opt/roo/bin/roo" },
    cliIdentityConfirmed: true
  }));
  assert.equal(fromEnv.cli.bin, "/opt/roo/bin/roo");
  assert.equal(fromEnv.cli.binSource, "env");

  const fromRoute = buildRooCodeEnvironment(base({
    platform: "linux",
    arch: "x64",
    routeBin: "/custom/roo",
    env: { ROO_BIN: "/opt/roo/bin/roo" },
    cliIdentityConfirmed: true
  }));
  assert.equal(fromRoute.cli.bin, "/custom/roo");
  assert.equal(fromRoute.cli.binSource, "route");

  const fromInstaller = buildRooCodeEnvironment(base({
    platform: "linux",
    arch: "x64",
    installerBin: "/home/tester/.local/bin/roo",
    cliIdentityConfirmed: true
  }));
  assert.equal(fromInstaller.cli.binSource, "installer");
});

test("CLI 已装但缺密钥：可投递标记仍为真，凭据状态为未配置并给出变量名", () => {
  const environment = buildRooCodeEnvironment(base({
    platform: "linux",
    arch: "x64",
    pathBin: "/usr/local/bin/roo",
    cliIdentityConfirmed: true,
    env: { ROO_PROVIDER: "anthropic" }
  }));
  assert.equal(environment.capabilities.canDeliver, true);
  assert.equal(environment.auth.loggedIn, false);
  assert.equal(environment.auth.provider, "anthropic");
  assert.equal(environment.auth.envVar, "ANTHROPIC_API_KEY");
  assert.ok(environment.auth.detail.includes("ANTHROPIC_API_KEY"));
  assert.ok(environment.warnings.some(item => item.includes("ANTHROPIC_API_KEY")));
});

test("未知 provider 回落到 CLI 默认 openrouter", () => {
  assert.equal(rooCodeProvider({ ROO_PROVIDER: "not-a-provider" }), "openrouter");
  assert.equal(rooCodeProvider({ ROO_PROVIDER: "gemini" }), "gemini");
  assert.equal(rooCodeProviderEnvVar("gemini"), "GOOGLE_API_KEY");
});

test("Node 低于 20 时给出可行动警告", () => {
  const environment = buildRooCodeEnvironment(base({
    platform: "linux",
    arch: "x64",
    pathBin: "/usr/local/bin/roo",
    cliIdentityConfirmed: true,
    nodeVersion: "18.19.0"
  }));
  assert.equal(environment.nodeSupported, false);
  assert.ok(environment.warnings.some(item => item.includes("Node.js 20+")));
});

test("扩展只作为查看入口：任务目录与 CLI 任务存储分开统计", () => {
  const environment = buildRooCodeEnvironment(base({
    extensionDirs: [path.join(HOME, ".vscode", "extensions", "RooVeterinaryInc.roo-cline-3.53.0")],
    editors: ["C:\\Users\\tester\\AppData\\Roaming\\Code\\User\\globalStorage\\rooveterinaryinc.roo-cline"],
    taskDirs: ["C:\\Users\\tester\\AppData\\Roaming\\Code\\User\\globalStorage\\rooveterinaryinc.roo-cline\\tasks"],
    customStoragePaths: ["D:\\roo-store"],
    taskCount: 3
  }));
  assert.equal(environment.extension.detected, true);
  assert.equal(environment.extension.taskCount, 3);
  assert.equal(environment.capabilities.canOpenIde, true);
  assert.equal(environment.capabilities.canDeliver, false);
  assert.equal(environment.capabilities.extensionIsViewEntryOnly, true);
  assert.ok(environment.warnings.some(item => item.includes("扩展只作为查看入口")));
  assert.ok(environment.warnings.some(item => item.includes("3 个任务")));
});

test("编辑器数据根按平台拼装，含全部受支持编辑器", () => {
  const winRoots = rooCodeEditorDataRoots({ APPDATA: "C:\\Users\\tester\\AppData\\Roaming" }, "win32", HOME);
  assert.ok(winRoots.some(root => root.endsWith(path.join("Code", "User", "globalStorage", "rooveterinaryinc.roo-cline"))));
  assert.ok(winRoots.some(root => root.includes("Cursor")));
  const linuxRoots = rooCodeEditorDataRoots({}, "linux", "/home/tester");
  assert.ok(linuxRoots.every(root => root.startsWith("/home/tester/.config")));
});

test("CLI 任务存储默认在 vscode-shim 数据根，可用 ROO_CLI_TASKS_DIR 覆盖", () => {
  assert.equal(
    resolveRooCodeCliTasksDir({}, HOME),
    path.join(HOME, ".vscode-mock", "global-storage", "tasks")
  );
  assert.equal(resolveRooCodeCliTasksDir({ ROO_CLI_TASKS_DIR: "/tmp/tasks" }, HOME), path.resolve("/tmp/tasks"));
});

test("customStoragePath 从 settings.json 文本里按 key 提取，忽略注释与转义", () => {
  assert.equal(readCustomStoragePath('{ // 用户注释\n "roo-cline.customStoragePath": "C:/custom/store" }'), "C:/custom/store");
  assert.equal(readCustomStoragePath('{"roo-cline.customStoragePath": "C:\\\\roo\\\\store"}'), "C:\\roo\\store");
  assert.equal(readCustomStoragePath('{"roo-cline.otherSetting": "/x"}'), "");
  assert.equal(readCustomStoragePath(""), "");
});

test("cli-settings.json 只读取 provider/model/mode，不解析凭据", () => {
  assert.deepEqual(
    readRooCodeCliSettings(JSON.stringify({ provider: "anthropic", model: "claude-opus-4.6", mode: "architect", oneshot: true })),
    { provider: "anthropic", model: "claude-opus-4.6", mode: "architect" }
  );
  assert.deepEqual(readRooCodeCliSettings("not json"), { provider: "", model: "", mode: "" });
  assert.deepEqual(readRooCodeCliSettings(""), { provider: "", model: "", mode: "" });
});

test("失败分类覆盖 CLI 原文错误，未识别错误不冒充成功", () => {
  assert.equal(classifyRooCodeFailure({ message: "Extension bundle not found at: /x" }).kind, "extension-bundle-missing");
  assert.equal(classifyRooCodeFailure({ message: "Error: No API key provided. Use --api-key or set the appropriate environment variable." }).kind, "no-api-key");
  assert.equal(classifyRooCodeFailure({ message: "Session not found in current workspace: 018f7fc8-7c96-7f7c-98aa-2ec4ff7f6d87" }).kind, "session-not-found");
  assert.equal(classifyRooCodeFailure({ message: "Workspace path does not exist: /nope" }).kind, "workspace-missing");
  assert.equal(classifyRooCodeFailure({ timedOut: true }).kind, "timeout");
  assert.equal(classifyRooCodeFailure({ code: "platform-unsupported" }).kind, "platform-unsupported");
  assert.equal(classifyRooCodeFailure({}).kind, "exec-failed");
});

test("可复制的官方命令与实例路径无关，且包含续接与列表形式", () => {
  const commands = rooCodeManualCommands();
  assert.ok(commands.install.includes("apps/cli/install.sh"));
  assert.ok(commands.resumeStream.includes("--stdin-prompt-stream"));
  assert.ok(commands.listSessions.includes("list sessions"));
  assert.equal(Object.values(commands).every(value => typeof value === "string" && value.length > 0), true);
});
