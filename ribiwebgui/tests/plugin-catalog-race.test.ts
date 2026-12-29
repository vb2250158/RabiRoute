import assert from "node:assert/strict";
import test from "node:test";
import { refreshWebPluginCatalog, webPluginPageLoading } from "../src/pluginModuleBootstrap";
import { pluginCatalogStore } from "../src/pluginCatalogStore";

function catalog() {
  return Response.json({ code: 0, data: {
    schemaVersion: 2, host: "web", generation: "fixture",
    revision: { plugins: 1, contributions: 1 }, plugins: [], contributions: []
  } });
}

function list() {
  return Response.json({ code: 0, data: { modules: [], catalogSnapshot: {
    generation: "fixture", revision: { plugins: 1, contributions: 1 }
  } } });
}

test("a publication during the first successful catalog read cannot strand the recovery controls", async t => {
  let deliver!: (response: Response) => void;
  const first = new Promise<Response>(resolve => { deliver = resolve; });
  let reads = 0, modules = 0;
  let speculative: AbortSignal | undefined;
  t.mock.method(globalThis, "fetch", async (url: RequestInfo | URL, init?: RequestInit) => {
    if (String(url).startsWith("/api/plugins/modules")) {
      modules++;
      speculative = init?.signal ?? undefined;
      return list();
    }
    if (++reads === 1) return first;
    return reads === 2 ? Response.json({}, { status: 404 }) : catalog();
  });
  assert.equal(pluginCatalogStore.status.value, "idle");
  const boot = refreshWebPluginCatalog();
  assert.equal(boot, refreshWebPluginCatalog(true));
  assert.equal(speculative?.aborted, true);
  deliver(catalog());
  await boot;
  assert.equal(reads, 2);
  assert.equal(modules, 1);
  assert.equal(pluginCatalogStore.lastReadFailure()?.status, 404);
  assert.equal(webPluginPageLoading(pluginCatalogStore.status.value), false);
  await refreshWebPluginCatalog();
  assert.equal(reads, 3);
  assert.equal(modules, 2);
  assert.equal(pluginCatalogStore.status.value, "ready");
  assert.equal(pluginCatalogStore.lastReadFailure(), undefined);
});

test("an authenticated catalog cannot keep registrations after the module list denies access", async t => {
  const errors = t.mock.method(console, "error", () => {});
  let code = 200;
  t.mock.method(globalThis, "fetch", async (url: RequestInfo | URL) => String(url).startsWith("/api/plugins/modules")
    ? code === 200 ? list() : Response.json({}, { status: code }) : catalog());
  for (const status of [401, 403]) {
    code = 200;
    await refreshWebPluginCatalog();
    assert.ok(pluginCatalogStore.currentCatalog());
    code = 503;
    await refreshWebPluginCatalog();
    assert.equal(pluginCatalogStore.status.value, "ready");
    assert.ok(pluginCatalogStore.currentCatalog());
    code = status;
    await refreshWebPluginCatalog();
    assert.equal(pluginCatalogStore.status.value, "unavailable");
    assert.equal(pluginCatalogStore.currentCatalog(), null);
    assert.equal(pluginCatalogStore.lastReadFailure()?.status, status);
    assert.equal(webPluginPageLoading(pluginCatalogStore.status.value), false);
  }
  assert.equal(errors.mock.callCount(), 4);
});
