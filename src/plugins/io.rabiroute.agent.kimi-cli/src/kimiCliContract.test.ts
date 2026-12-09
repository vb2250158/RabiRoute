import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  KIMI_CODE_EXIT_CODES,
  KIMI_CODE_INSTALL_COMMAND,
  buildKimiArgs,
  classifyKimiFailure,
  describeLegacyHome,
  findKimiOnPath,
  isKimiCliInstalled,
  isValidKimiSessionId,
  normalizeProjectPath,
  parseKimiSessionHintFromStderr,
  parseKimiStreamJson,
  readKimiAuthState,
  readKimiConfigFacts,
  resolveKimiHome,
  resolveKimiInstallDir,
  resolveKimiLaunch,
  sameDir
} from "./kimiCliContract.js";

function privateRoot(t: TestContext): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "rabi-kimi-private-"));
  t.after(() => {
    assert.equal(path.dirname(root), path.resolve(os.tmpdir()));
    assert.ok(path.basename(root).startsWith("rabi-kimi-private-"));
    fs.rmSync(root, { recursive: true, force: true });
  });
  return root;
}

function writeFile(filePath: string, content: string): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, content, "utf8");
}

/** Mirrors the official install-script layout so the probe never touches the real machine. */
function fakeNativeInstall(root: string): { installDir: string; binary: string } {
  const installDir = path.join(root, "home", ".kimi-code");
  const binary = path.join(installDir, "bin", process.platform === "win32" ? "kimi.exe" : "kimi");
  writeFile(binary, "fixture binary\n");
  return { installDir, binary };
}

/** Mirrors the npm global layout (`bin: {"kimi": "dist/main.mjs"}`). */
function fakeNpmGlobal(root: string): { appData: string; entry: string } {
  const appData = path.join(root, "AppData", "Roaming");
  const entry = path.join(appData, "npm", "node_modules", "@moonshot-ai", "kimi-code", "dist", "main.mjs");
  writeFile(entry, "// fixture entry\n");
  return { appData, entry };
}

test("未安装：没有安装目录、没有 npm 全局包、也没有 PATH 上的 shim", t => {
  const root = privateRoot(t);
  const env = { APPDATA: path.join(root, "empty-appdata"), USERPROFILE: root, PATH: path.join(root, "empty-path") };
  assert.equal(findKimiOnPath({ env, platform: "win32", home: root }), undefined);
  assert.equal(isKimiCliInstalled({ env, platform: "win32", home: root }), false);
  const launch = resolveKimiLaunch({ env, platform: "win32", home: root });
  assert.equal(launch.kind, "command");
  assert.equal(launch.kind === "command" ? launch.command : "", "kimi.cmd");
});

test("已安装（官方脚本）：~/.kimi-code/bin 下的原生可执行文件被识别", t => {
  const root = privateRoot(t);
  const { binary } = fakeNativeInstall(root);
  const env = { USERPROFILE: path.join(root, "home"), PATH: "" };
  const launch = resolveKimiLaunch({ env, platform: "win32", home: path.join(root, "home") });
  assert.equal(launch.kind, "command");
  assert.equal(launch.kind === "command" ? launch.command : "", binary);
  assert.equal(isKimiCliInstalled({ env, platform: "win32", home: path.join(root, "home") }), true);
});

test("已安装（npm）：优先用 node 启动 dist/main.mjs，避免 cmd 引号问题", t => {
  const root = privateRoot(t);
  const { appData, entry } = fakeNpmGlobal(root);
  const env = { APPDATA: appData, USERPROFILE: path.join(root, "home"), PATH: "" };
  const launch = resolveKimiLaunch({ env, platform: "win32", home: path.join(root, "home") });
  assert.equal(launch.kind, "node-entry");
  assert.equal(launch.kind === "node-entry" ? launch.entryPath : "", entry);
});

test("KIMI_CLI_BIN 显式配置优先，并可从 npm 布局反推入口", t => {
  const root = privateRoot(t);
  const { appData, entry } = fakeNpmGlobal(root);
  const shim = path.join(appData, "npm", "kimi.cmd");
  writeFile(shim, "@echo off\n");
  const env = { APPDATA: appData, KIMI_CLI_BIN: shim, USERPROFILE: path.join(root, "home"), PATH: "" };
  const launch = resolveKimiLaunch({ env, platform: "win32", home: path.join(root, "home") });
  assert.equal(launch.kind, "node-entry");
  assert.equal(launch.kind === "node-entry" ? launch.entryPath : "", entry);

  const missing = resolveKimiLaunch({ env: { ...env, KIMI_CLI_BIN: path.join(root, "nope", "kimi.exe") }, platform: "win32", home: root });
  assert.equal(missing.kind, "command");
  assert.equal(missing.kind === "command" ? missing.command : "", path.join(root, "nope", "kimi.exe"));
});

test("KIMI_CODE_HOME 覆盖数据根；未设置时回落到 ~/.kimi-code", () => {
  assert.equal(resolveKimiHome({}, "/home/fixture"), path.join("/home/fixture", ".kimi-code"));
  assert.equal(resolveKimiHome({ KIMI_CODE_HOME: "/data/kimi" }, "/home/fixture"), path.resolve("/data/kimi"));
  // The install script defaults the binary directory to the same root.
  assert.equal(resolveKimiInstallDir({}, "/home/fixture"), path.join("/home/fixture", ".kimi-code"));
  assert.equal(resolveKimiInstallDir({ KIMI_INSTALL_DIR: "/opt/kimi" }, "/home/fixture"), path.resolve("/opt/kimi"));
});

test("未登录：没有凭据文件、没有可用供应商密钥，且不把 KIMI_API_KEY 当成已登录", t => {
  const root = privateRoot(t);
  const kimiHome = path.join(root, ".kimi-code");
  writeFile(path.join(kimiHome, "config.toml"), [
    'default_model = "kimi-code/kimi-for-coding"',
    "",
    "[providers.moonshot]",
    'type = "kimi"',
    'api_key_env = "MOONSHOT_KEY"',
    ""
  ].join("\n"));

  const auth = readKimiAuthState(kimiHome, { KIMI_API_KEY: "fixture-shell-key" });
  assert.equal(auth.required, true);
  assert.equal(auth.loggedIn, false);
  assert.equal(auth.method, "none");
  assert.equal(auth.hasDefaultModel, true);
  assert.equal(auth.defaultModel, "kimi-code/kimi-for-coding");
  // The CLI never reads a bare KIMI_API_KEY from the shell; the card must say so.
  assert.ok(auth.details.some(detail => detail.includes("KIMI_API_KEY")));
  assert.ok(auth.details.some(detail => detail.includes("MOONSHOT_KEY")));
  assert.equal(JSON.stringify(auth).includes("fixture-shell-key"), false);

  const withEnv = readKimiAuthState(kimiHome, { MOONSHOT_KEY: "fixture-provider-key" });
  assert.equal(withEnv.loggedIn, true);
  assert.equal(withEnv.method, "env-api-key");
  assert.equal(JSON.stringify(withEnv).includes("fixture-provider-key"), false);
});

test("已登录：托管 OAuth 凭据文件与 config.toml 明文 api_key 都被识别", t => {
  const root = privateRoot(t);
  const kimiHome = path.join(root, ".kimi-code");
  writeFile(path.join(kimiHome, "credentials", "kimi.json"), JSON.stringify({ access_token: "fixture-" + "access-token" }));
  const oauth = readKimiAuthState(kimiHome, {});
  assert.equal(oauth.loggedIn, true);
  assert.equal(oauth.method, "managed-oauth");
  assert.equal(oauth.hasDefaultModel, false);
  assert.equal(JSON.stringify(oauth).includes("fixture-access-token"), false);

  const configHome = path.join(root, "config-home");
  writeFile(path.join(configHome, "config.toml"), [
    "[providers.moonshot]",
    'api_key = "' + "sk-" + 'fixture-inline"',
    ""
  ].join("\n"));
  const inline = readKimiAuthState(configHome, {});
  assert.equal(inline.loggedIn, true);
  assert.equal(inline.method, "config-api-key");
  assert.equal(JSON.stringify(inline).includes("sk-fixture-inline"), false);
});

test("config.toml 只读解析：default_model 与 provider 段", t => {
  const root = privateRoot(t);
  const kimiHome = path.join(root, ".kimi-code");
  writeFile(path.join(kimiHome, "config.toml"), [
    "# 注释不应影响解析",
    'default_model = "kimi-code/kimi-for-coding"',
    "",
    "[providers.moonshot]",
    'api_key_env = "MOONSHOT_KEY"',
    "",
    "[providers.openai]",
    'api_key = "sk-openai"',
    ""
  ].join("\n"));
  const facts = readKimiConfigFacts(kimiHome);
  assert.equal(facts.exists, true);
  assert.equal(facts.defaultModel, "kimi-code/kimi-for-coding");
  assert.equal(facts.providers.length, 2);
  const openai = facts.providers.find(provider => provider.id === "openai");
  assert.equal(openai?.hasInlineKey, true);
  const moonshot = facts.providers.find(provider => provider.id === "moonshot");
  assert.equal(moonshot?.apiKeyEnv, "MOONSHOT_KEY");
  assert.equal(readKimiConfigFacts(path.join(root, "absent")).exists, false);
});

test("argv：有会话用 --session 精确续投，没有会话才新建；不发送 --yolo/--continue", () => {
  const resumed = buildKimiArgs({ prompt: "hello", sessionId: "01HZ-abc", model: "kimi-code/kimi-for-coding" });
  assert.deepEqual(resumed.args, [
    "--output-format", "stream-json",
    "--model", "kimi-code/kimi-for-coding",
    "--session", "01HZ-abc",
    "--prompt", "hello"
  ]);
  assert.equal(resumed.mode, "resume");

  const created = buildKimiArgs({ prompt: "hello" });
  assert.deepEqual(created.args, ["--output-format", "stream-json", "--prompt", "hello"]);
  assert.equal(created.mode, "create");
  // Print mode already runs with `auto`; these flags are rejected in combination with -p.
  assert.equal(created.args.includes("--yolo"), false);
  assert.equal(created.args.includes("--auto"), false);
  // `--continue` silently opens a new session when none exists, so it is never emitted.
  assert.equal(created.args.includes("--continue"), false);
  assert.equal(created.args.includes("-c"), false);

  const withQuotes = buildKimiArgs({ prompt: 'a "quoted" & dangerous | text\n第二行', sessionId: "s" });
  assert.equal(withQuotes.args[withQuotes.args.length - 1], 'a "quoted" & dangerous | text\n第二行');
  assert.equal(withQuotes.args.filter(arg => arg === "--prompt").length, 1);
});

test("stream-json 解析：只把最后一条无工具调用的 assistant 文本当回复，并读出会话 ID", () => {
  const stdout = [
    JSON.stringify({ role: "meta", type: "system.version", version: "2.9.1" }),
    JSON.stringify({ role: "assistant", content: "先看一下目录。" }),
    JSON.stringify({ role: "assistant", content: "", tool_calls: [{ type: "function", id: "t1", function: { name: "Glob", arguments: "{}" } }] }),
    JSON.stringify({ role: "tool", tool_call_id: "t1", content: "src\npackage.json" }),
    JSON.stringify({ role: "meta", type: "turn.step.retrying", failed_attempt: 1, next_attempt: 2, max_attempts: 3, delay_ms: 100, error_name: "E", error_message: "boom" }),
    JSON.stringify({ role: "assistant", content: "这里有 src 与 package.json。" }),
    JSON.stringify({ role: "meta", type: "session.resume_hint", session_id: "01HZ-SESSION", command: "kimi -r 01HZ-SESSION", content: "To resume this session: kimi -r 01HZ-SESSION" }),
    ""
  ].join("\n");
  const parsed = parseKimiStreamJson(stdout);
  assert.equal(parsed.response, "这里有 src 与 package.json。");
  assert.equal(parsed.sessionId, "01HZ-SESSION");
  assert.equal(parsed.version, "2.9.1");
  assert.equal(parsed.retries, 1);
  assert.equal(parsed.toolCalls, 1);
  assert.equal(parsed.unparsedText, undefined);
  assert.equal(parsed.error, undefined);
});

test("stream-json 解析：会话被占用时是 {type:error} 行，没有 role", () => {
  const parsed = parseKimiStreamJson(JSON.stringify({
    type: "error",
    code: "SESSION_OCCUPIED",
    message: 'Session "01HZ" is currently in use by another process.',
    details: {}
  }));
  assert.equal(parsed.errorCode, "SESSION_OCCUPIED");
  assert.match(parsed.error ?? "", /another process/);

  const noisy = parseKimiStreamJson("Loading plugin marketplace...\nnot json");
  assert.equal(noisy.unparsedText, "Loading plugin marketplace...\nnot json");
  assert.equal(parseKimiStreamJson("   ").response, undefined);
});

test("text 模式兜底：从 stderr 的恢复提示里取会话 ID", () => {
  assert.equal(
    parseKimiSessionHintFromStderr("kimi version 2.9.1\nTo resume this session: kimi -r 01HZ-XYZ\n"),
    "01HZ-XYZ"
  );
  assert.equal(parseKimiSessionHintFromStderr("no hint here"), undefined);
});

test("失败分类：0 成功、4 会话被占用、1 按文本细分", () => {
  assert.equal(classifyKimiFailure({ exitCode: KIMI_CODE_EXIT_CODES.SUCCESS }), undefined);
  assert.equal(classifyKimiFailure({ exitCode: 4 })?.class, "occupied");
  assert.equal(classifyKimiFailure({ exitCode: 1, errorCode: "SESSION_OCCUPIED" })?.class, "occupied");

  const notFound = classifyKimiFailure({ exitCode: 1, stderr: 'Session "01HZ" not found.' });
  assert.equal(notFound?.class, "session");
  // Fail closed: the repair must not suggest silently opening another session.
  assert.match(notFound?.repair ?? "", /重新/);

  const elsewhere = classifyKimiFailure({
    exitCode: 1,
    stderr: 'resume this session from "G:/other/project"'
  });
  assert.equal(elsewhere?.class, "session");

  assert.equal(classifyKimiFailure({ exitCode: 1, stderr: "git bash not found" })?.class, "config");
  assert.equal(classifyKimiFailure({ exitCode: 1, stderr: "default_model is not configured" })?.class, "model");
  assert.equal(classifyKimiFailure({ exitCode: 1, stderr: "Error: not logged in" })?.class, "auth");
  assert.equal(classifyKimiFailure({ exitCode: 1, stderr: "spawn kimi.cmd ENOENT" })?.class, "not-installed");
  assert.equal(classifyKimiFailure({ exitCode: 1, stderr: "error: unknown option '--print'" })?.class, "input");
  assert.equal(classifyKimiFailure({ exitCode: 1, timedOut: true })?.class, "timeout");
  assert.equal(classifyKimiFailure({ exitCode: 1, stderr: "unexpected crash" })?.class, "turn");

  assert.ok((classifyKimiFailure({ exitCode: 1, stderr: "spawn kimi.cmd ENOENT" })?.repair ?? "").includes(KIMI_CODE_INSTALL_COMMAND));
});

test("会话 ID 校验是 fail-closed 的前置条件", () => {
  assert.equal(isValidKimiSessionId("01HZ-abc_123"), true);
  assert.equal(isValidKimiSessionId(""), false);
  assert.equal(isValidKimiSessionId("bad id with spaces"), false);
  assert.equal(isValidKimiSessionId("../../etc/passwd"), false);
});

test("路径规范化与同目录比较与平台约定一致", () => {
  const left = normalizeProjectPath("d:\\work\\sample\\");
  const right = normalizeProjectPath("D:/work/sample");
  assert.equal(left, right);
  assert.equal(sameDir("D:/work/sample", "d:\\work\\sample"), true);
  assert.equal(sameDir("", "G:/x"), false);
  assert.equal(normalizeProjectPath(""), "");
});

test("旧版 Python kimi-cli 的 ~/.kimi 会被说明为不同产品", t => {
  const root = privateRoot(t);
  const legacyHome = path.join(root, ".kimi");
  assert.equal(describeLegacyHome(legacyHome), undefined);
  fs.mkdirSync(legacyHome, { recursive: true });
  const description = describeLegacyHome(legacyHome);
  assert.ok(description);
  assert.match(description!, /kimi migrate/);
  assert.match(description!, /~\/.kimi-code/);
});
