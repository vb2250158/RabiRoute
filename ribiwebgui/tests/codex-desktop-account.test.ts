import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { effectScope, nextTick, ref } from "vue";
import { useCodexDesktopAccount } from "../src/components/codexDesktopAccount";
import { confirmDialogState, settleConfirmDialog } from "../src/components/ui/confirmDialog";

const first = "a".repeat(64);
const target = { id: "b".repeat(64), username: "second@example.com", number: 2, buckets: [] };
const identity = { applicationGenerationId: "generation", managerInstanceId: "manager" };
const state = (currentId: string | null, busy = false) => Response.json({
  code: 0, data: { currentId, busy, identity, supported: true },
});
const settle = () => new Promise<void>(resolve => setImmediate(resolve));

async function setup(t: TestContext, respond: (request: RequestInit) => Response | Promise<Response>) {
  const calls: RequestInit[] = [];
  t.mock.method(globalThis, "fetch", async (path: string, init: RequestInit) => {
    assert.equal(path, "/api/model-services/codex-desktop-account");
    calls.push(init);
    return respond(init);
  });
  const scope = effectScope();
  const enabled = ref(false);
  const controller = scope.run(() => useCodexDesktopAccount(enabled, zh => zh))!;
  t.after(() => {
    settleConfirmDialog(false);
    scope.stop();
  });
  assert.equal(calls.length, 0);
  enabled.value = true;
  await settle();
  return { ...controller, enabled, calls };
}

test("desktop switch is explicitly confirmed, bound to the displayed account and applied only once", async t => {
  const write = Promise.withResolvers<Response>();
  const { desktop, switchDesktop, calls } = await setup(t, request => request.method ? write.promise : state(first));
  assert.equal(desktop.value?.currentId, first);
  await switchDesktop({ ...target, id: first });
  await switchDesktop({ ...target, authorizationRequired: true });
  assert.equal(confirmDialogState.open, false);
  const cancel = switchDesktop(target);
  assert.ok(confirmDialogState.options?.message.includes(target.username));
  settleConfirmDialog(false);
  await cancel;
  assert.equal(calls.length, 1);
  const confirmed = switchDesktop({ ...target, stale: true });
  settleConfirmDialog(true);
  await nextTick();
  assert.equal(desktop.value?.busy, true);
  await switchDesktop(target);
  assert.equal(calls.length, 2);
  assert.equal(calls[1].method, "POST");
  assert.deepEqual(JSON.parse(String(calls[1].body)), { id: target.id, expectedCurrentId: first, confirmRestart: true });
  const headers = new Headers(calls[1].headers);
  assert.equal(headers.get("x-rabiroute-expected-application-generation-id"), identity.applicationGenerationId);
  assert.equal(headers.get("x-rabiroute-expected-manager-instance-id"), identity.managerInstanceId);
  write.resolve(state(target.id));
  await confirmed;
  assert.equal(desktop.value?.currentId, target.id);
  assert.equal(desktop.value?.busy, false);
});

test("an uncertain restart reads back the account without a second write or a success claim", async t => {
  let current: string | null = null;
  const { desktop, switchDesktop, calls } = await setup(t, async request => {
    if (!request.method) return state(current);
    current = target.id;
    throw new Error("untrusted response");
  });
  const result = switchDesktop(target);
  settleConfirmDialog(true);
  await result;
  assert.deepEqual(calls.map(c => c.method ?? "GET"), ["GET", "POST", "GET"]);
  assert.equal(JSON.parse(String(calls[1].body)).expectedCurrentId, null);
  assert.equal(desktop.value?.currentId, target.id);
  assert.match(desktop.value!.message, /打开 Codex 核对/);
});

test("expired credentials prompt sign-in for the chosen account without changing the active one", async t => {
  const { desktop, switchDesktop } = await setup(t, request => request.method
    ? Response.json({ code: -1, message: "MODEL_SERVICE_SUBSCRIPTION_SIGNIN_REQUIRED" }, { status: 409 }) : state(first));
  const result = switchDesktop(target);
  settleConfirmDialog(true);
  await result;
  assert.equal(desktop.value?.currentId, first);
  assert.equal(desktop.value?.retryLogin, target.id);
});

test("leaving the local Codex view invalidates an open confirmation", async t => {
  const { desktop, switchDesktop, calls, enabled } = await setup(t, () => state(first));
  const result = switchDesktop(target);
  enabled.value = false;
  await nextTick();
  settleConfirmDialog(true);
  await result;
  assert.equal(calls.length, 1);
  assert.equal(desktop.value, undefined);
});

test("localized errors preserve desktop recovery instructions and never replay a switch", async t => {
  let code = "MODEL_SERVICE_CODEX_DESKTOP_ROLLED_BACK";
  const { desktop, switchDesktop, calls, refreshDesktop } = await setup(t, request => {
    if (!request.method) return state(first);
    const response = Response.json({ code: -1, message: code }, { status: code.endsWith("UNAVAILABLE") ? 503 : 409 });
    response.json = async () => ({ code: -1, message: "操作失败，详情见日志" });
    return response;
  });
  for (const [reason, message] of [
    ["MODEL_SERVICE_CODEX_DESKTOP_ROLLED_BACK", /已恢复原登录/],
    ["MODEL_SERVICE_CODEX_REFRESH_UNAVAILABLE", /暂时无法续期/],
    ["MODEL_SERVICE_SUBSCRIPTION_SIGNIN_REQUIRED", /重新登录目标账号/],
  ] as const) {
    code = reason;
    const result = switchDesktop(target);
    settleConfirmDialog(true);
    await result;
    assert.match(desktop.value!.message, message);
    assert.equal(desktop.value?.retryLogin, reason.endsWith("SIGNIN_REQUIRED") ? target.id : undefined);
    assert.equal(desktop.value?.currentId, first);
    await refreshDesktop();
    assert.equal(desktop.value?.error, false);
  }
  assert.equal(calls.filter(call => call.method === "POST").length, 3);
});
