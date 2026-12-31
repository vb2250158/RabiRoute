import assert from "node:assert/strict";
import { test } from "node:test";
import { createModelUsageReader, toModelCallRow, uniqueModelCalls } from "./model-service-usage";
import { uncachedInput } from "./usage-client";

test("retains measured media and text tokens, separates cache-unknown input, and counts each model call once", () => {
  const base = { id: "request-1", startedAt: "2026-12-04T16:00:00.000Z", status: "succeeded" };
  const text = toModelCallRow({ ...base, model: "example-text", usage: { inputTokens: 850, cachedTokens: 600, outputTokens: 120 } }, "2026-12-05");
  const media = toModelCallRow({ ...base, id: "request-2", kind: "video", usage: { outputTokens: 550 } }, "2026-12-05");
  const unknownCache = toModelCallRow({ ...base, id: "request-3", usage: { inputTokens: 900, outputTokens: 230 } }, "2026-12-05");
  assert.ok(text && media && unknownCache);
  assert.equal(uniqueModelCalls([text, media, { ...text }, unknownCache]).length, 3);
  assert.equal(uncachedInput(text), 250);
  assert.equal(media.output, 550);
  assert.equal(unknownCache.unknownCacheInput, 900);
  assert.equal(uncachedInput(unknownCache), 0);
  assert.equal(toModelCallRow({ ...base, status: "running" }, "2026-12-05"), undefined);
});

test("paginates the original model-call cursor, uses the selected time zone, and reports missing measurements", async t => {
  const id = "counted-call";
  const samples = [
    { id, startedAt: "2026-12-04T16:03:00Z", status: "succeeded", kind: "llm", usage: { inputTokens: 10 } },
    { id: "unreported", startedAt: "2026-12-04T16:02:00Z", status: "succeeded", kind: "llm", usage: {} }
  ];
  const paths: string[] = [];
  t.mock.method(globalThis, "fetch", async (path: string) => {
    paths.push(path);
    if (!path.includes("cursor=")) return Response.json({ items: samples, nextCursor: "original cursor" });
    return Response.json({ items: [samples[0], { ...samples[0], id: "previous-day", startedAt: "2026-12-04T15:59:00Z" }], nextCursor: "unused" });
  });
  const snapshot = await createModelUsageReader()(
    { id: "here", instanceId: "here", kind: "host", local: true, status: "online" },
    { from: "2026-12-05", to: "2026-12-05" }, "Asia/Hong_Kong", new AbortController().signal
  );
  assert.equal(snapshot.state, "ready");
  assert.equal(snapshot.unreported, 1);
  assert.deepEqual(snapshot.rows.map(row => row.requestId), [id]);
  assert.equal(snapshot.rows[0].day, "2026-12-05");
  assert.equal(paths.length, 2);
  assert.ok(paths[1].endsWith("cursor=original+cursor"));
});

test("reuses completed days, refreshes recent receipts, and isolates a different computer", async t => {
  let clock = Date.parse("2026-12-10T12:00:00Z");
  const read = createModelUsageReader(() => clock);
  const signal = new AbortController().signal;
  const device = { id: "here", instanceId: "here", kind: "host", local: true, status: "online" } as const;
  const range = { from: "2026-12-04", to: "2026-12-10" };
  const historic = { from: "2026-12-04", to: "2026-12-06" };
  let requests = 0;
  let current = 5;
  let allow = true;
  t.mock.method(globalThis, "fetch", async () => {
    requests++;
    if (!allow) return new Response(null, { status: 403 });
    return Response.json({ items: [
      { id: "today", startedAt: "2026-12-10T10:00:00Z", status: "succeeded", usage: { outputTokens: current } },
      { id: "historic", startedAt: "2026-12-04T10:00:00Z", status: "succeeded", usage: { inputTokens: 10 } }
    ] });
  });
  assert.equal((await read(device, range, "UTC", signal)).rows.length, 2);
  clock += 61_000;
  assert.deepEqual((await read(device, historic, "UTC", signal)).rows.map(row => row.requestId), ["historic"]);
  assert.equal(requests, 1);
  current = 20;
  const combined = await read(device, range, "UTC", signal);
  assert.deepEqual(combined.rows.map(row => [row.requestId, row.input + row.output]), [["historic", 10], ["today", 20]]);
  assert.equal(requests, 2);
  await read({ ...device, id: "new-computer", ownerDeviceId: "peer" }, historic, "UTC", signal);
  assert.equal(requests, 3);
  allow = false;
  assert.deepEqual(await read(device, historic, "UTC", signal, true), { rows: [], unreported: 0, state: "unavailable", accessDenied: true });
  assert.equal((await read(device, historic, "UTC", signal)).rows.length, 0);
});

test("model history ignores a late body and drops cached days after removal", async t => {
  const deadline = new AbortController(), owner = new AbortController();
  let status = 200, hold = false, reads = 0;
  const read = createModelUsageReader(() => Date.parse("2026-12-08T12:00:00Z"));
  const device = { id: "local", instanceId: "local", kind: "host", local: true, status: "online" } as const;
  const range = { from: "2026-12-08", to: "2026-12-08" };
  t.mock.method(AbortSignal, "timeout", () => hold ? deadline.signal : new AbortController().signal);
  t.mock.method(globalThis, "fetch", async () => {
    reads++;
    if (hold) return { ok: true, status, json: () => new Promise(() => {}) };
    if (status === 404) return new Response(null, { status });
    return Response.json({ items: [{ id: "one", startedAt: "2026-12-08T10:00:00Z", status: "succeeded", usage: { inputTokens: 7 } }] });
  });
  const refresh = (force = false) => read(device, range, "UTC", owner.signal, force);
  assert.equal((await refresh()).rows.length, 1);
  hold = true;
  const delayed = refresh(true);
  await new Promise(resolve => setImmediate(resolve));
  deadline.abort();
  const lagged = await delayed;
  assert.equal(lagged.state, "unavailable");
  assert.equal(lagged.rows.length, 1);
  hold = false;
  status = 404;
  assert.deepEqual(await refresh(true), { rows: [], state: "uninstalled", unreported: 0 });
  assert.equal((await refresh()).rows.length, 0);
  assert.equal(reads, 4);
});
