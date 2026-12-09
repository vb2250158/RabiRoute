import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  IFLOW_CLI_INSTALL_COMMAND,
  IFLOW_RESUME_ARG_PRESETS,
  buildIflowInvocation,
  classifyIflowFailure,
  describeIflowUnverified,
  discoverIflow,
  findIflowOnPath,
  iflowApprovalArgs,
  iflowFailure,
  iflowProjectKey,
  iflowSessionRecordPath,
  isIflowCliInstalled,
  isIflowDeliveryFailure,
  parseIflowApprovalMode,
  parseIflowArgumentTemplate,
  readIflowAuthState,
  readIflowSessions,
  resolveIflowHome,
  resolveIflowLaunch,
  resolveIflowLaunchTarget,
  resolveIflowPromptArgs,
  resolveIflowResumeArgs,
  verifyIflowSessionRecord
} from "./iflowCliContract.js";

function privateRoot(t: TestContext): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "rabi-iflow-private-"));
  t.after(() => {
    assert.equal(path.dirname(root), path.resolve(os.tmpdir()));
    assert.ok(path.basename(root).startsWith("rabi-iflow-private-"));
    fs.rmSync(root, { recursive: true, force: true });
  });
  return root;
}

function writeFile(filePath: string, content: string): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, content, "utf8");
}

/** Mirrors the published npm global layout so the probe never touches the real machine. */
function fakeNpmGlobal(root: string, entryName = "entry.js"): { appData: string; entry: string } {
  const appData = path.join(root, "AppData", "Roaming");
  const entry = path.join(appData, "npm", "node_modules", "@iflow-ai", "iflow-cli", "bundle", entryName);
  writeFile(entry, "// fixture entry\n");
  return { appData, entry };
}

const win32 = "win32" as NodeJS.Platform;

test("home：路线值优先，其次 IFLOW_HOME，最后 ~/.iflow", () => {
  assert.deepEqual(resolveIflowHome({ configured: "D:/iflow-home", env: { IFLOW_HOME: "E:/env-home" }, home: "C:/Users/x" }),
    { home: "D:/iflow-home", source: "route" });
  assert.deepEqual(resolveIflowHome({ env: { IFLOW_HOME: "E:/env-home" }, home: "C:/Users/x" }),
    { home: "E:/env-home", source: "environment" });
  assert.deepEqual(resolveIflowHome({ env: {}, home: "C:/Users/x" }),
    { home: path.join("C:/Users/x", ".iflow"), source: "default" });
});

test("项目键：与 CLI 的 ProjectNameGenerator.fromPath 折叠规则一致", () => {
  assert.equal(iflowProjectKey("D:\\work\\sample", win32), "-D-work-sample");
  assert.equal(iflowProjectKey("G:\\Digital Life\\My App", win32), "-G-Digital-Life-My-App");
  assert.equal(iflowProjectKey("G:\\项目\\路由", win32), "-G-");
  assert.equal(iflowProjectKey("/home/me/repo", "linux" as NodeJS.Platform), "-home-me-repo");
});

test("未安装：没有 npm 全局包也没有 PATH 上的 shim", t => {
  const root = privateRoot(t);
  const env = { APPDATA: path.join(root, "empty-appdata"), LOCALAPPDATA: path.join(root, "empty-local"), PATH: path.join(root, "empty-path") };
  assert.equal(findIflowOnPath({ env, platform: win32 }), undefined);
  assert.equal(isIflowCliInstalled({ env, platform: win32 }), false);
  const launch = resolveIflowLaunch({ env, platform: win32 });
  assert.equal(launch.kind, "command");
  assert.equal(launch.kind === "command" ? launch.command : "", "iflow.cmd");
});

test("已安装：npm 全局布局按 Node 入口启动，旧版 bundle/iflow.js 也识别", t => {
  const root = privateRoot(t);
  const modern = fakeNpmGlobal(root);
  assert.equal(isIflowCliInstalled({ env: { APPDATA: modern.appData, PATH: "" }, platform: win32 }), true);
  const modernLaunch = resolveIflowLaunch({ env: { APPDATA: modern.appData, PATH: "" }, platform: win32 });
  assert.equal(modernLaunch.kind, "node-entry");
  assert.equal(modernLaunch.kind === "node-entry" ? modernLaunch.entryPath : "", modern.entry);

  const legacyRoot = path.join(root, "legacy");
  const legacy = fakeNpmGlobal(legacyRoot, "iflow.js");
  const legacyLaunch = resolveIflowLaunch({ env: { APPDATA: legacy.appData, PATH: "" }, platform: win32 });
  assert.equal(legacyLaunch.kind, "node-entry");
  assert.equal(legacyLaunch.kind === "node-entry" ? legacyLaunch.entryPath : "", legacy.entry);
});

test("已安装：PATH 上的 iflow.cmd 被识别为可执行入口", t => {
  const root = privateRoot(t);
  const binDirectory = path.join(root, "bin");
  const shim = path.join(binDirectory, "iflow.cmd");
  writeFile(shim, "@echo off\n");
  const env = { APPDATA: path.join(root, "none"), PATH: binDirectory };
  assert.equal(findIflowOnPath({ env, platform: win32 }), shim);
  assert.equal(isIflowCliInstalled({ env, platform: win32 }), true);
  // The bare resolver reports the documented fallback name; the PATH probe is a separate step.
  const launch = resolveIflowLaunch({ env, platform: win32 });
  assert.equal(launch.kind, "command");
  assert.equal(launch.kind === "command" ? launch.command : "", "iflow.cmd");
  // Delivery and diagnostics use the target resolver, which must reach the real shim.
  const target = resolveIflowLaunchTarget({ env, platform: win32 });
  assert.equal(target.kind, "command");
  assert.equal(target.kind === "command" ? target.command : "", shim);
});

test("认证：API Key 环境变量、缓存凭据、仅配置未凭据、完全未登录", t => {
  const root = privateRoot(t);
  const home = path.join(root, ".iflow");

  const noKey = readIflowAuthState(home, {});
  assert.equal(noKey.loggedIn, false);
  assert.equal(noKey.method, "none");
  assert.match(noKey.message, /未登录/);

  const withKey = readIflowAuthState(home, { IFLOW_API_KEY: "sk-fixture" });
  assert.equal(withKey.loggedIn, true);
  assert.equal(withKey.method, "iflow-api-key");
  assert.ok(withKey.details.every(detail => !detail.includes("sk-fixture")), "凭据值不得进入 details");

  writeFile(path.join(home, "oauth_creds.json"), JSON.stringify({ access_token: "a", refresh_token: "r" }));
  writeFile(path.join(home, "google_accounts.json"), JSON.stringify({ active: "fixture@example.com" }));
  const oauth = readIflowAuthState(home, {});
  assert.equal(oauth.loggedIn, true);
  assert.equal(oauth.method, "iflow-oauth");
  assert.match(oauth.message, /fixture@example\.com/);

  const settingsHome = path.join(root, "settings-only", ".iflow");
  writeFile(path.join(settingsHome, "settings.json"), JSON.stringify({ security: { auth: { selectedType: "iflow" } } }));
  const configured = readIflowAuthState(settingsHome, {});
  assert.equal(configured.loggedIn, false);
  assert.equal(configured.method, "iflow-settings");
});

test("数据目录不存在：发现结果为空并给出安装/首次运行提示", t => {
  const root = privateRoot(t);
  const discovery = discoverIflow({ home: path.join(root, "missing"), source: "default" });
  assert.equal(discovery.homeExists, false);
  assert.equal(discovery.sessions.length, 0);
  assert.ok(discovery.warnings.some(warning => warning.includes("未发现 iFlow CLI 数据目录")));
});

test("会话发现：读 config/projects.json 与 projects/<键>/session-*.jsonl", t => {
  const root = privateRoot(t);
  const home = path.join(root, ".iflow");
  const key = "-D-work-sample";
  writeFile(path.join(home, "config", "projects.json"), JSON.stringify({
    [key]: { name: key, path: key, sessions: ["session-created-only"], createdAt: "2026-01-01T00:00:00.000Z", lastActivity: "2026-01-03T00:00:00.000Z" }
  }));
  writeFile(
    path.join(home, "projects", key, "session-aaaa.jsonl"),
    `${JSON.stringify({ timestamp: "2026-01-02T03:04:05.000Z", type: "user", content: "  请帮我总结这个仓库  " })}\n`
  );

  const { sessions, warnings } = readIflowSessions(home);
  const onDisk = sessions.find(session => session.id === "session-aaaa");
  assert.ok(onDisk, "磁盘上的会话必须被发现");
  assert.equal(onDisk?.name, "请帮我总结这个仓库");
  assert.equal(onDisk?.projectKey, key);
  assert.equal(onDisk?.nameInferred, false);
  assert.ok(onDisk?.updatedAt);
  assert.equal(onDisk?.transcriptPath, path.join(home, "projects", key, "session-aaaa.jsonl"));

  const declaredOnly = sessions.find(session => session.id === "session-created-only");
  assert.ok(declaredOnly, "注册表登记的会话仍要列出，便于暴露缺失");
  assert.equal(declaredOnly?.name, "created-");
  assert.ok(warnings.some(warning => warning.includes("config/projects.json")));
});

test("会话发现：显示名读不出时退回短 ID 并告警", t => {
  const root = privateRoot(t);
  const home = path.join(root, ".iflow");
  writeFile(path.join(home, "projects", "-p", "session-bbbb.jsonl"), `${JSON.stringify({ timestamp: "2026-02-02T00:00:00.000Z", role: "assistant" })}\n`);
  const { sessions, warnings } = readIflowSessions(home);
  assert.equal(sessions.length, 1);
  assert.equal(sessions[0]?.name, "bbbb");
  assert.equal(sessions[0]?.nameInferred, true);
  assert.ok(warnings.some(warning => warning.includes("短 ID")));
});

test("会话记录校验：按工作目录折叠出的项目键定位，缺失即不存在", t => {
  const root = privateRoot(t);
  const home = path.join(root, ".iflow");
  const workspace = "D:\\work\\sample";
  const key = iflowProjectKey(workspace, win32);
  const recordPath = iflowSessionRecordPath(home, key, "session-cccc");
  assert.equal(recordPath, path.join(home, "projects", key, "session-cccc.jsonl"));

  const missing = verifyIflowSessionRecord(home, key, "session-cccc");
  assert.equal(missing.exists, false);
  assert.equal(missing.size, 0);

  writeFile(recordPath, "{}\n");
  const present = verifyIflowSessionRecord(home, key, "session-cccc");
  assert.equal(present.exists, true);
  assert.ok(present.size > 0);
});

test("参数模板：JSON 数组与 shell 风格文本都接受", () => {
  assert.deepEqual(parseIflowArgumentTemplate('["--resume","{sessionId}"]'), ["--resume", "{sessionId}"]);
  assert.deepEqual(parseIflowArgumentTemplate("--resume {sessionId}"), ["--resume", "{sessionId}"]);
  assert.deepEqual(parseIflowArgumentTemplate("   "), []);
  assert.deepEqual(resolveIflowResumeArgs(""), []);
  assert.deepEqual(resolveIflowPromptArgs(""), ["--prompt", "{prompt}"]);
  assert.ok(IFLOW_RESUME_ARG_PRESETS.some(preset => preset.includes("--resume")));
});

test("审批模式：只接受 CLI 真实存在的四个布尔 flag", () => {
  assert.equal(parseIflowApprovalMode(" YOLO "), "yolo");
  assert.equal(parseIflowApprovalMode("auto_edit"), "auto-edit");
  assert.equal(parseIflowApprovalMode("nonsense"), "");
  assert.deepEqual(iflowApprovalArgs("yolo"), ["--yolo"]);
  assert.deepEqual(iflowApprovalArgs("default"), ["--default"]);
  assert.deepEqual(iflowApprovalArgs("plan"), ["--plan"]);
  assert.deepEqual(iflowApprovalArgs("auto-edit"), ["--autoEdit"]);
  assert.deepEqual(iflowApprovalArgs(""), []);
});

test("绑定会话但缺续接参数：直接失败，不静默新开会话", () => {
  assert.throws(
    () => buildIflowInvocation({ cliPath: "iflow.exe", workspace: "G:\\repo", sessionId: "session-x", resumeArgs: [], promptArgs: ["--prompt", "{prompt}"], prompt: "hi" }),
    (error: unknown) => isIflowDeliveryFailure(error) && error.code === "IFLOW_RESUME_UNVERIFIED"
  );
});

test("缺工作目录：失败并指向路线字段", () => {
  assert.throws(
    () => buildIflowInvocation({ cliPath: "iflow.exe", workspace: "  ", sessionId: "", resumeArgs: [], promptArgs: ["--prompt", "{prompt}"], prompt: "hi" }),
    (error: unknown) => isIflowDeliveryFailure(error) && error.code === "IFLOW_WORKSPACE_MISSING"
  );
});

test("调用参数：续接 + prompt + 审批 + 模型，消息只出现一次", () => {
  const invocation = buildIflowInvocation({
    cliPath: "C:\\npm\\iflow.cmd",
    workspace: "G:\\repo",
    sessionId: "session-dddd",
    resumeArgs: ["--resume", "{sessionId}"],
    promptArgs: ["--prompt", "{prompt}"],
    approvalArgs: ["--yolo"],
    model: "iflow-3.5-coder",
    prompt: "把日志发我",
    platform: win32
  });
  assert.equal(invocation.mode, "resume");
  assert.deepEqual(invocation.args, ["--resume", "session-dddd", "--prompt", "把日志发我", "--yolo", "--model", "iflow-3.5-coder"]);
  assert.equal(invocation.args.filter(arg => arg === "把日志发我").length, 1);
  assert.equal(invocation.useCommandScript, true);
});

test("调用参数：没有 prompt 占位符时仍补一次消息；无会话即创建模式", () => {
  const invocation = buildIflowInvocation({
    cliPath: "iflow",
    workspace: "/home/me/repo",
    sessionId: "",
    resumeArgs: [],
    promptArgs: [],
    prompt: "hello",
    platform: "linux" as NodeJS.Platform
  });
  assert.equal(invocation.mode, "create");
  assert.deepEqual(invocation.args, ["hello"]);
  assert.equal(invocation.useCommandScript, false);
});

test("失败分类：超时、登录、会话、未安装、普通退出", () => {
  assert.equal(classifyIflowFailure({ exitCode: 0 })?.class, undefined);
  assert.equal(classifyIflowFailure({ exitCode: null, timedOut: true })?.class, "timeout");
  assert.equal(classifyIflowFailure({ exitCode: 1, stderr: "401 unauthorized: invalid api key" })?.class, "auth");
  assert.equal(classifyIflowFailure({ exitCode: 1, stderr: "Session not found: session-zzz" })?.class, "session");
  assert.equal(classifyIflowFailure({ exitCode: 1, stderr: "spawn ENOENT" })?.class, "not-installed");
  const generic = classifyIflowFailure({ exitCode: 2, stderr: "boom" });
  assert.equal(generic?.class, "turn");
  assert.equal(generic?.message, "boom");
  assert.ok(generic?.repair);
});

test("失败对象带可行动 repair，且与普通 Error 可区分", () => {
  const failure = iflowFailure("IFLOW_CLI_MISSING", "缺少 CLI", `执行 ${IFLOW_CLI_INSTALL_COMMAND}`);
  assert.ok(isIflowDeliveryFailure(failure));
  assert.equal(failure.code, "IFLOW_CLI_MISSING");
  assert.match(failure.repair, /npm install -g @iflow-ai\/iflow-cli/);
  assert.equal(isIflowDeliveryFailure(new Error("plain")), false);
});

test("未确认清单覆盖四段未验证能力", () => {
  const unverified = describeIflowUnverified();
  assert.ok(unverified.length >= 4);
  assert.ok(unverified.some(item => item.includes("--resume")));
  assert.ok(unverified.some(item => item.includes("连续两次")));
});
