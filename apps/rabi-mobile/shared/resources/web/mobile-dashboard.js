/* Uses host-provided account, route and computer snapshots. No transport or storage in the WebView. */
function createMobileDashboard({element, icon, avatarView, emit, showStatus, navigate}) {
  const head = document.getElementById("dashboard-head");
  const panel = document.getElementById("dashboard");
  const names = {home:"首页",devices:"设备",roles:"角色聊天",all:"全部功能",search:"搜索",custom:"自定义首页"};
  const quick = {
    voiceTask:["语音任务","wave",""],roles:["角色聊天","messages","blue"],records:["全天记录","assistant","orange"],
    all:["全部功能","grid","purple"],devices:["设备","devices","blue"],history:["消息记录","history","orange"],
    appearance:["皮肤与外观","palette","purple"],models:["模型服务","box","blue"],"agent-services":["Agent 服务","bot",""],
    widgets:["眼镜小组件","glasses","blue"],voiceSettings:["语音设置","sliders",""],location:["位置记录","location","orange"],
    phoneSessions:["本机 Agent","bot","blue"],phoneFiles:["工作区","box","purple"],assistant:["语音助手","assistant",""],
    screenShare:["共享手机屏幕","devices","blue"],fileAccess:["文件操作","grid","orange"],wearable:["健康数据","clock",""],
    settings:["设置","settings",""],search:["搜索","search","blue"],messages:["消息","messages","blue"]
  };
  const covers = ["云上山谷","远山蓝","日落湖畔","晨雾森林","湖水蓝","薰衣草"];
  const local = new Set([...Object.keys(names),"messages","agent-services","settings"]);
  const positions = new Map();
  const queries = new Map();
  let page, data, rows, actions, options, draft;
  let signature = "", expanded = false;
  let statusColor, voiceButton, voiceCaption;
  function click(label, callback, cls = "") {
    const button = element("button",cls,label);
    button.type="button";
    button.addEventListener("click",callback);
    return button;
  }
  function glyph(symbol, title, callback) {
    const button=click("",callback,"shortcut");
    button.setAttribute("aria-label",title);
    button.append(icon(symbol));
    return button;
  }
  function go(key) {
    if(local.has(key)) navigate(key);
    else emit(key);
  }
  function pic(src, cls) {
    const img=element("img",cls);
    img.alt=""; img.src=src;
    return img;
  }
  function tile(key) {
    const [,symbol,tone]=quick[key];
    const span=element("span","tile tone-"+tone);
    span.append(icon(symbol));
    return span;
  }
  function link(label, callback) {
    const button=click(label,callback,"line");
    button.append(icon("chevron"));
    return button;
  }
  function section(title, action, to, count) {
    const block=element("div","dash-section");
    const heading=element("h2","",title);
    if(count!=null) heading.append(element("span","dash-count",String(count)));
    block.append(heading);
    if(action) block.append(link(action,()=>go(to)));
    return block;
  }
  function row(title, detail, action, leading, tail) {
    const button=click("",action,"dash-row");
    const text=element("span","grow");
    text.append(element("strong","",title));
    if(detail) text.append(element("small","",detail));
    button.append(leading,text,tail || icon("chevron"));
    return button;
  }
  function open(item) { emit("open",{id:item.id}); }
  function originLabel(item) {
    const parts=[item.source, ...(item.destination || "").split(" · ")];
    return [...new Set(parts.map(value=>value?.trim()).filter(value=>value && value!==item.title))].join(" · ");
  }
  function conversation(item) {
    const time=item.time>0?mobileChatTimeFormatter(new Date())(new Date(item.time)):"";
    const subtitle=item.preview ? [item.source,item.preview].filter(Boolean).join(" · ") : originLabel(item);
    const tail=element("span","dash-meta");
    if(time) tail.append(element("time","",time));
    if(item.unread>0) {
      const mark=element("span","unread",item.unread>99?"99+":String(item.unread));
      mark.setAttribute("aria-label",item.unread+" 条未读消息");
      tail.append(mark);
    }
    const button=row(item.title,subtitle,()=>open(item),avatarView(item.title,item.avatar,item),tail);
    button.setAttribute("data-summary",item.unread>0?"badged":"plain");
    return button;
  }
  function profileAvatar(account) {
    return account.avatar ? avatarView(account.label,account.avatar) : pic(mobileArtwork.rabi,"avatar brand");
  }
  function profileActions() {
    const account=data.shortcuts?.find(item=>item.action==="account");
    const status=data.shortcuts?.find(item=>item.action==="status");
    const group=element("div","profile-actions");
    if(account) {
      const profile=click("",()=>emit("account"),"account-avatar");
      profile.setAttribute("aria-label","我的账号");
      profile.append(profileAvatar(account),element("span","account-name",account.label));
      group.append(profile);
    }
    if(status) {
      const button=click("",()=>emit("status"),"account-status");
      const dot=element("span","status-dot");
      const color=/^#[a-fA-F0-9]{6}$/.test(status.color || "") ? status.color : "";
      if(color) dot.style.color=color;
      if(color && statusColor && statusColor!==color) dot.classList.add("is-changed");
      statusColor=color;
      button.append(dot,element("span","",status.label),icon("chevron"));
      group.append(button);
    }
    if(page==="roles" && actions.includes("devices")) group.append(glyph("devices","设备",()=>go("devices")));
    if(group.children.length) panel.append(group);
  }

  function updateVoice() {
    if(!voiceButton || !data.voice)return;
    const {enabled,tone}=data.voice;
    const label=data.voice.label || "语音助手";
    let phase="off";
    if(enabled) {
      // Older bridges only send display text. Current Android supplies a typed state.
      if(tone==null) phase=/^常驻转写(?:中|已就绪)$/.test(label)?"live":
        /离线|重连|检查|请选择/.test(label)?"attention":"waiting";
      else phase=tone==="live" || tone==="attention" ? tone : "waiting";
    }
    const cls="voice-state "+phase;
    if(voiceButton.className!==cls)voiceButton.className=cls;
    if(voiceCaption.textContent!==label)voiceCaption.textContent=label;
  }

  function renderHead() {
    voiceButton=voiceCaption=null;
    head.replaceChildren();
    head.className=page==="home"?"home-head":"";
    const name=element("div","grow");
    if(page==="home") {
      const account=data.shortcuts?.find(value=>value.action==="account");
      if(account) {
        const avatar=click("",()=>emit("account"),"shortcut");
        avatar.setAttribute("aria-label","我的账号");
        avatar.append(profileAvatar(account));
        head.append(avatar);
      }
      const hour=new Date().getHours();
      const greeting=hour<6?"夜深了":hour<12?"早上好":hour<14?"中午好":hour<18?"下午好":"晚上好";
      const user=account?.label?.trim();
      name.append(element("h1","",user && user!=="已登录" ? greeting+"，"+user : greeting));
      if(data.voice) {
        voiceButton=click("",()=>emit("assistant"));
        voiceCaption=element("span");
        voiceButton.append(voiceCaption,icon("chevron"));
        updateVoice();
        name.append(voiceButton);
      }
      head.append(name,glyph("search","搜索",()=>go("search")),glyph("sliders","自定义首页",()=>go("custom")));
    } else {
      head.append(glyph("back","返回",()=>navigate("back")));
      name.append(element("h1","small-title",names[page]));
      head.append(name);
      if(page==="devices") head.append(glyph("refresh","刷新设备",()=>emit("reload")),glyph("add","添加设备",()=>emit("addDevice")));
      if(page==="roles") head.append(glyph("refresh","刷新角色",()=>emit("reload")));
    }
  }
  function featured(config) {
    return rows.find(item=>item.id===config.hero) || rows.find(item=>item.id===data.recentId) ||
      rows.find(item=>item.time>0) || rows[0];
  }
  const artwork=()=>(data.dark ?? document.body?.dataset?.dark==="true")?mobileArtwork.nightCovers:mobileArtwork.covers;
  function heroTitle(value) {
    const parts=value.split(" · ");
    if(parts.length!==2 || parts.some(p=>!p))return element("h2","",value);
    // A short role and subject can wrap as two intact phrases. The separator
    // belongs to the gap between them and is clipped at the start of a new line.
    const heading=element("h2","hero-pair");
    heading.setAttribute("aria-label",value);
    for(const part of parts)heading.append(element("span","",part));
    return heading;
  }
  function hero(config, item=featured(config)) {
    const pinned=item && item.id===config.hero;
    const box=element("div","dash-hero");
    const title=element("div","kicker");
    title.append(icon(!item?(data.voice?"wave":"messages"):pinned?"pin":"history"),
      element("span","",pinned?"固定会话":item?.time>0?"上次会话":"RabiLink"));
    if(item?.time>0) {
      const label=mobileChatTimeFormatter(new Date())(new Date(item.time));
      const [date,time]=label.split(" ");
      const stamp=element("time","",date);
      stamp.setAttribute("aria-label",label);
      if(time) {
        if(date.length>5)title.classList.add("wide-date");
        else stamp.append(element("span","clock-part"," "+time));
      }
      title.append(stamp);
    }
    const start=click(item?item.time>0?"继续会话":"开始聊天":data.voice?"打开语音":"查看消息",
      ()=>item?open(item):go(data.voice?"assistant":"messages"),"line");
    start.append(icon("arrow"));
    const origin=item ? originLabel(item) : data.voice?"交代任务，或和角色聊天":"选择角色开始聊天";
    const detail=element("div","byline");
    if(origin) detail.append(element("span","origin",origin));
    if(item?.unread>0) detail.append(element("span","hero-unread",item.unread+" 条未读"));
    if(item) start.setAttribute("aria-label",[start.textContent,item.title,origin].filter(Boolean).join("，"));
    const featuredRow=element("div","featured");
    if(item?.avatar || Number.isSafeInteger(item?.avatarTicket)) featuredRow.append(avatarView(item.title,item.avatar,item));
    const copy=element("div","featured-copy");
    copy.append(heroTitle(item?.title || (data.voice?"语音助手":"角色聊天")),detail);
    featuredRow.append(copy);
    box.append(pic(artwork()[config.cover] || artwork()[0]),title,featuredRow,start);
    return box;
  }
  function activityRows() {
    if(!actions.includes("agent-services") || !Array.isArray(data.agentActivity)) return [];
    const seen=new Set();
    return data.agentActivity.filter(item=>{
      if(!item?.key || seen.has(item.key) || !["waiting","running"].includes(item.state))return false;
      seen.add(item.key);
      return true;
    });
  }
  function agentActivity(item, pending) {
    const live=item.live===true;
    const note=live?[]:["上次同步"];
    if(pending) note.push(live?"等待你的回复":"待回复");
    else if(!live) note.push("进行中");
    note.push(item.device,item.agent);
    const symbol=element("span","tile "+(pending?"tone-wait":"tone-teal"));
    symbol.append(icon(pending?"wait":"bot"));
    const tail=element("span",pending?"badge":"dash-meta");
    if(pending) tail.append(live?"去查看":"去核对");
    else {
      if(item.updated>0)tail.append(element("time","",mobileChatTimeFormatter(new Date())(new Date(item.updated))));
      tail.append(element("span",live?"activity-tag":"activity-tag cached",live?"进行中":"去核对"));
    }
    const button=row(item.title,note.filter(Boolean).join(" · "),()=>go("agent-services"),symbol,tail);
    if(!pending)button.setAttribute("data-summary","badged");
    button.setAttribute("aria-label",[item.title,...note,"查看 Agent 服务"].filter(Boolean).join("，"));
    return button;
  }
  function pendingChat(item) {
    const info=[item.unread+" 条未读消息",item.source].filter(Boolean).join(" · ");
    return row(item.title,info,()=>open(item),tile("roles"),element("span","badge","去查看"));
  }

  function renderHome() {
    const bar=element("div","quick-row");
    for(const key of [...options.shortcuts,"all"]) {
      const button=click(quick[key][0],()=>go(key),"quick");
      button.prepend(tile(key));bar.append(button);
    }
    const current=featured(options);
    panel.append(hero(options,current),bar);
    const activities=activityRows();
    const waiting=activities.filter(item=>item.state==="waiting");
    const pending=rows.filter(item=>item!==current && item.unread>0);
    const count=waiting.length+pending.length;
    if(!options.hidePending && count) {
      const group=element("div","dash-group");
      const heading=section("待处理",null,null,count);
      const visibleRows = (start,end) => [
        ...waiting.slice(start,end).map(item=>agentActivity(item,true)),
        ...pending.slice(Math.max(0,start-waiting.length),Math.max(0,end-waiting.length)).map(pendingChat)
      ];
      if(count > 3) {
        const text=element("span","",expanded?"收起":"查看全部");
        const more=click("",()=>{
          expanded=!expanded;
          text.textContent=expanded?"收起":"查看全部";
          more.setAttribute("aria-expanded",String(expanded));
          if(expanded) {
            const extra=visibleRows(3,count);
            for(const item of extra)item.classList.add("dash-revealed");
            group.append(...extra);
          } else group.replaceChildren(...Array.from(group.children).slice(0,3));
        },"line");
        more.append(text,icon("chevron"));
        more.setAttribute("aria-expanded",String(expanded));
        heading.append(more);
      }
      group.append(...visibleRows(0,expanded?count:3));
      panel.append(heading,group);
    }
    if(!options.hideRecent) {
      const active=activities.filter(item=>item.state==="running");
      const recent=rows.filter(item=>item!==current && item.time>0 && (options.hidePending || !item.unread));
      const entries=[...active.map(item=>({running:item.live===true,time:item.updated,show:()=>agentActivity(item,false)})),
        ...recent.map(item=>({running:false,time:item.time,show:()=>conversation(item)}))]
        .sort((a,b)=>Number(b.running)-Number(a.running)||b.time-a.time);
      if(entries.length) {
        panel.append(section("最近会话","查看全部",active.length?"agent-services":"messages"));
        const group=element("div","recents");
        group.append(...entries.slice(0,4).map(item=>item.show()));
        panel.append(group);
      } else if(!rows.length && data.status) panel.append(showStatus(data.status));
    }
    const edit=click("自定义首页",()=>go("custom"),"customize-home");
    edit.prepend(icon("sliders"));
    panel.append(edit);
  }
  function renderDirectory() {
    if(page==="roles" || page==="all") profileActions();
    const input=element("input");
    input.type="search";input.autocomplete="off";
    input.placeholder=page==="search"?"搜索会话、角色或功能":page==="roles"?"搜索角色或电脑":"搜索功能";
    input.setAttribute("aria-label",input.placeholder);
    input.value=queries.get(page)||"";
    const search=element("label","search"),results=element("div");
    search.append(icon("search"),input);panel.append(search,results);
    function filter() {
      const query=input.value.trim().toLocaleLowerCase();
      queries.set(page,input.value);
      const matches=text=>text.toLocaleLowerCase().includes(query);
      const found=page==="all"?[]:rows.filter(r=>matches([r.title,r.source,r.preview,r.destination].join(" ")));
      const items=page==="roles"?[]:actions.filter(k=>matches(quick[k][0]));
      results.replaceChildren();
      if(found.length) {
        if(page==="search")results.append(section("会话"));
        results.append(...found.map(item=>conversation(item)));
      }
      if(items.length) {
        if(page==="search")results.append(section("功能"));
        results.append(...items.map(key=>row(quick[key][0],"",()=>go(key),tile(key))));
      }
      if(!found.length&&!items.length) {
        if(!query&&data.status)results.append(showStatus(data.status));
        else results.append(showStatus(query
          ? {title:"没有找到匹配的内容",detail:page==="all"?"试试功能名称中的关键词":"试试角色名或电脑名"}
          : {title:page==="roles"?"暂无聊天角色":"暂无可用内容"}));
      }
    }
    input.addEventListener("input",filter);filter();
  }
  function renderDevices() {
    const pcs=data.agentComputers || [];
    if(pcs.length && data.directoryNotice) {
      const notice=element("p","dash-note",data.directoryNotice);
      notice.setAttribute("role","status");
      panel.append(notice);
    }
    const primary=pcs.find(item=>item.active&&item.online) || pcs.find(item=>item.online) || pcs[0];
    const status=item=>item.statusKnown===false?"待确认":item.online?"在线":"离线";
    const badge=item=>element("span","device-state"+(item.online?" online":""),status(item));
    const visit=item=>item.online && item.guid ? emit("openAgentServices",{id:item.id,guid:item.guid}):emit("manageDevices");
    if(primary) {
      const card=element("div","dash-pc");
      const line=element("div","line"),copy=element("div","grow");
      const state=badge(primary);
      if(primary.active)state.append(" · 当前电脑");
      copy.append(state,element("h2","",primary.label),element("small","",primary.asr?"提供语音识别":"Rabi PC"));
      line.append(copy,pic(mobileArtwork.pc));
      const controls=element("div","dash-actions");
      const linked=primary.online && primary.guid;
      const main=click(linked?"查看会话":"连接设置",()=>visit(primary),"primary");
      main.prepend(icon(linked?"messages":"settings"));
      controls.append(main);
      if(linked) {
        const manage=click("管理电脑",()=>emit("manageDevices"));
        manage.prepend(icon("devices"));
        controls.append(manage);
      }
      card.append(line,controls);panel.append(card);
    }
    if(pcs.length!==1)panel.append(section("我的电脑","管理","manageDevices",pcs.length));
    if(!pcs.length) panel.append(showStatus(data.directoryNotice ? {title:data.directoryNotice} : data.directoryPending
      ? {title:"正在更新电脑列表",loading:true}
      : {title:"还没有可用电脑",detail:"点右上角的加号添加电脑，或在「管理」中检查连接。"}));
    for(const pc of pcs.filter(item=>item!==primary))panel.append(row(pc.label,pc.active?"当前电脑":pc.asr?"提供语音识别":"Rabi PC",()=>visit(pc),
      pic(pc.active?mobileArtwork.pc:mobileArtwork.laptop,"device-icon"),badge(pc)));
    panel.append(section("随身设备","管理","recordDevices"));
    panel.append(row(data.phone || "我的手机",data.phoneRecording?"本机 · 正在收音":"本机 · 录音与位置",()=>emit("recordDevices"),pic(mobileArtwork.mobile,"device-icon")));
    const glasses=data.settings?.find(item=>item.action==="widgets");
    if(glasses)panel.append(row("眼镜与小组件",glasses.detail,()=>emit("widgets"),pic(mobileArtwork.glasses,"device-icon")));
    if(data.healthAt!=null) {
      const health=data.healthAt>0 ? "最近同步 "+new Date(data.healthAt).toLocaleString(undefined,
        {month:"numeric",day:"numeric",hour:"2-digit",minute:"2-digit"}) : "健康数据与连接";
      panel.append(row("手表 / 手环",health,()=>emit("wearable"),pic(mobileArtwork.watch,"device-icon")));
    }
  }
  function renderCustom() {
    const preview=hero(draft),coversBox=element("div","cover-choices");
    covers.forEach((name,index)=>{
      const button=click("",()=>{
        if(draft.cover===index)return;
        draft.cover=index;
        preview.querySelector("img").src=artwork()[index];
        for(const choice of coversBox.children)choice.setAttribute("aria-pressed",String(choice===button));
      },"cover-choice");
      button.append(pic(artwork()[index]),icon("check"));
      button.setAttribute("aria-label",name);button.setAttribute("aria-pressed",String(draft.cover===index));
      coversBox.append(button);
    });
    panel.append(preview,section("首页封面"),coversBox,section("快捷入口"));
    panel.append(element("p","dash-note","按选择顺序排列，最多选三个。点已选项可取消，「全部功能」始终保留。"));
    const choices=element("div","quick-select");
    function markShortcuts() {
      actions.forEach((key,i)=>{
        const index=draft.shortcuts.indexOf(key),button=choices.children[i];
        button.setAttribute("aria-pressed",String(index>=0));
        button.setAttribute("aria-label",index<0?quick[key][0]:quick[key][0]+"，第 "+(index+1)+" 个入口");
        button.children[0].textContent=index<0?"":String(index+1);
        button.disabled=index<0&&draft.shortcuts.length===3;
      });
    }
    for(const k of actions) {
      const button=click("",()=>{
        const i=draft.shortcuts.indexOf(k);
        if(i>=0) draft.shortcuts.splice(i,1);
        else if(draft.shortcuts.length<3)draft.shortcuts.push(k);
        markShortcuts();
      });
      button.append(element("span","slot"),element("span","",quick[k][0]));
      choices.append(button);
    }
    markShortcuts();
    panel.append(choices);
    const fields=element("div","dash-options");
    for(const [key,title] of [["hidePending","待处理"],["hideRecent","最近会话"]]){
      const label=element("label","",title);
      const box=element("input");box.type="checkbox";box.checked=!draft[key];
      box.addEventListener("change",()=>{draft[key]=!box.checked});
      label.prepend(box);fields.append(label);
    }
    const footer=element("div","dash-actions custom-save");
    footer.append(click("恢复默认",()=>{draft=defaults({});redraw()}),click("保存首页",()=>{
      emit("saveHome",{options:draft});
      if(!data.nativeNavigation){options=draft;navigate("back");}
    },"primary"));
    panel.append(fields,section("固定会话"));
    const search=element("label","search"),input=element("input"),results=element("div","hero-options");
    input.type="search";input.placeholder="搜索角色或电脑";input.setAttribute("aria-label",input.placeholder);
    input.value=queries.get("custom") || "";
    search.append(icon("search"),input);
    const filter=()=> {
      const query=input.value.trim().toLocaleLowerCase();
      queries.set("custom",input.value);
      results.replaceChildren();
      let matches=0;
      for(const item of [{id:"",title:"跟随最近打开的会话"},...rows]) {
        if(item.id && ![item.title,item.source].join(" ").toLocaleLowerCase().includes(query))continue;
        if(item.id)matches++;
        const button=row(item.title,item.source,()=>{
          if(draft.hero===item.id)return;
          draft.hero=item.id;
          const next=hero(draft);
          preview.replaceChildren(...next.children);
          for(const sibling of results.children)if(sibling.tagName==="BUTTON") {
            sibling.setAttribute("aria-pressed",String(sibling===button));
          }
        },item.id?avatarView(item.title,item.avatar,item):tile("messages"),icon("check"));
        button.setAttribute("aria-pressed",String(draft.hero===item.id));
        results.append(button);
      }
      if(!matches&&query)results.append(element("p","dash-note","没有找到匹配的会话"));
    };
    input.addEventListener("input",filter);filter();
    panel.append(search,results,footer);
  }
  function defaults(value) {
    const shortcuts=(Array.isArray(value.shortcuts)?value.shortcuts:(data.voice?["voiceTask","roles","records"]:["roles","agent-services","appearance"]));
    return {shortcuts:[...new Set(shortcuts.filter(k=>actions.includes(k)))].slice(0,3),
      cover:Number.isInteger(value.cover)&&covers[value.cover]?value.cover:0,hero:value.hero||"",
      hidePending:!!value.hidePending,hideRecent:!!value.hideRecent};
  }
  function redraw(preserveFocus=true) {
    const old=panel.querySelector("input[type=search]");
    const focus=preserveFocus&&old&&old===document.activeElement;
    const start=old?.selectionStart,end=old?.selectionEnd;
    const y=window.scrollY;
    panel.replaceChildren();
    if(page==="home")renderHome();
    else if(page==="devices") renderDevices();
    else if(page==="custom")renderCustom();
    else renderDirectory();
    if(focus) {
      const next=panel.querySelector("input[type=search]");
      if(next) {
        next.focus({preventScroll:true});
        next.setSelectionRange(start,end);
      }
    }
    window.scrollTo(0,y);
  }
  return function render(nextPage,next) {
    const changed=nextPage!==page;
    if(changed&&page)positions.set(page,window.scrollY);
    page=nextPage;
    if(changed)panel.setAttribute("data-page",page);
    head.hidden=panel.hidden=!Object.hasOwn(names,page);
    if(head.hidden){signature="";draft=undefined;return false}
    data=next;
    // Keep the current control mounted when a different page's subscription changes.
    let fields;
    if(page==="home") fields=[next.conversations,next.shortcuts,next.status,!!next.voice,next.agentActivity,next.recentId,next.homeOptions,next.launchActions];
    else if(page==="devices") fields=[next.agentComputers,next.directoryPending,next.directoryNotice,next.phone,next.healthAt,next.phoneRecording,
      next.settings?.find(item=>item.action==="widgets")];
    else if(page==="custom") fields=[next.conversations,!!next.voice,next.recentId,next.homeOptions,next.launchActions];
    else fields=[page==="all"?null:next.conversations,next.shortcuts,next.status,next.launchActions];
    const key=JSON.stringify([page,next.dark,...fields]);
    if(!changed&&signature===key) {
      if(page==="home")updateVoice();
      return true;
    }
    signature=key;
    actions=Array.from(new Set(next.launchActions||[])).filter(k=>Object.hasOwn(quick,k)&&k!=="all");
    options=defaults(data.homeOptions||{});
    if(changed) {
      draft=page==="custom"?{...options,shortcuts:[...options.shortcuts]}:undefined;
      queries.delete("custom");
    }
    rows=page==="devices"||page==="all"?[]:[...(data.conversations || [])].sort((a,b)=>(b.time||0)-(a.time||0));
    renderHead();redraw(!changed);
    if(changed)window.scrollTo(0,positions.get(page)||0);
    return true;
  };
}
