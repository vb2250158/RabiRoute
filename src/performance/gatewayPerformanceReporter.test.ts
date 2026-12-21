import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { setImmediate as nextTurn } from "node:timers/promises";
import type { PerformanceSample } from "../shared/performanceContract.js";
import { startGatewayPerformanceReporter } from "./gatewayPerformanceReporter.js";

const managerUrl = "http://127.0.0.1:9908";
function setup(t: TestContext, send: (samples: PerformanceSample[], signal: AbortSignal) => Promise<Response>) {
  const status = { enabled: true, collecting: false, checks: 0, configReads: 0 };
  t.mock.timers.enable({ apis: ["setTimeout"] });
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    const config = { enabled: status.enabled, sampleIntervalMs: 5_000 };
    if (url === managerUrl + "/api/performance/status") {
      status.checks++;
      return Response.json({ code: 0, data: { collecting: status.collecting }, config });
    }
    if (url === managerUrl + "/api/performance/config") {
      status.configReads++;
      return Response.json({ code: 0, data: config });
    }
    assert.equal(url, managerUrl + "/api/performance/batches");
    return send(JSON.parse(String(init.body)).samples, init.signal as AbortSignal);
  });
  const stop = startGatewayPerformanceReporter({ managerUrl, gatewayId: "test-gateway" });
  t.after(stop);
  async function advance(seconds: number) {
    await nextTurn();
    for (let i = 0; i < seconds; i++) {
      t.mock.timers.tick(1_000);
      await nextTurn();
    }
  }
  return { status, stop, advance };
}

test("gateway keeps the latest samples during history loading without posting rejected batches", async t => {
  const batches: PerformanceSample[][] = [];
  const { status, advance } = setup(t, async samples => {
    batches.push(samples);
    return new Response(null, { status: 202 });
  });
  await advance(115);
  assert.equal(batches.length, 0);
  assert.equal(status.configReads, 0);
  assert.ok(status.checks > 1 && status.checks <= 13);
  status.collecting = true;
  await advance(6);
  assert.equal(batches.length, 1);
  assert.equal(batches[0].length, 20);
  assert.equal(new Set(batches[0].map(x => x.sampleId)).size, 20);
  assert.ok(batches[0].every(x => x.source.kind === "gateway" && x.source.id === "test-gateway"));
  await advance(4);
  assert.equal(batches[1].length, 1);
});

test("a busy or restarting Manager gets one bounded retry sequence and stable sample identities", async t => {
  const posts: string[][] = [];
  let failing = true;
  const { status, advance } = setup(t, async samples => {
    posts.push(samples.map(x => x.sampleId));
    if (failing && posts.length % 2 === 0) throw new Error("offline");
    return new Response(null, { status: failing ? 400 : 202 });
  });
  status.collecting = true;
  await advance(90);
  assert.ok(posts.length > 1 && posts.length <= 12, String(posts.length));
  assert.equal(posts[0][0], posts[1][0]);
  const previous = posts.at(-1)!.at(-1);
  failing = false;
  const before = posts.length;
  await advance(20);
  assert.ok(posts.length > before);
  assert.ok(posts[before].includes(previous!));
  assert.equal(posts.at(-1)!.length, 1);
});

test("disabling collection invalidates in-flight uploads and drops the disabled interval", async t => {
  const sent: PerformanceSample[][] = [];
  let pending: AbortSignal | undefined;
  let finish!: (value: Response) => void;
  const { status, stop, advance } = setup(t, (samples, signal) => {
    sent.push(samples);
    if (sent.length > 1) return Promise.resolve(new Response(null, { status: 202 }));
    pending = signal;
    return new Promise(resolve => { finish = resolve; });
  });
  status.collecting = true;
  await advance(6);
  assert.equal(sent.length, 1);
  status.enabled = status.collecting = false;
  await advance(25);
  assert.equal(pending?.aborted, true);
  status.enabled = status.collecting = true;
  await advance(30);
  finish(new Response(null, { status: 400 }));
  await advance(5);
  assert.equal(sent.length, 2);
  assert.equal(sent[1].length, 1);
  assert.notEqual(sent[0][0].sampleId, sent[1][0].sampleId);
  stop();
  stop();
  const checks = status.checks;
  await advance(100);
  assert.equal(status.checks, checks);
  assert.equal(sent.length, 2);
});

test("a stopped gateway aborts a delayed status read and never starts a late collector", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let signal: AbortSignal | undefined;
  let finish!: (value: Response) => void;
  const fetch = t.mock.method(globalThis, "fetch", (_url: string, init: RequestInit) => {
    signal = init.signal as AbortSignal;
    return new Promise<Response>(resolve => { finish = resolve; });
  });
  const stop = startGatewayPerformanceReporter({ managerUrl, gatewayId: "test-late" });
  t.after(stop);
  stop();
  assert.equal(signal?.aborted, true);
  const config = { enabled: true, sampleIntervalMs: 1_000 };
  finish(Response.json({ data: { ...config, collecting: true }, config }));
  await nextTurn();
  t.mock.timers.tick(90_000);
  await nextTurn();
  assert.equal(fetch.mock.callCount(), 1);
});

test("a rejected recovery batch keeps its recent samples until accepted", async t => {
  const sends: string[][] = [];
  const { status, advance } = setup(t, async samples => {
    sends.push(samples.map(sample => sample.sampleId));
    return new Response(null, { status: sends.length === 1 ? 503 : 202 });
  });
  await advance(41);
  status.collecting = true;
  await advance(21);
  assert.equal(sends.length, 2);
  assert.ok(sends[0].length > 5);
  assert.deepEqual(sends[1].slice(0, sends[0].length), sends[0]);
  assert.equal(new Set(sends[1]).size, sends[1].length);
});

test("stopping a gateway aborts a stalled upload and ignores the late response", async t => {
  const requests: AbortSignal[] = [];
  let finish!: (value: Response) => void;
  const { status, stop, advance } = setup(t, (_samples, signal) => {
    requests.push(signal);
    return new Promise(resolve => { finish = resolve; });
  });
  status.collecting = true;
  await advance(15);
  assert.equal(requests.length, 1);
  stop();
  assert.equal(requests[0].aborted, true);
  const checks = status.checks;
  finish(new Response(null, { status: 503 }));
  await advance(100);
  assert.equal(requests.length, 1);
  assert.equal(status.checks, checks);
});
