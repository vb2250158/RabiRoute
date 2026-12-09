import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  ANTIGRAVITY_OWNED_DIRS,
  buildGeminiArgs,
  classifyGeminiFailure,
  describeAntigravityOnlyHome,
  discoverGemini,
  findGeminiOnPath,
  isGeminiCliInstalled,
  normalizeProjectPath,
  parseGeminiHeadlessOutput,
  readGeminiAuthState,
  readGeminiProjects,
  readGeminiSessions,
  readProjectsRegistry,
  resolveGeminiHome,
  resolveGeminiLaunch
} from "./geminiCliContract.js";

function privateRoot(t: TestContext): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "rabi-gemini-private-"));
  t.after(() => {
    assert.equal(path.dirname(root), path.resolve(os.tmpdir()));
    assert.ok(path.basename(root).startsWith("rabi-gemini-private-"));
    fs.rmSync(root, { recursive: true, force: true });
  });
  return root;
}

function writeFile(filePath: string, content: string): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, content, "utf8");
}

/** Mirrors the npm global layout so the probe never touches the real machine. */
function fakeNpmGlobal(root: string): { appData: string; entry: string } {
  const appData = path.join(root, "AppData", "Roaming");
  const entry = path.join(appData, "npm", "node_modules", "@google", "gemini-cli", "bundle", "gemini.js");
  writeFile(entry, "// fixture entry\n");
  return { appData, entry };
}

test("未安装：没有 npm 全局包也没有 PATH 上的 shim", t => {
  const root = privateRoot(t);
  const env = { APPDATA: path.join(root, "empty-appdata"), USERPROFILE: root, PATH: path.join(root, "empty-path") };
  assert.equal(findGeminiOnPath({ env, platform: "win32" }), undefined);
  assert.equal(isGeminiCliInstalled({ env, platform: "win32" }), false);
  const launch = resolveGeminiLaunch({ env, platform: "win32" });
  assert.equal(launch.kind, "command");
  assert.equal(launch.kind === "command" ? launch.command : "", "gemini.cmd");
});

test("已安装未登录：找到 npm 全局入口，但没有可用凭据", t => {
  const root = privateRoot(t);
  const { appData, entry } = fakeNpmGlobal(root);
  const geminiHome = path.join(root, "home", ".gemini");
  writeFile(path.join(geminiHome, "settings.json"), JSON.stringify({
    security: { auth: { selectedType: "gemini-api-key" } }
  }));
  const env = { APPDATA: appData, USERPROFILE: path.join(root, "home"), PATH: "" };
  assert.equal(isGeminiCliInstalled({ env, platform: "win32" }), true);
  const launch = resolveGeminiLaunch({ env, platform: "win32" });
  assert.equal(launch.kind, "node-entry");
  assert.equal(launch.kind === "node-entry" ? launch.entryPath : "", entry);

  const auth = readGeminiAuthState(geminiHome, env);
  assert.equal(auth.required, true);
  assert.equal(auth.loggedIn, false);
  assert.equal(auth.method, "none");
  assert.match(auth.message, /未发现可用登录凭据/);
  // A configured method without usable credentials must not be reported as signed in.
  assert.ok(auth.details.some(detail => detail.includes("gemini-api-key")));
});

test("已安装已登录：缓存的 Google 账号凭据被识别，且不输出密钥内容", t => {
  const root = privateRoot(t);
  const { appData } = fakeNpmGlobal(root);
  const geminiHome = path.join(root, "home", ".gemini");
  writeFile(path.join(geminiHome, "oauth_creds.json"), JSON.stringify({
    access_token: "fixture-" + "access-token",
    refresh_token: "fixture-refresh-token",
    expiry_date: 1
  }));
  writeFile(path.join(geminiHome, "google_accounts.json"), JSON.stringify({ active: "fixture@example.com" }));
  const env = { APPDATA: appData, USERPROFILE: path.join(root, "home"), PATH: "" };
  const auth = readGeminiAuthState(geminiHome, env);
  assert.equal(auth.loggedIn, true);
  assert.equal(auth.method, "google-oauth");
  assert.match(auth.message, /fixture@example\.com/);
  const serialized = JSON.stringify(auth);
  assert.equal(serialized.includes("fixture-access-token"), false);
  assert.equal(serialized.includes("fixture-refresh-token"), false);

  const envAuth = readGeminiAuthState(geminiHome, { ...env, GEMINI_API_KEY: "fixture-key" });
  assert.equal(envAuth.method, "gemini-api-key");
  assert.equal(envAuth.loggedIn, true);
  assert.equal(JSON.stringify(envAuth).includes("fixture-key"), false);
});

test("~/.gemini 只有 Antigravity 数据时不误报为 Gemini CLI 会话", t => {
  const root = privateRoot(t);
  const geminiHome = path.join(root, ".gemini");
  for (const name of ANTIGRAVITY_OWNED_DIRS) {
    fs.mkdirSync(path.join(geminiHome, name), { recursive: true });
  }
  // Antigravity keeps its own project registry under config/projects; it must never
  // be read as Gemini CLI projects or sessions.
  writeFile(path.join(geminiHome, "config", "projects", "default-cli-project.json"), JSON.stringify({
    id: "default-cli-project",
    rootPath: "G:/SomeAntigravityProject"
  }));
  writeFile(path.join(geminiHome, "antigravity", "conversation_summaries.db"), "fixture-db");

  const discovery = discoverGemini(geminiHome);
  assert.equal(discovery.geminiHomeExists, true);
  assert.equal(discovery.looksLikeAntigravityOnly, true);
  assert.deepEqual(discovery.sessions, []);
  assert.deepEqual(discovery.projects, []);
  assert.deepEqual([...discovery.antigravityDirs].sort(), [...ANTIGRAVITY_OWNED_DIRS].sort());
  const warning = discovery.warnings.find(item => item.includes("Antigravity"));
  assert.ok(warning, "must explain that Antigravity data was ignored");
  assert.match(warning!, /不会被当作 Gemini CLI 会话/);

  const description = describeAntigravityOnlyHome(discovery);
  assert.ok(description);
  // No Gemini CLI session may appear even though the parent directory is not empty.
  assert.equal(discovery.sessions.length, 0);
});

test("已安装已登录且存在会话时按项目分组列出，并排除 subagent 记录", t => {
  const root = privateRoot(t);
  const geminiHome = path.join(root, ".gemini");
  const projectPath = path.join(root, "workspace", "RabiRoute");
  fs.mkdirSync(projectPath, { recursive: true });
  const slug = "rabiroute";
  writeFile(path.join(geminiHome, "projects.json"), JSON.stringify({
    projects: { [normalizeProjectPath(projectPath)]: slug }
  }));
  writeFile(path.join(geminiHome, "tmp", slug, ".project_root"), normalizeProjectPath(projectPath));
  writeFile(path.join(geminiHome, "tmp", slug, "chats", `session-2026-12-09T07-12-${"a1b2c3d4"}.jsonl`), [
    JSON.stringify({
      sessionId: "a1b2c3d4-e5f6-7890-abcd-ef1234567890",
      projectHash: slug,
      startTime: "2026-12-09T07:12:00.000Z",
      lastUpdated: "2026-12-09T07:30:00.000Z",
      messages: [{ id: "m1", timestamp: "2026-12-09T07:12:00.000Z", type: "user", content: "重构 数据库 schema\n第二行" }]
    }),
    JSON.stringify({ id: "m2", timestamp: "2026-12-09T07:13:00.000Z", type: "gemini", content: "好的" })
  ].join("\n") + "\n");
  // A subagent transcript is not a resumable session.
  writeFile(path.join(geminiHome, "tmp", slug, "chats", "a1b2c3d4-e5f6-7890-abcd-ef1234567890", "sub.jsonl"), JSON.stringify({
    sessionId: "b2c3d4e5-0000-0000-0000-000000000000",
    projectHash: slug,
    kind: "subagent",
    startTime: "2026-12-09T07:20:00.000Z",
    messages: []
  }));

  const { sessions, warnings } = readGeminiSessions(geminiHome);
  assert.equal(sessions.length, 1, warnings.join("; "));
  const [session] = sessions;
  assert.equal(session!.id, "a1b2c3d4-e5f6-7890-abcd-ef1234567890");
  assert.equal(session!.name, "重构 数据库 schema 第二行");
  assert.equal(normalizeProjectPath(session!.projectPath), normalizeProjectPath(projectPath));
  assert.equal(session!.updatedAt, "2026-12-09T07:30:00.000Z");
  assert.equal(session!.userNamed, false);

  const projects = readGeminiProjects(geminiHome, sessions);
  assert.equal(projects.length, 1);
  assert.equal(projects[0]!.slug, slug);
  assert.equal(projects[0]!.sessionCount, 1);
  assert.equal(projects[0]!.exists, true);
});

test("会话 ID 是身份：文件名与显示名都不参与绑定", t => {
  const root = privateRoot(t);
  const geminiHome = path.join(root, ".gemini");
  const projectPath = path.join(root, "ws");
  fs.mkdirSync(projectPath, { recursive: true });
  const slug = "ws";
  writeFile(path.join(geminiHome, "tmp", slug, ".project_root"), normalizeProjectPath(projectPath));
  // File name carries only the first 8 characters; the identity is the full UUID.
  writeFile(path.join(geminiHome, "tmp", slug, "chats", "session-2026-12-09T08-00-11112222.jsonl"), JSON.stringify({
    sessionId: "11112222-3333-4444-5555-666677778888",
    projectHash: slug,
    startTime: "2026-12-09T08:00:00.000Z",
    lastUpdated: "2026-12-09T08:05:00.000Z",
    messages: []
  }) + "\n");
  const { sessions } = readGeminiSessions(geminiHome);
  assert.equal(sessions.length, 1);
  assert.equal(sessions[0]!.id, "11112222-3333-4444-5555-666677778888");
  assert.equal(sessions[0]!.name, "11112222");
});

test("argv：resume 与 session-id 互斥，prompt 始终是最后一个独立参数", () => {
  const resumed = buildGeminiArgs({ prompt: "hello", sessionId: "a1b2", approvalMode: "yolo", model: "flash" });
  assert.deepEqual(resumed.args, [
    "--output-format", "json",
    "--approval-mode=yolo",
    "--skip-trust",
    "--model", "flash",
    "--resume", "a1b2",
    "--prompt", "hello"
  ]);
  assert.equal(resumed.mode, "resume");

  const created = buildGeminiArgs({ prompt: "hello", newSessionId: "1111-2222" });
  assert.deepEqual(created.args, [
    "--output-format", "json",
    "--skip-trust",
    "--session-id", "1111-2222",
    "--prompt", "hello"
  ]);
  assert.equal(created.mode, "create");

  assert.throws(() => buildGeminiArgs({ prompt: "x", sessionId: "a", newSessionId: "b" }), /mutually exclusive/);

  const withQuotes = buildGeminiArgs({ prompt: 'a "quoted" & dangerous | text\n第二行', sessionId: "s" });
  assert.equal(withQuotes.args[withQuotes.args.length - 1], 'a "quoted" & dangerous | text\n第二行');
  assert.equal(withQuotes.args.filter(arg => arg === "--prompt").length, 1);
});

test("输出解析：读取文档声明的 JSON 对象，并在日志前缀下仍能定位", () => {
  const plain = parseGeminiHeadlessOutput(JSON.stringify({ response: "答案", stats: { tokens: 3 } }));
  assert.equal(plain.response, "答案");
  assert.equal(plain.error, undefined);

  const withError = parseGeminiHeadlessOutput(JSON.stringify({ error: { message: "模型不可用" } }));
  assert.equal(withError.error, "模型不可用");

  const noisy = parseGeminiHeadlessOutput([
    "Loading extensions...",
    JSON.stringify({ response: "noisy ok", stats: {} })
  ].join("\n"));
  assert.equal(noisy.response, "noisy ok");

  const garbage = parseGeminiHeadlessOutput("not json at all");
  assert.equal(garbage.unparsedText, "not json at all");
  assert.equal(parseGeminiHeadlessOutput("   ").response, undefined);
});

test("失败分类给出可行动类别，成功退出码没有失败项", () => {
  assert.equal(classifyGeminiFailure({ exitCode: 0 }), undefined);
  assert.equal(classifyGeminiFailure({ exitCode: 41 })?.class, "auth");
  assert.equal(classifyGeminiFailure({ exitCode: 42, stderr: "Invalid session identifier" })?.class, "session");
  assert.equal(classifyGeminiFailure({ exitCode: 42, stderr: "bad flag" })?.class, "input");
  assert.equal(classifyGeminiFailure({ exitCode: 52 })?.class, "config");
  assert.equal(classifyGeminiFailure({ exitCode: 130 })?.class, "cancelled");
  assert.equal(classifyGeminiFailure({ exitCode: 1, timedOut: true })?.class, "timeout");
  const missing = classifyGeminiFailure({ exitCode: 1, stderr: "spawn gemini.cmd ENOENT" });
  assert.equal(missing?.class, "not-installed");
  assert.match(missing?.repair ?? "", /npm install -g @google\/gemini-cli/);
  assert.match(classifyGeminiFailure({ exitCode: 41 })?.repair ?? "", /GEMINI_API_KEY/);
});

test("Gemini 目录与路径规范化与平台约定一致", () => {
  assert.equal(resolveGeminiHome({}, "/home/fixture"), path.join("/home/fixture", ".gemini"));
  const left = normalizeProjectPath("d:\\work\\sample\\");
  const right = normalizeProjectPath("D:/work/sample");
  assert.equal(left, right);
  assert.equal(normalizeProjectPath(""), "");
});

test("实测输出：错误嵌在 exit 0 的 JSON 里，必须按 error.code 判失败", () => {
  // Captured from `gemini -p ... --output-format json` on 0.73.0 without credentials.
  const observed = JSON.stringify({
    session_id: "11111111-2222-3333-4444-555555555555",
    error: {
      type: "Error",
      message: "Please set an Auth method in your settings.json or specify one of the following environment variables before running: GEMINI_API_KEY, GOOGLE_GENAI_USE_VERTEXAI, GOOGLE_GENAI_USE_GCA",
      code: 41
    }
  });
  const parsed = parseGeminiHeadlessOutput(observed);
  assert.equal(parsed.sessionId, "11111111-2222-3333-4444-555555555555", "the CLI reports the session ID it used");
  assert.equal(parsed.errorCode, 41);

  const failure = classifyGeminiFailure({ exitCode: 0, stdout: observed, errorCode: parsed.errorCode });
  assert.equal(failure?.class, "auth", "exit code alone reports success, so error.code is authoritative");
  assert.equal(classifyGeminiFailure({ exitCode: 0 }), undefined);
});

test("实测输出：--resume 失败是纯文本且退出码 1", () => {
  const failure = classifyGeminiFailure({
    exitCode: 1,
    stderr: "Error resuming session: No previous sessions found for this project."
  });
  assert.equal(failure?.class, "session");
  assert.match(failure?.repair ?? "", /工作目录/);
});

test("projects.json 使用小写反斜杠路径，正斜杠形式同样应匹配", t => {
  const root = privateRoot(t);
  const geminiHome = path.join(root, ".gemini");
  const projectPath = path.join(root, "ws", "RabiRoute");
  fs.mkdirSync(projectPath, { recursive: true });
  // Real registry keys look like "d:\\work\\sample" (lowercase, backslashes).
  const backslashKey = path.resolve(projectPath).toLowerCase();
  writeFile(path.join(geminiHome, "projects.json"), JSON.stringify({ projects: { [backslashKey]: "rabiroute" } }));
  writeFile(path.join(geminiHome, "tmp", "rabiroute", "chats", "session-2026-12-09T09-00-aaaa0000.jsonl"), JSON.stringify({
    sessionId: "aaaa0000-1111-2222-3333-444444444444",
    projectHash: "rabiroute",
    startTime: "2026-12-09T09:00:00.000Z",
    lastUpdated: "2026-12-09T09:01:00.000Z",
    messages: []
  }) + "\n");
  const { sessions } = readGeminiSessions(geminiHome);
  assert.equal(sessions.length, 1);
  assert.equal(normalizeProjectPath(sessions[0]!.projectPath), normalizeProjectPath(projectPath));

  const forwardSlashKey = path.resolve(projectPath).replace(/\\/g, "/").toLowerCase();
  writeFile(path.join(geminiHome, "projects.json"), JSON.stringify({ projects: { [forwardSlashKey]: "rabiroute" } }));
  const registry = readProjectsRegistry(geminiHome);
  const entries = Object.entries(registry);
  assert.equal(entries.length, 1);
  assert.equal(normalizeProjectPath(entries[0]![0]), normalizeProjectPath(projectPath));
});
