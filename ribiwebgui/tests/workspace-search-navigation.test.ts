import assert from "node:assert/strict";
import test from "node:test";
import { searchNavigation, searchRecovery, searchMatcher } from "../src/workspace/searchNavigation";

test("an empty search returns recent rows without resolving labels for the directory", () => {
  const source = Array.from({ length: 500 }, (_, i) => i);
  const search = searchMatcher("");
  assert.equal(search.matches("设置"), true);
  for (const limit of [5, 18]) {
    assert.deepEqual(search.rows(source, limit, () => assert.fail("unexpected label lookup")), source.slice(0, limit));
  }
});

test("search stops at the visible match limit and keeps multi-field matching and order", () => {
  const source = Array.from({ length: 500 }, (_, i) => i);
  const search = searchMatcher("codex   项目");
  let visited = 0;
  const result = search.rows(source, 40, i => {
    visited++;
    return ["Codex", i % 2 ? "项目 A" : "其他"];
  });
  assert.deepEqual(result, source.filter(i => i % 2).slice(0, 40));
  assert.equal(visited, 80);
  assert.deepEqual(search.rows(source, 18, i => ["Codex", i === 499 ? "项目" : "其他"]), [499]);
});

function dialog(...ids: string[]) {
  const opened: string[] = [], scrolled: string[] = [];
  let scans = 0;
  function row(id: string) {
    const classes = new Set<string>();
    return {
      dataset: { searchId: id },
      classList: { add: (name: string) => classes.add(name), remove: (name: string) => classes.delete(name) },
      highlighted: () => classes.has("ws-focused"),
      click: () => opened.push(id),
      scrollIntoView: () => scrolled.push(id)
    };
  }
  let items = ids.map(row);
  const area = {
    scrollTop: 0,
    contains: (target: ReturnType<typeof row>) => items.includes(target),
    querySelector: () => items[0] ?? null,
    querySelectorAll() { scans++; return items; }
  };
  const keyboard = searchNavigation(() => area as unknown as HTMLElement);
  keyboard.reset();
  function press(key: string, isComposing = false, keyCode = 0, repeat = false) {
    let prevented = false;
    keyboard.navigate({ key, isComposing, keyCode, repeat, preventDefault() { prevented = true; } } as KeyboardEvent);
    return prevented;
  }
  return {
    keyboard, press, opened, scrolled, area, scans: () => scans,
    selected: () => items.filter(r => r.highlighted()).map(r => r.dataset.searchId),
    replace(...next: string[]) { items = next.map(row); keyboard.refresh(); }
  };
}

test("results from a slower source keep the highlighted device in view and Enter opens that exact target", () => {
  const d = dialog("device:a", "device:b");
  d.press("ArrowDown");
  d.replace("session:a", "session:b", "device:a", "device:b");
  assert.deepEqual(d.selected(), ["device:b"]);
  assert.deepEqual(d.scrolled, ["device:b", "device:b"]);
  d.press("Enter");
  assert.deepEqual(d.opened, ["device:b"]);
  d.press("ArrowUp");
  assert.deepEqual(d.selected(), ["device:a"]);
});

test("a removed result or pointer movement never redirects Enter to a different row", () => {
  const d = dialog("route:home", "route:chat", "setup");
  d.press("ArrowDown");
  d.replace("route:home", "setup");
  assert.deepEqual(d.selected(), []);
  d.press("Enter");
  d.press("ArrowUp");
  assert.deepEqual(d.selected(), ["setup"]);
  d.keyboard.clear();
  d.replace("route:home", "route:chat", "setup");
  d.press("Enter");
  assert.deepEqual(d.opened, []);
  d.press("ArrowDown");
  assert.deepEqual(d.selected(), ["route:home"]);
});

test("new queries reset the scroll and accept the first asynchronous match, including after an empty reply", () => {
  const d = dialog();
  d.replace();
  d.press("Enter");
  d.replace("session:one", "session:two");
  assert.deepEqual(d.selected(), ["session:one"]);
  d.press("ArrowUp");
  assert.deepEqual(d.selected(), ["session:two"]);
  d.area.scrollTop = 300;
  d.keyboard.reset();
  assert.equal(d.area.scrollTop, 0);
  d.press("Enter");
  assert.deepEqual(d.opened, ["session:one"]);
});

test("typing and IME candidate selection leave the result list alone", () => {
  const d = dialog("session:a", "session:b");
  for (const key of ["ArrowDown", "ArrowUp", "Enter"]) {
    assert.equal(d.press(key, true), false);
    assert.equal(d.press(key, false, 229), false);
  }
  for (const key of ["r", "Tab", "Backspace", "Escape"]) assert.equal(d.press(key), false);
  assert.equal(d.scans(), 0);
  assert.deepEqual(d.selected(), ["session:a"]);
  assert.deepEqual(d.opened, []);
});

test("a partial search retries only missing directories and keeps the selected device", () => {
  const calls: string[] = [];
  const d = dialog("device:a", "device:b");
  d.press("ArrowDown");
  const source = (name: string, incomplete: boolean, busy = false) => ({
    incomplete, busy, refresh: () => { calls.push(name); }
  });
  const sessions = source("sessions", true);
  const devices = source("devices", false);
  const warning = searchRecovery([sessions], devices);
  assert.equal(warning?.message, "未能加载全部会话");
  warning?.retry();
  assert.deepEqual(calls, ["sessions"]);
  d.replace("session:new", "device:a", "device:b");
  d.press("Enter");
  assert.deepEqual(d.opened, ["device:b"]);
  assert.equal(searchRecovery([source("sessions", false)], devices), undefined);
  const failedDevices = searchRecovery([source("sessions", false)], source("devices", true));
  assert.equal(failedDevices?.message, "未能加载全部设备");
  failedDevices?.retry();
  assert.deepEqual(calls, ["sessions", "devices"]);
});

test("a search retry never restarts an in-flight directory", () => {
  const calls: string[] = [];
  const threads = { incomplete: true, busy: true, refresh: () => { calls.push("threads"); } };
  const devices = { incomplete: true, busy: true, refresh: () => { calls.push("devices"); } };
  const waiting = searchRecovery([threads], devices);
  assert.equal(waiting?.busy, true);
  assert.equal(waiting?.message, "未能加载全部会话和设备");
  waiting?.retry();
  assert.deepEqual(calls, []);
  const available = searchRecovery([threads], { ...devices, busy: false });
  assert.equal(available?.busy, false);
  available?.retry();
  assert.deepEqual(calls, ["devices"]);
});

test("holding Enter after a retry does not open a result and held arrows still move", () => {
  const d = dialog("session:a", "session:b", "device:c");
  d.press("ArrowDown", false, 0, true);
  assert.deepEqual(d.selected(), ["session:b"]);
  d.keyboard.reveal();
  assert.deepEqual(d.scrolled, ["session:b", "session:b"]);
  assert.equal(d.press("Enter", false, 0, true), true);
  assert.deepEqual(d.opened, []);
  d.press("Enter");
  assert.deepEqual(d.opened, ["session:b"]);
});


test("shared and native sessions share one warning but retry independently", () => {
  const calls: string[] = [];
  const source = (name: string, incomplete = false, busy = false) => ({
    incomplete, busy, refresh: () => { calls.push(name); }
  });
  const shared = source("shared", true);
  const devices = source("devices");
  const warning = searchRecovery([source("native"), shared], devices);
  assert.equal(warning?.message, "未能加载全部会话");
  warning?.retry();
  assert.deepEqual(calls, ["shared"]);
  const both = searchRecovery([source("native", true), { ...shared, busy: true }], source("devices", true));
  assert.equal(both?.message, "未能加载全部会话和设备");
  both?.retry();
  assert.deepEqual(calls, ["shared", "native", "devices"]);
  assert.equal(searchRecovery([source("native"), { ...shared, busy: true }], devices)?.busy, true);
  assert.equal(searchRecovery([source("native"), source("shared")], devices), undefined);
});
