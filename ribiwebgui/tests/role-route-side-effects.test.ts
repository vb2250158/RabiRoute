import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";
import ts from "typescript";
import { computed, reactive, ref } from "vue";
import { isRolePage, rolePathForSelection } from "../src/roleScopedNavigation";
import { routeKeyFromWebguiHash, routeScopedPathForCurrentPage } from "../src/routeScopedNavigation";
import { personaMessagesLocation } from "../../src/plugins/io.rabiroute.manager.persona/web/persona/personaMessageRoutes";

const source = readFileSync(new URL("../src/App.vue", import.meta.url), "utf8");
function between(start: string, end: string) {
  const from = source.indexOf(start), to = source.indexOf(end, from);
  assert.ok(from >= 0 && to > from, start);
  return source.slice(from, to);
}
const script = [
  between("const activePluginRouteId =", "const showDiagnosticsHistoryTabs"),
  between("function commandContext(", "const pageNeedsRouteConfig"),
  between("async function loadGatewayEditorInBackground(", "let metadataRead:"),
  between("let roleNavigationVersion", "watch([() => route.path")
].join("\n");
const code = ts.transpileModule(script, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
const guard = source.match(/<router-view v-if="([^"]+)"/)?.[1];
assert.ok(guard);

type Binding = { id: string; configName?: string; agentRoleId?: string; agentRoleDeviceId?: string };
function view(path: string, gateways: Binding[] = [], page = "route.adapters") {
  const route = reactive({ path, fullPath: path, hash: "#part", meta: { pluginRouteId: page },
    params: { id: decodeURIComponent(path.split("/")[2] ?? ""), roleId: "" }, query: {} as Record<string, string> });
  const replaced: unknown[] = [], selected: unknown[] = [];
  const roles = { selectedRoleId: "existing", error: "", ensureCatalog: async () => {},
    select: async (...args: unknown[]) => { selected.push(args); } };
  const store = reactive({ gateways, selectedGateway: gateways[0], routeSelectionMissing: false,
    ensureRouteConfig: async () => {}, load: async () => {} });
  const creation = { opened: 0, mayLeave: true };
  const command = { execute: (context: { createRole(): Promise<void> }) => context.createRole() };
  const showRoleSwitcher = computed(() => isRolePage(route.path));
  const selectedRouteKey = computed(() => store.selectedGateway?.id ?? "");
  const shell = vm.runInNewContext("(function(){" + code
    + "\nreturn { syncRolePage, loadGatewayEditorInBackground, executeCommand, issue: () => legacyRoleIssue.value, canRender: () => "
    + guard!.replace(/\bshowRoleSwitcher\b|\bmissingPageRoute\b|\blegacyRoleLink\b/g, "$&.value") + " };})()", {
    computed, ref, t: String, userFacingError: String, route, roles, store, selectedRouteKey, showRoleSwitcher, isRolePage, rolePathForSelection,
    routeScopedPathForCurrentPage, routeKeyFromWebguiHash, personaMessagesLocation,
    configNameFor: (item: Binding) => item.configName || item.id,
    pluginCatalogStore: { commands: ref([command]) }, webCommandForHandler: () => command,
    canLeaveDirtyState: async () => creation.mayLeave, roleCreation: ref({ openCreate: () => { creation.opened++; } }),
    ensurePageDiagnostics: async () => {}, router: { replace: async (next: unknown) => { replaced.push(JSON.parse(JSON.stringify(next))); } }
  });
  return { ...shell, route, roles, store, replaced, selected, creation, command };
}

test("loading or refreshing an empty Route never triggers the create-role command", async () => {
  for (const path of ["/routes", "/routes/gone/adapters", "/routes/gone/overview", "/routes/gone/runtime"]) {
    const v = view(path);
    await v.loadGatewayEditorInBackground();
    await v.loadGatewayEditorInBackground(true);
    assert.equal(v.creation.opened, 0, path);
  }
});

test("explicit role creation remains available without routes and respects unsaved work", async () => {
  const v = view("/overview", [], "route.overview");
  v.creation.mayLeave = false;
  await v.executeCommand(v.command);
  assert.equal(v.creation.opened, 0);
  v.creation.mayLeave = true;
  await v.executeCommand(v.command);
  assert.equal(v.creation.opened, 1);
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

test("Agent services preserves unscoped and bookmarked sessions without reading or selecting a role", async () => {
  for (const path of ["/roles/agent-sessions", "/roles/agent-sessions/", "/roles/old%20role/agent-sessions"]) {
    const v = view(path, [], "role.agent-sessions");
    v.store.routeSelectionMissing = true;
    v.route.params.roleId = path.includes("old%20role") ? "old role" : "";
    const query = { tab: "shared", sharedThread: "share", source: "original", sessionSource: "host", thread: "thread" };
    v.route.query = { ...query };
    assert.equal(isRolePage(path), false, path);
    await v.syncRolePage();
    assert.equal(v.canRender(), true, path);
    assert.deepEqual(v.selected, []);
    assert.deepEqual(v.replaced, []);
    assert.deepEqual(v.route.query, query);
  }
});
