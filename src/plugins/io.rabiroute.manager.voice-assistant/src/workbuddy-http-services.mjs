import { spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { setTimeout as delay } from 'node:timers/promises';
import path from 'node:path';
import { resolveWorkBuddyDesktopEntry } from '../../../../packages/desktop-voice-service/src/workbuddy-desktop-launcher.mjs';

const delayLimit = ms => AbortSignal.timeout(ms);
const catalogSettleMs=2300;
const maxCatalogRereads=5;
const modelIds=session=>(session.models?.availableModels??[]).map(model=>model.modelId).sort();
const modelId = name => 'wb-http-'+createHash('sha256').update(name).digest('hex').slice(0,40);

/** Launch the vendor's authenticated loopback API. Only the official client handles the account login. */
export function workBuddyHttpServices({env=process.env,fetcher=fetch,lifecycleSignal,resolveDesktopAuthorization}={}) {
  async function withSession(operation,signal=delayLimit(25000),requestedModel) {
    if(lifecycleSignal)signal=AbortSignal.any([signal,lifecycleSignal]);
    if(process.platform!=='win32'||!env.ProgramFiles)throw Error('MODEL_SERVICE_WORKBUDDY_UNAVAILABLE');
    const desktopAuthorization=await resolveDesktopAuthorization?.();
    const desktopLauncher=desktopAuthorization?.desktopAuth ? await desktopAuthorization.resolveLauncher() : undefined;
    const accessToken=desktopLauncher ? await desktopAuthorization.desktopAuth(desktopLauncher) : undefined;
    const entry=desktopLauncher?.prefix[0] ?? await resolveWorkBuddyDesktopEntry(env.ProgramFiles);
    if(!entry)throw Error('MODEL_SERVICE_WORKBUDDY_UNAVAILABLE');
    signal.throwIfAborted();
    const cwd=await mkdtemp(path.join(tmpdir(),'rabi-workbuddy-api-'));
    const password=randomBytes(32).toString('hex');
    const allowedEnv=accessToken
      ? /^(APPDATA|COMSPEC|HOMEDRIVE|HOMEPATH|HOME|LOCALAPPDATA|PROGRAMDATA|PROGRAMFILES(?:\(X86\))?|SYSTEMDRIVE|SYSTEMROOT|TEMP|TMP|USERDOMAIN|USERNAME|USERPROFILE|WINDIR)$/i
      : /^(APPDATA|LOCALAPPDATA|PROGRAMFILES(?:\(X86\))?|PROGRAMDATA|PATH|PATHEXT|SYSTEMROOT|WINDIR|SYSTEMDRIVE|TEMP|TMP|USERPROFILE|HOME|HOMEDRIVE|HOMEPATH|COMSPEC|HTTPS?_PROXY|NO_PROXY)$/i;
    const childEnv=Object.fromEntries(Object.entries(env).filter(([key])=>allowedEnv.test(key)));
    Object.assign(childEnv,{CODEBUDDY_GATEWAY_PASSWORD:password,CODEBUDDY_FORCE_LITE_WB_BUNDLE:'1',CODEBUDDY_INTERNET_ENVIRONMENT:'internal'});
    if(accessToken)Object.assign(childEnv,{CODEBUDDY_AUTH_TOKEN:accessToken,CODEBUDDY_CODE_DISABLE_BACKGROUND_TASKS:'1'});
    const launcher=accessToken ? desktopLauncher : {executable:process.execPath,prefix:[entry]};
    const args=[...launcher.prefix,'--serve','--host','127.0.0.1','--port','0','--auth','password','--permission-mode','dontAsk','--tools','','--setting-sources','',
      '--strict-mcp-config','--mcp-config','{"mcpServers":{}}','--settings','{"disableAllHooks":true,"enabledPlugins":{}}'];
    const child=spawn(launcher.executable,args,{cwd,env:childEnv,stdio:['pipe','pipe','pipe'],windowsHide:true});
    const closed=new Promise(resolve=>child.once('close',resolve));
    const abort=()=>child.kill();
    signal.addEventListener('abort',abort,{once:true});
    try{
      signal.throwIfAborted();
      const origin=await new Promise((resolve,reject)=>{
        let tail='';
        function read(chunk){
          tail=(tail+chunk.toString()).slice(-16384);
          const match=tail.match(/http:\/\/(?:127\.0\.0\.1|localhost):(\d+)/);
          if(match)resolve('http://127.0.0.1:'+match[1]);
        }
        child.stdout.on('data',read);child.stderr.on('data',read);
        child.once('error',()=>reject(Error('MODEL_SERVICE_WORKBUDDY_START_FAILED')));
        child.once('close',()=>reject(Error('MODEL_SERVICE_WORKBUDDY_EXITED')));
      });
      const headers={authorization:'Bearer '+password,'x-codebuddy-request':'1','content-type':'application/json',accept:'application/json, text/event-stream'};
      async function request(route,method='GET',body){
        const response=await fetcher(origin+'/api/v1/'+route,{method,headers,body:body&&JSON.stringify(body),redirect:'error',signal});
        if(!response.ok)throw Error('MODEL_SERVICE_WORKBUDDY_HTTP_'+response.status);
        return response;
      }
      const accountStatus=await (await request('auth/account/status')).json();
      if(accountStatus.data?.authenticated!==true)throw Error('MODEL_SERVICE_WORKBUDDY_SIGNIN_REQUIRED');
      const conn=await (await request('acp/connect','POST')).json();
      if(!conn.connectionId)throw Error('MODEL_SERVICE_WORKBUDDY_CONNECT_FAILED');
      headers['acp-connection-id']=conn.connectionId;
      if(conn.sessionToken)headers['acp-session-token']=conn.sessionToken;
      let id=0;
      async function rpc(method,params,notify=()=>{}){
        const msg={id:++id,method,jsonrpc:'2.0',params};
        const res=await request('acp','POST',msg);
        function consume(row){
          if(row.method)notify(row);
          if(row.id!==msg.id)return false;
          if(row.error)throw Error('MODEL_SERVICE_WORKBUDDY_RPC_'+row.error.code);
          return true;
        }
        if(res.headers.get('content-type')?.includes('application/json')){
          const row=await res.json();if(consume(row))return row.result;
        } else {
          const reader=res.body.pipeThrough(new TextDecoderStream()).getReader();let pending='';
          try{
            for(;;){
              const chunk=await reader.read();if(chunk.done)break;pending+=chunk.value;
              let end;
              while((end=pending.indexOf('\n'))>=0){
                const line=pending.slice(0,end).trim();pending=pending.slice(end+1);
                const value=line.startsWith('data:')?line.slice(5).trim():line;
                if(!value.startsWith('{'))continue;
                const row=JSON.parse(value);if(consume(row))return row.result;
              }
              if(pending.length>1048576)throw Error('MODEL_SERVICE_WORKBUDDY_RESPONSE_LIMIT');
            }
          }finally{await reader.cancel();}
        }
        throw Error('MODEL_SERVICE_WORKBUDDY_INCOMPLETE');
      }
      const capabilities=await rpc('initialize',{protocolVersion:1,clientCapabilities:{},clientInfo:{name:'RabiRoute',version:'1'}});
      const discover=()=>rpc('session/new',{cwd,mcpServers:[]});
      let session=await discover();
      if(accessToken){
        const startup=JSON.stringify(modelIds(session));
        for(let attempt=0;attempt<maxCatalogRereads;attempt++){
          const ids=modelIds(session);
          if(requestedModel ? ids.includes(requestedModel) : JSON.stringify(ids)!==startup)break;
          await delay(catalogSettleMs,undefined,{signal});
          session=await discover();
        }
      }
      if(requestedModel && !modelIds(session).includes(requestedModel))throw Error('MODEL_SERVICE_WORKBUDDY_MODEL_UNAVAILABLE');
      return await operation({rpc,session,request,capabilities});
    }finally{
      child.kill();await closed;signal.removeEventListener('abort',abort);
      await rm(cwd,{recursive:true,force:true,maxRetries:2}).catch(()=>{});
    }
  }
  let cache,flight;
  async function list() {
    if(cache?.expires>Date.now())return cache.rows;
    if(flight)return flight;
    flight=withSession(async({session})=>{
      const options=session.models?.availableModels??[];
      return options.filter(m=>typeof m.modelId==='string').map(m=>({id:modelId(m.modelId),name:'WorkBuddy · '+(m.name||m.modelId),model:m.modelId,
        kind:'llm',provider:'workbuddy-http',configured:true,credentialMode:'subscription',endpoint:'workbuddy://local-http'}));
    }).then(rows=>{cache={rows,expires:Date.now()+60000};return rows;}).catch(()=>{cache={rows:[],expires:Date.now()+15000};return [];}).finally(()=>{flight=undefined;});
    return flight;
  }
  async function generate(id,input,parts,signal){
    const row=(await list()).find(r=>r.id===id);
    if(!row)throw Error('MODEL_SERVICE_LLM_UNAVAILABLE');
    const prompt=input?[{type:'text',text:input}]:[];
    for(const part of parts){
      const image=part.type==='image_url' && /^data:(image\/png);base64,(.+)$/.exec(part.image_url.url);
      if(!image)throw Error('MODEL_SERVICE_ATTACHMENT_UNSUPPORTED');
      prompt.push({type:'image',mimeType:image[1],data:image[2]});
    }
    return withSession(async({session,rpc})=>{
      const sessionId=session.sessionId;
      await rpc('session/set_model',{sessionId,modelId:row.model});
      let text='';
      const result=await rpc('session/prompt',{sessionId,prompt},event=>{
        const update=event.params?.update;
        if(event.params?.sessionId===sessionId && update?.sessionUpdate==='agent_message_chunk' && update.content?.type==='text')text+=update.content.text;
        if(text.length>24000)throw Error('MODEL_SERVICE_LLM_OUTPUT_LIMIT');
      });
      if(result.stopReason==='refusal'){
        const reason=result._meta?.['codebuddy.ai/errorMessage'];
        if(typeof reason==='string' && /Authentication required/i.test(reason))throw Error('MODEL_SERVICE_WORKBUDDY_SIGNIN_REQUIRED');
        throw Error('MODEL_SERVICE_WORKBUDDY_REQUEST_REFUSED');
      }
      if(result.stopReason!=='end_turn'||!text.trim())throw Error('MODEL_SERVICE_WORKBUDDY_INCOMPLETE');
      return text;
    },AbortSignal.any([signal,delayLimit(120000)]),row.model);
  }
  return {list,generate,withSession};
}
