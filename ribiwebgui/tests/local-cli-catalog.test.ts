import assert from "node:assert/strict";
import fs from "node:fs";
import { createRequire } from "node:module";
import test from "node:test";
import vm from "node:vm";
import { compileScript, parse } from "@vue/compiler-sfc";
import { transformSync } from "esbuild";
import { cachedLocalCliProviders, readLocalCliProviders, type LocalCliProvider } from "../src/localCliCatalog";
import { cliModelLibraryMatches } from "../src/components/modelLibraryPresentation";
import { readPreview, writePreview } from "../src/readPreviewCache";
import { pageRefreshEvent } from "../src/pageRefreshEvent";

test("CLI rows retain all relevant model labels for the overflow dialog", () => {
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
  const session = new Map<string, string>();
  Object.defineProperty(globalThis, "window", { configurable: true, value: {
    sessionStorage: {
      getItem: (key: string) => session.get(key),
      setItem: (key: string, value: string) => session.set(key, value),
    },
  } });
  t.after(() => {
    if (descriptor) Object.defineProperty(globalThis, "window", descriptor);
    else Reflect.deleteProperty(globalThis, "window");
  });
  const old = [{ id: "codex", label: "Codex CLI", installUrl: "", installed: true,
    models: [{ id: "old", label: "Old model" }] }];
  const updated = [{ ...old[0], models: [{ id: "new", label: "New model" }] }];
  const key = ["local-cli-providers"];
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
  assert.deepEqual(readPreview(key), updated);
  await assert.rejects(readLocalCliProviders(true), /403/);
  assert.equal(cachedLocalCliProviders(), undefined);
  assert.deepEqual(requests, ["/api/video/v2/cli", "/api/video/v2/cli?refresh=1", "/api/video/v2/cli?refresh=1", "/api/video/v2/cli?refresh=1"]);
});

test("the model service coalesces catalog changes and forces a scan on page refresh", async t => {
  const url = new URL("../src/components/LocalCliCatalog.vue", import.meta.url);
  const require = createRequire(url);
  const vue = require("vue");
  const component = compileScript(parse(fs.readFileSync(url, "utf8")).descriptor, { id: "cli-catalog-events-test" });
  const code = transformSync(component.content, { loader: "ts", format: "cjs" }).code;
  const mod = { exports: {} as { default?: { setup: (...args: unknown[]) => { rows: { value: { modelCount: string }[] } } } } };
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
  const state = scope.run(() => mod.exports.default!.setup({ focusOnOpen: false, search: "" }, { expose() {} }))!;
  mount();
  assert.equal(state.rows.value[0].modelCount, "CLI startup list · 1");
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
  assert.equal(state.rows.value[0].modelCount, "1 model");
  assert.equal(read.mock.callCount(), 3);
  assert.deepEqual(Array.from(read.mock.calls[2].arguments), [false, true]);
  unmount();
  refresh();
  assert.equal(read.mock.callCount(), 3);
  assert.equal(events.close.mock.callCount(), 1);
});
