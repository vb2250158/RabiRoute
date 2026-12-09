import assert from "node:assert/strict";
import test from "node:test";
import {
  latestKiloSessionId,
  normalizeKiloPath,
  parseKiloSessionListJson,
  resolveKiloSessionTarget,
  toKiloScanSessions,
  type KiloSessionRecord
} from "./kiloSessions.js";

const row = (overrides: Record<string, unknown>) => ({
  id: "ses_1",
  title: "Fix the login form",
  updated: 1_700_000_000_000,
  created: 1_699_999_000_000,
  projectId: "prj_1",
  directory: "G:\\work\\app",
  status: { type: "idle" },
  ...overrides
});

test("解析 kilo session list 的 JSON 行：字段映射、时间与状态", () => {
  const records = parseKiloSessionListJson(JSON.stringify([
    row({}),
    row({ id: "ses_2", title: "", updated: "2026-12-09T00:00:00.000Z", status: "busy", project: { name: "app", worktree: "G:\\work\\app" } })
  ]));
  assert.ok(records);
  assert.equal(records.length, 2);
  const [first, second] = records;
  assert.equal(first.sessionId, "ses_1");
  assert.equal(first.name, "Fix the login form");
  assert.equal(first.workspace, "G:\\work\\app");
  assert.equal(first.updatedAt, new Date(1_700_000_000_000).toISOString());
  assert.equal(first.updatedAtMs, 1_700_000_000_000);
  assert.equal(first.status, "idle");
  // An empty title must not render a blank row, and the display name is never invented.
  assert.equal(second.name, "ses_2");
  assert.equal(second.status, "busy");
  assert.equal(second.updatedAtMs, Date.parse("2026-12-09T00:00:00.000Z"));
  assert.equal(second.projectName, "app");
});

test("空输出就是零会话（CLI 在列表为空时不打印任何内容）", () => {
  assert.deepEqual(parseKiloSessionListJson(""), []);
  assert.deepEqual(parseKiloSessionListJson("   \n "), []);
});

test("坏输出返回 undefined，不能把读取失败当成没有会话", () => {
  assert.equal(parseKiloSessionListJson("not json"), undefined);
  assert.equal(parseKiloSessionListJson('{"id":"x"}'), undefined);
  assert.equal(parseKiloSessionListJson("null"), undefined);
});

test("重复与缺少 id 的行被丢弃，不会产生两个同名身份", () => {
  const records = parseKiloSessionListJson(JSON.stringify([row({}), row({}), { title: "no id" }]));
  assert.ok(records);
  assert.equal(records.length, 1);
});

test("扫描映射：不解析时保留真实目录与时间，按项目过滤时用规范化路径", () => {
  const records = parseKiloSessionListJson(JSON.stringify([
    row({ id: "a", directory: "G:\\work\\app" }),
    row({ id: "b", directory: "G:\\work\\other" })
  ]));
  assert.ok(records);
  const all = toKiloScanSessions(records);
  assert.equal(all.length, 2);
  assert.equal(all[0].id, "a");
  assert.equal(all[0].projectPath, "G:\\work\\app");
  // Kilo titles are prompt-derived and the list has no user-chosen flag, so this
  // adapter must not assert one.
  assert.equal("userNamed" in all[0], false);

  const filtered = toKiloScanSessions(records, { projectPath: "g:/work/app/" });
  assert.deepEqual(filtered.map(session => session.id), ["a"]);
});

test("normalizeKiloPath 统一斜杠、尾部分隔符与 Windows 大小写", () => {
  assert.equal(normalizeKiloPath("G:\\work\\app"), normalizeKiloPath("g:/work/app/"));
  assert.equal(normalizeKiloPath(""), "");
});

test("latestKiloSessionId 取最新的、且不早于给定时间的一条", () => {
  const records = parseKiloSessionListJson(JSON.stringify([
    row({ id: "old", updated: 1_000 }),
    row({ id: "new", updated: 5_000 })
  ]));
  assert.ok(records);
  assert.equal(latestKiloSessionId(records), "new");
  assert.equal(latestKiloSessionId(records, 2_000), "new");
  assert.equal(latestKiloSessionId(records, 9_000), "");
});

function recordsOf(...entries: Array<Partial<Record<string, unknown>>>): readonly KiloSessionRecord[] {
  const parsed = parseKiloSessionListJson(JSON.stringify(entries.map(entry => row(entry))));
  assert.ok(parsed);
  return parsed;
}

test("resolver：有效完整 ID 直接续接，名称与目录都不能否定它", () => {
  const records = recordsOf(
    { id: "ses_target", title: "Renamed by the CLI", directory: "G:\\work\\elsewhere" },
    { id: "ses_other", title: "Fix the login form", directory: "G:\\work\\app", updated: 1_800_000_000_000 }
  );
  const target = resolveKiloSessionTarget({
    savedId: "ses_target",
    savedName: "Fix the login form",
    workspace: "G:\\work\\app",
    records
  });
  assert.deepEqual(target, { mode: "resume", sessionId: "ses_target", workspace: "G:\\work\\elsewhere", reason: "id" });
});

test("resolver：ID 失效时按名称 + 工作目录取最新的一条", () => {
  const records = recordsOf(
    { id: "older", title: "同名", updated: 1_000 },
    { id: "newer", title: "同名", updated: 9_000 },
    { id: "other-project", title: "同名", updated: 99_000, directory: "G:\\work\\other" }
  );
  const target = resolveKiloSessionTarget({ savedId: "gone", savedName: "同名", workspace: "G:\\work\\app", records });
  assert.equal(target.mode, "resume");
  assert.equal(target.mode === "resume" ? target.sessionId : "", "newer");
  assert.equal(target.mode === "resume" ? target.reason : "", "name");
});

test("resolver：最新时间并列时要求用户选择，不按返回顺序猜", () => {
  const records = recordsOf(
    { id: "tie-a", title: "同名", updated: 5_000 },
    { id: "tie-b", title: "同名", updated: 5_000 }
  );
  const target = resolveKiloSessionTarget({ savedName: "同名", workspace: "G:\\work\\app", records });
  assert.equal(target.mode, "ambiguous");
  assert.deepEqual(target.mode === "ambiguous" ? [...target.candidates] : [], ["tie-a", "tie-b"]);
});

test("resolver：零匹配与无 ID 分别给出可区分的创建原因", () => {
  const records = recordsOf({});
  assert.deepEqual(resolveKiloSessionTarget({ records }), { mode: "create", reason: "no-id" });
  assert.deepEqual(
    resolveKiloSessionTarget({ savedId: "gone", records }),
    { mode: "create", reason: "stale-id" }
  );
  assert.deepEqual(
    resolveKiloSessionTarget({ savedName: "不存在的名字", workspace: "G:\\work\\app", records }),
    { mode: "create", reason: "no-id" }
  );
  // A saved id plus a saved name that has no match is still a stale id, not a new name.
  assert.deepEqual(
    resolveKiloSessionTarget({ savedId: "gone", savedName: "不存在的名字", workspace: "G:\\work\\app", records }),
    { mode: "create", reason: "stale-id" }
  );
});
