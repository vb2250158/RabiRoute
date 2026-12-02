import test from 'node:test';
import assert from 'node:assert/strict';
import {createVideoModelService} from './src/video-model-service.mjs';

test('video owner lists only runnable rows, resolves a key only for matching saved IDs', async()=>{
  const row={id:'saved-id',kind:'video',provider:'autodl-comfyui',model:'minimax_h3_lightx2v_no_pic',name:'Video',configured:true,privateMetadata:'hidden'};
  const rows=[row,...[{configured:false},{provider:'http-api'},{kind:'llm'},{model:'unknown'},{model:'indextts2-v1'},{kind:'tts',model:'indextts2-v1'}].map((patch,i)=>({...row,...patch,id:String(i)}))];
  const resolved=[];
  const service=createVideoModelService(async()=>({modelServices:{list:()=>rows,describe:id=>rows.find(item=>item.id===id),resolve:id=>{resolved.push(id);return 'fixture';}}}),()=>{});
  const expected={id:row.id,name:row.name,model:row.model,providerType:row.provider};
  assert.deepEqual(await service.listModels(),[expected]);
  for(const id of [...rows.slice(1).map(item=>item.id),row.model])assert.equal(await service.resolveModel(id),null);
  assert.deepEqual(resolved,[]);
  assert.deepEqual(await service.resolveModel(row.id),{...expected,apiKey:'fixture'});
  assert.deepEqual(resolved,[row.id]);
});
