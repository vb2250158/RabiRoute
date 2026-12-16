import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {mkdtemp,rm} from 'node:fs/promises';
import {setTimeout as delay} from 'node:timers/promises';
import {WebSocketServer} from 'ws';
import {createChatModel} from '@rabilink/desktop-voice-service/chat-model';
import {createVoiceAssistantOwner} from './src/runtime.mjs';
import {createVoiceAssistantAgent} from './src/agent-endpoint.mjs';
import {toRealtimePcm} from '../../../packages/desktop-voice-service/src/realtime-service.mjs';
import {realtimeEndpoint} from '../../../apps/desktop-assistant/src/voice-modes.mjs';

async function until(check){
  for(let n=0;n<300;n++){if(await check())return;await delay(15)}
  assert.fail('Expected a mode event');
}
async function fixture(t,extra={}){
  const root=await mkdtemp(join(tmpdir(),'rabi-voice-mode-'));
  const inputs=[];
  const sdk={async call(id,input){
    return {ok:true,data:{code:0,data:id==='manager.roles.list'?{roles:[{roleId:'A',title:'星河'},{roleId:'B',title:'山月'}],nextCursor:null}:
      id==='manager.personas.resources.reference.read'?{document:'角色正文 '+input.pathParams.roleId,personaConfig:{}}:{}}};
  }};
  sdk.describe=async id=>({operation:{id,contract:{transport:'http',method:'GET',effects:{mode:'read'},request:{body:{kind:'none'}}}}});
  sdk.invokeOperation=async()=>({ok:true,statusCode:200,body:'{}'});
  sdk.openOperation=async()=>({});
  const create=()=>createVoiceAssistantOwner({
    identity:{applicationGenerationId:'app',managerInstanceId:'manager',activationId:'fixture'},
    stateRoot:root,publish(){},signal:new AbortController().signal,clientFactory:async()=>({operations:sdk,close:async()=>{}}),
    speech:{speechControl:{personas:()=>[],models:async()=>[]}},
    modelCatalog:async()=>[{id:'fixture',isDefault:true}],
    createModel:options=>createChatModel({...options,provider:'compatible',endpoint:'https://fixture.invalid/v1/chat/completions',
      resolveCredential:async()=>undefined,fetcher:async(_url,init)=>{
        inputs.push(JSON.parse(init.body));
        return new Response('data: '+JSON.stringify({choices:[{delta:{content:'已完成。'}}]})+'\n\ndata: [DONE]\n\n');
      }}),...extra,
  });
  let owner=await create();
  t.after(async()=>{await owner.dispose();await rm(root,{recursive:true,force:true})});
  const {sessionId}=await owner.state();
  await assert.rejects(owner.command({action:'voice-mode',sessionId,mode:'agent'}),/ASSISTANT_PERSONA_UNAVAILABLE/);
  await owner.command({action:'host-settings',patch:{personaId:'A'}});
  return {inputs,get owner(){return owner},
    async reopen(){await owner.dispose();owner=await create()},
    async mode(mode,options={}){
      const {sessionId}=await owner.state();
      return owner.command({action:'voice-mode',mode,sessionId,...options});
    },
  };
}

test('PCM conversion keeps the 3:2 rate and exact continuity across arbitrary byte splits',()=>{
  const source=Buffer.alloc(32000);
  for(let i=0;i<16000;i++)source.writeInt16LE(Math.round(32767*Math.sin(i/31)),i*2);
  const once=toRealtimePcm()(source);
  assert.equal(once.length,48000);
  const convert=toRealtimePcm();
  const parts=[];
  for(let i=0;i<source.length;i+=137)parts.push(convert(source.subarray(i,i+137)));
  assert.deepEqual(Buffer.concat(parts),once);
});
test('realtime credentials are restricted to the selected endpoint',()=>{
  assert.equal(realtimeEndpoint('wss://example.org/v1/realtime'),'wss://example.org/v1/realtime');
  for(const bad of ['ws://outside.invalid/','wss://a:b@outside.invalid','wss://outside.invalid/?key=secret','https://outside.invalid/'])
    assert.throws(()=>realtimeEndpoint(bad),/ENDPOINT_INVALID/);
});

test('same persona has an independent resumable Agent history while mobile stays in delivery', {timeout:45000}, async t=>{
  const data=await fixture(t);
  const {owner}=data;
  const initial=await owner.state();
  assert.equal(initial.desktopModes.mode,'delivery');
  const first=await data.mode('agent');
  assert.notEqual(first.sessionId,initial.sessionId);
  assert.equal((await owner.state('mobile')).sessionId,initial.sessionId);
  await assert.rejects(owner.command({action:'voice-mode',mode:'delivery',sessionId:initial.sessionId}),/CONTEXT_CHANGED/);
  await owner.command({action:'voice-mode-settings',sessionId:first.sessionId,mode:'agent',patch:{tools:false}});
  await owner.command({action:'text',sessionId:first.sessionId,requestId:'agent-check',text:'第一件事'});
  await until(async()=>!(await owner.state()).activity.pending);
  assert.ok(JSON.stringify(data.inputs[0]).includes('角色正文 A'));
  assert.equal((await owner.messages()).find(row=>row.role==='assistant')?.text,'已完成。');
  assert.equal((await owner.messages('mobile')).messages.length,0);
  await owner.command({action:'mobile-text-submit',sessionId:initial.sessionId,requestId:'01234567-1234-1234-1234-0123456789ab',text:'手机投递'});
  await until(async()=>!(await owner.state()).activity.pending);
  assert.equal((await owner.messages('mobile')).messages[0].text,'手机投递');
  assert.equal((await owner.messages('mobile')).messages.find(row=>row.role==='assistant')?.text,'已完成。');
  assert.ok(!JSON.stringify(data.inputs[0]).includes('rabi_call'));
  assert.ok(JSON.stringify(data.inputs[1]).includes('rabi_call'));
  assert.equal((await owner.messages())[0].text,'第一件事');
  const adapter=createVoiceAssistantAgent(owner,{applicationGenerationId:'a',managerInstanceId:'m',activationId:'t'},()=>{},'local');
  const request=body=>adapter.operations['threads.request']({request:{agentAdapter:'voice-assistant',...body}});
  const listed=await request({action:'list',limit:1});
  assert.equal(listed.data.threads[0].id,initial.sessionId);
  assert.equal(listed.data.nextOffset,1);
  assert.equal((await request({action:'list',offset:1})).data.threads[0].id,first.sessionId);
  assert.equal((await request({action:'read',threadId:initial.sessionId})).data.thread.messages[0].text,'手机投递');
  assert.equal((await request({action:'read',threadId:first.sessionId})).data.thread.messages[0].text,'第一件事');
  assert.equal((await adapter.operations.scan()).agents['voice-assistant'].sessions.length,2);
  assert.equal((await adapter.serviceEndpoint.resolveTarget({threadId:initial.sessionId})).threadId,initial.sessionId);
  const second=await data.mode('agent',{newSession:true});
  assert.notEqual(second.sessionId,first.sessionId);
  await assert.rejects(request({action:'read',threadId:first.sessionId}),/CONTEXT_CHANGED/);
  assert.equal((await owner.messages()).length,0);
  const {sessions}= (await owner.state()).desktopModes.agent;
  assert.equal(sessions.length,2);
  await assert.rejects(data.mode('agent',{sessionKey:'../'}),/CONTEXT_CHANGED/);
  assert.equal((await data.mode('agent',{sessionKey:sessions[1].key})).sessionId,first.sessionId);
  assert.equal((await owner.messages())[0].text,'第一件事');
  await owner.command({action:'persona-select',personaId:'B',sessionId:first.sessionId});
  assert.equal((await owner.state()).desktopModes.agent.sessions.length,0);
  await owner.command({action:'host-settings',patch:{personaId:'A'}});
  await data.reopen();
  assert.equal((await data.owner.state()).sessionId,first.sessionId);
  assert.equal((await data.owner.state()).desktopModes.agent.tools,false);
  assert.equal((await data.owner.messages())[0].text,'第一件事');
  assert.equal((await data.mode('delivery')).sessionId,initial.sessionId);
  assert.equal((await data.owner.messages())[0].text,'手机投递');
});

test('mode-specific saved services bind to the exact endpoint and never expose the saved key', {timeout:40000},async t=>{
  const data=await fixture(t),{owner}=data;
  const row=await owner.saveModelService({kind:'llm',name:'Test service',provider:'compatible',model:'test-chat',
    endpoint:'https://example.invalid/v1/chat/completions',apiKey:'local-demo-only'},()=>{});
  const first=await data.mode('agent');
  await owner.command({action:'voice-mode-settings',mode:'agent',sessionId:first.sessionId,patch:{serviceId:row.id,model:'chat-variant'}});
  await owner.command({action:'text',sessionId:first.sessionId,requestId:'model-demo',text:'角色对话'});
  await until(async()=>!(await owner.state()).activity.pending);
  assert.equal(data.inputs[0]?.model,'chat-variant',JSON.stringify(await owner.messages()));
  const {sessionId}=await data.mode('duplex');
  await owner.command({action:'voice-mode-settings',mode:'duplex',sessionId,patch:{serviceId:row.id}});
  const {desktopModes}=await owner.state();
  assert.equal(desktopModes.duplex.configured,true);
  assert.equal(desktopModes.duplex.endpoint,'wss://example.invalid/v1/realtime');
  assert.ok(!JSON.stringify(desktopModes).includes('local-demo-only'));
  assert.equal((await owner.sessions()).length,1);
  await assert.rejects(owner.command({action:'voice-mode-settings',mode:'duplex',sessionId,
    patch:{serviceId:row.id},key:'unauthorized-replacement'}),/SETTINGS_INVALID/);
  await assert.rejects(owner.command({action:'voice-mode-settings',mode:'duplex',sessionId,
    patch:{silenceMs:99}}),/SETTINGS_INVALID/);
});

test('direct voice uses real local WebSocket with role instructions, live PCM and global stop, no text or TTS', {timeout:40000},async t=>{
  const wss=new WebSocketServer({host:'127.0.0.1',port:0});
  await once(wss,'listening');
  const wire=[],players=[];
  let rejectSession=false,holdSession=false,peer,authorization,path,recordings=0,released=0,closed=0,acceptAudio;
  t.after(async()=>{for(const client of wss.clients)client.terminate();await new Promise(resolve=>wss.close(resolve))});
  const emit=data=>peer.send(JSON.stringify(data));
  wss.on('connection',(socket,request)=>{
    peer=socket;authorization=request.headers.authorization;path=request.url;
    socket.on('message',(raw,binary)=>{
      assert.equal(binary,false);
      const event=JSON.parse(raw);wire.push(event);
      if(event.type==='session.update'&&!holdSession)emit(rejectSession?{type:'error',error:{message:'untrusted-provider-detail'}}:{type:'session.updated'});
    });
  });
  const deviceFactory=async()=>({
    async configurePresenter(){},async present(){},async close(){closed++},
    createRecording(){recordings++;return {async start(_error,{onPcm}){acceptAudio=onPcm},async dispose(){released++}}},
    async createStreamPlayer({sampleRate}){
      assert.equal(sampleRate,24000);
      const player={events:new EventTarget(),played:0,received:0,stopped:0,destroyed:0,async append(value){player.received+=value.length},
        async play(){player.played++},async finish(){},async stop(){player.stopped++},async destroy(){player.destroyed++}};
      players.push(player);return player;
    },
  });
  const data=await fixture(t,{deviceFactory});
  const {owner}=data;
  const {sessionId}=await data.mode('duplex');
  assert.equal((await owner.state()).desktopModes.duplex.configured,false);
  await owner.command({action:'settings',patch:{electronExecutable:process.execPath,voiceEnabled:true}});
  await assert.rejects(owner.command({action:'start'}),/ASSISTANT_REALTIME_CREDENTIAL_REQUIRED/);
  await assert.rejects(owner.command({action:'text',requestId:'test-chat',text:'测试',sessionId}),/REALTIME_VOICE_ONLY/);
  assert.equal(recordings,0);
  const endpoint='ws://127.0.0.1:'+wss.address().port+'/v1/realtime';
  await owner.command({action:'voice-mode-settings',mode:'duplex',sessionId,key:'local-fixture-secret',patch:{endpoint,model:'fixture-live',voice:'cedar',silenceMs:480}});
  assert.ok(!JSON.stringify(await owner.state()).includes('local-fixture-secret'));
  await owner.command({action:'start'});
  assert.equal(path,'/v1/realtime?model=fixture-live');
  assert.equal(authorization,'Bearer local-fixture-secret');
  assert.match(wire[0].session.instructions,/角色正文 A/);
  assert.equal(wire[0].session.audio.output.voice,'cedar');
  assert.equal(wire[0].session.audio.input.turn_detection.silence_duration_ms,480);
  assert.equal(recordings,1);
  await assert.rejects(data.mode('agent'),/MODE_VOICE_BUSY/);
  await acceptAudio(Buffer.alloc(320));
  await until(()=>wire.length>1);
  assert.equal(wire[1].type,'input_audio_buffer.append');
  assert.equal(Buffer.from(wire[1].audio,'base64').length,480);
  emit({type:'input_audio_buffer.committed',item_id:'in1'});
  emit({type:'conversation.item.input_audio_transcription.completed',item_id:'in1',transcript:'看得清吗'});
  emit({type:'response.created',response:{id:'r1'}});
  emit({type:'response.output_audio_transcript.delta',response_id:'r1',delta:'看得清'});
  emit({type:'response.output_audio.delta',item_id:'out1',response_id:'r1',content_index:0,delta:Buffer.alloc(4800).toString('base64')});
  await until(()=>players[0]?.received===4800);
  assert.equal(players[0].played,1);
  assert.equal((await owner.state()).interaction.outputActive,true);
  emit({type:'input_audio_buffer.speech_started'});
  emit({type:'response.output_audio.delta',item_id:'out1',response_id:'r1',content_index:0,delta:Buffer.alloc(4800).toString('base64')});
  await until(()=>players[0].destroyed===1&&wire.some(row=>row.type==='conversation.item.truncate'));
  assert.equal(players[0].received,4800);
  assert.equal(players[0].stopped,1);
  emit({type:'input_audio_buffer.speech_stopped'});
  emit({type:'response.created',response:{id:'r2'}});
  emit({type:'response.output_audio_transcript.done',response_id:'r2',transcript:'我听到了。'});
  emit({type:'response.done',response:{id:'r2',status:'completed'}});
  await until(async()=>(await owner.messages()).length===3);
  await owner.command({action:'mobile-voice-settings',patch:{voiceEnabled:false}});
  await until(()=>peer.readyState===3);
  assert.equal((await owner.state()).voice.phase,'stopped');
  assert.equal(data.inputs.length,0);assert.equal(released,1);assert.equal(closed,1);
  assert.deepEqual((await owner.messages()).map(row=>[row.text,row.status]),[['看得清吗','completed'],['看得清','interrupted'],['我听到了。','completed']]);
  assert.equal((await owner.messages('mobile')).messages.length,0);
  await owner.command({action:'voice-mode-settings',mode:'duplex',sessionId,patch:{interrupt:false}});
  await owner.command({action:'settings',patch:{voiceEnabled:true}});
  await owner.command({action:'start'});
  assert.equal(wire.at(-1).session.audio.input.turn_detection.interrupt_response,false);
  assert.match(wire.at(-1).session.instructions,/看得清吗/);
  const output=id=>{
    emit({type:'response.created',response:{id}});
    emit({type:'response.output_audio.delta',response_id:id,item_id:'out-'+id,content_index:0,delta:Buffer.alloc(4800).toString('base64')});
    emit({type:'response.done',response:{id,status:'completed'}});
  };
  output('r3');
  await until(()=>players[1]?.received===4800);
  emit({type:'input_audio_buffer.speech_started'});
  output('r4');
  await until(async()=>(await owner.state()).interaction.inputPending);
  assert.equal(players[1].stopped,0);
  assert.equal(players.length,2);
  players[1].events.dispatchEvent(new Event('ended'));
  await until(()=>players[2]?.received===4800);
  await owner.command({action:'mute',enabled:false});
  await until(()=>players[2].stopped===1);
  await owner.command({action:'stop'});
  await until(()=>peer.readyState===3);
  const before=recordings;
  rejectSession=true;
  await assert.rejects(owner.command({action:'start'}),/ASSISTANT_REALTIME_REJECTED/);
  assert.equal(recordings,before);
  assert.ok(!JSON.stringify(await owner.state()).includes('untrusted-provider-detail'));
  await owner.command({action:'stop'});
  rejectSession=false;holdSession=true;
  const seen=wire.length;
  const handshaking=assert.rejects(owner.command({action:'start'}),/RESIDENT_START_EXPIRED/);
  await until(()=>wire.length>seen);
  await assert.rejects(owner.command({action:'settings',patch:{voiceEnabled:false,ttsVoice:'x'}}),/CONTEXT_BUSY/);
  await owner.command({action:'mobile-voice-settings',patch:{voiceEnabled:false}});
  await handshaking;
  await until(()=>peer.readyState===3);
  assert.equal(recordings,before);
  assert.equal((await owner.state('voice')).settings.voiceEnabled,false);
  assert.equal((await owner.state()).voice.phase,'stopped');
  await owner.command({action:'voice-mode-settings',mode:'duplex',sessionId,patch:{endpoint:endpoint+'/different'}});
  assert.equal((await owner.state()).desktopModes.duplex.configured,false);
});
