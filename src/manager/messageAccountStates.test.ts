import assert from "node:assert/strict";
import test from "node:test";
import type { GatewayDefinition } from "../shared/gatewayConfigModel.js";
import type { GatewayRuntimeState } from "../shared/gatewayRuntimeState.js";
import { messageAccountStates } from "./messageAccountStates.js";

const route: GatewayDefinition = {
  id: "box", gatewayPort: 9000, enabled: true, messageServiceConnection: true,
  messageAdapters: ["napcat", "wecom"], agentRoleId: "Role",
  napcatInstances: ["one", "two"].map((id, i) => ({ id, gatewayPort: 9001 + i, httpUrl: "http://localhost",
    botUserId: i + 1, botNickname: "Saved " + id, accessToken: "omit-config" }))
};
const runtime: GatewayRuntimeState = { id: "box", running: true, lifecycleState: "ready",
  pid: 101, startedAt: "2026-01-01T00:00:00Z", stoppedAt: null };
const qq = (instanceId: string) => ({ gatewayId: "box", adapter: "napcat", instanceId,
  name: "QQ " + instanceId, acceptsLegacyInstance: false });
const inbox = { gatewayId: "box", adapter: "wecom", name: "Inbox", acceptsLegacyInstance: true };
const table = [
  { routeId: "another", id: "one", loggedIn: false, botNickname: "omit-other" },
  { routeId: "box", id: "one", loggedIn: true, botUserId: 11, botNickname: "New", token: "omit-session" },
  { routeId: "box", id: "two", loggedIn: false, botUserId: 22 },
  { routeId: "box", id: "hidden", loggedIn: true, botUserId: "omit-hidden" }
];
function record() {
  return { ...runtime, roleInfo: { selectedRoleId: "Role", selectedRoleTitle: "Display", selectedRoleContent: "omit-content" },
    gatewayStatus: { napcatInstances: table, napcat: { loggedIn: true, botUserId: "omit-fallback" },
      messageAdapters: { wecom: { connected: true, authenticated: false, password: "omit-secret" } } } };
}

test("cards use the exact account and route without exposing configuration, logs or another account", () => {
  const cached = { ...record(), log: ["omit-log"], adapterLogs: { demo: "omit-body" } };
  const [first, second, mail] = messageAccountStates([qq("one"), qq("two"), inbox], [route],
    { records: [cached], state: "ready" }, () => runtime);
  assert.deepEqual([first.label, first.loggedIn, first.roleId, first.roleTitle], ["11 / New", true, "Role", "Display"]);
  assert.deepEqual([second.label, second.loggedIn], ["22", false]);
  assert.deepEqual([mail.connected, mail.authenticated], [true, false]);
  assert.doesNotMatch(JSON.stringify([first, second, mail]), /omit-|http:|credential|pid|gatewayStatus|\/\//);
});

test("a role binding is never inferred from a cached route title", () => {
  for (const [roleId, device] of [["", ""], ["Role", "another"], ["Next", ""]]) {
    const [state] = messageAccountStates([inbox], [{ ...route, agentRoleId: roleId, agentRoleDeviceId: device || undefined }],
      { records: [record()], state: "ready" }, () => runtime);
    assert.equal(state.roleId ?? "", roleId);
    assert.equal(state.roleTitle, undefined);
    assert.equal(!!state.remoteRole, !!device);
  }
});

test("warming or replaced diagnostics never report a stale login or override disabled inputs", () => {
  const previous = record();
  for (const snapshot of [
    { state: "stale", records: [previous] }, { state: "warming", records: [] },
    { state: "ready", records: [{ ...previous, startedAt: "earlier" }] },
    { state: "refreshing", records: [{ ...previous, pid: 102 }] },
    { state: "ready", records: [{ ...previous, lifecycleState: "stopped" }] }
  ] as const) {
    const [state] = messageAccountStates([qq("one")], [route], snapshot, () => runtime);
    assert.equal(state.loggedIn, undefined);
    assert.equal(state.label, "1 / Saved one");
  }
  const snapshot = { state: "ready" as const, records: [previous] };
  const [disabled] = messageAccountStates([inbox], [{ ...route, enabled: false }], snapshot, () => runtime);
  assert.equal(disabled.enabled, false);
  const [stopped] = messageAccountStates([inbox], [route], snapshot,
    () => ({ ...runtime, lifecycleState: "stopped", running: false, pid: null }));
  assert.equal(stopped.running, false);
  assert.equal(stopped.connected, undefined);
});

test("ambiguous QQ rows never fall back to an account-wide session", () => {
  const cached = record();
  cached.gatewayStatus.napcatInstances = [...table, table[1]];
  const [state] = messageAccountStates([qq("one")], [route], { state: "ready", records: [cached] }, () => runtime);
  assert.equal(state.loggedIn, undefined);
  assert.equal(state.label, "1 / Saved one");
});

test("a shared QQ snapshot is indexed once and only listed accounts are returned", () => {
  let passes = 0;
  const accounts = new Proxy(table, { get(target, key, receiver) {
    if (key === Symbol.iterator) passes++;
    return Reflect.get(target, key, receiver);
  } });
  const saved = record();
  saved.gatewayStatus.napcatInstances = accounts;
  const states = messageAccountStates([qq("one"), qq("two")], [route], { state: "ready", records: [saved] }, () => runtime);
  assert.equal(passes, 1);
  assert.deepEqual(states.map(state => state.instanceId), ["one", "two"]);
});


test("an old single QQ account resolves its own status when the shared table has no rows for this connection", () => {
  const single = { ...route, napcatInstances: [route.napcatInstances![0]] };
  const item = { ...qq("one"), acceptsLegacyInstance: true };
  const legacy = { connected: true, loggedIn: true, botUserId: 505, botNickname: "Current" };
  function display(list: unknown[], identity = {}, target = item) {
    return messageAccountStates([target], [single], { state: "ready", records: [{ ...runtime,
      gatewayStatus: { napcatInstances: list, napcat: { ...legacy, ...identity } } }] }, () => runtime)[0];
  }
  for (const list of [[], [table[0]]]) {
    const state = display(list);
    assert.equal(state.label, "505 / Current");
    assert.equal(state.loggedIn, true);
  }
  for (const state of [display([table[2]]), display([table[1], table[1]]), display([], { routeId: "other" }),
    display([], { id: "other" }), display([], { instanceId: "other" }), display([], {}, qq("one"))]) {
    assert.equal(state.loggedIn, undefined);
    assert.equal(state.label, "1 / Saved one");
  }
});

test("a matching process still drops diagnostics captured for an older account configuration", () => {
  const old = { ...record(), napcatInstances: route.napcatInstances };
  const single = { ...route, napcatInstances: [{ ...route.napcatInstances![0], botUserId: "707", botNickname: "New account" }] };
  for (const account of [old, { ...old, napcatInstances: [route.napcatInstances![1]] }]) {
    const [state] = messageAccountStates([qq("one")], [single],
      { state: "refreshing", records: [account] }, () => runtime);
    assert.equal(state.label, "707 / New account");
    assert.equal(state.loggedIn, undefined);
    assert.equal(state.connected, undefined);
  }
});

test("a live QQ number without its own nickname cannot inherit a configured nickname", () => {
  const live = { ...record(), napcatInstances: route.napcatInstances, gatewayStatus: { napcatInstances: [
    { routeId: "box", id: "one", botUserId: 888, botNickname: "Saved one", loggedIn: true }
  ] } };
  const [state] = messageAccountStates([qq("one")], [route], { state: "ready", records: [live] }, () => runtime);
  assert.equal(state.label, "888");
  assert.equal(state.loggedIn, true);
});

test("a QQ observation belongs to the configured process endpoint and ignores unrelated account rows", () => {
  const full = { ...record(), napcatInstances: route.napcatInstances!.map(entry => ({ ...entry, botUserId: String(entry.botUserId) })) };
  const read = (accounts: NonNullable<GatewayDefinition["napcatInstances"]>) => messageAccountStates(
    [qq("one"), qq("two")], [{ ...route, napcatInstances: accounts }],
    { records: [full], state: "ready" }, () => runtime
  );
  const [one, two] = route.napcatInstances!;
  const current = read([one, two]);
  assert.deepEqual(current.map(item => item.loggedIn), [true, false]);
  const reassigned = read([{ ...one, gatewayPort: 9005 }, two]);
  assert.equal(reassigned[0].label, "1 / Saved one");
  assert.equal(reassigned[0].loggedIn, undefined);
  assert.equal(reassigned[1].loggedIn, false);
  assert.doesNotMatch(JSON.stringify(reassigned), /omit-|gatewayPort|httpUrl|accessToken/);
});
