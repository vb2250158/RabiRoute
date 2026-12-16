import test from 'node:test';import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';import {tmpdir} from 'node:os';import {join} from 'node:path';import {pathToFileURL,fileURLToPath} from 'node:url';import {build} from 'esbuild';
test('real React first frame and host settings render without requiring loaded state or a local persona voice',async()=>{
 const directory=await mkdtemp(join(tmpdir(),'rabi-assistant-ui-')),output=join(directory,'ui.mjs');
 try{await build({stdin:{contents:`import React from 'react';import {renderToStaticMarkup} from 'react-dom/server';import {Panel,HostSettings,SettingsPage} from ${JSON.stringify(fileURLToPath(new URL('./web/assistant-app.jsx',import.meta.url)))};export const renderClosed=()=>renderToStaticMarkup(React.createElement(SettingsPage,{open:false},'CLOSEDSETTINGS'));export const renderHost=props=>renderToStaticMarkup(React.createElement(HostSettings,props));export const renderInitial=(initialState,transcriptCache)=>renderToStaticMarkup(React.createElement(Panel,{adapter:{initialState,transcriptCache,read:async()=>null,command:async()=>{},subscribeConversation:()=>()=>{}}}));`,resolveDir:process.cwd(),loader:'jsx'},define:{'document.documentElement.lang':'"zh-CN"'},bundle:true,platform:'node',format:'esm',outfile:output,banner:{js:"import {createRequire} from 'node:module';const require=createRequire(import.meta.url);"}});
  const ui=await import(pathToFileURL(output));assert.equal(ui.renderClosed(),'');assert.equal(ui.renderHost({state:null}),'');assert.equal(ui.renderHost({state:{}}),'');assert.match(ui.renderInitial(),/正在连接/);
  const enabled={settings:{voiceEnabled:true},pet:{available:false},voice:{phase:'stopped'},hostSettings:{residentTranscription:{phase:'recording'}}};
  const cache={snapshot:{phase:'active',rows:[{time:1234,text:'上次完成的转写'}]}};
  const restored=ui.renderInitial(enabled,cache);
  assert.doesNotMatch(restored,/正在连接|正在准备转写/);
  assert.match(restored,/上次完成的转写/);
  for(const [issue,label] of Object.entries({unconfigured:'未配置后台 ASR',offline:'转写电脑离线',missing:'所选 ASR 模型不存在',error:'ASR 服务异常'})){
    enabled.hostSettings.residentTranscription.issue=issue;
    const view=ui.renderInitial(enabled,cache);
    assert.ok(view.includes(label));
    assert.match(view,/上次完成的转写/);
  }
  const base={hostSettings:{personaId:'B',personas:[{id:'B',label:'无本机声线人格'}],asrSource:'host',ttsSource:'host',models:[],voiceReady:false},context:{busy:false}};
  const conversation=ui.renderHost({state:base,settingsTab:'conversation'});
  assert.match(conversation,/无本机声线人格/);
  assert.match(conversation,/三个模式沿用主页选择的角色/);
  assert.doesNotMatch(conversation,/<select\b|搜索角色|搜索人格/);
  for(const mode of ['delivery','agent','duplex']){
    const page=ui.renderInitial({...enabled,...base,sessionId:'fixture',capabilities:{textInput:true},
      desktopModes:{mode,roleReady:true,catalog:[],agent:{sessions:[],tools:true},duplex:{configured:false}}},cache);
    assert.match(page,/投递模式/);assert.match(page,/Agent 模式/);assert.match(page,/双工模式/);
    assert.equal(page.match(/<summary aria-label="角色"/g)?.length,1);
    assert.ok(page.includes('aria-label="消息"')===(mode!=='duplex'));
  }
  assert.match(ui.renderHost({state:base,settingsTab:'speech',speechKind:'asr'}),/请选择可用模型/);
  assert.match(ui.renderHost({state:base,settingsTab:'speech',speechKind:'tts'}),/请选择可用模型/);
  const props={state:{...base,hostSettings:{...base.hostSettings,asrDeviceId:'remote',asrModel:'fixture-asr',
    modelComputers:[{deviceId:'remote',name:'共享模型电脑',online:true,supported:true,trusted:false}]}},
    settingsTab:'speech',setModelPicker(){},modelOptions:async()=>[]};
  const recognition=ui.renderHost({...props,speechKind:'asr'});
  assert.match(recognition,/实时识别模型/);
  assert.match(recognition,/后台转写模型/);
  assert.match(recognition,/实时识别模型说明/);
  assert.match(recognition,/后台转写模型说明/);
  assert.match(recognition,/手机实时识别失败时接续转写说明/);
  assert.doesNotMatch(recognition,/本机关键词唤醒|自定义提供商/);
  assert.doesNotMatch(recognition,/<select\b/);
  const playback=ui.renderHost({...props,speechKind:'tts'});
  assert.match(playback,/播报模型/);
  assert.match(playback,/播报模型说明/);
  assert.doesNotMatch(playback,/后台转写模型|自定义提供商|<select\b/);
 }finally{await rm(directory,{recursive:true,force:true})}
});
