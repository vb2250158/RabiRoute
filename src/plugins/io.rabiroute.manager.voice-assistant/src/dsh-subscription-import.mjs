import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { refreshSubscriptionAccount, subscriptionTokenUsername } from './subscription-oauth.mjs';
import { createCodexDesktopAccount } from './codex-desktop-account.mjs';

const record = value => value && typeof value === 'object' && !Array.isArray(value);
const live = session => session?.expiresAt > Date.now() + 60_000;
const digest = value => createHash('sha256').update(value).digest('hex');
const text = value => typeof value === 'string' && value.trim() && !/[\0\r\n]/.test(value);

// Codex accountId identifies a workspace, which may have multiple members.
// Compare the user in already-authorized grants, never accept a browser-supplied identity.
function codexUser(account) {
  try {
    const claims = JSON.parse(Buffer.from(account.accessToken.split('.')[1], 'base64url').toString('utf8'));
    const auth = claims?.['https://api.openai.com/auth'];
    return [auth?.chatgpt_user_id, auth?.user_id, claims?.sub].find(text);
  } catch { return undefined; }
}

const codexUsername = account => account.username?.trim() || subscriptionTokenUsername(account.accessToken);

function sameCodexLogin(a, b) {
  if (!a || a.accountId !== b.accountId) return false;
  const left = codexUser(a), right = codexUser(b);
  if (left && right) return left === right;
  const name = codexUsername(a), other = codexUsername(b);
  if (name && other) return name.toLowerCase() === other.toLowerCase();
  return a.accessToken === b.accessToken;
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
    ...(text(account.refreshToken) ? { refreshToken: account.refreshToken } : {}),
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
  codexDesktop, codexHome,
} = {}) {
  if (provider !== 'codex' && provider !== 'grok') throw Error('MODEL_SERVICE_DSH_SUBSCRIPTION_INVALID_PROVIDER');
  const source = join(dshHome, 'plugins', 'subscriptions');
  let flight, committed, tail = Promise.resolve();
  const refreshBackoff=new Map();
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
    const accounts=new Map(snapshot.accounts.map(account=>[account.id,account]));
    let discovered=[];
    if(auth){
      try { discovered = providerAccounts(provider, auth, catalog); }
      catch (error) { if (!snapshot.accounts.length && !manage) throw error; }
    }
    for (const sourceAccount of discovered) {
      const owned=accounts.get(sourceAccount.id);
      // A direct sign-in takes ownership of this slot even when DSH has a later expiry.
      if (owned?.directLogin || (manage && snapshot.exists && !owned)) continue;
      const current=owned && owned.expiresAt>=sourceAccount.expiresAt ? {
        ...sourceAccount, ...owned,
        username: sourceAccount.username ?? owned.username,
        models: sourceAccount.models.length ? sourceAccount.models : owned.models,
      } : sourceAccount;
      accounts.set(current.id,proxyUrl?{...current,proxyUrl}:current);
    }
    const desktopId = await read.desktop?.syncActive(accounts);
    return { accounts, desktopId, discovered: discovered.map(account => proxyUrl ? { ...account, proxyUrl } : account) };
  }

  async function scan() {
    const { accounts, desktopId } = await readAccounts();
    // Persistence is required before refreshing a grant that its provider may rotate.
    if(snapshotFile && assertWritable())await persist([...accounts.values()]);
    for (const [id,account] of accounts) {
      if(id===desktopId||live(account)||!snapshotFile||!assertWritable()||!account.refreshToken||refreshBackoff.get(id)>Date.now())continue;
      const signal=AbortSignal.any([AbortSignal.timeout(15000),lifecycleSignal].filter(Boolean));
      if(signal.aborted)break;
      let updated;
      try { updated=await refresh(provider,account,signal); }
      catch {refreshBackoff.set(id,Date.now()+60000);continue;}
      accounts.set(id,updated);
      refreshBackoff.delete(id);
      await persist([...accounts.values()]);
    }
    return [...accounts.values()];
  }

  const scanAll = () => {
    flight ??= enqueue(scan).finally(() => { flight = undefined; });
    return flight;
  };
  const read = async () => (await scanAll()).filter(live);
  if (provider === 'codex' && manage) read.quotaAccounts = async () =>
    (await scanAll()).map(account => live(account) ? account :
      { id: account.id, username: codexUsername(account), authorizationRequired: true });
  read.catalogAccounts = async () => [...(await readAccounts()).accounts.values()].filter(live);
  read.transferAccounts = () => enqueue(async () => {
    const { accounts } = await readAccounts(true);
    return [...accounts.values()].flatMap(account => {
      const grant = portableAccount(provider, account);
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
      read.desktop = createCodexDesktopAccount({
        desktop: codexDesktop, home: codexHome, snapshotFile, protect, enqueue, readAccounts, persist,
        matches: sameCodexLogin, refresh: account => refresh(provider, account,
          AbortSignal.any([AbortSignal.timeout(15000), lifecycleSignal].filter(Boolean))),
        renewed: id => refreshBackoff.delete(id), assertWritable,
      });
      read.saveLogin = (grant, authorize, expectedId) => enqueue(async () => {
        const guard = () => {
          authorize();
          if (!snapshotFile || lifecycleSignal?.aborted || !assertWritable()) {
            throw Error('MODEL_SERVICE_SUBSCRIPTION_MANAGEMENT_UNAVAILABLE');
          }
        };
        guard();
        if (!record(grant) || !text(grant.accountId) || !text(grant.accessToken) ||
            !Number.isFinite(grant.expiresAt) || !live(grant) ||
            (grant.refreshToken != null && !text(grant.refreshToken)) ||
            (grant.username != null && !text(grant.username))) {
          throw Error('MODEL_SERVICE_SUBSCRIPTION_SIGNIN_REQUIRED');
        }
        const { accounts, discovered } = await readAccounts(true);
        const matches = account => sameCodexLogin(account, grant);
        const previous = expectedId === undefined
          ? [...accounts.values()].find(matches) ?? discovered.find(matches)
          : accounts.get(expectedId);
        if (expectedId !== undefined && !matches(previous)) {
          throw Error('MODEL_SERVICE_SUBSCRIPTION_ACCOUNT_MISMATCH');
        }
        const username = codexUsername(grant) || previous?.username;
        const member = codexUser(grant) || username?.toLowerCase() || randomUUID();
        const id = previous?.id ?? digest('codex-login\0' + grant.accountId + '\0' + member);
        if (!previous && accounts.has(id)) throw Error('MODEL_SERVICE_SUBSCRIPTION_ACCOUNT_MISMATCH');
        accounts.set(id, {
          id, accountId: grant.accountId, directLogin: true, username,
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
        refreshBackoff.delete(id);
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
      if (account.accessToken !== rejected.accessToken) return live(account) ? account : undefined;
      if (account.id === desktopId) return;
      if (!account.refreshToken || refreshBackoff.get(account.id) > Date.now()) return;
      if (!await persist([...accounts.values()]) || signal.aborted) return;
      refreshBackoff.set(account.id, Date.now() + 60000);
      const updated = await refresh(provider, account, signal);
      accounts.set(account.id, updated);
      if (await persist([...accounts.values()])) return updated;
    });
    function summarize(account) {
      return {
        id: account.id,
        username: account.username || subscriptionTokenUsername(account.accessToken) || null,
        authorizationRequired: !live(account) && (!account.refreshToken || refreshBackoff.get(account.id) > Date.now()),
      };
    }
    function connected(accounts, account) {
      if (accounts.has(account.id)) return true;
      if (provider === 'codex') {
        for (const existing of accounts.values()) if (sameCodexLogin(existing, account)) return true;
      }
      return false;
    }
    function roster({ accounts, discovered }) {
      return {
        accounts: [...accounts.values()].map(summarize),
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
      return roster(current);
    });
  }
  return read;
}
