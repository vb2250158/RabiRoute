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
