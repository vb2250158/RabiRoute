import {createHash} from 'node:crypto';

/** 由 chat/completions 端点推导同源 models 端点；无法推导时返回 undefined。 */
export function compatibleModelsEndpoint(endpoint) {
  if (typeof endpoint !== 'string') return undefined;
  let url;
  try { url = new URL(endpoint); } catch { return; }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) return;
  const catalog = url.pathname.replace(/\/(?:chat\/)?completions\/*$/i,'/models');
  if (catalog === url.pathname) return;
  url.pathname = catalog;
  return url.href;
}

/** 该连接是否属于可由 OpenAI /v1/models 发现的兼容接口。 */
export function isDiscoverableCompatibleConnection(row) {
  return row?.kind === 'llm' && row.provider === 'compatible' && compatibleModelsEndpoint(row.endpoint) !== undefined;
}

const outputKinds = new Map([
  ['llm',['chat','llm','text','text-generation','chat-completion','chat-completions','completions','responses']],
  ['image',['image','images','image-generation','text-to-image','images-generations']],
  ['video',['video','video-generation','text-to-video','image-to-video','videos']],
  ['tts',['audio','tts','speech','text-to-speech','speech-synthesis','audio-speech']],
  ['asr',['asr','speech-to-text','speech-recognition','transcription','audio-transcriptions']],
  ['speaker',['speaker','speaker-identification']],
].flatMap(([kind,names])=>names.map(name=>[name,kind])));

function kindsOf(model,hints) {
  // Image input on a vision chat model does not establish support for image generation.
  const output = model.output_modalities ?? model.architecture?.output_modalities ?? model.modalities?.output ??
    model.outputModalities ?? model.output_type ?? model.type ?? model.model_type;
  if (output == null || output === '') return hints.get(model.id) ?? hints.get(model.id.toLowerCase()) ?? ['llm'];
  const kinds = new Set();
  for (const value of Array.isArray(output) ? output : [output]) {
    if (typeof value !== 'string') continue;
    const kind = outputKinds.get(value.toLowerCase().trim().replace(/[\s_]+/g,'-'));
    if (kind) kinds.add(kind);
  }
  return [...kinds];
}

export function normalizeCompatibleCatalog(payload, known = []) {
  const list = Array.isArray(payload?.data) ? payload.data : Array.isArray(payload) ? payload : undefined;
  if (!list) throw Error('COMPATIBLE_MODELS_INVALID');
  // Some /models responses only carry IDs. A known media model must not become a chat model.
  const hints = new Map();
  for (const {model,kind} of known) {
    if (!hints.has(model)) hints.set(model,new Set());
    hints.get(model).add(kind);
  }
  for (const [id, kinds] of hints) {
    const lower = id.toLowerCase();
    if (!hints.has(lower)) hints.set(lower, kinds);
  }
  const seen = new Set();
  return list.flatMap(model => {
    if (typeof model?.id !== 'string' || !model.id.trim() || model.id.length > 256 || /[\x00-\x1f\x7f]/.test(model.id)) return [];
    const label = typeof model.name === 'string' && model.name.trim() ? model.name.trim() : model.id;
    return [...kindsOf(model,hints)].flatMap(kind => {
      const key = kind + ':' + model.id;
      if (seen.has(key)) return [];
      seen.add(key);
      // Keep the existing chat catalog shape for consumers that default to the connection kind.
      return [{...(kind==='llm'?{}:{kind}), model:model.id, modelLabel:label, ...(model.owned_by === "rabiroute-peer" ? { peerRoute: true } : {})}];
    });
  });
}

const digest = value => createHash('sha256').update(value).digest('hex');
const childPrefix = connectionId => 'cm-' + digest(connectionId).slice(0,16) + '-';
export const compatibleChildOf = (id,connectionId) => id?.startsWith(childPrefix(connectionId));

/** The saved default keeps its original binding. Every sibling is scoped to its connection and output kind. */
export function compatibleModelRows(row, discovered, references = []) {
  const models = new Map();
  function add({kind = row.kind,model,modelLabel}, reference = false) {
    const key = kind + ':' + model;
    if (!model || models.has(key)) return;
    const primary = kind === row.kind && model === row.model;
    const label = modelLabel || model;
    models.set(key,{
      id:primary ? row.id : childPrefix(row.id)+digest(key).slice(0,40), kind, model, modelLabel:label,
      provider:row.provider, endpoint:row.endpoint, configured:row.configured===true,
      name:primary ? row.name : row.name+' · '+label,
      catalogProvider:'compatible',connectionId:row.id,connectionName:row.name,
      ...(reference ? {catalogReference:true} : {}),
    });
  }
  for (const item of discovered) add(item);
  for (const item of row.models ?? []) add(item);
  add(row);
  // Preserve exact route IDs. Suppress only redundant reference rows.
  if (references.length) {
    const listed = new Set([...models.keys()].map(key => key.toLowerCase()));
    for (const item of references) {
      if (!listed.has((item.kind + ':' + item.model).toLowerCase())) add(item,true);
    }
  }
  return [...models.values()];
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
      return normalizeCompatibleCatalog(await response.json(),row.catalogHints);
    } finally {
      await response.body?.cancel().catch(() => {});
    }
  }

  return {
    invalidate(connectionId) { entries.delete(connectionId); },

    /** 返回已发现的目录，手工配置和参考目录由调用处合并。 */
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
