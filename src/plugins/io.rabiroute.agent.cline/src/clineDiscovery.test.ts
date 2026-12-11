import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  buildClineEnvironment,
  npmGlobalBinCandidates,
  resolveClineDataDir,
  resolveClineHome,
  type ClineEnvironment
} from "./clineDiscovery.js";

const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const windows = { platform: "win32" as const, homedir: "C:\\Users\\tester" };
const baseEnv = {
  LOCALAPPDATA: "C:\\Users\\tester\\AppData\\Local",
  APPDATA: "C:\\Users\\tester\\AppData\\Roaming"
};
const extensionDir = "C:\\Users\\tester\\.vscode\\extensions\\saoudrizwan.claude-dev-3.50.0";
const taskDir = "C:\\Users\\tester\\AppData\\Roaming\\Code\\User\\globalStorage\\saoudrizwan.claude-dev\\tasks";
const npmBin = "C:\\Users\\tester\\AppData\\Roaming\\npm\\cline.cmd";

function build(overrides: Parameters<typeof buildClineEnvironment>[0]): ClineEnvironment {
  return buildClineEnvironment({ ...windows, env: baseEnv, ...overrides });
}

/** Path 1: neither the Cline CLI nor the VS Code extension exists on this machine. */
test("未安装：扫描结构完整，能力降级为 stub 且不伪造任何会话", () => {
  const environment = build({});
  assert.equal(environment.cli.detected, false);
  assert.equal(environment.cli.bin, "");
  assert.equal(environment.cli.binSource, "none");
  assert.equal(environment.extension.detected, false);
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
  assert.equal(environment.capabilities.extensionIsViewEntryOnly, true);
  assert.ok(environment.warnings.some(warning => warning.includes("未检测到 Cline CLI")));
  assert.ok(environment.warnings.some(warning => warning.includes("没有可编程投递入口")));
  assert.equal(environment.clineHome, "C:\\Users\\tester\\.cline");
  assert.equal(environment.dataDir, "C:\\Users\\tester\\.cline\\data");
  assert.equal(environment.sessionsDbPath, "C:\\Users\\tester\\.cline\\data\\db\\sessions.db");
  assert.equal(environment.providersPath, "C:\\Users\\tester\\.cline\\data\\settings\\providers.json");
});

/** Path 2: the extension is installed, the CLI is not. View entry only. */
test("仅扩展：可打开 IDE，但没有可编程投递入口，也不假装能续接扩展任务", () => {
  const environment = build({
    extensionDirs: [extensionDir],
    taskDirs: [taskDir],
    editors: ["C:\\Users\\tester\\AppData\\Roaming\\Code\\User\\globalStorage\\saoudrizwan.claude-dev"]
  });
  assert.equal(environment.extension.detected, true);
  assert.deepEqual([...environment.extension.extensionDirs], [extensionDir]);
  assert.deepEqual([...environment.extension.taskDirs], [taskDir]);
  assert.equal(environment.cli.detected, false);
  assert.equal(environment.capabilities.canDeliver, false);
  assert.equal(environment.capabilities.canOpenIde, true);
  assert.equal(environment.capabilities.canListSessions, false);
  assert.equal(environment.capabilities.canResumeSession, false);
  assert.equal(environment.capabilities.extensionIsViewEntryOnly, true);
  assert.equal(environment.capabilities.runtimeMaturity, "stub");
  assert.ok(environment.warnings.some(warning => warning.includes("只能打开 IDE 人工接力")));
  assert.ok(environment.warnings.some(warning => warning.includes("扩展只作为查看入口")));
  assert.ok(environment.warnings.some(warning => warning.includes("globalStorage/saoudrizwan.claude-dev/tasks")));
});

/** Path 3: extension + CLI with readable provider credentials. */
test("扩展 + CLI：声明 experimental，能力为可投递/可列会话/可续接", () => {
  const environment = build({
    npmGlobalBin: npmBin,
    cliVersion: "3.0.76",
    extensionDirs: [extensionDir],
    taskDirs: [taskDir],
    providersText: JSON.stringify({ anthropic: { apiKey: "sk-xyz", modelid: "claude-sonnet-4-6" } })
  });
  assert.equal(environment.cli.detected, true);
  assert.equal(environment.cli.bin, npmBin);
  assert.equal(environment.cli.binSource, "npm-global");
  assert.equal(environment.cli.version, "3.0.76");
  assert.equal(environment.cli.versionSource, "command");
  assert.equal(environment.auth.loggedIn, true);
  assert.equal(environment.auth.source, "providers-file");
  assert.equal(environment.capabilities.canDeliver, true);
  assert.equal(environment.capabilities.ready, true);
  assert.equal(environment.capabilities.canListSessions, true);
  assert.equal(environment.capabilities.canCreateSession, true);
  assert.equal(environment.capabilities.canResumeSession, true);
  assert.equal(environment.capabilities.canOpenIde, true);
  assert.equal(environment.capabilities.runtimeMaturity, "experimental");
  assert.ok(environment.warnings.every(warning => !warning.includes("未检测到 Cline CLI")));
  assert.ok(environment.warnings.some(warning => warning.includes("自动批准")));
});

/**
 * Path 4: the honest degradation rule. The package manifest stays `experimental`
 * because the CLI path is real and documented, while the runtime drops to `stub`
 * on a machine that cannot execute anything.
 */
test("stub 降级：包内 manifest 为 experimental，运行时降级为 stub 并可逐项核对", () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(packageRoot, "agent-adapter.json"), "utf8")) as {
    manifest: { maturity: string; capabilities: Record<string, unknown>; transport: { protocol: string; mode: string } };
    agentServices: Record<string, boolean>;
    sessionBinding: Record<string, string>;
  };
  assert.equal(manifest.manifest.maturity, "experimental");
  assert.equal(manifest.manifest.transport.protocol, "process");
  assert.equal(manifest.manifest.transport.mode, "cline-cli-headless");
  assert.deepEqual(manifest.manifest.capabilities, { sessionOperations: {}, managedTasks: { agentThreads: true } });
  assert.deepEqual(manifest.agentServices, { listSessions: true, readMessageHistory: true, sendMessages: true });
  // Cline really can continue a saved session, so the binding fields must exist.
  assert.deepEqual(manifest.sessionBinding, {
    sessionId: "clineSessionId",
    sessionName: "clineSessionName",
    workspace: "clineCwd"
  });

  const degraded = build({ extensionDirs: [extensionDir] });
  assert.equal(degraded.capabilities.runtimeMaturity, "stub");
  assert.equal(degraded.capabilities.canDeliver, false);
  assert.equal(degraded.capabilities.canListSessions, false);
  assert.ok(degraded.warnings.some(warning => warning.includes("本适配器尚未在本机完成真实端到端烟测")));
  assert.ok(degraded.warnings.length >= 4);
});

test("CLI 已安装但没读到凭据：保持 experimental，凭据不阻断投递尝试", () => {
  const environment = build({ npmGlobalBin: npmBin });
  assert.equal(environment.cli.detected, true);
  assert.equal(environment.capabilities.runtimeMaturity, "experimental");
  assert.equal(environment.auth.loggedIn, false);
  assert.equal(environment.auth.source, "none");
  // `ready` stays true: the CLI itself reports the real authentication failure.
  assert.equal(environment.capabilities.ready, true);
  assert.ok(environment.auth.detail.includes("cline auth"));
  assert.ok(environment.warnings.some(warning => warning.includes("未确认凭据")));
});

test("providers 文件为空对象时不算已登录，并给出可行动说明", () => {
  const environment = build({ npmGlobalBin: npmBin, providersText: "{}" });
  assert.equal(environment.auth.loggedIn, false);
  assert.equal(environment.auth.source, "providers-file");
  assert.ok(environment.auth.detail.includes("没有读到非空凭据字段"));
});

test("Route 指定的 CLI 路径优先，其次 CLINE_BIN、npm 全局目录与 PATH", () => {
  const route = build({ routeBin: "D:\\tools\\cline.exe" });
  assert.equal(route.cli.binSource, "route");
  assert.equal(route.cli.bin, "D:\\tools\\cline.exe");

  const env = build({ env: { ...baseEnv, CLINE_BIN: "E:\\bin\\cline.exe" } });
  assert.equal(env.cli.binSource, "env");
  assert.equal(env.cli.bin, "E:\\bin\\cline.exe");

  const fromPath = build({ pathBin: "C:\\Tools\\cline.cmd" });
  assert.equal(fromPath.cli.binSource, "path");
  assert.equal(fromPath.cli.bin, "C:\\Tools\\cline.cmd");
});

test("CLINE_DIR / CLINE_DATA_DIR / Route 数据目录的解析顺序", () => {
  assert.equal(resolveClineHome({ CLINE_DIR: "D:\\portable\\cline" }, "C:\\Users\\tester"), "D:\\portable\\cline");
  assert.equal(resolveClineHome({}, "C:\\Users\\tester"), path.join("C:\\Users\\tester", ".cline"));
  assert.equal(
    resolveClineDataDir({ CLINE_DATA_DIR: "E:\\data" }, "C:\\Users\\tester"),
    "E:\\data"
  );
  assert.equal(
    resolveClineDataDir({ CLINE_DATA_DIR: "E:\\data" }, "C:\\Users\\tester", "F:\\route-data"),
    "F:\\route-data"
  );
  assert.equal(resolveClineDataDir({}, "C:\\Users\\tester"), path.join("C:\\Users\\tester", ".cline", "data"));
});

test("npm 全局候选包含 Windows 的 cline.cmd 与对应 POSIX 路径", () => {
  const onWindows = npmGlobalBinCandidates({ APPDATA: "C:\\Users\\tester\\AppData\\Roaming" }, "win32", "C:\\Users\\tester");
  assert.ok(onWindows.includes(path.join("C:\\Users\\tester\\AppData\\Roaming", "npm", "cline.cmd")));
  const onLinux = npmGlobalBinCandidates({}, "linux", "/home/tester");
  assert.ok(onLinux.includes(path.join("/home/tester", ".npm-global", "bin", "cline")));
});
