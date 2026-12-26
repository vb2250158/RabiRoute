/* The WebView receives only account-scoped projections, never a relay token,
   a manager URL or a command for a native Agent. */
'use strict';
window.createMobileAgentShares = ({ui,send,el,button,span,svg,label,logo,when,matches,render,reset}) => {
  const requests = new Map();
  const random = () => Array.from(crypto.getRandomValues(new Uint8Array(16)), n=>n.toString(16).padStart(2,'0')).join('');
  const errors = {
    WORKSPACE_LOGIN_REQUIRED:'请先登录 RabiLink 账号。',
    WORKSPACE_ACCESS_DENIED:'你已无法访问此工作区或会话。',
    WORKSPACE_SOURCE_UNAVAILABLE:'会话已移动、归档或停止共享。',
    WORKSPACE_DEVICE_OFFLINE:'原电脑已离线，请在它上线后重试。',
    WORKSPACE_OWNER_UNAVAILABLE:'原电脑暂时无法响应，请确认已更新 Rabi 并保持在线。',
    WORKSPACE_HISTORY_UNAVAILABLE:'Agent 暂时无法读取历史记录。',
    WORKSPACE_INVITE_INVALID:'邀请码已使用或已撤销。',
    WORKSPACE_INVALID_REQUEST:'请检查名称、邀请码或所选来源。',
    WORKSPACE_READ_ONLY:'此会话当前仅可查看。',
    WORKSPACE_LIMIT_REACHED:'已达到数量上限。'
  };
  const failure = code => Object.assign(new Error(errors[code] || '共享服务暂不可用，请检查连接和版本。'),{code});
  function request(action,body={}) {
    const id = random();
    return new Promise((resolve,reject)=>{
      const timeout = setTimeout(()=>{requests.delete(id);reject(failure());},action==='send'?55000:28000);
      requests.set(id,reply=>{
        clearTimeout(timeout);
        if (reply?.code === 0 && reply.data) resolve(reply.data);
        else reject(failure(reply?.errorCode));
      });
      send('sharedWorkspace',{id,body:{...body,action}});
    });
  }
  window.agentWorkspaceReply = (id,reply) => {
    const deliver = requests.get(id);
    requests.delete(id);
    deliver?.(reply);
  };
  let enabled = false, active = false, list = {spaces:[],computers:[]}, sessions = [], missing = [];
  let spaceId = '', selected, refreshId = 0, busy = false, notice = '', pageId = 0;
  const space = ()=>list.spaces.find(s=>s.id===spaceId);
  const access = row=>row.access.find(a=>a.spaceId===spaceId);
  const names = {agent:'整个 Agent 端',project:'工作区',thread:'单条会话'};
  const text = (cls,body)=>el('p',cls,body);
  const input = (hint,value='')=>{
    const field = el('input','share-field');
    field.placeholder = hint; field.value = value; field.autocomplete='off';
    field.setAttribute('aria-label',hint);return field;
  };
  const action = (title,fn,cls='soft')=>button(cls,fn,title);
  function status(value) {
    notice=value;
    ui.shareNotice.hidden=!active || !notice;
    ui.shareNotice.textContent=notice;
  }
  function bar() {
    const group=space();
    ui.shareTabs.hidden=!enabled;
    ui.allSessions.setAttribute('aria-pressed',String(!active));
    ui.sharedOnly.setAttribute('aria-pressed',String(active));
    ui.sharedTools.hidden=!active;
    ui.devices.hidden=active;
    ui.compose.hidden=active;
    ui.stats.hidden=active;
    ui.sharedTools.replaceChildren();
    if (active) {
      const switcher=button('link share-switch',pickSpace,svg('folder'),span('cut',group?.name||'选择或加入工作区'),svg('down'));
      ui.sharedTools.append(switcher);
      if (group) ui.sharedTools.append(action('管理 · '+group.members.length,manage,'link'),action('添加',add,'soft'));
      else ui.sharedTools.append(action('创建',create,'link'),action('加入',join,'soft'));
      if (!group && !busy && !notice) status('创建一个共享工作区，或使用朋友发来的一次性邀请码。');
      else status(notice);
    } else status(notice);
  }
  let listening=false, reconnect;
  async function listen() {
    if(listening||!enabled||document.hidden||!list.cursor)return;
    clearTimeout(reconnect);
    listening=true;
    try {
      while(enabled&&!document.hidden&&list.cursor) {
        const cursor=list.cursor, id=refreshId;
        const event=await request('watch',{cursor});
        if(id!==refreshId)continue;
        if(event.cursor!==cursor)await refresh();
      }
    }catch(e){
      if(!enabled)return;
      if(['WORKSPACE_ACCESS_DENIED','WORKSPACE_LOGIN_REQUIRED'].includes(e.code)){
        if(selected)leaveThread();
        list={spaces:[],computers:[]};sessions=[];drafts.clear();outbox.clear();
        notice=e.message;bar();render();
      } else if(!document.hidden)reconnect=setTimeout(listen,4000);
    }finally{listening=false;}
  }
  async function refresh(force=false) {
    if (!enabled || (busy&&!force)) return;
    const id=++refreshId;
    busy=true;
    try {
      const next=await request('list');
      if (id!==refreshId) return;
      list=next;
      if (!space()) spaceId=list.spaces[0]?.id||'';
      const allowed=new Set(list.spaces.flatMap(s=>s.grants.map(g=>g.id)));
      sessions=sessions.filter(s=>s.access.every(a=>allowed.has(a.grantId)));
      if (selected && !allowed.has(selected.grantId)) leaveThread();
      notice='';bar();render();
      const result=allowed.size?await request('sessions'):{sessions:[],unavailable:[]};
      if (id!==refreshId) return;
      sessions=result.sessions;missing=result.unavailable;
      if (selected&&!sessions.some(row=>row.key===selected.key&&row.access.some(a=>a.grantId===selected.grantId))) leaveThread();
      if(selected)void history();
      notice=space()?.grants.some(g=>missing.includes(g.id))?'部分来源暂不可用，点「管理」查看。':'';
    } catch(e) {
      if (id!==refreshId) return;
      sessions=[];missing=[];list={spaces:[],computers:[]};notice=e.message;
      if (selected) leaveThread();
    } finally {
      if(id===refreshId){busy=false;bar();render();void listen();}
    }
  }
  function setActive(value) {
    active=value;reset();bar();render();
    if (value) void refresh();
  }
  ui.allSessions.onclick=()=>setActive(false);
  ui.sharedOnly.onclick=()=>setActive(true);
  ui.shareNotice.onclick=()=>void refresh(true);
  document.addEventListener('visibilitychange',()=>{if(enabled&&!document.hidden)void refresh();});
  function connect(value) {
    if (enabled===value) return;
    enabled=value;
    if (enabled) {
      void refresh();
    } else {
      clearTimeout(reconnect);active=false;refreshId++;busy=false;notice='';
      list={spaces:[],computers:[]};sessions=[];missing=[];spaceId='';outbox.clear();drafts.clear();
      for(const resolve of requests.values()) resolve({});
      requests.clear();dismiss();leaveThread();
    }
    bar();
  }
  function devices(chosen,ordinary) {
    if (!enabled || (chosen&&!active)) return ordinary;
    const shared=sessions.filter(row=>!active||access(row)).map(row=>{
      const title=row.access.map(a=>a.name).join(' / ');
      const name=active?row.owner+' · '+row.device:'共享 · '+title;
      return {key:'shared:'+row.key,name,online:true,sync:'ready',rows:[{
        key:'shared:'+row.key,shared:row,live:true,title:row.title,provider:row.provider,agent:[row.project,row.label].filter(Boolean).join(' · '),
        project:row.project,preview:[title,row.owner,row.device].join(' '),updated:Date.parse(row.updatedAt)||0,
        state:row.state||'ready'
      }]};
    });
    return active?shared:ordinary.concat(shared);
  }
  function empty() {
    const node=el('div','share-empty');
    node.append(svg('folder'),text('',busy?'正在读取共享会话':!space()?'与朋友共用 Agent 会话':
      space().grants.length?'暂时没有可用会话':'还没有共享来源'));
    if (!busy && space()) node.append(action('添加来源',add));
    if (!busy && !space()) node.append(action('刷新',()=>refresh(true)));
    return node;
  }

  // One native sheet, including confirmations. No invite in navigation or persistent storage.
  let revision=0, committing=false;
  const dialog=ui.shareSheet, body=ui.shareOptions;
  function dismiss() {
    revision++;
    if(dialog.open) dialog.close();
    body.replaceChildren();
    ui.shareProblem.textContent='';
  }
  ui.shareClose.onclick=dismiss;
  dialog.addEventListener('cancel',e=>{e.preventDefault();dismiss();});
  function sheet(title,...nodes) {
    revision++;
    ui.shareProblem.textContent='';
    ui.shareTitle.textContent=title;
    body.replaceChildren(...nodes);
    body.scrollTop=0;
    if(!dialog.open) dialog.showModal();
  }
  async function commit(kind,fields={},then) {
    if (committing) return;
    const version=revision;
    committing=true;
    ui.shareProblem.textContent='正在处理…';
    try {
      const result=await request(kind,fields);
      if (revision===version) {
        if (then) then(result);
        else {
          if (result.spaceId) spaceId=result.spaceId;
          dismiss();setActive(true);
        }
      }
      if (!['preview','catalog'].includes(kind)) await refresh(true);
    } catch(e) {if (revision===version) ui.shareProblem.textContent=e.message;}
    finally {committing=false;}
  }
  const option=(title,note,fn,icon='folder')=>button('item',fn,logo('',icon),label(title,note),svg('next'));
  function pickSpace() {
    const filter=input('搜索工作区'),rows=el('div');
    const paint=()=>rows.replaceChildren(...list.spaces.filter(s=>matches(filter.value,s.name)).map(s=>
      option(s.name,s.members.length+' 位成员 · '+s.grants.length+' 个来源',()=>{
        spaceId=s.id;dismiss();setActive(true);
      })));
    filter.oninput=paint;paint();
    sheet('切换共享工作区',el('div','share-actions',action('创建工作区',create),action('加入工作区',join)),filter,rows);
  }
  function create() {
    const field=input('工作区名称');field.maxLength=80;
    sheet('创建共享工作区',field,text('hint','创建后可以添加多个工作区和单条会话，再邀请朋友加入。'),
      action('创建',()=>field.value.trim()&&commit('create',{name:field.value.trim()}),'primary wide'));
    field.focus();
  }
  function join() {
    const field=input('粘贴一次性邀请码');
    sheet('加入共享工作区',field,action('查看邀请',()=>{
      const code=field.value.trim();
      if (code) void commit('preview',{code},info=>sheet('确认加入',label(info.name,info.creator+' · '+info.count+' 位成员'),
        text('hint','只有主动添加的会话会被共享。'),info.joined?text('','你已经在此工作区。'):
          action('确认加入',()=>commit('join',{code}),'primary wide')));
    },'primary wide'));
  }
  function confirm(title,note,kind,fields) {
    sheet(title,text('',note),el('div','share-actions',action('取消',dismiss),
      action('确认',()=>commit(kind,fields),'primary')));
  }
  function invite() {
    const id=spaceId;
    sheet('邀请成员',text('hint','朋友在同一 RabiLink 服务器登录后，打开共享工作区，点「加入」。生成新码会使旧码失效。'),
      action('生成一次性邀请码',()=>commit('invite',{spaceId:id},data=>{
        const field=input('一次性邀请码',data.code);field.readOnly=true;
        const copy=action('复制邀请码',async()=>{
          field.select();
          try {
            if (navigator.clipboard?.writeText) await navigator.clipboard.writeText(data.code);
            else if (!document.execCommand('copy')) throw new Error();
            copy.textContent='已复制';
          } catch {field.focus();field.select();copy.textContent='请长按复制';}
        });
        sheet('邀请成员',field,copy,text('hint','邀请码用过一次即失效。'));
      }),'primary wide'),...(space().hasInvite?[action('撤销现有邀请码',()=>commit('revokeInvite',{spaceId:id}),'link')]:[]));
  }
  function manage() {
    const group=space(),id=group.id;
    const people=group.members.map(person=>el('div','share-line',label(person.name,[person.creator&&'创建者',person.mine&&'我'].filter(Boolean).join(' · ')),
      ...(group.admin&&!person.mine?[action('移除',()=>confirm('移除成员',person.name+' 将失去访问权，其分享的来源会一并撤下。','removeMember',
        {spaceId:id,memberId:person.id}),'link')]:[])));
    const grants=group.grants.map(g=>el('div','share-line',logo(g.provider),label(g.name,[g.owner.name,g.device,g.label,names[g.kind],
      g.canSend?'可发言':'仅查看',missing.includes(g.id)&&'暂不可用'].filter(Boolean).join(' · ')),
      ...(group.admin||g.owner.mine?[action('撤下',()=>confirm('停止共享',g.name+' 将从工作区撤下，原会话保留。','removeSource',{spaceId:id,grantId:g.id}),'link')]:[])));
    sheet(group.name,el('div','share-actions',...(group.admin?[action('邀请成员',invite)]:[]),action('添加来源',add)),
      el('h2','','成员 · '+people.length),...people,el('h2','','共享来源 · '+grants.length),...grants,
      action(group.admin?'解散工作区':'退出工作区',()=>confirm(group.admin?'解散工作区':'退出工作区',
        group.admin?'所有成员都将失去共享访问，原会话保留。':'你分享的来源会一并撤下。',group.admin?'delete':'leave',{spaceId:id}),'link share-danger'));
  }

  function searchable(title,rows,choose,empty='没有可用选项') {
    const filter=input('搜索'+title),listBox=el('div');
    const fill=()=>{
      const shown=rows.filter(r=>matches(filter.value,r.title,r.note));
      listBox.replaceChildren(...shown.map(row=>option(row.title,row.note,()=>choose(row))));
      if(!shown.length)listBox.append(text('hint',empty));
    };
    filter.oninput=fill;fill();sheet(title,filter,listBox);
  }
  function add() {
    const id=spaceId;
    const pcs=list.computers.filter(pc=>pc.online).map(pc=>({...pc,title:pc.name,note:'在线'}));
    searchable('我的电脑',pcs,pc=>{
      sheet(pc.name,text('hint','正在读取原电脑上的 Agent 端…'));
      void commit('catalog',{address:pc.address},data=>{
        const picked=new Map();
        let canSend=false;
        function agents() {
          const rows=data.sources.map(s=>({...s,title:s.label,note:s.computer+' · '+s.threads.length+' 个会话'}));
          searchable('Agent 端',rows,select,'没有可读的会话，请确认 Agent 已连接。');
        }
        function select(agent) {
          const filter=input('搜索工作区、路径或会话'),options=el('div','share-choices scroll');
          const tabs=el('div','seg'),summary=text('hint','');
          const access=el('input');access.type='checkbox';access.checked=canSend;
          const permission=el('label','share-line',access,'允许成员向原会话发言');
          const warning=text('hint','');
          const save=action('添加到工作区',()=>commit('add',{spaceId:id,address:pc.address,canSend:canSend&&!access.disabled,choices:
            Array.from(picked.values(),({sourceId,kind,key})=>({sourceId,kind,key}))}),'primary wide');
          let kind=agent.projects.length?'project':'thread';
          function count() {
            const all=[...picked.values()];
            save.disabled=!all.length;
            access.disabled=!all.some(r=>r.canSend);
            summary.textContent='已选 '+all.length+' 项'+(all.length?' · '+all.map(r=>r.label+' / '+r.name).join('、'):'');
            warning.textContent=(all.some(r=>r.kind!=='thread')?'包含所选范围内已有及新增的会话和历史记录。':'成员可查看所选会话的历史和后续消息。')+
              (canSend&&!access.disabled?'发送的指令会由原电脑上的 Agent 执行，仅向信任的成员开放。':'仅可查看。');
          }
          access.onchange=()=>{canSend=access.checked;count();};
          function show() {
            for(const tab of tabs.children)tab.setAttribute('aria-pressed',String(tab.value===kind));
            const groups=new Map(agent.projects.map(p=>[p.key,p.name]));
            const rows=kind==='project'?agent.projects.map(p=>({...p,note:p.path+' · '+p.count+' 个会话'})):
              kind==='thread'?agent.threads.map(s=>({...s,note:[groups.get(s.projectKey),s.updatedAt?.slice(0,10),!s.canSend&&'仅查看'].filter(Boolean).join(' · ')})):
                [{name:agent.label,note:'当前和以后新增的全部可用会话',key:agent.key}];
            filter.hidden=kind==='agent';
            const visible=rows.filter(row=>matches(filter.value,row.name,row.note));
            options.replaceChildren();
            let offset=0;
            const next=()=>{
              const batch=visible.slice(offset,offset+60);offset+=batch.length;
              for (const row of batch) {
                const check=el('input');check.type='checkbox';check.checked=picked.has(row.key);
                check.onchange=()=>{
                  if(check.checked) {
                    if(picked.size>=100){check.checked=false;ui.shareProblem.textContent='一次最多选择 100 项。';return;}
                    picked.set(row.key,{key:row.key,sourceId:agent.sourceId,kind,label:agent.label,name:row.name,canSend:row.canSend??agent.canSend});
                  } else picked.delete(row.key);
                  count();
                };
                options.append(el('label','share-line',check,label(row.name,row.note)));
              }
              if(offset<visible.length) {
                const more=action('加载更多',()=>{more.remove();next();},'link');
                options.append(more);
              }
            };
            if(!visible.length)options.append(text('hint','没有匹配项，试试其他工作区或单条会话。'));
            next();count();
          }
          for(const key of ['project','thread','agent']) {
            const tab=action(names[key],()=>{kind=key;filter.value='';show();},'');
            tab.value=key;tabs.append(tab);
          }
          filter.oninput=show;
          sheet('添加共享来源',action(pc.name+' · '+agent.label+'  ›',agents,'link'),tabs,filter,options,summary,permission,warning,save);
          show();
        }
        agents();
      });
    },'请在电脑上登录同一 RabiLink 账号，并保持在线。');
  }

  const drafts=new Map(),outbox=new Map();
  let messages=[],cursor,reading=false,readAgain=false,historyError='',writable=false;
  function leaveThread() {
    pageId++;
    if(selected)drafts.set(selected.key,ui.shareDraft.value);
    selected=undefined;readAgain=false;messages=[];cursor=undefined;reading=false;
    ui.shareDraft.value='';ui.shareMessages.replaceChildren();ui.shareHead.replaceChildren();
    ui.shareThread.hidden=true;
    if (ui.usage.hidden && ui.new.hidden)ui.sessions.hidden=false;
  }
  function open(row) {
    const scope=access(row)||row.access[0];
    selected={...row,scope,grantId:scope.grantId};
    pageId++;
    ui.sessions.hidden=true;ui.shareThread.hidden=false;
    ui.shareHead.replaceChildren(logo(row.provider),label(row.title,[scope.name,row.owner,row.device,row.label].filter(Boolean).join(' · ')));
    ui.shareDraft.value=drafts.get(row.key)||'';
    historyError='';messages=[];cursor=undefined;writable=false;reading=false;
    readAgain=false;void history();
  }
  const ref=row=>({spaceId:row.scope.spaceId,grantId:row.scope.grantId,threadKey:row.threadKey});
  const receipts={accepted:'已送达，等待会话更新',queued:'已排队',uncertain:'送达待确认',unknown:'送达待确认',failed:'未送达',sending:'正在发送'};
  function controls() {
    ui.shareOlder.hidden=!cursor;ui.shareOlder.disabled=reading;
    ui.shareRead.textContent=historyError||(reading&&!messages.length?'正在读取会话…':!writable?'仅可查看这条共享会话':'成员可见 · 发送到 '+selected.device+' · '+selected.label);
    ui.shareWrite.hidden=!writable||!!historyError;
    ui.shareSend.disabled=!ui.shareDraft.value.trim()||!writable;
  }
  function paint(scroll=false) {
    if(!selected)return;
    controls();
    const items=messages.concat(outbox.get(selected.key)||[]);
    const area=ui.shareMessages;
    const top=area.scrollTop,follow=area.scrollHeight-area.clientHeight-top<60;
    const rows=items.map(m=>{
      const mine=m.sender?.mine,bot=m.role==='assistant';
      const who=bot?selected.label:m.sender?.name||'原会话用户';
      const heading=span('share-author',who+(mine?' · 我':'')+'   '+when(Date.parse(m.time)));
      const msg=el('div','share-bubble',m.text);
      const line=el('article','share-message'+(mine?' mine':bot?' bot':''),heading,msg);
      if(m.queued||m.state)line.append(span('hint',m.queued?'已排队':receipts[m.state]));
      if(m.state==='uncertain'||m.state==='unknown')line.append(action('查回执',async()=>{
        try {Object.assign(m,await request('receipt',{...ref(selected),requestId:m.requestId}));}
        catch {m.state='uncertain';}
        paint();void history();
      },'link'));
      return line;
    });
    if(!items.length&&!reading&&!historyError)rows.push(text('hint','暂无可显示的消息。'));
    area.replaceChildren(...rows);
    area.scrollTop=scroll||follow?area.scrollHeight:top;
  }
  async function history(older=false) {
    if(!selected)return;
    if(reading){if(!older)readAgain=true;return;}
    const id=pageId, row=selected;
    reading=true;controls();
    try {
      const page=await request('read',{...ref(row),...(older?{cursor}:{})});
      if(id!==pageId)return;
      const at=messages.findIndex(m=>m.id===page.messages[0]?.id);
      const next=older?[...page.messages,...messages]:[...(at>0?messages.slice(0,at).filter(m=>!m.queued):[]),...page.messages];
      const merged=[...new Map(next.map(m=>[m.id,m])).values()];
      const received=new Set(merged.map(m=>m.deliveryId).filter(Boolean));
      const pending=outbox.get(row.key)||[];
      const changed=messages.length===0||pending.some(m=>received.has(m.deliveryId))||JSON.stringify(merged)!==JSON.stringify(messages);
      if(older||at<=0)cursor=page.nextCursor;
      outbox.set(row.key,pending.filter(m=>!received.has(m.deliveryId)));
      historyError='';writable=row.scope.canSend&&page.canSend;
      const area=ui.shareMessages,h=area.scrollHeight,top=area.scrollTop;
      messages=merged;reading=false;
      if(changed)paint();
      if(older)area.scrollTop=top+area.scrollHeight-h;
    }catch(e){
      if (id!==pageId)return;
      if(['WORKSPACE_ACCESS_DENIED','WORKSPACE_LOGIN_REQUIRED','WORKSPACE_SOURCE_UNAVAILABLE'].includes(e.code)){
        outbox.delete(row.key);leaveThread();drafts.delete(row.key);void refresh(true);return;
      }
      historyError=e.message;
    }finally{if(id===pageId){reading=false;controls();if(readAgain){readAgain=false;void history();}}}
  }
  async function submit(){
    const row=selected,prompt=ui.shareDraft.value.trim();
    if(!row||!writable||!prompt)return;
    const item={id:random(),role:'user',requestId:random(),text:prompt,time:new Date().toISOString(),sender:{name:list.me,mine:true},state:'sending'};
    outbox.set(row.key,[...outbox.get(row.key)||[],item]);
    ui.shareDraft.value='';drafts.delete(row.key);paint(true);
    try{Object.assign(item,await request('send',{...ref(row),requestId:item.requestId,prompt}));}
    catch {item.state='uncertain';}
    if(selected?.key===row.key){paint(true);void history();}
  }
  ui.shareBack.onclick=leaveThread;
  ui.shareOlder.onclick=()=>void history(true);
  ui.shareReload.onclick=()=>void history();
  ui.shareDraft.oninput=controls;
  ui.shareSend.onclick=submit;
  return {connect,devices,open,empty,get active(){return active;},get keys(){return sessions.map(row=>'shared:'+row.key);},
    back(){
      if(dialog.open)dismiss();
      else if(selected)leaveThread();
      else if(active)setActive(false);
      else return false;
      return true;
    }};
};
