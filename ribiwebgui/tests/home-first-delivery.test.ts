import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { readFileSync } from "node:fs";
import ts from "typescript";
import { parse } from "@vue/compiler-sfc";
import { computed, effectScope, nextTick, reactive, ref, watch } from "vue";
import { defaultHome } from "../src/workspace/homeLayout";
import { isWebPageRouteActive } from "../src/pluginPages";
import { webCommandForHandler } from "../src/pluginCommands";
import { readSessionDirectory } from "../src/agentSessions/state/agentSessionClient";
import { canOfferRoleDelivery, canStartSetup, firstDeliverySteps } from "../src/workspace/firstDelivery";
import { englishCatalog } from "../src/i18n/catalog";
import { japaneseCatalog } from "../src/i18n/japaneseCatalog";

test("first delivery requires a live service and a complete empty role catalog", () => {
  const meta = {
    version: "1", managerPort: 1, githubUrl: "",
    health: { state: "healthy", live: true, businessReady: true },
    routeLifecycle: { catalog: { state: "ready", routeConfigHash: "a".repeat(64) } }
  };
  const empty = { items: [], partial: false, error: "", loaded: true, loading: false, cached: false };
  assert.ok(canStartSetup(meta, empty));
  assert.ok(canStartSetup({ ...meta, health: { ...meta.health, state: "degraded" } }, empty));
  for (const health of [undefined, { ...meta.health, state: "unknown" }, { ...meta.health, live: false },
    { ...meta.health, businessReady: false }]) {
    assert.equal(canStartSetup({ ...meta, health }, empty), false);
  }
  for (const catalog of [undefined, { state: "ready" }, { state: "loading", routeConfigHash: "a".repeat(64) }]) {
    assert.equal(canStartSetup({ ...meta, routeLifecycle: { catalog } }, empty), false);
  }
  for (const changed of [{ loaded: false }, { loading: true }, { cached: true }, { partial: true }, { error: "offline" },
    { items: [{ roleId: "local", title: "编辑", archivedAt: null }] }]) {
    assert.equal(canStartSetup(meta, { ...empty, ...changed }), false);
  }
});

test("first delivery never infers an empty directory from missing previews or failed sources", async () => {
  const source = { agentId: "local:codex", provider: "codex", sourceId: "desktop", host: true,
    threadCount: 0, items: [], state: "ready", complete: true, hasMore: false };
  async function confirmed(sources: unknown[], ready = true, peerReady = true) {
    const directory = await readSessionDirectory(async () =>
      Response.json({ code: 0, data: { ready, peerReady, sources } }), new AbortController().signal);
    return directory.confirmedEmpty;
  }
  assert.ok(await confirmed([]));
  assert.ok(await confirmed([source]));
  assert.equal(await confirmed([], false), false);
  assert.equal(await confirmed([], true, false), false);
  for (const change of [{ state: "offline" }, { state: "stale" }, { state: "unavailable" },
    { threadCount: undefined }, { complete: false }, { hasMore: true }, { items: [{ id: "letter" }] },
    { threadCount: 1, items: undefined, agentId: "" }]) {
    assert.equal(await confirmed([{ ...source, ...change }]), false);
  }
});

test("the three first-delivery steps have English and Japanese translations", () => {
  assert.equal(firstDeliverySteps.length, 3);
  const keys = ["连接选项", "配置 Agent 端", "添加消息端", "通过角色投递", "打开角色服务", "发出第一条消息", "以 Codex Desktop 为例", ...firstDeliverySteps.flatMap(step => [step.title, step.detail])];
  for (const key of keys) {
    for (const catalog of [englishCatalog, japaneseCatalog]) {
      assert.ok(catalog[key]?.trim(), key);
      assert.notEqual(catalog[key], key);
    }
  }
});

const homeScript = parse(readFileSync(new URL("../src/workspace/HomePage.vue", import.meta.url), "utf8")).descriptor.scriptSetup!.content;
const source = ts.createSourceFile("home.ts", homeScript, ts.ScriptTarget.ES2022, true, ts.ScriptKind.TS);
const body = source.statements.filter(s => !ts.isImportDeclaration(s)).map(s => s.getFullText(source)).join("\n");
const code = ts.transpileModule(body, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;

async function home(t: TestContext, standalone = true, saved = false, path = "/roles/agent-sessions") {
  const actions: string[] = [], pushed: unknown[] = [];
  const links = ref(new Map<string, { to: unknown }>([
    ["role.agent-sessions", { to: standalone ? path : { path: "/roles/agent-sessions", query: {} } }],
    ["route.overview", { to: "/overview" }], ["route.persona", { to: "/roles" }],
    ["role.chat", { to: "/chat" }], ["plugins", { to: "/plugins" }]
  ]));
  const catalog = reactive({ items: [], loaded: true, loading: false, partial: false, error: "", cached: false });
  const roles = reactive({ selectedRoleId: "", sourceDeviceId: "", catalogFor: () => catalog,
    ensureCatalog: async (device: string) => { assert.equal(device, ""); actions.push("roles"); } });
  const gateways = reactive({
    meta: { managerInstanceId: "one", health: { state: "healthy", live: true, businessReady: true },
      routeLifecycle: { catalog: { state: "ready", routeConfigHash: "test" } } },
    emptyRouteCatalog: true, ensureRouteSummaries: async () => { actions.push("gateways"); }
  });
  const directory = { roles, links, resetDevices: t.mock.fn(() => {}), sessions: ref([]), noSessions: ref(true), agentAccess: ref(true),
    standaloneSessions: ref(standalone), finding: ref(false), deviceError: ref(""), canContinue: ref(),
    panel: ref(""), target: (id: string, query?: Record<string, string | undefined>) => {
      const path = links.value.get(id)?.to;
      return query ? { path, query } : path;
    } };
  const commands = ref([{ handlerId: "web.create-role" }]);
  const localPersona = ref(true);
  const pluginCatalogStore = { status: ref("ready"), partial: ref(false), lastRefreshError: ref(""), commands,
    hasActivePlugin: (id: string) => id === "io.rabiroute.manager.persona" && localPersona.value,
    pages: ref({ mode: "catalog", pages: [{ routeId: "route.adapters" }] }) };
  const bindings = { computed, ref, watch, canStartSetup, canOfferRoleDelivery, isWebPageRouteActive, webCommandForHandler,
    inject: () => undefined, useI18n: () => ({ t: String }), useDisplay: () => ({}), defineAsyncComponent: () => undefined,
    useRouter: () => ({ push: (target: unknown) => pushed.push(target) }), useGatewayStore: () => gateways,
    pluginCatalogStore, useDirectory: () => directory, useDisplayTime: () => ref(new Date()), document: { documentElement: { dataset: {} } },
    MutationObserver: class { observe() {} }, onBeforeUnmount() {}, onMounted: (fn: () => Promise<void>) => { mount = fn; },
    defaultHome, readSavedHome: async () => saved ? { ...defaultHome(), action: "plugins" } : undefined };
  let mount!: () => Promise<void>;
  const scope = effectScope();
  t.after(() => scope.stop());
  const vm = scope.run(() => new Function(...Object.keys(bindings), code
    + "\nreturn { selected, firstDelivery, showConnections, showSteps, roleGuide, toggleRoleGuide, write }")(...Object.values(bindings)));
  await mount();
  await nextTick();
  return { vm, directory, roles, gateways, catalog, commands, actions, pushed, pluginCatalogStore, localPersona };
}

test("the independent first visit keeps Agent services primary and reads role data only on request", async t => {
  const { vm, actions, pushed, gateways, directory } = await home(t);
  assert.equal(vm.selected.value, "/roles/agent-sessions");
  assert.equal(vm.showConnections.value, true);
  assert.equal(vm.showSteps.value, false);
  vm.write();
  assert.deepEqual(pushed, ["/roles/agent-sessions"]);
  assert.deepEqual(actions, []);
  vm.toggleRoleGuide();
  await nextTick();
  assert.deepEqual(actions, ["roles", "gateways"]);
  assert.equal(vm.showSteps.value, true);
  assert.equal(vm.selected.value, "/roles/agent-sessions");
  assert.equal(directory.resetDevices.mock.callCount(), 0);
  gateways.meta.managerInstanceId = "two";
  assert.equal(directory.resetDevices.mock.callCount(), 1);
  assert.equal(vm.roleGuide.value, false);
  assert.equal(vm.showSteps.value, false);
});

test("the first Agent session opens without a Persona page, setup, or role requests", async t => {
  const { vm, actions, pushed, directory, commands } = await home(t, true, false, "/agent-sessions");
  for (const id of ["route.overview", "route.persona", "role.chat"]) directory.links.value.delete(id);
  commands.value = [];
  await nextTick();
  assert.equal(vm.selected.value, "/agent-sessions");
  assert.equal(vm.showSteps.value, false);
  vm.write();
  assert.deepEqual(pushed, ["/agent-sessions"]);
  assert.deepEqual(actions, []);
});

test("write opens independent sessions after the selected local role retires, even with Core chat mounted", async t => {
  for (const path of ["/agent-sessions", "/roles/agent-sessions"]) {
    const { vm, roles, directory, localPersona, actions, pushed } = await home(t, true, false, path);
    roles.selectedRoleId = "saved";
    directory.links.value.delete("route.persona");
    localPersona.value = false;
    await nextTick();
    assert.ok(directory.links.value.has("role.chat"));
    vm.write();
    assert.deepEqual(pushed, [path]);
    assert.equal(roles.selectedRoleId, "saved");
    assert.deepEqual(actions, []);
  }
});

test("write keeps a selected role on its own computer and respects unavailable entries", async t => {
  const { vm, roles, directory, localPersona, actions, pushed } = await home(t, true, false, "/agent-sessions");
  roles.selectedRoleId = "shared-name";
  directory.links.value.delete("route.persona");
  vm.write();
  assert.deepEqual(pushed.pop(), { path: "/chat", query: { role: "shared-name", device: undefined } });
  roles.sourceDeviceId = "remote";
  localPersona.value = false;
  vm.write();
  assert.deepEqual(pushed.pop(), { path: "/chat", query: { role: "shared-name", device: "remote" } });
  directory.links.value.delete("role.chat");
  vm.write();
  assert.equal(pushed.pop(), "/agent-sessions");
  directory.agentAccess.value = false;
  directory.links.value.delete("role.agent-sessions");
  vm.write();
  assert.deepEqual(pushed, []);
  assert.equal(directory.panel.value, "all");
  assert.deepEqual(actions, []);
});

test("legacy role navigation and saved home actions keep their original targets", async t => {
  const legacy = await home(t, false);
  assert.deepEqual(legacy.actions, ["gateways"]);
  assert.equal(legacy.vm.selected.value, "/overview");
  assert.equal(legacy.vm.firstDelivery.value, true);
  assert.equal(legacy.vm.showConnections.value, false);
  legacy.vm.write();
  assert.deepEqual(legacy.pushed, ["/chat"]);
  const custom = await home(t, true, true);
  assert.equal(custom.vm.selected.value, "/plugins");
  assert.equal(custom.vm.showConnections.value, false);
  assert.deepEqual(custom.actions, []);
});

test("withdrawal, an incomplete catalog or new sessions cannot prompt role setup", async t => {
  const { vm, catalog, commands, actions, directory, pluginCatalogStore } = await home(t);
  commands.value = [];
  vm.toggleRoleGuide();
  assert.deepEqual(actions, []);
  commands.value = [{ handlerId: "web.create-role" }];
  catalog.loaded = false;
  vm.toggleRoleGuide();
  await nextTick();
  assert.deepEqual(actions, ["roles"]);
  assert.equal(vm.showSteps.value, false);
  pluginCatalogStore.partial.value = true;
  catalog.loaded = true;
  await nextTick();
  assert.equal(vm.roleGuide.value, false);
  pluginCatalogStore.partial.value = false;
  directory.noSessions.value = false;
  vm.toggleRoleGuide();
  await nextTick();
  assert.deepEqual(actions, ["roles"]);
  assert.equal(vm.showConnections.value, false);
});
