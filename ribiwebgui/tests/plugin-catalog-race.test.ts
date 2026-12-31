import assert from "node:assert/strict";
import test from "node:test";
import { disposeWebPluginCatalog, refreshWebPluginCatalog, webPluginPageLoading } from "../src/pluginModuleBootstrap";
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
  let firstRead: AbortSignal | undefined;
  t.mock.method(globalThis, "fetch", async (url: RequestInfo | URL, init?: RequestInit) => {
    if (String(url).startsWith("/api/plugins/modules")) {
      modules++;
      speculative = init?.signal ?? undefined;
      return list();
    }
    if (++reads === 1) {
      firstRead = init?.signal ?? undefined;
      // Model a transport which resolves a response even after cancellation.
      return first;
    }
    return reads === 2 ? Response.json({}, { status: 404 }) : catalog();
  });
  assert.equal(pluginCatalogStore.status.value, "idle");
  const boot = refreshWebPluginCatalog();
  assert.equal(boot, refreshWebPluginCatalog());
  assert.equal(firstRead?.aborted, false, "a routine refresh joins the first read");
  assert.equal(boot, refreshWebPluginCatalog(true));
  assert.equal(boot, refreshWebPluginCatalog(true));
  assert.equal(speculative?.aborted, true);
  const cancelledBeforeReply = firstRead?.aborted;
  deliver(catalog());
  await boot;
  assert.equal(cancelledBeforeReply, true, "do not wait for a superseded catalog to time out");
  assert.equal(pluginCatalogStore.currentCatalog(), null, "a transport may return stale success after cancellation");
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

test("a cancelled catalog cannot erase a confirmed view or ignore an explicit denial", async t => {
  let status = 200;
  t.mock.method(globalThis, "fetch", async () => status === 200 ? catalog() : Response.json({}, { status }));
  await pluginCatalogStore.refresh();
  const original = pluginCatalogStore.currentCatalog();
  assert.ok(original);
  for (status of [200, 503, 403]) {
    const owner = new AbortController();
    const request = pluginCatalogStore.refresh(owner.signal);
    owner.abort();
    await request;
    if (status === 403) {
      assert.equal(pluginCatalogStore.status.value, "unavailable");
      assert.equal(pluginCatalogStore.lastReadFailure()?.status, 403);
      assert.equal(pluginCatalogStore.currentCatalog(), null);
    } else {
      assert.equal(pluginCatalogStore.currentCatalog(), original);
      assert.equal(pluginCatalogStore.lastReadFailure(), undefined);
      assert.equal(pluginCatalogStore.lastRefreshError.value, "");
    }
  }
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

test("publication tasks queued behind a cancelled first read coalesce before resampling", async t => {
  await disposeWebPluginCatalog();
  let reads = 0, lists = 0, cancelled = false;
  const scheduled = new Map<number, { run: () => void; delay: number }>();
  let next = 0;
  t.mock.method(globalThis, "setTimeout", (run: () => void, delay: number) => {
    scheduled.set(++next, { run, delay });
    return next;
  });
  t.mock.method(globalThis, "clearTimeout", (id: number) => { scheduled.delete(id); });
  t.mock.method(globalThis, "fetch", async (url: RequestInfo | URL, init?: RequestInit) => {
    if (String(url).startsWith("/api/plugins/modules")) { lists++; return list(); }
    if (++reads > 1) return catalog();
    return new Promise<Response>((_resolve, reject) => init!.signal!.addEventListener("abort", () => {
      cancelled = true;
      reject(init!.signal!.reason);
    }, { once: true }));
  });
  const cold = refreshWebPluginCatalog();
  assert.equal(refreshWebPluginCatalog(true), cold);
  assert(cancelled);
  await new Promise<void>(done => setImmediate(done));
  assert.equal(refreshWebPluginCatalog(true), cold);
  assert.equal(reads, 1);
  assert.equal(scheduled.size, 1);
  const pending = [...scheduled.values()][0];
  assert(pending.delay > 0 && pending.delay <= 50);
  scheduled.clear();
  pending.run();
  await cold;
  assert.equal(reads, 2);
  assert.equal(lists, 2);
  assert.equal(scheduled.size, 0);
  assert.equal(pluginCatalogStore.status.value, "ready");
  await disposeWebPluginCatalog();
});

test("a stream of publications does not hold the first confirmed graph or its caller", async t => {
  await disposeWebPluginCatalog();
  const timers = new Map<number, () => void>();
  let id = 0, reads = 0, lists = 0;
  t.mock.method(globalThis, "setTimeout", (run: () => void, delay: number) => {
    if (delay === 40) { queueMicrotask(run); return ++id; }
    assert.equal(delay, 250);
    timers.set(++id, run);
    return id;
  });
  t.mock.method(globalThis, "clearTimeout", (key: number) => { timers.delete(key); });
  t.mock.method(globalThis, "fetch", async (url: RequestInfo | URL) => {
    if (String(url).startsWith("/api/plugins/modules")) {
      lists++;
      return list();
    }
    if (++reads <= 5) queueMicrotask(() => { void refreshWebPluginCatalog(true); });
    return catalog();
  });
  await refreshWebPluginCatalog();
  assert.equal(reads, 2);
  assert.equal(lists, 2, "the follow-up must sync modules even while publications continue");
  assert.equal(pluginCatalogStore.status.value, "ready");
  assert.equal(webPluginPageLoading(pluginCatalogStore.status.value), false);
  assert.equal(timers.size, 1, "only one trailing check is retained");
  timers.values().next().value!();
  await refreshWebPluginCatalog();
  assert.equal(reads, 4);
  assert.equal(timers.size, 1);
  await disposeWebPluginCatalog();
  assert.equal(timers.size, 0);
});

test("a module rejection at the headers revokes the display before a slow body or another publication", async t => {
  await disposeWebPluginCatalog();
  t.mock.method(console, "error", () => {});
  let unblock!: (value: Response) => void;
  const modules = new Promise<Response>(resolve => { unblock = resolve; });
  let cancelled = 0, reads = 0;
  t.mock.method(globalThis, "fetch", async (url: RequestInfo | URL) => {
    if (String(url).startsWith("/api/plugins/modules")) return modules;
    return ++reads === 1 ? catalog() : Response.json({}, { status: 503 });
  });
  const pending = refreshWebPluginCatalog();
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.ok(pluginCatalogStore.currentCatalog());
  const body = new ReadableStream({ cancel() { cancelled++; } });
  unblock(new Response(body, { status: 403 }));
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.equal(cancelled, 1);
  assert.equal(pluginCatalogStore.currentCatalog(), null);
  assert.equal(pluginCatalogStore.lastReadFailure()?.status, 403);
  await pending;
  await refreshWebPluginCatalog(true);
  assert.equal(reads, 2);
  assert.equal(pluginCatalogStore.currentCatalog(), null);
  assert.equal(pluginCatalogStore.status.value, "unavailable");
  assert.equal(webPluginPageLoading(pluginCatalogStore.status.value), false);
});

test("closing and reopening the shell invalidates the previous catalog owner even if the read ignores abort", async t => {
  await disposeWebPluginCatalog();
  let release!: (value: Response) => void;
  const blocked = new Promise<Response>(resolve => { release = resolve; });
  const signals: AbortSignal[] = [];
  let reads = 0, lists = 0;
  t.mock.method(globalThis, "fetch", async (url: RequestInfo | URL, init?: RequestInit) => {
    if (init?.signal) signals.push(init.signal);
    if (String(url).startsWith("/api/plugins/modules")) {
      lists++;
      return list();
    }
    return ++reads === 1 ? blocked : catalog();
  });
  const older = refreshWebPluginCatalog();
  await disposeWebPluginCatalog();
  assert.deepEqual(signals.map(signal => signal.aborted), [true, true]);
  assert.equal(pluginCatalogStore.status.value, "idle");
  const newer = refreshWebPluginCatalog();
  assert.notEqual(older, newer);
  await newer;
  const current = pluginCatalogStore.currentCatalog();
  assert.ok(current);
  release(Response.json({}, { status: 403 }));
  await older;
  assert.equal(reads, 2);
  assert.equal(lists, 2, "a retired shell cannot schedule another graph");
  assert.equal(pluginCatalogStore.currentCatalog(), current);
  assert.equal(webPluginPageLoading(pluginCatalogStore.status.value), false);
});
