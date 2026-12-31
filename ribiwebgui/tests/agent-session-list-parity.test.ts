import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { readAgentSessionPins, writeAgentSessionPins } from "../src/agentSessions/state/agentSessionCache";
import { WEBGUI_TOKEN_SESSION_KEY } from "../src/webguiAccessToken";
import { sortAgentSessions } from "../src/agentSessions/state/agentSessionList";
import { sessionState } from "../src/historySessionState";

test("only current running sessions precede pins and recency across devices", () => {
  const row = (key: string, day: number, state: string, live = true, online = true) => ({
    key, title: key, preview: "", time: "2026-12-" + day, state: sessionState({state}, live, online)
  });
  const rows = [row("pin", 11, "idle"), row("waiting", 21, "waiting"), row("old", 12, "running"),
    row("offline", 23, "running", true, false), row("cached", 22, "running", false),
    row("new", 14, "running"), row("activePin", 10, "running")];
  const order = () => sortAgentSessions(rows, new Set(["pin", "activePin"])).map(item => item.key);
  assert.deepEqual(order(), ["activePin", "new", "old", "pin", "offline", "cached", "waiting"]);
  rows[0].state = "done";
  rows[6].state = "running";
  assert.deepEqual(order(), ["waiting", "new", "old", "pin", "activePin", "offline", "cached"]);
});

function storage() {
  const values = new Map<string, string>();
  return {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value),
    removeItem: (key: string) => values.delete(key),
    values
  };
}

test("pins respect the active Manager, persona source, role and temporary access scope", () => {
  const original = Object.getOwnPropertyDescriptor(globalThis, "window");
  const browser = { localStorage: storage(), sessionStorage: storage(), __RABI_MANAGER_API_BASE__: "a" };
  Object.defineProperty(globalThis, "window", { configurable: true, value: browser });
  try {
    const id = JSON.stringify(["source-1", "host\u0000local:codex", "abc-123"]);
    const other = JSON.stringify(["source-2", "host\u0000local:codex", "abc-123"]);
    const pins = new Set([id]);
    writeAgentSessionPins("source", "role", pins);
    assert.deepEqual(readAgentSessionPins("source", "role"), pins);
    assert.equal(readAgentSessionPins("source", "role").has(other), false);
    assert.equal(readAgentSessionPins("source", "another").size, 0);
    assert.equal(readAgentSessionPins("other", "role").size, 0);
    browser.__RABI_MANAGER_API_BASE__ = "b";
    assert.equal(readAgentSessionPins("source", "role").size, 0);
    browser.__RABI_MANAGER_API_BASE__ = "a";
    browser.sessionStorage.setItem(WEBGUI_TOKEN_SESSION_KEY, "fixture");
    assert.equal(readAgentSessionPins("source", "role").size, 0);
    writeAgentSessionPins("source", "role", new Set([other]));
    assert.deepEqual(readAgentSessionPins("source", "role"), new Set([other]));
    browser.sessionStorage.removeItem(WEBGUI_TOKEN_SESSION_KEY);
    assert.deepEqual(readAgentSessionPins("source", "role"), pins);
    writeAgentSessionPins("source", "role", new Set());
    assert.equal(browser.localStorage.values.size, 0);
    browser.localStorage.getItem = () => { throw new Error("storage unavailable"); };
    assert.equal(readAgentSessionPins("source", "role").size, 0);
  } finally {
    if (original) Object.defineProperty(globalThis, "window", original);
    else Reflect.deleteProperty(globalThis, "window");
  }
});

const agentView = (path: string) => readFileSync(new URL("../src/agentSessions/" + path, import.meta.url), "utf8");
const view = (path: string) => readFileSync(new URL("../../src/plugins/io.rabiroute.manager.persona/web/" + path, import.meta.url), "utf8");

test("Agent services mounts its directory without a role and protects the configuration action", () => {
  const page = agentView("AgentSessionsPage.vue");
  const panel = page.match(/<section [^>]*id="agent-services-panel-sessions"[^>]*>([\s\S]*?)<\/section>/)?.[1];
  assert.ok(panel);
  assert.match(panel, /<AgentSessions\s/);
  assert.doesNotMatch(panel, /v-if|v-else|请选择或新建角色/);
  assert.match(page, /:can-configure="canConfigure"/);
  assert.match(page, /canConfigure = computed\(\(\) => !!roleId/);
  assert.match(page, /if \(!canConfigure\.value\) return/);
});

test("flat sessions keep the real owner, four primary filters, extra states, native history and member actions", () => {
  const source = agentView("components/AgentSessions.vue");
  assert.match(source, /JSON\.stringify\(\[entry\.sourceId, entry\.key, id\]\)/);
  assert.match(source, /'all', 'running', 'waiting', 'done'/);
  assert.match(source, /'idle', 'offline', 'stale'/);
  assert.match(source, /v-autocomplete v-model="statusFilter"/);
  assert.match(source, /v-if="membersAvailable".+icon="mdi-source-branch"/);
  assert.match(source, /v-virtual-scroll :items="members"/);
  assert.match(source, /<AgentSessionComposer :target="composerTarget"/);
  assert.match(source, /<LoadOlderHistory .+@load="loadHistory\(true\)"/);
  assert.match(agentView("components/LoadOlderHistory.vue"), /@click="load"/);
  assert.match(source, /sessionSource, thread/);
  assert.match(source, /@click="togglePin"/);
  assert.match(source, /<dd data-no-i18n>{{ currentSession.id }}<\/dd>/);
});

test("role overview and quick plan filters reuse the active role and server facets", () => {
  const profile = view("pages/PersonaTemplatePage.vue");
  assert.match(profile, /roleKnowledgePath\(store.selectedRoleId\)/);
  assert.match(profile, /roleKnowledgeLocation = computed[\s\S]*?source: store.sourceDeviceId/);
  assert.match(profile, /<aside class="persona-side-column">[\s\S]*?roleKnowledgeLocation[\s\S]*?personaOverviewStats/);
  const plans = view("pages/RoleKnowledgePage.vue");
  assert.match(plans, /selectPlanStatus\(option.status\)/);
  assert.match(plans, /function selectPlanStatus[^}]*?planListHiddenStatuses.value = reset \? \[\] : planListStatusOptions.value/);
  assert.match(plans, /function switchQuickSort[^}]*?planListSortMode.value = quickSortTarget.value/);
  assert.match(plans, /@click="openPlanListDialog"/);
  const afterFilterClick = plans.slice(plans.indexOf("watch([activeView, query, planListSortMode"), plans.indexOf("watch(activeDirectoryPlanId"));
  assert.match(afterFilterClick, /resetPlanCollectionDiagnostics\(\)/);
  assert.doesNotMatch(afterFilterClick, /cancelPlanListWork\(/, "a queued render reset must not abort the newly filtered request");
});
