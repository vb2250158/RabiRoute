import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,readFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {createVoiceAssistantOwner} from './src/runtime.mjs';
import {createVolcengineCatalog} from './src/volcengine-catalog.mjs';
import {arkModels} from '../../../packages/desktop-voice-service/src/ark-models.mjs';
import {openSettingsStore} from '../../../apps/desktop-assistant/src/settings-store.mjs';

const request={kind:'provider',provider:'volcengine',name:'火山引擎',apiKey:randomUUID()};
const base='https://ark.cn-beijing.volces.com/api/v3/';
const upstream=[
  {id:'seed-chat',name:'Seed',version:'v1',domain:'VLM',status:'Published',modalities:{input_modalities:['text','image'],output_modalities:['text']}},
  {id:'seed-chat',domain:'LLM'},
  {id:'seed-responses',domain:'LLM',api_supported:{chat_completions:false,responses:true},effort:{supported_levels:['high','medium']}},
  {id:'other-llm',domain:'LLM',api_supported:{chat_completions:false,responses:false}},
  {id:'seedream-fixture',domain:'ImageGeneration'},
  {id:'seedance-fixture',domain:'VideoGeneration'},
  {id:'audio-fixture',domain:'Audio'},
  {id:'embedding-fixture',domain:'Embedding'},
  {id:'unpublished',domain:'LLM',status:'Retired'},
  {id:'not-open',domain:'LLM',activated:false},
  {id:'abc',domain:'NewDomain'},
  null,{}, {id:'\u0000bad'},
];

test('Ark versions are typed by output, not input; disabled or duplicate entries cannot appear as usable chat',()=>{
  const list=arkModels({data:upstream});
  assert.deepEqual(list.map(row=>row.kind),['llm','llm','llm','image','video','audio','embedding','other']);
  assert.deepEqual(list.filter(row=>!row.catalogReference).map(row=>row.arkProtocol),['chat','responses']);
  assert.deepEqual(list[1].reasoningLevels,['high','medium']);
  assert.equal(list[0].modelLabel,'Seed · v1');
  assert.throws(()=>arkModels({result:upstream}),/INVALID/);
});

test('Ark catalog distinguishes dubbing, geometry and dedicated translation from ordinary chat and TTS',()=>{
  const list=arkModels({data:[
    {id:'doubao-seed-2-2-turbo-261215',domain:'VLM',api_supported:{'chat/completions':true,responses:true}},
    {id:'doubao-seed-audio-fixture',domain:'Audio',modalities:{output_modalities:['video','audio']}},
    {id:'hitem3d-example'},{id:'hyper3d-example'},
    {id:'doubao-seed-translation-250915'},{id:'other-special',domain:'LLM',api_supported:{files:true}},
  ]});
  assert.deepEqual(list.map(row=>row.kind),['llm','audio','3d','3d','llm','llm']);
  assert.equal(list[0].arkProtocol,'responses');
  assert.ok(list.slice(1).every(row=>row.catalogReference && !row.arkProtocol));
});

async function settings(t) {
  const path=await mkdtemp(join(tmpdir(),'volcengine-models-'));
  t.after(()=>rm(path,{recursive:true,force:true}));
  const {modelServices}=await openSettingsStore(path,{protect:value=>'wrapped:'+value, unprotect:value=>value.slice(8)});
  return modelServices;
}

test('catalog authentication failures and missing access do not remove speech, fabricate chat, or disclose error bodies',async t=>{
  const s=await settings(t);
  const account=await s.save(request);
  let count=0, code=401,now=0;
  const c=createVolcengineCatalog({now:()=>now,fetcher:async(url,options)=>{
    count++;
    assert.equal(url.href,base+'models');
    assert.equal(options.redirect,'error');
    assert.equal(options.headers.Authorization,'Bearer '+request.apiKey);
    return Response.json(code===200?{data:[]}:{error:{message:'private provider text'}},{status:code});
  }});
  for (const [status,error] of [[401,'auth-failed'],[403,'forbidden'],[500,'unavailable'],[200,'empty']]) {
    code=status;
    now+=400_000;
    const [a,b]=await Promise.all([c.list(s),c.list(s)]);
    assert.deepEqual([a,b],[[],[]]);
    assert.deepEqual(c.snapshot(s),[{providerAccountId:account.id,status:error,count:0}]);
    assert.equal(s.list().filter(row=>row.providerAccountId===account.id && row.configured).length,2);
  }
  assert.equal(count,4);
});

test('credential rotation drops in-flight catalogs, keeps the connection id and does not redirect secrets',async t=>{
  const s=await settings(t);
  const account=await s.save(request);
  const start=Promise.withResolvers(), finish=Promise.withResolvers();
  const catalog=createVolcengineCatalog({fetcher:async(url,options)=>{
    assert.equal(url.href,base+'models');
    if(options.headers.Authorization==='Bearer '+request.apiKey){
      start.resolve();
      await finish.promise;
      return Response.json({data:[{id:'old',domain:'LLM'}]});
    }
    return Response.json({data:[{id:'replacement',domain:'LLM'}]});
  }});
  const previous=catalog.list(s);
  await start.promise;
  await s.save({...request,id:account.id,arkApiKey:'fixture-new'});
  const latest=await catalog.list(s);
  assert.equal(latest[0].model,'replacement');
  finish.resolve();
  assert.deepEqual(await previous,[]);
  assert.equal((await catalog.list(s))[0].id,latest[0].id);
  assert.equal(await s.resolve(account.id),request.apiKey);
});

async function fixture(t,fetcher) {
  const stateRoot=await mkdtemp(join(tmpdir(),'provider-manager-'));
  const abort=new AbortController();
  t.mock.method(globalThis,'fetch',async (url,init)=>{
    if (new URL(url).hostname!=='ark.cn-beijing.volces.com') return new Response(null,{status:404});
    return fetcher(String(url),init);
  });
  const args={stateRoot,identity:{applicationGenerationId:'fixture',managerInstanceId:'test',activationId:'active'},
    hostOptions:{dshHome:join(stateRoot,'dsh')},speech:{speechControl:{}},signal:abort.signal,publish(){}};
  let owner=await createVoiceAssistantOwner(args);
  t.after(async()=>{
    abort.abort();
    await owner.dispose();
    await rm(stateRoot,{recursive:true,force:true,maxRetries:3});
  });
  return {stateRoot,get owner(){return owner;},async reopen(){await owner.dispose();owner=await createVoiceAssistantOwner(args);}};
}

test('sharing a speech key cannot bypass Ark restrictions when discovery fails or both credential slots match',
    {skip:process.platform!=='win32'||process.arch!=='x64'}, async t=>{
  let status=200;
  const f=await fixture(t,()=>status===200?Response.json({data:[upstream[0]]}):new Response(null,{status}));
  const saved=await f.owner.saveModelService({...request,arkApiKey:request.apiKey},()=>{});
  const [item]=await f.owner.transferableServices('tts',()=>true);
  const denyChild=(_,id)=>!id.startsWith('api:cm-');
  assert.deepEqual(await f.owner.transferableServices('tts',denyChild),[]);
  for (status of [401,403,500]) {
    await f.owner.modelServices('subscriptions',saved.id);
    assert.deepEqual(await f.owner.transferableServices('tts',denyChild),[]);
    await assert.rejects(f.owner.prepareModelTransfer('tts',item.id,denyChild),/TRANSFER_CHANGED/);
  }
});

test('one provider yields usable speech rows and correctly scoped Chat and Responses models after restart',
    {skip:process.platform!=='win32'||process.arch!=='x64'}, async t=>{
  const calls=[];
  const f=await fixture(t,(url,init)=>{
    const params=init.body && JSON.parse(init.body);
    calls.push([url,init.redirect,init.headers.Authorization??init.headers.authorization,params]);
    if (url===base+'models') return Response.json({data:upstream});
    if (url===base+'responses') return new Response('data: {"type":"response.output_text.delta","delta":"response text"}\n\ndata: {"type":"response.completed","response":{"status":"completed","usage":{"input_tokens":4,"output_tokens":2}}}\n\n');
    return new Response('data: {"choices":[{"delta":{"content":"chat text"},"finish_reason":"stop"}],"usage":{"prompt_tokens":3,"completion_tokens":2}}\n\ndata: [DONE]\n\n');
  });
  const saved=await f.owner.saveModelService(request,()=>{});
  await f.reopen();
  const raw=await f.owner.modelServices('configured');
  const voice=raw.services.filter(row=>row.provider==='volcengine');
  assert.deepEqual(voice.map(row=>row.invocation).sort(),['synthesize','transcribe']);
  assert.equal(calls.length,0);
  const split=await f.owner.modelServices('subscriptions');
  const full=await f.owner.modelServices();
  const rows=full.services.filter(row=>row.provider==='volcengine');
  assert.equal(rows.length,10);
  assert.equal(calls.length,1);
  assert.ok(rows.every(row=>row.providerAccountId===saved.id));
  assert.deepEqual(split.volcengineCatalogs,[{providerAccountId:saved.id,status:'ok',count:8}]);
  await f.owner.modelServices('subscriptions','unknown-account');
  assert.equal(calls.length,1);
  await f.owner.modelServices('subscriptions',saved.id);
  assert.equal(calls.length,2);
  const shared=(await f.owner.sharedModelServices('llm',()=>true)).services.filter(row=>row.provider==='volcengine');
  assert.ok(shared.every(row=>!row.endpoint && row.providerAccountId===saved.id));
  assert.equal(shared.filter(row=>row.callable).length,2);
  const [chat,responses]=shared.filter(row=>row.callable);
  const [transfer]=await f.owner.transferableServices('tts',()=>true);
  assert.equal(transfer.provider,'volcengine');
  const onlyVoice=kind=>kind==='tts';
  const excludeArkChild=(_,id)=>id!=='api:'+responses.id;
  for (const allowed of [onlyVoice,excludeArkChild]) {
    assert.deepEqual(await f.owner.transferableServices('tts',allowed),[]);
    await assert.rejects(f.owner.prepareModelTransfer('tts',transfer.id,allowed),/TRANSFER_CHANGED/);
  }
  assert.equal((await f.owner.prepareModelTransfer('tts',transfer.id,()=>true)).service.apiKey,request.apiKey);
  const denied=await f.owner.sharedModelServices('llm',(_,id)=>id!=='api:'+chat.connectionId);
  assert.equal(denied.services.filter(row=>row.provider==='volcengine').length,0);
  for (const row of rows.filter(row=>row.catalogReference)) {
    assert.equal(row.invocation,null);
    await assert.rejects(f.owner.chatModelServiceRevision(row.id),/UNAVAILABLE/);
  }
  await assert.rejects(f.owner.chatModelServiceRevision(chat.connectionId),/UNAVAILABLE/);
  const before=await f.owner.chatModelServiceRevision(chat.id);
  const timeout=AbortSignal.timeout.bind(AbortSignal);
  const deadlines=[];
  t.mock.method(AbortSignal,'timeout',ms=>{deadlines.push(ms);return timeout(ms);});
  for (const [row,result,endpoint] of [[chat,'chat text','chat/completions'],[responses,'response text','responses']]) {
    const revision=await f.owner.chatModelServiceRevision(row.id);
    const auth=[];
    deadlines.length=0;
    const data=await f.owner.generateModelServiceText({id:row.id,revision,input:'test',reasoningEffort:'high'},undefined,id=>auth.push(id));
    assert.ok(deadlines.includes(150_000));
    assert.ok(!deadlines.includes(60_000));
    assert.equal(data,result);
    assert.ok(auth.includes(row.connectionId));
    const [target,redirect,bearer,params]=calls.at(-1);
    assert.equal(target,base+endpoint);
    assert.equal(redirect,'error');
    assert.equal(bearer,'Bearer '+request.apiKey);
    assert.equal(params.model,row.model);
    assert.equal(params.reasoning?.effort??params.reasoning_effort,'high');
    assert.equal((await f.owner.modelUsage({kind:'llm',id:row.id})).requests,1);
  }
  const rev=await f.owner.chatModelServiceRevision(responses.id);
  await assert.rejects(f.owner.generateModelServiceText({id:responses.id,revision:rev,input:'test',reasoningEffort:'max'}),/INVALID/);
  const newKey=randomUUID();
  await f.owner.saveModelService({...request,id:saved.id,apiKey:newKey},()=>{});
  await assert.rejects(f.owner.generateModelServiceText({id:chat.id,revision:before,input:'test'}),/CONNECTION_CHANGED/);
  assert.equal(calls.at(-1)[2],'Bearer '+newKey);
  const contents=JSON.stringify([raw,split,full,shared])+await readFile(join(f.stateRoot,'data','voice-assistant','connection','settings.json'),'utf8');
  for(const secret of [request.apiKey,newKey])assert.ok(!contents.includes(secret));
});

test('dedicated models cannot be shared as chat and async receipts are scoped across restart and key changes',
    {skip:process.platform!=='win32'||process.arch!=='x64'}, async t=>{
  const first='doubao-seedance-2-6-flash-261215';
  const other='doubao-seedance-2-5-260628';
  const task='cgt-20261230-test_01';
  const data=[
    ...[first,other].map(id=>({id,domain:'VideoGeneration'})),
    {id:'doubao-seed-translation-250915',domain:'LLM'},
    {id:'doubao-embedding-vision-250328',domain:'Embedding'},
    {id:'doubao-seedream-5-5-261028',domain:'ImageGeneration',api_supported:{images_generations:false}},
    upstream[0],
  ];
  const calls=[];
  const key=randomUUID();
  const f=await fixture(t,(url,init)=>{
    if(url===base+'models')return Response.json({data});
    calls.push([url,init.method]);
    assert.equal(init.headers.Authorization,'Bearer '+key);
    if(url===base+'contents/generations/tasks') {
      assert.equal(JSON.parse(init.body).model,first);
      return Response.json({id:task});
    }
    if(url===base+'contents/generations/tasks/'+task)return Response.json({id:task,model:first,status:'running'});
    if(url===base+'embeddings')return Response.json({data:[{index:0,embedding:[0,0.5]}],usage:{prompt_tokens:2}});
    assert.fail('Unexpected inference URL');
  });
  const saved=await f.owner.saveModelService({...request,arkApiKey:key},()=>{});
  const rows=(await f.owner.modelServices()).services.filter(r=>r.providerAccountId===saved.id);
  const row=model=>rows.find(item=>item.model===model);
  const id=row(first).id;
  const invoke=body=>f.owner.invokeArkModel(body,new AbortController().signal,()=>{});
  assert.equal(rows.filter(item=>item.invocation==='invoke-ark').length,4);
  assert.equal(row(data[4].id).invocation,null);
  assert.equal(row(data[2].id).arkOperation,'translation');
  await assert.rejects(f.owner.chatModelServiceRevision(row(data[2].id).id),/UNAVAILABLE/);
  const shared=(await f.owner.sharedModelServices('llm',()=>true)).services;
  assert.ok(!shared.some(item=>item.model===data[2].id));
  const manual=await f.owner.saveModelService({provider:'volcengine',kind:'llm',name:'not chat',
    model:first,endpoint:base+'chat/completions',apiKey:randomUUID()},()=>{});
  await assert.rejects(f.owner.chatModelServiceRevision(manual.id),/UNAVAILABLE/);
  const parameters={content:[{type:'text',text:'蓝天'}]};
  await assert.rejects(invoke({id,operation:'image',parameters}),/MODEL_MISMATCH/);
  await assert.rejects(invoke({id:row('seed-chat').id,parameters}),/MODEL_MISMATCH/);
  await assert.rejects(invoke({id,parameters,taskReceipt:task}),/INPUT_INVALID/);
  await assert.rejects(invoke({id,parameters,endpoint:base}),/INPUT_INVALID/);
  assert.equal(calls.length,0);
  const {taskReceipt,result}=await invoke({id,parameters});
  assert.equal(result.id,task);
  assert.ok(taskReceipt.startsWith(task+'.')&&!taskReceipt.includes(key));
  await f.reopen();
  await assert.rejects(invoke({id,taskReceipt:task}),/TASK_MISMATCH/);
  await assert.rejects(invoke({id,taskReceipt:taskReceipt.replace('01.','02.')}),/TASK_MISMATCH/);
  await assert.rejects(invoke({id:row(other).id,taskReceipt}),/TASK_MISMATCH/);
  const follow=await invoke({id,taskReceipt});
  assert.equal(follow.taskReceipt,taskReceipt);
  assert.equal(follow.result.status,'running');
  assert.deepEqual(calls.map(v=>v[1]),['POST','GET']);
  const embed=row(data[3].id);
  assert.deepEqual(embed.arkOperations,['multimodal-embedding','embedding']);
  const vector=await invoke({id:embed.id,operation:'embedding',parameters:{input:['first']}});
  assert.equal(vector.result.data[0].embedding[1],0.5);
  assert.equal((await f.owner.modelUsage({id:embed.id,kind:embed.kind})).requests,1);
  await f.owner.saveModelService({...request,id:saved.id,arkApiKey:randomUUID()},()=>{});
  await assert.rejects(invoke({id,taskReceipt}),/TASK_MISMATCH/);
  assert.equal(calls.length,3);
});
