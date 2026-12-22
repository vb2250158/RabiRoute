import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { refreshWorkBuddyAuthorization } from './workbuddy-oauth.mjs';

const valid = account => Boolean(account?.accessToken && (!account.expiresAt || account.expiresAt > Date.now()));
const key = account => createHash('sha256').update(JSON.stringify([account.id, account.enterpriseId || ''])).digest('hex');
const same = (a, b) => a.id === b.id && a.enterpriseId === b.enterpriseId && a.domain === b.domain;
const unavailable = 'MODEL_SERVICE_SUBSCRIPTION_MANAGEMENT_UNAVAILABLE';

// A version 1 snapshot follows the original desktop import. The first explicit
// edit pins the local roster, including an intentionally empty selection.
export function createOwnedWorkBuddyAuthorization({ source, snapshotFile, protect, unprotect, assertWritable,
  lifecycleSignal, refresh = refreshWorkBuddyAuthorization }) {
  let store, tail = Promise.resolve(), retryAt = 0;
  const writable = () => Boolean(snapshotFile && !lifecycleSignal?.aborted && assertWritable());
  function exclusive(operation) {
    const result = tail.then(operation);
    tail = result.catch(() => {});
    return result;
  }
  function legacy(account) {
    return { accounts: account ? [account] : [], selected: account ? key(account) : null, managed: false };
  }
  async function load() {
    if (store) return store;
    if (!snapshotFile) return legacy();
    try {
      const envelope = JSON.parse(await readFile(snapshotFile, 'utf8'));
      const decoded = JSON.parse(unprotect(envelope.encrypted));
      if (envelope.version === 1 && decoded?.id && decoded.accessToken) return store = legacy(decoded);
      if (envelope.version === 2 && Array.isArray(decoded?.accounts) &&
        decoded.accounts.every(a => a?.id && a.accessToken) &&
        (decoded.selected === null || decoded.accounts.some(a => key(a) === decoded.selected)))
        return store = { ...decoded, managed: true };
      throw Error(unavailable);
    } catch (error) {
      if (error.code === 'ENOENT') return store = legacy();
      throw Error(unavailable);
    }
  }
  async function persist(next, authorize = () => {}) {
    authorize();
    if (!writable()) throw Error(unavailable);
    const pending = snapshotFile + '.' + randomUUID() + '.tmp';
    const encrypted = protect(JSON.stringify(next.managed ? next : next.accounts[0]));
    try {
      await mkdir(dirname(snapshotFile), { recursive: true });
      await writeFile(pending, JSON.stringify({ version: next.managed ? 2 : 1, encrypted }), { mode: 0o600, flag: 'wx' });
      authorize();
      if (!writable()) throw Error(unavailable);
      await rename(pending, snapshotFile);
      store = next;
    } finally { await rm(pending, { force: true }); }
  }
  async function resolve(rejected) {
    let state = await load();
    let active = state.accounts.find(a => key(a) === state.selected);
    if (!state.managed && source) {
      const desktop = await source().catch(() => undefined);
      if (desktop && (!active || !same(desktop, active) || desktop.updatedAt > active.updatedAt ||
        (desktop.updatedAt === active.updatedAt && desktop.expiresAt > active.expiresAt))) {
        state = legacy(desktop);
        if (writable()) await persist(state);
        active = desktop;
      }
    }
    if (!active || (rejected && !same(rejected, active))) return;
    const denied = rejected && rejected.accessToken === active.accessToken;
    if ((denied || (active.expiresAt && active.expiresAt <= Date.now() + 60_000)) && active.refreshToken &&
      (!active.refreshExpiresAt || active.refreshExpiresAt > Date.now()) && writable() && retryAt <= Date.now()) {
      const signal = AbortSignal.any([AbortSignal.timeout(15_000), lifecycleSignal].filter(Boolean));
      let renewed;
      try { renewed = await refresh(active, signal); } catch { retryAt = Date.now() + 60_000; }
      if (renewed) {
        await persist({ ...state, accounts: state.accounts.map(a => a === active ? renewed : a) });
        active = renewed;
        retryAt = denied ? Date.now() + 60_000 : 0;
      }
    }
    if (!valid(active) || rejected?.accessToken === active.accessToken) return;
    const { id, accessToken, domain, enterpriseId } = active;
    return { id, accessToken, domain, enterpriseId };
  }
  function roster(state) {
    return { writable: writable(), available: [], accounts: state.accounts.map(a => ({
      id: key(a), username: a.username || null, active: key(a) === state.selected, authorizationRequired: !valid(a),
    })) };
  }
  const read = rejected => exclusive(() => resolve(rejected));
  read.roster = () => exclusive(async () => roster(await load()));
  read.saveLogin = (grant, authorize, expectedId) => exclusive(async () => {
    authorize();
    if (!grant?.id || !valid(grant)) throw Error('MODEL_SERVICE_SUBSCRIPTION_SIGNIN_REQUIRED');
    const state = await load();
    const id = key(grant);
    if (expectedId && (expectedId !== id || !state.accounts.some(a => key(a) === id)))
      throw Error('MODEL_SERVICE_SUBSCRIPTION_ACCOUNT_MISMATCH');
    const accounts = [...state.accounts.filter(a => key(a) !== id), grant];
    await persist({ accounts, managed: true, selected: id }, authorize);
    retryAt = 0;
    return { id, username: grant.username || null };
  });
  read.update = (action, id, authorize) => exclusive(async () => {
    authorize();
    const state = await load();
    if (!state.accounts.some(a => key(a) === id)) throw Error('MODEL_SERVICE_SUBSCRIPTION_ACCOUNT_NOT_FOUND');
    const next = action === 'remove'
      ? { accounts: state.accounts.filter(a => key(a) !== id), selected: state.selected === id ? null : state.selected }
      : { ...state, selected: id };
    await persist({ ...next, managed: true }, authorize);
    retryAt = 0;
    return roster(store);
  });
  return read;
}
