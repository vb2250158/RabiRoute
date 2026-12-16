import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { bindDesktopInputChannel } from "../lib/desktop-input-channel.mjs";

function event() {
  let subscriber;
  return {
    subscribe(next) { subscriber = next; },
    emit(value) { return subscriber?.(value); }
  };
}

function fixture(properties = {}) {
  const received = [], stateChange = event(), onMessage = event();
  const channel = { label: "rabi.desktop.input.v1", ordered: true, readyState: "connecting", stateChange, onMessage,
    close() { this.readyState = "closed"; }, send(value) { received.push(JSON.parse(value)); }, ...properties };
  return { channel, received, open() { channel.readyState = "open"; stateChange.emit("open"); },
    receive(value) { return onMessage.emit(JSON.stringify(value)); } };
}

test("the peer validates input and binds it to the original desktop control session", async () => {
  const f = fixture();
  const owner = randomUUID(), requestId = randomUUID(), abort = new AbortController(), executed = [];
  assert.equal(bindDesktopInputChannel(f.channel, owner, abort.signal, async input => {
    executed.push(input);
    return { state: "injected" };
  }), true);
  f.open();
  await f.receive({ type: "probe" });
  await f.receive({ requestId, controlSessionId: randomUUID(), action: "control.end", actions: [{ type: "key", keys: ["Tab"] }] });
  assert.deepEqual(executed.map(({ action, controlSessionId, inputMode, webLiveInput }) => [action, controlSessionId, inputMode, webLiveInput]),
    [["input.execute", owner, "shared", true]]);
  assert.deepEqual(f.received, [{ type: "hello" }, { type: "ready" }, { type: "result", requestId, state: "injected" }]);
  abort.abort();
  await f.receive({ requestId: randomUUID(), actions: [{ type: "release" }] });
  assert.equal(executed.length, 1);
});

test("a confirmed layout rejection carries the original pointer and keyboard release state", async () => {
  const f = fixture();
  const requestId = randomUUID(), abort = new AbortController();
  bindDesktopInputChannel(f.channel, randomUUID(), abort.signal, async () => ({
    state: "failed", reason: "The desktop media layout changed.",
    errorCode: "COMPUTER_DESKTOP_LAYOUT_CHANGED", releaseState: "held",
  }));
  f.open();
  await f.receive({ type: "probe" });
  await f.receive({ requestId, actions: [{ type: "move", x: 10, y: 10 }] });
  assert.deepEqual(f.received.at(-1), { type: "result", requestId, state: "failed",
    reason: "The desktop media layout changed.", errorCode: "COMPUTER_DESKTOP_LAYOUT_CHANGED", releaseState: "held" });
});

test("unreliable peers and invalid actions never reach desktop execution", async () => {
  const abort = new AbortController();
  const wrong = fixture({ ordered: false });
  assert.equal(bindDesktopInputChannel(wrong.channel, randomUUID(), abort.signal, assert.fail), false);
  assert.equal(wrong.channel.readyState, "closed");
  const bad = fixture();
  bindDesktopInputChannel(bad.channel, randomUUID(), abort.signal, assert.fail);
  bad.open();
  await bad.receive({ type: "probe" });
  await bad.receive({ requestId: randomUUID(), actions: [{ type: "move", x: 10, y: null }] });
  assert.equal(bad.channel.readyState, "closed");
});

test("an uncertain native dispatch closes the channel without confirming or replaying it", async () => {
  const f = fixture();
  const abort = new AbortController();
  bindDesktopInputChannel(f.channel, randomUUID(), abort.signal, async () => {
    throw Object.assign(new Error("uncertain"), { uncertain: true });
  });
  f.open();
  await f.receive({ type: "probe" });
  await f.receive({ requestId: randomUUID(), actions: [{ type: "release" }] });
  assert.equal(f.channel.readyState, "closed");
  assert.deepEqual(f.received, [{ type: "hello" }, { type: "ready" }]);
});

const display = {
  instanceId: "node-a", kind: "desktop", scope: "display", displayId: "screen-a",
  coordinateSpace: "capture", coordinateVariant: "image", width: 1920, height: 1080,
  desktopCoordinateId: randomUUID(), frameId: "frame", imageItemId: "image", layoutRevision: "layout"
};
const move = (x, source = display) => ({ requestId: randomUUID(), source, actions: [{ type: "move", x, y: 20 }] });

async function pausedExecution(probe = { type: "probe", moveWindow: 4 }, next = () => ({ state: "injected" })) {
  const f = fixture(), abort = new AbortController(), owner = randomUUID();
  const executed = [], first = Promise.withResolvers();
  bindDesktopInputChannel(f.channel, owner, abort.signal, input => {
    executed.push(input);
    return executed.length === 1 ? first.promise : next(input);
  });
  f.open();
  await f.receive(probe);
  return { ...f, abort, owner, first, executed };
}

test("legacy and unsupported probes keep the original busy reply for concurrent moves", async () => {
  for (const moveWindow of [undefined, 2, "4"]) {
    const f = await pausedExecution({ type: "probe", moveWindow });
    assert.deepEqual(f.received[1], { type: "ready" });
    const running = f.receive(move(1)), second = move(2);
    await f.receive(second);
    assert.equal(f.received.at(-1).requestId, second.requestId);
    assert.equal(f.received.at(-1).state, "failed");
    f.first.resolve({ state: "injected" });
    await running;
    await f.receive(move(3));
    assert.deepEqual(f.executed.map(item => item.actions[0].x), [1, 3]);
  }
});

test("negotiated absolute moves keep the first and newest positions and acknowledge every id exactly once", async () => {
  for (const source of [display, { ...display, scope: "virtual", displayId: undefined }]) {
    const f = await pausedExecution();
    assert.deepEqual(f.received[1], { type: "ready", moveWindow: 4 });
    const commands = Array.from({ length: 80 }, (_, i) => move(i, source));
    const running = f.receive(commands[0]);
    for (const command of commands.slice(1)) await f.receive(command);
    assert.equal(f.executed.length, 1);
    assert.deepEqual(f.received.slice(2), commands.slice(1, -1).map(({ requestId }) =>
      ({ type: "result", requestId, state: "superseded" })));
    f.first.resolve({ state: "completed" });
    await running;
    assert.deepEqual(f.received.slice(-2), [
      { type: "result", requestId: commands[0].requestId, state: "completed" },
      { type: "result", requestId: commands.at(-1).requestId, state: "injected" }
    ]);
    await f.receive({ requestId: randomUUID(), source, actions: [{ type: "release", button: "left" }] });
    assert.deepEqual(f.executed.map(item => item.actions[0].x ?? item.actions[0].type), [0, 79, "release"]);
    assert.ok(f.executed.every(item => item.controlSessionId === f.owner && item.webLiveInput && item.inputMode === "shared"));
  }
});

test("moves cannot overtake a gesture boundary, timed action or a different desktop grant", async () => {
  for (const other of [
    { actions: [{ type: "press", x: 1, y: 2, button: "left" }] },
    { actions: [{ type: "keyDown", keys: ["Shift"] }] },
    { actions: [{ type: "scroll", deltaY: 1 }] },
    { actions: [{ type: "move", x: 2, y: 3, durationMs: 0 }] },
    { actions: [move(2).actions[0], move(3).actions[0]] },
    { actions: [{ type: "move", x: 2.5, y: 4 }] },
    { actions: [{ type: "move", x: 1920, y: 4 }] },
    { source: { ...display, displayId: "screen-b" } },
    { source: { ...display, layoutRevision: "other" } },
    { source: { ...display, desktopCoordinateId: randomUUID() } },
    { source: { ...display, desktopCoordinateId: undefined } }
  ]) {
    const f = await pausedExecution();
    const running = f.receive(move(0)), second = { ...move(2), ...other };
    await f.receive(second);
    assert.equal(f.received.at(-1).state, "failed", JSON.stringify(other));
    f.first.resolve({ state: "injected" });
    await running;
    assert.equal(f.executed.length, 1);
  }
  const f = await pausedExecution();
  const running = f.receive({ requestId: randomUUID(), actions: [{ type: "release", button: "left" }] });
  await f.receive(move(3));
  assert.equal(f.received.at(-1).state, "failed");
  f.first.resolve({ state: "injected" });
  await running;
  assert.equal(f.executed.length, 1);
});

test("the newest move runs through the same admission guard and gets its own failure receipt", async () => {
  let allowed = true;
  const f = await pausedExecution(undefined, () => {
    if (!allowed) throw new Error("grant expired");
    return { state: "injected" };
  });
  const running = f.receive(move(1)), latest = move(2);
  await f.receive(latest);
  allowed = false;
  f.first.resolve({ state: "injected" });
  await running;
  assert.deepEqual(f.received.at(-1), {
    type: "result", requestId: latest.requestId, state: "failed", reason: "grant expired"
  });
  await f.receive(move(3));
  assert.equal(f.executed.length, 2);
});

test("aborted, closed, uncertain or failed execution never drains the pending point", async () => {
  for (const stop of ["abort", "close", "send", "uncertain", "failed", "denied", "duplicate", "invalid"]) {
    const f = await pausedExecution();
    const running = f.receive(move(1)), waiting = move(2);
    await f.receive(waiting);
    if (stop === "abort") f.abort.abort();
    if (stop === "close") f.channel.close();
    if (stop === "send") f.channel.send = () => { throw new Error("closed"); };
    if (stop === "duplicate") await f.receive(waiting);
    if (stop === "invalid") await f.receive(move(null));
    if (stop === "uncertain") f.first.reject(Object.assign(new Error("lost"), { code: "COMPUTER_RESULT_UNCERTAIN" }));
    else if (stop === "denied") f.first.reject(new Error("denied"));
    else f.first.resolve(stop === "failed" ? {
      state: "failed", errorCode: "COMPUTER_DESKTOP_LAYOUT_CHANGED", releaseState: "held"
    } : { state: "injected" });
    await running;
    if (stop === "failed" || stop === "denied") {
      assert.equal(f.received[2].state, "failed");
      if (stop === "failed") assert.equal(f.received[2].releaseState, "held");
      assert.deepEqual(f.received[3], { type: "result", requestId: waiting.requestId, state: "cancelled" });
    } else assert.equal(f.received.length, 2, stop);
    await f.receive(move(3));
    assert.equal(f.executed.length, 1, stop);
  }
});
