import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";
import ts from "typescript";
import { computed, reactive, ref, watch } from "vue";
import { sortRoleCardsByLastActive } from "../src/roleCatalogOrdering";
import { isRolePage, rolePathForSelection } from "../src/roleScopedNavigation";
import { webCommandForHandler, webCommandsInSlot } from "../src/pluginCommands";
import { routeKeyFromWebguiHash, routeScopedPageFromPath, routeScopedPathForCurrentPage } from "../src/routeScopedNavigation";
import { personaMessagesLocation } from "../../src/plugins/io.rabiroute.manager.persona/web/persona/personaMessageRoutes";

const source = readFileSync(new URL("../src/App.vue", import.meta.url), "utf8");
function between(start: string, end: string) {
  const from = source.indexOf(start), to = source.indexOf(end, from);
  assert.ok(from >= 0 && to > from, start);
  return source.slice(from, to);
}
const script = [
  between("const isAgentServices =", "const embeddedPlanView"),
  between("const activePluginRouteId =", "const showDiagnosticsHistoryTabs"),
  between("const roleServicesCommands =", "const sidebarCommands ="),
  between("function commandContext(", "const pageNeedsRouteConfig"),
  between("const pageNeedsRouteConfig =", "watch(() => (pageNeedsRouteConfig"),
  between("async function loadGatewayEditorInBackground(", "async function refreshManagementMetadata("),
  between("let roleNavigationVersion", "watch([() => route.path"),
  between("function agentServiceQuery()", "const releaseRoleGuard"),
  between('managerEvents.addEventListener("role_catalog_changed"', 'managerEvents.addEventListener("desktop_settings_changed"')
].join("\n");
const code = ts.transpileModule(script, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
const guard = source.match(/<router-view v-if="([^"]+)"/)?.[1];
assert.ok(guard);

type Binding = { id: string; configName?: string; agentRoleId?: string; agentRoleDeviceId?: string };
function view(path: string, gateways: Binding[] = [], page = "route.adapters") {
  const route = reactive({ path, fullPath: path, hash: "#part", meta: { pluginRouteId: page },
    params: { id: decodeURIComponent(path.split("/")[2] ?? ""), roleId: "" }, query: {} as Record<string, string> });
  const replaced: unknown[] = [], selected: unknown[] = [];
  const calls: string[] = [], gatewayReads: string[] = [];
  const roles = { selectedRoleId: "existing", sourceDeviceId: "previous", error: "", dirty: false, reloadSelectedCatalogOnReconnect: true,
    ensureCatalog: async () => { calls.push("ensure"); }, invalidateCatalog: () => calls.push("invalidate"),
    loadCatalog: async () => { calls.push("catalog"); }, load: async () => { calls.push("load"); },
    select: async (...args: unknown[]) => { selected.push(args); } };
  const store = reactive({ meta: { managerInstanceId: "one" }, gateways, selectedGateway: gateways[0], routeSelectionMissing: false,
    networkReads: 0, loadNetworkOptions() { this.networkReads++; },
    ensureRouteConfig: async () => { gatewayReads.push("config"); }, load: async () => { gatewayReads.push("reload"); },
    ensureDiagnostics: async (force: boolean, complete: boolean) => { gatewayReads.push("logs:" + force + ":" + complete); } });
  const selection = {
    saved: async () => ({ lastRoleSelection: { roleId: "saved", sourceDeviceId: "peer" } }),
    first: async (_source: string, _signal: AbortSignal) => ({ roleId: "first" })
  };
  const creation = { opened: 0, mayLeave: true };
  const roleServicesActive = computed(() => route.meta.pluginRouteId === "route.overview");
  const activeRoleServicesTab = computed(() => route.path.endsWith("/chat") ? "chat" : "roles");
  const command = { handlerId: "web.create-role", slot: "sidebar-footer-primary", execute: (context: { createRole(): Promise<void> }) => context.createRole() };
  const registration = ref<"independent" | "role" | "off">("independent");
  let onRoleChange!: (event: { data: string }) => void;
  const changed = () => onRoleChange({ data: JSON.stringify({ roleId: roles.selectedRoleId }) });
  const navigate = async (next: unknown) => { replaced.push(JSON.parse(JSON.stringify(next))); };
  const selectedRouteKey = computed(() => store.selectedGateway?.id ?? "");
  const shell = vm.runInNewContext("(function(){" + code
    + "\nreturn { roleServicesCommands, syncRolePage, pageNeedsRouteConfig, loadGatewayEditorInBackground, executeCommand, selectRole, roleNavigationTarget, showRoleSwitcher, issue: () => legacyRoleIssue.value, canRender: () => "
    + guard!.replace(/\bshowRoleSwitcher\b|\bmissingPageRoute\b|\blegacyRoleLink\b|\bblockRoleEditor\b/g, "$&.value") + " };})()", {
    computed, ref, AbortController, t: String, userFacingError: String, route, roles, store, selectedRouteKey, watch, isRolePage, rolePathForSelection,
    routeScopedPageFromPath, routeScopedPathForCurrentPage, routeKeyFromWebguiHash, personaMessagesLocation,
    configNameFor: (item: Binding) => item.configName || item.id,
    roleServicesActive, activeRoleServicesTab, webCommandForHandler, webCommandsInSlot,
    pluginCatalogStore: { commands: { value: [command] }, pages: ref({}), hasActivePlugin: () => registration.value !== "off" },
    isWebPageRouteActive: () => registration.value !== "off",
    webPageRenderer: () => { assert.notEqual(registration.value, "off"); return { navigation: { scope: registration.value === "role" ? "role" : undefined } }; },
    desktopSettingsClient: { read: async () => { calls.push("saved"); return selection.saved(); } },
    findFirstAvailableRole: async (source: string, signal: AbortSignal) => { calls.push("first"); return selection.first(source, signal); },
    managerEvents: { addEventListener: (_name: string, action: typeof onRoleChange) => { onRoleChange = action; } },
    canLeaveDirtyState: async () => creation.mayLeave, roleCreation: ref({ openCreate: () => { creation.opened++; } }),
    webPageDataRequirements: (id: string) => ["route.runtime", "route.persona", "route.adapters"].includes(id) ? ["gateway.diagnostics"] : [],
    ensurePageDiagnostics: async () => {}, router: { replace: navigate, push: navigate }
  });
  return { ...shell, route, roles, store, selection, replaced, selected, creation, command, registration, calls, gatewayReads, changed };
}

test("registered diagnostics use one snapshot while connection editors keep the compact first read", async () => {
  const v = view("/routes/a/runtime", [{ id: "a" }], "route.runtime");
  await v.loadGatewayEditorInBackground();
  await v.loadGatewayEditorInBackground(true);
  assert.deepEqual(v.gatewayReads, ["logs:false:true", "logs:true:true"]);
  const role = view("/roles/example/config", [], "route.persona");
  assert.equal(role.pageNeedsRouteConfig.value, true);
  await role.loadGatewayEditorInBackground();
  assert.deepEqual(role.gatewayReads, ["logs:false:true"]);
  assert.equal(v.store.networkReads, 0);
  const editor = view("/routes/a/adapters", [{ id: "a" }]);
  await editor.loadGatewayEditorInBackground();
  assert.deepEqual(editor.gatewayReads, ["config"]);
});

test("loading or refreshing an empty Route never triggers the create-role command", async () => {
  for (const path of ["/routes", "/routes/gone/adapters", "/routes/gone/overview", "/routes/gone/runtime"]) {
    const v = view(path);
    await v.loadGatewayEditorInBackground();
    await v.loadGatewayEditorInBackground(true);
    assert.equal(v.creation.opened, 0, path);
    assert.equal(v.store.networkReads, path === "/routes" || path.endsWith("/adapters") ? 2 : 0, path);
  }
});

test("explicit role creation remains available without routes and respects unsaved work", async () => {
  const v = view("/overview", [], "route.overview");
  v.store.meta.managerInstanceId = "";
  assert.equal(v.roleServicesCommands.value.length, 0);
  await v.executeCommand(v.command);
  assert.equal(v.creation.opened, 0);
  v.store.meta.managerInstanceId = "one";
  v.creation.mayLeave = false;
  await v.executeCommand(v.command);
  assert.equal(v.creation.opened, 0);
  v.creation.mayLeave = true;
  await v.executeCommand(v.command);
  assert.equal(v.creation.opened, 1);
});

test("retiring Persona revokes role creation on the independent overview, including a pending confirmation", async () => {
  const v = view("/overview", [], "route.overview");
  assert.equal(v.roleServicesCommands.value.length, 1);
  const pending = v.executeCommand(v.command);
  v.registration.value = "off";
  await pending;
  assert.equal(v.creation.opened, 0);
  assert.equal(v.roleServicesCommands.value.length, 0);
  await v.executeCommand(v.command);
  assert.equal(v.creation.opened, 0);
  v.roles.sourceDeviceId = "";
  v.changed();
  assert.deepEqual(v.calls, ["invalidate"]);
  v.registration.value = "independent";
  const changed = v.executeCommand(v.command);
  v.roles.sourceDeviceId = "other";
  await changed;
  assert.equal(v.creation.opened, 0);
  const restarted = v.executeCommand(v.command);
  v.store.meta.managerInstanceId = "two";
  await restarted;
  assert.equal(v.creation.opened, 0);
  await v.executeCommand(v.command);
  assert.equal(v.creation.opened, 1);
  v.route.path = "/overview/chat";
  assert.equal(v.roleServicesCommands.value.length, 0);
  await v.executeCommand(v.command);
  assert.equal(v.creation.opened, 1);
});

test("knowledge and plan links never bootstrap an unrelated route summary in the shell", () => {
  assert.doesNotMatch(source, /store\.(?:ensure|load)RouteSummaries\s*\(/);
  const startup = between("const pageNeedsRouteConfig =", "async function reloadConflictingRoute(");
  assert.match(startup, /legacyRoleLink\.value/);
  assert.doesNotMatch(startup, /includes\(["']\/(?:knowledge|plan)/);
});

test("speech and unscoped role bookmarks do not load a connection even when an old one was selected", async () => {
  for (const path of ["/speech", "/routes/gone/speech", "/knowledge", "/knowledge/", "/persona", "/persona/"]) {
    const v = view(path, [{ id: "unrelated" }]);
    assert.equal(v.pageNeedsRouteConfig.value, false, path);
    await v.syncRolePage();
    assert.deepEqual(v.gatewayReads, [], path);
    if (path.endsWith("speech")) assert.deepEqual(v.replaced, []);
    else assert.equal(v.replaced[0].path, path.startsWith("/knowledge") ? "/roles/knowledge" : "/roles");
  }
  for (const path of ["/roles/a/plan/p", "/roles/a/knowledge", "/overview/chat", "/agent-sessions", "/message-accounts"]) {
    assert.equal(view(path).pageNeedsRouteConfig.value, false, path);
  }
  for (const path of ["/persona/old", "/routes/old/knowledge", "/routes/old/plan/p", "/routes/old/adapters", "/overview", "/runtime"]) {
    assert.equal(view(path).pageNeedsRouteConfig.value, true, path);
  }
});

test("role pages stay independent while route diagnostics can acquire a selected route", async () => {
  for (const path of ["/overview", "/overview/chat", "/persona", "/knowledge", "/roles/Example/config"]) {
    const v = view(path, [{ id: "unrelated" }]);
    await v.loadGatewayEditorInBackground();
    assert.deepEqual(v.replaced, [], path);
  }
  const v = view("/runtime", [{ id: "diagnostics" }]);
  await v.loadGatewayEditorInBackground();
  assert.equal(v.replaced[0].path, "/routes/diagnostics/runtime");
});

test("retired overview and chat prefixes cannot hide the role service or the recovery page", () => {
  for (const [path, page, render] of [
    ["/routes/gone/overview", "route.overview", true],
    ["/routes/gone/overview/chat", "route.overview", true],
    ["/routes/gone/speech", "route.speech", true],
    ["/plugin-recovery", "", true],
    ["/routes/gone/adapters", "route.adapters", false],
    ["/routes/gone/knowledge", "route.knowledge", false]
  ] as const) {
    const v = view(path, [], page);
    v.store.routeSelectionMissing = true;
    assert.equal(v.canRender(), render, path);
  }
});

test("old bookmarks take their role and source from the exact binding, never from a stale query", async () => {
  for (const device of ["", "peer-2"]) {
    for (const [path, suffix] of [
      ["/routes/a%20b/adapters", "config"], ["/routes/a%20b", "config"], ["/persona/a%20b", "config"],
      ["/routes/a%20b/persona", "config"], ["/routes/a%20b/persona/document", "document"],
      ["/routes/a%20b/knowledge", "knowledge"], ["/routes/a%20b/plan/plan%20one", "plan/plan%20one"]
    ]) {
      const v = view(path, [{ id: "other", agentRoleId: "wrong" },
        { id: "target", configName: "a b", agentRoleId: "one / two", agentRoleDeviceId: device }]);
      v.route.query = { source: "stale", view: "detail" };
      await v.syncRolePage();
      assert.deepEqual(v.replaced, [{
        path: "/roles/one%20%2F%20two/" + suffix, hash: "#part",
        query: { view: "detail", ...(device ? { source: device } : {}),
          ...(/^\/routes\/a%20b(?:\/adapters)?$/.test(path) ? { tab: "messages", route: "target" } : {}) }
      }], path);
    }
  }
});

test("standalone adapters keep their saved binding while Persona is absent or retires during lookup", async () => {
  for (const path of ["/routes", "/routes/legacy", "/routes/legacy/adapters"]) {
    const v = view(path, [{ id: "legacy", agentRoleId: "saved", agentRoleDeviceId: "original" }]);
    v.registration.value = "off";
    await v.syncRolePage();
    v.registration.value = "independent";
    const pending = v.syncRolePage();
    v.registration.value = "off";
    await pending;
    assert.equal(v.canRender(), true);
    assert.deepEqual(v.replaced, []);
    assert.deepEqual(v.selected, []);
    assert.deepEqual(v.calls, []);
    assert.deepEqual(v.gatewayReads, ["config", "config"]);
    assert.equal(v.store.gateways[0].agentRoleId, "saved");
  }
});

test("missing and unbound bookmarks cannot select the first role, nor can an obsolete load redirect", async () => {
  for (const path of ["/routes/unbound/persona", "/routes/gone/knowledge", "/routes/unbound/adapters"]) {
    const v = view(path, [{ id: "other", agentRoleId: "wrong" }, { id: "unbound" }]);
    await v.syncRolePage();
    assert.deepEqual(v.selected, []);
    assert.deepEqual(v.replaced, []);
  }
  const v = view("/routes/old/persona", [{ id: "old", agentRoleId: "old-role" }]);
  const previous = v.syncRolePage();
  v.route.path = "/message-services";
  await v.syncRolePage();
  await previous;
  assert.deepEqual(v.replaced, []);
  assert.deepEqual(v.selected, []);
});

test("legacy role URLs cannot mount the previous editor during lookup or after an unbound result", async () => {
  for (const path of ["/routes/unbound/persona", "/routes/unbound/persona/document", "/persona/unbound",
    "/routes/unbound/knowledge", "/routes/unbound/plan/abc", "/routes/unbound/persona/"]) {
    const v = view(path, [{ id: "other", agentRoleId: "existing" }, { id: "unbound", configName: "open this" }], "route.persona");
    const resolving = v.syncRolePage();
    assert.equal(v.canRender(), false, path);
    await resolving;
    assert.equal(v.canRender(), false, path);
    assert.equal(v.roles.error, "");
    assert.equal(v.issue().settings, "/routes/open%20this/adapters");
    assert.deepEqual(v.selected, []);
    v.route.path = "/roles/existing/config";
    assert.equal(v.canRender(), true);
  }
});

test("a stale lookup cannot overwrite another role, and a refreshed binding retries the original bookmark", async () => {
  const v = view("/routes/old/knowledge", [{ id: "old" }], "route.knowledge");
  await v.syncRolePage();
  assert.equal(v.canRender(), false);
  v.store.gateways[0].agentRoleId = "fresh";
  await v.loadGatewayEditorInBackground(true);
  assert.equal(v.replaced[0].path, "/roles/fresh/knowledge");
  const obsolete = view("/routes/other/knowledge", [], "route.knowledge");
  obsolete.store.ensureRouteConfig = async () => { throw new Error("late error"); };
  const earlier = obsolete.syncRolePage();
  obsolete.route.path = "/message-services";
  await obsolete.syncRolePage();
  await earlier;
  assert.equal(obsolete.issue(), undefined);
  assert.equal(obsolete.roles.error, "");
});

test("an unscoped Agent session never selects a cached role, rewrites its URL or reacts to role reads", async () => {
  for (const path of ["/roles/agent-sessions", "/roles/agent-sessions/", "/roles/old%20role/agent-sessions", "/roles/archived/agent-sessions/", "/agent-sessions", "/agent-sessions/"]) {
    for (const source of ["", "workstation"]) {
      const bookmark = path.startsWith("/roles/");
      const v = view(path, [], bookmark ? "role.agent-sessions" : "global.agent-sessions");
      v.route.params.roleId = path.includes("old%20role") ? "old role" : path.includes("archived") ? "archived" : "";
      assert.equal(isRolePage(path), false);
      if (!bookmark) v.registration.value = "off";
      const query = { tab: "sessions", agent: "sample", thread: "one/two", sessionSource: "peer/thread", ...(source ? { source } : {}) };
      v.route.query = { ...query };
      v.store.routeSelectionMissing = true;
      await v.syncRolePage();
      assert.equal(v.canRender(), true);
      assert.equal(v.showRoleSwitcher.value, false);
      assert.equal(v.roles.reloadSelectedCatalogOnReconnect, false);
      assert.deepEqual(v.calls, []);
      assert.deepEqual(v.selected, []);
      assert.deepEqual(v.replaced, []);
      assert.deepEqual(v.route.query, query);
      assert.equal(v.roles.sourceDeviceId, "previous");
      assert.equal(v.roleNavigationTarget(path), path);
      v.roles.sourceDeviceId = "";
      v.changed();
      assert.deepEqual(v.calls, ["invalidate"]);
      v.route.path = "/roles/existing/config";
      assert.equal(v.roles.reloadSelectedCatalogOnReconnect, true);
    }
  }
});

test("a bookmarked Agent workspace stays on its original computer without consuming the role catalog", async () => {
  const path = "/roles/old%20role/agent-sessions";
  const v = view(path, [], "role.agent-sessions");
  v.store.routeSelectionMissing = true;
  v.route.params.roleId = "old role";
  const query = { tab: "shared", sharedThread: "share", source: "original", sessionSource: "host", thread: "thread" };
  v.route.query = { ...query };
  await v.syncRolePage();
  v.selectRole("unexpected", "another-device");
  assert.equal(v.canRender(), true);
  assert.deepEqual(v.selected, []);
  assert.deepEqual(v.calls, []);
  assert.deepEqual(v.gatewayReads, []);
  assert.deepEqual(v.replaced, []);
  assert.deepEqual(v.route.query, query);
  assert.equal(v.route.path, path);
  assert.equal(v.route.hash, "#part");
  assert.equal(v.roles.reloadSelectedCatalogOnReconnect, false);
});

test("a pinned role-scoped Persona keeps its chosen computer and session source when switching roles", async () => {
  const v = view("/roles/current/agent-sessions", [], "role.agent-sessions");
  v.registration.value = "role";
  v.route.params.roleId = "current";
  const query = { tab: "sessions", agent: "sample", sessionSource: "thread-computer", thread: "thread-1" };
  v.route.query = { source: "role-computer", ...query };
  await v.syncRolePage();
  assert.deepEqual(v.selected, [["current", "role-computer"]]);
  assert.deepEqual(v.calls, ["ensure"]);
  assert.equal(v.roles.reloadSelectedCatalogOnReconnect, true);
  v.selectRole("other", "another-device");
  assert.deepEqual(v.replaced, [{ path: "/roles/other/agent-sessions", query: { source: "another-device", ...query } }]);
});

test("a role-dependent Persona release still opens its role and pending lookups cannot leave a newer session", async () => {
  const session = "/roles/agent-sessions";
  const v = view(session, [], "role.agent-sessions");
  const query = { sessionSource: "peer", thread: "original" };
  v.route.query = { ...query };
  v.registration.value = "role";
  assert.equal(v.roles.reloadSelectedCatalogOnReconnect, true);
  await v.syncRolePage();
  assert.deepEqual(v.calls, ["saved"]);
  assert.deepEqual(v.replaced, [{ path: "/roles/saved/agent-sessions", hash: "#part", query: { ...query, source: "peer" } }]);
  v.route.path = session + "/";
  v.route.query = { tab: "shared", sharedThread: "entry", space: "one" };
  await v.syncRolePage();
  assert.deepEqual(v.replaced.pop(), { path: "/roles/saved/agent-sessions", hash: "#part", query: { tab: "shared", sharedThread: "entry", space: "one", source: "peer" } });
  v.route.query = { ...query, source: "remote" };
  await v.syncRolePage();
  assert.deepEqual(v.calls, ["saved", "saved", "first"]);
  assert.deepEqual(v.replaced[1], { path: "/roles/first/agent-sessions", hash: "#part", query: { ...query, source: "remote" } });

  const stale = view("/routes/old/persona", [{ id: "old", agentRoleId: "existing" }]);
  const lookup = stale.syncRolePage();
  stale.route.path = session;
  stale.registration.value = "off";
  await stale.syncRolePage();
  await lookup;
  assert.deepEqual(stale.calls, []);
  assert.deepEqual(stale.gatewayReads, ["config"]);
  assert.deepEqual(stale.replaced, []);
  assert.deepEqual(stale.selected, []);
});

test("background pages do not reload a previous role source after a Manager change", async () => {
  for (const [path, id] of [["/home", ""], ["/message-services", "role.message-history"],
    ["/voice-assistant", "global.voice-assistant"], ["/settings", "global.settings"]]) {
    const v = view(path, [], id);
    assert.equal(v.roles.reloadSelectedCatalogOnReconnect, false, path);
    v.roles.sourceDeviceId = "";
    v.changed();
    assert.deepEqual(v.calls, ["invalidate"]);
    assert.equal(v.roles.selectedRoleId, "existing");
    v.route.path = "/roles/existing/config";
    v.route.params.roleId = "existing";
    v.route.meta.pluginRouteId = "route.persona";
    assert.equal(v.roles.reloadSelectedCatalogOnReconnect, true);
    await v.syncRolePage();
    assert.deepEqual(v.calls, ["invalidate", "ensure"]);
    v.roles.dirty = true;
    v.changed();
    assert.deepEqual(v.calls, ["invalidate", "ensure", "catalog"]);
  }
});

test("the overview and chat listen to the local directory even after editing a remote role", () => {
  for (const path of ["/overview", "/overview/chat", "/routes/old/overview/chat"]) {
    for (const source of ["", "previous"]) {
      const v = view(path, [], "route.overview");
      const reads: string[] = [];
      v.roles.loadCatalog = async (target = source) => { reads.push(target); };
      v.roles.sourceDeviceId = source;
      assert.equal(v.roles.reloadSelectedCatalogOnReconnect, false);
      v.changed();
      assert.deepEqual(reads, [""], path);
      assert.equal(v.roles.sourceDeviceId, source);
      v.registration.value = "off";
      v.changed();
      assert.deepEqual(reads, [""], path);
      assert.deepEqual(v.calls, ["invalidate"]);
    }
  }
});

test("chat avoids saved route and flow work until the role cards are visible", () => {
  const page = readFileSync(new URL("../../src/plugins/io.rabiroute.manager.core/web/pages/OverviewPage.vue", import.meta.url), "utf8");
  const fragment = page.slice(page.indexOf("const groups = computed("), page.indexOf("const catalogsLoading ="))
    + page.slice(page.indexOf("function flowsFor("), page.indexOf("function agentTooltip("));
  const compiled = ts.transpileModule(fragment, { compilerOptions: { target: ts.ScriptTarget.ES2022 } });
  const chatOpen = ref(true), routes = ref([{ id: "inbox", agentRoleId: "A" }, { id: "other", agentRoleId: "" }]);
  let scans = 0, flows = 0, overviewReads = 0;
  const computers = ref([
    { source: "", title: "Here", trusted: true, unavailable: "" },
    { source: "peer", title: "Peer", trusted: true, unavailable: "" }
  ]);
  const roleList = vm.runInNewContext(compiled.outputText + "\n({ cards, chatRoles })", {
    computed, chatOpen, computers, sortRoleCardsByLastActive, t: String,
    roles: { catalogFor: (source: string) => ({ loaded: true, items: [{ roleId: "A", title: source || "local" }] }) },
    store: {
      meta: {}, get gateways() { scans++; return routes.value; },
      get routeCatalogRevisionHash() { assert.equal(chatOpen.value, false); return "ok"; }
    },
    peerOverviews: { get value() {
      overviewReads++;
      return new Map([["peer", { routes: new Map([["A", [{ routeId: "remote" }]]]), stale: false }]]);
    } },
    personaSourceKey: (_meta: unknown, source: string) => source,
    routeFlow: (row: { id: string }) => { flows++; return { routeId: row.id }; }
  });
  const visible = () => Array.from(roleList.chatRoles.value, (row: { title: string }) => row.title);
  assert.deepEqual(visible(), ["local", "peer"]);
  assert.deepEqual([scans, flows, overviewReads], [0, 0, 0]);
  chatOpen.value = false;
  const links = () => Array.from(roleList.cards.value, (row: { flowEntries: { key: string }[] }) => row.flowEntries[0]?.key);
  assert.deepEqual(links(), ["local:inbox", "peer:remote", "local:other"]);
  assert.deepEqual([scans, flows], [1, 2]);
  const observed = overviewReads;
  chatOpen.value = true;
  assert.deepEqual(visible(), ["local", "peer"]);
  routes.value = [{ id: "revised", agentRoleId: "A" }];
  computers.value = computers.value.filter(computer => computer.source);
  assert.deepEqual(visible(), ["peer"]);
  assert.deepEqual([scans, flows, overviewReads], [1, 2, observed]);
  chatOpen.value = false;
  assert.deepEqual(links(), ["peer:remote", "local:revised"]);
});

test("resolving the same role ID on another computer never relabels the current draft", async () => {
  const v = view("/roles", [], "route.persona");
  v.route.query = { source: "next" };
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  v.selection.first = async (source: string) => { assert.equal(source, "next"); await gate; return { roleId: "existing" }; };
  const pending = v.syncRolePage();
  assert.equal(v.canRender(), false);
  assert.equal(v.roles.sourceDeviceId, "previous");
  release();
  await pending;
  assert.equal(v.roles.sourceDeviceId, "previous");
  assert.deepEqual(v.replaced, [{ path: "/roles/existing/config", query: { source: "next" }, hash: "#part" }]);
  v.route.path = "/roles/existing/config";
  v.route.params.roleId = "existing";
  await v.syncRolePage();
  assert.deepEqual(v.selected, [["existing", "next"]]);
});

test("an obsolete first role lookup cannot navigate or capture a later error", async () => {
  const v = view("/roles/knowledge", [], "route.knowledge");
  v.route.query = { source: "peer" };
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  let signal!: AbortSignal;
  v.selection.first = async (_source: string, request: AbortSignal) => { signal = request; await gate; throw Error("late"); };
  const pending = v.syncRolePage();
  assert.equal(v.canRender(), false);
  v.route.path = "/message-services";
  await v.syncRolePage();
  assert.equal(signal.aborted, true);
  release(); await pending;
  assert.equal(v.canRender(), true);
  assert.deepEqual(v.selected, []);
  assert.deepEqual(v.replaced, []);
  assert.equal(v.roles.sourceDeviceId, "previous");
});

test("invalid role addresses and missing settings never open the previous editor or choose a different computer", async () => {
  const v = view("/roles", [], "route.persona");
  for (const source of [null, ["a", "b"], ["a"], " remote ", " "]) {
    Object.assign(v.route.query, { source });
    await v.syncRolePage();
    assert.equal(v.canRender(), false);
  }
  assert.deepEqual(v.calls, []);
  v.route.query = {};
  v.selection.saved = async () => { throw Error("offline"); };
  await v.syncRolePage();
  assert.equal(v.canRender(), false);
  assert.deepEqual(v.calls, ["saved"]);
  assert.deepEqual(v.replaced, []);
  v.route.query = { source: "" };
  await v.syncRolePage();
  assert.deepEqual(v.calls, ["saved", "first"]);
  assert.deepEqual(v.replaced, [{ path: "/roles/first/config", query: {}, hash: "#part" }]);
});

test("legacy roots preserve a requested computer and subview when moving to role pages", async () => {
  for (const [prior, next] of [["/persona", "/roles"], ["/knowledge", "/roles/knowledge"]]) {
    const v = view(prior, [], "route.persona");
    v.route.query = { source: "peer", tab: "saved" };
    await v.syncRolePage();
    assert.deepEqual(v.replaced, [{ path: next, query: { source: "peer", tab: "saved" }, hash: "#part" }]);
    assert.deepEqual(v.calls, []);
  }
});
