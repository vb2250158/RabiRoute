(() => {
  'use strict';
  const ui = Object.fromEntries([...document.querySelectorAll('[id]')].map(node => [node.id,node]));
  const paths = {
    back:'m15 5-7 7 7 7', next:'m9 5 7 7-7 7', arrow:'M12 20V4m-7 7 7-7 7 7',
    call:'M6 3h2l2 5-2.6 2.2a16 16 0 0 0 6.4 6.4L16 14l5 2v2a3 3 0 0 1-3 3A17 17 0 0 1 3 6a3 3 0 0 1 3-3Z',
    close:'m6 6 12 12M6 18 18 6', plus:'M5 12h14M12 5v14', check:'m4 12 5 5L20 6',
    folder:'M3 7V5a1 1 0 0 1 1-1h6l2 2h8a1 1 0 0 1 1 1v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7Zm0 3h18',
    settings:'M3 6h5m4 0h9M3 12h11m4 0h3M3 18h3m4 0h11M8 6a2 2 0 1 0 4 0 2 2 0 1 0-4 0m6 6a2 2 0 1 0 4 0 2 2 0 1 0-4 0m-8 6a2 2 0 1 0 4 0 2 2 0 1 0-4 0',
    search:'M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0Zm-2 5 6 6',
    agent:'M9 5H6a3 3 0 0 0-3 3v9a3 3 0 0 0 3 3h12a3 3 0 0 0 3-3v-3M7 11l3 3-3 3m6-1h3m1-14c.6 3.7 1.3 4.4 5 5-3.7.6-4.4 1.3-5 5-.6-3.7-1.3-4.4-5-5 3.7-.6 4.4-1.3 5-5Z',
    model:'m3 7 9-5 9 5-9 5-9-5Zm0 5 9 5 9-5M3 17l9 5 9-5',
    role:'M16 8a4 4 0 1 1-8 0 4 4 0 1 1 8 0ZM4 20a8 6 0 0 1 16 0',
    shield:'m12 3 8 3v5c0 5-4 8-8 10-4-2-8-5-8-10V6l8-3Zm-3 9 2 2 4-5',
    skill:'M12 6v15M3 4c4-1 6 0 9 2 3-2 5-3 9-2v15c-4-1-6 0-9 2-3-2-5-3-9-2V4Z',
    mcp:'M8 7V3m8 4V3M5 7h14v3a7 7 0 0 1-14 0V7Zm7 10v4',
  };
  function icon(name) {
    const make = tag => document.createElementNS('http://www.w3.org/2000/svg',tag);
    const svg = make('svg'), path = make('path');
    svg.setAttribute('aria-hidden','true');
    svg.setAttribute('viewBox','0 0 24 24');
    path.setAttribute('d',paths[name]);
    svg.append(path);
    return svg;
  }
  for (const node of document.querySelectorAll('[data-icon]')) node.prepend(icon(node.dataset.icon));
  function el(tag,cls,...children) {
    const node = document.createElement(tag);
    if (cls) node.className = cls;
    node.append(...children);
    return node;
  }
  const hint = text => el('p','hint',text);
  function button(cls,fn,...children) {
    const node = el('button',cls,...children);
    node.addEventListener('click',fn);
    return node;
  }
  function item(title,note,fn,selected=false) {
    const copy = el('span','grow',el('span','title',title));
    if (note) copy.append(el('span','hint',note));
    const node = button('item',fn,copy,icon(selected ? 'check':'next'));
    if (selected) {
      node.classList.add('selected');
      node.setAttribute('aria-pressed','true');
    }
    return node;
  }
  const pending = new Map();
  function nextRequestId() {
    // WKWebView's inline document can lack secure-context randomUUID.
    if (crypto.randomUUID) return crypto.randomUUID();
    const bytes=crypto.getRandomValues(new Uint8Array(16));
    bytes[6]=(bytes[6]&15)|64;
    bytes[8]=(bytes[8]&63)|128;
    return [...bytes].map((n,i)=>([4,6,8,10].includes(i)?'-':'')+n.toString(16).padStart(2,'0')).join('');
  }
  function post(action,fields={}) {
    const data=JSON.stringify({action,requestId:fields.requestId||nextRequestId(),...fields});
    // MobileWorkspaceView discards oversized payloads before native dispatch.
    if (data.length>100_000) throw new Error('内容过长，请缩短后再试。');
    const bridge=window.webkit?.messageHandlers?.phoneAgent || window.phoneAgent;
    bridge.postMessage(data);
  }
  function request(action, fields={}) {
    const requestId = nextRequestId();
    return new Promise((resolve,reject)=>{
      pending.set(requestId,{resolve,reject});
      try { post(action,{...fields,requestId}); }
      catch (error) { pending.delete(requestId); reject(error); }
    });
  }
  window.phoneReply = (id,ok,result) => {
    const task = pending.get(id);
    if (!task) return;
    pending.delete(id);
    if (ok) task.resolve(result);
    else task.reject(new Error(result || '操作未完成，请检查设置。'));
  };
  const permissions = [
    ['workspaceWrite','写入工作目录','覆盖文件前会再次确认'],
    ['transcripts','查阅常驻转写','允许搜索当前账号的历史转写'],
    ['phone','控制手机','打开应用和操作屏幕前会再次确认'],
    ['glasses','修改眼镜组件','修改布局前会再次确认'],
    ['mcp','调用 MCP 工具','仅限此任务选中的服务'],
  ];
  const initialWorkspace = {id:'',name:'应用工作区',writable:true};
  // A missing permission is unsupported. An explicit false is a supported, disabled switch.
  const supported = key => typeof info.permissions[key]==='boolean';
  let info, entry, profile, config, staged, persona, reading=false, sending=false, busy=false, poll;
  let infoVersion=0, chatVersion=0, history=new Map(), hasMore=false;
  const panels=[];
  const current = () => panels.at(-1);
  const activeConfig = () => staged || config;
  const model = c => info.models.find(row=>row.id===c.model && row.available);
  const directories = () => [initialWorkspace,...info.directories];
  const directory = c => directories().find(row=>row.id===c.workspace);
  const service = c => info.services.find(row=>row.id===c.mcp);
  const empty = () => ({
    model:info.models.find(row=>row.available)?.id || '',workspace:'',mcp:'',skills:[],
    permissions:{...info.permissions},
  });
  function errorNotice(error,retry) {
    ui.issue.replaceChildren(error.message);
    if (retry) ui.issue.append(button('link',retry,'重新读取'));
  }
  async function readInfo() {
    const version=++infoVersion;
    const result=await request('info');
    if (version===infoVersion) info=result;
  }
  function panel(title,draw) {
    if (current()?.working) return;
    const page={title,draw};
    panels.push(page);
    if (!ui.sheet.open) ui.sheet.showModal();
    display(page);
  }
  function display(page) {
    ui.problem.textContent='';
    ui.find.hidden=true;
    ui.query.value='';
    ui.query.oninput=null;
    ui.previous.hidden=panels.length<2;
    ui.sheetTitle.textContent=page.title;
    ui.options.replaceChildren();
    ui.actions.replaceChildren();
    ui.options.scrollTop=0;
    page.draw(page);
  }
  function close() {
    panels.length=0;
    staged=null;
    ui.sheet.close();
    ui.options.replaceChildren();
    ui.actions.replaceChildren();
    ui.query.oninput=null;
    if (config) render();
  }
  function back() {
    if (current()?.working) return;
    if (panels.length<=1) return close();
    panels.pop();
    display(current());
  }
  window.phoneBack = () => {
    if (!ui.sheet.open) return false;
    back();
    return true;
  };
  ui.back.onclick=()=>post('close');
  ui.previous.onclick=back;
  ui.dismiss.onclick=()=>{ if (!current()?.working) close(); };
  ui.sheet.addEventListener('cancel',event=>{event.preventDefault();back();});
  function action(name,fn,cls='soft') {
    const page=current();
    const node=button(cls,async()=>{
      if (page.working) return;
      ui.problem.textContent='';
      page.working=true;
      node.disabled=true;
      const previous=node.textContent;
      node.textContent='处理中…';
      try { await fn(); }
      catch (error) { if (current()===page) ui.problem.textContent=error.message; }
      finally {
        page.working=false;
        node.disabled=false;
        node.textContent=previous;
      }
    },name);
    ui.actions.append(node);
    return node;
  }
  function search(rows,placeholder,emptyText='没有匹配项') {
    ui.find.hidden=false;
    ui.query.placeholder=placeholder;
    const list=el('div');
    const filter=()=>{
      const query=ui.query.value.trim().toLocaleLowerCase();
      const matches=rows.filter(row=>row.textContent.toLocaleLowerCase().includes(query));
      list.replaceChildren(...(matches.length ? matches:[hint(emptyText)]));
    };
    ui.query.oninput=filter;
    filter();
    ui.options.append(list);
  }
  async function readPanel(page,operation,fields,show) {
    const version=Symbol();
    page.reading=version;
    ui.options.replaceChildren(hint('正在读取…'));
    try {
      const result=await request(operation,fields);
      if (page!==current() || page.reading!==version) return;
      ui.options.replaceChildren();
      show(result);
    } catch (error) {
      if (page!==current() || page.reading!==version) return;
      ui.options.replaceChildren();
      ui.problem.textContent=error.message;
      action('重新读取',()=>display(page));
    }
  }
  function field(name,placeholder,type='text') {
    const input=el(type==='textarea'?'textarea':'input');
    if (type!=='textarea') input.type=type;
    input.autocomplete='off';
    input.spellcheck=false;
    input.placeholder=placeholder;
    ui.options.append(el('label','',name,input));
    return input;
  }
  function pickModel() {
    panel('选择模型',()=>{
      const c=activeConfig();
      search(info.models.map(row=>{
        const node=item(row.name,row.service+(row.available?'':' · 请重新登录'),()=>{
          c.model=row.id;back();
        },row.id===c.model);
        node.disabled=!row.available;
        return node;
      }),'搜索模型或服务',info.models.length?'没有匹配的模型':'先添加一个文本模型。');
      action('管理模型服务',()=>post('models'));
    });
  }
  function pickDirectory() {
    panel('选择工作目录',()=>{
      const c=activeConfig();
      const choose=id=>{
        if (c.workspace!==id) c.skills=[];
        c.workspace=id;
      };
      if (c.skills.length) ui.options.append(hint('切换目录后需要重新选择 Skill。'));
      search(directories().map(row=>item(row.name,row.writable?'可读写':'只读',()=>{
        choose(row.id);back();
      },row.id===c.workspace)),'搜索工作目录');
      action('选择手机目录',async()=>{
        const result=await request('chooseDirectory');
        info.directories=[result,...info.directories.filter(row=>row.id!==result.id)];
        choose(result.id);
        if (panels.length===1) close();
        else { panels.pop(); display(current()); }
      });
    });
  }
  function pickRole() {
    panel('选择人格',page=>{
      const choose=row=>{persona=row;back();};
      ui.actions.append(button('soft',()=>choose(null),'不绑定人格'));
      readPanel(page,'roles',{},({roles})=>{
        ui.actions.replaceChildren();
        const rows=[item('不绑定人格','直接使用本机 Agent',()=>choose(null),!persona)];
        for (const row of roles) rows.push(item(row.label,row.computer||'内置人格',()=>choose(row),
          row.id===persona?.id && row.worker===persona?.worker));
        search(rows,'搜索人格或电脑');
      });
    });
  }
  function pickPermissions() {
    panel('任务权限',()=>{
      const c=activeConfig();
      for (const [key,title,note] of permissions) {
        if (!supported(key)) continue;
        const toggle=button('item',()=>{
          c.permissions[key]=!c.permissions[key];
          toggle.setAttribute('aria-checked',String(c.permissions[key]));
        },el('span','grow',el('span','title',title),el('span','hint',note)),el('span','switch'));
        toggle.setAttribute('role','switch');
        toggle.setAttribute('aria-checked',String(c.permissions[key]));
        ui.options.append(toggle);
      }
      if (supported('phone')) ui.options.append(button('link',()=>post('control'),'管理手机控制授权'));
      ui.actions.append(button('primary',back,'完成'));
    });
  }
  function addSkill() {
    panel('添加 Skill',()=>{
      const name=field('名称','例如，周报整理');
      const text=field('指令','粘贴 SKILL.md 正文，或从文件导入','textarea');
      const save=async fromFile=>{
        const c=activeConfig();
        const data={workspace:c.workspace,name:name.value.trim()};
        if (!data.name) throw new Error('请填写 Skill 名称。');
        if (!fromFile) {
          data.text=text.value.trim();
          if (!data.text) throw new Error('请填写 Skill 指令。');
        }
        const result=await request(fromFile?'importSkill':'saveSkill',data);
        if (!c.skills.includes(result.id)) c.skills.push(result.id);
        panels.pop();
        display(current());
      };
      action('导入文件',()=>save(true));
      action('保存并选用',()=>save(false),'primary');
    });
  }
  function pickSkills() {
    panel('选择 Skill',page=>{
      const c=activeConfig();
      readPanel(page,'skills',{workspace:c.workspace},({skills})=>{
        const present=new Set(skills.map(row=>row.id));
        const missing=c.skills.filter(id=>!present.has(id)).map(id=>({id,name:'未找到 · '+id}));
        ui.options.append(hint('已选 Skill 的指令会随任务发给模型。仅使用你信任的内容。'));
        search([...skills,...missing].map(row=>{
          const toggle=item(row.name,'',()=>{
            const active=!c.skills.includes(row.id);
            c.skills=active?[...c.skills,row.id]:c.skills.filter(id=>id!==row.id);
            toggle.setAttribute('aria-pressed',String(active));
            toggle.classList.toggle('selected',active);
            toggle.lastElementChild.replaceWith(icon(active?'check':'plus'));
          },c.skills.includes(row.id));
          if (!c.skills.includes(row.id)) {
            toggle.lastElementChild.replaceWith(icon('plus'));
            toggle.setAttribute('aria-pressed','false');
          }
          return toggle;
        }),'搜索 Skill',skills.length?'没有匹配项':'当前目录没有 Skill，可导入或直接填写指令。');
        ui.actions.append(button('soft',addSkill,'添加 Skill'),button('primary',back,'完成'));
      });
    });
  }
  function addMcp() {
    panel('添加 MCP 服务',()=>{
      const name=field('服务名称','例如，项目文档');
      const url=field('服务地址','https://example.org/mcp','url');
      const token=field('访问令牌（可选）','只填令牌，不含 Bearer 前缀','password');
      ui.options.append(hint('使用 Streamable HTTP。令牌保存在本机，连接时会发给此服务。'));
      action('保存服务',async()=>{
        if (!name.value.trim() || !url.value.trim()) throw new Error('请填写服务名称和地址。');
        const service=await request('saveMcp',{name:name.value.trim(),url:url.value.trim(),token:token.value.trim()});
        token.value='';
        info.services.push(service);
        panels.pop();
        display(current());
      },'primary');
    });
  }
  function mcpDetail(row) {
    panel(row.name,()=>{
      const c=activeConfig();
      ui.options.append(hint(row.url),hint(row.hasToken?'已配置令牌':'未使用令牌'));
      const tools=el('div');
      ui.options.append(tools);
      action('测试连接',async()=>{
        const result=await request('probeMcp',{id:row.id});
        tools.replaceChildren(hint('已连接，找到 '+result.tools.length+' 个工具。'));
        for (const tool of result.tools) tools.append(el('strong','',tool.name),hint(tool.description||''));
      });
      ui.actions.append(button('soft danger',()=>panel('移除服务？',()=>{
        ui.options.append(hint('将从本机移除「'+row.name+'」及保存的令牌。'));
        ui.actions.append(button('soft',back,'取消'));
        action('确认移除',async()=>{
          await request('removeMcp',{id:row.id});
          info.services=info.services.filter(item=>item.id!==row.id);
          if (c.mcp===row.id) c.mcp='';
          panels.splice(-2);
          display(current());
        },'soft danger');
      }),'移除'));
      ui.actions.append(button('primary',()=>{
        c.mcp=row.id;
        panels.pop();
        back();
      },'选用服务'));
      if (!c.permissions.mcp) tools.before(hint('选用后还需在任务权限中开启「调用 MCP 工具」。'));
    });
  }
  function pickMcp() {
    panel('MCP 服务',()=>{
      const c=activeConfig();
      const none=item('不使用 MCP','',()=>{c.mcp='';back();},!c.mcp);
      search([none,...info.services.map(row=>item(row.name,row.url,()=>mcpDetail(row),row.id===c.mcp))],'搜索服务');
      ui.actions.append(button('soft',addMcp,'添加 MCP 服务'));
    });
  }
  function browseFiles() {
    const workspace=config.workspace;
    panel('工作区文件',page=>readPanel(page,'files',{workspace},({files})=>{
      search(files.map(file=>item(file.name,numericBytes(file.bytes),()=>{
        panel(file.name,detail=>readPanel(detail,'file',{workspace,name:file.name},({text})=>{
          ui.options.append(el('pre','',text));
        }));
      })),'搜索文件名',files.length?'没有匹配的文件':'这个目录还没有可查看的文件。');
    }));
  }
  function numericBytes(n) {
    return n<1024 ? n+' B' : (n/1024).toFixed(1)+' KB';
  }
  function choices(c,includeModel=true) {
    const row=(glyph,title,detail,fn,invalid=false)=>button('',fn,icon(glyph),title,
      el('span','cut value'+(invalid?' unavailable':''),detail),icon('next'));
    const count=permissions.filter(([key])=>supported(key)&&c.permissions[key]).length;
    const primary=el('div','config');
    if (includeModel) primary.append(row('model','模型',model(c)?.name||'选择模型',pickModel,!model(c)));
    primary.append(row('folder','工作目录',directory(c)?.name||'目录不可用',pickDirectory,!directory(c)));
    if (!profile) primary.append(row('role','人格',persona?.label||'不绑定',pickRole));
    else if (profile.role) {
      const personaNote=el('p','hint','当前人格 · '+profile.name);
      primary.append(personaNote);
    }
    const mcp=c.mcp ? service(c)?.name||'服务不可用' : '未连接';
    const tools=el('div','config',
      row('shield','任务权限',count?'已开启 '+count+' 项':'全部关闭',pickPermissions),
      row('skill','Skill',c.skills.length?'已选 '+c.skills.length+' 项':'未选择',pickSkills),
      row('mcp','MCP',mcp+(c.mcp&&!c.permissions.mcp?' · 权限关闭':''),pickMcp,c.mcp&&!service(c)));
    return [primary,tools];
  }
  function copyConfig(row) {
    return {model:row.model,workspace:row.workspace||'',skills:[...(row.skills||[])],
      mcp:row.mcp||'',permissions:{...info.permissions,...row.permissions}};
  }
  function settings(showModels=false) {
    if (sending || busy) return;
    staged=copyConfig(profile);
    panel('任务设置',()=>{
      ui.options.append(...choices(staged),hint('保存后，后续消息使用新设置。切换模型会将近期对话发给新服务。'));
      action('保存设置',async()=>{
        profile=await request('configure',{sessionId:profile.id,...staged});
        config=copyConfig(profile);
        close();
      },'primary');
    });
    if (showModels) pickModel();
  }
  function render() {
    const fresh=!profile;
    const chosen=model(config);
    ui.title.textContent=fresh?'本机 Agent':profile.title;
    ui.subtitle.hidden=fresh;
    ui.subtitle.textContent=fresh?'':(profile.role?profile.name:'本机 Agent')+' · '+(directory(config)?.name||'目录不可用');
    ui.files.hidden=false;
    ui.settings.hidden=fresh;
    ui.call.hidden=fresh || info.capabilities?.call===false;
    ui.composer.hidden=false;
    ui.intro.hidden=!fresh;
    ui.notice.hidden=!fresh;
    ui.text.rows=fresh?3:2;
    ui.choices.replaceChildren(...(fresh?choices(config):[]));
    ui.model.querySelector('span').textContent=chosen?.name||(info.models.some(m=>m.available)?'选择模型':'添加模型');
    ui.model.setAttribute('aria-label','对话模型，'+ui.model.querySelector('span').textContent);
    ui.call.disabled=sending;
    ui.settings.disabled=ui.model.disabled=busy||sending;
    ui.choices.inert=sending;
    ui.text.readOnly=sending;
    ui.thinking.hidden=!busy;
    updateSubmit();
  }
  function updateSubmit() {
    const text=ui.text.value.trim();
    const name=profile?'发送':text?'新建并发送':'新建会话';
    ui.submit.querySelector('span').textContent=sending?'提交中…':name;
    ui.submit.disabled=busy||reading||sending||!model(config)||!directory(config)||!!(profile&&!text);
    ui.submit.setAttribute('aria-busy',String(sending));
  }
  function message(row) {
    const failed=['failed','interrupted'].includes(row.status);
    const fromCall=row.source==='callAgent';
    const mine=row.role==='user' && !fromCall;
    const label=fromCall ? (row.role==='user'?'通话 Agent 转达':'通话 Agent') :
      failed ? (row.status==='failed'?'任务失败':'任务中断') : (profile.role?profile.name:'本机 Agent');
    const result=el('article',mine?'mine':'response');
    if (!mine) result.append(el('div',failed?'hint danger':'hint',icon(fromCall?'call':'agent'),label));
    if (!row.text) return result;
    const template=document.createElement('template');
    template.innerHTML=RabiChat.chatMarkdown(row.text);
    for (const node of template.content.querySelectorAll('img,a')) {
      node.replaceWith(document.createTextNode(node.alt||node.textContent||node.href||''));
    }
    result.append(template.content);
    return result;
  }
  async function messages(older=false) {
    if (reading || !profile || document.hidden) return;
    const version=chatVersion;
    reading=true;
    clearTimeout(poll);
    ui.older.disabled=true;
    const before=older?history.keys().next().value:undefined;
    try {
      const result=await request('messages',{sessionId:profile.id,before});
      if (version!==chatVersion) return;
      const rows=result.messages.map(row=>[row.id,row]);
      const height=ui.content.scrollHeight, top=ui.content.scrollTop;
      const follow=height-top-ui.content.clientHeight<64 || !history.size;
      const changed=rows.some(([id,row])=>{
        const previous=history.get(id);
        return !previous || previous.status!==row.status || previous.text!==row.text;
      });
      if (older || !history.size) hasMore=result.hasMore;
      history=older?new Map([...rows,...history]):new Map([...history,...rows]);
      const latest=[...history.values()];
      const inProgress=result.activity.status==='thinking';
      if (!older) busy=inProgress;
      if (!older && latest.length && profile.title==='新会话') profile.title=latest[0].text.slice(0,36);
      if (changed) ui.messages.replaceChildren(...latest.filter(row=>row.status!=='generating').map(message));
      ui.older.hidden=!hasMore;
      ui.issue.replaceChildren();
      render();
      if (older) ui.content.scrollTop=top+ui.content.scrollHeight-height;
      else if (follow) ui.content.scrollTop=ui.content.scrollHeight;
      if (busy) poll=setTimeout(()=>messages(),900);
    } catch (error) { errorNotice(error,()=>messages(older)); }
    finally { reading=false;ui.older.disabled=false;updateSubmit(); }
  }
  async function submit() {
    if (ui.submit.disabled||sending) return;
    sending=true;
    const text=ui.text.value.trim();
    ui.issue.replaceChildren();
    render();
    try {
      if (!profile) {
        profile=await request('create',{...config,role:persona?.id||'',worker:persona?.worker||''});
        config=copyConfig(profile);
        ++chatVersion;
      }
      if (text) {
        const result=await request('submit',{sessionId:profile.id,text});
        if (!result.accepted || result.sessionId!==profile.id) throw new Error('未能确认发送结果，请先核对原会话。');
        ui.text.value='';
        ui.content.scrollTop=ui.content.scrollHeight;
        busy=true;
      }
      await messages();
    } catch (error) { errorNotice(error); }
    finally { sending=false;render(); }
  }
  function newTask() {
    persona=null;
    profile=null;
    config=empty();
    ui.compose.hidden=true;
    ui.text.value=entry.draft||'';
    ui.issue.replaceChildren();
    render();
  }
  function sessions() {
    ui.title.textContent='本机会话';
    ui.compose.hidden=false;
    ui.choices.replaceChildren();
    for (const row of info.sessions) {
      ui.choices.append(item(row.title,[row.busy?'进行中':'',row.provider,row.role?row.name:''].filter(Boolean).join(' · '),()=>select(row.id)));
    }
    if (!info.sessions.length) ui.choices.append(hint('还没有本机会话。'),button('soft wide',newTask,'新建会话'));
  }
  async function select(sessionId) {
    if (reading) return;
    reading=true;
    ui.choices.inert=true;
    ui.compose.disabled=true;
    ui.issue.textContent='正在打开会话…';
    try {
      profile=await request('select',{sessionId});
      config=copyConfig(profile);
      ++chatVersion;
      ui.compose.hidden=true;
      busy=!!profile.busy;
      ui.issue.replaceChildren();
      render();
    } catch (error) { errorNotice(error,()=>select(sessionId));return; }
    finally { reading=false;ui.choices.inert=false;ui.compose.disabled=false; }
    await messages();
  }
  window.phoneResume=async()=>{
    if (!info) return;
    try {
      await readInfo();
      if (config && !profile && !config.model) config.model=empty().model;
      if (config) render();
      else sessions();
      if (current()?.title==='选择模型') display(current());
      if (profile && !sending) await messages();
    } catch (error) { errorNotice(error,window.phoneResume); }
  };
  async function boot() {
    ui.issue.textContent='正在读取…';
    try {
      await readInfo();
      ui.issue.replaceChildren();
      if (entry.entry==='phoneSession') return select(entry.sessionId);
      if (entry.entry==='phoneSessions') return sessions();
      newTask();
      if (entry.entry==='phoneFiles') browseFiles();
    } catch (error) { errorNotice(error,boot); }
  }
  window.renderPhoneAgent=data=>{
    const root=document.documentElement;
    root.dataset.dark=String(data.dark===true);
    for (const [name,value] of Object.entries(data.palette||{})) root.style.setProperty('--'+name,value);
    if (!entry) {entry=data;boot();}
  };
  ui.model.onclick=()=>profile?settings(true):pickModel();
  ui.text.oninput=updateSubmit;
  ui.submit.onclick=submit;
  ui.settings.onclick=()=>settings();
  ui.call.onclick=()=>post('call',{sessionId:profile.id});
  ui.files.onclick=browseFiles;
  ui.compose.onclick=newTask;
  ui.older.onclick=()=>messages(true);
})();
