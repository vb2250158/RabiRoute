import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { copyFile, mkdir, mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { PassThrough, Writable } from "node:stream";
import { pathToFileURL } from "node:url";
import { NativeComputerClient } from "../lib/computer-native-client.mjs";
import { ComputerControlService } from "../lib/computer-control-service.mjs";
import { computerSourceSchema } from "../lib/interactive-protocol.mjs";

function childFixture(onWrite) {
  const child = new EventEmitter(); child.pid = 1; child.stdout = new PassThrough(); child.stderr = new PassThrough();
  child.stdin = new Writable({ write(chunk, _encoding, done) { onWrite?.(String(chunk), child); done(); } });
  child.stdin.once("finish", () => setImmediate(() => child.emit("close", 0)));
  return child;
}

test("a base installation does not start a fallback desktop worker when Remote Controller is omitted", async t => {
  const root = await mkdtemp(path.join(os.tmpdir(), "rabi-without-remote-controller-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const library = path.join(root, "lib");
  await mkdir(library);
  for (const name of ["computer-native-client.mjs", "computer-qt-client.mjs", "computer-image-view.mjs"]) {
    await copyFile(new URL(`../lib/${name}`, import.meta.url), path.join(library, name));
  }
  const { NativeComputerClient: InstalledClient } = await import(pathToFileURL(path.join(library, "computer-native-client.mjs")).href);
  const client = new InstalledClient({ launch: () => assert.fail("no helper should start without the component") });
  assert.equal(client.available, false);
  await assert.rejects(client.request("screen.capture"), { code: "COMPUTER_DESKTOP_COMPONENT_MISSING" });
});

test("native chrome follows the current theme without loading a helper or sharing media and unrelated themes", async () => {
  const frames = [];
  let launched = 0;
  const child = childFixture((line, current) => {
    const message = JSON.parse(line);
    frames.push(message);
    // Original workers acknowledge control.presentation.update even when there is no participant to change.
    current.stdout.write(JSON.stringify({ id: message.id, result: { state: "applied" } }) + "\n");
  });
  const client = new NativeComputerClient({ launch: () => { launched++; return child; } });
  const selected = {
    id: "custom:status-panel", colors: { accent: "#AC4700", surface: "#ffeff0", invalid: "secret" },
    styles: { glassOpacity: 81, cornerRadius: 7 }, wallpaper: "private-wallpaper"
  };
  const snapshot = { theme: selected.id, customThemes: [{ id: "other", colors: { accent: "#333333" } }, selected] };
  await client.setPresentationTheme(snapshot);
  assert.equal(launched, 0);
  await client.request("capabilities");
  assert.equal(launched, 1);
  assert.equal(frames.length, 2);
  assert.deepEqual(frames[0], {
    id: frames[0].id, action: "control.presentation.update",
    presentationTheme: { theme: selected.id, customTheme: {
      id: selected.id, colors: { surface: "#ffeff0", accent: "#ac4700" }, styles: { cornerRadius: 7, glassOpacity: 81 }
    } }
  });
  assert.equal(frames[1].presentationTheme, undefined);
  await client.setPresentationTheme({ theme: selected.id, customTheme: { ...selected, wallpaper: "another" } });
  assert.equal(frames.length, 2);
  selected.colors.accent = "#2855aa";
  await client.setPresentationTheme(snapshot);
  assert.equal(frames[2].presentationTheme.customTheme.colors.accent, "#2855aa");
  await client.setPresentationTheme({ theme: "system" });
  await client.setPresentationTheme({ theme: "system" });
  assert.equal(frames.length, 4);
  assert.deepEqual(frames[3].presentationTheme, { theme: "system" });
  await client.close();
  await client.setPresentationTheme({ theme: "dark" });
  assert.equal(launched, 1);
  assert.equal(frames.length, 4);
});

test("native theme acknowledgement never gates control or changes the selected renderer or active agents", async () => {
  const frames = [];
  const child = childFixture((line, current) => {
    const message = JSON.parse(line);
    frames.push(message);
    if (message.presentationTheme) return;
    current.stdout.write(JSON.stringify({ id: message.id, result: { state: "applied" } }) + "\n");
  });
  const client = new NativeComputerClient({ launch: () => child, getPresentationTheme: () => ({ theme: "dark" }) });
  await client.request("control.presentation.update", { participants: [{ controlSessionId: "agent-fixture" }] });
  assert.equal(frames[0].presentationTheme.theme, "dark");
  assert.equal(frames[0].renderer, undefined);
  assert.equal(frames[1].renderer, "native");
  await client.setPresentationTheme({ theme: "light" });
  assert.equal(frames[2].renderer, undefined);
  assert.equal(frames[2].controlRenderer, undefined);
  assert.deepEqual([...client.agentSessions], ["agent-fixture"]);
  await client.close();
  assert.equal(client.pending.size, 0);
});

test("native correlation ID and action cannot be overwritten by request body fields", async () => {
  let sent;
  const child = childFixture((line, current) => {
    sent = JSON.parse(line);
    setImmediate(() => current.stdout.write(JSON.stringify({ id: sent.id, result: { state: "observed" } }) + "\n"));
  });
  const client = new NativeComputerClient({ launch: () => child });
  assert.equal((await client.request("capabilities", { id: "caller-id", action: "input.execute" })).state, "observed");
  assert.notEqual(sent.id, "caller-id"); assert.equal(sent.action, "capabilities");
  await client.close();
});

test("native process startup failure rejects the pending call immediately and closes its Qt owner", async () => {
  const child = childFixture(); child.pid = undefined;
  const client = new NativeComputerClient({ launch: () => { setImmediate(() => child.emit("error", new Error("fixture executable absent"))); return child; }, timeout: () => 1000 });
  const started = performance.now();
  await assert.rejects(client.request("capabilities"), error => error.code === "COMPUTER_NATIVE_START_FAILED" && !error.uncertain);
  assert.ok(performance.now() - started < 500);
  await client.close();
  let closed = 0;
  const noNative = new NativeComputerClient();
  noNative.qt = { close: async () => { closed++; } };
  await noNative.close(); assert.equal(closed, 1);
});

test("native responses can arrive out of order while a slow capture is pending", async () => {
  const pending = [];
  const child = childFixture(line => pending.push(JSON.parse(line)));
  const client = new NativeComputerClient({ launch: () => child });
  const capture = client.request("screen.capture");
  const ending = client.request("control.end", { controlSessionId: "original" });
  await new Promise(resolve => setImmediate(resolve));
  child.stdout.write(JSON.stringify({ id: pending[1].id, result: { state: "ended" } }) + "\n");
  assert.equal((await ending).state, "ended");
  child.stdout.write(JSON.stringify({ id: pending[0].id, result: { frameId: "old-observation" } }) + "\n");
  assert.equal((await capture).frameId, "old-observation");
  await client.close();
});

test("screen wait cancellation names the original native observation without touching input", async () => {
  const sent = [];
  let admitted;
  const didAdmit = new Promise(resolve => { admitted = resolve; });
  const child = childFixture((line, current) => {
    const request = JSON.parse(line);
    sent.push(request);
    const reply = (id, result) => current.stdout.write(JSON.stringify({ id, result }) + "\n");
    if (request.action === "capabilities") setImmediate(() => reply(request.id, { screenWaitVersion: 1 }));
    if (request.action === "screen.wait") admitted(request.id);
    if (request.action === "screen.wait.cancel") setImmediate(() => {
      reply(request.id, { state: "cancellation-requested" });
      reply(request.captureId, { state: "cancelled" });
    });
  });
  const client = new NativeComputerClient({ launch: () => child });
  try {
    const abort = new AbortController();
    const result = client.request("screen.wait", {}, { signal: abort.signal });
    const nativeId = await didAdmit;
    abort.abort();
    assert.deepEqual(await result, { state: "cancelled" });
    assert.equal(sent[2].captureId, nativeId);
    assert.deepEqual(sent.map(request => request.action), ["capabilities", "screen.wait", "screen.wait.cancel"]);
  } finally {
    await client.close();
  }
});

test("legacy native desktop reports screen wait unavailable before observation admission", async () => {
  const sent = [];
  const child = childFixture((line, current) => {
    const request = JSON.parse(line);
    sent.push(request.action);
    setImmediate(() => current.stdout.write(JSON.stringify({ id: request.id, result: {} }) + "\n"));
  });
  const client = new NativeComputerClient({ launch: () => child });
  try {
    await assert.rejects(client.request("screen.wait"), { code: "COMPUTER_NATIVE_FEATURE_UNSUPPORTED", field: "screenWaitVersion" });
    assert.deepEqual(sent, ["capabilities"]);
  } finally {
    await client.close();
  }
});

test("a control intent cancelled during native capability checks never enters control", async () => {
  const capabilities = Promise.withResolvers();
  const calls = [];
  const child = childFixture((line, current) => {
    const request = JSON.parse(line);
    calls.push(request.action);
    void capabilities.promise.then(() => current.stdout.write(JSON.stringify({ id: request.id, result: { inputBatchVersion: 2 } }) + "\n"));
  });
  const client = new NativeComputerClient({ launch: () => child });
  let cancelled = false;
  const pending = client.request("control.begin", { controlSessionId: "old", inputMode: "shared" }, {
    beforeSend: () => { if (cancelled) throw Object.assign(new Error("Original owner ended"), { code: "COMPUTER_SOURCE_CLOSED" }); }
  });
  cancelled = true; capabilities.resolve();
  await assert.rejects(pending, error => error.code === "COMPUTER_SOURCE_CLOSED");
  assert.deepEqual(calls, ["capabilities"]);
  await client.close();
});

test("chunked screenshot frames and a following control reply keep their original boundaries", async () => {
  const data = "a".repeat(1024 * 1024);
  const child = childFixture((line, current) => {
    const request = JSON.parse(line);
    const response = JSON.stringify({ id: request.id, result: { frameId: "fixture-frame", data } }) + "\n";
    setImmediate(() => { for (let offset = 0; offset < response.length; offset += 4096) current.stdout.write(response.slice(offset, offset + 4096)); });
  });
  const client = new NativeComputerClient({ launch: () => child });
  const result = await client.request("screen.capture");
  assert.equal(result.frameId, "fixture-frame"); assert.equal(result.data.length, data.length);
  await client.close();
});


test("late presentation cannot start Qt after native retirement and final Qt close is joined", async()=>{
  let sent;const child=childFixture(line=>{sent=JSON.parse(line);setImmediate(()=>child.stdout.write(JSON.stringify({id:sent.id,result:{protocolVersion:2}})+'\n'));});
  child.stdin.removeAllListeners('finish');
  const client=new NativeComputerClient({launch:()=>child});let updates=0,closeCalls=0,release;
  const finalQtClose=new Promise(resolve=>{release=resolve;});
  client.qt={update:async()=>{updates++;},close:async()=>{closeCalls++;if(closeCalls>1)await finalQtClose;}};client.qtAvailable=true;
  await client.request('capabilities');let ended=false;const closing=client.close().then(()=>{ended=true;});
  child.stdout.write(JSON.stringify({event:'presentation',data:{revision:1}})+'\n');
  child.emit('close',0);await new Promise(resolve=>setImmediate(resolve));
  assert.equal(updates,0);assert.equal(ended,false);release();await closing;assert.equal(ended,true);
});

test("input timeout cancels the original native request and supplies a native deadline", async () => {
  const sent = [];
  const child = childFixture((line,current) => { const request=JSON.parse(line);if(request.action==="capabilities"){setImmediate(()=>current.stdout.write(JSON.stringify({id:request.id,result:{protocolVersion:2,inputBatchVersion:1,captureSpecVersion:1}})+"\n"));return;}sent.push(request);if(request.action==="input.cancel")setImmediate(()=>current.stdout.write(JSON.stringify({id:request.id,result:{state:"cancelled",workState:"settled"}})+"\n")); });
  const client = new NativeComputerClient({launch:()=>child,timeout:()=>20});
  const started=Date.now();
  await assert.rejects(client.request("input.execute",{requestId:"original-batch",controlSessionId:"original-session",actions:[{type:"move",x:0,y:0}],deadlineUtcMs:1}),error=>error.uncertain&&error.cancellationRequested&&error.requestId==="original-batch");
  assert.ok(sent[0].deadlineUtcMs>=started+15);assert.ok(sent[0].deadlineUtcMs<=Date.now()+20);
  assert.equal(sent[1].action,"input.cancel");assert.equal(sent[1].requestId,"original-batch");assert.equal(sent[1].controlSessionId,"original-session");assert.notEqual(sent[0].id,sent[1].id);
  await new Promise(resolve=>setImmediate(resolve));await client.close();
});

test("Qt stop maps only existing recovery actions and IDs without starting its renderer", async () => {
  const sent=[];const child=childFixture((line,current)=>{const request=JSON.parse(line);sent.push(request);setImmediate(()=>current.stdout.write(JSON.stringify({id:request.id,result:{state:"stopped"}})+"\n"));});
  const client=new NativeComputerClient({launch:()=>child});let startups=0;client.qt={start:async()=>{startups++;},close:async()=>{}};
  client.stopOperation({action:"screen.capture",requestId:"bad"});
  client.stopOperation({action:"input.cancel",requestId:"batch",controlSessionId:"session",unrelated:"ignored"});
  client.stopOperation({action:"input.detached.cancel",requestId:"background",controlSessionId:"unrelated"});
  client.stopOperation({action:"annotation.track.stop",trackingId:"tracker"});
  await new Promise(resolve=>setImmediate(resolve));assert.equal(startups,0);assert.deepEqual(sent.map(item=>item.action),["input.cancel","input.detached.cancel","annotation.track.stop"]);assert.equal(sent[0].unrelated,undefined);
  assert.equal(sent[1].requestId,"background");assert.equal(sent[1].controlSessionId,undefined);
  await client.close();
});

test("unsupported native selectors and batches fail before executing instead of being ignored", async () => {
  const sent=[];
  const child=childFixture((line,current)=>{const request=JSON.parse(line);sent.push(request);setImmediate(()=>current.stdout.write(JSON.stringify({id:request.id,result:{protocolVersion:2}})+"\n"));});
  const client=new NativeComputerClient({launch:()=>child});
  await assert.rejects(client.request("input.execute",{actions:[{type:"text",text:"A"}]}),error=>error.code==="COMPUTER_NATIVE_FEATURE_UNSUPPORTED"&&error.field==="inputBatchVersion");
  await assert.rejects(client.request("screen.capture",{captureSpec:{scope:"region",displayId:"A",region:{x:0,y:0,width:2,height:2}}}),error=>error.code==="COMPUTER_NATIVE_FEATURE_UNSUPPORTED"&&error.field==="captureSpecVersion");
  await assert.rejects(client.request("displays.list"),error=>error.code==="COMPUTER_NATIVE_FEATURE_UNSUPPORTED");
  assert.deepEqual(sent.map(item=>item.action),["capabilities"]);await client.close();
});

test("held and shared input needs the native version that owns both features", async () => {
  for (const version of [1, 2]) {
    const sent = [];
    const child = childFixture((line, current) => {
      const request = JSON.parse(line); sent.push(request);
      const result = request.action === "capabilities" ? { inputBatchVersion: version } : { state: "completed" };
      setImmediate(() => current.stdout.write(JSON.stringify({ id: request.id, result }) + "\n"));
    });
    const client = new NativeComputerClient({ launch: () => child });
    try {
      await client.request("input.execute", { actions: [{ type: "move", x: 1, y: 2 }] });
      const shared = { inputMode: "shared" };
      const held = { actions: [{ type: "press", x: 1, y: 2 }, { type: "wait", durationMs: 10 }, { type: "release" }] };
      if (version === 1) {
        await assert.rejects(client.request("control.begin", shared), { code: "COMPUTER_NATIVE_FEATURE_UNSUPPORTED", field: "inputBatchVersion" });
        await assert.rejects(client.request("input.execute", held), { code: "COMPUTER_NATIVE_FEATURE_UNSUPPORTED", field: "inputBatchVersion" });
        assert.deepEqual(sent.map(value => value.action), ["capabilities", "input.execute"]);
      } else {
        await client.request("control.begin", shared);
        await client.request("input.execute", { ...held, ...shared });
        assert.deepEqual(sent.map(value => value.action), ["capabilities", "input.execute", "control.begin", "input.execute"]);
      }
    } finally { await client.close(); }
  }
});

test("a legacy native worker requires the full screenshot source before accepting input", async () => {
  const sent = [];
  const child = childFixture((line, current) => {
    const request = JSON.parse(line);
    sent.push(request);
    const result = request.action === "capabilities" ? { inputBatchVersion: 2, imageViewVersion: 1 } : { state: "completed" };
    setImmediate(() => current.stdout.write(JSON.stringify({ id: request.id, result }) + "\n"));
  });
  const client = new NativeComputerClient({ launch: () => child });
  const source = { frameId: "frame", imageItemId: "image", imageView: { width: 100, height: 50 } };
  const input = { actions: [{ type: "click", x: 12, y: 15 }] };
  try {
    await assert.rejects(client.request("input.execute", { ...input, source }), {
      code: "COMPUTER_NATIVE_FEATURE_UNSUPPORTED", field: "captureSourceReferenceVersion"
    });
    assert.deepEqual(sent.map(request => request.action), ["capabilities"]);
    const complete = { ...source, instanceId: "instance", kind: "desktop", coordinateSpace: "capture", width: 200, height: 100 };
    assert.equal((await client.request("input.execute", { ...input, source: complete })).state, "completed");
    assert.deepEqual(sent[1].source, complete);
  } finally {
    await client.close();
  }
});

test("aborting a scoped input batch cancels the original native intent and closes only its control", async () => {
  const pending = Promise.withResolvers();
  const started = Promise.withResolvers();
  const calls = [];
  const native = Object.assign(new EventEmitter(), { async request(action, body, options) {
    options?.beforeSend?.();
    calls.push({ action, body });
    if (action === "input.execute") {
      started.resolve();
      return pending.promise;
    }
    if (action === "input.cancel") pending.resolve({ state: "cancelled", completedActions: 1, releaseState: "released" });
    return { state: action === "control.begin" ? "active" : "ended" };
  } });
  const owner = new ComputerControlService({ native });
  const controller = new AbortController();
  const requestId = "scope-cancel";
  const output = owner.execute({ action: "input.perform", requestId, actions: [
    { type: "press", x: 1, y: 2 }, { type: "wait", durationMs: 900 }, { type: "release" }
  ] }, { signal: controller.signal });
  await started.promise;
  controller.abort();
  const receipt = await output;
  assert.equal(receipt.state, "cancelled");
  assert.equal(receipt.completedActions, 1);
  assert.equal(receipt.releaseState, "released");
  assert.equal(receipt.controlCleanup.state, "ended");
  assert.deepEqual(calls.map(call => call.action), ["control.begin", "input.execute", "input.cancel", "control.end"]);
  assert.ok(calls.every(call => call.body.controlSessionId === receipt.controlSessionId));
  assert.equal(calls[2].body.requestId, requestId);
  assert.equal((await owner.execute({ action: "input.status", requestId })).state, "cancelled");
});

test('image view schema separates stable frame dimensions from presented coordinates', () => {
  const view = computerSourceSchema.properties.imageView;
  assert.deepEqual(view.required, ['width', 'height']);
  assert.equal(view.additionalProperties, false);
  assert.deepEqual(view.properties.width, { type: 'integer', minimum: 1, maximum: 2147483647 });
  assert.deepEqual(view.properties.height, view.properties.width);
  assert.match(computerSourceSchema.description, /base width\/height/);
  assert.match(computerSourceSchema.description, /tracking coordinates use imageView/);
});

for (const action of ['input.execute', 'annotation.show', 'annotation.update', 'annotation.track.start']) {
  test(`resized image coordinates require native imageViewVersion for ${action}`, async () => {
    const sent = [];
    const child = childFixture((line, current) => {
      const request = JSON.parse(line); sent.push(request);
      setImmediate(() => current.stdout.write(JSON.stringify({ id: request.id, result: { inputBatchVersion: 1 } }) + '\n'));
    });
    const client = new NativeComputerClient({ launch: () => child });
    await assert.rejects(client.request(action, { source: { coordinateSpace: "capture", width: 1920, height: 1080, imageView: { width: 512, height: 288 } },
      ...(action === "input.execute" ? { actions: [{ type: "click", x: 256, y: 144 }] } : {}) }),
      error => error.code === 'COMPUTER_NATIVE_FEATURE_UNSUPPORTED' && error.field === 'imageViewVersion');
    assert.deepEqual(sent.map(item => item.action), ['capabilities']);
    await client.close();
  });
}

test('image view and input batch checks share one cached native capability request', async () => {
  const sent = [];
  const child = childFixture((line, current) => {
    const request = JSON.parse(line); sent.push(request);
    setImmediate(() => current.stdout.write(JSON.stringify({ id: request.id, result: request.action === 'capabilities'
      ? { imageViewVersion: 1, inputBatchVersion: 1 } : { state: 'accepted', source: request.source } }) + '\n'));
  });
  const client = new NativeComputerClient({ launch: () => child });
  const source = { frameId: 'original', width: 1920, height: 1080, imageView: { width: 512, height: 288 } };
  const results = await Promise.all([
    client.request('input.execute', { source, actions: [{ type: 'move', x: 256, y: 144 }] }),
    client.request('annotation.show', { source }),
  ]);
  assert.deepEqual(results.map(value => value.source), [source, source]);
  assert.equal(sent.filter(item => item.action === 'capabilities').length, 1);
  await client.close();
});

test("legacy background capture works and rejects an explicit child preview it cannot map", async () => {
  const sent = [];
  const child = childFixture((line, current) => {
    const request = JSON.parse(line);
    sent.push(request);
    const result = request.action === "capabilities" ? { windowInputVersion: 1 } : { frameId: "legacy-window" };
    setImmediate(() => current.stdout.write(JSON.stringify({ id: request.id, result }) + "\n"));
  });
  const native = new NativeComputerClient({ launch: () => child });
  try {
    const target = { windowId: "a1", pid: 42 };
    assert.equal((await native.request("screen.capture.background", target)).frameId, "legacy-window");
    await assert.rejects(native.request("screen.capture.background", { ...target, receiverWindowId: "c1" }),
      error => error.code === "COMPUTER_NATIVE_FEATURE_UNSUPPORTED" && error.field === "windowClientPreviewVersion");
    await assert.rejects(native.request("windows.inspect", target),
      error => error.code === "COMPUTER_NATIVE_FEATURE_UNSUPPORTED" && error.field === "windowInspectionVersion");
    assert.deepEqual(sent.map(request => request.action), ["capabilities", "screen.capture.background"]);
  } finally {
    await native.close();
  }
});

for (const [name, input] of [
  ["overview", {}],
  ["window", { windowId: "a1", pid: 42 }],
  ["source window", { source: { windowId: "a1", pid: 42 } }],
]) {
  test(`legacy native remains usable for ordinary ${name} capture`, async () => {
    const sent = [];
    const child = childFixture((line, current) => {
      const request = JSON.parse(line);
      sent.push(request);
      const result = request.action === "capabilities" ? { protocolVersion: 2 } : { frameId: "legacy-frame" };
      setImmediate(() => current.stdout.write(JSON.stringify({ id: request.id, result }) + "\n"));
    });
    const native = new NativeComputerClient({ launch: () => child });
    const owner = new ComputerControlService({ native, instanceId: "fixture-computer" });
    try {
      const result = await owner.capture(input, { sourceId: "fixture-connection" });
      assert.equal(result.frameId, "legacy-frame");
      assert.deepEqual(sent.map(request => request.action), ["screen.capture"]);
      assert.equal(sent[0].captureSpec, undefined);
    } finally {
      await owner.stop();
    }
  });
}


test("view metadata that does not change native coordinates needs no imageView capability", async () => {
  const sent = [];
  const child = childFixture((line, current) => {
    const request = JSON.parse(line); sent.push(request);
    const result = request.action === "capabilities" ? { inputBatchVersion: 1 } : { state: "accepted" };
    setImmediate(() => current.stdout.write(JSON.stringify({ id: request.id, result }) + "\n"));
  });
  const client = new NativeComputerClient({ launch: () => child });
  try {
    const source = { coordinateSpace: "capture", width: 1920, height: 1080, imageView: { width: 512, height: 288 } };
    await client.request("input.execute", { source, actions: [{ type: "text", text: "fixture" }] });
    await client.request("input.execute", { source, actions: [{ type: "scroll", y: 144, deltaY: 1 }] });
    await client.request("input.execute", { source: { ...source, imageView: { width: 1920, height: 1080 } }, actions: [{ type: "click", x: 256, y: 144 }] });
    assert.deepEqual(sent.map(request => request.action), ["capabilities", "input.execute", "input.execute", "input.execute"]);
  } finally {
    await client.close();
  }
});


test("Qt render failure is diagnosed asynchronously after native admission", async () => {
  const child = childFixture((line, current) => {
    const input = JSON.parse(line);
    const result = input.action === "control.begin"
      ? { state: "active", visible: true, renderRevision: 7, hotkey: { registered: true } }
      : { state: "ended" };
    setImmediate(() => current.stdout.write(JSON.stringify({ id: input.id, result }) + "\n"));
  });
  const native = new NativeComputerClient({ launch: () => child });
  native.qt = { start: async () => {}, shown: async () => { throw new Error("fixture Qt acknowledgement lost"); }, close: async () => {} };
  const owner = new ComputerControlService({ native, instanceId: "fixture-computer" });
  const context = { sourceId: "fixture-source" };
  const input = { action: "control.begin", requestId: "qt-render-original" };
  try {
    await native.preparePresentation();
    const diagnostic = new Promise(resolve => native.once("diagnostic", resolve));
    const result = await owner.execute(input, context);
    assert.equal(result.state, "active");
    assert.equal(result.presentation.hotkey.registered, true);
    assert.equal(Object.hasOwn(result.presentation, "visible"), false);
    assert.equal((await diagnostic).code, "COMPUTER_QT_UNAVAILABLE");
    assert.equal((await owner.execute({ action: "input.status", requestId: input.requestId }, context)).state, "active");
  } finally { await owner.stop(); }
});

test("control begin forwards its original request ID to the native presentation owner", async () => {
  let original;
  const child = childFixture((line, current) => {
    const input = JSON.parse(line);
    if (input.action === "control.begin") original = input;
    setImmediate(() => current.stdout.write(JSON.stringify({ id: input.id, result: { state: input.action === "control.begin" ? "active" : "ended" } }) + "\n"));
  });
  const native = new NativeComputerClient({ launch: () => child });
  const owner = new ComputerControlService({ native, instanceId: "fixture-computer" });
  try {
    await owner.execute({ action: "control.begin", requestId: "native-request-original" }, { sourceId: "fixture-source" });
    assert.equal(original.requestId, "native-request-original");
  } finally { await owner.stop(); }
});

test("annotation render failure still reports its own failed drawing confirmation", async () => {
  const child = childFixture((line, current) => {
    const input = JSON.parse(line);
    setImmediate(() => current.stdout.write(JSON.stringify({ id: input.id, result: { state: "shown", renderRevision: 8 } }) + "\n"));
  });
  const native = new NativeComputerClient({ launch: () => child });
  native.qt = { start: async () => {}, shown: async () => { throw new Error("fixture annotation not confirmed"); }, close: async () => {} };
  try { await assert.rejects(native.request("annotation.show", {}), /annotation not confirmed/); }
  finally { await native.close(); }
});

test("a cold Qt process never delays the native prompt or control admission", async () => {
  const startup = Promise.withResolvers();
  let renderer;
  const child = childFixture((line, current) => {
    const input = JSON.parse(line);
    renderer = input.controlRenderer;
    setImmediate(() => current.stdout.write(JSON.stringify({ id: input.id, result: { state: "active", visible: true } }) + "\n"));
  });
  const native = new NativeComputerClient({ launch: () => child });
  native.qt = { start: () => startup.promise, close: async () => {} };
  try {
    const result = await native.request("control.begin", { controlSessionId: "original-control" });
    assert.equal(renderer, "native");
    assert.deepEqual(result, { state: "active", visible: true });
  } finally { startup.resolve(); await native.close(); }
});


for (const acknowledgement of ["success", "failure"]) {
  test(`control end stays ended after a late Qt ${acknowledgement} acknowledgement`, async () => {
    let begin, finishShown, markShown;
    const entered = new Promise(resolve => { markShown = resolve; });
    const child = childFixture((line, current) => {
      const input = JSON.parse(line);
      if (input.action === "control.begin") begin = input;
      const result = input.action === "control.begin" ? { state: "active", visible: true, renderRevision: 11 } : { state: "ended" };
      setImmediate(() => current.stdout.write(JSON.stringify({ id: input.id, result }) + "\n"));
    });
    const native = new NativeComputerClient({ launch: () => child });
    native.qt = { start: async () => {}, shown: () => {
      markShown();
      return new Promise((resolve, reject) => { finishShown = () => acknowledgement === "success" ? resolve({ revision: 11 }) : reject(new Error("fixture late drawing failure")); });
    }, close: async () => {} };
    const owner = new ComputerControlService({ native, instanceId: "fixture-computer" });
    try {
      await native.preparePresentation();
      const pending = owner.execute({ action: "control.begin", requestId: "ended-before-qt-" + acknowledgement }, { sourceId: "fixture-source" });
      await entered;
      const accepted = await pending;
      assert.equal(accepted.state, "active");
      child.stdout.write(JSON.stringify({ event: "control-ended", data: { controlSessionId: begin.controlSessionId, reason: "fixture-user-exit" } }) + "\n");
      assert.equal(owner.controlStatus(begin.controlSessionId).state, "ended");
      finishShown();
      await new Promise(resolve => setImmediate(resolve));
      assert.equal(owner.controlStatus(begin.controlSessionId).state, "ended");
    } finally { await owner.stop(); }
  });
}
