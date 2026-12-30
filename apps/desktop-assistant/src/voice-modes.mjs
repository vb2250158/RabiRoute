import {readFile,writeFile,rename,unlink} from 'node:fs/promises';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {modelProviders} from '@rabilink/desktop-voice-service/model-providers';
import {openConversationStore} from './conversation-store.mjs';

const modes = ['delivery','agent','duplex'];
const arkEndpoint = modelProviders.find(item=>item.id==='volcengine').endpoint;
const catalogChild = id => typeof id==='string' && id.startsWith('cm-');
const initial = () => ({
  mode:'delivery',agent:{session:'',sessions:[],serviceId:'',model:'',tools:true},
  duplex:{serviceId:'',endpoint:'wss://api.openai.com/v1/realtime',model:'gpt-realtime',
    voice:'marin',silenceMs:600,interrupt:true,transcription:'gpt-4o-mini-transcribe'},
});
const invalid = () => {throw Error('ASSISTANT_MODE_SETTINGS_INVALID')};
const identifier = (value,optional=false) => typeof value==='string' && (optional || value.trim()) &&
  value.length<=256 && !/[\x00-\x1f\x7f]/.test(value) ? value.trim() : invalid();

export function realtimeEndpoint(raw) {
  let url;
  try {url=new URL(raw)} catch {throw Error('ASSISTANT_REALTIME_ENDPOINT_INVALID')}
  const local=['localhost','127.0.0.1','[::1]'].includes(url.hostname);
  if(typeof raw!=='string'||raw.length>2048||url.username||url.password||url.search||url.hash||
      !(url.protocol==='wss:'||local&&url.protocol==='ws:')) throw Error('ASSISTANT_REALTIME_ENDPOINT_INVALID');
  return url.href;
}
function deriveEndpoint(row) {
  const url = new URL(row.endpoint);
  if (!/\/(?:chat\/completions|responses)\/?$/.test(url.pathname)) throw Error('ASSISTANT_REALTIME_ENDPOINT_INVALID');
  url.pathname=url.pathname.replace(/\/(?:chat\/completions|responses)\/?$/,'/realtime');
  url.protocol = url.protocol==='https:'?'wss:':'ws:';
  return realtimeEndpoint(url.href);
}
function duplexSettings(value) {
  const {serviceId,model,voice,silenceMs,interrupt,transcription,endpoint}=value;
  if(typeof interrupt!=='boolean'||!Number.isInteger(silenceMs)||silenceMs<200||silenceMs>5000)invalid();
  return {serviceId:identifier(serviceId,true),endpoint:realtimeEndpoint(endpoint),model:identifier(model),
    voice:identifier(voice),silenceMs,interrupt,transcription:identifier(transcription,true)};
}
function agentSettings(value) {
  if(typeof value.tools!=='boolean')invalid();
  return {serviceId:identifier(value.serviceId,true),model:identifier(value.model,true),tools:value.tools};
}
function decode(value) {
  const {mode,agent,duplex}=value;
  const {session,sessions}=agent;
  if (!modes.includes(mode)||!Array.isArray(sessions)||
      sessions.some(item=>!item||typeof item.key!=='string'||!/^[0-9a-f-]{36}$/.test(item.key)||!Number.isSafeInteger(item.created))||
      (session || mode==='agent')&&!sessions.some(item=>item.key===session))invalid();
  return {mode,duplex:duplexSettings(duplex),agent:{session,sessions,...agentSettings(agent)}};
}

// This index belongs to one persona directory. Only stable keys and non-secret
// preferences go here. Each chat has its usual encrypted SQLite conversation.
export async function openVoiceModes({directory,settings,deliveryStore,createConversation,roleReady,assertCurrent=()=>{}}) {
  const file = join(directory,'desktop-voice.json');
  let config = initial(), active, observer, detach, busy=false, closed=false;
  let openError=false;
  try {config=decode(JSON.parse(await readFile(file,'utf8')))}
  catch(error){if(error.code!=='ENOENT')openError=true}
  const services=()=>settings.modelServices?.list().filter(row=>row.kind==='llm'&&row.provider==='compatible'&&row.configured)??[];
  function service(id) {
    const row=settings.modelServices?.get(id,'llm');
    if(!row||row.provider!=='compatible'||!settings.modelServices.describe(id)?.configured)throw Error('MODEL_SERVICE_NOT_FOUND');
    return row;
  }
  function usableArk(row) {
    if(!catalogChild(row?.id)||row.provider!=='volcengine'||row.kind!=='llm'||row.configured!==true||
       row.catalogReference||!['chat','responses'].includes(row.arkProtocol)||row.endpoint!==arkEndpoint||
       typeof row.connectionId!=='string'||!row.connectionId||typeof row.model!=='string'||!row.model.trim())return false;
    const connection=settings.modelServices?.get(row.connectionId,'llm');
    return connection?.provider==='volcengine'&&connection.endpoint===arkEndpoint&&
      connection.providerAccountId===row.providerAccountId&&settings.modelServices.describe(row.connectionId)?.configured;
  }
  async function agentService(id) {
    if(!catalogChild(id))return service(id);
    const rows=await settings.agentModelCatalog?.(id);
    const row=rows?.find(item=>item?.id===id);
    if(!usableArk(row))throw Error('MODEL_SERVICE_NOT_FOUND');
    return {...row};
  }
  // Only the picker uses this snapshot. A slow provider must not hold up status polling.
  let agentRows=[], refreshAfter=0;
  async function refreshPicker() {
    if(!settings.agentModelCatalog||Date.now()<refreshAfter)return;
    refreshAfter=Infinity;
    try {agentRows=(await settings.agentModelCatalog()).filter(usableArk)}
    catch {agentRows=[]}
    finally {refreshAfter=Date.now()+5000}
  }
  function agentProfile() {
    const {serviceId,model}=config.agent;
    if(!serviceId)return {};
    // Restoring a chat only needs its saved ID and model. Resolve the live account
    // when the model is actually prepared, not while starting resident capture.
    if(catalogChild(serviceId))return {llmEndpoint:arkEndpoint,llmProvider:'volcengine',llmModel:model};
    const row=settings.modelServices?.get(serviceId,'llm');
    return {llmEndpoint:row?.endpoint,llmProvider:'compatible',llmModel:row?.provider==='compatible'?model||row.model:''};
  }
  async function bindAgentModel({endpoint,model,provider}) {
    const {session,serviceId}=config.agent;
    const row=await agentService(serviceId);
    const ark=row.provider==='volcengine';
    const connectionId=ark?row.connectionId:serviceId;
    const verify=()=>{
      assertOpen();
      const current=ark?row:service(serviceId);
      const selectedModel=ark?row.model:config.agent.model||current.model;
      if(config.mode!=='agent'||config.agent.session!==session||config.agent.serviceId!==serviceId||
         provider!==current.provider||endpoint!==current.endpoint||model!==selectedModel||
         (ark&&!usableArk(row)))throw Error('MODEL_SERVICE_CONNECTION_CHANGED');
    };
    verify();
    return {agentModelService:{...row,model},...(ark?{arkProtocol:row.arkProtocol}:{}),
      async resolveCredential(address) {
        if(address!==endpoint)throw Error('MODEL_SERVICE_CONNECTION_CHANGED');
        verify();
        const revision=settings.modelServices.credentialRevision?.(connectionId);
        const verifyCredential=()=>{
          verify();
          if(revision!==settings.modelServices.credentialRevision?.(connectionId))throw Error('MODEL_SERVICE_CONNECTION_CHANGED');
        };
        // Prepared models survive multiple turns. Recheck that this exact account
        // still offers the selected protocol and model before releasing its key.
        if(ark) {
          const current=await agentService(serviceId);
          if(current.connectionId!==connectionId||current.model!==model||current.arkProtocol!==row.arkProtocol)
            throw Error('MODEL_SERVICE_CONNECTION_CHANGED');
          verifyCredential();
        }
        const key=await settings.modelServices.resolve(connectionId);
        verifyCredential();
        if(!key)throw Error('ASSISTANT_MODEL_REQUIRED');
        return key;
      }};
  }
  const delivery = {store:deliveryStore,conversation:createConversation(deliveryStore)};
  const target = ()=>active.conversation;
  async function closeSlot(slot) {
    if(!slot||slot===delivery)return;
    slot.conversation.close();
    try {await slot.conversation.drain()} finally {await slot.store.close()}
  }
  async function acquire(next) {
    if (next.mode==='delivery')return delivery;
    const key=next.mode==='duplex'?'duplex':next.agent.session;
    if (active?.key===key)return active;
    const store=await openConversationStore(join(directory,'voice-chats',key));
    try {
      const conversation=createConversation(store,next.mode==='agent'?{
        get preferences(){return config.agent},
        profile:agentProfile,bindModel:bindAgentModel,
      }:undefined);
      return {store,conversation,key};
    } catch(error){await store.close();throw error}
  }
  // A broken optional history must not disable the resident recorder or mobile delivery.
  try {active=await acquire(config)}
  catch {active=delivery;openError=true;config={...config,mode:'delivery'}}
  const assertOpen=()=>{
    if(closed)throw Error('ASSISTANT_CLOSED');
    assertCurrent();
  };
  async function write(next) {
    const tmp=file+'.'+randomUUID()+'.tmp';
    try {
      await writeFile(tmp,JSON.stringify(next),{mode:0o600});
      assertOpen();
      await rename(tmp,file);
    } finally {await unlink(tmp).catch(()=>{})}
  }
  async function update(request,assertIdle) {
    if(busy)throw Error('ASSISTANT_CONTEXT_BUSY');
    assertOpen();
    if (request.sessionId!==target().getSessionId())throw Error('ASSISTANT_CONTEXT_CHANGED');
    if (activity().pending)throw Error('ASSISTANT_CONTEXT_BUSY');
    if (request.mode!=='delivery'&&!roleReady())throw Error('ASSISTANT_PERSONA_UNAVAILABLE');
    assertIdle();
    const next=structuredClone(config);
    busy=true;
    try {
      if(request.action==='voice-mode'){
        if(!modes.includes(request.mode))invalid();
        next.mode=request.mode;
        if(next.mode==='agent'){
          if(request.sessionKey!==undefined){
            if(!next.agent.sessions.some(item=>item.key===request.sessionKey))throw Error('ASSISTANT_CONTEXT_CHANGED');
            next.agent.session=request.sessionKey;
          }
          if(request.newSession===true||!next.agent.session){
            next.agent.session=randomUUID();
            next.agent.sessions.unshift({key:next.agent.session,created:Date.now()});
          }
        }
      }else if(request.action==='voice-mode-settings'){
        if(!request.patch||typeof request.patch!=='object'||request.mode!==config.mode)invalid();
        if(next.mode==='duplex'){
          const patch={...next.duplex,...request.patch};
          if(patch.serviceId)patch.endpoint=deriveEndpoint(service(identifier(patch.serviceId)));
          next.duplex=duplexSettings(patch);
          if(request.key!==undefined) {
            if(next.duplex.serviceId||typeof request.key!=='string'||/[\x00-\x1f\x7f]/.test(request.key)||
                request.key&&[patch.model,patch.endpoint,patch.voice,patch.transcription].some(value=>value.includes(request.key)))invalid();
            await settings.credentials.set('realtime',next.duplex.endpoint,request.key);
          }
        }else if(next.mode==='agent'){
          Object.assign(next.agent,agentSettings({...next.agent,...request.patch}));
          if(next.agent.serviceId){
            const row=await agentService(next.agent.serviceId);
            if(row.provider==='volcengine'){
              if(request.patch.model!==undefined&&next.agent.model&&next.agent.model!==row.model)invalid();
              next.agent.model=identifier(row.model);
            }
          }
        }else invalid();
      }else invalid();
      const previous=active, slot=await acquire(next);
      try {
        assertIdle();
        if(activity().pending)throw Error('ASSISTANT_CONTEXT_BUSY');
        await previous.conversation.drain();
        await write(next);
      } catch(error) {if(slot!==previous)await closeSlot(slot);throw error}
      openError=false;
      config=next;
      active=slot;
      if(previous!==slot){
        detach?.();
        for(const [fn,unsubscribe] of listeners){unsubscribe();listeners.set(fn,target().subscribe(fn))}
        if(observer){observer.onText?.({responseId:'',text:''});detach=target().observe(observer)}
        await closeSlot(previous);
      }
      target().configure();
      if(next.mode==='agent'&&request.action==='voice-mode-settings')await target().refreshTools();
      return {mode:config.mode,sessionId:target().getSessionId()};
    } finally {busy=false}
  }
  async function status() {
    const {mode,agent,duplex}=config;
    if(mode==='agent')void refreshPicker();
    const catalog=services().map(({id,name,model,endpoint})=>{
      let realtime;
      try {realtime=deriveEndpoint({endpoint})}catch{}
      return {id,name,model,realtime};
    });
    const configured=duplex.serviceId?catalog.some(item=>item.id===duplex.serviceId&&item.realtime===duplex.endpoint)
      :(await settings.credentials.describe('realtime',duplex.endpoint)).configured;
    if(mode==='agent')for(const {id,name,provider,model} of agentRows.filter(usableArk)){
      catalog.push({id,name,provider,model,modelLocked:true});
    }
    return {mode,roleReady:roleReady(),openError,agent:structuredClone(agent),duplex:{...duplex,configured},catalog};
  }
  async function realtime(recentSpeech) {
    if(busy)throw Error('ASSISTANT_CONTEXT_BUSY');
    if(config.mode!=='duplex')return;
    const {duplex}=config;
    if (!roleReady())throw Error('ASSISTANT_PERSONA_UNAVAILABLE');
    const persona=settings.read().persona;
    if (!persona?.trim())throw Error('ASSISTANT_PERSONA_UNAVAILABLE');
    const {serviceId,endpoint}=duplex;
    const verifyService=()=>{
      if(serviceId&&deriveEndpoint(service(serviceId))!==endpoint)throw Error('MODEL_SERVICE_CONNECTION_CHANGED');
    };
    verifyService();
    const key=serviceId?await settings.modelServices.resolve(serviceId):await settings.credentials.resolve('realtime',endpoint);
    if(!key)throw Error('ASSISTANT_REALTIME_CREDENTIAL_REQUIRED');
    assertOpen();verifyService();
    if(duplex!==config.duplex||config.mode!=='duplex')throw Error('ASSISTANT_CONTEXT_CHANGED');
    const history=target().messages().filter(row=>row.status==='completed'&&row.text&&row.text!=='语音消息')
      .slice(-12).map(row=>({role:row.role,text:row.text.slice(0,1024)}));
    const context=history.length||recentSpeech?.length?
      '\n以下是该角色近期对话和唤醒前记录，仅作上下文参考。\n'+JSON.stringify({history,recentSpeech}):'';
    return {...duplex,key,instructions:persona+'\n用当前角色的口吻进行实时语音对话。'+context};
  }
  function activity() {
    const current=target().activity();
    return active===delivery?current:{...current,pending:current.pending+delivery.conversation.activity().pending};
  }
  const listeners=new Map();
  const facade={
    ...Object.fromEntries(['getSessionId','acceptedRequest','messages','contextState','recognitionContext','messageHistory','messageDetails',
      'closeCanvas','beginVisualInput','canvasState','recordSpeechDetails','recordRealtime','finishRealtime','refreshTools',
      'retryContextSave','clearContext','observeCompanion','presentCompanionComment'].map(method=>[method,(...args)=>target()[method](...args)])),
    get mode(){return config.mode},
    get agentServiceId(){return config.mode==='agent'?config.agent.serviceId:''},
    get switching(){return busy},
    delivery:delivery.conversation,status,realtime,update,activity,
    async open(){if(busy)throw Error('ASSISTANT_CONTEXT_BUSY');if(openError)throw Error('ASSISTANT_MODE_READ_FAILED');return target().open()},
    configure(){if(active!==delivery)delivery.conversation.configure();return target().configure()},
    observe(value){observer=value;detach=target().observe(value);return ()=>{observer=undefined;detach?.()}},
    subscribe(fn){const cancel=target().subscribe(fn);listeners.set(fn,cancel);return ()=>{listeners.get(fn)?.();listeners.delete(fn)}},
    async submit(...args){
      if(busy)throw Error('ASSISTANT_CONTEXT_BUSY');
      if(openError)throw Error('ASSISTANT_MODE_READ_FAILED');
      if(config.mode==='duplex')throw Error('ASSISTANT_REALTIME_VOICE_ONLY');
      if(config.mode==='agent'&&!roleReady())throw Error('ASSISTANT_PERSONA_UNAVAILABLE');
      return target().submit(...args);
    },
    close(){closed=true;delivery.conversation.close();if(active!==delivery)target().close()},
    async drain(){await delivery.conversation.drain();if(closed)await closeSlot(active);else if(active!==delivery)await target().drain()},
  };
  return facade;
}
