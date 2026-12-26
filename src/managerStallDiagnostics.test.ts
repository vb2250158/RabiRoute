import assert from "node:assert/strict";
import { Session } from "node:inspector";
import { performance } from "node:perf_hooks";
import test from "node:test";
import { startManagerStallDiagnostics, summarizeCpuProfile } from "./managerStallDiagnostics.js";

function startupClock(t: test.TestContext) {
  let now = 0, starts = 0, stops = 0, disconnects = 0;
  const events: Array<{ elapsedMs: number; delayedMs: number; error?: string }> = [];
  t.mock.timers.enable({ apis: ["setTimeout"] });
  t.mock.method(performance, "now", () => now);
  t.mock.method(Session.prototype, "connect", () => {});
  t.mock.method(Session.prototype, "disconnect", () => { disconnects++; });
  t.mock.method(Session.prototype, "post", (method: string, callback: unknown) => {
    if (method === "Profiler.start") starts++;
    if (method === "Profiler.stop") stops++;
    if (typeof callback === "function") callback(null, { profile: { nodes: [], samples: [] } });
  });
  function tick(ms = 1000) {
    now += ms;
    t.mock.timers.tick(ms);
  }
  function seconds(count: number) {
    for (let index = 0; index < count; index++) tick();
  }
  return { tick, seconds, events, counts: () => ({ starts, stops, disconnects }) };
}

test("a healthy ten-minute startup keeps one CPU profile and publishes one final summary", t => {
  const clock = startupClock(t);
  const stop = startManagerStallDiagnostics(event => clock.events.push(event));
  clock.seconds(599);
  assert.deepEqual(clock.counts(), { starts: 1, stops: 0, disconnects: 0 });
  assert.equal(clock.events.length, 0);
  clock.seconds(2);
  stop();
  assert.deepEqual(clock.counts(), { starts: 1, stops: 1, disconnects: 1 });
  assert.deepEqual(clock.events.map(e => [e.elapsedMs, e.delayedMs]), [[600000, 0]]);
});

test("a blocked loop publishes evidence early, then rearms only until cancellation", t => {
  const clock = startupClock(t);
  const stop = startManagerStallDiagnostics(event => clock.events.push(event));
  clock.seconds(21);
  clock.tick(6000);
  clock.seconds(2);
  assert.deepEqual(clock.events.map(e => [e.elapsedMs, e.delayedMs]), [[27000, 5000]]);
  assert.deepEqual(clock.counts(), { starts: 2, stops: 1, disconnects: 0 });
  stop();
  clock.seconds(600);
  assert.deepEqual(clock.counts(), { starts: 2, stops: 1, disconnects: 1 });
  assert.equal(clock.events.length, 1);
});

test("a late stall remains visible instead of being ranked behind old work", () => {
  const frame = (id: number) => ({ id, callFrame: { functionName: "fn" + id, scriptId: "1", url: "node:fs", lineNumber: 0, columnNumber: 0 } });
  const profile = { startTime: 0, endTime: 36_000_000, nodes: [frame(1), frame(2), frame(3)],
    samples: [1, 2, 3], timeDeltas: [20_000_000, 10_000_000, 6_000_000] };
  assert.equal(summarizeCpuProfile(profile)[0].function, "fn1");
  assert.deepEqual(summarizeCpuProfile(profile, 16_000).map(f => f.function), ["fn2", "fn3"]);
  assert.deepEqual(summarizeCpuProfile(profile, 7_000).map(f => f.selfMs), [6000, 1000]);
});

test("startup CPU summaries count samples without exposing absolute paths or values", () => {
  const result = summarizeCpuProfile({ startTime: 0, endTime: 30_000,
    nodes: [{ id: 1, children: [2], callFrame: { functionName: "load", scriptId: "1", url: "file:///private/install/dist/worker.js", lineNumber: 4, columnNumber: 0 } },
      { id: 2, callFrame: { functionName: "external", scriptId: "2", url: "file:///private/secret.js", lineNumber: 1, columnNumber: 0 } }],
    samples: [1, 2, 1], timeDeltas: [10_000, 5000, 15_000] });
  assert.equal(result[0].selfMs, 25);
  assert.equal(result[0].file, "dist/worker.js");
  assert.equal(result[0].line, 5);
  assert.equal(result[1].file, "<external>");
  assert.equal(result[1].callers[0].file, "dist/worker.js");
  assert.equal(JSON.stringify(result).includes("private"), false);
});

test("bounded startup sampling emits a CPU summary without a debug listener", async () => {
  await new Promise<void>((resolve, reject) => {
    const deadline = setTimeout(() => { stop(); reject(new Error("CPU sample did not arrive")); }, 30_000);
    const stop = startManagerStallDiagnostics(sample => {
      clearTimeout(deadline);
      try {
        assert.equal(sample.error, undefined);
        assert.ok(sample.frames?.length);
        assert.ok(sample.elapsedMs >= 10_000);
        stop();
        resolve();
      } catch (error) { stop(); reject(error); }
    }, 1);
  });
});
