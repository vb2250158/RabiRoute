import assert from "node:assert/strict";
import test from "node:test";
import { DesktopInputChannel } from "../../src/plugins/io.rabiroute.manager.core/web/computer/desktopInputChannel";

function fixture() {
  const sent: string[] = [];
  const channel = {
    readyState: "connecting",
    onmessage: undefined as ((event: { data: string }) => void) | undefined,
    onclose: undefined as (() => void) | undefined,
    send(value: string) { sent.push(value); },
    close() { this.readyState = "closed"; this.onclose?.(); }
  };
  const peer = { createDataChannel(label: string, options: RTCDataChannelInit) {
    assert.equal(label, "rabi.desktop.input.v1");
    assert.equal(options.ordered, true);
    return channel;
  } };
  const input = new DesktopInputChannel(peer as unknown as RTCPeerConnection);
  const receive = (body: object) => channel.onmessage?.({ data: JSON.stringify(body) });
  return { channel, input, sent, receive };
}

test("existing input stays available until the remote channel advertises readiness", async () => {
  const f = fixture(), { signal } = new AbortController();
  const move = { requestId: "move-1", actions: [{ type: "move", x: 12, y: 34 }] };
  assert.equal(f.input.send(move, signal), undefined);
  f.channel.readyState = "open";
  assert.equal(f.input.send(move, signal), undefined);
  f.receive({ type: "hello" });
  assert.deepEqual(f.sent.map(text => JSON.parse(text)), [{ type: "probe" }]);
  assert.equal(f.input.send(move, signal), undefined);
  f.receive({ type: "ready" });
  const result = f.input.send(move, signal);
  assert.ok(result);
  assert.deepEqual(f.sent.map(text => JSON.parse(text)), [{ type: "probe" }, move]);
  f.receive({ type: "result", requestId: "older", state: "failed" });
  f.receive({ type: "result", requestId: move.requestId, state: "injected" });
  assert.equal((await result).state, "injected");
});

test("a lost direct receipt rejects the original browser command without a replay", async () => {
  const f = fixture(), { signal } = new AbortController();
  f.channel.readyState = "open";
  f.receive({ type: "ready" });
  const result = f.input.send({ requestId: "press-1", actions: [{ type: "press" }] }, signal);
  assert.ok(result);
  f.channel.close();
  await assert.rejects(result, /closed before confirmation/);
  assert.equal(f.sent.length, 1);
});
