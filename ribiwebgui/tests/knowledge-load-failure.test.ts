import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import vm from "node:vm";
import ts from "typescript";
import { drainKnowledgePages } from "../src/knowledgePagination";
const page = fs.readFileSync(new URL("../../src/plugins/io.rabiroute.manager.persona/web/pages/RoleKnowledgePage.vue", import.meta.url), "utf8");

test("failed first page cannot show successful empty state or start background requests", async () => {
  const refresh = page.slice(page.indexOf("async function refreshPlanKnowledge"), page.indexOf("async function refreshMemoryKnowledge"));
  assert.match(refresh, /planListReady.value = true/);
  assert.match(refresh, /catch \(loadError\)[\s\S]*!controller.signal.aborted && currentRequest === requestVersion[\s\S]*planError.value = userFacingError\(loadError\);[\s\S]*planListReady.value = false;[\s\S]*return;/);
  assert.match(page, /v-if="planListReady && !planError && !planPageError && !loading/);
  assert.match(page, /knowledgeListWarning \? 'warning' : 'success'/);
  assert.doesNotMatch(page, /class="knowledge-metrics"/);
  assert.match(page, /<v-tab\b[^>]*\bvalue="plans"[^>]*>[^\n]*knowledgeCountsReady \|\| planListReady \? planPageCounts\.plans : '—'/);
  const pageGuard = page.slice(page.indexOf("function canLoadMorePlans"), page.indexOf("async function loadMorePlans"));
  assert.match(pageGuard, /planListReady\.value[\s\S]*?!planEventRefresh\.running[\s\S]*?!planError\.value && !planPageError\.value/);
  assert.match(page, /async function loadMorePlans[^\n]*\{\s*if \(!canLoadMorePlans\(\)\) return;/);
  assert.match(page, /if \(planError.value \|\| !planListReady.value\) \{ void refreshKnowledge\(\); return; \}/);
  const context = {
    showsPlanList: { value: true }, loading: { value: false }, planListAbort: null,
    AbortController, requestVersion: 1, roleId: { value: "sample" }, planListReady: { value: false },
    planError: { value: "" }, planCatalogInitializing: { value: false },
    route: { query: {} }, planPreviewRows: { value: [] },
    readPreview: () => [{ id: "prior", title: "Previously loaded", updatedAt: "" }],
    ManagerRequestError: class extends Error {},
    currentPlanPageFilter: () => ({}), loadRolePlanPage: async () => { throw new Error("read failed"); },
    userFacingError: (error: Error) => error.message, planEventRefresh: { idle() {} },
    scheduleProgressiveSentinelRefresh() {},
    refreshExpandedPlanAgentStatuses: () => assert.fail("Failure must return before detail reads")
  };
  vm.createContext(context);
  const javascript = ts.transpileModule(refresh, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
  await vm.runInContext(javascript + '\nrefreshPlanKnowledge("sample", 1)', context);
  assert.equal(context.planListReady.value, false);
  assert.equal(context.planError.value, "read failed");
  assert.equal(context.loading.value, false);
  assert.equal(context.planListAbort, null);
  assert.equal(context.planPreviewRows.value.length, 1);
});

test("losing plan access clears visible plans and readers without touching the memory list", async () => {
  const from = (start: string, end: string) => page.slice(page.indexOf(start), page.indexOf(end));
  const source = from("function clearUnavailablePlans", "function clearMemoryListSnapshot")
    + from("async function refreshPlanKnowledge", "async function refreshMemoryKnowledge");
  const removed: string[][] = [];
  class AccessError extends Error { status = 403; }
  const empty = () => {};
  const context = {
    showsPlanList: { value: true }, loading: { value: false }, planListAbort: null, planCatalogInitializing: { value: false },
    roleId: { value: "sample" }, focusedPlanId: { value: "" }, requestVersion: 3, route: { query: { source: "qa" } },
    AbortController, currentPlanPageFilter: () => ({}), readPreview: () => [{ id: "old" }],
    plans: { value: [{ id: "private" }] }, planPreviewRows: { value: [{ id: "old" }] },
    planError: { value: "" }, planPageError: { value: "" }, planNextCursor: { value: "more" },
    archivedMemory: { value: [{ id: "unrelated" }] },
    planListReady: { value: true }, planListResultTotal: { value: 1 }, planListStatusOptions: { value: [] },
    planListTagOptions: { value: [] }, planListDialogOpen: { value: true }, feedbackFocusOpen: { value: true },
    knowledgeCountsReady: { value: true },
    ManagerRequestError: AccessError, previewAccessDenied: (status: number) => status === 403,
    clearPreviewPrefix: (key: string[]) => removed.push(Array.from(key)),
    scopedRoleKnowledge: () => ({ forgetFocusedRolePlan: (id: string) => removed.push(["focused", id]) }),
    resetPlanCollectionDiagnostics: empty, resetPlanPageCounts: empty, resetPlanAgentStatusState: empty,
    resetPlanDetailHydration: empty, resetPlanMediaLoadStates: empty, resetPlanMarkdownTeasers: empty,
    closePlanMediaPreview: empty, closePlanMarkdownPreview: empty, scheduleProgressiveSentinelRefresh: empty,
    planEventRefresh: { idle: empty }, userFacingError: (e: Error) => e.message,
    loadRolePlanPage: async () => { throw new AccessError("forbidden"); }
  };
  await vm.runInNewContext(ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText
    + '\nrefreshPlanKnowledge("sample", 3)', context);
  assert.equal(context.plans.value.length, 0);
  assert.equal(context.planPreviewRows.value.length, 0);
  assert.equal(context.planNextCursor.value, "");
  assert.equal(context.planListReady.value, false);
  assert.equal(context.planListDialogOpen.value, false);
  assert.equal(context.feedbackFocusOpen.value, false);
  assert.equal(context.planError.value, "forbidden");
  assert.deepEqual(removed, [["plan-list", "qa", "sample"], ["focused", "sample"]]);
  assert.equal(context.archivedMemory.value[0].id, "unrelated");
});

test("refresh invalidates old replies even when the new role is empty; counts and plans settle independently", () => {
  const refresh = page.slice(page.indexOf("async function refreshKnowledge"), page.indexOf("watch([activeView, query]"));
  assert.ok(refresh.indexOf("const currentRequest = ++requestVersion") < refresh.indexOf("if (!selectedRoleId)"));
  assert.match(refresh, /currentRequest !== requestVersion \|\| selectedRoleId !== roleId.value\) return;\s*knowledgeCountsError.value = "";\s*knowledgeCountsReady.value = true/);
  const plan = page.slice(page.indexOf("async function refreshPlanKnowledge"), page.indexOf("async function refreshMemoryKnowledge"));
  assert.match(plan, /currentRequest !== requestVersion \|\| selectedRoleId !== roleId.value\) return;\s*applyPlanSnapshots/);
  assert.doesNotMatch(plan, /knowledgeCountsReady.value = true/);
  assert.doesNotMatch(refresh.slice(refresh.indexOf(".then((counts)"), refresh.indexOf("if (focusedPlanId")), /planListReady.value = true/);
});

test("background error ends the drain after its failed page and retains prior rows", async () => {
  let failed = false;
  let calls = 0;
  const rows = ["previously loaded"];
  await drainKnowledgePages({ nextCursor: () => "next", shouldContinue: () => !failed,
    loadNextPage: async () => { calls++; failed = true; } });
  assert.equal(calls, 1);
  assert.deepEqual(rows, ["previously loaded"]);
});

test("count retry is independent and discards superseded replies even if transport ignores abort", async () => {
  const source = page.slice(page.indexOf("async function refreshKnowledgeCounts"), page.indexOf("async function refreshKnowledge():"));
  const pending: Array<{ resolve(value: unknown): void; reject(error: Error): void; signal: AbortSignal }> = [];
  const context = {
    roleId: { value: "sample" }, requestVersion: 1, knowledgePageWorkAllowed: () => true,
    knowledgeCountsAbort: null, knowledgeCountsLoading: { value: false }, knowledgeCountsReady: { value: false },
    knowledgeCountsError: { value: "" }, planListReady: { value: false },
    planPageCounts: { value: { active: 3, plans: 0, archived: 0 } },
    memoryPageCounts: { value: {} as { request?: number; recent?: number; archived?: number; consolidated?: number } },
    AbortController, userFacingError: (error: Error) => error.message,
    loadRoleKnowledgeFileCounts: (_role: string, signal: AbortSignal) => new Promise((resolve, reject) => pending.push({ resolve, reject, signal }))
  };
  vm.createContext(context);
  vm.runInContext(ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText, context);
  const run = () => vm.runInContext("refreshKnowledgeCounts()", context) as Promise<void>;
  const old = run();
  const current = run();
  assert.equal(pending[0].signal.aborted, true);
  pending[1].resolve({ activePlans: 7, archivedPlans: 2, recentMemory: 4, consolidatedMemory: 5, consolidationRuns: 0 });
  await current;
  pending[0].resolve({ activePlans: 99 });
  await old;
  assert.equal((context.planPageCounts.value as any).plans, 7);
  assert.equal(context.knowledgeCountsLoading.value, false);
  // File counts cannot say which entries in the recent directory are archived.
  assert.equal(context.memoryPageCounts.value.archived, undefined);
  assert.equal(context.memoryPageCounts.value.recent, undefined);
  assert.equal(context.memoryPageCounts.value.consolidated, 5);
  const failure = run();
  pending[2].reject(new Error("counts unavailable"));
  await failure;
  assert.equal(context.knowledgeCountsError.value, "counts unavailable");
  assert.equal((context.planPageCounts.value as any).plans, 7);
  const switched = run();
  context.roleId.value = "different";
  context.requestVersion++;
  pending[3].resolve({ activePlans: 123 });
  await switched;
  assert.equal((context.planPageCounts.value as any).plans, 7);

  const late = run();
  context.planListReady.value = true;
  context.planPageCounts.value = { active: 1, plans: 1, archived: 2 };
  context.memoryPageCounts.value = { request: context.requestVersion, recent: 1, archived: 3, consolidated: 1 };
  pending[4].resolve({ activePlans: 7, archivedPlans: 8, recentMemory: 4, consolidatedMemory: 5, consolidationRuns: 0 });
  await late;
  assert.equal(context.planPageCounts.value.plans, 1);
  assert.equal(context.memoryPageCounts.value.recent, 1);
  assert.equal(context.memoryPageCounts.value.archived, 3);
  assert.equal(context.memoryPageCounts.value.consolidated, 1);

  const badge = page.slice(page.indexOf("const archivedCount = computed("), page.indexOf("const knowledgeListLoading"));
  const planModule = { value: true }, memoryModule = { value: true };
  const readCount = vm.runInNewContext(ts.transpileModule(badge + "\narchivedCount;", {
    compilerOptions: { target: ts.ScriptTarget.ES2022 }
  }).outputText, { ...context, planModule, memoryModule, computed: (read: () => string | number) => read });
  assert.equal(readCount(), 5);
  planModule.value = false;
  assert.equal(readCount(), 3);
  context.memoryPageCounts.value = {};
  assert.equal(readCount(), "—");
  planModule.value = true;
  memoryModule.value = false;
  assert.equal(readCount(), 2);
  context.requestVersion++;
  context.planListReady.value = false;
  const empty = run();
  pending[5].resolve({ activePlans: 0, archivedPlans: 0, recentMemory: 0, consolidatedMemory: 0, consolidationRuns: 0 });
  await empty;
  memoryModule.value = true;
  assert.equal(readCount(), 0);
});
