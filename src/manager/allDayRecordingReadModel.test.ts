import test from "node:test";
import assert from "node:assert/strict";
import { AllDayRecordingReadModel } from "./allDayRecordingReadModel.js";
import { DEFAULT_ALL_DAY_SETTINGS, type AllDayCatalog, type AllDayEvent } from "../shared/allDayRecording.js";
const row=(id:string):AllDayEvent=>({id,startedAt:Date.parse("2026-10-11"),endedAt:Date.parse("2026-10-11"),source:"screen",kind:"image",deviceId:"host",state:"saved",text:"",media:`media/2026-10-11/${id}.jpg`});

test("cold NAS reads acknowledge pending immediately and coalesce; committed frames survive a late snapshot",async()=>{
 let release!:(value:AllDayCatalog)=>void, calls=0;
 const pending=new Promise<AllDayCatalog>(resolve=>{release=resolve;});
 const ready:unknown[]=[];
 const model=new AllDayRecordingReadModel({directory:()=>"/private/role",mobileRoot:"/private/mobile",settings:async()=>DEFAULT_ALL_DAY_SETTINGS,
  run:async()=>{calls++;return pending;},ready:(_role,event)=>{ready.push(event);}});
 const first=await model.catalog("one","2026-10-11");
 assert.equal(first.loading,true); assert.deepEqual(first.events,[]);
 assert.equal((await model.catalog("one","2026-10-11")).loading,true); assert.equal(calls,1);
 model.committed("one",row("new"),Buffer.from("saved"),true);
 release({events:[row("old")],days:["2026-10-11"],incompleteDays:[]});
 await new Promise(resolve=>setImmediate(resolve));
 const loaded=await model.catalog("one","2026-10-11");
 assert.equal(loaded.loading,false); assert.deepEqual(loaded.events.map(x=>x.id).sort(),["new","old"]);
 assert.equal(ready.length,1);
 assert.deepEqual(await model.media("one","2026-10-11","new","jpg"),Buffer.from("saved"));
 model.dispose();
});

test("unavailable sources remain explicit and cannot become complete empty history",async()=>{
 const model=new AllDayRecordingReadModel({directory:()=>"/private/role",mobileRoot:"/private/mobile",settings:async()=>DEFAULT_ALL_DAY_SETTINGS,
  run:async()=>{throw new Error("NAS unavailable");},ready:()=>{}});
 await model.catalog("one","2026-10-11"); await new Promise(resolve=>setImmediate(resolve));
 const failed=await model.catalog("one","2026-10-11");
 assert.match(failed.readError!,/NAS unavailable/); assert.deepEqual(failed.incompleteDays,["2026-10-11"]);
 model.dispose();
});

test("a failed read is retried shortly instead of replaying the cached error for five minutes",async()=>{
 // The old window kept a transient usy error on the entry for the same five minutes a
 // successful projection lives, so every user retry replayed the stale failure verbatim.
 let attempt=0;
 const model=new AllDayRecordingReadModel({directory:()=>"/private/role",mobileRoot:"/private/mobile",settings:async()=>DEFAULT_ALL_DAY_SETTINGS,
   run:async()=>{attempt++; if(attempt===1) throw new Error("Manager read workers are busy; retry shortly.");
     return {events:[row("recovered")],days:["2026-10-11"],incompleteDays:[]};},ready:()=>{}});
 await model.catalog("one","2026-10-11"); await new Promise(resolve=>setImmediate(resolve));
 assert.match((await model.catalog("one","2026-10-11")).readError!,/busy/);
 assert.equal(attempt,1);
 // Still inside the failure window: the recorded error is reported without another attempt.
 assert.match((await model.catalog("one","2026-10-11")).readError!,/busy/);
 assert.equal(attempt,1);
 // After the short failure window the owner is asked again and the projection recovers.
 await new Promise(resolve=>setTimeout(resolve,5_100));
 const recovered=await model.catalog("one","2026-10-11");
 assert.equal(recovered.readError,undefined);
 assert.equal(attempt,2);
 await new Promise(resolve=>setImmediate(resolve));
 assert.deepEqual((await model.catalog("one","2026-10-11")).events.map(item=>item.id),["recovered"]);
 model.dispose();
});

test("pending adjacent history cannot declare the first event or skip an unloaded day",async()=>{
 const model=new AllDayRecordingReadModel({directory:()=>"/private/role",mobileRoot:"/private/mobile",settings:async()=>DEFAULT_ALL_DAY_SETTINGS,
  run:async job=>job.kind==="catalog"&&!job.day?{events:[],days:["2026-10-10","2026-10-11"],incompleteDays:[]}:new Promise(()=>{}),ready:()=>{}});
 await model.catalog("one"); await new Promise(resolve=>setImmediate(resolve));
 const page=await model.page("one","older",{time:Date.parse("2026-10-12"),id:""});
 assert.equal(page.loading,true); assert.equal(page.hasMore,true); assert.deepEqual(page.pendingDays,["2026-10-11"]);
 model.dispose();
});

test("an invalidated late response cannot replace the new persona snapshot",async()=>{
 const pending:Array<(value:AllDayCatalog)=>void>=[];
 const ready:unknown[]=[];
 const model=new AllDayRecordingReadModel({directory:role=>`/private/${role}`,mobileRoot:"/private/mobile",settings:async()=>DEFAULT_ALL_DAY_SETTINGS,
  run:()=>new Promise(resolve=>pending.push(resolve)),ready:(_role,event)=>ready.push(event)});
 await model.catalog("one","2026-10-11");model.invalidate("one");await model.catalog("one","2026-10-11");
 pending[1]({events:[row("new")],days:["2026-10-11"],incompleteDays:[]});await new Promise(resolve=>setImmediate(resolve));
 pending[0]({events:[row("old")],days:["2026-10-11"],incompleteDays:[]});await new Promise(resolve=>setImmediate(resolve));
 assert.deepEqual((await model.catalog("one","2026-10-11")).events.map(row=>row.id),["new"]);
 assert.equal(ready.length,1);model.dispose();
});
test("timestamp ASR query uses committed audio during cold history, with role and interval isolation",async()=>{
 const model=new AllDayRecordingReadModel({directory:()=>"/private/role",mobileRoot:"/private/mobile",settings:async()=>DEFAULT_ALL_DAY_SETTINGS,
  run:async()=>new Promise(()=>{}),ready:()=>{}});
 const now=Date.now();
 const audio:AllDayEvent={id:"mic-one",startedAt:now-2000,endedAt:now-1500,source:"microphone",kind:"audio",deviceId:"pc",text:"hello",state:"saved",transcriptionState:"ready"};
 model.committed("one",audio,undefined,true); model.committed("two",{...audio,id:"private-other"},undefined,true);
 model.committed("one",{...audio,id:"pending",text:"",transcriptionState:"processing"},undefined,true);
 model.committed("one",{...audio,id:"future",startedAt:now+1,endedAt:now+500},undefined,true);
 const result=await model.transcripts("one",now-3000,now);
 assert.equal(result.loading,true);assert.deepEqual(result.events.map(row=>row.id),["mic-one"]);
 model.dispose();
});

test('a changed role root separates metadata, live audio and media and suppresses old background publication',async()=>{
 let directory='/private/original',release!:(value:AllDayCatalog)=>void;const ready:unknown[]=[];
 const model=new AllDayRecordingReadModel({directory:()=>directory,mobileRoot:'/private/mobile',settings:async()=>DEFAULT_ALL_DAY_SETTINGS,
  run:job=>job.directory==='/private/original'?new Promise(resolve=>{release=resolve as typeof release;}):Promise.resolve(job.kind==='media'?Buffer.from('new-root'):{events:[],days:[],incompleteDays:[]}),ready:(_role,event)=>ready.push(event)});
 await model.catalog('one','2026-10-11');const oldAudio={...row('old-audio'),source:'microphone' as const,kind:'audio' as const,text:'Original private speech'};model.committed('one',oldAudio,Buffer.from('old-root'),true);
 directory='/private/replacement';release({events:[row('old')],days:['2026-10-11'],incompleteDays:[]});await new Promise(resolve=>setImmediate(resolve));assert.equal(ready.length,0);
 await model.catalog('one','2026-10-11');await new Promise(resolve=>setImmediate(resolve));assert.deepEqual((await model.catalog('one','2026-10-11')).events,[]);
 assert.deepEqual((await model.transcripts('one',oldAudio.startedAt-1,oldAudio.endedAt+1)).events,[]);assert.deepEqual(await model.media('one','2026-10-11','old-audio','jpg'),Buffer.from('new-root'));model.dispose();
});
