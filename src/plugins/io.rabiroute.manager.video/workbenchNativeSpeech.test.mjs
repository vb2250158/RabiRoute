import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { VideoProjects } from './projects.mjs';
import { WorkbenchRuns } from './workbenchRuns.mjs';
import { validateSpeechStep } from './workbenchGraph.mjs';

const access = {beforeMutation(){}, assert(){}, modelServicesAllowed:true};
const digest = data => createHash('sha256').update(data).digest('hex');
const product = (key, path) => ({key,path,root:'output',type:'file',required:true,freshness:'produced'});
const voice = {id:'speech',kind:'generate',config:{legacyCardId:'speech',mediaKind:'audio',deviceId:'',
  command:{model:'speech:tts:local-tts/test',voice:'speaker',speed:1.05,prompt:''}},
  requirements:[product('audio','voice/result.wav'),product('timing','voice/axis.json')]};
const media = {version:1,items:[{id:'speech',kind:'audio',title:'Voice',text:'',audioMode:'generate',audioComputeDeviceId:'',audioModel:'local-tts/test',audioParameters:{voice:'speaker',speed:1.05}}],drafts:[],active:''};
function zeroClip() {
  const wav = Buffer.alloc(9644);
  wav.write('RIFF');wav.writeUInt32LE(9636,4);wav.write('WAVEfmt ',8);wav.writeUInt32LE(16,16);
  wav.writeUInt16LE(1,20);wav.writeUInt16LE(1,22);wav.writeUInt32LE(48000,24);wav.writeUInt32LE(96000,28);
  wav.writeUInt16LE(2,32);wav.writeUInt16LE(16,34);wav.write('data',36);wav.writeUInt32LE(9600,40);
  return wav;
}
async function fixture(t) {
  const base = await fs.realpath(os.tmpdir());
  const root = await fs.mkdtemp(path.join(base,'native-speech-run-')), output = path.join(root,'output');
  t.after(async()=>{ assert.equal(path.dirname(root),base); await fs.rm(root,{recursive:true,force:true}); });
  await fs.mkdir(output);
  const requests = [], model = {id:'local-tts/test',capability:'tts',enabled:true,installed:true,available:true};
  const speech = {assertCurrent(){},async invokeOnComputeTarget(id, fn){assert.equal(id,'');return fn();},
    speechRuntimeControl:{async ensureReady(guard){guard();}},speechControl:{async models(){return [model];},
      async synthesize(req,guard,signal){guard();signal.throwIfAborted();requests.push(req);return {status:200,body:zeroClip()};}}};
  const runtime = {stateRoot:root,workbenchRuntimeRoot:path.join(root,'runs'),machineId:'local',generation:'fixture',workbenchSpeech:speech,
    workbenchBindings:async()=>({workspaces:{test:{roots:{output,runtime:root,materials:root},tools:{}}}}),
    launchWorkbenchProcess(){throw new Error('unexpected process');}};
  const projects = new VideoProjects(runtime), p = await projects.createProjectV2({id:randomUUID()}), c = p.defaultCanvasId;
  const owner = new WorkbenchRuns(runtime,projects,{jobs:new Map()},()=>{});
  t.after(()=>owner.close());
  await projects.saveMediaEditor(p.id,c,{revision:0,value:structuredClone(media)});
  const read = ()=>projects.readCanvas(p.id,c);
  async function save(nodes,mediaLinks=[]) {
    return projects.saveCanvas(p.id,c,{...await read(),workspaceBindingKey:'test',graph:{nodes,edges:[],groups:[]},mediaLinks});
  }
  async function start(opts={},permission=access) {return owner.start(p.id,c,{id:randomUUID(),revision:(await read()).revision,...opts},permission);}
  async function finish(run) {await owner.flights.get(run.id);return owner.read(run.id);}
  async function edit(value) {return projects.saveMediaEditor(p.id,c,{revision:(await read()).revision,value});}
  return {root,output,owner,model,speech,requests,save,start,finish,edit,read};
}

test('a saved audio card consumes only the verified current file and publishes both products on identical reruns',async t=>{
  const f=await fixture(t);
  const text = {id:'lines',kind:'agent',config:{textOutput:true,apiModelId:'fixture',textPrompt:'test'},requirements:[product('lines','text/lines.json')]};
  const node = structuredClone(voice); node.inputs=[{producerNodeId:'lines',artifactKey:'lines'}];node.config.command.inputFormat='segments';
  const lines = {segments:[{id:'a',text:'alpha',pauseAfterMs:125},{id:'b',text:'beta',pauseAfterMs:0}]};
  f.owner.modelServices={revision:async()=> 'r1',generate:async()=>JSON.stringify(lines)};
  await f.save([text,node]);
  for(const n of [0,2,1]) {
    if(n===1) lines.segments[1].text='gamma';
    const run=await f.finish(await f.start()), a=run.attempts.speech;
    assert.equal(run.state,'succeeded',JSON.stringify([run.reason,run.attempts.lines.reason,a.reason]));
    assert.equal(a.receipt.cacheHits,n);assert.equal(a.artifacts.length,2);
    const axis=JSON.parse(await fs.readFile(path.join(f.output,'voice/axis.json'),'utf8'));
    assert.equal(axis.audioSha256,digest(await fs.readFile(path.join(f.output,'voice/result.wav'))));
    assert.equal(axis.promptSha256,digest((await fs.readFile(path.join(f.output,'text/lines.json'),'utf8')).trim()));
    assert.deepEqual(axis.segments.map(s=>s.id),['a','b']);
    for(const written of a.receipt.writes) assert.equal(written.attemptId,a.id);
  }
  assert.deepEqual(f.requests.map(r=>r.input),['alpha','beta','gamma']);
  assert.ok(f.requests.every(r=>r.play===false && r.model===f.model.id && r.speed===1.05 && r.voice==='speaker'));
});

test('editing an audio card preserves live search and text links, and updates local settings',async t=>{
  const f=await fixture(t);
  const links=[{from:'search',to:'writer'},{from:'writer',to:'speech'}];
  const writer={id:'writer',kind:'agent',config:{apiModelId:'fixture',textOutput:true,textPrompt:'test'}};
  await f.save([{id:'search',kind:'web-search',config:{query:'fixture'}},writer,voice],links);
  const next=structuredClone(media); Object.assign(next.items[0].audioParameters,{voice:'speaker2',speed:1.2,language:'en',instructions:'calm'});
  await f.edit(next); assert.deepEqual((await f.read()).mediaLinks,links);
  f.owner.modelServices={async selectSearch(){return {id:'search',kind:'llm',model:'fixture'};},
    async search(){return {provider:'fixture',model:'fixture',sources:[{title:'fixture',url:'https://example.org/test',snippet:'unique-marker'}]};},
    revision:async()=> 'r1',generate:async({input})=>{assert.match(input,/unique-marker/);return 'new text';}};
  const run=await f.finish(await f.start());
  assert.equal(run.state,'succeeded',JSON.stringify(run.attempts));
  assert.equal(f.requests[0].input,'new text'); assert.equal(f.requests[0].voice,'speaker2');assert.equal(f.requests[0].speed,1.2);
  next.items[0].audioComputeDeviceId='remote';await assert.rejects(f.edit(next));
});

test('speech rejects a missing grant, a shared request, and an unavailable model without fallback',async t=>{
  const f=await fixture(t), node=structuredClone(voice);node.config.command.prompt='fixture';await f.save([node]);
  await assert.rejects(f.start({}, {...access,modelServicesAllowed:false}),{status:403});
  await assert.rejects(f.start({}, {...access,modelSharing:()=>true}),{status:403});
  f.model.available=false;
  const run=await f.finish(await f.start());assert.equal(run.attempts.speech.state,'failed');assert.equal(f.requests.length,0);
  assert.deepEqual(await fs.readdir(f.output),[]);
});

test('cancellation aborts the local request and does not publish a file', {timeout:10000},async t=>{
  const f=await fixture(t), node=structuredClone(voice), pending=Promise.withResolvers();node.config.command.prompt='fixture';await f.save([node]);
  f.speech.speechControl.synthesize=(_,guard,signal)=>new Promise((resolve,reject)=>{
    signal.addEventListener('abort',()=>reject(signal.reason),{once:true});pending.resolve();
  });
  const run=await f.start();await pending.promise;await f.owner.cancel(run.id,access);const out=await f.finish(run);
  assert.equal(out.attempts.speech.state,'cancelled');assert.equal(f.owner.modelRequests.size,0);assert.deepEqual(await fs.readdir(f.output),[]);
});

test('an audio output cannot write through a linked directory',async t=>{
  const f=await fixture(t),node=structuredClone(voice);node.config.command.prompt='fixture';await f.save([node]);
  const outside=path.join(f.root,'outside');await fs.mkdir(outside);await fs.symlink(outside,path.join(f.output,'voice'),'junction');
  const run=await f.finish(await f.start());assert.notEqual(run.attempts.speech.state,'succeeded');assert.deepEqual(await fs.readdir(outside),[]);
});

test('invalid audio settings, output paths and model types are rejected before use',()=>{
  for (const change of [n=>n.config.deviceId='remote',n=>n.config.command.model='api:remote',n=>n.config.command.voice='../voice',n=>n.config.command.speed=Infinity,
    n=>n.config.command.play=true,n=>n.config.command.routeId='unexpected',
    n=>n.requirements[0].root='project',n=>n.requirements[0].path='../escape.wav',n=>n.requirements[1].required=false,n=>n.config.itemList={}]) {
    const node=structuredClone(voice);change(node);assert.throws(()=>validateSpeechStep(node));
  }
});
