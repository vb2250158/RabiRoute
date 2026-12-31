import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import ts from "typescript";
import { computed, ref } from "vue";

const source = readFileSync(new URL("../../src/plugins/io.rabiroute.manager.core/web/pages/SettingsPage.vue", import.meta.url), "utf8");
const script = ts.transpileModule([
  source.slice(source.indexOf("type WebguiLanUrl ="), source.indexOf("async function loadDirConfig()")),
  source.slice(source.indexOf("async function loadWebguiLanAccess()"), source.indexOf("const primaryWebguiLanUrl ="))
].join("\n"), { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;

function page(request: typeof fetch, confirmDialog = async () => false) {
  const context = { ref, computed, fetch: request, confirmDialog, translateText: String,
    userFacingError: String, redirectCurrentWebguiToLan: () => false };
  return new Function(...Object.keys(context), script +
    "\nreturn { read: loadWebguiLanAccess, rotate: regenerateWebguiLanToken, lanLoaded, webguiLanError, lanPage, webguiLanAccess };"
  )(...Object.values(context));
}

const configured = { enabled: true, tokenConfigured: true, token: "fixture", canManage: true,
  managerHost: "localhost", managerPort: 0, listeningOnLan: true, restartRequired: false,
  hostManagedByEnvironment: false, urls: [] };

test("LAN settings never rotate before a valid read, and retry only reads", async () => {
  const calls: string[] = [];
  let confirmations = 0;
  let release!: (response: Response) => void;
  const ui = page(async (_url, init) => {
    calls.push(init?.method ?? "GET");
    if (calls.length === 1) return new Promise<Response>(resolve => { release = resolve; });
    if (calls.length === 2) return Response.json({ code: 0, data: { ...configured, tokenConfigured: undefined } });
    return Response.json({ code: 0, data: configured });
  }, async () => { confirmations++; return false; });
  const pending = ui.read();
  await ui.read();
  await ui.rotate();
  assert.deepEqual(calls, ["GET"]);
  release(new Response("", { status: 403 }));
  await pending;
  assert.ok(ui.webguiLanError.value);
  await ui.rotate();
  await ui.read();
  assert.equal(ui.lanLoaded.value, false);
  await ui.rotate();
  await ui.read();
  assert.equal(ui.lanLoaded.value, true);
  assert.equal(ui.webguiLanError.value, "");
  await ui.rotate();
  assert.equal(confirmations, 1);
  assert.deepEqual(calls, ["GET", "GET", "GET"]);
});

test("only a verified empty credential allows generation without a prompt", async () => {
  const calls: string[] = [];
  const ui = page(async (_url, init) => {
    calls.push(init?.method ?? "GET");
    return Response.json({ code: 0, data: calls.length === 1
      ? { ...configured, enabled: false, token: "", tokenConfigured: false } : configured });
  });
  await ui.read();
  await ui.rotate();
  await ui.rotate();
  assert.deepEqual(calls, ["GET", "PATCH"]);
});

test("leaving settings while a rotation dialog is open cancels the pending intent", async () => {
  const calls: string[] = [];
  const ui = page(async (_url, init) => {
    calls.push(init?.method ?? "GET");
    return Response.json({ code: 0, data: configured });
  }, async () => true);
  await ui.read();
  const pending = ui.rotate();
  ui.lanPage.abort();
  await pending;
  assert.deepEqual(calls, ["GET"]);
});

test("unknown generation results require a fresh read before a new rotation", async () => {
  for (const outcome of ["transport", "denied", "malformed"]) {
    const calls: string[] = [];
    let prompts = 0;
    const ui = page(async (_url, init) => {
      calls.push(init?.method ?? "GET");
      if (!init?.method) return Response.json({ code: 0, data: calls.length === 1
        ? { ...configured, token: "", tokenConfigured: false } : configured });
      if (outcome === "transport") throw new Error("connection closed");
      if (outcome === "denied") return new Response("not allowed", { status: 403 });
      return Response.json({ code: 0, data: { ...configured, tokenConfigured: undefined } });
    }, async () => { prompts++; return false; });
    await ui.read();
    await ui.rotate();
    assert.equal(ui.lanLoaded.value, false);
    assert.equal(ui.webguiLanAccess.value.token, "");
    assert.equal(ui.webguiLanAccess.value.canManage, false);
    await ui.rotate();
    assert.deepEqual(calls, ["GET", "PATCH"]);
    await ui.read();
    await ui.rotate();
    assert.equal(prompts, 1);
    assert.deepEqual(calls, ["GET", "PATCH", "GET"]);
  }
});

test("a completed rotation cannot publish into an unmounted page", async () => {
  let release!: (value: Response) => void;
  const ui = page(async (_url, init) => init?.method
    ? new Promise<Response>(yes => { release = yes; })
    : Response.json({ code: 0, data: { ...configured, token: "", tokenConfigured: false } }));
  await ui.read();
  const pending = ui.rotate();
  ui.lanPage.abort();
  release(Response.json({ code: 0, data: configured }));
  await pending;
  assert.equal(ui.webguiLanAccess.value.token, "");
});

test("only opening system settings starts directory and LAN reads, once across tab revisits", async () => {
  const block = source.slice(source.indexOf("watch([active, () => currentSettingsRoute.path]"), source.indexOf("onBeforeUnmount(() =>"));
  let select!: (next: [string, string]) => void;
  const actions: string[] = [];
  const systemVisited = ref(false), interactionVisited = ref(false);
  const context = {
    active: ref("desktop"), currentSettingsRoute: { path: "/settings" }, systemVisited, interactionVisited,
    watch(_refs: unknown, callback: typeof select) { select = callback; },
    loadDirConfig() { actions.push("directories"); }, loadWebguiLanAccess() { actions.push("LAN"); }
  };
  new Function(...Object.keys(context), block)(...Object.values(context));
  select(["system", "/settings/archived-roles"]);
  for (const tab of ["desktop", "interaction", "widgets", "archived"]) select([tab, "/settings"]);
  assert.equal(systemVisited.value, false);
  assert.equal(interactionVisited.value, true);
  assert.deepEqual(actions, []);
  for (const tab of ["system", "interaction", "system"]) select([tab, "/settings"]);
  assert.deepEqual(actions, ["directories", "LAN"]);
  assert.equal(systemVisited.value, true);
  assert.match(source, /<TimeoutSettings v-if="systemVisited"/);
  assert.match(source, /<ResourceCacheSettings v-if="systemVisited"/);
  assert.match(source, /<SelectionSpeechSettings v-if="interactionVisited"/);
});

test("HTML access denial clears a cached directory before JSON parsing and can be retried", async () => {
  const body = source.slice(source.indexOf("const directoryPreviewKey ="), source.indexOf("async function loadWebguiLanAccess()"));
  const output = ts.transpileModule(body, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
  const cache: unknown[] = [];
  let reads = 0;
  const ctx = { ref, computed, userFacingError: String, previewAccessDenied: (status: number) => status === 403,
    readPreview: () => ({ routeDir: "private", rolesDir: "prior" }),
    writePreview: (_key: unknown, value: unknown) => cache.push(value),
    fetch: async () => ++reads === 1 ? new Response("<h1>Denied</h1>", { status: 403 })
      : Response.json({ code: 0, routeDir: "new", rolesDir: "local" }) };
  const ui = new Function(...Object.keys(ctx), output +
    "\nreturn { read: loadDirConfig, directoriesLoaded, readDirectories, dirError };")(...Object.values(ctx));
  await Promise.all([ui.read(), ui.read()]);
  assert.equal(reads, 1);
  assert.equal(ui.directoriesLoaded.value, false);
  assert.ok(ui.dirError.value);
  assert.deepEqual(ui.readDirectories(), { routeDir: "", rolesDir: "" });
  assert.deepEqual(cache, [undefined]);
  await ui.read();
  assert.equal(reads, 2);
  assert.equal(ui.directoriesLoaded.value, true);
  assert.equal(ui.dirError.value, "");
  assert.deepEqual(ui.readDirectories(), { routeDir: "new", rolesDir: "local" });
});

test("resource cache load and write failures recover with a read and never submit an old form", async t => {
  const raw = readFileSync(new URL("../../src/plugins/io.rabiroute.manager.core/web/components/ResourceCacheSettings.vue", import.meta.url), "utf8");
  const script = raw.slice(raw.indexOf("const directory = ref"), raw.indexOf("onMounted(load)"));
  const compiled = ts.transpileModule(script, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
  const { readWithinDeadline } = await import("../src/readWithinDeadline");
  const calls: string[] = [];
  let rejectRead = false;
  const ctx = { ref, readWithinDeadline, t: String, previewAccessDenied: (status: number) => status === 403,
    fetch: async (_url: string, init: RequestInit) => {
      calls.push(init.method ?? "GET");
      if (calls.length === 1) return new Promise<Response>(() => {});
      if (init.method === "PUT") throw new Error("lost reply");
      if (rejectRead) return new Response("denied", { status: 403 });
      return Response.json({ directory: calls.length < 4 ? "/old" : "/new" });
    } };
  const view = new Function(...Object.keys(ctx), compiled + "\nreturn { directory, ready, busy, error, load, save, saved, page };")(...Object.values(ctx));
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const first = view.load();
  t.mock.timers.tick(15_000);
  await first;
  assert.equal(view.ready.value, false);
  assert.equal(view.busy.value, false);
  assert.ok(view.error.value);
  await view.save();
  await view.load();
  view.directory.value = "/new";
  await view.save();
  await view.save();
  assert.deepEqual(calls, ["GET", "GET", "PUT"]);
  assert.equal(view.ready.value, false);
  await view.load();
  assert.equal(view.directory.value, "/new");
  assert.equal(view.saved.value, "/new");
  await view.save();
  assert.deepEqual(calls, ["GET", "GET", "PUT", "GET"]);
  rejectRead = true;
  await view.load();
  assert.equal(view.directory.value, "");
  assert.equal(view.ready.value, false);
  view.page.abort();
  await view.load();
  assert.equal(calls.length, 5);
});
