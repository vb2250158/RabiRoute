import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {startStandalone} from '../src/main.mjs';
import {openSettingsStore} from '../src/settings-store.mjs';

test('standalone picker and saved model route Responses, refresh on key change and keep ordinary Chat',
  {skip:process.platform!=='win32',timeout:30000},async t=>{
  const directory=await mkdtemp(join(tmpdir(),'assistant-standalone-ark-'));
  let app;
  t.after(async()=>{await app?.dispose();await rm(directory,{recursive:true,force:true})});
  await (await openSettingsStore(directory)).save({captionsEnabled:false});
  const base='https://ark.cn-beijing.volces.com/api/v3/';
  const target={provider:'volcengine',kind:'llm',endpoint:base+'chat/completions'};
  const loopback=globalThis.fetch,catalogs=[],calls=[];
  let unavailable=false;
  t.mock.method(globalThis,'fetch',async(url,init)=>{
    assert.equal(init.redirect,'error');
    if(String(url)===base+'models'){
      catalogs.push(init.headers.Authorization);
      if(unavailable)return new Response(null,{status:503});
      return Response.json({data:[
        {id:'responses-only',domain:'LLM',api_supported:{chat_completions:false,responses:true}},
        {id:'chat',domain:'LLM'},{id:'image',domain:'ImageGeneration'},
        {id:'doubao-seed-translation-fixture',domain:'LLM',api_supported:{translation:true}},
        {id:'reference-only',domain:'LLM',api_supported:{responses:false,chat_completions:false}},
        {id:'audio-only',domain:'Audio'},
      ]});
    }
    assert.ok(url===base+'responses'||url===target.endpoint);
    calls.push({url,key:init.headers.authorization,body:JSON.parse(init.body)});
    return new Response(url===base+'responses'?
      'data: {"type":"response.output_text.delta","delta":"可以。"}\n\ndata: {"type":"response.completed","response":{"status":"completed"}}\n\n':
      'data: {"choices":[{"delta":{"content":"可以。"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n');
  });
  const open=()=>startStandalone({directory,publicDirectory:directory,deviceFactory:async()=>{throw Error('UNEXPECTED_AUDIO')}});
  const command=async body=>{
    const url=new URL(app.url);
    assert.equal(url.hostname,'127.0.0.1');
    const response=await loopback(url.origin+'/api/command',{method:'POST',redirect:'error',
      headers:{authorization:'Bearer '+url.hash.slice(1),'content-type':'application/json'},body:JSON.stringify(body)});
    const result=await response.json();
    assert.equal(response.status,200,result.error);
    return result;
  };
  const send=async(requestId,success=true)=>{
    await command({action:'text',sessionId:(await app.state()).sessionId,requestId,text:'测试'});
    for(let i=0;i<200;i++){
      const {activity}=await app.state();
      if(!activity.pending){
        assert.equal(activity.status==='completed',success,JSON.stringify(activity));
        return;
      }
      await delay(10);
    }
    assert.fail('Standalone voice turn did not finish');
  };
  app=await open();
  assert.ok((await app.state()).capabilities.modelProviders.some(row=>row.id==='volcengine'));
  await command({action:'settings',patch:{llmProvider:'volcengine'}});
  await command({action:'credential',...target,key:'fixture-first'});
  const choices=await command({action:'models',...target});
  assert.deepEqual(choices.map(row=>row.id),['responses-only','chat']);
  await command({action:'settings',patches:[{llmModel:choices[0].id}]});
  await send('selected');
  assert.equal(calls[0].url,base+'responses');
  assert.equal(calls[0].body.model,'responses-only');
  assert.ok(calls[0].body.input);
  assert.deepEqual(catalogs,['Bearer fixture-first']);

  await app.dispose();
  app=await open();
  assert.equal((await app.state()).settings.llmModel,'responses-only');
  assert.equal(catalogs.length,1);
  unavailable=true;
  await send('unavailable',false);
  assert.equal(calls.length,1);
  unavailable=false;
  await send('restored');
  assert.equal(calls[1].url,base+'responses');
  await command({action:'credential',...target,key:'fixture-second'});
  await send('changed');
  assert.equal(calls[2].url,base+'responses');
  assert.equal(calls[2].key,'Bearer fixture-second');
  await command({action:'settings',patch:{llmModel:choices[1].id}});
  await send('chat');
  assert.equal(calls[3].url,target.endpoint);
  assert.ok(calls[3].body.messages);
  assert.deepEqual(catalogs,['Bearer fixture-first','Bearer fixture-first','Bearer fixture-first','Bearer fixture-second']);
  for(const id of ['image','audio-only','reference-only','doubao-seed-translation-fixture']){
    await command({action:'settings',patch:{llmModel:id}});
    await send('manual-'+id,false);
  }
  assert.equal(calls.length,4);
  await app.dispose();
  app=await open();
  await send('restored-specialist',false);
  assert.equal(calls.length,4);
  await command({action:'settings',patch:{llmModel:'ep-private-chat-fixture'}});
  await send('private-chat');
  assert.equal(calls[4].body.model,'ep-private-chat-fixture');
});
