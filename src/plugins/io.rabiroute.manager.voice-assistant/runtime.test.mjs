import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,readdir,readFile,writeFile} from 'node:fs/promises';
import {createHash,randomUUID} from 'node:crypto';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {PassThrough} from 'node:stream';
import {setTimeout as delay} from 'node:timers/promises';
import {createVoiceAssistantOwner} from './src/runtime.mjs';
import {createVoiceAssistantAgent} from './src/agent-endpoint.mjs';
import {createRabiOperationTools} from './src/operation-tools.mjs';
import {createChatModel} from '@rabilink/desktop-voice-service/chat-model';
import {createAgentProtocol} from '@rabilink/assistant-runtime/protocol';
import {createAgentTurnRuntime} from '@rabilink/assistant-runtime/turn';
import {createModelUsageStore} from '../../../apps/desktop-assistant/src/model-usage-store.mjs';
import {createModelCallHistory} from '../io.rabiroute.manager.video/modelCallStore.mjs';
import {createExternalInferenceModels} from './src/external-inference.mjs';
const identity={applicationGenerationId:'app',managerInstanceId:'manager',activationId:'activation'};
async function fixture(overrides={}){
  const stateRoot=await mkdtemp(join(tmpdir(),'rabi-voice-owner-')),abort=new AbortController(),requests=[],modelPrompts=[],modelRequests=[];
  const speech={speechControl:{personas:()=>[{id:'A',voiceReady:true,defaultModel:'tts',speed:1}],models:async()=>[{id:'asr',capability:'asr',enabled:true,available:true},{id:'tts',capability:'tts',enabled:true,available:true}]}};
  const sdk={async call(id,input){requests.push({id,input});return {ok:true,data:{code:0,data:id==='manager.roles.list'?{roles:[{roleId:'A',title:'人格 A'},{roleId:'B',title:'无本机声线人格'}],nextCursor:null}:id==='manager.personas.resources.reference.read'?{document:'你是人格 '+input.pathParams.roleId,personaConfig:{}}:id==='manager.video.workbench.cli-list'?{providers:overrides.fixtureCliProviders||[]}:{value:'native'}}}}};
  sdk.describe=async id=>({operation:{id,contract:{transport:'http',method:'GET',effects:{mode:'read'},request:{body:{kind:'none'}}}}});sdk.invokeOperation=async()=>({ok:true,statusCode:200,body:'{}'});sdk.openOperation=async()=>({});
  const args={identity,stateRoot,speech,publish(){},signal:abort.signal,clientFactory:async()=>({operations:sdk,close:async()=>{}}),modelCatalog:async()=>[{id:'fixture',label:'fixture',isDefault:true}],createModel:options=>(modelPrompts.push(options.initialPrompts),createChatModel({...options,provider:'compatible',endpoint:'https://example.test/chat/completions',resolveCredential:async()=>undefined,fetcher:async()=>(modelRequests.push(true),new Response('data: '+JSON.stringify({choices:[{delta:{content:'真实公共循环的回答'}}]})+'\n\ndata: [DONE]\n\n'))})),hostOptions:{electronExecutable:process.execPath,workbuddyCli:{node:process.execPath,entry:'workbuddy-fixture'}},...overrides};
  args.hostOptions = { dshHome: join(stateRoot, 'fixture-dsh'), ...args.hostOptions };
  let owner=await createVoiceAssistantOwner(args);
  return {requests,modelPrompts,modelRequests,args,get owner(){return owner},async restart(){await owner.dispose();owner=await createVoiceAssistantOwner(args)},async close(){await owner.dispose();await rm(stateRoot,{recursive:true,force:true,maxRetries:3})}};
}
test('the configured catalog exposes the saved model and provider definitions',async()=>{
  const f=await fixture();
  try {
    const row=await f.owner.saveModelService({kind:'llm',provider:'compatible',name:'Fixture',model:'fixture-chat',endpoint:'https://fixture.test/chat/completions'},()=>{});
    const catalog=await f.owner.modelServices('configured');
    assert.equal(catalog.view,'configured');
    assert.ok(catalog.services.some(item=>item.id===row.id));
    assert.ok(catalog.providers.llm.some(provider=>provider.id==='compatible'));
    assert.ok(catalog.services.every(item=>item.credentialMode!=='subscription'));
  } finally { await f.close(); }
});

test('local, Workbench, shared and external catalogues restore the same persisted subscriptions',async t=>{
  // This fixture owns its catalog. Never scan the developer's signed-in desktop profiles.
  const previous = process.env.LOCALAPPDATA;
  process.env.LOCALAPPDATA = '';
  t.after(() => {
    if (previous === undefined) delete process.env.LOCALAPPDATA;
    else process.env.LOCALAPPDATA = previous;
  });
  const f=await fixture();
  try {
    const row={id:'wb-http-fixture',name:'Fixture subscription',model:'fixture-chat',provider:'workbuddy-http',
      endpoint:'https://fixture.test/chat/completions',kind:'llm',configured:true,credentialMode:'subscription'};
    const cache=join(f.args.stateRoot,'data','voice-assistant','connection','subscription-model-catalog-v1.json');
    await writeFile(cache,JSON.stringify({version:1,checkedAt:Date.now(),rows:[row]}));
    const published={...row,invocation:'generate-text'};
    await f.restart();
    const external=createExternalInferenceModels(f.owner,{models:async()=>[],status:async()=>({})},task=>task());
    // Read the cold cache before Workbench starts its background account-name refresh.
    const local=await f.owner.modelServices('subscriptions');
    const [workbench, shared, denied, publicApi]=await Promise.all([
      f.owner.modelServices('workbench'),
      f.owner.sharedModelServices('llm',(_kind,id)=>id==='api:'+row.id),
      f.owner.sharedModelServices('llm',()=>false), external.catalog(()=>{}),
    ]);
    assert.deepEqual(local,{view:'subscriptions',services:[published],providers:{}});
    assert.deepEqual(workbench.services.filter(item=>item.credentialMode==='subscription'),[published]);
    assert.equal(shared.services[0]?.id,row.id);
    assert.equal(shared.services[0]?.endpoint,undefined);
    assert.deepEqual(denied.services,[]);
    assert.ok(publicApi.models.some(model=>model.id==='api:'+row.id));
  } finally { await f.close(); }
});

test('ambiguous aliases cannot activate a persona, and active voice or companionship blocks another wake', {timeout:12000}, async()=>{
  let wakeStream,aliases=[],activeCompanion;
  const captureId='a'.repeat(32),started=[];
  const wakeEvents=[];
  const emit=(type,fields={})=>wakeStream.write(JSON.stringify({type,captureId,sampleRate:16000,...fields})+'\n');
  const models=['asr','tts'].map(capability=>({id:capability,capability,enabled:true,available:true}));
  const f=await fixture({
    speech:{
      speechControl:{personas:()=>['A','B'].map(id=>({id,voiceReady:true,defaultModel:'tts',speed:1})),models:async()=>models},
      speechRuntimeControl:{
        async openAssistantWake(words,signal){
          aliases=words;
          wakeStream=new PassThrough();
          wakeStream.statusCode=200;
          wakeStream.headers={'content-type':'application/x-ndjson'};
          signal.addEventListener('abort',()=>wakeStream.destroy(),{once:true});
          emit('ready');
          return wakeStream;
        },
        async openAssistantCapture(signal,cursor){
          const capture=new PassThrough();
          capture.statusCode=200;
          capture.headers={'content-type':'application/octet-stream','x-rabispeech-sample-rate':'16000',
            'x-rabispeech-capture-id':captureId,'x-rabispeech-start-sample':String(cursor.sample)};
          signal.addEventListener('abort',()=>capture.destroy(),{once:true});
          started.push(cursor.sample);
          return capture;
        }
      }
    },
    deviceFactory:async()=>({close:async()=>{},configurePresenter:async()=>{},present:async()=>{}}),
    wakePersonaAliases:async()=>[
      {personaId:'A', aliases:['夜雨', '共同']},
      {personaId:'B', aliases:['大肥鱼','共 同']}
    ],
    activeCompanionRole:()=>activeCompanion,
    wakeCompanion:async role=>{wakeEvents.push(role);return undefined},
    readWakeCompanionContext:async()=>undefined
  });
  async function waitFor(predicate){
    for(let attempt=0;attempt<100;attempt++){
      if(await predicate())return;
      await delay(30);
    }
    assert.fail('Expected native wake state did not settle');
  }
  const wake=(alias,replayFromSample)=>emit('wake',{aliasIndex:aliases.indexOf(alias),replayFromSample,observedThroughSample:replayFromSample+500});
  try{
    await f.owner.command({action:'host-settings',patch:{personaId:'A'}});
    await f.owner.submit('人格 A 的历史','a-history');
    await waitFor(async()=>!(await f.owner.state()).activity.pending);
    const aSession=(await f.owner.state()).sessionId;
    await f.owner.command({action:'settings',patch:{voiceEnabled:true}});
    f.owner.startWake();
    await waitFor(()=>aliases.length>0);
    assert.deepEqual(aliases,['夜雨','大肥鱼']);
    assert.equal((await f.owner.state()).hostSettings.wake.conflictingAliases,1);
    const speechRuntime = f.args.speech.speechRuntimeControl;
    const openWake = speechRuntime.openAssistantWake;
    let speechRetiring = true;
    Object.defineProperty(speechRuntime, 'openAssistantWake', {
      get() {
        if (speechRetiring) throw Object.assign(new Error('Speech activation is retiring'), { status: 409 });
        return openWake;
      }
    });
    f.owner.refreshWakePersonas();
    await waitFor(async () => (await f.owner.state()).hostSettings.wake.error === 'Speech activation is retiring');
    const previousWakeStream = wakeStream;
    speechRetiring = false;
    f.owner.refreshWakePersonas();
    await waitFor(() => wakeStream !== previousWakeStream);
    assert.deepEqual(aliases,['夜雨','大肥鱼']);
    activeCompanion='A';
    wake('大肥鱼',160);
    await delay(80);
    assert.deepEqual(started,[]);
    activeCompanion=undefined;
    wake('大肥鱼',800);
    await waitFor(async()=>(await f.owner.state()).voice.phase==='running');
    const b=await f.owner.state();
    assert.equal(b.hostSettings.personaId,'B');
    assert.notEqual(b.sessionId,aSession);
    assert.doesNotMatch(JSON.stringify(await f.owner.messages()),/人格 A 的历史/);
    wake('夜雨',1600);
    await delay(80);
    assert.equal((await f.owner.state()).hostSettings.personaId,'B');
    assert.deepEqual(started,[800]);
    await f.owner.command({action:'stop'});
    wake('夜雨',2400);
    await waitFor(async()=>(await f.owner.state()).voice.phase==='running');
    assert.equal((await f.owner.state()).sessionId,aSession);
    assert.match(JSON.stringify(await f.owner.messages()),/人格 A 的历史/);
    assert.deepEqual(wakeEvents,['B','A']);
  }finally{await f.close()}
});

test('the exit tool waits for the accepted farewell turn, then stops only its linked voice and companion', {timeout:10000}, async()=>{
  const farewell=Promise.withResolvers(), entered=Promise.withResolvers(), receipt=Promise.withResolvers();
  const exitCalls=[];
  const f=await fixture({
    createModel:()=>({async prompt(input){
      const request=JSON.parse(input[0].content);
      if(request.kind==='user-input')return JSON.stringify({
        protocol:request.protocol,requestId:request.requestId,kind:'tool',name:'rabi_exit_companion',arguments:{}
      });
      assert.equal(request.observation.outcome.status,'accepted_after_farewell');
      entered.resolve();
      await farewell.promise;
      return '好，我先休息一下。';
    }}),
    deviceFactory:async()=>({close:async()=>{},configurePresenter:async()=>{},present:async()=>{},
      createRecording:()=>({start:async()=>{},amplitude:()=>0,dispose:async()=>{}})}),
    prepareCompanionExit:roleId=>async guard=>{
      guard();exitCalls.push(roleId);return {sessionId:'activity-fixture',status:'ended'};
    },
    publish(event,data){if(event==='voice_assistant_companion_exit')receipt.resolve(data)}
  });
  try{
    await f.owner.command({action:'host-settings',patch:{personaId:'A'}});
    await f.owner.command({action:'settings',patch:{voiceEnabled:true}});
    await f.owner.command({action:'start'});
    await f.owner.command({action:'mute',enabled:false});
    await f.owner.submit('结束陪伴，去休息吧','end-linked-companion');
    await entered.promise;
    assert.deepEqual(exitCalls,[]);
    assert.equal((await f.owner.state()).voice.phase,'running');
    farewell.resolve();
    assert.deepEqual(await receipt.promise,{
      requestId:'end-linked-companion',sessionId:(await f.owner.state()).sessionId,activitySessionId:'activity-fixture',
      status:'ended',voiceStopped:true
    });
    assert.deepEqual(exitCalls,['A']);
    const state=await f.owner.state();
    assert.equal(state.voice.phase,'stopped');
    assert.equal(state.settings.voiceEnabled,true);
    assert.match(JSON.stringify(await f.owner.messages()),/好，我先休息一下。/);
  }finally{farewell.resolve();await f.close()}
});
test('registered API text uses the saved model and its exact credential, independently of assistant selection',async()=>{
  const fixtureKey=randomUUID(),requests=[],previews=[];
  const f=await fixture({createModel:options=>createChatModel({...options,fetcher:async(endpoint,init)=>{
    requests.push({endpoint,model:JSON.parse(init.body),authenticated:init.headers.authorization==='Bearer '+fixtureKey});
    return new Response('data: {"choices":[{"delta":{"content":"工作台"}}]}\n\ndata: {"choices":[{"delta":{"content":"回复"}}]}\n\ndata: {"usage":{"prompt_tokens":12,"completion_tokens":4}}\n\ndata: [DONE]\n\n');
  }})});
  try{
    const row=await f.owner.saveModelService({kind:'llm',provider:'compatible',name:'Fixture Chat',endpoint:'https://fixture.test/chat/completions',model:'fixture-chat',apiKey:fixtureKey},()=>{});
    const registered=(await f.owner.modelServices('configured')).services.find(candidate=>candidate.id===row.id);
    const shared=(await f.owner.sharedModelServices('llm',(_kind,id)=>id==='api:'+row.id)).services;
    assert.equal(registered.invocation,'generate-text');
    assert.equal(shared[0].invocation,registered.invocation);
    assert.equal(shared[0].callable,true);
    assert.ok(!JSON.stringify({registered,shared}).includes(fixtureKey));
    const before=(await f.owner.state()).hostSettings.modelSelections.llm.id;
    const revision=await f.owner.chatModelServiceRevision(row.id);
    await assert.rejects(f.owner.generateModelServiceText({id:'unknown',input:'测试'}),/MODEL_SERVICE_LLM_UNAVAILABLE/);
    await assert.rejects(f.owner.generateModelServiceText({id:row.id,revision:'changed',input:'测试'}),/MODEL_SERVICE_CONNECTION_CHANGED/);
    assert.equal(await f.owner.generateModelServiceText({id:row.id,revision,input:'模型服务测试',onPreview:text=>previews.push(text),callContext:{caller:'Fixture node',reference:'fixture-run'}}),'工作台回复');
    assert.deepEqual(previews,['工作台','工作台回复']);
    assert.deepEqual(requests,[{endpoint:'https://fixture.test/chat/completions',model:{model:'fixture-chat',messages:[{role:'user',content:'模型服务测试'}],stream:true},authenticated:true}]);
    assert.equal((await f.owner.state()).hostSettings.modelSelections.llm.id,before);
    assert.equal((await f.owner.modelUsage({id:row.id,kind:'llm'})).requests,1);
    const history=createModelCallHistory(f.args.stateRoot);
    try {
      const [call]=history.list({source:'workbench',limit:10});
      assert.equal(call.caller,'Fixture node');
      assert.equal(call.model,'fixture-chat');
      assert.equal(call.status,'succeeded');
      assert.equal(call.usage.inputTokens,12);
      assert.equal(call.usage.outputTokens,4);
      assert.ok(!JSON.stringify(call).includes('模型服务测试'));
      assert.ok(!JSON.stringify(call).includes(fixtureKey));
    }finally{history.close();}
    const parts=[{type:'image_url',image_url:{url:'data:image/png;base64,AQID'}},{type:'input_audio',input_audio:{format:'wav',data:'AQID'}},{type:'video_url',video_url:{url:'data:video/mp4;base64,AQID'}}];
    assert.equal(await f.owner.generateModelServiceText({id:row.id,revision,input:'三份附件',parts}),'工作台回复');
    assert.deepEqual(requests.at(-1).model.messages,[{role:'user',content:[{type:'text',text:'三份附件'},...parts]}]);

  }finally{await f.close()}
});
test('registered TTS synthesizes through its own saved provider without changing the assistant selection',async()=>{
  const wave=Buffer.alloc(48);wave.write('RIFF');wave.writeUInt32LE(40,4);wave.write('WAVE',8);
  const fixtureKey=randomUUID();
  const f=await fixture({customProviderFactory:({config,credentials})=>({async synthesize(input){
    assert.equal(input,'工作台测试');
    assert.equal(config.ttsVoice,'registered-voice');
    await assert.rejects(credentials.resolve('tts','https://other.test/speech','compatible'),/MODEL_SERVICE_CONNECTION_CHANGED/);
    assert.equal(await credentials.resolve('tts',config.ttsEndpoint,'compatible'),fixtureKey);
    return wave;
  }})});
  try{
    const row=await f.owner.saveModelService({kind:'tts',provider:'compatible',name:'Fixture TTS',endpoint:'https://fixture.test/speech',model:'fixture',voice:'registered-voice',apiKey:fixtureKey},()=>{});
    const before=(await f.owner.state()).hostSettings.modelSelections.tts.id;
    assert.deepEqual(await f.owner.synthesizeModelService({id:row.id,input:'工作台测试'}),wave);
    assert.equal((await f.owner.state()).hostSettings.modelSelections.tts.id,before);
    await assert.rejects(f.owner.synthesizeModelService({id:'unknown',input:'测试'}),/MODEL_SERVICE_TTS_UNAVAILABLE/);
  }finally{await f.close()}
});

test('shared API recognition sends one WAV to its own saved provider without conversation context',async()=>{
  const wav=Buffer.alloc(46);
  wav.write('RIFF');wav.writeUInt32LE(38,4);wav.write('WAVEfmt ',8);wav.writeUInt32LE(16,16);
  wav.writeUInt16LE(1,20);wav.writeUInt16LE(1,22);wav.writeUInt32LE(16000,24);wav.writeUInt32LE(32000,28);
  wav.writeUInt16LE(2,32);wav.writeUInt16LE(16,34);wav.write('data',36);wav.writeUInt32LE(2,40);
  const key=randomUUID(),endpoint='https://fixture.test/audio/transcriptions';
  const f=await fixture({customProviderFactory:({config,credentials})=>({async recognize(audio){
    assert.equal(config.asrUseContext,false);
    assert.equal(config.asrModel,'fixture-asr');
    assert.deepEqual(audio,wav);
    await assert.rejects(credentials.resolve('asr','https://other.test/transcribe','compatible'),/MODEL_SERVICE_CONNECTION_CHANGED/);
    assert.equal(await credentials.resolve('asr',endpoint,'compatible'),key);
    return {text:'识别内容',confidence:0.9,providerDetails:{debug:'private'}};
  }})});
  try {
    const selected=await f.owner.saveModelService({kind:'asr',provider:'compatible',name:'Fixture ASR',endpoint,model:'fixture-asr',apiKey:key},()=>{});
    await assert.rejects(f.owner.transcribeModelService({id:selected.id,audio:Buffer.from('invalid')},undefined,()=>{}),/MODEL_SERVICE_ASR_AUDIO_INVALID/);
    assert.deepEqual(await f.owner.transcribeModelService({id:selected.id,audio:wav},undefined,()=>{}),{text:'识别内容',confidence:0.9});
    assert.equal((await f.owner.modelUsage({id:selected.id,kind:'asr'})).requests,1);
  } finally { await f.close(); }
});

test('shared search uses the saved Tavily connection and sends only the requested query',async t=>{
  const key=randomUUID(),f=await fixture();
  try {
    const row=await f.owner.saveModelService({kind:'search',provider:'tavily',name:'Fixture Search',apiKey:key},()=>{});
    const calls=[];
    t.mock.method(globalThis,'fetch',async(endpoint,options)=>{
      calls.push([endpoint,JSON.parse(options.body)]);
      assert.equal(options.headers.Authorization,'Bearer '+key);
      assert.equal(options.redirect,'error');
      return Response.json({results:[{url:'https://fixture.test/reference',title:'Result',content:'Snippet'}]});
    });
    const value=await f.owner.searchModelService({id:row.id,query:'fixture terms'},undefined,()=>{});
    assert.deepEqual(value.sources,[{url:'https://fixture.test/reference',title:'Result',snippet:'Snippet'}]);
    assert.deepEqual(calls,[['https://api.tavily.com/search',{query:'fixture terms',max_results:5,search_depth:'basic',include_answer:false}]]);
    assert.equal((await f.owner.modelUsage({id:row.id,kind:'search'})).requests,1);
  } finally { await f.close(); }
});
test('mobile custom TTS capability and endpoint use saved provider and authoritative current reply without a desktop device',async()=>{
  let calls=0;
  const wave=Buffer.alloc(48);wave.write('RIFF');wave.writeUInt32LE(40,4);wave.write('WAVE',8);
  const f=await fixture({deviceFactory:async()=>assert.fail('mobile synthesis must not acquire a desktop device'),customProviderFactory:()=>({async synthesize(input,_signal,expression){calls++;assert.equal(input,'真实公共循环的回答');assert.equal(expression,undefined);return wave}})});
  try{
    assert.equal((await f.owner.state('mobile')).capabilities.mobileCustomTts,false);
    await f.owner.command({action:'host-settings',patch:{ttsSource:'custom'}});
    await f.owner.command({action:'settings',patch:{ttsProvider:'compatible',ttsEndpoint:'https://fixture.test/speech',ttsModel:'fixture',ttsVoice:'fixture',voiceEnabled:true}});
    assert.equal((await f.owner.state('mobile')).capabilities.mobileCustomTts,true);
    await f.owner.command({action:'credential',kind:'tts',provider:'compatible',endpoint:'https://fixture.test/speech',key:'fixture-only-key'});
    assert.equal((await f.owner.state('mobile')).capabilities.mobileCustomTts,true);
    const session=await f.owner.session();await f.owner.submit('测试','mobile-tts');
    const deadline=Date.now()+2000;
    while(Date.now()<deadline){
      if((await f.owner.messages()).some(row=>row.id==='reply-mobile-tts'&&row.status==='completed')&&(await f.owner.state()).activity.pending===0)break;
      await new Promise(resolve=>setTimeout(resolve,5));
    }
    assert.equal((await f.owner.state()).activity.pending,0);
    const request={sessionId:session.id,responseId:'reply-mobile-tts',input:'真实公共循环的回答'};
    assert.deepEqual(await f.owner.synthesizeMobile(request),wave);assert.deepEqual(await f.owner.synthesizeMobile(request),wave);assert.equal(calls,1);
    await f.owner.command({action:'settings',patch:{ttsSpeed:1.1}});
    assert.deepEqual(await f.owner.synthesizeMobile(request),wave);assert.equal(calls,2);
    await f.owner.command({action:'clear-context',sessionId:session.id,confirm:true});
    await assert.rejects(f.owner.synthesizeMobile(request),/CONTEXT_CHANGED/);
  }finally{await f.close()}
});

test('mobile-only latest reply projection retains authoritative tool boundaries when polling misses the tool',async()=>{
  let step=0;
  const f=await fixture({createModel:()=>({async prompt(input){const value=JSON.parse(input[0].content);return step++===0?JSON.stringify({protocol:value.protocol,requestId:value.requestId,kind:'tool',name:'rabi_call',arguments:{operation:'manager.roles.list',input:{}},say:'我查一下'}):'结果好了。'},destroy(){}})});
  async function complete(id){
    await f.owner.submit('fixture',id);const deadline=Date.now()+2000;
    while((await f.owner.state()).activity.pending&&Date.now()<deadline)await new Promise(resolve=>setTimeout(resolve,5));
    assert.equal((await f.owner.state()).activity.pending,0);
  }
  try{
    await complete('short-tool');
    const projected=await f.owner.messages('mobile'),row=projected.messages.find(item=>item.id==='reply-short-tool');
    assert.equal(projected.activity.status,'completed');assert.equal(row.text,'我查一下\n结果好了。');assert.deepEqual(row.speechSegmentEnds,[5]);assert.equal(row.details,undefined);
    assert.equal((await f.owner.messages()).find(item=>item.id===row.id).speechSegmentEnds,undefined);
    await complete('next');
    const next=await f.owner.messages('mobile');assert.equal(next.messages.find(item=>item.id===row.id).speechSegmentEnds,undefined);assert.deepEqual(next.messages.at(-1).speechSegmentEnds,[]);
  }finally{await f.close()}
});

test('plugin-owned session works without an external role route; refresh/restart preserves history and exact delivery identity',async()=>{
  const f=await fixture();try{const first=await f.owner.session();await f.owner.submit('你好','request-1');for(let n=0;n<80&&!(await f.owner.messages()).some(item=>item.status==='completed');n++)await new Promise(resolve=>setTimeout(resolve,5));
    assert.ok((await f.owner.messages()).some(item=>item.text==='真实公共循环的回答'),JSON.stringify(await f.owner.messages()));
    const usageHistory=createModelCallHistory(f.args.stateRoot);
    try{
      const rows=usageHistory.list({source:'voice',limit:10});
      assert.ok(rows.some(row=>row.kind==='llm'&&row.status==='succeeded'));
    }finally{usageHistory.close()}
    await f.restart();assert.equal((await f.owner.session()).id,first.id);assert.equal(await f.owner.recover('request-1','你好'),true);await assert.rejects(f.owner.recover('request-1','changed'),/REQUEST_CONFLICT/);
    assert.equal((await f.owner.messages()).length,2);
  }finally{await f.close()}
});
test('all four independent speech source combinations and a persona without local voice keep text/model settings available',async()=>{
  const f=await fixture();try{
    for(const asrSource of ['host','custom'])for(const ttsSource of ['host','custom']){await f.owner.command({action:'host-settings',patch:{personaId:'B',asrSource,ttsSource}});const state=await f.owner.state();assert.equal(state.hostSettings.asrSource,asrSource);assert.equal(state.hostSettings.ttsSource,ttsSource);assert.equal(state.hostSettings.voiceReady,false);assert.equal(state.capabilities.modelConfiguration,true);assert.equal(state.settings.persona,'你是人格 B')}
    const b=(await f.owner.session()).id;await f.owner.command({action:'host-settings',patch:{personaId:'A'}});assert.notEqual((await f.owner.session()).id,b);await f.owner.command({action:'host-settings',patch:{personaId:'B'}});assert.equal((await f.owner.session()).id,b);
  }finally{await f.close()}
});
test('persona switches share connection settings while each real system prompt and history remains isolated',async()=>{
 const f=await fixture();try{
  await f.owner.command({action:'settings',patch:{llmModel:'shared-model',ttsVoice:'shared-custom',onboardingComplete:true}});
  await f.owner.command({action:'host-settings',patch:{asrSource:'custom',ttsSource:'custom'}});
  await assert.rejects(f.owner.command({action:'persona-select',sessionId:'stale-session',personaId:'B'}),/ASSISTANT_CONTEXT_CHANGED/);
  for(const personaId of ['A','B']){
   const sessionId=(await f.owner.session()).id;
   await f.owner.command({action:'persona-select',sessionId,personaId});
   const state=await f.owner.state();assert.equal(state.settings.llmModel,'shared-model');assert.equal(state.settings.ttsVoice,'shared-custom');assert.equal(state.settings.onboardingComplete,true);
   await f.owner.submit('以当前身份回应','request-'+personaId);for(let n=0;n<80&&(await f.owner.state()).context.busy;n++)await new Promise(resolve=>setTimeout(resolve,5));
   const prompt=f.modelPrompts.at(-1).find(item=>item.role==='system').content;assert.ok(prompt.includes('你是人格 '+personaId));assert.ok(!prompt.includes('你是人格 '+(personaId==='A'?'B':'A')));
  }
  await f.restart();assert.equal((await f.owner.state()).settings.llmModel,'shared-model');assert.equal((await f.owner.messages()).filter(item=>item.role==='user').length,1);
 }finally{await f.close()}
});
test('named model services drive dialogue, search, recognition and playback selections after restart',async()=>{
 const modelCalls=[];
 const [llmSecret,ttsSecret,searchSecret]=Array.from({length:3},()=>`generated-test-value-${randomUUID()}`);
 const f=await fixture({createModel:options=>({async prompt(){
    modelCalls.push({model:options.model,key:await options.resolveCredential(options.endpoint)});return 'catalog reply';
 },destroy(){}})});
 try {
  const first=(await f.owner.session()).id;
  const rows=[];
  for(const entry of [
    {kind:'llm',endpoint:'https://llm.example.test/v1/chat/completions',model:'llm-fixture',apiKey:llmSecret},
    {kind:'asr',endpoint:'https://asr.example.test/v1/audio/transcriptions',model:'asr-fixture'},
    {kind:'tts',endpoint:'https://tts.example.test/v1/audio/speech',model:'tts-fixture',voice:'fixture-voice',apiKey:ttsSecret},
    {kind:'search',provider:'tavily',apiKey:searchSecret},
  ])rows.push(await f.owner.saveModelService({provider:'compatible',name:entry.kind,...entry},()=>{}));
  await assert.rejects(f.owner.command({action:'model-service-select',kind:'asr',id:rows[0].id}),/MODEL_SERVICE_NOT_FOUND/);
  const online=(await f.owner.modelOptions('asr','api')).find(row=>row.value===rows[1].id);
  assert.deepEqual(online,{value:rows[1].id,title:'asr',subtitle:'asr-fixture'});
  const [local]=await f.owner.modelOptions('asr','host/');
  assert.deepEqual(await f.owner.modelOptions('asr','host/'),[local,online]);
  assert.deepEqual((await f.owner.modelOptions('asr','host/peer')).map(row=>row.value),['host:["peer","asr"]']);
  assert.deepEqual(await f.owner.modelOptions('backgroundAsr','host/'),[local]);
  assert.ok((await f.owner.modelOptions('llm','host/')).some(row=>row.value===rows[0].id));
  await assert.rejects(f.owner.command({action:'model-service-select',kind:'tts',id:local.value}),/MODEL_SERVICE_NOT_FOUND/);
  for(const row of rows)await f.owner.command({action:'model-service-select',kind:row.kind,id:row.id});
  assert.equal((await f.owner.session()).id,first);
  await f.owner.submit('fixture','catalog-test');
  for(let n=0;n<80&&(await f.owner.state()).activity.pending;n++)await new Promise(resolve=>setTimeout(resolve,5));
  assert.deepEqual(modelCalls,[{model:'llm-fixture',key:llmSecret}]);
  await f.restart();
  const state=await f.owner.state();
  assert.equal(state.settings.asrModel,'asr-fixture');
  assert.equal(state.settings.ttsVoice,'fixture-voice');
  assert.equal(state.webSearch.provider,'tavily');
  assert.equal((await f.owner.state('mobile')).capabilities.mobileCustomTts,true);
  assert.doesNotMatch(JSON.stringify(state),/generated-test-value-/);
  assert.doesNotMatch(JSON.stringify(await f.owner.modelServices()),/generated-test-value-/);
  assert.equal(state.hostSettings.modelSelections.asr.id,online.value);
  assert.equal(state.hostSettings.modelSelections.asr.group,'host/');
  await f.owner.command({action:'model-service-select',kind:'asr',id:local.value});
  assert.equal((await f.owner.state()).settings.asrModel,'asr');
  assert.equal((await f.owner.state()).hostSettings.modelSelections.asr.id,local.value);
  await f.restart();
  assert.equal((await f.owner.state()).hostSettings.modelSelections.asr.id,local.value);
 }finally{await f.close()}
});
test('the shared CLI catalogue selects both providers and migrates the WorkBuddy connection and usage once',async()=>{
 const called=[];
 const f=await fixture({fixtureCliProviders:[
   {id:'workbuddy',label:'WorkBuddy CLI',ready:true,models:[{id:'fixture-old',label:'Old model'},{id:'fixture-new',label:'New model'}]},
   {id:'codex',label:'Codex CLI',ready:true,models:[{id:'fixture-codex',label:'Codex model'}]},
 ],createModel:options=>({async prompt(){called.push([options.provider,options.model]);return 'fixture reply';},destroy(){}})});
 try {
  const ownerDir=join(f.args.stateRoot,'data','voice-assistant'),connection=join(ownerDir,'connection');
  const legacy={id:'fixture-connection',kind:'llm',provider:'workbuddy-cli',endpoint:'codebuddy://cn',name:'Old connection',model:'fixture-old'};
  await writeFile(join(ownerDir,'host-profile.json'),JSON.stringify({llmServiceId:legacy.id}));
  await writeFile(join(connection,'settings.json'),JSON.stringify({version:1,encrypted:{},settings:{},modelServices:{[legacy.id]:legacy}}));
  const usage=createModelUsageStore(join(connection,'model-usage.sqlite'));
  usage.record(legacy,{inputTokens:12});usage.close();
  await f.restart();
  const options=await f.owner.modelOptions('llm','host/');
  assert.deepEqual(options.map(row=>row.value),['cli:workbuddy:fixture-old','cli:workbuddy:fixture-new','cli:codex:fixture-codex']);
  assert.equal((await f.owner.state()).hostSettings.modelSelections.llm.id,options[0].value);
  assert.equal((await f.owner.modelUsage({kind:'llm',id:options[0].value})).metrics.inputTokens.value,12);
  const api=await f.owner.modelServices();
  assert.ok(!api.services.some(row=>row.provider==='workbuddy-cli'));
  assert.ok(!api.providers.llm.some(row=>row.id==='workbuddy-cli'));
  assert.equal(JSON.parse(await readFile(join(connection,'settings.json'),'utf8')).modelServices,undefined);
  await assert.rejects(f.owner.saveModelService(legacy,()=>{}),/MODEL_SERVICE_PROVIDER_INVALID/);
  await f.owner.command({action:'model-service-select',kind:'llm',id:options[2].value});
  await f.restart();
  assert.equal((await f.owner.state()).hostSettings.modelSelections.llm.id,options[2].value);
  assert.equal((await f.owner.modelUsage({kind:'llm',id:options[0].value})).requests,1);
  await f.owner.submit('fixture','cli-codex-test');
  for(let n=0;n<80&&(await f.owner.state()).activity.pending;n++)await new Promise(resolve=>setTimeout(resolve,5));
  assert.deepEqual(called,[['codex-cli','fixture-codex']]);
 } finally {await f.close();}
});
test('the live shared WorkBuddy catalogue owns the account model list even when empty',async()=>{
  const workbuddy={id:'workbuddy',label:'WorkBuddy CLI',ready:true,models:[{id:'authorized',label:'Authorized',desktopAuthorized:true},{id:'startup-only',label:'Startup only'}]};
  const f=await fixture({fixtureCliProviders:[workbuddy,{id:'codex',label:'Codex CLI',ready:true,models:[{id:'codex',label:'Codex'}]}],
    hostOptions:{workbuddyCli:{node:process.execPath,desktopAuth:async()=>assert.fail('the model picker must not request a credential')}},
    modelCatalog:async()=>assert.fail('the picker must reuse the published Workbench list'),
  });
  try{
    assert.deepEqual((await f.owner.modelOptions('llm','host/')).map(model=>model.value),['cli:codex:codex','cli:workbuddy:authorized']);
    workbuddy.models=[];
    assert.deepEqual((await f.owner.modelOptions('llm','host/')).map(model=>model.value),['cli:codex:codex']);
  }finally{await f.close()}
});
test('unavailable inherited voice models use a ready default while explicit unavailable choices remain visible and block capture',async()=>{
 const f=await fixture();try{
  f.args.speech.speechControl.personas=()=>[{id:'A',voiceReady:true,defaultModel:'not-installed',speed:1}];
  await f.owner.command({action:'host-settings',patch:{personaId:'A'}});assert.equal((await f.owner.state()).hostSettings.ttsModel,'tts');
  await f.owner.command({action:'host-settings',patch:{asrModel:'explicit-unavailable'}});const state=await f.owner.state();assert.equal(state.settings.asrModel,'explicit-unavailable');assert.match(state.hostSettings.asrIssue,/不可用/);
  await assert.rejects(f.owner.command({action:'start'}),/HOST_ASR_CONFIGURATION_REQUIRED/);
 }finally{await f.close()}
});
test('Agent endpoint routes to the same owner, recovers original receipts, rejects foreign sessions and retires',async()=>{
  const f=await fixture();let retired=false;try{const agent=createVoiceAssistantAgent(f.owner,identity,()=>{if(retired)throw Error('retired')},'delivery-authority-distinct-from-http'),session=await f.owner.session();
    const target=(await agent.serviceEndpoint.resolveTarget({agentAdapter:'voice-assistant',threadId:session.id})).endpoint;
    assert.notEqual(target.managerInstanceId,identity.managerInstanceId);assert.equal(target.managerInstanceId,'delivery-authority-distinct-from-http');assert.throws(()=>agent.serviceEndpoint.authorize({...target,managerInstanceId:identity.managerInstanceId}),/RETIRED/);
    const listed=await agent.operations['threads.request']({request:{action:'list',agentAdapter:'voice-assistant'}});
    assert.equal(listed.data.code,0);assert.ok(Object.hasOwn(listed.data.threads[0],'updatedAt'));
    assert.equal(await agent.serviceEndpoint.resolveSource({messageSource:{agentAdapter:'voice-assistant',sessionId:session.id}}),undefined);
    const principal={provider:target.provider,agentId:target.agentId,sessionId:target.sessionId,authorizationIncarnation:target.authorizationIncarnation};
    assert.equal((await agent.serviceEndpoint.resolveSource({sourceThreadId:session.id},principal)).threadId,session.id);
    await assert.rejects(agent.serviceEndpoint.resolveSource({sourceThreadId:session.id},{...principal,authorizationIncarnation:'forged'}),/RETIRED/);
    const delivery={deliveryId:'delivery-1',generation:'generation',target,prompt:'ping',promptHash:'hash',executionOptionsHash:'options'};
    assert.equal(await agent.serviceEndpoint.transport(delivery,()=>{},true),undefined);
    const receipt=await agent.serviceEndpoint.transport(delivery,()=>{},false);assert.equal(receipt.accepted,true);assert.deepEqual(await agent.serviceEndpoint.transport(delivery,()=>{},true),receipt);
    await assert.rejects(agent.serviceEndpoint.resolveTarget({threadId:'foreign'}),/CONTEXT_CHANGED/);
    await assert.rejects(agent.operations['threads.request']({request:{action:'delete',agentAdapter:'voice-assistant',threadId:session.id}}),/UNSUPPORTED/);
    retired=true;assert.throws(()=>agent.serviceEndpoint.authorize(target),/retired/);
  }finally{await f.close()}
});
test('unknown writes keep their owned request identity; readback remains allowed while new writes are fenced',async()=>{
 const calls=[],sdk={describe:async id=>({operation:{id,contract:{transport:'http',method:id==='readback'?'GET':'PATCH',effects:{mode:id==='readback'?'read':'write'},request:{body:{kind:id==='readback'?'none':'json',schema:{type:'object'}}}}}}),invokeOperation:async(id,options)=>{calls.push({id,options});if(id==='write')throw Error('native disconnected');return {ok:true,statusCode:200,body:'{}'}}};
 const backend=createRabiOperationTools({sdk});try{
  const unknown=await backend.executeTool({functionName:'rabi_call',arguments:{operation:'write',input:{body:{value:1}}},callId:'owned-call'});
  assert.equal(unknown.uncertain,true);assert.equal(unknown.mutation,true);assert.equal(unknown.requestId,'owned-call');assert.equal(calls[0].options.headers['idempotency-key'],'owned-call');
  const read=await backend.executeTool({functionName:'rabi_call',arguments:{operation:'readback'},writeReconciliationRequired:true});assert.equal(read.ok,true);
  const blocked=await backend.executeTool({functionName:'rabi_call',arguments:{operation:'write',input:{body:{value:2}}},callId:'new-call',writeReconciliationRequired:true});
  assert.equal(blocked.error,'WRITE_RECONCILIATION_REQUIRED');assert.equal(blocked.mutation,true);assert.equal(blocked.dispatched,false);assert.deepEqual(calls.map(item=>item.id),['write','readback']);
 }finally{await backend.dispose()}
});
test('dynamic SDK tools forward arbitrary operation IDs, schemas, original parameters and uncertainty without retry',async()=>{
  const calls=[],sdk={categories:async()=>({categories:[{id:'new-plugin'}]}),list:async filters=>({operations:[],nextCursor:filters.cursor?null:'page2'}),search:async(query,filters)=>({query,filters}),describe:async id=>({operation:{id,contract:{transport:'http',method:'PATCH',effects:{mode:'write'},request:{body:{kind:'json',schema:{type:'object'}}}}}}),invokeOperation:async(id,options)=>{calls.push({id,options});return {ok:false,statusCode:503,uncertain:true,body:JSON.stringify({code:-1,uncertain:true})}}};
  const backend=createRabiOperationTools({sdk});try{
    assert.equal((await backend.executeTool({functionName:'rabi_list',arguments:{}})).data.nextCursor,'page2');
    const result=await backend.executeTool({functionName:'rabi_call',arguments:{operation:'unlisted.future.operation',input:{pathParams:{nodeId:'remote'},query:{target:'original'},body:{a:1}},requestId:'original-id'}});
    assert.equal(calls.length,1);assert.equal(calls[0].id,'unlisted.future.operation');assert.equal(calls[0].options.headers['idempotency-key'],'original-id');assert.deepEqual(calls[0].options.pathParams,{nodeId:'remote'});assert.equal(backend.toolPolicy.inspectOutcome(result).uncertain,true);
  }finally{await backend.dispose()}
});
test('voice Agent sees a post-action frame without requesting a screenshot or storing pixels in text',async()=>{
  const {toolImageForModel}=await import('@rabilink/assistant-runtime/turn');
  const data='YWN0aW9uLXJlc3VsdA==';
  const contract={transport:'http',method:'POST',effects:{mode:'write'},request:{body:{kind:'json',schema:{type:'object'}}},
    responses:{200:{mediaType:'application/json',schema:{'x-rabiroute-media':[{path:'/data/capture',type:'image'}]}}}};
  const backend=createRabiOperationTools({sdk:{describe:async id=>({operation:{id,contract}}),
    invokeOperation:async()=>({ok:true,statusCode:200,bodyJson:{code:0,data:{state:'completed',
      capture:{mimeType:'image/png',data,imageItemId:'frame',width:1,height:1}}}})}});
  try {
    for(const operation of ['manager.lan-agent.computer.execute','manager.device-control.execute']){
      const result=await backend.executeTool({functionName:'rabi_call',callId:operation,arguments:{operation,input:{body:{action:'input.perform'}}}});
      assert.equal(result.screenImageAvailable,true);
      assert.equal(result[toolImageForModel]().data,data);
      assert.ok(!JSON.stringify(result).includes(data));
    }
  }finally{await backend.dispose()}
});
test('a voice companion refreshes occluded pixels and reads a static layer when template tracking is disabled',async()=>{
  const images=['aWRlbnRpZmljYXRpb24tb2NjbHVkZWQ=','aWRlbnRpZmljYXRpb24tdmlzaWJsZQ=='];
  const sources=images.map((_,index)=>({frameId:'fixture-frame-'+index,imageItemId:'fixture-image-'+index,
    instanceId:'fixture-pc',kind:'desktop',coordinateSpace:'capture',displayId:'fixture-display-two',width:100,height:60}));
  const calls=[], requests=[];
  const operation='manager.lan-agent.computer.execute';
  const settings='manager.lan-agent.computer-settings.read';
  const contract={transport:'http',method:'POST',effects:{mode:'native',request:{bodyPath:['action'],modes:{'screen.capture':'read','annotation.show':'write'}}},
    request:{body:{kind:'json',schema:{type:'object'}}},responses:{200:{mediaType:'application/json',schema:{'x-rabiroute-media':[{path:'/data',type:'image'}]}}}};
  const backend=createRabiOperationTools({
    sdk:{describe:async id=>({operation:{id,contract:id===settings
      ? {transport:'http',method:'GET',effects:{mode:'read'},request:{body:{kind:'none'}}}
      : contract}}),invokeOperation:async(id,options)=>{
      if(id===settings)return {ok:true,statusCode:200,bodyJson:{code:0,data:{settings:{annotation:{dynamicEnabled:false}}}}};
      const body=options.body;
      calls.push(body);
      const index=calls.length-1;
      const data=body.action==='screen.capture'?{mimeType:'image/png',data:images[index],source:sources[index],
        imageItemId:sources[index].imageItemId,width:100,height:60}:{state:'active',layerId:body.layerId};
      return {ok:true,statusCode:200,bodyJson:{code:0,data}};
    }},
    requestCompanionExit:()=>{}
  });
  const protocol=createAgentProtocol({toolInstructions:backend.instructions});
  const {options}=protocol.modelOptions({},backend.tools);
  const model=createChatModel({...options,endpoint:'https://fixture.test/chat/completions',model:'fixture',resolveCredential:async()=>undefined,
    fetcher:async(_url,request)=>{
      const value=JSON.parse(request.body);
      requests.push(value);
      assert.match(value.messages[0].content,/灵子自选被浮窗挡住/);
      assert.match(value.messages[0].content,/动态标注关闭.+静态圈选/);
      const content=value.messages.at(-1).content;
      const {requestId}=JSON.parse(Array.isArray(content)?content[0].text:content);
      const step=requests.length;
      if(step===2||step===3)assert.equal(content[1].image_url.url,'data:image/png;base64,'+images[step-2]);
      if(step===4)assert.equal(JSON.parse(content).observation.outcome.data.data.settings.annotation.dynamicEnabled,false);
      if(step===6)assert.equal(JSON.parse(content).observation.outcome.data.data.state,'active');
      const body=step<3?{action:'screen.capture',scope:'display',displayId:'fixture-display-two',intent:'查看浮窗及其后的灵子自选'}:step===5?{action:'annotation.status',layerId:'fixture-layer'}:{action:'annotation.show',intent:'圈出刚核实的灵子选项',
        source:sources[1],requestId:'fixture-mark',layerId:'fixture-layer',
        objects:[{id:'visible-choice',type:'ellipse',bounds:{x:20,y:20,width:25,height:18}}]};
      const input={pathParams:{instanceId:'fixture-pc'},...(step===3?{}:{body})};
      const response=step===6?'我给第二项加了静态圈。它对应你当前缺的属性。圈不会跟着卡面移动。':
        JSON.stringify({protocol:'assistant-agent/v1',requestId,kind:'tool',name:'rabi_call',arguments:{operation:step===3?settings:operation,input}});
      return new Response('data: '+JSON.stringify({choices:[{delta:{content:response}}]})+'\n\ndata: [DONE]\n\n');
    }});
  try{
    const turn=createAgentTurnRuntime({model,protocol,tools:backend.tools,executeTool:backend.executeTool,toolPolicy:backend.toolPolicy});
    const response=await turn.run('《蓝色星原》灵子自选被浮窗挡住了，选哪个？');
    assert.equal(response.state,'completed');
    assert.deepEqual(calls.map(body=>body.action),['screen.capture','screen.capture','annotation.show','annotation.status']);
    assert.ok(calls.slice(0,2).every(body=>body.scope==='display'&&body.displayId==='fixture-display-two'));
    assert.deepEqual(calls[2].source,sources[1]);
    assert.equal(response.toolResults[0].screenImageAvailable,true);
    for(const image of images){
      assert.ok(!JSON.stringify(response).includes(image));
      assert.ok(!JSON.stringify(requests.at(-1)).includes(image));
    }
  }finally{await model.destroy();await backend.dispose()}
});
test('owned Agent delivery forwards its original receipt and keeps reconciliation available after an unknown send',async()=>{
 const calls=[],backend=createRabiOperationTools({sdk:{describe:async()=>{throw Error('unexpected operation')},invokeOperation:async()=>{throw Error('unexpected operation')}},sendAgent:async request=>{calls.push(request);return {statusCode:request.action==='send'?202:200,data:{status:'accepted',deliveryId:request.deliveryId}}}});
 try{const sent=await backend.executeTool({functionName:'rabi_agent_deliver',callId:'owned-call',arguments:{action:'send',agentAdapter:'voice-assistant',threadId:'target',prompt:'hello'}});assert.equal(sent.data.deliveryId,'owned-call');assert.equal(sent.statusCode,202);
  const blocked=await backend.executeTool({functionName:'rabi_agent_deliver',callId:'new-call',writeReconciliationRequired:true,arguments:{action:'send',agentAdapter:'voice-assistant',threadId:'target',prompt:'again'}});assert.equal(blocked.dispatched,false);
  const read=await backend.executeTool({functionName:'rabi_agent_deliver',writeReconciliationRequired:true,arguments:{action:'reconcile_delivery',agentAdapter:'voice-assistant',threadId:'target',deliveryId:'owned-call'}});assert.equal(read.ok,true);assert.deepEqual(calls.map(x=>x.deliveryId),['owned-call','owned-call']);
  await assert.rejects(backend.executeTool({functionName:'rabi_agent_deliver',callId:'not-original-id',arguments:{action:'reconcile_delivery',agentAdapter:'voice-assistant',threadId:'target'}}),/DELIVERY_ID_REQUIRED/);
  for(const patch of [{unknown:true},{messageSource:{}},{threadId:2},{agentAdapter:[]},{prompt:12},{deliveryId:'x'.repeat(101)},{responsePolicy:'anything'},{instanceBinding:{instanceId:'node',agentId:'agent',extra:true}},{instanceBinding:{instanceId:1,agentId:'agent'}}])await assert.rejects(backend.executeTool({functionName:'rabi_agent_deliver',callId:'owned-call',arguments:{action:'send',agentAdapter:'voice-assistant',threadId:'target',prompt:'hello',...patch}}),/AGENT_DELIVERY_/);
  assert.equal(calls.length,2);
 }finally{await backend.dispose()}
});
test('native delivery failures preserve only a machine code and function stage without private messages or stack paths',async()=>{
 const backend=createRabiOperationTools({sdk:{describe:async()=>{},invokeOperation:async()=>{}},sendAgent:async()=>{const error=Object.assign(Error('Bearer private-key /private/config'),{code:'ORIGINAL_OWNER_FAILED',stack:'Error: private\n    at originalOwner (/private/config:12:3)'});throw error}});
 try{const result=await backend.executeTool({functionName:'rabi_agent_deliver',arguments:{action:'reconcile_delivery',agentAdapter:'voice-assistant',threadId:'target',deliveryId:'original'}});assert.equal(result.uncertain,true);assert.equal(result.deliveryId,'original');assert.equal(result.causeCode,'ORIGINAL_OWNER_FAILED');assert.equal(result.failureStage,'originalOwner');assert.ok(!JSON.stringify(result).includes('private'));}finally{await backend.dispose()}
});
test('native send keeps caller identity separate from the actual scoped receipt ID used for reconciliation',async()=>{
 const backend=createRabiOperationTools({sdk:{describe:async()=>{},invokeOperation:async()=>{}},sendAgent:async()=>({statusCode:200,data:{communication:{deliveryId:'agent-scoped-original'}}})});
 try{const result=await backend.executeTool({functionName:'rabi_agent_deliver',arguments:{action:'send',agentAdapter:'voice-assistant',threadId:'target',prompt:'fixed',deliveryId:'caller-original'}});assert.equal(result.deliveryId,'agent-scoped-original');assert.equal(result.callerDeliveryId,'caller-original');}finally{await backend.dispose()}
});

test('voice motion defaults to its body identity and schema errors can be repaired before dispatch',async()=>{
  const calls=[];
  const backend=createRabiOperationTools({sdk:{
    describe:async id=>({operation:{id,contract:{transport:'http',method:'POST',effects:{mode:'write'},request:{body:{kind:'json',schema:{type:'object',required:['requestId'],properties:{requestId:{type:'string'}}}}}}}}),
    invokeOperation:async(_id,options)=>{calls.push(options);return {ok:true,statusCode:202,body:'{}'}}
  }});
  try{
    const operation='manager.desktop-pet.motion.submit';
    const base={functionName:'rabi_call',callId:'separate-call-id'};
    const misplaced=await backend.executeTool({...base,arguments:{operation,action:'walk'}});
    assert.equal(misplaced.error,'TOOL_ARGUMENTS_INVALID');
    assert.equal(misplaced.field,'action');
    assert.equal(misplaced.dispatched,false);
    assert.equal(backend.toolPolicy.inspectOutcome(misplaced).failed,false);
    assert.equal(calls.length,0);
    const input={body:{requestId:'native-motion-id'}};
    await backend.executeTool({...base,arguments:{operation,input}});
    await backend.executeTool({...base,arguments:{operation,input,idempotencyKey:'explicit-client-id'}});
    assert.deepEqual(calls.map(options=>options.headers['idempotency-key']),['native-motion-id','explicit-client-id']);
    assert.equal(calls[0].body.requestId,'native-motion-id');
  }finally{await backend.dispose()}
});

test('primary-screen motion uses the public display directory and the current persona binding',async()=>{
  const sdk={describe:async()=>{},invokeOperation:async()=>{}};
  const backend=createRabiOperationTools({sdk,personaId:'fixture-persona'});
  const malformed=createRabiOperationTools({sdk,personaId:'unsafe\nrole'});
  try{
    assert.match(backend.instructions,/roleId.*"fixture-persona"/);
    assert.match(backend.instructions,/manager\.desktop-pet\.display\.primary\.read.*input\.pathParams\.roleId/);
    assert.match(backend.instructions,/直接取返回的 center.*直接取 bottomRight/);
    assert.doesNotMatch(backend.instructions,/manager\.device-control/);
    assert.match(backend.instructions,/manager\.desktop-pet\.motion\.receipt/);
    assert.match(backend.instructions,/普通工作使用同一个 manager\.agent\.threads\.action.*action=send/);
    assert.match(backend.instructions,/agent\.deliveries\.caller\.read.*agent\.providers\.codex\.sessions\.history\.read/);
    assert.doesNotMatch(malformed.instructions,/unsafe/);
  }finally{await Promise.all([backend.dispose(),malformed.dispose()])}
});

test('an HTTP 202 unconfirmed delivery retains its original scoped receipt and fences fresh writes',async()=>{
  const backend=createRabiOperationTools({sdk:{describe:async()=>{},invokeOperation:async()=>{}},sendAgent:async()=>({statusCode:202,data:{status:'delivery_unconfirmed',delivery:{status:'unconfirmed',deliveryId:'original-scoped-id'}}})});
  try{
    const result=await backend.executeTool({functionName:'rabi_agent_deliver',callId:'original-call-id',arguments:{action:'send',agentAdapter:'codex',threadId:'target',prompt:'fixed'}});
    assert.equal(result.ok,false);
    assert.equal(result.deliveryId,'original-scoped-id');
    assert.equal(result.callerDeliveryId,'original-call-id');
    assert.equal(backend.toolPolicy.inspectOutcome(result).uncertain,true);
  }finally{await backend.dispose()}
});

test('ordinary Agent dispatch through the shared API also identifies an unconfirmed original receipt',async()=>{
  const body=JSON.stringify({status:'delivery_unconfirmed',delivery:{status:'unconfirmed',deliveryId:'original-scoped-id'}});
  const backend=createRabiOperationTools({sdk:{describe:async id=>({operation:{id,contract:{transport:'http',method:'POST',effects:{mode:'native-owner-action'}}}}),
    invokeOperation:async()=>({ok:true,statusCode:202,body})}});
  try{
    const result=await backend.executeTool({functionName:'rabi_call',callId:'original-call-id',arguments:{operation:'manager.agent.threads.action',input:{body:{action:'send',agentAdapter:'codex',threadId:'target',prompt:'fixed',deliveryId:'caller-id'}}}});
    assert.equal(result.ok,false);
    assert.equal(result.mutation,true);
    assert.equal(result.data.delivery.deliveryId,'original-scoped-id');
    assert.equal(backend.toolPolicy.inspectOutcome(result).uncertain,true);
  }finally{await backend.dispose()}
});


test('read-only owner rejects every native command and delivery before opening model or settings',async()=>{
  let catalogCalls=0,deviceCalls=0;
  const f=await fixture({readOnly:()=>true,modelCatalog:async()=>{catalogCalls++;return []},deviceFactory:async()=>{deviceCalls++;throw Error('unexpected device')}});
  const tree=async()=>{const result={};for(const entry of await readdir(f.args.stateRoot,{recursive:true,withFileTypes:true})){if(entry.isFile()){const name=join(entry.parentPath,entry.name);result[name]=createHash('sha256').update(await readFile(name)).digest('hex')}}return result};
  try{
    const before=await tree();
    for(const action of ['text','start','stop','settings','settings-batch','credential','host-settings','test-playback','test-microphone','run-checks','devices','clear-context','exit'])
      await assert.rejects(f.owner.command({action,text:'fixture'}),/ASSISTANT_READ_ONLY/);
    await assert.rejects(f.owner.submit('fixture','readonly-request'),/ASSISTANT_READ_ONLY/);
    await assert.rejects(f.owner.recover('readonly-request','fixture'),/ASSISTANT_READ_ONLY/);
    await assert.rejects(f.owner.synthesizeMobile({sessionId:'unopened-session',responseId:'reply',input:'fixture'}),/ASSISTANT_READ_ONLY/);
    const agent=createVoiceAssistantAgent(f.owner,identity,()=>{},'fixture-authority');
    const sessionId='unopened-session',target={kind:'service',provider:'voice-assistant',managerInstanceId:'fixture-authority',agentId:'local:voice-assistant',sessionId,
      authorizationIncarnation:createHash('sha256').update(JSON.stringify([identity.applicationGenerationId,identity.managerInstanceId,identity.activationId,sessionId])).digest('hex')};
    for(const reconcile of [false,true])await assert.rejects(agent.serviceEndpoint.transport({deliveryId:'readonly-delivery',target,prompt:'fixture'},()=>{},reconcile),/ASSISTANT_READ_ONLY/);
    await assert.rejects(agent.operations.deliver({envelope:{id:'readonly-direct',text:'fixture'},binding:{sessionId}}),/ASSISTANT_READ_ONLY/);
    assert.deepEqual(await tree(),before);assert.equal(catalogCalls,0);assert.equal(deviceCalls,0);assert.equal(f.requests.length,0);assert.equal(f.modelPrompts.length,0);assert.equal(f.modelRequests.length,0);
  }finally{await f.close()}
});

test('read-only is rechecked after lazy open before a submitted message is admitted',async()=>{
  let readOnly=false;
  const f=await fixture({readOnly:()=>readOnly,modelCatalog:async()=>{readOnly=true;return [{id:'fixture',isDefault:true}]}});
  try{
    await assert.rejects(f.owner.submit('must not dispatch','revoked-during-open'),/ASSISTANT_READ_ONLY/);
    assert.equal(f.modelRequests.length,0);assert.equal((await f.owner.messages()).length,0);
  }finally{await f.close()}
});

test('read-only observation cannot acquire an audio device from saved enabled captions',async()=>{
  let deviceCalls=0;
  const f=await fixture({readOnly:()=>true,deviceFactory:async()=>{deviceCalls++;throw Error('unexpected audio acquisition')}});
  try{
    await writeFile(join(f.args.stateRoot,'data','voice-assistant','connection','settings.json'),JSON.stringify({version:1,encrypted:{},settings:{llmProvider:'compatible',llmEndpoint:'https://example.test/chat/completions',llmModel:'fixture',captionsEnabled:true}}));
    const state=await f.owner.state();
    assert.equal(deviceCalls,0);assert.equal(state.voice.phase,'stopped');assert.equal(state.caption.status,'failed');assert.equal(state.error,'ASSISTANT_READ_ONLY');assert.equal(f.modelRequests.length,0);
  }finally{await f.close()}
});

test('the same session picks up its host voice when the persona catalogue is published after startup',async()=>{
  const f=await fixture();
  try{
    f.args.speech.speechControl.personas=()=>[];
    await f.owner.command({action:'host-settings',patch:{personaId:'A'}});
    const before=await f.owner.state();
    assert.equal(before.hostSettings.voiceReady,false);
    assert.equal(before.settings.ttsVoice,'');
    f.args.speech.speechControl.personas=()=>[{id:'A',voiceReady:true,defaultModel:'tts',speed:1.2}];
    const after=await f.owner.state();
    assert.equal(after.sessionId,before.sessionId);
    assert.equal(after.hostSettings.voiceReady,true);
    assert.equal(after.hostSettings.ttsIssue,null);
    assert.equal(after.settings.ttsVoice,'A');
    assert.equal(after.settings.ttsSpeed,1.2);
  }finally{await f.close()}
});
