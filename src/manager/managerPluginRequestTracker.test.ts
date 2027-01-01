import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import test from "node:test";
import type http from "node:http";
import { ManagerPluginRequestTracker } from "./managerPluginRequestTracker.js";

function response(): http.ServerResponse {
  const emitter = new EventEmitter() as http.ServerResponse;
  return emitter;
}

const request = {} as http.IncomingMessage;
const url = new URL("http://localhost/test");

test("request tracker drains handled responses and rejects work after stop", async () => {
  const tracker = new ManagerPluginRequestTracker();
  const res = response();
  const wrapped = tracker.wrap(() => true);
  assert.equal(wrapped(request, url, res), true);
  assert.equal(tracker.activeCount(), 1);
  let stopped = false;
  const stopping = tracker.stop().then(() => { stopped = true; });
  await Promise.resolve();
  assert.equal(stopped, false);
  res.emit("finish");
  await stopping;
  assert.equal(tracker.activeCount(), 0);
  assert.equal(wrapped(request, url, response()), false);
});

test("request tracker does not retain unrelated or throwing handlers", () => {
  const tracker = new ManagerPluginRequestTracker();
  assert.equal(tracker.wrap(() => false)(request, url, response()), false);
  assert.equal(tracker.activeCount(), 0);
  assert.throws(() => tracker.wrap(() => { throw new Error("failed"); })(request, url, response()), /failed/);
  assert.equal(tracker.activeCount(), 0);
});

test("request tracker settles once when close and finish both fire", async () => {
  const tracker = new ManagerPluginRequestTracker();
  const res = response();
  assert.equal(tracker.wrap(() => true)(request, url, res), true);
  res.emit("close");
  res.emit("finish");
  await tracker.stop();
  assert.equal(tracker.activeCount(), 0);
});

test("request tracker waits for actual operations after the HTTP response closes", async () => {
  const tracker = new ManagerPluginRequestTracker();
  let release!: () => void;
  const operation = new Promise<void>(resolve => { release = resolve; });
  tracker.observeOperation(operation);
  const res = response();
  assert.equal(tracker.wrap(() => true)(request, url, res), true);
  res.emit("close");

  let stopped = false;
  const stopping = tracker.stop().then(() => { stopped = true; });
  await Promise.resolve();
  assert.equal(stopped, false);
  assert.equal(tracker.activeOperationCount(), 1);
  release();
  await stopping;
  assert.equal(tracker.activeOperationCount(), 0);
});


test("request tracker drains operations registered by an in-flight operation", async () => {
  const tracker = new ManagerPluginRequestTracker();
  let releaseChild!: () => void;
  const child = new Promise<void>(resolve => { releaseChild = resolve; });
  tracker.observeOperation(Promise.resolve().then(() => {
    tracker.observeOperation(child);
  }));

  let stopped = false;
  const stopping = tracker.stop().then(() => { stopped = true; });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(stopped, false);
  assert.equal(tracker.activeOperationCount(), 1);
  releaseChild();
  await stopping;
  assert.equal(tracker.activeOperationCount(), 0);
});

test("an uncooperative operation bounds retirement without erasing its outstanding lease", { timeout: 3000 }, async () => {
  const tracker = new ManagerPluginRequestTracker(20);
  let release!: () => void;
  tracker.observeOperation(new Promise<void>(resolve => { release = resolve; }));
  try {
    await assert.rejects(tracker.stop(), /drain timed out.*operations=1/);
    assert.equal(tracker.activeOperationCount(), 1);
    assert.equal(tracker.wrap(() => true)(request, url, response()), false);
  } finally { release(); }
  await tracker.stop();
  assert.equal(tracker.activeOperationCount(), 0);
});

test("a chain of completing children cannot reset or starve the total drain budget", { timeout: 3000 }, async () => {
  const tracker = new ManagerPluginRequestTracker(20);
  let continuing = true;
  const stopChainingAt = performance.now() + 500;
  const next = () => {
    if (continuing && performance.now() < stopChainingAt) tracker.observeOperation(Promise.resolve().then(next));
  };
  tracker.observeOperation(Promise.resolve().then(next));
  try {
    await assert.rejects(tracker.stop(), /drain timed out/);
    assert.ok(tracker.activeOperationCount() > 0);
  } finally { continuing = false; }
  await tracker.stop();
  assert.equal(tracker.activeOperationCount(), 0);
});

test("a response closed before dispatch cannot leak a response lease or enter the retired handler", async () => {
  const tracker = new ManagerPluginRequestTracker(20);
  for (const terminal of [{ closed: true }, { writableFinished: true }]) {
    const res = response();
    Object.assign(res, terminal);
    let called = false;
    tracker.wrap(() => { called = true; return true; })(request, url, res);
    assert.equal(tracker.activeCount(), 0);
    assert.equal(called, false);
    assert.equal(res.listenerCount("close"), 0);
    assert.equal(res.listenerCount("finish"), 0);
  }
  await tracker.stop();
});

test("operation callers keep the original result and rejection", async () => {
  const tracker = new ManagerPluginRequestTracker();
  const problem = new Error("caller receives this failure");
  assert.equal(await tracker.trackOperation(Promise.resolve(42)), 42);
  await assert.rejects(tracker.trackOperation(Promise.reject(problem)), error => error === problem);
  await tracker.stop();
  assert.equal(tracker.activeOperationCount(), 0);
});

test("retirement joins late failed work and its children after transport cancellation", async t => {
  const tracker = new ManagerPluginRequestTracker(20);
  const res = response();
  let release!: () => void;
  let releaseChild!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const child = new Promise<void>(resolve => { releaseChild = resolve; });
  const destroy = t.mock.fn(() => { res.emit("close"); return res; });
  res.destroy = destroy;
  tracker.wrap(() => true)(request, url, res);
  const observed = tracker.observeOperation(gate.then(() => {
    tracker.observeOperation(child);
    throw new Error("request failed after caller left");
  }));
  assert.equal(observed, undefined);
  let joined = false;
  const retirement = tracker.stop({ joinAfterTimeout: true }).then(() => { joined = true; });
  void retirement.catch(() => {});
  try {
    await new Promise<void>(resolve => setTimeout(resolve, 50));
    assert.equal(joined, false);
    assert.equal(destroy.mock.callCount(), 1);
    assert.equal(tracker.activeCount(), 0);
    assert.equal(tracker.activeOperationCount(), 1);
    assert.equal(tracker.wrap(() => true)(request, url, response()), false);
    release();
    await new Promise<void>(resolve => setImmediate(resolve));
    assert.equal(joined, false);
    assert.equal(tracker.activeOperationCount(), 1);
  } finally {
    release();
    releaseChild();
  }
  await retirement;
  assert.equal(tracker.activeOperationCount(), 0);
  assert.equal(joined, true);
});

test("retirement preserves an actual transport cancellation failure", async () => {
  const tracker = new ManagerPluginRequestTracker(10);
  const res = response();
  res.destroy = () => { throw new Error("controlled transport cleanup failure"); };
  tracker.wrap(() => true)(request, url, res);
  try { await assert.rejects(tracker.stop({ joinAfterTimeout: true }), /controlled transport cleanup failure/); }
  finally { res.emit("close"); }
});

test("retirement closes a stalled response after end but joins its real close and pending work", async t => {
  const tracker = new ManagerPluginRequestTracker(20);
  const res = response();
  const destroy = t.mock.fn(() => res);
  res.destroy = destroy;
  let release!: () => void;
  tracker.observeOperation(new Promise<void>(resolve => { release = resolve; }));
  tracker.wrap(() => true)(request, url, res);
  Object.assign(res, { writableEnded: true, writableFinished: false });
  let retired = false;
  const stopping = tracker.stop({ joinAfterTimeout: true }).then(() => { retired = true; });
  try {
    await new Promise(resolve => setTimeout(resolve, 50));
    assert.equal(destroy.mock.callCount(), 1);
    assert.equal(retired, false);
    assert.equal(tracker.activeCount(), 1);
    res.emit("close");
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(tracker.activeCount(), 0);
    assert.equal(tracker.activeOperationCount(), 1);
    assert.equal(retired, false);
  } finally {
    res.emit("close");
    release();
    await stopping;
  }
  assert.equal(retired, true);
  assert.equal(res.listenerCount("finish"), 0);
});

test("drain timeout leaves finished, closed and already destroyed transports alone", async t => {
  for (const state of [{ writableFinished: true }, { closed: true }, { destroyed: true }]) {
    const tracker = new ManagerPluginRequestTracker(10);
    const res = response();
    const destroy = t.mock.fn(() => res);
    res.destroy = destroy;
    tracker.wrap(() => true)(request, url, res);
    Object.assign(res, state);
    try {
      await assert.rejects(tracker.stop(), /drain timed out/);
      assert.equal(destroy.mock.callCount(), 0);
    } finally {
      res.emit("finish");
      res.emit("close");
      await tracker.stop();
    }
  }
});
