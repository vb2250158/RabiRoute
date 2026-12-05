import { randomUUID } from 'node:crypto';
import { readFile, rename, rm, stat, writeFile } from 'node:fs/promises';

const freshMs = 60_000;
const retainMs = 6 * 60 * 60_000;
const maxBytes = 256 * 1024;
const providers = new Set(['workbuddy-http', 'chatgpt-plan', 'codex-subscription', 'grok-subscription']);

function publicRows(rows) {
  return rows.filter(row => row?.kind === 'llm' && row.configured === true && providers.has(row.provider) &&
    ['id', 'name', 'model', 'endpoint'].every(key => typeof row[key] === 'string'))
    .map(({ id, name, model, provider, endpoint }) => ({
      id, name, model, provider, endpoint, kind: 'llm', configured: true, credentialMode: 'subscription',
    }));
}

/** Display data only. Generating text still resolves the model and authorization live. */
export function createSubscriptionModelCatalogCache({ file, discover, canWrite, now = Date.now }) {
  let snapshot, loading, refreshing;
  let retryAfter = 0;

  async function load() {
    try {
      if ((await stat(file)).size > maxBytes) return;
      const saved = JSON.parse(await readFile(file, 'utf8'));
      if (saved.version === 1 && Number.isFinite(saved.checkedAt) && saved.checkedAt <= now() && Array.isArray(saved.rows)) {
        snapshot = { checkedAt: saved.checkedAt, rows: publicRows(saved.rows) };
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

  function refresh() {
    refreshing ??= discover().then(async rows => {
      const result = { checkedAt: now(), rows: publicRows(rows) };
      snapshot = result;
      await persist(result).catch(() => {});
      return result.rows;
    }).catch(error => {
      retryAfter = now() + 10_000;
      throw error;
    }).finally(() => { refreshing = undefined; });
    return refreshing;
  }

  return async function list() {
    await (loading ??= load());
    const age = snapshot ? now() - snapshot.checkedAt : Infinity;
    if (age >= 0 && age < retainMs) {
      if (age >= freshMs && now() >= retryAfter) void refresh().catch(() => {});
      return snapshot.rows;
    }
    return refresh();
  };
}
