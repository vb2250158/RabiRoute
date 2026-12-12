import assert from "node:assert/strict";
import test from "node:test";
import { roleActivityAt, sortRoleCardsByLastActive, sortRolesByLastActive } from "../src/roleCatalogOrdering";

const card = (device: string, roleId: string, lastActiveAt?: number, hasRole = true) => ({
  device,
  key: roleId,
  role: hasRole ? { roleId, title: roleId, lastActiveAt } : undefined
});

test("role cards order across every computer by the newest saved activity", () => {
  const cards = [
    card("本机", "Idle"),
    card("本机", "Recent", 300),
    card("公司电脑", "Older", 100),
    card("公司电脑", "Newest", 900)
  ];
  assert.deepEqual(sortRoleCardsByLastActive(cards).map(item => item.key), ["Newest", "Recent", "Older", "Idle"]);
});

test("cards without a persona follow the role cards and keep the device order among equals", () => {
  const cards = [
    { device: "本机", key: "route-only" },
    card("本机", "Active", 500),
    card("公司电脑", "Twin", 500)
  ];
  assert.deepEqual(sortRoleCardsByLastActive(cards).map(item => item.key), ["Active", "Twin", "route-only"]);
  const stable = sortRoleCardsByLastActive(cards, item => [item.device, item.key]);
  assert.deepEqual(stable.map(item => item.key), ["Active", "Twin", "route-only"]);
});

test("unknown activity never outranks a saved conversation", () => {
  assert.equal(roleActivityAt({}), 0);
  assert.equal(roleActivityAt({ lastActiveAt: Number.NaN }), 0);
  assert.equal(roleActivityAt({ lastActiveAt: -5 }), 0);
  assert.deepEqual(
    sortRolesByLastActive([
      { roleId: "b", title: "B", archivedAt: null },
      { roleId: "a", title: "A", archivedAt: null, lastActiveAt: 1 }
    ]).map(role => role.roleId),
    ["a", "b"]
  );
});
