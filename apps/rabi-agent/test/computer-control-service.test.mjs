import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { ComputerControlService } from "../lib/computer-control-service.mjs";
import { DEFAULT_COMPUTER_SETTINGS } from "../lib/computer-control-contract.mjs";
import { normalizeComputerCaptureSpec } from "../lib/interactive-protocol.mjs";

class NativeFixture extends EventEmitter {
  calls = [];
  closed = false;
  async request(action, body) {
    this.calls.push({ action, body });
    if (action === "control.begin") return { visible: true, hotkey: { registered: false, error: "fixture does not register OS shortcuts" },
      ...(body.webDesktop ? { webLiveInput: true, sharedWebInput: true } : {}) };
    if (action === "input.execute") return this.inject ? this.inject(body) : { state: "injected", injectedEvents: body.actions.length * 2, completedActions: body.actions.length, results: body.actions.map((_, index) => ({ index, state: "injected", injectedEvents: 2 })), releaseState: "released", returnState: { state: "restored", keys: "restored", cursor: "restored", foreground: "restored" } };
    if (action === "annotation.track.start") return { trackingId: body.trackingId, state: "tracking", targets: body.targets, objects: [] };
    if (action === "annotation.track.stop") return { trackingId: body.trackingId, state: "stopped" };
    if (action === "screen.capture") return this.capture ? this.capture(body) : { frameId: "fixture-frame", data: "fixture", source: body.source };
    if (action === "screen.wait" && this.wait) return this.wait(body);
    return { state: "completed", releaseState: "released" };
  }
  async close() { this.closed = true; }
}
function fixture(options = {}) {
  const native = new NativeFixture();
  const settings = structuredClone(DEFAULT_COMPUTER_SETTINGS);
  const context = { sourceId: "trusted-connection-A", sourceLabel: "Fixture", getSettings: () => settings };
  const owner = new ComputerControlService({ native, instanceId: "fixture-computer", ...options });
  return { native, settings, context, owner };
}
const request = (action, extra = {}) => ({ action, requestId: randomUUID(), ...extra });

test("a browser desktop and two Agents share the foreground queue with independent receipts", async () => {
  const f = fixture();
  const browser = { ...f.context, sourceId: "webgui:browser", sourceLabel: "WebGUI" };
  const secondAgent = { ...f.context, sourceId: "trusted-connection-B" };
  const opened = await f.owner.execute(request("control.begin"), browser);
  const webBatch = request("input.execute", { controlSessionId: opened.controlSessionId, actions: [{ type: "key", keys: ["A"] }] });
  const agentBatch = request("input.perform", { actions: [{ type: "key", keys: ["B"] }] });
  const secondBatch = request("input.perform", { actions: [{ type: "key", keys: ["C"] }] });
  try {
    const results = await Promise.all([
      f.owner.execute(webBatch, browser), f.owner.execute(agentBatch, f.context), f.owner.execute(secondBatch, secondAgent)
    ]);
    assert.deepEqual(results.map(result => result.state), ["injected", "injected", "injected"]);
    const batches = f.native.calls.filter(call => call.action === "input.execute");
    assert.deepEqual(batches.map(call => call.body.requestId), [webBatch.requestId, agentBatch.requestId, secondBatch.requestId]);
    assert.deepEqual(batches.map(call => call.body.sharedWithBrowser), [undefined, true, true]);
    assert.ok(batches.every(call => call.body.controlSessionId === opened.controlSessionId));
    assert.equal(results[1].controlSessionId, undefined);
    assert.equal(results[1].sharedControlSessionId, undefined);
    await assert.rejects(f.owner.execute({ ...agentBatch }, secondAgent), /different content or source/);
    assert.equal((await f.owner.execute({ action: "control.status", controlSessionId: opened.controlSessionId })).state, "active");
    assert.equal(f.native.calls.some(call => call.action === "control.end"), false);
    await assert.rejects(f.owner.execute(request("input.perform", { inputMode: "exclusive", actions: agentBatch.actions }), f.context), /already has a control source/);

    f.native.inject = async () => ({ state: "yielded", reason: "web-user-input-held", completedActions: 0 });
    const yielded = await f.owner.execute(request("input.perform", { actions: agentBatch.actions }), f.context);
    assert.equal(yielded.state, "cancelled");
    assert.equal(yielded.reason, "web-user-input-held");
    assert.equal((await f.owner.execute({ action: "control.status", controlSessionId: opened.controlSessionId })).state, "active");
  } finally {
    await f.owner.stop();
  }
});

test("an Agent can observe the result of shared input without ending the browser's control lease", async () => {
  const f = fixture();
  const browser = { ...f.context, sourceId: "webgui:browser" };
  const source = { kind: "virtual", frameId: "frame-before", imageItemId: "image-before" };
  f.native.wait = () => ({ state: "changed", capture: { frameId: "frame-after" } });
  const opened = await f.owner.execute(request("control.begin"), browser);
  const batch = () => request("input.perform", {
    actions: [{ type: "key", keys: ["A"] }], source, captureAfter: { waitMs: 200 }
  });
  try {
    const result = await f.owner.execute(batch(), f.context);
    assert.equal(result.state, "injected");
    assert.deepEqual(result.capture, { frameId: "frame-after" });
    const waits = f.native.calls.filter(call => call.action === "screen.wait");
    assert.equal(waits.length, 1);
    assert.deepEqual(waits[0].body.source, source);
    assert.equal((await f.owner.execute({ action: "control.status", controlSessionId: opened.controlSessionId })).state, "active");
    assert.equal(f.native.calls.some(call => call.action === "control.end"), false);

    f.native.inject = () => ({ state: "injected", completedActions: 1, releaseState: "uncertain" });
    const uncertain = await f.owner.execute(batch(), f.context);
    assert.equal(uncertain.capture.state, "unavailable");
    assert.equal(f.native.calls.filter(call => call.action === "screen.wait").length, 1);
  } finally {
    await f.owner.stop();
  }
});

test("opening a browser waits for the preceding short Agent batch to release", async () => {
  const f = fixture();
  const browser = { ...f.context, sourceId: "webgui:browser", sourceLabel: "WebGUI" };
  let entered, finish;
  const admitted = new Promise(resolve => { entered = resolve; });
  f.native.inject = () => new Promise(resolve => { finish = resolve; entered(); });
  const batch = f.owner.execute(request("input.perform", { actions: [{ type: "key", keys: ["A"] }] }), f.context);
  await admitted;
  try {
    const opening = f.owner.execute(request("control.begin"), browser);
    assert.equal(f.native.calls.filter(call => call.action === "control.begin").length, 1);
    finish({ state: "injected", completedActions: 1 });
    const [, opened] = await Promise.all([batch, opening]);
    assert.equal(opened.state, "active");
    assert.deepEqual(f.native.calls.filter(call => ["control.begin", "input.execute", "control.end"].includes(call.action))
      .map(call => call.action), ["control.begin", "input.execute", "control.end", "control.begin"]);
  } finally {
    await f.owner.stop();
  }
});

test("a stale Agent batch releases its lease before returning a fresh observation and keeps its original receipt", async () => {
  const f = fixture();
  const observationScope = { scope: "region", displayId: "fixture-display", region: { x: 8, y: 9, width: 50, height: 40 } };
  const source = { frameId: "frame-before", imageItemId: "image-before" };
  const batch = request("input.perform", { source, actions: [{ type: "click", x: 12, y: 16 }] });
  f.native.inject = () => ({ state: "failed", errorCode: "COMPUTER_INPUT_SOURCE_STALE", completedActions: 0,
    releaseState: "released", observationScope });
  f.native.capture = body => {
    assert.equal(f.native.calls.at(-2).action, "control.end");
    assert.deepEqual(body.captureSpec, observationScope);
    return { frameId: "frame-after", data: "fixture" };
  };
  try {
    const result = await f.owner.execute(batch, f.context);
    assert.equal(result.state, "failed");
    assert.equal(result.errorCode, "COMPUTER_INPUT_SOURCE_STALE");
    assert.equal(result.completedActions, 0);
    assert.equal(result.controlCleanup.state, "ended");
    assert.equal(result.capture.frameId, "frame-after");
    assert.equal(result.observationScope, undefined);
    const duplicate = await f.owner.execute(batch, f.context);
    assert.equal(duplicate.capture.state, "not-retained");
    const injections = f.native.calls.filter(call => call.action === "input.execute");
    assert.equal(injections.length, 1);
    assert.equal(injections[0].body.requireFreshSource, true);
    assert.equal(f.native.calls.filter(call => call.action === "screen.capture").length, 1);
  } finally {
    await f.owner.stop();
  }
});

test("stale recovery does not broaden an unknown frame scope or capture while cleanup is uncertain", async () => {
  const f = fixture();
  const body = { source: { frameId: "frame-before", imageItemId: "image-before" }, actions: [{ type: "click", x: 12, y: 16 }] };
  const nativeRequest = f.native.request.bind(f.native);
  f.native.request = async (action, params) => {
    if (action === "control.end" && f.failCleanup) throw Error("control release uncertain");
    return nativeRequest(action, params);
  };
  const stale = { state: "failed", errorCode: "COMPUTER_INPUT_SOURCE_STALE", completedActions: 0, releaseState: "released" };
  try {
    f.native.inject = () => stale;
    const unknownScope = await f.owner.execute(request("input.perform", body), f.context);
    assert.equal(unknownScope.capture.state, "unavailable");
    f.failCleanup = true;
    f.native.inject = () => ({ ...stale, observationScope: { scope: "virtual" } });
    const uncertain = await f.owner.execute(request("input.perform", body), f.context);
    assert.equal(uncertain.controlCleanup.state, "uncertain");
    assert.equal(uncertain.capture.state, "unavailable");
    assert.equal(f.native.calls.some(call => call.action === "screen.capture"), false);
  } finally {
    f.failCleanup = false;
    await f.owner.stop();
  }
});

test("an Agent task stop cancels only its shared browser batch", async () => {
  const f = fixture();
  const browser = { ...f.context, sourceId: "webgui:browser" };
  const agent = { ...f.context, taskId: "agent-task" };
  const opened = await f.owner.execute(request("control.begin"), browser);
  let entered, finish;
  const admitted = new Promise(resolve => { entered = resolve; });
  f.native.inject = () => new Promise(resolve => { finish = resolve; entered(); });
  const nativeRequest = f.native.request.bind(f.native);
  f.native.request = async (action, body) => {
    if (action === "input.cancel") finish({ state: "cancelled", completedActions: 0 });
    return nativeRequest(action, body);
  };
  const input = request("input.perform", { actions: [{ type: "key", keys: ["A"] }] });
  const batch = f.owner.execute(input, agent);
  await admitted;
  try {
    await f.owner.endTask(agent.taskId, agent.sourceId);
    assert.equal((await batch).state, "cancelled");
    const cancel = f.native.calls.find(call => call.action === "input.cancel");
    assert.deepEqual(cancel.body, { requestId: input.requestId, controlSessionId: opened.controlSessionId });
    assert.equal((await f.owner.execute({ action: "control.status", controlSessionId: opened.controlSessionId })).state, "active");
    assert.equal(f.native.calls.some(call => call.action === "control.end"), false);
  } finally {
    await f.owner.stop();
  }
});

test("one control intent joins concurrent same-ID requests and returns the ended original session", async () => {
  const f = fixture();
  const begin = request("control.begin");
  const [a, b] = await Promise.all([f.owner.execute(begin, f.context), f.owner.execute(begin, f.context)]);
  assert.equal(a.controlSessionId, b.controlSessionId);
  assert.equal(f.native.calls.filter(call => call.action === "control.begin").length, 1);
  await assert.rejects(f.owner.execute({ ...begin, captureAfter: true }, f.context), /different content/);
  await assert.rejects(f.owner.execute(request("control.begin"), { ...f.context, sourceId: "connection-B" }), /control source/);
  await f.owner.execute({ action: "control.end", controlSessionId: a.controlSessionId }, f.context);
  assert.equal((await f.owner.execute(begin, f.context)).state, "ended");
  await f.owner.stop();
});

test("native input needs control and same-ID batches inject each accepted action only once", async () => {
  const f = fixture();
  await assert.rejects(f.owner.execute(request("input.execute", { controlSessionId: "none", actions: [{ type: "text", text: "中文" }] }), f.context), /Enter control/);
  const control = await f.owner.execute(request("control.begin"), f.context);
  const batch = request("input.execute", { controlSessionId: control.controlSessionId, actions: [{ type: "move", x: -10, y: 40 }, { type: "text", text: "中文\n!" }, { type: "key", keys: ["Ctrl", "A"] }] });
  const results = await Promise.all([f.owner.execute(batch, f.context), f.owner.execute(batch, f.context)]);
  assert.equal(results[0].state, "injected");
  assert.equal(results[0].completedActions, 3);
  assert.equal(f.native.calls.filter(call => call.action === "input.execute").length, 1);
  assert.deepEqual(f.native.calls.find(call => call.action === "input.execute").body.actions, batch.actions);
  assert.equal(results[0].returnState.state, "restored");
  await f.owner.stop();
});

test("trusted live input disable cancels the native batch through its existing control owner", async () => {
  const f = fixture();
  const control = await f.owner.execute(request("control.begin"), f.context);
  let release, entered;
  const waiting = new Promise(resolve => { entered = resolve; });
  f.native.inject = async () => { entered(); await new Promise(resolve => { release = resolve; }); return { state: "cancelled", completedActions: 1, results: [{ index: 0, state: "injected", injectedEvents: 1 }] }; };
  const pending = f.owner.execute(request("input.execute", { controlSessionId: control.controlSessionId, actions: [{ type: "move", x: 1, y: 2 }, { type: "move", x: 2, y: 3 }] }), f.context);
  await waiting; f.settings.features.input = false; await f.owner.reconcile(f.context); release();
  const result = await pending;
  assert.equal(result.state, "cancelled"); assert.equal(result.completedActions, 1);
  assert.equal(f.native.calls.filter(call => call.action === "input.execute").length, 1);
  assert.equal((await f.owner.execute({ action: "control.status", controlSessionId: control.controlSessionId }, f.context)).state, "ended");
  await f.owner.stop();
});

test("status polling and slow capture do not block input cancellation or renew idle", async () => {
  let now = 0;
  const f = fixture({ now: () => now });
  const control = await f.owner.execute(request("control.begin"), f.context);
  now = 10000;
  assert.equal((await f.owner.execute({ action: "control.status" }, f.context)).remainingMs, 50000);
  let finishCapture;
  f.native.capture = () => new Promise(resolve => { finishCapture = resolve; });
  const capture = f.owner.capture({ action: "screen.capture", background: true }, f.context);
  await new Promise(resolve => setImmediate(resolve));
  await f.owner.execute({ action: "control.end", controlSessionId: control.controlSessionId }, f.context);
  assert.equal(f.owner.controlStatus(control.controlSessionId).state, "ended");
  finishCapture({ frameId: "fixture-frame" }); await capture;
  await f.owner.stop();
});

test("cancel preserves the executed prefix and prevents the remainder of a queued batch", async () => {
  const f = fixture();
  const control = await f.owner.execute(request("control.begin"), f.context);
  let finish;
  f.native.inject = () => new Promise(resolve => { finish = resolve; });
  const batch = request("input.execute", { controlSessionId: control.controlSessionId, actions: [{ type: "text", text: "A" }, { type: "text", text: "B" }] });
  const running = f.owner.execute(batch, f.context);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal((await f.owner.execute({ action: "input.status", requestId: batch.requestId }, f.context)).state, "running");
  await f.owner.execute({ action: "input.cancel", requestId: batch.requestId }, f.context);
  finish({ state: "cancelled", injectedEvents: 2, completedActions: 1, results: [{ index: 0, state: "injected", injectedEvents: 2 }] });
  const result = await running;
  assert.equal(result.state, "cancelled"); assert.equal(result.completedActions, 1);
  assert.equal(f.native.calls.filter(call => call.action === "input.execute").length, 1);
  await f.owner.stop();
});

test("restart preserves a submitted receipt as uncertain and does not replay native effects", async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "rabi-computer-receipt-"));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const f = fixture({ receiptRoot: directory });
  const control = await f.owner.execute(request("control.begin"), f.context);
  f.native.inject = async () => { throw Object.assign(new Error("pipe closed after submission"), { code: "COMPUTER_RESULT_UNCERTAIN", uncertain: true }); };
  const batch = request("input.execute", { controlSessionId: control.controlSessionId, actions: [{ type: "text", text: "once" }] });
  await assert.rejects(f.owner.execute(batch, f.context), /pipe closed/);
  const restored = fixture({ receiptRoot: directory });
  assert.equal((await restored.owner.execute({ action: "input.status", requestId: batch.requestId }, restored.context)).state, "uncertain");
  assert.equal((await restored.owner.execute(batch, restored.context)).state, "uncertain");
  assert.equal(restored.native.calls.filter(call => call.action === "input.execute").length, 0);
  await Promise.all([f.owner.stop(), restored.owner.stop()]);
});

test("static annotations do not enter input control; clear invalidates stale updates", async () => {
  const f = fixture();
  const show = request("annotation.show", { layerId: "fixture-layer", source: { instanceId: "fixture-computer", kind: "desktop", coordinateSpace: "desktop" }, objects: [{ id: "one", type: "text", text: "<script>plain text</script>", bounds: { x: 1, y: 2, width: 3, height: 4 } }], durationMs: null });
  const layer = await f.owner.execute(show, f.context);
  assert.equal(layer.state, "visible"); assert.equal(layer.version, 1);
  assert.equal(f.native.calls.some(call => call.action === "control.begin" || call.action === "input.execute"), false);
  await f.owner.execute({ action: "annotation.clear", layerId: show.layerId }, f.context);
  await assert.rejects(f.owner.execute({ action: "annotation.update", layerId: show.layerId, expectedVersion: 1, objects: [] }, f.context), /cleared or newer/);
  await f.owner.stop();
});

test("tracking starts on request, belongs to its task, and all-layer clear stops its worker", async () => {
  const f = fixture();
  const start = request("annotation.track.start", { layerId: "tracking-layer", source: { frameId: "fixture-frame" }, targets: [{ id: "moving", bounds: { x: 1, y: 1, width: 20, height: 20 } }] });
  assert.equal(f.native.calls.some(call => call.action === "annotation.track.start"), false);
  const tracked = await f.owner.execute(start, { ...f.context, taskId: "task-A" });
  const layers = await f.owner.execute({ action: "annotation.status" }, f.context);
  assert.equal(layers.layers[0].trackingId, tracked.trackingId);
  await f.owner.endTask("task-B"); assert.equal(f.native.calls.some(call => call.action === "annotation.track.stop"), false);
  await f.owner.execute({ action: "annotation.clear" }, f.context);
  assert.equal(f.native.calls.filter(call => call.action === "annotation.track.stop").length, 1);
  assert.equal((await f.owner.execute({ action: "annotation.status" }, f.context)).layers.length, 0);
  await f.owner.stop();
});

test("fixed and tracked shapes merge saved defaults with per-field overrides from each source", async t => {
  const f = fixture();
  t.after(() => f.owner.stop());
  f.settings.annotation.style = {
    color: "#ffe23a", lineWidth: 4, opacity: 1,
    glow: { radius: 5, opacity: 0.25 }, outline: { color: "#000000", width: 2, opacity: 0.75 }
  };
  const preference = structuredClone(f.settings.annotation.style);
  const source = { instanceId: "fixture-computer", kind: "desktop", coordinateSpace: "desktop" };
  const bounds = { x: 50, y: 30, width: 36, height: 24 };
  const circle = { id: "circle", type: "ellipse", bounds, animation: { type: "draw", durationMs: 400 } };
  const fixed = await f.owner.execute(request("annotation.show", { layerId: "first-source", source, objects: [circle], durationMs: null }), f.context);
  assert.equal(fixed.objects[0].style.color, "#ffe23a");
  assert.equal(fixed.objects[0].style.lineWidth, 4);
  const arrow = { id: "arrow", type: "arrow", points: [{ x: 35, y: 78 }, { x: 50, y: 54 }], style: { color: "#408afa" },
    animation: { type: "draw", durationMs: 180, delayMs: 400, holdMs: 150, fadeOutMs: 320 } };
  const tracked = await f.owner.execute(request("annotation.track.start", {
    layerId: "second-source", source, taskId: "second-task",
    targets: [{ ...circle, style: { color: "#fa7268", glow: { opacity: 0 } }, decorations: [arrow] }]
  }), { ...f.context, sourceId: "trusted-connection-B", taskId: "second-task" });
  const target = tracked.targets[0];
  assert.equal(target.style.color, "#fa7268");
  assert.deepEqual(target.style.glow, { radius: 5, opacity: 0 });
  assert.deepEqual(target.style.outline, preference.outline);
  assert.equal(target.decorations[0].style.color, "#408afa");
  assert.deepEqual(target.decorations[0].animation, arrow.animation);
  assert.equal((await f.owner.execute({ action: "annotation.status", layerId: fixed.layerId }, f.context)).objects[0].style.color, "#ffe23a");
  assert.deepEqual(f.settings.annotation.style, preference);
});

test("native annotation unavailability is not reported as visible", async t => {
  const f = fixture();
  t.after(() => f.owner.stop());
  const requestNative = f.native.request.bind(f.native);
  f.native.request = (action, body) => action === "annotation.show" ? { state: "unavailable" } : requestNative(action, body);
  await assert.rejects(f.owner.execute(request("annotation.show", { layerId: "unavailable", source: {}, objects: [] }), f.context),
    { code: "COMPUTER_ANNOTATION_UNAVAILABLE" });
  assert.equal((await f.owner.execute({ action: "annotation.status", layerId: "unavailable" }, f.context)).state, "absent");
});

test("captureAfter records unavailable observation separately from successful input", async () => {
  const f = fixture();
  const control = await f.owner.execute(request("control.begin"), f.context);
  f.settings.features.observation = false;
  const result = await f.owner.execute(request("input.execute", { controlSessionId: control.controlSessionId, actions: [{ type: "text", text: "A" }], captureAfter: true }), f.context);
  assert.equal(result.state, "injected"); assert.equal(result.capture.state, "unavailable");
  await f.owner.stop();
});

test("clear retires an admitted layer before a late native show can repaint it", async () => {
  const f = fixture();
  const original = f.native.request.bind(f.native);
  let showReturned;
  f.native.request = async (action, body) => {
    const result = await original(action, body);
    return action === "annotation.show" ? new Promise(resolve => { showReturned = () => resolve(result); }) : result;
  };
  const pending = f.owner.execute(request("annotation.show", { layerId: "late", source: { coordinateSpace: "desktop" }, objects: [], durationMs: null }), f.context);
  await new Promise(resolve => setImmediate(resolve));
  const cleared = await f.owner.execute({ action: "annotation.clear", layerId: "late" }, f.context);
  assert.equal(cleared.state, "cleared");
  showReturned();
  assert.equal((await pending).state, "cleared");
  assert.deepEqual((await f.owner.execute({ action: "annotation.status" }, f.context)).layers, []);
  const show = f.native.calls.find(call => call.action === "annotation.show");
  const clear = f.native.calls.find(call => call.action === "annotation.clear");
  assert.ok(clear.body.version > show.body.version);
  await f.owner.stop();
});

test("clear cancels an admitted native tracking start and never installs its late worker", async () => {
  const f = fixture(); f.settings.annotation.dynamicEnabled = true;
  const original = f.native.request.bind(f.native); let finish;
  f.native.request = async (action, body) => {
    const result = await original(action, body);
    return action === "annotation.track.start" ? new Promise(resolve => { finish = () => resolve(result); }) : result;
  };
  const pending = f.owner.execute(request("annotation.track.start", { layerId: "late-track", source: { frameId: "fixture" }, targets: [] }), f.context);
  await new Promise(resolve => setImmediate(resolve));
  await f.owner.execute({ action: "annotation.clear", layerId: "late-track" }, f.context);
  finish(); const result = await pending;
  assert.equal(result.state, "stopped");
  assert.equal(f.owner.trackers.size, 0);
  assert.equal(f.owner.activeCount, 0);
  assert.ok(f.native.calls.some(call => call.action === "annotation.track.stop" && call.body.trackingId === result.trackingId));
  await f.owner.stop();
});

test("a previously accepted input receipt remains readable when the feature is subsequently closed", async () => {
  const f = fixture();
  const control = await f.owner.execute(request("control.begin"), f.context);
  const batch = request("input.execute", { controlSessionId: control.controlSessionId, actions: [{ type: "text", text: "once" }] });
  assert.equal((await f.owner.execute(batch, f.context)).state, "injected");
  f.settings.enabled = false; f.settings.features.input = false;
  assert.equal((await f.owner.execute(batch, f.context)).state, "injected");
  assert.equal(f.native.calls.filter(call => call.action === "input.execute").length, 1);
  await f.owner.stop();
});

test("an explicit coordinate source cannot name another target computer", async () => {
  const f = fixture(); const control = await f.owner.execute(request("control.begin"), f.context);
  await assert.rejects(f.owner.execute(request("input.execute", { controlSessionId: control.controlSessionId,
    source: { instanceId: "another-computer", coordinateSpace: "desktop" }, actions: [{ type: "move", x: 1, y: 2 }] }), f.context), /another computer/);
  assert.equal(f.native.calls.filter(call => call.action === "input.execute").length, 0);
  await f.owner.stop();
});

test("status reads and frame positions emit no structural control changes; end and clear are deduplicated", async () => {
  let changes = 0;
  const f = fixture({ onChange: () => { changes++; } });
  const control = await f.owner.execute(request("control.begin"), f.context);
  const beforeReads = changes;
  for (let n = 0; n < 50; n++) await f.owner.execute({ action: "control.status" }, f.context);
  assert.equal(changes, beforeReads);
  f.native.emit("control-ended", { controlSessionId: control.controlSessionId, reason: "user-exit" });
  await Promise.resolve();
  assert.equal(changes, beforeReads + 1);
  f.native.emit("control-ended", { controlSessionId: control.controlSessionId, reason: "user-exit" });
  await Promise.resolve();
  assert.equal(changes, beforeReads + 1);
  const show = request("annotation.show", { layerId: "events", source: { coordinateSpace: "desktop" }, objects: [], durationMs: null });
  await f.owner.execute(show, f.context);
  const beforeClear = changes;
  await f.owner.execute({ action: "annotation.clear", layerId: "events" }, f.context);
  assert.equal(changes, beforeClear + 1);
  await f.owner.execute({ action: "annotation.clear", layerId: "events" }, f.context);
  assert.equal(changes, beforeClear + 1);
  f.settings.annotation.dynamicEnabled = true;
  const tracked = await f.owner.execute(request("annotation.track.start", { layerId: "event-track", source: { frameId: "fixture" }, targets: [{ id: "moving", state: "tracking" }] }), f.context);
  f.native.emit("tracking", { trackingId: tracked.trackingId, state: "tracking", effective: { rateHz: 10, maxAnalysisWidth: 1280 }, targets: [{ id: "moving", state: "tracking", bounds: { x: 1 } }] });
  await Promise.resolve();
  const beforeFrames = changes;
  for (let n = 0; n < 30; n++) f.native.emit("tracking", { trackingId: tracked.trackingId, state: "tracking", effective: { rateHz: 10, maxAnalysisWidth: 1280 }, targets: [{ id: "moving", state: "tracking", bounds: { x: n } }], metrics: { processingMs: n } });
  assert.equal(changes, beforeFrames);
  await f.owner.stop();
});

test("source retirement cancels only already captured queued work and fresh unscoped or new connections remain usable", async () => {
  const f = fixture(); const sourceA = { ...f.context, connectionId: "connection-A" };
  const pending = f.owner.execute(request("control.begin"), sourceA).then(result => ({ result }), error => ({ error }));
  await f.owner.endSource("connection-A");
  assert.equal((await pending).error.code, "COMPUTER_SOURCE_CLOSED");
  assert.equal(f.native.calls.filter(call => call.action === "control.begin").length, 0);
  assert.equal(f.owner.inflight.size, 0);
  const fresh = await f.owner.execute(request("control.begin"), { ...f.context, connectionId: "connection-B" });
  assert.equal(fresh.state, "active");
  await f.owner.execute({ action: "control.end", controlSessionId: fresh.controlSessionId }, f.context);
  assert.equal((await f.owner.execute(request("control.begin"), f.context)).state, "active", "HTTP without a WS scope stays available");
  await f.owner.stop();
});

test("a late old disconnect cannot clear a new source's reused layer ID or control session", async () => {
  const f = fixture();
  const sourceA = { ...f.context, connectionId: "connection-A" }, sourceB = { ...f.context, connectionId: "connection-B" };
  const old = await f.owner.execute(request("control.begin"), sourceA);
  await f.owner.execute(request("annotation.show", { layerId: "reused", source: {}, objects: [], durationMs: null }), sourceA);
  const original = f.native.request.bind(f.native); let finishEnd;
  f.native.request = async (action, body) => {
    const result = await original(action, body);
    return action === "control.end" && body.controlSessionId === old.controlSessionId ? new Promise(resolve => { finishEnd = () => resolve(result); }) : result;
  };
  const disconnect = f.owner.endSource("connection-A");
  await new Promise(resolve => setImmediate(resolve));
  f.native.emit("control-ended", { controlSessionId: old.controlSessionId, reason: "connection-closed" });
  const current = await f.owner.execute(request("control.begin"), sourceB);
  const layer = await f.owner.execute(request("annotation.show", { layerId: "reused", source: {}, objects: [], durationMs: null }), sourceB);
  finishEnd(); await disconnect;
  assert.equal(f.owner.controlStatus().controlSessionId, current.controlSessionId);
  assert.equal(f.owner.controlStatus().state, "active");
  const after = await f.owner.execute({ action: "annotation.status", layerId: "reused" }, sourceB);
  assert.equal(after.state, "visible"); assert.equal(after.version, layer.version);
  await f.owner.stop();
});

test("matching task IDs from another source do not participate in task-end cleanup", async () => {
  const f = fixture(); f.settings.annotation.dynamicEnabled = true;
  const a = { ...f.context, taskId: "shared-task-id", sourceId: "A" }, b = { ...f.context, taskId: "shared-task-id", sourceId: "B" };
  await f.owner.execute(request("annotation.show", { layerId: "A", source: {}, objects: [], durationMs: null }), a);
  await f.owner.execute(request("annotation.show", { layerId: "B", source: {}, objects: [], durationMs: null }), b);
  await f.owner.endTask("shared-task-id", "A");
  const layers = (await f.owner.execute({ action: "annotation.status" }, f.context)).layers;
  assert.deepEqual(layers.map(layer => layer.layerId), ["B"]);
  await f.owner.stop();
});

test("tracking position updates and activeCount never traverse completed receipt or layer history", async () => {
  let changes = 0;
  const f = fixture({ onChange: () => { changes++; } }); f.settings.annotation.dynamicEnabled = true;
  const current = await f.owner.execute(request("annotation.track.start", { layerId: "live", source: { frameId: "fixture" }, targets: [{ id: "one", state: "tracking" }] }), f.context);
  const event = { trackingId: current.trackingId, state: "tracking", effective: { rateHz: 10, maxAnalysisWidth: 1280 }, targets: [{ id: "one", state: "tracking", bounds: { x: 0 } }] };
  f.native.emit("tracking", event); await Promise.resolve();
  for (let index = 0; index < 10000; index++) {
    f.owner.receipts.set(`history-${index}`, { requestId: `history-${index}`, state: "injected" });
    f.owner.layers.set(`history-${index}`, { layerId: `history-${index}`, version: 2, state: "cleared" });
    f.owner.trackers.set(`history-${index}`, { trackingId: `history-${index}`, state: "stopped", stopped: true });
  }
  let traversals = 0; const maps = [f.owner.receipts, f.owner.layers, f.owner.trackers];
  const originals = maps.map(map => map.values);
  maps.forEach(map => { map.values = function () { traversals++; throw new Error("Hot path traversed completed history"); }; });
  try {
    const before = changes;
    for (let index = 0; index < 200; index++) {
      f.native.emit("tracking", { ...event, targets: [{ id: "one", state: "tracking", bounds: { x: index } }], metrics: { processingMs: index } });
      assert.equal(f.owner.activeCount, 2);
    }
    await Promise.resolve();
    assert.equal(changes, before);
    assert.equal(traversals, 0);
    assert.equal((await f.owner.execute({ action: "annotation.status" }, f.context)).layers.length, 1);
  } finally { maps.forEach((map, index) => { map.values = originals[index]; }); await f.owner.stop(); }
});

test("bad settings do not block original state, exit or layer cleanup and do not default-enable new work", async () => {
  const f = fixture();
  const control = await f.owner.execute(request("control.begin"), f.context);
  const input = request("input.execute", { controlSessionId: control.controlSessionId, actions: [{ type: "text", text: "before-corruption" }] });
  await f.owner.execute(input, f.context);
  await f.owner.execute(request("annotation.show", { layerId: "bad-settings", source: {}, objects: [], durationMs: null }), f.context);
  const broken = { ...f.context, getSettings: () => { throw new Error("original settings JSON is invalid"); } };
  f.owner.session.context = broken;
  assert.equal((await f.owner.execute({ action: "control.status" }, broken)).state, "active");
  assert.equal((await f.owner.execute({ action: "input.status", requestId: input.requestId }, broken)).state, "injected");
  await f.owner.execute({ action: "annotation.clear", layerId: "bad-settings" }, broken);
  await f.owner.execute({ action: "control.end", controlSessionId: control.controlSessionId }, broken);
  await assert.rejects(f.owner.execute(request("control.begin"), broken), /settings JSON is invalid/);
  assert.equal(f.native.calls.filter(call => call.action === "input.execute").length, 1);
  assert.equal(f.native.calls.filter(call => call.action === "control.begin").length, 1);
  await f.owner.stop();
});

test("a second authenticated source may update an exact layer version without taking its lifecycle ownership", async () => {
  const f = fixture();
  const a = { ...f.context, sourceId: "A", connectionId: "A-connection" }, b = { ...f.context, sourceId: "B", connectionId: "B-connection" };
  const first = await f.owner.execute(request("annotation.show", { layerId: "shared-edit", source: {}, objects: [], durationMs: null }), a);
  const next = await f.owner.execute({ action: "annotation.update", layerId: first.layerId, expectedVersion: first.version, objects: [{ id: "B-edit", type: "text", text: "updated", bounds: { x: 1, y: 2 } }] }, b);
  assert.equal(next.version, 2);
  assert.equal(f.owner.layers.get(first.layerId).sourceId, "A");
  assert.equal(f.owner.layers.get(first.layerId).connectionId, "A-connection");
  await assert.rejects(f.owner.execute({ action: "annotation.update", layerId: first.layerId, expectedVersion: 1, objects: [] }, b), /newer layer/);
  await f.owner.execute({ action: "annotation.clear", layerId: first.layerId }, b);
  await assert.rejects(f.owner.execute({ action: "annotation.update", layerId: first.layerId, expectedVersion: 2, objects: [] }, a), /cleared or newer/);
  await f.owner.stop();
});

test("begin remains starting until native acknowledgment and a failed old request never returns another session", async () => {
  const f = fixture(); f.settings.features.input = false;
  const failed = request("control.begin"); await assert.rejects(f.owner.execute(failed, f.context), /disabled/);
  f.settings.features.input = true;
  const original = f.native.request.bind(f.native); let finish;
  f.native.request = async (action, body, options) => {
    if (action !== "control.begin") return original(action, body);
    return new Promise(resolve => { finish = () => { options?.beforeSend?.(); resolve({ visible: true, state: "active" }); }; });
  };
  const pending = f.owner.execute(request("control.begin"), f.context);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(f.owner.controlStatus().state, "starting");
  finish(); const current = await pending; assert.equal(current.state, "active");
  const replay = await f.owner.execute(failed, f.context);
  assert.equal(replay.state, "failed"); assert.notEqual(replay.controlSessionId, current.controlSessionId);
  await f.owner.stop();
});

test("bad tracking settings do not block input and old receipts still precede disabled settings", async () => {
 const f=fixture();
 f.settings.annotation.tracking.matchThreshold="broken";
 f.settings.performance.memoryBudgetBytes="broken";
 const original=request("control.begin");
 try {
   const control=await f.owner.execute(original,f.context);
   assert.equal(control.state,"active");
   f.settings.enabled=false;
   const duplicate=await f.owner.execute(original,f.context);
   assert.equal(duplicate.controlSessionId,control.controlSessionId);
   const count=f.native.calls.filter(call=>call.action==="control.begin").length;
   await assert.rejects(f.owner.execute(request("control.begin"),f.context),error=>error.code==="COMPUTER_FEATURE_DISABLED");
   assert.equal(f.native.calls.filter(call=>call.action==="control.begin").length,count);
 } finally { await f.owner.stop(); }
});

test("a new definition backend reaches the same target while old WAL retains its original result", async () => {
 const {createComputerSettingsDefinition}=await import("../lib/computer-control-contract.mjs");
 const {COMPUTER_SETTINGS_DEFINITION}=await import("../lib/computer-settings-definition.mjs");
 const source=JSON.parse(JSON.stringify(COMPUTER_SETTINGS_DEFINITION));
 const a=createComputerSettingsDefinition(source,"target-A");
 const bData=structuredClone(source);bData.schema.properties.annotation.properties.backend.enum.push("fixture-backend");bData.schema.properties.annotation.properties.backend.default="fixture-backend";
 const b=createComputerSettingsDefinition(bData,"target-B");
 let selected=a;const raw={annotation:{dynamicEnabled:true}};
 const f=fixture(),context={...f.context,getDefinition:()=>selected,getSettings:()=>raw};
 const original=request("annotation.track.start",{layerId:"definition-A",source:{frameId:"fixture-frame"},targets:[{id:"moving",bounds:{x:1,y:1,width:20,height:20}}]});
 try {
  const first=await f.owner.execute(original,context);
  assert.equal(f.native.calls.find(call=>call.action==="annotation.track.start").body.backend,"kcf");
  selected=b;
  await f.owner.execute({...original,requestId:randomUUID(),layerId:"definition-B"},context);
  assert.equal(f.native.calls.filter(call=>call.action==="annotation.track.start").at(-1).body.backend,"fixture-backend");
  const again=await f.owner.execute(original,context);
  assert.equal(again.trackingId,first.trackingId);
  assert.equal(f.native.calls.filter(call=>call.action==="annotation.track.start").length,2);
  assert.equal(COMPUTER_SETTINGS_DEFINITION.schema.properties.annotation.properties.backend.enum.includes("fixture-backend"),false);
 } finally {await f.owner.stop();}
});

test("one native batch freezes definition A while live input off uses the existing end owner", async () => {
 const {createComputerSettingsDefinition}=await import("../lib/computer-control-contract.mjs");
 const {COMPUTER_SETTINGS_DEFINITION}=await import("../lib/computer-settings-definition.mjs");
 const data=JSON.parse(JSON.stringify(COMPUTER_SETTINGS_DEFINITION)),a=createComputerSettingsDefinition(data,"input-A");
 const beta=structuredClone(data);beta.schema.properties.input.properties.nativeSegmentMs.default=24;
 let selected=a;const raw={features:{input:true}},f=fixture(),context={...f.context,getDefinition:()=>selected,getSettings:()=>raw};
 let entered,release;const firstEntered=new Promise(resolve=>{entered=resolve;});const gate=new Promise(resolve=>{release=resolve;});
 const observations=[];
 f.native.inject=async body=>{observations.push(body.settings.input.nativeSegmentMs);if(observations.length===1){entered();await gate;}return {state:"injected",injectedEvents:2};};
 try {
  const control=await f.owner.execute(request("control.begin"),context);
  const batch=request("input.execute",{controlSessionId:control.controlSessionId,actions:[{type:"text",text:"a"},{type:"text",text:"b"}]});
  const pending=f.owner.execute(batch,context);await firstEntered;selected=createComputerSettingsDefinition(beta,"input-B");release();await pending;
  assert.deepEqual(observations,[16]);
  assert.equal(f.native.calls.findLast(row=>row.action==="input.execute").body.actions.length,2);
  await f.owner.execute(request("input.execute",{controlSessionId:control.controlSessionId,actions:[{type:"text",text:"c"}]}),context);
  assert.equal(observations.at(-1),24);
  let enteredOff,releaseOff;const offEntered=new Promise(resolve=>{enteredOff=resolve;});const offGate=new Promise(resolve=>{releaseOff=resolve;});
  let segments=0;
  f.native.inject=async()=>{segments++;enteredOff();await offGate;return {state:"injected",injectedEvents:2};};
  const offBatch=f.owner.execute(request("input.execute",{controlSessionId:control.controlSessionId,actions:[{type:"text",text:"d"},{type:"text",text:"e"}]}),context);
  await offEntered;raw.features.input=false;await f.owner.reconcile(context);releaseOff();
  await offBatch.catch(error=>{assert.equal(error.code,"COMPUTER_FEATURE_DISABLED");});
  assert.equal(segments,1);
 } finally {await f.owner.stop();}
});

test("explicit input off closes active control despite unrelated invalid control and tracking parameters", async () => {
 const f=fixture();
 const original=request("control.begin");
 try {
  const started=await f.owner.execute(original,f.context);
  f.settings.features.input=false;
  f.settings.control.idleTimeoutSeconds="broken";
  f.settings.annotation.tracking.matchThreshold="broken";
  await f.owner.reconcile(f.context);
  assert.equal((await f.owner.execute({action:"control.status",controlSessionId:started.controlSessionId},f.context)).state,"ended");
  const duplicate=await f.owner.execute(original,f.context);
  assert.equal(duplicate.controlSessionId,started.controlSessionId);
  assert.equal(f.native.calls.filter(row=>row.action==="control.begin").length,1);
  assert.equal(f.native.calls.some(row=>row.action==="settings.patch"&&row.body.patch?.annotation?.tracking?.matchThreshold==="broken"),false);
  assert.equal(f.settings.annotation.tracking.matchThreshold,"broken");
 } finally {await f.owner.stop();}
});
test("active control parameter updates contain only schema-defined control fields", async () => {
 const f=fixture();
 try {
  await f.owner.execute(request("control.begin"),f.context);
  f.settings.control.idleTimeoutSeconds=37;
  f.settings.performance.memoryBudgetBytes="broken";
  f.settings.annotation.tracking.matchThreshold="broken";
  await f.owner.reconcile(f.context);
  const applied=f.native.calls.findLast(row=>row.action==="settings.patch");
  assert.ok(applied);
  assert.equal(applied.body.patch.control.idleTimeoutSeconds,37);
  assert.equal(Object.hasOwn(applied.body.patch,"performance"),false);
  assert.equal(Object.hasOwn(applied.body.patch,"annotation"),false);
 } finally {await f.owner.stop();}
});

test("display enumeration and canonical region requests use the shared native owner", async () => {
  const f = fixture();
  await f.owner.execute({ action: "displays.list" }, f.context);
  assert.equal(f.native.calls.at(-1).action, "displays.list");
  const region = { x: 7, y: 9, width: 320, height: 200 };
  await f.owner.capture({ scope: "region", displayId: "fixture-display", region, observerLabel: "Request body label" }, f.context);
  assert.deepEqual(f.native.calls.at(-1).body.captureSpec, { scope: "region", displayId: "fixture-display", region });
  assert.equal(f.native.calls.at(-1).body.observerLabel, f.context.sourceLabel);
  await assert.rejects(f.owner.capture({ scope: "display", displayId: "A", source: { scope: "display", displayId: "B" } }, f.context), error => error.field === "displayId");
  await f.owner.stop();
});

test("native batch capture and return metadata survive receipt persistence without a second capture", async () => {
  const f = fixture(); const control = await f.owner.execute(request("control.begin"), f.context);
  const returnState = { state: "partial", keys: "restored", cursor: "restored", foreground: "partial", reason: "foreground-unavailable" };
  f.native.inject = async body => ({ state: "injected", completedActions: body.actions.length, results: body.actions.map((_,index)=>({index,state:"injected"})), returnState, capture: { state: "unavailable", reason: "encode-budget" } });
  const batch = request("input.execute", { controlSessionId: control.controlSessionId, actions: [{type:"click",x:1,y:2},{type:"text",text:"A"},{type:"key",keys:["Enter"]}], captureAfter: true });
  const result = await f.owner.execute(batch, f.context);
  assert.equal(result.state,"injected");assert.equal(result.completedActions,3);assert.deepEqual(result.returnState,returnState);assert.equal(result.capture.reason,"encode-budget");
  assert.equal(f.native.calls.some(call=>call.action==="screen.capture"),false);
  assert.deepEqual((await f.owner.execute({action:"input.status",requestId:batch.requestId},f.context)).returnState,returnState);
  await f.owner.stop();
});

test("native activity is readable without control and pointer-only frames do not notify", async () => {
  let changes = 0;
  const f = fixture({ onChange: () => changes++ });
  const event = { phase: "capturing", requestId: "capture-1", sourceDisplay: { displayId: "left" }, observedRegion: { x: -1000, y: 0, width: 500, height: 300 } };
  f.native.emit("presentation", event);
  await new Promise(resolve => queueMicrotask(resolve));
  assert.equal(changes, 1);
  const status = await f.owner.execute({ action: "control.status" }, f.context);
  assert.equal(status.state, "absent");
  assert.deepEqual(status.activity, event);
  status.activity.sourceDisplay.displayId = "changed";
  assert.equal(f.owner.controlStatus().activity.sourceDisplay.displayId, "left");
  f.native.emit("presentation", { ...event, pointer: { x: 20, y: 30 }, revision: 2 });
  await new Promise(resolve => queueMicrotask(resolve));
  assert.equal(changes, 1);
  f.native.emit("presentation", { ...event, phase: "returned", returnState: { state: "yielded" } });
  await new Promise(resolve => queueMicrotask(resolve));
  assert.equal(changes, 2);
  assert.equal(f.owner.controlStatus().activity.returnState.state, "yielded");
  f.native.emit("closed");
  assert.equal(f.owner.controlStatus().activity.phase, "failed");
  assert.equal(f.owner.controlStatus().activity.returnState, undefined);
  f.native.emit("retired");
  assert.equal(f.owner.controlStatus().activity, undefined);
  await f.owner.stop();
});

test("native observation and detached input status survive without a foreground session", async () => {
  const f = fixture();
  const watching = { id: "capture", mode: "observation", phase: "prepared", label: "看图会话" };
  const background = { id: "original-batch", mode: "background", phase: "operating", label: "后台会话", windowTitle: "窗口" };
  f.native.emit("presentation", { phase: null, activities: [watching, {
    ...background, stopAction: { action: "input.detached.cancel", requestId: "original-batch" }
  }] });
  assert.deepEqual(f.owner.controlStatus().activity.activities, [
    { ...watching, windowTitle: undefined, canStop: false }, { ...background, canStop: true }
  ]);
  f.native.emit("presentation", { phase: null, activities: [watching] });
  assert.equal(f.owner.controlStatus().activity.activities[0].label, watching.label);
  f.native.emit("presentation", { phase: null, activities: [] });
  assert.equal(f.owner.controlStatus().activity, undefined);
  await f.owner.stop();
});

test("window preview points survive independently of foreground activity and clear precisely", async () => {
  const f = fixture();
  const point = { id: "session-a", label: "会话甲", windowId: "2a", receiverId: "2b", pid: 7, clientRevision: "layout", x: 55, y: 9, space: "window-client" };
  const second = { ...point, id: "session-b", label: "会话乙", x: 14 };
  f.native.emit("presentation", { phase: null, activities: [], windowPointers: [point, second] });
  assert.deepEqual(f.owner.controlStatus().activity.windowPointers, [point, second]);
  f.native.emit("presentation", { phase: null, activities: [], windowPointers: [second] });
  assert.deepEqual(f.owner.controlStatus().activity.windowPointers, [second]);
  f.native.emit("presentation", { phase: null, activities: [], windowPointers: [] });
  assert.equal(f.owner.controlStatus().activity, undefined);
  await f.owner.stop();
});


const captureAfterCases = [
  { name: "flat region", input: { scope: "region", displayId: "display-two", layoutRevision: "original-layout", region: { x: 3, y: 4, width: 100, height: 80 }, maxWidth: 640 }, expected: { scope: "region", displayId: "display-two", layoutRevision: "original-layout", region: { x: 3, y: 4, width: 100, height: 80 } }, maxWidth: 640 },
  { name: "captureSpec display", input: { captureSpec: { scope: "display", displayId: "display-two" } }, expected: { scope: "display", displayId: "display-two" } },
  { name: "flat window", input: { windowId: "a1", pid: 42, maxWidth: 512 }, expected: { scope: "window", windowId: "a1", pid: 42 }, maxWidth: 512 },
  { name: "legacy source window", input: { source: { kind: "window", windowId: "a1", pid: 42, coordinateSpace: "desktop" } }, expected: { scope: "window", windowId: "a1", pid: 42 } },
];
for (const scenario of captureAfterCases) {
  test(`control begin captureAfter preserves ${scenario.name}`, async () => {
    const f = fixture();
    try {
      const result = await f.owner.execute(request("control.begin", { captureAfter: true, ...scenario.input }), f.context);
      assert.equal(result.capture.frameId, "fixture-frame");
      const capture = f.native.calls.find(call => call.action === "screen.capture");
      assert.deepEqual(normalizeComputerCaptureSpec(capture.body), scenario.expected);
      assert.equal(capture.body.maxWidth, scenario.maxWidth);
      assert.equal(capture.body.requestId, undefined);
      assert.equal(capture.body.action, undefined);
    } finally {
      await f.owner.stop();
    }
  });
}

const agent = (id, fixture) => ({ ...fixture.context, sourceId: "agent:" + id, taskId: id, agentType: "codex", connectionId: "connection:" + id });
const batch = () => request("input.perform", { actions: [{ type: "key", keys: ["A"] }, { type: "key", keys: ["B"] }] });

test("Agent groups and individual exit survive concurrent WebGUI use", async () => {
  const f = fixture(), a = agent("a", f), b = agent("b", f);
  const browser = { ...f.context, sourceId: "webgui:test" };
  const opened = await f.owner.execute(request("control.begin"), browser);
  const first = await f.owner.execute(batch(), a);
  const second = await f.owner.execute(batch(), b);
  assert.notEqual(first.controlSessionId, second.controlSessionId);
  assert.notEqual(first.controlSessionId, opened.controlSessionId);
  f.native.emit("control-ended", {controlSessionId: first.controlSessionId, reason: "user-exit"});
  await assert.rejects(f.owner.execute(batch(), a), {code:"COMPUTER_USER_EXITED"});
  assert.equal((await f.owner.execute(batch(), b)).controlSessionId, second.controlSessionId);
  await f.owner.execute({ action:"control.end", controlSessionId:second.controlSessionId }, b);
  assert.equal(f.owner.controlStatus(opened.controlSessionId).state, "active");
  await f.owner.execute({ action:"control.end", controlSessionId:opened.controlSessionId }, browser);
});

test("native feedback is authorized per operation and never needs a follow-up screenshot", async () => {
  const f = fixture(), a = agent("feedback", f);
  const native = f.native.request.bind(f.native);
  f.native.request = async (action, body) => {
    const result = await native(action, body);
    if (body.agentFeedback || body.agentSampling) result.capture = { mimeType: "image/jpeg", data: "abc", samples: { atMs: [0, 48] } };
    return result;
  };
  for (const action of ["input.background","windows.activate","input.gamepad"]) {
    const req = request(action, { windowId:"fixture", pid:5, actions:[{type:"move",x:1,y:2}] });
    const result = await f.owner.execute(req, a);
    assert.equal(result.capture.data, "abc");
    const feedback = f.native.calls.find(call => call.action === action).body.agentFeedback;
    assert.equal(feedback.action, action === "input.background" ? "screen.capture.background" : "screen.capture");
    assert.equal(feedback.agentSampling, "fast");
    assert.equal((await f.owner.execute(req, a)).capture.state, "not-retained");
  }
  await f.owner.execute({ ...batch(), captureAfter:false }, a);
  assert.equal(f.native.calls.find(call => call.action === "input.execute").body.agentSampling, undefined);
  assert.equal(f.native.calls.some(call => call.action.startsWith("screen.capture")), false);
  await f.owner.execute({action:"control.end"}, a);
});

test("Agents share a desktop, release batch input and get fresh frames without separate capture calls", async () => {
  const f = fixture(), a = agent("a", f), b = agent("b", f);
  let running = false, frames = 0;
  f.native.inject = async body => {
    assert.equal(running, false);
    running = true;
    await new Promise(resolve => setImmediate(resolve));
    running = false;
    return { state: "injected", releaseState: "released", completedActions: 2,
      ...(body.captureAfter && { capture: { frameId: ++frames, data: "image" } }) };
  };
  const first = batch();
  const [one, two] = await Promise.all([f.owner.execute(first, a), f.owner.execute(batch(), b)]);
  assert.notEqual(one.controlSessionId, two.controlSessionId);
  assert.deepEqual([one.capture.frameId, two.capture.frameId], [1, 2]);
  assert.equal(f.owner.controlStatus().participantCount, 2);
  assert.deepEqual(f.native.calls.map(x => x.action).filter(x => x !== "control.presentation.update"), ["control.begin", "input.execute", "input.execute"]);
  assert.ok(f.native.calls.filter(x => x.action !== "control.presentation.update").every(x => x.body.inputMode === "shared"));
  assert.equal((await f.owner.execute(first, a)).capture.state, "not-retained");
  const controlSessionId = one.controlSessionId;
  await f.owner.execute({ action: "control.end", controlSessionId }, a);
  await assert.rejects(f.owner.execute({ ...batch(), action: "input.execute", controlSessionId }, a), { code: "COMPUTER_CONTROL_NOT_ACTIVE" });
  assert.equal(f.owner.controlStatus().participantCount, 1);
  const next = await f.owner.execute({ ...batch(), captureAfter: false }, b);
  assert.equal(next.controlSessionId, two.controlSessionId);
  assert.equal(next.capture, undefined);
  assert.equal(frames, 2);
  await f.owner.endTask(b.taskId, b.sourceId);
  assert.equal(f.owner.controlStatus(controlSessionId).state, "ended");
});

test("only explicit user exit pauses auto-entry for 30 seconds, manual re-entry is per Agent", async () => {
  for (const reason of ["user-shortcut", "user-exit", "local-stop"]) {
    let now = 10;
    const f = fixture({ now: () => now }), a = agent("a", f), b = agent("b", f);
    const opened = await f.owner.execute(request("control.begin"), a);
    assert.equal(opened.capture.frameId, "fixture-frame");
    f.native.emit("control-ended", { controlSessionId: opened.controlSessionId, reason });
    const before = f.native.calls.length;
    for (const action of ["input.perform", "input.execute", "windows.activate", "input.background", "input.gamepad"]) {
      await assert.rejects(f.owner.execute({ ...batch(), action, controlSessionId: opened.controlSessionId }, a),
        { code: "COMPUTER_USER_EXITED", message: /用户退出了你的设备操控/, remainingMs: 30000, nextAction: "control.begin" });
    }
    assert.equal(f.native.calls.length, before);
    const manual = await f.owner.execute(request("control.begin"), b);
    assert.notEqual(manual.controlSessionId, opened.controlSessionId);
    assert.equal((await f.owner.execute(batch(), b)).controlSessionId, manual.controlSessionId);
    now += 29999;
    await assert.rejects(f.owner.execute(batch(), a), { code: "COMPUTER_USER_EXITED", remainingMs: 1 });
    now++;
    assert.notEqual((await f.owner.execute(batch(), a)).controlSessionId, manual.controlSessionId);
    f.native.emit("control-ended", { controlSessionId: manual.controlSessionId, reason: "idle" });
    assert.notEqual((await f.owner.execute(batch(), b)).controlSessionId, manual.controlSessionId);
  }
});

test("user exit invalidates queued input even when a task reopens the desktop", async () => {
  const f = fixture(), a = agent("a", f);
  const {controlSessionId} = await f.owner.execute(request("control.begin"), a);
  let resume;
  f.owner.inputQueue = new Promise(resolve => { resume = resolve; });
  const queued = f.owner.execute(batch(), a);
  await new Promise(resolve => setImmediate(resolve));
  f.native.emit("control-ended", {controlSessionId, reason:"user-exit"});
  resume();
  await assert.rejects(queued, {code:"COMPUTER_USER_EXITED"});
  assert.equal(f.native.calls.filter(x => x.action === "input.execute").length, 0);
});

test("an Agent stream does not renew idle, leak to another participant or survive exit", async () => {
  let stopped;
  const f = fixture({startMp4: async (_, fps, signal) => { stopped = signal; return {read: async () => Buffer.from("chunk")}; }});
  const a = agent("a", f), b = agent("b", f);
  const {controlSessionId} = await f.owner.execute(request("control.begin", { captureAfter: false }), a);
  await f.owner.execute(batch(), b);
  f.native.capture = () => ({ width: 320, height: 240, rawBounds: {x:0,y:0,width:320,height:240}, source: {kind:"desktop"} });
  const streamId = randomUUID();
  const call = (context, action) => f.owner.capture({action:"screen.capture",controlSessionId,desktopStream:{action,streamId,sequence:0,fps:10}},context);
  assert.equal((await call(a,"open")).state,"streaming");
  await assert.rejects(call(b,"read"), {code:"COMPUTER_CONTROL_NOT_ACTIVE"});
  assert.equal((await call(a,"read")).state,"chunk");
  assert.equal(f.native.calls.some(x=>x.action==="control.activity"),false);
  f.native.emit("control-ended", {controlSessionId,reason:"idle"});
  assert.equal(stopped.aborted,true);
});

test("Agent exit only closes that Agent's recording and cooldown; explicit begin overrides it", async () => {
  let now = 0;
  const recordings = [], released = [];
  const f = fixture({ now: () => now, startRecording: async () => {
    const recordingId = randomUUID();
    recordings.push(recordingId);
    return { evidence: { recordingId, coverage: "recording" }, release() { released.push(recordingId); } };
  }});
  const a = agent("a", f), b = agent("b", f);
  const first = await f.owner.execute(batch(), a);
  now = 10000;
  const other = await f.owner.execute(batch(), b);
  assert.equal(f.owner.controlStatus(first.controlSessionId).remainingMs, 50000);
  assert.equal(f.owner.controlStatus(other.controlSessionId).remainingMs, 60000);
  f.native.emit("control-ended", { controlSessionId: first.controlSessionId, reason: "user-exit" });
  assert.deepEqual(released, [first.recording.recordingId]);
  await assert.rejects(f.owner.execute(batch(), a), {code:"COMPUTER_USER_EXITED"});
  assert.equal((await f.owner.execute(batch(), b)).recording.recordingId, other.recording.recordingId);
  assert.equal(recordings.length, 2);
  const opened = await f.owner.execute(request("control.begin"), a);
  assert.notEqual(opened.controlSessionId, first.controlSessionId);
  assert.equal((await f.owner.execute(batch(), a)).controlSessionId, opened.controlSessionId);
  await f.owner.endSource(a.connectionId);
  assert.equal(f.owner.controlStatus(other.controlSessionId).state,"active");
  await f.owner.stop();
  assert.equal(released.length, 3);
});

test("idle expires each Agent separately without starting user cooldown", async t => {
  t.mock.timers.enable({apis:["setTimeout"]});
  let now = 0;
  const f = fixture({now: () => now}), a = agent("a", f), b = agent("b", f);
  const first = await f.owner.execute(batch(), a);
  now += 30000; t.mock.timers.tick(30000);
  const other = await f.owner.execute(batch(), b);
  now += 30000; t.mock.timers.tick(30000);
  assert.equal(f.owner.controlStatus(first.controlSessionId).state, "ended");
  assert.equal(f.owner.controlStatus(other.controlSessionId).remainingMs, 30000);
  assert.notEqual((await f.owner.execute(batch(), a)).controlSessionId, first.controlSessionId);
  await f.owner.stop();
});

test("only a bounded WebGUI device card capture uses inline observation", async () => {
  const f = fixture();
  const card = { action: "screen.capture", maxWidth: 320 };
  const preview = { ...f.context, sourceId: "webgui:device-card:fixture" };
  try {
    for (const [input, context, inline] of [
      [card, preview, true],
      [card, f.context, false],
      [card, { ...f.context, sourceId: "webgui:desktop" }, false],
      [{ ...card, maxWidth: 640 }, preview, false],
      [{ ...card, scope: "virtual" }, preview, false],
    ]) {
      await f.owner.capture(input, context);
      assert.equal(f.native.calls.at(-1).body.inlineObservation, inline);
    }
    f.settings.features.observation = false;
    await assert.rejects(f.owner.capture(card, { ...f.context, sourceId: "webgui:device-card:fixture", getSettings: () => f.settings }));
  } finally { await f.owner.stop(); }
});
