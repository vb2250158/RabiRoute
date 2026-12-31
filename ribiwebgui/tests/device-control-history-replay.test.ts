import assert from "node:assert/strict";
import fs from "node:fs";
import { createRequire } from "node:module";
import test from "node:test";
import vm from "node:vm";
import { compileScript, parse } from "@vue/compiler-sfc";
import { transformSync } from "esbuild";

test("narrow device history removes the desktop sticky header from row layout without removing column names", () => {
  const component = new URL("../../src/plugins/io.rabiroute.manager.core/web/computer/DeviceControlHistory.vue", import.meta.url);
  const { descriptor } = parse(fs.readFileSync(component, "utf8"));
  assert.match(descriptor.template?.content ?? "", /<v-data-table-virtual[^>]+:headers="headers"[^>]+fixed-header/);
  const css = descriptor.styles.map(style => style.content).join("\n").split("@container history (max-width: 52rem)")[1];
  const rule = css.match(/\.device-history-table\s+:deep\(\.v-table__wrapper > table > thead\)\s*\{([^}]+)\}/)?.[1] ?? "";
  assert.match(rule, /position:\s*absolute/);
  assert.match(rule, /clip-path:\s*inset\(50%\)/);
  assert.doesNotMatch(rule, /display:\s*none/);
});

function mountHistory(t: test.TestContext, fetch: (input: string, init?: RequestInit) => Promise<unknown>) {
  const component = new URL("../../src/plugins/io.rabiroute.manager.core/web/computer/DeviceControlHistory.vue", import.meta.url);
  const require = createRequire(component), vue = require("vue");
  let leave = () => {};
  let observed: (entries: Array<{ target: object; isIntersecting: boolean }>) => void = () => {};
  const source = fs.readFileSync(component, "utf8");
  const code = transformSync(compileScript(parse(source).descriptor, { id: "device-history-replay" }).content,
    { loader: "ts", format: "cjs" }).code;
  const module = { exports: {} as any };
  vm.runInNewContext(code, { module, exports: module.exports, URLSearchParams, AbortController, AbortSignal, URL, console, fetch,
    window: { removeEventListener() {} },
    IntersectionObserver: class {
      constructor(cb: typeof observed) { observed = cb; }
      observe() {} unobserve() {} disconnect() {}
    },
    require(name: string) {
      if (name === "vue") return { ...vue, onMounted() {}, onBeforeUnmount(task: () => void) { leave = task; } };
      assert.ok(!name.includes("persona"), "device history uses the current Manager without any role service");
      if (name.endsWith("/i18n/index")) return { useI18n: () => ({ t: String }) };
      if (name.endsWith("timeoutSettingsClient")) return { getTimeoutMs: (_name: string, ms: number) => ms };
      if (name.endsWith("userFacingError")) return { userFacingError: String };
      if (name.endsWith(".vue") || name.endsWith("managerApi") || name.endsWith("deviceSystem")
        || name.endsWith("computerControlFiles")) return {};
      return require(name);
    }
  });
  const scope = vue.effectScope();
  t.after(() => { leave(); scope.stop(); });
  const model = scope.run(() => module.exports.default.setup({ version: 0 }, { expose() {} }));
  const rows = new Map<string, object>();
  function show(indices: number[], visible: boolean) {
    const entries = indices.map(i => {
      const value = model.result.value.items[i];
      if (!rows.has(value.callId)) {
        const element = {};
        rows.set(value.callId, element);
        model.vPreviewRow.mounted(element, { value });
      }
      return { target: rows.get(value.callId)!, isIntersecting: visible };
    });
    observed(entries);
  }
  const options = new Map<string, object>();
  function showOptions(indices: number[], visible: boolean) {
    const entries = indices.map(index => {
      const key = model.controllers.value[index].key;
      if (!options.has(key)) {
        const element = {};
        options.set(key, element);
        model.vControllerOption.mounted(element, { value: key });
      }
      return { target: options.get(key)!, isIntersecting: visible };
    });
    observed(entries);
  }
  function updateRow(index: number, oldValue: unknown) {
    const value = model.result.value.items[index];
    model.vPreviewRow.updated(rows.get(value.callId), { value, oldValue });
  }
  return { model, show, showOptions, updateRow, leave: () => { leave(); leave = () => {}; } };
}

test("device history shows screenshots and recordings from the actual operation receipt", async t => {
  const target = { kind: "computer", instanceId: "fixture-pc" };
  const action = { action: "input.perform", requestId: "fixture-request", target };
  const recording = { recordingId: "fixture-video", coverage: "recording", operationStartedAt: 1000 };
  const operationData = { ...action, actions: [{ type: "click", x: 10, y: 20 }] };
  const describe = { spanId: "describe", boundary: "server", operationId: "manager.api.operations.describe" };
  const image = { mimeType: "image/png", data: "c2NyZWVu" };
  const execute = { spanId: "execute", boundary: "server", operationId: "manager.device-control.execute",
    request: { body: action }, response: { body: { data: { operationData, recording, capture: image } } } };
  const screenshot = { ...execute, request: { body: { action: "screen.capture", target } },
    response: { body: { data: image } } };
  const thumbnail = { ...screenshot, request: { body: { action: "screen.capture", maxWidth: 320 } }, response: undefined };
  const preview = { state: "completed", preview: { mimeType: "image/jpeg", data: "aW1hZ2U=" } };
  let readVideo = false;
  const fetch = async (input: string, init?: RequestInit) => {
    const url = new URL(input, "http://fixture");
    let data: unknown;
    if (url.pathname.startsWith("/api/diagnostics/calls/")) {
      const span = url.searchParams.get("spanId");
      const operation = url.pathname.endsWith("/fixture-thumbnail") ? thumbnail
        : url.pathname.endsWith("/fixture-screenshot") ? screenshot : execute;
      // Include a later metadata span to verify operation matching as well as order.
      const followup = { ...describe, spanId: "followup" };
      data = { stages: span ? [span === "execute" ? operation : span === "describe" ? describe : followup]
        : [describe, operation, followup].map(({ spanId, boundary }) => ({ spanId, boundary })) };
    } else if (url.pathname === "/api/device-control/execute") {
      const request = JSON.parse(String(init?.body));
      assert.equal(request.action, "recording.status");
      assert.equal(request.recordingId, recording.recordingId);
      assert.equal(request.previewAt, recording.operationStartedAt);
      readVideo = true;
      data = preview;
    } else {
      data = { items: [], recording: { enabled: true },
        actions: ["control.begin", "input.perform", "control.end", "screen.capture"] };
    }
    return { ok: true, json: async () => ({ code: 0, data }) };
  };
  const { model } = mountHistory(t, fetch);
  await model.load();
  assert.deepEqual(Array.from(model.actionItems.value, item => (item as { value: string }).value),
    ["all", "input.perform", "screen.capture"]);
  assert.deepEqual(Array.from(model.operationTypes({ actionTypes: ["control.begin", "control.end"] }),
    item => (item as { label: string }).label), ["开始控制", "结束控制"]);
  await model.openDetail({ callId: "fixture-call", summary: "input.perform", startedAt: new Date(1000).toISOString() });
  assert.equal(model.stage.value?.spanId, "execute");
  assert.equal(model.steps.value[0]?.type, "click");
  assert.equal(readVideo, true);
  assert.equal(model.poster(model.recording.value), "data:image/jpeg;base64,aW1hZ2U=");
  assert.equal(model.detailImages.value[0], "data:image/png;base64,c2NyZWVu");
  assert.equal(model.video.value, undefined);
  assert.equal(model.headers.value.at(-1)?.title, "详细信息");
  await model.openDetail({ callId: "fixture-screenshot", summary: "screen.capture", startedAt: new Date(1000).toISOString() });
  assert.equal(model.detailImages.value[0], "data:image/png;base64,c2NyZWVu");
  assert.equal(model.recording.value, undefined);
  model.pendingPreviews.set("fixture-screenshot", { callId: "fixture-screenshot", summary: "screen.capture" });
  await model.nextPreview();
  assert.equal(model.previews.value["fixture-screenshot"]?.images[0], "data:image/png;base64,c2NyZWVu");

  const cancelledPreview = { callId: "fixture-thumbnail", source: "webgui", status: "cancelled", summary: "screen.capture" };
  assert.equal(model.controllerLabel(cancelledPreview), "WebGUI");
  assert.equal(model.controllerContext(cancelledPreview), "发起设备未记录");
  assert.equal(model.controllerLabel({ ...cancelledPreview, controllerDeviceId: "known-pc" }), "known-pc");
  assert.equal(model.controllerLabel({ ...cancelledPreview, source: "cli" }), "发起设备未记录");
  assert.equal(model.actionLabel(cancelledPreview), "截取画面");
  model.pendingPreviews.set(cancelledPreview.callId, cancelledPreview);
  await model.nextPreview();
  assert.equal(model.actionLabel(cancelledPreview), "自动刷新设备预览");
  await model.openDetail(cancelledPreview);
  assert.equal(model.isDevicePreview(cancelledPreview, model.stage.value), true);
  assert.equal(model.isDevicePreview({ ...cancelledPreview, source: "cli" }, model.stage.value), false);
  assert.equal(model.isDevicePreview(cancelledPreview, { request: { body: { action: "screen.capture", maxWidth: 320, webSessionToken: "session" } } }), false);
});

test("device history reads only visible missing local titles, shares lookups and ignores retired results", async t => {
  const items = Array.from({ length: 25 }, (_, i) => ({
    callId: "call-" + i, controllerDeviceId: i === 3 ? "peer" : "desk", source: "cli",
    agentType: "codex", sessionId: "session-" + (i === 1 ? 0 : i), summary: "control.begin",
    agentName: i === 2 ? "recorded" : undefined
  }));
  const reads: Array<{ id: string; signal: AbortSignal; release: () => void }> = [];
  let listStatus = 200;
  const { model, show, leave } = mountHistory(t, async (input, init) => {
    const url = new URL(input, "http://fixture");
    if (url.pathname === "/api/agent/threads") {
      const body = JSON.parse(String(init?.body));
      assert.equal(body.action, "read");
      await new Promise<void>(release => reads.push({ id: body.threadId, signal: init!.signal!, release }));
      return { ok: true, json: async () => ({ thread: { id: body.threadId, title: "Read " + body.threadId } }) };
    }
    if (url.pathname === "/api/device-control/targets") {
      return { ok: true, json: async () => ({ code: 0, data: { targets: [], localComputerId: "desk" } }) };
    }
    assert.equal(url.pathname, "/api/diagnostics/calls");
    return { ok: listStatus === 200, status: listStatus,
      json: async () => ({ code: 0, data: { items, recording: { enabled: true }, controllers: [], nextCursor: null } }) };
  });
  const tick = () => new Promise<void>(resolve => setImmediate(resolve));
  await tick();
  await model.loadDirectory();
  await tick();
  assert.equal(model.result.value.items.length, 25);
  assert.equal(reads.length, 0);
  show([0, 1, 2, 3, 4, 5, 6], true);
  await tick();
  const ids = () => reads.map(read => read.id);
  assert.deepEqual(ids(), ["session-0", "session-4"]);
  reads[0].release();
  await tick();
  assert.deepEqual(ids(), ["session-0", "session-4", "session-5"]);
  assert.equal(model.controllerAgent(items[1], "desk"), "Read session-0");
  show([4, 5, 6], false);
  await tick();
  assert.ok(reads[1].signal.aborted && reads[2].signal.aborted);
  reads[1].release(); reads[2].release();
  await tick();
  assert.equal(model.sessionTitles.value.size, 1);
  assert.equal(reads.length, 3);
  listStatus = 503;
  await model.load();
  assert.equal(model.result.value.items.length, 25);
  listStatus = 403;
  await model.load();
  assert.equal(model.result.value, undefined);
  assert.equal(model.sessionTitles.value.size, 0);
  assert.equal(model.visibleCalls.size, 0);
  listStatus = 200;
  await model.load();
  show([7, 8, 9], true);
  await tick();
  assert.equal(reads.length, 5);
  leave();
  for (const read of reads.slice(3)) { assert.ok(read.signal.aborted); read.release(); }
  await tick();
  assert.equal(model.sessionTitles.value.size, 0);
  assert.equal(reads.length, 5);
});

async function mountControllerHistory(t: test.TestContext) {
  const controllers = Array.from({ length: 30 }, (_, i) => ({
    key: "option-" + i, sessionId: "task-" + i, deviceId: "desk", agentType: "codex", source: "cli"
  }));
  const row = { ...controllers[0], controllerDeviceId: "desk", callId: "same-id", summary: "control.begin" };
  const pending: Array<{ id: string; signal: AbortSignal; done: (status: number) => void }> = [];
  const view = mountHistory(t, async (input, init) => {
    const path = new URL(input, "http://fixture").pathname;
    if (path === "/api/agent/threads") {
      const id = JSON.parse(String(init?.body)).threadId;
      const status = await new Promise<number>(done => pending.push({ id, signal: init!.signal!, done }));
      return { status, ok: status === 200, json: async () => ({ thread: { id, title: "Visible " + id } }) };
    }
    const data = path === "/api/device-control/targets" ? { targets: [], localComputerId: "desk" }
      : { controllers, items: [{ ...row }], recording: { enabled: true }, nextCursor: null };
    return { ok: true, json: async () => ({ code: 0, data }) };
  });
  const tick = () => new Promise<void>(resolve => setImmediate(resolve));
  await tick();
  await view.model.loadDirectory();
  return { ...view, tick, row, pending, ids: () => pending.map(read => read.id) };
}

test("the controller picker reads visible options only and stops on revoked thread access without hiding actions", async t => {
  const { model, show, showOptions, tick, row, pending, ids } = await mountControllerHistory(t);
  model.controllerPickerOpen.value = true;
  await tick();
  assert.deepEqual(ids(), []);
  showOptions([0, 1, 2, 3], true);
  await tick();
  assert.deepEqual(ids(), ["task-0", "task-1"]);
  pending[0].done(200);
  await tick();
  assert.deepEqual(ids(), ["task-0", "task-1", "task-2"]);
  assert.equal(model.controllerAgent(row, "desk"), "Visible task-0");
  pending[1].done(403);
  await tick();
  assert.ok(pending[2].signal.aborted);
  pending[2].done(200);
  showOptions([4, 5, 6], true);
  show([0], true);
  await tick();
  assert.equal(model.result.value.items.length, 1);
  assert.equal(model.sessionTitles.value.size, 0);
  assert.equal(pending.length, 3);
  model.controllerPickerOpen.value = false;
  await tick();
  model.refresh();
  await tick();
  assert.deepEqual(ids(), ["task-0", "task-1", "task-2", "task-0"]);
  pending[3].done(200);
  await tick();
  assert.equal(model.controllerAgent(row, "desk"), "Visible task-0");
});

test("a failed title waits for refresh and a reused row cannot request its previous session", async t => {
  const { model, show, updateRow, tick, row, pending, ids } = await mountControllerHistory(t);
  const old = model.result.value.items[0];
  show([0], true);
  await tick();
  row.sessionId = "new";
  await model.load();
  updateRow(0, old);
  await tick();
  assert.deepEqual(ids(), ["task-0", "new"]);
  assert.ok(pending[0].signal.aborted);
  pending[0].done(403);
  pending[1].done(503);
  await tick();
  show([0], false);
  await tick();
  show([0], true);
  await tick();
  assert.deepEqual(ids(), ["task-0", "new"]);
  model.refresh();
  await tick();
  assert.deepEqual(ids(), ["task-0", "new", "new"]);
  pending[2].done(200);
  await tick();
  assert.equal(model.controllerAgent(model.result.value.items[0], "desk"), "Visible new");
});

test("closing the controller list retires only lookups not shared by the visible table", async t => {
  const { model, show, showOptions, tick, pending, ids } = await mountControllerHistory(t);
  show([0], true);
  model.controllerPickerOpen.value = true;
  showOptions([0, 1, 2], true);
  await tick();
  assert.deepEqual(ids(), ["task-0", "task-1"]);
  model.controllerPickerOpen.value = false;
  await tick();
  assert.ok(!pending[0].signal.aborted && pending[1].signal.aborted);
  pending[1].done(401);
  pending[0].done(200);
  await tick();
  assert.equal(model.sessionTitles.value.size, 1);
  assert.equal(pending.length, 2);
});
