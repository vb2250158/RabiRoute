import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  describeSessionState,
  detectQwenCliEntries,
  discoverQwen,
  isSessionArchived,
  readQwenProjects,
  readQwenSessions,
  sanitizeProjectPath
} from "./qwenCodeContract.js";

const SESSION_A = "11111111-1111-4111-8111-111111111111";
const SESSION_B = "22222222-2222-4222-8222-222222222222";
const ARCHIVED = "33333333-3333-4333-8333-333333333333";

function privateRoot(t: TestContext): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "rabi-qwen-discovery-"));
  t.after(() => {
    assert.equal(path.dirname(root), path.resolve(os.tmpdir()));
    assert.ok(path.basename(root).startsWith("rabi-qwen-discovery-"));
    fs.rmSync(root, { recursive: true, force: true });
  });
  return root;
}

function writeFile(filePath: string, content: string): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, content, "utf8");
}

/** One chat log as Qwen Code writes it: JSON records, first line carries session metadata. */
function writeChatLog(chatsDir: string, sessionId: string, header: Record<string, unknown>, extra: Record<string, unknown>[] = []): void {
  const lines = [JSON.stringify(header), ...extra.map(record => JSON.stringify(record))];
  writeFile(path.join(chatsDir, `${sessionId}.jsonl`), `${lines.join("\n")}\n`);
}

function chatsDirFor(root: string, cwd: string): string {
  return path.join(root, "projects", sanitizeProjectPath(cwd, "win32"), "chats");
}

test("会话扫描：文件名即会话 ID，首行提供 cwd 与时间，sidecar 提供人工命名", t => {
  const root = privateRoot(t);
  const cwd = "D:\\work\\sample";
  const chats = chatsDirFor(root, cwd);
  writeChatLog(chats, SESSION_A, {
    sessionId: SESSION_A,
    startTime: "2026-12-09T10:00:00.000Z",
    cwd,
    prompt: "RabiRoute probe seed"
  }, [{ type: "user", message: { parts: [{ text: "hello" }] } }]);
  writeChatLog(chats, SESSION_B, {
    sessionId: SESSION_B,
    startTime: "2026-12-09T12:00:00.000Z",
    cwd,
    prompt: "second session"
  });
  writeFile(
    path.join(chats, `${SESSION_B}.title.json`),
    JSON.stringify({ version: 1, displayName: "已命名的会话", source: "manual", updatedAt: "2026-12-09T12:30:00.000Z" })
  );

  const { sessions, warnings } = readQwenSessions(root);
  assert.equal(sessions.length, 2);
  // Newest first by sidecar/start time.
  assert.equal(sessions[0]?.id, SESSION_B);
  assert.equal(sessions[0]?.name, "已命名的会话");
  assert.equal(sessions[0]?.userNamed, true);
  assert.equal(sessions[0]?.updatedAt, "2026-12-09T12:30:00.000Z");
  assert.equal(sessions[0]?.projectPath, cwd);
  assert.equal(sessions[0]?.projectSlug, "d--work-sample");
  assert.equal(sessions[1]?.name, "RabiRoute probe seed");
  assert.equal(sessions[1]?.userNamed, false);
  assert.deepEqual(warnings, []);
});

test("会话扫描：archive 里的会话不算可续投，但能被识别为已归档", t => {
  const root = privateRoot(t);
  const cwd = "D:\\work\\sample";
  const chats = chatsDirFor(root, cwd);
  writeChatLog(path.join(chats, "archive"), ARCHIVED, {
    sessionId: ARCHIVED,
    startTime: "2026-12-01T10:00:00.000Z",
    cwd
  });
  const { sessions } = readQwenSessions(root);
  assert.equal(sessions.length, 0);
  assert.equal(isSessionArchived(root, ARCHIVED), true);
  assert.equal(describeSessionState(root, ARCHIVED), "archived");
  assert.equal(describeSessionState(root, SESSION_A), "absent");
  assert.equal(describeSessionState(root, "not-a-uuid"), "invalid");
  assert.equal(describeSessionState(root, ""), "absent");
});

test("会话扫描：缺 cwd 的会话给出可行动 warning，而不是猜项目", t => {
  const root = privateRoot(t);
  const chats = chatsDirFor(root, "D:\\work\\sample");
  writeChatLog(chats, SESSION_A, { sessionId: SESSION_A, startTime: "2026-12-09T10:00:00.000Z", prompt: "no cwd here" });
  const { sessions, warnings } = readQwenSessions(root);
  assert.equal(sessions.length, 1);
  assert.equal(sessions[0]?.projectPath, undefined);
  assert.ok(warnings.some(warning => warning.includes("缺少项目目录记录")));
});

test("会话扫描：tmp/<project-hash>/chats 旧布局同样被读取", t => {
  const root = privateRoot(t);
  const cwd = "D:\\work\\sample";
  const legacyChats = path.join(root, "tmp", "6bb3a8a162e5d642fa396b0b31cc754393d0c39622f702b5f388ae5bec1e0b9a", "chats");
  writeChatLog(legacyChats, SESSION_A, { sessionId: SESSION_A, startTime: "2026-12-09T09:00:00.000Z", cwd, prompt: "legacy" });
  const { sessions } = readQwenSessions(root);
  assert.equal(sessions.length, 1);
  assert.equal(sessions[0]?.id, SESSION_A);
});

test("项目聚合按会话 cwd 归并，并按会话数排序", t => {
  const root = privateRoot(t);
  const first = "D:\\work\\sample";
  const second = "G:\\work\\Other";
  writeChatLog(chatsDirFor(root, first), SESSION_A, { sessionId: SESSION_A, startTime: "2026-12-09T10:00:00.000Z", cwd: first });
  writeChatLog(chatsDirFor(root, second), SESSION_B, { sessionId: SESSION_B, startTime: "2026-12-09T11:00:00.000Z", cwd: second, prompt: "other" });
  const { sessions } = readQwenSessions(root);
  const projects = readQwenProjects(root, sessions);
  assert.equal(projects.length, 2);
  assert.deepEqual(projects.map(project => project.path).sort(), [first, second].sort());
  assert.equal(projects.every(project => project.exists === fs.existsSync(project.path)), true);
  assert.equal(projects.reduce((total, project) => total + project.sessionCount, 0), 2);
});

test("discoverQwen：未安装状态下只报告真实的本地数据，不编造项目或会话", t => {
  const root = privateRoot(t);
  const home = path.join(root, "home");
  const discovery = discoverQwen({ QWEN_HOME: path.join(home, ".qwen") }, home);
  assert.equal(discovery.qwenHomeExists, false);
  assert.equal(discovery.sessions.length, 0);
  assert.equal(discovery.projects.length, 0);
  assert.deepEqual(discovery.qwenCliEntries, []);

  const installedHome = path.join(root, ".qwen");
  writeFile(path.join(installedHome, "settings.json"), JSON.stringify({ security: { auth: { selectedType: "openai" } } }));
  writeFile(path.join(installedHome, "installation_id"), "fixture");
  writeChatLog(chatsDirFor(installedHome, "D:\\work\\sample"), SESSION_A, {
    sessionId: SESSION_A,
    startTime: "2026-12-09T10:00:00.000Z",
    cwd: "D:\\work\\sample",
    prompt: "installed home"
  });
  const installed = discoverQwen({ QWEN_HOME: installedHome }, home);
  assert.equal(installed.qwenHomeExists, true);
  assert.equal(installed.sessions.length, 1);
  assert.equal(installed.projects.length, 1);
  assert.deepEqual([...detectQwenCliEntries(installedHome)].sort(), ["installation_id", "projects", "settings.json"]);
});

test("QWEN_RUNTIME_DIR 决定会话根目录，而 QWEN_HOME 只决定配置", t => {
  const root = privateRoot(t);
  const home = path.join(root, "home");
  const qwenHome = path.join(home, ".qwen");
  const runtime = path.join(root, "runtime");
  writeFile(path.join(qwenHome, "settings.json"), JSON.stringify({}));
  writeChatLog(chatsDirFor(runtime, "D:\\work\\sample"), SESSION_A, {
    sessionId: SESSION_A,
    startTime: "2026-12-09T10:00:00.000Z",
    cwd: "D:\\work\\sample",
    prompt: "runtime root"
  });
  const discovery = discoverQwen({ QWEN_HOME: qwenHome, QWEN_RUNTIME_DIR: runtime }, home);
  assert.equal(discovery.qwenHome, path.resolve(qwenHome));
  assert.equal(discovery.runtimeBaseDir, path.resolve(runtime));
  assert.equal(discovery.sessions.length, 1);
});
