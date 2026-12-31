import assert from "node:assert/strict";
import test from "node:test";
import {
  loadPerformanceConfig, loadPerformanceLogs, loadPerformanceSummary, PerformanceReadError, savePerformanceConfig
} from "../../src/plugins/io.rabiroute.manager.performance/web/performance/performanceClient";
import { configureTimeouts, readTimeoutOverrides } from "../../src/shared/timeoutSettings";

test("a stalled log read releases the refresh while the summary remains usable and later reads recover", async t => {
  const previous = readTimeoutOverrides();
  t.after(() => configureTimeouts(previous));
  configureTimeouts({ "webgui.performance.read": 1730 });
  const deadlines: AbortController[] = [];
  t.mock.method(AbortSignal, "timeout", (ms: number) => {
    assert.equal(ms, 1730);
    const deadline = new AbortController();
    deadlines.push(deadline);
    return deadline.signal;
  });
  const page = new AbortController();
  let logs = 0;
  t.mock.method(globalThis, "fetch", async (path: string, init?: RequestInit) => {
    if (path.startsWith("/api/performance/summary?")) return Response.json({ code: 0, data: { rangeMs: 900000 } });
    assert.equal(path, "/api/performance/logs?limit=40");
    if (++logs > 1) return Response.json({ code: 0, data: [] });
    const signal = init!.signal!;
    return new Promise<Response>((_, reject) => {
      signal.addEventListener("abort", () => reject(signal.reason), { once: true });
    });
  });
  const summary = loadPerformanceSummary(900000, page.signal);
  const pending = loadPerformanceLogs(40, page.signal);
  const refresh = Promise.allSettled([summary, pending]);
  assert.equal((await summary).rangeMs, 900000);
  assert.equal(deadlines.length, 2);
  deadlines[1].abort(new DOMException("expired", "TimeoutError"));
  await assert.rejects(pending, { name: "TimeoutError" });
  assert.deepEqual((await refresh).map(r => r.status), ["fulfilled", "rejected"]);
  assert.equal(page.signal.aborted, false);
  assert.deepEqual(await loadPerformanceLogs(40, page.signal), []);
  assert.equal(logs, 2);
});

test("leaving cancels the config read and the read deadline never applies to a settings write", async t => {
  const page = new AbortController();
  const deadlines: AbortController[] = [];
  t.mock.method(AbortSignal, "timeout", () => {
    const deadline = new AbortController();
    deadlines.push(deadline);
    return deadline.signal;
  });
  let writes = 0;
  t.mock.method(globalThis, "fetch", async (path: string, init?: RequestInit) => {
    assert.equal(path, "/api/performance/config");
    if (init?.method === "PATCH") {
      writes++;
      assert.equal(init.signal, undefined);
      return Response.json({ code: 0, data: JSON.parse(String(init.body)) });
    }
    const signal = init!.signal!;
    return new Promise<Response>((_, reject) => {
      signal.addEventListener("abort", () => reject(signal.reason), { once: true });
    });
  });
  const pending = loadPerformanceConfig(page.signal);
  page.abort();
  await assert.rejects(pending, { name: "AbortError" });
  const config = { enabled: true, sampleIntervalMs: 3000, retentionHours: 1, maxDiskMb: 64, slowOperationMs: 200 };
  assert.deepEqual(await savePerformanceConfig(config), config);
  assert.equal(writes, 1);
  assert.equal(deadlines.length, 1);
  assert.equal(deadlines[0].signal.aborted, false);
});

test("a non-JSON access denial still carries the status used to discard a preview", async t => {
  t.mock.method(globalThis, "fetch", async () => new Response("Forbidden", { status: 403 }));
  for (const read of [() => loadPerformanceSummary(900000), () => loadPerformanceLogs(), () => loadPerformanceConfig()]) {
    await assert.rejects(read(), (e: unknown) => e instanceof PerformanceReadError && e.status === 403);
  }
});
