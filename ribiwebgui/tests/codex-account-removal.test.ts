import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { effectScope } from "vue";
import { useCodexAccountRemoval } from "../src/components/codexAccountRemoval";
import { confirmDialogState, settleConfirmDialog } from "../src/components/ui/confirmDialog";

const path = "/api/model-services/codex-subscription-accounts";
const identity = { applicationGenerationId: "generation", managerInstanceId: "manager" };
const target = { id: "a".repeat(64), username: "alias@example.com", authorizationRequired: true, number: 1, buckets: [] };
const other = { ...target, id: "b".repeat(64), number: 2 };
const roster = (accounts: typeof target[], writable = true, live = identity) =>
  Response.json({ code: 0, data: { identity: live, accounts, writable, available: [] } });

function setup(t: TestContext, respond: (index: number) => Response | Promise<Response>) {
  const calls: { url: string; init: RequestInit }[] = [];
  const removed: string[] = [];
  const scope = effectScope();
  let allowed = true;
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    return respond(calls.length);
  });
  const controller = scope.run(() => useCodexAccountRemoval(() => allowed, id => removed.push(id), zh => zh))!;
  t.after(() => { scope.stop(); settleConfirmDialog(false); });
  return { ...controller, calls, removed, leave: () => { allowed = false; }, dispose: () => scope.stop() };
}

const next = () => new Promise<void>(resolve => setImmediate(resolve));

test("deletion confirms the live account, locks other actions, and removes only the selected ID", async t => {
  const receipt = Promise.withResolvers<Response>();
  const ui = setup(t, i => i === 1 ? roster([other, target]) : receipt.promise);
  const task = ui.remove(target);
  await next();
  assert.equal(confirmDialogState.options?.tone, "danger");
  assert.ok(confirmDialogState.options?.message.includes(target.username));
  assert.equal(ui.calls.length, 1);
  assert.equal(ui.calls[0].url, path);
  settleConfirmDialog(true);
  await next();
  await ui.remove(other);
  assert.equal(ui.removing.value, target.id);
  assert.equal(ui.calls.length, 2);
  const { url, init } = ui.calls[1];
  assert.equal(url, path + "/" + target.id);
  assert.equal(init.method, "DELETE");
  assert.equal(init.body, undefined);
  const headers = new Headers(init.headers);
  assert.equal(headers.get("x-rabiroute-expected-application-generation-id"), identity.applicationGenerationId);
  assert.equal(headers.get("x-rabiroute-expected-manager-instance-id"), identity.managerInstanceId);
  assert.deepEqual(ui.removed, []);
  receipt.resolve(roster([other]));
  await task;
  assert.deepEqual(ui.removed, [target.id]);
  assert.equal(ui.removing.value, undefined);
});

for (const state of ["cancel", "readonly", "leave", "unmount", "missing"] as const) {
  test("no write on " + state, async t => {
    const ui = setup(t, () => roster(state === "missing" ? [other] : [target], state !== "readonly"));
    const task = ui.remove(target);
    await next();
    if (state === "leave") ui.leave();
    if (state === "unmount") ui.dispose();
    if (state === "readonly" || state === "missing") assert.equal(confirmDialogState.open, false);
    settleConfirmDialog(state !== "cancel");
    await task;
    assert.deepEqual(ui.calls.map(c => c.init.method ?? "GET"), ["GET"]);
    assert.deepEqual(ui.removed, state === "missing" ? [target.id] : []);
  });
}

for (const state of ["gone", "retained", "changed manager", "denied"] as const) {
  test("a missing deletion receipt never replays the write: " + state, async t => {
    const ui = setup(t, i => {
      if (i === 1) return roster([target]);
      if (i === 2) {
        if (state === "denied") return Response.json({ message: "MODEL_SERVICE_ACCESS_DENIED" }, { status: 403 });
        throw Error("connection closed");
      }
      return roster(state === "retained" ? [target] : [], true,
        state === "changed manager" ? { ...identity, managerInstanceId: "replacement" } : identity);
    });
    const task = ui.remove(target);
    await next();
    settleConfirmDialog(true);
    await task;
    assert.deepEqual(ui.calls.map(c => c.init.method ?? "GET"),
      state === "denied" ? ["GET", "DELETE"] : ["GET", "DELETE", "GET"]);
    assert.deepEqual(ui.removed, state === "gone" ? [target.id] : []);
    assert.equal(ui.removalNotice.value?.type, state === "gone" ? "success" : state === "denied" ? "error" : "warning");
  });
}
