import { createHash } from 'node:crypto';
import { validateProviderEndpoint } from './provider-profiles.mjs';
import { runWorkBuddyCli } from './workbuddy-cli.mjs';
import { ARK_CHAT_ENDPOINT } from './ark-chat.mjs';
import { discoverArkModels } from './ark-models.mjs';
export const modelProviders = [
  { id:'compatible',label:'OpenAI / 兼容服务',endpoint:'https://api.openai.com/v1/chat/completions' },
  { id:'volcengine',label:'火山引擎',endpoint:ARK_CHAT_ENDPOINT },
  { id:'workbuddy-cli',label:'WorkBuddy 国内版 · 官方登录',endpoint:'codebuddy://cn',credentialMode:'official-login',hint:'复用本机官方 CodeBuddy 的国内账号登录与额度。刷新模型后选择并保存。' },
  { id:'workbuddy-cn',label:'WorkBuddy 国内版',endpoint:'http://127.0.0.1:18088/v1/chat/completions',hint:'连接已登录国内账号的 WorkBuddy 网关。此处使用网关密钥，不是 CodeBuddy CLI 访问密钥。' },
];
export function validateModelEndpoint(endpoint,provider='compatible') {
  if (provider === 'codex-cli' && endpoint === 'codex://local') return endpoint;
  if(!modelProviders.some(item=>item.id===provider))throw Error('ASSISTANT_MODEL_PROVIDER_INVALID');
  if(provider==='workbuddy-cli') {
    if(endpoint!=='codebuddy://cn')throw Error('ASSISTANT_MODEL_ENDPOINT_INVALID');
    return endpoint;
  }
  let url;try{url=new URL(endpoint)}catch{throw Error('ASSISTANT_MODEL_ENDPOINT_INVALID')}
  const local=['127.0.0.1','localhost','[::1]'].includes(url.hostname);
  if(url.username||url.password||url.search||url.hash||!(url.protocol==='https:'||url.protocol==='http:'&&local))throw Error('ASSISTANT_MODEL_ENDPOINT_INVALID');
  if(provider==='workbuddy-cn'&&!local)throw Error('ASSISTANT_WORKBUDDY_LOCAL_GATEWAY_REQUIRED');
  if(provider==='volcengine'&&endpoint!==ARK_CHAT_ENDPOINT)throw Error('ASSISTANT_MODEL_ENDPOINT_INVALID');
  return url.href;
}
export function modelCredentialRef(provider,endpoint) {return 'llm:'+provider+':'+createHash('sha256').update(validateModelEndpoint(endpoint,provider)).digest('hex')}
export function updateModelProfiles(previous,patch) {
  const old=previous.llmProvider||'compatible',next=patch.llmProvider||old;
  const definition=modelProviders.find(item=>item.id===next);if(!definition)throw Error('ASSISTANT_MODEL_PROVIDER_INVALID');
  const profiles={...previous.llmProfiles,[old]:{endpoint:previous.llmEndpoint,model:previous.llmModel}};
  const current={endpoint:definition.endpoint,model:'',...profiles[next],...(patch.llmEndpoint!==undefined?{endpoint:patch.llmEndpoint}:{}),...(patch.llmModel!==undefined?{model:patch.llmModel}:{})};
  validateModelEndpoint(current.endpoint,next);profiles[next]=current;
  return {...previous,...patch,llmProvider:next,llmEndpoint:current.endpoint,llmModel:current.model,llmProfiles:profiles};
}
export function isArkChatModel(row) {
  return row.kind==='llm' && !row.arkOperation && !row.catalogReference &&
    (row.invocation===undefined || row.invocation==='generate-text') && ['chat','responses'].includes(row.arkProtocol);
}

export async function listArkChatCatalog({endpoint,resolveCredential,fetcher=fetch,signal}) {
  validateModelEndpoint(endpoint,'volcengine');
  const catalog=await discoverArkModels({fetcher,resolveCredential,signal});
  const rows=catalog.filter(isArkChatModel).map(row=>({id:row.model,label:row.modelLabel,arkProtocol:row.arkProtocol}));
  // Keep known non-chat IDs distinct from private endpoints entered by hand.
  const protocols=new Map(catalog.map(row=>[row.model,null]));
  for(const row of rows)protocols.set(row.id,row.arkProtocol);
  return {rows,protocols};
}

/** OpenAI-compatible catalog, also used by the existing DSH WorkBuddy gateway. */
export async function listProviderModels({kind,provider,endpoint,resolveCredential,fetcher=fetch,workbuddyCli,signal}) {
  if(!['llm','asr','tts'].includes(kind))throw Error('MODEL_CATALOG_KIND_INVALID');
  if(kind==='llm'&&provider==='workbuddy-cli') {
    validateModelEndpoint(endpoint,provider);
    return runWorkBuddyCli({timeoutMs:20000,cli:workbuddyCli});
  }
  if(provider==='native')throw Error('MODEL_CATALOG_UNAVAILABLE');
  if (kind !== 'llm' && provider !== 'compatible') throw Error('MODEL_CATALOG_UNAVAILABLE');
  if(provider==='volcengine')return (await listArkChatCatalog({endpoint,fetcher,resolveCredential,signal})).rows;
  const url=new URL(kind==='llm'?validateModelEndpoint(endpoint,provider):validateProviderEndpoint(endpoint,provider));
  if(url.username||url.password||url.search||url.hash)throw Error('MODEL_CATALOG_ENDPOINT_INVALID');
  const path=url.pathname.replace(/\/(chat\/completions|audio\/(transcriptions|speech))\/?$/,'/models');
  if(path===url.pathname)throw Error('MODEL_CATALOG_UNAVAILABLE');
  url.pathname=path;
  const key=await resolveCredential();
  if(url.hostname==='api.openai.com'&&key?.startsWith('ck_'))throw Error('MODEL_CREDENTIAL_PROVIDER_MISMATCH');
  const result=await fetcher(url,{headers:key?{Authorization:'Bearer '+key}:{},signal:AbortSignal.timeout(15000),redirect:'error'});
  if(!result.ok)throw Error('MODEL_CATALOG_HTTP_'+result.status);
  const reader=result.body?.getReader();if(!reader)throw Error('MODEL_CATALOG_EMPTY');
  let size=0;const chunks=[];
  try{for(;;){const item=await reader.read();if(item.done)break;size+=item.value.length;if(size>1024*1024)throw Error('MODEL_CATALOG_LIMIT');chunks.push(item.value)}}finally{await reader.cancel();reader.releaseLock()}
  let data;try{data=JSON.parse(Buffer.concat(chunks).toString('utf8'))}catch{throw Error('MODEL_CATALOG_INVALID')}
  if(!Array.isArray(data.data))throw Error('MODEL_CATALOG_INVALID');
  const unique=new Map();
  for(const model of data.data.slice(0,1000))if(typeof model.id==='string'&&model.id.length<=256&&model.id.trim())unique.set(model.id,{id:model.id,label:typeof model.name==='string'?model.name.slice(0,256):model.id});
  return [...unique.values()].sort((a,b)=>a.label.localeCompare(b.label));
}
