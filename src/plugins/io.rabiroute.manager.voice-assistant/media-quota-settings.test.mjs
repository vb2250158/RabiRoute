import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createMediaQuotaSettings } from './src/media-quota-settings.mjs';
import { mediaQuotaReader } from './src/media-provider-quota.mjs';
import { createVoiceAssistantOperations } from './src/operations.mjs';
import { createQuotaSnapshots } from './src/quota-snapshots.mjs';
import { createVoiceAssistantOwner } from './src/runtime.mjs';

const auto = 'autodl-comfyui';
const volc = 'volcengine';
const env = { RABIROUTE_VOLCENGINE_ACCESS_KEY_ID:'fixture-id', RABIROUTE_VOLCENGINE_SECRET_ACCESS_KEY:'fixture-secret' };
const row = { kind:'tts', provider:volc, model:'speech-id' };
const pack = {ResourceID:'speech-id',State:'active',Harvest:{Unit:'characters',PurchasedAmount:100,CurrentUsage:88}};
const denied = () => new Response(null,{status:403});
const packs = () => Response.json({Result:{Packs:[pack]}});
const billing = amount => Response.json({Result:{AvailableBalance:amount}});

test('a single missing Volcengine permission does not hide the other reading or invent a zero',async()=>{
  const read = (bill,speech) => mediaQuotaReader(volc,row,env,async url=>url.includes('QueryBalanceAcct') ? bill() : speech()).read();
  assert.deepEqual(await read(denied,packs),{buckets:[],balanceUnavailable:true,
    credits:[{remaining:12,unit:'characters',resetsAt:null}]});
  assert.deepEqual(await read(()=>billing('0.00'),denied),{buckets:[],speechUnavailable:true,
    credits:[{remaining:0,unit:'cny',resetsAt:null}]});
  for (const value of [null,'','  ',false,'NaN','invalid']) {
    const partial = await read(()=>billing(value),packs);
    assert.equal(partial.balanceUnavailable,true);
    assert.deepEqual(partial.credits.map(item=>item.unit),['characters']);
  }
  await assert.rejects(read(denied,denied),/MEDIA_SIGNIN_REQUIRED/);
});

async function fixture(t,environment={}) {
  const directory = await mkdtemp(join(tmpdir(),'media-quota-'));
  t.after(()=>rm(directory,{recursive:true,force:true,maxRetries:3}));
  const rows = new Map([
    ['a',{...row,id:'a',providerAccountId:'one'}],
    ['b',{...row,id:'b',providerAccountId:'two'}],
    ['video',{id:'video',kind:'video',provider:auto}],
    ['audio',{id:'audio',kind:'tts',provider:auto}],
  ]);
  const services = {get:id=>rows.get(id),describe:id=>({configured:rows.has(id)}),credentialRevision:()=>1};
  const snapshots = createQuotaSnapshots();
  // The owner integration below exercises actual Windows DPAPI in an isolated profile.
  const options = {directory,snapshots,env:environment,signal:new AbortController().signal,
    supported:true,readOnly:()=>false,protect:(value,decode)=>decode ? Buffer.from(value,'base64').toString() : Buffer.from(value).toString('base64')};
  const store = createMediaQuotaSettings(options);
  return { directory, options, services,
    save:(connectionId,fields,guard=()=>{})=>store.save(services,{connectionId,provider:rows.get(connectionId).provider,...fields},guard),
    read:(connectionId,preview=true)=>store.read(services,rows.get(connectionId).provider,connectionId,undefined,preview,()=>{}) };
}

test('AutoDL follows its workflow group while Volcengine isolates accounts and falls back to environment credentials only on clear',async t=>{
  const f = await fixture(t,{RABIROUTE_AUTODL_DEVELOPER_TOKEN:'environment'});
  assert.equal((await f.read('audio')).credentialSource,'environment');
  assert.equal((await f.save('video',{token:'saved-value'})).credentialSource,'saved');
  assert.equal((await f.read('audio')).credentialSource,'saved');
  assert.equal((await f.save('audio',{clear:true})).credentialSource,'environment');
  assert.equal((await f.read('video')).credentialSource,'environment');
  assert.equal((await f.save('a',{accessKeyId:'fixture-id',secretAccessKey:'secret-value'})).credentialSource,'saved');
  assert.equal((await f.read('b')).credentialSource,'none');
  assert.equal((await f.read('a')).credentialSource,'saved');
  assert.equal((await f.save('a',{clear:true})).configurationRequired,true);
  assert.equal((await f.read('a')).credentialSource,'none');
});

test('invalid fields, read-only state, stale writes and wrong providers cannot replace a saved credential', async t=>{
  const f = await fixture(t);
  for (const [key,fields] of [['audio',{token:'bad\nvalue'}],['audio',{token:'x',clear:true}],
    ['video',{token:'x',accessKeyId:'y'}],['audio',{token:'x',provider:volc}],['a',{accessKeyId:'x'}],
    ['a',{secretAccessKey:'x',accessKeyId:'y',project:' '.repeat(129)}]]) {
    await assert.rejects(f.save(key,fields),/CREDENTIAL_INVALID|NOT_FOUND/);
  }
  let checks=0;
  await assert.rejects(f.save('audio',{token:'x'},()=>{ if (++checks===2) throw Error('stale'); }),/stale/);
  assert.deepEqual(await readdir(f.directory),[]);
  const readOnly = createMediaQuotaSettings({...f.options,readOnly:()=>true});
  await assert.rejects(readOnly.save(f.services,{connectionId:'a',provider:volc,clear:true},()=>{}),/ACCESS_DENIED/);
});

test('a previous in-flight query cannot republish old credentials after a grouped AutoDL change', async t=>{
  const f = await fixture(t);
  const start = Promise.withResolvers(), finish = Promise.withResolvers();
  t.mock.method(globalThis,'fetch',async()=>{ start.resolve();await finish.promise;return Response.json({code:'Success',data:{assets:500}}); });
  await f.save('video',{token:'old'});
  const pending = f.read('video',false);
  await start.promise;
  await f.save('audio',{token:'new'});
  finish.resolve();
  await assert.rejects(pending,/CONNECTION_CHANGED/);
  assert.equal((await f.read('video')).accounts[0].credits,undefined);
});

const identity = {applicationGenerationId:'gen',managerInstanceId:'instance',activationId:'active'};
const headers = {host:'127.0.0.1:8000','x-rabiroute-expected-application-generation-id':'gen',
  'x-rabiroute-expected-manager-instance-id':'instance'};
const request = {socket:{remoteAddress:'127.0.0.1'},headers};
function operations(owner) {
  const all = createVoiceAssistantOperations(owner,run=>run(),identity,()=>()=>true);
  return {save:all.find(item=>item.contract.operationId==='manager.model-services.provider-quota.credentials.save'),
    read:all.find(item=>item.contract.operationId==='manager.model-services.provider-quota.read')};
}

test('quota settings require a direct local request, the expected Manager and write-only inputs',async()=>{
  let writes=0;
  const {save,read} = operations({saveMediaQuotaCredentials:async()=>{writes++;throw Error('private-request');},
    modelProviderQuota:async()=>({accounts:[],canConfigure:true})});
  for(const key of ['token','accessKeyId','secretAccessKey','project']) assert(save.contract.request.body.schema.properties[key].writeOnly);
  const forwarded = {...request,headers:{...headers,'x-rabiroute-peer-proxy':'1'}};
  assert.equal((await save.handler({request:forwarded})).status,403);
  assert.equal((await read.handler({request:forwarded,query:{provider:auto}})).body.data.canConfigure,false);
  assert.equal((await save.handler({request:{...request,headers:{...headers,origin:'https://other.example.test'}}})).status,403);
  assert.equal((await save.handler({request:{...request,headers:{...headers,'x-rabiroute-expected-manager-instance-id':'old'}}})).status,409);
  assert.equal(writes,0);
  const failed = await save.handler({request});
  assert.equal(writes,1);
  assert.equal(failed.headers['cache-control'],'no-store');
  assert.doesNotMatch(JSON.stringify(failed),/private-request/);
});

test('the owner persists a DPAPI wallet independent of its invocation key and returns only a sanitized balance',
  {skip:process.platform!=='win32'||process.arch!=='x64'},async t=>{
    const stateRoot = await mkdtemp(join(tmpdir(),'quota-owner-'));
    const abort = new AbortController();
    const args = {stateRoot,identity,hostOptions:{dshHome:join(stateRoot,'dsh')},
      speech:{speechControl:{}},signal:abort.signal,publish(){}};
    let owner = await createVoiceAssistantOwner(args);
    t.after(async()=>{abort.abort();await owner.dispose();await rm(stateRoot,{recursive:true,force:true,maxRetries:3});});
    const inferenceKey=randomUUID(), walletToken=randomUUID();
    const privateValues=new RegExp(inferenceKey+'|'+walletToken);
    const saved=await owner.saveModelService({kind:'video',provider:auto,name:'AutoDL',model:'minimax_h3_lightx2v_no_pic',
      endpoint:'https://autodl.art',apiKey:inferenceKey},()=>{});
    const body = {connectionId:saved.id,provider:auto,token:walletToken};
    const response = await operations(owner).save.handler({request,body});
    assert.equal(response.status,200,JSON.stringify(response.body));
    assert.deepEqual(response.body.data,{credentialSource:'saved',configurationRequired:false,canConfigure:true});
    const directory=join(stateRoot,'data','voice-assistant','connection');
    const file=(await readdir(directory)).find(name=>name.endsWith('.dpapi'));
    assert.doesNotMatch(await readFile(join(directory,file),'utf8'),privateValues);
    await owner.dispose();
    owner=await createVoiceAssistantOwner(args);
    t.mock.method(globalThis,'fetch',async(url,init)=>{
      assert.equal(url,'https://api.autodl.com/api/v1/dev/wallet/balance');
      assert.equal(init.headers.authorization,walletToken);
      return Response.json({code:'Success',data:{assets:1250}});
    });
    const result=await operations(owner).read.handler({request,query:{provider:auto,connectionId:saved.id}});
    assert.equal(result.body.data.accounts[0].credits[0].remaining,1.25);
    assert.doesNotMatch(JSON.stringify(result),privateValues);
  });
