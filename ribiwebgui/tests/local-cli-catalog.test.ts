import assert from "node:assert/strict";
import fs from "node:fs";
import { createRequire } from "node:module";
import test from "node:test";
import vm from "node:vm";
import { compileScript, parse } from "@vue/compiler-sfc";
import { transformSync } from "esbuild";
import { createMemoryHistory, createRouter } from "vue-router";
import { cachedLocalCliProviders, cachedLocalCliTextProviders, localCliCatalogRoute, localCliImageOptions, readLocalCliProviders, readPeerCliProviders, type LocalCliProvider } from "../src/localCliCatalog";
import { cliModelLibraryMatches } from "../src/components/modelLibraryPresentation";
import { readPersistentPreview, writePersistentPreview, readPreview, writePreview } from "../src/readPreviewCache";
import { pageRefreshEvent } from "../src/pageRefreshEvent";

test("Workbench opens the service list without selecting a model tab or opening a CLI dialog", () => {
  const router = createRouter({ history: createMemoryHistory(), routes: [{ path: "/model-services", component: {} }] });
  assert.equal(router.resolve(localCliCatalogRoute).href, "/model-services");
});

test("CLI search matches installed providers and model labels without truncating the catalog", () => {
  const models = Array.from({ length: 50 }, (_, index) => ({ id: `model-${index}`, label: `Family ${index}` }));
  const cli = { id: "codex", label: "Codex CLI", installUrl: "", installed: true, models };
  assert.deepEqual(cliModelLibraryMatches(cli, ""), models);
  assert.deepEqual(cliModelLibraryMatches(cli, "codex"), models);
  assert.deepEqual(cliModelLibraryMatches(cli, "family"), models);
  assert.deepEqual(cliModelLibraryMatches(cli, "model-49"), [models[49]]);
  assert.equal(cliModelLibraryMatches(cli, "unknown"), undefined);
  assert.equal(cliModelLibraryMatches({ ...cli, installed: false }, ""), undefined);
  assert.equal(cliModelLibraryMatches({ ...cli, installed: false }, "codex"), undefined);
  assert.equal(cli.models.length, 50);
});

test("CLI catalog paints the saved preview and replaces or clears it after a live read", async t => {
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, "window");
  const storage = () => {
    const entries = new Map<string, string>();
    return {
      getItem: (key: string) => entries.get(key) ?? null,
      setItem: (key: string, value: string) => entries.set(key, value),
      removeItem: (key: string) => entries.delete(key),
    };
  };
  Object.defineProperty(globalThis, "window", { configurable: true, value: {
    sessionStorage: storage(), localStorage: storage(),
  } });
  t.after(() => {
    if (descriptor) Object.defineProperty(globalThis, "window", descriptor);
    else Reflect.deleteProperty(globalThis, "window");
  });
  const old = [{ id: "codex", label: "Codex CLI", installUrl: "", installed: true,
    models: [{ id: "old", label: "Old model" }] }];
  const updated = [{ ...old[0], refreshError: "private diagnostic", models: [{
    id: "new", label: "New model", desktopAuthorized: true, workspaceAvailable: false,
  }], imageModels: [{ id: "illustrator", label: "Illustrator" }] }];
  const key = ["local-cli-providers"];
  const legacy = ["workbench", "models", "local-cli"];
  const observed = [{ id: "workbuddy", label: "WorkBuddy", ready: true, models: [{ id: "legacy", label: "Saved CLI" }] }];
  writePersistentPreview(legacy, observed);
  assert.deepEqual(cachedLocalCliTextProviders(), observed);
  assert.equal(cachedLocalCliProviders(), undefined, "the text-only legacy shape must not stand in for the full library");
  writePreview(key, old);
  const response = Promise.withResolvers<Response>();
  const requests: string[] = [];
  t.mock.method(globalThis, "fetch", async (url: string) => {
    requests.push(url);
    if (requests.length === 1) return response.promise;
    if (requests.length === 2) return new Response(null, { status: 503 });
    if (requests.length === 3) return Response.json({ providers: updated });
    return new Response(null, { status: 403 });
  });
  const read = readLocalCliProviders(false, true);
  assert.deepEqual(cachedLocalCliProviders(), old);
  const forced = readLocalCliProviders(true);
  response.resolve(Response.json({ providers: old }));
  assert.deepEqual(await read, old);
  assert.deepEqual(await forced, updated);
  Object.assign(window, { sessionStorage: storage() });
  const saved = readPersistentPreview<LocalCliProvider[]>(key);
  assert.deepEqual(saved, [{ ...updated[0], refreshError: undefined }].map(({ refreshError, ...provider }) => provider));
  assert.equal(saved?.[0].models[0].desktopAuthorized, true);
  assert.equal(saved?.[0].models[0].workspaceAvailable, false);
  assert.deepEqual(localCliImageOptions(saved ?? []).map(model => model.id), ["cli:codex:illustrator"]);
  assert.equal(readPersistentPreview(legacy), undefined);
  writePersistentPreview(legacy, observed);
  writePreview(key, old);
  await assert.rejects(readLocalCliProviders(true), { status: 403 });
  assert.equal(cachedLocalCliProviders(), undefined);
  assert.equal(cachedLocalCliTextProviders(), undefined);
  assert.equal(readPersistentPreview(key), undefined);
  assert.equal(readPreview(key), undefined);
  assert.equal(readPersistentPreview(legacy), undefined);
  assert.deepEqual(requests, ["/api/video/v2/cli", "/api/video/v2/cli?refresh=1", "/api/video/v2/cli?refresh=1", "/api/video/v2/cli?refresh=1"]);
});

test("the model service coalesces catalog changes and forces a scan on page refresh", async t => {
  const url = new URL("../src/components/LocalCliCatalog.vue", import.meta.url);
  const require = createRequire(url);
  const vue = require("vue");
  const component = compileScript(parse(fs.readFileSync(url, "utf8")).descriptor, { id: "cli-catalog-events-test" });
  const code = transformSync(component.content, { loader: "ts", format: "cjs" }).code;
  const mod = { exports: {} as { default?: { setup: (...args: unknown[]) => {
    installed: { value: LocalCliProvider[] }; modelCountLabel: (provider: LocalCliProvider) => string;
  } } } };
  const events = Object.assign(new EventTarget(), { close: t.mock.fn() });
  const window = new EventTarget();
  let mount!: () => void, unmount!: () => void;
  const firstRead = Promise.withResolvers<unknown[]>();
  const forcedRead = Promise.withResolvers<unknown[]>();
  const workbuddy: LocalCliProvider = { id: "workbuddy", label: "WorkBuddy CLI", installUrl: "", installed: true, ready: true,
    models: [{ id: "auto", label: "Auto" }] };
  const read = t.mock.fn((_refresh: boolean) => forcedRead.promise);
  read.mock.mockImplementationOnce(() => firstRead.promise);
  vm.runInNewContext(code, {
    module: mod, exports: mod.exports, window,
    require(name: string) {
      if (name === "vue") return { ...vue, onMounted(fn: () => void) { mount = fn; },
        onBeforeUnmount(fn: () => void) { unmount = fn; } };
      if (name.endsWith("/managerApi")) return { managerEventSource: () => events };
      if (name.endsWith("/pageRefreshEvent")) return { pageRefreshEvent };
      if (name.endsWith("/localCliCatalog")) return { readLocalCliProviders: read, cachedLocalCliProviders: () => [workbuddy] };
      if (name === "./modelLibraryPresentation") return { cliModelLibraryMatches };
      if (name.endsWith("/i18n/index")) return { useI18n: () => ({ isEnglish: vue.ref(true) }) };
      return {};
    },
  });
  const scope = vue.effectScope();
  t.after(() => scope.stop());
  const state = scope.run(() => mod.exports.default!.setup({}, { expose() {} }))!;
  mount();
  assert.equal(state.modelCountLabel(state.installed.value[0]), "CLI startup list · 1");
  const refresh = () => window.dispatchEvent(new Event(pageRefreshEvent));
  const send = (name: string, instanceId = "manager:video") => events.dispatchEvent(
    new MessageEvent("plugin_event", { data: JSON.stringify({ data: { instanceId, name } }) }));
  send("video.changed");
  send("workbench.cli_catalog_changed", "another-instance");
  assert.equal(read.mock.callCount(), 1);
  send("workbench.cli_catalog_changed");
  send("workbench.cli_catalog_changed");
  refresh();
  refresh();
  firstRead.resolve([workbuddy]);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(read.mock.callCount(), 2, "changes during a read coalesce into one follow-up");
  assert.deepEqual(Array.from(read.mock.calls[1].arguments), [true, true]);
  refresh();
  send("workbench.cli_catalog_changed");
  forcedRead.resolve([{ ...workbuddy, models: [{ id: "account-model", label: "Account model", desktopAuthorized: true }] }]);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(state.modelCountLabel(state.installed.value[0]), "1 model");
  assert.equal(read.mock.callCount(), 3);
  assert.deepEqual(Array.from(read.mock.calls[2].arguments), [false, true]);
  unmount();
  refresh();
  assert.equal(read.mock.callCount(), 3);
  assert.equal(events.close.mock.callCount(), 1);
});


test("a peer denial exposes the status without replacing the local catalog", async t => {
  t.mock.method(globalThis, "fetch", async () => Response.json({ message: "Forbidden" }, { status: 403 }));
  await assert.rejects(readPeerCliProviders("fixture-peer", new AbortController().signal), { status: 403 });
});
