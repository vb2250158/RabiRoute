import assert from "node:assert/strict";
import fs from "node:fs";
import { createRequire } from "node:module";
import test, { type TestContext } from "node:test";
import vm from "node:vm";
import { compileScript, compileTemplate, parse } from "@vue/compiler-sfc";
import { transformSync } from "esbuild";
import type { WorkbenchCanvas } from "../../src/plugins/io.rabiroute.manager.video/web/pages/workbenchEditor";

const pages = new URL("../../src/plugins/io.rabiroute.manager.video/web/pages/", import.meta.url);
function fixture(t: TestContext, name = "WorkbenchPanel", props: Record<string, unknown> = { projectId: "project" },
  previews?: Map<string, unknown>) {
  const file = new URL(`${name}.vue`, pages);
  const require = createRequire(file), vue = require("vue");
  const descriptor = parse(fs.readFileSync(file, "utf8")).descriptor;
  const script = compileScript(descriptor, { id: name });
  const template = compileTemplate({ source: descriptor.template!.content, filename: file.pathname, id: name, compilerOptions: { bindingMetadata: script.bindings } });
  assert.deepEqual(template.errors, []);
  const requests: { url: URL; method: string; body: any }[] = [];
  const blobs: Blob[] = [], cleanup: (() => void)[] = [], mounted: (() => void)[] = [],emitted:{name:string;value:unknown}[]=[],storage=new Map<string,string>();
  const managerEvents = Object.assign(new EventTarget(), { close() {} });
  let respond: (url: URL, method: string, body: any) => any = () => ({});
  let uuid = 0;
  const canvas = { positions: vue.ref({}), viewport: vue.ref(), transform: vue.ref({}), grid: vue.ref({}), scale:vue.ref(1),offset:vue.ref({x:0,y:0}),selectedIds:vue.ref([]),world:(point:any)=>point,fit() {}, add(id: string) { canvas.positions.value[id] = { x: 10, y: 20 }; } };
  const module = { exports: {} as any };
  class BrowserURL extends URL {
    static createObjectURL(blob: Blob) { blobs.push(blob); return "blob:fixture"; }
    static revokeObjectURL() {}
  }
  vm.runInNewContext(transformSync(script.content, { loader: "ts", format: "cjs" }).code, {
    module, exports: module.exports, structuredClone, URL: BrowserURL, URLSearchParams, Blob, AbortController, AbortSignal, setTimeout, clearTimeout,
    location: { href: "http://fixture/?canvas=canvas" }, history: { replaceState() {} },
    window: { history: { replaceState() {} },addEventListener(){},removeEventListener(){} },
    document: { createElement: () => ({ click() {} }) },
    sessionStorage: { setItem(key:string,value:string) {storage.set(key,value);}, getItem(key:string) { return storage.get(key)||null; }, removeItem(key:string) {storage.delete(key);} },
    fetch: async (input: string, options: any) => {
      const url = new URL(input, "http://fixture"), method = options?.method || "GET", body = options?.body ? JSON.parse(options.body) : undefined;
      requests.push({ url, method, body });
      const result = await respond(url, method, body);
      return result instanceof Response?result:{ ok: true, json: async () => result };
    },
    require: (dependency: string) => {
      if (dependency === "vue") return { ...vue, onMounted: (fn: () => void) => mounted.push(fn), onBeforeUnmount: (fn: () => void) => cleanup.push(fn) };
      if (dependency.endsWith("browserUuid")) return { browserUuid: () => `new-${++uuid}` };
      if (dependency === "./useVideoCanvas") return { useVideoCanvas: () => canvas };
      if (dependency.endsWith("managerApi")) return { managerEventSource: () => managerEvents };
      if (dependency === "./workbenchReadPreviews" && previews) return {
        ...require(dependency),
        readWorkbenchPreview: (key: string[]) => previews.get(JSON.stringify(key)),
        writeWorkbenchPreview: (key: string[], value: unknown) => previews.set(JSON.stringify(key), value),
      };
      if (dependency.endsWith(".vue")) return { default: {} };
      return require(dependency);
    }
  });
  const scope = vue.effectScope();
  const reactiveProps=vue.reactive(props),model = scope.run(() => module.exports.default.setup(reactiveProps, { expose() {}, emit(name:string,value:unknown) {emitted.push({name,value});} }));
  if (model.positions) canvas.positions = model.positions;
  const dispose=()=>{cleanup.splice(0).forEach(fn=>fn());scope.stop();};t.after(dispose);
  return { model, canvas, requests, blobs, descriptor,storage,emitted,props:reactiveProps,dispose,managerEvents, mount: () => mounted.splice(0).forEach(fn => fn()), flush:()=>vue.nextTick(),respond(fn: typeof respond) { respond = fn; } };
}

test("canvas settings load the live graph while project metadata is still pending", async t => {
  const metadata = Promise.withResolvers();
  const liveCanvas = canvasRecord();
  const f = fixture(t, "WorkbenchPanel", {
    mode: "settings", projectId: "project", canvasId: liveCanvas.id, liveCanvas, liveDefinition: { capabilities: {} },
  });
  f.respond(() => metadata.promise);
  try {
    await f.model.initialize();
    assert.equal(f.model.value.value?.id, liveCanvas.id);
    assert.equal(f.requests.length, 1);
    assert.match(f.requests[0]!.url.pathname, /\/projects\/project$/);
  } finally {
    metadata.resolve({ title: "Project", revision: 1, defaultCanvasId: liveCanvas.id });
    await f.flush();
  }
});
test("a reopened canvas list restores its own previews during refresh and discards them on denial", async t => {
  const first = { id: "old-canvas", name: "Old canvas" };
  const fresh = { id: "new-canvas", name: "New canvas" };
  const key = JSON.stringify(["workbench", "canvases", "project"]);
  const neighbor = JSON.stringify(["workbench", "canvases", "neighbor"]);
  const previews = new Map<string, unknown>([[key, [first]], [neighbor, [fresh]]]);
  const opened = fixture(t, "WorkbenchPanel", { mode: "list", projectId: "project" }, previews);
  const response = Promise.withResolvers<unknown>();
  opened.respond(() => response.promise);
  const pending = opened.model.list();
  assert.equal(opened.model.visibleRows.value[0].id, first.id);
  assert.equal(opened.model.listLoading.value, true);
  response.resolve({ canvases: [fresh], nextCursor: null });
  await pending;
  assert.equal(opened.model.visibleRows.value[0].id, fresh.id);
  opened.dispose();

  const reopened = fixture(t, "WorkbenchPanel", { mode: "list", projectId: "project" }, previews);
  assert.equal(reopened.model.visibleRows.value[0].id, fresh.id);
  reopened.respond(() => { throw Error("offline"); });
  await reopened.model.list();
  assert.equal(reopened.model.visibleRows.value[0].id, fresh.id);
  reopened.respond(() => new Response("denied", { status: 403 }));
  await reopened.model.list();
  assert.equal(reopened.model.visibleRows.value.length, 0);
  assert.equal(previews.get(key), undefined);
  assert.deepEqual(previews.get(neighbor), [fresh]);
});

function canvasRecord() {
  return { version: 2, id: "canvas", name: "Canvas", revision: 3, workspaceBindingKey: "workspace", variables: [], graph: { nodes: [
    { id: "first", kind: "command", config: { argv: ["old"] }, layout: { x: 0, y: 0 } },
    { id: "second", kind: "command", config: { argv: ["second"] }, layout: { x: 400, y: 0 } }
  ], edges: [], groups: [] } };
}
function edit(f: ReturnType<typeof fixture>, argv = "edited") {
  f.model.editor.value = JSON.stringify({ config: { argv: [argv] }, inputs: [], requirements: [] });
}
test("completed node output carries the original text to the canvas editor", async t => {
  const writes: unknown[][] = [];
  const f = fixture(t, "WorkbenchRunPanel", {
    projectId: "project", canvasId: "canvas", nodeId: "note", revision: 5, dirty: false,
    saveResult: async (...args: unknown[]) => { writes.push(args); },
  });
  f.model.run.value = {
    id: "run", projectId: "project", canvasId: "canvas", state: "succeeded",
    attempts: { note: { id: "attempt", nodeId: "note", state: "succeeded", outputText: "generated" } },
    snapshot: { graph: { nodes: [{ id: "note", config: { text: "original" } }] } },
  };
  await f.model.publishResult();
  await f.model.publishResult();
  assert.deepEqual(JSON.parse(JSON.stringify(writes)), [
    [{ attemptId: "attempt", text: "generated" }, { text: "original" }],
  ]);
});
async function openCanvas(f: ReturnType<typeof fixture>) {
  f.respond(() => canvasRecord());
  await f.model.open("canvas");
  f.requests.length = 0;
}

test("parameter input marks dirty and saving includes unapplied parameters, variables and positions", async t => {
  const f = fixture(t), m = f.model;
  await openCanvas(f); m.select(m.value.value.graph.nodes[0]); edit(f);
  assert.match(f.descriptor.template!.content, /v-model="editor"[^>]*@input="dirty=true"/);
  m.dirty.value = true;
  m.variables.value = '[{"name":"topic","type":"string","value":"new"}]';
  f.canvas.positions.value = { first: { x: 44, y: 55 } };
  f.respond((_url, _method, body) => ({ ...body.edited, revision: 4 }));
  await m.action(m.save);
  assert.equal(f.requests[0].method, "PATCH");
  assert.deepEqual(f.requests[0].body.base, canvasRecord());
  const sent = f.requests[0].body.edited;
  assert.deepEqual(sent.graph.nodes[0].config.argv, ["edited"]);
  assert.equal(sent.variables[0].value, "new");
  assert.deepEqual(sent.graph.nodes[0].layout, { x: 44, y: 55 });
  assert.equal(m.dirty.value, false);
});

test("selecting and adding nodes apply valid drafts and retain invalid drafts with an error", async t => {
  const f = fixture(t), m = f.model;
  m.value.value = canvasRecord(); m.select(m.value.value.graph.nodes[0]); edit(f);
  await m.action(async () => m.select(m.value.value.graph.nodes[1]));
  assert.equal(m.value.value.graph.nodes[0].config.argv[0], "edited");
  edit(f, "before-add"); await m.action(async () => m.add("command"));
  assert.equal(m.value.value.graph.nodes[1].config.argv[0], "before-add");
  const selected = m.selected.value, count = m.value.value.graph.nodes.length;
  m.editor.value = "{broken";
  await m.action(async () => m.select(m.value.value.graph.nodes[0]));
  assert.equal(m.selected.value, selected); assert.equal(m.editor.value, "{broken"); assert.ok(m.error.value);
  await m.action(async () => m.add("command"));
  assert.equal(m.value.value.graph.nodes.length, count);
  m.editor.value = "null";
  await m.action(async () => m.select(m.value.value.graph.nodes[0]));
  assert.equal(m.selected.value, selected); assert.equal(m.editor.value, "null"); assert.match(m.error.value, /config/);
});

test("export includes current parameters, variables and dragged layout and reports invalid JSON", async t => {
  const f = fixture(t), m = f.model;
  m.value.value = canvasRecord(); m.select(m.value.value.graph.nodes[0]); edit(f);
  m.variables.value = '[{"name":"current","type":"string","value":"value"}]'; f.canvas.positions.value = { first: { x: 90, y: 80 } };
  await m.action(m.exportDraft);
  const draft = JSON.parse(await f.blobs[0].text());
  assert.deepEqual(draft.graph.nodes[0].config.argv, ["edited"]);
  assert.equal(draft.variables[0].name, "current"); assert.deepEqual(draft.graph.nodes[0].layout, { x: 90, y: 80 });
  m.editor.value = "{broken"; await m.action(m.exportDraft);
  assert.equal(f.blobs.length, 1); assert.equal(m.editor.value, "{broken"); assert.ok(m.error.value);
  edit(f); m.variables.value = "[broken"; await m.action(m.exportDraft);
  assert.equal(f.blobs.length, 1); assert.equal(m.variables.value, "[broken"); assert.ok(m.error.value);
});

test("invalid drafts and failed saves preserve local work and block canvas switching", async t => {
  const f = fixture(t), m = f.model;
  await openCanvas(f); m.select(m.value.value.graph.nodes[0]); edit(f); m.dirty.value = true;
  m.editor.value = "{broken"; await m.action(m.save);
  assert.equal(f.requests.length, 0); assert.equal(m.editor.value, "{broken"); assert.equal(m.dirty.value, true);
  edit(f); f.respond(() => { throw new Error("save failed"); });
  await m.action(m.save);
  assert.match(m.error.value, /save failed/); assert.equal(m.value.value.revision, 3); assert.equal(m.dirty.value, true);
  assert.equal(m.editor.value.includes("edited"), true);
  await m.action(() => m.open("other"));
  assert.equal(f.requests.length, 1); assert.equal(m.value.value.id, "canvas"); assert.ok(m.error.value);
});

test("save completion preserves newer edits and Run waits for the complete saved draft", async t => {
  const f = fixture(t), m = f.model;
  await openCanvas(f); m.select(m.value.value.graph.nodes[0]); edit(f); m.dirty.value = true;
  let release!: (value: unknown) => void;
  f.respond(() => new Promise(resolve => { release = resolve; }));
  const saving = m.action(m.save);
  await Promise.resolve();
  assert.equal(m.busy.value, true);
  assert.match(f.descriptor.template!.content, /:dirty="dirty\|\|busy"/);
  edit(f, "newer"); m.value.value.name = "Newer name";
  release({ ...f.requests[0].body.edited, revision: 4 }); await saving;
  assert.equal(m.dirty.value, true); assert.equal(m.editor.value.includes("newer"), true);
  assert.equal(m.value.value.name, "Newer name"); assert.equal(m.value.value.revision, 4);
  let finishSave!: (revision: number) => void;
  const pendingSave = new Promise<number>(resolve => { finishSave = resolve; });
  const run = fixture(t, "WorkbenchRunPanel", {
    projectId: "project", canvasId: "canvas", revision: 4, dirty: true, saveBeforeRun: () => pendingSave,
  });
  run.respond((url, method, input) => url.pathname.endsWith("/logs") ? { entries: [], nextCursor: 0 }
    : { id: method === "POST" ? input.id : url.pathname.split("/").at(-1), projectId: "project", canvasId: "canvas", state: "succeeded", attempts: {} });
  const starting = run.model.action(() => run.model.start());
  assert.equal(run.requests.length, 0);
  finishSave(5);
  await starting;
  const submissions = run.requests.filter(row => row.method === "POST");
  assert.equal(submissions.length, 1);
  assert.equal(submissions[0]!.body.revision, 5);
  assert.equal(run.model.error.value, "");
});

test("canvas searches replace results while run-history refresh retains expanded pages", async t => {
  const f = fixture(t), m = f.model;
  f.respond(url => url.searchParams.has("cursor") ? { canvases: [{ id: "one", name: "updated" }, { id: "two" }], nextCursor: null } : { canvases: [{ id: "zero" }, { id: "one" }], nextCursor: "next" });
  await m.list(); await m.list(true);
  assert.deepEqual(Array.from(m.rows.value, (row: any) => row.id), ["zero", "one", "two"]);
  m.search.value = "new"; await m.list();
  assert.equal(m.rows.value.length, 2); assert.equal(f.requests.at(-1)!.url.searchParams.get("cursor"), null);
  f.respond(() => { throw new Error("list unavailable"); });
  await m.action(() => m.list()); assert.equal(m.rows.value.length, 2); assert.match(m.listError.value, /list unavailable/);
  const r = fixture(t, "WorkbenchRunPanel", { projectId: "project", canvasId: "canvas", revision: 3, dirty: false });
  r.respond(url => url.searchParams.has("cursor") ? { runs: [{ id: "one" }, { id: "two" }], nextCursor: null } : { runs: [{ id: "zero" }, { id: "one" }], nextCursor: "next" });
  r.model.historyOpen.value = true;
  await r.model.loadHistory(); await r.model.loadHistory(true);
  assert.deepEqual(Array.from(r.model.history.value, (row: any) => row.id), ["zero", "one", "two"]);
  r.respond(() => ({ runs: [{ id: "new" }, { id: "zero" }], nextCursor: "new-first-cursor" }));
  await r.model.loadHistory();
  assert.deepEqual(Array.from(r.model.history.value, (row: any) => row.id), ["new", "zero", "one", "two"]);
  assert.equal(r.model.historyCursor.value, null);
});

test("closed run history does not read and its own cached page survives a failed refresh until denied", async t => {
  const key = JSON.stringify(["workbench", "run-history", "project", "canvas"]);
  const neighbor = JSON.stringify(["workbench", "run-history", "project", "neighbor"]);
  const row = { id: "cached", state: "running", createdAt: "2026-11-17T00:00:00Z", canvasRevision: 3 };
  const fresh = { ...row, id: "fresh" };
  const previews = new Map<string, unknown>([[key, [row]], [neighbor, [fresh]]]);
  const f = fixture(t, "WorkbenchRunPanel", { projectId: "project", canvasId: "canvas", revision: 3, dirty: false }, previews);
  const notify = (canvasId: string) => f.managerEvents.dispatchEvent(new MessageEvent("plugin_event", {
    data: JSON.stringify({ name: "workbench.changed", data: { projectId: "project", canvasId, runId: "fresh" } })
  }));
  f.mount();
  notify("canvas");
  await f.flush();
  assert.equal(f.requests.length, 0);

  const response = Promise.withResolvers();
  f.respond(() => response.promise);
  f.model.toggleHistory({currentTarget: {open: true}});
  assert.equal(f.model.history.value[0]?.id, "cached");
  assert.equal(f.model.busy.value, false);
  response.resolve(new Response(JSON.stringify({ message: "offline" }), { status: 503 }));
  await f.model.loadHistory();
  assert.equal(f.model.history.value[0]?.id, "cached");

  f.respond(() => ({ runs: [{ ...fresh, internal: "discard" }], nextCursor: "next" }));
  notify("neighbor");
  assert.equal(f.requests.length, 1);
  notify("canvas");
  await f.model.loadHistory();
  assert.equal(f.model.history.value[0]?.id, "fresh");
  assert.equal(JSON.stringify(previews.get(key)), JSON.stringify([fresh]));

  f.respond(() => new Response(JSON.stringify({ message: "denied" }), { status: 403 }));
  await f.model.loadHistory();
  assert.equal(f.model.history.value.length, 0);
  assert.equal(f.model.historyCursor.value, null);
  assert.equal(previews.get(key), undefined);
  assert.deepEqual(previews.get(neighbor), [fresh]);
});

test("closing history revokes the old read before reopening the same canvas", async t => {
  const f = fixture(t, "WorkbenchRunPanel", { projectId: "project", canvasId: "canvas", revision: 3, dirty: false });
  const m = f.model, held = Promise.withResolvers();
  f.respond(() => held.promise);
  m.toggleHistory({ currentTarget: { open: true } });
  const stale = m.loadHistory();
  m.toggleHistory({ currentTarget: { open: false } });
  f.respond(() => ({ runs: [{ id: "current" }], nextCursor: "current-cursor" }));
  m.toggleHistory({ currentTarget: { open: true } });
  await m.loadHistory();
  held.resolve({ runs: [{ id: "stale" }], nextCursor: "stale-cursor" });
  await stale;
  assert.deepEqual(Array.from(m.history.value, (row: { id: string }) => row.id), ["current"]);
  assert.equal(m.historyCursor.value, "current-cursor");
  assert.equal(f.requests.length, 2);
});

test("logs continue from the original cursor, stay bounded and can restart for another run", async t => {
  const f = fixture(t, "WorkbenchRunPanel", { projectId: "project", canvasId: "canvas", revision: 3, dirty: false }), m = f.model;
  f.respond((url, method, body) => {
    if (!url.pathname.endsWith("/logs")) return { id: method === "POST" ? body.id : url.pathname.split("/").at(-1), projectId: "project", canvasId: "canvas", state: "succeeded", attempts: {} };
    const after = Number(url.searchParams.get("after"));
    const count = url.pathname.includes("other") || after >= 600 ? 1 : 100;
    return { entries: Array.from({ length: count }, (_, index) => ({ sequence: after + index + 1, stream: "stdout", text: "line" })), nextCursor: after + count };
  });
  await m.openRun("original");
  assert.equal(m.entries.value.length, 100);
  assert.match(f.descriptor.template!.content, /继续读取日志/);
  for (let page = 0; page < 5; page++) await m.action(m.refresh);
  assert.equal(m.entries.value.length, 500); assert.equal(m.entries.value[0].sequence, 101);
  assert.equal(f.requests.at(-1)!.url.searchParams.get("after"), "500");
  assert.equal(m.logsAtEnd.value, false);
  await m.action(m.refresh); assert.equal(m.logsAtEnd.value, true);
  assert.equal(m.entries.value.at(-1).sequence, 601);
  await m.action(m.restartLogs);
  assert.equal(m.entries.value[0].sequence, 1); assert.equal(f.requests.at(-1)!.url.searchParams.get("after"), "0");
  await m.openRun("other");
  assert.equal(m.entries.value.length, 1); assert.equal(m.entries.value[0].sequence, 1);
  assert.equal(m.logsAtEnd.value, true);
  await m.start();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(m.entries.value[0].sequence, 1); assert.equal(m.logsAtEnd.value, false);
});

test("a newly accepted run clears old log state when the previous log read fails", async t => {
  const f = fixture(t, "WorkbenchRunPanel", { projectId: "project", canvasId: "canvas", revision: 3, dirty: false }), m = f.model;
  const record = (id: string) => ({ id, projectId: "project", canvasId: "canvas", state: "running", attempts: {} });
  let rejectOld!: (error: Error) => void;
  f.respond((url, method, body) => {
    if (method === "POST") return record(body.id);
    if (url.pathname.endsWith("/old-run/logs")) return new Promise((_resolve, reject) => { rejectOld = reject; });
    if (url.pathname.endsWith("/logs")) return { entries: [{ sequence: 1, stream: "stdout", text: "new" }], nextCursor: 1 };
    return record(url.pathname.split("/").at(-1)!);
  });
  m.run.value = record("old-run"); m.entries.value = [{ sequence: 80, stream: "stdout", text: "old" }]; m.logsAtEnd.value = true;
  const oldRead = m.refresh().catch(() => undefined);
  await new Promise(resolve => setImmediate(resolve));
  const starting = m.action(() => m.start());
  await new Promise(resolve => setImmediate(resolve));
  rejectOld(new Error("old log unavailable")); await oldRead; await starting;
  const submitted = f.requests.find(request => request.method === "POST");
  assert.equal(m.run.value.id, submitted?.body.id); assert.equal(m.entries.value.length, 1); assert.equal(m.logsAtEnd.value, true);
  assert.equal(f.requests.at(-1)!.url.searchParams.get("after"), "0"); assert.equal(m.entries.value[0].text, "new");
});

test("409 saves retain the exact draft and failed reloads do not clear dirty state",async t=>{
  const f=fixture(t),m=f.model;await openCanvas(f);m.select(m.value.value.graph.nodes[0]);edit(f,"unsaved");m.dirty.value=true;
  f.respond(()=>new Response(JSON.stringify({message:"服务器已更新"}),{status:409}));await m.action(m.save);
  assert.equal(m.conflict.value,true);assert.equal(m.value.value.revision,3);assert.equal(m.dirty.value,true);assert.ok(f.storage.get("workbench-draft:project:canvas")?.includes("unsaved"));
  f.respond(()=>{throw new Error("offline");});await m.action(m.reloadServer);assert.equal(m.dirty.value,true);assert.ok(m.editor.value.includes("unsaved"));
  f.respond(()=>({...canvasRecord(),revision:10}));await m.action(m.reloadServer);assert.equal(m.value.value.revision,10);assert.equal(m.dirty.value,false);assert.equal(f.storage.has("workbench-draft:project:canvas"),false);
});
test("concurrent save calls send one write and retain newer edits",async t=>{
  const f=fixture(t),m=f.model;await openCanvas(f);let release!:(result:any)=>void;f.respond(()=>new Promise(resolve=>{release=resolve;}));
  const first=m.save(),second=m.save();assert.equal(f.requests.length,1);m.value.value.name="Newer";m.dirty.value=true;release({...f.requests[0].body.edited,revision:4});await Promise.all([first,second]);assert.equal(m.value.value.name,"Newer");assert.equal(m.value.value.revision,4);assert.equal(m.dirty.value,true);
});
test("late A to B to A canvas responses cannot replace the last selected definition",async t=>{
  const f=fixture(t),m=f.model,releases:((value:any)=>void)[]=[];f.respond(()=>new Promise(resolve=>releases.push(resolve)));
  const oldA=m.open("A"),b=m.open("B"),newA=m.open("A");releases[2]({...canvasRecord(),id:"A",name:"Latest A"});await newA;releases[0]({...canvasRecord(),id:"A",name:"Stale A"});releases[1]({...canvasRecord(),id:"B"});await Promise.all([oldA,b]);assert.equal(m.value.value.name,"Latest A");
});
test("new edits made during an open request keep the original canvas visible",async t=>{
  const f=fixture(t),m=f.model;m.value.value=canvasRecord();let release!:(value:any)=>void;f.respond(()=>new Promise(resolve=>{release=resolve;}));const opening=m.action(()=>m.open("other"));m.value.value.name="New edit";m.dirty.value=true;release({...canvasRecord(),id:"other"});await opening;assert.equal(m.value.value.id,"canvas");assert.equal(m.value.value.name,"New edit");assert.match(m.error.value,/新编辑/);
});
test("out of order searches and duplicated next-page requests cannot mix query generations",async t=>{
  const f=fixture(t),m=f.model,releases:((value:any)=>void)[]=[];f.respond(()=>new Promise(resolve=>releases.push(resolve)));
  m.search.value="A";const oldA=m.list();m.search.value="B";const b=m.list();m.search.value="A";const newA=m.list();
  releases[2]({canvases:[{id:"latest-A"}],nextCursor:"next"});await newA;releases[0]({canvases:[{id:"old-A"}],nextCursor:null});releases[1]({canvases:[{id:"B"}],nextCursor:null});await Promise.all([oldA,b]);assert.equal(m.rows.value[0].id,"latest-A");
  const next=m.list(true),duplicate=m.list(true);assert.equal(f.requests.length,4);releases[3]({canvases:[{id:"next-A"}],nextCursor:null});await Promise.all([next,duplicate]);assert.deepEqual(Array.from(m.rows.value,(row:any)=>row.id),["latest-A","next-A"]);
});
test("changing projects preserves its draft and ignores a late save from the old project",async t=>{
  const f=fixture(t),m=f.model;await openCanvas(f);m.select(m.value.value.graph.nodes[0]);edit(f,"old project edit");m.dirty.value=true;let release!:(value:any)=>void;
  f.respond((url,method)=>{if(method==="PATCH")return new Promise(resolve=>{release=resolve;});if(url.pathname.endsWith("/definition"))return {capabilities:{},nodeStates:{}};if(url.pathname.endsWith("/other"))return {title:"Other",revision:0,defaultCanvasId:"other-canvas"};return {...canvasRecord(),id:"other-canvas",name:"Other canvas",revision:7};});
  const saving=m.save();f.props.projectId="other";await f.flush();await new Promise(resolve=>setImmediate(resolve));release({...f.requests[0].body.edited,revision:4});await saving;assert.equal(m.value.value.id,"other-canvas");assert.equal(m.value.value.revision,7);assert.ok(f.storage.get("workbench-draft:project:canvas")?.includes("old project edit"));
});
test("recovering a raw draft restores its selected node and unapplied editor contents",async t=>{
  const f=fixture(t),m=f.model;m.value.value=canvasRecord();m.select(m.value.value.graph.nodes[0]);edit(f,"recovered");m.recovery.value=m.draftSnapshot();m.value.value=canvasRecord();m.editor.value="";m.selected.value="";m.restoreDraft();assert.equal(m.selected.value,"first");assert.equal(m.dirty.value,true);assert.equal(m.draftPayload().graph.nodes[0].config.argv[0],"recovered");
});
test("legacy array drafts stay restorable after the record format changes",async t=>{
  const f=fixture(t),m=f.model;m.value.value=canvasRecord();m.select(m.value.value.graph.nodes[0]);edit(f,"legacy");
  const legacy=JSON.stringify([m.value.value,m.editor.value,m.variables.value,m.positions.value,m.selected.value]);
  m.value.value=canvasRecord();m.editor.value="";m.selected.value="";
  m.recovery.value=legacy;m.restoreDraft();assert.equal(m.selected.value,"first");assert.equal(m.draftPayload().graph.nodes[0].config.argv[0],"legacy");
});
test("restoring a collaborative draft keeps its original comparison revision",async t=>{
  const f=fixture(t),m=f.model;await openCanvas(f);m.select(m.value.value.graph.nodes[0]);edit(f,"draft edit");m.dirty.value=true;
  const raw=m.draftSnapshot(true);m.dirty.value=false;
  f.respond((_url,method,body)=>method==="PATCH"?{...body.edited,revision:10}:{...canvasRecord(),revision:9});
  await m.open("canvas");m.recovery.value=raw;m.restoreDraft();
  await m.save();
  const patch=f.requests.find(row=>row.method==="PATCH");
  assert.equal(patch?.body.base.revision,3);assert.equal(patch?.body.edited.graph.nodes[0].config.argv[0],"draft edit");
  assert.equal(m.value.value.revision,10);
});
test("a node panel silently resumes its own draft instead of showing a canvas warning",async t=>{
  const f=fixture(t,"WorkbenchPanel",{projectId:"project",mode:"node",canvasId:"canvas",nodeId:"first"}),m=f.model;
  await openCanvas(f);m.select(m.value.value.graph.nodes[0]);edit(f,"pickup");m.dirty.value=true;
  const raw=m.draftSnapshot(true);m.dirty.value=false;await openCanvas(f);
  m.recovery.value=raw;m.settleNodeDraft();
  assert.equal(m.recovery.value,undefined);assert.ok(m.editor.value.includes("pickup"));assert.equal(m.dirty.value,true);
});
test("a text model displays immediately and saves when clicking away closes its panel", async t => {
  const initial = canvasRecord();
  let saved: WorkbenchCanvas = {
    ...initial,
    graph: { ...initial.graph, nodes: [{ ...initial.graph.nodes[0]!, kind: "agent", config: { textOutput: true } }] },
  };
  const committed = Promise.withResolvers<void>();
  const f = fixture(t, "WorkbenchPanel", {
    projectId: "project", mode: "node", canvasId: "canvas", nodeId: "first",
    notifyNodeSaveFailure: (message: string) => committed.reject(new Error(message)),
    commit: async (payload: typeof saved) => { saved = JSON.parse(JSON.stringify(payload)); committed.resolve(); return saved; },
  });
  const m = f.model;
  f.respond(() => saved);
  await m.open("canvas");
  m.select(m.value.value.graph.nodes[0]);
  const picker = fixture(t, "WorkbenchTextModelPicker");
  picker.model.api.value = [{ key: "model-service:example", provider: "example", label: "Example", detail: "Model A",
    modelProvider: { id: "compatible", label: "API provider" } }];
  const provider = picker.model.providers.value[0];
  assert.equal(provider.id, "api:compatible");
  picker.model.choose(provider.models[0]);
  assert.equal(picker.emitted[0]?.name, "update:modelValue");
  m.updateConfig(m.applyAgentSelection(m.parsedNode.value.config, picker.emitted[0]?.value));
  const selection = m.agentSelectionFromConfig(m.parsedNode.value.config);
  picker.props.modelValue = selection;
  assert.equal(picker.model.triggerLabel.value, "Example");
  assert.doesNotMatch(f.descriptor.template!.content, /保存修改/);
  f.dispose();
  await committed.promise;
  assert.equal(saved.graph.nodes[0]?.config.apiModelId, "example");
  const reopened = fixture(t, "WorkbenchPanel", { projectId: "project", mode: "node", canvasId: "canvas", nodeId: "first" });
  reopened.respond(() => saved);
  await reopened.model.open("canvas");
  reopened.model.select(reopened.model.value.value.graph.nodes[0]);
  assert.deepEqual(reopened.model.agentSelectionFromConfig(reopened.model.parsedNode.value.config), { kind: "model-service", id: "example" });
});

test("the text model picker names the CLI default and saves a provider-only selection", t => {
  const picker = fixture(t, "WorkbenchTextModelPicker", { modelValue: { kind: "cli", provider: "codex" } });
  const model = picker.model;
  model.cli.value = [{
    id: "codex", label: "Codex CLI", ready: true, defaultModel: "configured-model",
    models: [{ id: "other-model", label: "Other model" }, { id: "configured-model", label: "Configured model" }],
  }];
  assert.equal(model.triggerLabel.value, "Configured model（默认）");
  model.search.value = "configured-model";
  assert.equal(model.filtered.value[0].models[0].label, "Configured model（默认）");
  model.choose(model.filtered.value[0].models[0]);
  assert.equal(JSON.stringify(picker.emitted[0]?.value), JSON.stringify({ kind: "cli", provider: "codex" }));
  picker.props.modelValue = { kind: "cli", provider: "codex", model: "configured-model" };
  assert.equal(model.triggerLabel.value, "Configured model");
  picker.props.modelValue = { kind: "cli", provider: "codex" };
  model.cli.value[0].defaultModel = "new-default";
  assert.equal(model.triggerLabel.value, "new-default（默认）");
  delete model.cli.value[0].defaultModel;
  assert.equal(model.triggerLabel.value, "Codex CLI（跟随默认）");
});

test("the Agent default exposes runnable Agent CLI models", t => {
  const picker = fixture(t, "WorkbenchTextModelPicker", { agentOnly: true });
  picker.model.api.value = [{ key: "model-service:example", provider: "example", label: "Example",
    modelProvider: { id: "compatible", label: "API provider" } }];
  picker.model.cli.value = [
    { id: "codex", label: "Codex", ready: true, models: [] },
    { id: "text-cli", label: "Text CLI", ready: true, workbenchTextModel: 1, models: [] },
  ];
  assert.deepEqual(Array.from(picker.model.providers.value, (provider: { id: string }) => provider.id), ["cli:codex"]);
});

test("node autosave preserves and writes edits made during a slow save", async t => {
  const writes: string[][] = [];
  let releaseFirst!: () => void;
  const first = new Promise<void>(resolve => { releaseFirst = resolve; });
  const f = fixture(t, "WorkbenchPanel", {
    projectId: "project", mode: "node", canvasId: "canvas", nodeId: "first",
    commit: async (payload: ReturnType<typeof canvasRecord>) => {
      writes.push(payload.graph.nodes[0]!.config.argv);
      if (writes.length === 1) await first;
      return { ...payload, revision: payload.revision + 1 };
    },
  });
  const m = f.model;
  await openCanvas(f);
  m.select(m.value.value.graph.nodes[0]);
  m.updateConfig({ argv: ["first edit"] });
  const saving = m.autoSaveEdits();
  m.updateConfig({ argv: ["latest edit"] });
  releaseFirst();
  await saving;
  assert.deepEqual(writes.map(argv => argv[0]), ["first edit", "latest edit"]);
  assert.equal(m.dirty.value, false);
  assert.equal(m.value.value.revision, 5);
});

test("discarding a recovery point needs a second click",async t=>{
  const f=fixture(t),m=f.model;m.value.value=canvasRecord();m.dirty.value=true;m.rememberDraft();
  assert.ok(f.storage.has("workbench-draft:project:canvas"));m.recovery.value=f.storage.get("workbench-draft:project:canvas");
  m.discardDraft();assert.ok(f.storage.has("workbench-draft:project:canvas"));assert.equal(m.discarding.value,true);
  m.discardDraft();assert.equal(f.storage.has("workbench-draft:project:canvas"),false);assert.equal(m.recovery.value,undefined);
});
test("a foreign run is rejected before display, log access or cancellation",async t=>{
  const f=fixture(t,"WorkbenchRunPanel",{projectId:"project",canvasId:"canvas",revision:3,dirty:false}),m=f.model;f.respond(()=>({id:"foreign",projectId:"other",canvasId:"canvas",state:"running",attempts:{}}));await m.action(()=>m.openRun("foreign"));assert.equal(m.run.value,undefined);assert.equal(f.requests.length,1);assert.match(m.error.value,/不属于/);await m.cancel();assert.equal(f.requests.length,1);
});
test("run selection and unmount fence stale reads even when fetch cancellation is ignored",async t=>{
  const f=fixture(t,"WorkbenchRunPanel",{projectId:"project",canvasId:"canvas",revision:3,dirty:false}),m=f.model,releases:((value:any)=>void)[]=[];
  const record=(id:string)=>({id,projectId:"project",canvasId:"canvas",state:"running",attempts:{}});let reads=0;
  f.respond(url=>{if(url.pathname.endsWith("/logs"))return {entries:[{sequence:1,stream:"stdout",text:"latest"}],nextCursor:1};if(reads++<3)return new Promise(resolve=>releases.push(resolve));return record(url.pathname.split("/").at(-1)!);});
  const a=m.openRun("A"),b=m.openRun("B"),latest=m.openRun("A");releases[2](record("A"));await latest;releases[0](record("A"));releases[1](record("B"));await Promise.all([a,b]);assert.equal(m.run.value.id,"A");assert.equal(m.entries.value[0].text,"latest");
  let finish!:(value:any)=>void;f.respond(()=>new Promise(resolve=>{finish=resolve;}));const pending=m.openRun("last");f.dispose();finish(record("last"));await pending;assert.equal(m.run.value.id,"A");
});
test("workflow parameter forms preserve schema and provider extensions",async t=>{
  const config={parameterSchema:[{name:"workers",type:"number",default:2}],parameterValues:{},future:{retained:true}},f=fixture(t,"WorkbenchNodeFields",{kind:"command",modelValue:config});f.model.updateParameter(config.parameterSchema[0],"4");const result=f.emitted[0].value as any;assert.equal(result.parameterValues.workers,4);assert.deepEqual(result.parameterSchema,config.parameterSchema);assert.deepEqual(result.future,{retained:true});
});
test("unbound check thresholds stay read-only and do not fabricate a CLI flag",t=>{
  const param={name:"threshold",type:"number",kind:"check",default:4},config={parameterSchema:[param],parameterValues:{},argv:["run"]},f=fixture(t,"WorkbenchNodeFields",{kind:"command",modelValue:config});f.model.updateParameter(param,"10");assert.equal(f.emitted.length,0);assert.deepEqual(config.argv,["run"]);
});
test("definition import preserves material bundles and accepts original linear definitions",async t=>{
  const f=fixture(t),m=f.model,materials=[{path:"materials/task.md",base64:"aGVsbG8=",sha256:"original-hash"}],source={nodes:[],name:"Bundle"};f.respond((_url,method)=>({...canvasRecord(),id:method==="POST"?"imported":"opened"}));
  await m.importFile({target:{value:"bundle.json",files:[{size:100,text:async()=>JSON.stringify({source,materials})}]}});assert.deepEqual(f.requests[0].body.source,source);assert.deepEqual(f.requests[0].body.materials,materials);
  const original={nodes:[],source:"original provenance"};await m.importFile({target:{value:"source.json",files:[{size:100,text:async()=>JSON.stringify(original)}]}});const imports = f.requests.filter(request => request.method === "POST");assert.deepEqual(imports[1].body.source,original);assert.equal(imports[1].body.materials,undefined);assert.equal(f.emitted.filter(event => event.name === "media").length, 2);
});
const retainedEditionKey = "workbench-trigger:project:template";
const originalEdition = { id: "original-edition", date: "2026-11-17", label: "本期" };

async function editionRecoveryFixture(t: TestContext) {
  const f = fixture(t, "WorkbenchRunPanel", { projectId: "project", canvasId: "template", revision: 3, dirty: false });
  f.storage.set(retainedEditionKey, JSON.stringify(originalEdition));
  f.respond(() => ({ runs: [], nextCursor: null }));
  f.mount();
  await f.flush();
  assert.deepEqual(JSON.parse(JSON.stringify(f.model.editionRequest.value)), originalEdition);
  return f;
}

test("edition recovery retries the exact original request after an unknown delivery result", async t => {
  const f = await editionRecoveryFixture(t);
  const m = f.model;
  f.respond(() => { throw new Error("response lost"); });
  await m.action(m.triggerEdition);
  assert.equal(f.storage.get(retainedEditionKey), JSON.stringify(originalEdition));

  f.respond((_url, _method, body) => ({
    trigger: { ...body, projectId: "project", templateId: "template", canvasId: "edition", runId: "original-run", phase: "accepted" },
    run: { id: "original-run", projectId: "project", canvasId: "edition", state: "running", attempts: {} },
  }));
  await m.action(m.triggerEdition);
  assert.deepEqual(f.requests.filter(row => row.method === "POST").map(row => row.body), [originalEdition, originalEdition]);
  assert.equal(m.editionRequest.value, undefined);
  assert.equal(f.storage.has(retainedEditionKey), false);
  assert.deepEqual(f.emitted.at(-1), { name: "edition", value: "edition" });
  assert.equal(m.run.value, undefined);
});

test("mismatched edition receipts retain the original request and block an alternate run", async t => {
  const f = await editionRecoveryFixture(t);
  const m = f.model;
  f.respond((_url, _method, body) => ({
    trigger: { ...body, projectId: "wrong", templateId: "template", canvasId: "edition", runId: "run", phase: "accepted" },
    run: { id: "run", projectId: "wrong", canvasId: "edition", state: "running", attempts: {} },
  }));
  await m.action(m.triggerEdition);
  assert.equal(f.storage.get(retainedEditionKey), JSON.stringify(originalEdition));
  assert.equal(f.emitted.length, 0);
  assert.match(m.error.value, /不一致/);
  await m.action(() => m.start());
  assert.deepEqual(f.requests.filter(row => row.method === "POST").map(row => row.body), [originalEdition]);
  assert.match(m.error.value, /原期次/);
});

test('resume uses recorded overrides and server selection, retaining the old run on a definite rejection', async t => {
  const f = fixture(t,'WorkbenchRunPanel',{projectId:'project',canvasId:'canvas',revision:5, dirty:false,
    initialNodeIds:['later'], upstreamMode:'rerun',variables:[{name:'cutoff',type:'datetime',value:''}]});
  const m = f.model;
  m.run.value={id:'prior',state:'completed_with_errors',scoped:true,selected:['render'],attempts:{
    render:{id:'attempt',nodeId:'render',state:'interrupted'}},snapshot:{variables:[{name:'cutoff',type:'datetime',value:'2027-01-01T12:00:00+08:00'}],graph:{nodes:[]}}};
  m.variableDraft.value={cutoff:'2027-02-01T12:00:00+08:00'};
  f.respond(()=>Response.json({message:'busy'},{status:409}));
  await m.action(()=>m.start(true));
  assert.deepEqual(f.requests[0]!.body,{id:'new-1',revision:5,independent:false,resumeRunId:'prior',variables:{cutoff:'2027-01-01T12:00:00+08:00'}});
  assert.equal(m.request.value,undefined); assert.equal(m.run.value.id,'prior');
  assert.equal(m.variableDraft.value.cutoff,'2027-02-01T12:00:00+08:00');
  m.run.value.hasUnsettled=true; await m.action(()=>m.start(true));
  m.run.value.hasUnsettled=false; m.run.value.state='interrupted'; await m.action(()=>m.start(true));
  m.run.value.state='cancelled'; m.run.value.selected=[]; await m.action(()=>m.start(true));
  assert.equal(f.requests.length,1);
});

test('a mutation with an unknown result keeps its exact request even on HTTP 403', async t => {
  const f = fixture(t,'WorkbenchRunPanel',{projectId:'project',canvasId:'canvas',revision:2, dirty:false});
  f.respond((_url, method)=>method==='POST'? Response.json({mutation:'unknown'},{status:403}):Response.json({},{status:404}));
  await f.model.action(()=>f.model.start());
  assert.equal(f.model.request.value?.id,'new-1');
  assert.equal(f.requests[1]!.url.pathname,'/api/workbench/v2/runs/new-1');
  await f.model.action(()=>f.model.start());
  assert.deepEqual(f.requests[0]!.body,f.requests[2]!.body);
});

test("canvas list distinguishes waiting, failure and a successful empty response", async t => {
  const f = fixture(t), m = f.model;
  let rejectRead!: (reason: Error) => void;
  f.respond(() => new Promise((_resolve, reject) => { rejectRead = reject; }));
  const pending = m.list();
  assert.equal(m.listLoading.value, true);
  assert.equal(m.listLoaded.value, false);
  rejectRead(new Error("offline"));
  await pending;
  assert.equal(m.listLoading.value, false);
  assert.equal(m.listLoaded.value, false);
  assert.match(m.listError.value, /offline/);
  f.respond(() => ({ canvases: [], nextCursor: null }));
  await m.list();
  assert.equal(m.listLoaded.value, true);
  assert.equal(m.listError.value, "");
});

test("return to projects preserves a draft when saving fails", async t => {
  const f = fixture(t), m = f.model;
  await openCanvas(f);
  m.value.value.name = "Edited";
  m.dirty.value = true;
  f.respond(() => new Response(JSON.stringify({ message: "offline" }), { status: 503 }));
  await m.action(m.backToProjects);
  assert.equal(f.emitted.length, 0);
  assert.equal(m.value.value.name, "Edited");
  assert.equal(m.dirty.value, true);
  f.respond((_url, _method, body) => ({ ...body.edited, revision: 4 }));
  await m.action(m.backToProjects);
  assert.equal(m.dirty.value, false);
  assert.deepEqual(f.emitted.map(event => event.name), ["back"]);
});
