import { createHash, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { quotaResetTime } from './subscription-quota.mjs';
import { readCatalogWithin } from './catalog-discovery-window.mjs';

const completionEndpoint = 'https://opencode.ai/inference/go/openai/v1/chat/completions';
const modelsEndpoint = 'https://opencode.ai/inference/go/openai/v1/models';
const usageEndpoint = 'https://opencode.ai/zen/go/v1/usage';
const userAgent = 'RabiRoute (Model Services)';
const cacheMs = 60_000;
const retryMs = 10_000;
const retainMs = 6 * 60 * 60_000;

export function normalizeOpenCodeGoQuota(payload, now = Date.now()) {
  const usage = payload?.usage ?? payload;
  const windows = [
    ['rolling', 300],
    ['weekly', 10080],
    ['monthly', 43200],
  ].flatMap(([key, durationMinutes]) => {
    const window = usage?.[key] ?? usage?.[key + 'Usage'];
    const used = window?.percent ?? window?.usagePercent ?? window?.usage_percent;
    if (!Number.isFinite(used)) return [];
    const reset = window.resetsAt ?? window.resetInSec ?? window.resets_in_seconds;
    const instant = typeof reset !== 'number' ? reset : reset > 1e12 ? reset
      : reset > 1e9 ? reset * 1000 : reset >= 0 ? now + reset * 1000 : NaN;
    return [{ remainingPercent: Math.min(100, Math.max(0, 100 - used)), durationMinutes, resetsAt: quotaResetTime(instant ?? NaN) }];
  });
  return windows.length ? [{ id: 'opencode-go', name: null, windows }] : [];
}

export async function readOpenCodeGoQuota(key, signal, fetcher = fetch) {
  const response = await fetcher(usageEndpoint, {
    signal: AbortSignal.any([signal, AbortSignal.timeout(12000)].filter(Boolean)),
    redirect: 'error',
    headers: { authorization: 'Bearer ' + key, accept: 'application/json', 'user-agent': userAgent },
  });
  try {
    if (response.status === 401 || response.status === 403) throw Error('MODEL_SERVICE_OPENCODE_SIGNIN_REQUIRED');
    if (!response.ok) throw Error('MODEL_SERVICE_OPENCODE_USAGE_HTTP_' + response.status);
    return normalizeOpenCodeGoQuota(await response.json());
  } finally {
    await response.body?.cancel().catch(() => {});
  }
}

export function isOpenCodeGoConnection(row) {
  return row?.kind === 'llm' && row.provider === 'compatible' && row.endpoint === completionEndpoint;
}

/**
 * 读取本机 OpenCode 客户端已登录的 opencode-go 凭据。
 *
 * 这台机器上 OpenCode 自己已经登录过（`~/.local/share/opencode/auth.json`），
 * 但 RabiRoute 的 OpenCode 连接并未单独保存密钥，于是 configured 为 false、
 * 目录发现被跳过，界面只剩一个模型。这里回落到那份本机凭据，让同一台机器上
 * 的既有登录也能用于目录发现。只读，不写回、不复制密钥。
 */
export function readLocalOpenCodeCredential(home = process.env.USERPROFILE || process.env.HOME) {
  if (typeof home !== 'string' || !home) return undefined;
  const candidates = [
    join(home, '.local', 'share', 'opencode', 'auth.json'),
    join(home, '.config', 'opencode', 'auth.json'),
  ];
  for (const file of candidates) {
    try {
      const document = JSON.parse(readFileSync(file, 'utf8'));
      const entry = document?.['opencode-go'] ?? document?.opencodeGo;
      if (typeof entry?.key === 'string' && entry.key.trim()) return entry.key.trim();
    } catch { /* try the next known location */ }
  }
  return undefined;
}

export function openCodeGoDisplayRow(row) {
  return {
    ...row,
    catalogProvider: 'opencode-go',
    connectionId: row.id,
    connectionName: row.name,
    modelLabel: row.model,
  };
}

export function createOpenCodeGoCatalog({ signal, fetcher = fetch, now = Date.now, snapshots } = {}) {
  const entries = new Map();

  const unauthorized = code => ['MODEL_SERVICE_LLM_UNAVAILABLE', 'OPENCODE_GO_MODELS_HTTP_401', 'OPENCODE_GO_MODELS_HTTP_403'].includes(code);

  async function discover(resolveKey) {
    const key = await resolveKey();
    if (!key) throw Error('MODEL_SERVICE_LLM_UNAVAILABLE');
    const response = await fetcher(modelsEndpoint, {
      redirect: 'error',
      headers: { authorization: 'Bearer ' + key, 'user-agent': userAgent },
      signal: AbortSignal.any([signal, AbortSignal.timeout(5000)].filter(Boolean)),
    });
    if (!response.ok) throw Error('OPENCODE_GO_MODELS_HTTP_' + response.status);
    const result = await response.json();
    if (!Array.isArray(result?.data)) throw Error('OPENCODE_GO_MODELS_INVALID');
    return result.data.flatMap(model => {
      if (model?.type !== 'chat' || typeof model.id !== 'string' || !model.id || model.id.length > 256) return [];
      const label = typeof model.name === 'string' && model.name ? model.name : model.id;
      return [{ id: model.id, label }];
    });
  }

  return {
    invalidate(id, keepModels = false) {
      const previous = entries.get(id);
      if (!keepModels || !previous) {
        entries.delete(id);
        return;
      }
      entries.set(id, { scope: previous.scope, expires: 0, models: previous.models, retainUntil: previous.retainUntil });
    },
    async models(row, resolveKey, displayWindow, scope) {
      let entry = entries.get(row.id);
      if (!entry || entry.scope !== scope) {
        entry = { scope, expires: 0, models: [] };
        entries.set(row.id, entry);
      }
      const key = 'opencode:' + row.id;
      if (snapshots && scope && displayWindow && !entry.checked) {
        entry.loading ??= snapshots.read(key, scope).then(snapshot => {
          if (!entry.checked) entry.cached = snapshot;
        });
        await entry.loading;
      }
      const isCurrent = () => entries.get(row.id) === entry;
      if (!isCurrent()) return [];
      if (entry.cached?.expiresAt <= now()) entry.cached = undefined;
      if (entry.retainUntil <= now()) entry.models = [];
      if (now() >= entry.expires) {
        entry.pending ??= discover(resolveKey).then(async models => {
          entry.models = models;
          entry.checked = true;
          entry.cached = undefined;
          entry.expires = now() + cacheMs;
          entry.retainUntil = now() + retainMs;
          if (snapshots && scope) await snapshots.write(key, scope, models, isCurrent);
        }, async error => {
          if (unauthorized(error.message)) {
            entry.models = [];
            entry.checked = true;
            entry.cached = undefined;
            if (snapshots && scope) await snapshots.write(key, scope, undefined, isCurrent);
          }
          entry.expires = now() + retryMs;
        }).finally(() => { entry.pending = undefined; });
        if (!displayWindow) await entry.pending;
        else if (!entry.cached && !entry.models.length) await readCatalogWithin(() => entry.pending, () => undefined, displayWindow);
      }
      if (!isCurrent()) return [];
      const discovered = displayWindow && entry.cached ? entry.cached.models : entry.models;
      const models = new Map([[row.model, row.model], ...discovered.map(model => [model.id, model.label])]);
      const displayRow = openCodeGoDisplayRow(row);
      return [...models].map(([model, modelLabel]) => ({
        ...displayRow,
        id: model === row.model ? row.id : 'oc-go-' + createHash('sha256').update(JSON.stringify([row.id, model])).digest('hex').slice(0, 48),
        name: row.name + ' · ' + modelLabel,
        model,
        modelLabel,
      }));
    },
  };
}

export function withOpenCodeGoSession(options, readSessionId) {
  if (options.provider !== 'compatible' || options.endpoint !== completionEndpoint) return options;

  const fetcher = options.fetcher ?? fetch;
  const standaloneSessionId = randomUUID();
  return {
    ...options,
    fetcher(url, init) {
      if (url !== completionEndpoint) return fetcher(url, init);

      const sessionId = readSessionId?.() || standaloneSessionId;
      const sessionHash = createHash('sha256').update(sessionId).digest('hex').slice(0, 32);
      const headers = new Headers(init.headers);
      headers.set('user-agent', userAgent);
      headers.set('x-opencode-session', 'ses_' + sessionHash);
      return fetcher(url, { ...init, headers });
    },
  };
}
