
import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import vm from "node:vm";
import { parse } from "@vue/compiler-sfc";
import { transformSync } from "esbuild";
import { computed, ref, shallowRef } from "vue";

const file = new URL("../../src/plugins/io.rabiroute.manager.video/web/pages/VideoPage.vue", import.meta.url);
const script = parse(fs.readFileSync(file, "utf8")).descriptor.scriptSetup!.content.replace(/\r\n/g, "\n");
const historySource = script.slice(script.indexOf("type NodeTextVersion"), script.indexOf("async function saveNodeEditor"));
const eventStart = script.indexOf("onMounted(() => {\n  if (!projectId.value)");
const eventEnd = script.indexOf("onBeforeUnmount(() => { disposed = true;", eventStart);
assert.ok(eventStart >= 0 && eventEnd > eventStart);
const eventSource = script.slice(eventStart, eventEnd);
assert.match(historySource, /function refreshOpenNodeHistory/);
assert.match(eventSource, /workbench.artifact-changed/);

const key = JSON.stringify(["workbench", "node-history-summary", "p", "c", "n"]);
const row = (id: string) => ({ id, revision: "server-write-revision", key: "artifact-key", file: "private/folder/file.txt",
  at: "2026-11-17T00:00:00Z", source: "generated", available: true });
function fixture(previews: Map<string, unknown> = new Map()) {
  const requests: URL[] = [];
  let response: (address: URL) => unknown = () => ({ versions: [] });
  const managerEvents = Object.assign(new EventTarget(), { close() {} });
  const document = { visibilityState: "visible", addEventListener() {} };
  const state = vm.runInNewContext(
    transformSync(historySource + "\n" + eventSource, { loader: "ts" }).code
      + "\n({loadNodeHistory,nodeHistory,nodeHistoryRows,nodeHistoryCursor,nodeHistoryError,closeNodeEditor})",
    {
      ref, shallowRef, computed, AbortController, AbortSignal, URLSearchParams,
      disposed: false, document, canvasShortcutsActive: true, projectId: ref("p"), mediaCanvasId: ref("c"), nodeEditorId: ref("n"),
      nodeEditorRead: undefined, nodeEditorTabs: ref([{ artifact: { id: "owned-artifact" } }]),
      nodeEditorArtifact: ref(undefined), nodeEditorVersionId: ref(undefined), nodeEditorTabId: ref(""),
      nodeEditorLoading: ref(false), nodeEditorError: ref(""), previewTexts: ref({}), statusError: ref(""),
      catalogRevision: ref(0), focusedRunId: ref(""), snapshot: ref(undefined), serviceDeviceId: ref(""),
      refreshTextPreviews() {}, refreshCanvasActivity() {}, applyRunActivity() {}, queueCanvasRefresh() {},
      events: undefined, connectedDeviceId: undefined, managerEventSource: () => managerEvents,
      previewAccessDenied: (status: number) => [401, 403, 404].includes(status),
      readWorkbenchPreview: (parts: string[]) => previews.get(JSON.stringify(parts)),
      writeWorkbenchPreview: (parts: string[], value: unknown) => previews.set(JSON.stringify(parts), value),
      onMounted: (fn: () => void) => fn(),
      request: async (input: string) => {
        const url = new URL(input, "http://fixture");
        requests.push(url);
        return response(url);
      },
    });
  function emit(name: string, data: unknown) {
    managerEvents.dispatchEvent(new MessageEvent("plugin_event", {
      data: JSON.stringify({ instanceId: "manager:video", name, data }),
    }));
  }
  return { ...state, requests, document, previews, emit, respond(fn: typeof response) { response = fn; } };
}
const turn = () => new Promise<void>(resolve => setImmediate(resolve));

test("node history paints only inert display summaries and clears its cache on denied readback", async () => {
  const summary = { id: "old", file: "file.txt", at: row("old").at, source: "generated" };
  const otherKey = JSON.stringify(["workbench", "node-history-summary", "p", "c", "other"]);
  const f = fixture(new Map([[key, [summary]], [otherKey, [summary]]]));
  const held = Promise.withResolvers();
  f.respond(() => held.promise);
  const opening = f.loadNodeHistory();
  assert.equal(f.requests[0]!.searchParams.get("node"), "n");
  assert.equal(f.nodeHistoryRows.value[0].preview, true);
  assert.equal(f.nodeHistoryRows.value[0].available, false);
  assert.equal(f.nodeHistory.value.length, 0);
  assert.equal(f.nodeHistoryCursor.value, undefined);
  held.resolve({ versions: [row("new")], nextCursor: "live-only" });
  await opening;
  assert.equal(f.nodeHistory.value[0].revision, "server-write-revision");
  assert.equal(f.nodeHistoryCursor.value, "live-only");
  assert.equal(JSON.stringify(f.previews.get(key)), JSON.stringify([{ ...summary, id: "new" }]));

  f.respond(() => { throw Object.assign(new Error("Offline"), { status: 503 }); });
  await f.loadNodeHistory();
  assert.equal(f.nodeHistory.value[0].id, "new");
  f.respond(() => { throw Object.assign(new Error("Access expired"), { status: 403 }); });
  await f.loadNodeHistory();
  assert.equal(f.nodeHistoryRows.value.length, 0);
  assert.equal(f.previews.get(key), undefined);
  assert.deepEqual(f.previews.get(otherKey), [summary]);
});

test("matching committed node and artifact events coalesce while unrelated, hidden, and closed editors stay idle", async () => {
  const f = fixture();
  f.respond(url => url.searchParams.has("cursor")
    ? { versions: [row("older")], nextCursor: undefined }
    : { versions: [row("first")], nextCursor: "live-cursor" });
  await f.loadNodeHistory();
  await f.loadNodeHistory(true);
  const runEvent = (runId: string, canvasId = "c", node = "n", state = "succeeded") => f.emit("workbench.changed", {
    projectId: "p", canvasId, runId, attemptStates: { [node]: state }, attemptTimes: { [node]: { finishedAt: "finished" } },
  });
  runEvent("different-canvas", "wrong");
  runEvent("different-node", "c", "other");
  runEvent("streaming", "c", "n", "running");
  f.emit("workbench.text-preview-changed", { projectId: "p", canvasId: "c" });
  f.emit("workbench.artifact-changed", { projectId: "p", canvasId: "c", artifactId: "neighbor-artifact" });
  f.document.visibilityState = "hidden";
  runEvent("while-hidden");
  assert.equal(f.requests.length, 2);
  f.document.visibilityState = "visible";

  const inFlight = Promise.withResolvers();
  f.respond(() => inFlight.promise);
  runEvent("new-run");
  runEvent("new-run");
  assert.equal(f.requests.length, 3);
  f.emit("workbench.artifact-changed", { projectId: "p", canvasId: "c", artifactId: "owned-artifact" });
  runEvent("another-run");
  assert.equal(f.requests.length, 3);
  f.respond(() => ({ versions: [row("fresh"), row("first")], nextCursor: "new-first-cursor" }));
  inFlight.resolve({ versions: [row("fresh"), row("first")], nextCursor: "new-first-cursor" });
  await turn();
  assert.equal(f.requests.length, 4);
  assert.deepEqual(Array.from(f.nodeHistory.value, (item: { id: string }) => item.id), ["fresh", "first", "older"]);
  assert.equal(f.nodeHistoryCursor.value, undefined);
  f.closeNodeEditor();
  runEvent("closed");
  f.emit("workbench.artifact-changed", { projectId: "p", canvasId: "c", artifactId: "owned-artifact" });
  assert.equal(f.requests.length, 4);
});

test("an editor closed during readback cannot renew its history cache or publish a cursor", async () => {
  const f = fixture();
  const inFlight = Promise.withResolvers();
  f.respond(() => inFlight.promise);
  const reading = f.loadNodeHistory();
  f.closeNodeEditor();
  inFlight.resolve({ versions: [row("late")], nextCursor: "late-cursor" });
  await reading;
  assert.equal(f.nodeHistoryRows.value.length, 0);
  assert.equal(f.nodeHistoryCursor.value, undefined);
  assert.equal(f.previews.has(key), false);
});
