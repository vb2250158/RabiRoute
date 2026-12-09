import assert from "node:assert/strict";
import test from "node:test";
import {
  clineHistoryTitle,
  latestClineSessionId,
  normalizeClinePath,
  parseClineHistoryJson,
  resolveClineSessionTarget,
  toClineScanSessions,
  type ClineHistoryRecord
} from "./clineSessions.js";

function record(sessionId: string, overrides: Partial<ClineHistoryRecord> = {}): ClineHistoryRecord {
  return {
    sessionId,
    name: sessionId,
    workspace: "C:\\work\\repo-a",
    updatedAt: "2026-12-01T00:00:00.000Z",
    updatedAtMs: Date.parse("2026-12-01T00:00:00.000Z"),
    status: "completed",
    provider: "anthropic",
    model: "claude-sonnet-4-6",
    isSubagent: false,
    userNamed: false,
    ...overrides
  };
}

test("解析真实 SessionHistoryRecord：sessionId / workspaceRoot / metadata.title 优先", () => {
  const stdout = JSON.stringify([
    {
      sessionId: "sess-1",
      workspaceRoot: "C:\\work\\repo-a",
      cwd: "C:\\work\\repo-a",
      status: "completed",
      provider: "anthropic",
      model: "claude-sonnet-4-6",
      prompt: "修复登录 bug",
      updatedAt: "2026-12-01T10:00:00.000Z",
      metadata: { title: "登录修复" },
      isSubagent: false
    }
  ]);
  const records = parseClineHistoryJson(stdout);
  assert.ok(records);
  assert.equal(records.length, 1);
  assert.equal(records[0].sessionId, "sess-1");
  assert.equal(records[0].name, "登录修复");
  assert.equal(records[0].userNamed, true);
  assert.equal(records[0].workspace, "C:\\work\\repo-a");
  assert.equal(records[0].updatedAtMs, Date.parse("2026-12-01T10:00:00.000Z"));
});

test("没有 metadata.title 时用首条 prompt，并标记为非用户命名", () => {
  const records = parseClineHistoryJson(JSON.stringify([{ sessionId: "s2", prompt: "  审计   这个包  ", workspaceRoot: "/repo" }]));
  assert.ok(records);
  assert.equal(records[0].name, "审计 这个包");
  assert.equal(records[0].userNamed, false);
});

test("标题按 CLI 相同规则截断 40 字符", () => {
  const long = "a".repeat(60);
  const { name } = clineHistoryTitle(long, undefined);
  assert.equal(name, `${"a".repeat(40)}...`);
  assert.equal(clineHistoryTitle(undefined, undefined).name, "");
});

test("坏 JSON / 非数组 / 缺 sessionId 的条目不会被当成会话", () => {
  assert.equal(parseClineHistoryJson("not json"), undefined);
  assert.equal(parseClineHistoryJson('{"sessionId":"x"}'), undefined);
  assert.equal(parseClineHistoryJson(""), undefined);
  const records = parseClineHistoryJson(JSON.stringify([{ prompt: "no id" }, { sessionId: "ok" }, { sessionId: "ok" }]));
  assert.ok(records);
  assert.deepEqual(records.map(item => item.sessionId), ["ok"]);
});

test("扫描映射过滤 subagent，并保留 projectPath / updatedAt / status", () => {
  const records = [record("s1", { name: "任务一", userNamed: true }), record("sub", { isSubagent: true })];
  const sessions = toClineScanSessions(records);
  assert.equal(sessions.length, 1);
  assert.equal(sessions[0].id, "s1");
  assert.equal(sessions[0].name, "任务一");
  assert.equal(sessions[0].projectPath, "C:\\work\\repo-a");
  assert.equal(sessions[0].status, "completed");
  assert.equal(sessions[0].userNamed, true);
});

test("按项目路径过滤会话时忽略大小写与斜杠差异", () => {
  const records = [record("s1", { workspace: "C:\\Work\\Repo-A\\" }), record("s2", { workspace: "C:\\work\\repo-b" })];
  const sessions = toClineScanSessions(records, { projectPath: "c:/work/repo-a" });
  assert.deepEqual(sessions.map(item => item.id), ["s1"]);
  assert.equal(normalizeClinePath("C:\\Work\\Repo-A\\"), normalizeClinePath("c:/work/repo-a"));
});

test("resolver：有效会话 ID 直接续接，名称与 workspace 不能否定它", () => {
  const target = resolveClineSessionTarget({
    savedId: "s1",
    savedName: "完全不同名字",
    workspace: "D:\\other",
    records: [record("s1", { name: "任务一" })]
  });
  assert.deepEqual(target, { mode: "resume", sessionId: "s1", reason: "id" });
});

test("resolver：ID 失效时按名称 + workspace 取唯一最新", () => {
  const target = resolveClineSessionTarget({
    savedId: "gone",
    savedName: "任务一",
    workspace: "C:\\work\\repo-a",
    records: [
      record("old", { name: "任务一", updatedAtMs: Date.parse("2026-11-01T00:00:00.000Z") }),
      record("new", { name: "任务一", updatedAtMs: Date.parse("2026-12-05T00:00:00.000Z") })
    ]
  });
  assert.deepEqual(target, { mode: "resume", sessionId: "new", reason: "name" });
});

test("resolver：最新时间并列时报告 ambiguous，不按数组顺序猜", () => {
  const tie = Date.parse("2026-12-05T00:00:00.000Z");
  const target = resolveClineSessionTarget({
    savedName: "任务一",
    workspace: "C:\\work\\repo-a",
    records: [record("a", { name: "任务一", updatedAtMs: tie }), record("b", { name: "任务一", updatedAtMs: tie })]
  });
  assert.equal(target.mode, "ambiguous");
  if (target.mode === "ambiguous") assert.deepEqual([...target.candidates], ["a", "b"]);
});

test("resolver：零匹配返回 create，并区分归档 ID 与无 ID", () => {
  const archived = resolveClineSessionTarget({ savedId: "gone", savedName: "任务一", records: [] });
  assert.deepEqual(archived, { mode: "create", reason: "archived-id" });
  const none = resolveClineSessionTarget({ records: [] });
  assert.deepEqual(none, { mode: "create", reason: "no-id" });
  const idOnly = resolveClineSessionTarget({ savedId: "gone", records: [] });
  assert.deepEqual(idOnly, { mode: "create", reason: "archived-id" });
});

test("resolver：workspace 不一致时不会把别的项目会话当目标", () => {
  const target = resolveClineSessionTarget({
    savedName: "任务一",
    workspace: "C:\\work\\repo-b",
    records: [record("s1", { name: "任务一", workspace: "C:\\work\\repo-a" })]
  });
  assert.equal(target.mode, "create");
});

test("latestClineSessionId 跳过 subagent，并可按时间下限取新建会话", () => {
  const records = [
    record("old", { updatedAtMs: Date.parse("2026-12-01T00:00:00.000Z") }),
    record("sub", { isSubagent: true, updatedAtMs: Date.parse("2026-12-09T00:00:00.000Z") }),
    record("fresh", { updatedAtMs: Date.parse("2026-12-09T01:00:00.000Z") })
  ];
  assert.equal(latestClineSessionId(records), "fresh");
  assert.equal(latestClineSessionId(records, Date.parse("2026-12-09T00:30:00.000Z")), "fresh");
  assert.equal(latestClineSessionId(records, Date.parse("2026-12-09T02:00:00.000Z")), "");
});
