import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  describeKimiSessionState,
  detectKimiDataEntries,
  discoverKimi,
  normalizeProjectPath,
  readKimiProjects,
  readKimiSessions,
  readSessionIndexRows
} from "./kimiCliContract.js";

function privateRoot(t: TestContext): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "rabi-kimi-discovery-"));
  t.after(() => {
    assert.equal(path.dirname(root), path.resolve(os.tmpdir()));
    assert.ok(path.basename(root).startsWith("rabi-kimi-discovery-"));
    fs.rmSync(root, { recursive: true, force: true });
  });
  return root;
}

function writeFile(filePath: string, content: string): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, content, "utf8");
}

function writeSession(
  kimiHome: string,
  workspaceId: string,
  sessionId: string,
  state: Record<string, unknown>
): void {
  writeFile(path.join(kimiHome, "sessions", workspaceId, sessionId, "state.json"), `${JSON.stringify(state, null, 2)}\n`);
}

test("会话发现：完整 ID、标题、工作目录、更新时间与归档状态都来自 state.json", t => {
  const root = privateRoot(t);
  const kimiHome = path.join(root, ".kimi-code");
  const projectPath = path.join(root, "workspace", "RabiRoute");
  fs.mkdirSync(projectPath, { recursive: true });
  writeSession(kimiHome, "wd_rabiroute_7c1f9a2b3d4e", "01HZ0000000000000000000001", {
    title: "重构数据库 schema",
    lastPrompt: "重构数据库 schema 第二行",
    cwd: projectPath,
    createdAt: 1_767_000_000_000,
    updatedAt: 1_767_000_600_000,
    archived: false
  });
  writeSession(kimiHome, "wd_rabiroute_7c1f9a2b3d4e", "01HZ0000000000000000000002", {
    lastPrompt: "没有 title 的会话\n多行",
    cwd: projectPath,
    updatedAt: 1_767_000_900_000,
    archived: true
  });

  const { sessions, warnings } = readKimiSessions(kimiHome);
  assert.equal(sessions.length, 2, warnings.join("; "));
  const [newest, older] = sessions;
  // Newest first by updatedAt.
  assert.equal(newest!.id, "01HZ0000000000000000000002");
  assert.equal(newest!.name, "没有 title 的会话 多行");
  assert.equal(newest!.archived, true);
  assert.equal(normalizeProjectPath(newest!.projectPath), normalizeProjectPath(projectPath));
  assert.equal(newest!.userNamed, false);
  assert.equal(older!.id, "01HZ0000000000000000000001");
  assert.equal(older!.name, "重构数据库 schema");
  assert.equal(older!.archived, false);
  assert.equal(older!.updatedAt, new Date(1_767_000_600_000).toISOString());
  assert.equal(newest!.updatedAt, new Date(1_767_000_900_000).toISOString());
});

test("会话 ID 是身份：目录名不是 UUID 形式也按完整目录名绑定", t => {
  const root = privateRoot(t);
  const kimiHome = path.join(root, ".kimi-code");
  writeSession(kimiHome, "wm_0f7c2a1e-1111-2222-3333-444455556666", "01J2SESSIONPAYLOAD", {
    title: "显式项目工作区",
    cwd: path.join(root, "ws"),
    updatedAt: 1_767_000_000_000
  });
  const { sessions } = readKimiSessions(kimiHome);
  assert.equal(sessions.length, 1);
  assert.equal(sessions[0]!.id, "01J2SESSIONPAYLOAD");
  assert.equal(sessions[0]!.workspaceId, "wm_0f7c2a1e-1111-2222-3333-444455556666");
});

test("state.json 缺失时仍能列出会话，并回退到目录时间", t => {
  const root = privateRoot(t);
  const kimiHome = path.join(root, ".kimi-code");
  const sessionDir = path.join(kimiHome, "sessions", "wd_partial", "01HZPARTIAL");
  fs.mkdirSync(sessionDir, { recursive: true });
  writeFile(path.join(sessionDir, "agents", "main", "wire.jsonl"), "{}\n");

  const { sessions, warnings } = readKimiSessions(kimiHome);
  assert.equal(sessions.length, 1);
  assert.equal(sessions[0]!.id, "01HZPARTIAL");
  // Falls back to the first eight characters of the ID as a display name.
  assert.equal(sessions[0]!.name, "01HZPART");
  assert.ok(sessions[0]!.updatedAt);
  assert.ok(warnings.some(warning => warning.includes("缺少工作目录")));
});

test("session_index.jsonl 只用来补工作目录，非法行不会打断扫描", t => {
  const root = privateRoot(t);
  const kimiHome = path.join(root, ".kimi-code");
  const projectPath = path.join(root, "workspace", "indexed");
  fs.mkdirSync(projectPath, { recursive: true });
  writeSession(kimiHome, "wd_indexed", "01HZINDEXED", { title: "索引补充", updatedAt: 1_767_000_000_000 });
  writeFile(path.join(kimiHome, "session_index.jsonl"), [
    JSON.stringify({ sessionId: "01HZINDEXED", workDir: projectPath, sessionDir: "sessions/wd_indexed/01HZINDEXED" }),
    "{ this line is half written",
    ""
  ].join("\n"));

  const rows = readSessionIndexRows(kimiHome);
  assert.equal(rows.get("01HZINDEXED")?.workDir, projectPath);
  const { sessions } = readKimiSessions(kimiHome);
  assert.equal(sessions.length, 1);
  assert.equal(normalizeProjectPath(sessions[0]!.projectPath), normalizeProjectPath(projectPath));
});

test("会话状态判定：bound / absent / invalid，绝不猜测", t => {
  const root = privateRoot(t);
  const kimiHome = path.join(root, ".kimi-code");
  writeSession(kimiHome, "wd_x", "01HZBOUND", { title: "bound", updatedAt: 1_767_000_000_000 });

  assert.equal(describeKimiSessionState(kimiHome, "01HZBOUND"), "bound");
  assert.equal(describeKimiSessionState(kimiHome, "01HZABSENT"), "absent");
  assert.equal(describeKimiSessionState(kimiHome, ""), "absent");
  assert.equal(describeKimiSessionState(kimiHome, "not a valid id"), "invalid");
  assert.equal(describeKimiSessionState(kimiHome, "../../escape"), "invalid");
});

test("项目列表按会话计数排序，并记录目录是否仍存在", t => {
  const root = privateRoot(t);
  const kimiHome = path.join(root, ".kimi-code");
  const present = path.join(root, "workspace", "present");
  const removed = path.join(root, "workspace", "removed");
  fs.mkdirSync(present, { recursive: true });
  writeSession(kimiHome, "wd_present", "01HZP1", { cwd: present, updatedAt: 1_767_000_000_000 });
  writeSession(kimiHome, "wd_present", "01HZP2", { cwd: present, updatedAt: 1_767_000_100_000 });
  writeSession(kimiHome, "wd_removed", "01HZR1", { cwd: removed, updatedAt: 1_767_000_200_000 });

  const { sessions } = readKimiSessions(kimiHome);
  const projects = readKimiProjects(kimiHome, sessions);
  assert.equal(projects.length, 2);
  assert.equal(normalizeProjectPath(projects[0]!.path), normalizeProjectPath(present));
  assert.equal(projects[0]!.sessionCount, 2);
  assert.equal(projects[0]!.exists, true);
  const gone = projects.find(project => normalizeProjectPath(project.path) === normalizeProjectPath(removed));
  assert.equal(gone?.exists, false);
});

test("数据目录探测只报告存在的条目，并说明残留目录", t => {
  const root = privateRoot(t);
  const kimiHome = path.join(root, ".kimi-code");
  fs.mkdirSync(kimiHome, { recursive: true });
  assert.deepEqual(detectKimiDataEntries(kimiHome), []);
  const discovery = discoverKimi({ KIMI_CODE_HOME: kimiHome }, root);
  assert.equal(discovery.kimiHomeExists, true);
  assert.equal(discovery.sessions.length, 0);
  assert.ok(discovery.warnings.some(warning => warning.includes("残留目录")));

  writeFile(path.join(kimiHome, "config.toml"), 'default_model = "kimi-code/kimi-for-coding"\n');
  fs.mkdirSync(path.join(kimiHome, "sessions"), { recursive: true });
  assert.deepEqual(detectKimiDataEntries(kimiHome).sort(), ["config.toml", "sessions"]);
  const configured = discoverKimi({ KIMI_CODE_HOME: kimiHome }, root);
  assert.equal(configured.kimiHome, path.resolve(kimiHome));
});
