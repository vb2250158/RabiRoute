import assert from "node:assert/strict";
import fs from "node:fs";
import { createRequire } from "node:module";
import test from "node:test";
import vm from "node:vm";
import { compileScript, parse } from "@vue/compiler-sfc";
import { transformSync } from "esbuild";

test("device history shows screenshots and recordings from the actual operation receipt", async t => {
  const component = new URL("../../src/plugins/io.rabiroute.manager.persona/web/components/PersonaDeviceControlHistory.vue", import.meta.url);
  const require = createRequire(component), vue = require("vue");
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
  const source = fs.readFileSync(component, "utf8");
  const code = transformSync(compileScript(parse(source).descriptor, { id: "device-history-replay" }).content,
    { loader: "ts", format: "cjs" }).code;
  const module = { exports: {} as any };
  vm.runInNewContext(code, { module, exports: module.exports, URLSearchParams, AbortController, URL, console,
    require(name: string) {
      if (name === "vue") return { ...vue, onMounted() {}, onBeforeUnmount() {} };
      if (name.endsWith("personaServiceClient")) return { usePersonaService: () => ({ fetch }) };
      if (name.endsWith("/i18n/index")) return { useI18n: () => ({ t: String }) };
      if (name.endsWith("userFacingError")) return { userFacingError: String };
      if (name.endsWith(".vue") || name.endsWith("managerApi") || name.endsWith("deviceSystem")
        || name.endsWith("computerControlFiles")) return {};
      return require(name);
    }
  });
  const scope = vue.effectScope();
  t.after(() => scope.stop());
  const model = scope.run(() => module.exports.default.setup({ version: 0 }, { expose() {} }));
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
