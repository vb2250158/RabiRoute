import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { openSettingsStore } from '../src/settings-store.mjs';
import {serviceSettings} from '../src/model-services.mjs';

test('AutoDL workflow cards partition by media, preserve legacy ID and encrypted token',async t=>{
  const directory=await mkdtemp(join(tmpdir(),'autodl-card-'));t.after(()=>rm(directory,{recursive:true,force:true}));
  const file=join(directory,'settings.json'),id='saved-fixture',provider='autodl-comfyui';
  const old={id,kind:'video',name:'fixture',model:'indextts2-v1',provider,endpoint:'https://autodl.art'};
  const doc={version:1,settings:{},modelServices:{[id]:old},encrypted:{['model-service:'+id]:'old-cipher'}};
  await writeFile(file,JSON.stringify(doc));const {modelServices:s}=await openSettingsStore(directory,{protect:key=>'enc:'+key,unprotect:key=>key});
  assert.deepEqual(JSON.parse(await readFile(file,'utf8')),doc);assert.equal(s.describe(id).kind,'tts');assert.equal(await s.resolve(id),'old-cipher');
  const definitions=s.definitions(),video=definitions.video.find(p=>p.id===provider).workflows,audio=definitions.tts.find(p=>p.id===provider).workflows;
  assert.equal(video.length,27);assert.ok(video.every(x=>x.outputType==='video'));assert.deepEqual(audio.map(x=>x.id),['indextts2-v1']);
  assert.throws(()=>serviceSettings(s.get(id,'tts')),/WORKFLOW_REQUIRED/);await s.save({...old,kind:'tts'});assert.deepEqual(JSON.parse(await readFile(file,'utf8')).encrypted,doc.encrypted);
  for(const [kind,model] of [['video',video[0].id],['tts',audio[0].id]]){const card=await s.save({kind,provider,model,name:'new',apiKey:'fixture'});assert.ok(card.configured);assert.equal(await s.resolve(card.id),'enc:fixture');}
  await assert.rejects(s.save({...old,id:undefined}),/WORKFLOW_INVALID/);
});

test('legacy model hotwords become one dictionary across provider changes and reloads', async () => {
  const directory = await mkdtemp(join(tmpdir(),'assistant-dictionary-fixture-'));
  const file = join(directory,'settings.json');
  const read = async () => JSON.parse(await readFile(file,'utf8'));
  try {
    const legacy = {
      version:1, encrypted:{},
      settings:{asrHotwords:' Rabi \r\n ', speechProfiles:{asr:{
        volcengine:{asrHotwords:'ＲＡＢＩ\n专业词'}, 'volcengine::bigmodel':{asrHotwords:'工作流'},
      }}},
    };
    await writeFile(file,JSON.stringify(legacy));
    const store = await openSettingsStore(directory);
    assert.deepEqual(await read(),legacy);
    assert.equal(store.read().asrDictionary,'Rabi\n专业词\n工作流');
    await store.saveBatch([{asrMode:'volcengine'},{asrModel:'bigmodel-1.0'},{asrMode:'compatible'}]);
    const reopened = await openSettingsStore(directory);
    assert.equal(reopened.read().asrDictionary,'Rabi\n专业词\n工作流');
    assert.ok(!JSON.stringify(await read()).includes('asrHotwords'));
    await assert.rejects(reopened.save({asrDictionary:'x'.repeat(16385)}),/SETTINGS_INVALID/);
    assert.equal((await read()).settings.asrDictionary,'Rabi\n专业词\n工作流');
    await reopened.save({asrHotwords:'旧客户端写入'});
    assert.equal((await read()).settings.asrDictionary,'旧客户端写入');
    await reopened.save({asrDictionary:''});
    assert.equal((await openSettingsStore(directory)).read().asrDictionary,'');
  } finally { await rm(directory,{recursive:true,force:true}); }
});

test('preview does not write and batch commits all model choices once without partial invalid saves',async()=>{
  const directory=await mkdtemp(join(tmpdir(),'assistant-draft-fixture-'));
  try{
    const store=await openSettingsStore(directory),before=store.read();
    const patches=[{asrMode:'volcengine'},{asrRecognitionMode:'utterance',asrEnableAgeDetection:true},{asrModel:'bigmodel-1.0'},{asrModel:'bigmodel'}];
    const preview=store.preview(patches);
    assert.equal(preview.asrEnableAgeDetection,true);assert.equal(preview.asrRecognitionMode,'utterance');
    assert.deepEqual(store.read(),before);
    await assert.rejects(readFile(join(directory,'settings.json')),e=>e.code==='ENOENT');
    await store.saveBatch(patches);
    assert.deepEqual(store.read(),preview);
    const persisted=await readFile(join(directory,'settings.json'),'utf8');
    await assert.rejects(store.saveBatch([{asrEnableAgeDetection:false},{asrEndWindowSize:1}]),/SETTINGS_INVALID/);
    assert.equal(await readFile(join(directory,'settings.json'),'utf8'),persisted);
    for(const invalid of [null,{},[null],new Array(65).fill({}),[{speechProfiles:{}}]])assert.throws(()=>store.preview(invalid));
  }finally{await rm(directory,{recursive:true,force:true})}
});
test('queued credential save stays bound to original provider and survives reload without exposing plaintext',async()=>{
  const directory=await mkdtemp(join(tmpdir(),'assistant-secret-fixture-'));
  const protector={protect:async value=>Buffer.from(value).toString('base64'),unprotect:async value=>Buffer.from(value,'base64').toString()};
  try {
    const store=await openSettingsStore(directory,protector),endpoint=store.read().asrEndpoint;
    const pending=store.credentials.set('asr',endpoint,'fixture-asr-secret','compatible');
    await store.save({asrMode:'volcengine'});await pending;
    assert.equal(await store.credentials.resolve('asr',store.read().asrEndpoint,'volcengine'),undefined);
    assert.equal(await store.credentials.resolve('tts',store.read().ttsEndpoint,'compatible'),undefined);
    await store.save({asrMode:'compatible'});
    const next=await openSettingsStore(directory,protector);
    assert.equal(await next.credentials.resolve('asr',endpoint,'compatible'),'fixture-asr-secret');
    assert.ok(!(await readFile(join(directory,'settings.json'),'utf8')).includes('fixture-asr-secret'));
    assert.ok(!JSON.stringify(next.read()).includes('fixture-asr-secret'));
  } finally { await rm(directory,{recursive:true,force:true}); }
});
test('Windows DPAPI round trip persists no plaintext', {skip:process.platform!=='win32'}, async()=>{
  const directory=await mkdtemp(join(tmpdir(),'assistant-dpapi-fixture-'));
  try {
    const store=await openSettingsStore(directory),endpoint=store.read().llmEndpoint;
    await store.credentials.set('llm',endpoint,'fixture-only-not-an-api-key','compatible');
    const document=await readFile(join(directory,'settings.json'),'utf8');
    assert.ok(!document.includes('fixture-only-not-an-api-key'));
    const reloaded=await openSettingsStore(directory);
    assert.equal(await reloaded.credentials.resolve('llm',endpoint,'compatible'),'fixture-only-not-an-api-key');
  }finally{await rm(directory,{recursive:true,force:true})}
});

test('named model services preserve legacy credentials and isolate keys at the same API endpoint', async()=>{
  const directory=await mkdtemp(join(tmpdir(),'assistant-model-services-'));
  const protector={protect:async value=>Buffer.from(value).toString('base64'),unprotect:async value=>Buffer.from(value,'base64').toString()};
  const fixtureSecrets=Array.from({length:3},()=>`generated-test-value-${randomUUID()}`);
  const [legacySecret,firstSecret,secondSecret]=fixtureSecrets;
  try {
    const store=await openSettingsStore(directory,protector);
    const endpoint='https://voice.example.test/v1/chat/completions';
    await store.save({llmModel:'existing',llmEndpoint:endpoint});
    await store.credentials.set('llm',endpoint,legacySecret,'compatible');
    assert.equal(await store.modelServices.resolve('saved-llm'),legacySecret);
    const base={kind:'llm',provider:'compatible',endpoint,model:'example'};
    const [one,two]=await Promise.all([
      store.modelServices.save({...base,name:'First',apiKey:firstSecret}),
      store.modelServices.save({...base,name:'Second',apiKey:secondSecret}),
    ]);
    assert.notEqual(one.id,two.id);
    assert.equal(await store.modelServices.resolve(one.id),firstSecret);
    assert.equal(await store.modelServices.resolve(two.id),secondSecret);
    await store.modelServices.save({...one,name:'Renamed'});
    assert.equal(await store.modelServices.resolve(one.id),firstSecret);
    await store.modelServices.save({...one,endpoint:'https://new.example.test/v1/chat/completions'});
    assert.equal(await store.modelServices.resolve(one.id),undefined);
    const reopened=await openSettingsStore(directory,protector);
    assert.equal(await reopened.modelServices.resolve(two.id),secondSecret);
    assert.equal(await reopened.modelServices.resolve('saved-llm'),legacySecret);
    assert.deepEqual(Object.keys(reopened.modelServices.definitions()).sort(),['asr','image','llm','search','speaker','tts','video']);
    assert.doesNotMatch(JSON.stringify(reopened.modelServices.list()),/generated-test-value-/);
    assert.doesNotMatch(await readFile(join(directory,'settings.json'),'utf8'),/generated-test-value-/);
  }finally{await rm(directory,{recursive:true,force:true})}
});

const volcengine = {kind:'provider',provider:'volcengine',name:'火山引擎'};
async function providerStore(t) {
  const directory = await mkdtemp(join(tmpdir(),'assistant-provider-'));
  t.after(()=>rm(directory,{recursive:true,force:true}));
  const protector = {protect:async value=>Buffer.from(value).toString('base64'),unprotect:async value=>Buffer.from(value,'base64').toString()};
  const reopen = () => openSettingsStore(directory, protector);
  return {reopen, store:await reopen(), read:()=>readFile(join(directory,'settings.json'),'utf8')};
}

test('one provider save creates stable ASR/TTS bindings and one encrypted key; separate Ark override is reversible',async t=>{
  const {store,reopen,read}=await providerStore(t);
  const service=store.modelServices;
  const key='fixture-voice-'+randomUUID(), override='fixture-ark-'+randomUUID();
  const primary=await service.save({...volcengine,apiKey:key});
  const group=service.list().filter(row=>row.providerAccountId===primary.id);
  assert.deepEqual(group.map(row=>row.kind).sort(),['asr','tts']);
  const [ark]=service.arkConnections();
  assert.equal(primary.kind,'tts');
  assert.equal(ark.providerAccountId,primary.id);
  assert.ok(group.every(row=>row.configured && row.resourceId));
  assert.ok(primary.voice);
  assert.equal(Object.keys(JSON.parse(await read()).encrypted).length,1);
  for (const row of [...group,ark]) assert.equal(await service.resolve(row.id),key);
  const updated={...volcengine,id:primary.id,name:'测试账号'};
  await service.save({...updated,arkApiKey:override});
  const second=(await reopen()).modelServices;
  assert.equal(second.arkConnections()[0].arkCredential,'separate');
  assert.ok(second.list().filter(row=>row.providerAccountId===primary.id).every(row=>row.name===updated.name));
  const originalRevision=second.credentialRevision(ark.id);
  const rotated = randomUUID();
  await second.save({...updated,apiKey:rotated});
  assert.equal(await second.resolve(ark.id),override);
  assert.equal(second.credentialRevision(ark.id),originalRevision);
  for (const row of group) assert.equal(await second.resolve(row.id),rotated);
  await second.save({...updated,useSharedArkKey:true});
  const after=(await reopen()).modelServices;
  assert.equal(after.arkConnections()[0].id,ark.id);
  assert.equal(await after.resolve(ark.id),rotated);
  assert.equal(after.arkConnections()[0].providerAccountName,'测试账号');
  assert.equal(Object.keys(JSON.parse(await read()).encrypted).length,1);
  const publicData = (await read())+JSON.stringify(after.list())+JSON.stringify(after.arkConnections());
  for (const value of [key,override,rotated]) assert.ok(!publicData.includes(value));
});

test('speech selections reject incompatible public options and retain the last working pair', async t=>{
  const {store,reopen}=await providerStore(t);
  const service=store.modelServices;
  const key=randomUUID();
  const tts=await service.save({...volcengine,apiKey:key});
  const asr=service.list().find(row=>row.providerAccountId===tts.id&&row.kind==='asr');
  await assert.rejects(service.save({...tts,resourceId:'seed-tts-1.0-concurr'}),/SPEECH_RESOURCE_UNSUPPORTED/);
  await assert.rejects(service.save({...tts,voice:'---'}),/SPEECH_VOICE_UNSUPPORTED/);
  await assert.rejects(service.save({...tts,voice:'zh_male_lengkugege_emo_v2_mars_bigtts'}),/SPEECH_VOICE_UNSUPPORTED/);
  await assert.rejects(service.save({...asr,resourceId:tts.resourceId}),/SPEECH_RESOURCE_UNSUPPORTED/);
  await assert.rejects(service.save({...asr,recognitionMode:'utterance'}),/SPEECH_MODE_UNSUPPORTED/);
  const saved=(await reopen()).modelServices;
  assert.deepEqual(saved.describe(tts.id),tts);
  assert.deepEqual(saved.describe(asr.id),asr);
  assert.equal(await saved.resolve(tts.id),key);
  await saved.save({...tts,model:'seed-icl-2.0',resourceId:'enterprise-resource',voice:'customer-speaker'});
  assert.equal(saved.get(tts.id).voice,'customer-speaker');
});

test('only matching speech accounts can upgrade without retyping a key and retain the exact voice and recognition settings',async t=>{
  const {store,reopen,read}=await providerStore(t);
  const service=store.modelServices;
  const base={provider:'volcengine',name:'火山豆包',apiKey:randomUUID()};
  const tts=await service.save({...base,kind:'tts',model:'seed-icl-2.0',resourceId:'seed-icl-2.0',voice:'custom',
    endpoint:'wss://openspeech.bytedance.com/api/v3/tts/bidirection'});
  const asr=await service.save({...base,kind:'asr',model:'bigmodel',resourceId:'volc.seedasr.sauc.concurrent',recognitionMode:'utterance',
    endpoint:'wss://openspeech.bytedance.com/api/v3/sauc/bigmodel_nostream'});
  const changedMode=await service.save({...asr,recognitionMode:'twopass',endpoint:'wss://openspeech.bytedance.com/api/v3/sauc/bigmodel_async'});
  assert.equal(await service.resolve(changedMode.id),base.apiKey);
  const before=await read();
  const upgraded=(await reopen()).modelServices;
  assert.equal(upgraded.get(asr.id).providerAccountId,tts.id);
  assert.deepEqual(upgraded.arkConnections(),[]);
  assert.equal(await read(),before);
  await upgraded.save({...volcengine,id:tts.id});
  const restored=(await reopen()).modelServices;
  assert.equal(restored.get(asr.id).recognitionMode,'twopass');
  assert.equal(restored.get(tts.id).voice,'custom');
  assert.equal(restored.get(asr.id).resourceId,asr.resourceId);
  assert.equal(await restored.resolve(restored.arkConnections()[0].id),base.apiKey);
  assert.equal(restored.get(tts.id).providerAccountName,volcengine.name);
  const changed=await restored.save({...restored.get(tts.id),voice:'updated'});
  assert.equal(changed.voice,'updated');
  assert.equal(await restored.resolve(tts.id),base.apiKey);
});

test('official provider credentials stay scoped across accounts, protocol changes, foreign profiles and failed writes',async t=>{
  const {store,read}=await providerStore(t);
  const service=store.modelServices;
  const oldKey=randomUUID(),rotated=randomUUID();
  const one=await service.save({...volcengine,apiKey:oldKey});
  const two=await service.save({...volcengine,apiKey:randomUUID()});
  const [firstArk,secondArk]=service.arkConnections();
  const sib=service.list().find(row=>row.providerAccountId===one.id && row.kind==='asr');
  const gateway=await service.save({kind:'tts',provider:'volcengine',model:'seed-tts-2.0',voice:'custom',resourceId:'seed-tts-2.0',name:'Custom',endpoint:'wss://example.test/api/v3/tts/bidirection'});
  const before=await read();
  assert.equal(await service.resolve(gateway.id),undefined);
  assert.equal(gateway.providerAccountId,undefined);
  await assert.rejects(service.save({...volcengine,id:gateway.id}),/NOT_FOUND/);
  await assert.rejects(service.save({...volcengine,id:sib.id,apiKey:'other'}),/NOT_FOUND/);
  await assert.rejects(service.save({...volcengine,id:one.id,endpoint:'https://example.test'}),/INVALID/);
  await assert.rejects(service.save({...volcengine,id:one.id,arkApiKey:'test',useSharedArkKey:true}),/INVALID/);
  await assert.rejects(service.save({...volcengine,id:one.id,arkApiKey:rotated,name:'账号 '+rotated}),/INVALID/);
  await assert.rejects(service.save({...volcengine,id:one.id,apiKey:rotated,name:rotated}),/INVALID/);
  await assert.rejects(service.save({...volcengine,id:one.id,apiKey:'replacement'},()=>{throw Error('stale')}),/stale/);
  await assert.rejects(service.save({...one,endpoint:'wss://example.test/api/v3/tts/bidirection'}),/CONFIGURATION_REQUIRED/);
  await assert.rejects(service.save({...sib,apiKey:'other'}),/CONFIGURATION_REQUIRED/);
  await assert.rejects(service.save({kind:'llm',provider:'compatible',name:'bad',endpoint:'https://example.test/v1/chat/completions',model:'x',credentialProfileId:one.id}),/PROFILE/);
  await assert.rejects(service.save({kind:'llm',provider:'volcengine',name:'bad',endpoint:'https://example.test/v1/chat/completions',model:'x'}),/ENDPOINT/);
  await assert.rejects(service.save({...firstArk,model:'fake'}),/INVALID/);
  assert.equal(await read(),before);
  await service.save({...volcengine,id:two.id,apiKey:rotated});
  assert.equal(await service.resolve(firstArk.id),oldKey);
  assert.equal(await service.resolve(sib.id),oldKey);
  assert.equal(await service.resolve(secondArk.id),rotated);
});
