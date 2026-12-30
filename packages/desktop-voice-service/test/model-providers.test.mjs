import test from 'node:test';
import assert from 'node:assert/strict';
import { initialAssistantSettings, patchAssistantSettings } from '../src/assistant-settings.mjs';
import { isArkChatModel, modelCredentialRef, listProviderModels } from '../src/model-providers.mjs';
import { createChatModel } from '../src/chat-model.mjs';

test('WorkBuddy and compatible settings restore independently while speech changes survive', () => {
  let settings = initialAssistantSettings({overrides:{llmModel:'original'}});
  settings = patchAssistantSettings(settings,{llmProvider:'workbuddy-cn',asrMode:'volcengine',persona:'fixture'});
  assert.equal(settings.llmEndpoint,'http://127.0.0.1:18088/v1/chat/completions');
  assert.equal(settings.llmModel,'');
  assert.equal(settings.asrMode,'volcengine');
  assert.equal(settings.asrModel,'bigmodel');
  settings = patchAssistantSettings(settings,{llmModel:'from-gateway'});
  settings = patchAssistantSettings(settings,{llmProvider:'compatible'});
  assert.equal(settings.llmModel,'original');
  assert.equal(settings.persona,'fixture');
  settings = patchAssistantSettings(settings,{llmProvider:'workbuddy-cn'});
  assert.equal(settings.llmModel,'from-gateway');
  assert.notEqual(modelCredentialRef('compatible',settings.llmEndpoint),modelCredentialRef('workbuddy-cn',settings.llmEndpoint));
  assert.throws(()=>patchAssistantSettings(settings,{llmEndpoint:'https://example.com/v1/chat/completions'}),/LOCAL_GATEWAY_REQUIRED/);
});

test('catalog keeps gateway origin, disables redirects and deduplicates returned models', async () => {
  let calls=0;
  const models=await listProviderModels({kind:'llm',provider:'workbuddy-cn',endpoint:'http://127.0.0.1:18088/v1/chat/completions',resolveCredential:async()=> 'fixture-gateway-key',
    fetcher:async(url,options)=>{
      calls++;assert.equal(url.href,'http://127.0.0.1:18088/v1/models');
      assert.equal(options.redirect,'error');
      assert.equal(options.headers.Authorization,'Bearer fixture-gateway-key');
      return Response.json({data:[{id:'a',name:'Model A'},{id:'a',name:'Model A'},{id:'b'},{}]});
    }});
  assert.equal(calls,1);assert.deepEqual(models.map(m=>m.id),['b','a']);
});

test('CLI keys never reach OpenAI through catalogs or chat', async () => {
  let calls=0;
  const fetcher=async()=>{calls++;throw Error('UNEXPECTED_NETWORK')};
  await assert.rejects(listProviderModels({kind:'llm',provider:'compatible',endpoint:'https://api.openai.com/v1/chat/completions',resolveCredential:async()=> 'ck_fixture',fetcher}),/CREDENTIAL_PROVIDER_MISMATCH/);
  const model=createChatModel({endpoint:'https://api.openai.com/v1/chat/completions',model:'fixture',resolveCredential:async()=> 'ck_fixture',fetcher});
  await assert.rejects(model.promptStreaming([{role:'user',content:'fixture'}]),/CREDENTIAL_PROVIDER_MISMATCH/);
  model.destroy();assert.equal(calls,0);
});

test('catalog rejects unsupported services and insecure remote endpoints before credential resolution', async () => {
  let calls=0;const resolveCredential=async()=>{calls++;return 'fixture'};
  for(const args of [{kind:'tts',provider:'volcengine',endpoint:'wss://example.com'},{kind:'asr',provider:'compatible',endpoint:'http://example.com/v1/audio/transcriptions'}]){
    await assert.rejects(listProviderModels({...args,resolveCredential}));
  }
  assert.equal(calls,0);
});

test('Volcengine Ark is an OpenAI-compatible text provider and catalog uses its own endpoint', async()=>{
  const endpoint='https://ark.cn-beijing.volces.com/api/v3/chat/completions';
  let requestUrl, requestKey;
  const models=await listProviderModels({kind:'llm',provider:'volcengine',endpoint,resolveCredential:async()=> 'fixture-volc-key',
    fetcher:async(url,options)=>{
      requestUrl=url.href;
      requestKey=options.headers.Authorization;
      return Response.json({data:[{id:'doubao-seed-2-2-turbo-261215',name:'Doubao Seed 2.2 Turbo'},{id:'doubao-seed-2-2-turbo-261215'},
        {id:'responses-only',domain:'LLM',api_supported:{chat_completions:false,responses:true}}]});
    }});
  assert.equal(requestUrl,'https://ark.cn-beijing.volces.com/api/v3/models');
  assert.equal(requestKey,'Bearer fixture-volc-key');
  assert.deepEqual(models,[{id:'doubao-seed-2-2-turbo-261215',label:'Doubao Seed 2.2 Turbo',arkProtocol:'chat'},
    {id:'responses-only',label:'responses-only',arkProtocol:'responses'}]);
});

test('Volcengine Ark rejects a speech endpoint when used for text models', async()=>{
  await assert.rejects(
    listProviderModels({kind:'llm',provider:'volcengine',endpoint:'wss://openspeech.bytedance.com/api/v3/tts/bidirection',resolveCredential:async()=> 'must-not-read'}),
    /ASSISTANT_MODEL_ENDPOINT_INVALID/
  );
});

test('specialized Ark operations do not qualify as chat even with a text protocol hint',()=>{
  const chat={kind:'llm',arkProtocol:'responses'};
  assert.ok(isArkChatModel(chat));
  assert.ok(isArkChatModel({...chat,invocation:'generate-text'}));
  for(const arkOperation of ['image','video','3d','audio','embedding','multimodal-embedding','translation']){
    assert.equal(isArkChatModel({...chat,arkOperation}),false);
  }
  for(const extra of [{catalogReference:true},{invocation:'invoke-ark'},{invocation:null},{kind:'audio'},{arkProtocol:undefined}]){
    assert.equal(isArkChatModel({...chat,...extra}),false);
  }
});

test('Ark audio and translation models cannot replace a streaming voice or recognizer',()=>{
  const current=initialAssistantSettings();
  for(const model of ['seed-audio-fixture','doubao-seed-translation-fixture']){
    assert.throws(()=>patchAssistantSettings(current,{ttsProvider:'volcengine',ttsModel:model}),/SPEECH_MODEL_UNSUPPORTED/);
    assert.throws(()=>patchAssistantSettings(current,{asrMode:'volcengine',asrModel:model}),/SPEECH_MODEL_UNSUPPORTED/);
  }
});
