import React from 'react';
import {createRoot} from 'react-dom/client';
import {createAssistantPanel,assistantSetupGaps} from '../../../../packages/assistant-runtime/ui/assistant-panel.js';
import {desktopVoiceGaps} from '../../../../packages/assistant-runtime/ui/assistant-mode-panel.js';
import {speechServerOptions} from '../../io.rabiroute.manager.speech/web/speech/peerServerPresentation';
import {BackgroundTranscript} from './BackgroundTranscript.jsx';

const h=React.createElement;
function SettingHelp({label,children}){
  const dialog=React.useRef(null),trigger=React.useRef(null),titleId=React.useId();
  const close=()=>dialog.current?.close();
  return h(React.Fragment,null,
    h('button',{ref:trigger,type:'button',className:'va-cap-question rabi-setting-help','aria-label':label+'说明','aria-haspopup':'dialog',onClick:()=>dialog.current?.showModal()},'?'),
    h('dialog',{ref:dialog,className:'va-cap-dialog','aria-labelledby':titleId,onClose:()=>trigger.current?.focus(),onClick:event=>{if(event.target===event.currentTarget)close()}},
      h('div',{className:'va-cap-dialog-content'},
        h('header',null,h('h3',{id:titleId},label),h('button',{type:'button',onClick:close,autoFocus:true},'关闭')),
        h('p',null,children))));
}
function ManagedModelPicker({setModelPicker,label,kind,current,modelOptions,command,disabled,background=false,help}){
  const target=React.useRef(null),id=React.useId();
  const canUseHost=kind==='asr'||kind==='tts';
  const field=background?'backgroundAsr':kind;
  const deviceId=current[field+'DeviceId']||'';
  const selected=current.modelSelections?.[field];
  const sources=canUseHost?speechServerOptions(current.modelComputers||[],deviceId).map(option=>({...option,value:'host/'+option.value,subtitle:option.detail}))
    :[{value:'host/',title:'本机',subtitle:'本机调用'}];
  const props={label,source:selected?.group==='api'?'host/':selected?.group||'',selected:selected?.id||'',modelLabel:selected?.label,sources,disabled,
    setupHref:'#/model-services?tab='+kind,
    loadModels:group=>modelOptions(field,group),
    choose:id=>command({action:'model-service-select',kind:field,id},'已选择模型。'),
  };
  React.useLayoutEffect(()=>{setModelPicker(id,target.current,props);});
  React.useLayoutEffect(()=>()=>setModelPicker(id,null),[setModelPicker,id]);
  return h('div',{className:'rabi-host-setting rabi-setting-with-help'},h('div',{ref:target}),help&&h(SettingHelp,{label},help));
}
function WakeContextSetting({settings={},command}){
  const current=settings.wakeContextLimit??6;
  const [draft,setDraft]=React.useState(String(current));
  React.useEffect(()=>setDraft(String(current)),[current]);
  const value=Number(draft);
  const valid=draft!==''&&Number.isInteger(value)&&value>=0&&value<=32;
  return h('section',{className:'rabi-host-setting'},
    h('label',null,'唤醒前文上限（条）',h('input',{type:'number',min:0,max:32,step:1,inputMode:'numeric',
      value:draft,'aria-invalid':!valid,onChange:event=>setDraft(event.target.value)})),
    h('p',null,'手机和电脑共用。关键词唤醒后的第一句会带上最近 90 秒内的后台转写。填 0 可关闭自动带入，已保存的记录仍可查询。'),
    !valid&&h('p',{role:'alert'},'请填 0 到 32 之间的整数。'),
    h('button',{type:'button',disabled:!valid||value===current,onClick:()=>command(
      {action:'settings',patch:{wakeContextLimit:value}},'唤醒前文上限已保存。')},'保存上限'),
    settings.voiceEnabled&&settings.mobileInputOnly&&h('button',{type:'button',onClick:()=>command(
      {action:'settings',patch:{voiceEnabled:true}},'已开启此电脑的麦克风。')},'也使用此电脑的麦克风'));
}

export function HostSettings({state,settingsTab,speechKind,command,modelOptions,dirty,setModelPicker}){
  const current=state?.hostSettings;if(!current)return null;
  const problem=current.lastError?h('details',{className:'va-host-problem'},h('summary',null,'上次宿主操作未完成 · 查看详情'),h('p',null,current.lastError.operationId),h('p',null,[current.lastError.statusCode?'HTTP '+current.lastError.statusCode:'',current.lastError.errorCode].filter(Boolean).join(' · ')),current.lastError.repair&&h('p',null,current.lastError.repair)):null;
  const update=patch=>command({action:'host-settings',patch},'语音服务设置已保存。');
  const disabled=dirty||state.context?.busy;
  const picker=(label,kind,help,background=false)=>setModelPicker&&h(ManagedModelPicker,{key:label,setModelPicker,label,kind,current,modelOptions,command,disabled,background,help});
  const toggleWithHelp=(label,help,checked,onChange)=>h('div',{className:'rabi-toggle-with-help'},
    h('label',null,h('input',{type:'checkbox',checked,disabled,onChange:event=>onChange(event.target.checked)}),label),h(SettingHelp,{label},help));
  const roleName=current.personaLabel||current.personas?.find(item=>item.id===current.personaId)?.label;
  if(settingsTab==='conversation')return h(React.Fragment,null,
    h('fieldset',null,h('legend',null,'对话模型'),picker('对话模型','llm','负责理解你的话、调用工具和生成回复。可用模型在「模型服务」中配置。')),
    h('fieldset',null,h('legend',null,'当前角色'),problem,
      h('strong',null,roleName||state.settings?.assistantName||'自定义人设'),
      h('p',null,'三个模式沿用主页选择的角色。切换角色请先返回对话。')));
  if(settingsTab==='search')return picker('搜索服务','search','助手需要查资料时调用所选搜索服务。');
  if(settingsTab!=='speech')return null;
  const kind=speechKind,source=current[kind+'Source'],model=current[kind+'Model'],selected=current.models.find(item=>item.id===model);
  const nativeCapabilities=selected&&h('section',null,h('h3',null,'模型能力'),h('div',{className:'va-capabilities'},(selected.features||[]).map(id=>h('span',{key:id,className:'va-capability-chip'},id))),h('details',null,h('summary',null,'服务声明的输入参数'),(selected.requestFields||[]).map(field=>h('details',{key:field.id},h('summary',null,field.id),h('p',null,field.description||'当前服务未提供此参数的详细说明。')))),kind==='tts'&&h(React.Fragment,null,h('h3',null,'Agent 可动态使用'),h('p',null,state.speechExpression?.fields?.map(field=>field.label).join('、')||'当前宿主接口没有已适配的动态表达参数。'),Boolean(state.speechExpression?.fields?.length)&&h('label',null,h('input',{type:'checkbox',checked:Boolean(state.settings.ttsDynamicExpression),onChange:event=>command({action:'settings',patch:{ttsDynamicExpression:event.target.checked}},'动态表达设置已保存。')}),'根据人设与当前情境动态表达')));
  const fallbackSetting=kind==='asr'&&h(React.Fragment,null,
    h(WakeContextSetting,{settings:state.settings,command}),
    picker('后台转写模型','asr','打开语音助手后，后台持续使用这个模型把麦克风收音转成文字，可以在「转写记录」查看。',true),
    toggleWithHelp('手机实时识别失败时接续转写','手机的流式识别失败时，可用配对电脑上已就绪的本地模型继续转写。手机仍需连得上配对电脑。',current.mobileLocalFallback!==false,mobileLocalFallback=>update({mobileLocalFallback})));
  const label=kind==='asr'?'实时识别模型':'播报模型';
  return h('fieldset',{className:'rabi-host-source'},h('legend',null,kind==='asr'?'语音识别':'语音播报'),problem,
    picker(label,kind,kind==='asr'?'进入实时语音后，把你对助手说的话转成文字，并发送给对话模型。':'把助手的文字回复读出来。'),
    fallbackSetting,source==='host'&&h(React.Fragment,null,
    h('p',{role:'status'},current[kind+'Issue']||(current.modelsError?'无法连接模型服务，请检查所选机器。':!model?'请选择可用模型。':kind==='tts'&&!current.voiceReady?'可配置人格声线或选择 API 播报服务。':kind==='tts'?'音色来自人格：'+(current.personaLabel||current.personaId||'未选择人格'):'使用所选机器的识别模型。')),
    nativeCapabilities),dirty&&h('p',null,'请先保存当前设置，再切换模型。'));
}
export function SettingsPage({children,title,onClose,open}){if(!open)return null;return h('section',{className:'rabi-assistant-settings'},h('div',{className:'rabi-settings-heading'},h('h2',null,title),h('button',{onClick:onClose},'返回对话')),children)}
const LobbyContext=React.createContext(null);
export function VoiceLobby({state,disabled,canStart,choose,start}){
  const [query,setQuery]=React.useState('');
  const details=React.useRef(null);
  const portrait=React.useRef(null);
  const setLobby=React.useContext(LobbyContext);
  const current=state?.hostSettings;
  const roles=current?.personas??[];
  // Publish only the displayed labels. The existing panel owns all commands,
  // voice state, settings and subscriptions, including reconnects.
  React.useLayoutEffect(()=>{
    if(!setLobby)return;
    if(!state||!portrait.current){setLobby();return;}
    const config=state.settings;
    const label=key=>current?.models?.find(item=>item.id===key)?.name||key||'';
    setLobby({
      portrait:portrait.current,
      personaId:current?.personaId||'',
      name:current?.personaLabel||config.assistantName||'',
      model:state.selectedModel?.name||state.selectedModel?.model||config.llmModel||'',
      recognition:label(current?.asrModel||config.asrModel),
      playback:label(current?.ttsModel||config.ttsModel),
      enabled:config.voiceEnabled!==false
    });
  },[state,setLobby]);
  React.useLayoutEffect(()=>()=>setLobby?.(),[setLobby]);
  const needsRole=Boolean(roles.length&&!current?.personaId);
  const hint=state?.settings?.voiceEnabled===false?'请先打开语音开关':
    needsRole?'选择角色':canStart&&!disabled?desktopVoiceGaps(state,assistantSetupGaps(state))[0]?.label:'';
  const matches=roles.filter(role=>role.label.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()));
  return h('section',{className:'va-voice-lobby','aria-label':'发起语音'},
    h('div',{ref:portrait,className:'va-lobby-portrait'}),
    h('details',{className:'va-persona-picker',ref:details,hidden:!current},
      h('summary',null,current?.personaLabel||(roles.length?'选择角色':'自定义人设')),
      h('div',{className:'va-persona-options'},
        h('input',{type:'search',value:query,'aria-label':'搜索角色',placeholder:'搜索角色',onChange:event=>setQuery(event.target.value)}),
        matches.map(role=>h('button',{key:role.id,type:'button',disabled:disabled||state.context?.busy,
          'aria-pressed':role.id===current?.personaId,onClick:async()=>{
            if(role.id!==current?.personaId&&!await choose(role.id))return;
            if(details.current)details.current.open=false;
            setQuery('');
          }},role.label)),
        !matches.length&&h('p',null,roles.length?'没有匹配的角色':'暂无可选角色'))),
    hint&&h('p',{className:'va-lobby-hint',role:'status'},hint),
    h('button',{type:'button',className:'va-primary',disabled:disabled||!canStart||needsRole,onClick:start},
      state?.voice?.phase==='starting'?'正在连接语音':'开始语音'));
}
export const Panel=createAssistantPanel(React,{Modal:SettingsPage,HostSettings,BackgroundTranscript,VoiceLobby,settingsPresentation:'page'});
// One in-memory preview per authenticated WebGUI target. Never put transcripts in browser storage.
let preview;
export function mountAssistantPanel(element,{fetcher=fetch,resolveAvatarUrl,setModelPicker,setLobby,scope}={}){
  const target=scope?.();
  if(!target||preview?.target!==target)preview={target};
  const cache=preview;
  let mounted=true,readRevision=0;
  const request=async(path,body)=>{const response=await fetcher(path,{method:body?'POST':'GET',headers:body?{'content-type':'application/json'}:{},...(body?{body:JSON.stringify(body)}:{})});let value;try{value=await response.json()}catch{throw Error('ASSISTANT_PLUGIN_UNAVAILABLE')}if(!response.ok||value.code!==0)throw Error(value.message||'ASSISTANT_PLUGIN_UNAVAILABLE');return value.data};
  const assistant=(action,body)=>request('/api/voice-assistant/'+action,body);
  const modelOptions=(kind,group)=>request('/api/model-services/models?'+new URLSearchParams({kind,group}));
  const adapter={initialState:cache.state,transcriptCache:cache,read:async()=>{
    const revision=++readRevision;
    const state=await assistant('state'),id=state.hostSettings?.personaId;
    // The selected persona's existing public resource endpoint also serves the message-history page.
    const next=id?{...state,participants:{...state.participants,assistant:{name:state.hostSettings.personaLabel||state.settings.assistantName,avatarUrl:'/api/roles/'+encodeURIComponent(id)+'/avatar'}}}:state;
    if(mounted&&revision===readRevision&&target===scope?.()){
      if(cache.state?.sessionId!==next.sessionId||!next.settings?.voiceEnabled)delete cache.snapshot;
      cache.state=next;
    }
    return next;
  },command:({action,...body})=>action==='model-service-select'
    ? request('/api/model-services/assistant-selection',body)
    : assistant('command',{action,...body}),resolveAvatarUrl,subscribeConversation(_id,listener,onError){let closed=false,timer;const poll=async()=>{try{const data=await assistant('messages');if(!closed)listener(data)}catch(error){if(!closed)onError(error)}finally{if(!closed)timer=setTimeout(poll,350)}};void poll();return()=>{closed=true;clearTimeout(timer)}}};
  const root=createRoot(element);root.render(h(React.Fragment,null,h('style',null,'.rabi-host-setting{display:flex;flex-direction:column;gap:8px;margin-bottom:16px}.rabi-setting-with-help{display:grid;grid-template-columns:minmax(0,1fr) auto;align-items:center;gap:8px}.rabi-toggle-with-help,.rabi-toggle-with-help label{display:flex;align-items:center;gap:8px}.rabi-toggle-with-help{margin-bottom:16px}.rabi-assistant-settings .rabi-setting-help{cursor:pointer;padding:0;min-height:28px;width:28px;height:28px}.rabi-assistant-settings{width:100%}.rabi-settings-heading{display:flex;justify-content:space-between;align-items:center;margin-bottom:16px}'),h(LobbyContext.Provider,{value:setLobby},h(Panel,{adapter,hostSettingsProps:{setModelPicker,modelOptions}}))));
  return()=>{mounted=false;root.unmount()};
}
