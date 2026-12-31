import assert from "node:assert/strict";
import test from "node:test";
import { createRabiLinkHomeLoader, rabiLinkPreviewScope, type RabiLinkHomeState } from "../src/rabiLinkHomeState";

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

test("thumbnail scope is opaque, stable for one owner and discarded on identity or account events", () => {
  const owner = {};
  const identity = ["user-a", "host", "relay", "device", "generation", "manager"];
  const id = rabiLinkPreviewScope(owner, identity);
  assert.equal(rabiLinkPreviewScope(owner, [...identity]), id);
  assert.doesNotMatch(id, /user-a|host|relay|device|generation|manager/);
  assert.notEqual(rabiLinkPreviewScope({}, identity), id);
  let previous = id;
  for (let i = 0; i < identity.length; i++) {
    identity[i] += "-changed";
    const current = rabiLinkPreviewScope(owner, identity);
    assert.notEqual(current, previous);
    previous = current;
  }
  const rotated = rabiLinkPreviewScope(owner, identity, true);
  assert.notEqual(rotated, previous);
  assert.equal(rabiLinkPreviewScope(owner, identity), rotated);
  assert.notEqual(rabiLinkPreviewScope(owner, [null]), rabiLinkPreviewScope(owner, [undefined]));
});

test("an old account cannot update the current preview or remove it with a late access error", async () => {
  for (const denied of [false, true]) {
    const old = deferred<string[]>();
    let count = 0;
    let visible: string[] = [];
    const preview = createRabiLinkHomeLoader(() => ++count === 1 ? old.promise : Promise.resolve(["current"]),
      state => { if (state.phase === "ready") visible = state.data; }, () => { visible = []; return ""; });
    const stale = preview.refresh("ensure");
    preview.invalidate();
    await preview.refresh("ensure");
    if (denied) old.reject(new Error("forbidden")); else old.resolve(["old"]);
    await stale;
    assert.deepEqual(visible, ["current"]);
    preview.pause();
    assert.deepEqual(visible, ["current"]);
  }
});

test("new refresh replaces old response even when transport ignores abort", async () => {
  const first = deferred<string>();
  const second = deferred<string>();
  const queue = [first, second];
  let state: RabiLinkHomeState<string> = { phase: "idle" };
  const loader = createRabiLinkHomeLoader(() => queue.shift()!.promise, value => { state = value; }, String);
  const old = loader.refresh();
  const current = loader.refresh();
  second.resolve("current");
  await current;
  first.resolve("stale");
  await old;
  assert.deepEqual(state, { phase: "ready", data: "current" });
});

test("same-scope refresh keeps the rendered snapshot until the replacement arrives", async () => {
  const replacement = deferred<string>();
  const reads = [Promise.resolve("visible devices"), replacement.promise];
  const updates: RabiLinkHomeState<string>[] = [];
  const loader = createRabiLinkHomeLoader(() => reads.shift()!, value => updates.push(value), String);
  await loader.refresh();
  const pending = loader.refresh();
  assert.deepEqual(updates, [
    { phase: "loading" },
    { phase: "ready", data: "visible devices" }
  ]);
  replacement.resolve("updated devices");
  await pending;
  assert.deepEqual(updates.at(-1), { phase: "ready", data: "updated devices" });
});

test("leaving the directory tab cancels the refresh and returning can reuse the last result", async () => {
  const delayed = deferred<string>();
  const reads = [Promise.resolve("previous"), delayed.promise, Promise.resolve("latest")];
  const updates: RabiLinkHomeState<string>[] = [];
  const loader = createRabiLinkHomeLoader(() => reads.shift()!, value => updates.push(value), String);
  await loader.refresh();
  const abandoned = loader.refresh();
  loader.pause();
  delayed.resolve("changed while away");
  await abandoned;
  const returning = loader.refresh();
  assert.deepEqual(updates.at(-1), { phase: "ready", data: "previous" });
  await returning;
  assert.deepEqual(updates.at(-1), { phase: "ready", data: "latest" });
});

for (const cause of ["save", "disconnect", "configuration change"]) {
  test(`${cause} invalidates authorized data and rejects delayed responses`, async () => {
    const result = deferred<string>();
    const reads = [Promise.resolve("old-authorized-data"), result.promise];
    let state: RabiLinkHomeState<string> = { phase: "idle" };
    let signal!: AbortSignal;
    const loader = createRabiLinkHomeLoader(value => { signal = value; return reads.shift()!; }, value => { state = value; }, String);
    await loader.refresh();
    const request = loader.refresh();
    assert.deepEqual(state, { phase: "ready", data: "old-authorized-data" });
    loader.invalidate();
    assert.equal(signal.aborted, true);
    result.resolve("old-authorized-data");
    await request;
    assert.deepEqual(state, { phase: "idle" });
  });
}

test("tab activation and mount share one read, and device events do not starve its first paint", async () => {
  const first = deferred<string>();
  const next = deferred<string>();
  const updates: RabiLinkHomeState<string>[] = [];
  const signals: AbortSignal[] = [];
  const loader = createRabiLinkHomeLoader(signal => {
    signals.push(signal);
    return signals.length === 1 ? first.promise : next.promise;
  }, value => updates.push(value), String);
  const initial = loader.refresh("ensure");
  void loader.refresh("ensure");
  for (let i = 0; i < 20; i++) void loader.refresh("changed");
  assert.equal(signals.length, 1);
  assert.equal(signals[0].aborted, false);
  first.resolve("first");
  await initial;
  assert.deepEqual(updates, [{ phase: "loading" }, { phase: "ready", data: "first" }]);
  assert.equal(signals.length, 2);
  next.resolve("latest");
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.deepEqual(updates.at(-1), { phase: "ready", data: "latest" });
  assert.equal(signals.length, 2);
});

test("mount alone schedules no extra read and invalidation drops queued work from the previous scope", async () => {
  const old = deferred<string>();
  let count = 0;
  const updates: RabiLinkHomeState<string>[] = [];
  const loader = createRabiLinkHomeLoader(() => ++count === 1 ? Promise.resolve("visible") : old.promise,
    value => updates.push(value), String);
  const initial = loader.refresh("ensure");
  void loader.refresh("ensure");
  await initial;
  assert.equal(count, 1);
  const changed = loader.refresh("changed");
  void loader.refresh("changed");
  loader.invalidate();
  old.resolve("previous account");
  await changed;
  assert.equal(count, 2);
  assert.deepEqual(updates.at(-1), { phase: "idle" });
});

test("a stalled directory read settles, releases its slot and cannot replace the retry", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const stalled = deferred<string>();
  let firstSignal: AbortSignal | undefined;
  const updates: RabiLinkHomeState<string>[] = [];
  const loader = createRabiLinkHomeLoader(signal => {
    if (firstSignal) return Promise.resolve("retried");
    firstSignal = signal;
    return stalled.promise;
  }, value => updates.push(value), () => "unavailable");
  const reading = loader.refresh("ensure");
  t.mock.timers.tick(35_000);
  await reading;
  assert.equal(firstSignal?.aborted, true);
  assert.deepEqual(updates.at(-1), { phase: "error", error: "unavailable" });
  await loader.refresh("ensure");
  stalled.resolve("late");
  await Promise.resolve();
  assert.deepEqual(updates.at(-1), { phase: "ready", data: "retried" });
});

test("failed read is an error, never an empty successful list", async () => {
  let state: RabiLinkHomeState<string[]> = { phase: "idle" };
  let fail = false;
  const loader = createRabiLinkHomeLoader<string[]>(async () => {
    if (fail) throw new Error("unavailable");
    return ["old"];
  }, value => { state = value; }, () => "读取失败");
  await loader.refresh();
  fail = true;
  await loader.refresh();
  assert.deepEqual(state, { phase: "error", error: "读取失败" });
});

test("only temporary read failures keep a non-interactive value, never after denial or invalidation", async () => {
  const values: RabiLinkHomeState<string[]>[] = [];
  const rows = ["known"];
  const errors = [Object.assign(new Error(), { status: 503 }), new TypeError("offline"),
    Object.assign(new Error(), { status: 403 }), new TypeError("offline")];
  let count = 0;
  const loader = createRabiLinkHomeLoader(async () => {
    if (!count++) return rows;
    throw errors.shift();
  }, value => values.push(value), () => "failed");
  await loader.refresh();
  for (let n = 0; n < 2; n++) {
    await loader.refresh();
    assert.deepEqual(values.at(-1), { phase: "error", previous: rows, error: "failed" });
  }
  for (let n = 0; n < 2; n++) {
    await loader.refresh();
    assert.deepEqual(values.at(-1), { phase: "error", error: "failed" });
  }
  loader.invalidate();
  assert.deepEqual(values.at(-1), { phase: "idle" });
});

test("one signal during a failed first load may trigger a single follow-up, never after denial", async () => {
  for (const status of [401, 403, 503]) {
    const first = deferred<string>();
    const next = deferred<string>();
    let count = 0;
    const loader = createRabiLinkHomeLoader(() => ++count === 1 ? first.promise : next.promise, () => {}, String);
    const reading = loader.refresh();
    await loader.refresh("changed");
    first.reject(Object.assign(new Error("unavailable"), { status }));
    await reading;
    assert.equal(count, status === 503 ? 2 : 1);
    if (status === 503) {
      await loader.refresh("changed");
      next.reject(Object.assign(new Error("unavailable"), { status }));
      await new Promise<void>(resolve => setImmediate(resolve));
      assert.equal(count, 2);
    }
    loader.dispose();
  }
});

test("dispose aborts transport and suppresses success, error and future loads", async () => {
  for (const fail of [false, true]) {
    const result = deferred<string>();
    const updates: RabiLinkHomeState<string>[] = [];
    const loader = createRabiLinkHomeLoader(() => result.promise, value => updates.push(value), String);
    const request = loader.refresh();
    loader.dispose();
    const length = updates.length;
    if (fail) result.reject(new Error("late")); else result.resolve("late");
    await request;
    await loader.refresh();
    assert.equal(updates.length, length);
  }
});
