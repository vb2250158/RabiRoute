import { createHash, randomUUID } from 'node:crypto';
import { readdir, readFile, writeFile, rename } from 'node:fs/promises';
import path from 'node:path';
import { Readable } from 'node:stream';
import { transformWindowsSecret } from '../../../../packages/desktop-voice-service/src/windows-secrets.mjs';
import { subscriptionTokenUsername } from './subscription-oauth.mjs';
import { observedResponseTokens, openCodexResponse } from './subscription-responses-http.mjs';
import { codexIssue, isCodexProxyIssue } from './codex-authorization.mjs';

const endpoint = 'https://api.openai.com/v1';
const digest = value => createHash('sha256').update(value).digest('hex');

// Legacy plan accounts appear under the same Codex API in Model Services.
// Use the same CONNECT transport for refresh, discovery and generation.
async function planRequest(url, { method = 'GET', headers, body, signal }) {
  if (body instanceof URLSearchParams) {
    headers = { 'content-type': 'application/x-www-form-urlencoded;charset=UTF-8', ...headers };
    body = body.toString();
  }
  const reply = await openCodexResponse(url, { method, headers, body, signal });
  const status = reply.statusCode;
  if (status !== 200) {
    reply.destroy();
    return { ok: false, status };
  }
  return new Response(Readable.toWeb(reply), { status });
}

export function chatGPTPlanServices({directory=process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA,'RabiRoute','model-accounts','chatgpt'),
  fetcher=planRequest,protect=transformWindowsSecret}={}) {
  const refreshing = new Map();
  async function credential(file) {
    const account=JSON.parse(protect(await readFile(file,'utf8'),true));
    if (account.expiresAt > Date.now()+60000) return account;
    if (!refreshing.has(file)) {
      const refresh=(async()=>{
        const r=await fetcher('https://auth.openai.com/api/accounts/oauth/token',{method:'POST',redirect:'error',signal:AbortSignal.timeout(15000),
          body:new URLSearchParams({grant_type:'refresh_token',client_id:account.clientId,refresh_token:account.refreshToken,resource:endpoint})});
        if(!r.ok) throw Error('MODEL_SERVICE_ACCOUNT_REAUTH_REQUIRED');
        const next=await r.json();
        if(!next.access_token || !next.refresh_token || !(next.expires_in>0) ||
          (next.scope && !next.scope.split(' ').includes('chatgpt.tokens.use.direct'))) throw Error('MODEL_SERVICE_ACCOUNT_REAUTH_REQUIRED');
        const updated={...account,accessToken:next.access_token,refreshToken:next.refresh_token,idToken:next.id_token||account.idToken,expiresAt:Date.now()+next.expires_in*1000};
        const temp=file+'.'+randomUUID()+'.tmp';
        await writeFile(temp,protect(JSON.stringify(updated)),{flag:'wx',mode:0o600});
        await rename(temp,file);
        return updated;
      })().finally(()=>refreshing.delete(file));
      refreshing.set(file,refresh);
    }
    return refreshing.get(file);
  }
  let cached=[],until=0;
  async function catalog(forCall = false) {
    if(!directory) return [];
    const files=await readdir(directory).catch(e=>{if(e.code==='ENOENT')return [];throw e;});
    const entries=files.filter(f=>/^[a-f0-9]{64}\.dpapi$/.test(f)).sort();
    if (!entries.length) return [];
    if(Date.now()<until && cached.every(row=>entries.includes(row.file)) && entries.every(f=>cached.some(row=>row.file===f))) return cached;
    const results=await Promise.allSettled(entries.map(async file=>{
      const grant=await credential(path.join(directory,file));
      const username=subscriptionTokenUsername(grant.idToken);
      const r=await fetcher(endpoint+'/models',{redirect:'error',signal:AbortSignal.timeout(15000),headers:{authorization:'Bearer '+grant.accessToken}});
      if(!r.ok)throw Error('MODEL_SERVICE_PLAN_MODELS_HTTP_'+r.status);
      const body=await r.json();
      return body.data.filter(m=>typeof m.id==='string' && m.id.length<=256).map(m=>({file,row:{
        id:'plan-'+digest(file+'\0'+m.id).slice(0,48),name:'Codex · '+m.id+(entries.length>1?' · '+file.slice(0,8):''),
        modelLabel:m.id,accountUsername:username,
        model:m.id,kind:'llm',provider:'chatgpt-plan',credentialMode:'subscription',configured:true,endpoint:endpoint+'/responses'}}));
    }));
    cached=results.flatMap(r=>r.status==='fulfilled'?r.value:[]);
    if (forCall && !cached.length) {
      const blocked = results.find(r => r.status === 'rejected' && isCodexProxyIssue(codexIssue(r.reason)));
      if (blocked) throw blocked.reason;
    }
    until=Date.now()+60000;
    return cached;
  }
  return {
    async list(){return (await catalog()).map(x=>x.row);},
    async get(id){return (await catalog(true)).find(x=>x.row.id===id)?.row;},
    async generate(id,input,parts,signal,onPreview,onUsage){
      const item=(await catalog(true)).find(x=>x.row.id===id);
      if(!item)throw Error('MODEL_SERVICE_LLM_UNAVAILABLE');
      if(parts.some(part=>part.type!=='image_url'))throw Error('MODEL_SERVICE_ATTACHMENT_UNSUPPORTED');
      const grant=await credential(path.join(directory,item.file));
      const content=[...(input?[{type:'input_text',text:input}]:[]),...parts.map(p=>({type:'input_image',image_url:p.image_url.url}))];
      const r=await fetcher(endpoint+'/responses',{method:'POST',redirect:'error',signal:AbortSignal.any([signal,AbortSignal.timeout(150000)]),
        headers:{authorization:'Bearer '+grant.accessToken,'content-type':'application/json',accept:'text/event-stream'},
        body:JSON.stringify({model:item.row.model,store:false,stream:true,input:[{role:'user',content}]})});
      if(!r.ok)throw Error('MODEL_SERVICE_PLAN_HTTP_'+r.status);
      const reader=r.body.pipeThrough(new TextDecoderStream()).getReader();
      let pending='',text='';
      try{
        for(;;){
          const chunk=await reader.read();
          if(chunk.done)throw Error('MODEL_SERVICE_STREAM_INCOMPLETE');
          pending+=chunk.value;
          let end;
          while((end=pending.indexOf('\n'))>=0){
            const line=pending.slice(0,end).trimEnd();pending=pending.slice(end+1);
            if(!line.startsWith('data:'))continue;
            const data=line.slice(5).trim();
            if(!data||data==='[DONE]')continue;
            const e=JSON.parse(data);
            if(e.type==='response.output_text.delta') {
              text+=e.delta;
              if(text.length<=24000)onPreview?.(text);
            }
            if(text.length>24000)throw Error('MODEL_SERVICE_LLM_OUTPUT_LIMIT');
            const failed=['error','response.failed','response.incomplete'].includes(e.type);
            if(e.type==='response.completed'||failed){
              const sample=observedResponseTokens(e.response);
              if(sample)onUsage?.(sample);
              if(failed)throw Error('MODEL_SERVICE_PLAN_RESPONSE_FAILED');
              if(e.response?.status==='completed' && text.trim())return text;
            }
          }
          if(pending.length>2**20)throw Error('MODEL_SERVICE_LLM_OUTPUT_LIMIT');
        }
      } finally {await reader.cancel();}
    }
  };
}
