import assert from "node:assert/strict";
import fs from "node:fs";
import { createRequire } from "node:module";
import test from "node:test";
import vm from "node:vm";
import { compileScript, parse } from "@vue/compiler-sfc";
import { transformSync } from "esbuild";

/** Execute the real component setup/watchers without a browser or real Manager. */
function fixture(t: import("node:test").TestContext) {
  const component = new URL("../../src/plugins/io.rabiroute.manager.persona/web/components/PersonaChatHistory.vue", import.meta.url);
  const require = createRequire(component), vue = require("vue");
  const unmount: Array<() => void> = [];
  const summary = { id: "pending-body", receivedAt: "2026-11-05T08:00:00Z", sessionId: "task-a",
    historyCursor: 42, text: "Summary", textTruncated: true };
  const summaryUrls: URL[] = [];
  let bodySignal: AbortSignal | undefined, releaseBody!: () => void;
  const bodyWait = new Promise<void>(resolve => { releaseBody = resolve; });
  const fetch = async (input: string, init: { signal: AbortSignal }) => {
    const url = new URL(input, "http://fixture");
    if (!url.searchParams.has("summary")) {
      bodySignal = init.signal;
      // Deliberately ignore cancellation at the transport layer: the component must reject a late result too.
      await bodyWait;
      return { ok: true, json: async () => ({ code: 0, data: { entries: [{ ...summary, text: "Late full body" }], nextCursor: null } }) };
    }
    summaryUrls.push(url);
    return { ok: true, json: async () => ({ code: 0, data: { entries: [summary], nextCursor: null } }) };
  };
  const source = fs.readFileSync(component, "utf8");
  const code = transformSync(compileScript(parse(source).descriptor, { id: "chat-history-activity" }).content,
    { loader: "ts", format: "cjs" }).code;
  const module = { exports: {} as any };
  const pane={scrollTop:0,scrollHeight:800,clientHeight:800,addEventListener(){},removeEventListener(){}};
  vm.runInNewContext(code, { module, exports: module.exports, AbortController, URL, URLSearchParams,
    window: { innerHeight: 800 }, document: { scrollingElement: { scrollTop: 0 } },
    require: (name: string) => name === "vue" ? { ...vue,
      onBeforeUnmount: (fn: () => void) => unmount.push(fn), onActivated() {}, onDeactivated() {} } :
      name.endsWith(".vue") ? {} :
      name.endsWith("personaServiceClient") ? { usePersonaService: () => ({ fetch }) } :
      name.endsWith("i18n/index") ? { useI18n: () => ({ t: (value: string) => value, locale: vue.ref("zh-CN") }) } :
      name.endsWith("personaChatHistoryLayout") ? { chatHistoryScroller:()=>pane,chatHistoryViewport:()=>({top:0,bottom:800}),waitForChatHistoryFrame:async()=>false } :
      name.endsWith("markdownPreview") ? { renderMarkdownPreview: (value: string) => value } :
      require(name)
  });
  const props = vue.reactive({ roleId: "role-a", version: 1, active: true, conversation: false });
  const scope = vue.effectScope();
  const model = scope.run(() => module.exports.default.setup(props, { expose() {} }));
  const flush = async () => { await new Promise(resolve => setImmediate(resolve)); await vue.nextTick(); };
  t.after(() => { releaseBody(); for (const fn of unmount) fn(); scope.stop(); });
  return { props, model, summary, summaryUrls, flush, releaseBody, signal: () => bodySignal };
}

test("hiding a history channel cancels its full-text read and closes details without evicting retained bodies", async t => {
  const f = fixture(t);
  await f.flush();
  assert.equal(f.model.entries.value.length, 1);
  f.model.bodyCache.value.set("retained-body", "Previously expanded content");
  f.model.expandedBodies.value.add("retained-body");
  f.model.detailsEntry.value = f.model.entries.value[0];
  const pending = f.model.expandBody(f.model.entries.value[0]);
  assert.equal(f.signal()?.aborted, false);
  assert.equal(f.model.bodyLoading.value, f.summary.id);

  f.props.active = false;
  await f.flush();
  assert.equal(f.signal()?.aborted, true, "v-show inactivity must cancel the full-text request, without waiting for deactivation");
  assert.equal(f.model.detailsEntry.value, undefined);
  assert.equal(f.model.bodyLoading.value, undefined);
  assert.equal(f.model.bodyCache.value.get("retained-body"), "Previously expanded content");

  f.releaseBody();
  await pending;
  await f.flush();
  assert.equal(f.model.bodyCache.value.has(f.summary.id), false, "a late response from the hidden channel cannot populate its cache");
  assert.equal(f.model.expandedBodies.value.has(f.summary.id), false);
  assert.equal(f.model.bodyCache.value.size, 1);
  assert.equal(f.model.expandedBodies.value.has("retained-body"), true);
});


test("automatic chat reads use recorded metadata while explicit refresh can update task names", async t => {
  const f = fixture(t);
  await f.flush();
  assert.equal(f.summaryUrls.length, 1);
  assert.equal(f.summaryUrls[0].searchParams.get('metadata'), 'recorded');
  await f.model.load(false, false, false, true);
  assert.equal(f.summaryUrls.at(-1)!.searchParams.has('metadata'), false);
  f.props.version++;
  await f.flush();
  assert.equal(f.summaryUrls.at(-1)!.searchParams.get('metadata'), 'recorded');
});


test("history page reads once on first event connection and refreshes after reconnect", () => {
  const component = new URL("../../src/plugins/io.rabiroute.manager.persona/web/pages/RoleMessageHistoryPage.vue", import.meta.url);
  const require = createRequire(component), vue = require("vue");
  const mounted: Array<() => void> = [], handlers = new Map<string, (event?: unknown) => void>();
  const code = transformSync(compileScript(parse(fs.readFileSync(component, 'utf8')).descriptor, {id:'history-ready'}).content,
    {loader:'ts',format:'cjs'}).code;
  const module = {exports:{} as any};
  vm.runInNewContext(code, {module,exports:module.exports,require:(name:string)=>
    name==='vue'?{...vue,onMounted:(fn:()=>void)=>mounted.push(fn),onBeforeUnmount(){}}:
    name==='vue-router'?{useRoute:()=>({path:'/roles/role-a/message-history',params:{roleId:'role-a'},query:{}})}:
    name.endsWith('.vue')?{}:
    name.endsWith('personaServiceClient')?{providePersonaService:()=>({events:()=>({addEventListener:(event:string,fn:()=>void)=>handlers.set(event,fn)})})}:
    name.endsWith('i18n/index')?{useI18n:()=>({t:(s:string)=>s})}:require(name)});
  const model = module.exports.default.setup({}, {expose(){}});
  mounted.forEach(fn=>fn());
  handlers.get('ready')!();
  assert.equal(model.version.value,0);
  assert.equal(model.messageVersion.value,0);
  assert.equal(model.catalogVersion.value,0);
  handlers.get('ready')!();
  assert.equal(model.version.value,1);
  assert.equal(model.messageVersion.value,1);
  assert.equal(model.catalogVersion.value,1);
  handlers.get('persona_chat_history_changed')!({data:JSON.stringify({roleId:'role-a'})});
  assert.equal(model.version.value,2);
  assert.equal(model.catalogVersion.value,1);
  handlers.get('message_endpoint_history_changed')!({data:JSON.stringify({roleId:'role-a'})});
  assert.equal(model.messageVersion.value,2);
  assert.equal(model.catalogVersion.value,1);
  for (let repeat = 0; repeat < 2; repeat++) {
    handlers.get('route_catalog_startup_changed')!({data:JSON.stringify({routeConfigHash:'current'})});
  }
  assert.equal(model.catalogVersion.value,2);
  const indexEvent = { indexDay: '2026-11-24', indexFailed: true };
  handlers.get('all_day_recording')!({data:JSON.stringify({...indexEvent, roleId:'role-b'})});
  assert.equal(model.indexResult.value, undefined);
  handlers.get('all_day_recording')!({data:JSON.stringify({...indexEvent, roleId:'role-a'})});
  assert.equal(model.indexResult.value.day, indexEvent.indexDay);
  assert.equal(model.indexResult.value.failed, true);
});

test("role timeline reads existing records without starting capture and recovers an incomplete history page", async t => {
  const component = new URL("../../src/plugins/io.rabiroute.manager.persona/web/components/PersonaRoleTimeline.vue", import.meta.url);
  const require = createRequire(component), vue = require("vue");
  const captured = Date.parse("2026-11-24T08:00:01Z");
  const requests: string[] = [];
  const parameters: URLSearchParams[] = [];
  const methods: string[] = [];
  const screen = { id: "screen", source: "screen", kind: "image", startedAt: captured, media: "media/fixture.jpg" };
  const duplicate = { id: "message:napcat:endpoint", source: "message:napcat", kind: "message", startedAt: captured - 1000, text: "Old projection" };
  const transcript = { id: "speech", source: "mobile", kind: "audio", startedAt: captured - 2000, text: "Original recording" };
  const historical = { id: "message:napcat:old-only", source: "message:napcat", kind: "message", startedAt: captured - 3000, text: "Historical message" };
  const day = "2026-11-24";
  let incomplete = true;
  const fetch = async (input: string, options?: RequestInit) => {
    const { pathname, searchParams } = new URL(input, "http://fixture");
    requests.push(pathname);
    parameters.push(searchParams);
    methods.push(options?.method ?? "GET");
    if (pathname.endsWith(`/index-repair/${day}`)) {
      incomplete = false;
      return Response.json({ code: 0, data: { queued: true } });
    }
    const data = pathname.endsWith("/chat-history")
      ? { entries: [{ id: "chat", text: "Agent delivery", kind: "agent_delivery", receivedAt: new Date(captured + 1000).toISOString() }], nextCursor: null }
      : pathname.endsWith("/message-endpoint-timeline")
        ? { entries: [{ id: "endpoint", text: "Channel message", adapter: "napcat", conversationKey: "fixture", time: (captured - 1000) / 1000 }],
          nextCursor: searchParams.has("adapter") && !searchParams.has("cursor") ? "next-page" : null }
        : pathname.endsWith("/recent") ? { events: [screen, duplicate, transcript] }
        : pathname.endsWith("/catalog") ? { incompleteDays: [day] }
        : incomplete ? { events: [], hasMore: true, loading: true, pendingDays: [day] }
        : { events: [screen, duplicate, transcript, historical], hasMore: true, cursor: { id: historical.id, time: historical.startedAt } };
    return Response.json({ code: 0, data });
  };
  const code = transformSync(compileScript(parse(fs.readFileSync(component, "utf8")).descriptor, { id: "role-timeline" }).content,
    { loader: "ts", format: "cjs" }).code;
  const module = { exports: {} as any };
  vm.runInNewContext(code, { module, exports: module.exports, AbortController, URLSearchParams, require: (name: string) =>
    name === "vue" ? { ...vue, onBeforeUnmount() {} } :
    name.endsWith("personaServiceClient") ? { usePersonaService: () => ({ fetch, resource: (url: string) => url }) } :
    name.endsWith("i18n/index") ? { useI18n: () => ({ t: (s: string) => s }) } :
    name.endsWith("gatewayHelpers") ? { adapterLabel: (s: string) => s } :
    name === "@shared/personaEventTypes" ? require("../../../../../src/shared/personaEventTypes.ts") :
    name === "@shared/personaHistoryChannels" ? { chatHistoryCategory: () => "agent" } : require(name) });
  const props = vue.reactive({ roleId: "role-a", version: 0, messageVersion: 0, captureVersion: 0, indexResult: undefined as { day: string; failed: boolean } | undefined });
  const scope = vue.effectScope();
  t.after(() => scope.stop());
  const model = scope.run(() => module.exports.default.setup(props, { expose() {} }));
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(Array.from(model.rows.value, (row: { id: string }) => row.id),
    ["chat:chat", "capture:screen", "endpoint:napcat:fixture:endpoint", "capture:speech"]);
  assert.equal(model.rows.value[3].label, "手机记录");
  assert.equal(model.incompleteDay.value, day);
  assert.equal(requests.length, 5);
  assert.ok(methods.every(method => method === "GET"));
  assert.equal(parameters[2]!.get("type"), "all");
  assert.equal(requests[2], "/api/roles/role-a/all-day-recording/page");
  await model.repairHistory();
  assert.equal(methods[5], "POST");
  assert.equal(requests[5], `/api/roles/role-a/all-day-recording/index-repair/${day}`);
  assert.equal(model.repair.value.day, day);
  await model.repairHistory();
  assert.equal(requests.length, 6);
  props.indexResult = { day, failed: false };
  props.captureVersion += 1;
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(requests.slice(6), ["/api/roles/role-a/all-day-recording/page"]);
  assert.equal(model.rows.value.at(-1).text, "Historical message");
  assert.equal(model.rows.value.length, 5);
  assert.equal(model.incompleteDay.value, undefined);
  assert.equal(model.repair.value, undefined);
  assert.equal(model.canLoadOlder.value, true);

  const filteredScope = vue.effectScope();
  t.after(() => filteredScope.stop());
  const filtered = vue.reactive({ ...props, sourceFilter: { adapter: "napcat" } });
  const filteredModel = filteredScope.run(() => module.exports.default.setup(filtered, { expose() {} }));
  await new Promise(resolve => setImmediate(resolve));
  filtered.captureVersion += 1;
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(requests.slice(7), ["/api/roles/role-a/message-endpoint-timeline"]);
  assert.equal(parameters[7]!.get("adapter"), "napcat");
  assert.equal(filteredModel.rows.value.length, 1);
  filteredModel.loadOlder();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(parameters[8]!.get("adapter"), "napcat");
  assert.equal(parameters[8]!.get("cursor"), "next-page");
});
