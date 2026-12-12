import assert from "node:assert/strict";
import path from "node:path";
import { test } from "node:test";
import { AndroidDisplaySession } from "../../apps/rabi-agent/lib/android-display-session.mjs";
import { AndroidDisplayControl } from "./androidDisplayControl.js";

function completion() {
  let resolve!: () => void;
  const promise = new Promise<void>(done => { resolve = done; });
  return { promise, resolve };
}

test("a display publishes scoped activity and close changes, with no notification for status reads", async t => {
  const touchEntered = completion();
  const releaseTouch = completion();
  const geometry = { id: 7, width: 320, height: 640, layoutRevision: "fixture-layout" };
  let active = true;
  t.mock.method(AndroidDisplaySession, "open", async ({ onClose }: { onClose?: () => void }) => ({
    get active() { return active; },
    display: geometry,
    async capture() {
      return { sequence: 1, width: geometry.width, height: geometry.height, display: geometry,
        data: Buffer.from("fixture"), capturedAt: "2026-12-11T00:00:00.000Z" };
    },
    async touch() {
      touchEntered.resolve();
      await releaseTouch.promise;
    },
    async close() {
      if (!active) return;
      active = false;
      onClose?.();
    }
  }));
  const notifications: { bridgeId: string; surfaceId: string }[] = [];
  const expired = completion();
  const controller = new AndroidDisplayControl(JSON.stringify([{
    id: "bridge-qa", name: "Fixture", serial: "fixture", serverPath: path.resolve("fixture.jar")
  }]), change => {
    notifications.push(change);
    if (notifications.length === 5) expired.resolve();
  });
  t.after(async () => { releaseTouch.resolve(); await controller.stop(); });
  const open = await controller.execute({ kind: "android-display", bridgeId: "bridge-qa" },
    { action: "display.open", requestId: "first-display" }, "Test");
  const { target } = (open.body as { data: { target: { kind: "android-display"; bridgeId: string; surfaceId: string } } }).data;
  const capture = await controller.execute(target, { action: "screen.capture" }, "Viewer");
  const { source } = (capture.body as { data: { source: Record<string, unknown> } }).data;
  const input = controller.execute(target, {
    action: "input.perform", requestId: "original-input", source, actions: [{ type: "click", x: 10, y: 20 }],
  }, "Operator");
  await touchEntered.promise;
  const running = await controller.execute(target, { action: "screen.status" }, undefined);
  const activity = (running.body as { data: { activity: { operation: { requestId: string }; observations: unknown[] } } }).data.activity;
  assert.equal(activity.operation.requestId, "original-input");
  assert.equal(activity.observations.length, 1);
  assert.equal(notifications.length, 3);
  assert.ok(notifications.every(event => event.bridgeId === target.bridgeId && event.surfaceId === target.surfaceId));
  releaseTouch.resolve();
  await input;
  assert.equal(notifications.length, 4);

  await Promise.race([expired.promise, new Promise<never>((_, reject) => {
    const timer = setTimeout(() => reject(new Error("The observer's expiry did not emit a change")), 4500);
    expired.promise.then(() => clearTimeout(timer), () => clearTimeout(timer));
  })]);
  const postExpiry = await controller.execute(target, { action: "screen.status" }, undefined);
  assert.equal((postExpiry.body as { data: { activity: { observations: unknown[] } } }).data.activity.observations.length, 0);
  await controller.execute(target, { action: "display.close" }, undefined);
  const closed = await controller.execute(target, { action: "screen.status" }, undefined);
  assert.equal((closed.body as { data: { state: string } }).data.state, "closed");
  assert.equal(notifications.length, 6);
});

for (const external of [false, true]) {
  test(`the ${external ? "SDK owner" : "old SDK through Manager"} fences a closing display and keeps the original receipt`, async t => {
    const touchEntered = completion();
    const releaseTouch = completion();
    const closeEntered = completion();
    const releaseClose = completion();
    const geometry = { id: 8, width: 320, height: 640, layoutRevision: "layout" };
    const bridge = { kind: "android-display" as const, bridgeId: "bridge-qa" };
    let firstClose: (() => Promise<void>) | undefined;
    let opens = 0, touches = 0, closes = 0;
    t.mock.method(AndroidDisplaySession, "open", async ({ onClose }: { onClose?: () => void }) => {
      const original = ++opens === 1;
      let active = true;
      let closing: Promise<void> | undefined;
      const close = () => {
        if (closing) return closing;
        if (!original) {
          active = false;
          return Promise.resolve();
        }
        closes++;
        closing = releaseClose.promise.then(() => { active = false; });
        closeEntered.resolve();
        if (external) {
          active = false;
          onClose?.();
        }
        return closing;
      };
      if (original) firstClose = close;
      return {
        get active() { return active; },
        display: geometry,
        async capture() {
          return { sequence: 1, width: geometry.width, height: geometry.height, display: geometry,
            data: Buffer.from("fixture"), capturedAt: "2026-12-11T00:00:00.000Z" };
        },
        async touch() {
          touches++;
          touchEntered.resolve();
          await releaseTouch.promise;
        },
        close
      };
    });
    const controller = new AndroidDisplayControl(JSON.stringify([{
      id: bridge.bridgeId, name: "Fixture", serial: "fixture", serverPath: path.resolve("fixture.jar")
    }]));
    t.after(async () => { releaseTouch.resolve(); releaseClose.resolve(); await controller.stop(); });
    const originalOpen = { action: "display.open", requestId: "original-open" };
    const open = await controller.execute(bridge, originalOpen, undefined);
    const { target } = (open.body as { data: { target: typeof bridge & { surfaceId: string } } }).data;
    const capture = await controller.execute(target, { action: "screen.capture" }, undefined);
    const { source } = (capture.body as { data: { source: Record<string, unknown> } }).data;
    const originalInput = { action: "input.perform", requestId: "original-input", source, actions: [{ type: "click", x: 10, y: 20 }] };
    const input = controller.execute(target, originalInput, undefined);
    await touchEntered.promise;
    if (external) void firstClose!();
    const stop = controller.execute(target, { action: "display.close" }, undefined);
    const duringWork = await controller.execute(target, { ...originalInput, requestId: "too-late" }, undefined);
    assert.equal(duringWork.status, 409);
    assert.deepEqual((await controller.execute(target, { action: "input.status", requestId: "original-input" }, undefined)).body,
      { code: 0, data: { requestId: "original-input", state: "running", completedActions: 0 } });
    releaseTouch.resolve();
    await closeEntered.promise;
    const afterWork = await controller.execute(target, { ...originalInput, requestId: "still-too-late" }, undefined);
    assert.equal(afterWork.status, 409);
    assert.equal((await controller.execute(target, { action: "screen.capture" }, undefined)).status, 409);
    const oldOpen = await controller.execute(bridge, originalOpen, undefined);
    assert.deepEqual(oldOpen.body, { code: 0, data: { requestId: "original-open", state: "closed", target } });
    const otherOpen = await controller.execute(bridge, { action: "display.open", requestId: "independent-display" }, undefined);
    assert.equal(otherOpen.status, 200);
    assert.equal(opens, 2);
    const repeatClose = controller.execute(target, { action: "display.close" }, undefined);
    let stopped = false;
    void stop.then(() => { stopped = true; });
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(stopped, false);
    releaseClose.resolve();
    assert.deepEqual((await repeatClose).body, (await stop).body);
    const firstReceipt = await input;
    assert.deepEqual((await controller.execute(target, originalInput, undefined)).body, firstReceipt.body);
    assert.deepEqual((await controller.execute(target, { action: "input.status", requestId: "original-input" }, undefined)).body, firstReceipt.body);
    assert.deepEqual(firstReceipt.body, { code: 0, data: {
      requestId: "original-input", state: external ? "completed" : "cancelled", completedActions: 1
    } });
    assert.equal(touches, 1);
    assert.equal(closes, 1);
  });
}
