const paths = {
  plus:'M12 5v14M5 12h14', next:'m9 5 7 7-7 7', check:'m4 12 5 5L20 6',
  chat:'M5 4h14a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H9l-6 4V6a2 2 0 0 1 2-2ZM8 9h8M8 13h5',
  files:'M3 18V6a2 2 0 0 1 2-2h5l2 3h7a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2ZM3 10h18',
  role:'M17 8a5 5 0 1 1-10 0 5 5 0 1 1 10 0ZM3 21c0-4 4-6 9-6s9 2 9 6',
  phone:'M8 2h8q3 0 3 3v14q0 3-3 3H8q-3 0-3-3V5q0-3 3-3ZM11 18h2',
  glasses:'M2 11h8v4a3 3 0 0 1-3 3H5a3 3 0 0 1-3-3Zm12 0h8v4a3 3 0 0 1-3 3h-2a3 3 0 0 1-3-3Zm-4 2h4M2 11l2-5h2m16 5-2-5h-2',
  model:'M12 2 2 7l10 5 10-5-10-5ZM2 12l10 5 10-5M2 17l10 5 10-5',
  audio:'M4 10v4M8 6v12M12 3v18M16 7v10M20 10v4',
  voice:'M3 9h4l5-4v14l-5-4H3zM16 9a4 4 0 0 1 0 6m2-9a8 8 0 0 1 0 12',
};

function el(tag, cls, text) {
  const item = document.createElement(tag);
  if (cls) item.className = cls;
  if (text) item.textContent = text;
  return item;
}
function icon(name) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg','svg');
  svg.setAttribute('viewBox','0 0 24 24');
  svg.setAttribute('aria-hidden','true');
  const path = document.createElementNS(svg.namespaceURI,'path');
  path.setAttribute('d', paths[name]);
  svg.append(path);
  return svg;
}
function illustration() {
  const svg = icon('phone');
  svg.setAttribute('viewBox','0 0 76 76');
  svg.replaceChildren();
  const part = (tag, attrs) => {
    const node = document.createElementNS(svg.namespaceURI,tag);
    for (const [key,value] of Object.entries(attrs)) node.setAttribute(key,value);
    svg.append(node);
  };
  part('circle',{cx:38,cy:38,r:32,fill:'var(--mab-accent-border)',stroke:'none'});
  part('rect',{x:20,y:6,width:36,height:64,rx:9,fill:'var(--mab-surface)',stroke:'currentColor','stroke-width':2.6});
  part('path',{d:'M34 12h8M34 64h8','stroke-width':2.8});
  part('rect',{x:33,y:20,width:39,height:29,rx:10,fill:'var(--mab-accent)',stroke:'none'});
  part('path',{d:'M42 42v12l12-10',fill:'var(--mab-accent)',stroke:'none'});
  part('path',{d:'M42 34v2m5-5v8m5-12v16m5-13v10m5-7v4','stroke-width':2.5,stroke:'var(--mab-on-accent)'});
  part('path',{d:'M10 16v10m-5-5h10M8 49v6m-3-3h6','stroke-width':2.5});
  return svg;
}

export function createPhoneAgent({ ui, native, request, selectedModel, newRequestId, label, enter, canSwitch, setVoiceModel, pause, resume }) {
  const sheet = ui.agentSheet, content = ui.agentContent, footer = ui.agentFooter;
  let snapshot, route, active = '', history = [], draft, working = false, switching = false;
  let revision = 0, loading = false, fromServices = false, direct = false;
  const mode = () => direct ? 'duplex' : active ? 'sessions' : 'delivery';
  function showMode() {
    ui.agentModes.hidden = false;
    ui.phoneMode.setAttribute('aria-pressed', String(!direct && Boolean(active)));
    ui.deliveryMode.setAttribute('aria-pressed', String(!direct && !active));
    ui.duplexMode.setAttribute('aria-pressed', String(direct));
    ui.currentModeSettings.hidden = false;
    ui.modeSettings.hidden = false;
    ui.modeSettingsLabel.textContent = direct ? '双工设置' : active ? 'Agent 设置' : '投递设置';
    ui.currentModeLabel.textContent = direct ? '双工模式设置' : active ? 'Agent 模式设置' : '投递模式设置';
    ui.agentMenu.setAttribute('aria-label', active ? '会话与设置' : '本机会话与设置');
  }
  function failure(error) {
    ui.agentError.hidden = false;
    ui.agentError.textContent = label[error.message] || '本机设置暂时不可用，请重试。';
  }
  function page(title) {
    ui.agentTitle.textContent = title;
    content.replaceChildren();
    ui.agentError.hidden = true;
    footer.hidden = true;
    footer.replaceChildren();
    content.scrollTop = 0;
    if (!sheet.open) {
      pause();
      sheet.showModal();
    }
  }
  function close() {
    if (working) return;
    ++revision;
    route = undefined;
    history = [];
    if (sheet.open) sheet.close();
    if (!switching && fromServices) native.close();
    else if (!switching) resume();
  }
  function back() {
    if (!sheet.open) return false;
    if (working) return true;
    if (history.length) display(history.pop());
    else close();
    return true;
  }
  function button(text, run, cls) {
    const node = el('button',cls,text);
    node.type = 'button';
    node.addEventListener('click', () => { if (!working) void run(); });
    return node;
  }
  function primary(title, run, glyph) {
    const action = button('',run);
    if (glyph) action.append(icon(glyph));
    action.append(document.createTextNode(title));
    footer.replaceChildren(action);
    footer.hidden = false;
    return action;
  }
  function row(glyph, title, detail, run, selected = false) {
    const item = button('',run,'agent-row');
    const mark = el('span','agent-glyph');
    mark.append(icon(glyph));
    const copy = el('span');
    copy.append(el('strong','',title));
    if (detail) copy.append(el('small','',detail));
    item.dataset.symbol = glyph;
    item.append(mark,copy,icon(selected ? 'check' : 'next'));
    if (selected) item.setAttribute('aria-pressed','true');
    return item;
  }
  function hint(text) { content.append(el('p','agent-hint',text)); }
  function heading(title) { content.append(el('h3','',title)); }
  function lead(title,body) {
    const hero = el('div','agent-lead'), copy = el('div');
    copy.append(el('strong','',title), el('p','',body));
    hero.append(copy,illustration());
    content.append(hero);
  }
  function searchable(items, placeholder, always = false) {
    const list = el('div');
    if (always || items.length > 3) {
      const search = el('input');
      search.type = 'search';
      search.placeholder = placeholder;
      search.setAttribute('aria-label', placeholder);
      search.addEventListener('input', () => {
        const query = search.value.trim().toLocaleLowerCase();
        const filtered = items.filter(item => item.textContent.toLocaleLowerCase().includes(query));
        list.replaceChildren(...filtered);
        if (!filtered.length) list.append(el('p','agent-hint','没有匹配的结果'));
      });
      content.append(search);
    }
    list.append(...items);
    content.append(list);
  }
  function navigate(key, extra = {}) {
    if (route) history.push({...route, scroll:content.scrollTop});
    display({key,...extra});
  }
  async function load() {
    const version = ++revision;
    const data = await request('agent-info');
    if (version !== revision) return false;
    snapshot = data;
    return true;
  }
  const roleById = id => snapshot.roles.find(item => item.id === id);
  const byId = id => snapshot.sessions.find(item => item.id === id);
  const modelById = id => snapshot.models.find(item => item.id === id && item.available);
  function activeRole() {
    const session = byId(active);
    if (!session) return roleById(snapshot.role);
    const choice = roleById(session.role);
    // Identical persona ids on two PCs are not the same saved persona.
    return choice && (choice.id === '@phone.default' || session.worker === snapshot.worker)
      ? choice : {id:session.role,label:session.name,existing:active,localOnly:true};
  }
  const usable = () => snapshot.models.filter(item => item.available);
  function prepare(force = false, role = activeRole()) {
    const selected = byId(active) || byId(snapshot.last);
    draft = {force, role, model:modelById(selected?.model)?.id || usable()[0]?.id || '', requestId:newRequestId()};
  }
  function selectableRoles() {
    const current = activeRole();
    const list = (snapshot.roles || []).filter(item => !direct || item.id !== '@phone.default' || item.existing);
    if (!current?.localOnly) return list;
    return [current,...list.filter(item=>item.id !== current.id)];
  }
  async function choosePhoneRole(id) {
    if (loading || working || !canSwitch()) return;
    try {
      if (!await load()) return;
      const current = activeRole();
      if (current?.id === id) return;
      const role = selectableRoles().find(item=>item.id === id);
      if (!role) throw new Error('PHONE_AGENT_ROLE_CHANGED');
      if (role.existing) return await switchTo('agent-select',{sessionId:role.existing,keepDirect:direct});
      if (direct) return await returnToComputer(role);
      prepare(false,role);
      history = [];
      await display({key:'setup'});
    } catch (error) {
      page('切换角色');
      failure(error);
    }
  }
  async function useComputerRole(role) {
    if (working || !canSwitch()) return;
    working = true;
    try {
      const before = await request('state',{force:true,readDelivery:true});
      if (before.hostSettings?.personaId !== role.id) {
        if (!before.capabilities?.mobilePersonaSelection ||
            !before.hostSettings?.personas?.some(item=>item.id===role.id)) throw new Error('PHONE_AGENT_ROLE_CHANGED');
        await request('select-persona',{sessionId:before.sessionId,personaId:role.id});
        const after = await request('state',{force:true,readDelivery:true});
        if (after.hostSettings?.personaId !== role.id) throw new Error('PHONE_AGENT_ROLE_CHANGED');
      }
    } catch (error) {
      failure(error);
      return;
    } finally { working = false; }
    return switchTo('agent-select',{sessionId:'',keepDirect:route?.keepDirect===true});
  }
  async function returnToComputer(target) {
    if (working) return;
    if (!canSwitch()) { page('继续当前会话'); failure(new Error('PHONE_AGENT_BUSY')); return; }
    if (!active) return select('',false);
    // Choosing a different source must never silently redirect the next utterance.
    history = [];
    page('连接配对电脑');
    try {
      const version = ++revision;
      await request('state',{force:true,readDelivery:true});
      if (!sheet.open || revision !== version || !await load()) return;
      const current = activeRole();
      const same = current && !current.localOnly && current.id !== '@phone.default';
      const desired = target || (same ? current : roleById(snapshot.role));
      if (!desired) throw new Error('PHONE_AGENT_ROLE_UNAVAILABLE');
      if (!target && same && desired.id === snapshot.role) return select('',false);
      route = {key:'computer',keepDirect:!!target && direct};
      page(target ? '切换角色' : '回到电脑会话');
      lead('和' + desired.label + '继续聊',target ? '双工模式会使用配对电脑上的这个角色。'
        : same ? '继续使用这个角色在配对电脑上的会话。手机上的聊天记录会保留。'
        : '当前角色仅保存在手机上。投递模式会回到配对电脑上的角色会话。');
      primary(target ? '使用这个角色' : '回到电脑会话',()=>useComputerRole(desired),'chat');
    } catch (error) {
      if (!sheet.open) return;
      failure(error);
      primary('重新连接',()=>returnToComputer(target));
    }
  }
  async function switchTo(operation, args, text = false) {
    if (working) return;
    if (!canSwitch()) {
      if (!sheet.open) page('继续当前会话');
      failure(new Error('PHONE_AGENT_BUSY'));
      return;
    }
    working = true;
    if (!sheet.open) page('切换会话');
    sheet.setAttribute('aria-busy','true');
    ui.agentError.hidden = true;
    const action = footer.querySelector('button');
    const old = action?.textContent;
    if (action) { action.disabled = true; action.textContent = operation === 'agent-create' ? '正在载入人格…' : '正在打开…'; }
    try {
      const result = await request(operation, args);
      active = result.active;
      direct = result.direct === true;
      if (operation === 'agent-duplex') snapshot.duplex = args;
      if (operation === 'agent-create' && !byId(active)) {
        const role = draft.role;
        snapshot.sessions.unshift({id:active,role:role.id,name:role.label,worker:snapshot.worker,model:args.model});
        role.existing = active;
      }
      fromServices = false;
      working = false;
      switching = true;
      close();
      showMode();
      await enter(active,text);
    } catch (error) {
      if (action) { action.disabled = false; action.textContent = old; }
      else primary('重试', () => switchTo(operation,args,text));
      failure(error);
    } finally {
      sheet.setAttribute('aria-busy','false');
      working = false;
      switching = false;
    }
  }
  const select = (sessionId, text = true) => switchTo('agent-select',{sessionId},text);
  function showSessions() {
    page('本机 Agent');
    if (snapshot.sessions.length) {
      heading('本机会话');
      searchable(snapshot.sessions.map(item => row('chat', item.title,
        item.name + ' · ' + new Date(item.updated).toLocaleDateString('zh-CN'), () => select(item.id), item.id === active)), '搜索本机会话');
    } else {
      lead('把任务交给手机', '用本机配置的模型对话、整理文件，也能联动智能眼镜。');
      hint('选好文本模型后，当前角色就能在手机上工作。');
    }
    if (active) content.append(row('model','对话模型',byId(active)?.provider,() => navigate('replace')));
    heading('本机工具');
    content.append(row('files','工作区','查看本机 Agent 保存的文件',() => navigate('files')));
    content.append(row('phone','控制手机',snapshot.control ? '已授权，操作前会向你确认' : '设置屏幕共享和无障碍服务',() => navigate('control')));
    const glasses = snapshot.glasses || {};
    const status = glasses.wearing === true ? '正在佩戴' : glasses.wearing === false ? '已摘下' :
      glasses.connected ? '已连接，佩戴状态未知' : '未连接';
    content.append(row('glasses','眼镜组件',status + ' · ' + (glasses.link || '设置布局'), () => native.openAgentSetup('glasses')));
    showSpeech();
    primary('新建会话', () => { prepare(true); navigate('setup'); }, 'plus');
  }
  function showSpeech() {
    heading('识别和播报');
    for (const [kind,name,glyph] of [['asr','语音识别','audio'],['tts','回复播报','voice']]) {
      const choice = selectedModel(kind);
      const local = snapshot.speech?.find(item => item.id === choice?.model && item.capability === kind);
      const detail = choice?.machine === '@phone' ? local ? '本机 · ' + local.name : '本机模型有变，请重新选择'
        : choice ? '电脑 · ' + choice.model : '跟随配对电脑';
      content.append(row(glyph,name,detail,()=> { fromServices = false; close(); setVoiceModel(kind); }));
    }
    hint('插话时会暂停播报。新的常驻转写也使用这里的识别模型。');
  }
  function showDelivery() {
    page('投递模式设置');
    const current = roleById(snapshot.role);
    lead(current ? '继续和 ' + current.label + ' 聊天' : '在电脑上继续会话', '语音转成文字后，发到配对电脑上的原会话，保留之前的聊天记录。');
    showSpeech();
    primary('完成',close,'check');
  }
  const tones = ['marin','cedar','alloy','ash','ballad','coral','echo','sage','shimmer','verse'];
  const toneLabel = id => id ? id[0].toUpperCase()+id.slice(1) : '';
  const availableStreams = () => (snapshot.streams || []).filter(item=>item.available);
  function directSetup() {
    page('双工模式设置');
    const models = availableStreams();
    const prior = snapshot.duplex;
    if (!draft) draft = {model:prior?.model ?? models[0]?.id ?? '',voice:prior?.voice ?? 'marin',
      silenceMs:prior?.silenceMs ?? 600,interrupt:prior?.interrupt ?? true,subtitles:prior?.subtitles ?? true};
    const stream = models.find(item=>item.id === draft.model);
    const current = activeRole()?.label;
    lead(current ? '与 ' + current + ' 实时交谈' : '直接用语音和角色对话',
      '实时语音模型直接收听和回答。常驻转写仍使用全局设置。');
    if (!current) hint('在语音助手底部选好角色，再切换到双工模式。');
    if (!models.length) {
      heading('添加实时语音模型');
      hint('填写兼容 OpenAI Realtime 的服务地址、密钥和模型名称。保存后会回到这里。');
      primary('添加双工语音模型',()=>native.addSpeechModel ? native.addSpeechModel('realtime') : native.openPhoneModels(),'plus');
      return;
    }
    content.append(row('audio','双工模型',stream ? stream.service+' · '+stream.name : '已选服务不可用，请重新选择',()=>navigate('directModels')));
    content.append(row('voice','音色',toneLabel(draft.voice),()=>navigate('tones')));
    heading('对话节奏');
    const delays = el('div','mode-options');
    delays.setAttribute('role','group');
    delays.setAttribute('aria-label','停顿多久开始回答');
    for (const [value,title] of [[360,'更快'],[600,'自然'],[1000,'等我说完']]) {
      const option = button(title,()=>{draft.silenceMs=value; directSetup();});
      option.setAttribute('aria-pressed',String(draft.silenceMs===value));
      delays.append(option);
    }
    content.append(delays);
    hint('停顿 '+(draft.silenceMs/1000)+' 秒后，角色开始回答。');
    for (const [key,title] of [['interrupt','插话时停止播报'],['subtitles','显示我的实时字幕']]) {
      const option=button(title,()=>{
        draft[key]=!draft[key];
        option.setAttribute('aria-checked',String(draft[key]));
      },'mode-toggle');
      option.setAttribute('role','switch');
      option.setAttribute('aria-checked',String(draft[key]));
      option.append(el('span'));
      content.append(option);
    }
    hint('语音、角色信息和唤醒前文会发给所选服务。实时对话和字幕可能收费。戴耳机可减少回声。');
    const submit = primary(direct ? '保存设置' : '使用双工模式',()=>switchTo('agent-duplex',{...draft},false),'check');
    submit.disabled = !stream || !current;
  }
  function directPicker(voices) {
    page(voices ? '选择音色' : '选择双工模型');
    const choices = voices ? tones.map(id => ({id,name:toneLabel(id)})) : availableStreams();
    const field=voices?'voice':'model';
    searchable(choices.map(item=>row(voices?'voice':'audio',item.name,item.service,()=>{
      draft[field]=item.id;
      back();
    },item.id===draft[field])),voices?'搜索音色':'搜索模型或服务',true);
    if (!voices) primary('管理本机模型',()=>native.openPhoneModels(),'plus');
  }
  function setup() {
    page(draft.force ? '新建会话' : '启用本机 Agent');
    const role = draft.role;
    if (!role) {
      lead('先选一个角色','三个模式会沿用同一个角色。配对电脑暂时离线时，也可以用手机助手。');
      primary('选择角色',()=>navigate('roles'),'role');
      return;
    }
    const existing = !draft.force && byId(role.existing);
    const model = modelById(draft.model);
    const available = usable().length;
    const start = !!existing || !!model;
    lead('和 ' + role.label + (existing ? ' 继续聊' : ' 在手机上聊'),
      existing ? '继续「' + existing.title + '」，保留已有聊天记录和工作区。' :
      !available ? '添加一个文本模型后，就可以先打字聊天。语音可以稍后设置。' :
      '会话和工作区保存在手机上，电脑离线也能继续聊。');
    if (snapshot.modelReadFailed) hint('暂时无法读取已保存的模型，请检查模型服务。');
    if (!existing) {
      content.append(row('model','文本模型', model ? model.service + ' · ' + model.name :
        snapshot.models.length ? '登录已过期，请重新授权' : '添加服务，分类选择「文本模型」',
        () => available ? navigate('models') : native.openPhoneModels()));
    }
    if (!available && !existing) {
      heading('添加方法');
      hint('打开「模型服务」，选择添加服务或从电脑导入。保存后返回这里，会自动读取可用模型。');
      primary('添加文本模型', () => native.openPhoneModels(), 'plus');
    } else {
      if (!existing) {
        heading('开始前请确认');
        const notes = el('ul','agent-disclosure');
        notes.append(el('li','','模型服务会收到对话、人格和任务资料，可能收费。'),
          el('li','','Agent 可查询更早的常驻转写。操作手机或修改眼镜布局前会单独征求同意。'));
        content.append(notes);
        if (draft.force && snapshot.sessions.length) hint('新会话不会清空之前的对话。');
      }
      const action = primary(existing ? '继续会话' : '开始对话', () => {
        if (existing) return select(existing.id);
        return switchTo('agent-create',{requestId:draft.requestId,role:role.id,model:draft.model,newSession:draft.force,sourceSession:role.localOnly ? active : undefined},true);
      },'chat');
      action.disabled = !start;
    }
  }
  async function display(next) {
    route = next;
    const key = next.key;
    if (key === 'sessions') showSessions();
    if (key === 'delivery') showDelivery();
    if (key === 'duplex') directSetup();
    if (key === 'tones' || key === 'directModels') directPicker(key === 'tones');
    if (key === 'setup') setup();
    if (key === 'roles') {
      page('选择角色');
      searchable(snapshot.roles.map(role => row('role',role.label,role.id === '@phone.default' ? '内置人格' :
        role.existing && !draft.force ? '已有本机会话' : '从配对电脑载入人格', () => {
          draft.role = role;
          draft.requestId = newRequestId();
          back();
        }, role.id === draft.role?.id)), '搜索角色', true);
      if (snapshot.computer) content.append(button('重新读取电脑角色',async () => {
        try {
          await request('state',{force:true, readDelivery:true});
          if (sheet.open && route === next && await load()) display(next);
        } catch (error) { failure(error); }
      },'agent-alt'));
    }
    if (key === 'models' || key === 'replace') {
      const before = key === 'replace' ? byId(active)?.model : draft.model;
      page('选择文本模型');
      if (key === 'replace') hint('切换后，接下来的消息会带上当前人格和近期对话，发给新选的模型服务。');
      const rows = snapshot.models.map(item => {
        const action = row('model',item.name,item.service + (item.available ? '' : ' · 登录已过期'), () => {
          if (key === 'replace') {
            navigate('confirm',{model:item});
          } else {
            draft.model = item.id;
            draft.requestId = newRequestId();
            back();
          }
        },item.id === before);
        action.disabled = !item.available;
        return action;
      });
      searchable(rows, '搜索模型或服务', true);
      primary('管理本机模型',()=>native.openPhoneModels(),'plus');
    }
    if (key === 'confirm') {
      page('切换模型');
      lead(next.model.name, next.model.service);
      hint('切换后，当前人格、近期对话和任务所需资料会发给这个模型服务。已保存的对话记录会保留。');
      primary('使用此模型',()=>switchTo('agent-model',{sessionId:active,model:next.model.id},true));
    }
    if (key === 'files' || key === 'file') {
      page(key === 'files' ? '工作区' : next.name);
      content.append(el('p','agent-loading','正在读取…'));
      try {
        const data = await request(key === 'files' ? 'agent-files' : 'agent-file', key === 'files' ? {} : {name:next.name});
        if (route !== next || !sheet.open) return;
        content.replaceChildren();
        if (key === 'file') content.append(el('pre','',data.text));
        else {
          if (data.files.length) {
            const summary = el('div','agent-files-heading');
            summary.append(icon('files'),el('span','', data.files.length + ' 个文件'));
            content.append(summary);
          }
          if (!data.files.length) lead('这里还没有文件', '对本机 Agent 说「把今天的待办整理成一份清单，保存到工作区」。');
          else searchable(data.files.map(item => row('files', item.name, new Date(item.updated).toLocaleDateString('zh-CN') + ' · ' +
            (item.bytes < 1024 ? item.bytes + ' B' : Math.ceil(item.bytes/1024) + ' KB'),()=>navigate('file',{name:item.name}))), '搜索文件');
          hint('当前账号的本机会话共用这里的文件。文件保存在应用私有空间。');
          primary('打开本机会话', () => navigate('sessions'), 'chat');
        }
      } catch (error) { content.replaceChildren(); failure(error); }
    }
    if (key === 'control') {
      page('控制手机');
      lead(snapshot.control ? '手机控制已就绪' : '开启手机控制', '需要时再授权。普通对话和语音转写都不需要这些权限。');
      heading('屏幕共享');
      hint('用于定位当前画面和手势。屏幕截图不会自动发送给模型。');
      heading('无障碍服务');
      hint('允许打开应用、返回、点击和滑动。每次操作前，你都可以查看要求并取消。');
      primary('查看系统授权', () => native.openAgentSetup('control'), 'phone');
    }
    if (route === next) content.scrollTop = next.scroll || 0;
  }
  async function open(key) {
    if (loading || working) return;
    loading = true;
    history = [];
    draft = undefined;
    try {
      if (!await load()) return;
      if (key === 'quick') {
        if (active && direct) return await select(active,false);
        if (active) key = 'sessions';
        else {
          const existing = roleById(snapshot.role)?.existing;
          if (existing) return await select(existing,false);
          key = 'setup';
        }
      }
      if (key === 'new' || key === 'setup') {
        prepare(key === 'new');
        key = 'setup';
      }
      await display({key});
    } catch (error) {
      page('本机 Agent');
      failure(error);
      primary('重新读取', () => open(key));
    } finally { loading = false; }
  }
  ui.agentMenu.addEventListener('click', () => open('sessions'));
  ui.phoneMode.addEventListener('click', () => open('quick'));
  ui.deliveryMode.addEventListener('click', () => {
    if (active || direct) void returnToComputer();
    else void open('delivery');
  });
  ui.duplexMode.addEventListener('click', () => open('duplex'));
  for (const button of [ui.modeSettings,ui.currentModeSettings]) button.addEventListener('click',()=>open(mode()));
  ui.agentClose.addEventListener('click',close);
  ui.agentBack.addEventListener('click',back);
  sheet.addEventListener('cancel', event => { event.preventDefault(); back(); });
  return {
    get active() { return active; },
    get roles() { return snapshot ? selectableRoles() : []; },
    choosePhoneRole,
    get direct() { return direct; },
    get config() { return snapshot?.duplex; },
    get stream() { return snapshot?.streams?.find(item=>item.available && item.id===snapshot.duplex?.model); },
    openSettings() { return open(mode()); },
    async openTones() {
      await open('duplex');
      if (sheet.open && route?.key === 'duplex' && availableStreams().length) navigate('tones');
    },
    get open() { return sheet.open; },
    back,
    async restore(entry) {
      try {
        if (!await load()) return;
        active = snapshot.active;
        direct = snapshot.direct === true;
        showMode();
        const key = {phoneSessions:'sessions',phoneFiles:'files',phoneNew:'new',phoneSession:'chat'}[entry];
        fromServices = Boolean(key);
        if (key === 'chat') {
          const id = native.phoneSession?.();
          if (!id || !byId(id)) throw new Error('ASSISTANT_CONTEXT_CHANGED');
          await select(id,true);
          return true;
        }
        if (key) await open(key);
      } catch (error) {
        showMode();
        page('本机 Agent');
        failure(error);
        primary('重新读取', () => location.reload());
        throw error;
      }
    },
    async resume() {
      const previous = active, wasDirect = direct;
      try {
        if (!await load()) return;
        active = snapshot.active;
        direct = snapshot.direct === true;
        showMode();
        if (route && sheet.open) {
          if (route.key==='duplex' && !draft?.model && availableStreams().length) draft = undefined;
          if (draft?.requestId && !modelById(draft.model)) draft.model = usable()[0]?.id || '';
          await display(route);
        }
        if (previous !== active || wasDirect !== direct) await enter(active,false);
      } catch (error) { if (sheet.open) failure(error); }
    },
  };
}
