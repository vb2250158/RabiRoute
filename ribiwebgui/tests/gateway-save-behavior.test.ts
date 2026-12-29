import assert from "node:assert/strict";
import test from "node:test";
import { createPinia, setActivePinia } from "pinia";
import { cloneGatewayValue, mergeGatewayDraft } from "../src/gatewayDraft";
import { addRouteAgent, removeRouteAgent, selectRouteAgent } from "../src/routeAgentTargetEditor";
import { remoteAgentTargetKey } from "../../src/shared/routeAgentTargets";
import { removePersonaOwnedGatewayConfig } from "../../src/shared/remotePersonaReference";
import { setMessageAdapterPolicy } from "../src/utils/gatewayHelpers";
import type { RouteActivationFeedback } from "../src/routeActivationFeedback";

Object.assign(globalThis, { window: { location: { pathname: "/", hash: "" } } });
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
  const payload = () => ({ code: 0, data: { config: { gateways: rows }, manager: managerRows }, routeCatalog: { routeConfigHash: revision, connectorIdentityVersion }, ...(activation ? { activation } : {}) });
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
    accountContract(version: number) { connectorIdentityVersion = version; },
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
