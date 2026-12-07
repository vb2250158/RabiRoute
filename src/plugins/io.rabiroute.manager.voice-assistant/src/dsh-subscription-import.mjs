import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { refreshSubscriptionAccount } from './subscription-oauth.mjs';

const record = value => value && typeof value === 'object' && !Array.isArray(value);
const live = session => session?.expiresAt > Date.now() + 60_000;
const digest = value => createHash('sha256').update(value).digest('hex');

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
    const username = provider === 'codex' ? session.emailAddress : session.account;
    const snapshot = catalog?.accounts?.[provider]?.[key] ?? (key === defaultKey ? catalog?.[provider] : undefined);
    const models = Array.isArray(snapshot?.models) ? snapshot.models.flatMap(model => {
      if (!record(model) || typeof model.id !== 'string' || !model.id) return [];
      return [{ id: model.id, name: typeof model.name === 'string' && model.name ? model.name : model.id }];
    }) : [];
    accounts.push({
      id: digest(identity + '\0' + key),
      ...(typeof username === 'string' && username.trim() ? { username: username.trim() } : {}),
      ...(provider === 'codex' ? { accountId: session.accountId } : {}),
      accessToken: session.accessToken,
      ...(typeof session.refreshToken==='string'&&session.refreshToken?{refreshToken:session.refreshToken}:{}),
      expiresAt: session.expiresAt,
      plan: typeof session.planType === 'string' ? session.planType : null,
      models,
    });
  }
  return accounts;
}

/** Copy authorized sessions into the selected provider’s private Rabi snapshot. */
export function createDshSubscriptionAccountSource({
  provider,
  dshHome = process.env.DSH_HOME?.trim() || join(homedir(), '.dsh'),
  snapshotFile, protect, unprotect, assertWritable, lifecycleSignal, refresh=refreshSubscriptionAccount,
} = {}) {
  if (provider !== 'codex' && provider !== 'grok') throw Error('MODEL_SERVICE_DSH_SUBSCRIPTION_INVALID_PROVIDER');
  const source = join(dshHome, 'plugins', 'subscriptions');
  let flight, committed;
  const refreshBackoff=new Map();
  async function readSnapshot() {
    if (!snapshotFile) return [];
    const snapshot = await readDocument(snapshotFile);
    if (snapshot === undefined) return [];
    if (![1,2].includes(snapshot.version) || !Array.isArray(snapshot.accounts)) {
      throw Error('MODEL_SERVICE_DSH_SUBSCRIPTION_SNAPSHOT_INVALID');
    }
    committed = snapshot.digest;
    return snapshot.accounts.flatMap(entry=>{
      try {
        if(snapshot.version===2)return [JSON.parse(unprotect(entry))];
        const {encrypted,...metadata}=entry;
        return [{...metadata,accessToken:unprotect(encrypted)}];
      } catch { return []; }
    });
  }

  async function persist(accounts) {
    if (!snapshotFile || !assertWritable()) return;
    const fingerprint = digest(JSON.stringify(accounts));
    if (fingerprint === committed) return;
    const encrypted = accounts.map(account=>protect(JSON.stringify(account)));
    const pending = snapshotFile + '.' + randomUUID() + '.tmp';
    try {
      await mkdir(dirname(snapshotFile), { recursive: true });
      await writeFile(pending, JSON.stringify({ version: 2, digest: fingerprint, accounts: encrypted }),
        { mode: 0o600, flag: 'wx' });
      if (!assertWritable()) return;
      await rename(pending, snapshotFile);
      committed = fingerprint;
    } finally {
      await rm(pending, { force: true });
    }
  }

  async function scan() {
    const [saved,auth,catalog,proxy]=await Promise.all([
      readSnapshot().catch(()=>[]),readDocument(join(source,'auth.json')).catch(()=>undefined),
      readDocument(join(source,'models.json')).catch(()=>undefined),readDocument(join(source,'proxy.json')).catch(()=>undefined)
    ]);
    let proxyUrl;
    if (proxy?.enabled && typeof proxy.url === 'string') {
      try {
        const url = new URL(proxy.url);
        if (url.protocol === 'http:' && ['localhost','127.0.0.1','[::1]'].includes(url.hostname) && !url.username && !url.password) proxyUrl = url.href;
      } catch { /* A malformed optional proxy leaves the host route in use. */ }
    }
    const accounts=new Map(saved.map(account=>[account.id,account]));
    let discovered=[];
    if(auth){
      try{discovered=providerAccounts(provider,auth,catalog);}catch(error){if(!saved.length)throw error;}
    }
    for (const sourceAccount of discovered) {
      const owned=accounts.get(sourceAccount.id);
      const current=owned && owned.expiresAt>=sourceAccount.expiresAt ? {
        ...sourceAccount, ...owned,
        username: sourceAccount.username ?? owned.username,
        models: sourceAccount.models.length ? sourceAccount.models : owned.models,
      } : sourceAccount;
      accounts.set(current.id,proxyUrl?{...current,proxyUrl}:current);
    }
    // Persistence is required before refreshing a grant that its provider may rotate.
    if(snapshotFile && assertWritable())await persist([...accounts.values()]);
    for (const [id,account] of accounts) {
      if(live(account)||!snapshotFile||!assertWritable()||!account.refreshToken||refreshBackoff.get(id)>Date.now())continue;
      const signal=AbortSignal.any([AbortSignal.timeout(15000),lifecycleSignal].filter(Boolean));
      if(signal.aborted)break;
      let updated;
      try { updated=await refresh(provider,account,signal); }
      catch {refreshBackoff.set(id,Date.now()+60000);continue;}
      accounts.set(id,updated);
      refreshBackoff.delete(id);
      await persist([...accounts.values()]);
    }
    return [...accounts.values()].filter(live);
  }

  return () => {
    flight ??= scan().finally(() => { flight = undefined; });
    return flight;
  };
}
