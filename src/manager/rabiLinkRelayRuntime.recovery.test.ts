import assert from "node:assert/strict";
import { setImmediate as flush } from "node:timers/promises";
import test, { type TestContext } from "node:test";
import { RabiLinkRelayRuntime } from "./rabiLinkRelayRuntime.js";

const events = "/api/rabilink/events";
const queue = "/worker/webgui-requests";
const historyPath = "/api/roles/fixture/message-endpoint-history";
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

type Channel = "webgui" | "speech";

function holdResponse() {
  let resolve!: (response: Response) => void;
  let reject!: (reason: Error) => void;
  const promise = new Promise<Response>((ok, fail) => { resolve = ok; reject = fail; });
  return { promise, resolve, reject };
}

async function retryFixture(t: TestContext, options: {
  attempts?: number;
  claim: (channel: Channel, count: number) => Promise<Response> | Response;
  finish?: (channel: Channel, count: number, init: RequestInit) => Promise<Response> | Response;
}) {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const claims = { webgui: 0, speech: 0 };
  const finishes = { webgui: 0, speech: 0 };
  const local: string[] = [];
  const states: string[] = [];
  let sse!: ReadableStreamDefaultController<Uint8Array>;
  const runtime = new RabiLinkRelayRuntime({ relayWriteAttempts: options.attempts ?? 1, channelRetryDelayMs: 3000,
    onStatus: s => states.push(s.state) });
  t.mock.method(globalThis, "fetch", async (input: string, init: RequestInit) => {
    const path = new URL(input).pathname;
    if (path === events) return new Response(new ReadableStream<Uint8Array>({
      start(c) {
        sse = c;
        c.enqueue(frame("ready"));
        init.signal!.addEventListener("abort", () => c.error(init.signal!.reason), { once: true });
      }
    }));
    for (const channel of ["webgui", "speech"] as const) {
      const base = "/worker/" + channel + "-requests";
      if (path === base) return options.claim(channel, ++claims[channel]);
      if (path.startsWith(base + "/") && path.endsWith("/response")) {
        const n = ++finishes[channel];
        return options.finish?.(channel, n, init) ?? new Response(null, { status: 204 });
      }
    }
    if (path === "/meta" || path === "/v1/capabilities" || path === historyPath) {
      local.push(path);
      return Response.json({ ok: true });
    }
    return new Response(null, { status: 404 });
  });
  t.after(async () => { await runtime.stop(); });
  await runtime.sync({
    enabled: true, url: "https://relay.invalid", token: "fixture", deviceId: "pc", deviceGuid: "guid",
    deviceName: "Fixture", claimWaitMs: 0, accountTunnel: true, applicationGenerationId: "generation",
    localWebguiUrl: "http://127.0.0.1:9991", localSpeechUrl: "http://127.0.0.1:9992"
  });
  await flush();
  return { runtime, claims, finishes, local, states,
    emit: (c: Channel) => sse.enqueue(frame(c + "_available")), disconnect: () => sse.close() };
}

function batch(c?: Channel, id = "one") {
  return Response.json({ requests: c ? [{ id, method: "GET", path: c === "webgui" ? "/meta" : "/v1/capabilities" }] : [] });
}

for (const channel of ["webgui", "speech"] as const) {
  test(channel + " confirms recovery while a subsequent claim is still outstanding", async t => {
    const hold = holdResponse();
    const f = await retryFixture(t, {
      claim(c, n) {
        if (c !== channel) return batch();
        if (n === 1) throw new TypeError("fetch failed");
        return n === 2 ? batch(c) : hold.promise;
      }
    });
    assert.equal(f.runtime.status().state, "error");
    t.mock.timers.tick(3000);
    await flush();
    assert.equal(f.claims[channel], 3);
    assert.equal(f.finishes[channel], 1);
    assert.ok(f.runtime.status().channelTimes?.[channel].receiptReturnedAt);
    assert.equal(f.runtime.status().state, "online");
    assert.equal(f.runtime.status().error, undefined);
    hold.resolve(batch());
    await flush();
  });

  test(channel + " new availability advances a lost claim without a retry storm", async t => {
    const f = await retryFixture(t, {
      claim(c, n) {
        if (c === channel && n <= 2) throw new DOMException("request expired", "TimeoutError");
        return batch();
      }
    });
    assert.equal(f.runtime.status().state, "error");
    f.emit(channel === "webgui" ? "speech" : "webgui");
    t.mock.timers.tick(1500);
    await flush();
    assert.equal(f.claims[channel], 1);
    f.emit(channel);
    await flush();
    assert.equal(f.claims[channel], 2);
    for (let i = 0; i < 32; i++) f.emit(channel);
    await flush();
    t.mock.timers.tick(499);
    await flush();
    assert.equal(f.claims[channel], 2);
    t.mock.timers.tick(501);
    await flush();
    assert.equal(f.claims[channel], 3);
    assert.equal(f.runtime.status().state, "online");
    t.mock.timers.tick(12000);
    await flush();
    assert.equal(f.claims[channel], 3);
  });
}

test("availability during an in-flight claim notifies only its own next retry", async t => {
  const blocked = holdResponse();
  const f = await retryFixture(t, {
    claim: (c, n) => c === "webgui" && n === 1 ? blocked.promise : batch()
  });
  f.emit("webgui");
  await flush();
  blocked.reject(new TypeError("fetch failed"));
  await flush();
  t.mock.timers.tick(1000);
  await flush();
  assert.equal(f.claims.webgui, 2);
  assert.equal(f.claims.speech, 1);
  assert.equal(f.runtime.status().state, "online");
});

test("clearing WebGUI keeps the original speech error visible", async t => {
  const gate = holdResponse();
  const f = await retryFixture(t, {
    claim(c, n) {
      if (c === "speech") throw new TypeError("speech unavailable");
      if (n === 1) return gate.promise;
      return batch();
    }
  });
  gate.reject(new TypeError("webgui unavailable"));
  await flush();
  assert.equal(f.runtime.status().error, "webgui unavailable");
  f.emit("webgui");
  await flush();
  t.mock.timers.tick(1000);
  await flush();
  assert.equal(f.claims.webgui, 2);
  assert.equal(f.runtime.status().state, "error");
  assert.equal(f.runtime.status().error, "speech unavailable");
});

test("availability cannot accelerate an unconfirmed response or a throttled claim", async t => {
  const f = await retryFixture(t, {
    claim(c, n) {
      if (c === "speech") return Response.json({ error: "limit" }, { status: 429 });
      return n === 1 ? batch(c) : batch();
    },
    finish() { throw new TypeError("reply lost"); }
  });
  assert.equal(f.finishes.webgui, 1);
  f.emit("speech"); f.emit("webgui");
  await flush();
  t.mock.timers.tick(2000);
  await flush();
  assert.deepEqual(f.claims, { speech: 1, webgui: 1 });
  assert.equal(f.finishes.webgui, 1);
  assert.equal(f.local.filter(s => s === "/meta").length, 1);
  assert.equal(f.runtime.status().state, "error");
  await f.runtime.stop();
  t.mock.timers.tick(10000);
  await flush();
  assert.deepEqual(f.claims, { speech: 1, webgui: 1 });
});

test("a fresh event cannot make an unconfirmed receipt look like a retriable claim", async t => {
  const f = await retryFixture(t, {
    attempts: 2,
    claim(c, n) {
      if (c === "speech") return batch();
      if (n === 1) return batch(c);
      throw new TypeError("claim lost");
    },
    finish() { throw new TypeError("receipt lost"); }
  });
  assert.equal(f.claims.webgui, 2);
  assert.equal(f.finishes.webgui, 1);
  t.mock.timers.tick(150);
  await flush();
  assert.equal(f.runtime.status().error, "receipt lost");
  f.emit("webgui");
  await flush();
  t.mock.timers.tick(1500);
  await flush();
  assert.equal(f.claims.webgui, 2);
  assert.equal(f.finishes.webgui, 2);
  assert.equal(f.local.filter(s => s === "/meta").length, 1);
});

test("a late acknowledgement does not clear an event-stream failure", async t => {
  const late = holdResponse();
  const f = await retryFixture(t, {
    claim(c, n) {
      if (c === "speech") return batch();
      if (n === 1) throw new TypeError("claim lost");
      return n === 2 ? batch(c) : batch();
    },
    finish() { return late.promise; }
  });
  t.mock.timers.tick(3000);
  await flush();
  assert.equal(f.finishes.webgui, 1);
  f.disconnect();
  await flush();
  assert.match(f.runtime.status().message, /事件流/);
  late.resolve(batch());
  await flush();
  assert.match(f.runtime.status().message, /事件流/);
  assert.equal(f.claims.webgui, 2);
  t.mock.timers.tick(3000);
  await flush();
  assert.equal(f.claims.webgui, 3);
  assert.equal(f.runtime.status().state, "online");
});

test("a canceled channel backoff cannot resume after a generation stops", async t => {
  const f = await retryFixture(t, {
    claim(c) {
      if (c === "webgui") throw new TypeError("claim lost");
      return batch();
    }
  });
  t.mock.timers.tick(1000);
  await flush();
  await f.runtime.stop();
  t.mock.timers.tick(90000);
  await flush();
  assert.equal(f.claims.webgui, 1);
  assert.equal(f.runtime.status().state, "disabled");
});

test("skipping expired work cannot report transport recovery", async t => {
  const hold = holdResponse();
  const f = await retryFixture(t, {
    claim(c, n) {
      if (c === "speech") return batch();
      if (n === 1) throw new TypeError("claim lost");
      if (n === 2) return Response.json({ requests: [{ id: "past", method: "GET",
        path: "/api/roles/fixture/message-endpoint-history?query=test", publicApiTransport: true, remainingBudgetMs: 0 }] });
      return hold.promise;
    }
  });
  t.mock.timers.tick(3000);
  await flush();
  assert.equal(f.claims.webgui, 3);
  assert.equal(f.finishes.webgui, 0);
  assert.equal(f.runtime.status().state, "error");
  hold.resolve(batch());
  await flush();
  assert.equal(f.runtime.status().state, "online");
});

test("an earlier response cannot signal recovery while a newer failed claim drains", async t => {
  const f = await retryFixture(t, {
    attempts: 2,
    claim(c, n) {
      if (c === "speech") return batch();
      if (n === 2) return batch(c);
      throw new TypeError("claim " + n);
    },
    finish(_c, n) {
      if (n === 1) throw new TypeError("pending response");
      return new Response(null, { status: 204 });
    }
  });
  const prior = f.states.length;
  t.mock.timers.tick(3000);
  await flush();
  assert.equal(f.claims.webgui, 3);
  t.mock.timers.tick(150);
  await flush();
  assert.equal(f.finishes.webgui, 2);
  assert.equal(f.runtime.status().error, "claim 3");
  assert.ok(!f.states.slice(prior).includes("online"));
  t.mock.timers.tick(3000);
  await flush();
  assert.equal(f.claims.webgui, 3);
});

test("a renewed event stream still honors an outstanding response failure", async t => {
  const late = holdResponse();
  const f = await retryFixture(t, {
    claim: (c, n) => c === "webgui" && n === 1 ? batch(c) : batch(),
    finish: () => late.promise
  });
  assert.equal(f.finishes.webgui, 1);
  f.disconnect();
  await flush();
  t.mock.timers.tick(3000);
  await flush();
  assert.equal(f.claims.webgui, 1);
  late.reject(new TypeError("lost after reconnect"));
  await flush();
  f.emit("webgui");
  await flush();
  t.mock.timers.tick(2000);
  await flush();
  assert.equal(f.claims.webgui, 1);
  assert.equal(f.runtime.status().error, "lost after reconnect");
  t.mock.timers.tick(1000);
  await flush();
  assert.equal(f.claims.webgui, 2);
  assert.equal(f.finishes.webgui, 1);
  assert.equal(f.runtime.status().state, "online");
});

for (const body of ["null", "truncated"] as const) {
  test("a known 429 with " + body + " body retains the complete channel backoff", async t => {
    const f = await retryFixture(t, {
      claim(c, n) {
        if (c === "speech" || n !== 1) return batch();
        const content = body === "null" ? "null" : new ReadableStream<Uint8Array>({
          start(controller) { controller.error(new TypeError("truncated")); }
        });
        return new Response(content, { status: 429 });
      }
    });
    assert.equal(f.runtime.status().state, "error");
    f.emit("webgui");
    await flush();
    t.mock.timers.tick(2000);
    await flush();
    assert.equal(f.claims.webgui, 1);
    t.mock.timers.tick(1000);
    await flush();
    assert.equal(f.claims.webgui, 2);
    assert.equal(f.runtime.status().state, "online");
  });
}

for (const stall of ["headers", "body", "429 body"] as const) {
  test("history receipt expiring during " + stall + " retains channel backoff without replay", async t => {
    const late = holdResponse();
    let receiptSignal!: AbortSignal;
    let cancelled = 0;
    const f = await retryFixture(t, {
      attempts: 4,
      claim(c, n) {
        if (c === "speech" || n > 1) return batch();
        return Response.json({ requests: [{
          id: "history", path: historyPath + "?query=test&budgetMs=2000", method: "GET",
          publicApiTransport: true, singleAttempt: true, remainingBudgetMs: 700,
          connectionIdentity: { appId: "fixture-app", deviceId: "fixture-pc" }
        }] });
      },
      finish(_c, _n, init) {
        receiptSignal = init.signal!;
        if (stall === "headers") return late.promise;
        return new Response(new ReadableStream<Uint8Array>({
          start(c) { c.enqueue(Buffer.from("{")); },
          cancel() { cancelled++; }
        }), { status: stall === "429 body" ? 429 : 200 });
      }
    });
    assert.equal(f.finishes.webgui, 1);
    t.mock.timers.tick(699);
    await flush();
    assert.equal(receiptSignal.aborted, false);
    t.mock.timers.tick(1);
    await flush();
    assert.equal(receiptSignal.aborted, true);
    assert.equal(f.claims.webgui, 1);
    assert.equal(f.runtime.status().state, "error");
    if (stall === "429 body") assert.match(f.runtime.status().error ?? "", /429/);
    if (stall === "headers") {
      const response = Response.json({ ok: true, request: { id: "history", status: "done" } });
      late.resolve(response);
      await flush();
      assert.equal(response.bodyUsed, true);
    } else assert.equal(cancelled, 1);
    f.emit("webgui");
    f.emit("speech");
    await flush();
    t.mock.timers.tick(2999);
    await flush();
    assert.deepEqual(f.claims, { webgui: 1, speech: 2 });
    assert.equal(f.runtime.status().channelTimes?.webgui.receiptReturnedAt, undefined);
    assert.equal(f.runtime.status().state, "error");
    t.mock.timers.tick(1);
    await flush();
    assert.equal(f.claims.webgui, 2);
    assert.equal(f.finishes.webgui, 1);
    assert.equal(f.local.filter(path => path === historyPath).length, 1);
    assert.equal(f.runtime.status().state, "online");
  });
}
