/**
 * OpenAI 兼容模型的目录发现。
 *
 * 兼容接口的连接只保存一个默认 `model`，所以不发现时界面永远只列一个模型。
 * 这里按连接的 `/v1/chat/completions` 推导出同源的 `/v1/models`，把该服务真实
 * 提供的聊天模型都列出来。没有密钥也照常尝试：有的兼容服务本身公开目录。
 *
 * 发现失败不能影响已保存的连接：调用方保留原来的单模型行。
 */

/** 由 chat/completions 端点推导同源 models 端点；无法推导时返回 undefined。 */
export function compatibleModelsEndpoint(endpoint) {
  if (typeof endpoint !== 'string') return undefined;
  const trimmed = endpoint.trim().replace(/\/+$/, '');
  // Strip the whole trailing completion path; `chat` is part of the suffix, not the base.
  const match = /^(https?:\/\/.+?)\/(?:chat\/completions|completions)$/i.exec(trimmed);
  if (!match) return undefined;
  return `${match[1]}/models`;
}

/** 该连接是否属于可由 OpenAI /v1/models 发现的兼容接口。 */
export function isDiscoverableCompatibleConnection(row) {
  return row?.kind === 'llm' && row.provider === 'compatible' && compatibleModelsEndpoint(row.endpoint) !== undefined;
}

const isChatModel = model => {
  // Some compatible catalogs label every entry; keep only conversational ones.
  if (typeof model?.type === 'string' && model.type && model.type !== 'chat') return false;
  return typeof model?.id === 'string' && model.id.length > 0 && model.id.length <= 256;
};

export function normalizeCompatibleCatalog(payload) {
  const list = Array.isArray(payload?.data) ? payload.data : Array.isArray(payload) ? payload : undefined;
  if (!list) throw Error('COMPATIBLE_MODELS_INVALID');
  const seen = new Set();
  return list.flatMap(model => {
    if (!isChatModel(model) || seen.has(model.id)) return [];
    seen.add(model.id);
    const label = typeof model.name === 'string' && model.name.trim() ? model.name.trim() : model.id;
    return [{ model: model.id, modelLabel: label }];
  });
}

/**
 * 读取一个兼容连接的模型目录。
 *
 * `resolveKey` 可能没有密钥；此时不带授权头，让服务自己决定是否公开目录。
 * 结果按连接缓存，失败后短暂退避，避免界面每次都打上游。
 */
export function createCompatibleCatalog({ signal, fetcher = fetch, now = Date.now, cacheMs = 60_000, retryMs = 10_000, timeoutMs = 8000 } = {}) {
  const entries = new Map();

  async function discover(row, resolveKey) {
    const url = compatibleModelsEndpoint(row.endpoint);
    if (!url) return [];
    let key;
    try { key = await resolveKey(); } catch { key = undefined; }
    const response = await fetcher(url, {
      redirect: 'error',
      signal: AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)].filter(Boolean)),
      headers: {
        accept: 'application/json',
        'user-agent': 'RabiRoute (Model Services)',
        ...(typeof key === 'string' && key ? { authorization: 'Bearer ' + key } : {}),
      },
    });
    try {
      if (!response.ok) throw Error('COMPATIBLE_MODELS_HTTP_' + response.status);
      return normalizeCompatibleCatalog(await response.json());
    } finally {
      await response.body?.cancel().catch(() => {});
    }
  }

  return {
    invalidate(connectionId) { entries.delete(connectionId); },

    /** 返回该连接的全部聊天模型；失败时返回空数组，让调用方保留原单行。 */
    async models(row, resolveKey) {
      const id = row.id;
      let entry = entries.get(id);
      // A changed endpoint or credential scope must not reuse a previous catalog.
      const scope = `${row.endpoint}\u0000${row.credentialRevision ?? ''}`;
      if (!entry || entry.scope !== scope) {
        entry = { scope, expires: 0, models: [], retainUntil: 0 };
        entries.set(id, entry);
      }
      const isCurrent = () => entries.get(id) === entry;
      if (entry.retainUntil && entry.retainUntil <= now()) entry.models = [];
      if (now() >= entry.expires) {
        entry.pending ??= discover(row, resolveKey).then(models => {
          entry.models = models;
          entry.expires = now() + cacheMs;
          entry.retainUntil = now() + 6 * 60 * 60_000;
        }, () => {
          // Keep whatever was previously discovered; a transient failure is not
          // evidence that the service dropped its models.
          entry.expires = now() + retryMs;
        }).finally(() => { entry.pending = undefined; });
        await entry.pending;
      }
      return isCurrent() ? entry.models : [];
    },
  };
}
