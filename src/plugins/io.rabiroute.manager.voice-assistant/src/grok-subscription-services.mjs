import { createHash } from 'node:crypto';
import { readSubscriptionCatalog, readSubscriptionText, subscriptionInput, withSubscriptionResponse } from './subscription-responses-http.mjs';
import { quotaResetTime, readSubscriptionQuotas } from './subscription-quota.mjs';

const origin = 'https://api.x.ai/v1';
const billing = 'https://cli-chat-proxy.grok.com/v1/billing?format=credits';
const chatModel = model => typeof model === 'string' && model && !/imagine|image-|video|embed/i.test(model);
const modelId = (account,model) => 'grok-sub-'+createHash('sha256').update(account.id+'\0'+model).digest('hex').slice(0,40);

export function normalizeGrokQuota(payload) {
  const config = payload?.config;
  const current = Number.isFinite(config?.creditUsagePercent);
  const legacy = Number.isFinite(config?.monthlyLimit?.val) && config.monthlyLimit.val > 0 && Number.isFinite(config?.used?.val);
  if (!current && !legacy) return [];
  const used = current ? config.creditUsagePercent : 100 * config.used.val / config.monthlyLimit.val;
  const resetsAt = quotaResetTime((current ? config.currentPeriod?.end : config.billingPeriodEnd) ?? NaN);
  const start = Date.parse(config.currentPeriod?.start);
  const elapsed = Date.parse(resetsAt) - start;
  const durationMinutes = current && elapsed > 0 ? Math.round(elapsed / 60000)
    : config.currentPeriod?.type === 'USAGE_PERIOD_TYPE_WEEKLY' ? 10080 : null;
  return [{ id: 'grok', name: null, windows: [{ remainingPercent: Math.min(100, Math.max(0, 100 - used)), durationMinutes, resetsAt }] }];
}

export function grokSubscriptionServices({ lifecycleSignal, importedAccounts, request = withSubscriptionResponse, snapshots }) {
  const deadline = (ms, signal) => AbortSignal.any([AbortSignal.timeout(ms),lifecycleSignal,signal].filter(Boolean));
  let cache = { rows:[], accountByService:new Map(), expires:0 }, flight, revision = 0;
  async function discover(account, index) {
    const labels = new Map(account.models.map(model=>[model.id,model.name]));
    const ids = await request('GROK',origin+'/models',account,deadline(18000),async response=>{
      const {data}=await readSubscriptionCatalog(response);
      if(!Array.isArray(data))throw Error('MODEL_SERVICE_GROK_CATALOG_INVALID');
      return data.map(item=>item?.id).filter(chatModel);
    }).catch(error=>{
      if(error.message==='MODEL_SERVICE_GROK_SIGNIN_REQUIRED'||!labels.size)throw error;
      return [...labels.keys()].filter(chatModel);
    });
    return [...new Set(ids)].map(model=>({id:modelId(account,model),
      name:'Grok · '+(labels.get(model) || model)+' · 订阅账号 '+(index+1),model,
      modelLabel: labels.get(model) || model, accountUsername: account.username,
      kind:'llm',provider:'grok-subscription',configured:true,credentialMode:'subscription',endpoint:'grok://subscription-api'}));
  }
  async function refresh(current) {
    const accounts=await importedAccounts();
    const result=await Promise.allSettled(accounts.map(discover));
    const rows=[],accountByService=new Map();
    for(const [index,entry] of result.entries()) {
      if(entry.status!=='fulfilled')continue;
      for(const row of entry.value) {
        rows.push(row);
        accountByService.set(row.id,accounts[index].id);
      }
    }
    if (current !== revision) return list();
    cache={rows,accountByService,expires:Date.now()+(rows.length?60000:10000)};
    return rows;
  }
  async function list() {
    if(cache.expires>Date.now())return cache.rows;
    const current = revision;
    flight??=refresh(current).finally(()=>{if(current === revision) flight=undefined;});
    return flight;
  }
  async function generate(id,prompt,parts,signal,onPreview,onUsage) {
    const model=(await list()).find(row=>row.id===id);
    if(!model)throw Error('MODEL_SERVICE_LLM_UNAVAILABLE');
    const accountId=cache.accountByService.get(id);
    const account=(await importedAccounts()).find(entry=>entry.id===accountId);
    if(!account)throw Error('MODEL_SERVICE_GROK_SIGNIN_REQUIRED');
    const body=JSON.stringify({model:model.model,input:subscriptionInput(prompt,parts),
      instructions:'根据用户给出的输入和附件生成当前文本节点的正文。直接返回正文。',
      store:false,stream:true});
    return request('GROK',origin+'/responses',account,deadline(150000,signal),response=>readSubscriptionText(response,onPreview,onUsage),body);
  }
  async function quota(signal, preview) {
    return readSubscriptionQuotas(await importedAccounts(), (account, requestSignal) =>
      request('GROK', billing, account, requestSignal, async response => normalizeGrokQuota(await readSubscriptionCatalog(response)),
        undefined, { 'x-xai-token-auth': 'xai-grok-cli' }), signal, lifecycleSignal, { snapshots, provider: 'grok', preview });
  }
  return {list,generate,quota, belongsTo: (row, account) => row.id === modelId(account, row.model),
    invalidate() { revision++; cache.expires = 0; flight = undefined; }};

}
