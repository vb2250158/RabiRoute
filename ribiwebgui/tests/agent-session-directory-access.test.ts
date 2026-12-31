import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test, { type TestContext } from "node:test";
import { parse } from "@vue/compiler-sfc";
import ts from "typescript";
import { effectScope, nextTick, reactive, ref, watch } from "vue";
import { directoryReadSignal, moreDirectoryTasks } from "../src/agentSessions/state/agentSessionClient";
import { previewAccessDenied } from "../src/readPreviewCache";

const page = readFileSync(new URL("../src/agentSessions/components/AgentSessions.vue", import.meta.url), "utf8");
const setup = parse(page).descriptor.scriptSetup!.content;
function section(from: string, to: string) {
  const start = setup.indexOf(from), end = setup.indexOf(to, start);
  assert.ok(start >= 0 && end > start, from);
  return setup.slice(start, end);
}
const script = ts.createSourceFile("sessions.ts", setup, ts.ScriptTarget.ES2022);
const queryWatch = script.statements.find(row => ts.isExpressionStatement(row)
  && row.getText(script).startsWith("watch(") && row.getText(script).includes("route?.query.sessionSource"));
assert.ok(queryWatch);
const code = ts.transpileModule([
  section("let directory: SessionDirectory", "function projectDevice("),
  section("function requestedSession()", "watch(localSessionManifests,"),
  section("async function loadMore(", "async function loadMembers("),
  queryWatch.getText(script)
].join("\n"), { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;

function directory(t: TestContext, status: number, sourceDeviceId = "", roleId = "", read?: typeof fetch) {
  const props = { active: true, roleId, sourceDeviceId };
  const route = reactive({ query: { sessionSource: "peer", thread: "older", tab: "" } });
  const entry = { key: "peer-key", sourceId: "peer", node: { id: "peer", deviceId: "device" },
    agent: { provider: "codex" }, live: true, tasks: [], nextOffset: 0 };
  const snapshot = { groups: new Map([["peer", { node: entry.node, sources: [entry] }]]) };
  const entries = new Map([[entry.key, entry]]);
  const selection = ref<string | undefined>("manually selected");
  const overview = t.mock.fn(), saved = t.mock.fn(), schedule = t.mock.fn();
  const scope = effectScope();
  const context = { route, props, watch, entries, selection, sourceDeviceId, personaSource: sourceDeviceId, loadedRole: roleId,
    moreDirectoryTasks, previewAccessDenied, userFacingError: String, t: String, resetFilters: () => {},
    directoryReadSignal, readSessionDirectory: async () => snapshot, applyDirectory: () => entries.set(entry.key, entry),
    rawFetch: read ?? (async () => new Response(null, { status })), nodeRequest: undefined, nodeLoading: ref(false),
    nodeError: ref(""), previews: new Map(), moreRequests: new Map(), deviceResults: new Map(),
    nodes: ref([]), localNode: {}, setTimeout: schedule, clearTimeout: () => {},
    writeAgentSessionOverview: overview, writeAgentSessionSelection: saved };
  const api = scope.run(() => new Function(...Object.keys(context), code
    + "\nreturn { followCompletion, loadMore, closeDirectory, syncDirectory };")(...Object.values(context)));
  t.after(() => { api.closeDirectory(); scope.stop(); });
  return { route, selection, entries, entry, overview, saved, schedule, page: () => api.loadMore(entry),
    loading: context.nodeLoading, error: context.nodeError, sync: () => api.syncDirectory(),
    follow: () => api.followCompletion(snapshot, new AbortController().signal) };
}

test("a stalled completion read releases refresh without discarding the overview", async t => {
  let deadline = new AbortController();
  t.mock.method(AbortSignal, "timeout", () => deadline.signal);
  for (const phase of ["headers", "body"]) {
    deadline = new AbortController();
    let reads = 0;
    const view = directory(t, 200, "", "", async (_url, init) => {
      if (++reads > 1) return new Response(null, { status: 403 });
      const stall = () => {
        deadline.abort(new DOMException("deadline", "TimeoutError"));
        init?.signal?.throwIfAborted();
      };
      if (phase === "headers") stall();
      const response = new Response(null);
      response.json = async () => { stall(); return {}; };
      return response;
    });
    view.entries.clear();
    await view.sync();
    assert.equal(view.loading.value, false);
    assert.equal(view.error.value, "会话更新超时，请刷新重试。");
    assert.equal(view.entries.size, 1);
    assert.equal(view.saved.mock.callCount(), 0);
    deadline = new AbortController();
    await view.sync();
    assert.equal(reads, 2);
    assert.equal(view.entries.size, 0, "the next refresh still honors denied access");
  }
});

test("an obsolete completion timeout cannot mark a new selection as failed", async t => {
  const deadline = new AbortController();
  t.mock.method(AbortSignal, "timeout", () => deadline.signal);
  const view = directory(t, 200, "", "", async (_url, init): Promise<Response> => {
    view.route.query.thread = "";
    await nextTick();
    deadline.abort(new DOMException("deadline", "TimeoutError"));
    init?.signal?.throwIfAborted();
    return new Response(null, { status: 403 });
  });
  await view.sync();
  assert.equal(view.error.value, "");
  assert.equal(view.entries.size, 1);
  assert.equal(view.schedule.mock.callCount(), 0);
});

test("only a different session source or thread replaces the manual choice", async t => {
  const view = directory(t, 403);
  view.route.query = { ...view.route.query, tab: "sessions" };
  await nextTick();
  assert.equal(view.selection.value, "manually selected");
  assert.equal(view.schedule.mock.callCount(), 0);
  view.route.query.sessionSource = "local";
  await nextTick();
  assert.equal(view.selection.value, undefined);
  assert.equal(view.schedule.mock.callCount(), 1);
});

test("deep links and pagination invalidate only the current directory on denial", async t => {
  for (const status of [401, 403, 404, 503]) {
    for (const [source, role, method] of [["", "", "follow"], ["original-device", "chosen", "page"]] as const) {
      const view = directory(t, status, source, role);
      await view[method]();
      assert.equal(view.entries.size, status === 503 ? 1 : 0);
      assert.deepEqual(view.overview.mock.calls.map(c => c.arguments), status === 503 ? [] : [[source, role, undefined]]);
      assert.deepEqual(view.saved.mock.calls.map(c => c.arguments), status === 401 || status === 403 ? [[source, role, null]] : []);
    }
  }
});

test("a denial that outlives its original page cannot erase a replacement", async t => {
  const view = directory(t, 403);
  const previous = view.page();
  view.entries.set(view.entry.key, { ...view.entry });
  await previous;
  assert.equal(view.entries.size, 1);
  assert.equal(view.overview.mock.callCount(), 0);
  assert.equal(view.saved.mock.callCount(), 0);
});
