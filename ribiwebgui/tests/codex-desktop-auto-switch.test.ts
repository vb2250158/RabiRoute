import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { effectScope, ref } from "vue";
import { completedSource, moveAccount, orderedAccounts, useCodexDesktopAutoSwitch, type AutoSwitchRule } from "../src/components/codexDesktopAutoSwitch";
import type { QuotaAccount } from "../src/components/modelQuotaPresentation";
import { confirmDialogState, settleConfirmDialog } from "../src/components/ui/confirmDialog";

const a = "a".repeat(64), b = "b".repeat(64), c = "c".repeat(64), d = "d".repeat(64);
const identity = { applicationGenerationId: "generation", managerInstanceId: "manager" };
const currentRevision = "e".repeat(64);
const account = (id: string, remainingPercent = 60): QuotaAccount => ({
  number: 1, id, username: id[0] + "@example.test", plan: "Pro",
  buckets: [{ id: "codex", name: null, windows: [{ remainingPercent, durationMinutes: 300, resetsAt: null }] }],
});
function state(overrides: Partial<AutoSwitchRule> = {}) {
  return Response.json({ code: 0, data: {
    identity, revision: "0", currentId: a, currentRevision, supported: true, enabled: false,
    sourceId: null, targetId: null, targetIds: [], order: [a, b, c], resume: false, status: "off",
    checkedAt: null, remainingPercent: null, lastEventAt: null, ...overrides,
  } satisfies AutoSwitchRule });
}
function setup(t: TestContext, respond: (request: RequestInit) => Response | Promise<Response>,
  repair?: (request: RequestInit) => Response | Promise<Response>) {
  const calls: RequestInit[] = [];
  t.mock.method(globalThis, "fetch", async (path: string, init: RequestInit) => {
    if (repair && path === "/api/agent-adapters/codex-desktop-repair") return repair(init);
    assert.equal(path, "/api/model-services/codex-desktop-auto-switch");
    calls.push(init);
    return respond(init);
  });
  const scope = effectScope();
  const accounts = ref([account(a), account(b), account(c)]);
  const controller = scope.run(() => useCodexDesktopAutoSwitch(accounts, zh => zh))!;
  t.after(() => { settleConfirmDialog(false); scope.stop(); });
  assert.equal(calls.length, 0);
  return { ...controller, accounts, calls, scope };
}

test("merge saved order with the live roster without duplicates, anonymous or deleted accounts", () => {
  const rows = orderedAccounts([account(a), account(b), account(c), account(c), { number: 3, buckets: [] }], [c, d, c, a]);
  assert.deepEqual(rows.map(row => row.id), [c, a, b]);
});

test("only a newly observed handoff to the confirmed login invalidates the old source reading", async () => {
  const before: AutoSwitchRule = (await state({ enabled: true, sourceId: a, targetIds: [b] }).json()).data;
  const after: AutoSwitchRule = (await state({ status: "switched", currentId: b, sourceId: a, targetId: b }).json()).data;
  assert.equal(completedSource(before, after), a);
  assert.equal(completedSource(undefined, after), null);
  assert.equal(completedSource(after, after), null);
  assert.equal(completedSource(before, { ...after, status: "unconfirmed" }), null);
  assert.equal(completedSource(before, { ...after, currentId: a }), null);
  assert.equal(completedSource(before, { ...after, targetId: c, currentId: c }), null);
  assert.equal(completedSource(before, { ...after, identity: { ...identity, managerInstanceId: "next" } }), null);
});

test("dragging and arrow moves only rearrange search matches and ignore a stale drop", () => {
  const order = [a, b, c, d];
  assert.deepEqual(moveAccount(order, [a, c, d], a, d), [c, b, d, a]);
  assert.deepEqual(moveAccount(order, [a, c, d], c, a), [c, b, a, d]);
  assert.deepEqual(moveAccount(order, [a, b], b, c), order);
  assert.deepEqual(moveAccount(order, [b, a], a, b), order);
});

test("only explicitly selected candidates can be sent, in displayed order with opaque IDs and revision guards", async t => {
  const write = Promise.withResolvers<Response>();
  const ui = setup(t, init => init.method ? write.promise : state());
  await ui.refresh();
  assert.equal(await ui.save(true), false);
  assert.equal(ui.calls.length, 1);
  ui.selected.value.add(b);
  ui.selected.value.add(c);
  ui.order.value = [c, a, b];
  ui.resume.value = true;
  const saving = ui.save(true);
  assert.equal(await ui.save(true), false);
  assert.equal(ui.calls.length, 2);
  const request = ui.calls[1], headers = new Headers(request.headers);
  assert.equal(request.method, "POST");
  assert.equal(headers.get("x-rabiroute-expected-application-generation-id"), identity.applicationGenerationId);
  assert.equal(headers.get("x-rabiroute-expected-manager-instance-id"), identity.managerInstanceId);
  assert.deepEqual(JSON.parse(String(request.body)), {
    expectedCurrentId: a, expectedCurrentRevision: currentRevision, expectedRevision: "0",
    targetIds: [c, b], order: [c, a, b], resume: true, confirmRestart: true, enabled: true, thresholdPercent: 0,
  });
  write.resolve(state({ revision: "f".repeat(32), sourceId: a, targetId: c, targetIds: [c, b],
    order: [c, a, b], enabled: true, status: "watching", resume: true }));
  assert.equal(await saving, true);
  assert.equal(ui.rule.value?.enabled, true);
});

test("do not select the current, removed, exhausted, revoked or newly added account", async t => {
  const ui = setup(t, () => state({ targetIds: [a, b, c, b] }));
  ui.accounts.value = [account(a), account(b, 0), { ...account(c), authorizationRequired: true }, account(d)];
  await ui.refresh();
  assert.deepEqual(ui.targetIds.value, []);
  assert.equal(ui.canEnable.value, false);
  ui.accounts.value = [account(a), account(d)];
  assert.deepEqual(ui.targetIds.value, []);
  assert.equal(await ui.save(true), false);
  assert.equal(ui.calls.length, 1);
});

test("stale and unavailable quotas require a recheck, independent feature limits are not main quota", async t => {
  const ui = setup(t, () => state({ targetIds: [b, c, d] }));
  const extra = { ...account(d, 0).buckets[0], id: "extra" };
  ui.accounts.value = [account(a), { ...account(b, 0), stale: true }, { ...account(c), unavailable: true },
    { ...account(d), buckets: [extra, ...account(d).buckets] }];
  await ui.refresh();
  assert.deepEqual(ui.rows.value.map(row => row.status), ["remaining", "stale", "failed", "remaining"]);
  assert.deepEqual(ui.targetIds.value, [b, c, d]);
  assert.equal(ui.canEnable.value, true);
});

test("missing source and removed target never prevent disabling a saved rule", async t => {
  const ui = setup(t, init => state({ enabled: !init.method, supported: false, sourceId: a,
    targetIds: init.method ? [] : [b], order: init.method ? [c] : [a, b, c], currentId: null, currentRevision: null }));
  ui.accounts.value = [account(c)];
  await ui.refresh();
  assert.equal(await ui.save(true), false);
  assert.equal(await ui.save(false), true);
  assert.deepEqual(JSON.parse(String(ui.calls[1].body)), {
    enabled: false, targetIds: [], order: [c], resume: false, expectedRevision: "0", thresholdPercent: 0,
    expectedCurrentId: null, expectedCurrentRevision: null, confirmRestart: false,
  });
});

test("save just the order while off, retaining a selected preference without arming it", async t => {
  const ui = setup(t, init => state(init.method ? { order: [c, b, a], targetIds: [b] } : {}));
  await ui.refresh();
  ui.order.value = [c, b, a];
  ui.selected.value.add(b);
  assert.equal(await ui.save(false), true);
  const body = JSON.parse(String(ui.calls[1].body));
  assert.equal(body.enabled, false);
  assert.equal(body.confirmRestart, false);
  assert.deepEqual(body.targetIds, [b]);
  assert.deepEqual(body.order, [c, b, a]);
});

test("2% is inclusive for the source, exclusive for targets and keeps fractions and fallback order", async t => {
  const ui = setup(t, init => state({ thresholdPercent: 2, targetIds: init.method ? [d, c] : [b, d, c],
    order: [a, b, d, c], sourceId: a, enabled: !!init.method, resume: true }));
  const weekly = { ...account(a, 2).buckets[0].windows[0], durationMinutes: 10080 };
  const source = account(a, 70);
  source.buckets[0].windows.push(weekly);
  ui.accounts.value = [source, account(b, 2), account(c, 2.01), account(d, 100)];
  await ui.refresh();
  assert.equal(ui.thresholdPercent.value, 2);
  assert.equal(ui.mayRestart.value, true);
  assert.deepEqual(ui.targetIds.value, [d, c]);
  ui.thresholdInput.value = "1";
  assert.equal(ui.mayRestart.value, false);
  assert.deepEqual(ui.targetIds.value, [b, d, c]);
  ui.thresholdInput.value = "2";
  assert.equal(await ui.save(true), true);
  const body = JSON.parse(String(ui.calls[1].body));
  assert.equal(body.thresholdPercent, 2);
  assert.equal(body.resume, true);
  assert.deepEqual(body.targetIds, [d, c]);
  assert.deepEqual(body.order, [a, b, d, c]);
});

test("legacy settings mean zero, only whole 0–99 values are accepted for edits and order-only writes", async t => {
  const ui = setup(t, init => state({ targetIds: [b], thresholdPercent: init.method ? 99 : undefined }));
  ui.accounts.value = [account(a, 0.01), account(b, 100), account(c, 99)];
  await ui.refresh();
  assert.equal(ui.thresholdPercent.value, 0);
  assert.equal(ui.mayRestart.value, false);
  for (const input of ["", " ", "-1", "0.5", "100", "2e1", "NaN"]) {
    ui.thresholdInput.value = input;
    assert.equal(ui.thresholdPercent.value, null);
    assert.equal(await ui.save(true), false);
    assert.equal(await ui.save(false), false);
  }
  assert.equal(ui.calls.length, 1);
  ui.thresholdInput.value = "99";
  assert.equal(ui.rows.value[2].eligible, false);
  assert.equal(ui.mayRestart.value, true);
  assert.equal(await ui.save(false), true);
  assert.equal(JSON.parse(String(ui.calls[1].body)).thresholdPercent, 99);
});

test("a stale or unrelated quota is not a current low reading, while a matching live check can warn", async t => {
  let active = false;
  const ui = setup(t, () => state({ thresholdPercent: 2, enabled: true, checkedAt: 123,
    remainingPercent: 1.9, sourceId: active ? a : c }));
  ui.accounts.value = [{ ...account(a, 0), stale: true }, account(b), account(c)];
  await ui.refresh();
  assert.equal(ui.mayRestart.value, false);
  active = true;
  await ui.refresh(true);
  assert.equal(ui.mayRestart.value, true);
});

test("a mismatched threshold cannot confirm a normal or lost write and does not replay", async t => {
  let lost = false;
  const ui = setup(t, init => {
    if (init.method && lost) throw Error("receipt lost");
    return state({ targetIds: [b], sourceId: a, enabled: true, thresholdPercent: lost ? undefined : 3 });
  });
  await ui.refresh();
  for (lost of [false, true]) {
    ui.thresholdInput.value = "2";
    assert.equal(await ui.save(true), false);
    assert.match(ui.error.value, /不一致/);
  }
  assert.deepEqual(ui.calls.map(call => call.method || "GET"), ["GET", "POST", "POST", "GET"]);
});

test("readback must reject malformed thresholds from the service", async t => {
  let value = -1;
  const ui = setup(t, () => state({ thresholdPercent: value }));
  for (value of [-1, 2.5, 100]) {
    await ui.refresh();
    assert.equal(ui.rule.value, undefined);
    assert.equal(await ui.save(false), false);
  }
  assert.equal(ui.calls.length, 3);
});

test("switching and unlisted source each prevent activation", async t => {
  let signedIn = false;
  const ui = setup(t, () => state({ currentId: signedIn ? a : d, targetIds: [b], status: signedIn ? "switching" : "off" }));
  await ui.refresh();
  assert.equal(ui.canEnable.value, false);
  signedIn = true;
  await ui.refresh();
  assert.equal(await ui.save(false), false);
  assert.equal(await ui.save(true), false);
  assert.equal(ui.calls.length, 2);
});

test("a concurrent login change re-reads once and never retries a write", async t => {
  let changed = false;
  const ui = setup(t, init => {
    if (!init.method) return state({ currentId: changed ? b : a, targetIds: [b] });
    changed = true;
    return Response.json({ message: "MODEL_SERVICE_CODEX_DESKTOP_CHANGED" }, { status: 409 });
  });
  await ui.refresh();
  assert.equal(await ui.save(true), false);
  assert.match(ui.error.value, /已变化/);
  assert.equal(ui.source.value?.id, b);
  assert.deepEqual(ui.targetIds.value, []);
  assert.deepEqual(ui.calls.map(call => call.method || "GET"), ["GET", "POST", "GET"]);
});

test("a dropped response is reconciled by readback and a replacement Manager cannot confirm it", async t => {
  let changed = false, replaced = false;
  const ui = setup(t, init => {
    if (init.method) { changed = true; throw Error("offline"); }
    return state({ enabled: changed, sourceId: a, targetIds: [b], identity: replaced ? { ...identity, managerInstanceId: "new" } : identity });
  });
  await ui.refresh();
  assert.equal(await ui.save(true), true);
  replaced = true;
  assert.equal(await ui.save(true), false);
  assert.match(ui.error.value, /不一致/);
  assert.deepEqual(ui.calls.map(call => call.method || "GET"), ["GET", "POST", "GET", "POST", "GET"]);
});

test("unsupported or malformed responses do not expose server messages or offer writes", async t => {
  let old = true;
  const ui = setup(t, () => old ? Response.json({ message: "private" }, { status: 404 }) : Response.json({ code: 0, data: {} }));
  await ui.refresh();
  assert.match(ui.error.value, /更新/);
  old = false;
  await ui.refresh();
  assert.doesNotMatch(ui.error.value, /private/);
  assert.equal(await ui.save(false), false);
  assert.equal(ui.calls.length, 2);
});

test("an older refresh cannot overwrite a newer sign-in or outlive disposal", async t => {
  const slow = Promise.withResolvers<Response>();
  let first = true;
  const ui = setup(t, () => first ? slow.promise : state({ currentId: c }));
  const request = ui.refresh();
  first = false;
  await ui.refresh();
  slow.resolve(state());
  await request;
  assert.equal(ui.source.value?.id, c);
  ui.scope.stop();
  await ui.refresh();
  assert.equal(ui.calls.length, 2);
});

test("focus refresh updates the current login but retains the user's draft and never selects that login", async t => {
  let updated = false;
  const ui = setup(t, () => state(updated
    ? { currentId: b, status: "switched", sourceId: a, targetId: b, recoveryReady: true, resumed: 1 }
    : { enabled: true, sourceId: a, targetIds: [b], status: "watching" }));
  await ui.refresh();
  ui.order.value = [c, b, a];
  ui.selected.value.add(c);
  ui.resume.value = true;
  updated = true;
  await ui.refresh(true);
  assert.equal(ui.source.value?.id, b);
  assert.equal(ui.rule.value?.enabled, false);
  assert.equal(ui.rule.value?.resumed, 1);
  assert.deepEqual(ui.order.value, [c, b, a]);
  assert.deepEqual(ui.targetIds.value, [c]);
  assert.equal(ui.resume.value, true);
  await ui.refresh(false);
  assert.deepEqual(ui.order.value, [a, b, c]);
  assert.equal(ui.resume.value, false);
});

test("a failed refresh cannot arm a stale rule or lose edits, and changing Managers clears the draft", async t => {
  let fail = false, replacement = false;
  const ui = setup(t, () => {
    if (fail) throw Error("offline");
    return state({ identity: replacement ? { ...identity, managerInstanceId: "next" } : identity });
  });
  await ui.refresh();
  ui.order.value = [c, b, a];
  ui.selected.value.add(c);
  fail = true;
  await ui.refresh(true);
  assert.equal(await ui.save(true), false);
  fail = false;
  await ui.refresh(true);
  assert.deepEqual(ui.order.value, [c, b, a]);
  assert.deepEqual(ui.targetIds.value, [c]);
  replacement = true;
  await ui.refresh(true);
  assert.deepEqual(ui.order.value, [a, b, c]);
  assert.deepEqual(ui.targetIds.value, []);
});

test("reopening during a slow refresh immediately discards edits and ignores the canceled read even after the new one", async t => {
  const old = Promise.withResolvers<Response>(), fresh = Promise.withResolvers<Response>();
  let reads = 0;
  const ui = setup(t, () => {
    if (++reads === 1) return state({ resume: true, targetIds: [b] });
    return reads === 2 ? old.promise : fresh.promise;
  });
  await ui.refresh();
  ui.resume.value = false;
  ui.selected.value.add(c);
  ui.order.value = [c, b, a];
  const pending = ui.refresh(true);
  const reopening = ui.refresh();
  assert.equal(ui.calls[1].signal?.aborted, true);
  assert.deepEqual(ui.order.value, [a, b, c]);
  assert.deepEqual(ui.targetIds.value, [b]);
  assert.equal(ui.resume.value, true);
  assert.equal(ui.canEnable.value, false);
  fresh.resolve(state({ order: [b, a, c], targetIds: [c], resume: true }));
  await reopening;
  old.resolve(state({ currentId: c, order: [c, b, a], targetIds: [b], resume: false }));
  await pending;
  assert.equal(ui.source.value?.id, a);
  assert.deepEqual(ui.order.value, [b, a, c]);
  assert.deepEqual(ui.targetIds.value, [c]);
  assert.equal(ui.resume.value, true);
  assert.equal(ui.canEnable.value, true);
  assert.equal(ui.calls.length, 3);
});

const offerId = "deadbeef-0102-4f13-a400-122456789abc";
const offer = () => Response.json({ code: 0, data: { id: offerId, restartRequired: true, version: "1.2.3" } });
const open = () => true;
test("no repair prompt or repair API when unsupported, connected or resume is off", async t => {
  let ready: boolean | undefined;
  const ui = setup(t, () => state({ recoveryReady: ready, resume: ready !== false }));
  for (ready of [undefined, true, false]) {
    await ui.refresh();
    assert.equal(await ui.repair(open), false);
    assert.equal(confirmDialogState.open, false);
  }
  assert.equal(ui.calls.length, 3);
});

test("repair requires explicit immediate restart consent and a still-active local view", async t => {
  const requests: RequestInit[] = [];
  const ui = setup(t, () => state({ recoveryReady: false, resume: true }), init => { requests.push(init); return offer(); });
  await ui.refresh();
  assert.equal(confirmDialogState.open, false);
  let active = true;
  const canceled = ui.repair(open);
  assert.match(confirmDialogState.options!.message, /立即重启 Codex/);
  assert.match(confirmDialogState.options!.message, /任务会中断/);
  assert.deepEqual(requests, []);
  assert.equal(await ui.repair(open), false);
  assert.equal(await ui.save(false), false);
  settleConfirmDialog(false);
  assert.equal(await canceled, false);
  const leaving = ui.repair(() => active);
  active = false;
  settleConfirmDialog(true);
  assert.equal(await leaving, false);
  assert.deepEqual(requests, []);
});

test("one local repair offer and one restart, including a missing receipt, preserve unsaved edits", async t => {
  let ready = false;
  const requests: RequestInit[] = [];
  const ui = setup(t, () => state({ recoveryReady: ready }), init => {
    requests.push(init);
    if (!init.method) return offer();
    ready = true;
    throw Error("dropped receipt");
  });
  await ui.refresh();
  ui.resume.value = true;
  ui.order.value = [b, c, a];
  ui.thresholdInput.value = "2";
  ui.selected.value.add(c);
  const action = ui.repair(open);
  settleConfirmDialog(true);
  assert.equal(await action, true);
  assert.deepEqual(requests.map(request => request.method ?? "GET"), ["GET", "POST"]);
  assert.deepEqual(JSON.parse(String(requests[1].body)), { id: offerId, install: true, restart: true });
  assert.deepEqual(ui.calls.map(request => request.method ?? "GET"), ["GET", "GET"]);
  assert.equal(ui.rule.value?.recoveryReady, true);
  assert.equal(ui.error.value, "");
  assert.deepEqual(ui.order.value, [b, c, a]);
  assert.deepEqual(ui.targetIds.value, [c]);
  assert.equal(ui.thresholdPercent.value, 2);
  assert.equal(ui.resume.value, true);
});

test("missing and expired offers, and unconfirmed repair status, cannot silently claim connection", async t => {
  let available = false;
  const requests: RequestInit[] = [];
  const ui = setup(t, () => state({ recoveryReady: false, resume: true }), init => {
    requests.push(init);
    if (!available) return Response.json({ code: 0, data: null });
    if (!init.method) return offer();
    return Response.json({ code: -1, message: "private" }, { status: 409 });
  });
  await ui.refresh();
  const unavailable = ui.repair(open);
  settleConfirmDialog(true);
  assert.equal(await unavailable, false);
  assert.match(ui.error.value, /无法安装/);
  available = true;
  const expired = ui.repair(open);
  settleConfirmDialog(true);
  await expired;
  assert.deepEqual(requests.map(request => request.method ?? "GET"), ["GET", "GET", "POST"]);
  assert.equal(ui.rule.value?.recoveryReady, false);
  assert.match(ui.error.value, /尚未确认/);
  assert.doesNotMatch(ui.error.value, /private/);
});
