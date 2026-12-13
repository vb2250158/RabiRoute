import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import vm from "node:vm";
import ts from "typescript";
import { drainKnowledgePages } from "../src/knowledgePagination";
import { ROLE_PLAN_PAGE_SIZE, ROLE_PLAN_BACKGROUND_PAGE_SIZE } from "../src/roleKnowledgeClient";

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
    memoryLoading, memoryError, memoryNextCursor, recentMemory,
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
