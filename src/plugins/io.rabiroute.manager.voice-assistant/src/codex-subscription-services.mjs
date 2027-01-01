import { codexImageBody, requestCodexImage } from './codex-image.mjs';
import { createHash } from 'node:crypto';
import { discoverDshCodexModels, generateWithDshCodex, readDshCodexQuota, searchWithDshCodex } from './codex-dsh-http.mjs';
import { subscriptionTokenUsername } from './subscription-oauth.mjs';
import { readSubscriptionQuotas } from './subscription-quota.mjs';
import { codexFailure, codexIssue, isCodexProxyIssue, needsCodexLogin } from './codex-authorization.mjs';

const searchModels = ['gpt-6-luna', 'gpt-6.2-sol'];
const rateLimited = 'MODEL_SERVICE_CODEX_RATE_LIMITED';
const signInRequired = 'MODEL_SERVICE_CODEX_SIGNIN_REQUIRED';

function proxyFailure(issue, cause) {
  const error = codexFailure(issue);
  if (cause.retryable === false) error.retryable = false;
  return error;
}

export function codexSubscriptionServices({ confirmed, lifecycleSignal, importedAccounts = async () => [], discoverModels = discoverDshCodexModels, readQuota = readDshCodexQuota, searchAccount = searchWithDshCodex, snapshots, catalogSnapshots } = {}) {
  const deadline = (ms, signal) => AbortSignal.any([AbortSignal.timeout(ms), lifecycleSignal, signal].filter(Boolean));
  const idFor = (identity, model) => 'codex-sub-' + createHash('sha256').update(identity + '\0' + model).digest('hex').slice(0, 40);
  const emptyCache = () => ({ rows: [], accountByService: new Map(), blocked: new Map(), expires: 0 });
  let cache = emptyCache();
  let flight, restoring, restored, revision = 0;
  const searchCooldowns = new Map();
  const catalogKey = account => 'codex:' + account.id;
  const catalogScope = account => JSON.stringify([account.id, account.accountId]);
  const accountsWithStatus = (preview = false, forDesktop = false) => importedAccounts.quotaAccounts
    ? importedAccounts.quotaAccounts(preview, forDesktop) : importedAccounts();

  function catalogRows(account, models) {
    const username = account.username || subscriptionTokenUsername(account.accessToken);
    return [...models].map(([model, label]) => ({
      id: idFor(account.id, model), name: 'Codex · ' + label, model,
      modelLabel: label, accountUsername: username,
      kind: 'llm', provider: 'codex-subscription', configured: true, credentialMode: 'subscription', endpoint: 'codex://subscription-api',
    }));
  }

  // Retry only when the provider refused the request before accepting a
  // response stream. Never replay a failing stream or an ambiguous send.
  async function withGrant(account, signal, request) {
    if (account.quotaIssue) throw codexFailure(account.quotaIssue);
    try { return await request(account); }
    catch (error) {
      const issue = codexIssue(error);
      if (isCodexProxyIssue(issue)) throw proxyFailure(issue, error);
      if (error?.status === 403) throw codexFailure('access_denied');
      if (error?.status !== 401 || !importedAccounts.renewRejected) throw error;
      signal.throwIfAborted();
      const renewed = await importedAccounts.renewRejected(account, signal);
      signal.throwIfAborted();
      if (!renewed) throw codexFailure('refresh_unavailable');
      try { return await request(renewed); }
      catch (retryError) {
        const retryIssue = codexIssue(retryError);
        if (isCodexProxyIssue(retryIssue)) throw proxyFailure(retryIssue, retryError);
        if (retryError?.status === 401) throw codexFailure('session_rejected');
        throw retryError;
      }
    }
  }

  async function discover(account, current) {
    if (account.quotaIssue) throw codexFailure(account.quotaIssue);
    const models = new Map((account.models ?? []).map(({ id, name }) => [id, name]));
    for (const model of confirmed?.list(account.id) ?? []) if (!models.has(model)) models.set(model, model);
    try {
      const signal = deadline(18_000);
      const discovered = await withGrant(account, signal, grant => discoverModels(grant, signal));
      for (const { id, name } of discovered) models.set(id, name);
      if (catalogSnapshots) await catalogSnapshots.write(catalogKey(account), catalogScope(account),
        [...models].map(([id, label]) => ({ id, label })), () => current === revision);
    } catch (error) {
      if (error.message === 'MODEL_SERVICE_CODEX_SIGNIN_REQUIRED' && catalogSnapshots) {
        await catalogSnapshots.write(catalogKey(account), catalogScope(account), undefined, () => current === revision);
      }
      if (error.message === 'MODEL_SERVICE_CODEX_SIGNIN_REQUIRED' || !models.size) throw error;
    }
    return catalogRows(account, models);
  }

  async function refresh(current) {
    const accounts = await accountsWithStatus().catch(() => []);
    const results = await Promise.allSettled(accounts.map(account => discover(account, current)));
    const rows = [];
    const accountByService = new Map();
    const blocked = new Map();
    for (const [index, result] of results.entries()) {
      if (result.status !== 'fulfilled') {
        const issue = codexIssue(result.reason);
        if (isCodexProxyIssue(issue)) blocked.set(accounts[index].id, issue);
        continue;
      }
      for (const row of result.value) {
        rows.push(row);
        accountByService.set(row.id, accounts[index].id);
      }
    }
    if (current !== revision) return list();
    cache = { rows, accountByService, blocked, expires: Date.now() + (rows.length && !blocked.size ? 60_000 : 10_000) };
    restored = undefined;
    return rows;
  }

  async function list() {
    if (cache.expires > Date.now()) return cache.rows;
    const current = revision;
    flight ??= refresh(current).finally(() => { if (current === revision) flight = undefined; });
    return flight;
  }

  // A failed discovery must not hide other providers or turn an invocation
  // into a missing-model error. Never authorize a call from display metadata.
  function checkBatchProxy({ ids, model }) {
    for (const [accountId, issue] of cache.blocked) {
      if (ids.includes(idFor(accountId, model))) throw codexFailure(issue);
    }
  }

  async function get(id) {
    const rows = await list();
    const row = rows.find(item => item.id === id);
    if (!row && cache.blocked.size) {
      if (!rows.length) throw codexFailure(cache.blocked.values().next().value);
      for (const model of new Set(rows.map(item => item.model))) checkBatchProxy({ ids: [id], model });
    }
    return row;
  }

  async function restoreCatalog(current) {
    const accounts = await importedAccounts.catalogAccounts();
    const groups = await Promise.all(accounts.map(async account => {
      const snapshot = await catalogSnapshots.read(catalogKey(account), catalogScope(account));
      return catalogRows(account, snapshot?.models.map(({ id, label }) => [id, label]) ?? []);
    }));
    if (current === revision && cache.expires <= Date.now()) restored = { rows: groups.flat(), expires: Date.now() + 10_000 };
  }

  async function displayList() {
    if (cache.expires > Date.now()) return cache.rows;
    if (catalogSnapshots && importedAccounts.catalogAccounts) {
      const current = revision;
      if (!restored || restored.expires <= Date.now()) {
        restoring ??= restoreCatalog(current).catch(() => {}).finally(() => { if (current === revision) restoring = undefined; });
        await restoring;
      }
      if (current !== revision) return displayList();
      if (cache.expires > Date.now()) return cache.rows;
      if (restored?.rows.length) {
        void list().catch(() => {});
        return restored.rows;
      }
    }
    return list();
  }

  const readAccountQuota = (account, signal) => withGrant(account, signal, grant => readQuota(grant, signal));

  // Read only the selected grant. Never let a preview, retry of a rejected
  // grant or the batch cache authorize a Desktop login change.
  async function readLiveQuotaForSwitch(id, signal) {
    const account = (await accountsWithStatus(true, true)).find(entry => entry.id === id);
    if (account?.desktopLoginRequired) throw codexFailure('missing_refresh');
    if (!account || account.quotaIssue) throw codexFailure(account?.quotaIssue || 'refresh_unavailable');
    const request = deadline(12_000, signal);
    request.throwIfAborted();
    const live = await readQuota(account, request);
    request.throwIfAborted();
    // Keep the list in sync without refreshing the other subscriptions. A
    // concurrent preview or batch read must never supply the switching value.
    const buckets = Array.isArray(live) ? live : live?.buckets;
    if (snapshots && Array.isArray(buckets) && buckets.length) {
      await snapshots.resolve(['codex', id], id, async () => ({ buckets }), { signal: request }).catch(() => {});
    }
    request.throwIfAborted();
    return live;
  }

  async function quota(signal, preview) {
    const current = revision;
    const accounts = await accountsWithStatus(preview);
    const result = await readSubscriptionQuotas(accounts, readAccountQuota, signal, lifecycleSignal, {
      snapshots, provider: 'codex', preview,
      accountIdentity: account => ({
        id: account.id, username: account.username || subscriptionTokenUsername(account.accessToken) || null,
        ...(account.desktopLoginRequired && { desktopLoginRequired: true }),
      }),
    });
    const plans = new Map(accounts.map(a => [a.id, a.plan]));
    for (const [index, row] of result.accounts.entries()) {
      // A preview never contacts the provider. Keep locally confirmed failures
      // visible even if the last good quota is still in the preview cache.
      const issue = accounts[index].quotaIssue;
      if (preview && issue) {
        row.quotaIssue = issue;
        if (needsCodexLogin(issue)) {
          row.authorizationRequired = true;
          row.buckets = [];
          delete row.stale;
        } else if (!row.stale) row.unavailable = true;
      }
      const verified = confirmed?.list(row.id);
      if (verified?.length) row.confirmedModels = verified;
      const saved = plans.get(row.id);
      if (!row.plan && typeof saved === 'string' && /^[a-zA-Z0-9 _-]{1,32}$/.test(saved)) {
        row.plan = saved;
        row.planFromLogin = true;
      }
    }
    return current === revision ? result : quota(signal, preview);
  }

  function invalidate() {
    revision += 1;
    flight = undefined;
    restoring = undefined;
    restored = undefined;
    cache = emptyCache();
    searchCooldowns.clear();
  }

  async function batchRow(id, model) {
    const rows = await list();
    checkBatchProxy({ ids: [id], model });
    if (!rows.some(row => row.model === model)) throw Error('MODEL_SERVICE_LLM_UNAVAILABLE');
    const account = (await accountsWithStatus()).find(a => idFor(a.id,model) === id);
    if (!account) throw Error('MODEL_SERVICE_CODEX_SIGNIN_REQUIRED');
    if (account.quotaIssue) throw codexFailure(account.quotaIssue);
    return catalogRows(account, new Map([[model,model]]))[0];
  }

  async function generate(id, prompt, parts, signal, onPreview, onUsage, reasoningEffort, onTool, generationTimeoutMs = 150000, outputLimit, trialModel) {
    const row = trialModel ? await batchRow(id, trialModel) : await get(id);
    if (!row) throw Error('MODEL_SERVICE_LLM_UNAVAILABLE');
    if (parts.some(part => part.type !== 'image_url')) throw Error('MODEL_SERVICE_ATTACHMENT_UNSUPPORTED');
    const account = (await accountsWithStatus()).find(entry => trialModel
      ? idFor(entry.id,row.model) === id : entry.id === cache.accountByService.get(id));
    if (!account) throw Error('MODEL_SERVICE_CODEX_SIGNIN_REQUIRED');
    const request = deadline(generationTimeoutMs, signal);
    const text = await withGrant(account, request, grant =>
      generateWithDshCodex(grant, row.model, prompt, parts, request, onPreview, onUsage, reasoningEffort, onTool, outputLimit));
    if (confirmed && !signal?.aborted && !lifecycleSignal?.aborted) {
      try {
        confirmed.record(account.id,row.model);
        if (trialModel) cache.expires = 0;
      } catch { /* Never discard generated output on a metadata write error. */ }
    }
    return text;
  }

  async function search(id, query, signal, onUsage) {
    const row = await get(id);
    if (!row) throw Error('MODEL_SERVICE_CODEX_SEARCH_UNAVAILABLE');
    const account = (await accountsWithStatus()).find(entry => entry.id === cache.accountByService.get(id));
    if (!account) throw Error('MODEL_SERVICE_CODEX_SIGNIN_REQUIRED');
    const request = deadline(60_000, signal);
    return { ...await withGrant(account, request, grant => searchAccount(grant, row.model, query, request, onUsage)), provider: 'Codex', model: row.model };
  }

  async function listSearch(allowed, pooled) {
    const models = (await list()).filter(({id}) => allowed('llm', 'api:' + id) && allowed('search', 'api:' + id));
    return searchModels.flatMap(model => {
      const rows = models.filter(row => row.model === model);
      if (!rows.length) return [];
      const {name, provider, kind} = rows[0];
      if (!pooled) return rows.map(({id}) => ({id, name, provider, kind, model}));
      return [{id: 'codex-search-' + model, name, provider, kind, model, aliases: rows.map(row => row.id)}];
    });
  }

  async function searchPool({model, aliases}, query, signal, onUsage) {
    const requestSignal = deadline(60_000, signal);
    requestSignal.throwIfAborted();
    const serviceIds = new Set(aliases);
    let current = revision;
    let accounts = new Map((await accountsWithStatus()).map(account => [account.id, account]));
    const candidates = [...accounts.keys()].filter(accountId => serviceIds.has(idFor(accountId, model)));
    let failure;
    for (const accountId of candidates) {
      while (current !== revision) {
        requestSignal.throwIfAborted();
        current = revision;
        accounts = new Map((await accountsWithStatus()).map(account => [account.id, account]));
      }
      requestSignal.throwIfAborted();
      const account = accounts.get(accountId);
      if (!account) continue;
      if (account.quotaIssue) {
        if (!failure || isCodexProxyIssue(account.quotaIssue)) failure = codexFailure(account.quotaIssue);
        continue;
      }
      const cooldownKey = idFor(accountId, model);
      if (searchCooldowns.get(cooldownKey) > Date.now()) {
        failure = Error(rateLimited);
        continue;
      }
      searchCooldowns.delete(cooldownKey);
      try {
        const result = await withGrant(account, requestSignal, grant => searchAccount(grant, model, query, requestSignal, onUsage));
        requestSignal.throwIfAborted();
        return { ...result, provider: 'Codex', model };
      } catch (error) {
        requestSignal.throwIfAborted();
        if (error.message === rateLimited) {
          searchCooldowns.set(cooldownKey, Date.now() + (error.retryAfterMs ?? 60_000));
          failure = error;
        } else if (error.message === signInRequired) {
          failure ??= error;
        } else {
          throw error;
        }
      }
    }
    requestSignal.throwIfAborted();
    throw failure ?? Error(signInRequired);
  }

  async function generateImage(input,signal,authorize) {
    const body=codexImageBody(input);
    const row=await get(input.id);
    if(!row) throw Error('MODEL_SERVICE_LLM_UNAVAILABLE');
    const account=(await accountsWithStatus()).find(a=>a.id===cache.accountByService.get(row.id));
    if(!account) throw Error(signInRequired);
    const request=deadline(300000,signal);
    return withGrant(account,request,grant=>{
      authorize();
      return requestCodexImage(grant,body,request);
    });
  }

  return { generateImage, batchRow, checkBatchProxy, get, belongsTo: (row, account) => row.id === idFor(account.id, row.model), list, quota, readLiveQuotaForSwitch, generate, search, listSearch, searchPool, invalidate, displayList,
    pending: () => Boolean(flight || restoring), displaySnapshot: () =>
    cache.expires > Date.now() ? cache.rows : restored?.expires > Date.now() ? restored.rows : [] };
}
