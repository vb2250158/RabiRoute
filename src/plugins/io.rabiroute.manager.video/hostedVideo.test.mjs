import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { VideoService } from './service.mjs';
const catalog=JSON.parse(await fs.readFile(new URL('./catalog.json',import.meta.url)));
const input={model:'api:example',prompt:'rain',duration:1,resolution:'480p竖'}, options={modelServicesAllowed:true};
for(const scenario of ['ambiguous','recovery','failed','success','transient']) test(`hosted workflow: ${scenario}`,async t=>{
  const stateRoot=await fs.mkdtemp(path.join(os.tmpdir(),'video-hosted-'));
  t.after(()=>fs.rm(stateRoot,{recursive:true,force:true}));
  let posts=0,queries=0;
  const service=new VideoService({stateRoot,stop:async()=>assert.fail('unexpected local stop')},catalog,()=>{});
  service.pump=()=>{};
  service.videoModels={listModels:()=>[{id:'example',model:'minimax_h3_lightx2v_no_pic'}],resolveModel:()=>({providerType:'autodl-comfyui',model:'minimax_h3_lightx2v_no_pic',apiKey:'fake-secret'})};
  service.hostedTransport={submitAutodlWorkflow:async()=>{posts++;if(scenario==='ambiguous')throw Error('fake-secret');return 'task';},queryAutodlWorkflow:async({taskId})=>{assert.equal(taskId,'task');queries++;if(scenario==='transient' && queries===1)throw Error('AutoDL API HTTP 503');return scenario==='failed'?{status:'FAILED'}:{status:'SUCCESS',outputUrl:'preview',outputs:[{type:'image',fileType:'png',url:'preview'},{type:'audio',fileType:'wav',url:'audio'},{type:'video',fileType:'mp4',url:'signed-url'}]};},downloadAutodlOutput:({destination,outputUrl,fileType})=>{assert.equal(outputUrl,'signed-url');assert.equal(fileType,'mp4');return fs.writeFile(destination,Buffer.from('0000ftypisom'));}};
  await service.initialize();
  await assert.rejects(service.submit(input,'hosted-attempt-00'),e=>e.status===403);
  const job=await service.submit(input,'hosted-attempt-00',undefined,options);
  assert.equal(Object.hasOwn(job,'parameters'),false);
  assert.equal(Object.hasOwn(JSON.parse(await fs.readFile(path.join(stateRoot,'jobs',job.id+'.json'))),'parameters'),false);
  if(scenario==='recovery') {Object.assign(service.jobs.get(job.id),{status:'running',hostedSubmitted:true,providerJobId:'task'});await service.save(service.jobs.get(job.id));await service.initialize();}
  await service.runQueue();
  const replay=await service.submit(input,'hosted-attempt-00',undefined,options);
  assert.equal(replay.id,job.id);assert.equal(posts,scenario==='recovery'?0:1);assert.equal(queries,scenario==='ambiguous'?0:scenario==='transient'?2:1);
  assert.equal(replay.status,['failed','ambiguous'].includes(scenario)?'failed':'succeeded');
  if(replay.status==='succeeded')assert.equal((await fs.readFile(await service.outputPath(service.jobs.get(job.id)))).length,12);
  assert.doesNotMatch(await fs.readFile(path.join(stateRoot,'jobs',job.id+'.json'),'utf8'),/fake-secret|signed-url/);
});
