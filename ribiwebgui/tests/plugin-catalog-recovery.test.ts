import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { createPluginCatalogRecovery } from "../src/pluginCatalogRecovery";
import { WebPluginCatalogRequestError, readWebPluginJson } from "../src/pluginCatalogClient";
import { catalogRecovery, refreshWebPluginCatalog } from "../src/pluginModuleBootstrap";
import { pluginCatalogStore } from "../src/pluginCatalogStore";

function browser(t: TestContext) {
  const page = Object.assign(new EventTarget(), { hidden: false });
  const events = new EventTarget();
  const connection = { onLine: true };
  for (const [name, value] of Object.entries({ document: page, window: events, navigator: connection })) {
    const previous = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { value, configurable: true });
    t.after(() => {
      if (previous) Object.defineProperty(globalThis, name, previous);
      else Reflect.deleteProperty(globalThis, name);
    });
  }
  t.mock.method(Math, "random", () => 0);
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1_000_000 });
  return { page, events, connection, tick: (ms: number) => t.mock.timers.tick(ms) };
}

const temporary = new WebPluginCatalogRequestError(503, "unavailable");

test("a quiet event stream cannot strand a visible tab through a 120s restart; retry attempts stop", t => {
  const { tick } = browser(t);
  const recovery = createPluginCatalogRecovery();
  let reads = 0;
  recovery.start(() => { reads++; recovery.reading(); recovery.settled(temporary); });
  try {
    recovery.settled(temporary);
    for (let i = 0; i < 120; i++) tick(1000);
    assert.ok(recovery.recovering.value);
    assert.ok(reads > 0 && reads < 14);
    for (let i = 0; i < 240; i++) tick(1000);
    assert.equal(reads, 14);
    assert.equal(recovery.recovering.value, false);
    tick(900_000);
    assert.equal(reads, 14);
  } finally { recovery.stop(); }
});

test("hidden, offline and detached shells do not poll or catch up in a burst", t => {
  const { page, events, connection, tick } = browser(t);
  const recovery = createPluginCatalogRecovery();
  let reads = 0;
  recovery.start(() => { reads++; recovery.reading(); });
  recovery.settled(temporary);
  page.hidden = true;
  page.dispatchEvent(new Event("visibilitychange"));
  tick(20_000);
  connection.onLine = false;
  page.hidden = false;
  page.dispatchEvent(new Event("visibilitychange"));
  tick(10_000);
  assert.equal(reads, 0);
  connection.onLine = true;
  events.dispatchEvent(new Event("online"));
  events.dispatchEvent(new Event("pageshow"));
  tick(1);
  assert.equal(reads, 1);
  recovery.settled(temporary);
  recovery.stop();
  events.dispatchEvent(new Event("online"));
  tick(60_000);
  assert.equal(reads, 1);
});

test("publication, success and permission errors cancel scheduled work and Retry-After is respected", t => {
  const { tick } = browser(t);
  const recovery = createPluginCatalogRecovery();
  let reads = 0;
  recovery.start(() => { reads++; });
  try {
    recovery.settled(new WebPluginCatalogRequestError(503, "busy", 6000));
    tick(5999);
    assert.equal(reads, 0);
    tick(1);
    assert.equal(reads, 1);
    recovery.settled(temporary);
    recovery.reading();
    tick(6000);
    assert.equal(reads, 1);
    for (const status of [401, 403, 400, 404, 409, 422, 200, 0]) {
      recovery.settled(temporary);
      recovery.settled(status ? new WebPluginCatalogRequestError(status, "failed") : undefined);
      assert.equal(recovery.denied.value, status === 401 || status === 403);
      assert.equal(recovery.recovering.value, false);
      tick(60_000);
    }
    assert.equal(reads, 1);
  } finally { recovery.stop(); }
});

test("only transient GET failures qualify; malformed payloads and revoked reads never do", async t => {
  let response: () => Promise<Response>;
  t.mock.method(globalThis, "fetch", () => response());
  const attempt = (signal?: AbortSignal) => readWebPluginJson("/api/plugins/modules", { signal });
  response = async () => Response.json({}, { status: 503, headers: { "Retry-After": "4" } });
  await assert.rejects(attempt(), (e: unknown) => e instanceof WebPluginCatalogRequestError && e.temporary && e.retryAfterMs === 4000);
  response = async () => new Response("broken");
  await assert.rejects(attempt(), (e: unknown) => e instanceof WebPluginCatalogRequestError && !e.temporary);
  response = async () => { throw new TypeError("network"); };
  await assert.rejects(attempt(), (e: unknown) => e instanceof WebPluginCatalogRequestError && e.temporary);
  await assert.rejects(attempt(AbortSignal.abort()), TypeError);
  response = async () => { throw new DOMException("timeout", "TimeoutError"); };
  await assert.rejects(attempt(), (e: unknown) => e instanceof WebPluginCatalogRequestError && e.temporary);
});

test("initial failure, module failure and a late manual refresh use one flight with matching metadata", async t => {
  const { tick } = browser(t);
  let calls = 0, graphs = 0, runs = 0;
  let next: Promise<void> | undefined;
  const snapshot = { generation: "current", revision: { plugins: 1, contributions: 2 } };
  t.mock.method(console, "error", () => {});
  t.mock.method(globalThis, "fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    assert.equal(init?.method ?? "GET", "GET");
    if (String(input).startsWith("/api/plugins/modules")) {
      graphs++;
      if (graphs === 2) return new Response("", { status: 502 });
      return Response.json({ code: 0, data: { modules: [], catalogSnapshot: snapshot } });
    }
    assert.equal(input, "/api/plugins/catalog?host=web");
    calls++;
    if (calls === 1 || calls === 4) return new Response("", { status: 503 });
    if (calls === 5) return new Response("", { status: 403 });
    return Response.json({ code: 0, data: { ...snapshot, host: "web", schemaVersion: 2, contributions: [], plugins: [] } });
  });
  catalogRecovery.start(() => { runs++; next = refreshWebPluginCatalog(); });
  try {
    await refreshWebPluginCatalog();
    assert.equal(pluginCatalogStore.status.value, "unavailable");
    assert.equal(catalogRecovery.recovering.value, true);
    tick(1000);
    await next;
    assert.equal(catalogRecovery.recovering.value, true);
    assert.equal(graphs, 2);
    const manual = refreshWebPluginCatalog();
    assert.equal(manual, refreshWebPluginCatalog());
    await manual;
    tick(10_000);
    assert.equal(runs, 1);
    assert.equal(catalogRecovery.recovering.value, false);
    assert.equal(graphs, 3);
    const current = pluginCatalogStore.currentCatalog();
    await refreshWebPluginCatalog();
    assert.equal(current, pluginCatalogStore.currentCatalog());
    assert.equal(graphs, 3, "a failed catalog refresh cannot retire a working graph");
    tick(1000);
    await next;
    assert.equal(pluginCatalogStore.currentCatalog(), null);
    assert.equal(catalogRecovery.denied.value, true);
    tick(60_000);
    assert.deepEqual([runs, calls, graphs], [2, 5, 3]);
  } finally { catalogRecovery.stop(); }
});
