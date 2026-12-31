import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";
import ts from "typescript";
import { ref, shallowRef, watch } from "vue";
import { pageRefreshEvent, requestPageRefresh, trackPageRefresh, type PageRefreshResult } from "../src/pageRefreshEvent";

function mountRefresh() {
  const source = readFileSync(new URL("../src/App.vue", import.meta.url), "utf8");
  const fragment = source.slice(source.indexOf("async function refreshManagementMetadata("), source.indexOf("let roleNavigationVersion"))
    + source.slice(source.indexOf("const refreshing ="), source.indexOf("function beforeUnload("));
  const code = ts.transpileModule(fragment, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
  const window = new EventTarget();
  const router = { currentRoute: shallowRef({ path: "/device-link", meta: {} }) };
  const store = { loadMeta: async () => "test-generation" };
  const messages: string[] = [];
  const refreshes: string[] = [];
  const view = vm.runInNewContext(`(function(){${code}\nreturn { refresh, refreshing };})()`, {
    ref, watch, router, store, window, requestPageRefresh,
    showRoleSwitcher: ref(false), pageNeedsRouteConfig: ref(false),
    roles: { requestCatalogRefresh: () => refreshes.push("roles") },
    isWebPageRouteActive: () => true, webPageDataRequirements: () => [],
    refreshWebPluginCatalog: async () => {}, ensurePageDiagnostics: async () => {},
    pluginCatalogStore: { pages: ref({}), status: ref("ready"), lastRefreshError: ref("") },
    showToast: (message: string) => messages.push(message), t: String, userFacingError: String
  });
  return { ...view, router, window, store, messages, refreshes };
}

test("toolbar refresh reaches both role chat bookmarks without reloading unrelated catalogs", async () => {
  const view = mountRefresh();
  for (const path of ["/overview", "/overview/chat", "/routes/old/overview/chat"]) {
    view.router.currentRoute.value = { path, meta: { pluginRouteId: "route.overview" } };
    await view.refresh();
    assert.deepEqual(view.refreshes.splice(0), ["roles"], path);
  }
  view.router.currentRoute.value = { path: "/agent-sessions", meta: { pluginRouteId: "role.agent-sessions" } };
  await view.refresh();
  assert.deepEqual(view.refreshes, []);
  assert.deepEqual(view.messages, []);
});

test("toolbar only acknowledges completed page reads and keeps failures visible", async () => {
  const view = mountRefresh();
  await view.refresh();
  assert.deepEqual(view.messages, []);
  const pending: Array<(result: PageRefreshResult) => void> = [];
  view.window.addEventListener(pageRefreshEvent, (event: Event) => {
    trackPageRefresh(event, new Promise(resolve => { pending.push(resolve); }));
  });
  const first = view.refresh();
  await view.refresh();
  assert.equal(pending.length, 1);
  assert.equal(view.refreshing.value, true);
  pending.shift()!({ updated: false, message: "node failure" });
  await first;
  assert.deepEqual(view.messages, ["node failure"]);
  view.store.loadMeta = async () => "";
  const partial = view.refresh();
  pending.shift()!({ updated: true, message: "nodes updated" });
  await partial;
  assert.deepEqual(view.messages, ["node failure", "部分状态未能刷新，请重试。"]);
  assert.equal(view.refreshing.value, false);
});

test("late toolbar feedback and loading state belong to the original navigation", async () => {
  const view = mountRefresh();
  const pending: Array<(result: PageRefreshResult) => void> = [];
  view.window.addEventListener(pageRefreshEvent, (event: Event) => {
    trackPageRefresh(event, new Promise(resolve => { pending.push(resolve); }));
  });
  const earlier = view.refresh();
  view.router.currentRoute.value = { path: "/next", meta: {} };
  assert.equal(view.refreshing.value, false);
  const later = view.refresh();
  pending.shift()!({ updated: true, message: "previous" });
  await earlier;
  assert.deepEqual(view.messages, []);
  assert.equal(view.refreshing.value, true);
  pending.shift()!({ updated: true, message: "current" });
  await later;
  assert.deepEqual(view.messages, ["current"]);
  assert.equal(view.refreshing.value, false);
});
