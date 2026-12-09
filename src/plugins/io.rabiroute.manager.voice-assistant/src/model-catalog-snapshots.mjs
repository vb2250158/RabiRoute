import { createHash, randomUUID } from 'node:crypto';
import { readFile, rename, rm, stat, writeFile } from 'node:fs/promises';

const retainMs = 6 * 60 * 60_000;
const maxBytes = 256 * 1024;
const maxEntries = 256;
const maxModels = 512;
const hash = value => createHash('sha256').update(value).digest('hex');

function modelRows(value) {
  if (!Array.isArray(value)) return [];
  return value.slice(0, maxModels).filter(row => typeof row?.id === 'string' && row.id.length > 0 && row.id.length <= 256 &&
    typeof row.label === 'string' && row.label.length <= 512).map(({ id, label }) => ({ id, label }));
}

/** Private, bounded discovery data. A scope is recomputed from the current authorization. */
export function createModelCatalogSnapshots({ file, canWrite, now = Date.now }) {
  const entries = new Map();
  const valid = entry => Number.isFinite(entry.checkedAt) && entry.checkedAt <= now() && now() - entry.checkedAt < retainMs;
  let loading, writing = Promise.resolve();

  async function load() {
    try {
      if ((await stat(file)).size > maxBytes) return;
      const saved = JSON.parse(await readFile(file, 'utf8'));
      if (saved.version !== 1 || !Array.isArray(saved.entries)) return;
      for (const entry of saved.entries.slice(0, maxEntries)) {
        if (/^[a-f0-9]{64}$/.test(entry?.key) && /^[a-f0-9]{64}$/.test(entry.scope) && valid(entry)) {
          entries.set(entry.key, { scope: entry.scope, checkedAt: entry.checkedAt, models: modelRows(entry.models) });
        }
      }
    } catch { /* A failed or missing snapshot is rebuilt by discovery. */ }
  }

  async function persist() {
    if (!canWrite()) return;
    const header = '{"version":1,"entries":[';
    const rows = [];
    let bytes = Buffer.byteLength(header) + 2;
    for (const [key, entry] of [...entries].reverse()) {
      if (!valid(entry)) continue;
      const row = JSON.stringify({ key, ...entry });
      const size = Buffer.byteLength(row) + (rows.length ? 1 : 0);
      if (bytes + size > maxBytes) continue;
      rows.push(row);
      bytes += size;
    }
    const body = header + rows.reverse().join(',') + ']}';
    const pending = file + '.' + randomUUID() + '.tmp';
    try {
      await writeFile(pending, body, { mode: 0o600, flag: 'wx' });
      if (canWrite()) await rename(pending, file);
    } finally {
      await rm(pending, { force: true }).catch(() => {});
    }
  }

  return {
    flush: () => writing,
    async read(source, scope) {
      if (!scope) return undefined;
      await (loading ??= load());
      const entry = entries.get(hash(source));
      if (entry?.scope === hash(scope) && valid(entry)) return { models: entry.models, expiresAt: entry.checkedAt + retainMs };
    },
    async write(source, scope, models, isCurrent = () => true) {
      if (!scope) return;
      await (loading ??= load());
      if (!canWrite() || !isCurrent()) return;
      const key = hash(source);
      entries.delete(key);
      if (models) entries.set(key, { scope: hash(scope), checkedAt: now(), models: modelRows(models) });
      if (entries.size > maxEntries) entries.delete(entries.keys().next().value);
      writing = writing.then(persist).catch(() => {});
      await writing;
    },
  };
}
