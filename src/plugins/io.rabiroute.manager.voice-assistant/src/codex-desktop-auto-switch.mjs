import { randomBytes } from 'node:crypto';
import { readFile, rename, rm, writeFile } from 'node:fs/promises';

const revision = () => randomBytes(16).toString('hex');
const error = code => Error('MODEL_SERVICE_CODEX_DESKTOP_' + code);
const id = value => typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);
const ids = list => Array.isArray(list) && list.length <= 128 && list.every(id) && new Set(list).size === list.length;
const empty = () => ({
  revision: '0', enabled: false, sourceId: null, targetId: null, order: [], targetIds: [], resume: true,
  status: 'off', checkedAt: null, lastEventAt: null, remainingPercent: null, thresholdPercent: 0
});

function validate(value) {
  if (value?.thresholdPercent !== undefined &&
      (!Number.isInteger(value.thresholdPercent) || value.thresholdPercent < 0 || value.thresholdPercent > 99))
    throw error('INVALID');
  if (!ids(value?.order) || !ids(value.targetIds) || typeof value.resume !== 'boolean' ||
      typeof value.enabled !== 'boolean' || (value.enabled && !value.targetIds.length) ||
      value.targetIds.some(key => !value.order.includes(key))) throw error('INVALID');
}

// Do not round a fractional balance down or substitute a model-specific limit.
// A reset in the past (including one crossed during handoff) invalidates evidence.
function quota(payload, at) {
  const buckets = Array.isArray(payload) ? payload : payload?.buckets;
  const primary = Array.isArray(buckets) && buckets.filter(bucket => bucket?.id === 'codex');
  const windows = primary?.length === 1 && primary[0].windows;
  if (!Array.isArray(windows) || !windows.length ||
      new Set(windows.map(row => row?.durationMinutes)).size !== windows.length ||
      windows.some(row => ![300,10080].includes(row?.durationMinutes) ||
        !Number.isFinite(row.remainingPercent) || row.remainingPercent < 0 || row.remainingPercent > 100 ||
        typeof row.resetsAt !== 'string' || !(Date.parse(row.resetsAt) > at))) throw error('UNAVAILABLE');
  return { remaining: Math.min(...windows.map(row => row.remainingPercent)),
    until: Math.min(...windows.map(row => Date.parse(row.resetsAt))) };
}

export function createCodexDesktopAutoSwitch({ file, source, service, desktop, assertWritable,
  readOnly = () => false, signal, now = Date.now }) {
  let rule, loading, run, accepting, stopped = false, flight, timer, deadline, unwatch, binding;
  let writes = Promise.resolve(), lastProbe = 0;
  const active = () => !stopped && !signal.aborted && !readOnly() && accepting?.();
  const guard = () => { assertWritable(); if (!active()) throw error('UNAVAILABLE'); };
  const serialize = operation => {
    const result = writes.then(operation);
    writes = result.catch(() => {});
    return result;
  };

  async function load() {
    let saved;
    try { saved = JSON.parse(await readFile(file, 'utf8')); }
    catch (e) { if (e.code === 'ENOENT') return empty(); throw error('UNAVAILABLE'); }
    validate(saved);
    if (saved.version !== 1 || !/^[0-9a-f]{32}$/.test(saved.revision) ||
        (saved.enabled && (!id(saved.sourceId) || saved.targetIds.includes(saved.sourceId) ||
          saved.status !== 'watching'))) throw error('INVALID');
    const result = empty();
    for (const key of [...Object.keys(result), 'resumed', 'pending']) {
      if (Object.hasOwn(saved, key)) result[key] = saved[key];
    }
    // A restart cannot tell us whether an accepted operation was delivered.
    if (result.status === 'switching') result.status = 'unconfirmed';
    return result;
  }
  const ready = () => loading ??= load().then(value => { rule = value; });
  async function save(value, authorize = guard) {
    const next = { ...value, revision: revision() };
    const temp = file + '.' + next.revision + '.tmp';
    authorize();
    try {
      await writeFile(temp, JSON.stringify({ version: 1, ...next }), { flag: 'wx', mode: 0o600, flush: true });
      authorize();
      await rename(temp, file);
    } catch (e) {
      await rm(temp, { force: true }).catch(() => {});
      throw e;
    }
    rule = next;
    maintain();
  }

  function cancel() {
    clearTimeout(timer);
    timer = deadline = undefined;
    unwatch?.();
    binding = unwatch = undefined;
  }
  function schedule(ms) {
    if (!run || stopped || signal.aborted || readOnly() || !rule?.enabled) return;
    const due = now() + ms;
    if (timer && deadline <= due) return;
    clearTimeout(timer);
    deadline = due;
    // event-driven-allow: Coalesce Desktop events. A bounded fallback also covers missed WAL events and sleep.
    timer = setTimeout(() => {
      timer = deadline = undefined;
      void check().catch(() => {});
    }, ms);
    timer.unref?.();
  }
  function maintain() {
    if (!rule?.enabled || !run || stopped || signal.aborted || readOnly()) return cancel();
    const adapter = desktop?.();
    if (adapter !== binding || !unwatch) {
      cancel();
      try {
        binding = adapter;
        unwatch = adapter?.watchAccountQuota?.(() => {
          if (!rule.enabled || binding !== adapter || stopped || signal.aborted) return;
          rule.lastEventAt = now();
          const interval = rule.status === 'waiting' ? 300_000 :
            rule.remainingPercent > rule.thresholdPercent + 5 || rule.remainingPercent <= rule.thresholdPercent ? 60_000 : 15_000;
          schedule(Math.max(750, lastProbe + interval - now()));
        });
      } catch { binding = undefined; }
    }
    schedule(rule.remainingPercent !== null && rule.remainingPercent <= rule.thresholdPercent + 5 ? 60_000 : 300_000);
  }
  function start(accepted, live) {
    if (run || stopped || signal.aborted) return;
    run = accepted;
    accepting = live;
    return ready().then(() => { maintain(); schedule(1500); }).catch(() => {});
  }
  function stop() {
    stopped = true;
    cancel();
    return Promise.allSettled([flight, writes]);
  }
  signal.addEventListener('abort', stop, { once: true });

  function describe(state) {
    const adapter = desktop?.();
    return { ...rule, currentId: state.currentId ?? null, currentRevision: state.currentRevision ?? null,
      supported: !!(state.supported && adapter?.watchAccountQuota && adapter.captureAccountSwitch &&
        adapter.recoverAccountSwitch && active()) };
  }

  async function settings(change, authorize = () => {}) {
    await ready();
    const report = async state => {
      const adapter = desktop?.();
      let recoveryReady = false;
      try { recoveryReady = active() && await adapter?.accountRecoveryReady?.() === true; }
      catch { /* A disconnected Desktop cannot accept a follow-up. */ }
      return { ...describe(state), recoveryReady };
    };
    if (!change) return report(await source.desktop.status());
    return serialize(async () => {
      const checkWrite = () => { guard(); authorize(); };
      checkWrite();
      if (rule.status === 'switching') throw error('BUSY');
      if (rule.revision !== change.expectedRevision) throw error('CHANGED');
      validate(change);
      const state = await source.desktop.status();
      if (change.enabled) {
        if (state.busy) throw error('BUSY');
        if (!describe(state).supported) throw error('UNAVAILABLE');
        if (!id(state.currentId) || state.currentId !== change.expectedCurrentId ||
            !state.currentRevision || state.currentRevision !== change.expectedCurrentRevision) throw error('CHANGED');
        if (change.confirmRestart !== true || change.targetIds.includes(state.currentId)) throw error('INVALID');
        const accounts = new Map((await source.quotaAccounts(true, true)).map(account => [account.id, account]));
        if (!accounts.has(state.currentId) ||
            change.targetIds.some(key => !accounts.has(key) || accounts.get(key).quotaIssue ||
              accounts.get(key).desktopLoginRequired)) throw error('CHANGED');
      }
      const targetIds = change.order.filter(key => change.targetIds.includes(key));
      await save({ ...empty(), enabled: change.enabled, order: [...change.order], targetIds, resume: change.resume,
        thresholdPercent: change.thresholdPercent ?? rule.thresholdPercent,
        sourceId: change.enabled ? state.currentId : null, targetId: targetIds[0] ?? null,
        status: change.enabled ? 'watching' : 'off' }, checkWrite);
      schedule(250);
      return report(state);
    });
  }

  async function loginChanged(currentId) {
    await ready();
    return serialize(async () => {
      if (rule.enabled && currentId !== rule.sourceId)
        await save({ ...rule, enabled: false, status: 'source_changed' });
    });
  }

  async function handoff(original, state, adapter, target, snapshot, until) {
    const ticket = await serialize(async () => {
      if (rule !== original || !active() || now() >= until) return;
      // Consume the permission before exit. Neither a timeout nor a crash can
      // cause a second restart, a different destination or a replayed command.
      await save({ ...rule, enabled: false, status: 'switching', targetId: target });
      return rule;
    });
    if (!ticket) return;
    let status = 'unconfirmed', outcome;
    const authorize = () => {
      guard();
      if (rule !== ticket || desktop?.() !== adapter || now() >= until) throw error('CHANGED');
    };
    try {
      authorize();
      const result = await source.desktop.switchAccount({ id: target, expectedCurrentId: state.currentId,
        expectedCurrentRevision: state.currentRevision, confirmRestart: true }, authorize)
        .finally(() => service.invalidate());
      const current = async () => {
        if (!active() || rule !== ticket || desktop?.() !== adapter) return false;
        const next = await source.desktop.status();
        return !!(active() && rule === ticket && !next.busy && next.supported &&
          result.currentId === target && result.currentRevision && next.currentId === target &&
          next.currentRevision === result.currentRevision && next.verification?.transport !== 'rejected');
      };
      if (await current()) {
        status = 'switched';
        if (ticket.resume) {
          const recovery = await adapter.recoverAccountSwitch(snapshot, current);
          if (!await current()) status = 'unconfirmed';
          else outcome = { resumed: recovery.resumed, pending: recovery.pending };
        }
      }
    } catch (e) {
      status = /_ROLLED_BACK$|_EXIT_FAILED$|_CHANGED$|_SIGNIN_REQUIRED$/.test(e.message) ? 'failed' : 'unconfirmed';
    } finally {
      await serialize(async () => {
        if (rule !== ticket) return;
        try { await save({ ...ticket, ...outcome, status }); }
        catch { ticket.status = 'unconfirmed'; }
      });
    }
  }

  async function inspect() {
    const original = rule;
    const valid = () => active() && rule === original && rule.enabled;
    if (!valid()) return;
    const adapter = desktop?.();
    const read = async key => {
      if (!valid()) throw error('CHANGED');
      return quota(await service.readLiveQuotaForSwitch(key, signal), now());
    };
    original.status = 'checking';
    lastProbe = now();
    try {
      const state = await source.desktop.status();
      if (!valid()) return;
      if (!state.supported || state.busy || !state.currentRevision || !describe(state).supported) throw error('UNAVAILABLE');
      if (state.currentId !== original.sourceId) return await loginChanged(state.currentId);
      const balance = await read(state.currentId);
      if (!valid()) return;
      original.checkedAt = now();
      original.remainingPercent = balance.remaining;
      if (balance.remaining > original.thresholdPercent) { original.status = 'watching'; return; }
      let target, available;
      for (const key of original.targetIds) {
        if (!valid() || now() >= balance.until) throw error('CHANGED');
        const result = await read(key).catch(() => undefined);
        if (result?.remaining > original.thresholdPercent) { target = key; available = result; break; }
      }
      if (!valid()) return;
      if (!target) { original.status = 'target_unavailable'; return; }
      const confirmed = await read(state.currentId);
      if (!valid()) return;
      original.checkedAt = now();
      original.remainingPercent = confirmed.remaining;
      if (confirmed.remaining > original.thresholdPercent) { original.status = 'watching'; return; }
      const latest = await source.desktop.status();
      if (!valid()) return;
      if (!latest.supported || latest.busy || latest.currentRevision !== state.currentRevision ||
          latest.currentId !== state.currentId || adapter !== desktop?.()) throw error('CHANGED');
      if (!original.resume && adapter.accountSwitchReady && !await adapter.accountSwitchReady()) throw error('UNAVAILABLE');
      const snapshot = original.resume ? await adapter.captureAccountSwitch() : undefined;
      if (original.resume && !snapshot) throw error('UNAVAILABLE');
      const until = Math.min(balance.until, confirmed.until, available.until, original.checkedAt + 60_000);
      if (!valid() || until <= now()) throw error('CHANGED');
      await handoff(original, state, adapter, target, snapshot, until);
    } catch {
      if (rule === original) {
        original.status = 'waiting';
        original.remainingPercent = null;
        clearTimeout(timer);
        timer = deadline = undefined;
      }
    }
  }

  async function check() {
    await ready();
    if (flight) return flight;
    if (!rule.enabled || !active()) { maintain(); return; }
    clearTimeout(timer);
    timer = deadline = undefined;
    flight = Promise.resolve().then(() => run(inspect)).finally(() => { flight = undefined; maintain(); });
    return flight;
  }
  return { start, stop, settings, check, loginChanged };
}
