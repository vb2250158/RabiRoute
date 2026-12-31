import assert from "node:assert/strict";
import test from "node:test";
import { DeliveryStore } from "../../apps/rabi-agent/lib/delivery-store.mjs";
import { PeerDeliveryIntake, type PeerDeliveryIntent } from "./peerDeliveryIntake.js";

function fixture(t: test.TestContext, run: ConstructorParameters<typeof PeerDeliveryIntake>[1]) {
  const epoch = Date.UTC(2026, 0, 1);
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: epoch });
  t.mock.method(performance, "now", () => Date.now() - epoch);
  const errors: unknown[] = [];
  const intake = new PeerDeliveryIntake(":memory:", run, error => errors.push(error));
  t.after(() => intake.stop());
  function accept(id: string, target = id) {
    const intent: PeerDeliveryIntent = {
      bindingScope: "fixture",
      source: { agentAdapter: "codex", agentType: "codex", threadId: "fixture-source" },
      request: {
        action: "send", agentAdapter: "codex", threadId: target, deliveryId: id, prompt: "fixture",
        instanceBinding: { ownerDeviceId: "fixture-peer", instanceId: "fixture-machine", agentId: "fixture-agent" }
      }
    };
    return intake.accept(id, intent);
  }
  async function advance(ms: number) {
    t.mock.timers.tick(ms);
    await new Promise<void>(resolve => setImmediate(resolve));
  }
  return { intake, accept, errors, advance };
}

test("an unknown lookup keeps the last receipt and backs off only its own record", async t => {
  const calls: string[] = [];
  const f = fixture(t, async id => {
    calls.push(id);
    if (calls.length === 1) return { state: "unknown", evidence: { stage: "target_receipt" } };
    if (calls.length === 2) throw Object.assign(new Error("unconfirmed"), { code: "AGENT_REQUEST_COMMIT_UNKNOWN" });
    return { state: "delivered" };
  });
  f.accept("old");
  f.intake.start();
  await f.advance(10);
  await f.advance(1_000);
  assert.equal(f.errors.length, 1);
  assert.equal(f.intake.read("old")?.receipt?.stage, "target_receipt");
  f.accept("new");
  await f.advance(10);
  assert.deepEqual(calls, ["old", "old", "new"]);
  assert.equal(f.intake.read("new")?.state, "delivered");
  await f.advance(1_989);
  assert.equal(calls.length, 3);
  await f.advance(1);
  assert.equal(f.intake.read("old")?.state, "delivered");
  assert.deepEqual(calls, ["old", "old", "new", "old"]);
});

test("a successful new admission wakes a recovered queue without repeating a committed send", async t => {
  let full = true;
  const update = DeliveryStore.prototype.update;
  t.mock.method(DeliveryStore.prototype, "update", function (this: DeliveryStore, ...args: Parameters<typeof update>) {
    if (full) throw new Error("queue write unavailable");
    return update.apply(this, args);
  });
  const confirmed = new Set<string>();
  const sends: string[] = [];
  const f = fixture(t, async id => {
    if (!confirmed.has(id)) { confirmed.add(id); sends.push(id); }
    return { state: "delivered", evidence: { accepted: true } };
  });
  f.accept("first");
  f.intake.start();
  await f.advance(10);
  await f.advance(100);
  assert.equal(f.errors.length, 1);
  assert.equal(f.intake.read("first")?.attempts, 0);
  full = false;
  f.accept("second");
  await f.advance(10);
  assert.equal(f.intake.read("second")?.state, "delivered");
  assert.equal(f.intake.read("first")?.state, "delivered");
  assert.deepEqual(sends, ["first", "second"]);
});

test("a failed deadline query backs off before selecting work and shutdown cancels the timer", async t => {
  let failed = true;
  const query = DeliveryStore.prototype.nextDueAt;
  t.mock.method(DeliveryStore.prototype, "nextDueAt", function (this: DeliveryStore, ...args: Parameters<typeof query>) {
    if (failed) throw new Error("queue read unavailable");
    return query.apply(this, args);
  });
  let calls = 0;
  const f = fixture(t, async () => { calls++; return { state: "delivered" }; });
  f.accept("fixture");
  f.intake.start();
  await f.advance(999);
  assert.equal(calls, 0);
  await f.advance(1);
  assert.equal(f.errors.length, 2);
  failed = false;
  await f.advance(1_999);
  assert.equal(calls, 0);
  await f.advance(1);
  await f.advance(10);
  assert.equal(calls, 1);
  failed = true;
  f.accept("stop");
  await f.intake.stop();
  await f.advance(60_000);
  assert.equal(calls, 1);
  assert.equal(f.errors.length, 3);
});

test("the original cancellation wins over an outstanding recovery and no further work is scheduled", async t => {
  let finish!: () => void;
  const pending = new Promise<void>(resolve => { finish = resolve; });
  let calls = 0;
  const f = fixture(t, async () => { calls++; await pending; return { state: "delivered" }; });
  f.accept("fixture");
  f.intake.start();
  await f.advance(10);
  f.intake.cancel("fixture");
  finish();
  await f.advance(1);
  await f.advance(60_000);
  assert.equal(f.intake.read("fixture")?.state, "cancelled");
  assert.equal(calls, 1);
  assert.equal(f.errors.length, 0);
});

test("shutdown waits for an active lookup, suppresses late writes and cannot restart intake", async t => {
  let finish!: () => void;
  const pending = new Promise<void>(resolve => { finish = resolve; });
  let calls = 0;
  const f = fixture(t, async () => { calls++; await pending; return { state: "delivered" }; });
  f.accept("fixture");
  const update = t.mock.method(DeliveryStore.prototype, "update");
  f.intake.start();
  await f.advance(10);
  const stop = f.intake.stop();
  assert.equal(f.intake.stop(), stop);
  finish();
  await stop;
  f.intake.start();
  await f.advance(60_000);
  assert.equal(calls, 1);
  assert.equal(update.mock.callCount(), 0);
  assert.equal(f.errors.length, 0);
});

test("repeated unknown results never exceed the one-minute retry delay", async t => {
  let recovered = false;
  let calls = 0;
  const f = fixture(t, async () => {
    calls++;
    if (!recovered) throw new Error("unconfirmed");
    return { state: "delivered" };
  });
  f.accept("fixture");
  f.intake.start();
  await f.advance(10);
  for (const delay of [1_000, 2_000, 4_000, 8_000, 16_000, 32_000, 60_000]) {
    const previous = calls;
    await f.advance(delay - 1);
    assert.equal(calls, previous);
    await f.advance(1);
    assert.equal(calls, previous + 1);
  }
  recovered = true;
  await f.advance(60_000);
  assert.equal(f.intake.read("fixture")?.state, "delivered");
  assert.equal(f.errors.length, 8);
});
