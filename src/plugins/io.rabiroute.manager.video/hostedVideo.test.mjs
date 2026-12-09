import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import pngjs from 'pngjs';
import { VideoService } from './service.mjs';
import { VideoAssets } from './assets.mjs';
import { hostedCommand } from './hostedVideo.mjs';
import { validateHostedVideoNodes } from './workbenchGraph.mjs';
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

test('AutoDL first/last frame accepts canvas assets and external PNG with one staged payload', async t => {
  const stateRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'autodl-input-test-'));
  t.after(() => fs.rm(stateRoot, { recursive: true, force: true }));
  const workflowId = 'minimax_h3_lightx2v';
  const image = new pngjs.PNG({width:1, height:1});
  image.data.fill(255);
  const png = pngjs.PNG.sync.write(image).toString('base64');
  const relayUrl = 'https://relay.example/api/rabilink/model-inputs/' + 'a'.repeat(64) + '.png';
  let stages = 0, posts = 0;
  const runtime = {stateRoot, async stageModelInput(file, mime) {
    stages++;
    assert.equal(mime, 'image/png');
    assert.equal((await fs.readFile(file)).toString('base64'), png);
    return relayUrl;
  }};
  const service = new VideoService(runtime, catalog, () => {});
  service.pump = () => {};
  service.assets = new VideoAssets(runtime);
  service.computeAssets = new VideoAssets({ ...runtime, stateRoot: path.join(stateRoot, 'compute') });
  const models = [{id: 'example', model: workflowId}];
  service.videoModels = {listModels: () => models, resolveModel: () => ({providerType:'autodl-comfyui',model:workflowId,apiKey:'fake'})};
  service.hostedTransport = {
    async submitAutodlWorkflow({inputs}) {
      posts++;
      assert.equal(inputs.first_frame, relayUrl);
      assert.equal(inputs.last_frame, relayUrl);
      return 'task';
    },
    async queryAutodlWorkflow() { return {status:'SUCCESS', outputUrl:'fixture'}; },
    async downloadAutodlOutput({destination}) { await fs.writeFile(destination, '0000ftypisom'); },
  };
  await service.initialize();
  const key = 'test-scoped-key';
  const external = {...options, computeOnly:true, externalModelKeyId:key};
  const inline = {model:'api:example',workflowId,parameters:{prompt:'rain',first_frame:png,last_frame:png}};
  const receipt = await service.submit(inline, 'inline-first-last', undefined, external);
  assert.equal((await service.submit(inline, 'inline-first-last', undefined, external)).id, receipt.id);
  const original = service.jobs.get(receipt.id);
  assert.equal(original.references.length, 1);
  assert.equal(original.parameters.first_frame.assetId, original.parameters.last_frame.assetId);
  const scoped = {...inline, parameters: original.parameters};
  await assert.rejects(service.submit(scoped, 'other-model-key', undefined, {...external, externalModelKeyId:'other'}), e => e.status === 404);
  const canvasAsset = await service.assets.uploadPng(png);
  const frameNode = {id:'source', kind:'asset', config:{mediaKind:'image', assetId:canvasAsset.id}};
  const videoNode = {id:'target', kind:'generate', config:{command:{...inline, parameters:{prompt:'rain'}}}};
  const mediaLinks = ['first_frame', 'last_frame'].map(parameter => ({from:'source',to:'target',parameter}));
  const rules = new Map([[workflowId, {first_frame:{type:'image'},last_frame:{type:'image'}}]]);
  validateHostedVideoNodes([videoNode], models, hostedCommand, {graph:{nodes:[frameNode,videoNode]},mediaLinks}, rules);
  assert.deepEqual(videoNode.config.command.parameters.first_frame, {assetId:canvasAsset.id});
  const canvas = await service.submit(videoNode.config.command, 'canvas-first-last', undefined, options);
  await service.runQueue();
  assert.equal(posts, 2);
  assert.equal(stages, 2);
  assert.equal(service.jobs.get(receipt.id).status, 'succeeded');
  assert.equal(service.jobs.get(canvas.id).status, 'succeeded');
  const saved = await fs.readFile(path.join(stateRoot,'compute','jobs',receipt.id+'.json'),'utf8');
  assert.doesNotMatch(saved, /iVBOR|relay\.example/);
  runtime.alive = () => true;
  service.online = true;
  service.frameAdaptationAvailable = true;
  const local = {model:'minimax-h3-fl2va', prompt:'rain', firstFrame:{assetId:original.references[0]}};
  const localReceipt = await service.submit(local, 'local-from-same-asset', undefined, external);
  assert.equal(service.jobs.get(localReceipt.id).firstFrame, png);
  assert.equal((await service.submit(local, 'local-from-same-asset', undefined, external)).id, localReceipt.id);
});
