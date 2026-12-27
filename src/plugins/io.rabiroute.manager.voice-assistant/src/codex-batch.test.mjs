import test from 'node:test';
import assert from 'node:assert/strict';
import { codexBatchOperation } from './codex-batch.mjs';

const ids = Array.from({length:7}, (_,i) => 'codex-sub-' + String(i).padStart(40,'0'));
const body = {ids,model:'test',input:'test',reasoningEffort:'high'};
function operation(generateModelServiceText) {
  const services = ids.map(id=>({id,model:'test',invocation:'generate-text',callable:true,provider:'codex-subscription'}));
  return codexBatchOperation({generateModelServiceText,sharedModelServices:async()=>({services}),chatModelServiceRevision:async()=>1},
    fn=>fn(),()=>()=>{},error=>({status:409,body:{message:error.message}}));
}
test('seven concurrent requests stream output, isolate failures and join cancellation', {timeout:4000},async()=>{
  const started = [];
  let cancelled = 0;
  const api=operation(({id,input,reasoningEffort,onPreview},signal)=>{
    started.push({id,input,reasoningEffort});
    if(id===ids[2]) throw Error('MODEL_SERVICE_CODEX_RATE_LIMITED');
    if(id===ids[3]) return 'ready';
    onPreview('drawing');
    return new Promise((_,reject)=>signal.addEventListener('abort',()=>{cancelled++;reject(Error('cancel'));},{once:true}));
  });
  const {stream}=await api.handler({body,signal:new AbortController().signal});
  const iter=stream.frames;
  await iter.next();
  const events=[];
  for(let i=0;i<7;i++) events.push((await iter.next()).value.data);
  assert.deepEqual(started,ids.map(id=>({id,input:'test',reasoningEffort:'high'})));
  assert.equal(events.filter(e=>e.text==='drawing').length,5);
  assert.ok(events.some(e=>e.index===2&&e.state==='error'));
  assert.ok(events.some(e=>e.index===3&&e.state==='complete'));
  stream.cancel();
  assert.equal((await iter.next()).done,true);
  assert.equal(cancelled,5);
});
test('a different model is rejected before any generation',async()=>{
  let calls=0;
  const result=await operation(()=>calls++).handler({body:{...body,model:'other'}});
  assert.equal(result.status,409);
  assert.equal(calls,0);
});

test('large SVG survives subscription parsing and bounded SSE frames', async () => {
  const { Readable } = await import('node:stream');
  const { readSubscriptionText } = await import('./subscription-responses-http.mjs');
  const text = '<svg><!--' + '长文🚲'.repeat(65000) + '--></svg>';
  const api = operation(async ({batchStream}) => {
    assert.equal(batchStream,true);
    const lines = [{type:'response.output_text.delta',output_index:0,delta:text},{type:'response.completed'}];
    return readSubscriptionText(Readable.from(lines.map(e=>'data: '+JSON.stringify(e)+'\n')),null,null,null,Infinity);
  });
  const {stream}=await api.handler({body:{...body,ids:ids.slice(0,1)},signal:new AbortController().signal});
  let result='', state;
  for await(const frame of stream.frames){
    assert.ok(Buffer.byteLength(JSON.stringify(frame)) < 256*1024);
    if(frame.data.state==='started')continue;
    state=frame.data.state;
    result=result.slice(0,frame.data.offset)+frame.data.text;
  }
  assert.equal(state,'complete');
  assert.equal(result.length,text.length);
  assert.ok(result===text);
});

test('unlisted trial is explicit, local, and cannot select a new model or a second account', async () => {
  const calls = [];
  const api=operation(opts=>{calls.push([opts.id,opts.trialModel]);return 'ok';});
  const id='codex-sub-'+'a'.repeat(40);
  const local={headers:{},socket:{remoteAddress:'127.0.0.1'}};
  const args={...body,ids:[id],trials:[id]};
  for (const [request,params] of [[local,{...args,trials:[]}],[local,{...args,model:'another'}],
    [{...local,headers:{'x-rabiroute-peer-proxy':'1'}},args],[{...local,socket:{remoteAddress:'192.168.1.1'}},args]]) {
    assert.equal((await api.handler({request,body:params})).status,409);
  }
  assert.deepEqual(calls,[]);
  const response=await api.handler({request:local,body:args,signal:new AbortController().signal});
  for await(const frame of response.stream.frames) assert.notEqual(frame.data.state,'error');
  assert.deepEqual(calls,[[id,'test']]);
});
