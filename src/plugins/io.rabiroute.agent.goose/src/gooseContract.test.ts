import assert from "node:assert/strict";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  GOOSE_WINDOWS_INSTALL_COMMAND,
  assertSafeGooseOptionValue,
  assertSafeGooseSessionId,
  assertSafeGooseSessionName,
  buildGooseRunArgs,
  classifyGooseFailure,
  findGooseOnPath,
  gooseExecutableCandidates,
  goosePathCandidates,
  isWindowsCommandScript,
  parseGooseRunOutput,
  parseGooseSessionListJson,
  parseGooseVersion,
  readGooseAuthState,
  readGooseConfigYaml,
  resolveGooseLaunch,
  resolveGoosePaths
} from "./gooseContract.js";

const home = "C:\\Users\\tester";
const winEnv = { APPDATA: "C:\\Users\\tester\\AppData\\Roaming", USERPROFILE: home, PATH: "" };

function existing(files: string[]): (file: string) => boolean {
  const normalized = new Set(files.map(file => path.resolve(file).toLowerCase()));
  return file => normalized.has(path.resolve(file).toLowerCase());
}

test("Windows 目录：config.yaml 在 %APPDATA%\\Block\\goose\\config，sessions.db 在 data\\sessions", () => {
  const paths = goosePathCandidates({ env: winEnv, platform: "win32" }).filter(candidate => candidate.configDir.endsWith(path.join("Block", "goose", "config")));
  assert.equal(paths.length >= 1, true);
  assert.equal(paths[0]!.configFile.endsWith(path.join("config", "config.yaml")), true);
  assert.equal(paths[0]!.sessionsDb.endsWith(path.join("data", "sessions", "sessions.db")), true);
  assert.equal(paths[0]!.relocated, false);
});

test("GOOSE_PATH_ROOT 只在绝对路径时生效，并改成 <root>/config + <root>/data", () => {
  const absolute = path.resolve(os.tmpdir(), "goose-root");
  const resolved = resolveGoosePaths({ env: { ...winEnv, GOOSE_PATH_ROOT: absolute }, platform: "win32" });
  assert.equal(resolved.relocated, true);
  assert.equal(resolved.configDir, path.join(absolute, "config"));
  assert.equal(resolved.dataDir, path.join(absolute, "data"));
  assert.equal(resolved.sessionsDb, path.join(absolute, "data", "sessions", "sessions.db"));

  const relative = resolveGoosePaths({ env: { ...winEnv, GOOSE_PATH_ROOT: "relative/root" }, platform: "win32" });
  assert.equal(relative.relocated, false);
});

test("Linux 目录：config 走 XDG_CONFIG_HOME，data 走 XDG_DATA_HOME", () => {
  const paths = goosePathCandidates({
    env: { HOME: "/home/tester", XDG_CONFIG_HOME: "/home/tester/.config", XDG_DATA_HOME: "/home/tester/.local/share" },
    platform: "linux"
  });
  assert.equal(paths[0]!.configFile, path.resolve("/home/tester/.config/goose/config.yaml"));
  assert.equal(paths[0]!.sessionsDb, path.resolve("/home/tester/.local/share/goose/sessions/sessions.db"));
});

test("存在 sessions.db 时优先选中该候选，而不是平台默认", () => {
  const legacy = path.join("C:\\Users\\tester\\AppData\\Roaming", "Block", "goose", "sessions", "sessions.db");
  const resolved = resolveGoosePaths({ env: winEnv, platform: "win32", isFile: existing([legacy]) });
  assert.equal(resolved.sessionsDb, legacy);
  assert.equal(resolved.sessionsDbExists, true);
});

test("config.yaml 解析：active_provider + providers.<name>.model/configured", () => {
  const config = readGooseConfigYaml([
    "active_provider: anthropic",
    "providers:",
    "  anthropic:",
    "    enabled: true",
    "    model: claude-sonnet-4-5-20250929",
    "    configured: true",
    "  openai:",
    "    model: gpt-5",
    "extensions:",
    "  developer:",
    "    bundled: true",
    "GOOSE_MODE: smart_approve"
  ].join("\n"));
  assert.equal(config.activeProvider, "anthropic");
  assert.equal(config.providers.anthropic?.model, "claude-sonnet-4-5-20250929");
  assert.equal(config.providers.anthropic?.configured, true);
  assert.equal(config.providers.openai?.model, "gpt-5");
  assert.equal(config.hasExtensions, true);
});

test("config.yaml 解析：旧版平铺 GOOSE_PROVIDER/GOOSE_MODEL 仍被读取", () => {
  const config = readGooseConfigYaml("GOOSE_PROVIDER: openai\nGOOSE_MODEL: gpt-4o\n");
  assert.equal(config.legacyProvider, "openai");
  assert.equal(config.legacyModel, "gpt-4o");
});

test("凭据判定：无 provider 时未配置，并给出 goose configure 指引", () => {
  const auth = readGooseAuthState({ env: {}, config: { path: "C:\\x\\config.yaml", exists: false, readable: false } });
  assert.equal(auth.configured, false);
  assert.equal(auth.method, "none");
  assert.match(auth.message, /goose configure/);
});

test("凭据判定：config 里的 provider+model 视为已配置，且不泄露凭据值", () => {
  const auth = readGooseAuthState({
    env: { ANTHROPIC_API_KEY: "sk-ant-secret-value" },
    config: {
      path: "C:\\x\\config.yaml",
      exists: true,
      readable: true,
      config: readGooseConfigYaml("active_provider: anthropic\nproviders:\n  anthropic:\n    model: claude-sonnet-4-5\n    configured: true\n")
    }
  });
  assert.equal(auth.configured, true);
  assert.equal(auth.provider, "anthropic");
  assert.equal(auth.model, "claude-sonnet-4-5");
  assert.equal(JSON.stringify(auth).includes("sk-ant-secret-value"), false);
  assert.equal(auth.details.some(detail => detail.includes("ANTHROPIC_API_KEY")), true);
});

test("凭据判定：GOOSE_PROVIDER/GOOSE_MODEL 环境变量优先，method=environment", () => {
  const auth = readGooseAuthState({
    env: { GOOSE_PROVIDER: "openai", GOOSE_MODEL: "gpt-5", OPENAI_API_KEY: "sk-test" },
    config: { path: "C:\\x\\config.yaml", exists: true, readable: true, config: { providers: {}, hasExtensions: false } }
  });
  assert.equal(auth.configured, true);
  assert.equal(auth.method, "environment");
  assert.equal(auth.provider, "openai");
  assert.equal(auth.model, "gpt-5");
});

test("可执行解析：显式 Route 路径优先，即使文件不存在也照原样返回", () => {
  const launch = resolveGooseLaunch({ env: winEnv, platform: "win32", configuredBin: "C:\\tools\\goose.exe", isFile: existing([]) });
  assert.deepEqual(launch, { kind: "file", command: "C:\\tools\\goose.exe" });
});

test("可执行解析：安装器默认目录 %USERPROFILE%\\.local\\bin\\goose.exe", () => {
  const expected = path.join(home, ".local", "bin", "goose.exe");
  const candidates = gooseExecutableCandidates({ env: winEnv, platform: "win32" });
  assert.equal(candidates.includes(expected), true);
  const launch = resolveGooseLaunch({ env: winEnv, platform: "win32", isFile: existing([expected]) });
  assert.deepEqual(launch, { kind: "file", command: expected });
});

test("可执行解析：PATH 上的 goose.exe 被发现，找不到时回退到命令名", () => {
  const binDir = "C:\\tools\\bin";
  const env = { ...winEnv, PATH: `${binDir};C:\\other` };
  assert.equal(findGooseOnPath({ env, platform: "win32", isFile: existing([path.join(binDir, "goose.exe")]) }), path.join(binDir, "goose.exe"));
  assert.deepEqual(resolveGooseLaunch({ env, platform: "win32", isFile: existing([]) }), { kind: "command", command: "goose" });
});

test("goose run 参数：续接必须带 --resume --session-id，prompt 走 stdin", () => {
  const plan = buildGooseRunArgs({ sessionId: "20251108_1" });
  assert.equal(plan.mode, "resume");
  assert.deepEqual(plan.args, ["run", "--resume", "--session-id", "20251108_1", "-i", "-", "--output-format", "json"]);
});

test("goose run 参数：新建会话用 -n，不出现 --session-id", () => {
  const plan = buildGooseRunArgs({ name: "Rabi Session" });
  assert.equal(plan.mode, "create");
  assert.deepEqual(plan.args, ["run", "-n", "Rabi Session", "-i", "-", "--output-format", "json"]);
});

test("goose run 参数：同时给 ID 和 name 时拒绝构造", () => {
  assert.throws(() => buildGooseRunArgs({ sessionId: "abc", name: "dup" }), /互斥/);
});

test("goose run 参数：provider/model 透传，默认名称回落", () => {
  const plan = buildGooseRunArgs({ provider: "anthropic", model: "claude-sonnet-4-5" });
  assert.deepEqual(plan.args, ["run", "-n", "Rabi Session", "--provider", "anthropic", "--model", "claude-sonnet-4-5", "-i", "-", "--output-format", "json"]);
});

test("会话 ID 校验：只接受 argv 安全的 opaque 值", () => {
  assert.equal(assertSafeGooseSessionId(" 20251108_1 "), "20251108_1");
  assert.equal(assertSafeGooseSessionId("0b6f2d1c-aaaa-bbbb-cccc-1234567890ab"), "0b6f2d1c-aaaa-bbbb-cccc-1234567890ab");
  assert.throws(() => assertSafeGooseSessionId(""), /选择/);
  assert.throws(() => assertSafeGooseSessionId("bad id"), /只能包含/);
  assert.throws(() => assertSafeGooseSessionId("bad;rm -rf"), /只能包含/);
});

test("会话名称校验：折叠空白、拒绝控制字符、超长", () => {
  assert.equal(assertSafeGooseSessionName("  my   project "), "my project");
  assert.equal(assertSafeGooseSessionName(""), "Rabi Session");
  assert.throws(() => assertSafeGooseSessionName("line\nbreak"), /控制字符/);
  assert.throws(() => assertSafeGooseSessionName("x".repeat(121)), /120/);
});

test("provider/model 值校验：拒绝 shell 元字符", () => {
  assert.equal(assertSafeGooseOptionValue("model", " claude-sonnet-4-5 "), "claude-sonnet-4-5");
  assert.equal(assertSafeGooseOptionValue("model", ""), "");
  assert.throws(() => assertSafeGooseOptionValue("model", "a&b"), /只能包含/);
});

test("Windows 命令脚本识别只在 win32 生效", () => {
  assert.equal(isWindowsCommandScript("C:\\x\\goose.cmd", "win32"), true);
  assert.equal(isWindowsCommandScript("C:\\x\\goose.bat", "win32"), true);
  assert.equal(isWindowsCommandScript("C:\\x\\goose.exe", "win32"), false);
  assert.equal(isWindowsCommandScript("/usr/local/bin/goose.cmd", "linux"), false);
});

test("会话列表解析：serde 形状、name 回落、时间归一、坏行计数", () => {
  const parsed = parseGooseSessionListJson(JSON.stringify([
    { id: "20251108_1", name: "my-project", working_dir: "C:\\work\\repo-a", updated_at: "2026-12-01 10:00:00", user_set_name: "my-project" },
    { session_id: "20251108_2", working_dir: "/tmp/repo", last_message_at: "2026-12-02T10:00:00Z" },
    { name: "no-id" },
    "garbage"
  ]));
  assert.equal(parsed.rows.length, 2);
  assert.equal(parsed.dropped, 2);
  assert.equal(parsed.rows[0]!.id, "20251108_1");
  assert.equal(parsed.rows[0]!.name, "my-project");
  assert.equal(parsed.rows[0]!.userNamed, true);
  assert.equal(parsed.rows[0]!.updatedAt, "2026-12-01T10:00:00.000Z");
  assert.equal(parsed.rows[1]!.name, "20251108_2");
  assert.equal(parsed.rows[1]!.updatedAt, "2026-12-02T10:00:00.000Z");
});

test("会话列表解析：非 JSON 直接报错，空输出返回空", () => {
  assert.deepEqual(parseGooseSessionListJson("   "), { rows: [], dropped: 0 });
  assert.throws(() => parseGooseSessionListJson("Available sessions:"), /不是可解析的 JSON/);
  assert.throws(() => parseGooseSessionListJson("{}"), /不是数组/);
});

test("运行输出解析：messages + metadata", () => {
  const parsed = parseGooseRunOutput(JSON.stringify({
    messages: [
      { role: "user", content: [{ type: "text", text: "hi" }] },
      { role: "assistant", content: [{ type: "text", text: "pong" }] }
    ],
    metadata: { total_tokens: 42, status: "completed", cost_usd: 0.001 }
  }));
  assert.equal(parsed.responseText, "pong");
  assert.equal(parsed.status, "completed");
  assert.equal(parsed.totalTokens, 42);
  assert.equal(parsed.costUsd, 0.001);
});

test("运行输出解析：字符串 content、诊断前缀与不可解析文本", () => {
  const embedded = parseGooseRunOutput(`warning: something\ndiagnostics\n${JSON.stringify({ messages: [{ role: "assistant", content: "done" }], metadata: {} })}`);
  assert.equal(embedded.responseText, "done");
  const unreadable = parseGooseRunOutput("plain text reply");
  assert.equal(unreadable.responseText, undefined);
  assert.equal(unreadable.unparsedText, "plain text reply");
});

test("失败分类：超时、会话不存在、未安装、凭据、工作目录、退出码 0 成功", () => {
  assert.equal(classifyGooseFailure({ exitCode: null, timedOut: true })?.class, "timeout");
  assert.equal(classifyGooseFailure({ exitCode: 1, stderr: "No session found with name 'x'" })?.class, "session");
  assert.equal(classifyGooseFailure({ exitCode: 1, stderr: "Error: ENOENT" })?.class, "not-installed");
  assert.equal(classifyGooseFailure({ exitCode: 1, stderr: "no provider configured" })?.class, "auth");
  assert.equal(classifyGooseFailure({ exitCode: 1, stderr: "failed to parse config yaml" })?.class, "config");
  assert.equal(classifyGooseFailure({ exitCode: 1, stderr: "cannot change directory" })?.class, "workspace");
  assert.equal(classifyGooseFailure({ exitCode: 0, stdout: "{}" }), undefined);
  assert.equal(classifyGooseFailure({ exitCode: 0, status: "completed" }), undefined);
  assert.equal(classifyGooseFailure({ exitCode: 0, status: "failed" })?.class, "result");
  assert.equal(classifyGooseFailure({ exitCode: 2, stderr: "boom" })?.class, "turn");
});

test("版本解析接受带前缀的版本号", () => {
  assert.equal(parseGooseVersion("goose 1.22.3"), "1.22.3");
  assert.equal(parseGooseVersion("goose-cli 1.22.3-canary"), "1.22.3");
  assert.equal(parseGooseVersion("no version here"), undefined);
});

test("Windows 安装命令来自官方文档，不是自造脚本", () => {
  assert.match(GOOSE_WINDOWS_INSTALL_COMMAND, /download_cli\.ps1/);
});
