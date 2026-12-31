import assert from "node:assert/strict";
import { test } from "node:test";
import { readDevices, readSnapshot, type UsageDevice } from "./usage-client";

const device: UsageDevice = { id: "local", instanceId: "local", local: true, kind: "host", status: "online" };
const range = { from: "2026-12-01", to: "2026-12-07" };

test("publishes indexed totals during a refresh and only forces the initial request", async t => {
  const paths: string[] = [];
  const received: number[] = [];
  t.mock.method(globalThis, "fetch", async (path: string) => {
    paths.push(path);
    return Response.json({ code: 0, data: {
      state: "ready", refreshing: paths.length === 1, indexedAt: "2026-12-07T12:00:00Z",
      sources: [], rows: [{ input: paths.length }]
    } });
  });
  const result = await readSnapshot(device, range, "UTC", new AbortController().signal, true,
    snapshot => received.push(snapshot.rows[0].input));
  assert.deepEqual(received, [1]);
  assert.equal(result.snapshot?.rows[0].input, 2);
  assert.match(paths[0], /refresh=1/);
  assert.doesNotMatch(paths[1], /refresh=|wait=/);
});

test("leaving the page stops pending preview checks", async t => {
  const request = new AbortController();
  const fetch = t.mock.method(globalThis, "fetch", async () => Response.json({ code: 0, data: {
    state: "collecting", refreshing: true, indexedAt: "2026-12-07T12:00:00Z", sources: [], rows: []
  } }));
  await readSnapshot(device, range, "UTC", request.signal, false, () => request.abort());
  assert.equal(fetch.mock.callCount(), 1);
});

test("a collecting worker releases its slot without dropping the indexed preview or cancelling other devices", async t => {
  const page = new AbortController();
  const budget = new AbortController();
  const preview: number[] = [];
  t.mock.method(AbortSignal, "timeout", (ms: number) => ms === 45000 ? budget.signal : new AbortController().signal);
  let calls = 0;
  t.mock.method(globalThis, "fetch", async () => Response.json({ code: 0, data: {
    state: ++calls === 1 ? "collecting" : "ready", refreshing: false,
    indexedAt: "2026-12-07T12:00:00Z", sources: [], rows: [{ input: 7 }]
  } }));
  const result = await readSnapshot(device, range, "UTC", page.signal, false, snapshot => {
    preview.push(snapshot.rows[0].input);
    queueMicrotask(() => budget.abort());
  });
  assert.equal(calls, 1);
  assert.deepEqual(preview, [7]);
  assert.equal(result.state, "unavailable");
  assert.equal(result.discardPreview, false);
  assert.equal(page.signal.aborted, false);
});

test("the same snapshot deadline interrupts an in-flight legacy fallback", async t => {
  const budget = new AbortController();
  const page = new AbortController();
  t.mock.method(AbortSignal, "timeout", (ms: number) => ms === 45000 ? budget.signal : new AbortController().signal);
  let interrupted = false;
  t.mock.method(globalThis, "fetch", async (path: string, init: RequestInit) => {
    if (path.includes("refresh=1")) return new Response(null, { status: 400 });
    budget.abort();
    interrupted = Boolean(init.signal?.aborted);
    init.signal?.throwIfAborted();
    return Response.json({ code: 0, data: { state: "ready", refreshing: false, sources: [], rows: [] } });
  });
  const result = await readSnapshot(device, range, "UTC", page.signal, true);
  assert.equal(interrupted, true);
  assert.equal(result.state, "unavailable");
  assert.equal(page.signal.aborted, false);
});

test("a directory body or snapshot transport ignoring abort cannot pin the current page", async t => {
  const active = new AbortController();
  const deadline = new AbortController();
  t.mock.method(AbortSignal, "timeout", () => deadline.signal);
  let stalled = false;
  t.mock.method(globalThis, "fetch", (url: string) => {
    if (!url.endsWith("/computers")) return new Promise(() => {});
    return Promise.resolve({ ok: true, json: () => {
      stalled = true;
      return new Promise(() => {});
    } });
  });
  const roster = readDevices(active.signal);
  const entry = readSnapshot(device, range, "UTC", active.signal);
  await new Promise(resolve => setImmediate(resolve));
  assert.ok(stalled);
  deadline.abort();
  await assert.rejects(roster, { name: "AbortError" });
  assert.equal((await entry).state, "unavailable");
  assert.equal(active.signal.aborted, false);
});
