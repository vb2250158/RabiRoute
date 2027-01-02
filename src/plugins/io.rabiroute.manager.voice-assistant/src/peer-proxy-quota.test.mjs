import test from 'node:test';
import assert from 'node:assert/strict';
import { isLocalPeerProxy, readPeerProxyQuota } from './peer-proxy-quota.mjs';
import { normalizeCompatibleCatalog } from './compatible-model-catalog.mjs';

const row = {provider:'compatible', endpoint:'http://localhost:18777/v1/chat/completions', model:'MiniMax-M4'};
const resolveRoute = async()=>({deviceId:'peer', serviceId:'oc-go-original'});
const call = (tunnel, options={})=>readPeerProxyQuota({ports:{activePeerTunnel:tunnel}, row, guard(){},
  signal:new AbortController().signal,resolveRoute,...options});
test('only the matching peer adapter and an exact model can opt in to quota',()=>{
  const discovered = normalizeCompatibleCatalog([{id:row.model,owned_by:'rabiroute-peer'}]);
  assert.equal(isLocalPeerProxy(row,discovered,{}),true);
  assert.equal(isLocalPeerProxy({...row,model:'minimax-m4'},discovered,{}),false);
  assert.equal(isLocalPeerProxy({...row,endpoint:'https://example.test:18777'},discovered,{}),false);
  assert.equal(isLocalPeerProxy(row,[{model:row.model}],{}),false);
});
test('an offline source cannot use a local or similarly named account',async()=>{
  let calls = 0;
  const result = await call({directory:async()=>({peers:[{deviceId:'other',online:true},{deviceId:'peer',online:false}]}),fetch:async()=>calls++});
  assert.deepEqual(result,{accounts:[],proxyState:'offline'});
  assert.equal(calls,0);
});
test('read only the shared route parent, filter response and discard results after route changes',async()=>{
  const paths=[];
  const tunnel={directory:async()=>({peers:[{deviceId:'peer',online:true}]}),
    async fetch(device,service,path,options){
      assert.deepEqual([device,service,options.method],['peer','manager','GET']);
      paths.push(path);
      const data = path.includes('/shared?') ? {services:[
        {id:'other',kind:'llm',catalogProvider:'opencode-go',connectionId:'other'},
        {id:'oc-go-original',kind:'llm',catalogProvider:'opencode-go',connectionId:'parent'}]} :
        {accounts:[{id:'private',buckets:[{id:'opencode-go',windows:[{durationMinutes:300,remainingPercent:0},{durationMinutes:300,remainingPercent:123}]}]}]};
      return Response.json({code:0,data});
    }};
  const result = await call(tunnel);
  assert.deepEqual(paths,['/api/model-services/shared?kind=llm','/api/model-services/provider-quota?provider=opencode-go&connectionId=parent']);
  assert.deepEqual(result.accounts,[{number:1,buckets:[{id:'opencode-go',name:null,windows:[{durationMinutes:300,remainingPercent:0,resetsAt:null}]}]}]);
  let n=0;
  const changed=await call(tunnel,{resolveRoute:async()=>++n===1?resolveRoute():undefined});
  assert.deepEqual(changed.accounts,[]);
});
