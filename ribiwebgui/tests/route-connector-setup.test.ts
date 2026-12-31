import assert from "node:assert/strict";
import fs from "node:fs";
import { createRequire } from "node:module";
import test from "node:test";
import vm from "node:vm";
import { compileScript, parse } from "@vue/compiler-sfc";
import { transformSync } from "esbuild";
import * as vue from "vue";
import type { GatewayDefinition } from "../src/types";

const file = new URL("../../src/plugins/io.rabiroute.manager.message-adapter-control/web/pages/RouteConfigPage.vue", import.meta.url);
const descriptor = parse(fs.readFileSync(file, "utf8")).descriptor;
const script = transformSync(compileScript(descriptor, { id: "route-connector-setup" }).content, {
  loader: "ts", format: "cjs", target: "es2022"
}).code;

function fixture(t: test.TestContext, roleSection?: "messages" | "primary", fetcher: typeof fetch = fetch) {
  const route = vue.reactive<GatewayDefinition>({
    id: "fixture", configName: "fixture", gatewayPort: 23001, agentRoleId: "test-role", messageAdapters: [], agentAdapters: ["codex"], primaryAgentTarget: "local:codex"
  });
  const saves: GatewayDefinition[] = [];
  const navigations: unknown[] = [];
  let saveError = "";
  let xiaomiAuthorization = "authorization_required";
  const starts: string[] = [];
  const store = vue.reactive({
    managerError: "", managerConnected: true, meta: { applicationGenerationId: "one", managerInstanceId: "one" },
    async ensureDiagnostics() {},
    async actionGateway(id: string, action: string) { assert.equal(action, "start"); starts.push(id); },
    selectedGateway: route, selectedRuntime: {}, saving: false, dirty: false, error: "", diagnosticsLoaded: true,
    runtimeFor() { return store.selectedRuntime; },
    touch() { store.dirty = true; },
    async save(id: string) {
      assert.equal(id, route.id);
      if (saveError) throw new Error(saveError);
      saves.push(JSON.parse(JSON.stringify(route)));
      store.dirty = false;
    }
  });
  const catalog = {
    pages: vue.ref({ mode: "catalog", pages: [{ routeId: "route.persona" }] }),
    status: vue.ref("ready"),
    settingsRenderers: vue.ref(["weixin", "webhook", "xiaomiHome"].map(endpointType => ({
      endpointType, catalog: { title: endpointType, order: 1, group: { id: "chat", title: "Chat", order: 1 } }
    }))),
    agentAdapters: vue.ref(["codex", "dsh", "minimaxCode"].map(type => ({
      type, title: type, note: type === "dsh" ? "投递到本机 DSH 的已有会话" : `Handle messages in ${type}`,
      location: "local", renderer: { key: type }, manifest: { capabilities: type === "minimaxCode" ? { managedTasks: { hooks: true } } : {} }
    })))
  };
  const require = createRequire(file);
  const module = { exports: {} as { default: { setup: (...args: any[]) => any } } };
  vm.runInNewContext(script, {
    module, exports: module.exports,
    fetch: fetcher, AbortController, URLSearchParams,
    require(id: string) {
      if (id.endsWith(".vue")) return {};
      if (id === "vue") return { ...vue, onMounted() {}, onBeforeUnmount() {} };
      if (id === "vue-router") return { useRoute: () => ({ query: { source: "source-device" }, params: {} }), useRouter: () => ({ push: (target: unknown) => navigations.push(JSON.parse(JSON.stringify(target))) }) };
      if (id.endsWith("/stores/gatewayStore")) return { useGatewayStore: () => store };
      if (id.endsWith("/pluginCatalogStore")) return { pluginCatalogStore: catalog };
      if (id.endsWith("/pageSaveAction")) return { registerPageSaveAction: () => () => {} };
      if (id.endsWith("/xiaomiHomeAuthClient")) return { xiaomiHomeAuthClient: { async read() { return { state: xiaomiAuthorization }; } } };
      return require(id);
    }
  });
  const scope = vue.effectScope();
  t.after(() => scope.stop());
  const model = scope.run(() => module.exports.default.setup({ embedded: true, roleSection }, { expose() {} }));
  return { model, route, saves, catalog, navigations, store, starts, failSave(message: string) { saveError = message; }, authorizeXiaomi() { xiaomiAuthorization = "ready"; } };
}


test("a saved role never forces the endpoint dialog to open an unavailable Persona page", async t => {
  const { model, route, catalog, saves, navigations } = fixture(t);
  catalog.pages.value.pages = [];
  model.openEndpointSettings("webhook");
  assert.equal(model.endpointSettingsOpen.value, true);
  assert.equal(model.endpointDraft.value.agentRoleId, "test-role");
  assert.deepEqual(navigations, []);
  model.endpointDraft.value.name = "draft";
  route.name = "outside";
  await model.saveEndpoint();
  assert.equal(route.name, "outside");
  assert.match(model.endpointDialogError.value, /配置已更改/);
  assert.equal(saves.length, 0);
  assert.equal(model.endpointDraft.value.name, "draft");
  model.closeEndpoint();
  catalog.pages.value.pages = [{ routeId: "route.persona" }];
  model.openEndpointSettings("webhook");
  assert.deepEqual(navigations, [{ path: "/routes/fixture/persona",
    query: { tab: "automation", endpoint: "webhook", endpointSettings: "1", route: "fixture" } }]);
});

test("standalone endpoint edits stay on their original gateway while an old binding is unavailable", async t => {
  const { model, route, catalog, saves, navigations } = fixture(t);
  catalog.pages.value.pages = [];
  model.openEndpointSettings("webhook");
  model.endpointDraft.value.name = "new settings";
  await model.saveEndpoint();
  assert.equal(saves.length, 1);
  assert.equal(saves[0]!.agentRoleId, "test-role");
  assert.equal(saves[0]!.name, "new settings");
  model.openEndpointSettings("webhook");
  model.endpointDraft.value.name = "never apply";
  route.id = "other";
  await model.saveEndpoint();
  assert.equal(route.name, "new settings");
  assert.equal(saves.length, 1);
  assert.deepEqual(navigations, []);
});

test("a disabled Xiaomi endpoint opens setup and resumes activation only after authorization", async t => {
  const { model, route, saves, authorizeXiaomi } = fixture(t);
  route.messageAdapters = ["xiaomiHome"];
  route.messageAdaptersDisabled = ["xiaomiHome"];
  await model.setAdapterEnabled("xiaomiHome", true);
  assert.equal(model.openEndpoint.value.type, "xiaomiHome");
  assert.equal(model.pendingXiaomiActivation.value, true);
  assert.equal(saves.length, 0);
  await model.resumeXiaomiActivation();
  assert.equal(saves.length, 0);
  authorizeXiaomi();
  await model.resumeXiaomiActivation();
  assert.equal(saves.at(-1)?.messageAdaptersDisabled?.includes("xiaomiHome"), false);
  assert.equal(model.openEndpoint.value, undefined);
});

test("a new Xiaomi endpoint only joins the route if its setup is still open and ready", async t => {
  const { model, route, saves, authorizeXiaomi } = fixture(t);
  await model.openEndpointSetup("xiaomiHome");
  assert.equal(model.pendingXiaomiActivation.value, true);
  assert.equal(route.messageAdapters?.includes("xiaomiHome"), false);
  model.closeEndpoint();
  authorizeXiaomi();
  await model.resumeXiaomiActivation();
  assert.equal(saves.length, 0);
  await model.openEndpointSetup("xiaomiHome");
  assert.equal(saves.at(-1)?.messageAdapters?.includes("xiaomiHome"), true);
  assert.equal(model.openEndpoint.value, undefined);
});

test("message endpoint setup stages membership, and a switch preserves configuration", async t => {
  const { model, route, saves } = fixture(t);
  model.endpointPickerOpen.value = true;
  model.endpointPickerQuery.value = "WEBHOOK";
  assert.equal(model.endpointPickerGroups.value.length, 1);
  assert.equal(model.endpointPickerGroups.value[0].choices[0].type, "webhook");
  model.chooseEndpoint("webhook");
  assert.equal(model.endpointPickerOpen.value, false);
  assert.equal(model.openEndpoint.value, undefined);
  model.applyPendingEndpoint();
  assert.equal(model.openEndpoint.value.type, "webhook");
  assert.equal(route.messageAdapters?.includes("webhook"), false);
  model.closeEndpoint();
  assert.equal(saves.length, 0);

  await model.openEndpointSetup("webhook");
  await model.connectEndpoint("webhook");
  assert.equal(saves.at(-1)?.messageAdapters?.includes("webhook"), true);
  route.webhookPath = "/fixture";
  model.closeEndpoint();
  await model.setAdapterEnabled("webhook", false);
  assert.equal(saves.at(-1)?.messageAdaptersDisabled?.includes("webhook"), true);
  assert.equal(saves.at(-1)?.webhookPath, "/fixture");
  await model.setAdapterEnabled("webhook", true);
  assert.equal(saves.at(-1)?.messageAdaptersDisabled?.includes("webhook"), false);
});

test("WeChat setup requests its login UI only after the Route save succeeds", async t => {
  const { model, saves, failSave } = fixture(t);
  failSave("save rejected");
  const setup = model.openEndpointSetup("weixin");
  assert.equal(model.openEndpoint.value.type, "weixin");
  assert.equal(model.endpointLoginRequested.value, false);
  await setup;
  assert.equal(saves.length, 0);
  assert.equal(model.endpointLoginRequested.value, false);
  assert.ok(model.endpointDialogError.value);
  failSave("");
  await model.connectEndpoint("weixin");
  assert.equal(saves[0]?.messageAdapters?.includes("weixin"), true);
  assert.equal(model.endpointLoginRequested.value, true);
});

test("choosing an Agent in Message Connectors adds it immediately without binding a session", async t => {
  const { model, route, saves, navigations } = fixture(t, "messages");
  assert.equal(model.availableAgentsToAdd.value.length, 0, "installed adapters alone are not bindable candidates");
  model.agentEndMachines.value = [
    { local: true, kind: "host", instanceId: "pc", agents: [
      { provider: "minimaxCode", name: "MiniMax", bindable: true },
      { provider: "dsh", name: "Unavailable", bindable: false }
    ] },
    { local: false, kind: "host", instanceId: "peer", ownerDeviceId: "owner", agents: [
      { provider: "claudeCode", agentId: "local:claudeCode", name: "Claude", bindable: true }
    ] }
  ];
  assert.equal(model.availableAgentsToAdd.value.some((entry: { type: string }) => entry.type === "dsh"), false);
  const candidate = model.availableAgentsToAdd.value.find((entry: { type: string }) => entry.type === "minimaxCode");
  assert.ok(candidate);
    const choices = model.addAgentItems.value;
    assert.equal(choices.find((row: { id: string }) => row.id === candidate.key)?.subtitle, "Handle messages in minimaxCode");
    assert.equal(choices.find((row: { title: string }) => row.title === "Claude")?.subtitle, "由这台设备上的 Agent 处理消息");
    const [local, peer] = model.agentEndMachines.value;
    model.agentEndMachines.value = [local, { ...peer, agents: [
      ...peer.agents, { provider: "dsh", agentId: "local:dsh", name: "DSH", bindable: true }
    ] }];
    assert.equal(model.addAgentItems.value.find((row: { title: string }) => row.title === "DSH")?.subtitle, "投递到DSH 的已有会话");
  await model.addSelectedAgent(candidate.key);
  assert.equal(model.agentSettingsTarget.value, undefined);
  assert.equal(saves.length, 1);
  assert.deepEqual(saves[0].agentAdapters, ["codex", "minimaxCode"]);
  assert.equal(saves[0].primaryAgentTarget, "local:codex");
  assert.equal(Object.hasOwn(saves[0], "minimaxCodeSessionId"), false);
  assert.equal(Object.hasOwn(saves[0], "minimaxCodeCwd"), false);
  model.setAgentEnabled("local:minimaxCode", false);
  assert.equal(route.agentAdapters?.includes("minimaxCode"), true);
  assert.equal(route.disabledAgentTargets?.includes("local:minimaxCode"), true);
  model.openAgentConnectionSettings(candidate.key, "minimaxCode");
  assert.deepEqual(navigations.at(-1), { path: "/roles/test-role/agent-sessions", query: { source: "source-device", tab: "agents", agent: "local:minimaxCode" } });
  assert.equal(model.agentSettingsTarget.value, undefined);
  const peerKey = "peer:owner:peer:local%3AclaudeCode";
  await model.addSelectedAgent(peerKey);
  assert.deepEqual(saves.at(-1)?.remoteAgentTargets, [{ instanceId: "peer", agentId: "local:claudeCode", ownerDeviceId: "owner", id: peerKey, provider: "claudeCode" }]);
  model.openAgentConnectionSettings(peerKey, "claudeCode");
  assert.deepEqual(navigations.at(-1), { path: "/roles/test-role/agent-sessions", query: { source: "source-device", tab: "agents", agent: peerKey } });
  await model.removeAgentBinding("local:minimaxCode");
  await model.removeAgentBinding(peerKey);
  assert.deepEqual(saves.at(-1)?.agentAdapters, ["codex"]);
  assert.deepEqual(saves.at(-1)?.remoteAgentTargets, []);
  assert.equal(saves.at(-1)?.primaryAgentTarget, "local:codex");
  assert.equal(saves.at(-1)?.disabledAgentTargets, undefined);
  assert.equal(saves.at(-1)?.codexHooks, undefined);
});

test("role primary selection opens configuration only for missing required settings", async t => {
  const { model, route, saves, failSave } = fixture(t, "primary", async () => Response.json({}));
  route.agentAdapters = ["codex", "minimaxCode"];
  model.selectPrimaryAgent("local:minimaxCode");
  assert.equal(model.agentSettingsTarget.value, "local:minimaxCode");
  await model.saveAgentSettings();
  assert.equal(saves.length, 0);
  assert.equal(route.primaryAgentTarget, "local:codex");
  model.closeAgentSettings();
  assert.equal(model.agentSettingsTarget.value, undefined);
  assert.equal(route.primaryAgentTarget, "local:codex");

  model.selectPrimaryAgent("local:minimaxCode");
  Object.assign(route, { minimaxCodeSessionId: "native-session", minimaxCodeCwd: "C:/Fixture" });
  failSave("save rejected");
  await model.saveAgentSettings();
  assert.equal(route.primaryAgentTarget, "local:codex");
  assert.equal(model.agentSettingsTarget.value, "local:minimaxCode");
  assert.equal(saves.length, 0);
  failSave("");
  await model.saveAgentSettings();
  assert.equal(saves[0]?.primaryAgentTarget, "local:minimaxCode");
  assert.equal(model.agentSettingsTarget.value, undefined);

  model.selectPrimaryAgent("local:codex");
  model.selectPrimaryAgent("local:minimaxCode");
  assert.equal(route.primaryAgentTarget, "local:minimaxCode");
  assert.equal(model.agentSettingsTarget.value, undefined);
});

test("a configured Agent with a missing plugin stops initializing when the catalog settles", t => {
  const { model, catalog } = fixture(t);
  catalog.agentAdapters.value = catalog.agentAdapters.value.filter(agent => agent.type !== "codex");
  catalog.status.value = "loading";
  assert.equal(model.localAgentTileStatus("codex", true), "loading");
  catalog.status.value = "ready";
  assert.equal(model.localAgentTileStatus("codex", true), "offline");
  assert.equal(model.localAgentTileStatus("codex", false), "switch");
});

test("cards show disk statuses before probes complete and persist fresh observations", async t => {
  const requests: Array<{ url: string; init?: RequestInit }> = [];
  const { model } = fixture(t, undefined, async (url, init) => {
    requests.push({ url: String(url), init });
    return Response.json(init?.method === "PATCH" ? {} : { "local:codex": "login" });
  });
  assert.equal(model.localAgentTileStatus("codex", true), "unchecked");
  model.connectionViewActive.value = true;
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.match(requests[0].url, /connector-preview\?routeId=fixture&view=route$/);
  assert.equal(model.connectorPreviewStatus("local:codex"), "login");
  assert.equal(model.localAgentTileStatus("codex", true), "unchecked");

  model.agentScanner.retryable.value.codex = true;
  model.agentScanErrors.value.codex = "Temporary scan failure";
  assert.equal(model.localAgentTileStatus("codex", true), "unchecked");
  await vue.nextTick();
  assert.equal(requests.length, 1);

  model.agentScanErrors.value.codex = "";
  model.agentScan.value.agents.codex = { installed: true, hostReady: true };
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.equal(model.localAgentTileStatus("codex", true), "switch");
  assert.equal(model.connectorPreviewStatus("local:codex"), "switch");
  assert.equal(requests[1].init?.method, "PATCH");
  assert.deepEqual(JSON.parse(String(requests[1].init?.body)), { "local:codex": "switch" });
});

test("role connector checks and refreshes leave Agent probes and recovery to Agent Services", async t => {
  const requests: string[] = [];
  const { model } = fixture(t, "messages", async url => {
    requests.push(String(url));
    return Response.json({});
  });
  await model.runChannelCheck();
  await model.runAgentScan();
  await model.retryConnectorObservation("agent:codex");
  await model.retryConnectorObservation("remoteAgents");
  await model.reconnectLocalAgent("codex");
  await model.reconnectRemoteAgent("unknown");
  assert.deepEqual(requests, ["/api/scan/message-adapters?gatewayId=fixture"]);
});

for (const field of ["applicationGenerationId", "managerInstanceId"] as const) {
  test("a pending recovery cannot start a same-named connection after changing " + field, async t => {
    const { model, store, starts } = fixture(t);
    store.managerError = "Refresh";
    store.ensureDiagnostics = async () => {
      store.managerError = "";
      store.meta[field] = "next";
    };
    assert.equal(await model.recoverGatewayConnection(true), false);
    assert.deepEqual(starts, []);
    assert.equal(model.startingGateway.value, false);
  });
}

test("recovery still starts the expected stopped connection on the original Manager", async t => {
  const { model, store, starts } = fixture(t);
  store.managerError = "Refresh";
  store.ensureDiagnostics = async () => { store.managerError = ""; };
  assert.equal(await model.recoverGatewayConnection(true), false);
  assert.deepEqual(starts, ["fixture"]);
  assert.equal(model.startingGateway.value, false);
});

test("a superseded diagnostic cannot restart a connection from a compact row", async t => {
  const { model, store, starts } = fixture(t);
  store.managerError = "Pending";
  store.ensureDiagnostics = async () => {
    store.managerError = "";
    store.diagnosticsLoaded = false;
  };
  assert.equal(await model.recoverGatewayConnection(true), false);
  assert.deepEqual(starts, []);
});
