import assert from "node:assert/strict";
import test from "node:test";
import { searchNavigation } from "../src/workspace/searchNavigation";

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
  function press(key: string, isComposing = false, keyCode = 0) {
    let prevented = false;
    keyboard.navigate({ key, isComposing, keyCode, preventDefault() { prevented = true; } } as KeyboardEvent);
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
