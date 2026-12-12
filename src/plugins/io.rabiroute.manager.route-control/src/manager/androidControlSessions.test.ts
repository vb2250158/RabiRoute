import assert from "node:assert/strict";
import test from "node:test";
import type { ApiOperationResult } from "@rabiroute/host-api/manager/apiOperationContract";
import { AndroidAdbControl } from "./androidAdbControl.js";
import { AndroidControlSessions } from "./androidControlSessions.js";

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}

function data(reply: ApiOperationResult) {
  return (reply.body as { data: { state: string; controlSessionId?: string } }).data;
}

const ok = (state: string): ApiOperationResult => ({ status: 200, body: { code: 0, data: { state } } });

test("display close waits for the original owner and fences admission until the display is closed", async t => {
  const closed = deferred<ApiOperationResult>();
  const enteredClose = deferred<void>();
  const sessions = new AndroidControlSessions(async () => {});
  t.after(async () => { closed.resolve(ok("closed")); await sessions.close(); });

  const lease = data(await sessions.control("surface", "owner-one", { action: "control.begin", requestId: "first" }));
  const nativeClose = () => { enteredClose.resolve(); return closed.promise; };
  assert.equal((await sessions.closeTarget("surface", "owner-two", lease.controlSessionId, undefined, nativeClose)).status, 409);
  assert.equal((await sessions.closeTarget("surface", "owner-one", undefined, undefined, nativeClose)).status, 409);

  const ending = sessions.closeTarget("surface", "owner-one", lease.controlSessionId, undefined, nativeClose);
  await enteredClose.promise;
  assert.equal(data(await sessions.control("surface", "owner-two", { action: "control.begin", requestId: "next" })).state, "busy");
  assert.equal((await sessions.write("surface", "owner-two", undefined, undefined, async () => {
    assert.fail("Closing a display must prevent new input");
  })).status, 409);
  assert.equal(data(await sessions.control("surface", undefined, { action: "control.status" })).state, "busy");

  closed.resolve(ok("closed"));
  assert.equal(data(await ending).state, "closed");
  assert.equal(data(await sessions.control("surface", undefined, { action: "control.status" })).state, "absent");
  assert.equal(data(await sessions.closeTarget("legacy-surface", undefined, undefined, undefined, async () => ok("closed"))).state, "closed");
});

test("ending an ADB session keeps the bridge reserved until the submitted install and cleanup finish", async t => {
  const nativeInstall = deferred<{ state: "failed"; detail: string }>();
  let notifications = 0;
  const controller = new AndroidAdbControl({ serial: "fixture", aapt: "fixture" }, new AbortController().signal,
    () => { notifications++; });
  Object.defineProperty(controller, "install", { value: () => nativeInstall.promise });
  const sessions = new AndroidControlSessions((_target, id) => controller.releaseControlSession(id));
  t.after(async () => {
    nativeInstall.resolve({ state: "failed", detail: "fixture result" });
    await sessions.close();
    await controller.stop();
  });
  const begin = { action: "adb.install.begin", requestId: "apk", size: 1, fileName: "fixture.apk" };
  const canBegin = () => !controller.hasInstall;
  assert.equal(data(await controller.execute({ ...begin, requestId: "legacy" }, undefined, "old-client")).state, "uploading");
  assert.equal(data(await sessions.control("bridge", "owner", { action: "control.begin", requestId: "first" }, undefined, canBegin)).state, "busy");
  await controller.execute({ action: "adb.install.cancel", requestId: "legacy" }, undefined, "old-client");
  assert.equal(notifications, 1);

  const lease = data(await sessions.control("bridge", "owner", { action: "control.begin", requestId: "first" }, undefined, canBegin));
  const controlled = (body: Record<string, unknown>) => sessions.write("bridge", "owner", lease.controlSessionId, undefined,
    signal => controller.execute({ ...body, controlSessionId: lease.controlSessionId }, signal, "owner"));
  assert.equal(data(await controlled(begin)).state, "uploading");
  await controlled({ action: "adb.install.chunk", requestId: "apk", offset: 0, data: "YQ==" });
  assert.equal(data(await controlled({ action: "adb.install.commit", requestId: "apk" })).state, "installing");
  assert.equal(notifications, 1, "accepted upload and status reads must not publish a terminal notification");

  let finished = false;
  const ending = sessions.control("bridge", "owner", { action: "control.end", controlSessionId: lease.controlSessionId })
    .then(value => { finished = true; return value; });
  const next = { action: "control.begin", requestId: "second" };
  const attempting = sessions.control("bridge", "next-owner", next, undefined, canBegin);
  assert.equal(data(await controller.execute({ action: "adb.install.status", requestId: "apk" })).state, "installing");
  assert.equal(finished, false);
  assert.equal(data(await attempting).state, "busy");

  nativeInstall.resolve({ state: "failed", detail: "fixture result" });
  assert.equal(data(await ending).state, "ended");
  assert.equal(data(await sessions.control("bridge", "next-owner", next, undefined, canBegin)).state, "active");
  assert.equal(data(await controller.execute({ action: "adb.install.status", requestId: "apk" })).state, "failed");
  assert.equal(notifications, 2, "the install and session cleanup publish only one terminal change");
});

test("failed cleanup retains the aborted session and retries before admitting new writes", async t => {
  let attempts = 0;
  const released = deferred<void>();
  const sessions = new AndroidControlSessions(async () => {
    if (++attempts === 1) throw Error("Release not confirmed");
    await released.promise;
  });
  t.after(async () => { released.resolve(); await sessions.close(); });
  const lease = data(await sessions.control("surface", "owner", { action: "control.begin", requestId: "first" }));
  await assert.rejects(sessions.control("surface", "owner", { action: "control.end", controlSessionId: lease.controlSessionId }), /Release not confirmed/);

  let wrote = false;
  const next = sessions.write("surface", "next-owner", undefined, undefined, async () => { wrote = true; return ok("completed"); });
  assert.equal(attempts, 1);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(attempts, 2);
  assert.equal(wrote, false);
  released.resolve();
  assert.equal(data(await next).state, "completed");
});
