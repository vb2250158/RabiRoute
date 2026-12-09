import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  QWEN_CODE_APPROVAL_MODES,
  buildQwenArgs,
  classifyQwenFailure,
  findQwenOnPath,
  isQwenCodeInstalled,
  isValidSessionId,
  normalizeProjectPath,
  parseQwenHeadlessOutput,
  readQwenAuthState,
  resolveQwenHome,
  resolveQwenLaunch,
  resolveQwenRuntimeBaseDir,
  sanitizeProjectPath
} from "./qwenCodeContract.js";

function privateRoot(t: TestContext): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "rabi-qwen-private-"));
  t.after(() => {
    assert.equal(path.dirname(root), path.resolve(os.tmpdir()));
    assert.ok(path.basename(root).startsWith("rabi-qwen-private-"));
    fs.rmSync(root, { recursive: true, force: true });
  });
  return root;
}

function writeFile(filePath: string, content: string): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, content, "utf8");
}

/** Mirrors the 0.29.7 npm global layout (`bin: {"qwen": "cli-entry.js"}`). */
function fakeNpmGlobal(root: string): { appData: string; entry: string } {
  const appData = path.join(root, "AppData", "Roaming");
  const entry = path.join(appData, "npm", "node_modules", "@qwen-code", "qwen-code", "cli-entry.js");
  writeFile(entry, "// fixture entry\n");
  return { appData, entry };
}

test("未安装：没有 npm 全局包也没有 PATH 上的 shim", t => {
  const root = privateRoot(t);
  const env = { APPDATA: path.join(root, "empty-appdata"), USERPROFILE: root, PATH: path.join(root, "empty-path") };
  assert.equal(findQwenOnPath({ env, platform: "win32" }), undefined);
  assert.equal(isQwenCodeInstalled({ env, platform: "win32", home: root }), false);
  const launch = resolveQwenLaunch({ env, platform: "win32", home: root });
  assert.equal(launch.kind, "command");
  assert.equal(launch.kind === "command" ? launch.command : "", "qwen.cmd");
});

test("已安装：识别 cli-entry.js（不是 Gemini 的 bundle/gemini.js），并用当前 node 启动", t => {
  const root = privateRoot(t);
  const { appData, entry } = fakeNpmGlobal(root);
  const env = { APPDATA: appData, PATH: "", QWEN_HOME: path.join(root, "home", ".qwen") };
  assert.equal(isQwenCodeInstalled({ env, platform: "win32", home: root }), true);
  const launch = resolveQwenLaunch({ env, platform: "win32", home: root, execPath: "C:/node/node.exe" });
  assert.equal(launch.kind, "node-entry");
  assert.equal(launch.kind === "node-entry" ? launch.entryPath : "", entry);
  assert.equal(launch.kind === "node-entry" ? launch.executable : "", "C:/node/node.exe");
});

test("QWEN_CODE_BIN 指向 .js 时按 node 启动，指向 .cmd 时直接执行", t => {
  const root = privateRoot(t);
  const entry = path.join(root, "custom", "cli-entry.js");
  writeFile(entry, "// fixture entry\n");
  const shim = path.join(root, "custom", "qwen.cmd");
  writeFile(shim, "@echo off\n");
  const asEntry = resolveQwenLaunch({ env: { QWEN_CODE_BIN: entry }, platform: "win32", home: root });
  assert.equal(asEntry.kind, "node-entry");
  const asShim = resolveQwenLaunch({ env: { QWEN_CODE_BIN: shim }, platform: "win32", home: root });
  assert.equal(asShim.kind, "command");
  assert.equal(asShim.kind === "command" ? asShim.command : "", shim);
});

test("QWEN_HOME / QWEN_RUNTIME_DIR 可覆盖目录（Gemini CLI 无此开关）", t => {
  const root = privateRoot(t);
  const custom = path.join(root, "custom-qwen");
  assert.equal(resolveQwenHome({ QWEN_HOME: custom }, root), path.resolve(custom));
  assert.equal(resolveQwenHome({}, root), path.join(root, ".qwen"));
  const runtime = path.join(root, "runtime");
  assert.equal(resolveQwenRuntimeBaseDir({ QWEN_RUNTIME_DIR: runtime, QWEN_HOME: custom }, root), path.resolve(runtime));
  assert.equal(resolveQwenRuntimeBaseDir({ QWEN_HOME: custom }, root), path.resolve(custom));
});

test("项目目录名按 sanitizeCwd 规则（小写、非字母数字转 -），且规范化比较忽略分隔符", () => {
  assert.equal(sanitizeProjectPath("D:\\work\\sample", "win32"), "d--work-sample");
  // Only Windows folds case; the POSIX form keeps the original spelling.
  assert.equal(sanitizeProjectPath("/home/me/RabiRoute", "linux"), "-home-me-RabiRoute");
  assert.equal(normalizeProjectPath("D:\\work\\sample\\"), normalizeProjectPath("d:/work/sample"));
});

test("--session-id 只接受 UUID（CLI 自身也会拒绝非 UUID）", () => {
  assert.equal(isValidSessionId("123e4567-e89b-12d3-a456-426614174000"), true);
  assert.equal(isValidSessionId("123E4567-E89B-12D3-A456-426614174000"), true);
  assert.equal(isValidSessionId("session-2026"), false);
  assert.equal(isValidSessionId(""), false);
  assert.equal(isValidSessionId(undefined), false);
});

test("参数构建：只发一个寻址参数，审批模式用连字符取值，正文走 --prompt", () => {
  const created = buildQwenArgs({ prompt: "hello", newSessionId: "123e4567-e89b-12d3-a456-426614174000", approvalMode: "yolo" });
  assert.equal(created.mode, "create");
  assert.deepEqual(created.args, [
    "--output-format", "json",
    "--approval-mode=yolo",
    "--session-id", "123e4567-e89b-12d3-a456-426614174000",
    "--prompt", "hello"
  ]);
  const resumed = buildQwenArgs({ prompt: "again", sessionId: "123e4567-e89b-12d3-a456-426614174000", model: "qwen3-coder-plus" });
  assert.equal(resumed.mode, "resume");
  assert.ok(resumed.args.includes("--resume"));
  assert.ok(!resumed.args.includes("--session-id"));
  assert.ok(resumed.args.includes("--model"));
  // `--yolo` is never emitted next to `--approval-mode`; the CLI rejects both.
  assert.ok(!resumed.args.includes("-y"));
  assert.ok(!resumed.args.includes("--yolo"));
  assert.deepEqual([...(QWEN_CODE_APPROVAL_MODES as readonly string[])], ["plan", "default", "auto-edit", "auto", "yolo"]);
});

test("参数构建：互斥与非法会话 ID 在启动前就失败", () => {
  assert.throws(
    () => buildQwenArgs({ prompt: "x", sessionId: "123e4567-e89b-12d3-a456-426614174000", newSessionId: "123e4567-e89b-42d3-a456-426614174000" }),
    /mutually exclusive/
  );
  assert.throws(() => buildQwenArgs({ prompt: "x", newSessionId: "not-a-uuid" }), /requires a UUID/);
});

test("解析：0.29.7 的 JSON 帧数组，成功取 result 文本与 session_id", () => {
  const stdout = JSON.stringify([
    { type: "system", subtype: "init", session_id: "123e4567-e89b-12d3-a456-426614174000", cwd: "G:\\p" },
    { type: "assistant", session_id: "123e4567-e89b-12d3-a456-426614174000", message: { role: "assistant", content: "hi" } },
    {
      type: "result",
      subtype: "success",
      session_id: "123e4567-e89b-12d3-a456-426614174000",
      is_error: false,
      result: "RabiRoute injection OK",
      usage: { input_tokens: 1, output_tokens: 2 }
    }
  ]);
  const parsed = parseQwenHeadlessOutput(stdout);
  assert.equal(parsed.response, "RabiRoute injection OK");
  assert.equal(parsed.sessionId, "123e4567-e89b-12d3-a456-426614174000");
  assert.equal(parsed.isError, false);
  assert.equal(parsed.error, undefined);
});

test("解析：失败在 result 帧的 is_error/error.message，且没有 error.code", () => {
  const stdout = JSON.stringify([{
    type: "result",
    subtype: "error_during_execution",
    session_id: "123e4567-e89b-12d3-a456-426614174000",
    is_error: true,
    error: { message: "No auth type is selected. Please configure an auth type (e.g. via settings or `--auth-type`) before running in non-interactive mode." }
  }]);
  const parsed = parseQwenHeadlessOutput(stdout);
  assert.equal(parsed.isError, true);
  assert.match(parsed.error ?? "", /No auth type is selected/);
  // The 0.29.7 error object carries no numeric code; classification must not rely on one.
  assert.equal((parsed as Record<string, unknown>).errorCode, undefined);
  assert.equal(parsed.sessionId, "123e4567-e89b-12d3-a456-426614174000");
});

test("解析：只有 init 帧时仍能确认会话身份；纯文本输出标为未解析", () => {
  const initOnly = parseQwenHeadlessOutput(JSON.stringify([{ type: "system", subtype: "init", session_id: "123e4567-e89b-12d3-a456-426614174000" }]));
  assert.equal(initOnly.sessionId, "123e4567-e89b-12d3-a456-426614174000");
  assert.equal(initOnly.response, undefined);

  const plain = parseQwenHeadlessOutput("No saved session found with ID 123e4567-e89b-12d3-a456-426614174000.");
  assert.equal(plain.unparsedText?.startsWith("No saved session found"), true);

  // JSONL (one frame per line) and diagnostics-before-JSON must both parse.
  const lines = [
    "INFO: Could not find files for the given pattern(s).",
    JSON.stringify({ type: "assistant", session_id: "123e4567-e89b-12d3-a456-426614174000" }),
    JSON.stringify({ type: "result", subtype: "success", is_error: false, result: "ok", session_id: "123e4567-e89b-12d3-a456-426614174000" })
  ].join("\n");
  assert.equal(parseQwenHeadlessOutput(lines).response, "ok");
});

test("失败分类：认证、会话、输入、配置、目录、未安装、记录关闭、超时", () => {
  assert.equal(classifyQwenFailure({ exitCode: 0 }), undefined);
  assert.equal(
    classifyQwenFailure({ exitCode: 1, errorMessage: "No auth type is selected. Please configure an auth type" })?.class,
    "auth"
  );
  assert.equal(
    classifyQwenFailure({ exitCode: 1, errorMessage: "The configured auth type is openai, but the current auth type is qwen-oauth." })?.class,
    "auth"
  );
  assert.equal(
    classifyQwenFailure({ exitCode: 1, stderr: "No saved session found with ID 123e4567-e89b-12d3-a456-426614174000. Run `qwen --resume` without an ID" })?.class,
    "session"
  );
  assert.equal(
    classifyQwenFailure({ exitCode: 1, stderr: "No input provided via stdin. Input can be provided by piping data into gemini or using the --prompt option." })?.class,
    "input"
  );
  assert.equal(
    classifyQwenFailure({ exitCode: 1, stderr: "Cannot use both --yolo (-y) and --approval-mode together." })?.class,
    "input"
  );
  assert.equal(classifyQwenFailure({ exitCode: 1, stderr: "Error: failed to load settings: unexpected token" })?.class, "config");
  assert.equal(classifyQwenFailure({ exitCode: 1, stderr: "ENOTDIR: not a directory, chdir 'G:\\missing'" })?.class, "workspace");
  assert.equal(classifyQwenFailure({ exitCode: 1, stderr: "spawn qwen ENOENT" })?.class, "not-installed");
  assert.equal(classifyQwenFailure({ exitCode: 1, stderr: "chat history is not saved because chat recording is disabled" })?.class, "recording");
  assert.equal(classifyQwenFailure({ exitCode: null, timedOut: true })?.class, "timeout");
  assert.equal(classifyQwenFailure({ exitCode: 1, stderr: "model quota exceeded" })?.class, "turn");
  // A result frame that reports is_error must classify even when the exit code looks clean.
  assert.equal(classifyQwenFailure({ exitCode: 0, isError: true, errorMessage: "boom" })?.class, "turn");
});

test("认证判定：环境变量优先，其次缓存凭据，最后 settings 里的配置；密钥值不外泄", t => {
  const root = privateRoot(t);
  const qwenHome = path.join(root, ".qwen");
  const openai = readQwenAuthState(qwenHome, { OPENAI_API_KEY: "sk-fixture-not-real" });
  assert.equal(openai.loggedIn, true);
  assert.equal(openai.method, "openai");
  assert.ok(openai.details.some(detail => detail.includes("OPENAI_API_KEY")));
  assert.ok(!JSON.stringify(openai).includes("sk-fixture-not-real"));

  const vertexNoProject = readQwenAuthState(qwenHome, { GOOGLE_API_KEY: "fixture" });
  assert.equal(vertexNoProject.method, "vertex-ai");
  assert.equal(vertexNoProject.loggedIn, false);

  writeFile(path.join(qwenHome, "oauth_creds.json"), JSON.stringify({ access_token: "fixture-" + "access", refresh_token: "fixture-" + "refresh" }));
  const oauth = readQwenAuthState(qwenHome, {});
  assert.equal(oauth.loggedIn, true);
  assert.equal(oauth.method, "qwen-oauth");
  assert.ok(!JSON.stringify(oauth).includes("fixture-access"));

  const emptyHome = path.join(root, "empty-home", ".qwen");
  writeFile(path.join(emptyHome, "settings.json"), JSON.stringify({ security: { auth: { selectedType: "openai" } } }));
  const configured = readQwenAuthState(emptyHome, {});
  assert.equal(configured.loggedIn, false);
  assert.equal(configured.method, "none");
  assert.ok(configured.details.some(detail => detail.includes("openai")));

  const unknown = readQwenAuthState(path.join(root, "nobody"), {});
  assert.equal(unknown.loggedIn, false);
  assert.match(unknown.message, /未登录/);
});
