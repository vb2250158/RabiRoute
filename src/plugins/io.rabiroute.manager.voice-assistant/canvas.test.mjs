import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createVoiceAssistantOwner} from './src/runtime.mjs';

test('Rabi PC native plugin registers canvas, restores it within its persona and forwards it to the desktop presenter',async()=>{
 const stateRoot=await mkdtemp(join(tmpdir(),'rabi-pc-canvas-')),abort=new AbortController(),presentations=[];let modelStep=0,owner;
 const document={title:'PC fixture',nodes:[{kind:'rect',x:20,y:20,width:900,height:450,text:'Shared canvas'}]};
 const operations={async call(id,input){return{ok:true,data:{code:0,data:id==='manager.roles.list'?{roles:[{roleId:'A',title:'Persona A'}],nextCursor:null}:id==='manager.personas.resources.reference.read'?{document:'Persona A',personaConfig:{}}:{}}}},async describe(id){return{operation:{id,contract:{transport:'http',method:'GET',effects:{mode:'read'},request:{body:{kind:'none'}}}}}}};
 const args={identity:{applicationGenerationId:'fixture',managerInstanceId:'fixture-manager',activationId:'fixture-activation'},stateRoot,signal:abort.signal,publish(){},speech:{speechControl:{personas:()=>[],models:async()=>[]}},clientFactory:async()=>({operations,close:async()=>{}}),modelCatalog:async()=>[{id:'fixture',label:'fixture',isDefault:true}],
  hostOptions:{electronExecutable:process.execPath},
  deviceFactory:async()=>({configurePresenter:async()=>({visible:false}),present:async value=>{presentations.push(structuredClone(value));return true},close:async()=>{}}),
  createModel:()=>({async prompt(input){const value=JSON.parse(input[0].content);return modelStep++===0?JSON.stringify({protocol:value.protocol,requestId:value.requestId,kind:'tool',name:'assistant_canvas',arguments:{action:'show',persistent:true,document}}):'Drawn.'},destroy(){}})};
 try{
  owner=await createVoiceAssistantOwner(args);
  const sessionId=(await owner.state('mobile')).sessionId;
  await owner.command({action:'mobile-voice-submit',sessionId,requestId:'557adfdc-cd68-4bef-987f-aa91957609ce',text:'Draw the shared rectangle.'});
  for(let i=0;i<100&&(await owner.state()).context.busy;i++)await new Promise(resolve=>setTimeout(resolve,5));
  assert.equal((await owner.state()).canvas.document.title,'PC fixture');assert.equal((await owner.state()).canvas.visible,true);
  assert.ok((await owner.messages()).some(message=>message.canvas?.document.title==='PC fixture'));
  const mobile=await owner.messages('mobile');
  assert.equal(mobile.sessionId,sessionId);
  assert.deepEqual(mobile.canvas,(await owner.state()).canvas);
  assert.deepEqual(mobile.messages.find(message=>message.canvas)?.canvas.document,mobile.canvas.document);
  await assert.rejects(owner.command({action:'canvas-close',sessionId:'stale-session',revision:mobile.canvas.revision}),/ASSISTANT_CONTEXT_CHANGED/);
  await assert.rejects(owner.command({action:'canvas-close',sessionId,revision:mobile.canvas.revision-1}),/ASSISTANT_CANVAS_CHANGED/);
  await owner.command({action:'host-settings',patch:{personaId:'A'}});assert.equal((await owner.state()).canvas.visible,false);
  await owner.command({action:'host-settings',patch:{personaId:''}});assert.equal((await owner.state()).canvas.visible,true);
  for(let i=0;i<100&&!presentations.some(value=>value.canvas?.document?.title==='PC fixture');i++)await new Promise(resolve=>setTimeout(resolve,5));
  assert.ok(presentations.some(value=>value.canvas?.document?.title==='PC fixture'));
  const current=await owner.messages('mobile');
  const closed=await owner.command({action:'canvas-close',sessionId:current.sessionId,revision:current.canvas.revision});
  assert.equal(closed.visible,false);
  assert.deepEqual((await owner.messages('mobile')).canvas,closed);
  assert.ok((await owner.messages('mobile')).messages.some(message=>message.canvas?.document.title==='PC fixture'));
 }finally{await owner?.dispose();await rm(stateRoot,{recursive:true,force:true})}
});
