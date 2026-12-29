import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { effectScope, nextTick, ref } from "vue";
import { useCodexDesktopAccount } from "../src/components/codexDesktopAccount";
import type { QuotaAccount } from "../src/components/modelQuotaPresentation";
import { confirmDialogState, settleConfirmDialog } from "../src/components/ui/confirmDialog";

const first = "a".repeat(64);
const target = { id: "b".repeat(64), username: "second@example.com", number: 2, buckets: [] };
const identity = { applicationGenerationId: "generation", managerInstanceId: "manager" };
const revision = "e".repeat(64);
const state = (currentId: string | null, changes = {}) => Response.json({
  code: 0, data: { currentId, currentRevision: revision, busy: false, identity, supported: true, ...changes },
});
const main = (remainingPercent: number): QuotaAccount => ({
  ...target, buckets: [{ id: "codex", name: null, windows: [{ remainingPercent, durationMinutes: 10080, resetsAt: null }] }],
});
const settle = () => new Promise<void>(resolve => setImmediate(resolve));

async function setup(t: TestContext, respond: (request: RequestInit) => Response | Promise<Response>, roster?: QuotaAccount[]) {
  const calls: RequestInit[] = [];
  t.mock.method(globalThis, "fetch", async (path: string, init: RequestInit) => {
    assert.equal(path, "/api/model-services/codex-desktop-account");
    calls.push(init);
    return respond(init);
  });
  const scope = effectScope();
  const enabled = ref(false);
  const accounts = roster && ref(roster);
  const controller = scope.run(() => useCodexDesktopAccount(enabled, zh => zh, accounts))!;
  t.after(() => {
    settleConfirmDialog(false);
    scope.stop();
  });
  assert.equal(calls.length, 0);
  enabled.value = true;
  await settle();
  return { ...controller, enabled, calls, accounts };
}

test("the first desktop read recovers from a timeout without enabling a switch before the reply", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const reply = Promise.withResolvers<Response>();
  let initial = true;
  const { desktop, requestSwitch, calls, authorization } = await setup(t, () => {
    if (!initial) return reply.promise;
    initial = false;
    throw new DOMException("timeout", "TimeoutError");
  }, [target]);
  assert.match(desktop.value!.message, /正在读取/);
  assert.ok(!desktop.value?.supported);
  assert.equal(calls.length, 1);
  t.mock.timers.tick(750);
  await settle();
  await requestSwitch(target);
  requestSwitch({ ...target, desktopLoginRequired: true });
  assert.equal(authorization.value, undefined);
  assert.equal(confirmDialogState.open, false);
  reply.resolve(state(first));
  await settle();
  assert.equal(desktop.value?.supported, true);
  assert.equal(desktop.value?.currentId, first);
  assert.equal(desktop.value?.error, false);
  assert.deepEqual(calls.map(c => c.method ?? "GET"), ["GET", "GET"]);
});

test("transient failures retry once and manual recheck restores the action", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let recovered = false;
  const { desktop, calls, refreshDesktop } = await setup(t, () => {
    if (recovered) return state(first);
    throw new TypeError("network offline");
  });
  t.mock.timers.tick(750);
  await settle();
  t.mock.timers.tick(60_000);
  await settle();
  assert.equal(calls.length, 2);
  assert.equal(desktop.value?.error, true);
  assert.ok(!desktop.value?.supported);
  assert.match(desktop.value!.message, /无法连接账号服务/);
  assert.doesNotMatch(desktop.value!.message, /登录文件/);
  recovered = true;
  await refreshDesktop();
  assert.equal(desktop.value?.supported, true);
  assert.equal(desktop.value?.error, false);
  assert.deepEqual(calls.map(c => c.method ?? "GET"), ["GET", "GET", "GET"]);
});

test("desktop read diagnoses admission, version and local capability failures without retry", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let response = state(first);
  const { desktop, enabled, calls } = await setup(t, () => response);
  for (const [next, expected] of [
    [new Response(null, { status: 403 }), /权限/],
    [new Response(null, { status: 404 }), /更新服务/],
    [state(null, { supported: false }), /不支持切换/],
    [Response.json({ code: -1, message: "MODEL_SERVICE_CODEX_DESKTOP_UNAVAILABLE" }, { status: 503 }), /登录文件/],
    [Response.json({ code: 0 }), /未能读取/],
  ] as const) {
    enabled.value = false;
    await nextTick();
    const count = calls.length;
    response = next;
    enabled.value = true;
    await settle();
    t.mock.timers.tick(10_000);
    await settle();
    assert.equal(calls.length, count + 1);
    assert.match(desktop.value!.message, expected);
    assert.equal(desktop.value!.error, true);
    assert.ok(!desktop.value!.supported);
  }
});

test("leaving or refreshing the view supersedes queued and in-flight desktop retries", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const stale = Promise.withResolvers<Response>();
  const replies = [new Response(null, { status: 503 }), new Response(null, { status: 504 }), stale.promise, state(first)];
  const { desktop, enabled, calls, refreshDesktop } = await setup(t, () => replies.shift()!);
  enabled.value = false;
  await nextTick();
  enabled.value = true;
  await settle();
  t.mock.timers.tick(750);
  await settle();
  assert.equal(calls.length, 3);
  assert.ok(calls[0].signal?.aborted);
  await refreshDesktop();
  assert.ok(calls[2].signal?.aborted);
  stale.resolve(state(target.id));
  await settle();
  assert.equal(desktop.value?.currentId, first);
  assert.equal(desktop.value?.error, false);
  assert.deepEqual(calls.map(c => c.method ?? "GET"), ["GET", "GET", "GET", "GET"]);
});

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
  assert.deepEqual(JSON.parse(String(calls[1].body)), { id: target.id, expectedCurrentId: first, expectedCurrentRevision: revision, confirmRestart: true });
  const headers = new Headers(calls[1].headers);
  assert.equal(headers.get("x-rabiroute-expected-application-generation-id"), identity.applicationGenerationId);
  assert.equal(headers.get("x-rabiroute-expected-manager-instance-id"), identity.managerInstanceId);
  write.resolve(state(target.id));
  await confirmed;
  assert.equal(desktop.value?.currentId, target.id);
  assert.equal(desktop.value?.busy, false);
  assert.match(desktop.value!.message, /连接尚未确认/);
  assert.doesNotMatch(desktop.value!.message, /已连接|已响应|已继续/);
});

test("authorizing a synced account checks the same account again and waits for a separate restart confirmation", async t => {
  const synced = { ...main(42), desktopLoginRequired: true };
  const { requestSwitch, authorization, authorized, accounts, calls } = await setup(t,
    req => state(req.method ? synced.id : first), [synced]);
  requestSwitch(synced);
  assert.equal(authorization.value?.id, synced.id);
  assert.equal(confirmDialogState.open, false);
  await authorized(first, () => assert.fail("wrong account"));
  const resume = authorized(synced.id, async () => {
    accounts!.value = [{ ...main(90), id: first }, main(0)];
    return true;
  });
  await settle();
  assert.equal(authorization.value, undefined);
  assert.match(confirmDialogState.options!.message, /剩余 0%/);
  assert.ok(confirmDialogState.options!.message.includes(target.username));
  assert.equal(calls.filter(c => c.method).length, 0);
  settleConfirmDialog(false);
  await resume;
  await authorized(synced.id, () => assert.fail("already consumed"));
  assert.equal(calls.filter(c => c.method).length, 0);
  const direct = requestSwitch(accounts!.value[1]!);
  settleConfirmDialog(true);
  await direct;
  assert.deepEqual(calls.filter(c => c.method).map(c => JSON.parse(String(c.body)).id), [synced.id]);
});

test("switch authorization cannot survive a closed view, a changed login or an unverified target", async t => {
  const renew = { ...main(50), authorizationRequired: true };
  let current = first;
  const { requestSwitch, authorization, authorized, accounts, desktop, enabled, calls } =
    await setup(t, () => state(current), [renew]);
  requestSwitch(renew);
  enabled.value = false;
  await nextTick();
  assert.equal(authorization.value, undefined);
  enabled.value = true;
  await settle();
  await authorized(renew.id, () => assert.fail("closed"));
  for (const outcome of ["failed", "missing", "still needs login", "changed"]) {
    accounts!.value = [renew];
    requestSwitch(renew);
    await authorized(renew.id, async () => {
      if (outcome === "changed") current = "c".repeat(64);
      accounts!.value = outcome === "missing" ? [] : outcome === "still needs login" ? [renew] : [main(50)];
      return outcome !== "failed";
    });
    assert.equal(desktop.value?.error, true, outcome);
    assert.equal(confirmDialogState.open, false);
    assert.equal(calls.filter(c => c.method).length, 0);
  }
});

test("signing in from the account list targets the chosen ID even before a test or after reordering", async t => {
  const chosen = main(85);
  const other = { ...chosen, id: "c".repeat(64), number: 3 };
  const { switchDesktop, accounts, calls } = await setup(t, req => state(req.method ? chosen.id : first), [other, chosen]);
  const action = switchDesktop(accounts!.value[1]!);
  assert.ok(confirmDialogState.open);
  accounts!.value = [chosen, other];
  settleConfirmDialog(true);
  await action;
  const writes = calls.filter(req => req.method === "POST");
  assert.equal(writes.length, 1);
  assert.equal(JSON.parse(String(writes[0]!.body)).id, chosen.id);
});

test("one confirmation includes only relevant quota risks and warns when the source is unlisted", async t => {
  const { switchDesktop, calls } = await setup(t, () => state(null));
  const extra = { ...main(0).buckets[0], id: "extra" };
  for (const [account, expected] of [
    [main(0), /剩余 0%/], [{ ...main(60), stale: true }, /记录已过期/],
    [{ ...main(0), unavailable: true }, /读取失败/], [target, /暂无 Codex 主额度/],
    [{ ...target, buckets: [extra] }, /暂无 Codex 主额度/],
  ] satisfies [QuotaAccount, RegExp][]) {
    const result = switchDesktop(account);
    const { message, confirmText } = confirmDialogState.options!;
    assert.match(message, expected);
    assert.match(message, /未收录/);
    assert.match(message, /任务可能中断/);
    assert.match(confirmText!, /仍要/);
    settleConfirmDialog(false);
    await result;
  }
  const result = switchDesktop({ ...main(99), buckets: [extra, ...main(99).buckets] });
  assert.doesNotMatch(confirmDialogState.options!.message, /额度|0%/);
  assert.equal(confirmDialogState.options!.confirmText, "切换并重启");
  settleConfirmDialog(false);
  await result;
  assert.equal(calls.length, 1);
});

test("an identical refresh during confirmation does not cancel the switch", async t => {
  const read = Promise.withResolvers<Response>();
  let initial = true;
  const { switchDesktop, refreshDesktop, calls } = await setup(t, request => {
    if (request.method) return state(target.id);
    if (!initial) return read.promise;
    initial = false;
    return state(first);
  });
  const refresh = refreshDesktop();
  const action = switchDesktop(main(96));
  read.resolve(state(first));
  await refresh;
  settleConfirmDialog(true);
  await action;
  assert.deepEqual(calls.map(c => c.method ?? "GET"), ["GET", "GET", "POST"]);
});

test("changed current login, Manager or capability requires new confirmation even for unlisted accounts", async t => {
  let next = state(null);
  const { switchDesktop, refreshDesktop, desktop, calls } = await setup(t, () => next);
  for (const [response, expected] of [
    [state(null, { currentRevision: "f".repeat(64) }), /登录已变化/],
    [state(first), /登录已变化/],
    [state(null, { identity: { ...identity, managerInstanceId: "new" } }), /服务已重启/],
    [state(null, { supported: false }), /不支持切换/],
    [state(null, { currentRevision: undefined }), /更新账号服务/],
    [state(null, { busy: true }), /正在切换/],
  ] as const) {
    const action = switchDesktop(target);
    assert.ok(confirmDialogState.open);
    next = response;
    await refreshDesktop();
    settleConfirmDialog(true);
    await action;
    assert.match(desktop.value!.message, expected);
    next = state(null);
    await refreshDesktop();
  }
  assert.equal(calls.filter(c => c.method === "POST").length, 0);
});

test("quota refresh may replace the selected row but must not conceal new risks", async t => {
  const { switchDesktop, desktop, accounts, calls } = await setup(t, c => state(c.method ? target.id : first), [main(32)]);
  const firstTry = switchDesktop(main(32));
  accounts!.value = [main(0)];
  settleConfirmDialog(true);
  await firstTry;
  assert.match(desktop.value!.message, /额度状态已变化/);
  const secondTry = switchDesktop(main(0));
  accounts!.value = [];
  settleConfirmDialog(true);
  await secondTry;
  assert.match(desktop.value!.message, /移除/);
  const thirdTry = switchDesktop(main(50));
  accounts!.value = [main(51)];
  settleConfirmDialog(true);
  await thirdTry;
  assert.deepEqual(calls.map(c => c.method ?? "GET"), ["GET", "POST"]);
});

test("a successful switch unlocks immediately and observes transport, model response and task progress", async t => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 10 });
  const results = [
    state(first),
    state(target.id, { verification: { transport: "pending", modelResponded: false } }),
    state(target.id, { verification: { transport: "websocket", modelResponded: false, previousTasks: 2, resumedTasks: 1 } }),
    state(target.id, { verification: { transport: "websocket", modelResponded: true, previousTasks: 2, resumedTasks: 2 } }),
  ];
  const { switchDesktop, desktop, calls } = await setup(t, () => results.shift()!);
  const action = switchDesktop(main(62));
  settleConfirmDialog(true);
  await action;
  assert.equal(desktop.value?.busy, false);
  assert.match(desktop.value!.message, /已切换.*正在检查连接/);
  t.mock.timers.tick(3000);
  await settle();
  assert.match(desktop.value!.message, /WebSocket 已连接.*尚未收到模型响应.*1\/2/);
  t.mock.timers.tick(3000);
  await settle();
  assert.match(desktop.value!.message, /WebSocket 已连接.*模型已响应.*2\/2/);
  assert.equal(desktop.value!.error, false);
  t.mock.timers.tick(60_000);
  assert.deepEqual(calls.map(c => c.method ?? "GET"), ["GET", "POST", "GET", "GET"]);
});

test("observations stop on view close, timeout and definitive rejection, without POST", async t => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 100 });
  let transport = "pending";
  const { refreshDesktop, desktop, enabled, calls } = await setup(t, () => state(first, { verification: { transport, modelResponded: false } }));
  t.mock.timers.tick(35_001);
  await settle();
  assert.match(desktop.value!.message, /连接尚未确认/);
  assert.equal(desktop.value!.error, true);
  transport = "rejected";
  await refreshDesktop();
  assert.match(desktop.value!.message, /验证未通过/);
  t.mock.timers.tick(6000);
  await settle();
  assert.equal(calls.length, 2);
  transport = "http";
  await refreshDesktop();
  assert.match(desktop.value!.message, /HTTP/);
  assert.doesNotMatch(desktop.value!.message, /WebSocket/);
  enabled.value = false;
  await nextTick();
  t.mock.timers.tick(10_000);
  assert.equal(calls.length, 3);
  assert.equal(calls.some(c => c.method === "POST"), false);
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

test("a lost receipt can recover matching login evidence after the switch finishes, without replay", async t => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 100 });
  const reads = [
    state(first), state(first, { busy: true }),
    state(target.id, { verification: { transport: "websocket", modelResponded: true } }),
  ];
  const { desktop, switchDesktop, calls } = await setup(t, async request => {
    if (request.method) throw new TypeError("connection lost");
    return reads.shift()!;
  });
  const action = switchDesktop(main(73));
  settleConfirmDialog(true);
  await action;
  assert.equal(desktop.value!.busy, true);
  t.mock.timers.tick(2500);
  await settle();
  assert.match(desktop.value!.message, /已核对本地登录.*WebSocket 已连接.*模型已响应/);
  assert.doesNotMatch(desktop.value!.message, /已重启|已切换到|已继续/);
  assert.equal(desktop.value!.error, false);
  assert.deepEqual(calls.map(c => c.method ?? "GET"), ["GET", "POST", "GET", "GET"]);
});

test("another Manager's read-back cannot confirm an uncertain restart", async t => {
  let submitted = false;
  const { desktop, switchDesktop } = await setup(t, async request => {
    if (request.method) {
      submitted = true;
      throw new TypeError("connection lost");
    }
    return !submitted ? state(first) : state(target.id, {
      identity: { ...identity, managerInstanceId: "other" },
      verification: { transport: "websocket", modelResponded: true },
    });
  });
  const action = switchDesktop(target);
  settleConfirmDialog(true);
  await action;
  assert.match(desktop.value!.message, /打开 Codex 核对/);
  assert.doesNotMatch(desktop.value!.message, /已核对|已连接/);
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
    const response = Response.json({ code: -1, message: code }, { status: code.endsWith("UNAVAILABLE") || code.endsWith("PROXY_REQUIRED") ? 503 : 409 });
    response.json = async () => ({ code: -1, message: "操作失败，详情见日志" });
    return response;
  });
  for (const [reason, message] of [
    ["MODEL_SERVICE_CODEX_DESKTOP_ROLLED_BACK", /已恢复原登录/],
    ["MODEL_SERVICE_CODEX_REFRESH_UNAVAILABLE", /暂时无法续期/],
    ["MODEL_SERVICE_CODEX_PROXY_REQUIRED", /代理和绕过设置/],
    ["MODEL_SERVICE_CODEX_PROXY_UNAVAILABLE", /检查代理服务/],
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
  assert.equal(calls.filter(call => call.method === "POST").length, 5);
});
