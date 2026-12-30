import {assistantModeStyles} from './assistant-mode-styles.js'

const names={delivery:'投递模式',agent:'Agent 模式',duplex:'双工模式'}
const symbols={
  delivery:'M21 3 3 10l8 3 3 8 7-18ZM11 13 21 3',
  agent:'M8 6h8a4 4 0 0 1 4 4v6a4 4 0 0 1-4 4H8a4 4 0 0 1-4-4v-6a4 4 0 0 1 4-4ZM12 3v3m-3 5v2m6-2v2M2 12v2m20-2v2',
  duplex:'M3 10v4m4.5-8v12M12 3v18m4.5-14v10M21 9v6',
  person:'M16 8a4 4 0 1 1-8 0 4 4 0 0 1 8 0ZM4 20a8 6 0 0 1 16 0',
  adjust:'M3 7h3m5 0h10M3 17h10m5 0h3M11 7a2.5 2.5 0 1 1-5 0 2.5 2.5 0 0 1 5 0ZM18 17a2.5 2.5 0 1 1-5 0 2.5 2.5 0 0 1 5 0Z',
  close:'M6 6l12 12M18 6 6 18',down:'m6 9 6 6 6-6',right:'m9 6 6 6-6 6',
  plus:'M12 5v14M5 12h14',check:'m4 12 5 5L20 6',search:'M17 10.5a6.5 6.5 0 1 1-13 0 6.5 6.5 0 1 1 13 0ZM15 15l5 5',
  history:'M3 11a9 9 0 1 1 2.5 7M3 5v6h6m3-4v5l3 2',
}
const sessionName=(item,index,total)=>'会话 '+(total-index)+' · '+new Date(item.created).toLocaleString([],{month:'short',day:'numeric',hour:'2-digit',minute:'2-digit'})
const roleTitle=state=>state.hostSettings?.personaLabel||state.settings.assistantName||'当前角色'
const savedService=(modes,id)=>modes.catalog.find(item=>item.id===id)
const agentModel=modes=>modes.agent.serviceId&&(modes.agent.model||savedService(modes,modes.agent.serviceId)?.model)
export function desktopVoiceGaps(state,gaps) {
  const data=state?.desktopModes
  if(!data)return gaps
  if(data.openError||!data.roleReady&&data.mode!=='delivery')return [{section:'mode'}]
  if(data.mode==='duplex')return data.duplex.configured?[]:[{section:'mode'}]
  if(data.mode==='agent'&&data.agent.serviceId){
    if(!savedService(data,data.agent.serviceId)||!agentModel(data))return [{section:'mode'}]
    return gaps.filter(item=>item.section!=='conversation')
  }
  return gaps
}

export function createVoiceModeViews(React) {
  const h=React.createElement
  const icon=(name,size=18)=>h('svg',{viewBox:'0 0 24 24',width:size,height:size,fill:'none',stroke:'currentColor',strokeWidth:1.8,strokeLinecap:'round',strokeLinejoin:'round','aria-hidden':true},h('path',{d:symbols[name]}))
  // One searchable picker for the Manager and the standalone Windows client.
  function Picker({label,items,value,choose,disabled,placeholder,symbol}) {
    const [query,setQuery]=React.useState('')
    const root=React.useRef(null),input=React.useRef(null)
    const current=items.find(item=>item.id===value)
    const matches=items.filter(item=>[item.title,item.subtitle].join(' ').toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()))
    const close=()=>{if(root.current)root.current.open=false;setQuery('')}
    React.useEffect(()=>{
      const outside=event=>{if(root.current?.open&&!root.current.contains(event.target))close()}
      document.addEventListener('pointerdown',outside)
      document.addEventListener('focusin',outside)
      return ()=>{document.removeEventListener('pointerdown',outside);document.removeEventListener('focusin',outside)}
    },[])
    React.useEffect(()=>{if(disabled)close()},[disabled])
    return h('details',{className:'va-mode-picker',ref:root,
      onKeyDown:event=>{if(event.key==='Escape'&&root.current.open){event.preventDefault();event.stopPropagation();close();root.current.querySelector('summary')?.focus()}},
      onToggle:event=>{if(event.currentTarget.open)input.current?.focus();else setQuery('')}},
      h('summary',{'aria-label':label,'aria-disabled':Boolean(disabled),onClick:event=>{if(disabled)event.preventDefault()}},
        symbol&&icon(symbol),h('span',null,current?.title||placeholder||label),icon('down',16)),
      h('div',{className:'va-mode-options'},
        h('div',null,icon('search',16),h('input',{type:'search',ref:input,value:query,placeholder:'搜索'+label,'aria-label':'搜索'+label,onChange:event=>setQuery(event.target.value)})),
        h('section',{'aria-label':label},matches.map(item=>h('button',{type:'button',key:item.id,'aria-pressed':item.id===value,disabled:disabled||item.disabled,onClick:()=>{
          close();root.current.querySelector('summary')?.focus();if(item.id!==value)choose(item.id)
        }},h('span',null,item.title,item.subtitle&&h('small',null,item.subtitle)),item.id===value&&icon('check',16))),
        !matches.length&&h('p',null,'没有匹配项'))))
  }
  function Welcome({state,live}) {
    const {mode,agent,duplex,roleReady,openError}=state.desktopModes
    const prompt=openError?'请重新确认模式':!roleReady&&mode!=='delivery'?'先选择聊天角色':
      live.listening?'我在听':mode==='duplex'&&!duplex.configured?'先设置双工服务':'和'+roleTitle(state)+'聊天'
    const detail=openError?'上次的模式设置未能读取。':!roleReady&&mode!=='delivery'?'选择角色后，三个模式都会使用这个角色的人设。':
      state.settings.voiceEnabled===false?'打开语音助手开关，即可开始语音。':
      mode==='duplex'?duplex.configured?[duplex.model,duplex.voice,duplex.interrupt?'可以插话':'等待说完'].join(' · '):'连接实时语音模型，直接听你说话并用声音回答。':
      mode==='agent'?agent.tools?'在本机会话中聊天，也可以请角色调用工具。':'在本机会话中聊天，已关闭外部工具。':
      '继续原来的角色会话。可以打字，也可以直接说话。'
    return h('div',{className:'va-mode-welcome'},h('div',{'aria-hidden':true},icon('duplex',42)),h('strong',null,prompt),h('p',null,detail))
  }
  function ModeBar({state,busy,locked,open,select,choose,settings}) {
    const {mode,roleReady,agent,openError}=state.desktopModes
    const host=state.hostSettings
    const disabled=Boolean(locked||busy)
    const roles=host?.personas||[]
    const options=roles.map(({id,label})=>({id,title:label}))
    if(host?.personaId)options.push({id:'',title:'自定义人设'})
    const sessionItems=agent.sessions.map((item,i)=>({id:item.key,title:sessionName(item,i,agent.sessions.length)}))
    return h('section',{className:'va-modes','aria-label':'语音模式'},
      h('style',null,assistantModeStyles),
      h('div',{className:'va-mode-bar'},
        h('div',{className:'va-mode-tabs',role:'group','aria-label':'对话模式'},
          Object.entries(names).map(([id,label])=>h('button',{type:'button',key:id,'aria-pressed':mode===id,
            disabled:busy||Boolean(locked&&mode!==id)||(!roleReady&&id!=='delivery'&&id!==mode),
            onClick:()=>mode===id&&!openError?open():select({mode:id})},icon(id),h('span',null,label)))),
        h('button',{type:'button',className:'va-mode-adjust','aria-label':'模式设置',title:'模式设置',disabled:busy,onClick:open},icon('adjust'),h('span',null,'模式设置'))),
      h('div',{className:'va-mode-summary'},
        host&&options.length?h(Picker,{label:'角色',symbol:'person',items:options,value:host.personaId,disabled,choose,placeholder:roleReady?roleTitle(state):'选择角色'}):
          h('button',{type:'button',onClick:()=>settings('conversation'),disabled},icon('person'),h('span',null,roleTitle(state)),icon('right',16)),
        mode==='agent'?h(React.Fragment,null,
          h(Picker,{label:'会话',symbol:'history',value:agent.session,items:sessionItems,disabled,choose:sessionKey=>select({mode:'agent',sessionKey})}),
          h('button',{type:'button',disabled,onClick:()=>select({mode:'agent',newSession:true})},icon('plus',16),'新建会话')):
          h('span',null,mode==='delivery'?'原角色会话':state.desktopModes.duplex.configured?state.desktopModes.duplex.model:'待配置双工服务')),
      (openError||locked||!roleReady)&&h('p',{className:'va-mode-notice',role:'status'},
        openError?'上次的模式设置无法读取，请重新选择模式。':locked||'选择角色后可使用全部模式。'))
  }

  function ModeSettings({state,busy,locked,rows,save,settings,close,errors}) {
    const modes=state.desktopModes
    const {mode,agent,duplex,catalog}=modes
    const modal=React.useRef(null),title=React.useId()
    const [failure,setFailure]=React.useState('')
    const [apiKey,setKey]=React.useState(''),[forget,setForget]=React.useState(false)
    const [draft,setDraft]=React.useState(()=>mode==='duplex'?{...duplex}:{
      serviceId:agent.serviceId,model:agent.model,tools:agent.tools})
    const patch=value=>{setFailure('');setDraft(current=>({...current,...value}))}
    React.useLayoutEffect(()=>{
      const element=modal.current
      element.showModal()
      return ()=>element.close()
    },[])
    const isDirect=mode==='duplex',isAgent=mode==='agent'
    const disabled=Boolean(busy||locked||!modes.roleReady)
    const chosen=savedService(modes,draft.serviceId)
    const keyRetained=Boolean(duplex.configured&&!duplex.serviceId&&duplex.endpoint===draft.endpoint&&!forget)
    const items=[{id:'',title:isDirect?'自定义服务':'跟随对话模型',subtitle:isDirect?'OpenAI Realtime 兼容服务':state.settings.llmModel||'先设置对话模型'},
      ...catalog.filter(item=>!isDirect||item.realtime).map(item=>({id:item.id,title:item.name,subtitle:isDirect?item.realtime:item.model}))]
    const picker=h('div',{className:'va-mode-field'},h('span',null,isDirect?'双工服务':'对话服务'),
      h(Picker,{label:'服务',disabled,items,value:draft.serviceId,placeholder:'重新选择可用服务',choose:serviceId=>{
        setKey('');setForget(false)
        patch(isDirect?{serviceId,endpoint:serviceId?savedService(modes,serviceId).realtime:
          duplex.serviceId?'wss://api.openai.com/v1/realtime':duplex.endpoint}:{serviceId,model:savedService(modes,serviceId)?.model||''})
      }}))
    function field(label,name,props={}) {
      return h('label',{className:'va-mode-field'},h('span',null,label),h('input',{value:draft[name],disabled,maxLength:256,autoComplete:'off',spellCheck:false,
        onChange:event=>{if(name==='endpoint'){setKey('');setForget(false)}patch({[name]:event.target.value})},...props}))
    }
    const toggle=(title,detail,checked,change)=>h('label',{className:'va-mode-toggle'},h('span',null,title,h('small',null,detail)),
      h('input',{type:'checkbox',role:'switch',checked,disabled,onChange:event=>change(event.target.checked)}))
    const submit=async event=>{
      event.preventDefault()
      if(disabled)return
      const request={action:'voice-mode-settings',mode,sessionId:state.sessionId,patch:{...draft}}
      if(isDirect){
        delete request.patch.configured
        request.patch.silenceMs=Number(draft.silenceMs)
        if(!draft.serviceId&&(apiKey.trim()||forget))request.key=forget?'':apiKey.trim()
      }
      try {await save(request);close()}
      catch(error){setFailure(errors[error.message]||'未能保存，请核对服务和模式设置。')}
    }
    const pendingChanges=isAgent&&['serviceId','model','tools'].some(key=>agent[key]!==draft[key])
    const shortcuts=h('div',{className:'va-mode-links'},rows.filter(row=>['asr','tts',...(isAgent&&draft.serviceId?[]:['model'])].includes(row.id)).map(row=>
      h('button',{type:'button',key:row.id,disabled:busy||pendingChanges,onClick:()=>settings(row.section)},h('span',null,row.title),
        h('small',null,row.missing||row.selection||'待配置'),icon('right',16))))
    return h('dialog',{ref:modal,className:'va-mode-dialog','aria-labelledby':title,
      onCancel:event=>{event.preventDefault();if(!busy)close()}},
      h('form',{onSubmit:submit,autoComplete:'off'},
        h('header',null,icon(mode,22),h('h2',{id:title},names[mode]),h('button',{type:'button',disabled:busy,'aria-label':'关闭',onClick:close},icon('close',20))),
        h('section',{className:'va-mode-fields'},
          h('div',{className:'va-mode-intro'},h('strong',null,roleTitle(state)),h('p',null,
            isDirect?'直接与双工模型通话。开始后，音频、人设和相关上下文会发给所选服务，可能产生费用。':
            isAgent?'同一个角色在本机使用独立会话。语音识别和播报与投递模式共用，支持插话。':
            '语音转成文字后发到原角色会话，回复会自动读出。说话时可以打断播报。')),
          locked&&h('p',{className:'va-mode-notice'},locked),
          !modes.roleReady&&h('p',{className:'va-mode-notice'},'在对话主页选择角色后可启用全部模式。'),
          isAgent&&h(React.Fragment,null,picker,
            draft.serviceId&&!chosen?.modelLocked&&field('Agent 模型','model',{placeholder:chosen?.model,required:true}),
            toggle('允许调用工具','使用当前已授权的工具和已启用的联网搜索。',draft.tools,value=>patch({tools:value}))),
          isDirect?h(React.Fragment,null,picker,
            draft.serviceId?h('p',{className:'va-mode-url'},chosen?.realtime||'请重新选择服务。'):
            h(React.Fragment,null,field('WebSocket 地址','endpoint',{type:'url',maxLength:2048,required:true}),
              h('label',{className:'va-mode-field'},h('span',null,'API 密钥'),h('input',{type:'password',value:apiKey,disabled:disabled||forget,
                autoComplete:'new-password',placeholder:keyRetained?'已保存，留空保持原密钥':'输入该地址的密钥',required:!keyRetained&&!forget,
                onChange:event=>setKey(event.target.value)})),
              duplex.configured&&!duplex.serviceId&&duplex.endpoint===draft.endpoint&&h('label',{className:'va-mode-forget'},
                h('input',{type:'checkbox',disabled,checked:forget,onChange:event=>{setKey('');setForget(event.target.checked)}}),'移除当前地址保存的密钥')),
            h('div',{className:'va-mode-pair'},field('双工模型','model',{required:true}),field('音色','voice',{required:true})),
            h('div',{className:'va-mode-pair'},field('静音断句（毫秒）','silenceMs',{type:'number',min:200,max:5000,step:1,required:true}),
              field('输入转写模型','transcription',{placeholder:'留空关闭输入转写'})),
            toggle('允许插话','你开始说话时，角色停止当前回复。',draft.interrupt,value=>patch({interrupt:value}))):
            shortcuts,
          pendingChanges&&h('p',{className:'va-mode-notice'},'请先保存 Agent 设置，再调整共用服务。'),
          failure&&h('p',{className:'va-mode-failure',role:'alert'},failure)),
        h('footer',null,h('button',{type:'button',disabled:busy,onClick:close},mode==='delivery'?'完成':'取消'),
          mode!=='delivery'&&h('button',{className:'va-primary',type:'submit',disabled:disabled||Boolean(draft.serviceId&&!chosen)},busy?'正在保存…':'保存设置'))))
  }
  return {ModeBar,ModeSettings,Welcome,Picker}
}
