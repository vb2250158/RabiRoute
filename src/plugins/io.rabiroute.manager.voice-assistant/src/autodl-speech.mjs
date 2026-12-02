import {mkdir,readFile,writeFile,stat,mkdtemp,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
import {setTimeout as wait} from 'node:timers/promises';
import catalog from '../../../../packages/autodl-workflows/catalog.json' with {type:'json'};
import {validateAutodlInputs} from '../../../../packages/autodl-workflows/validate.mjs';
import * as transport from '../../../../packages/autodl-workflows/transport.mjs';
import {mobileTtsAudioLimit} from './mobile-tts.mjs';

const workflowId='indextts2-v1';
export function readableWave(b){
  if(b.length<44||b.toString('latin1',0,4)!=='RIFF'||b.toString('latin1',8,12)!=='WAVE'||b.readUInt32LE(4)!==b.length-8)return false;
  let align=0,dataSize=0,p=12;
  while(p+8<=b.length){const name=b.toString('latin1',p,p+4),n=b.readUInt32LE(p+4);p+=8;if(n>b.length-p)return false;
    if(name==='fmt '){if(n<16||align)return false;const format=b.readUInt16LE(p),channels=b.readUInt16LE(p+2),rate=b.readUInt32LE(p+4),bits=b.readUInt16LE(p+14);align=b.readUInt16LE(p+12);if(!channels||!rate||!align||!(format===1?[8,16,24,32]:format===3?[32,64]:[]).includes(bits)||align!==channels*bits/8||b.readUInt32LE(p+8)!==rate*align)return false;}
    if(name==='data'){if(!align||!n||n%align)return false;dataSize+=n;}p+=n+(n%2);
  }return p===b.length&&dataSize>0;
}
export async function runAutodlSpeech({request,store,directory,signal,guard,api=transport,pollMs=2000}){
  const {model,requestId,parameters}=request;
  if(request.workflowId!==workflowId||typeof model!=='string'||!model.startsWith('api:')||typeof requestId!=='string'||!/^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i.test(requestId))throw Error('MODEL_SERVICE_TTS_INPUT_INVALID');
  const id=model.slice(4),row=store.describe(id);
  if(!row?.configured||row.model!==workflowId||row.provider!=='autodl-comfyui')throw Error('MODEL_SERVICE_TTS_UNAVAILABLE');
  const inputs=validateAutodlInputs(catalog.find(x=>x.id===workflowId),parameters);
  for(const url of [inputs.prompt_simple,inputs.emo_ref_audio])if(url&&new URL(url).protocol!=='https:')throw Error('MODEL_SERVICE_REFERENCE_HTTPS_REQUIRED');
  const fingerprint=createHash('sha256').update(JSON.stringify([model,workflowId,Object.entries(inputs).sort(([a],[b])=>a.localeCompare(b))])).digest('hex');
  const check=()=>{guard();signal.throwIfAborted();if(JSON.stringify(store.describe(id))!==JSON.stringify(row))throw Error('MODEL_SERVICE_CONNECTION_CHANGED');};
  const token=await store.resolve(id);check();if(!token)throw Error('MODEL_SERVICE_TTS_UNAVAILABLE');
  await mkdir(directory,{recursive:true});const receipt=join(directory,requestId.toLowerCase());let fresh=true;
  if(request.resumeOnly===true)fresh=false;
  else try{await mkdir(receipt);}catch(e){if(e.code!=='EEXIST')throw e;fresh=false;}
  let taskId;
  if(fresh){
    await writeFile(join(receipt,'input.sha256'),fingerprint);check();
    taskId=await api.submitAutodlWorkflow({workflowId,inputs,token,signal});
    await writeFile(join(receipt,'task'),taskId,{flag:'wx'});
  }else{
    if(await readFile(join(receipt,'input.sha256'),'utf8').catch(()=>null)!==fingerprint)throw Error('MODEL_SERVICE_REQUEST_ID_CONFLICT');
    taskId=await readFile(join(receipt,'task'),'utf8').catch(()=>null);if(!taskId)throw Error('MODEL_SERVICE_SUBMISSION_UNCONFIRMED');
  }
  let retries=0;
  for(;;){check();let result;try{result=await api.queryAutodlWorkflow({taskId,token,signal});}catch(error){check();const transient=error?.name==='TimeoutError'||error?.message==='fetch failed'||/^AutoDL API HTTP (408|429|500|502|503|504)$/.test(error?.message);if(!transient||retries>=2)throw error;await wait(pollMs*++retries,undefined,{signal});continue;}
    if(result.status==='FAILED')throw Error('MODEL_SERVICE_TTS_FAILED');
    if(result.status==='SUCCESS'){
      const audio=result.outputs?.find(o=>o.type==='audio'&&o.fileType==='wav');if(!audio)throw Error('MODEL_SERVICE_TTS_AUDIO_INVALID');
      const tmp=await mkdtemp(join(directory,'wave-')),destination=join(tmp,'audio.wav');
      try{await api.downloadAutodlOutput({outputUrl:audio.url,destination,fileType:'wav',maxBytes:mobileTtsAudioLimit,signal});check();const {size}=await stat(destination);if(size<44||size>mobileTtsAudioLimit)throw Error('MODEL_SERVICE_TTS_AUDIO_INVALID');const wav=await readFile(destination);if(!readableWave(wav))throw Error('MODEL_SERVICE_TTS_AUDIO_INVALID');return wav;}finally{await rm(tmp,{recursive:true,force:true});}
    }
    await wait(pollMs,undefined,{signal});
  }
}
