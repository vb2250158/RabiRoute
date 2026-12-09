import assert from "node:assert/strict";
import test from "node:test";
import {
  buildKiloEnvironment,
  npmGlobalBinCandidates,
  readKiloAuthProviders,
  resolveKiloConfigDir,
  resolveKiloDataDir,
  resolveKiloDbPath,
  type KiloEnvironment
} from "./kiloDiscovery.js";

const windows = { platform: "win32" as const, homedir: "C:\\Users\\tester" };
const baseEnv = {
  LOCALAPPDATA: "C:\\Users\\tester\\AppData\\Local",
  APPDATA: "C:\\Users\\tester\\AppData\\Roaming"
};
const home = "C:\\Users\\tester";
const dataDir = `${home}\\.local\\share\\kilo`;
const extensionDir = `${home}\\.vscode\\extensions\\kilocode.kilo-code-7.8.44`;
const storageDir = `${home}\\AppData\\Roaming\\Code\\User\\globalStorage\\kilocode.kilo-code`;
const npmBin = `${home}\\AppData\\Roaming\\npm\\kilo.cmd`;

function build(overrides: Parameters<typeof buildKiloEnvironment>[0]): KiloEnvironment {
  return buildKiloEnvironment({ ...windows, env: baseEnv, ...overrides });
}

/** Path 1: neither the Kilo Code CLI nor the editor extension exists on this machine. */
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
  assert.equal(environment.capabilities.canListSessions, false);
  assert.equal(environment.capabilities.canCreateSession, false);
  assert.equal(environment.capabilities.canResumeSession, false);
  assert.equal(environment.capabilities.canOpenIde, false);
  assert.equal(environment.capabilities.runtimeMaturity, "stub");
  assert.equal(environment.capabilities.extensionSharesStoreWithCli, true);
  assert.equal(environment.capabilities.requiresAutoApproveForHeadless, true);
  assert.equal(environment.blocker?.kind, "not-installed");
  assert.ok(environment.warnings.some(warning => warning.includes("未检测到 Kilo Code CLI")));
  // xdg-basedir has no Windows special case: the data dir is under the home profile.
  assert.equal(environment.data.dataDir, dataDir);
  assert.equal(environment.data.dbPath, `${dataDir}\\kilo.db`);
  assert.equal(environment.data.authPath, `${dataDir}\\auth.json`);
  assert.equal(environment.data.logDir, `${dataDir}\\log`);
  assert.equal(environment.data.dataDirSource, "default");
});

/** Path 2: the editor extension is installed, the CLI is not. */
test("仅扩展：可打开 IDE，但没有可编程投递入口，也不宣称能接过扩展里的会话", () => {
  const environment = build({ extensionDirs: [extensionDir], storageDirs: [storageDir], editors: [storageDir] });
  assert.equal(environment.extension.detected, true);
  assert.deepEqual([...environment.extension.extensionDirs], [extensionDir]);
  assert.deepEqual([...environment.extension.storageDirs], [storageDir]);
  assert.equal(environment.cli.detected, false);
  assert.equal(environment.capabilities.canDeliver, false);
  assert.equal(environment.capabilities.canOpenIde, true);
  assert.equal(environment.capabilities.canListSessions, false);
  assert.equal(environment.capabilities.runtimeMaturity, "stub");
  assert.ok(environment.warnings.some(warning => warning.includes("只检测到 Kilo Code 编辑器扩展")));
});

/** Path 3: the CLI is on PATH. Everything that depends on it becomes available. */
test("已安装 CLI：一条真实投递路径，能力为 experimental 且要求 --auto 语义被记录", () => {
  const environment = build({ pathBin: "C:\\tools\\kilo.exe", cliVersion: "7.8.40" });
  assert.equal(environment.cli.detected, true);
  assert.equal(environment.cli.binSource, "path");
  assert.equal(environment.cli.version, "7.8.40");
  assert.equal(environment.cli.versionSource, "command");
  assert.equal(environment.capabilities.canDeliver, true);
  assert.equal(environment.capabilities.ready, true);
  assert.equal(environment.capabilities.canListSessions, true);
  assert.equal(environment.capabilities.canCreateSession, true);
  assert.equal(environment.capabilities.canResumeSession, true);
  assert.equal(environment.capabilities.runtimeMaturity, "experimental");
  assert.equal(environment.blocker, null);
  assert.ok(environment.warnings.some(warning => warning.includes("只有一条真实消息路径")));
  assert.ok(environment.warnings.some(warning => warning.includes("`--auto`")));
  assert.ok(environment.warnings.some(warning => warning.includes("kilo serve")));
  assert.ok(environment.warnings.some(warning => warning.includes("MCP")));
});

/** Resolution order: Route path, then KILO_BIN, then the npm global shim, then PATH. */
test("可执行文件解析顺序：Route > KILO_BIN > npm 全局 > PATH", () => {
  const all = build({
    routeBin: "C:\\custom\\kilo.exe",
    env: { ...baseEnv, KILO_BIN: "C:\\env\\kilo.exe" },
    npmGlobalBin: npmBin,
    pathBin: "C:\\path\\kilo.exe"
  });
  assert.equal(all.cli.binSource, "route");
  assert.equal(all.cli.bin, "C:\\custom\\kilo.exe");

  const fromEnv = build({ env: { ...baseEnv, KILO_BIN: "C:\\env\\kilo.exe" }, npmGlobalBin: npmBin, pathBin: "C:\\path\\kilo.exe" });
  assert.equal(fromEnv.cli.binSource, "env");

  const fromNpm = build({ npmGlobalBin: npmBin, pathBin: "C:\\path\\kilo.exe" });
  assert.equal(fromNpm.cli.binSource, "npm-global");
  assert.equal(fromNpm.cli.bin, npmBin);
});

test("npm 全局候选包含 kilo / kilocode 的 .cmd 包装，Windows 上优先", () => {
  const candidates = npmGlobalBinCandidates(baseEnv, "win32", home);
  assert.equal(candidates[0], npmBin);
  assert.ok(candidates.some(candidate => candidate.endsWith("kilocode.cmd")));
  assert.ok(candidates.every(candidate => candidate.startsWith(home)), "候选必须落在该用户的目录下");
});

/** Auth comes from `auth.json`; only provider ids may leave the module. */
test("凭据：只从 auth.json 读取 provider 名称，不泄露任何凭据值", () => {
  const authText = JSON.stringify({
    anthropic: { type: "api", key: "sk-ant-secret" },
    "github-copilot": { type: "oauth", refresh: "r", access: "a", expires: 1 },
    empty: { type: "api", key: "" }
  });
  const environment = build({ pathBin: "C:\\tools\\kilo.exe", authText });
  assert.equal(environment.auth.loggedIn, true);
  assert.equal(environment.auth.source, "auth-file");
  assert.deepEqual([...environment.auth.providers], ["anthropic", "github-copilot"]);
  assert.ok(!JSON.stringify(environment).includes("sk-ant-secret"), "凭据值不得出现在环境事实里");
  assert.ok(environment.auth.detail.includes("kilo auth login") || environment.auth.detail.includes("Kilo"));
});

test("凭据：auth.json 存在但没有可用字段时判为未确认，并给出登录命令", () => {
  const environment = build({ pathBin: "C:\\tools\\kilo.exe", authText: JSON.stringify({ anthropic: { type: "api", key: "" } }) });
  assert.equal(environment.auth.loggedIn, false);
  assert.equal(environment.auth.source, "auth-file");
  assert.deepEqual([...environment.auth.providers], []);
  assert.ok(environment.auth.detail.includes("kilo auth login"));
  // A missing credential must not block a delivery the CLI could still complete.
  assert.equal(environment.capabilities.ready, true);
});

test("凭据：KILO_AUTH_CONTENT 优先于 auth.json", () => {
  const environment = build({
    pathBin: "C:\\tools\\kilo.exe",
    authText: JSON.stringify({ anthropic: { type: "api", key: "k" } }),
    authEnvText: JSON.stringify({ openai: { type: "api", key: "k2" } })
  });
  assert.equal(environment.auth.source, "auth-env");
  assert.deepEqual([...environment.auth.providers], ["openai"]);
});

test("readKiloAuthProviders 拒绝非对象与坏 JSON，不猜", () => {
  assert.deepEqual(readKiloAuthProviders(""), { providers: [], readable: false });
  assert.deepEqual(readKiloAuthProviders("not json"), { providers: [], readable: false });
  assert.deepEqual(readKiloAuthProviders("[]"), { providers: [], readable: false });
  assert.deepEqual(readKiloAuthProviders("null"), { providers: [], readable: false });
  assert.deepEqual(readKiloAuthProviders('{"p":{"type":"api","key":"x"}}'), { providers: ["p"], readable: true });
});

/** Database path: `KILO_DB` wins, the public channel is `kilo.db`. */
test("会话库路径：KILO_DB 覆盖、相对路径落在数据目录、禁用渠道库后不再敏感", () => {
  const absolute = resolveKiloDbPath({ ...baseEnv, KILO_DB: "D:\\db\\mine.db" }, dataDir);
  assert.equal(absolute.dbPath, "D:\\db\\mine.db");
  assert.equal(absolute.source, "KILO_DB");
  assert.equal(absolute.channelSensitive, false);

  const relative = resolveKiloDbPath({ ...baseEnv, KILO_DB: "local.db" }, dataDir);
  assert.equal(relative.dbPath, `${dataDir}\\local.db`);

  const memory = resolveKiloDbPath({ ...baseEnv, KILO_DB: ":memory:" }, dataDir);
  assert.equal(memory.dbPath, ":memory:");

  const channel = resolveKiloDbPath(baseEnv, dataDir);
  assert.equal(channel.dbPath, `${dataDir}\\kilo.db`);
  assert.equal(channel.source, "channel");
  assert.equal(channel.channelSensitive, true);

  const pinned = build({ pathBin: "C:\\tools\\kilo.exe", env: { ...baseEnv, KILO_DISABLE_CHANNEL_DB: "true" } });
  assert.equal(pinned.data.dbPathChannelSensitive, false);
});

/** Data / config directories follow the XDG contract, with explicit overrides. */
test("数据与配置目录：XDG、Route 覆盖与 KILO_CONFIG_DIR 各自生效并标注来源", () => {
  assert.equal(resolveKiloDataDir(baseEnv, home), dataDir);
  assert.equal(resolveKiloDataDir({ ...baseEnv, XDG_DATA_HOME: "D:\\xdg" }, home), "D:\\xdg\\kilo");
  assert.equal(resolveKiloDataDir(baseEnv, home, "E:\\route-data"), "E:\\route-data");
  assert.equal(resolveKiloConfigDir(baseEnv, home), `${home}\\.config\\kilo`);
  assert.equal(resolveKiloConfigDir({ ...baseEnv, KILO_CONFIG_DIR: "E:\\cfg" }, home), "E:\\cfg");
  assert.equal(resolveKiloConfigDir({ ...baseEnv, XDG_CONFIG_HOME: "D:\\xdgcfg" }, home), "D:\\xdgcfg\\kilo");

  const fromXdg = build({ pathBin: "C:\\tools\\kilo.exe", env: { ...baseEnv, XDG_DATA_HOME: "D:\\xdg" } });
  assert.equal(fromXdg.data.dataDirSource, "env");
  const fromRoute = build({ routeDataDir: "E:\\route-data" });
  assert.equal(fromRoute.data.dataDirSource, "route");
  assert.equal(fromRoute.data.dataDir, "E:\\route-data");
});

test("扩展目录去重时忽略大小写与斜杠差异", () => {
  const environment = build({
    extensionDirs: [extensionDir, extensionDir.replace(/\\/g, "/").toUpperCase()],
    storageDirs: [storageDir]
  });
  assert.equal(environment.extension.extensionDirs.length, 1);
  assert.equal(environment.extension.detected, true);
});
