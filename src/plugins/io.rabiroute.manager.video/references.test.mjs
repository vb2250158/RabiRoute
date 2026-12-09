import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import { randomUUID } from "node:crypto";
import { buildWorkflow, validateCommand } from "./workflow.mjs";
import { VideoAssets } from "./assets.mjs";
import { VideoService } from "./service.mjs";
import http from "node:http";
import { openMedia } from "./media.mjs";
import { createReadStream } from "node:fs";
import { getEventListeners } from "node:events";
const catalog = JSON.parse(await fs.readFile(new URL("./catalog.json", import.meta.url), "utf8"));
const model = catalog.models.find(item => item.mode === "reference");
const command = {model:model.id,prompt:"Animate <Picture 1> with <Video 1> and <Audio 2>.",references:[randomUUID()],width:512,height:512,frames:22,seed:1};

test("reference playback supports seeking, suffix ranges and rejects invalid ranges", async t => {
  const root=await fs.mkdtemp(path.join(os.tmpdir(),"video-range-")), file=path.join(root,"test.mp4");
  await fs.writeFile(file,"0123456789");
  const server=http.createServer((request,response)=>{void (async()=>{const content=await openMedia(request,file,"video/mp4");try{response.writeHead(content.status,content.headers);for await(const chunk of content.frames) response.write(chunk);response.end();}finally{await content.cancel();}})().catch(()=>response.destroy());});
  await new Promise(resolve=>server.listen(0,"127.0.0.1",resolve));
  t.after(async()=>{server.closeAllConnections();await new Promise(resolve=>server.close(resolve));await fs.rm(root,{recursive:true,force:true});});
  const url=`http://127.0.0.1:${server.address().port}`;
  for(const [range,status,body] of [["bytes=2-5",206,"2345"],["bytes=-3",206,"789"],["bytes=10-",416,""],["bytes=8-2",416,""],["bytes=-0",416,""]]) {
    const response=await fetch(url,{headers:{range}});assert.equal(response.status,status);assert.equal(await response.text(),body);
  }
});

test("native media cancellation joins the original file before and during iteration and removes its signal listener", async t => {
  const root=await fs.mkdtemp(path.join(os.tmpdir(),"video-native-cancel-")),file=path.join(root,"owned.mp4");
  t.after(async()=>{assert.equal(path.dirname(path.resolve(root)),path.resolve(os.tmpdir()));assert.ok(path.basename(root).startsWith("video-native-cancel-"));await fs.rm(root,{recursive:true,force:true});});
  await fs.writeFile(file,Buffer.alloc(1024*1024,0x41));
  for(const started of [false,true]) {
    const controller=new AbortController();let source;
    const content=await openMedia({headers:{}},file,"video/mp4",undefined,undefined,{signal:controller.signal,createReadStream:(...args)=>source=createReadStream(...args)});
    const iterator=content.frames[Symbol.asyncIterator]();
    if(started) {assert.ok(!(await iterator.next()).done);controller.abort();}
    await content.cancel();assert.equal(source.closed,true);assert.equal(getEventListeners(controller.signal,"abort").length,0);assert.equal((await iterator.next()).done,true);
  }
});

test("native media cancellation during stat never creates the original raw file stream",async()=>{
  const controller=new AbortController();let entered,release,streams=0;
  const started=new Promise(resolve=>entered=resolve),gate=new Promise(resolve=>release=resolve);
  const pending=openMedia({headers:{}},"owned-fixture","video/mp4",undefined,undefined,{signal:controller.signal,fs:{stat:async()=>{entered();await gate;return {size:10};}},createReadStream:()=>{streams++;throw new Error("Unexpected original stream dispatch");}});
  await started;controller.abort();release();await assert.rejects(pending,error=>error.name==="AbortError");assert.equal(streams,0);
});

test("mixed references preserve per-type ordinals and pair video sound with its own video", () => {
  const graph = buildWorkflow(model, {...command,id:"test",generateAudio:true,referenceVideoSound:true},undefined,undefined,[
    {kind:"audio",filename:"tone.wav"}, {kind:"image",filename:"one.png"},
    {kind:"video",filename:"silent.mp4",hasAudio:false}, {kind:"video",filename:"sound.mp4",hasAudio:true},
    {kind:"image",filename:"two.png"},
  ]);
  assert.deepEqual(graph[8].inputs["ref_images.ref_image_1"],["108",0]);
  assert.deepEqual(graph[8].inputs["ref_video_audios.ref_video_audio_1"],["107",1]);
  assert.equal(graph[8].inputs["ref_video_audios.ref_video_audio_0"],undefined);
  assert.deepEqual(graph[8].inputs["ref_audios.ref_audio_0"],["100",0]);
  assert.equal(graph[4],undefined);
  assert.equal(graph[12].inputs.steps,20);
  assert.deepEqual(graph[16].inputs.audio,["15",0]);
});
test("reference requests reject duplicate IDs, paths, missing assets and mixed frame mode", () => {
  for(const change of [{references:[]},{references:["../private.wav"]},{references:[command.references[0],command.references[0]]},{generateAudio:"true"},{firstFrame:"abc"},{model:catalog.models[0].id}]) assert.throws(()=>validateCommand({...command,...change},catalog));
  assert.equal(validateCommand(command,catalog).generateAudio,false);
});
test("uninstalled optional reference nodes do not block a ready frame model", async t => {
  const stateRoot=await fs.mkdtemp(path.join(os.tmpdir(),"video-optional-"));
  t.after(()=>fs.rm(stateRoot,{recursive:true,force:true}));
  const service=new VideoService({stateRoot,alive:()=>true,start:async()=>"http://example.invalid",stop:async()=>{}},catalog,()=>{});
  const info=Object.fromEntries(Object.values(buildWorkflow(catalog.models[0],{...command,id:"check"})).map(node=>[node.class_type,{input:{required:{}}}]));
  for(const [node,field,file] of [["UNETLoader","unet_name","diffusion"],["CLIPLoader","clip_name","textEncoder"],["VAELoader","vae_name","vae"],["LoraLoaderModelOnly","lora_name","lora"]]) info[node].input.required[field]=[[catalog.models[0].files[file]]];
  service.request=async route=>route==="/object_info"?info:{};
  assert.deepEqual((await service.start()).availableModels,[catalog.models[0].id]);
});
test("asset IDs become readable only after successful inspection; oversized and readonly uploads are rejected", async t => {
  const stateRoot=await fs.mkdtemp(path.join(os.tmpdir(),"video-assets-"));
  t.after(()=>fs.rm(stateRoot,{recursive:true,force:true}));
  let valid=true;
  const runtime={stateRoot,installed:async()=>true,inspectAsset:async kind=>{
    assert.notEqual(kind, "image", "PNG validation must not use the installed ComfyUI runtime");
    if(!valid) throw new Error("decode failed");
    return {width:512,height:512};
  }};
  const assets=new VideoAssets(runtime);
  const body=(bytes=Buffer.from("test"))=>{const stream=Readable.from([bytes]);stream.headers={};return stream;};
  const png=Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAEUlEQVR4AWP8DwQMQMDEAAUAPfgEADYYS7QAAAAASUVORK5CYII=", "base64");
  const record=await assets.upload(body(png),"image");
  assert.equal((await assets.read(record.id)).width,2);
  await assert.rejects(assets.upload(body(), "image"), /无法解码/);
  await assert.rejects(assets.read("../../anything"));
  valid=false; await assert.rejects(assets.upload(body(),"video"),/无法解码/);
  assert.equal((await fs.readdir(assets.root)).filter(name=>name.endsWith(".json")).length,1);
  const large=body();large.headers["content-length"]=100*1024**2;
  await assert.rejects(assets.upload(large,"video"),/过大/);
  runtime.readOnly=true;await assert.rejects(assets.upload(body(),"audio"),/只读/);
});
