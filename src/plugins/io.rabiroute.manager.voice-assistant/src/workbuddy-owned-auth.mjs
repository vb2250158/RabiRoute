import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { refreshWorkBuddyAuthorization } from './workbuddy-oauth.mjs';
import { workBuddyAccountKey as key } from './workbuddy-desktop-auth.mjs';

const mismatch = 'MODEL_SERVICE_SUBSCRIPTION_ACCOUNT_MISMATCH';
const currentProfile = profiles => profiles.find(p => p.region === 'cn' && p.state !== 'expired');
function selection(state, profiles) {
  const current = state.followDesktop && currentProfile(profiles);
  return current ? current.id : state.selected;
}

const valid = account => Boolean(account?.accessToken && (!account.expiresAt || account.expiresAt > Date.now()));
const same = (a, b) => a.id === b.id && a.enterpriseId === b.enterpriseId && a.domain === b.domain;
const unavailable = 'MODEL_SERVICE_SUBSCRIPTION_MANAGEMENT_UNAVAILABLE';

// Legacy imports and accounts connected from the desktop list follow the current
// domestic profile. A manual selection (including no account) takes precedence.
export function createOwnedWorkBuddyAuthorization({ source, snapshotFile, protect, unprotect, assertWritable,
  lifecycleSignal, scan = async () => [], refresh = refreshWorkBuddyAuthorization }) {
  const rejectedGrants = new WeakSet();
  let store, tail = Promise.resolve(), retryAt = 0;
  const writable = () => Boolean(snapshotFile && !lifecycleSignal?.aborted && assertWritable());
  function exclusive(operation) {
    const result = tail.then(operation);
    tail = result.catch(() => {});
    return result;
  }
  function legacy(account) {
    return { accounts: account ? [account] : [], selected: account ? key(account) : null, managed: false, followDesktop: true };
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
    if (state.followDesktop) {
      const id = selection(state, await scan());
      active = state.accounts.find(a => key(a) === id);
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
  async function roster(state) {
    const desktop = await scan();
    const selected = selection(state, desktop);
    return { writable: writable(), desktop, available: [], accounts: state.accounts.map(a => {
      const id = key(a);
      const profile = desktop.find(p => p.id === id);
      return { id, username: profile?.username || a.username || null, active: id === selected,
        authorizationRequired: !valid(a) || rejectedGrants.has(a) };
    }) };
  }
  const read = rejected => exclusive(() => resolve(rejected));
  read.reportAccess = (account, accepted) => {
    const saved = store?.accounts.find(a => same(a, account) && a.accessToken === account.accessToken);
    if (!saved) return;
    if (accepted) rejectedGrants.delete(saved);
    else rejectedGrants.add(saved);
  };
  read.roster = () => exclusive(async () => roster(await load()));
  read.prepareLogin = id => exclusive(async () => {
    const state = await load();
    if (state.accounts.some(a => key(a) === id)) return 'saved';
    if ((await scan()).some(p => p.region === 'cn' && p.id === id)) return 'desktop';
    throw Error(mismatch);
  });
  read.saveLogin = (grant, authorize, expectedId, binding) => exclusive(async () => {
    authorize();
    if (!grant?.id || !valid(grant)) throw Error('MODEL_SERVICE_SUBSCRIPTION_SIGNIN_REQUIRED');
    const state = await load();
    const id = key(grant);
    const fromDesktop = binding === 'desktop';
    const profiles = binding && await scan();
    if (expectedId) {
      if (expectedId !== id) throw Error(mismatch);
      const present = fromDesktop ? profiles.some(p => p.region === 'cn' && p.id === id)
        : state.accounts.some(a => key(a) === id);
      if (!present) throw Error(mismatch);
    }
    const accounts = [...state.accounts.filter(a => key(a) !== id), grant];
    const followDesktop = (fromDesktop && currentProfile(profiles)?.id === id) ||
      (binding === 'saved' && state.followDesktop && selection(state, profiles) === id);
    await persist({ accounts, managed: true, selected: id, followDesktop: Boolean(followDesktop) }, authorize);
    retryAt = 0;
    return { id, username: grant.username || null };
  });
  read.update = (action, id, authorize) => exclusive(async () => {
    authorize();
    const state = await load();
    if (!state.accounts.some(a => key(a) === id)) throw Error('MODEL_SERVICE_SUBSCRIPTION_ACCOUNT_NOT_FOUND');
    const current = selection(state, await scan());
    const next = action === 'remove'
      ? { accounts: state.accounts.filter(a => key(a) !== id),
          selected: current !== id && state.accounts.some(a => key(a) === current) ? current : null,
          followDesktop: current !== id && state.followDesktop }
      : { ...state, selected: id, followDesktop: false };
    await persist({ ...next, managed: true }, authorize);
    retryAt = 0;
    return roster(store);
  });
  return read;
}
