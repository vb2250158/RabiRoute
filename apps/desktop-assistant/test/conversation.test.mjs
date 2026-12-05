import test from 'node:test';
import assert from 'node:assert/strict';
import { createStandaloneConversation } from '../src/conversation.mjs';
import { createChatModel } from '@rabilink/desktop-voice-service/chat-model';
import {initialAssistantSettings} from '@rabilink/desktop-voice-service/settings';

test('companion context joins only its first fresh speech turn and stays out of model history', async () => {
  const requests = [];
  let valid = true, prepared = 0;
  const native = createStandaloneConversation({
    settings: () => ({ ...initialAssistantSettings(), llmModel: 'fixture' }),
    credentials: { resolve: async () => undefined }, onError: error => { throw error; },
    prepareCompanionContext: () => {
      prepared++;
      return () => valid ? { context: { window: { title: 'Transient companion window' } },
        readImage: () => Buffer.from([255,216,255,217]) } : undefined;
    },
    createModel: options => createChatModel({ ...options, fetcher: async (_url, request) => {
      requests.push(JSON.parse(request.body));
      return new Response('data: ' + JSON.stringify({ choices: [{ delta: { content: '收到。' } }] }) + '\n\ndata: [DONE]\n\n');
    } })
  });
  try {
    await native.submit('刚才我们看到什么？', 'voice-linked', { source: 'speech' });
    await native.drain();
    await native.submit('刚才我们看到什么？', 'voice-linked', { source: 'speech' });
    await native.submit('继续', 'text-unlinked');
    await native.drain();
    valid = false;
    await native.submit('再聊聊', 'voice-stale', { source: 'speech' });
    await native.drain();
    assert.equal(prepared, 2);
    assert.equal(requests.length, 3);
    assert.equal(JSON.parse(requests[0].messages.at(-1).content[0].text).companionContext.window.title, 'Transient companion window');
    assert.equal(requests[0].messages.at(-1).content[1].image_url.url,'data:image/jpeg;base64,/9j/2Q==');
    assert.doesNotMatch(JSON.stringify(requests.slice(1)), /Transient companion window/);
    assert.equal(native.messages().find(message => message.id === 'voice-linked').text, '刚才我们看到什么？');
  } finally { native.close(); await native.drain(); }
});

test('a periodic companion observation uses the current conversation and presents a comment once',async()=>{
  const requests=[],spoken=[];
  const native=createStandaloneConversation({
    settings:()=>({...initialAssistantSettings(),llmModel:'fixture'}),credentials:{resolve:async()=>undefined},
    onError:error=>{throw error},createModel:options=>createChatModel({...options,fetcher:async(_url,request)=>{
      requests.push(JSON.parse(request.body));
      const text=requests.length===1?'先听你说。':'watch\n这一幕挺好笑。';
      return new Response('data: '+JSON.stringify({choices:[{delta:{content:text}}]})+'\n\ndata: [DONE]\n\n');
    }})
  });
  const abort=new AbortController();
  try{
    await native.submit('一起看','conversation-first');await native.drain();
    native.observe({voice:{getState:()=>({phase:'running'}),beginResponse:()=>({append:text=>spoken.push(text),finish(){}}),
      interruptSpeech(_reason,id){spoken.push(id)}}});
    const review={id:'review-1',guidance:'Together',context:{scene:'window'},readImage:()=>Buffer.from([255,216,255,217])};
    const result=await native.observeCompanion(review,()=>{});
    assert.deepEqual(result,{activityKind:'watch',text:'这一幕挺好笑。'});
    const prompt=JSON.parse(requests[1].messages.at(-1).content[0].text);
    assert.equal(prompt.observation.kind,'companion-observation');
    assert.ok(JSON.stringify(requests[1].messages).includes('一起看'));
    native.presentCompanionComment(review.id,result.text,abort.signal,()=>{});
    native.presentCompanionComment(review.id,result.text,abort.signal,()=>{});
    assert.deepEqual(spoken,['这一幕挺好笑。']);
    assert.equal(native.messages().filter(item=>item.id==='companion-review-1').length,1);
    abort.abort();
    assert.equal(spoken.at(-1),'companion-review-1');
  }finally{native.close();await native.drain()}
});

test('tools run while speech remains pending, and details retain sanitized execution receipts',async()=>{
  let receiveTool,releaseTool;const entered=new Promise(resolve=>receiveTool=resolve),gate=new Promise(resolve=>releaseTool=resolve),spoken=[];let step=0,segmentFinished=0,prompts;
  const native=createStandaloneConversation({settings:()=>({...initialAssistantSettings(),persona:'persona fixture',llmModel:'fixture'}),credentials:{resolve:async()=>undefined},onError:error=>{throw error},
    discoverTools:async()=>({instructions:'host discovery fixture',tools:[{type:'function',function:{name:'lookup',parameters:{type:'object'}}}],executeTool:async()=>{receiveTool();await gate;return{ok:true,result:'found',headers:{authorization:'private-receipt'}}},toolPolicy:{classify:()=>({mutation:false}),inspectOutcome:()=>({uncertain:false,failed:false,terminal:false})}}),
    createModel:options=>{prompts=options.initialPrompts;return{prompt:async input=>{const value=JSON.parse(input[0].content);return step++===0?JSON.stringify({protocol:value.protocol,requestId:value.requestId,kind:'tool',name:'lookup',arguments:{query:'target',apiKey:'private-key',url:'https://example.test/?token=private-url'},say:'我来查一下'}):'找到了。'},destroy(){}}}});
  native.observe({voice:{getState:()=>({phase:'running'}),beginResponse:()=>({append:text=>spoken.push(text),finishSpeechSegment:()=>{segmentFinished++;return new Promise(()=>{})},finish(){}})},onText(){}});
  try{
    await native.submit('查找','tool-progress');await entered;
    assert.equal(segmentFinished,1);assert.ok(spoken.join('').includes('查一下'));
    assert.equal(native.activity().tool.name,'lookup');assert.equal(native.activity().status,'executing-tool');
    assert.deepEqual(native.messageDetails('reply-tool-progress').speechSegmentEnds,[6]);
    assert.equal(native.messages().at(-1).speechSegmentEnds,undefined);
    releaseTool();await native.drain();assert.equal(native.activity().tool,null);
    const detail=native.messageDetails('reply-tool-progress'),trace=detail.execution.steps.filter(step=>step.kind==='tool');
    assert.equal(trace.length,1);assert.equal(trace[0].status,'completed');assert.equal(trace[0].arguments.query,'target');
    assert.deepEqual(detail.speechSegmentEnds,[6]);
    assert.doesNotMatch(JSON.stringify(detail),/private-key|private-receipt|private-url/);
    assert.ok(prompts[0].content.includes('persona fixture'));assert.ok(prompts[0].content.includes('host discovery fixture'));
  }finally{releaseTool();native.close();await native.drain()}
});

test('an uncertain native tool receipt remains visible as an unresolved operation after the model finishes',async()=>{
 const errors=[];let step=0;
 const native=createStandaloneConversation({settings:()=>({...initialAssistantSettings(),llmModel:'fixture'}),credentials:{resolve:async()=>undefined},onError:error=>errors.push(error.message),discoverTools:async()=>({tools:[{type:'function',function:{name:'native_write',description:'fixture',parameters:{type:'object'}}}],executeTool:async()=>({ok:false,mutation:true,uncertain:true,error:'ORIGINAL_UNKNOWN'}),toolPolicy:{classify:()=>({mutation:true}),inspectOutcome:()=>({uncertain:true,failed:true,terminal:false})},dispose:async()=>{}}),createModel:options=>createChatModel({...options,fetcher:async(_url,request)=>{
  const input=JSON.parse(JSON.parse(request.body).messages.at(-1).content),content=step++===0?JSON.stringify({protocol:'assistant-agent/v1',requestId:input.requestId,kind:'tool',name:'native_write',arguments:{}}):'结果未确认，没有重发。';
  return new Response('data: '+JSON.stringify({choices:[{delta:{content}}]})+'\n\ndata: [DONE]\n\n');
 }})});try{await native.submit('fixture','uncertain-receipt');await native.drain();assert.equal(native.activity().status,'failed');assert.equal(native.activity().error,'ASSISTANT_TOOL_OUTCOME_UNCONFIRMED');assert.deepEqual(errors,['ASSISTANT_TOOL_OUTCOME_UNCONFIRMED']);assert.equal(step,2);}finally{native.close();await native.drain()}
});

test('caption changes preserve multi-turn model context and accepted request IDs do not resend', async () => {
  let settings = { persona: '测试助手', llmEndpoint: 'https://example.com/chat/completions', llmModel: 'fixture', captionFontSize: 24 };
  const requests = []; let modelCount = 0;
  const native = createStandaloneConversation({ settings: () => settings, credentials: { resolve: async () => undefined }, onError: error => { throw error; },
    createModel: options => { modelCount++; return createChatModel({ ...options, fetcher: async (_url, request) => {
      requests.push(JSON.parse(request.body));
      return new Response('data: ' + JSON.stringify({ choices: [{ delta: { content: '已收到。' } }] }) + '\n\ndata: [DONE]\n\n');
    } }); },
  });
  try {
    await native.submit('第一句话', 'first'); await native.drain();
    await native.submit('第二句话', 'second'); await native.drain();
    settings = { ...settings, captionFontSize: 32 };
    assert.deepEqual(native.configure(), { applied: false, deferred: false });
    await native.submit('第三句话', 'third'); await native.drain();
    await native.submit('第三句话', 'third'); await native.drain();
    assert.equal(modelCount, 1); assert.equal(requests.length, 3);
    assert.ok(JSON.stringify(requests[2].messages).includes('第一句话'));
    assert.ok(JSON.stringify(requests[2].messages).includes('第二句话'));
    assert.equal(native.messages().filter(item => item.role === 'assistant').length, 3);
  } finally { native.close(); await native.drain(); }
});

test('one model generation carries expression and prose separately without rebuilding chat for voice preferences',async()=>{
 let settings={...initialAssistantSettings(),persona:'活泼开朗的助手',llmModel:'fixture',ttsModel:'gpt-4o-mini-tts',ttsVoice:'coral',ttsDynamicExpression:true};
 const requests=[],speech=[],prose=[];let modelCount=0;
 const native=createStandaloneConversation({settings:()=>settings,credentials:{resolve:async()=>undefined},onError:error=>{throw error},
   createModel:options=>{modelCount++;return createChatModel({...options,fetcher:async(_url,request)=>{
     requests.push(JSON.parse(request.body));const deltas=['<voice style="轻快自然" rate="1.1"/>','你好','，我在。'];return new Response(deltas.map(content=>'data: '+JSON.stringify({choices:[{delta:{content}}]})+'\n\n').join('')+'data: [DONE]\n\n');
   }})}});
 native.observe({voice:{getState:()=>({phase:'running'}),beginResponse:()=>({setSpeech:value=>speech.push(value),append:value=>prose.push(value),finish(){}})},onText(){}});
 try{
   await native.submit('你好','expression-one');await native.drain();
   assert.equal(requests.length,1);assert.deepEqual(speech[0],{expression:{style:'轻快自然',rate:1.1}});assert.equal(prose.join(''),'你好，我在。');
   assert.equal(native.messages().at(-1).text,'你好，我在。');assert.ok(!native.messages().at(-1).text.includes('<voice'));
   assert.equal(JSON.parse(requests[0].messages.at(-1).content).speechCapabilities.enabled,true);
   settings={...settings,ttsVoice:'marin',ttsSpeed:1.25};assert.deepEqual(native.configure(),{applied:false,deferred:false});
   await native.submit('第二句','expression-two');await native.drain();assert.equal(modelCount,1);assert.equal(requests.length,2);assert.ok(JSON.stringify(requests[1].messages).includes('你好'));
 }finally{native.close();await native.drain()}
});
import {asrMessageDetails} from '@rabilink/desktop-voice-service/speech-details';
test('semantic ASR results reach model context while transport details stay out of prompts and normal polling',async()=>{
 let settings={...initialAssistantSettings(),llmModel:'fixture',asrMode:'volcengine',asrEnableEmotionDetection:true};const requests=[];
 const native=createStandaloneConversation({settings:()=>settings,credentials:{resolve:async()=>undefined},onError:error=>{throw error},createModel:options=>createChatModel({...options,fetcher:async(_url,request)=>{requests.push(JSON.parse(request.body));return new Response('data: '+JSON.stringify({choices:[{delta:{content:'收到。'}}]})+'\n\ndata: [DONE]\n\n')}})});
 try{
  const details=asrMessageDetails(settings,{providerDetails:{request:{enable_emotion_detection:true},result:{text:'你好',additions:{emotion:'happy',emotion_score:'0.88'}}}});
  await native.submit('你好','voice-msg',{source:'speech',details});await native.drain();
  assert.equal(native.messages()[0].hasDetails,true);assert.equal(native.messages()[0].details,undefined);
  assert.equal(native.messageDetails('voice-msg').result.additions.emotion,'happy');const input=JSON.parse(requests[0].messages.at(-1).content);assert.equal(input.text,'你好');assert.equal(input.speechObservation.estimates.emotion,'happy');assert.equal(input.speechObservation.estimates.emotion_score,'0.88');assert.ok(!JSON.stringify(requests).includes('enable_emotion_detection'));assert.ok(!JSON.stringify(native.messages()).includes('emotion_score'));
  const reply='reply-voice-msg';for(const stage of ['sent','accepted'])native.recordSpeechDetails(reply,{type:'request',requestId:'1:1',stage,provider:'volcengine',model:'seed-tts-2.0',parameters:{speaker:'voice',headers:{authorization:'private'},audio_params:{speech_rate:-5}}});
  native.recordSpeechDetails(reply,{type:'playback',status:'cancelled'});
  const sent=native.messageDetails(reply);assert.equal(sent.requestCount,1);assert.equal(sent.requests[0].stage,'accepted');assert.equal(sent.playback.status,'cancelled');assert.ok(!JSON.stringify(sent).includes('private'));assert.ok(!JSON.stringify(native.messages()).includes('speech_rate'));
  assert.throws(()=>native.messageDetails('missing'),/ASSISTANT_MESSAGE_DETAILS_UNAVAILABLE/);
 }finally{native.close();await native.drain()}
});
