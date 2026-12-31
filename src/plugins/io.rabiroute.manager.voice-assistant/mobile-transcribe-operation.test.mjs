import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import test from 'node:test';
import { markAuthenticatedConnectionRequest } from '../../manager/connectionRequestAccess.ts';
import { createVoiceAssistantOperations } from './src/operations.mjs';
import { sharedApiModelRows } from './src/shared-model-services.mjs';

function transcribeOperation(transcribeMobile) {
  return createVoiceAssistantOperations({ transcribeMobile }, execute => execute())
    .find(operation => operation.contract.operationId === 'manager.voice-assistant.mobile-transcribe');
}

test('mobile transcription passes the WAV bytes from the HTTP request to the recognizer', async () => {
  const wav = Buffer.alloc(60);
  wav.write('RIFF');
  wav.write('WAVE', 8);
  const signal = new AbortController().signal;
  const operation = transcribeOperation(({ audio, source, sessionId, signal: passedSignal }) => {
    assert.deepEqual(audio, wav);
    assert.equal(source, 'local');
    assert.equal(sessionId, 'session');
    assert.equal(passedSignal, signal);
    return { text: '识别成功' };
  });
  const reply = await operation.handler({
    body: Readable.from([wav.subarray(0, 11), wav.subarray(11)]),
    query: { source: 'local', sessionId: 'session' },
    signal,
  });
  assert.equal(reply.status, 200);
  assert.deepEqual(reply.body, { text: '识别成功' });
});

test('mobile transcription rejects an oversized chunked request before recognition', async () => {
  const operation = transcribeOperation(() => assert.fail('The recognizer received an oversized request'));
  const limit = operation.contract.request.body.maxBytes;
  const reply = await operation.handler({
    body: Readable.from([Buffer.alloc(limit), Buffer.from([0])]),
    query: { source: 'local', sessionId: 'session' },
  });
  assert.equal(reply.status, 413);
  assert.equal(reply.body.message, 'MOBILE_ASR_AUDIO_TOO_LARGE');
});

test('API model service writes require an admitted origin and the current Manager identity',async()=>{
  const identity={applicationGenerationId:'app',managerInstanceId:'manager'};
  let writes=0;
  const operations=createVoiceAssistantOperations({saveModelService(_body,guard){guard();writes++;return {configured:true}}},run=>run(),identity);
  const operation=operations.find(item=>item.contract.operationId==='manager.model-services.api-models.save');
  const headers={host:'127.0.0.1:8000','x-rabiroute-expected-application-generation-id':'app','x-rabiroute-expected-manager-instance-id':'manager'};
  const request={socket:{remoteAddress:'127.0.0.1'},headers};
  assert.equal((await operation.handler({request:{...request,headers:{...headers,origin:'https://other.example.test'}}})).status,403);
  assert.equal((await operation.handler({request:{...request,headers:{...headers,'x-rabiroute-expected-manager-instance-id':'old'}}})).body.message,'MODEL_SERVICE_MANAGER_CHANGED');
  assert.equal(writes,0);
  const result=await operation.handler({request,body:{apiKey:'fixture-key'}});
  assert.equal(result.status,200);
  assert.equal(writes,1);
  assert.doesNotMatch(JSON.stringify(result),/fixture-key/);
});

const modelRequest={socket:{remoteAddress:'127.0.0.1'},headers:{host:'127.0.0.1:8000'}};
const modelOperations=(owner,sharing)=>Object.fromEntries(createVoiceAssistantOperations(owner, execute=>execute(), {},sharing)
  .map(operation=>[operation.contract.operationId,operation]));

test('Ark rejects authenticated LAN and forwarded requests before accepting a job or checking a receipt',async()=>{
  let calls=0;
  const owner={async invokeArkModel(){calls++;return {model:'fixture'};}};
  const operation=modelOperations(owner,()=>undefined)['manager.model-services.invoke-ark'];
  for(const [remoteAddress,headers] of [
    ['192.0.2.1',{host:'example.test'}],
    ['127.0.0.1',{host:'localhost','x-rabilink-internal-hop':'1'}],
    ['::1',{host:'localhost','x-rabiroute-peer-proxy':'1'}],
    ['::ffff:127.0.0.1',{host:'localhost','x-rabiroute-relay-proxy':'1'}],
    ['127.0.0.1',{host:'localhost',forwarded:'for=192.0.2.1'}],
  ]){
    for(const action of [{parameters:{prompt:'fixture'}},{taskReceipt:'x'.repeat(48)}]){
      const request={socket:{remoteAddress},headers};
      markAuthenticatedConnectionRequest(request);
      const reply=await operation.handler({request,body:{id:'selected',...action},signal:new AbortController().signal});
      assert.equal(reply.status,403);
      assert.equal(calls,0);
    }
  }
});

test('Ark media requests are local only, require an access port and re-check it on completion',async()=>{
  let calls=0, revoked=false;
  const owner={async invokeArkModel(body,signal,guard){guard();calls++;revoked=true;return {model:'test'};}};
  const run=policy=>modelOperations(owner,policy)['manager.model-services.invoke-ark'].handler({
    request:modelRequest,body:{id:'selected',parameters:{prompt:'test'}},signal:new AbortController().signal,
  });
  assert.equal((await run(undefined)).status,503);
  assert.equal((await run(()=>()=>true)).status,403);
  assert.equal(calls,0);
  assert.equal((await run(()=>revoked?()=>true:undefined)).status,403);
  assert.equal(calls,1);
  const result=await run(()=>undefined);
  assert.equal(result.status,200);
  assert.deepEqual(result.body.data,{model:'test'});
});

test('API model catalog callers can read configured and subscription rows independently',async()=>{
  const views=[];
  const operation=modelOperations({modelServices(view){views.push(view);return {services:[],providers:{}}}})['manager.model-services.api-models.read'];
  for(const view of ['configured','subscriptions',undefined]) {
    const result=await operation.handler({request:modelRequest,query:view?{view}:{}});
    assert.equal(result.status,200);
  }
  assert.deepEqual(views,['configured','subscriptions',undefined]);
  assert.deepEqual(operation.contract.request.query.properties.view.enum,['configured','subscriptions','workbench']);
});

test('shared API catalog reuses the model access key and exposes only public connection fields',async()=>{
  const models=[
    {id:'visible',kind:'llm',name:'Visible',provider:'compatible',model:'alpha',configured:true,endpoint:'https://internal.test',apiKey:'fixture'},
    {id:'hidden',kind:'llm',name:'Hidden',provider:'compatible',model:'beta',configured:true},
    {id:'generic',kind:'image',name:'Generic',provider:'http-api',model:'gamma',configured:true},
  ];
  const owner={sharedModelServices:(kind,allowed)=>({services:sharedApiModelRows(models,kind,allowed)})};
  const policy=()=>((kind,key)=>kind!=='llm'||key!=='api:hidden');
  const operation=modelOperations(owner,policy)['manager.model-services.shared.read'];
  const read=kind=>operation.handler({request:modelRequest,query:{kind}});
  const result=await read('llm');
  assert.equal(result.status,200);
  assert.deepEqual(result.body.data.services,[{id:'visible',kind:'llm',name:'Visible',provider:'compatible',model:'alpha',configured:true,invocation:'generate-text',callable:true}]);
  assert.equal((await read('image')).body.data.services[0].callable,false);
  const noPort=modelOperations(owner)['manager.model-services.shared.read'];
  assert.equal((await noPort.handler({request:modelRequest,query:{kind:'llm'}})).status,503);
});

test('shared invocations enforce the saved model permission before dispatch',async()=>{
  const checks=[];
  const operations=modelOperations({},()=>((kind,key)=>{checks.push([kind,key]);return false}));
  const fixtures=[
    ['generate-text','llm',{body:{id:'saved',input:'hello'}}],
    ['search','search',{body:{id:'saved',query:'hello'}}],
    ['transcribe','asr',{query:{id:'saved'}}],
    ['synthesize','tts',{body:{id:'saved',input:'hello'}}],
    ['autodl-speech','tts',{body:{model:'api:saved'}}],
  ];
  for (const [action,kind,operationInput] of fixtures) {
    const result=await operations['manager.model-services.'+action].handler({request:modelRequest,...operationInput});
    assert.equal(result.status,403);
    assert.equal(result.body.message,'MODEL_SERVICE_SHARING_DISABLED');
    assert.deepEqual(checks.at(-1),[kind,'api:saved']);
  }
});

test('shared text binds the saved configuration and rechecks permission before returning a result',async()=>{
  let allowed=true;
  let revisionId;
  const owner={
    chatModelServiceRevision(id){revisionId=id;return 'unchanged'},
    async generateModelServiceText(body,signal,authorize){
      authorize();
      assert.deepEqual(body,{id:'saved',revision:'unchanged',input:'hello'});
      assert.equal(signal,requestSignal);
      allowed=false;
      return 'not returned';
    },
  };
  const requestSignal=new AbortController().signal;
  const operation=modelOperations(owner,()=>()=>allowed)['manager.model-services.generate-text'];
  assert.equal(operation.contract.request.body.schema.additionalProperties,false);
  const result=await operation.handler({request:modelRequest,body:{id:'saved',input:'hello'},signal:requestSignal});
  assert.equal(revisionId,'saved');
  assert.equal(result.status,403);
  assert.equal(result.body.message,'MODEL_SERVICE_SHARING_DISABLED');
});
