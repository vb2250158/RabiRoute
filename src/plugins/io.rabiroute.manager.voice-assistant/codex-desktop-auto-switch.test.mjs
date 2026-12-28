import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setImmediate } from 'node:timers/promises';
import test from 'node:test';
import { createCodexDesktopAutoSwitch } from './src/codex-desktop-auto-switch.mjs';
import { codexSubscriptionServices } from './src/codex-subscription-services.mjs';
import { createQuotaSnapshots } from './src/quota-snapshots.mjs';

const [current, first, second, third, spare, revision] = [...'abcdef'].map(c => c.repeat(64));
const now = Date.UTC(2031, 3, 9, 10);
const permit = () => {};
const window = (remainingPercent, durationMinutes = 300, reset = now + 60_000) => ({
  remainingPercent, durationMinutes, resetsAt: new Date(reset).toISOString(),
});
const main = (...windows) => [{ id: 'codex', name: null, windows }];
const quota = value => main(window(value));

test('a live check updates just that account preview and never consumes cached usage', async () => {
  const snapshots = createQuotaSnapshots({ now: () => now });
  const preview = key => snapshots.resolve(['codex', key], key, undefined, { preview: true });
  await snapshots.resolve(['codex', current], current, async () => ({ buckets: quota(0) }));
  await snapshots.resolve(['codex', first], first, async () => ({ buckets: quota(53) }));
  const service = codexSubscriptionServices({ snapshots,
    importedAccounts: async () => [{ id: current }, { id: first }],
    readQuota: async account => { assert.equal(account.id, current); return { buckets: quota(90) }; } });
  assert.deepEqual((await service.readLiveQuotaForSwitch(current)).buckets, quota(90));
  assert.deepEqual((await preview(current)).buckets, quota(90));
  assert.deepEqual((await preview(first)).buckets, quota(53));
});

async function fixture(t, currentQuota = quota(0)) {
  const home = await mkdtemp(join(tmpdir(), 'rabi-codex-auto-switch-'));
  const file = join(home, 'rule.json');
  const login = { currentId: current, currentRevision: revision, supported: true, busy: false };
  const ids = [current, first, second, third, spare];
  const live = new Map(ids.map(id => [id, id === current ? currentQuota : quota(80)]));
  const issues = new Map(), listeners = new Set();
  const reads = [], switches = [], steps = [], recoveries = [];
  const snapshot = { fixture: 'private-snapshot-do-not-persist' };
  const source = {
    quotaAccounts: async () => ids.map(id => ({ id, quotaIssue: issues.get(id) })),
    desktop: {
      status: async () => ({ ...login }),
      async switchAccount(change, authorize) {
        authorize();
        switches.push(change);
        steps.push('switch');
        Object.assign(login, { currentId: change.id, currentRevision: '1'.repeat(64) });
        return { ...login };
      },
    },
  };
  const service = codexSubscriptionServices({
    importedAccounts: source,
    async readQuota({ id }, signal) {
      reads.push(id);
      const result = live.get(id);
      if (result instanceof Error) throw result;
      return typeof result === 'function' ? result(signal) : result;
    },
  });
  const invalidate = service.invalidate;
  service.invalidate = () => { steps.push('invalidate'); invalidate(); };
  const host = {
    watchAccountQuota(callback) { listeners.add(callback); return () => listeners.delete(callback); },
    async captureAccountSwitch() { steps.push('capture'); return snapshot; },
    async recoverAccountSwitch(value, stillCurrent) {
      steps.push('recover');
      recoveries.push({ value, current: await stillCurrent() });
      return { resumed: 2, pending: 1 };
    },
  };
  let scheduler;
  t.after(async () => {
    await scheduler?.stop();
    await rm(home, { recursive: true, force: true });
  });
  async function restart(options = {}) {
    await scheduler?.stop();
    assert.equal(listeners.size, 0);
    scheduler = createCodexDesktopAutoSwitch({
      file, source, service, desktop: () => host, assertWritable: permit,
      signal: new AbortController().signal, readOnly: () => false, now: () => now, ...options,
    });
    await scheduler.start(fn => fn(), () => true);
    return scheduler;
  }
  const change = {
    expectedRevision: '0', expectedCurrentId: current, expectedCurrentRevision: revision,
    order: ids, targetIds: [first, second], enabled: true, confirmRestart: true, resume: false,
  };
  const enable = (edit = {}) => scheduler.settings({ ...change, ...edit }, permit);
  return { scheduler: await restart(), restart, enable, change, file, login, live, issues, listeners, source, host,
    reads, switches, steps, snapshot, recoveries };
}

test('a model-only grant cannot arm a Desktop target and a restored rule skips it in priority order', async t => {
  const f = await fixture(t);
  const quotaAccounts = f.source.quotaAccounts;
  const blocked = new Set([first]);
  f.source.quotaAccounts = async (preview, forDesktop) => {
    assert.equal(preview, true);
    assert.equal(forDesktop, true);
    return (await quotaAccounts()).map(account => ({ ...account, desktopLoginRequired: blocked.has(account.id) }));
  };
  await assert.rejects(f.enable(), /DESKTOP_CHANGED/);
  blocked.clear();
  await f.enable();
  blocked.add(first);
  const restored = await f.restart();
  await restored.check();
  assert.deepEqual(f.reads, [current, second, current]);
  assert.deepEqual(f.switches.map(change => change.id), [second]);
});

for (const [label, value] of [
  ['positive fractional balance', quota(0.01)],
  ['only an additional bucket is empty', [...quota(75), { id: 'extra', windows: [window(0)] }]],
  ['an expired time window', main(window(0, 300, now - 1))],
  ['no main quota data', []],
  ['access denied', Object.assign(Error('forbidden'), { status: 403, quotaIssue: 'access_denied' })],
  ['request throttling', Object.assign(Error('rate limited'), { status: 429, quotaIssue: 'rate_limited' })],
]) {
  test('no desktop change for ' + label, async t => {
    const f = await fixture(t, value);
    await f.enable({ resume: true });
    await f.scheduler.check();
    assert.ok(f.reads.includes(current));
    assert.deepEqual(f.switches, []);
    assert.deepEqual(f.steps, []);
  });
}

test('an existing rule with no threshold remains exhaustion-only after loading and saving', async t => {
  const f = await fixture(t, quota(0.01));
  assert.equal((await f.scheduler.settings()).thresholdPercent, 0);
  const saved = await f.enable();
  assert.equal(saved.thresholdPercent, 0);
  await f.scheduler.stop();
  const legacy = JSON.parse(await readFile(f.file, 'utf8'));
  delete legacy.thresholdPercent;
  await writeFile(f.file, JSON.stringify(legacy));
  const reopened = await f.restart();
  assert.equal((await reopened.settings()).thresholdPercent, 0);
  await reopened.check();
  assert.deepEqual(f.switches, []);
  f.live.set(current, quota(0));
  await reopened.check();
  assert.deepEqual(f.switches.map(change => change.id), [first]);
});

test('2% is inclusive on the source and exclusive on every target window in persisted priority order', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const f = await fixture(t, main(window(84), window(2, 10080)));
  const order = [spare, third, current, second, first];
  const saved = await f.enable({ order, targetIds: [first, second, third], thresholdPercent: 2 });
  assert.equal(saved.thresholdPercent, 2);
  // A client from before the threshold setting must not reset an active rule.
  const updated = await f.enable({ order, targetIds: saved.targetIds, expectedRevision: saved.revision });
  assert.equal(updated.thresholdPercent, 2);
  f.live.set(third, main(window(90), window(2, 10080)));
  f.live.set(second, quota(1.99));
  f.live.set(first, quota(2.01));
  const reopened = await f.restart();
  const rule = await reopened.settings();
  assert.equal(rule.thresholdPercent, 2);
  assert.deepEqual(rule.order, order);
  assert.deepEqual(rule.targetIds, [third, second, first]);
  await reopened.check();
  assert.deepEqual(f.reads, [current, third, second, first, current]);
  assert.deepEqual(f.switches.map(change => change.id), [first]);
  assert.equal((await reopened.settings()).thresholdPercent, 2);
});

test('fractional balances are compared to the threshold on both source reads without rounding', async t => {
  const f = await fixture(t, quota(2.01));
  await f.enable({ thresholdPercent: 2 });
  await f.scheduler.check();
  assert.deepEqual(f.reads, [current]);
  f.live.set(current, quota(1.99));
  f.live.set(first, () => { f.live.set(current, quota(2.01)); return quota(65); });
  await f.scheduler.check();
  assert.deepEqual(f.reads, [current, current, first, current]);
  assert.deepEqual(f.switches, []);
  const state = await f.scheduler.settings();
  assert.equal(state.enabled, true);
  assert.equal(state.remainingPercent, 2.01);
});

test('invalid thresholds leave saved bytes and revision unchanged, explicit zero clears the cutoff', async t => {
  const f = await fixture(t, quota(1));
  const saved = await f.enable({ thresholdPercent: 99, enabled: false, confirmRestart: false });
  assert.equal(saved.thresholdPercent, 99);
  const bytes = await readFile(f.file);
  for (const thresholdPercent of [-1, 100, 1.5, '2', null, true, NaN]) {
    await assert.rejects(f.enable({ expectedRevision: saved.revision, thresholdPercent }),
      { message: 'MODEL_SERVICE_CODEX_DESKTOP_INVALID' });
  }
  assert.deepEqual(await readFile(f.file), bytes);
  assert.equal((await f.scheduler.settings()).revision, saved.revision);
  const updated = await f.enable({ expectedRevision: saved.revision, thresholdPercent: 0 });
  assert.equal(updated.thresholdPercent, 0);
  await f.scheduler.check();
  assert.deepEqual(f.switches, []);
});

test('priorities survive restart, disabled settings do not activate, stale edits fail', async t => {
  const f = await fixture(t);
  const order = [second, spare, current, third, first];
  const targetIds = [second, first];
  const saved = await f.enable({ order, targetIds, enabled: false, confirmRestart: false });
  assert.match(saved.revision, /^[0-9a-f]{32}$/);
  await assert.rejects(f.enable(), { message: 'MODEL_SERVICE_CODEX_DESKTOP_CHANGED' });
  const reopened = await f.restart();
  await reopened.check();
  const actual = await reopened.settings();
  assert.equal(actual.enabled, false);
  assert.equal(actual.revision, saved.revision);
  assert.deepEqual(actual.order, order);
  assert.deepEqual(actual.targetIds, targetIds);
  assert.deepEqual(f.reads, []);
  assert.deepEqual(f.switches, []);
});

test('exhausted five-hour quota switches once, skips unavailable choices and obeys selected order', async t => {
  const f = await fixture(t, { plan: 'pro', buckets: main(window(0), window(85, 10080)) });
  f.live.set(third, quota(0));
  f.live.set(second, Error('offline'));
  await f.enable({ order: [spare, third, second, first, current], targetIds: [third, second, first] });
  await Promise.all([f.scheduler.check(), f.scheduler.check(), f.scheduler.check()]);
  assert.ok(f.reads.indexOf(third) > f.reads.indexOf(current));
  assert.ok(f.reads.indexOf(second) > f.reads.indexOf(third));
  assert.ok(f.reads.indexOf(first) > f.reads.indexOf(second));
  assert.ok(!f.reads.includes(spare));
  assert.deepEqual(f.switches, [{ id: first, expectedCurrentId: current, expectedCurrentRevision: revision, confirmRestart: true }]);
  assert.deepEqual(f.steps.filter(step => step !== 'invalidate'), ['switch']);
  assert.ok(f.steps.includes('invalidate'));
  assert.equal((await f.scheduler.settings()).enabled, false);
  f.live.set(first, quota(0));
  f.live.set(second, quota(60));
  await f.scheduler.check();
  const reopened = await f.restart();
  await reopened.check();
  const state = await reopened.settings();
  assert.equal(state.enabled, false);
  assert.equal(state.status, 'switched');
  assert.equal(state.targetId, first);
  assert.equal(f.switches.length, 1);
});

test('weekly exhaustion captures and resumes interrupted work only once, without persisting the snapshot', async t => {
  const f = await fixture(t, main(window(72), window(0, 10080)));
  await f.enable({ resume: true });
  await f.scheduler.check();
  assert.deepEqual(f.steps.filter(step => step !== 'invalidate'), ['capture', 'switch', 'recover']);
  assert.deepEqual(f.recoveries, [{ value: f.snapshot, current: true }]);
  const state = await f.scheduler.settings();
  assert.equal(state.resumed, 2);
  assert.equal(state.pending, 1);
  assert.ok(!(await readFile(f.file, 'utf8')).includes(f.snapshot.fixture));
  await (await f.restart()).check();
  assert.equal(f.recoveries.length, 1);
});

test('a failed or expired target cannot cause a restart when no selected account has confirmed quota', async t => {
  const f = await fixture(t);
  f.live.set(first, main(window(100, 300, now - 1)));
  f.live.set(second, quota(0));
  await f.enable({ resume: true });
  await f.scheduler.check();
  assert.equal((await f.scheduler.settings()).status, 'target_unavailable');
  assert.deepEqual(f.steps, []);
});

test('a sign-in revoked after saving is skipped without sending a request for that account', async t => {
  const f = await fixture(t);
  f.live.set(current, () => { f.issues.set(first, 'refresh_revoked'); return quota(0); });
  await f.enable();
  await f.scheduler.check();
  assert.ok(!f.reads.includes(first));
  assert.deepEqual(f.switches.map(item => item.id), [second]);
});

test('a rule requires current permission and the confirmed login revision', async t => {
  const f = await fixture(t);
  await assert.rejects(f.scheduler.settings(f.change, () => { throw Error('MODEL_SERVICE_ACCESS_DENIED'); }),
    { message: 'MODEL_SERVICE_ACCESS_DENIED' });
  f.login.currentRevision = '7'.repeat(64);
  await assert.rejects(f.enable(), { message: 'MODEL_SERVICE_CODEX_DESKTOP_CHANGED' });
  assert.equal((await f.scheduler.settings()).enabled, false);
  assert.deepEqual(f.reads, []);
  assert.deepEqual(f.switches, []);
});

test('disabling while a quota request is pending cancels the scheduled switch, even for a late success', async t => {
  const f = await fixture(t);
  const entered = Promise.withResolvers(), release = Promise.withResolvers();
  f.live.set(first, () => { entered.resolve(); return release.promise; });
  const saved = await f.enable({ resume: true });
  const checking = f.scheduler.check();
  await Promise.race([entered.promise, checking.then(() => assert.fail('No target lookup'))]);
  try {
    await f.enable({ enabled: false, confirmRestart: false, expectedRevision: saved.revision });
  } finally { release.resolve(quota(90)); }
  await checking;
  assert.equal((await f.scheduler.settings()).enabled, false);
  assert.deepEqual(f.switches, []);
  assert.deepEqual(f.recoveries, []);
});

test('events coalesce, recheck quota, and cannot wake a retired scheduler', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const f = await fixture(t, quota(3));
  await f.enable();
  assert.equal(f.listeners.size, 1);
  const [onUpdate] = f.listeners;
  t.mock.timers.tick(250);
  await setImmediate();
  assert.deepEqual(f.reads, [current]);
  onUpdate();
  onUpdate();
  assert.equal((await f.scheduler.settings()).lastEventAt, now);
  t.mock.timers.tick(14_999);
  await setImmediate();
  assert.deepEqual(f.reads, [current]);
  t.mock.timers.tick(1);
  await setImmediate();
  assert.deepEqual(f.reads, [current, current]);
  assert.deepEqual(f.switches, []);
  await f.scheduler.stop();
  assert.equal(f.listeners.size, 0);
  onUpdate();
  t.mock.timers.tick(600_000);
  await setImmediate();
  assert.equal(f.reads.length, 2);
});

test('a fresh positive source reading after choosing a target cancels the restart', async t => {
  const f = await fixture(t);
  f.live.set(first, () => { f.live.set(current, quota(98)); return quota(80); });
  await f.enable({ resume: true });
  await f.scheduler.check();
  assert.deepEqual(f.reads, [current, first, current]);
  assert.deepEqual(f.steps, []);
  const state = await f.scheduler.settings();
  assert.equal(state.remainingPercent, 98);
  assert.equal(state.enabled, true);
});

test('a changed desktop sign-in during target verification cannot authorize a switch', async t => {
  const f = await fixture(t);
  f.live.set(first, () => {
    Object.assign(f.login, { currentId: third, currentRevision: '9'.repeat(64) });
    return quota(50);
  });
  await f.enable({ resume: true });
  await f.scheduler.check();
  await f.scheduler.check();
  assert.deepEqual(f.steps, []);
  const state = await f.scheduler.settings();
  assert.equal(state.status, 'source_changed');
  assert.equal(state.enabled, false);
});

test('closed Desktop keeps the rule armed and never attempts an unattended cold start', async t => {
  for (const resume of [true, false]) {
    const f = await fixture(t);
    f.host.captureAccountSwitch = async () => { throw Error('no desktop'); };
    f.host.accountSwitchReady = async () => false;
    await f.enable({ resume });
    await f.scheduler.check();
    const state = await f.scheduler.settings();
    assert.equal(state.enabled, true);
    assert.equal(state.status, 'waiting');
    assert.deepEqual(f.switches, []);
  }
});

test('an unconfirmed restart consumes the rule before delivery and never retries another target', async t => {
  const f = await fixture(t);
  let persisted;
  f.source.desktop.switchAccount = async change => {
    f.switches.push(change);
    persisted = JSON.parse(await readFile(f.file, 'utf8'));
    throw Error('MODEL_SERVICE_CODEX_DESKTOP_UNCONFIRMED');
  };
  await f.enable({ resume: true });
  await f.scheduler.check();
  assert.equal(persisted.enabled, false);
  assert.equal(persisted.status, 'switching');
  assert.equal(persisted.targetId, first);
  const reopened = await f.restart();
  await reopened.check();
  assert.equal((await reopened.settings()).status, 'unconfirmed');
  assert.deepEqual(f.switches.map(change => change.id), [first]);
  assert.deepEqual(f.recoveries, []);
});

test('a rejected transport after a successful login blocks automatic task recovery', async t => {
  const f = await fixture(t);
  const switchAccount = f.source.desktop.switchAccount;
  f.source.desktop.switchAccount = async (...args) => {
    const result = await switchAccount(...args);
    f.login.verification = { transport: 'rejected', modelResponded: false };
    return result;
  };
  await f.enable({ resume: true });
  await f.scheduler.check();
  assert.equal(f.switches.length, 1);
  assert.deepEqual(f.recoveries, []);
  assert.equal((await f.scheduler.settings()).status, 'unconfirmed');
});

test('a read-only activation ignores persisted rules until a writable activation takes over', async t => {
  const f = await fixture(t, quota(55));
  await f.enable();
  await f.scheduler.check();
  f.reads.length = 0;
  f.live.set(current, quota(0));
  const preview = await f.restart({ readOnly: () => true });
  await preview.check();
  assert.equal(f.listeners.size, 0);
  assert.deepEqual(f.reads, []);
  assert.deepEqual(f.switches, []);
  const reopened = await f.restart();
  await reopened.check();
  assert.deepEqual(f.switches.map(change => change.id), [first]);
});
