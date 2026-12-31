import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { refreshSubscriptionAccount, subscriptionClaims, subscriptionTokenUsername } from './subscription-oauth.mjs';
import { createCodexDesktopAccount } from './codex-desktop-account.mjs';
import { codexServiceAccount, createCodexAccountSync, desktopTarget } from './codex-sync-accounts.mjs';
import { codexFailure, codexIssue, needsCodexLogin } from './codex-authorization.mjs';

const record = value => value && typeof value === 'object' && !Array.isArray(value);
const live = session => session?.expiresAt > Date.now() + 60_000;
const digest = value => createHash('sha256').update(value).digest('hex');
const text = value => typeof value === 'string' && value.trim() && !/[\0\r\n]/.test(value);

// Codex accountId identifies a workspace, which may have multiple members.
// Compare the user in already-authorized grants, never accept a browser-supplied identity.
function codexUser(account, claims = subscriptionClaims(account.accessToken)) {
  if (account.rosterOnly) return account.rosterMember;
  const auth = claims?.['https://api.openai.com/auth'];
  return [auth?.chatgpt_user_id, auth?.user_id, claims?.sub].find(text);
}

const day = 24 * 60 * 60 * 1000;
function renewalDue(account) {
  const issued = subscriptionClaims(account.accessToken)?.iat;
  const last = account.lastRenewedAt ?? (Number.isSafeInteger(issued) ? issued * 1000 : 0);
  return !live(account) || !Number.isFinite(last) || last > Date.now() || last + day <= Date.now();
}

const codexUsername = account => account.username?.trim() || subscriptionTokenUsername(account.accessToken);

function sameCodexLogin(a, b, allowLegacyName = true) {
  if (!a || a.accountId !== b.accountId) return false;
  const left = codexUser(a), right = codexUser(b);
  if (left || right) return left === right;
  // Legacy opaque logins can still be renewed explicitly. An unverified
  // roster label alone must never be upgraded to a grant.
  if (a.rosterOnly || b.rosterOnly) return false;
  if (!allowLegacyName) return a.accessToken === b.accessToken ||
    (text(a.refreshToken) && a.refreshToken === b.refreshToken);
  const name = codexUsername(a), other = codexUsername(b);
  if (name && other) return name.toLowerCase() === other.toLowerCase();
  return Boolean(a.accessToken) && a.accessToken === b.accessToken;
}

const codexLoginId = (workspace, member) => digest('codex-login\0' + workspace + '\0' + member);

function newerCodexGrant(candidate, current) {
  const usable = live(candidate);
  if (usable !== live(current)) return usable;
  if (!usable && !candidate.refreshToken && current.refreshToken) return false;
  const issued = subscriptionClaims(candidate.accessToken)?.iat;
  const previous = subscriptionClaims(current.accessToken)?.iat;
  if (Number.isSafeInteger(issued) && Number.isSafeInteger(previous) && issued !== previous) return issued > previous;
  return candidate.expiresAt > current.expiresAt;
}

// A DSH key can be reused by another member. Preserve existing IDs (including
// notes and test history), and use the normal login ID for new members.
function codexDiscoveries(discovered, accounts) {
  const saved = new Map();
  for (const account of accounts.values()) {
    const member = codexUser(account);
    if (member) saved.set(codexLoginId(account.accountId, member), account.id);
  }
  const choices = new Map();
  for (const account of discovered) {
    const claims = subscriptionClaims(account.accessToken);
    const workspace = claims?.['https://api.openai.com/auth']?.chatgpt_account_id;
    if (workspace && workspace !== account.accountId) continue;
    const member = codexUser(account, claims);
    const key = member && codexLoginId(account.accountId, member);
    const id = key ? saved.get(key) ?? key : account.id;
    const owner = accounts.get(id);
    // An opaque replacement has no member claim. Email alone cannot authorize
    // an automatic update to a saved slot.
    if (owner && (member ? !sameCodexLogin(owner, account) : owner.accessToken !== account.accessToken)) continue;
    const other = choices.get(id);
    if (!other || newerCodexGrant(account, other)) choices.set(id, { ...account, id });
  }
  return [...choices.values()];
}

function catalogModels(models) {
  return Array.isArray(models) ? models.flatMap(model => {
    if (!record(model) || !text(model.id)) return [];
    return [{ id: model.id, name: text(model.name) ? model.name : model.id }];
  }) : [];
}

// Only the private, sealed transfer may carry this shape. In particular, the
// source machine's proxy and any future local settings must never travel.
function portableAccount(provider, account) {
  if (!record(account) || typeof account.id !== 'string' || !/^[a-f0-9]{64}$/.test(account.id) ||
      !text(account.accessToken) || !Number.isFinite(account.expiresAt) || !live(account) ||
      (provider === 'codex' && !text(account.accountId))) return undefined;
  return {
    id: account.id,
    ...(provider === 'codex' ? { accountId: account.accountId } : {}),
    ...(provider === 'grok' && text(account.subject) ? { subject: account.subject } : {}),
    ...(text(account.username) ? { username: account.username.trim() } : {}),
    accessToken: account.accessToken,
    ...(!account.receivedDesktop && text(account.refreshToken) ? { refreshToken: account.refreshToken } : {}),
    expiresAt: account.expiresAt,
    plan: text(account.plan) ? account.plan : null,
    models: catalogModels(account.models),
  };
}

async function readDocument(path) {
  try {
    return JSON.parse(await readFile(path, 'utf8'));
  } catch (error) {
    if (error.code === 'ENOENT') return undefined;
    throw error;
  }
}

function providerAccounts(provider, document, catalog) {
  if (!record(document) || (document.schemaVersion !== undefined && document.schemaVersion !== 2)) {
    throw Error('MODEL_SERVICE_DSH_SUBSCRIPTION_STORE_INVALID');
  }
  const bucket = document.schemaVersion === 2 ? document.providers?.[provider] : document[provider];
  if (bucket === undefined) return [];
  if (!record(bucket)) throw Error('MODEL_SERVICE_DSH_SUBSCRIPTION_STORE_INVALID');
  const entries = record(bucket.accounts) ? bucket.accounts : { legacy: bucket };
  const defaultKey = bucket.default ?? (entries.legacy ? 'legacy' : undefined);
  const preferred = [defaultKey, ...(Array.isArray(bucket.order) ? bucket.order : []), ...Object.keys(entries)];
  const disabled = new Set(Array.isArray(bucket.disabled) ? bucket.disabled : []);
  const accounts = [];
  for (const key of new Set(preferred)) {
    if (typeof key !== 'string' || !Object.hasOwn(entries, key) || disabled.has(key)) continue;
    const slot = entries[key];
    if (!record(slot) || slot.enabled === false) continue;
    const session = slot.session ?? slot;
    if (!record(session) || typeof session.accessToken !== 'string' || !session.accessToken ||
        !Number.isFinite(session.expiresAt)) continue;
    const identity = provider === 'codex' ? session.accountId : session.subject || session.account || key;
    if (typeof identity !== 'string' || !identity) continue;
    const username = provider === 'codex'
      ? [session.emailAddress, subscriptionTokenUsername(session.idToken), subscriptionTokenUsername(session.accessToken)]
        .find(value => typeof value === 'string' && value.trim())
      : session.account;
    const snapshot = catalog?.accounts?.[provider]?.[key] ?? (key === defaultKey ? catalog?.[provider] : undefined);
    accounts.push({
      id: digest(identity + '\0' + key),
      ...(typeof username === 'string' && username.trim() ? { username: username.trim() } : {}),
      ...(provider === 'codex' ? { accountId: session.accountId } : {}),
      ...(provider === 'codex' && text(session.idToken) ? { idToken: session.idToken } : {}),
      ...(provider === 'grok' && text(session.subject) ? { subject: session.subject } : {}),
      accessToken: session.accessToken,
      ...(typeof session.refreshToken==='string'&&session.refreshToken?{refreshToken:session.refreshToken}:{}),
      expiresAt: session.expiresAt,
      plan: typeof session.planType === 'string' ? session.planType : null,
      models: catalogModels(snapshot?.models),
    });
  }
  return accounts;
}

/** Own the selected provider’s private grants, with optional DSH discovery. */
export function createDshSubscriptionAccountSource({
  provider,
  dshHome = process.env.DSH_HOME?.trim() || join(homedir(), '.dsh'),
  snapshotFile, protect, unprotect, assertWritable, lifecycleSignal, refresh=refreshSubscriptionAccount, manage=false,
  codexDesktop, codexHome, syncQuota,
} = {}) {
  if (provider !== 'codex' && provider !== 'grok') throw Error('MODEL_SERVICE_DSH_SUBSCRIPTION_INVALID_PROVIDER');
  const source = join(dshHome, 'plugins', 'subscriptions');
  let flight, committed, tail = Promise.resolve();
  // Scope failures to the grant, not to a roster slot. A fresh login or a
  // rotation by the desktop/DSH must immediately supersede the old result.
  const renewals = new Map();
  const stamp = account => digest(JSON.stringify([account.accessToken, account.refreshToken]));
  function renewalState(account) {
    const rejection = account.renewalRejection;
    if (needsCodexLogin(rejection?.issue) && rejection.stamp === stamp(account)) return rejection;
    const state = renewals.get(account.id);
    if (state && state.until > Date.now() && state.stamp === stamp(account)) return state;
  }
  function failure(account) {
    const state = renewalState(account);
    if (state?.background && live(account)) return;
    return state?.issue ?? (!live(account) && !account.refreshToken ? 'missing_refresh' : undefined);
  }
  const available = account => live(account) && !failure(account);
  const invalidAccess = account => !live(account) || needsCodexLogin(failure(account));
  // A still-live access token can serve models after a failed background
  // rotation. Desktop handoff additionally requires a local refresh grant.
  function desktopFailure(account) {
    const issue = renewalState(account)?.issue;
    if (needsCodexLogin(issue)) return issue;
    if (account.receivedDesktop && !live(account)) return 'missing_refresh';
    return account.refreshToken ? failure(account) : 'missing_refresh';
  }
  async function rejectGrant(account, accounts, issue, background) {
    // Keep permanent rejections inside the encrypted slot. Restarting must not
    // replay a spent refresh token. A new login replaces the whole slot.
    const renewalRejection = { issue, background, stamp: stamp(account) };
    accounts.set(account.id, { ...account, renewalRejection });
    if (!await persist([...accounts.values()])) throw Error('MODEL_SERVICE_SUBSCRIPTION_MANAGEMENT_UNAVAILABLE');
    throw codexFailure(issue);
  }
  async function renew(account, accounts, background = false) {
    const state = renewalState(account);
    if (state) {
      if (state.background && !background && needsCodexLogin(state.issue)) {
        return rejectGrant(account, accounts, state.issue, false);
      }
      if (!background) state.background = false;
      throw codexFailure(state.issue ?? 'session_rejected');
    }
    if (!account.refreshToken) return rejectGrant(account, accounts, 'missing_refresh', background);
    // Once the provider accepts a rotation, closing the quota dialog must
    // not discard the new credentials. The plugin still owns the deadline.
    const signal = AbortSignal.any([AbortSignal.timeout(15_000), lifecycleSignal].filter(Boolean));
    signal.throwIfAborted();
    try {
      const updated = await refresh(provider, account, signal);
      if (provider === 'codex') {
        // Legacy grants may have no display name. Compare the stable identities
        // when present, without requiring an opaque token to equal its successor.
        const workspace = subscriptionClaims(updated.accessToken)?.['https://api.openai.com/auth']?.chatgpt_account_id;
        const before = codexUser(account), after = codexUser(updated);
        if (updated.accountId !== account.accountId || (workspace && workspace !== account.accountId) ||
            (before && after && before !== after)) throw codexFailure('refresh_unavailable');
        // A second 401 on the just-issued token must not start a rotation loop.
        renewals.set(account.id, { stamp: stamp(updated), until: Date.now() + 60_000 });
        return { ...updated, renewalRejection: undefined, syncedAccess: undefined, pendingDesktop: undefined, lastRenewedAt: Date.now() };
      } else renewals.delete(account.id);
      return updated;
    } catch (error) {
      const issue = provider === 'codex' ? codexIssue(error) ?? 'refresh_unavailable' : 'refresh_unavailable';
      if (needsCodexLogin(issue)) return rejectGrant(account, accounts, issue, background);
      const delay = issue === 'rate_limited' ? Math.max(60_000, error?.retryAfterMs || 0) : 60_000;
      renewals.set(account.id, { stamp: stamp(account), issue, background, until: Date.now() + delay });
      throw provider === 'codex' ? codexFailure(issue) : error;
    }
  }
  async function readSnapshot(strict) {
    if (!snapshotFile) return { accounts: [], exists: false };
    const snapshot = await readDocument(snapshotFile);
    if (snapshot === undefined) {
      committed = undefined;
      return { accounts: [], exists: false };
    }
    if (![1,2].includes(snapshot.version) || !Array.isArray(snapshot.accounts)) {
      throw Error('MODEL_SERVICE_DSH_SUBSCRIPTION_SNAPSHOT_INVALID');
    }
    committed = snapshot.digest;
    const accounts = snapshot.accounts.flatMap(entry=>{
      try {
        if(snapshot.version===2)return [JSON.parse(unprotect(entry))];
        const {encrypted,...metadata}=entry;
        return [{...metadata,accessToken:unprotect(encrypted)}];
      } catch { return []; }
    }).filter(account => record(account) && typeof account.id === 'string');
    if (strict && accounts.length !== snapshot.accounts.length) throw Error('MODEL_SERVICE_DSH_SUBSCRIPTION_SNAPSHOT_INVALID');
    return { accounts, exists: true };
  }

  async function persist(accounts, authorize = () => {}) {
    if (!snapshotFile || !assertWritable()) return false;
    // A local DSH proxy is a live setting, never part of a renewable grant.
    // Older snapshots may still contain the address of a disabled proxy.
    if (provider === 'codex') accounts = accounts.map(({ proxyUrl, ...account }) => account);
    const fingerprint = digest(JSON.stringify(accounts));
    if (fingerprint === committed) return true;
    const encrypted = accounts.map(account=>protect(JSON.stringify(account)));
    const pending = snapshotFile + '.' + randomUUID() + '.tmp';
    try {
      await mkdir(dirname(snapshotFile), { recursive: true });
      await writeFile(pending, JSON.stringify({ version: 2, digest: fingerprint, accounts: encrypted }),
        { mode: 0o600, flag: 'wx' });
      authorize();
      if (!assertWritable()) return false;
      await rename(pending, snapshotFile);
      committed = fingerprint;
      return true;
    } finally {
      await rm(pending, { force: true });
    }
  }

  function enqueue(operation) {
    const result = tail.then(operation);
    tail = result.catch(() => {});
    return result;
  }

  async function readAccounts(strict = manage) {
    const [snapshot,auth,catalog,proxy]=await Promise.all([
      strict ? readSnapshot(true) : readSnapshot(false).catch(()=>({ accounts: [], exists: false })),
      readDocument(join(source,'auth.json')).catch(()=>undefined),
      readDocument(join(source,'models.json')).catch(()=>undefined),readDocument(join(source,'proxy.json')).catch(()=>undefined)
    ]);
    let proxyUrl;
    if (proxy?.enabled && typeof proxy.url === 'string') {
      try {
        const url = new URL(proxy.url);
        if (url.protocol === 'http:' && ['localhost','127.0.0.1','[::1]'].includes(url.hostname) && !url.username && !url.password) proxyUrl = url.href;
      } catch { /* A malformed optional proxy leaves the host route in use. */ }
    }
    const accounts=new Map(snapshot.accounts.map(account=>{
      if (provider === 'codex') delete account.proxyUrl;
      return [account.id,account];
    }));
    let discovered=[];
    if(auth){
      try { discovered = providerAccounts(provider, auth, catalog); }
      catch (error) { if (!snapshot.accounts.length && !manage) throw error; }
    }
    if (provider === 'codex' && discovered.length) discovered = codexDiscoveries(discovered, accounts);
    for (const sourceAccount of discovered) {
      const owned=accounts.get(sourceAccount.id);
      // A direct sign-in takes ownership of this slot even when DSH has a later expiry.
      if (owned?.directLogin || (manage && snapshot.exists && !owned)) continue;
      if (provider === 'codex' && owned && !newerCodexGrant(sourceAccount, owned)) {
        if (proxyUrl) owned.proxyUrl = proxyUrl;
        continue;
      }
      const current = provider === 'grok' && owned && owned.expiresAt >= sourceAccount.expiresAt ? {
        ...sourceAccount, ...owned,
        username: sourceAccount.username ?? owned.username,
        models: sourceAccount.models.length ? sourceAccount.models : owned.models,
      } : sourceAccount;
      accounts.set(current.id,proxyUrl?{...current,proxyUrl}:current);
    }
    const current = {};
    const desktopId = await read.desktop?.syncActive(accounts, current);
    return { accounts, desktopId, currentDesktopId: current.id, saved: snapshot.exists,
      discovered: discovered.map(account => proxyUrl ? { ...account, proxyUrl } : account) };
  }

  async function scan() {
    const { accounts, desktopId } = await readAccounts();
    // Persistence is required before refreshing a grant that its provider may rotate.
    if (!snapshotFile || !assertWritable() || !await persist([...accounts.values()])) return { accounts, desktopId };
    for (const [id,account] of accounts) {
      if (lifecycleSignal?.aborted || !assertWritable()) break;
      if (id === desktopId || account.receivedDesktop || live(account) || !account.refreshToken || renewalState(account)) continue;
      let updated;
      try { updated = await renew(account, accounts); }
      catch { continue; }
      accounts.set(id,updated);
      if (!await persist([...accounts.values()])) throw Error('MODEL_SERVICE_SUBSCRIPTION_MANAGEMENT_UNAVAILABLE');
    }
    return { accounts, desktopId };
  }

  const scanAll = () => {
    flight ??= enqueue(scan).finally(() => { flight = undefined; });
    return flight;
  };
  const serviceAccounts = ({ accounts, desktopId }) => [...accounts.values()].map(account =>
    provider === 'codex' && manage ? codexServiceAccount(account, desktopId) : account);
  const read = async () => serviceAccounts(await scanAll()).filter(available);
  if (provider === 'codex' && manage) read.quotaAccounts = async (preview = false, forDesktop = false) => {
    const { accounts, desktopId } = await (preview ? enqueue(() => readAccounts()) : scanAll());
    const selected = forDesktop ? [...accounts.values()].map(desktopTarget) : serviceAccounts({ accounts, desktopId });
    return selected.map(account => {
      if (available(account)) {
        const local = desktopTarget(accounts.get(account.id));
        return needsCodexLogin(desktopFailure(local))
          ? { ...account, desktopLoginRequired: true } : account;
      }
      const quotaIssue = failure(account) ?? (account.id === desktopId ? 'desktop_refresh' : 'refresh_unavailable');
      return { id: account.id, username: codexUsername(account), plan: account.plan, quotaIssue };
    });
  };
  read.catalogAccounts = () => enqueue(async () => serviceAccounts(await readAccounts()).filter(available));
  read.transferAccounts = () => enqueue(async () => {
    const { accounts } = await readAccounts(true);
    return [...accounts.values()].flatMap(account => {
      const grant = available(account) && portableAccount(provider, account);
      return grant ? [{ provider, ...grant }] : [];
    });
  });
  read.importAccounts = (incoming, authorize) => enqueue(async () => {
    authorize();
    if (!snapshotFile || !assertWritable()) throw Error('MODEL_SERVICE_SUBSCRIPTION_MANAGEMENT_UNAVAILABLE');
    if (!Array.isArray(incoming) || !incoming.length) throw Error('MODEL_SERVICE_SUBSCRIPTION_TRANSFER_INVALID');
    // Validate the entire envelope before committing a single atomic update.
    const grants = incoming.map(entry => {
      const grant = entry?.provider === provider && portableAccount(provider, entry);
      if (!grant) throw Error('MODEL_SERVICE_SUBSCRIPTION_TRANSFER_INVALID');
      return grant;
    });
    const { accounts } = await readAccounts(true);
    const identity = account => provider === 'codex' ? account.accountId : account.subject || account.username;
    const known = new Set([...accounts.values()].map(identity).filter(Boolean));
    let imported = 0;
    for (const grant of grants) {
      const key = identity(grant);
      if (accounts.has(grant.id) || (key && known.has(key))) continue;
      if (key) known.add(key);
      accounts.set(grant.id, grant);
      imported++;
    }
    authorize();
    if (imported && !await persist([...accounts.values()], authorize)) {
      throw Error('MODEL_SERVICE_SUBSCRIPTION_MANAGEMENT_UNAVAILABLE');
    }
    return imported;
  });
  if (manage) {
    if (provider === 'codex') {
      Object.assign(read, createCodexAccountSync({
        enqueue, readAccounts, persist, available, invalidAccess, lifecycleSignal, readQuota: syncQuota, matches: sameCodexLogin,
        needsLogin: account => needsCodexLogin(desktopFailure(account)),
        writable: () => snapshotFile && assertWritable(),
      }));
      // Take one short roster lease per account. Interactive edits can run
      // between rotations; each lease rechecks removal, login and Desktop.
      const due = (account, desktopId) => account && account.id !== desktopId && !account.receivedDesktop && account.refreshToken &&
        !renewalState(account) && renewalDue(account);
      read.renewDue = async (accepting = () => true) => {
        const counts = { renewed: 0, failed: 0 };
        const writable = () => snapshotFile && !lifecycleSignal?.aborted && accepting() && assertWritable();
        if (!writable()) return counts;
        const ids = await enqueue(async () => {
          const { accounts, desktopId, saved } = await readAccounts(true);
          if (!saved || !writable() || !await persist([...accounts.values()])) return [];
          return [...accounts.values()].filter(account => due(account, desktopId)).map(account => account.id);
        });
        for (const id of ids) {
          if (!writable()) break;
          await enqueue(async () => {
            const { accounts, desktopId, saved } = await readAccounts(true);
            const account = accounts.get(id);
            if (!saved || !due(account, desktopId) || !writable() || !await persist([...accounts.values()])) return;
            let updated;
            try { updated = await renew(account, accounts, true); }
            catch { counts.failed++; return; }
            accounts.set(id, updated);
            if (!await persist([...accounts.values()])) throw Error('MODEL_SERVICE_SUBSCRIPTION_MANAGEMENT_UNAVAILABLE');
            counts.renewed++;
          });
        }
        return counts;
      };
      read.desktop = createCodexDesktopAccount({
        desktop: codexDesktop, home: codexHome, snapshotFile, protect, enqueue, readAccounts, persist,
        matches: sameCodexLogin, refresh: renew, failure: desktopFailure, assertWritable,
      });
      read.saveLogin = (grant, authorize, expectedId, options) => enqueue(async () => {
        const guard = () => {
          authorize();
          if (!snapshotFile || lifecycleSignal?.aborted || !assertWritable()) {
            throw Error('MODEL_SERVICE_SUBSCRIPTION_MANAGEMENT_UNAVAILABLE');
          }
        };
        guard();
        const addOnly = options?.addOnly === true;
        if (addOnly && expectedId !== undefined) throw Error('MODEL_SERVICE_LOGIN_INVALID');
        if (!record(grant) || !text(grant.accountId) || !text(grant.accessToken) ||
            !Number.isFinite(grant.expiresAt) || !live(grant) ||
            (grant.refreshToken != null && !text(grant.refreshToken)) ||
            (grant.username != null && !text(grant.username))) {
          throw Error('MODEL_SERVICE_SUBSCRIPTION_SIGNIN_REQUIRED');
        }
        const { accounts, discovered } = await readAccounts(true);
        // Only an explicit renewal can use legacy display-name compatibility.
        const matches = account => sameCodexLogin(account, grant, expectedId !== undefined);
        const previous = expectedId === undefined
          ? [...accounts.values()].find(matches) ?? discovered.find(account => !accounts.has(account.id) && matches(account))
          : accounts.get(expectedId);
        if (expectedId !== undefined && !matches(previous)) {
          throw Error('MODEL_SERVICE_SUBSCRIPTION_ACCOUNT_MISMATCH');
        }
        const username = codexUsername(grant) || previous?.username;
        const member = codexUser(grant);
        let id = previous?.id ?? codexLoginId(grant.accountId, member || username?.toLowerCase() || randomUUID());
        // Check the latest saved roster inside the write queue. A matching
        // email can veto an add, never authorize replacing a different member.
        if (addOnly) {
          const email = username?.toLowerCase();
          if (accounts.has(id) || (email && [...accounts.values()].some(account => codexUsername(account)?.toLowerCase() === email))) {
            throw Error('MODEL_SERVICE_SUBSCRIPTION_ACCOUNT_EXISTS');
          }
        }
        // Keep the old deterministic ID for an unoccupied legacy login, but
        // never let the same label claim an unrelated opaque grant.
        if (!previous && !member && accounts.has(id)) id = codexLoginId(grant.accountId, randomUUID());
        if (!previous && accounts.has(id)) throw Error('MODEL_SERVICE_SUBSCRIPTION_ACCOUNT_MISMATCH');
        accounts.set(id, {
          id, accountId: grant.accountId, directLogin: true, username,
          lastRenewedAt: previous?.accessToken === grant.accessToken && previous?.refreshToken === grant.refreshToken
            ? previous.lastRenewedAt ?? Date.now() : Date.now(),
          accessToken: grant.accessToken, expiresAt: grant.expiresAt,
          ...(text(grant.idToken) ? { idToken: grant.idToken } : {}),
          ...(text(grant.loginOwnerId) ? { loginOwnerId: grant.loginOwnerId } : {}),
          ...(grant.oauthProvenance ? { oauthProvenance: grant.oauthProvenance } : {}),
          ...(grant.refreshToken ? { refreshToken: grant.refreshToken } : {}),
          plan: text(grant.plan) ? grant.plan : null, models: previous?.models ?? [],
        });
        guard();
        if (!await persist([...accounts.values()], guard)) {
          throw Error('MODEL_SERVICE_SUBSCRIPTION_MANAGEMENT_UNAVAILABLE');
        }
        renewals.delete(id);
        return { id, username: username ?? null };
      });
    }
    // A rejected access grant can still have a future local expiry. Serialize
    // renewal with roster edits, and never rotate a grant after removal.
    read.renewRejected = (rejected, signal) => enqueue(async () => {
      if (!snapshotFile || !assertWritable() || signal.aborted) return;
      const { accounts, desktopId } = await readAccounts(true);
      const account = accounts.get(rejected.id);
      if (!account || account.accountId !== rejected.accountId) return;
      if (provider === 'codex' && account.syncedAccess) {
        const active = codexServiceAccount(account, desktopId);
        if (active !== account && active.accessToken !== rejected.accessToken) return active;
        if (account.syncedAccess.accessToken === rejected.accessToken) {
          // A failed peer token has no local refresh authority. Retry only
          // with the independent local access grant, never rotate either here.
          delete account.syncedAccess;
          if (!await persist([...accounts.values()])) throw Error('MODEL_SERVICE_SUBSCRIPTION_MANAGEMENT_UNAVAILABLE');
          return available(account) ? account : undefined;
        }
      }
      if (account.accessToken !== rejected.accessToken || account.refreshToken !== rejected.refreshToken) {
        return available(account) ? account : undefined;
      }
      if (account.id === desktopId || account.receivedDesktop) throw codexFailure('desktop_refresh');
      if (!await persist([...accounts.values()]) || signal.aborted) return;
      const updated = await renew(account, accounts);
      accounts.set(account.id, updated);
      if (await persist([...accounts.values()])) return updated;
    });
    function summarize(account) {
      return {
        id: account.id,
        username: account.username || subscriptionTokenUsername(account.accessToken) || null,
        authorizationRequired: needsCodexLogin(failure(account)),
      };
    }
    function connected(accounts, account) {
      if (accounts.has(account.id)) return true;
      if (provider === 'codex') {
        for (const existing of accounts.values()) if (sameCodexLogin(existing, account)) return true;
      }
      return false;
    }
    function roster({ accounts, discovered, desktopId }) {
      return {
        accounts: serviceAccounts({ accounts, desktopId }).map(summarize),
        available: discovered.filter(account => !connected(accounts, account)).map(summarize),
        writable: Boolean(snapshotFile && assertWritable()),
      };
    }
    read.roster = () => enqueue(async () => roster(await readAccounts()));
    read.update = (action, id, authorize) => enqueue(async () => {
      authorize();
      if (!snapshotFile || !assertWritable()) throw Error('MODEL_SERVICE_SUBSCRIPTION_MANAGEMENT_UNAVAILABLE');
      const current = await readAccounts();
      if (action === 'add' && !current.accounts.has(id)) {
        const account = current.discovered.find(candidate => candidate.id === id);
        if (!account) throw Error('MODEL_SERVICE_SUBSCRIPTION_ACCOUNT_NOT_FOUND');
        if (!connected(current.accounts, account)) {
          if (!live(account) && !account.refreshToken) throw Error('MODEL_SERVICE_SUBSCRIPTION_SIGNIN_REQUIRED');
          current.accounts.set(id, account);
        }
      }
      if (action === 'remove') current.accounts.delete(id);
      authorize();
      if (!await persist([...current.accounts.values()], authorize)) {
        throw Error('MODEL_SERVICE_SUBSCRIPTION_MANAGEMENT_UNAVAILABLE');
      }
      if (action === 'remove') renewals.delete(id);
      return roster(current);
    });
  }
  return read;
}
