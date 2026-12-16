import assert from "node:assert/strict";
import test from "node:test";
import { nextMidnight, nextMinute, nextSecond, subscribeDisplayTime } from "../src/displayClock";
import { homePeriod, nextHomeChange } from "../src/workspace/homeClock";
import { sessionTime } from "../src/historySessionState";

test("the home clock only wakes at a greeting change or local date rollover", () => {
  const periods = [[0, 5, "夜深了"], [5, 11, "早上好"], [11, 14, "中午好"], [14, 18, "下午好"], [18, 24, "晚上好"]] as const;
  for (const [start, end, greeting] of periods) {
    const begin = new Date(2026, 11, 31, start);
    const until = new Date(2026, 11, 31, end);
    const last = new Date(until.getTime() - 1);
    assert.equal(homePeriod(begin).greeting, greeting);
    assert.equal(homePeriod(last).greeting, greeting);
    assert.equal(nextHomeChange(begin), until.getTime() - begin.getTime());
    assert.equal(nextHomeChange(last), 1);
    assert.notEqual(homePeriod(until).greeting, greeting);
  }
  const last = new Date(2026, 11, 31, 23, 59, 59, 999);
  const midnight = new Date(last.getTime() + 1);
  assert.equal(nextHomeChange(last), nextMidnight(last));
  assert.equal(sessionTime(last.toISOString(), "en", last), "23:59");
  assert.match(sessionTime(last.toISOString(), "en", midnight), /2026/);
});

test("clock faces align to the next second, minute, or local calendar day", () => {
  const now = new Date(2026, 2, 8, 0, 0, 17, 765);
  assert.equal(nextSecond(now), 235);
  assert.equal(nextMinute(now), 42_235);
  assert.equal(nextMidnight(now), new Date(2026, 2, 9).getTime() - now.getTime());
  assert.equal(nextMinute(new Date(2026, 0, 1)), 60_000);
  assert.equal(nextSecond(new Date(2026, 0, 1)), 1_000);
});

test("visible faces share deadlines, suspend in the background and resync without replay", t => {
  const win = Object.assign(new EventTarget(), { setTimeout: globalThis.setTimeout, clearTimeout: globalThis.clearTimeout });
  const doc = Object.assign(new EventTarget(), { hidden: false });
  const prior = { window: Object.getOwnPropertyDescriptor(globalThis, "window"), document: Object.getOwnPropertyDescriptor(globalThis, "document") };
  t.after(() => {
    for (const [key, value] of Object.entries(prior)) {
      if (value) Object.defineProperty(globalThis, key, value);
      else Reflect.deleteProperty(globalThis, key);
    }
  });
  Object.defineProperties(globalThis, {
    window: { value: win, configurable: true },
    document: { value: doc, configurable: true }
  });
  const scheduled: number[] = [];
  const pending = new Map<number, () => void>();
  Object.assign(win, {
    setTimeout(run: () => void, ms: number) {
      const id = scheduled.push(ms);
      pending.set(id, run);
      return id;
    },
    clearTimeout(id: number) { pending.delete(id); }
  });
  t.mock.timers.enable({ apis: ["Date"], now: 999 });
  const a: number[] = [];
  const b: number[] = [];
  const first = subscribeDisplayTime(nextSecond, date => a.push(date.getTime()));
  const other = subscribeDisplayTime(nextSecond, date => b.push(date.getTime()));
  t.after(first);
  t.after(other);
  assert.deepEqual(scheduled, [1]);
  t.mock.timers.tick(1);
  pending.get(1)!();
  assert.deepEqual(a, [999, 1_000]);
  assert.deepEqual(b, a);
  assert.deepEqual(scheduled, [1, 1_000]);
  doc.hidden = true;
  doc.dispatchEvent(new Event("visibilitychange"));
  assert.equal(pending.size, 0);
  win.dispatchEvent(new Event("focus"));
  t.mock.timers.tick(5_634);
  first();
  doc.hidden = false;
  doc.dispatchEvent(new Event("visibilitychange"));
  assert.deepEqual(b, [999, 1_000, 6_634]);
  assert.equal(a.length, 2);
  assert.equal(scheduled.at(-1), 366);
  win.dispatchEvent(new Event("pagehide"));
  assert.equal(pending.size, 0);
  win.dispatchEvent(new Event("pageshow"));
  assert.equal(pending.size, 1);
  other();
  assert.equal(pending.size, 0);
  const count = scheduled.length;
  win.dispatchEvent(new Event("focus"));
  doc.dispatchEvent(new Event("visibilitychange"));
  assert.equal(scheduled.length, count);
});
