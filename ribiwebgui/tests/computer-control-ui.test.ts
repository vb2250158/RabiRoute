import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import vm from "node:vm";
import { createRequire } from "node:module";
import { compileScript, compileTemplate, parse } from "@vue/compiler-sfc";
import { renderToString } from "@vue/server-renderer";
import { transformSync } from "esbuild";
import { ComputerControlClient, ComputerControlRequestError } from "../../src/plugins/io.rabiroute.manager.core/web/computer/computerControlClient";
import { RemoteTerminalClient } from "../src/remoteTerminalClient";
import * as i18n from "../src/i18n/index";
import { englishCatalog } from "../src/i18n/catalog";
import { pluginTranslations as coreTranslations } from "../../src/plugins/io.rabiroute.manager.core/web/translations";
import { registerPluginTranslations } from "../src/i18n/translationRegistry";
import { after } from "node:test";
const releaseTranslations=registerPluginTranslations("io.rabiroute.manager.core",coreTranslations);after(releaseTranslations);
import { japaneseCatalog } from "../src/i18n/japaneseCatalog";
import * as state from "../../src/plugins/io.rabiroute.manager.core/web/computer/computerControlState";
import * as presentation from "../../src/plugins/io.rabiroute.manager.core/web/computer/computerControlPresentation";
import { computerSettingsSchema, DEFAULT_COMPUTER_SETTINGS, COMPUTER_ACTIONS, computerActionDefinition, isComputerReadOnlyAction } from "../../src/shared/agentInteractiveProtocol";
import { COMPUTER_CAPTURE_TRANSPORT_HEADER } from "../../src/shared/peerTunnelContract";
import { drawingObject, drawingPoint, windowPreviewPointers } from "../../src/plugins/io.rabiroute.manager.core/web/computer/computerControlDrawing";
import * as phoneFeedback from "../../src/plugins/io.rabiroute.manager.core/web/computer/phoneScreenFeedback";
// Render the actual shared shell. Only the image loader is stubbed to keep SSR free of device reads.
function deviceCardFixture(vue: typeof import("vue")) {
  const component = new URL("../../src/plugins/io.rabiroute.manager.core/web/computer/DeviceControlCard.vue", import.meta.url);
  const script = compileScript(parse(fs.readFileSync(component, "utf8")).descriptor, { id: "device-card", inlineTemplate: true });
  const code = transformSync(script.content, { loader: "ts", format: "cjs" }).code;
  const module = { exports: {} as any };
  vm.runInNewContext(code, {
    module, exports: module.exports, require(name: string) {
      if (name === "vue") return vue;
      if (name.endsWith("/i18n/index")) return i18n;
      if (name === "./DeviceCardPreview.vue") return { __esModule: true, default: () => vue.h("div", { class: "device-card-preview" }) };
      throw new Error("Unexpected device card dependency: " + name);
    }
  });
  return { __esModule: true, default: module.exports.default };
}
function fixture(t:import("node:test").TestContext, blockedCapture=false) {
 const component=new URL("../../src/plugins/io.rabiroute.manager.core/web/computer/ComputerControlRow.vue",import.meta.url);const require=createRequire(component);const vue=require("vue");const cleanup:Array<()=>void>=[];const calls:Record<string,unknown>[]=[];const saves:Record<string,unknown>[]=[];
 let resolveCapture!:(value:Record<string,unknown>)=>void;const captured=new Promise<Record<string,unknown>>(yes=>resolveCapture=yes);let settings=structuredClone(DEFAULT_COMPUTER_SETTINGS);
 const client={settings:async()=>({settings:structuredClone(settings),etag:'"v1"',schema:computerSettingsSchema}),saveSettings:async(_target:unknown,patch:Record<string,unknown>)=>{saves.push(patch);settings={...settings,...patch,features:{...settings.features,...patch.features as object}};return {settings:structuredClone(settings),etag:'"v2"',schema:computerSettingsSchema};},action:async(_target:unknown,body:Record<string,unknown>)=>{calls.push(body);if(body.action==="screen.capture"&&blockedCapture)return captured;if(body.action==="control.begin")return {state:"active",controlSessionId:"same-control",source:{label:"手动控制"}};if(body.action==="input.execute")throw new Error("uncertain connection");return {state:"absent"};}};
 const eventListeners=new Set<()=>void>();
 const props=vue.reactive({latestVersion:undefined as string | undefined,events:{subscribe:(_target:unknown,callback:()=>void)=>{eventListeners.add(callback);return ()=>eventListeners.delete(callback);}},target:{id:"stable",instanceId:"local",name:"电脑",kind:"host",local:true,status:"online",capabilities:["files","windows","screenshots","input","annotation","tracking"],terminalShells:["cmd"]},settingsOpen:false,active:true,client});
 const code=transformSync(compileScript(parse(fs.readFileSync(component,"utf8")).descriptor,{id:"computer-row"}).content,{loader:"ts",format:"cjs"}).code;const module={exports:{} as any};
 vm.runInNewContext(code,{module,exports:module.exports,structuredClone,AbortController,queueMicrotask,Set,Map,Date,console,require(name:string){if(name==="./DeviceControlCard.vue")return deviceCardFixture(vue);if(name==="vue")return {...vue,onBeforeUnmount:(fn:()=>void)=>cleanup.push(fn)};if(name.endsWith("/i18n/index"))return i18n;if(name==="@shared/agentInteractiveProtocol")return {COMPUTER_ACTIONS,computerActionDefinition,isComputerReadOnlyAction};if(name==="./computerControlState")return state;if(name==="./computerControlPresentation")return presentation;if(name.endsWith("browserUuid"))return {browserUuid:()=>"fixture-request"};if(name.endsWith("managerApi"))return {managerAccessToken:()=>"fixture-token"};if(name.endsWith("userFacingError"))return {userFacingError:(error:Error)=>error.message};if(name==="./DeviceSettingsDialog.vue")return {__esModule:true,default:vue.defineComponent({props:{open:Boolean},setup(props,{slots}){return ()=>props.open?slots.default?.():null;}})};if(name.endsWith(".vue"))return {__esModule:true,default:vue.defineComponent({props:{disabled:Boolean},setup(props:any){return ()=>vue.h("div",{"data-computer-component":name.split("/").pop(),"data-disabled":String(props.disabled)});}})};return require(name);}});
 const scope=vue.effectScope();const model=scope.run(()=>module.exports.default.setup(props,{expose(){},emit(){}}));const dispose=()=>{for(const fn of cleanup)fn();scope.stop();};t.after(dispose);const flush=async()=>{await vue.nextTick();await new Promise(yes=>setImmediate(yes));};return {props,model,calls,saves,resolveCapture,flush,dispose,notify:()=>eventListeners.forEach(callback=>callback()),eventListeners,vue};
}
test("opening settings reads original work; closing does not launch or stop work",async t=>{
 const f=fixture(t);assert.equal(f.calls.length,0);f.props.settingsOpen=true;await f.flush();assert.deepEqual(f.calls.map(call=>call.action),["control.status","annotation.status"]);f.props.settingsOpen=false;await f.flush();assert.equal(f.calls.length,2);assert.equal(f.saves.length,0);
});
test("manual begin is explicit; unknown input preserves original request ID for status and never repeats input",async t=>{
 const f=fixture(t);await f.model.run({action:"control.begin",captureAfter:false});assert.equal(f.model.sessionId.value,"same-control");await f.model.run({action:"input.execute",actions:[{type:"text",text:"fixture"}]});const id=f.model.inputRequestId.value;assert.equal(id,"fixture-request");await f.model.run({action:"input.status",requestId:id});assert.equal(f.calls.filter(call=>call.action==="input.execute").length,1);assert.equal(f.calls.at(-1)?.requestId,id);assert.equal(f.calls.at(-1)?.action,"input.status");
});
test("window and controller switches are independent of foreground input and visible under their target groups",async t=>{
 const f=fixture(t);
 f.props.target.capabilities.push("windowActivation","backgroundCapture","backgroundInput","gamepad");
 f.props.settingsOpen=true;await f.flush();
 assert.equal(f.model.features.value.windowActivation,true);
 assert.equal(f.model.features.value.backgroundCapture,true);
 assert.equal(f.model.features.value.backgroundInput,true);
 assert.equal(f.model.features.value.gamepad,true);
 const html=await renderRow(f);
 for(const label of ["前台共享键鼠","指定窗口","切换前台窗口","后台窗口截图","后台窗口输入","独立输入设备","独立玩家手柄"]) assert.ok(html.includes(label),label);
 f.model.edit(["features","backgroundInput"],false);await f.flush();
 assert.equal(f.model.features.value.backgroundInput,false);
 assert.equal(f.model.features.value.input,true);
 assert.equal(f.model.features.value.backgroundCapture,true);
 assert.deepEqual(f.saves,[{features:{backgroundInput:false}}]);
 await f.model.run({action:"windows.activate",windowId:"abc",pid:42});
 assert.equal(f.calls.at(-1)?.requestId,"fixture-request");
});
test("turning observation off clears the displayed frame and drops an old capture without altering input receipt",async t=>{
 const f=fixture(t,true);f.props.settingsOpen=true;await f.flush();const capturing=f.model.run({action:"screen.capture"});f.model.edit(["features","observation"],false);await f.flush();f.resolveCapture({mimeType:"image/png",data:"fixture",width:10,height:10});await capturing;assert.equal(f.model.image.value,undefined);assert.equal(f.model.busy.value,"");assert.deepEqual(f.saves,[{features:{observation:false}}]);
});
test("dispose ignores late picture and preserves accepted work at target",async t=>{
 const f=fixture(t,true);const capture=f.model.run({action:"screen.capture"});f.dispose();f.resolveCapture({mimeType:"image/png",data:"fixture"});await capture;assert.equal(f.model.image.value,undefined);assert.deepEqual(f.calls.map(call=>call.action),["screen.capture"]);
});
test("tracking stop, annotation clear and input exit retain independent original identifiers",async t=>{
 const f=fixture(t);f.model.tracking.value={trackingId:"tracking",layerId:"layer",state:"running"};f.model.layer.value={layerId:"layer",state:"visible"};f.model.control.value={controlSessionId:"control",state:"active"};await f.model.stopTracking();await f.flush();await f.model.clearLayer();await f.flush();await f.model.endControl();await f.flush();assert.deepEqual(f.calls.map(call=>call.action),["annotation.track.stop","annotation.clear","control.end"]);assert.equal(f.calls[0]?.trackingId,"tracking");assert.equal(f.calls[1]?.layerId,"layer");assert.equal(f.calls[2]?.controlSessionId,"control");
});
test("device status names observation and input sessions with a stop button for the original input", async t => {
 const f = fixture(t);
 f.props.settingsOpen = true;
 await f.flush();
 f.model.control.value = { state: "absent", activity: { phase: "prepared", observerLabel: "观察会话", activities: [
  { id: "background-batch", label: "输入会话", mode: "background", phase: "operating", windowTitle: "目标窗口", canStop: true },
  { id: "capture", label: "另一观察会话", mode: "observation", phase: "prepared", canStop: false }
 ] } };
 const html = await renderRow(f);
 assert.match(html, /观察会话 图像已准备/);
 assert.doesNotMatch(html, /正在查看屏幕/);
 f.model.control.value.activity.phase = "capturing";
 assert.match(await renderRow(f), /观察会话 正在查看屏幕/);
 assert.match(html, /输入会话 正在操作后台窗口/);
 assert.match(html, /停止本次操作 · 输入会话/);
 assert.doesNotMatch(html, /停止本次操作 · 另一观察会话/);
 await f.model.run({ action: "input.cancel", requestId: "background-batch" });
 assert.deepEqual({ ...f.calls.at(-1) }, { action: "input.cancel", requestId: "background-batch" });
});
test("a background-only target reads live activity without foreground control", async t => {
 const f = fixture(t);
 f.props.target.capabilities = ["backgroundInput", "backgroundCapture", "windowClientPreview"];
 f.props.settingsOpen = true;
 await f.flush();
 assert.deepEqual(f.calls.map(call => call.action), ["control.status"]);
 f.notify();
 await f.flush();
 assert.deepEqual(f.calls.map(call => call.action), ["control.status", "control.status"]);
});
test("all computer SFC templates compile and small-screen layout remains intrinsic",()=>{
 for(const name of ["Page","Row","SchemaFields","ActionForm","Files","Canvas","Input","Observation"]){const filename=`ComputerControl${name}.vue`;const source=fs.readFileSync(new URL(`../../src/plugins/io.rabiroute.manager.core/web/computer/${filename}`,import.meta.url),"utf8");const parsed=parse(source);assert.equal(parsed.errors.length,0,filename);const script=compileScript(parsed.descriptor,{id:name});const compiled=compileTemplate({source:parsed.descriptor.template!.content,filename,id:name,compilerOptions:{bindingMetadata:script.bindings}});assert.deepEqual(compiled.errors,[],filename);}
 const page=fs.readFileSync(new URL("../../src/plugins/io.rabiroute.manager.core/web/computer/ComputerControlPage.vue",import.meta.url),"utf8");
 const card=fs.readFileSync(new URL("../../src/plugins/io.rabiroute.manager.core/web/computer/DeviceControlCard.vue",import.meta.url),"utf8");
 assert.match(page,/v-show="visibleIds.has\(row.target.id\)"/);
 assert.match(page,/device-filter-segments/);
 assert.match(page,/device-grid--list/);
 assert.match(card,/@container device-list/);
 assert.doesNotMatch(page,/setInterval|screen.capture|control.begin|v-select/);
});
test("the merged device list compiles with one icon-led row per device system",()=>{
 for(const file of ["pages/RabiLinkPage.vue","computer/RabiPhoneControlRow.vue","computer/AndroidDisplayRow.vue","computer/DeviceControlCard.vue","computer/DeviceCardPreview.vue","computer/DevicePreviewArtwork.vue"]){const filename=file.split("/").pop()!;const parsed=parse(fs.readFileSync(new URL(`../../src/plugins/io.rabiroute.manager.core/web/${file}`,import.meta.url),"utf8"));assert.equal(parsed.errors.length,0,filename);const script=compileScript(parsed.descriptor,{id:filename});const compiled=compileTemplate({source:parsed.descriptor.template!.content,filename,id:filename,compilerOptions:{bindingMetadata:script.bindings}});assert.deepEqual(compiled.errors,[],filename);}
 const page=fs.readFileSync(new URL("../../src/plugins/io.rabiroute.manager.core/web/computer/ComputerControlPage.vue",import.meta.url),"utf8");assert.match(page,/<template v-for="row in deviceRows"/);assert.match(page,/<RabiPhoneControlRow v-else-if="row.kind === 'phone'"/);assert.doesNotMatch(page,/手机控制|电脑控制/);
});

test("online devices keep their natural name order as activity changes and offline devices sort by last use", () => {
 const rows = [
  { key: "display", name: "Unresolved", status: "unknown" },
  { key: "desktop", name: "Test 10", status: "online", lastSeenAt: "2026-12-02T03:00:00Z" },
  { key: "recent", name: "Zebra", status: "offline", lastSeenAt: "2026-12-02T01:00:00Z" },
  { key: "legacy", name: "Archive", status: "offline", lastSeenAt: "unknown" },
  { key: "phone", name: "Test 2", status: "online", lastSeenAt: "2026-12-02T02:00:00Z" },
  { key: "older", name: "Apple", status: "offline", lastSeenAt: "2026-12-02T08:00:00+08:00" }
 ] as const;
 const expected = ["phone", "desktop", "recent", "older", "legacy", "display"];
 assert.deepEqual(presentation.orderDeviceCards(rows).map(row => row.key), expected);
 const updated = rows.map(row => row.status === "online" ? { ...row, lastSeenAt: "2026-12-03T00:00:00Z" } : row);
 assert.deepEqual(presentation.orderDeviceCards(updated.reverse()).map(row => row.key), expected);
 assert.equal(rows[0]?.key, "display");
});

test("collapsed computer rows use the same release comparison for hosts and nodes", async t => {
 const f = fixture(t);
 const computer = f.props.target;
 f.props.latestVersion = "0.4.35";
 for (const kind of ["host", "node"]) {
  const target = { ...computer, kind, local: kind === "host", version: "0.4.35" };
  f.props.target = target;
  assert.match(await renderRow(f), /color="success" title="最新远控版本 0\.4\.35"[^>]*><span>远控版本.*0\.4\.35/);
  f.props.target = { ...target, status: "offline", version: "0.4.29" };
  assert.match(await renderRow(f), /color="warning" title="最新远控版本 0\.4\.35"[^>]*><span>上次上报版本.*0\.4\.29/);
  f.props.target = { ...target, version: "" };
  assert.match(await renderRow(f), />版本未上报</);
 }
 f.props.latestVersion = undefined;
 f.props.target = { ...computer, version: "0.4.35" };
 assert.match(await renderRow(f), /<div class="device-control-card__version" size="x-small" variant="tonal"><span>远控版本.*0\.4\.35/);
 assert.equal(f.calls.length, 0);
});

test("device previews only use local pixels and the newest disconnect wins even if encoding is reordered", async () => {
 const file = new URL("../../src/plugins/io.rabiroute.manager.core/web/computer/deviceCardPreview.ts", import.meta.url);
 const require = createRequire(file);
 const module = { exports: {} as any };
 const frames: unknown[][] = [];
 const pending: Array<(blob: Blob) => void> = [];
 const writes: string[] = [];
 vm.runInNewContext(transformSync(fs.readFileSync(file, "utf8"), { loader: "ts", format: "cjs" }).code, {
   module, exports: module.exports,
   require(name: string) {
     if (name === "./deviceCardPreviewCache") return {
       deviceThumbnailLimit: 64,
       makePreviewThumbnail(...args: unknown[]) { frames.push(args); return new Promise<Blob>(resolve => pending.push(resolve)); },
       writeDeviceThumbnail(key: string) { writes.push(key); }
     };
     return require(name);
   }
 });
 const { rememberDesktopFrame, lastDesktopFrame } = module.exports;
 const image = { naturalWidth: 640, naturalHeight: 480 };
 const video = { readyState: 2, videoWidth: 1280, videoHeight: 720 };
 rememberDesktopFrame("a", { readyState: 0 }, image);
 rememberDesktopFrame("a", video, image);
 rememberDesktopFrame("b", undefined, { naturalWidth: 0 });
 assert.deepEqual(frames, [[image, 640, 480], [video, 1280, 720]]);
 const latest = new Blob(["latest"]);
 pending[1]!(latest);
 pending[0]!(new Blob(["old"]));
 await new Promise(resolve => setImmediate(resolve));
 assert.equal(lastDesktopFrame("a"), latest);
 assert.equal(lastDesktopFrame("b"), undefined);
 assert.deepEqual(writes, ["a"]);
 assert.equal("previewFrame" in ComputerControlClient.prototype, false);
});

test("remote desktop uses saved quality and closes immediately while confirming the original session", async t => {
 const file = new URL("../../src/plugins/io.rabiroute.manager.core/web/computer/ComputerRemoteDesktop.vue", import.meta.url);
 const require = createRequire(file);
 const script = compileScript(parse(fs.readFileSync(file, "utf8")).descriptor, { id: "remote-desktop" });
 const module = { exports: {} as any };
 const waits: number[] = [];
 const holdCallbacks: Array<() => void> = [];
 const moveCallbacks: Array<() => void> = [];
 let clock = 300;
 let videoClosed = 0;
 const previews: unknown[][] = [];
 const preferences = new Map<string, string>();
 const originalStorage = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
 Object.defineProperty(globalThis, "localStorage", { configurable: true, value: {
   getItem: preferences.get.bind(preferences), setItem: preferences.set.bind(preferences)
 } });
 t.after(() => {
   if (originalStorage) Object.defineProperty(globalThis, "localStorage", originalStorage);
   else Reflect.deleteProperty(globalThis, "localStorage");
 });
 const fullscreenDocument = { hidden: false, fullscreenElement: undefined as unknown, activeElement: undefined as unknown,
   async exitFullscreen() { this.fullscreenElement = undefined; } };
 const userActivation = { isActive: false };
 let completeKeyboardLock!: () => void;
 let unlocks = 0;
 class VideoFixture {
   lastFrameAt = 0;
   constructor(_player: unknown, private presented: (size: string) => void, readonly disconnect: () => void,
     _enableInput: boolean, private presentedFrame: (at: number) => void) {}
   async readLink() { return {route:"P2P 直连",rttMs:0,presentedFps:58}; }
   offer() { return Promise.resolve("fixture-offer"); }
   frame() {
     this.lastFrameAt = clock;
     this.presentedFrame(clock);
   }
   async answer(answer: {sdp: string}) {
     assert.equal(answer.sdp, "fixture-answer");
     this.presented("1280 × 720");
     this.frame();
   }
   close() { videoClosed++; }
 }
 vm.runInNewContext(transformSync(script.content, { loader: "ts", format: "cjs" }).code, {
   module, exports: module.exports, AbortController, AbortSignal, Date, performance: { now: () => clock },
   document: fullscreenDocument,
   localStorage: globalThis.localStorage,
   navigator: { userActivation, keyboard: { lock: () => new Promise<void>(resolve => { completeKeyboardLock = resolve; }), unlock: () => unlocks++ } },
   RTCPeerConnection: class {}, ResizeObserver: class { observe() {} disconnect() {} },
   setTimeout: (fn: () => void, wait: number) => {
     if (wait === 600) holdCallbacks.push(fn);
     if (wait > 0 && wait <= 16) moveCallbacks.push(fn);
     return waits.push(wait);
   }, clearTimeout: () => {},
   require(name: string) {
     if (name === "vue") return { ...require(name), onMounted() {}, onBeforeUnmount() {} };
     if (name.endsWith("/i18n/index")) return i18n;
     if (name === "@shared/agentInteractiveProtocol") return { DEFAULT_COMPUTER_SETTINGS };
     if (name === "./computerControlPresentation") return presentation;
     if (name === "./computerControlClient") return { ComputerControlRequestError };
     if (name === "./deviceCardPreview") return { rememberDesktopFrame(...args: unknown[]) { previews.push(args); } };
     if (name === "./desktopVideoReceiver") return { DesktopVideoReceiver: VideoFixture };
     if (name.endsWith("/browserUuid")) return { browserUuid: () => "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa" };
     return require(name);
   }
 });
 const captures: unknown[] = [];
 const cleanup: Array<[string, string]> = [];
 let endReported = false;
 let failEnd!: () => void;
 let workChanged: (() => void) | undefined;
 let statusReads = 0;
 let heldFrame: { signal?: AbortSignal | null; respond: (response: Response) => void } | undefined;
 let holdNextFrame = false;
 const client = new ComputerControlClient(async (_url, init) => {
   const request = JSON.parse(String(init?.body));
   if (request.action === "control.begin") return Response.json({ code: 0, data: {
     state: "active", controlSessionId: "original-control", webLiveInput: true,
   } });
   if (request.action === "displays.list") return Response.json({ code: 0, data: { displays: [] } });
   if (request.action === "control.end") {
     cleanup.push([request.action, request.controlSessionId]);
     return new Promise((_resolve, reject) => { failEnd = () => { endReported = true; reject(new DOMException("signal timed out", "TimeoutError")); }; });
   }
   if (request.action === "control.status") {
     statusReads++;
     if (endReported) cleanup.push([request.action, request.controlSessionId]);
     return Response.json({ code: 0, data: { state: endReported ? "ended" : "active" } });
   }
   captures.push([request.scope, request.displayId, request.maxWidth, request.desktopImageFormat]);
   if (holdNextFrame) {
     holdNextFrame = false;
     return new Promise<Response>(respond => { heldFrame = { signal: init?.signal, respond }; });
   }
   clock += 40;
   const transport = request.displayId ? "relay, agent-websocket" : "lan";
   return Response.json({ code: 0, data: { mimeType: "image/png", data: "dGVzdA==", source: {}, width: 10, height: 10 } },
     { headers: { [COMPUTER_CAPTURE_TRANSPORT_HEADER]: transport } });
 });
 const target = { id: "test-node", instanceId: "test-node", kind: "node", local: false, status: "online" };
 let confirmation: Promise<boolean> | undefined;
 const events = { subscribe: (_target: unknown, callback: () => void) => {
   workChanged = callback;
   return () => { workChanged = undefined; };
 } };
 const remote = module.exports.default.setup({ target, client, events, previewKey: "device-a", quality: { maxWidth: 960 } }, {
   expose() {}, emit(event: string, completion: Promise<boolean>) { if (event === "close") confirmation = completion; }
 });
 await remote.refresh();
 assert.equal(remote.captureTransportLabel.value, "私有网络直连");
 assert.equal(remote.frame.value.url, "data:image/png;base64,dGVzdA==");
 remote.selectDisplay("second-display");
 assert.equal(remote.captureTransportLabel.value, "未知");
 await remote.refresh();
 assert.equal(remote.captureTransportLabel.value, "Relay 中转 + Agent WebSocket");
 assert.deepEqual(captures, [["virtual", undefined, 960, "jpeg"], ["display", "second-display", 960, "jpeg"]]);
 assert.deepEqual(waits, [0, 0]);
 assert.equal(remote.frameStats.value.latencyMs, 40);
 remote.updateFrameStats(1340, 1380, 8);
 assert.equal(remote.frameStats.value.fps, 1);
 assert.equal(remote.frameStats.value.bitrateKbps, 0.064);
 remote.updateFrameStats(2340, 2380, 0);
 assert.equal(remote.frameStats.value.fps, 0.5);
 await remote.connect();
 await new Promise(resolve => setImmediate(resolve));
 assert.equal(statusReads, 1, "connecting reads the current control state once");
 holdNextFrame = true;
 const staleRefresh = remote.refresh();
 await new Promise(resolve => setImmediate(resolve));
 assert.ok(heldFrame, "the capture request must be in flight before hiding");
 assert.equal(statusReads, 1, "frame work must not repeat the control status request");
 const visibleReads = captures.length;
 const visibleSchedules = waits.length;
 fullscreenDocument.hidden = true;
 remote.visibilityChanged();
 assert.equal(heldFrame.signal?.aborted, true);
 assert.equal(workChanged, undefined, "the hidden view must detach from control events");
 await remote.refresh();
 assert.equal(captures.length, visibleReads, "the hidden view must not fetch desktop frames");
 assert.equal(waits.length, visibleSchedules, "the hidden view must not schedule a refresh");
 fullscreenDocument.hidden = false;
 remote.visibilityChanged();
 await new Promise(resolve => setImmediate(resolve));
 assert.equal(captures.length, visibleReads + 1, "visibility resumes the active session without waiting for a timer");
 assert.equal(statusReads, 2);
 workChanged?.();
 await new Promise(resolve => setImmediate(resolve));
 assert.equal(statusReads, 3, "the owner event wakes a control status read");
 heldFrame.respond(Response.json({ code: 0, data: { mimeType: "image/png", data: "c3RhbGU=", source: {}, width: 10, height: 10 } }));
 await staleRefresh;
 assert.equal(remote.frame.value.url, "data:image/png;base64,dGVzdA==", "the retired request must not replace the resumed frame");
 remote.session.value = "original-control";
 remote.desktop.value = { naturalWidth: 960, naturalHeight: 540 };
 const beforeClose = captures.length;
 await remote.close();
 remote.endSession();
 assert.equal(captures.length, beforeClose);
 assert.deepEqual(previews, [["device-a", undefined, remote.desktop.value]]);
 assert.ok(confirmation);
 assert.deepEqual(cleanup, [["control.end", "original-control"]]);
 failEnd();
 assert.equal(await confirmation, true);
 assert.deepEqual(cleanup, [["control.end", "original-control"], ["control.status", "original-control"]]);

 const player = module.exports.default.setup({ target, client, previewKey: "device-b" }, { expose() {}, emit() {} });
 player.videoPlaying.value = true;
 player.video.value = { videoWidth: 1280, videoHeight: 720, readyState: 2 };
 await player.close();
 assert.deepEqual(previews[1], ["device-b", player.video.value, undefined]);
 assert.equal(captures.length, beforeClose);

 const legacyCalls: string[] = [];
 let online = true;
 const legacyClient = new ComputerControlClient(async (url, init) => {
   const request = JSON.parse(String(init?.body));
   legacyCalls.push(request.action);
   if (request.action === "control.begin") return Response.json({ code: 0, data: { state: "active", controlSessionId: "legacy-probe" } });
   if (request.action === "control.end") return Response.json({ code: 0, data: { state: "ended" } });
   if (request.action === "displays.list") return Response.json({ code: 0, data: { displays: [] } });
   if (request.action === "input.perform") {
     assert.equal(url, "/api/lan-agent/instances/test-node/computer");
     assert.equal(request.target, undefined);
     return Response.json({ code: 0, data: { state: "injected" } });
   }
   assert.equal(request.action, "screen.capture");
   if (!online) return Response.json({ code: -1, errorCode: "LAN_AGENT_MANAGEMENT_NOT_SENT" }, { status: 503 });
   return Response.json({ code: 0, data: { mimeType: "image/png", data: "dGVzdA==", source: {}, width: 10, height: 10 } });
 });
 const legacy = module.exports.default.setup({ target, client: legacyClient }, { expose() {}, emit() {} });
 await legacy.connect();
 await new Promise(resolve => setImmediate(resolve));
 assert.deepEqual(legacyCalls.slice(0, 3), ["control.begin", "control.end", "screen.capture"]);
 assert.equal(legacy.session.value, "");
 legacy.visibleFrame.value = legacy.frame.value;
 legacy.queue([{ type: "wait", durationMs: 0 }]);
 await new Promise(resolve => setImmediate(resolve));
 assert.equal(legacyCalls.at(-1), "input.perform");
 online = false;
 for (let i = 0; i < 5; i++) { clock += 800; await legacy.refresh(); }
 assert.equal(legacy.phase.value, "reconnecting");
 online = true;
 await legacy.refresh();
 assert.equal(legacy.phase.value, "connected");
 assert.equal(legacy.captureTransportLabel.value, "未知");
 assert.equal(legacyCalls.filter(action => action === "control.end").length, 1);

 const keyboardCommands: any[] = [];
 let keyboardClosed = 0;
 const keyboardClient = { async remoteDesktop(_target: unknown, _token: string, command: any) {
   keyboardCommands.push(command);
   return { state: command.action === "control.end" ? "ended" : "injected" };
 } };
 const openKeyboard = () => module.exports.default.setup({target, client: keyboardClient},
   {expose() {}, emit(event: string) { if (event === "close") keyboardClosed++; }});
 const keyboard = openKeyboard();
 keyboard.phase.value = "connected";
 keyboard.liveInput.value = true;
 keyboard.session.value = "keyboard-session";
 keyboard.visibleFrame.value = {source: {}, width: 10, height: 10};
 keyboard.focused.value = true;
 keyboard.viewport.value = {};
 fullscreenDocument.fullscreenElement = keyboard.viewport.value;
 keyboard.fullscreenChanged();
 assert.equal(typeof completeKeyboardLock, "function");
 const key = (code: string, name: string, flags = {}) => ({
   code, key: name, getModifierState: () => false, preventDefault() {}, stopPropagation() {}, ...flags,
 });
 for (const event of [key("AltLeft", "Alt", {altKey: true}), key("Tab", "Tab", {altKey: true}),
   key("KeyD", "d", {altKey: true}), key("F8", "F8")]) {
   keyboard.exitKeyDown({ctrlKey: false, altKey: false, shiftKey: false, metaKey: false, ...event});
   keyboard.keyDown(event);
   if (event.code !== "AltLeft") keyboard.keyUp(event);
 }
 keyboard.keyUp(key("AltLeft", "Alt"));
 await new Promise(resolve => setImmediate(resolve));
 assert.deepEqual(keyboardCommands.flatMap(cmd => cmd.actions ?? []).map(action => [action.type, ...action.keys]), [
   ["keyDown", "Alt"], ["keyDown", "Tab"], ["keyUp", "Tab"], ["keyDown", "D"], ["keyUp", "D"],
   ["keyDown", "F8"], ["keyUp", "F8"], ["keyUp", "Alt"],
 ]);
 const defaultExit = key("Enter", "Enter", {ctrlKey: true, altKey: true, shiftKey: false, metaKey: false});
 keyboard.exitKeyDown({...defaultExit, shiftKey: true});
 assert.equal(keyboardClosed, 0);
 keyboard.exitKeyDown(defaultExit);
 assert.equal(keyboardClosed, 1);
 assert.equal(keyboardCommands.at(-1).action, "control.end");
 assert.equal(keyboardCommands.at(-1).controlSessionId, "keyboard-session");
 assert.equal(fullscreenDocument.fullscreenElement, undefined);
 assert.equal(unlocks, 1);
 completeKeyboardLock();
 await new Promise(resolve => setImmediate(resolve));
 assert.equal(unlocks, 2);

 const opening = openKeyboard();
 userActivation.isActive = true;
 opening.viewport.value = {
   async requestFullscreen() { fullscreenDocument.fullscreenElement = this; opening.fullscreenChanged(); },
   focus() { fullscreenDocument.activeElement = this; },
 };
 await new Promise(resolve => setImmediate(resolve));
 userActivation.isActive = false;
 assert.equal(fullscreenDocument.fullscreenElement, opening.viewport.value);
 assert.equal(fullscreenDocument.activeElement, opening.viewport.value);
 assert.equal(opening.keyboardCapture.value, "idle");
 opening.desktop.value = {
   focus() { fullscreenDocument.activeElement = this; opening.focused.value = true; },
 };
 opening.visibleFrame.value = {source: {}, width: 10, height: 10};
 opening.phase.value = "connected";
 await new Promise(resolve => setImmediate(resolve));
 assert.equal(fullscreenDocument.activeElement, opening.desktop.value);
 assert.equal(opening.keyboardCapture.value, "requesting");
 completeKeyboardLock();
 await new Promise(resolve => setImmediate(resolve));
 assert.equal(opening.keyboardCapture.value, "active");
 await opening.fullScreen();
 opening.fullscreenChanged();
 assert.equal(opening.keyboardCapture.value, "idle");
 assert.equal(unlocks, 3);

 const settings = openKeyboard();
 settings.recordingExit.value = true;
 const customExit = key("F10", "F10", {ctrlKey: false, altKey: false, shiftKey: true, metaKey: false});
 settings.exitKeyDown(customExit);
 settings.recordExitShortcut(customExit);
 assert.equal(settings.exitShortcutLabel.value, "Shift+F10");
 const reopened = openKeyboard();
 assert.equal(reopened.exitShortcutLabel.value, "Shift+F10");
 reopened.exitKeyDown(defaultExit);
 assert.equal(keyboardClosed, 1);
 reopened.exitKeyDown(customExit);
 assert.equal(keyboardClosed, 2);

 // Hold the first receipt while the user finishes a burst of short clicks.
 const delivered: {type: string; x?: number; y?: number}[][] = [];
 let acknowledge!: () => void;
 const pointerClient = { async remoteDesktop(_target: unknown, _token: string, command: any) {
   delivered.push(command.actions);
   if (delivered.length === 1) await new Promise<void>(resolve => { acknowledge = resolve; });
   return {state: "injected"};
 } };
 const pointer = module.exports.default.setup({target: {...target, computerSettings: { input: { maxActions: 4 } }}, client: pointerClient}, {expose() {}, emit() {}});
 pointer.phase.value = "connected";
 pointer.liveInput.value = true;
 pointer.session.value = "pointer-session";
 pointer.visibleFrame.value = {source: {layoutRevision: "one"}, width: 100, height: 100, url: ""};
 pointer.desktop.value = {focus() {}, setPointerCapture() {}, getBoundingClientRect: () => ({left:0,top:0,width:100,height:100})};
 const event = (x: number) => ({pointerId: 1, button: 0, clientX: x, clientY: 15, preventDefault() {}});
 for (let x = 0; x < 42; x++) {
   pointer.pointerDown(event(x));
   pointer.pointerUp(event(x));
 }
 acknowledge();
 await new Promise(resolve => setImmediate(resolve));
 assert.deepEqual(delivered.flat().filter(a => a.type !== "wait").map(a => [a.type,a.x]), Array.from({length:42}, (_,x) => ["click",x]));
 assert.ok(delivered.every(batch => batch.length <= 4));
 const batchTypesSince = (start: number) => delivered.slice(start).map(batch => Array.from(batch, action => action.type));
 const beforeDrag = delivered.length;
 pointer.pointerDown(event(12));
 pointer.pointerMove(event(20));
 pointer.pointerUp(event(20));
 await new Promise(resolve => setImmediate(resolve));
 assert.deepEqual(batchTypesSince(beforeDrag), [["press","move"],["release"]]);
 pointer.pointerDown(event(5));
 pointer.discardInput();
 pointer.pointerUp(event(5));
 assert.equal(delivered.flat().filter(a => a.type !== "wait").length, 45);

 // A hold heartbeat may fire while a drag move awaits its receipt and the final
 // position is queued. Releasing at that same position must deliver it first.
 let resumeMove!: () => void;
 const originalRemote = pointerClient.remoteDesktop;
 pointerClient.remoteDesktop = async (...args) => {
   if (args[2].actions[0].type === "move" && !resumeMove) {
     await new Promise<void>(resolve => { resumeMove = resolve; });
   }
   return originalRemote(...args);
 };
 pointer.pointerDown(event(3));
 pointer.flushPress();
 await new Promise(resolve => setImmediate(resolve));
 const heartbeat = holdCallbacks.at(-1)!;
 const beforeDragEnd = delivered.length;
 clock += 20;
 pointer.pointerMove(event(6));
 clock += 20;
 pointer.pointerMove(event(9));
 heartbeat();
 pointer.pointerUp(event(9));
 resumeMove();
 await new Promise(resolve => setImmediate(resolve));
 assert.deepEqual(delivered.flat().slice(-3).map(a => [a.type,a.x]), [["move",6],["move",9],["release",undefined]]);
 assert.deepEqual(batchTypesSince(beforeDragEnd), [["move"],["move","release"]]);

 let finishFirstMove!: () => void;
 pointerClient.remoteDesktop = async (...args) => {
   const actions = args[2].actions;
   if (actions[0].type === "move") {
     if (actions.length === 1) await new Promise<void>(resolve => { finishFirstMove = resolve; });
     else {
       delivered.push(actions);
       return {state: "failed"};
     }
   }
   return originalRemote(...args);
 };
 pointer.pointerDown(event(3));
 pointer.flushPress();
 await new Promise(resolve => setImmediate(resolve));
 const beforeFailedMove = delivered.length;
 clock += 20;
 pointer.pointerMove(event(6));
 clock += 20;
 pointer.pointerUp(event(9));
 finishFirstMove();
 await new Promise(resolve => setImmediate(resolve));
 assert.deepEqual(batchTypesSince(beforeFailedMove), [["move"],["move","release"],["release"]]);
 pointerClient.remoteDesktop = originalRemote;

 pointer.focused.value = true;
 clock += 20;
 pointer.pointerMove(event(20));
 assert.deepEqual(Array.from(delivered.at(-1) ?? [], a => [a.type,a.x]), [["move",20]]);
 const beforeBurst = delivered.length;
 clock += 3;
 pointer.pointerMove(event(25));
 pointer.pointerMove(event(30));
 assert.equal(delivered.length, beforeBurst);
 clock += 13;
 moveCallbacks.at(-1)!();
 await new Promise(resolve => setImmediate(resolve));
 assert.deepEqual(delivered.slice(beforeBurst).flat().map(a => [a.type,a.x]), [["move",30]]);

 const mediaRequests: Record<string, unknown>[] = [];
 let layoutRevision = "first";
 let metadataError: number | undefined;
 let rejectsVideoOffer = false;
 let completeStatus!: (response: Response) => void;
 const streamClient = new ComputerControlClient(async (_url, init) => {
   const body = JSON.parse(String(init?.body));
   if (body.action === "control.status") return new Promise<Response>(resolve => { completeStatus = resolve; });
   mediaRequests.push(body);
   if (rejectsVideoOffer && body.desktopVideoOffer) return Response.json({code:-1}, {status:400});
   if (metadataError && body.desktopVideoMetadata) return Response.json({code:-1}, {status:metadataError});
   const metadata = Boolean(body.desktopVideoMetadata && layoutRevision === "first");
   return Response.json({code:0,data:{mimeType:rejectsVideoOffer ? "image/png" : "image/jpeg",width:640,height:360,
     source:{layoutRevision,frameId:String(mediaRequests.length)},data:metadata ? "" : "dGVzdA==",
     ...(metadata ? {desktopVideoMetadata:true} : {}),
     ...(body.desktopVideoOffer ? {desktopVideoAnswer:{sdp:"fixture-answer"},desktopVideoMetadataSupported:true} : {})}});
 });
 const streamProps = require("vue").shallowReactive({target, client:streamClient, quality:{maxWidth:640,fps:10}});
 const stream = module.exports.default.setup(streamProps, {expose(){}, emit(){}});
 stream.session.value = "active-control";
 stream.video.value = {videoWidth:1280,videoHeight:720,requestVideoFrameCallback(){}};
 const pendingControlStatus = stream.refreshControlStatus();
 await stream.refresh();
 assert.deepEqual(mediaRequests[0]?.desktopVideoOffer, {sdp:"fixture-offer",fps:60});
 assert.equal(mediaRequests[0]?.controlSessionId, "active-control");
 stream.visibleFrame.value = stream.frame.value;
 assert.equal(stream.videoPlaying.value, true);
 completeStatus(Response.json({code:0,data:{state:"active"}}));
 await pendingControlStatus;
 assert.equal(stream.actualFps.value, 58);
 assert.equal(stream.resolution.value, "1280 × 720");
 const originalPeer = stream.receiver;
 streamProps.quality = {...streamProps.quality};
 assert.equal(stream.receiver, originalPeer);
 streamProps.quality = {maxWidth:640, fps:15};
 assert.equal(stream.receiver, originalPeer);
 assert.equal(videoClosed, 0);
 assert.equal(stream.videoLink.value.rttMs, 0);
 const replies: Array<(value:unknown)=>void> = [];
 const active = stream.receiver;
 active.readLink = () => new Promise(resolve => replies.push(resolve));
 const waitsBeforeSampling = waits.length;
 clock += 999;
 active.frame();
 assert.equal(replies.length, 0);
 clock += 1;
 active.frame();
 assert.equal(replies.length, 1);
 clock += 1500;
 active.frame();
 assert.equal(replies.length, 1, "a slow statistics read must not overlap another read");
 replies[0]!({route:"服务器中转",rttMs:7});
 await new Promise(resolve => setImmediate(resolve));
 assert.equal(stream.videoLink.value.route, "服务器中转");
 assert.equal(waits.length, waitsBeforeSampling, "statistics sampling must not schedule a timer during silence");
 active.frame();
 assert.equal(replies.length, 2);
 await stream.refresh();
 assert.equal(mediaRequests[1]?.desktopVideoOffer, undefined);
 assert.equal(mediaRequests[1]?.controlSessionId, "active-control");
 assert.equal(mediaRequests[1]?.desktopVideoMetadata, true);
 assert.equal(stream.frame.value.url, "data:image/jpeg;base64,dGVzdA==");
 assert.equal(stream.frame.value.source.frameId, "2");
 assert.equal(stream.visibleFrame.value.source.frameId, "2");
 layoutRevision = "changed";
 await stream.refresh();
 assert.equal(videoClosed, 1);
 assert.equal(stream.videoPlaying.value, false);
 stream.visibleFrame.value = stream.frame.value;
 assert.equal(stream.resolution.value, "640 × 360");
 replies[1]!({route:"P2P 直连",rttMs:500});
 await new Promise(resolve => setImmediate(resolve));
 assert.equal(stream.videoLink.value.route, "未知");
 active.frame();
 assert.equal(replies.length, 2, "a retired receiver cannot start another statistics read");
 stream.setTargetFps(24);
 await stream.refresh();
 assert.deepEqual(mediaRequests.at(-1)?.desktopVideoOffer, {sdp:"fixture-offer",fps:24});
 stream.receiver.disconnect();
 assert.equal(stream.videoPlaying.value, false);
 clock += 500;
 await stream.refresh();
 assert.equal(mediaRequests.at(-1)?.desktopVideoOffer, undefined);
 assert.equal(stream.targetFps.value, 24);
 assert.equal(waits.at(-1), 1000 / 24);
 clock += 300;
 await stream.refresh();
 assert.deepEqual(mediaRequests.at(-1)?.desktopVideoOffer, {sdp:"fixture-offer",fps:24});
 metadataError = 503;
 await stream.refresh();
 assert.equal(mediaRequests.at(-1)?.desktopVideoMetadata, true);
 metadataError = undefined;
 await stream.refresh();
 assert.equal(mediaRequests.at(-1)?.desktopVideoMetadata, true);
 metadataError = 400;
 await stream.refresh();
 assert.equal(mediaRequests.at(-1)?.desktopVideoMetadata, true);
 assert.equal(stream.videoPlaying.value, true);
 await stream.refresh();
 assert.equal(mediaRequests.at(-1)?.desktopVideoMetadata, undefined);

 const legacyViewer = module.exports.default.setup({ ...streamProps, target: { ...target, instanceId: "another-computer" } }, {expose(){}, emit(){}});
 assert.equal(legacyViewer.targetFps.value, 24);
 legacyViewer.session.value = "older-control";
 legacyViewer.video.value = stream.video.value;
 rejectsVideoOffer = true;
 await legacyViewer.refresh();
 assert.ok(mediaRequests.at(-1)?.desktopVideoOffer);
 assert.equal(legacyViewer.frame.value, undefined);
 await legacyViewer.refresh();
 assert.equal(mediaRequests.at(-1)?.desktopVideoOffer, undefined);
 assert.equal(legacyViewer.frame.value.url, "data:image/png;base64,dGVzdA==");

 const negotiatedCaptures: Record<string, unknown>[] = [], negotiatedInputs: any[] = [];
 let layoutListener: (() => void) | undefined, inputEpoch = 1;
 let statusEpoch: number | undefined = 1, rejectNextPointer = false;
 const negotiatedClient = new ComputerControlClient(async (_url, init) => {
   const body = JSON.parse(String(init?.body));
   if (body.action === "control.status") return Response.json({ code: 0, data: {
     state: "active", controlSessionId: body.controlSessionId, desktopVideoInputEpoch: statusEpoch,
   } });
   if (body.action === "input.execute") {
     negotiatedInputs.push(body);
     if (rejectNextPointer) {
       assert.equal(body.source.desktopCoordinateId, "grant-1");
       rejectNextPointer = false;
       return Response.json({ code: 0, data: { state: "failed", reason: "The desktop media layout changed.",
         errorCode: "COMPUTER_DESKTOP_LAYOUT_CHANGED", releaseState: "held" } });
     }
     return Response.json({ code: 0, data: { state: "injected" } });
   }
   if (body.action === "control.begin") return Response.json({ code: 0, data: {
     state: "active", controlSessionId: "negotiated-control", webLiveInput: true,
   } });
   if (body.action === "displays.list") return Response.json({ code: 0, data: { displays: [] } });
   negotiatedCaptures.push(body);
   const source = { instanceId: target.instanceId, kind: "desktop", scope: "virtual", coordinateSpace: "capture",
     coordinateVariant: "image", width: 640, height: 360, frameId: "frame-" + inputEpoch,
     imageItemId: "image-" + inputEpoch, layoutRevision: "layout-" + inputEpoch };
   return Response.json({ code: 0, data: { mimeType: "image/jpeg", width: 640, height: 360,
     source, data: body.desktopVideoMetadata ? "" : "dGVzdA==", desktopLayoutEpoch: inputEpoch,
     ...(body.desktopVideoMetadata ? { desktopVideoMetadata: true } : {}),
     ...(body.desktopVideoOffer ? { desktopVideoAnswer: { sdp: "fixture-answer" }, desktopVideoMetadataSupported: true,
       desktopVideoInputSource: { ...source, desktopCoordinateId: "grant-" + inputEpoch } } : {}),
   } });
 });
 const negotiatedViewer = module.exports.default.setup({ target, client: negotiatedClient, events: {
   subscribe: (_target: unknown, callback: () => void) => {
     layoutListener = callback;
     return () => { layoutListener = undefined; };
   },
 } }, { expose() {}, emit() {} });
 negotiatedViewer.video.value = stream.video.value;
 await negotiatedViewer.connect();
 await new Promise(resolve => setImmediate(resolve));
 negotiatedViewer.visibleFrame.value = negotiatedViewer.frame.value;
 assert.equal(negotiatedViewer.interactive.value, true);
 assert.equal(negotiatedCaptures.length, 1);
 await negotiatedViewer.refresh();
 assert.equal(negotiatedCaptures.length, 1, "a confirmed video grant needs no metadata captures");

 negotiatedViewer.queue([{ type: "click", button: "left", x: 7, y: 8 }]);
 await new Promise(resolve => setImmediate(resolve));
 assert.equal(negotiatedInputs[0].source.desktopCoordinateId, "grant-1");
 assert.equal(negotiatedInputs[0].controlSessionId, "negotiated-control");
 const keyEvent = (code: string, key: string) => ({ code, key, preventDefault() {} }) as KeyboardEvent;
 negotiatedViewer.keyDown(keyEvent("ShiftLeft", "Shift"));
 await new Promise(resolve => setImmediate(resolve));
 assert.equal(negotiatedInputs[1].actions[0].type, "keyDown");
 assert.equal(negotiatedInputs[1].source, undefined, "a live key must not acquire the pointer coordinate grant");

 rejectNextPointer = true;
 negotiatedViewer.queue([{ type: "click", button: "left", x: 7, y: 8 }]);
 negotiatedViewer.keyDown(keyEvent("KeyB", "b"));
 negotiatedViewer.keyUp(keyEvent("KeyB", "b"));
 await new Promise(resolve => setImmediate(resolve));
 assert.deepEqual(negotiatedInputs.slice(3).map(input => input.actions[0]), [
   { type: "keyDown", keys: ["B"] }, { type: "keyUp", keys: ["B"] },
 ], "a native layout rejection can precede the status event and must preserve queued keys");
 const beforeLayoutChange = negotiatedInputs.length;

 layoutListener!();
 await new Promise(resolve => setImmediate(resolve));
 assert.equal(negotiatedViewer.interactive.value, true, "reconnection read retains a matching grant");
 statusEpoch = undefined;
 inputEpoch = 2;
 layoutListener!();
 await new Promise(resolve => setImmediate(resolve));
 assert.equal(negotiatedViewer.interactive.value, false);
 assert.equal(negotiatedViewer.awaitingVisibleFrame.value, true);
 negotiatedViewer.queue([{ type: "click", button: "left", x: 7, y: 8 }]);
 assert.equal(negotiatedInputs.length, beforeLayoutChange, "the invalidated layout cannot receive another click or release a held key");
 assert.equal(negotiatedViewer.keyboardInteractive.value, true);
 negotiatedViewer.keyDown(keyEvent("KeyA", "a"));
 negotiatedViewer.keyUp(keyEvent("KeyA", "a"));
 negotiatedViewer.keyUp(keyEvent("ShiftLeft", "Shift"));
 await new Promise(resolve => setImmediate(resolve));
 assert.deepEqual(negotiatedInputs.slice(beforeLayoutChange).map(input => input.actions[0]), [
   { type: "keyDown", keys: ["A"] }, { type: "keyUp", keys: ["A"] }, { type: "keyUp", keys: ["Shift"] },
 ]);
 assert.ok(negotiatedInputs.slice(beforeLayoutChange).every(input => input.source === undefined && input.controlSessionId === "negotiated-control"));

 await negotiatedViewer.refresh();
 await new Promise(resolve => setImmediate(resolve));
 await negotiatedViewer.refresh();
 assert.ok(negotiatedCaptures.at(-1)?.desktopVideoMetadata, "unconfirmed status metadata keeps the legacy refresh path");
});

test("the phone preview renders named live activity, uses the exact stop ID and hides a rotated pointer", async t => {
 const file = new URL("../../src/plugins/io.rabiroute.manager.core/web/computer/RabiPhoneScreenControl.vue", import.meta.url);
 const require = createRequire(file), vue = require("vue");
 const descriptor = parse(fs.readFileSync(file, "utf8")).descriptor;
 const script = compileScript(descriptor, { id: "phone-live" });
 const template = compileTemplate({ source: descriptor.template!.content, filename: file.pathname, id: "phone-live",
   compilerOptions: { bindingMetadata: script.bindings } });
 assert.deepEqual(template.errors, []);
 const loaders: (() => void)[] = [], cleanup: (() => void)[] = [], timed = new Map<number, () => void>();
 const visibility = new Set<() => void>();
 const document = { hidden: false, addEventListener(_name: string, fn: () => void) { visibility.add(fn); },
   removeEventListener(_name: string, fn: () => void) { visibility.delete(fn); } };
 let timerId = 0;
 const running = { state: "sharing", layoutRevision: "phone-view-1", activity: {
   observations: [{ id: "watch", label: "观察者" }],
   operation: { requestId: "external-input", label: "操作会话" },
   pointer: { requestId: "external-input", label: "操作会话", kind: "swipe", x: .7, y: .4, startX: .4, startY: .4, remainingMs: 900 }
 } };
 let status: Record<string, unknown> = running;
 const calls: Record<string, unknown>[] = [];
 const request = async (_phone: unknown, body: Record<string, unknown>) => {
   calls.push(body);
   if (body.action === "input.cancel") {
     status = { state: "sharing", layoutRevision: "phone-view-1", activity: { observations: running.activity.observations } };
     return { state: "cancel-requested" };
   }
   return status;
 };
 const load = (code: string) => {
   const module = { exports: {} as any };
   vm.runInNewContext(transformSync(code, { loader: "ts", format: "cjs" }).code, { module, exports: module.exports,
     AbortController, performance, document, window: new EventTarget(),
     setTimeout: (fn: () => void) => { timed.set(++timerId, fn); return timerId; }, clearTimeout: (id: number) => timed.delete(id),
     require(name: string) {
       if (name === "vue") return { ...vue, onMounted: (fn: () => void) => loaders.push(fn), onBeforeUnmount: (fn: () => void) => cleanup.push(fn) };
       if (name === "./phoneScreenFeedback") return phoneFeedback;
       if (name.endsWith("/i18n/index")) return i18n;
       if (name.endsWith("/managerApi")) return { managerAccessToken: () => "" };
       if (name.endsWith("/browserUuid")) return { browserUuid: () => "manual-id" };
       if (name.endsWith("/rabiLinkHomeClient")) return { requestPhoneScreenOperation: request };
       return require(name);
     } });
   return module.exports;
 };
 const phone = { id: "phone-fixture", guid: "", capabilities: ["phone-input-v1"], online: true };
 const model = load(script.content).default.setup({ phone }, { expose() {} });
 t.after(() => cleanup.forEach(fn => fn()));
 const { render } = load(template.code);
 const html = () => {
   const app = vue.createSSRApp({ props: ["phone"], render, setup: () => model }, { phone });
   app.config.warnHandler = () => {};
   return renderToString(app);
 };
 model.acceptCapture({ mimeType: "image/png", data: "dGVzdA==",
   source: { instanceId: "phone-fixture", frameId: "phone-frame-1", layoutRevision: "phone-view-1" } });
 loaders.forEach(fn => fn());
 await new Promise(resolve => setImmediate(resolve));
 const visible = await html();
 assert.match(visible, /观察者 正在看你的屏幕/);
 assert.match(visible, /操作会话 正在操作你的手机/);
 assert.match(visible, /phone-touch-point near-right[^>]*left:70%;top:40%/);
 assert.match(visible, /x1="40" y1="40" x2="70" y2="40"/);
 model.source.value = { ...model.source.value, layoutRevision: "rotated" };
 assert.doesNotMatch(await html(), /phone-touch-point/);
 await model.readInput("input.cancel", "external-input");
 await new Promise(resolve => setImmediate(resolve));
 assert.deepEqual(JSON.parse(JSON.stringify(calls[1])), { action: "input.cancel", requestId: "external-input" });
 assert.doesNotMatch(await html(), /正在操作你的手机/);
 assert.match(await html(), /观察者 正在看你的屏幕/);
 document.hidden = true;
 visibility.forEach(fn => fn());
 assert.equal(timed.size, 0);
 assert.doesNotMatch(await html(), /正在看你的屏幕/);
});

test("Android display UI opens only on request, retries the original ID and closes the selected surface", async () => {
 const component = new URL("../../src/plugins/io.rabiroute.manager.core/web/computer/AndroidDisplayRow.vue", import.meta.url);
 const require = createRequire(component), vue = require("vue");
 const script = compileScript(parse(fs.readFileSync(component, "utf8")).descriptor, { id: "android-display" });
 const module = { exports: {} as any };
 const calls: unknown[] = [], refresh: string[] = [];
 let uuid = 0;
 vm.runInNewContext(transformSync(script.content, { loader: "ts", format: "cjs" }).code, {
   module, exports: module.exports, AbortController,
   require(name: string) {
     if (name === "vue") return { ...vue, onBeforeUnmount() {} };
     if (name.endsWith("/i18n/index")) return i18n;
     if (name.endsWith("/managerApi")) return { managerAccessToken: () => "" };
     if (name.endsWith("/browserUuid")) return { browserUuid: () => "open-" + ++uuid };
     if (name.endsWith("/rabiLinkHomeClient")) return {
       async requestDeviceScreenOperation(target: unknown, action: { action: string }) {
         calls.push(JSON.parse(JSON.stringify({ target, action })));
         if (calls.length === 1) throw new Error("response timed out");
         return { state: action.action === "display.close" ? "closed" : "opened" };
       }
     };
     if (name.endsWith(".vue")) return { __esModule: true, default: {} };
     return require(name);
   }
 });
 const target = { kind: "android-display", bridgeId: "lab", ownerDeviceId: "bridge-pc" };
 const mount = (selected: typeof target & { surfaceId?: string }) => module.exports.default.setup(
   { entry: { name: "Lab", online: true, target: selected } },
   { expose() {}, emit(event: string) { refresh.push(event); } });
 const bridge = mount(target);
 assert.equal(calls.length, 0);
 await bridge.action();
 await bridge.action();
 assert.deepEqual(calls, Array(2).fill({ target, action: { action: "display.open", requestId: "open-1" } }));
 const active = { ...target, surfaceId: "second-display" };
 await mount(active).action();
 assert.deepEqual(calls.at(-1), { target: active, action: { action: "display.close" } });
 assert.deepEqual(refresh, ["refresh", "refresh"]);
});
test("a computer row shows the icon for the system it actually reports",async t=>{const f=fixture(t);f.props.target.platform="win32-x64";let html=await renderRow(f);assert.ok(html.includes("mdi-microsoft-windows"),html);f.props.target.platform="darwin-arm64";html=await renderRow(f);assert.ok(html.includes("mdi-apple"),html);f.props.target.platform="linux-x64";html=await renderRow(f);assert.ok(html.includes("mdi-linux"),html);f.props.target.platform=undefined;html=await renderRow(f);assert.ok(html.includes("mdi-monitor"),html);});
test("a phone card keeps its system icon and phone tag with settings closed",async t=>{
 const component=new URL("../../src/plugins/io.rabiroute.manager.core/web/computer/RabiPhoneControlRow.vue",import.meta.url);const require=createRequire(component);const vue=require("vue");const source=fs.readFileSync(component,"utf8");const descriptor=parse(source).descriptor;const cleanup:Array<()=>void>=[];
 const script=compileScript(descriptor,{id:"merged-phone-row"});const template=compileTemplate({source:descriptor.template!.content,filename:component.pathname,id:"merged-phone-row",compilerOptions:{bindingMetadata:script.bindings}});assert.deepEqual(template.errors,[]);
 const code=transformSync(script.content,{loader:"ts",format:"cjs"}).code;const module={exports:{} as any};
 const operations: string[] = [];
 const changes: boolean[] = [];
 let grant = true;
 vm.runInNewContext(code, {module, exports:module.exports, structuredClone, AbortController, Set, Map, Date, console,
   require(name:string) {
     if (name === "./DeviceControlCard.vue") return deviceCardFixture(vue);
     if (name === "vue") return {...vue, onBeforeUnmount:(fn:()=>void)=>cleanup.push(fn)};
     if (name.endsWith("/i18n/index")) return i18n;
     if (name.endsWith("rabiLinkHomeClient")) return {
       async requestPhoneFileOperation(_phone:unknown, body:{action:string}) {
         operations.push(body.action);
         return { enabled:true, permissionGranted:grant };
       }
     };
     if (name.endsWith(".vue")) return { __esModule:true, default:vue.defineComponent({
       props:{device:Object,title:String}, setup(){return ()=>vue.h("div",{"data-component":name});}
     }) };
     return require(name);
   }
 });
 const props=vue.reactive({phone:{id:"phone-1",guid:"guid-1",name:"我的手机",online:true,capabilities:["phone-file-control-v1"],displayName:"我的手机"},settingsOpen:false,active:true});
 const scope=vue.effectScope();const model=scope.run(()=>module.exports.default.setup(props,{expose(){},emit(event:string,value:boolean){if(event==='update:settingsOpen') changes.push(value);}}));t.after(()=>{for(const fn of cleanup)fn();scope.stop();});await vue.nextTick();
 const renderCode=transformSync(template.code,{loader:"ts",format:"cjs"}).code;const renderModule={exports:{} as any};
 vm.runInNewContext(renderCode,{module:renderModule,exports:renderModule.exports,require:(name:string)=>name==="vue"?vue:require(name)});
 const app=vue.createSSRApp({props:["phone","settingsOpen","active"],setup:()=>model,render:renderModule.exports.render},props);
 for(const name of new Set(source.match(/<v-[a-z-]+/g)?.map(value=>value.slice(1))||[]))app.component(name,{inheritAttrs:false,setup(_p:unknown,{slots,attrs}:any){return ()=>vue.h("div",attrs,slots.default?.());}});app.config.warnHandler=()=>{};
 const html=await renderToString(app);assert.ok(html.includes("我的手机"),html);assert.ok(html.includes("mdi-android"),html);assert.ok(html.includes("手机"),html);assert.equal(html.includes("刷新状态"),false);
 assert.match(html, /device-control-card__status/);
 assert.match(html, /device-card-file/);
 assert.deepEqual(operations, []);
 await model.updateStatus(undefined, true);
 assert.equal(model.showFiles.value, true);
 assert.deepEqual(operations, ["file.settings.read"]);
 props.phone.guid = "guid-2";
 assert.equal(model.showFiles.value, false);
 grant = false;
 await model.updateStatus(undefined, true);
 assert.deepEqual(changes,[true]);
 assert.equal(model.showFiles.value, false);
 props.settingsOpen = true;
 await vue.nextTick();
 assert.deepEqual(operations, ["file.settings.read","file.settings.read"]);
 props.settingsOpen = false;
 await vue.nextTick();
 grant = true;
 const pending = model.updateStatus(undefined, true);
 props.phone.guid = "guid-3";
 await pending;
 assert.equal(model.showFiles.value, false);
});
test("six graphical objects retain capture-space coordinates without input dispatch",()=>{const point=drawingPoint(150,100,{left:50,top:50,width:200,height:100},1000,500);assert.deepEqual(point,{x:500,y:250});for(const type of ["rect","ellipse","arrow","path","text","highlight"]){const object=drawingObject("same",type,[{x:20,y:30},{x:10,y:5}],"plain",{});assert.equal(object.type,type);if(type==="path"||type==="arrow")assert.equal(object.points?.length,2);else assert.deepEqual(object.bounds,{x:10,y:5,width:10,height:25});}});

test("a reduced background preview projects two named pointers from the exact receiver geometry", () => {
 const source = { captureMethod: "window-print", minimized: true, windowId: "a", pid: 7,
   previewClient: { receiverId: "b", revision: "current", x: 8, y: 31, width: 314, height: 211, frameWidth: 330, frameHeight: 250 } };
 const image = { source, width: 160, height: 121 };
 const point = { id: "a", label: "会话甲", color: "#b6a0ff", space: "window-client", windowId: "a", pid: 7,
   receiverId: "b", clientRevision: "current", x: 72, y: 81 };
 const second = { ...point, id: "b", label: "会话乙", color: "#ffb465" };
 const irrelevant = [
   { ...point, windowId: "c" }, { ...point, pid: 8 }, { ...point, receiverId: "a" },
   { ...point, clientRevision: "old" }, { ...point, y: 222 }, { ...point, space: "desktop" }
 ];
 const rendered = windowPreviewPointers(image, [point, second, ...irrelevant]);
 assert.deepEqual(rendered, [
   { id: "a", label: "会话甲", color: "#b6a0ff", x: 80 / 330 * 100, y: 112 / 250 * 100, labelOffset: 0 },
   { id: "b", label: "会话乙", color: "#ffb465", x: 80 / 330 * 100, y: 112 / 250 * 100, labelOffset: 1 }
 ]);
 assert.equal(windowPreviewPointers(image, [second])[0]?.label, "会话乙");
 assert.deepEqual(windowPreviewPointers({ source: { ...source, previewClient: undefined } }, [point]), []);
});

test("explicit input exit is not blocked behind a slow screenshot",async t=>{const f=fixture(t,true);f.model.control.value={controlSessionId:"control",state:"active"};const capture=f.model.run({action:"screen.capture"});await f.model.run({action:"control.end"});assert.deepEqual(f.calls.map(call=>call.action),["screen.capture","control.end"]);f.resolveCapture({mimeType:"image/png",data:"fixture"});await capture;});

test("leaving the active tab invalidates an in-flight frame before returning",async t=>{const f=fixture(t,true);const capture=f.model.run({action:"screen.capture"});f.props.active=false;await f.flush();f.resolveCapture({mimeType:"image/png",data:"old"});await capture;f.props.active=true;await f.flush();assert.equal(f.model.image.value,undefined);});

test("closing settings invalidates an old screenshot before reopening",async t=>{const f=fixture(t,true);f.props.settingsOpen=true;await f.flush();const capture=f.model.run({action:"screen.capture"});f.props.settingsOpen=false;await f.flush();f.resolveCapture({mimeType:"image/png",data:"old"});await capture;f.props.settingsOpen=true;await f.flush();assert.equal(f.model.image.value,undefined);});

test("computer English interface translates actual SFC labels and every shared setting title",t=>{i18n.setLocale("en");t.after(()=>i18n.setLocale("zh-CN"));const f=fixture(t);assert.equal(f.model.t("电脑控制"),"Computer control");for(const key of ["电脑控制","开始手动控制","退出控制","停止跟踪","清除标注","观察来源","本次输入","在电脑显示静态标注","控制体验、标注与资源参数"]) {assert.ok(coreTranslations.en[key as keyof typeof coreTranslations.en] || englishCatalog[key],key);assert.ok(coreTranslations.ja[key as keyof typeof coreTranslations.ja] || japaneseCatalog[key],key);}function walk(value:unknown){if(!value||typeof value!=="object")return;for(const [key,child]of Object.entries(value)){if(["title","description"].includes(key)&&typeof child==="string"&&/[\u4e00-\u9fff]/.test(child))assert.notEqual(i18n.translateText(child,"en"),child,child);else walk(child);}}walk(computerSettingsSchema);});

test("live invalidation is coalesced, metadata-only, and detached when settings close",async t=>{const f=fixture(t);f.props.settingsOpen=true;await f.flush();assert.equal(f.eventListeners.size,1);const before=f.calls.length;f.notify();f.notify();await f.flush();assert.equal(f.calls.length-before,2);assert.ok(f.calls.every(value=>["control.status","annotation.status"].includes(String(value.action))));f.props.settingsOpen=false;await f.flush();assert.equal(f.eventListeners.size,0);const after=f.calls.length;f.notify();await f.flush();assert.equal(f.calls.length,after);});
test("absent original control never appears active merely because its ID remains",async t=>{const f=fixture(t);f.model.control.value={controlSessionId:"original",state:"absent"};assert.equal(f.model.controlling.value,false);});

test("new live status read wins over an older in-flight control snapshot",async t=>{const f=fixture(t);let controlReads=0;let old!:(value:Record<string,unknown>)=>void;f.props.client.action=async(_target:unknown,body:Record<string,unknown>)=>{f.calls.push(body);if(body.action==="control.status"){controlReads++;if(controlReads===1)return new Promise(resolve=>old=resolve);return {state:"ended",controlSessionId:"same"};}return {layers:[]};};f.props.settingsOpen=true;await f.flush();f.notify();await f.flush();assert.equal(f.model.control.value.state,"ended");old({state:"active",controlSessionId:"same"});await f.flush();assert.equal(f.model.control.value.state,"ended");assert.equal(controlReads,2);});

test("live annotation invalidation queries only known tracking IDs and updates the original summary",async t=>{const f=fixture(t);f.model.tracking.value={trackingId:"original",state:"tracking"};f.props.client.action=async(_target:unknown,body:Record<string,unknown>)=>{f.calls.push(body);return body.action==="annotation.status"?{layers:[]}:body.action==="annotation.track.status"?{trackingId:body.trackingId,state:"stopped"}:{state:"absent"};};f.props.settingsOpen=true;await f.flush();assert.equal(f.model.tracking.value.state,"stopped");assert.equal(f.model.trackingActive.value,false);assert.deepEqual(f.calls.filter(call=>call.action==="annotation.track.status").map(call=>call.trackingId),["original"]);});

async function renderRow(f:ReturnType<typeof fixture>) {const component=new URL("../../src/plugins/io.rabiroute.manager.core/web/computer/ComputerControlRow.vue",import.meta.url);const require=createRequire(component);const source=fs.readFileSync(component,"utf8");const descriptor=parse(source).descriptor;const script=compileScript(descriptor,{id:"legacy-computer-render"});const template=compileTemplate({source:descriptor.template!.content,filename:component.pathname,id:"legacy-computer-render",compilerOptions:{bindingMetadata:script.bindings}});assert.deepEqual(template.errors,[]);const code=transformSync(template.code,{loader:"ts",format:"cjs"}).code;const module={exports:{} as any};vm.runInNewContext(code,{module,exports:module.exports,require:(name:string)=>name==="vue"?f.vue:require(name)});const app=f.vue.createSSRApp({props:["target","latestVersion","client","settingsOpen","active","events"],setup:()=>f.model,render:module.exports.render},f.props);for(const name of new Set(source.match(/<v-[a-z-]+/g)?.map(value=>value.slice(1)) || []))app.component(name,{inheritAttrs:false,setup(_props:unknown,{slots,attrs}:any){return ()=>f.vue.h("div",attrs,slots.default?.());}});app.config.warnHandler=()=>{};return renderToString(app);}
test("old host settings404 preserves rendered files and terminal entry through actual SFC and fake HTTP",async t=>{const f=fixture(t);const urls:string[]=[];const request=async(url:RequestInfo|URL,init?:RequestInit)=>{urls.push(String(url));if(String(url).endsWith("/computer-settings"))return Response.json({code:-1,message:"HTTP 404: settings are not provided by this version"},{status:404});if(String(url).endsWith("/computer")){const body=JSON.parse(String(init?.body));assert.equal(body.action,"file.stat");return Response.json({code:0,data:{path:"D:/fixture",size:3,version:"v1",chunkBytes:65536}});}if(String(url).endsWith("/terminals"))return Response.json({code:0,data:{shells:["cmd"],sessions:[]}});throw new Error("Unexpected old-host request "+url);};Object.assign(f.props.target,{ownerDeviceId:"older-host",capabilities:["files","windows","screenshots"],terminalShells:["cmd"]});f.props.client=new ComputerControlClient(request as typeof fetch);f.props.settingsOpen=true;await f.flush();assert.equal(f.model.draft.value,undefined);assert.match(f.model.settingsError.value,/404/);assert.equal(f.model.available("files"),true);assert.equal(f.model.available("terminal"),true);assert.equal(f.model.available("input"),false);assert.equal(f.model.available("annotation"),false);const html=await renderRow(f);assert.ok(html.includes('data-computer-component="DeviceComputerFiles.vue"'));assert.ok(html.includes("data-computer-terminal"));assert.ok(html.includes("打开终端"));assert.equal(html.includes("控制体验、标注与资源参数"),false);assert.equal(html.includes("保存设置"),false);await f.model.run({action:"file.stat",path:"D:/fixture"});assert.equal(f.model.receipt.value.version,"v1");f.model.openTerminal();assert.equal(f.model.terminal.value,true);const terminal=new RemoteTerminalClient("local","",request as typeof fetch,"older-host");assert.deepEqual((await terminal.request<{shells:string[]}>()).shells,["cmd"]);assert.equal(urls.filter(url=>url.endsWith("/computer-settings")).length,1);assert.equal(urls.some(url=>url.endsWith("/computer")&&url.includes("control.status")),false);});
test("missing new settings retains explicit old enabled=false and never invents support",async t=>{const f=fixture(t);Object.assign(f.props.target,{enabled:false,capabilities:undefined});f.props.client.settings=async()=>{throw new Error("settings404");};f.props.settingsOpen=true;await f.flush();assert.equal(f.model.enabled.value,false);assert.equal(f.model.available("input"),false);assert.equal(f.model.available("annotation"),false);assert.equal(f.saves.length,0);});

test("uncertain control is not active input but retains original end and status recovery", async t => {
  const f = fixture(t);
  f.props.settingsOpen = true;
  await f.flush();
  f.model.control.value = { controlSessionId: "original", state: "uncertain" };
  assert.equal(f.model.controlling.value, false);
  assert.equal(f.model.hasControlSession.value, true);
  assert.equal(f.model.controlSummary.value, "控制状态待确认");
  const html = await renderRow(f);
  assert.ok(html.includes("控制状态待确认"));
  assert.ok(!html.includes(">正在控制<"));
  assert.match(html, /data-computer-component="ComputerControlInput.vue" data-disabled="true"/);
  await f.model.endControl();
  await f.flush();
  assert.equal(f.calls.at(-1)?.action, "control.end");
  assert.equal(f.calls.at(-1)?.controlSessionId, "original");
});
test("paused and failed tracking render their real state with the original stop path",async t=>{const f=fixture(t);for(const [state,label]of [["paused","跟踪已暂停"],["failed","跟踪失败"]]){f.model.tracking.value={trackingId:"original-tracking",state};assert.equal(f.model.trackingActive.value,false);assert.equal(f.model.hasTrackingWork.value,true);const html=await renderRow(f);assert.ok(html.includes(label));assert.ok(!html.includes(">跟踪中<"));await f.model.stopTracking();assert.equal(f.calls.at(-1)?.action,"annotation.track.stop");assert.equal(f.calls.at(-1)?.trackingId,"original-tracking");}});

test("starting, ending and unknown original sessions remain recoverable without enabling input", async t => {
  const f = fixture(t);
  f.props.settingsOpen = true;
  await f.flush();
  for (const [state, label] of [["starting", "正在进入控制"], ["ending", "正在退出控制"], ["future-pending-state", "控制状态待确认"]]) {
    f.model.control.value = { controlSessionId: "original-pending", state };
    assert.equal(f.model.hasControlSession.value, true);
    assert.equal(f.model.controlling.value, false);
    assert.equal(f.model.controlSummary.value, label);
    const html = await renderRow(f);
    assert.ok(html.includes(label));
    assert.match(html, /data-computer-component="ComputerControlInput.vue" data-disabled="true"/);
    await f.model.endControl();
    await f.flush();
    assert.equal(f.calls.at(-1)?.action, "control.end");
    assert.equal(f.calls.at(-1)?.controlSessionId, "original-pending");
  }
  f.model.control.value = { controlSessionId: "original-pending", state: "ended" };
  assert.equal(f.model.hasControlSession.value, false);
});

test("a late screenshot for an earlier target cannot replace the latest requested computer image",async t=>{const f=fixture(t);let release!:(value:Record<string,unknown>)=>void;f.props.client.action=async(target:any,body:Record<string,unknown>)=>body.action!=="screen.capture"?{state:"absent"}:target.instanceId==="local"?new Promise(resolve=>release=resolve):{mimeType:"image/png",data:"new-image",width:1,height:1};const pending=f.model.run({action:"screen.capture"});f.props.target={...f.props.target,id:"latest",instanceId:"latest",name:"Latest"};await f.flush();await f.model.run({action:"screen.capture"});release({mimeType:"image/png",data:"old-image",width:1,height:1});await pending;assert.equal(f.model.image.value.data,"new-image");assert.equal(f.props.target.name,"Latest");});
test("mismatching settings readback retains submitted draft and accepted receipt without automatic overwrite", async t => {
  const f = fixture(t);
  let patches = 0;
  f.props.client = new ComputerControlClient(async (_url, init) => {
    if (init?.method === "PATCH") {
      patches++;
      return Response.json({ code: 0, data: { settings: { enabled: false }, schema: computerSettingsSchema, revision: '"v2"', execution: "applied" } },
        { headers: { etag: '"v2"' } });
    }
    return Response.json({ code: 0, data: { settings: { enabled: true }, schema: computerSettingsSchema, revision: '"v3"' } },
      { headers: { etag: '"v3"' } });
  });
  await f.model.loadSettings();
  f.props.settingsOpen = true;
  await f.flush();
  f.model.edit(["enabled"], false);
  await f.flush();
  assert.equal(patches, 1);
  assert.equal(f.model.draft.value.readbackUnconfirmed, true);
  assert.equal(f.model.draft.value.value.enabled, false);
  assert.equal(f.model.draft.value.saved.settings.enabled, true);
  assert.match(f.model.draft.value.application.readbackIssue, /修改已提交/);
  f.model.edit(["control", "showPointer"], false);
  await f.flush();
  assert.equal(patches, 1);
  const html = await renderRow(f);
  assert.ok(html.includes("修改已提交，回读待确认"));
  assert.ok(!html.includes("未保存："));
});
