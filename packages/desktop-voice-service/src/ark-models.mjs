// GET /api/v3/models describes visible versions. Visibility is not a billing
// grant. Never infer an account's paid entitlements from a public model list.
const clean = value => typeof value === 'string' && value.length <= 256 && !/[\x00-\x1f\x7f]/.test(value) ? value.trim() : '';
const normalized = value => clean(value).toLowerCase().replace(/[\s_./-]/g,'');
const values = value => (Array.isArray(value) ? value : [value]).map(normalized).filter(Boolean);
const domains = new Map([
  ['imagegeneration','image'],['videogeneration','video'],['3dgeneration','3d'],
  ['audio','audio'],['embedding','embedding'],['embeddings','embedding'],['llm','llm'],['vlm','llm'],
]);
const outputs = new Map([['text','llm'],['image','image'],['video','video'],['audio','audio'],['3d','3d'],['embedding','embedding']]);
function modelKinds(item,id) {
  const domain = normalized(item.domain);
  const types = values(item.modalities?.output_modalities ?? item.output_modalities);
  // A dubbed video is an output container of Seed Audio, not a second
  // video-generation model, and it is not a streaming speech voice.
  if (domain === 'audio' && types.includes('audio')) return ['audio'];
  if (types.length) return [...new Set(types.map(v=>outputs.get(v)??'other'))];
  if (domain) return [domains.get(domain)??'other'];
  const tasks = values(item.task_type ?? item.type);
  const inferred = tasks.flatMap(task => domains.get(task) || outputs.get(task) ||
    (['textgeneration','chat','completions','responses'].includes(task) ? 'llm' : []));
  if (inferred.length) return [...new Set(inferred)];
  if (/seedream|image-generation|^image-/i.test(id)) return ['image'];
  if (/seedance|video-generation|^video-/i.test(id)) return ['video'];
  if (/^(?:hitem3d|hyper3d)-/i.test(id)) return ['3d'];
  if (/embed|rerank/i.test(id)) return ['embedding'];
  if (/seed-?(?:tts|asr)|speech|audio/i.test(id)) return ['audio'];
  if (/^(doubao-seed(-|$)|doubao-1[.-]|deepseek-|glm-|kimi-|qwen-)/i.test(id)) return ['llm'];
  return ['other'];
}
const enabled = field => field === true || ['enabled','true','supported'].includes(normalized(field)) || field?.enabled === true;
function protocol(item) {
  if (/^doubao-seed-translation-/i.test(item.id)) return undefined;
  const entries = Object.entries(item.api_supported ?? {});
  const chat = entries.find(([key])=>['chat','chatcompletion','chatcompletions','apiv3chatcompletions'].includes(normalized(key)));
  const responses = entries.find(([key])=>['response','responses','apiv3responses'].includes(normalized(key)));
  if (responses && enabled(responses[1])) return 'responses';
  if (chat && enabled(chat[1])) return 'chat';
  if (chat || responses || entries.length) return undefined;
  return values(item.task_type).includes('responses') ? 'responses' : 'chat';
}
// Only the Manager supplies the dedicated transports. A standalone chat
// client can still display these entries without dispatching them as chat.
const specializedRoutes = new Map([
  ['image', [['image', 'imagesgenerations']]],
  ['video', [['video', 'contentsgenerations']]],
  ['3d', [['3d', 'contentsgenerations']]],
  ['audio', [['audio', 'contentsgenerations']]],
  ['embedding', [['multimodal-embedding','embeddingsmultimodal'], ['embedding','embeddings']]],
  ['llm', [['translation', 'responses']]],
]);
function specialized(item,kind,id,supportsOperation) {
  if (!supportsOperation) return [];
  const flags = new Map(Object.entries(item.api_supported ?? {})
    .map(([route,value])=>[normalized(route).replace(/^apiv3/,''),enabled(value)]));
  return (specializedRoutes.get(kind) ?? [])
    .filter(([name,route])=>supportsOperation(name,id) && (!flags.size || flags.get(route)))
    .map(([name])=>name);
}
export function arkModels(payload, supportsOperation) {
  if (!Array.isArray(payload?.data)) throw Error('MODEL_CATALOG_INVALID');
  const result = new Map();
  for (const item of payload.data) {
    const id = clean(item?.id);
    if (!id || item.enabled === false || item.activated === false || item.accessible === false ||
        ['offline','retired','unpublished','disabled','closed','deleted','unavailable'].includes(normalized(item.status)) ||
        ['unactivated','notactivated','disabled','closed','inactive'].includes(normalized(item.activation_status))) continue;
    const baseName = clean(item.name) || id;
    const version = clean(item.version);
    const label = version && !baseName.includes(version) ? baseName+' · '+version : baseName;
    for (const kind of modelKinds(item,id)) {
      const key = kind+':'+id;
      if (result.has(key)) continue;
      const arkProtocol = kind === 'llm' && protocol(item);
      const operations = arkProtocol ? [] : specialized(item,kind,id,supportsOperation);
      const levels = values(item.effort?.supported_levels);
      result.set(key,{kind,model:id,modelLabel:label,
        ...(arkProtocol ? {arkProtocol,...(levels.length ? {reasoningLevels:[...new Set(levels)]} : {})}
          : operations.length ? {arkOperation:operations[0],arkOperations:operations} : {catalogReference:true})});
    }
  }
  return [...result.values()];
}

export async function discoverArkModels({resolveCredential, fetcher=fetch, signal, supportsOperation}) {
  const key = await resolveCredential();
  if (!key) throw Error('MODEL_CATALOG_KEY_REQUIRED');
  const url = new URL('https://ark.cn-beijing.volces.com/api/v3/models');
  const response = await fetcher(url,{headers:{Authorization:'Bearer '+key,Accept:'application/json'},
    signal:AbortSignal.any([signal,AbortSignal.timeout(8000)].filter(Boolean)),redirect:'error'});
  const reader = response.body?.getReader();
  try {
    if (!response.ok) throw Error('MODEL_CATALOG_HTTP_'+response.status);
    if (!reader) throw Error('MODEL_CATALOG_EMPTY');
    let size=0; const chunks=[];
    for (;;) {
      const {done,value}=await reader.read();
      if (done) break;
      if ((size+=value.length)>8*1024*1024) throw Error('MODEL_CATALOG_LIMIT');
      chunks.push(value);
    }
    return arkModels(JSON.parse(Buffer.concat(chunks).toString('utf8')),supportsOperation);
  } finally {
    if (reader) { await reader.cancel().catch(()=>{}); reader.releaseLock(); }
  }
}
