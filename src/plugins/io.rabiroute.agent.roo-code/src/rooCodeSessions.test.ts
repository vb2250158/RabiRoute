import assert from "node:assert/strict";
import test from "node:test";
import {
  isRooCodeSessionId,
  mergeRooCodeSessionLists,
  normalizeRooCodePath,
  parseRooCodeSessionsJson,
  resolveRooCodeSessionTarget,
  rooCodeSessionTitle,
  toRooCodeScanSessions,
  type RooCodeSessionRecord
} from "./rooCodeSessions.js";

const UUID_A = "018f7fc8-7c96-7f7c-98aa-2ec4ff7f6d87";
const UUID_B = "018f7fc8-7c96-7f7c-98aa-2ec4ff7f6d88";

function record(sessionId: string, overrides: Partial<RooCodeSessionRecord> = {}): RooCodeSessionRecord {
  return {
    sessionId,
    name: sessionId,
    workspace: "C:\\work\\repo-a",
    updatedAt: "2026-12-01T00:00:00.000Z",
    updatedAtMs: Date.parse("2026-12-01T00:00:00.000Z"),
    mode: "code",
    status: "completed",
    userNamed: false,
    ...overrides
  };
}

test("解析真实 list sessions 输出：{workspace, sessions:[{id,task,ts}]}", () => {
  const stdout = JSON.stringify({
    workspace: "C:\\work\\repo-a",
    sessions: [
      { id: UUID_A, task: "修复登录 bug", ts: Date.parse("2026-12-01T10:00:00.000Z"), workspace: "C:\\work\\repo-a", mode: "code", status: "completed" }
    ]
  });
  const list = parseRooCodeSessionsJson(stdout);
  assert.ok(list);
  assert.equal(list.workspace, "C:\\work\\repo-a");
  assert.equal(list.records.length, 1);
  assert.equal(list.records[0].sessionId, UUID_A);
  assert.equal(list.records[0].name, "修复登录 bug");
  assert.equal(list.records[0].updatedAt, "2026-12-01T10:00:00.000Z");
  // Roo Code has no user-set task title, so a name is always the task text.
  assert.equal(list.records[0].userNamed, false);
});

test("缺 ts 的条目保留空时间而不是编造时间，缺 id 的条目被丢弃", () => {
  const list = parseRooCodeSessionsJson(JSON.stringify({
    workspace: "/repo",
    sessions: [{ id: UUID_A, task: "x" }, { task: "no id" }]
  }));
  assert.ok(list);
  assert.equal(list.records.length, 1);
  assert.equal(list.records[0].updatedAt, "");
  assert.equal(list.records[0].updatedAtMs, 0);
});

test("非文档形状返回 undefined，而不是冒充空列表", () => {
  assert.equal(parseRooCodeSessionsJson("not json"), undefined);
  assert.equal(parseRooCodeSessionsJson(""), undefined);
  assert.equal(parseRooCodeSessionsJson("[]"), undefined);
  assert.equal(parseRooCodeSessionsJson('{"workspace":"/repo"}'), undefined);
});

test("标题按 CLI 自身规则折叠空白并截断 120 字符", () => {
  assert.equal(rooCodeSessionTitle("  审计   这个包  "), "审计 这个包");
  assert.equal(rooCodeSessionTitle(""), "");
  const long = "a".repeat(200);
  assert.equal(rooCodeSessionTitle(long).length, 120);
  assert.ok(rooCodeSessionTitle(long).endsWith("..."));
});

test("会话 ID 校验与 CLI 的 UUID 规则一致", () => {
  assert.equal(isRooCodeSessionId(UUID_A), true);
  assert.equal(isRooCodeSessionId(UUID_A.toUpperCase()), true);
  assert.equal(isRooCodeSessionId("rabi-1"), false);
  assert.equal(isRooCodeSessionId(""), false);
  assert.equal(isRooCodeSessionId("018f7fc8-7c96-9f7c-98aa-2ec4ff7f6d87"), false);
});

test("扫描映射按项目路径过滤并忽略大小写与斜杠差异", () => {
  const records = [record(UUID_A, { workspace: "C:\\Work\\Repo-A\\" }), record(UUID_B, { workspace: "C:\\work\\repo-b" })];
  const sessions = toRooCodeScanSessions(records, { projectPath: "c:/work/repo-a" });
  assert.deepEqual(sessions.map(item => item.id), [UUID_A]);
  assert.equal(normalizeRooCodePath("C:\\Work\\Repo-A\\"), normalizeRooCodePath("c:/work/repo-a"));
});

test("没有任务文本时用会话 ID 占位，避免空行无法选择", () => {
  const sessions = toRooCodeScanSessions([record(UUID_A, { name: "" })]);
  assert.equal(sessions[0].name, UUID_A);
});

test("多工作区列表按会话 ID 去重并保留最新", () => {
  const merged = mergeRooCodeSessionLists([
    { workspace: "/a", records: [record(UUID_A, { updatedAtMs: 1, workspace: "/a" }), record(UUID_B, { updatedAtMs: 5, workspace: "/a" })] },
    { workspace: "/b", records: [record(UUID_A, { updatedAtMs: 9, workspace: "/b" })] }
  ]);
  assert.deepEqual(merged.map(item => item.sessionId), [UUID_A, UUID_B]);
  assert.equal(merged[0].workspace, "/b");
});

test("resolver：有效 UUID 直接续接，名称与 workspace 不能否定它", () => {
  const target = resolveRooCodeSessionTarget({
    savedId: UUID_A,
    savedName: "完全不同名字",
    workspace: "/other",
    records: [record(UUID_A, { name: "任务一" })]
  });
  assert.deepEqual(target, { mode: "resume", sessionId: UUID_A, reason: "id" });
});

test("resolver：非 UUID 的保存值报告 invalid-id，不静默新建任务", () => {
  const target = resolveRooCodeSessionTarget({ savedId: "rabi-1", records: [record(UUID_A)] });
  assert.deepEqual(target, { mode: "invalid-id", sessionId: "rabi-1" });
});

test("resolver：未设置 ID 时按名称 + workspace 取唯一最新", () => {
  const target = resolveRooCodeSessionTarget({
    savedName: "任务一",
    workspace: "C:\\work\\repo-a",
    records: [
      record(UUID_A, { name: "任务一", updatedAtMs: Date.parse("2026-11-01T00:00:00.000Z") }),
      record(UUID_B, { name: "任务一", updatedAtMs: Date.parse("2026-12-05T00:00:00.000Z") })
    ]
  });
  assert.deepEqual(target, { mode: "resume", sessionId: UUID_B, reason: "name" });
});

test("resolver：最新时间并列时报告 ambiguous，不按数组顺序猜", () => {
  const tie = Date.parse("2026-12-05T00:00:00.000Z");
  const target = resolveRooCodeSessionTarget({
    savedName: "任务一",
    workspace: "C:\\work\\repo-a",
    records: [record(UUID_A, { name: "任务一", updatedAtMs: tie }), record(UUID_B, { name: "任务一", updatedAtMs: tie })]
  });
  assert.equal(target.mode, "ambiguous");
  if (target.mode === "ambiguous") assert.deepEqual([...target.candidates], [UUID_A, UUID_B]);
});

test("resolver：保留完整 ID，只有空目标才创建", () => {
  assert.deepEqual(resolveRooCodeSessionTarget({ savedId: UUID_A, savedName: "任务一", records: [] }), { mode: "resume", sessionId: UUID_A, reason: "id" });
  assert.deepEqual(resolveRooCodeSessionTarget({ savedName: "任务一", records: [] }), { mode: "not-found", name: "任务一" });
  assert.deepEqual(resolveRooCodeSessionTarget({ records: [] }), { mode: "create" });
});

test("resolver：workspace 不一致时不会把别的项目会话当目标", () => {
  const target = resolveRooCodeSessionTarget({
    savedName: "任务一",
    workspace: "C:\\work\\repo-b",
    records: [record(UUID_A, { name: "任务一", workspace: "C:\\work\\repo-a" })]
  });
  assert.equal(target.mode, "not-found");
});
