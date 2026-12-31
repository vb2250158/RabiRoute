import assert from "node:assert/strict";
import test from "node:test";
import { createPinia, setActivePinia } from "pinia";
import { cloneGatewayValue, mergeGatewayDraft } from "../src/gatewayDraft";
import { addRouteAgent, removeRouteAgent, selectRouteAgent } from "../src/routeAgentTargetEditor";
import { remoteAgentTargetKey } from "../../src/shared/routeAgentTargets";
import { removePersonaOwnedGatewayConfig } from "../../src/shared/remotePersonaReference";
import { normalizeGatewayDefinition } from "../../src/shared/gatewayConfigModel";
import { setMessageAdapterPolicy } from "../src/utils/gatewayHelpers";
import type { RouteActivationFeedback } from "../src/routeActivationFeedback";

Object.assign(globalThis, { window: Object.assign(new EventTarget(), { location: { pathname: "/", hash: "" }, navigator: { language: "zh-CN" } }) });
const { useGatewayStore } = await import("../src/stores/gatewayStore");

async function fixture(initialRows: any[] = [{ id: "a", configName: "a", enabled: true }, { id: "b", configName: "b", enabled: true }]) {
  setActivePinia(createPinia());
  const store = useGatewayStore();
  let rows: any[] = cloneGatewayValue(initialRows);
  let beforeReply: (() => Promise<void>) | undefined;
  let loseResponse = false;
  let writes = 0;
  let recoveries = 0;
  let recoveryUnavailable = false;
  const deleteIds: string[] = [];
  let catalogReads = 0;
  let catalogResponse: (() => Response) | undefined;
  let beforeCatalogReply: (() => void) | undefined;
  let generation = "test-generation";
  let revision = "a".repeat(64);
  let connectorIdentityVersion: number | undefined;
  let standaloneBindingProtection: true | undefined;
  let activation: RouteActivationFeedback | undefined;
  let activationAfterRecovery: RouteActivationFeedback | undefined;
  let beforeActivationRead: (() => Promise<void>) | undefined;
  const receiptReads: string[] = [];
  let resolvedActivationReads = 0;
  let managerRows: unknown[] = [];
  let actionReply: (() => Promise<unknown[]>) | undefined;
  const runtimeActions: string[] = [];
  const catalogUrls: string[] = [];
  const committed = new Set<string>();
  const payload = () => ({ code: 0, data: { config: { gateways: rows }, manager: managerRows }, routeCatalog: { routeConfigHash: revision, connectorIdentityVersion, standaloneBindingProtection }, ...(activation ? { activation } : {}) });
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    if (url.endsWith("/meta")) return Response.json({ applicationGenerationId: generation, managerInstanceId: "test-manager" });
    if (url.endsWith("/network-options")) return Response.json({ code: 0, data: {} });
    if (url.includes("/mutations/")) {
      recoveries++;
      if (recoveryUnavailable) throw new TypeError("recovery unavailable");
      const operationId = decodeURIComponent(url.split("/mutations/")[1]);
      receiptReads.push(operationId);
      const followUp = activationAfterRecovery;
      if (followUp) resolvedActivationReads++;
      if (beforeActivationRead) await beforeActivationRead();
      return Response.json({ ...payload(), ...(followUp ? { activation: followUp } : {}), receipt: { operationId, state: committed.has(operationId) ? "committed" : "not_committed" } });
    }
    if (init?.method === "PUT") {
      writes++;
      const sent = JSON.parse(String(init.body));
      const id = decodeURIComponent(url.split("/gateways/")[1].split("/")[0]);
      rows = rows.some(row => row.id === id) ? rows.map(row => row.id === id ? sent : row) : [...rows, sent];
      const operationId = (init.headers as Record<string, string>)["idempotency-key"];
      committed.add(operationId);
      if (beforeReply) await beforeReply();
      if (loseResponse) throw new TypeError("connection lost after commit");
      return Response.json({ ...payload(), receipt: { operationId, state: "committed", routeConfigHash: revision } });
    }
    if (init?.method === "POST" && url.endsWith("/delete")) {
      const id = decodeURIComponent(url.split("/gateways/")[1].split("/")[0]);
      deleteIds.push(id);
      assert.equal((init.headers as Record<string, string>)["if-match"], `"${revision}"`);
      const operationId = (init.headers as Record<string, string>)["idempotency-key"];
      committed.add(operationId);
      rows = rows.filter(row => row.id !== id);
      return Response.json({ ...payload(), receipt: { operationId, state: "committed", routeConfigHash: revision } });
    }
    if (init?.method === "POST" && /\/(start|stop|restart)$/.test(url)) {
      runtimeActions.push(url);
      return Response.json({ code: 0, data: actionReply ? await actionReply() : managerRows });
    }
    assert.equal(init?.method, undefined, "Saving must not replace the catalog");
    catalogUrls.push(url);
    catalogReads++;
    if (beforeCatalogReply) beforeCatalogReply();
    if (catalogResponse) return catalogResponse();
    return Response.json(payload());
  }) as typeof fetch;
  await store.load();
  rows = cloneGatewayValue(store.gateways);
  return {
    store, get rows() { return rows; }, get writes() { return writes; }, get recoveries() { return recoveries; },
    deleteIds, get catalogReads() { return catalogReads; },
    delay(action: () => Promise<void>) { beforeReply = action; },
    loseResponse() { loseResponse = true; },
    recoveryUnavailable(value: boolean) { recoveryUnavailable = value; },
    catalogResponse(reply: (() => Response) | undefined) { catalogResponse = reply; },
    beforeCatalogReply(action: () => void) { beforeCatalogReply = action; },
    changeGeneration() { generation = "next-generation"; },
    changeRevision() { revision = "b".repeat(64); },
    accountContract(version: number, protection?: true) {
      connectorIdentityVersion = version;
      standaloneBindingProtection = protection;
    },
    activation(value: RouteActivationFeedback) { activation = value; },
    get resolvedActivationReads() { return resolvedActivationReads; },
    receiptReads,
    catalogUrls, runtimeActions,
    runtimeRows(value: unknown[]) { managerRows = value; },
    actionReply(value: () => Promise<unknown[]>) { actionReply = value; },
    delayActivationRead(action?: () => Promise<void>) { beforeActivationRead = action; },
    activationAfterRecovery(value: RouteActivationFeedback) { activationAfterRecovery = value; }
  };
}

test("network discovery runs only for editors and late options cannot cross Manager changes", async t => {
  const f = await fixture();
  const original = globalThis.fetch;
  let count = 0;
  let stale!: (response: Response) => void;
  t.mock.method(globalThis, "fetch", async (...args: Parameters<typeof fetch>) => {
    if (String(args[0]) !== "/network-options") return original(...args);
    if (++count === 1) return new Promise<Response>(resolve => { stale = resolve; });
    return Response.json({ code: 0, data: { adapters: { current: true } } });
  });
  await f.store.load();
  await f.store.loadRouteSummaries();
  assert.equal(count, 0);
  const previous = Promise.all([f.store.loadNetworkOptions(), f.store.loadNetworkOptions()]);
  try {
    assert.equal(count, 1);
    f.changeGeneration();
    await f.store.loadMeta(true);
    await f.store.loadNetworkOptions();
    assert.equal(count, 2);
  } finally {
    stale(Response.json({ code: 0, data: { adapters: { stale: true } } }));
    await previous;
  }
  assert.deepEqual(f.store.networkOptions.adapters, { current: true });
  assert.equal(f.writes, 0);
});

test("runtime action uses the reply and ordered events without reading or replacing Route configuration", async t => {
  const f = await fixture();
  const state = (lifecycleState: string, pid: number | null) => ({ id: "a", name: "authoritative", lifecycleState, pid });
  f.runtimeRows([{ ...state("stopped", null), log: ["existing diagnostics"] }]);
  await f.store.load();
  const baseline = f.catalogReads;
  f.store.gateways[0].name = "unsaved local draft";
  t.mock.timers.enable({ apis: ["setTimeout"] });

  f.actionReply(async () => [state("starting", 100)]);
  await f.store.actionGateway("a", "start");
  assert.equal(f.store.runtimeFor("a").lifecycleState, "starting");
  f.store.applyGatewayRuntimeState(state("ready", 100));
  assert.equal(f.store.runtimeFor("a").running, true);
  assert.equal(f.store.routeSummaries[0].running, true);

  f.actionReply(async () => {
    f.store.applyGatewayRuntimeState(state("stopped", null));
    return [state("stopping", 100)];
  });
  await f.store.actionGateway("a", "stop");
  t.mock.timers.tick(20_000);
  assert.deepEqual(f.runtimeActions, ["/gateways/a/start", "/gateways/a/stop"]);
  assert.equal(f.catalogReads, baseline);
  assert.equal(f.store.runtimeFor("a").lifecycleState, "stopped");
  assert.deepEqual(f.store.runtimeFor("a").log, ["existing diagnostics"]);
  assert.equal(f.store.gateways[0].name, "unsaved local draft");
});

test("reconnecting reads a runtime summary and an older HTTP snapshot cannot overwrite a new event", async () => {
  const f = await fixture();
  f.runtimeRows([{ id: "a", lifecycleState: "starting", running: false, pid: 10 }]);
  await f.store.load();
  f.beforeCatalogReply(() => f.store.applyGatewayRuntimeState({ id: "a", lifecycleState: "ready", pid: 20 }));
  await f.store.refreshGatewayRuntimeStates();
  assert.equal(f.catalogUrls.at(-1), "/gateways?summary=1");
  assert.equal(f.store.runtimeFor("a").pid, 20);
  assert.equal(f.store.runtimeFor("a").running, true);
  await f.store.load();
  assert.equal(f.store.runtimeFor("a").pid, 20);
  assert.equal(f.store.routeSummaries[0].running, true);
});

test("an empty role can configure a connection without creating a named route", async () => {
  const state = await fixture([]);
  const { store } = state;
  store.prepareRoleConnection("Example");
  const draft = store.gateways[0];
  assert.equal(draft.id, "Example");
  assert.deepEqual(draft.agentAdapters, []);
  assert.deepEqual(draft.messageAdapters, []);
  assert.equal(store.dirty, false);
  await store.saveChangedRoutes();
  assert.equal(state.writes, 0);
  draft.messageAdapters = ["speech"];
  await store.save(draft.id);
  assert.equal(store.gateways[0].roleConnection, true);
  assert.equal(store.dirty, false);
  store.discardEmptyRoleConnections();
  assert.equal(store.gateways.length, 1);
});

test("a committed save displays the native activation outcome and keeps the Route editable", async () => {
  for (const [state, message] of [
    ["applied", "当前路线已保存并生效"],
    ["requested", "当前路线已保存"],
    ["rejected", "当前路线已保存，运行端未应用本次更新"],
    ["uncertain", "当前路线已保存，运行生效待确认"]
  ]) {
    const f = await fixture();
    f.activation({ state });
    f.store.gateways[0].name = "submitted";
    f.delay(async () => { f.store.gateways[0].name = "new unsaved draft"; });
    await f.store.save("a");
    assert.equal(f.store.saveState, "saved");
    assert.equal(f.store.saveMessage, message);
    assert.equal(f.rows[0].name, "submitted");
    assert.equal(f.store.gateways[0].name, "new unsaved draft");
    f.activation({ state: "applied" });
    f.delay(async () => {});
    await f.store.save("a");
    assert.equal(f.writes, 2);
    assert.equal(f.rows[0].name, "new unsaved draft");
  }
});

test("original-operation recovery preserves an uncertain native result without repeating the committed write", async () => {
  const f = await fixture();
  f.activation({ state: "uncertain" });
  f.loseResponse();
  f.store.gateways[0].name = "persisted once";
  await f.store.save("a");
  assert.equal(f.writes, 1);
  assert.equal(f.recoveries, 1);
  assert.equal(f.store.saveState, "saved");
  assert.equal(f.store.saveMessage, "当前路线已保存，运行生效待确认");
});

test("a requested activation never shows a waiting hint and is followed to the real outcome", async () => {
  const f = await fixture();
  f.activation({ state: "requested" });
  f.store.gateways[0].name = "needs gateway restart";
  await f.store.save("a");
  assert.equal(f.store.saveState, "saved");
  assert.equal(f.store.saveMessage, "当前路线已保存", "A pending restart must not surface as a wait");
  const operationId = f.store.activationFollowUp;
  assert.ok(operationId);
  assert.deepEqual(f.receiptReads, [operationId]);
  assert.equal(f.store.refreshRouteActivation("other-operation"), undefined);
  f.activationAfterRecovery({ state: "applied" });
  await f.store.refreshRouteActivation(operationId);
  // An event arriving during the initial read is replayed once after that read settles.
  if (f.store.activationFollowUp) await new Promise<void>(resolve => setImmediate(resolve));
  assert.equal(f.store.saveMessage, "当前路线已保存并生效");
  assert.equal(f.store.activationFollowUp, "");
  assert.equal(f.writes, 1, "Following an activation never resubmits the write");
  assert.ok(f.resolvedActivationReads >= 1, "The follow-up must read the original operation");
  assert.deepEqual(f.receiptReads, [operationId, operationId]);
});

test("a requested activation that never confirms keeps the saved wording without periodic reads", async t => {
  const f = await fixture();
  t.mock.timers.enable({ apis: ["setTimeout"] });
  f.activation({ state: "requested" });
  f.store.gateways[0].name = "never confirmed";
  await f.store.save("a");
  assert.equal(f.store.saveMessage, "当前路线已保存");
  assert.equal(f.writes, 1);
  assert.equal(f.rows[0].name, "never confirmed", "The saved value is already durable");
  t.mock.timers.tick(60_000);
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.equal(f.receiptReads.length, 1);
});

test("matching owner events during an in-flight read coalesce into one fresh check", async () => {
  const f = await fixture();
  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  f.delayActivationRead(() => held);
  f.activation({ state: "requested" });
  f.activationAfterRecovery({ state: "requested" });
  f.store.gateways[0].name = "queued terminal event";
  await f.store.save("a");
  const id = f.store.activationFollowUp;
  const first = f.store.refreshRouteActivation(id);
  const second = f.store.refreshRouteActivation(id);
  assert.deepEqual(f.receiptReads, [id]);
  f.activationAfterRecovery({ state: "applied" });
  release();
  await Promise.all([first, second]);
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.deepEqual(f.receiptReads, [id, id]);
  assert.equal(f.store.saveMessage, "当前路线已保存并生效");
});

test("an applied activation is reported immediately without a follow-up read", async () => {
  const f = await fixture();
  f.activation({ state: "applied" });
  f.store.gateways[0].name = "hot applied";
  await f.store.save("a");
  assert.equal(f.store.saveMessage, "当前路线已保存并生效");
  assert.equal(f.store.activationFollowUp, "");
  assert.equal(f.resolvedActivationReads, 0);
});

test("a successful changed endpoint with an unavailable sibling displays a partial-entry warning", async () => {
  const f = await fixture();
  f.activation({ state: "applied", gateways: [{ unavailableInstances: ["endpoint:wecom"] }] });
  await f.store.save("a");
  assert.equal(f.store.saveState, "saved");
  assert.equal(f.store.saveMessage, "当前路线已保存，部分入口不可用");
});

test("Route load, policy editing and save preserve omitted and explicit group-file restrictions", async () => {
  for (const readableGroupFileIds of [undefined, [], ["123456"]]) {
    const policy = readableGroupFileIds === undefined ? {} : { readableGroupFileIds };
    const f = await fixture([{ id: "a", configName: "a", enabled: true, messageAdapters: ["napcat"],
      messageAdapterPolicies: { napcat: policy } }]);
    setMessageAdapterPolicy(f.store.gateways[0], "napcat", { textConfirmationThreshold: 12 });
    await f.store.save("a");
    assert.equal(f.writes, 1);
    await f.store.load();
    for (const row of [f.rows[0], f.store.gateways[0]]) {
      const saved = row.messageAdapterPolicies.napcat;
      assert.deepEqual(saved.readableGroupFileIds, readableGroupFileIds);
      assert.equal(Object.hasOwn(saved, "readableGroupFileIds"), readableGroupFileIds !== undefined);
      assert.equal(saved.textConfirmationThreshold, 12);
    }
  }
});

test("conversation review stays disabled by default and its explicit switch survives save and reload", async () => {
  const f = await fixture([{ id: "a", configName: "a", enabled: true, messageAdapters: ["napcat"] }]);
  assert.equal(f.store.gateways[0].messageAdapterPolicies?.napcat?.conversationReview?.enabled, false);
  for (const enabled of [true, false]) {
    setMessageAdapterPolicy(f.store.gateways[0], "napcat", { conversationReview: { enabled } });
    await f.store.save("a");
    await f.store.load();
    assert.equal(f.rows[0].messageAdapterPolicies.napcat.conversationReview.enabled, enabled);
    assert.equal(f.store.gateways[0].messageAdapterPolicies?.napcat?.conversationReview?.enabled, enabled);
  }
});

test("instance target selection survives actual store PUT and reload without overwriting local Codex", async () => {
  const f = await fixture();
  const draft = f.store.gateways[0];
  addRouteAgent(draft, "codex");
  draft.codexThreadId = "local-codex";
  draft.codexCwd = "C:/LocalProject";
  const binding = { instanceId: "remote-computer", agentId: "remote-codex" };
  addRouteAgent(draft, "codex", binding.instanceId, binding.agentId);
  selectRouteAgent(draft, remoteAgentTargetKey(binding));
  await f.store.save();
  assert.equal(f.writes, 1);
  assert.equal(f.rows[0].primaryAgentTarget, remoteAgentTargetKey(binding));
  assert.equal(f.rows[0].agentInstanceBindings, undefined);
  await f.store.load();
  assert.equal(f.store.gateways[0].primaryAgentTarget, remoteAgentTargetKey(binding));
  assert.equal(f.store.gateways[0].codexThreadId, "local-codex");
  assert.equal(f.store.gateways[0].codexCwd, "C:/LocalProject");
  assert.deepEqual(f.store.gateways[0].agentAdapters, ["codex"]);
  removeRouteAgent(f.store.gateways[0], remoteAgentTargetKey(binding));
  await f.store.save();
  await f.store.load();
  assert.equal(f.store.gateways[0].primaryAgentTarget, "");
  assert.equal(f.store.gateways[0].primaryAgentAdapter, undefined);
  assert.equal(f.store.gateways[0].codexThreadId, "local-codex");
});

test("remote persona references survive route save and reload without copying persona projections or changing local agents", async () => {
  const f = await fixture();
  addRouteAgent(f.store.gateways[0], "codex");
  selectRouteAgent(f.store.gateways[0], "local:codex");
  Object.assign(f.store.gateways[0], {
    agentRoleId: "same-role", agentRoleDeviceId: "peer-a", agentRoleFile: "persona.md",
    codexThreadId: "local-thread", codexCwd: "C:/LocalProject", routeVariables: { project: "local" },
    automationRules: [], languageStyle: { styleSkillUrl: "old-local-style" }, recentMessageLimits: { napcat: 5 }
  });
  f.store.gateways[0] = removePersonaOwnedGatewayConfig(f.store.gateways[0]);
  await f.store.save("a");
  await f.store.load();
  const saved = f.store.gateways[0];
  assert.equal(saved.agentRoleDeviceId, "peer-a");
  assert.equal(saved.agentRoleId, "same-role");
  assert.equal(saved.agentRoleFile, "persona.md");
  assert.equal(saved.codexThreadId, "local-thread");
  assert.equal(saved.codexCwd, "C:/LocalProject");
  assert.equal(saved.primaryAgentTarget, "local:codex");
  assert.deepEqual(saved.routeVariables, { project: "local" });
  assert.equal(saved.automationRules, undefined);
  assert.equal(saved.notificationRules, undefined);
  assert.equal(saved.languageStyle, undefined);
  assert.equal(saved.recentMessageLimits, undefined);
});

test("delivery tests serialize a concrete target instead of routing by provider", async () => {
  const f = await fixture();
  const calls: any[] = [];
  globalThis.fetch = (async (_url: string, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body));
    calls.push(body);
    return Response.json({ code: 0, data: { ...body, status: "delivered", deliveryId: "test", gatewayId: "a", completedAt: new Date().toISOString() } });
  }) as typeof fetch;
  await f.store.testAgentDelivery("a", "codex");
  const id = remoteAgentTargetKey({ instanceId: "remote", agentId: "codex" });
  const result = await f.store.testAgentDelivery("a", "codex", id);
  assert.deepEqual(calls, [{ agentAdapterType: "codex", agentTargetId: "local:codex" }, { agentAdapterType: "codex", agentTargetId: id }]);
  assert.equal(result.agentTargetId, id);
});

test("saving a captured route ID does not save the newly selected route", async () => {
  const f = await fixture();
  f.store.gateways[0].name = "captured route change";
  f.store.gateways[1].name = "unrelated draft";
  f.store.selectedGatewayId = "b";
  await f.store.save("a");
  assert.equal(f.rows[0].name, "captured route change");
  assert.notEqual(f.rows[1].name, "unrelated draft");
  assert.equal(f.store.selectedGatewayId, "b");
});

test("saving one route preserves another route's local draft and remote update", async () => {
  const f = await fixture();
  f.store.gateways[0].name = "local route change";
  f.store.gateways[1].name = "local draft";
  f.rows[1].heartbeatMessage = "remote update";
  await f.store.save();
  assert.equal(f.rows[0].name, "local route change");
  assert.equal(f.rows[1].heartbeatMessage, "remote update");
  assert.notEqual(f.rows[1].name, "local draft");
  assert.equal(f.store.gateways[1].name, "local draft");
  assert.equal(f.store.dirty, true);
});

test("reverting an edit clears dirty without saving", async () => {
  const f = await fixture();
  const originalName = f.store.gateways[0].name;
  f.store.gateways[0].name = "reverted edit";
  f.store.touch();
  assert.equal(f.store.dirty, true);
  f.store.gateways[0].name = originalName;
  f.store.touch();
  assert.equal(f.store.dirty, false);
});

test("overview saves changed routes individually without changing the selected route", async () => {
  const f = await fixture();
  f.store.gateways[0].name = "first local change";
  f.store.gateways[1].name = "second local change";
  await f.store.saveChangedRoutes();
  assert.equal(f.writes, 2);
  assert.equal(f.store.selectedGatewayId, "a");
  assert.equal(f.store.dirty, false);
});

test("a late acknowledgement preserves newer edits and concurrent clicks share one write", async () => {
  const f = await fixture();
  let release!: () => void;
  let entered!: () => void;
  const reached = new Promise<void>(resolve => { entered = resolve; });
  f.delay(async () => { entered(); await new Promise<void>(resolve => { release = resolve; }); });
  f.store.gateways[0].name = "first change";
  const first = f.store.save();
  const second = f.store.save();
  await reached;
  f.store.gateways[0].name = "edited while saving";
  release();
  await Promise.all([first, second]);
  assert.equal(f.writes, 1);
  assert.equal(f.store.gateways[0].name, "edited while saving");
  assert.equal(f.store.dirty, true);
});

test("a second save cannot claim changed fields or another route were included in the in-flight write", async () => {
  const f = await fixture();
  let release!: () => void;
  let entered!: () => void;
  const reached = new Promise<void>(resolve => { entered = resolve; });
  f.delay(async () => { entered(); await new Promise<void>(resolve => { release = resolve; }); });
  f.store.gateways[0].name = "first snapshot";
  const first = f.store.save("a");
  await reached;
  f.store.gateways[0].name = "next draft";
  await assert.rejects(f.store.save("a"), /上次保存仍在进行/);
  await assert.rejects(f.store.save("b"), /上次保存仍在进行/);
  release();
  await first;
  assert.equal(f.rows[0].name, "first snapshot");
  assert.equal(f.store.gateways[0].name, "next draft");
  assert.equal(f.store.dirty, true);
  f.delay(async () => {});
  await f.store.save("a");
  assert.equal(f.rows[0].name, "next draft");
  assert.equal(f.writes, 2);
  assert.equal(f.store.dirty, false);
});

test("a lost committed response is recovered without resubmitting the write", async () => {
  const f = await fixture();
  f.store.gateways[0].name = "changed before save";
  f.loseResponse();
  await f.store.save();
  assert.equal(f.writes, 1);
  assert.equal(f.recoveries, 1);
  assert.equal(f.store.saveState, "saved");
  assert.equal(f.store.dirty, false);
});

test("independent fields merge and overlapping edits fail before writing", async () => {
  assert.deepEqual(mergeGatewayDraft({ a: 1, b: 1 }, { a: 2, b: 1 }, { a: 1, b: 2 }), { a: 2, b: 2 });
  const f = await fixture();
  f.store.gateways[0].name = "local";
  f.rows[0].name = "remote";
  await assert.rejects(f.store.save(), /配置冲突/);
  assert.equal(f.writes, 0);
  assert.equal(f.store.gateways[0].name, "local");
  assert.equal(f.store.saveState, "conflict");
});

test("editing after an unresolved response recovers the earlier baseline before saving the new draft", async () => {
  const f = await fixture();
  f.loseResponse();
  f.recoveryUnavailable(true);
  f.store.gateways[0].name = "first save";
  await assert.rejects(f.store.save(), /recovery unavailable/);
  assert.equal(f.store.saveState, "confirming");
  f.store.gateways[0].name = "newer draft";
  f.recoveryUnavailable(false);
  await f.store.save();
  assert.equal(f.writes, 2);
  assert.equal(f.rows[0].name, "newer draft");
  assert.equal(f.store.dirty, false);
});

test("cancelling an unsaved new route confirms absence and clears the empty-page draft without a delete write", async () => {
  const f = await fixture([]);
  f.store.addGateway();
  f.store.openQuickSetup();
  const id = f.store.selectedGatewayId;
  const reads = f.catalogReads;
  assert.equal(f.store.dirty, true);
  assert.equal(f.store.quickSetupDialogOpen, true);
  await f.store.deleteGateway(id);
  assert.equal(f.catalogReads, reads + 1, "Cancellation must read the latest includeConfig catalog");
  assert.deepEqual(f.deleteIds, []);
  assert.equal(f.writes, 0);
  assert.deepEqual(f.store.gateways, []);
  assert.equal(f.store.selectedGatewayId, "");
  assert.equal(f.store.quickSetupDialogOpen, false);
  assert.equal(f.store.dirty, false, "No discarded draft should keep beforeunload active");
});

test("cancelling a new route preserves edits on another route", async () => {
  const f = await fixture();
  f.store.gateways[0].name = "another unsaved edit";
  f.store.addGateway();
  await f.store.deleteGateway(f.store.selectedGatewayId);
  assert.equal(f.store.selectedGatewayId, "a");
  assert.equal(f.store.gateways[0].name, "another unsaved edit");
  assert.equal(f.store.gateways.length, 2);
  assert.equal(f.store.dirty, true);
  assert.deepEqual(f.deleteIds, []);
});

test("a server route matching an unsaved draft ID or configuration name is preserved as a conflict", async () => {
  for (const serverIdentity of [
    { id: "config-1", configName: "another-config" },
    { id: "another-route", configName: "config-1" },
    { id: "config-1", configName: "config-1" }
  ]) {
    const f = await fixture([]);
    f.store.addGateway();
    const localId = f.store.selectedGatewayId;
    const draft = cloneGatewayValue(f.store.gateways[0]);
    f.rows.push({ ...draft, ...serverIdentity, name: "created by another page" });
    const serverRows = cloneGatewayValue(f.rows);
    f.changeRevision();
    await assert.rejects(f.store.deleteGateway(localId), /配置冲突.*相同 ID 或配置名.*草稿已保留/);
    assert.deepEqual(f.deleteIds, [], "A catalog match does not prove this page saved the server route");
    assert.deepEqual(f.rows, serverRows);
    assert.deepEqual(f.store.gateways, [draft]);
    assert.equal(f.store.dirty, true);
    assert.equal(f.store.saving, false);
  }
});

test("a saved route keeps using managed deletion", async () => {
  const f = await fixture();
  await f.store.deleteGateway("a");
  assert.deepEqual(f.deleteIds, ["a"]);
  assert.deepEqual(f.store.gateways.map(row => row.id), ["b"]);
  assert.equal(f.store.dirty, false);
});

test("an unavailable or incomplete catalog cannot prove a new route is only a draft", async () => {
  const responses = [
    () => Response.json({ code: 1 }, { status: 503 }),
    () => Response.json({ code: 0, data: { config: {} } }),
    () => Response.json({ code: 0, data: { config: { gateways: [{ name: "missing identity" }] } } }),
    () => new Response("<!doctype html><html>old page</html>")
  ];
  for (const reply of responses) {
    const f = await fixture([]);
    f.store.addGateway();
    const draft = cloneGatewayValue(f.store.gateways[0]);
    f.catalogResponse(reply);
    await assert.rejects(f.store.deleteGateway(draft.id), /无法确认服务端.*草稿已保留/);
    assert.deepEqual(f.store.gateways, [draft]);
    assert.deepEqual(f.deleteIds, []);
    assert.equal(f.store.dirty, true);
    assert.equal(f.store.saving, false);
  }
});

test("a Manager identity change while checking absence retains the new route", async () => {
  const f = await fixture([]);
  f.store.addGateway();
  const draft = cloneGatewayValue(f.store.gateways[0]);
  f.beforeCatalogReply(() => f.changeGeneration());
  await assert.rejects(f.store.deleteGateway(draft.id), /Manager 已重启.*草稿已保留/);
  assert.deepEqual(f.store.gateways, [draft]);
  assert.deepEqual(f.deleteIds, []);
  assert.equal(f.store.dirty, true);
});

test("changing a draft configuration name while checking the catalog preserves the draft", async () => {
  const f = await fixture([]);
  f.store.addGateway();
  const id = f.store.selectedGatewayId;
  f.beforeCatalogReply(() => { f.store.renameGatewayConfig(id, "changed-during-check"); });
  await assert.rejects(f.store.deleteGateway(id), /配置名已变化.*草稿已保留/);
  assert.equal(f.store.gateways[0].configName, "changed-during-check");
  assert.deepEqual(f.deleteIds, []);
  assert.equal(f.store.dirty, true);
});

test("a committed but unconfirmed new route is retained until receipt recovery, then deleted through the Manager", async () => {
  const f = await fixture([]);
  f.store.addGateway();
  const id = f.store.selectedGatewayId;
  f.delay(async () => { f.rows[0].id = "persisted-route"; });
  f.loseResponse();
  f.recoveryUnavailable(true);
  await assert.rejects(f.store.save(id), /recovery unavailable/);
  assert.equal(f.rows.length, 1, "The save committed despite its lost response");
  const reads = f.catalogReads;
  await assert.rejects(f.store.deleteGateway(id), /recovery unavailable/);
  assert.equal(f.catalogReads, reads, "An unresolved receipt must be recovered before checking draft absence");
  assert.equal(f.store.gateways.length, 1);
  assert.deepEqual(f.deleteIds, []);
  assert.equal(f.store.saveState, "confirming");
  f.recoveryUnavailable(false);
  await f.store.deleteGateway(id);
  assert.deepEqual(f.deleteIds, ["persisted-route"], "Recovery must resolve the persisted ID before managed deletion");
  assert.deepEqual(f.rows, []);
  assert.deepEqual(f.store.gateways, []);
  assert.equal(f.store.dirty, false);
});

test("an authoritative binding constraint covers settings absent from a client projection, even after a draft edit", async () => {
  for (const [roleBindingConstraint, current, target, message] of [
    ["account", "", "Example", /暂未绑定角色/],
    ["legacy", "Example", "", /旧版角色设置/]
  ] as const) {
    const f = await fixture([{ id: "inbox", configName: "inbox", gatewayPort: 23001, messageServiceConnection: true,
      messageAdapters: ["wecom"], agentRoleId: current }]);
    f.accountContract(2, true);
    f.rows[0].roleBindingConstraint = roleBindingConstraint;
    f.store.updateGatewayField("agentRoleId", target);
    await assert.rejects(f.store.save("inbox"), message);
    assert.equal(f.writes, 0);
    assert.equal(f.recoveries, 0);
    assert.equal(f.store.saveState, "error");
    assert.equal(f.store.gateways[0]?.agentRoleId || "", target);
  }
});

test("v2 account names alone do not protect independent settings on local or remote role binding", async () => {
  for (const fields of [
    { automationRules: [{ id: "alarm", enabled: false, trigger: { type: "schedule" } }] },
    { automationRules: [], notificationRules: [{ id: "custom" }] },
    { speechTriggerKeywords: ["wake"] }, { automationDeliveryTemplates: [{ id: "custom" }] },
    { defaultMessageDeliveryTemplate: "custom" }, { automationRules: { invalid: true } }
  ]) {
    for (const device of [undefined, "peer"]) {
      const f = await fixture([{ id: "inbox", configName: "inbox", messageServiceConnection: true,
        messageAdapters: ["wecom"], ...fields }]);
      f.accountContract(2);
      if (device) f.store.updateGatewayField("agentRoleDeviceId", device);
      f.store.updateGatewayField("agentRoleId", "Example");
      await assert.rejects(f.store.save("inbox"), /暂未绑定角色/);
      assert.equal(f.writes, 0);
      assert.equal(f.recoveries, 0);
      assert.equal(f.store.saveState, "error");
      assert.equal(f.store.gateways[0]?.agentRoleId, "Example");
      assert.equal(f.rows[0].agentRoleId || "", "");
    }
  }
});

test("one-click linking checks the latest account settings and restores the selection on rejection", async () => {
  const f = await fixture([{ id: "inbox", messageServiceConnection: true, messageAdapters: ["speech"] }]);
  f.accountContract(2, true);
  f.rows[0].speechTriggerKeywords = ["new on server"];
  await assert.rejects(f.store.associateMessageEndpoint("inbox", "Example"), /暂未绑定角色/);
  assert.equal(f.writes, 0);
  assert.equal(f.store.gateways[0]?.agentRoleId || "", "");
  assert.deepEqual(f.rows[0].speechTriggerKeywords, ["new on server"]);
});

test("an unconfigured, muted or default-only v2 account can still link a role", async () => {
  const input = { id: "inbox", configName: "inbox", gatewayPort: 23001, enabled: true,
    messageServiceConnection: true, messageAdapters: ["wecom"] as ["wecom"] };
  const generated = normalizeGatewayDefinition(input);
  assert.ok(generated.automationRules?.length);
  for (const fields of [{}, { automationRules: [], notificationRules: [], speechTriggerKeywords: [],
    automationScheduleSchemaVersion: 1, automationDeliveryTemplates: [], defaultMessageDeliveryTemplate: "" },
    { automationRules: generated.automationRules, notificationRules: generated.notificationRules }]) {
    const f = await fixture([{ ...input, ...fields }]);
    f.accountContract(2);
    await f.store.associateMessageEndpoint("inbox", "Example");
    assert.equal(f.writes, 1);
    assert.equal(f.rows[0].agentRoleId, "Example");
    assert.equal(f.rows[0].automationRules, undefined);
  }
});

test("stored template edits require protection on a v2 writer", async () => {
  const f = await fixture([{ id: "inbox", messageServiceConnection: true, messageAdapters: ["wecom"],
    defaultMessageDeliveryTemplate: "Original" }]);
  f.accountContract(2);
  f.store.updateGatewayField("name", "Updated");
  await assert.rejects(f.store.save("inbox"), /消息模板/);
  assert.equal(f.writes, 0);
  f.accountContract(2, true);
  await f.store.save("inbox");
  assert.equal(f.writes, 1);
  assert.equal(f.rows[0].defaultMessageDeliveryTemplate, "Original");
  assert.equal(f.rows[0].name, "Updated");
});

test("connection drafts leave automation to its owner and do not interpret retired projections", async () => {
  const f = await fixture([{
    id: "inbox", configName: "inbox", messageServiceConnection: true, agentRoleId: "Sample",
    automationRules: [], notificationRules: [{ id: "obsolete", agentTarget: { kind: "obsolete" } }],
    roleNotificationRules: { inbox: [{ id: "old" }] }, automationScheduleSchemaVersion: 1,
    automationDeliveryTemplates: [{ id: "custom" }], defaultMessageDeliveryTemplate: "Example",
    routeProfiles: [{ id: "inbox", agentRoleId: "Sample", notificationRules: [] }]
  }]);
  assert.equal(f.store.gateways.length, 1);
  for (const action of ["addRule", "removeRule", "updateRule", "addAutomation", "updateAutomation", "removeAutomation"]) {
    assert.equal(Object.hasOwn(f.store, action), false, action);
  }
  f.store.updateGatewayField("agentRoleId", "Other");
  await f.store.save("inbox");
  const result = f.rows[0];
  assert.equal(result.agentRoleId, "Other");
  assert.equal(result.messageServiceConnection, true);
  for (const key of ["automationRules", "notificationRules", "roleNotificationRules", "routeProfiles",
    "defaultMessageDeliveryTemplate", "automationDeliveryTemplates", "automationScheduleSchemaVersion"]) {
    assert.equal(Object.hasOwn(result, key), false, key);
  }
});

test("a standalone account can edit its connector without synthesizing an automation draft", async () => {
  const f = await fixture([{ id: "inbox", configName: "inbox", messageServiceConnection: true, messageAdapters: ["wecom"] }]);
  const account = f.store.gateways[0];
  assert.equal(account.automationRules, undefined);
  f.store.updateAdapters(["wecom", "webhook"]);
  assert.equal(account.automationRules, undefined);
  await f.store.save("inbox");
  assert.equal(f.rows[0].automationRules, undefined);
  assert.equal(f.rows[0].notificationRules, undefined);
  assert.equal(f.rows[0].agentRoleId || "", "");
});

test("an independent account keeps saved templates through a connector edit without accepting a role draft", async () => {
  const item = {
    id: "account", messageServiceConnection: true, enabled: false, messageAdapters: ["wecom"],
    automationScheduleSchemaVersion: 1, defaultMessageDeliveryTemplate: "Original",
    automationDeliveryTemplates: [{ id: "example", template: "Original" }]
  };
  const f = await fixture([item, { id: "inbox", configName: "inbox", enabled: true }]);
  const current = f.store.gateways[0]!;
  assert.equal(f.store.configNameFor(current), item.id);
  assert.equal(f.store.renameGatewayConfig("inbox", item.id).ok, false);
  assert.equal(current.enabled, false);
  f.store.updateGatewayField("name", "Updated");
  f.rows[0].defaultMessageDeliveryTemplate = "Latest on server";
  await f.store.save(item.id);
  assert.equal(f.rows[0].name, "Updated");
  assert.equal(f.rows[0].enabled, false);
  assert.equal(f.rows[0].configName, item.id);
  assert.equal(f.rows[0].defaultMessageDeliveryTemplate, "Latest on server");
  assert.deepEqual(f.rows[0].automationDeliveryTemplates, item.automationDeliveryTemplates);
  assert.equal(f.rows[0].automationScheduleSchemaVersion, 1);
  assert.equal(f.rows[0].automationRules, undefined);
  assert.equal(f.rows[1].id, "inbox");
});

test("changing a role reference never copies its templates to an unbound connector", async () => {
  const f = await fixture([{
    id: "local", configName: "local", agentRoleId: "Example", messageServiceConnection: true,
    automationDeliveryTemplates: [{ id: "example" }], defaultMessageDeliveryTemplate: "from-role",
    automationScheduleSchemaVersion: 1, codexHooks: { enabled: true }
  }]);
  f.accountContract(2);
  f.store.updateGatewayField("agentRoleId", "");
  await f.store.save("local");
  for (const key of ["automationDeliveryTemplates", "defaultMessageDeliveryTemplate", "automationScheduleSchemaVersion", "codexHooks"]) {
    assert.equal(Object.hasOwn(f.rows[0], key), false, key);
  }
});

test("legacy Route migration does not switch on a disabled account or an owned connection", async () => {
  const f = await fixture([
    { id: "Example__legacy", enabled: false },
    { id: "Account__main", messageServiceConnection: true, enabled: false },
    { id: "Example__owned", roleConnection: true, agentRoleId: "Example", enabled: false }
  ]);
  assert.deepEqual(f.store.gateways.map(row => f.store.configNameFor(row)), ["legacy", "Account__main", "Example__owned"]);
  assert.deepEqual(f.store.gateways.map(row => row.enabled), [true, false, false]);
});

test("literal account IDs cannot target a different account through a legacy save or delete", async () => {
  const f = await fixture([{ id: "Team__inbox", messageServiceConnection: true }, { id: "inbox" }]);
  f.store.updateGatewayField("name", "New title");
  await assert.rejects(f.store.save("Team__inbox"), /双下划线/);
  await assert.rejects(f.store.deleteGateway("Team__inbox"), /双下划线/);
  assert.equal(f.writes, 0); assert.deepEqual(f.deleteIds, []);
  assert.equal(f.store.gateways[0]?.name, "New title");
  f.accountContract(2);
  await f.store.save("Team__inbox");
  assert.equal(f.rows[0].configName, "Team__inbox");
  await f.store.deleteGateway("Team__inbox");
  assert.deepEqual(f.deleteIds, ["Team__inbox"]);
  assert.equal(f.rows[0].id, "inbox");
});

test("a connector edit cannot reset an explicitly muted independent account to generated rules", async () => {
  const f = await fixture([{ id: "inbox", configName: "inbox", messageServiceConnection: true,
    messageAdapters: ["wecom"], automationRules: [], notificationRules: [] }]);
  f.store.updateGatewayField("name", "Kept draft");
  await assert.rejects(f.store.save("inbox"), /自动化规则/);
  assert.equal(f.writes, 0);
  assert.equal(f.store.gateways[0]?.name, "Kept draft");
  f.accountContract(2);
  await f.store.save("inbox");
  assert.equal(f.writes, 1);
  assert.equal(f.rows[0].name, "Kept draft");
  assert.equal(f.rows[0].automationRules, undefined);
});

test("renaming a disabled bound connector without newer ownership flags preserves its activation state", async () => {
  for (const agentRoleDeviceId of [undefined, "paired"]) {
    const f = await fixture([{ id: "main", configName: "main", agentRoleId: "Example", agentRoleDeviceId,
      enabled: false, messageAdapters: ["wecom"] }]);
    f.accountContract(2);
    f.store.updateGatewayField("name", "New display name");
    await f.store.save("main");
    assert.equal(f.writes, 1);
    assert.equal(f.rows[0].enabled, false);
    assert.equal(f.store.gateways[0].enabled, false);
    await f.store.load();
    assert.equal(f.store.gateways[0].enabled, false);
    assert.equal(f.rows[0].name, "New display name");
  }
});

test("a legacy Manager cannot enable default delivery on detach, even when the last endpoint is removed", async () => {
  for (const remove of [false, true]) {
    const f = await fixture([{ id: "main", configName: "main", agentRoleId: "Former", enabled: true,
      messageServiceConnection: true, messageAdapters: ["wecom"], automationRules: [] }]);
    f.store.updateGatewayField("agentRoleId", "");
    if (remove) f.store.updateAdapters([]);
    await assert.rejects(f.store.save("main"), /自动化规则/);
    assert.equal(f.writes, 0);
    assert.equal(f.store.gateways[0].agentRoleId, "");
    f.accountContract(2);
    await f.store.save("main");
    assert.equal(f.writes, 1);
    assert.equal(f.rows[0].agentRoleId, "");
    assert.deepEqual(f.rows[0].messageAdapters, remove ? [] : ["wecom"]);
  }
});

test("ordinary metadata reads overlap once, saves still verify each side of the write", async t => {
  const f = await fixture();
  const original = globalThis.fetch;
  let reads = 0;
  let unblock!: () => void;
  const gate = new Promise<void>(resolve => { unblock = resolve; });
  t.mock.method(globalThis, "fetch", async (...args: Parameters<typeof fetch>) => {
    if (String(args[0]).endsWith("/meta")) {
      reads++;
      await gate;
    }
    return original(...args);
  });
  const jobs = [f.store.loadMeta(), f.store.loadMeta(), f.store.load()];
  unblock();
  await Promise.all(jobs);
  assert.equal(reads, 1);
  await f.store.loadMeta();
  assert.equal(reads, 2);
  f.store.updateGatewayField("name", "Edited");
  await f.store.save("a");
  assert.ok(reads >= 4, "a write takes fresh independent lifecycle snapshots");
  assert.equal(f.writes, 1);
});

test("a late display read cannot roll the Manager back across a fresh lifecycle check", async t => {
  const f = await fixture();
  const original = globalThis.fetch;
  let release!: () => void;
  const blocked = new Promise<void>(resolve => { release = resolve; });
  let intercepted = false;
  t.mock.method(globalThis, "fetch", async (...args: Parameters<typeof fetch>) => {
    if (String(args[0]).endsWith("/meta") && !intercepted) {
      intercepted = true;
      await blocked;
      return Response.json({ applicationGenerationId: "retired", managerInstanceId: "old-manager" });
    }
    return original(...args);
  });
  const slow = f.store.loadMeta();
  f.changeGeneration();
  const check = f.store.loadMeta(true);
  const fallback = setTimeout(release, 3_000);
  const current = await check;
  clearTimeout(fallback);
  release();
  assert.equal(current, "next-generation\u0000test-manager");
  await slow;
  assert.equal(f.store.meta.applicationGenerationId, "next-generation");
  assert.equal(f.store.meta.managerInstanceId, "test-manager");
});

test("saving ordinary settings does not start the first paused NapCat account", async () => {
  const f = await fixture([{ id: "qq", configName: "qq", messageServiceConnection: true, enabled: true,
    messageAdapters: ["napcat"], napcatInstances: [
      { id: "one", enabled: false, gatewayPort: 23101, httpUrl: "http://127.0.0.1:3001" },
      { id: "two", enabled: false, gatewayPort: 23102, httpUrl: "http://127.0.0.1:3002" }
    ] }]);
  f.accountContract(2);
  const loaded = f.store.gateways[0].napcatInstances?.map(item => item.enabled);
  f.store.updateGatewayField("name", "Desk");
  await f.store.save("qq");
  assert.equal(f.writes, 1);
  assert.deepEqual(f.rows[0].napcatInstances.map((item: { enabled: boolean }) => item.enabled), [false, false]);
  assert.deepEqual(loaded, [false, false]);
  assert.equal(f.rows[0].napcatInstances[0].gatewayPort, 23101);
});

test("a delayed metadata reply cannot overwrite newer Relay status or expose a legacy token", async t => {
  const f = await fixture();
  let release!: () => void;
  const slow = new Promise<void>(resolve => { release = resolve; });
  t.mock.method(globalThis, "fetch", async () => {
    await slow;
    return Response.json({ applicationGenerationId: "test-generation", managerInstanceId: "test-manager",
      rabiLinkRelay: { token: "synthetic", tokenConfigured: true }, rabiLinkRelayRuntime: { state: "error" } });
  });
  const read = f.store.loadMeta();
  f.store.meta.rabiLinkRelayRuntime = { state: "online" };
  release();
  await read;
  assert.equal(f.store.meta.rabiLinkRelayRuntime?.state, "online");
  assert.equal(f.store.meta.rabiLinkRelay?.token, undefined);
  assert.equal(f.store.meta.rabiLinkRelay?.tokenConfigured, true);
});

for (const scope of ["configuration", "summary"] as const) {
  for (const late of ["success", "failure"] as const) {
    test(`a replacement Manager loads its own ${scope} before the old request ends in ${late}`, async t => {
      const f = await fixture([{ id: "a", configName: "a", name: "Original", enabled: true }]);
      const original = globalThis.fetch;
      const reads: string[] = [];
      let manager = "A";
      let release!: () => void;
      const slow = new Promise<void>(resolve => { release = resolve; });
      const ensure = () => scope === "configuration" ? f.store.ensureRouteConfig() : f.store.ensureRouteSummaries();
      t.mock.method(globalThis, "fetch", async (...args: Parameters<typeof fetch>) => {
        const url = String(args[0]);
        if (url.endsWith("/meta")) {
          return Response.json(late === "success"
            ? { applicationGenerationId: manager, managerInstanceId: "stable-manager" }
            : { applicationGenerationId: "stable-generation", managerInstanceId: manager });
        }
        if (!url.includes("/gateways?summary=1")) return original(...args);
        assert.equal(url.includes("includeConfig=1"), scope === "configuration");
        const owner = manager;
        reads.push(owner);
        if (owner === "A") {
          await slow;
          if (late === "failure") throw new Error("retired request");
        }
        return Response.json({ code: 0, data: {
          manager: [{ id: "a", name: owner, enabled: true }],
          ...(scope === "configuration" ? { config: { gateways: [{ id: "a", configName: "a", name: owner, enabled: true }] } } : {})
        }, routeCatalog: { routeConfigHash: owner.toLowerCase().repeat(64) } });
      });

      await f.store.loadMeta(true);
      const first = ensure();
      try {
        await new Promise<void>(resolve => setImmediate(resolve));
        assert.deepEqual(reads, ["A"]);
        manager = "B";
        await f.store.loadMeta(true);
        const second = ensure();
        // Only the retired request is held; current responses settle before the next event-loop turn.
        const ready = await Promise.race([
          second.then(() => true), new Promise<boolean>(resolve => setImmediate(() => resolve(false)))
        ]);
        assert.equal(ready, true, "the new Manager must not wait for the old response");
        assert.deepEqual(reads, ["A", "B"]);
        if (scope === "configuration") assert.equal(f.store.gateways[0].name, "B");
        f.store.updateGatewayField("name", "Unsaved");
      } finally {
        release();
        await first;
      }
      assert.equal(late === "success" ? f.store.meta.applicationGenerationId : f.store.meta.managerInstanceId, "B");
      assert.equal(f.store.runtimeFor("a").name, "B");
      assert.equal(f.store.routeSummaryForKey("a")?.name, "B");
      assert.equal(f.store.managerError, "");
      assert.equal(f.store.error, "");
      assert.equal(f.store.routeBootstrapError, "");
      assert.equal(f.store.gateways[0].name, "Unsaved");
      assert.equal(f.store.dirty, true);
      await ensure();
      assert.deepEqual(reads, ["A", "B"], "the accepted catalog is still cached");
      assert.equal(f.writes, 0);
    });
  }
}

test("an identity change stays visible while a slower metadata read finishes", async t => {
  const f = await fixture();
  const original = globalThis.fetch;
  let release!: () => void;
  const slow = new Promise<void>(resolve => { release = resolve; });
  let delay = false;
  let name = "initial";
  t.mock.method(globalThis, "fetch", async (...args: Parameters<typeof fetch>) => {
    if (!String(args[0]).endsWith("/meta")) return original(...args);
    const rabiName = name;
    if (delay) await slow;
    return Response.json({ applicationGenerationId: "test-generation", managerInstanceId: "test-manager", rabiName });
  });
  await f.store.loadMeta(true);
  const owner = f.store.meta;
  const finish = f.store.beginIdentityEdit();
  await f.store.loadMeta(true);
  assert.equal(f.store.meta, owner);
  delay = true;
  const old = f.store.loadMeta();
  name = "Updated";
  owner.rabiName = name;
  finish();
  release();
  await old;
  assert.equal(f.store.meta.rabiName, name);
  delay = false;
  name = "Another edit";
  await f.store.loadMeta(true);
  assert.equal(f.store.meta.rabiName, name);
});

test("a retired runtime catch-up cannot overwrite replacement events", async t => {
  const f = await fixture();
  f.runtimeRows([{ id: "a", name: "Original", lifecycleState: "stopped", running: false }]);
  await f.store.load();
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const original = globalThis.fetch;
  t.mock.method(globalThis, "fetch", async (...args: Parameters<typeof fetch>) => {
    if (!String(args[0]).endsWith("/gateways?summary=1")) return original(...args);
    await gate;
    return Response.json({ code: 0, data: { manager: [{ id: "a", lifecycleState: "ready", pid: 123 }] } });
  });
  const old = f.store.refreshGatewayRuntimeStates();
  f.changeGeneration();
  await f.store.loadMeta(true);
  await f.store.ensureRouteConfig();
  release();
  await old;
  assert.equal(f.store.runtimeFor("a").lifecycleState, "stopped");
  assert.equal(f.store.routeSummaryForKey("a")?.running, false);
});

test("Manager availability follows the shared identity, including a later successful page read", async t => {
  const f = await fixture();
  let online = false;
  const original = globalThis.fetch;
  t.mock.method(globalThis, "fetch", async (...args: Parameters<typeof fetch>) =>
    online ? original(...args) : new Response("", { status: 503 }));
  assert.equal(f.store.managerConnected, true);
  assert.equal(await f.store.loadMeta(), "");
  assert.equal(f.store.managerConnected, false);
  online = true;
  assert.ok(await f.store.loadMeta());
  assert.equal(f.store.managerConnected, true);
});

for (const scope of ["configuration", "summary"] as const) {
  for (const late of ["success", "failure"] as const) {
    test("a confirmed save supersedes an older " + scope + " refresh ending in " + late, async t => {
      const f = await fixture();
      f.runtimeRows([{ id: "a", name: "Original", lifecycleState: "ready" }]);
      await f.store.load();
      const fetchNow = globalThis.fetch;
      let release!: () => void;
      const held = new Promise<void>(resolve => { release = resolve; });
      let first = true;
      t.mock.method(globalThis, "fetch", async (...args: Parameters<typeof fetch>) => {
        const response = await fetchNow(...args);
        if (first && String(args[0]).includes("/gateways?summary=1")) {
          first = false;
          await held;
          if (late === "failure") throw new Error("expired refresh");
        }
        return response;
      });
      const refresh = scope === "configuration" ? f.store.load() : f.store.loadRouteSummaries();
      try {
        await new Promise<void>(resolve => setImmediate(resolve));
        assert.equal(first, false);
        f.store.gateways[0].name = "After save";
        f.changeRevision();
        await f.store.save("a");
        assert.equal(f.store.saveState, "saved");
        assert.equal(f.store.routeCatalogRevisionHash, "b".repeat(64));
      } finally {
        release();
        await refresh;
      }
      assert.equal(f.writes, 1);
      assert.equal(f.store.gateways[0].name, "After save");
      assert.equal(f.store.dirty, false);
      assert.equal(f.store.routeCatalogRevisionHash, "b".repeat(64));
      assert.equal(f.store.managerError, "");
      assert.equal(f.store.error, "");
      assert.equal(f.store.loading || f.store.routeBootstrapLoading, false);
      assert.equal(f.store.runtimeFor("a").lifecycleState, "ready");
    });
  }
}

test("the replacement Manager confirms a late save by original receipt without resending the draft", async t => {
  const f = await fixture();
  const fetchNow = globalThis.fetch;
  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  let arrived!: () => void;
  const reached = new Promise<void>(resolve => { arrived = resolve; });
  let operationId = "";
  t.mock.method(globalThis, "fetch", async (...args: Parameters<typeof fetch>) => {
    const reply = await fetchNow(...args);
    if (args[1]?.method === "PUT") {
      operationId = new Headers(args[1].headers).get("idempotency-key")!;
      arrived();
      await held;
    }
    return reply;
  });
  f.store.gateways[0].name = "Submitted";
  const saving = f.store.save("a");
  try {
    await reached;
    f.changeGeneration();
    f.changeRevision();
    f.rows[1].name = "Current sibling";
    f.store.gateways[0].name = "Unsubmitted";
    await f.store.loadMeta(true);
    await f.store.ensureRouteSummaries();
  } finally { release(); }
  await saving;
  assert.equal(f.writes, 1);
  assert.deepEqual(f.receiptReads, [operationId]);
  assert.equal(f.store.gateways[0].name, "Unsubmitted");
  assert.equal(f.store.gateways[1].name, "Current sibling");
  assert.equal(f.store.routeCatalogRevisionHash, "b".repeat(64));
  assert.equal(f.store.dirty, true);
});

test("a retired Manager's action reply never replaces the current account state", async () => {
  const f = await fixture();
  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  f.actionReply(async () => {
    await held;
    return [{ id: "a", lifecycleState: "ready", pid: 123 }];
  });
  const pending = f.store.actionGateway("a", "start");
  try {
    f.changeGeneration();
    f.runtimeRows([{ id: "a", lifecycleState: "stopped", pid: null, running: false }]);
    await f.store.loadMeta(true);
    await f.store.ensureRouteConfig();
  } finally { release(); }
  await pending;
  assert.deepEqual(f.runtimeActions, ["/gateways/a/start"]);
  assert.equal(f.store.runtimeFor("a").lifecycleState, "stopped");
  assert.equal(f.store.routeSummaryForKey("a")?.running, false);
});

for (const scope of ["configuration", "summary"] as const) {
  test("cold " + scope + " reads retry after the first identity lookup fails", async t => {
    setActivePinia(createPinia());
    const store = useGatewayStore();
    let ready = false;
    const reads: string[] = [];
    t.mock.method(globalThis, "fetch", async (url: string) => {
      if (url.endsWith("/meta")) return ready
        ? Response.json({ applicationGenerationId: "new", managerInstanceId: "new" })
        : new Response(null, { status: 503 });
      if (url.endsWith("/network-options")) return Response.json({ code: 0, data: {} });
      const name = ready ? "Current" : "Unverified";
      reads.push(name);
      return Response.json({ code: 0, data: { manager: [{ id: "a", name }], config: { gateways: [{ id: "a", name }] } },
        routeCatalog: { routeConfigHash: (ready ? "b" : "a").repeat(64) } });
    });
    const ensure = () => scope === "configuration" ? store.ensureRouteConfig() : store.ensureRouteSummaries();
    await ensure();
    assert.equal(store.managerConnected, false);
    ready = true;
    await store.loadMeta(true);
    await ensure();
    assert.deepEqual(reads, ["Current"]);
    assert.equal(store.routeCatalogRevisionHash, "b".repeat(64));
    assert.equal(store.routeSummaryForKey("a")?.name, "Current");
    if (scope === "configuration") assert.equal(store.gateways[0].name, "Current");
    assert.equal(store.loading || store.routeBootstrapLoading, false);
    assert.equal(store.managerError || store.error, "");
  });
}

for (const status of [403, 404, 409]) {
  test("a failed receipt lookup (" + status + ") never authorizes a second save", async t => {
    const f = await fixture();
    f.store.gateways[0].name = "Submit once";
    f.loseResponse();
    const fetchNow = globalThis.fetch;
    let blocked = true;
    const ids: string[] = [];
    t.mock.method(globalThis, "fetch", async (...args: Parameters<typeof fetch>) => {
      const url = String(args[0]);
      if (url.includes("/mutations/")) {
        ids.push(decodeURIComponent(url.split("/mutations/")[1]));
        if (blocked) return Response.json({ code: -1 }, { status });
      }
      return fetchNow(...args);
    });
    await assert.rejects(f.store.save());
    const firstState = f.store.saveState;
    blocked = false;
    await f.store.save();
    assert.equal(f.writes, 1);
    assert.equal(firstState, "confirming");
    assert.equal(ids.length, 2);
    assert.equal(ids[0], ids[1]);
    assert.equal(f.store.saveState, "saved");
    assert.equal(f.store.dirty, false);
  });
}
test("a repeated click after an unavailable confirmation recovers the first save only", async () => {
  const f = await fixture();
  f.store.gateways[0].name = "No duplicate";
  f.loseResponse();
  f.recoveryUnavailable(true);
  await assert.rejects(f.store.save(), /unavailable/);
  f.recoveryUnavailable(false);
  await f.store.save();
  assert.equal(f.writes, 1);
  assert.equal(f.store.saveState, "saved");
  assert.equal(f.store.dirty, false);
});

test("runtime log and configuration readers share one versioned snapshot including newer events", async () => {
  const f = await fixture();
  f.changeGeneration();
  await f.store.loadMeta(true);
  f.runtimeRows([{ id: "a", lifecycleState: "stopped", log: ["entry one"] }]);
  f.beforeCatalogReply(() => f.store.applyGatewayRuntimeState({ id: "a", lifecycleState: "ready", pid: 21 }));
  const start = f.catalogReads;
  const first = f.store.ensureDiagnostics(false, true);
  assert.equal(f.store.diagnosticsLoading, true);
  await Promise.all([first, f.store.ensureDiagnostics(), f.store.ensureRouteConfig(), f.store.ensureDiagnostics(true, true)]);
  assert.deepEqual(f.catalogUrls.slice(start), ["/gateways"]);
  assert.equal(f.store.diagnosticsLoading, false);
  assert.equal(f.store.diagnosticsLoaded, true);
  assert.equal(f.store.gateways.length, 2);
  assert.equal(f.store.runtimeFor("a").running, true);
  assert.deepEqual(f.store.runtimeFor("a").log, ["entry one"]);
  f.store.gateways[0].name = "local draft";
  f.runtimeRows([{ id: "a", name: "server", log: ["updated"] }]);
  await f.store.ensureDiagnostics(true, true);
  assert.equal(f.store.gateways[0].name, "local draft");
  assert(f.store.dirty);
  assert.deepEqual(f.store.runtimeFor("a").log, ["updated"]);
  assert.deepEqual(f.catalogUrls.slice(start), ["/gateways", "/gateways"]);
  assert.equal(f.writes, 0);
});

test("a log view joining an editor waits for its compact configuration and shares the detail read", async () => {
  const f = await fixture();
  f.runtimeRows([{ id: "a", log: ["after config"] }]);
  const start = f.catalogReads;
  await Promise.all([f.store.load(), f.store.ensureDiagnostics(false, true), f.store.ensureDiagnostics(false, true)]);
  assert.deepEqual(f.catalogUrls.slice(start), ["/gateways?summary=1&includeConfig=1", "/gateways"]);
  assert.deepEqual(f.store.runtimeFor("a").log, ["after config"]);
  assert.equal(f.writes, 0);
});

test("a diagnostic response without a configuration revision cannot replace the editor snapshot", async () => {
  const f = await fixture();
  const start = f.catalogReads;
  f.catalogResponse(() => f.catalogReads === start + 1
    ? Response.json({ code: 0, data: { config: { gateways: [{ id: "unversioned" }] }, manager: [] } })
    : Response.json({ code: 0, routeCatalog: { routeConfigHash: "b".repeat(64) },
        data: { config: { gateways: f.rows }, manager: [{ id: "a", log: ["confirmed"] }] } }));
  await f.store.ensureDiagnostics(true, true);
  assert.deepEqual(f.catalogUrls.slice(start), ["/gateways", "/gateways?summary=1&includeConfig=1", "/gateways"]);
  assert.equal(f.store.gateways[0].id, "a");
  assert.equal(f.store.routeCatalogRevisionHash, "b".repeat(64));
  assert.deepEqual(f.store.runtimeFor("a").log, ["confirmed"]);
  assert.equal(f.writes, 0);
});

for (const status of [401, 403, 404, 409, 503]) {
  test("runtime refresh handles an unavailable combined response without another request " + status, async () => {
    const f = await fixture();
    f.runtimeRows([{ id: "a", log: ["existing"] }]);
    await f.store.ensureDiagnostics(true, true);
    f.store.gateways[0].name = "unsaved";
    const start = f.catalogReads;
    f.catalogResponse(() => new Response("not json", { status }));
    await f.store.ensureDiagnostics(true, true);
    assert.deepEqual(f.catalogUrls.slice(start), ["/gateways"]);
    assert.equal(f.store.diagnosticsLoaded, false);
    assert.ok(f.store.managerError);
    assert.deepEqual(f.store.runtimeFor("a").log, status === 503 ? ["existing"] : undefined);
    assert.equal(f.store.gateways[0].name, "unsaved");
    f.catalogResponse(undefined);
    f.runtimeRows([{ id: "a", log: ["recovered"] }]);
    await f.store.ensureDiagnostics(true, true);
    assert.deepEqual(f.store.runtimeFor("a").log, ["recovered"]);
    assert.equal(f.store.managerError, "");
    assert.equal(f.store.gateways[0].name, "unsaved");
    assert.equal(f.writes, 0);
  });
}

test("a late log response after the Manager changes cannot cancel or overwrite the new snapshot", async t => {
  const f = await fixture();
  const oldFetch = globalThis.fetch;
  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  let received!: () => void;
  const started = new Promise<void>(resolve => { received = resolve; });
  let intercept = true;
  t.mock.method(globalThis, "fetch", async (...args: Parameters<typeof fetch>) => {
    if (intercept && String(args[0]) === "/gateways") {
      intercept = false;
      received();
      await held;
      return new Response(null, { status: 403 });
    }
    return oldFetch(...args);
  });
  const old = f.store.ensureDiagnostics(true, true);
  try {
    await started;
    f.changeGeneration();
    await f.store.loadMeta(true);
    assert.equal(f.store.diagnosticsLoading, false);
    f.runtimeRows([{ id: "a", log: ["current"] }]);
    await f.store.ensureDiagnostics(false, true);
  } finally {
    release();
    await old;
  }
  assert.deepEqual(f.store.runtimeFor("a").log, ["current"]);
  assert.equal(f.store.diagnosticsLoaded, true);
  assert.equal(f.store.managerError, "");
  assert.equal(f.writes, 0);
});

test("compact configuration renders without diagnostics until the account editor requests them", async t => {
  const f = await fixture();
  const fetchNow = globalThis.fetch;
  const reads: string[] = [];
  t.mock.method(globalThis, "fetch", async (...args: Parameters<typeof fetch>) => {
    const url = String(args[0]);
    if (url.startsWith("/gateways")) reads.push(url);
    return fetchNow(...args);
  });
  await f.store.load();
  assert.equal(f.store.gateways.length, 2);
  assert.deepEqual(reads, ["/gateways?summary=1&includeConfig=1"]);
  await f.store.ensureDiagnostics();
  await f.store.ensureDiagnostics();
  assert.deepEqual(reads, ["/gateways?summary=1&includeConfig=1", "/gateways"]);
});

test("an account editor waits for the diagnostic read already in progress", async t => {
  const f = await fixture();
  const fetchNow = globalThis.fetch;
  let release!: () => void;
  let finished = false;
  let reads = 0;
  const held = new Promise<void>(resolve => { release = resolve; });
  t.mock.method(globalThis, "fetch", async (...args: Parameters<typeof fetch>) => {
    if (String(args[0]) === "/gateways") { reads++; await held; }
    return fetchNow(...args);
  });
  const first = f.store.ensureDiagnostics();
  const next = f.store.ensureDiagnostics().then(() => { finished = true; });
  try {
    await new Promise<void>(resolve => setImmediate(resolve));
    assert.equal(reads, 1);
    assert.equal(finished, false);
  } finally { release(); await Promise.all([first, next]); }
  assert.equal(f.store.diagnosticsLoaded, true);
  await f.store.ensureDiagnostics(true);
  assert.equal(reads, 2);
});

test("a summary cannot leave a missing diagnostic marked as loaded", async () => {
  const f = await fixture();
  const full = [{ id: "a", name: "Demo", gatewayStatus: { connected: true } }];
  f.runtimeRows(full);
  await f.store.ensureDiagnostics();
  f.runtimeRows([{ id: "a", name: "Demo" }]);
  await f.store.loadRouteSummaries();
  f.runtimeRows(full);
  await f.store.ensureDiagnostics();
  assert.ok(f.store.runtimeFor("a").gatewayStatus);
});

for (const status of [401, 403, 404, 409, 503]) {
  test("legacy account diagnostics handle access changes separately from a temporary failure " + status, async () => {
    const f = await fixture();
    f.runtimeRows([{ id: "a", name: "Old", gatewayStatus: { connected: true } }]);
    await f.store.ensureDiagnostics();
    f.catalogResponse(() => new Response(null, { status }));
    await f.store.ensureDiagnostics(true);
    assert.equal(!!f.store.runtimeFor("a").gatewayStatus, status === 503);
    assert.equal(f.store.diagnosticsLoaded, false);
    assert.ok(f.store.managerError);
    f.catalogResponse(undefined);
    f.runtimeRows([{ id: "a", name: "New", gatewayStatus: { connected: true } }]);
    await f.store.ensureDiagnostics();
    assert.equal(f.store.runtimeFor("a").name, "New");
    assert.equal(f.store.managerError, "");
  });
}

for (const scope of ["configuration", "summary"] as const) {
  test("an existing " + scope + " must not bypass a pending refresh", async t => {
    const f = await fixture();
    const fetchNow = globalThis.fetch;
    let release!: () => void;
    const held = new Promise<void>(resolve => { release = resolve; });
    let reads = 0;
    let done = false;
    t.mock.method(globalThis, "fetch", async (...args: Parameters<typeof fetch>) => {
      if (String(args[0]).startsWith("/gateways?summary=1")) { reads++; await held; }
      return fetchNow(...args);
    });
    const refresh = scope === "configuration" ? f.store.load() : f.store.loadRouteSummaries();
    const ensure = (scope === "configuration" ? f.store.ensureRouteConfig() : f.store.ensureRouteSummaries())
      .then(() => { done = true; });
    try {
      await new Promise<void>(resolve => setImmediate(resolve));
      assert.equal(reads, 1);
      assert.equal(done, false);
    } finally { release(); await Promise.all([refresh, ensure]); }
    assert.equal(done, true);
  });
}

for (const boundary of ["new Manager", "new configuration", "saved connector"] as const) {
  test("a diagnostic read from an earlier owner cannot publish over a " + boundary, async t => {
    const f = await fixture();
    const fetchNow = globalThis.fetch;
    let release!: () => void;
    let pending = true;
    const held = new Promise<void>(resolve => { release = resolve; });
    t.mock.method(globalThis, "fetch", async (...args: Parameters<typeof fetch>) => {
      if (String(args[0]) !== "/gateways") return fetchNow(...args);
      const label = pending ? "Old" : "New";
      if (pending) { pending = false; await held; }
      return Response.json({ code: 0, data: { manager: [{ id: "a", name: label, gatewayStatus: { connected: true } }] } });
    });
    const old = f.store.ensureDiagnostics();
    try {
      if (boundary === "new Manager") { f.changeGeneration(); await f.store.loadMeta(true); }
      if (boundary === "saved connector") { f.store.gateways[0].name = "Saved"; await f.store.save("a"); }
      if (boundary === "new configuration") {
        f.runtimeRows([{ id: "a", name: "Updated" }]);
        await f.store.load();
      } else {
        const ready = await Promise.race([f.store.ensureDiagnostics().then(() => true),
          new Promise<boolean>(resolve => setImmediate(() => resolve(false)))]);
        assert.equal(ready, true);
        assert.equal(f.store.runtimeFor("a").name, "New");
      }
    } finally { release(); await old; }
    assert.equal(f.store.runtimeFor("a").name, boundary === "new configuration" ? "Updated" : "New");
    assert.equal(f.store.diagnosticsLoaded, boundary !== "new configuration");
    assert.equal(f.store.managerError, "");
  });
}

test("a late summary cannot erase an expanded account read from the same Manager", async t => {
  const f = await fixture();
  const fetchNow = globalThis.fetch;
  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  t.mock.method(globalThis, "fetch", async (...args: Parameters<typeof fetch>) => {
    if (String(args[0]) !== "/gateways?summary=1") return fetchNow(...args);
    await held;
    return Response.json({ code: 0, data: { manager: [{ id: "a", name: "Old" }] } });
  });
  const refresh = f.store.loadRouteSummaries();
  try {
    f.runtimeRows([{ id: "a", name: "New", gatewayStatus: { connected: true } }]);
    await f.store.ensureDiagnostics();
  } finally { release(); await refresh; }
  assert.equal(f.store.runtimeFor("a").name, "New");
  assert.ok(f.store.runtimeFor("a").gatewayStatus);
  assert.equal(f.store.diagnosticsLoaded, true);
});

for (const trigger of ["summary", "configuration"] as const) {
  test("a newer " + trigger + " frees an older detailed read for an immediate retry", async t => {
    const f = await fixture();
    const fetchNow = globalThis.fetch;
    let release!: () => void;
    const held = new Promise<void>(resolve => { release = resolve; });
    let reads = 0;
    let signal: AbortSignal | null | undefined;
    t.mock.method(globalThis, "fetch", async (...args: Parameters<typeof fetch>) => {
      if (String(args[0]) !== "/gateways") return fetchNow(...args);
      const label = ++reads === 1 ? "Old" : "New";
      if (label === "Old") { signal = args[1]?.signal; await held; }
      return Response.json({ code: 0, data: { manager: [{ id: "a", name: label, gatewayStatus: { connected: true } }] } });
    });
    const old = f.store.ensureDiagnostics();
    try {
      if (trigger === "summary") await f.store.loadRouteSummaries();
      else await f.store.load();
      const ready = await Promise.race([f.store.ensureDiagnostics(trigger === "summary").then(() => true),
        new Promise<boolean>(resolve => setImmediate(() => resolve(false)))]);
      assert.equal(ready, true);
      assert.equal(signal?.aborted, true);
      assert.equal(f.store.runtimeFor("a").name, "New");
      assert.equal(f.store.diagnosticsLoaded, true);
    } finally { release(); await old; }
    assert.equal(reads, 2);
    assert.equal(f.store.runtimeFor("a").name, "New");
    assert.equal(f.store.diagnosticsLoading, false);
  });
}

for (const changed of [true, false]) {
  test("a full response behind a newer summary reads again only for a different revision " + changed, async t => {
    const f = await fixture([{ id: "a", name: "Old", configName: "a", enabled: true }]);
    const fetchNow = globalThis.fetch;
    let release!: () => void;
    const held = new Promise<void>(resolve => { release = resolve; });
    let full = 0;
    t.mock.method(globalThis, "fetch", async (...args: Parameters<typeof fetch>) => {
      const response = await fetchNow(...args);
      if (String(args[0]).includes("includeConfig=1") && ++full === 1) await held;
      return response;
    });
    const earlier = f.store.load();
    const name = changed ? "New" : "Old";
    try {
      await new Promise<void>(resolve => setImmediate(resolve));
      assert.equal(full, 1);
      if (changed) { f.changeRevision(); f.rows[0].name = name; }
      f.runtimeRows([{ id: "a", name }]);
      await f.store.loadRouteSummaries();
    } finally { release(); await earlier; }
    assert.equal(f.store.gateways[0].name, name);
    assert.equal(f.store.routeSummaryForKey("a")?.name, name);
    assert.equal(f.store.routeCatalogRevisionHash, (changed ? "b" : "a").repeat(64));
    assert.equal(f.store.dirty, false);
    await f.store.ensureRouteConfig();
    assert.equal(full, changed ? 2 : 1);
  });
}

test("a changed summary invalidates an idle cached configuration and protects unsaved edits", async () => {
  for (const draft of [false, true]) {
    const f = await fixture([{ id: "a", name: "Old", configName: "a", enabled: true }]);
    if (draft) f.store.gateways[0].name = "Unsubmitted";
    f.changeRevision();
    f.rows[0].name = "New";
    f.runtimeRows([{ id: "a", name: "New" }]);
    await f.store.loadRouteSummaries();
    await f.store.ensureRouteConfig();
    assert.equal(f.store.gateways[0].name, draft ? "Unsubmitted" : "New");
    assert.equal(f.store.dirty, draft);
  }
});

test("repeated revision changes stop after one retry without replacing a draft", async t => {
  const f = await fixture([{ id: "a", name: "Old", configName: "a", enabled: true }]);
  f.store.gateways[0].name = "My draft";
  let full = 0;
  t.mock.method(globalThis, "fetch", async (url: string) => {
    if (url.endsWith("/meta")) return Response.json({ applicationGenerationId: "test-generation", managerInstanceId: "test-manager" });
    const summary = url === "/gateways?summary=1";
    if (!summary) {
      assert.equal(url, "/gateways?summary=1&includeConfig=1");
      if (++full > 2) throw new Error("unexpected retry");
      await f.store.loadRouteSummaries();
    }
    const name = summary ? "Latest" : "Superseded";
    const digest = summary ? "c" : "b";
    return Response.json({ code: 0, data: { manager: [{ id: "a", name }], config: { gateways: [{ id: "a", name }] } },
      routeCatalog: { routeConfigHash: digest.repeat(64) } });
  });
  await f.store.load();
  assert.equal(full, 2);
  assert.equal(f.store.error, "配置再次变更，请刷新后重试。");
  assert.equal(f.store.routeCatalogRevisionHash, "c".repeat(64));
  assert.equal(f.store.routeSummaryForKey("a")?.name, "Latest");
  assert.equal(f.store.gateways[0].name, "My draft");
  assert.equal(f.store.loading, false);
});

for (const failure of ["summary", "identity"] as const) {
  for (const changed of [true, false]) {
    test("cached settings after a failed " + failure + " lookup and a recovered summary, changed=" + changed, async t => {
      const f = await fixture([{ id: "a", configName: "a", name: "Before" }]);
      if (failure === "identity") {
        const original = globalThis.fetch;
        t.mock.method(globalThis, "fetch", async (...args: Parameters<typeof fetch>) =>
          String(args[0]).endsWith("/meta") ? new Response(null, { status: 503 }) : original(...args), { times: 1 });
        assert.equal(await f.store.loadMeta(), "");
      } else {
        f.catalogResponse(() => Response.json({ code: 1 }, { status: 503 }));
        await f.store.loadRouteSummaries();
        f.catalogResponse(undefined);
      }
      assert.equal(f.store.routeCatalogRevisionHash, "");
      if (changed) {
        f.changeRevision();
        f.rows[0].name = "After";
      }
      f.runtimeRows([{ id: "a", name: f.rows[0].name }]);
      await f.store.loadRouteSummaries();
      const reads = f.catalogReads;
      await Promise.all([f.store.ensureRouteConfig(), f.store.ensureRouteConfig()]);
      assert.equal(f.store.gateways[0].name, f.rows[0].name);
      assert.equal(f.store.routeSummaryForKey("a")?.name, f.rows[0].name);
      assert.equal(f.catalogReads - reads, changed ? 1 : 0);
      assert.equal(f.store.routeBootstrapError, "");
      assert.equal(f.store.dirty, false);
    });
  }
}

test("a temporary summary failure cannot let an old settings request replace a later revision", async t => {
  const f = await fixture([{ id: "a", configName: "a", name: "Before" }]);
  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  const original = globalThis.fetch;
  let full = 0;
  t.mock.method(globalThis, "fetch", async (...args: Parameters<typeof fetch>) => {
    const response = await original(...args);
    if (String(args[0]).includes("includeConfig=1") && ++full === 1) await held;
    return response;
  });
  const previous = f.store.load();
  try {
    await new Promise<void>(resolve => setImmediate(resolve));
    assert.equal(full, 1);
    f.changeRevision();
    f.rows[0].name = "After";
    f.runtimeRows([{ id: "a", name: "After" }]);
    await f.store.loadRouteSummaries();
    f.catalogResponse(() => Response.json({ code: 1 }, { status: 503 }));
    await f.store.loadRouteSummaries();
    f.catalogResponse(undefined);
    assert.equal(f.store.routeCatalogRevisionHash, "");
  } finally { release(); await previous; }
  assert.equal(f.store.gateways[0].name, "After");
  assert.equal(f.store.routeBootstrapError, "");
  assert.equal(f.store.routeSummaryForKey("a")?.name, "After");
  assert.equal(f.store.routeCatalogRevisionHash, "b".repeat(64));
  await f.store.ensureRouteConfig();
  assert.equal(full, 2);
});

test("a full refresh repairs an earlier summary failure and keeps the draft until it is reverted", async () => {
  const f = await fixture([{ id: "a", configName: "a", name: "Before" }]);
  f.store.gateways[0].name = "My draft";
  f.catalogResponse(() => Response.json({ code: 1 }, { status: 503 }));
  await f.store.loadRouteSummaries();
  assert.ok(f.store.routeBootstrapError);
  f.catalogResponse(undefined);
  f.changeRevision();
  f.rows[0].name = "After";
  f.runtimeRows([{ id: "a", name: "After" }]);
  await f.store.load();
  assert.equal(f.store.routeBootstrapError, "");
  assert.equal(f.store.routeSummaryForKey("a")?.name, "After");
  assert.equal(f.store.gateways[0].name, "My draft");
  f.store.gateways[0].name = "Before";
  assert.equal(f.store.dirty, false);
  await f.store.ensureRouteConfig();
  assert.equal(f.store.gateways[0].name, "After");
  assert.equal(f.writes, 0);
});

for (const recovered of [false, true]) {
  for (const rollback of [false, true]) {
    test("the next summary compares with the accepted save, receipt=" + recovered + ", reverted=" + rollback, async () => {
      const f = await fixture([{ id: "a", configName: "a", name: "Before" }]);
      const initial = cloneGatewayValue(f.rows);
      f.store.gateways[0].name = "Saved";
      f.delay(async () => { f.changeRevision(); });
      if (recovered) f.loseResponse();
      await f.store.save("a");
      assert.equal(f.store.routeCatalogRevisionHash, "b".repeat(64));
      assert.equal(f.store.dirty, false);
      const rows = rollback ? initial : f.rows;
      f.catalogResponse(() => Response.json({
        code: 0, data: { manager: [{ id: "a", name: rows[0].name }], config: { gateways: rows } },
        routeCatalog: { routeConfigHash: (rollback ? "a" : "b").repeat(64) }
      }));
      await f.store.loadRouteSummaries();
      const before = f.catalogReads;
      await f.store.ensureRouteConfig();
      assert.equal(f.store.gateways[0].name, rows[0].name);
      assert.equal(f.store.routeSummaryForKey("a")?.name, rows[0].name);
      assert.equal(f.catalogReads - before, rollback ? 1 : 0);
      assert.equal(f.writes, 1);
      assert.equal(f.recoveries, Number(recovered));
    });
  }
}

test("saving one account preserves untouched cards and merges a changed neighbour", async () => {
  const f = await fixture();
  f.rows.push({ id: "c", configName: "c", enabled: true, name: "Unchanged" });
  await f.store.load();
  const untouched = f.store.gateways[2];
  f.store.gateways[0].name = "Saved";
  f.rows[1].name = "Remote";
  f.delay(async () => { f.changeRevision(); });
  await f.store.save("a");
  assert.equal(f.store.gateways[1].name, "Remote");
  assert.equal(f.store.gateways[2] === untouched, true);
  assert.equal(f.store.dirty, false);
});

for (const removed of [true, false]) {
  test("a partial save cannot mark a changed account list complete, removed=" + removed, async () => {
    const f = await fixture();
    f.store.gateways[0].name = "Draft";
    f.delay(async () => {
      f.changeRevision();
      if (removed) f.rows.pop();
      else f.rows.push({ id: "c", configName: "c", enabled: true });
    });
    await f.store.save("a");
    await f.store.ensureRouteConfig();
    assert.deepEqual(f.store.gateways.map(row => row.id), f.rows.map(row => row.id));
    assert.equal(f.store.dirty, false);
    assert.equal(f.writes, 1);
  });
}

test("a save that leaves a conflicting sibling draft keeps its original merge baseline", async () => {
  const f = await fixture();
  f.store.gateways[0].name = "Saved";
  f.store.gateways[1].name = "My draft";
  f.rows[1].name = "Another computer";
  f.delay(async () => { f.changeRevision(); });
  await f.store.save("a");
  await f.store.loadRouteSummaries();
  await f.store.ensureRouteConfig();
  assert.equal(f.store.gateways[1].name, "My draft");
  assert.equal(f.store.dirty, true);
  await assert.rejects(f.store.save("b"), /配置冲突/);
  assert.equal(f.writes, 1);
});

for (const scope of ["configuration", "summary", "diagnostics"] as const) {
  test(scope + " read releases a stalled body, permits retry and discards a late observation", async t => {
    const f = await fixture();
    const original = globalThis.fetch;
    const url = scope === "configuration" ? "/gateways?summary=1&includeConfig=1" : scope === "summary" ? "/gateways?summary=1" : "/gateways";
    let release!: (data: unknown) => void;
    let reading!: () => void;
    const started = new Promise<void>(resolve => { reading = resolve; });
    const held = new Promise<unknown>(resolve => { release = resolve; });
    let reads = 0;
    let firstSignal: AbortSignal | null | undefined;
    t.mock.timers.enable({ apis: ["setTimeout"] });
    t.mock.method(globalThis, "fetch", async (...args: Parameters<typeof fetch>) => {
      if (String(args[0]) !== url || ++reads > 1) return original(...args);
      firstSignal = args[1]?.signal;
      const reply = Response.json({});
      reply.json = () => { reading(); return held; };
      return reply;
    });
    const read = () => scope === "configuration" ? f.store.load()
      : scope === "summary" ? f.store.loadRouteSummaries() : f.store.ensureDiagnostics(true);
    const task = read();
    await started;
    try {
      const joined = read();
      t.mock.timers.tick(20_000);
      await new Promise<void>(yes => setImmediate(yes));
      assert.equal(firstSignal?.aborted, true);
      await joined;
      assert.equal(reads, 1);
      assert.equal(f.store.loading || f.store.diagnosticsLoading || f.store.routeBootstrapLoading, false);
      assert.match(f.store.error || f.store.routeBootstrapError || f.store.managerError, /超时/);
      f.runtimeRows([{ id: "a", name: "current" }]);
      await read();
      assert.equal(reads, 2);
      assert.equal(f.store.runtimeFor("a").name, "current");
    } finally {
      release({ code: 0, data: { config: { gateways: [] }, manager: [{ id: "a", name: "old" }] } });
      await task;
    }
    assert.equal(f.store.runtimeFor("a").name, "current");
    assert.equal(f.writes, 0);
  });
}
