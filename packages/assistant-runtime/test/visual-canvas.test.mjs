import test from 'node:test';
import assert from 'node:assert/strict';
import {createVisualCanvas,createVisualCanvasTools,paintVisualCanvas,validateVisualCanvas,withVisualCanvasProtocol} from '../src/visual-canvas.js';
import {createAgentProtocol} from '../src/decision-protocol.js';
import {createAgentTurnRuntime} from '../src/turn-runtime.js';
const document={title:'Price trend',nodes:[{kind:'chart',chartType:'line',x:0,y:0,width:620,height:500,title:'Price / CNY',labels:['Mon','Tue','Wed'],series:[{name:'GPU',values:[3000,null,2800]}]},{kind:'chart',chartType:'pie',x:620,y:0,width:340,height:400,labels:['A','B'],series:[{name:'Share',values:[30,70]}]}]};
test('one canvas replaces atomically, temporary input expiry and persistent state are shared across hosts',()=>{
 const saved=[],canvas=createVisualCanvas({onSave:value=>saved.push(value)}),epoch=canvas.beginInput();
 canvas.show(document,{inputEpoch:epoch,responseId:'reply-1'});assert.equal(canvas.snapshot().visible,true);
 canvas.beginInput();assert.equal(canvas.snapshot().visible,false);assert.equal(canvas.snapshot().document.title,'Price trend');
 assert.throws(()=>canvas.show(document,{inputEpoch:epoch}),/STALE_TURN/);
 assert.throws(()=>canvas.close({inputEpoch:epoch}),/STALE_TURN/);
 canvas.show({...document,title:'Updated'},{persistent:true});canvas.beginInput();assert.equal(canvas.snapshot().visible,true);
 const restored=createVisualCanvas({initial:canvas.snapshot()});assert.equal(restored.snapshot().document.title,'Updated');
 const protocol=withVisualCanvasProtocol(createAgentProtocol(),canvas),input=JSON.parse(protocol.input('request',{text:'continue'})[0].content);
 assert.equal(input.visualCanvas.visible,true);assert.equal(input.visualCanvas.document.title,'Updated');
 canvas.close();assert.equal(canvas.snapshot().visible,false);assert.equal(saved.at(-1).visible,false);
});
test('invalid scenes fail without replacing an existing surface or executing markup',()=>{
 const canvas=createVisualCanvas();canvas.show(document);const before=canvas.snapshot();
 for(const value of [{...document,html:'<script />'},{...document,nodes:[{...document.nodes[0],x:900}]},{...document,nodes:[{...document.nodes[1],series:[{name:'Share',values:[-1,20]}]}]}])assert.throws(()=>canvas.show(value),/CANVAS_INVALID/);
 assert.deepEqual(canvas.snapshot(),before);
 assert.throws(()=>validateVisualCanvas({...document,sources:[{label:'bad',url:'javascript:alert(1)'}]}),/CANVAS_INVALID/);
 const tools=createVisualCanvasTools(canvas);assert.equal(tools.executeTool({arguments:{action:'inspect'}}).canvas.visible,true);
});
test('the shared renderer paints charts and primitives with the AIUI documented 2D subset',()=>{
 const calls=[];const ctx=new Proxy({measureText:value=>({width:value.length*14})},{get:(target,key)=>target[key]??((...args)=>calls.push([key,args])),set:(target,key,value)=>{target[key]=value;return true}});
 paintVisualCanvas(ctx,{...document,nodes:[...document.nodes,{kind:'rect',x:20,y:505,width:200,height:35,text:'source'},{kind:'arrow',x:240,y:505,width:200,height:30,text:'flow'}]},{width:480,height:270});
 assert.ok(calls.some(([method])=>method==='arc'));assert.ok(calls.some(([method,args])=>method==='scale'&&args[0]===.5));assert.equal(calls.at(-1)[0],'flush');
 assert.ok(!calls.some(([,args])=>args.some(value=>typeof value==='number'&&!Number.isFinite(value))));
});
test('validation errors name the offending field and reason',()=>{
 const cases=[
  [{...document,nodes:[{...document.nodes[0],x:900}]},'nodes[0].width',/exceeds the canvas width 960/],
  [{...document,nodes:[document.nodes[0],{...document.nodes[1],series:[{name:'Share',values:[30,-1]}]}]},'nodes[1].series[0].values[1]',/non-negative/],
  [{...document,nodes:[{...document.nodes[0],series:[{name:'GPU',values:[1,2]}]}]},'nodes[0].series[0].values',/expected 3 values/],
  [{...document,nodes:[{...document.nodes[0],color:'red'}]},'nodes[0].color',/unsupported field/],
  [{...document,nodes:[{kind:'table',x:0,y:0,width:400,height:200,columns:['A','B'],rows:[['1']]}]},'nodes[0].rows[0]',/expected 2 cells/],
  [{...document,sources:[{label:'bad',url:'javascript:alert(1)'}]},'sources[0].url',/http\(s\) URL/],
  [{...document,html:'<script />'},'html',/unsupported field/],
 ];
 for(const [value,path,reason] of cases){
  assert.throws(()=>validateVisualCanvas(value),error=>error.code==='ASSISTANT_CANVAS_INVALID'&&error.path===path&&reason.test(error.reason)&&error.message.includes(path),path);
 }
});
test('the canvas tool returns a certain rejection receipt and leaves the surface unchanged',()=>{
 const canvas=createVisualCanvas(),tools=createVisualCanvasTools(canvas);
 assert.equal(tools.executeTool({arguments:{action:'show',document}}).ok,true);
 const before=canvas.snapshot();
 const bad=tools.executeTool({arguments:JSON.stringify({action:'show',document:{...document,nodes:[{...document.nodes[0],y:400}]}})});
 assert.equal(bad.ok,false);assert.equal(bad.changed,false);
 assert.equal(bad.error.code,'ASSISTANT_CANVAS_INVALID');assert.equal(bad.error.path,'document.nodes[0].height');assert.match(bad.error.reason,/exceeds the canvas height 540/);
 assert.deepEqual(bad.canvas,{revision:before.revision,visible:true});assert.deepEqual(canvas.snapshot(),before);
 assert.equal(tools.executeTool({arguments:{action:'draw'}}).error.path,'action');
 assert.equal(tools.executeTool({arguments:'{"action":'}).error.path,'arguments');
 assert.equal(tools.executeTool({arguments:{action:'show',document:{...document,nodes:[{kind:{toString:null}}]}}}).error.path,'document.nodes[0].kind');
 assert.equal(tools.executeTool({arguments:{action:'show',persistent:'yes',document}}).error.path,'persistent');
 assert.deepEqual(canvas.snapshot(),before);
 // Stale turns are not validation failures; they must still reach the runtime as errors.
 const stale=createVisualCanvasTools(canvas,{owner:()=>({inputEpoch:-1})});
 assert.throws(()=>stale.executeTool({arguments:{action:'show',document}}),/STALE_TURN/);
});

test('canvas save and change callback errors still reach the caller',()=>{
 for(const callback of ['onSave','onChange']){
  const canvas=createVisualCanvas({[callback]:()=>validateVisualCanvas({})});
  const tools=createVisualCanvasTools(canvas);
  assert.throws(()=>tools.executeTool({arguments:{action:'show',document}}),error=>
   error.code==='ASSISTANT_CANVAS_INVALID'&&error.path==='title');
  assert.equal(canvas.snapshot().revision,callback==='onChange'?1:0);
 }
});

test('a canvas rejection reaches the model, which can correct it and complete the turn',async()=>{
 const table={kind:'table',x:0,y:0,width:400,height:200,columns:['A','B'],rows:[[12,null]]};
 const corrected={...document,nodes:[table]};
 const cases=[
  [{...document,nodes:[{...document.nodes[0],x:900}]},'document.nodes[0].width'],
  [{...document,nodes:[{...table,rows:[[12,{toString:null}]]}]},'document.nodes[0].rows[0][1]'],
 ];
 const protocol=createAgentProtocol();
 for(const [invalidDocument,path] of cases){
  const canvas=createVisualCanvas();
  canvas.show(document);
  const before=canvas.snapshot();
  const tools=createVisualCanvasTools(canvas);
  let step=0;
  const turn=createAgentTurnRuntime({
   protocol,tools:['assistant_canvas'],executeTool:tools.executeTool,toolPolicy:tools.toolPolicy,
   model:{async prompt(input){
    const frame=JSON.parse(input[0].content);
    if(++step===3)return 'The chart is ready.';
    if(step===2){
     assert.equal(frame.kind,'tool-observation');
     assert.equal(frame.observation.outcome.error.path,path);
     assert.equal(frame.observation.outcome.changed,false);
     assert.deepEqual(canvas.snapshot(),before);
    }
    return JSON.stringify({protocol:frame.protocol,requestId:frame.requestId,kind:'tool',
     name:'assistant_canvas',arguments:{action:'show',document:step===1?invalidDocument:corrected}});
   }},
  });
  const result=await turn.run('Show the chart.');
  assert.equal(result.state,'completed');
  assert.equal(canvas.snapshot().revision,before.revision+1);
  assert.deepEqual(canvas.snapshot().document.nodes[0].rows,[['12','null']]);
 }
});
