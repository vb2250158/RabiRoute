import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { codexIssue, needsCodexLogin } from './codex-authorization.mjs';

export function quotaFailure(error, provider, previous) {
  const issue = provider === 'codex' && codexIssue(error);
  const auth = issue ? needsCodexLogin(issue) : /^MODEL_SERVICE_[A-Z]+_SIGNIN_REQUIRED$/.test(error?.message);
  return {
    ...(!auth && previous ? previous : { buckets: [], unavailable: true }),
    ...(auth && { authorizationRequired: true }),
    ...(issue && { quotaIssue: issue }),
  };
}

const retentionMs = 24 * 60 * 60 * 1000;
const maxEntries = 64;
const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const slotKey = slot => slot[0] + ':' + digest(slot);

export function createQuotaSnapshots({ file, canWrite = () => true, now = Date.now } = {}) {
  const scopes = new Map();
  const flights = new Map();
  let writes = Promise.resolve();
  let loading;

  async function readEntries() {
    if (!file) return new Map();
    try {
      const bytes = await readFile(file);
      if (bytes.length > 256_000) return new Map();
      const entries = JSON.parse(bytes.toString('utf8'));
      if (!Array.isArray(entries)) return new Map();
      return new Map(entries.slice(0, maxEntries).filter(entry =>
        Array.isArray(entry) && typeof entry[0] === 'string' &&
        typeof entry[1]?.scope === 'string' && Number.isFinite(entry[1]?.at)));
    } catch {
      return new Map();
    }
  }

  function persist(entries) {
    if (!file || !canWrite()) return;
    const content = JSON.stringify([...entries].slice(-maxEntries));
    if (content.length > 256_000) return;
    writes = writes.then(async () => {
      if (!canWrite()) return;
      const temporary = file + '.' + randomUUID() + '.tmp';
      await mkdir(dirname(file), { recursive: true });
      try {
        await writeFile(temporary, content, { flag: 'wx', mode: 0o600 });
        if (canWrite()) await rename(temporary, file);
      } finally {
        await rm(temporary, { force: true });
      }
    }).catch(() => {});
  }

  async function resolve(slot, identity, read, { preview = false, signal } = {}) {
    const key = slotKey(slot);
    const scope = digest(identity);
    scopes.set(key, scope);
    loading ??= readEntries();
    const entries = await loading;
    signal?.throwIfAborted();
    const visible = () => {
      const saved = entries.get(key);
      if (!saved || saved.scope !== scope || saved.at > now() || now() - saved.at >= retentionMs ||
          !saved.value || !Array.isArray(saved.value.buckets)) return;
      const active = window => window && (!(window.expiresAt ?? window.resetsAt) || Date.parse(window.expiresAt ?? window.resetsAt) > now());
      const buckets = saved.value.buckets.flatMap(bucket => {
        const windows = Array.isArray(bucket?.windows) ? bucket.windows.filter(active) : [];
        return windows.length ? [{ ...bucket, windows }] : [];
      });
      const credits = Array.isArray(saved.value.credits) ? saved.value.credits.filter(active) : undefined;
      if (buckets.length || credits?.length) return { buckets, ...(credits ? { credits } : {}), stale: true };
    };
    if (scopes.get(key) !== scope) return { buckets: [] };
    if (entries.has(key) && entries.get(key).scope !== scope) {
      entries.delete(key);
      persist(entries);
    }
    if (preview) return visible() ?? { buckets: [] };
    const flightKey = key + scope;
    if (!flights.has(flightKey)) {
      const flight = Promise.resolve().then(read).then(value => {
        signal?.throwIfAborted();
        if (scopes.get(key) !== scope) return { buckets: [] };
        entries.delete(key);
        if (value.buckets.length || value.credits?.length) {
          entries.set(key, { scope, at: now(), value });
          if (entries.size > maxEntries) entries.delete(entries.keys().next().value);
        }
        persist(entries);
        return value;
      }).catch(error => {
        if (scopes.get(key) !== scope) return { buckets: [] };
        const failure = quotaFailure(error, slot[0], visible());
        if (failure.authorizationRequired) {
          entries.delete(key);
          persist(entries);
        }
        return failure;
      }).finally(() => flights.delete(flightKey));
      flights.set(flightKey, flight);
    }
    const value = await flights.get(flightKey);
    signal?.throwIfAborted();
    return value;
  }

  async function clear(slot) {
    const key = slotKey(slot);
    scopes.delete(key);
    loading ??= readEntries();
    const entries = await loading;
    if (entries.delete(key)) persist(entries);
  }

  async function retain(provider, slots) {
    loading ??= readEntries();
    const entries = await loading;
    const retained = new Set(slots.map(slotKey));
    const prefix = provider + ':';
    let changed = false;
    for (const key of new Set([...scopes.keys(), ...entries.keys()])) {
      if (!key.startsWith(prefix) || retained.has(key)) continue;
      scopes.delete(key);
      if (entries.delete(key)) changed = true;
    }
    if (changed) persist(entries);
  }

  return { resolve, clear, retain, flush: () => writes };
}
