import { listenForFixtureFetch } from "./nativeHttpTestClient.js";
import type {ComputerSettingsDefinition} from "../../apps/rabi-agent/lib/computer-control-contract.mjs";
import {normalizeComputerSettings as normalizeSettingsForAssertion} from "../../apps/rabi-agent/lib/computer-control-contract.mjs";
import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import { once, EventEmitter } from "node:events";
import { WebSocket } from "ws";
import { ManagerLocalComputer } from "./managerLocalComputer.js";
import { LanAgentRegistry } from "./lanAgentRegistry.js";
import { LanAgentAuthority } from "./lanAgentAuthority.js";
import { ManagerConfigRepository } from "./configRepository.js";
import { ManagerPluginRouteRegistry } from "./managerPluginRouteRegistry.js";
import { markAuthenticatedConnectionRequest } from "./connectionRequestAccess.js";
import { webGuiComputerSource } from "./deviceControlCall.js";
import { computerAgentSession } from "./computerTaskLifecycle.js";
import { createLanAgentManagementOperations, type LanAgentRoutesContext } from "../plugins/io.rabiroute.manager.core/src/manager/lanAgentRoutes.js";
import { createApiDiscoveryOperations } from "../plugins/io.rabiroute.manager.agent-communication/src/manager/apiDiscoveryRoutes.js";
import { createLanAgentComputerOperations } from "../plugins/io.rabiroute.manager.core/src/manager/lanAgentComputerRoutes.js";
import { createUnifiedSearchOperation } from "./unifiedSearchOperations.js";
import { COMPUTER_CAPTURE_TRANSPORT_HEADER } from "../shared/peerTunnelContract.js";


const agentHeaders = { "x-rabiroute-agent-type": "codex", "x-rabiroute-session-id": "fixture-agent" };

async function fixture(t: import("node:test").TestContext, makeLocal?: (instanceId:string,emit:(event:Record<string,unknown>)=>void,config:ManagerConfigRepository,root:string)=>ManagerLocalComputer, resolveDefinition?:()=>ComputerSettingsDefinition) {
 const root=fs.mkdtempSync(path.join(os.tmpdir(),"computer-api-"));
 const changedEvents=new EventEmitter();
 const config=new ManagerConfigRepository({rootDir:root,managerPort:1,resolveComputerDefinition:resolveDefinition});
 const authority=new LanAgentAuthority({statePath:path.join(root,"authority.json"),resolveComputerDefinition:resolveDefinition});
 const registry:LanAgentRegistry=new LanAgentRegistry({executionSource:(request,body)=>webGuiComputerSource(request,body,"fixture-manager")??computerAgentSession(request,registry.localInstanceId,body)??{sourceId:"fixture-manager"},createLocalComputer:makeLocal ? (id,emit)=>makeLocal(id,emit,config,root) : undefined,statePath:path.join(root,"registry.json"),computerSettingsDefinition:()=>config.getComputerSettingsDefinition(),computerExecutionSettings:id=>id===registry.localInstanceId?config.readComputerExecutionSettings():authority.getComputerExecutionSettings(id),computerSettingsRaw:id=>id===registry.localInstanceId?config.readComputerSettingsRaw():authority.getComputerSettingsRaw(id),onComputerChanged:id=>changedEvents.emit("computer",id),authenticateNode:token=>authority.acquireConnectionLease(token),nodeEnabled:id=>authority.isNodeEnabled(id),computerSettings:(id,refresh)=>id===registry.localInstanceId?config.readComputerSettings(refresh):authority.getComputerSettings(id,refresh),patchComputerSettings:(id,patch,version,paths)=>id===registry.localInstanceId?config.patchComputerSettings(patch,version,paths):authority.patchComputerSettings(id,patch,version,paths)});
 const api=new ManagerPluginRouteRegistry(undefined,{identity:()=>({applicationGenerationId:"fixture-app",managerInstanceId:"fixture-manager",pluginGenerationId:"fixture-plugins"})});
 const context={registry,authority,enabled:()=>true,readJsonBody:async()=>{throw Error("registry owns decoding")},jsonResponse:()=>{},isReleaseRequestAuthorized:()=>false,isManagementRequestAuthorized:()=>false,releases:{} } as unknown as LanAgentRoutesContext;
 const registrations=[api.registerOperations("computer-settings",createLanAgentManagementOperations(context)),api.registerOperations("discovery",createApiDiscoveryOperations(api)),api.registerOperations("computer",createLanAgentComputerOperations(context))];
 const server=http.createServer((request,response)=>{markAuthenticatedConnectionRequest(request);if(!api.handle(request,new URL(request.url!,"http://localhost"),response))response.writeHead(404).end();});
 const detach=registry.attach(server,{getToken:()=>"fixture",enabled:()=>true});
 const port = await listenForFixtureFetch(server);
 const base = `http://127.0.0.1:${port}`;
 t.after(async()=>{for(const registration of registrations)await registration.dispose();await registry.stopLocalComputer();detach();registry.close();await new Promise<void>(resolve=>server.close(()=>resolve()));fs.rmSync(root,{recursive:true,force:true});});
 const settingsPath=`/api/lan-agent/instances/${registry.localInstanceId}/computer-settings`;
 return {base,config,authority,registry,api,settingsPath,changedEvents,context,async replaceComputerDefinition(definition:ComputerSettingsDefinition){await registrations[2]!.dispose();registrations[2]=api.registerOperations("computer-B",createLanAgentComputerOperations({...context,computerSettingsDefinition:definition}));}};
}
test("same-origin WebGUI opens, injects and ends its own desktop session without an Agent identity", async t => {
  const sent: { action: string; body: any }[] = [];
  const f = await fixture(t, (instanceId, emit, config, root) => new ManagerLocalComputer({
    instanceId, emit, stateDirectory: path.join(root, "desktop"), getSettings: () => config.readComputerSettingsRaw(),
    computerServiceOptions: { nativeFactory: () => Object.assign(new EventEmitter(), {
      async request(action: string, body: any) {
        sent.push({ action, body });
        if (action === "control.begin") return { state: "active", webLiveInput: true };
        if (action === "input.execute") return { state: "injected", completedActions: 1 };
        if (action === "screen.capture") return { mimeType: "image/png", width: 32, height: 32,
          bounds: { x: 0, y: 0, width: 32, height: 32 }, capturedAt: "2026-01-01T00:00:00.000Z", data: "fixture-png" };
        return { state: "ended" };
      },
      async close() {}
    }) }
  }));
  const endpoint = f.base + "/api/lan-agent/instances/" + f.registry.localInstanceId + "/computer";
  const firstTab = "96a1786e-2e67-41a6-8e83-f9b30009df3a";
  const secondTab = "76fb50df-9316-4c75-8e9f-9da6fe92da0c";
  async function post(command: Record<string, unknown>, token = firstTab, origin = f.base, headers = {}) {
    const response = await fetch(endpoint, {
      method: "POST", headers: { "content-type": "application/json", origin, ...headers },
      body: JSON.stringify({ ...command, webSessionToken: token })
    });
    return { response, body: await response.json() as any };
  }
  const begin = { action: "control.begin", requestId: "browser-desktop" };
  const crossOrigin = await post(begin, firstTab, "https://untrusted.invalid");
  assert.equal(crossOrigin.response.status, 400);
  const agent = await post({ ...begin, intent: "Test browser identity isolation" }, firstTab, f.base, agentHeaders);
  assert.equal(agent.response.status, 403);
  assert.equal(sent.length, 0);

  const captured = await post({ action: "screen.capture", scope: "virtual" });
  assert.equal(captured.response.status, 200, JSON.stringify(captured.body));
  assert.equal(captured.response.headers.get(COMPUTER_CAPTURE_TRANSPORT_HEADER), "local");
  const started = await post(begin);
  assert.equal(started.response.status, 200, JSON.stringify(started.body));
  assert.equal(started.response.headers.get(COMPUTER_CAPTURE_TRANSPORT_HEADER), null);
  const { controlSessionId, source, webLiveInput } = started.body.data;
  assert.equal(source.label, "WebGUI");
  assert.equal(webLiveInput, true);
  assert.ok(!JSON.stringify(started.body).includes(firstTab));
  const metadataWithoutVideo = await post({ action: "screen.capture", scope: "virtual", controlSessionId, desktopVideoMetadata: true });
  assert.equal(metadataWithoutVideo.response.status, 200, JSON.stringify(metadataWithoutVideo.body));
  assert.equal(metadataWithoutVideo.body.data.data, "fixture-png");
  assert.equal(metadataWithoutVideo.body.data.desktopVideoMetadata, undefined);
  const input = { action: "input.execute", controlSessionId, requestId: "browser-input", inputMode: "shared",
    webLiveInput: true, actions: [{ type: "click", x: 2, y: 2 }] };
  assert.equal((await post({ ...input, requestId: "other-tab-input" }, secondTab)).response.status, 409);
  const injected = await post(input);
  assert.equal(injected.response.status, 200, JSON.stringify(injected.body));
  assert.equal(injected.body.data.state, "injected");
  assert.equal(sent.find(item => item.action === "input.execute")?.body.webLiveInput, true);
  const end = { action: "control.end", controlSessionId };
  assert.equal((await post(end, secondTab)).response.status, 409);
  assert.equal((await post(end)).body.data.state, "ended");
  assert.equal(sent.filter(item => item.action === "input.execute").length, 1);

  const batch = { action: "input.perform", requestId: "browser-shared-batch", inputMode: "shared", actions: [{ type: "wait", durationMs: 0 }] };
  assert.equal((await post(batch, firstTab, "https://untrusted.invalid")).response.status, 400);
  assert.equal((await post({ ...batch, intent: "Identity isolation" }, firstTab, f.base, agentHeaders)).response.status, 403);
  const shared = await post(batch);
  assert.equal(shared.response.status, 200, JSON.stringify(shared.body));
  assert.equal(shared.body.data.state, "injected");
  assert.equal(shared.body.data.controlCleanup.state, "ended");
});

test("settings HTTP shares original owner, strong ETag and healthy public discovery",async t=>{
 const f=await fixture(t), first=await fetch(f.base+f.settingsPath);assert.equal(first.status,200);const etag=first.headers.get("etag")!;assert.match(etag,/^"sha256:[a-f0-9]{64}"$/);
 const value=await first.json() as any;assert.equal(checkedSettings(value.data).features.input,true);assert.equal(value.data.defaults.annotation.dynamicEnabled,true);assert.ok(value.data.schema.properties.features);
 const changed=await fetch(f.base+f.settingsPath,{method:"PATCH",headers:{"content-type":"application/json","if-match":etag},body:JSON.stringify({features:{files:false}})});assert.equal(changed.status,200,await changed.clone().text());
 assert.equal(checkedSettings(f.config.readComputerSettings()).features.files,false);assert.equal(checkedSettings(f.config.readComputerSettings()).features.input,true);
 const conflict=await fetch(f.base+f.settingsPath,{method:"PATCH",headers:{"content-type":"application/json","if-match":etag},body:JSON.stringify({enabled:false})});assert.equal(conflict.status,409);assert.equal(checkedSettings(f.config.readComputerSettings()).enabled,true);
 const listing=await fetch(f.base+"/api/computers");assert.equal(listing.status,200);assert.equal((await listing.json() as any).data.computers[0].instanceId,f.registry.localInstanceId);
 const {createOperationSdk}=await import(new URL("../../apps/rabi-agent/lib/operation-sdk.mjs",import.meta.url).href);
 const sdk=createOperationSdk({request:async(method:string,url:string,options:any={})=>{const response=await fetch(f.base+url,{method,headers:options.headers,body:options.body});return {ok:response.ok,statusCode:response.status,headers:Object.fromEntries(response.headers),body:await response.text()};}});
 const described=await sdk.describe("manager.lan-agent.computer-settings.read");assert.equal(described.operation.id,"manager.lan-agent.computer-settings.read");
});

test("API search and describe expose the computer workflow and control lifecycle", async t => {
  const f = await fixture(t);
  const search = f.api.registerOperations("unified-search", [createUnifiedSearchOperation(f.api, {
    roles: () => [], roleDirectory: () => "unused",
    queryHistory: async () => { throw Error("An operations search must not read message history"); },
    entities: async () => { throw Error("An operations search must not read device entities"); },
  })]);
  t.after(() => search.dispose());
  const { createOperationSdk } = await import(new URL("../../apps/rabi-agent/lib/operation-sdk.mjs", import.meta.url).href);
  const sdk = createOperationSdk({ request: async (method: string, url: string, options: any = {}) => {
    const response = await fetch(f.base + url, { method, headers: options.headers, body: options.body });
    return { ok: response.ok, statusCode: response.status, headers: Object.fromEntries(response.headers), body: await response.text() };
  } });
  const id = "manager.lan-agent.computer.execute";
  const results = await Promise.all(["电脑控制", "看屏幕", "批量输入", "等待画面变化", "录屏"].map(query => sdk.search(query)));
  assert.equal(results[0].items[0].operationId, id);
  for (const { items } of results) {
    const entry = items.find((item: { operationId: string }) => item.operationId === id);
    assert.match(entry?.summary ?? "", /input\.perform.*自动进入.*capture.*control\.begin.*screen\.wait/);
  }
  assert.match(results[0].items[0].summary, /只看.*screen\.capture/);
  assert.doesNotMatch(results[0].items[0].summary, /先看画面时用 control\.begin/);
  const settings = await sdk.search("电脑控制设置");
  assert.match(settings.items[0].operationId, /^manager\.lan-agent\.computer-settings\./);
  const unified = await fetch(f.base + "/api/search?" + new URLSearchParams({ q: "电脑控制", scope: "operations" }));
  assert.equal(unified.status, 200);
  const { data } = await unified.json() as { data: { items: { excerpt: string; handle: { operationId: string } }[] } };
  assert.equal(data.items[0]?.handle.operationId, id);
  assert.equal(data.items[0]?.excerpt, results[0].items[0].summary);
  const { operation } = await sdk.describe(id);
  const description = operation.request.body.schema.description;
  for (const term of ["imageView", "readable state", "capture that area again", "captureAfter", "task-specific rules", "controlCleanup", "30 seconds"]) {
    assert.ok(description.includes(term), term);
  }
  const capture = operation.request.body.schema.anyOf.find((branch: any) => branch.properties?.action?.const === "screen.capture");
  assert.match(capture.properties.maxWidth.description, /only downsizes/);
  assert.equal(operation.effects.request.modes["screen.capture"], "read");
  assert.equal(operation.effects.request.modes["screen.wait"], "read");
  assert.equal(operation.effects.request.modes["input.perform"], "write");
  assert.equal(operation.effects.request.modes["recording.start"], "write");
  assert.equal(operation.effects.request.modes["recording.status"], "read");
  const recording = operation.request.body.schema.anyOf.find((branch: any) => branch.properties?.action?.const === "recording.start");
  assert.ok(recording.properties.windows && recording.properties.pauses && recording.required.includes("endAt"));
  assert.match(operation.recovery.description, /input\.status.*original requestId/);
});

test("identified computer calls require an intent before reaching the executor", async t => {
  const f = await fixture(t);
  const execute = t.mock.method(f.registry, "manageAgent", async () => ({ state: "completed" }));
  const endpoint = f.base + "/api/lan-agent/instances/" + f.registry.localInstanceId + "/computer";
  const send = (parameters: Record<string, unknown>, identity: Record<string, string> = agentHeaders) => fetch(endpoint, { method: "POST",
    headers: { "content-type": "application/json", ...identity }, body: JSON.stringify({ action: "windows.list", ...parameters }) });
  const rejected = await send({});
  assert.equal(rejected.status, 400);
  assert.equal((await rejected.json() as any).errorCode, "COMPUTER_INTENT_REQUIRED");
  assert.equal((await send({ intent: "   " })).status, 400);
  assert.equal((await send({ intent: "a".repeat(241) })).status, 400);
  assert.equal(execute.mock.callCount(), 0);
  assert.equal((await send({ intent: "查看测试窗口的标题" })).status, 200);
  assert.deepEqual(execute.mock.calls[0]!.arguments[2], { action: "windows.list" });
  const incomplete: Record<string, string>[] = [{}, { "x-rabiroute-call-source": "cli" }, { "x-rabiroute-agent-type": "codex" }, { "x-rabiroute-session-id": "only-id" }];
  for (const identity of incomplete) {
    const invalid = await send({ intent: "Inspect windows" }, identity);
    assert.equal(invalid.status, 400);
    assert.equal((await invalid.json() as any).errorCode, "COMPUTER_AGENT_IDENTITY_REQUIRED");
  }
  assert.equal(execute.mock.callCount(), 1);
  assert.equal((await send({}, { origin: f.base })).status, 200);
});

test("Agent recording schedules on its selected device and exposes cache policy in the same contract", { skip: process.platform !== "win32" }, async t => {
  const f = await fixture(t, (instanceId, emit, config, root) => new ManagerLocalComputer({
    instanceId, emit, stateDirectory: path.join(root, "local-computer"), getSettings: () => config.readComputerSettingsRaw(),
  }));
  const endpoint = f.base + "/api/lan-agent/instances/" + f.registry.localInstanceId + "/computer";
  const post = (body: Record<string, unknown>) => fetch(endpoint, { method: "POST",
    headers: { "content-type": "application/json", origin: f.base }, body: JSON.stringify(body) });
  const cache = await post({ action: "recording.cache.status" });
  assert.equal(cache.status, 200);
  assert.equal((await cache.json() as any).data.retentionDays, 0);
  const recordingId = "3f2226dc-ebf4-4ccc-a08c-8471a69db6c1";
  const startAt = Date.now() + 60_000;
  const accept = await post({ action: "recording.start", recordingId, startAt, endAt: startAt + 30_000, permanent: true });
  assert.equal(accept.status, 200, await accept.clone().text());
  assert.equal((await accept.json() as any).data.state, "scheduled");
  const status = await post({ action: "recording.status", recordingId });
  assert.deepEqual((await status.json() as any).data.files, []);
  const stop = await post({ action: "recording.stop", recordingId });
  assert.equal((await stop.json() as any).data.state, "cancelled");
});

test("screen wait uses the observation owner and keeps the returned capture in the media contract", async t => {
  const calls: { action: string; body: any }[] = [];
  const native = Object.assign(new EventEmitter(), {
    async request(action: string, body: any) {
      calls.push({ action, body });
      return { state: "changed", capture: { mimeType: "image/png", source: body.source } };
    },
    async close() {},
  });
  const f = await fixture(t, (instanceId, emit, config, root) => new ManagerLocalComputer({
    instanceId, emit, stateDirectory: path.join(root, "local-computer"), getSettings: () => config.readComputerSettingsRaw(),
    computerServiceOptions: { nativeFactory: () => native },
  }));
  const endpoint = `${f.base}/api/lan-agent/instances/${f.registry.localInstanceId}/computer`;
  const source = { kind: "window", scope: "window", coordinateSpace: "capture", instanceId: f.registry.localInstanceId,
    windowId: "bad1", pid: 123, frameId: "frame", imageItemId: "image", width: 100, height: 100 };
  const post = (body: unknown) => fetch(endpoint, { method: "POST", headers: { "content-type": "application/json", origin: f.base }, body: JSON.stringify(body) });
  assert.equal((await post({ action: "screen.wait", source: { frameId: "frame" } })).status, 400);
  assert.equal((await post({ action: "screen.wait", source, waitMs: 6000 })).status, 400);
  const result = await post({ action: "screen.wait", source, waitMs: 200 });
  assert.equal(result.status, 200, await result.clone().text());
  assert.deepEqual((await result.json() as any).data, { state: "changed", capture: { mimeType: "image/png", source } });
  assert.deepEqual(calls.map(call => call.action), ["screen.wait"]);
  assert.deepEqual(calls[0]!.body.source, source);
});

test("change-aware input readback waits after release and preserves the original input receipt", async t => {
  const calls: string[] = [];
  const waits: any[] = [];
  let finishWait!: (value: unknown) => void;
  let startWait!: () => void;
  const waiting = new Promise<void>(resolve => { startWait = resolve; });
  const native = Object.assign(new EventEmitter(), {
    async request(action: string, body: any, options?: { beforeSend?: () => void }) {
      options?.beforeSend?.();
      calls.push(action);
      if (action === "control.begin") return { state: "active" };
      if (action === "control.end") return { state: "ended" };
      if (action === "input.execute") {
        assert.equal(body.captureAfter, false);
        return body.requestId === "takeover"
          ? { state: "cancelled", completedActions: 0, reason: "physical-input-takeover" }
          : { state: "injected", completedActions: 1, releaseState: "released" };
      }
      if (action !== "screen.wait") throw new Error("Unexpected action " + action);
      waits.push(body);
      if (waits.length > 1) return { state: "unchanged" };
      return new Promise(resolve => { finishWait = resolve; startWait(); });
    },
    async close() {},
  });
  const f = await fixture(t, (instanceId, emit, config, root) => new ManagerLocalComputer({
    instanceId, emit, stateDirectory: path.join(root, "local-computer"),
    getSettings: () => config.readComputerSettingsRaw(), computerServiceOptions: { nativeFactory: () => native },
  }));
  const endpoint = `${f.base}/api/lan-agent/instances/${f.registry.localInstanceId}/computer`;
  const post = async (body: unknown) => {
    const r = await fetch(endpoint, { method: "POST", headers: { "content-type": "application/json", ...agentHeaders }, body: JSON.stringify({ intent: "Inspect the test operation", ...(body as object) }) });
    return { status: r.status, body: await r.json() as any };
  };
  const source = { kind: "desktop", scope: "region", coordinateSpace: "capture", instanceId: f.registry.localInstanceId,
    displayId: "display", region: { x: 0, y: 0, width: 100, height: 100 }, frameId: "region-frame", imageItemId: "region-image",
    width: 100, height: 100 };
  const input = { action: "input.perform", requestId: "readback", source: { frameId: "input-frame", imageItemId: "input-image" },
    actions: [{ type: "click", x: 10, y: 10 }], captureAfter: { waitMs: 400, source } };
  assert.equal((await post({ ...input, captureAfter: { waitMs: 400 } })).status, 400);
  assert.equal((await post({ ...input, captureAfter: { waitMs: 6000, source } })).status, 400);
  assert.deepEqual(calls, []);
  const original = post(input);
  await Promise.race([waiting, original.then(result => { throw new Error("Request returned before observation: " + JSON.stringify(result)); })]);
  const capture = { mimeType: "image/png", frameId: "new-frame", source: { ...source, frameId: "new-frame" } };
  try {
    assert.deepEqual(calls.filter(action => !["recording.presentation", "control.presentation.update"].includes(action)), ["control.begin", "input.execute", "screen.wait"]);
    assert.equal(waits[0].waitMs, 400);
    assert.deepEqual(waits[0].source, source);
    assert.equal((await post({ action: "control.status" })).body.data.state, "active");
    const next = await post({ ...input, requestId: "other-input", captureAfter: false });
    assert.equal(next.body.data.state, "injected");
  } finally {
    finishWait({ state: "changed", capture });
  }
  const response = await original;
  assert.equal(response.status, 200, JSON.stringify(response.body));
  assert.deepEqual(response.body.data.capture, capture);
  assert.equal(response.body.data.controlCleanup.state, "active");
  assert.deepEqual((await post(input)).body.data, response.body.data);
  assert.deepEqual((await post({ action: "input.status", requestId: input.requestId })).body.data.result, response.body.data);
  const unchanged = await post({ ...input, requestId: "unchanged", source, captureAfter: { waitMs: 200 } });
  assert.equal(unchanged.body.data.state, "injected");
  assert.deepEqual(unchanged.body.data.capture, { state: "unchanged" });
  const takeover = await post({ ...input, requestId: "takeover" });
  assert.equal(takeover.body.data.state, "cancelled");
  assert.equal(takeover.body.data.reason, "physical-input-takeover");
  assert.equal(waits.length, 2);
});

test("new work uses feature settings but original receipt and cleanup actions remain available",async t=>{
 const f=await fixture(t);let calls=0;
 const stub={computerExecutionSource:()=>({sourceId:"fixture"}),getComputerSettings:()=>f.config.readComputerSettings(),getComputerSettingsRaw:()=>f.config.readComputerSettingsRaw(),computerCapabilities:()=>["input","annotation","tracking","files"],manageAgent:async()=>{calls++;return {state:"absent"};}};
 const operations=createLanAgentComputerOperations({registry:stub,isManagementRequestAuthorized:()=>true} as any);
 const request=new http.IncomingMessage(new (await import("node:net")).Socket());request.headers={};
 const invoke=async(action:string)=>operations[0]!.handler({request,response:new http.ServerResponse(request),url:new URL("http://fixture/computer"),path:{instanceId:f.registry.localInstanceId},query:{},body:{action,requestId:"original-request"}} as any);
 const version=f.config.readComputerSettings();f.config.patchComputerSettings({enabled:false},version.revision);
 assert.equal((await invoke("file.read")).status,403);assert.equal(calls,0);
 for(const action of ["input.status","input.cancel","control.end","annotation.clear","annotation.track.stop","upload.status"]){const result=await invoke(action);assert.equal(result.status,200,action);}
 assert.equal(calls,6);
});

test("disabled remote computer retains its original authenticated status/cleanup/settings path",async t=>{
 const f=await fixture(t), credential=f.authority.enroll(f.authority.issueBootstrapTicket().ticket,"fixture-node");
 const socket=new WebSocket(f.base.replace("http:","ws:")+"/api/lan-agent/connect"), calls:any[]=[];
 t.after(()=>socket.close());
 const connected=new Promise<void>((resolve,reject)=>{socket.once("error",reject);socket.on("open",()=>socket.send(JSON.stringify({type:"authenticate",token:credential.token})));socket.on("message",raw=>{const message=JSON.parse(raw.toString());if(message.type==="authenticated")socket.send(JSON.stringify({type:"hello",node:{nodeId:credential.nodeId,version:"fixture",platform:"win32",agents:[],computerCapabilities:["files","input","annotation","tracking"]}}));if(message.type==="connected")resolve();if(message.type==="manageAgent"){calls.push(message);socket.send(JSON.stringify({type:"managementResult",requestId:message.requestId,result:{state:message.operation==="computer.settings"?"applied":"absent"}}));}});});
 await connected; const changed=once(f.changedEvents,"computer");socket.send(JSON.stringify({type:"computerEvent",instanceId:"untrusted-body-target"}));assert.equal((await changed)[0],credential.nodeId,"invalidation target comes from original connection, never the frame body");
 const settingsUrl=`${f.base}/api/lan-agent/instances/${credential.nodeId}/computer-settings`;
 const settings=await fetch(settingsUrl), etag=settings.headers.get("etag")!;
 const disabled=await fetch(settingsUrl,{method:"PATCH",headers:{"content-type":"application/json","if-match":etag},body:JSON.stringify({enabled:false})});assert.equal(disabled.status,200);assert.equal((await disabled.json() as any).data.execution,"applied");
 assert.equal(checkedSettings(f.authority.getComputerSettings(credential.nodeId)).enabled,false);assert.ok(f.authority.acquireConnectionLease(credential.token));
 const url=`${f.base}/api/lan-agent/instances/${credential.nodeId}/computer`;
 const invoke=(body:unknown)=>fetch(url,{method:"POST",headers:{"content-type":"application/json",origin:f.base},body:JSON.stringify(body)});
 const before=calls.length;assert.equal((await invoke({action:"file.stat",path:"C:/synthetic/blocked-by-setting"})).status,403);assert.equal(calls.length,before);
 for(const action of ["control.status","input.status","input.cancel","control.end","annotation.clear","annotation.track.stop"]){const response=await invoke({action,requestId:"original-request",controlSessionId:"original-session",trackingId:"original-tracking"});assert.equal(response.status,200,await response.clone().text());}
 const selected=calls.filter(value=>value.operation==="computer");assert.equal(selected.length,6);assert.ok(selected.every(value=>value.params._computerContext.settings===undefined),"metadata recovery does not parse or reset authoritative settings");
 const legacy=`${f.base}/api/lan-agent/instances/${credential.nodeId}/enabled`;
 const toggle=async(enabled:boolean,expectedEnabled:boolean)=>fetch(legacy,{method:"PUT",headers:{"content-type":"application/json"},body:JSON.stringify({enabled,expectedEnabled})});
 const restored=await toggle(true,false);assert.equal(restored.status,200);assert.equal((await restored.json() as any).data.execution,"applied");
 const stopped=await toggle(false,true);assert.equal(stopped.status,200);assert.equal((await stopped.json() as any).data.execution,"applied");
 assert.deepEqual(calls.filter(value=>value.operation==="computer.settings").map(value=>value.params.settings.enabled),[false,true,false],"legacy total switch reuses the same target-side settings reconciliation");
 assert.ok(f.authority.acquireConnectionLease(credential.token));

});

test("native computer faults preserve uncertainty and conflict instead of becoming settings permissions",async t=>{
 const f=await fixture(t);t.mock.method(f.registry,"computerCapabilities",()=>["input","annotation"]);
 let failure:Error;t.mock.method(f.registry,"manageAgent",async()=>{throw failure;});
 const url=`${f.base}/api/lan-agent/instances/${f.registry.localInstanceId}/computer`;
 const cases=[
  {error:Object.assign(Error("Original input result is unknown"),{code:"COMPUTER_RESULT_UNCERTAIN",uncertain:true}),status:503,uncertain:true},
  {error:Object.assign(Error("Original request content conflicts"),{code:"COMPUTER_REQUEST_CONFLICT"}),status:409,uncertain:undefined},
  {error:Object.assign(Error("Native target is unavailable before dispatch"),{code:"COMPUTER_NATIVE_START_FAILED",uncertain:false,deliveryFrameSent:false}),status:503,uncertain:false}
 ];
 for(const value of cases){failure=value.error;const response=await fetch(url,{method:"POST",headers:{"content-type":"application/json",...agentHeaders},body:JSON.stringify({intent:"Verify the original receipt error",action:"input.execute",requestId:"original-request",controlSessionId:"original-control",actions:[{type:"text",text:"not executed"}]})});const body=await response.json() as any;
 assert.equal(response.status,value.status);assert.equal(body.errorCode,value.error.code);assert.equal(body.uncertain,value.uncertain);assert.notEqual(response.status,403);assert.doesNotMatch(body.repair,/update this target's visible settings/);
 if(value.uncertain)assert.match(body.repair,/original.*Do not repeat/);if(value.error.code==="COMPUTER_NATIVE_START_FAILED")assert.equal(body.mutationOutcome,"not_started");}
 failure=Object.assign(Error("Status lookup unavailable"),{code:"COMPUTER_RESULT_UNCERTAIN",uncertain:true});
 const read=await fetch(url,{method:"POST",headers:{"content-type":"application/json",origin:f.base},body:JSON.stringify({action:"input.status",requestId:"original-request"})});const readError=await read.json() as any;
 assert.equal(read.status,503);assert.equal(readError.errorCode,"COMPUTER_RESULT_UNCERTAIN");assert.equal(readError.mutationOutcome,undefined);assert.notEqual(readError.uncertain,true);
});

test("target agentTasks setting guards prepared work and raw threads while original Node metadata/reconcile stay reachable",async t=>{
 const f=await fixture(t),credential=f.authority.enroll(f.authority.issueBootstrapTicket().ticket,"agent-work-node"),calls:any[]=[];
 const socket=new WebSocket(f.base.replace("http:","ws:")+"/api/lan-agent/connect");t.after(()=>socket.close());
 await new Promise<void>((resolve,reject)=>{socket.once("error",reject);socket.on("open",()=>socket.send(JSON.stringify({type:"authenticate",token:credential.token})));socket.on("message",raw=>{const message=JSON.parse(raw.toString());if(message.type==="authenticated")socket.send(JSON.stringify({type:"hello",node:{nodeId:credential.nodeId,version:"fixture",platform:"fixture",agents:[],agentTypes:["codex"]}}));if(message.type==="connected")resolve();if(message.type==="manageAgent"){calls.push(message);socket.send(JSON.stringify({type:"managementResult",requestId:message.requestId,result:{operation:message.operation,params:message.params,state:"observed"}}));}});});
 const current=f.authority.getComputerSettings(credential.nodeId);await f.registry.updateComputerSettings(credential.nodeId,{features:{agentTasks:false}},current.revision);
 const {createOperationSdk}=await import(new URL("../../apps/rabi-agent/lib/operation-sdk.mjs",import.meta.url).href);
 const sdk=createOperationSdk({request:async(method:string,url:string,options:any={})=>{const response=await fetch(f.base+url,{method,headers:options.headers,body:options.body});return {ok:response.ok,statusCode:response.status,headers:Object.fromEntries(response.headers),body:await response.text()};}});
 const invoke=(body:any)=>sdk.call("manager.lan-agent.agents.threads",{pathParams:{instanceId:credential.nodeId,agentId:"fixture-agent"},body:{agentAdapter:"codex",...body}});
 const before=calls.length;for(const body of [{action:"ds_bot_deliver"},{action:"create"},{action:"create_metadata"},{action:"send"},{action:"resolve"},{action:"resolve",createIfMissing:true}]){const response=await invoke(body);assert.equal(response.statusCode,403);assert.equal(response.data.errorCode,"COMPUTER_FEATURE_DISABLED");}assert.equal(calls.length,before);
 assert.throws(()=>f.registry.manageAgent(credential.nodeId,"prepared_delivery",{delivery:{deliveryId:"original",generation:"one"}}),{code:"COMPUTER_FEATURE_DISABLED"});assert.equal(calls.length,before);
 const revision=f.authority.getComputerSettings(credential.nodeId).revision;await f.registry.updateComputerSettings(credential.nodeId,{enabled:false},revision);
 for(const body of [{action:"ds_bot_catalog"},{action:"ds_bot_reconcile",deliveryId:"original"},{action:"list"},{action:"read",threadId:"original-thread"},{action:"creation_status",creationIntent:{callerKey:"agent-"+"a".repeat(64)}},{action:"resolve",title:"Existing",createIfMissing:false}]){const response=await invoke(body);assert.equal(response.statusCode,200,JSON.stringify(response));}
 const recovered=await f.registry.manageAgent(credential.nodeId,"reconcile_prepared_delivery",{delivery:{deliveryId:"original",generation:"one"}}) as any;assert.equal(recovered.operation,"reconcile_prepared_delivery");assert.equal(recovered.params.delivery.deliveryId,"original");
 for(const operation of ["scan","configure","hooks"])assert.throws(()=>f.registry.manageAgent(credential.nodeId,operation,{}),{code:"LAN_AGENT_MANAGEMENT_NOT_SENT"});
 assert.equal(calls.some(value=>value.operation==="prepared_delivery"),false);assert.ok(f.authority.acquireConnectionLease(credential.token));
});
test("raw Core local threads share the target new-work guard without blocking original metadata",async t=>{
 const f=await fixture(t),calls:any[]=[];f.context.manageLocalAgent=async(agentId,operation,body,guard)=>{guard?.();calls.push({agentId,operation,body});return {state:"original-owner",action:body.action};};
 const current=f.config.readComputerSettings();f.config.patchComputerSettings({features:{agentTasks:false}},current.revision);
 const url=`${f.base}/api/lan-agent/instances/${f.registry.localInstanceId}/agents/fixture-agent/threads`;
 const invoke=async(body:any)=>fetch(url,{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({agentAdapter:"codex",...body})});
 for(const body of [{action:"ds_bot_deliver"},{action:"create"},{action:"create_metadata"},{action:"send"},{action:"resolve"}])assert.equal((await invoke(body)).status,403);assert.equal(calls.length,0);
 f.config.patchComputerSettings({enabled:false},f.config.readComputerSettings().revision);
 for(const body of [{action:"list"},{action:"read",threadId:"accepted-thread"},{action:"creation_status"},{action:"resolve",createIfMissing:false,title:"Existing"}])assert.equal((await invoke(body)).status,200);
 assert.deepEqual(calls.map(value=>value.body.action),["list","read","creation_status","resolve"]);
});
test("Core and local real computer owner return accepted same-ID receipts after settings close, while new IDs inject nothing",async t=>{
 const requests:{action:string;body:any}[]=[];
 const native=Object.assign(new EventEmitter(),{request:async(action:string,body:any={})=>{requests.push({action,body});if(action==="input.execute")return {state:"injected",injectedEvents:1};if(action==="annotation.track.start")return {state:"tracking",trackingId:body.trackingId,targets:body.targets,effective:{rateHz:10}};return {state:action.endsWith("end")?"ended":"visible"};},close:async()=>{}});
 const f=await fixture(t,(id,emit,config,root)=>new ManagerLocalComputer({stateDirectory:path.join(root,"local"),instanceId:id,emit,getSettings:()=>checkedSettings(config.readComputerSettings()),computerServiceOptions:{nativeFactory:()=>native}}));
 t.mock.method(f.registry,"computerCapabilities",()=>["input","annotation","tracking"]);
 f.config.patchComputerSettings({annotation:{dynamicEnabled:true}},f.config.readComputerSettings().revision);
 const url=`${f.base}/api/lan-agent/instances/${f.registry.localInstanceId}/computer`;
 const invoke=async(body:any)=>{const response=await fetch(url,{method:"POST",headers:{"content-type":"application/json",...agentHeaders},body:JSON.stringify({ intent: "Inspect the test operation", ...(body as object) })});return {status:response.status,body:await response.json() as any};};
 const begin={action:"control.begin",requestId:"accepted-control"},opened=await invoke(begin);assert.equal(opened.status,200,JSON.stringify(opened.body));
 const source={instanceId:f.registry.localInstanceId,kind:"desktop",coordinateSpace:"desktop",frameId:"source-frame",width:100,height:100,bounds:{x:0,y:0,width:100,height:100}};
 const input={action:"input.execute",requestId:"accepted-input",controlSessionId:opened.body.data.controlSessionId,actions:[{type:"text",text:"synthetic"}]};
 const show={action:"annotation.show",requestId:"accepted-layer",layerId:"layer",source,objects:[{id:"box",type:"rect",bounds:{x:1,y:1,width:10,height:10}}]};
 const track={action:"annotation.track.start",requestId:"accepted-tracking",layerId:"tracking",source,taskId:"synthetic-task",targets:[{id:"target",bounds:{x:1,y:1,width:10,height:10}}]};
 const accepted=[];for(const body of [input,show,track]){const response=await invoke(body);assert.equal(response.status,200,JSON.stringify(response.body));accepted.push(response.body.data);}
 await f.registry.updateComputerSettings(f.registry.localInstanceId,{enabled:false},f.config.readComputerSettings().revision);
 const count=requests.filter(value=>["control.begin","input.execute","annotation.show","annotation.track.start"].includes(value.action)).length;
 const oldControl=await invoke(begin);assert.equal(oldControl.status,200);assert.equal(oldControl.body.data.controlSessionId,opened.body.data.controlSessionId);
 for(const [index,body] of [input,show,track].entries()){const response=await invoke(body);assert.equal(response.status,200,JSON.stringify(response.body));assert.deepEqual(response.body.data,accepted[index]);}
 for(const body of [begin,input,show,track]){const response=await invoke({...body,requestId:body.requestId+"-new"});assert.equal(response.status,403,JSON.stringify(response.body));}
 assert.equal(requests.filter(value=>["control.begin","input.execute","annotation.show","annotation.track.start"].includes(value.action)).length,count);
});

test("computer control requires identity fields and never waits for its display name", async t => {
  const calls: Array<{ action: string; body: any }> = [];
  let resolveTitle!: (name: string) => void;
  const delayedTitle = new Promise<string>(resolve => { resolveTitle = resolve; });
  let resolveLateTitle!: (name: string) => void;
  const lateTitle = new Promise<string>(resolve => { resolveLateTitle = resolve; });
  const native = Object.assign(new EventEmitter(), {
    child: {},
    async request(action: string, body: any) {
      calls.push({ action, body });
      if (action === "control.presentation.update" && body.presentationId) native.emit("name-updated", body);
      if (action === "input.execute") return { state: "completed", completedActions: 1, releaseState: "released" };
      return action === "control.begin" ? { state: "active" } : { state: "ended" };
    },
    async close() {},
  });
  const f = await fixture(t, (instanceId, emit, config, root) => new ManagerLocalComputer({
    instanceId, emit, stateDirectory: path.join(root, "local-computer"), getSettings: () => config.readComputerSettingsRaw(),
    computerServiceOptions: { nativeFactory: () => native },
  }));
  t.mock.method(f.registry, "computerObservationLabel", async (_request: http.IncomingMessage, agent?: { agentType: string; taskId: string }) => agent?.taskId === "fixture-agent" ? delayedTitle : agent?.taskId === "late-fixture" ? lateTitle : undefined);
  t.mock.method(f.registry, "computerAgentIcon", async () => "data:image/png;base64,fixture");
  const endpoint = f.base + "/api/lan-agent/instances/" + f.registry.localInstanceId + "/computer";
  const post = async (body: Record<string, unknown>, headers = {}) => {
    const response = await fetch(endpoint, { method: "POST", headers: { "content-type": "application/json", origin: f.base, ...headers }, body: JSON.stringify({ intent: "Verify the test control session", ...body }), signal: AbortSignal.timeout(2000) });
    return { status: response.status, body: await response.json() as any };
  };
  const begin = { action: "control.begin", requestId: "source-required" };
  for (const identity of [{}, { agentType: "codex" }, { agentType: " ", id: "sample" }]) {
    const missing = await post({ ...begin, ...identity });
    assert.equal(missing.status, 400);
    assert.equal(missing.body.errorCode, "COMPUTER_AGENT_IDENTITY_REQUIRED");
    assert.equal(missing.body.mutationOutcome, "not_started");
  }
  assert.equal(calls.filter(call => call.action === "control.begin").length, 0);
  assert.equal((await post({ action: "control.status" }, agentHeaders)).status, 200);

  const known = await post(begin, agentHeaders);
  assert.equal(known.status, 200, JSON.stringify(known.body));
  const presentationId = calls.filter(call => call.action === "control.begin").at(-1)?.body.source.presentationId;
  const controlSessionId = known.body.data.controlSessionId;
  assert.ok(presentationId);
  assert.equal(known.body.data.source.label, "未知 Agent");
  const batch = await post({ action: "input.execute", controlSessionId, requestId: "while-lookup-pending", actions: [{ type: "text", text: "fixture" }] }, agentHeaders);
  assert.equal(batch.body.data.state, "completed");
  assert.equal(calls.some(call => call.action === "control.presentation.update" && call.body.presentationId), false);

  const pushed = once(native, "name-updated", { signal: AbortSignal.timeout(2000) });
  resolveTitle("Fixture Agent");
  const [update] = await pushed;
  assert.deepEqual(update, { presentationId, label: "Fixture Agent", agentIcon: "data:image/png;base64,fixture" });
  const named = await post({ action: "control.status", controlSessionId });
  assert.equal(named.body.data.source.label, "Fixture Agent");
  assert.equal((await post({ action: "control.end", controlSessionId }, agentHeaders)).status, 200);

  const late = await post({ ...begin, requestId: "ends-before-name", agentType: "codex", id: "late-fixture" });
  const lateTicket = calls.filter(call => call.action === "control.begin").at(-1)?.body.source.presentationId;
  assert.equal((await post({ action: "control.end", controlSessionId: late.body.data.controlSessionId })).status, 200);
  const unknown = await post({ ...begin, requestId: "unknown-agent", agentType: "New Adapter!", id: "unresolved" });
  assert.equal(unknown.status, 200, JSON.stringify(unknown.body));
  assert.equal(calls.filter(call => call.action === "control.begin").at(-1)?.body.source.label, "未知 Agent");
  assert.equal(calls.filter(call => call.action === "control.begin").at(-1)?.body.source.agentIcon, undefined);

  const latePush = once(native, "name-updated", { signal: AbortSignal.timeout(2000) });
  resolveLateTitle("Previous controller");
  const [lateUpdate] = await latePush;
  assert.equal(lateUpdate.presentationId, lateTicket);
  const newControl = await post({ action: "control.status", controlSessionId: unknown.body.data.controlSessionId });
  assert.equal(newControl.body.data.source.label, "未知 Agent");
});

test("one input.perform owns shared press, move, hold and release and replays only its receipt",async t=>{
 const calls:Array<{action:string;body:any}>=[];
 const native=Object.assign(new EventEmitter(),{async request(action:string,body:any,options?:{beforeSend?:()=>void}){
   options?.beforeSend?.();calls.push({action,body});
   if(action==="input.execute")return {state:"completed",completedActions:body.actions.length,releaseState:"released",returnState:{cursor:"unchanged"}};
   return {state:action==="control.end"?"ended":"active"};
 },async close(){}});
 const f=await fixture(t,(id,emit,config,root)=>new ManagerLocalComputer({stateDirectory:path.join(root,"local"),instanceId:id,emit,getSettings:()=>config.readComputerSettingsRaw(),computerServiceOptions:{nativeFactory:()=>native}}));
 t.mock.method(f.registry,"computerObservationLabel",async()=>undefined);
 const url=`${f.base}/api/lan-agent/instances/${f.registry.localInstanceId}/computer`;
 const post=async(body:unknown)=>{const response=await fetch(url,{method:"POST",headers:{"content-type":"application/json",...agentHeaders},body:JSON.stringify({ intent: "Inspect the test operation", ...(body as object) })});return {status:response.status,body:await response.json() as any};};
 const source={frameId:"observed-frame",imageItemId:"shown-image",imageView:{width:640,height:360}};
 const input={action:"input.perform",requestId:"shared-held-batch",source,captureAfter:true,actions:[
   {type:"press",x:100,y:100},{type:"move",x:130,y:100,durationMs:50},{type:"wait",durationMs:90},{type:"release"},
   {type:"keyDown",keys:["W"]},{type:"keyUp",keys:["W"]}
 ]};
 assert.equal((await post({...input,actions:[{type:"press",x:100}]})).status,400);
 assert.equal((await post({...input,source:{frameId:source.frameId}})).status,400);
 assert.equal((await post({...input,source:{...source,width:640}})).status,400);
 assert.equal(calls.length,0);
 const response=await post(input);assert.equal(response.status,200,JSON.stringify(response.body));
 const receipt=response.body.data;
 assert.equal(receipt.requestId,input.requestId);assert.equal(receipt.state,"completed");
 assert.equal(receipt.completedActions,input.actions.length);assert.equal(receipt.releaseState,"released");
 assert.deepEqual(receipt.controlCleanup,{state:"active"});
 const inputCalls=calls.filter(call=>!["recording.presentation","control.presentation.update"].includes(call.action));
 assert.deepEqual(inputCalls.map(call=>call.action),["control.begin","input.execute"]);
 const [begin, execute] = inputCalls;
 assert.equal(begin!.body.inputMode,"shared");assert.equal(execute!.body.inputMode,"shared");
 assert.equal(begin!.body.source.label,"未知 Agent");
 assert.equal(execute!.body.requestId,input.requestId);assert.deepEqual(execute!.body.actions,input.actions);
 assert.deepEqual(execute!.body.source,source);
 assert.equal(execute!.body.captureSpec,undefined);
 assert.equal(execute!.body.captureAfter,true);
 assert.equal(begin!.body.controlSessionId,execute!.body.controlSessionId);
 assert.notEqual(receipt.controlSessionId,begin!.body.controlSessionId);
 assert.deepEqual((await post(input)).body.data,receipt);
 const status=await post({action:"input.status",requestId:input.requestId});assert.equal(status.status,200);
 assert.deepEqual(status.body.data.result,receipt);
 const cancel=await post({action:"input.cancel",requestId:input.requestId});assert.equal(cancel.status,200);
 assert.equal(cancel.body.data.state,"completed");
 assert.equal((await post({...input,inputMode:"exclusive"})).status,409);
 assert.equal(calls.filter(call=>!["recording.presentation","control.presentation.update"].includes(call.action)).length,2);
});

test("malformed Manager settings leave accepted status/end/clear/upload metadata usable without changing raw bytes",async t=>{
 const native=Object.assign(new EventEmitter(),{request:async(action:string)=>({state:action.endsWith("end")?"ended":"visible"}),close:async()=>{}});
 const f=await fixture(t,(id,emit,config,root)=>new ManagerLocalComputer({stateDirectory:path.join(root,"local"),instanceId:id,emit,getSettings:()=>checkedSettings(config.readComputerSettings()),computerServiceOptions:{nativeFactory:()=>native}}));
 t.mock.method(f.registry,"computerCapabilities",()=>["files","input","annotation"]);
 const post=async(body:any)=>{const response=await fetch(`${f.base}/api/lan-agent/instances/${f.registry.localInstanceId}/computer`,{method:"POST",headers:{"content-type":"application/json",...agentHeaders},body:JSON.stringify({ intent: "Inspect the test operation", ...(body as object) })});return{response,body:await response.json() as any};};
 const started=await post({action:"control.begin",requestId:"before-invalid-settings"});assert.equal(started.response.status,200);const controlSessionId=started.body.data.controlSessionId;
 await post({action:"annotation.show",requestId:"before-invalid-layer",layerId:"before-invalid-layer",source:{instanceId:f.registry.localInstanceId,kind:"desktop",coordinateSpace:"desktop"},objects:[]});
 const raw=Buffer.from('{"computerSettings":');fs.mkdirSync(path.dirname(f.config.managerConfigPath),{recursive:true});fs.writeFileSync(f.config.managerConfigPath,raw);assert.throws(()=>f.config.readComputerSettings(true));
 for(const body of [{action:"control.status",controlSessionId},{action:"control.end",controlSessionId},{action:"annotation.clear",layerId:"before-invalid-layer"},{action:"upload.status",uploadId:"12345678-1234-4234-8234-123456789abc"}]){const value=await post(body);assert.equal(value.response.status,200,JSON.stringify(value.body));}
 const bad=await post({action:"file.stat",path:"C:/not-read"});assert.notEqual(bad.response.status,200);const get=await fetch(f.base+f.settingsPath);assert.notEqual(get.status,200);assert.deepEqual(fs.readFileSync(f.config.managerConfigPath),raw);
});

test("disabled local and connector DSBot delivers recover same-ID facts without dispatching new work", async t => {
 const f=await fixture(t), credential=f.authority.enroll(f.authority.issueBootstrapTicket().ticket,"ds-bot-node"), calls:string[]=[];
 let state="accepted";
 const receipt=(body:any)=>({statusCode:200,data:{dsBot:{schemaVersion:1,state,botScopeId:body.dsBot.botScopeId,botId:body.dsBot.botId,deliveryId:body.deliveryId,sessionId:"original-part",requestId:body.deliveryId}}});
 f.context.manageLocalAgent=async(_agentId,operation,body,guard)=>{guard?.();assert.equal(operation,"threads");calls.push(String(body.action));assert.equal(body.prompt,"original message");return receipt(body);};
 const socket=new WebSocket(f.base.replace("http:","ws:")+"/api/lan-agent/connect");t.after(()=>socket.close());
 await new Promise<void>((resolve,reject)=>{socket.once("error",reject);socket.on("open",()=>socket.send(JSON.stringify({type:"authenticate",token:credential.token})));socket.on("message",raw=>{const message=JSON.parse(raw.toString());if(message.type==="authenticated")socket.send(JSON.stringify({type:"hello",node:{nodeId:credential.nodeId,version:"fixture",platform:"fixture",agents:[],agentTypes:["dsh"]}}));if(message.type==="connected")resolve();if(message.type==="manageAgent"){if(message.operation==="threads"){calls.push(message.params.action);assert.equal(message.params.prompt,"original message");}socket.send(JSON.stringify({type:"managementResult",requestId:message.requestId,result:message.operation==="threads"?receipt(message.params):{state:"observed"}}));}});});
 const local=f.config.readComputerSettings();f.config.patchComputerSettings({features:{agentTasks:false}},local.revision);
 const remote=f.authority.getComputerSettings(credential.nodeId);await f.registry.updateComputerSettings(credential.nodeId,{features:{agentTasks:false}},remote.revision);
 for(const instanceId of [f.registry.localInstanceId,credential.nodeId]){
  const url=`${f.base}/api/lan-agent/instances/${instanceId}/agents/dsh/threads`;
  for(const originalState of ["accepted","uncertain","conflict","not_found"]){
   state=originalState;
   const response=await fetch(url,{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({action:"ds_bot_deliver",agentAdapter:"dsh",dsBot:{botScopeId:"scope",botId:"bot"},deliveryId:"original-id",prompt:"original message"})});
   const body=await response.json() as any;
   assert.equal(response.status,originalState==="not_found"?403:200,JSON.stringify(body));
   if(originalState!=="not_found") assert.equal(body.result.data.dsBot.state,originalState);
   else assert.equal(body.errorCode,"COMPUTER_FEATURE_DISABLED");
  }
 }
 assert.equal(calls.length,8);assert.ok(calls.every(action=>action==="ds_bot_reconcile"));
});


test("an unavailable capability catalog does not preempt the actual owner or original receipts",async t=>{
 const nativeCalls:string[]=[];
 const f=await fixture(t,(instanceId,emit,config,root)=>new ManagerLocalComputer({instanceId,emit,stateDirectory:path.join(root,"local-computer"),getSettings:()=>config.readComputerSettingsRaw(),computerServiceOptions:{nativeFactory:()=>Object.assign(new EventEmitter(),{async request(action:string){nativeCalls.push(action);return action==="capabilities"?{protocolVersion:2}:action==="control.begin"?{visible:true,hotkey:{registered:false}}:{state:"completed",releaseState:"released"};},async close(){}})}}));
 t.mock.method(f.registry,"computerCapabilities",()=>[]);
 const url=f.base+`/api/lan-agent/instances/${f.registry.localInstanceId}/computer`;
 const post=async(body:Record<string,unknown>)=>{const response=await fetch(url,{method:"POST",headers:{"content-type":"application/json",...agentHeaders},body:JSON.stringify({ intent: "Inspect the test operation", ...(body as object) })});return {status:response.status,body:await response.json() as {data?:Record<string,unknown>;errorCode?:string}};};
 const request={action:"control.begin",requestId:"accepted-with-unavailable-discovery"};
 const first=await post(request);assert.equal(first.status,200,JSON.stringify(first.body));assert.equal(first.body.data?.state,"active");
 const snapshot=f.config.readComputerSettings();f.config.patchComputerSettings({features:{input:false}},snapshot.revision);
 const replay=await post(request);assert.equal(replay.status,200,JSON.stringify(replay.body));
 assert.equal(replay.body.data?.controlSessionId,first.body.data?.controlSessionId);
 const disabled=await post({...request,requestId:"new-disabled-control"});assert.equal(disabled.status,403);assert.equal(disabled.body.errorCode,"COMPUTER_FEATURE_DISABLED");
 assert.equal(nativeCalls.filter(action=>action==="control.begin").length,1);
});

function checkedSettings(read:{settings:unknown;diagnostics?:readonly unknown[]}) {assert.equal(read.diagnostics?.length??0,0);return normalizeSettingsForAssertion(read.settings);}

test("candidate B input contract reaches the actual target with a new backend while Host bootstrap stays A", async t => {
 const {createComputerSettingsDefinition,BOOTSTRAP_COMPUTER_SETTINGS_DEFINITION}=await import("../../apps/rabi-agent/lib/computer-control-contract.mjs");
 const data=JSON.parse(fs.readFileSync(new URL("../plugins/io.rabiroute.manager.core/assets/computer-settings.json",import.meta.url),"utf8"));
 const a=createComputerSettingsDefinition(data,"api-definition-A");
 const beta=structuredClone(data);beta.schema.properties.annotation.properties.backend.enum.push("fixture-backend");beta.schema.properties.annotation.properties.backend.default="fixture-backend";
 const b=createComputerSettingsDefinition(beta,"api-definition-B");
 let selected=a;
 class Native extends EventEmitter {
  calls:Array<{action:string;body:Record<string,unknown>}>=[];
  async request(action:string,body:Record<string,unknown>){this.calls.push({action,body});return action==="annotation.track.start"?{state:"tracking",trackingId:body.trackingId,targets:body.targets}:{state:"completed",visible:true,releaseState:"released"};}
  async close(){}
 }
 const native=new Native();
 const f=await fixture(t,(id,emit,config,root)=>new ManagerLocalComputer({instanceId:id,stateDirectory:path.join(root,"computer"),emit,getSettings:()=>config.readComputerSettingsRaw(),getDefinition:()=>selected,computerServiceOptions:{nativeFactory:()=>native}}),()=>selected);
 const first=await fetch(f.base+f.settingsPath);const etag=first.headers.get("etag")!;
 const enabled=await fetch(f.base+f.settingsPath,{method:"PATCH",headers:{"content-type":"application/json","if-match":etag},body:JSON.stringify({annotation:{dynamicEnabled:true}})});assert.equal(enabled.status,200,await enabled.clone().text());
 const endpoint=f.base+"/api/lan-agent/instances/"+f.registry.localInstanceId+"/computer";
 const request={action:"annotation.track.start",requestId:"api-definition-request",layerId:"api-definition-layer",taskId:"api-definition-fixture-task",backend:"fixture-backend",source:{frameId:"fixture-frame",instanceId:f.registry.localInstanceId,kind:"desktop",coordinateSpace:"capture",width:100,height:100,bounds:{x:0,y:0,width:100,height:100}},targets:[{id:"moving",bounds:{x:1,y:1,width:20,height:20}}]};
 const rejected=await fetch(endpoint,{method:"POST",headers:{"content-type":"application/json",...agentHeaders},body:JSON.stringify({...request,intent:"Check tracking with the selected backend"})});assert.equal(rejected.status,400);assert.equal(native.calls.filter(row=>row.action==="annotation.track.start").length,0);
 selected=b;await f.replaceComputerDefinition(b);
 const describe=await fetch(f.base+"/api/agent/operations/"+encodeURIComponent("manager.lan-agent.computer.execute")+"?view=input");assert.equal(describe.status,200);assert.match(JSON.stringify(await describe.json()),/fixture-backend/);
 const reply=await fetch(endpoint,{method:"POST",headers:{"content-type":"application/json",...agentHeaders},body:JSON.stringify({...request,intent:"Check tracking with the selected backend"})});
 assert.equal(reply.status,200,await reply.clone().text());
 assert.equal(native.calls.find(row=>row.action==="annotation.track.start")?.body.backend,"fixture-backend");
 assert.equal((BOOTSTRAP_COMPUTER_SETTINGS_DEFINITION.defaults.annotation.backend),"kcf");
 assert.equal(BOOTSTRAP_COMPUTER_SETTINGS_DEFINITION.data.schema===b.data.schema,false);
 const again=await fetch(endpoint,{method:"POST",headers:{"content-type":"application/json",...agentHeaders},body:JSON.stringify({...request,intent:"Check tracking with the selected backend"})});assert.equal(again.status,200);
 assert.equal(native.calls.filter(row=>row.action==="annotation.track.start").length,1);
});
