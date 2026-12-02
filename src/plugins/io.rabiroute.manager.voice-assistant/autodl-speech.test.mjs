import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {runAutodlSpeech} from './src/autodl-speech.mjs';

test('cloud voice returns WAV; repeat reads same remote task, changed inputs rejected',async t=>{
  const directory=await mkdtemp(join(tmpdir(),'speech-fixture-'));t.after(()=>rm(directory,{recursive:true,force:true}));
  const workflowId='indextts2-v1',request={model:'api:test',requestId:'12345678-1234-1234-1234-123456789abc',workflowId,parameters:{prompt_text:'测试',prompt_simple:'https://example.org/ref.wav',emo_control_method:'与音色参考音频相同'}};
  let submits=0,queries=0;const wav=Buffer.alloc(46);wav.write('RIFF');wav.writeUInt32LE(38,4);wav.write('WAVEfmt ',8);wav.writeUInt32LE(16,16);wav.writeUInt16LE(1,20);wav.writeUInt16LE(1,22);wav.writeUInt32LE(16000,24);wav.writeUInt32LE(32000,28);wav.writeUInt16LE(2,32);wav.writeUInt16LE(16,34);wav.write('data',36);wav.writeUInt32LE(2,40);wav.writeInt16LE(1234,44);
  const args={directory,request,signal:new AbortController().signal,guard(){},store:{describe:()=>({provider:'autodl-comfyui',model:workflowId,configured:true}),resolve:()=> 'fixture'},api:{submitAutodlWorkflow:async()=>{submits++;return 'fixture-task';},queryAutodlWorkflow:async()=>{if(++queries<=2)throw Error('AutoDL API HTTP 503');return {status:'SUCCESS',outputs:[{type:'audio',fileType:'wav',url:'https://example.org/out.wav'}]};},downloadAutodlOutput:({destination})=>writeFile(destination,wav)}};
  request.resumeOnly=true;await assert.rejects(runAutodlSpeech(args),/CONFLICT/);assert.equal(submits,0);
  request.resumeOnly=false;assert.deepEqual(await runAutodlSpeech(args),wav);request.resumeOnly=true;assert.deepEqual(await runAutodlSpeech(args),wav);request.parameters.prompt_text='变更';await assert.rejects(runAutodlSpeech(args),/CONFLICT/);assert.equal(submits,1);
  request.parameters.prompt_simple='file:///local.wav';await assert.rejects(runAutodlSpeech(args),/prompt_simple/);assert.equal(submits,1);
});
