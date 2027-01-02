import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createVoiceAssistantOwner} from './src/runtime.mjs';
import {compatibleModelRows,compatibleModelsEndpoint,normalizeCompatibleCatalog} from './src/compatible-model-catalog.mjs';
import {sharedApiModelRows,withModelServiceInvocation} from './src/shared-model-services.mjs';

const upstream = [
  {id:'vision',type:'chat',input_modalities:['text','image'],output_modalities:['text']},
  {id:'duo',architecture:{output_modalities:['text','image']}},
  {id:'duo',type:'image'},
  {id:'canvas',type:'image_generation',name:'Canvas'},
  {id:'speak',type:'text-to-speech'},
  {id:'clip',output_modalities:['video']},
  {id:'unrelated',type:'embedding'},null,
];
const connection = {id:'fixture',kind:'llm',provider:'compatible',model:'original',name:'Fixture API',
  endpoint:'https://example.test/v1/chat/completions',configured:true,
  models:[{kind:'image',model:'canvas'},{kind:'asr',model:'listen',modelLabel:'Listen'}]};

test('mixed catalogs distinguish output types, retain the default, and de-duplicate within each kind',()=>{
  const discovered = normalizeCompatibleCatalog({data:upstream});
  const refs = [{kind:'video',model:'clip'},{kind:'image',model:'ref'}];
  const rows = compatibleModelRows(connection,discovered,refs).map(withModelServiceInvocation);
  assert.deepEqual(rows.map(r=>r.kind+':'+r.model),['llm:vision','llm:duo','image:duo','image:canvas','tts:speak',
    'video:clip','asr:listen','llm:original','image:ref']);
  assert.equal(rows.find(r=>r.id==='fixture').model,'original');
  assert.equal(rows.find(r=>r.model==='canvas').modelLabel,'Canvas');
  assert.equal(rows.find(r=>r.model==='listen').modelLabel,'Listen');
  assert.deepEqual(rows.filter(r=>r.catalogReference).map(r=>r.model),['ref']);
  assert.equal(new Set(rows.map(r=>r.id)).size,rows.length);
  assert.ok(rows.every(r=>r.id.length<=64 && r.connectionId===connection.id && (r.kind==='llm')===Boolean(r.invocation)));
  const second = compatibleModelRows({...connection,id:'another'},discovered);
  assert.ok(!second.some(r=>rows.some(first=>first.id===r.id)));
  const visible = sharedApiModelRows(rows,'image',(kind,id)=>kind==='image'&&id!=='api:'+rows[2].id);
  assert.deepEqual(visible.map(r=>r.model),['canvas','ref']);
  assert.ok(visible.every(r=>!r.callable && r.invocation===null && !r.endpoint));
  assert.equal(visible[1].catalogReference,true);
  assert.deepEqual(sharedApiModelRows(rows,'image',(_,id)=>id!=='api:fixture'),[]);
  assert.ok(compatibleModelRows({...connection,configured:false},discovered).every(row=>!withModelServiceInvocation(row).invocation));
  assert.deepEqual(normalizeCompatibleCatalog([{id:'canvas'}],connection.models),[{kind:'image',model:'canvas',modelLabel:'canvas'}]);
  for (const endpoint of ['https://user@example.test/v1/chat/completions','https://example.test/v1?q=/chat/completions',
    'https://example.test/v1/chat/completions#test']) assert.equal(compatibleModelsEndpoint(endpoint),undefined);
});

async function fixture(t,fetcher) {
  const stateRoot = await mkdtemp(join(tmpdir(),'mixed-models-'));
  const abort = new AbortController();
  t.mock.method(globalThis,'fetch',async (url,init)=>{
    if (!['example.test','api.minimax.cn','127.0.0.1','opencode.ai'].includes(new URL(url).hostname)) return new Response(null,{status:404});
    return fetcher(url,init);
  });
  const args = {stateRoot,identity:{applicationGenerationId:'fixture',managerInstanceId:'test',activationId:'active'},
    hostOptions:{dshHome:join(stateRoot,'dsh')},speech:{speechControl:{}},signal:abort.signal,publish(){}};
  let owner = await createVoiceAssistantOwner(args);
  t.after(async()=>{
    abort.abort();
    await owner.dispose();
    await rm(stateRoot,{recursive:true,force:true,maxRetries:3});
  });
  return {get owner(){return owner;},async reopen(){await owner.dispose();owner=await createVoiceAssistantOwner(args);}};
}

test('one saved API populates local, split, and shared catalogs and dispatches the chosen text sibling',
    {skip:process.platform!=='win32'||process.arch!=='x64'},async t=>{
  const network = [];
  const f = await fixture(t,async (url,init)=>{
    network.push({url,redirect:init.redirect,model:init.body&&JSON.parse(init.body).model,
      authorized:init.headers.authorization==='Bearer fixture-key'});
    if (url.endsWith('/models')) return Response.json({data:upstream});
    return new Response('data: {"choices":[{"delta":{"content":"ok"}}]}\n\ndata: [DONE]\n\n');
  });
  const {id:unused,configured,...fields} = connection;
  const saved = await f.owner.saveModelService({...fields,apiKey:'fixture-key'},()=>{});
  await f.reopen();
  const configuredView = await f.owner.modelServices('configured');
  assert.equal(configuredView.services.filter(row=>row.name==='Fixture API').length,1);
  assert.equal(network.length,0);
  const [full,split,shared] = await Promise.all([f.owner.modelServices(),f.owner.modelServices('subscriptions'),
    f.owner.sharedModelServices('image',(kind)=>kind==='image')]);
  const rows = full.services.filter(r=>r.connectionId===saved.id);
  assert.deepEqual(rows,split.services.filter(r=>r.connectionId===saved.id));
  assert.equal(rows.length,8);
  assert.deepEqual(shared.services.map(row=>row.model),['duo','canvas']);
  assert.deepEqual(network,[{url:'https://example.test/v1/models',redirect:'error',authorized:true,model:undefined}]);
  const child = rows.find(r=>r.kind==='llm'&&r.model==='duo');
  const image = rows.find(r=>r.kind==='image'&&r.model==='duo');
  await assert.rejects(f.owner.chatModelServiceRevision(image.id),/MODEL_SERVICE_LLM_UNAVAILABLE/);
  for (const [id,expected] of [[child.id,'duo'],[saved.id,'original']]) {
    const revision = await f.owner.chatModelServiceRevision(id);
    const authorized = [];
    assert.equal(await f.owner.generateModelServiceText({id,revision,input:'hello'},undefined,connectionId=>authorized.push(connectionId)),'ok');
    assert.ok(authorized.includes(saved.id));
    assert.deepEqual(network.at(-1),{url:connection.endpoint,redirect:'error',authorized:true,model:expected});
  }
  assert.doesNotMatch(JSON.stringify([full,split,shared]),/fixture-key/);
  await f.owner.saveModelService({...fields,id:saved.id,apiKey:'fixture-new'},()=>{});
  await f.owner.modelServices('subscriptions');
  assert.equal(network.filter(r=>r.url.endsWith('/models')).length,2);
});

test('MiniMax reference rows fill gaps after discovery failure without implying permission',async t=>{
  const f = await fixture(t,async()=>{throw Error('offline');});
  const saved = await f.owner.saveModelService({provider:'compatible',kind:'llm',name:'MiniMax',model:'MiniMax-M4',
    endpoint:'https://api.minimax.cn/v1/chat/completions',models:[{kind:'image',model:'image-01'}]},()=>{});
  const rows=(await f.owner.modelServices('subscriptions')).services.filter(r=>r.connectionId===saved.id);
  assert.deepEqual(new Set(rows.map(r=>r.kind)),new Set(['llm','image','video','tts']));
  assert.deepEqual(rows.filter(r=>!r.catalogReference).map(r=>r.model).sort(),['MiniMax-M4','image-01']);
  assert.ok(rows.every(r=>r.invocation===null));
  assert.ok((await f.owner.sharedModelServices('tts',()=>true)).services.every(row=>!row.callable&&row.catalogReference));
});

test('an explicitly named local MiniMax proxy keeps live text models and adds reference media rows',async t=>{
  const f = await fixture(t,async url=>{
    if (new URL(url).hostname === '127.0.0.1') return Response.json({data:[{id:'MiniMax-M4'},{id:'minimax-m3'},{id:'minimax-h3-lite'},{id:'Other'},{id:'other'}]});
    throw Error('offline');
  });
  const saved = await f.owner.saveModelService({provider:'compatible',kind:'llm',name:'MiniMax API',model:'MiniMax-M4',
    endpoint:'http://127.0.0.1:18777/v1/chat/completions'},()=>{});
  const rows=(await f.owner.modelServices('subscriptions')).services.filter(r=>r.connectionId===saved.id);
  assert.deepEqual(new Set(rows.map(r=>r.kind)),new Set(['llm','image','video','tts']));
  assert.equal(rows.filter(r=>r.kind==='video').length,7);
  assert.deepEqual(rows.filter(r=>r.model.toLowerCase()==='minimax-m3').map(r=>r.model),['minimax-m3']);
  assert.deepEqual(rows.filter(r=>r.model.toLowerCase()==='other').map(r=>r.model),['Other','other']);
  assert.ok(rows.some(r=>r.model==='minimax-h3-lite'&&r.kind==='video'&&!r.catalogReference));
  assert.ok(rows.filter(r=>r.kind!=='llm'||r.catalogReference).every(r=>r.invocation===null));
  const reference = rows.find(r=>r.kind==='llm'&&r.catalogReference);
  await assert.rejects(f.owner.chatModelServiceRevision(reference.id),/MODEL_SERVICE_LLM_UNAVAILABLE/);
  assert.ok(rows.some(r=>r.kind==='llm'&&!r.catalogReference&&r.model==='MiniMax-M4'));
});

test('OpenCode keeps its dedicated IDs and gains manual siblings without a second lookup',
    {skip:process.platform!=='win32'||process.arch!=='x64'},async t=>{
  let reads = 0;
  const f = await fixture(t,async()=>{
    reads++;
    return Response.json({data:[{id:'second',type:'chat'}]});
  });
  const saved = await f.owner.saveModelService({provider:'compatible',kind:'llm',name:'OpenCode API',model:'primary',
    endpoint:'https://opencode.ai/inference/go/openai/v1/chat/completions',apiKey:'fixture-key',
    models:[{kind:'llm',model:'second'},{kind:'image',model:'cover'}]},()=>{});
  const rows=(await f.owner.modelServices('subscriptions')).services.filter(r=>r.connectionId===saved.id);
  assert.equal(reads,1);
  assert.deepEqual(rows.map(r=>r.model),['primary','second','cover']);
  assert.equal(rows[0].id,saved.id);
  assert.match(rows[1].id,/^oc-go-/);
  assert.equal(rows[2].invocation,null);
});
