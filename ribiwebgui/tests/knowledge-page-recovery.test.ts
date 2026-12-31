import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import vm from "node:vm";
import ts from "typescript";
import { drainKnowledgePages } from "../src/knowledgePagination";
import { ROLE_PLAN_PAGE_SIZE, ROLE_PLAN_BACKGROUND_PAGE_SIZE } from "../src/roleKnowledgeClient";

test("archives read plans and memories independently without requesting hidden or disabled modules", async () => {
  const page = fs.readFileSync(new URL("../../src/plugins/io.rabiroute.manager.persona/web/pages/RoleKnowledgePage.vue", import.meta.url), "utf8");
  const source = page.slice(page.indexOf("async function refreshKnowledge():"), page.indexOf("watch([activeView, query]"));
  const javascript = ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
  const scenarios = [
    { plans: true, memory: true, focus: "", expected: ["counts", "plans", "memory"] },
    { plans: true, memory: false, focus: "", expected: ["counts", "plans"] },
    { plans: false, memory: true, focus: "", expected: ["counts", "memory"] },
    { plans: false, memory: false, focus: "", expected: ["counts"] },
    { plans: true, memory: true, focus: "one", expected: ["focus"] }
  ];
  for (const { plans, memory, focus, expected } of scenarios) {
    const calls: string[] = [];
    const ref = (value: unknown) => ({ value });
    const noop = () => {};
    let finishPlan!: () => void;
    const held = new Promise<void>(resolve => { finishPlan = resolve; });
    const vars = Object.fromEntries([
      "planEventReset", "planPreviewRows", "memoryPreviewRows", "memoryPageError", "planPageError",
      "planListReady", "knowledgeCountsReady", "knowledgeCountsError", "loadingMorePlans", "planError", "memoryError",
      "memoryNextCursor", "planRenderStart", "planRenderLimit", "memoryRenderLimit", "memoryLoading"
    ].map(name => [name, ref(false)]));
    let visible = true;
    const context = vm.createContext({
      ...vars, roleId: ref("owner"), requestVersion: 7, focusedPlanId: ref(focus), planModule: ref(plans),
      activeView: ref("archived"), showsPlanList: ref(plans), showsMemoryList: ref(memory),
      knowledgePageWorkAllowed: () => visible, cancelMemoryListWork: noop, cancelPlanListWork: noop,
      resetPlanAgentStatusState: noop, resetPlanMediaLoadStates: noop, resetPlanDetailHydration: noop,
      refreshFocusedPlan: () => calls.push("focus"),
      refreshKnowledgeCounts: () => calls.push("counts"),
      refreshPlanKnowledge: () => { calls.push("plans"); return held; },
      refreshMemoryKnowledge: (role: string, request: number) => {
        assert.equal(role, "owner"); assert.equal(request, 8); calls.push("memory");
      }
    });
    const current = vm.runInContext(javascript + "\nrefreshKnowledge()", context);
    // A pending plan page cannot postpone a memory response.
    assert.deepEqual(calls, expected);
    if (plans && memory && !focus) {
      vars.memoryError.value = "unavailable";
      vm.runInContext("retryMemoryList()", context);
      assert.deepEqual(calls, [...expected, "memory"]);
      assert.equal(vars.memoryError.value, "");
      vars.memoryLoading.value = true;
      vm.runInContext("retryMemoryList()", context);
      vars.memoryLoading.value = false;
      visible = false;
      vm.runInContext("retryMemoryList()", context);
      assert.deepEqual(calls, [...expected, "memory"]);
    }
    finishPlan();
    await current;
  }
});

test("only the selected role's single connection on the selected computer can carry feedback", () => {
  const page = fs.readFileSync(new URL("../../src/plugins/io.rabiroute.manager.persona/web/pages/RoleKnowledgePage.vue", import.meta.url), "utf8");
  const source = page.slice(page.indexOf("const gatewayId = computed"), page.indexOf("const dateFormatter = computed"));
  const roles = { detail: { roleId: "a", routes: [{ id: "link" }] }, sourceDeviceId: "pc1" };
  const route: { query: { source?: string } } = { query: { source: "pc1" } };
  const get = vm.runInNewContext(source + "\ngatewayId", { computed: (read: () => string) => read, roles, roleId: { value: "a" }, route });
  assert.equal(get(), "link");
  roles.detail.roleId = "b";
  assert.equal(get(), "");
  roles.detail.roleId = "a";
  route.query.source = "pc2";
  assert.equal(get(), "");
  delete route.query.source;
  assert.equal(get(), "");
  roles.sourceDeviceId = "";
  assert.equal(get(), "link");
  roles.detail.routes.push({ id: "second" });
  assert.equal(get(), "");
});

test("memory abort pauses hidden requests and resumes only an interrupted first page", async () => {
  const page = fs.readFileSync(new URL("../../src/plugins/io.rabiroute.manager.persona/web/pages/RoleKnowledgePage.vue", import.meta.url), "utf8");
  const source = [
    page.slice(page.indexOf("function beginMemoryListWork"), page.indexOf("let planAgentStatusGeneration")),
    page.slice(page.indexOf("async function loadMoreMemory"), page.indexOf("function loadPreviousRenderedPlans")),
    page.slice(page.indexOf("async function refreshMemoryKnowledge"), page.indexOf("async function refreshFocusedPlan"))
  ].join("\n");
  let visible = true;
  const calls: Array<{ cursor: string; signal: AbortSignal; resolve: (page: unknown) => void }> = [];
  const recentMemory = { value: [{ id: "original" }] };
  const memoryLoading = { value: false };
  const memoryError = { value: "" };
  const memoryNextCursor = { value: "24" };
  const context = vm.createContext({ AbortController, memoryListWork: undefined, memoryFirstPagePending: false,
    memoryLoading, memoryError, memoryPageError: { value: "" }, memoryNextCursor, recentMemory,
    consolidatedMemory: { value: [] }, archivedMemory: { value: [] },
    memoryPageCounts: { value: {} }, memoryPreviewRows: { value: [] },
    route: { query: {} }, roleId: { value: "role-a" }, requestVersion: 1, knowledgeFilterTimer: 0,
    showsMemoryList: { value: true }, normalizedQuery: { value: "" },
    currentMemoryKind: () => "recent", knowledgePageWorkAllowed: () => visible,
    scheduleProgressiveSentinelRefresh() {}, readPreview: () => [], writePreview() {},
    mergeKnowledgePage: (left: unknown[], right: unknown[]) => [...left, ...right],
    loadRoleMemoryPage: (_id: string, _kind: string, cursor: string, _limit: number, _query: string, signal: AbortSignal) =>
      new Promise(resolve => calls.push({ cursor, signal, resolve })) });
  vm.runInContext(ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText, context);
  let resumed!: Promise<void>;
  context.refreshKnowledge = () => {
    resumed = vm.runInContext("cancelMemoryListWork(); refreshMemoryKnowledge('role-a', 1)", context);
    return resumed;
  };

  const original = vm.runInContext("refreshMemoryKnowledge('role-a', 1)", context) as Promise<void>;
  visible = false;
  vm.runInContext("cancelMemoryListWork(true); resumeMemoryFirstPage()", context);
  assert.equal(calls.length, 1);
  assert.equal(calls[0]!.signal.aborted, true);
  assert.equal(memoryLoading.value, false);
  assert.equal(recentMemory.value[0]!.id, "original");

  visible = true;
  vm.runInContext("resumeMemoryFirstPage(); resumeMemoryFirstPage()", context);
  assert.equal(calls.length, 2);
  assert.equal(calls[1]!.cursor, "");
  calls[0]!.resolve({ items: [{ id: "stale" }], nextCursor: "old", counts: {} });
  await original;
  assert.equal(memoryLoading.value, true);
  assert.equal(recentMemory.value[0]!.id, "original");
  calls[1]!.resolve({ items: [{ id: "current" }], nextCursor: "24", counts: {} });
  await resumed;
  assert.equal(recentMemory.value[0]!.id, "current");

  const append = vm.runInContext("loadMoreMemory()", context) as Promise<void>;
  visible = false;
  vm.runInContext("cancelMemoryListWork(true)", context);
  assert.equal(calls[2]!.cursor, "24");
  assert.equal(calls[2]!.signal.aborted, true);
  calls[2]!.resolve({ items: [{ id: "late-page" }], nextCursor: "48", counts: {} });
  await append;
  visible = true;
  vm.runInContext("resumeMemoryFirstPage()", context);
  assert.equal(calls.length, 3);
  assert.equal(memoryNextCursor.value, "24");
  assert.equal(recentMemory.value.length, 1);
  assert.equal(memoryError.value, "");

  context.window = { scrollY: 0 };
  context.cachedKnowledgeScrollY = 0;
  context.activateKnowledgePage = () => vm.runInContext("resumeMemoryFirstPage()", context);
  context.onMounted = (fn: () => void) => fn();
  context.memoryFirstPagePending = true;
  const mounted = page.search(/onMounted\(\(\) => \{\s*cachedKnowledgeScrollY/);
  const activated = page.indexOf("onActivated(activateKnowledgePage)", mounted);
  assert.ok(mounted >= 0 && activated > mounted);
  vm.runInContext(page.slice(mounted, activated), context);
  assert.equal(calls.length, 4, "initial mount starts exactly one first page");
  calls[3]!.resolve({ items: [{ id: "mounted" }], nextCursor: "", counts: {} });
  await resumed;
});

test("a visible memory sentinel pauses on failure or a repeated cursor until an explicit retry", async () => {
  const page = fs.readFileSync(new URL("../../src/plugins/io.rabiroute.manager.persona/web/pages/RoleKnowledgePage.vue", import.meta.url), "utf8");
  const source = [
    page.slice(page.indexOf("function beginMemoryListWork"), page.indexOf("let planAgentStatusGeneration")),
    page.slice(page.indexOf("function observeProgressiveSentinels"), page.indexOf("function loadPreviousRenderedPlans"))
  ].join("\n");
  const calls: string[] = [];
  const recentMemory = { value: [{ id: "first" }] };
  const memoryNextCursor = { value: "24" };
  const memoryPageError = { value: "" };
  const memoryLoading = { value: false };
  let intersect!: () => void;
  const context = vm.createContext({
    AbortController, memoryListWork: undefined, memoryLoading, memoryPageError, memoryNextCursor, recentMemory,
    memoryPageCounts: { value: {} }, isEnglish: { value: true }, roleId: { value: "role" }, requestVersion: 1,
    activeView: { value: "recent_memory" }, normalizedQuery: { value: "" }, showsMemoryList: { value: true },
    knowledgePageWorkAllowed: () => true, nextTick: (callback: () => void) => callback(),
    planPageObserver: null, memoryPageObserver: null, planLoadPreviousSentinel: { value: null },
    planLoadMoreSentinel: { value: null }, memoryLoadMoreSentinel: { value: {} },
    hasMoreMemory: { get value() { return Boolean(memoryNextCursor.value); } }, hasMoreRenderedMemory: { value: false },
    IntersectionObserver: class {
      constructor(callback: (entries: unknown[]) => void) { intersect = () => callback([{ isIntersecting: true }]); }
      observe() {}
      disconnect() {}
    },
    ManagerRequestError: class extends Error {}, userFacingError: (error: Error) => error.message,
    mergeKnowledgePage: (left: unknown[], right: unknown[]) => [...left, ...right],
    loadRoleMemoryPage: async (_id: string, _kind: string, cursor: string) => {
      calls.push(cursor);
      if (calls.length === 1) throw new Error("offline");
      if (calls.length === 2) return { items: [], nextCursor: cursor, counts: {} };
      return { items: [{ id: "next" }], nextCursor: "", counts: {} };
    }
  });
  vm.runInContext(ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText, context);
  const retry = () => vm.runInContext("loadMoreMemory()", context) as Promise<void>;
  await retry();
  assert.equal(memoryLoading.value, false);
  assert.equal(memoryPageError.value, "offline");
  assert.equal(memoryNextCursor.value, "24");
  intersect();
  intersect();
  assert.deepEqual(calls, ["24"]);
  await retry();
  assert.ok(memoryPageError.value);
  intersect();
  assert.deepEqual(calls, ["24", "24"]);
  assert.deepEqual(recentMemory.value.map(item => item.id), ["first"]);
  await retry();
  assert.deepEqual(calls, ["24", "24", "24"]);
  assert.equal(memoryPageError.value, "");
  assert.equal(memoryNextCursor.value, "");
  assert.deepEqual(recentMemory.value.map(item => item.id), ["first", "next"]);
});

test("first eight remain usable when a background page stalls and retry resumes its cursor serially", async () => {
  assert.equal(ROLE_PLAN_PAGE_SIZE, 8);
  assert.equal(ROLE_PLAN_BACKGROUND_PAGE_SIZE, 100);
  const rows = Array.from({ length: 618 }, (_, id) => id);
  const loaded = rows.slice(0, ROLE_PLAN_PAGE_SIZE);
  let cursor = "8";
  let fail = true;
  let active = 0;
  let maximum = 0;
  const requests: string[] = [];
  const options = {
    nextCursor: () => cursor,
    shouldContinue: () => true,
    loadNextPage: async () => {
      active++; maximum = Math.max(maximum, active); requests.push(cursor);
      try {
        await Promise.resolve();
        if (fail) { fail = false; return; }
        const start = Number(cursor);
        loaded.push(...rows.slice(start, start + ROLE_PLAN_BACKGROUND_PAGE_SIZE));
        cursor = start + ROLE_PLAN_BACKGROUND_PAGE_SIZE < rows.length ? String(start + ROLE_PLAN_BACKGROUND_PAGE_SIZE) : "";
      } finally { active--; }
    }
  };
  assert.equal(await drainKnowledgePages(options), "stalled");
  assert.equal(loaded.length, 8);
  assert.equal(cursor, "8");
  assert.equal(await drainKnowledgePages(options), "completed");
  assert.deepEqual(loaded, rows);
  assert.equal(maximum, 1);
  assert.deepEqual(requests, ["8", "8", "108", "208", "308", "408", "508", "608"]);
});

test("invalidated background read stops without asking for another page", async () => {
  let current = true;
  let calls = 0;
  const result = await drainKnowledgePages({ nextCursor: () => "8", shouldContinue: () => current,
    yieldToUi: async () => { current = false; }, loadNextPage: async () => { calls++; } });
  assert.equal(result, "stopped");
  assert.equal(calls, 0);
});
