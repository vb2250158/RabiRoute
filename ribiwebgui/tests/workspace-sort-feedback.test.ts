import assert from "node:assert/strict";
import test from "node:test";
import { nextTick } from "vue";
import { arrangeMenu, moveLink, readMenu, saveOrder, type NavLink } from "../src/workspace/navigation";
import { followMove, menuGap } from "../src/workspace/sortFeedback";

const links: NavLink[] = ["home", "role.agent-sessions", "global.video", "global.settings"].map(routeId => ({
  routeId, title: routeId, icon: "", to: "/"
}));

test("drag markers exclude the source row and predict the exact persisted position", () => {
  const prefs = readMenu(JSON.stringify({ hidden: ["global.video"], order: { services: ["missing-plugin"] } }));
  const [daily, services, system] = arrangeMenu(links, prefs, true);
  const groups = [daily, services, system];
  assert.equal(menuGap(daily, "", 0), undefined);
  assert.equal(menuGap(daily, "role.agent-sessions", 1), undefined);
  assert.equal(menuGap(daily, "role.agent-sessions", 2), undefined);
  const apply = (group: typeof daily, source: string, index: number) => {
    const gap = menuGap(group, source, index);
    assert.ok(gap);
    moveLink(groups, source, gap.group, gap.before);
    saveOrder(groups, prefs);
    const restored = arrangeMenu(links, readMenu(JSON.stringify(prefs)), true);
    assert.deepEqual(restored, groups);
  };
  apply(daily, "home", 3);
  assert.deepEqual(prefs.order.daily, ["role.agent-sessions", "global.video", "home"]);
  apply(daily, "home", 0);
  assert.deepEqual(prefs.order.daily, ["home", "role.agent-sessions", "global.video"]);
  apply(services, "role.agent-sessions", 0);
  apply(services, "global.settings", 0);
  assert.deepEqual(prefs.order.services, ["global.settings", "role.agent-sessions", "missing-plugin"]);
  assert.deepEqual(prefs.hidden, ["global.video"]);
  assert.deepEqual(prefs.order.system, []);
});

test("keyboard moves follow the same item into a new group, falling back to the enabled direction at an edge", async () => {
  const actions: string[] = [];
  const button = (move: string) => ({ dataset: { move }, focus: () => actions.push(move) });
  const enabled = [button("up"), button("down")];
  const rows = [
    { dataset: { sortId: "another" } },
    { dataset: { sortId: "selected" }, querySelectorAll: () => enabled, scrollIntoView: () => actions.push("scroll") }
  ];
  const trigger = { dataset: { move: "down" }, closest: () => ({ querySelectorAll: () => rows }) };
  const click = (detail: number) => followMove({ detail, currentTarget: trigger } as unknown as MouseEvent, "selected");
  click(0);
  assert.deepEqual(actions, []);
  await nextTick();
  click(0);
  enabled.pop();
  await nextTick();
  click(1);
  await nextTick();
  assert.deepEqual(actions, ["down", "scroll", "up", "scroll"]);
});
