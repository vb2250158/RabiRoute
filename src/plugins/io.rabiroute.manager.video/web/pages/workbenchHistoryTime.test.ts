import assert from "node:assert/strict";
import test from "node:test";
import { formatWorkbenchHistoryTime, fullWorkbenchHistoryTime } from "./workbenchHistoryTime";

test("versions under six hours old use elapsed time, even across midnight", () => {
  const now = new Date(2026, 11, 6, 1, 20, 0);
  const ago = (minutes: number) => new Date(now.getTime() - minutes * 60_000).toISOString();
  assert.equal(formatWorkbenchHistoryTime(ago(.5), now), "刚刚");
  assert.equal(formatWorkbenchHistoryTime(ago(17), now), "17 分钟前");
  assert.equal(formatWorkbenchHistoryTime(ago(130), now), "2 小时前");
  assert.equal(formatWorkbenchHistoryTime(ago(359.9), now), "5 小时前");
});

test("after six hours, today and yesterday follow the browser's local calendar", () => {
  const now = new Date(2026, 0, 2, 14, 0, 0);
  assert.equal(formatWorkbenchHistoryTime(new Date(2026, 0, 2, 8, 0).toISOString(), now), "今天 08:00");
  assert.equal(formatWorkbenchHistoryTime(new Date(2026, 0, 1, 23, 5).toISOString(), now), "昨天 23:05");
  assert.equal(formatWorkbenchHistoryTime(new Date(2025, 11, 31, 22, 10).toISOString(), now), "2025-12-31 22:10");
});

test("a full label includes the local date, clock and seconds", () => {
  assert.equal(fullWorkbenchHistoryTime(new Date(2026, 10, 6, 9, 3, 2).toISOString()), "2026-11-06 09:03:02");
  assert.equal(formatWorkbenchHistoryTime("not-a-date"), "未知时间");
});
