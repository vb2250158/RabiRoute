import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryHistory, createRouter } from "vue-router";
import { activate } from "../../src/plugins/io.rabiroute.manager.agent-thread-control/web/entry";
import { activatePersona } from "../../src/plugins/io.rabiroute.manager.persona/web/contributions";
import { activateWebPluginForTest } from "./web-plugin-test-host";
import { agentSessionRoute, alternateAgentSessionLocation, legacySessionRoute, sessionMenuKey } from "../src/agentSessionNavigation";
import { buildWebNavigation } from "../src/pluginNavigation";
import { registeredWebPages, resolveWebPageCatalog } from "../src/pluginPages";
import { arrangeMenu, readMenu } from "../src/workspace/navigation";

const thread = { instanceId: "manager:agent-thread-control", pluginId: "io.rabiroute.manager.agent-thread-control" };
const persona = { instanceId: "manager:persona", pluginId: "io.rabiroute.manager.persona" };
function pair(owner: typeof thread, routeId: string, rendererId: string) {
  const common = { ...owner, hosts: ["web"], routeId };
  return [
    { ...common, kind: "page", surface: "web.pages", rendererId },
    { ...common, kind: "navigation", surface: "web.navigation", id: "sessions", slot: "route-primary",
      label: { fallback: "Agent服务" }, icon: "mdi-forum-outline" }
  ];
}
const legacy = pair(persona, legacySessionRoute, "builtin.web-page.agent-sessions.v1");
const independent = pair(thread, agentSessionRoute, "builtin.web-page.agent-directory.v1");

function registerThread(translations: Set<symbol>) {
  return activateWebPluginForTest(thread, api => [activate({
    instanceIds: [thread.instanceId],
    forInstance: id => {
      assert.equal(id, thread.instanceId);
      return api;
    },
    registerTranslations: table => {
      assert.ok(table.en && table.ja);
      const key = Symbol();
      translations.add(key);
      return () => { translations.delete(key); };
    }
  })]);
}

test("a verified independent Agent entry keeps menu preferences and restores the original when retired", t => {
  const translations = new Set<symbol>();
  const both = [...legacy, ...independent];
  const links = (catalog: readonly unknown[] = both) => buildWebNavigation(catalog, "route", "previous").interconnection;
  const active = () => links().map(item => [item.routeId, item.to]);
  const stopPersona = activateWebPluginForTest(persona, activatePersona);
  t.after(stopPersona);
  assert.deepEqual(active(), [[legacySessionRoute, "/roles/agent-sessions"]]);
  const stop = registerThread(translations);
  t.after(stop);
  assert.deepEqual(active(), [[agentSessionRoute, "/agent-sessions"]]);
  assert.equal(translations.size, 1);
  assert.throws(() => registerThread(translations), /already registered/);
  assert.equal(translations.size, 1);
  const projected = links().map(item => ({ ...item, routeId: sessionMenuKey(item.routeId) }));
  const saved = readMenu(JSON.stringify({ hidden: [legacySessionRoute] }));
  assert.equal(arrangeMenu(projected, saved).flatMap(group => group.items).length, 0);
  assert.equal(arrangeMenu(projected, readMenu(null)).find(group => group.key === "daily")?.items.length, 1);
  for (const missing of [independent[0], independent[1]]) {
    assert.deepEqual(links(both.filter(item => item !== missing)).map(item => item.routeId), [legacySessionRoute]);
  }
  assert.deepEqual(links(independent).map(item => item.routeId), [agentSessionRoute]);
  assert.deepEqual(links([]), []);
  stop();
  assert.equal(translations.size, 0);
  assert.deepEqual(active(), [[legacySessionRoute, "/roles/agent-sessions"]]);
  stopPersona();
  assert.deepEqual(active(), []);
});

test("bookmarks retain their original owner, query and hash and never lose a role binding", t => {
  t.after(activateWebPluginForTest(persona, activatePersona));
  t.after(registerThread(new Set()));
  const router = createRouter({ history: createMemoryHistory(), routes: registeredWebPages().flatMap(page =>
    page.paths.map(({ path }) => ({ path, component: {}, meta: { pluginRouteId: page.routeId } }))) });
  const query = { sessionSource: "peer", source: "device", thread: "same", tab: "shared", space: "work", sharedThread: "entry" };
  const hash = "#part";
  const old = router.resolve({ path: "/roles/agent-sessions", query, hash });
  const modern = router.resolve({ path: "/agent-sessions", query, hash });
  const view = (items: readonly unknown[] | null) => resolveWebPageCatalog(items, items ? "ready" : "unavailable");
  const both = view([...legacy, ...independent]);
  assert.equal(alternateAgentSessionLocation(old, both), undefined);
  assert.equal(alternateAgentSessionLocation(modern, both), undefined);
  assert.equal(alternateAgentSessionLocation(old, view(null)), undefined);
  assert.equal(alternateAgentSessionLocation(modern, view(null)), undefined);
  assert.deepEqual(alternateAgentSessionLocation(old, view(independent)), { path: modern.path, query, hash });
  assert.deepEqual(alternateAgentSessionLocation(modern, view(legacy)), { path: old.path, query, hash });
  const explicit = router.resolve({ path: "/roles/a%2Fb/agent-sessions", query, hash });
  assert.equal(explicit.params.roleId, "a/b");
  assert.equal(alternateAgentSessionLocation(explicit, view(independent)), undefined);
});
