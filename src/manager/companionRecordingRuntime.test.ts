import assert from "node:assert/strict";
import test from "node:test";
import type { CompanionSession } from "../shared/companionActivity.js";
import { CompanionRecordingRuntime, type CompanionCapture } from "./companionRecordingRuntime.js";

function session(id: string): CompanionSession {
  return {
    id, roleId: "Fixture", gatewayId: "route", presetId: "adaptive", title: "",
    status: "active", version: 1, revision: 1, startedAt: 1000, lastObservationAt: null,
    positionSeconds: null, subtitle: "", autoReview: true, voice: false, saveSummary: false,
    notes: [], review: null, error: "", observationOwner: "desktop", window: null, activityKind: "uncertain",
  };
}
const withWindow = (activity: CompanionSession, id: string): CompanionSession => ({
  ...activity, window: { id, title: "Fixture", processName: "fixture.exe" },
});
function capture(stop: () => Promise<void>): CompanionCapture {
  return {
    startedAt: 1000,
    read: async () => ({ cursor: { through: 0, at_s: 0 }, items: [] }),
    acknowledge: async through => ({through}),
    review: async () => ({}),
    watch: () => () => {},
    stop,
  };
}
const turn = () => new Promise<void>(resolve => setImmediate(resolve));
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return {promise,resolve};
}

test("one activity waits for an authorized window, does not duplicate starts, and retires the previous target before the next", async () => {
  const events: string[] = [];
  const runtime = new CompanionRecordingRuntime({
    start: async source => {
      events.push("start:" + source.activityId + ":" + source.target.windowId);
      return capture(async () => { events.push("stop:" + source.target.windowId); });
    },
    consume: async () => {},
    gap: async () => {},
  });
  const base = session("scope");
  runtime.reconcile(base);
  assert.equal(runtime.status("Fixture", "scope")?.state, "awaiting-window");
  runtime.reconcile(withWindow(base, "non-local-window"));
  runtime.reconcile(withWindow(base, "10:100"));
  runtime.reconcile(withWindow({ ...base, revision: 2, voiceLinked: true }, "10:100"));
  await turn();
  assert.deepEqual(events, ["start:scope:10"]);
  runtime.reconcile(withWindow(base, "20:200"));
  await turn();
  assert.deepEqual(events, ["start:scope:10", "stop:10", "start:scope:20"]);
  runtime.reconcile({ ...base, status: "ended" });
  await turn();
  assert.equal(runtime.status("Fixture", "scope")?.state, "stopped");
  assert.equal(runtime.status("Another", "scope"), undefined);
  assert.deepEqual(events, ["start:scope:10", "stop:10", "start:scope:20", "stop:20"]);
  await runtime.close();
});

test("ending during native startup cancels the original owner and reaps a late startup", async () => {
  const entered = deferred<AbortSignal>();
  const startResult = deferred<CompanionCapture>();
  let stops = 0;
  const runtime = new CompanionRecordingRuntime({
    start: async (_source, signal) => { entered.resolve(signal); return startResult.promise; },
    consume: async () => {},
    gap: async () => {},
  });
  const base = withWindow(session("startup"), "10:100");
  runtime.reconcile(base);
  const signal = await entered.promise;
  runtime.reconcile({ ...base, status: "ended" });
  assert.equal(signal.aborted, true);
  startResult.resolve(capture(async () => { stops++; }));
  await runtime.close();
  assert.equal(stops, 1);
  assert.equal(runtime.status("Fixture", "startup")?.state, "stopped");
});
