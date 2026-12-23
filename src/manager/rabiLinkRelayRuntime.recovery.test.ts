import assert from "node:assert/strict";
import { setImmediate as flush } from "node:timers/promises";
import test, { type TestContext } from "node:test";
import { RabiLinkRelayRuntime } from "./rabiLinkRelayRuntime.js";

const events = "/api/rabilink/events";
const queue = "/worker/webgui-requests";
const frame = (name: string) => Buffer.from(`event: ${name}\ndata: {}\n\n`);

// An HTTP transport may ignore its signal even after it has exposed a partial body.
async function start(t: TestContext, stuck: string, phase: "headers" | "body") {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const notices: string[] = [];
  const streams: ReadableStreamDefaultController<Uint8Array>[] = [];
  const requests: string[] = [];
  const calls = (path: string) => requests.filter(value => value === path).length;
  const claimDeadline = new AbortController();
  const nativeTimeout = AbortSignal.timeout;
  t.mock.method(AbortSignal, "timeout", (ms: number) => ms === 47 && !claimDeadline.signal.aborted
    ? claimDeadline.signal : nativeTimeout(ms));
  let blocked!: AbortSignal;
  let cancelled = 0;
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const held = new Response(new ReadableStream<Uint8Array>({
    start(controller) {
      if (stuck === events) {
        streams.push(controller);
        controller.enqueue(frame("ready"));
      } else controller.enqueue(Buffer.from('{"requests":['));
      void gate.then(async () => {
        if (phase === "headers") await flush();
        if (cancelled) return;
        controller.enqueue(stuck === events ? frame("stale") : Buffer.from('{"id":"late","method":"POST","path":"/late"}]}'));
        controller.close();
      });
    },
    cancel() { cancelled++; return gate; }
  }));
  t.mock.method(globalThis, "fetch", async (input: string, init: RequestInit) => {
    const path = new URL(input).pathname;
    requests.push(path);
    if (path === stuck && calls(path) === 1) {
      blocked = init.signal!;
      if (phase === "headers") await gate;
      return held;
    }
    if (path === events) return new Response(new ReadableStream<Uint8Array>({
      start(controller) {
        streams.push(controller);
        controller.enqueue(frame("ready"));
        init.signal!.addEventListener("abort", () => controller.error(init.signal!.reason), { once: true });
      }
    }));
    if (path === queue || path === "/worker/speech-requests") return Response.json({ requests: [] });
    return new Response(null, { status: 404 });
  });
  const runtime = new RabiLinkRelayRuntime({
    relayWriteTimeoutMs: 47, channelRetryDelayMs: 10, onEvent: name => notices.push(name)
  });
  t.after(async () => {
    release();
    await runtime.stop();
  });
  await runtime.sync({
    enabled: true, url: "https://relay.invalid", token: "fixture", deviceId: "pc", deviceGuid: "guid",
    deviceName: "Fixture", claimWaitMs: 0, accountTunnel: true, applicationGenerationId: "generation",
    localWebguiUrl: "http://127.0.0.1:9991", localSpeechUrl: ""
  });
  await flush();
  return { runtime, streams, notices, calls, blocked, claimDeadline, release, cancelled: () => cancelled };
}

for (const phase of ["headers", "body"] as const) {
  test("account Relay heartbeat retires stalled " + phase + " before reconnect", async t => {
    const f = await start(t, events, phase);
    t.mock.timers.tick(90_000);
    await flush();
    assert.equal(f.blocked.aborted, true);
    assert.equal(f.runtime.status().state, "error");
    assert.ok(f.notices.includes("relay_connection_lost"));
    t.mock.timers.tick(3000);
    await flush();
    assert.equal(f.calls(events), 2);
    assert.equal(f.runtime.status().state, "online");
    f.release();
    await flush();
    assert.ok(!f.notices.includes("stale"));
    assert.equal(f.cancelled(), 1);
  });

  for (const reconnect of [false, true]) {
    test(`account Relay releases stalled claim ${phase} on ${reconnect ? "reconnect" : "notification"}`, async t => {
      const f = await start(t, queue, phase);
      if (reconnect) {
        f.streams[0].close();
        await flush();
        t.mock.timers.tick(3000);
        await flush();
        assert.equal(f.calls(events), 2);
      } else {
        f.streams[0].enqueue(frame("webgui_available"));
        await flush();
      }
      assert.equal(f.calls(queue), 1);
      f.claimDeadline.abort(new DOMException("claim expired", "TimeoutError"));
      await flush();
      t.mock.timers.tick(10);
      await flush();
      assert.equal(f.blocked.aborted, true);
      assert.equal(f.calls(queue), 2);
      assert.equal(f.runtime.status().state, "online");
      f.release();
      await flush();
      assert.equal(f.calls("/late"), 0);
      assert.equal(f.cancelled(), 1);
    });
  }
}

test("synchronous shutdown drops the remaining notices in the same Relay chunk", async t => {
  const eventsSeen: string[] = [];
  let stopped: Promise<void> | undefined;
  const runtime = new RabiLinkRelayRuntime({ onEvent(name) {
    eventsSeen.push(name);
    if (name === "ready") stopped = runtime.stop();
  } });
  t.mock.method(globalThis, "fetch", async () =>
    new Response(Buffer.concat([frame("ready"), frame("stale")])));
  await runtime.sync({
    enabled: true, url: "https://relay.invalid", token: "fixture", deviceId: "pc", deviceGuid: "guid",
    deviceName: "Fixture", claimWaitMs: 0, accountTunnel: true, applicationGenerationId: "generation",
    localWebguiUrl: "http://127.0.0.1:9991", localSpeechUrl: ""
  });
  await flush();
  assert.ok(stopped);
  await stopped;
  assert.deepEqual(eventsSeen, ["ready"]);
});
