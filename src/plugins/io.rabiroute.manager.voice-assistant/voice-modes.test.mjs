import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {setTimeout as delay} from 'node:timers/promises';
import {WebSocketServer} from 'ws';
import {createChatModel} from '@rabilink/desktop-voice-service/chat-model';
import {createVoiceAssistantOwner} from './src/runtime.mjs';
import {createVoiceAssistantAgent} from './src/agent-endpoint.mjs';
import {toRealtimePcm} from '../../../packages/desktop-voice-service/src/realtime-service.mjs';
import {realtimeEndpoint} from '../../../apps/desktop-assistant/src/voice-modes.mjs';
import {openAssistantRuntime} from '../../../apps/desktop-assistant/src/runtime.mjs';
import {openSettingsStore} from '../../../apps/desktop-assistant/src/settings-store.mjs';
import {createVolcengineCatalog} from './src/volcengine-catalog.mjs';

async function until(check){
  for(let n=0;n<300;n++){if(await check())return;await delay(15)}
  assert.fail('Expected a mode event');
}
async function fixture(t,extra={}){
  const root=await mkdtemp(join(tmpdir(),'rabi-voice-mode-'));
  const inputs=[];
  const sdk={async call(id,input){
    return {ok:true,data:{code:0,data:id==='manager.roles.list'?{roles:[{roleId:'A',title:'星河'},{roleId:'B',title:'山月'}],nextCursor:null}:
      id==='manager.personas.resources.reference.read'?{document:'角色正文 '+input.pathParams.roleId,personaConfig:{}}:{}}};
  }};
  sdk.describe=async id=>({operation:{id,contract:{transport:'http',method:'GET',effects:{mode:'read'},request:{body:{kind:'none'}}}}});
  sdk.invokeOperation=async()=>({ok:true,statusCode:200,body:'{}'});
  sdk.openOperation=async()=>({});
  const create=()=>createVoiceAssistantOwner({
    identity:{applicationGenerationId:'app',managerInstanceId:'manager',activationId:'fixture'},
    stateRoot:root,publish(){},signal:new AbortController().signal,clientFactory:async()=>({operations:sdk,close:async()=>{}}),
    speech:{speechControl:{personas:()=>[],models:async()=>[]}},
    modelCatalog:async()=>[{id:'fixture',isDefault:true}],
    createModel:options=>createChatModel({...options,provider:'compatible',endpoint:'https://fixture.invalid/v1/chat/completions',
      resolveCredential:async()=>undefined,fetcher:async(_url,init)=>{
        inputs.push(JSON.parse(init.body));
        return new Response('data: '+JSON.stringify({choices:[{delta:{content:'已完成。'}}]})+'\n\ndata: [DONE]\n\n');
      }}),...extra,
  });
  let owner=await create();
  t.after(async()=>{await owner.dispose();await rm(root,{recursive:true,force:true})});
  const {sessionId}=await owner.state();
  await assert.rejects(owner.command({action:'voice-mode',sessionId,mode:'agent'}),/ASSISTANT_PERSONA_UNAVAILABLE/);
  await owner.command({action:'host-settings',patch:{personaId:'A'}});
  return {inputs,get owner(){return owner},
    async reopen(){await owner.dispose();owner=await create()},
    async mode(mode,options={}){
      const {sessionId}=await owner.state();
      return owner.command({action:'voice-mode',mode,sessionId,...options});
    },
  };
}

test('PCM conversion keeps the 3:2 rate and exact continuity across arbitrary byte splits',()=>{
  const source=Buffer.alloc(32000);
  for(let i=0;i<16000;i++)source.writeInt16LE(Math.round(32767*Math.sin(i/31)),i*2);
  const once=toRealtimePcm()(source);
  assert.equal(once.length,48000);
  const convert=toRealtimePcm();
  const parts=[];
  for(let i=0;i<source.length;i+=137)parts.push(convert(source.subarray(i,i+137)));
  assert.deepEqual(Buffer.concat(parts),once);
});
test('realtime credentials are restricted to the selected endpoint',()=>{
  assert.equal(realtimeEndpoint('wss://example.org/v1/realtime'),'wss://example.org/v1/realtime');
  for(const bad of ['ws://outside.invalid/','wss://a:b@outside.invalid','wss://outside.invalid/?key=secret','https://outside.invalid/'])
    assert.throws(()=>realtimeEndpoint(bad),/ENDPOINT_INVALID/);
});

test('same persona has an independent resumable Agent history while mobile stays in delivery', {timeout:45000}, async t=>{
  const data=await fixture(t);
  const {owner}=data;
  const initial=await owner.state();
  assert.equal(initial.desktopModes.mode,'delivery');
  const first=await data.mode('agent');
  assert.notEqual(first.sessionId,initial.sessionId);
  assert.equal((await owner.state('mobile')).sessionId,initial.sessionId);
  await assert.rejects(owner.command({action:'voice-mode',mode:'delivery',sessionId:initial.sessionId}),/CONTEXT_CHANGED/);
  await owner.command({action:'voice-mode-settings',sessionId:first.sessionId,mode:'agent',patch:{tools:false}});
  await owner.command({action:'text',sessionId:first.sessionId,requestId:'agent-check',text:'第一件事'});
  await until(async()=>!(await owner.state()).activity.pending);
  assert.ok(JSON.stringify(data.inputs[0]).includes('角色正文 A'));
  assert.equal((await owner.messages()).find(row=>row.role==='assistant')?.text,'已完成。');
  assert.equal((await owner.messages('mobile')).messages.length,0);
  await owner.command({action:'mobile-text-submit',sessionId:initial.sessionId,requestId:'01234567-1234-1234-1234-0123456789ab',text:'手机投递'});
  await until(async()=>!(await owner.state()).activity.pending);
  assert.equal((await owner.messages('mobile')).messages[0].text,'手机投递');
  assert.equal((await owner.messages('mobile')).messages.find(row=>row.role==='assistant')?.text,'已完成。');
  assert.ok(!JSON.stringify(data.inputs[0]).includes('rabi_call'));
  assert.ok(JSON.stringify(data.inputs[1]).includes('rabi_call'));
  assert.equal((await owner.messages())[0].text,'第一件事');
  const adapter=createVoiceAssistantAgent(owner,{applicationGenerationId:'a',managerInstanceId:'m',activationId:'t'},()=>{},'local');
  const request=body=>adapter.operations['threads.request']({request:{agentAdapter:'voice-assistant',...body}});
  const listed=await request({action:'list',limit:1});
  assert.equal(listed.data.threads[0].id,initial.sessionId);
  assert.equal(listed.data.nextOffset,1);
  assert.equal((await request({action:'list',offset:1})).data.threads[0].id,first.sessionId);
  assert.equal((await request({action:'read',threadId:initial.sessionId})).data.thread.messages[0].text,'手机投递');
  assert.equal((await request({action:'read',threadId:first.sessionId})).data.thread.messages[0].text,'第一件事');
  assert.equal((await adapter.operations.scan()).agents['voice-assistant'].sessions.length,2);
  assert.equal((await adapter.serviceEndpoint.resolveTarget({threadId:initial.sessionId})).threadId,initial.sessionId);
  const second=await data.mode('agent',{newSession:true});
  assert.notEqual(second.sessionId,first.sessionId);
  await assert.rejects(request({action:'read',threadId:first.sessionId}),/CONTEXT_CHANGED/);
  assert.equal((await owner.messages()).length,0);
  const {sessions}= (await owner.state()).desktopModes.agent;
  assert.equal(sessions.length,2);
  await assert.rejects(data.mode('agent',{sessionKey:'../'}),/CONTEXT_CHANGED/);
  assert.equal((await data.mode('agent',{sessionKey:sessions[1].key})).sessionId,first.sessionId);
  assert.equal((await owner.messages())[0].text,'第一件事');
  await owner.command({action:'persona-select',personaId:'B',sessionId:first.sessionId});
  assert.equal((await owner.state()).desktopModes.agent.sessions.length,0);
  await owner.command({action:'host-settings',patch:{personaId:'A'}});
  await data.reopen();
  assert.equal((await data.owner.state()).sessionId,first.sessionId);
  assert.equal((await data.owner.state()).desktopModes.agent.tools,false);
  assert.equal((await data.owner.messages())[0].text,'第一件事');
  assert.equal((await data.mode('delivery')).sessionId,initial.sessionId);
  assert.equal((await data.owner.messages())[0].text,'手机投递');
});

test('mode-specific saved services bind to the exact endpoint and never expose the saved key', {timeout:40000},async t=>{
  const data=await fixture(t),{owner}=data;
  const row=await owner.saveModelService({kind:'llm',name:'Test service',provider:'compatible',model:'test-chat',
    endpoint:'https://example.invalid/v1/chat/completions',apiKey:'local-demo-only'},()=>{});
  const first=await data.mode('agent');
  await owner.command({action:'voice-mode-settings',mode:'agent',sessionId:first.sessionId,patch:{serviceId:row.id,model:'chat-variant'}});
  await owner.command({action:'text',sessionId:first.sessionId,requestId:'model-demo',text:'角色对话'});
  await until(async()=>!(await owner.state()).activity.pending);
  assert.equal(data.inputs[0]?.model,'chat-variant',JSON.stringify(await owner.messages()));
  const {sessionId}=await data.mode('duplex');
  await owner.command({action:'voice-mode-settings',mode:'duplex',sessionId,patch:{serviceId:row.id}});
  const {desktopModes}=await owner.state();
  assert.equal(desktopModes.duplex.configured,true);
  assert.equal(desktopModes.duplex.endpoint,'wss://example.invalid/v1/realtime');
  assert.ok(!JSON.stringify(desktopModes).includes('local-demo-only'));
  assert.equal((await owner.sessions()).length,1);
  await assert.rejects(owner.command({action:'voice-mode-settings',mode:'duplex',sessionId,
    patch:{serviceId:row.id},key:'unauthorized-replacement'}),/SETTINGS_INVALID/);
  await assert.rejects(owner.command({action:'voice-mode-settings',mode:'duplex',sessionId,
    patch:{silenceMs:99}}),/SETTINGS_INVALID/);
});

async function arkAgent(t) {
  const directory=await mkdtemp(join(tmpdir(),'rabi-ark-agent-'));
  let runtime;
  t.after(async()=>{await runtime?.dispose();await rm(directory,{recursive:true,force:true})});
  const saved=await openSettingsStore(directory,{protect:key=>'wrapped:'+key,unprotect:value=>value.slice(8)});
  const services=saved.modelServices;
  const testCredential=crypto.randomUUID();
  const account=await services.save({kind:'provider',provider:'volcengine',name:'测试',apiKey:testCredential});
  const catalog=createVolcengineCatalog({fetcher:async()=>Response.json({data:[
    {id:'chat-model',domain:'LLM'},{id:'responses-model',domain:'LLM',api_supported:{responses:true}},
    {id:'reference-only',domain:'LLM',api_supported:{responses:false,chat:false}},
    {id:'image-model',domain:'ImageGeneration'},
  ]})});
  const rows=await catalog.list(services);
  const calls=[],lookups=[],models=[],resolved=[];
  const source={list:async()=>rows};
  const open=()=>openAssistantRuntime({
    directory,modeRoleReady:()=>true,
    settingsStore:{...saved,
      modelServices:{...services,async resolve(id){resolved.push(id);return services.resolve(id)}},
      async agentModelCatalog(id){lookups.push(id);return source.list(id)},
    },
    createModel(options){
      models.push(options);
      return createChatModel({...options,fetcher:async(url,init)=>{
        calls.push({url,body:JSON.parse(init.body),key:init.headers.authorization});
        return new Response(url.endsWith('/responses')?
          'data: {"type":"response.output_text.delta","delta":"完成"}\n\ndata: {"type":"response.completed","response":{"status":"completed"}}\n\n':
          'data: {"choices":[{"delta":{"content":"完成"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n');
      }});
    },
  });
  runtime=await open();
  const command=request=>runtime.command({sessionId:runtime.conversation.getSessionId(),...request});
  return {get runtime(){return runtime},source,rows,calls,lookups,models,resolved,services,account,testCredential,
    async reopen(){await runtime.dispose();runtime=await open()},
    async saved(){return JSON.parse(await readFile(join(directory,'desktop-voice.json'),'utf8'))},
    mode:mode=>command({action:'voice-mode',mode}),
    set:(patch,mode='agent')=>command({action:'voice-mode-settings',mode,patch}),
    async send(requestId){
      await command({action:'text',requestId,text:'测试'});
      await until(()=>!runtime.conversation.activity().pending);
    },
  };
}

test('Agent restores the exact Ark model and account, routes both protocols and never offers them to duplex',async t=>{
  const f=await arkAgent(t);
  const [chat,responses,reference,image]=f.rows;
  await f.runtime.state();
  assert.deepEqual(f.lookups,[]);
  await f.mode('agent');
  await until(async()=> (await f.runtime.state()).desktopModes.catalog.some(item=>item.id===chat.id));
  const {catalog}= (await f.runtime.state()).desktopModes;
  assert.deepEqual(catalog.filter(row=>row.provider==='volcengine'),[chat,responses].map(({id,name,model,provider})=>
    ({id,name,model,provider,modelLocked:true})));
  for(const serviceId of [reference.id,image.id,chat.connectionId,f.account.id,'cm-unknown']){
    await assert.rejects(f.set({serviceId}),/MODEL_SERVICE_NOT_FOUND/);
  }
  await assert.rejects(f.set({serviceId:chat.id,model:responses.model}),/MODE_SETTINGS_INVALID/);
  await f.set({serviceId:chat.id,tools:false});
  assert.equal(f.runtime.agentServiceId,chat.id);
  assert.equal(f.runtime.conversation.agentServiceId,chat.id);
  await f.send('chat');
  assert.equal(f.models[0].agentModelService.id,chat.id);
  assert.equal(f.calls[0].url,chat.endpoint);
  assert.equal(f.calls[0].body.model,chat.model);
  assert.ok(f.calls[0].body.messages);
  await f.set({serviceId:responses.id});
  const settings=await f.saved();
  assert.equal(settings.agent.model,responses.model);
  assert.equal(settings.agent.serviceId,responses.id);
  assert.ok(!JSON.stringify(settings).includes(f.testCredential));
  assert.doesNotMatch(JSON.stringify(settings),/arkProtocol|connectionId|providerAccountId/);
  const before=f.lookups.length;
  await f.reopen();
  assert.equal(f.lookups.length,before);
  assert.equal(f.runtime.agentServiceId,responses.id);
  await f.send('responses');
  assert.ok(f.lookups.slice(before).every(id=>id===responses.id));
  assert.equal(f.calls[1].url,chat.endpoint.replace('/chat/completions','/responses'));
  assert.equal(f.calls[1].body.model,responses.model);
  assert.ok(f.calls[1].body.input);
  assert.equal(f.models[1].agentModelService.id,responses.id);
  assert.ok(f.calls.every(call=>call.key==='Bearer '+f.testCredential));
  assert.deepEqual(f.resolved,[chat.connectionId,responses.connectionId]);
  await f.mode('duplex');
  assert.equal(f.runtime.agentServiceId,'');
  assert.ok(!(await f.runtime.state()).desktopModes.catalog.some(row=>row.id===responses.id));
  await assert.rejects(f.set({serviceId:responses.id},'duplex'),/MODEL_SERVICE_NOT_FOUND/);
});

test('Agent verifies the catalog, destination and account revision before releasing the key to a prepared model',async t=>{
  const f=await arkAgent(t), [row]=f.rows;
  await f.mode('agent');
  for(const patch of [{endpoint:'https://fixture.invalid/v1/chat/completions'},{configured:false},
    {connectionId:f.account.id},{providerAccountId:'other-account'},{arkProtocol:'unknown'},
    {arkOperation:'translation'},{invocation:'invoke-ark'},{invocation:null}]){
    f.source.list=async()=>[{...row,...patch}];
    await assert.rejects(f.set({serviceId:row.id}),/MODEL_SERVICE_NOT_FOUND/);
  }
  f.source.list=async()=>[row];
  await f.set({serviceId:row.id});
  await f.send('bound');
  const {resolveCredential}=f.models[0];
  await assert.rejects(resolveCredential('https://fixture.invalid/v1/chat/completions'),/CONNECTION_CHANGED/);
  f.source.list=async()=>[{...row,model:'unexpected'}];
  await assert.rejects(resolveCredential(row.endpoint),/CONNECTION_CHANGED/);
  f.source.list=async()=>[{...row,arkOperation:'translation',invocation:'invoke-ark'}];
  await assert.rejects(resolveCredential(row.endpoint),/MODEL_SERVICE_NOT_FOUND/);
  f.source.list=async()=>[];
  await assert.rejects(resolveCredential(row.endpoint),/MODEL_SERVICE_NOT_FOUND/);
  f.source.list=async()=>{
    await f.services.save({kind:'provider',id:f.account.id,name:'测试',provider:'volcengine',arkApiKey:'rotated-during-lookup'});
    return [row];
  };
  await assert.rejects(resolveCredential(row.endpoint),/CONNECTION_CHANGED/);
  assert.deepEqual(f.resolved,[row.connectionId]);
  f.source.list=async()=>[row];
  const previous=f.services.resolve;
  f.services.resolve=async id=>{
    const key=await previous(id);
    await f.services.save({kind:'provider',id:f.account.id,name:'测试',provider:'volcengine',arkApiKey:'replacement-key'});
    return key;
  };
  await assert.rejects(resolveCredential(row.endpoint),/CONNECTION_CHANGED/);
  await f.mode('delivery');
  await assert.rejects(resolveCredential(row.endpoint),/CONNECTION_CHANGED/);
  assert.equal(f.calls.length,1);
});

test('Agent status polls do not wait on an unavailable picker catalog or rediscover it concurrently', {timeout:5000},async t=>{
  const f=await arkAgent(t);
  const gate=Promise.withResolvers();
  f.source.list=()=>gate.promise;
  try{
    await f.mode('agent');
    await Promise.all(Array.from({length:5},()=>f.runtime.state()));
    assert.deepEqual(f.lookups,[undefined]);
    await f.mode('delivery');
    await f.runtime.state();
    assert.deepEqual(f.lookups,[undefined]);
  }finally{gate.resolve([])}
});

test('a lost Ark model stays unbound after restart while the owner can repair or switch it', {timeout:30000},async t=>{
  let status=200;
  const messages=[];
  t.mock.method(globalThis,'fetch',async(url,init)=>{
    if (String(url)==='https://ark.cn-beijing.volces.com/api/v3/models')
      return status===200 ? Response.json({data:[{id:'ark-chat-test',domain:'LLM'}]}) : new Response(null,{status});
    if (init?.method==='POST') messages.push(String(url));
    return new Response(null,{status:404});
  });
  const f=await fixture(t,{createModel:createChatModel});
  const account={kind:'provider',provider:'volcengine',name:'测试'};
  const saved=await f.owner.saveModelService({...account,apiKey:crypto.randomUUID()},()=>{});
  const chosen=(await f.owner.modelServices('subscriptions')).services.find(row=>row.model==='ark-chat-test');
  const pick=id=>f.owner.command({action:'model-service-select',kind:'llm',id});
  await pick(chosen.id);
  assert.equal((await f.owner.state()).settings.llmModel,chosen.model);
  status=401;
  await f.reopen();
  assert.equal((await f.owner.state()).settings.llmModel,'');
  await assert.rejects(pick(chosen.id),/NOT_FOUND/);
  status=200;
  await f.owner.saveModelService({...account,id:saved.id,arkApiKey:crypto.randomUUID()},()=>{});
  assert.equal((await f.owner.state()).settings.llmModel,chosen.model);
  status=403;
  await f.reopen();
  const other=await f.owner.saveModelService({kind:'llm',name:'备选',provider:'compatible',
    endpoint:'https://example.test/v1/chat/completions',model:'backup',apiKey:crypto.randomUUID()},()=>{});
  await pick(other.id);
  assert.equal((await f.owner.state()).settings.llmModel,'backup');
  assert.deepEqual(messages,[]);
});

test('the voice owner meters the selected Agent account and protects it during a turn with a same-name model', {timeout:30000},async t=>{
  const base='https://ark.cn-beijing.volces.com/api/v3/';
  const gate=Promise.withResolvers(),requests=[];
  t.mock.method(globalThis,'fetch',async(url,init)=>{
    if(String(url)===base+'models')return Response.json({data:[{id:'same-model',domain:'LLM',api_supported:{responses:true}}]});
    if(String(url)!==base+'responses')return new Response(null,{status:404});
    requests.push([init.headers.authorization,JSON.parse(init.body).model]);
    await gate.promise;
    return new Response('data: {"type":"response.output_text.delta","delta":"完成"}\n\ndata: {"type":"response.completed","response":{"status":"completed","usage":{"input_tokens":10,"output_tokens":2}}}\n\n');
  });
  const f=await fixture(t,{createModel:createChatModel});
  const account={kind:'provider',provider:'volcengine'};
  await f.owner.saveModelService({...account,name:'账号甲',apiKey:'fixture-a'},()=>{});
  const chosen=await f.owner.saveModelService({...account,name:'账号乙',apiKey:'fixture-b'},()=>{});
  const {sessionId}=await f.mode('agent');
  const picker=async()=> (await f.owner.state()).desktopModes.catalog.filter(row=>row.model==='same-model');
  await until(async()=> (await picker()).length===2);
  const rows=await picker(),selected=rows.find(row=>row.name.startsWith('账号乙'));
  await f.owner.command({action:'voice-mode-settings',sessionId,mode:'agent',patch:{serviceId:selected.id,tools:false}});
  try {
    await f.owner.command({action:'text',sessionId,requestId:'owner-account',text:'测试'});
    await until(()=>requests.length>0);
    await assert.rejects(f.owner.saveModelService({...account,name:'账号乙',id:chosen.id,apiKey:'fixture-c'},()=>{}),/MODEL_SERVICE_IN_USE/);
  }finally{gate.resolve()}
  await until(async()=>!(await f.owner.state()).activity.pending);
  assert.deepEqual(requests,[['Bearer fixture-b','same-model']]);
  for(const {id} of rows)assert.equal((await f.owner.modelUsage({kind:'llm',id})).requests,id===selected.id?1:0);
});

test('direct voice uses real local WebSocket with role instructions, live PCM and global stop, no text or TTS', {timeout:40000},async t=>{
  const wss=new WebSocketServer({host:'127.0.0.1',port:0});
  await once(wss,'listening');
  const wire=[],players=[];
  let rejectSession=false,holdSession=false,peer,authorization,path,recordings=0,released=0,closed=0,acceptAudio;
  t.after(async()=>{for(const client of wss.clients)client.terminate();await new Promise(resolve=>wss.close(resolve))});
  const emit=data=>peer.send(JSON.stringify(data));
  wss.on('connection',(socket,request)=>{
    peer=socket;authorization=request.headers.authorization;path=request.url;
    socket.on('message',(raw,binary)=>{
      assert.equal(binary,false);
      const event=JSON.parse(raw);wire.push(event);
      if(event.type==='session.update'&&!holdSession)emit(rejectSession?{type:'error',error:{message:'untrusted-provider-detail'}}:{type:'session.updated'});
    });
  });
  const deviceFactory=async()=>({
    async configurePresenter(){},async present(){},async close(){closed++},
    createRecording(){recordings++;return {async start(_error,{onPcm}){acceptAudio=onPcm},async dispose(){released++}}},
    async createStreamPlayer({sampleRate}){
      assert.equal(sampleRate,24000);
      const player={events:new EventTarget(),played:0,received:0,stopped:0,destroyed:0,async append(value){player.received+=value.length},
        async play(){player.played++},async finish(){},async stop(){player.stopped++},async destroy(){player.destroyed++}};
      players.push(player);return player;
    },
  });
  const data=await fixture(t,{deviceFactory});
  const {owner}=data;
  const {sessionId}=await data.mode('duplex');
  assert.equal((await owner.state()).desktopModes.duplex.configured,false);
  await owner.command({action:'settings',patch:{electronExecutable:process.execPath,voiceEnabled:true}});
  await assert.rejects(owner.command({action:'start'}),/ASSISTANT_REALTIME_CREDENTIAL_REQUIRED/);
  await assert.rejects(owner.command({action:'text',requestId:'test-chat',text:'测试',sessionId}),/REALTIME_VOICE_ONLY/);
  assert.equal(recordings,0);
  const endpoint='ws://127.0.0.1:'+wss.address().port+'/v1/realtime';
  await owner.command({action:'voice-mode-settings',mode:'duplex',sessionId,key:'local-fixture-secret',patch:{endpoint,model:'fixture-live',voice:'cedar',silenceMs:480}});
  assert.ok(!JSON.stringify(await owner.state()).includes('local-fixture-secret'));
  await owner.command({action:'start'});
  assert.equal(path,'/v1/realtime?model=fixture-live');
  assert.equal(authorization,'Bearer local-fixture-secret');
  assert.match(wire[0].session.instructions,/角色正文 A/);
  assert.equal(wire[0].session.audio.output.voice,'cedar');
  assert.equal(wire[0].session.audio.input.turn_detection.silence_duration_ms,480);
  assert.equal(recordings,1);
  await assert.rejects(data.mode('agent'),/MODE_VOICE_BUSY/);
  await acceptAudio(Buffer.alloc(320));
  await until(()=>wire.length>1);
  assert.equal(wire[1].type,'input_audio_buffer.append');
  assert.equal(Buffer.from(wire[1].audio,'base64').length,480);
  emit({type:'input_audio_buffer.committed',item_id:'in1'});
  emit({type:'conversation.item.input_audio_transcription.completed',item_id:'in1',transcript:'看得清吗'});
  emit({type:'response.created',response:{id:'r1'}});
  emit({type:'response.output_audio_transcript.delta',response_id:'r1',delta:'看得清'});
  emit({type:'response.output_audio.delta',item_id:'out1',response_id:'r1',content_index:0,delta:Buffer.alloc(4800).toString('base64')});
  await until(()=>players[0]?.received===4800);
  assert.equal(players[0].played,1);
  assert.equal((await owner.state()).interaction.outputActive,true);
  emit({type:'input_audio_buffer.speech_started'});
  emit({type:'response.output_audio.delta',item_id:'out1',response_id:'r1',content_index:0,delta:Buffer.alloc(4800).toString('base64')});
  await until(()=>players[0].destroyed===1&&wire.some(row=>row.type==='conversation.item.truncate'));
  assert.equal(players[0].received,4800);
  assert.equal(players[0].stopped,1);
  emit({type:'input_audio_buffer.speech_stopped'});
  emit({type:'response.created',response:{id:'r2'}});
  emit({type:'response.output_audio_transcript.done',response_id:'r2',transcript:'我听到了。'});
  emit({type:'response.done',response:{id:'r2',status:'completed'}});
  await until(async()=>(await owner.messages()).length===3);
  await owner.command({action:'mobile-voice-settings',patch:{voiceEnabled:false}});
  await until(()=>peer.readyState===3);
  assert.equal((await owner.state()).voice.phase,'stopped');
  assert.equal(data.inputs.length,0);assert.equal(released,1);assert.equal(closed,1);
  assert.deepEqual((await owner.messages()).map(row=>[row.text,row.status]),[['看得清吗','completed'],['看得清','interrupted'],['我听到了。','completed']]);
  assert.equal((await owner.messages('mobile')).messages.length,0);
  await owner.command({action:'voice-mode-settings',mode:'duplex',sessionId,patch:{interrupt:false}});
  await owner.command({action:'settings',patch:{voiceEnabled:true}});
  await owner.command({action:'start'});
  assert.equal(wire.at(-1).session.audio.input.turn_detection.interrupt_response,false);
  assert.match(wire.at(-1).session.instructions,/看得清吗/);
  const output=id=>{
    emit({type:'response.created',response:{id}});
    emit({type:'response.output_audio.delta',response_id:id,item_id:'out-'+id,content_index:0,delta:Buffer.alloc(4800).toString('base64')});
    emit({type:'response.done',response:{id,status:'completed'}});
  };
  output('r3');
  await until(()=>players[1]?.received===4800);
  emit({type:'input_audio_buffer.speech_started'});
  output('r4');
  await until(async()=>(await owner.state()).interaction.inputPending);
  assert.equal(players[1].stopped,0);
  assert.equal(players.length,2);
  players[1].events.dispatchEvent(new Event('ended'));
  await until(()=>players[2]?.received===4800);
  await owner.command({action:'mute',enabled:false});
  await until(()=>players[2].stopped===1);
  await owner.command({action:'stop'});
  await until(()=>peer.readyState===3);
  const before=recordings;
  rejectSession=true;
  await assert.rejects(owner.command({action:'start'}),/ASSISTANT_REALTIME_REJECTED/);
  assert.equal(recordings,before);
  assert.ok(!JSON.stringify(await owner.state()).includes('untrusted-provider-detail'));
  await owner.command({action:'stop'});
  rejectSession=false;holdSession=true;
  const seen=wire.length;
  const handshaking=assert.rejects(owner.command({action:'start'}),/RESIDENT_START_EXPIRED/);
  await until(()=>wire.length>seen);
  await assert.rejects(owner.command({action:'settings',patch:{voiceEnabled:false,ttsVoice:'x'}}),/CONTEXT_BUSY/);
  await owner.command({action:'mobile-voice-settings',patch:{voiceEnabled:false}});
  await handshaking;
  await until(()=>peer.readyState===3);
  assert.equal(recordings,before);
  assert.equal((await owner.state('voice')).settings.voiceEnabled,false);
  assert.equal((await owner.state()).voice.phase,'stopped');
  await owner.command({action:'voice-mode-settings',mode:'duplex',sessionId,patch:{endpoint:endpoint+'/different'}});
  assert.equal((await owner.state()).desktopModes.duplex.configured,false);
});
