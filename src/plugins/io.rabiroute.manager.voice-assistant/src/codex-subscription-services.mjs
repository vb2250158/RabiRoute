import { createHash } from 'node:crypto';
import { discoverDshCodexModels, generateWithDshCodex, readDshCodexQuota } from './codex-dsh-http.mjs';
import { subscriptionTokenUsername } from './subscription-oauth.mjs';

export function codexSubscriptionServices({ lifecycleSignal, importedAccounts = async () => [], readQuota = readDshCodexQuota } = {}) {
  const deadline = (ms, signal) => AbortSignal.any([AbortSignal.timeout(ms), lifecycleSignal, signal].filter(Boolean));
  const idFor = (identity, model) => 'codex-sub-' + createHash('sha256').update(identity + '\0' + model).digest('hex').slice(0, 40);
  let cache = { rows: [], accountByService: new Map(), expires: 0 };
  let flight;

  async function discover(account, index) {
    const models = new Map(account.models.map(({ id, name }) => [id, name]));
    try {
      for (const { id, name } of await discoverDshCodexModels(account, deadline(18000))) models.set(id, name);
    } catch (error) {
      if (error.message === 'MODEL_SERVICE_CODEX_SIGNIN_REQUIRED' || !models.size) throw error;
    }
    const username = account.username || subscriptionTokenUsername(account.accessToken);
    return [...models].map(([model, label]) => ({
      id: idFor(account.id, model), name: 'Codex · ' + label + ' · 订阅账号 ' + (index + 1), model,
      modelLabel: label, accountUsername: username,
      kind: 'llm', provider: 'codex-subscription', configured: true, credentialMode: 'subscription', endpoint: 'codex://subscription-api',
    }));
  }

  async function refresh() {
    const accounts = await importedAccounts().catch(() => []);
    const results = await Promise.allSettled(accounts.map(discover));
    const rows = [];
    const accountByService = new Map();
    for (const [index, result] of results.entries()) {
      if (result.status !== 'fulfilled') continue;
      for (const row of result.value) {
        rows.push(row);
        accountByService.set(row.id, accounts[index].id);
      }
    }
    cache = { rows, accountByService, expires: Date.now() + (rows.length ? 60_000 : 10_000) };
    return rows;
  }

  async function list() {
    if (cache.expires > Date.now()) return cache.rows;
    flight ??= refresh().finally(() => { flight = undefined; });
    return flight;
  }

  async function quota(signal) {
    const accounts = await importedAccounts();
    const request = deadline(8000, signal);
    request.throwIfAborted();
    const results = await Promise.allSettled(accounts.map(async account => readQuota(account, request)));
    signal?.throwIfAborted();
    lifecycleSignal?.throwIfAborted();
    return { accounts: results.map((result, index) => result.status === 'fulfilled'
      ? { number: index + 1, buckets: result.value }
      : { number: index + 1, buckets: [], unavailable: true }) };
  }

  async function generate(id, prompt, parts, signal, onPreview) {
    const row = (await list()).find(item => item.id === id);
    if (!row) throw Error('MODEL_SERVICE_LLM_UNAVAILABLE');
    if (parts.some(part => part.type !== 'image_url')) throw Error('MODEL_SERVICE_ATTACHMENT_UNSUPPORTED');
    const account = (await importedAccounts()).find(entry => entry.id === cache.accountByService.get(id));
    if (!account) throw Error('MODEL_SERVICE_CODEX_SIGNIN_REQUIRED');
    return generateWithDshCodex(account, row.model, prompt, parts, deadline(150000, signal), onPreview);
  }

  return { list, quota, generate };
}
