import { randomUUID } from 'node:crypto';
import { readFile, rename, rm, stat, writeFile } from 'node:fs/promises';

const freshMs = 60_000;
const retainMs = 6 * 60 * 60_000;
const maxBytes = 256 * 1024;
const providers = new Set(['workbuddy-http', 'chatgpt-plan', 'codex-subscription', 'grok-subscription']);

function publicRows(rows, excludedProviders) {
  return rows.filter(row => row?.kind === 'llm' && row.configured === true && providers.has(row.provider) && !excludedProviders.includes(row.provider) &&
    ['id', 'name', 'model', 'endpoint'].every(key => typeof row[key] === 'string'))
    .map(({ id, name, model, provider, endpoint, modelLabel }) => ({
      id, name, model, provider, endpoint, kind: 'llm', configured: true, credentialMode: 'subscription',
      ...(typeof modelLabel === 'string' && modelLabel ? { modelLabel } : {}),
    }));
}

/** Display data only. Generating text still resolves the model and authorization live. */
export function createSubscriptionModelCatalogCache({ file, discover, canWrite, now = Date.now, excludedProviders = [] }) {
  let snapshot, loading, refreshing, accountNames, saving;
  let retryAfter = 0, incomplete = false;

  async function load() {
    try {
      if ((await stat(file)).size > maxBytes) return;
      const saved = JSON.parse(await readFile(file, 'utf8'));
      if (saved.version === 1 && Number.isFinite(saved.checkedAt) && saved.checkedAt <= now() && Array.isArray(saved.rows)) {
        snapshot = { checkedAt: saved.checkedAt, rows: publicRows(saved.rows, excludedProviders) };
      }
    } catch { /* Missing or damaged display cache is rebuilt from the model providers. */ }
  }

  async function persist(value) {
    if (!canWrite()) return;
    const body = JSON.stringify({ version: 1, ...value });
    if (Buffer.byteLength(body) > maxBytes) return;
    const pending = file + '.' + randomUUID() + '.tmp';
    try {
      await writeFile(pending, body, { mode: 0o600, flag: 'wx' });
      if (canWrite()) await rename(pending, file);
    } finally {
      await rm(pending, { force: true }).catch(() => {});
    }
  }

  function retained(nowMs) {
    const age = snapshot ? nowMs - snapshot.checkedAt : Infinity;
    return age >= 0 && age < retainMs;
  }

  function displayRows(includeAccountNames) {
    const rows = snapshot?.rows ?? [];
    if (!includeAccountNames || !accountNames?.size) return rows;
    return rows.map(row => {
      const accountUsername = accountNames.get(row.id);
      return accountUsername ? { ...row, accountUsername } : row;
    });
  }

  function refresh() {
    if (refreshing) return refreshing;
    const prior = retained(now()) ? snapshot : undefined;
    refreshing = discover(prior ? displayRows(true) : []).then(async discovery => {
      const rows = Array.isArray(discovery) ? discovery : discovery.rows;
      const complete = Array.isArray(discovery) || discovery.complete;
      const completedAt = now();
      const result = { checkedAt: complete ? completedAt : prior?.checkedAt ?? completedAt, rows: publicRows(rows, excludedProviders) };
      incomplete = !complete;
      retryAfter = complete ? 0 : completedAt + 10_000;
      accountNames = new Map(rows.filter(row => typeof row?.accountUsername === 'string' && row.accountUsername)
        .map(row => [row.id, row.accountUsername]));
      snapshot = result;
      saving = persist(result).catch(() => {});
      await saving;
      return result.rows;
    }).catch(error => {
      retryAfter = now() + 10_000;
      throw error;
    }).finally(() => { refreshing = undefined; });
    return refreshing;
  }

  async function list({ includeAccountNames = false } = {}) {
    await (loading ??= load());
    if (!retained(now())) {
      await refresh();
    } else {
      // Account labels are enriched in the background after restoring a disk snapshot.
      if ((includeAccountNames && !accountNames || incomplete || now() - snapshot.checkedAt >= freshMs) && now() >= retryAfter) {
        void refresh().catch(() => {});
      }
    }
    return displayRows(includeAccountNames);
  }
  list.pending = () => Boolean(refreshing || incomplete);
  list.invalidate = () => {
    const pending = Promise.allSettled([loading, refreshing]);
    loading = pending.then(() => { snapshot = undefined; retryAfter = 0; });
  };
  list.flush = () => saving;
  return list;
}
