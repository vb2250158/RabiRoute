import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import vm from "node:vm";

const scripts = ["mobile-illustrations.js", "mobile-dashboard.js"]
  .map(file => readFileSync(new URL("../resources/web/" + file, import.meta.url), "utf8"))
  .join("\n");

function dashboard() {
  const events = [];
  function element(tag, className, label = "") {
    const children = [], listeners = {}, attributes = {};
    return {
      tag, tagName:tag.toUpperCase(), className, children, attributes, label, style: {}, classList: { add() {} },
      get textContent() { return this.label; },
      set textContent(value) { this.label=value; },
      append: (...items) => children.push(...items),
      prepend: (...items) => children.unshift(...items),
      replaceChildren: (...items) => children.splice(0, children.length, ...items),
      addEventListener: (name, fn) => { listeners[name] = fn; },
      setAttribute: (name, value) => { attributes[name] = value; },
      click: () => listeners.click(),
      querySelector(selector) {
        if (selector==="img") return children.find(item=>item.tag==="img");
        if (selector==="input[type=search]") return tree(this).find(item=>item.type==="search");
        return null;
      },
      focus() { document.activeElement=this; },
      setSelectionRange(start,end) { this.selectionStart=start;this.selectionEnd=end; },
    };
  }
  const head = element("header"), panel = element("main");
  const nodes = { "dashboard-head": head, dashboard: panel };
  const document = { getElementById: id => nodes[id] };
  const create = vm.runInNewContext(scripts + "\ncreateMobileDashboard", {
    document,
    window: { scrollY: 0, scrollTo() {} },
    mobileChatTimeFormatter: () => () => "12:00",
  });
  const render = create({
    element, icon: name => element("svg", name), avatarView: () => element("img"),
    showStatus: status => element("div","state",status.title),
    navigate: page => events.push({ action: "navigate", page }),
    emit: (action, fields) => events.push({ action, ...fields }),
  });
  function tree(node) {
    return [node, ...node.children.filter(item => typeof item !== "string").flatMap(tree)];
  }
  return { render, head, events, document, content: () => tree(panel) };
}

test("a focused filter survives data changes and never steals focus when returning to home", () => {
  const {render,content,document}=dashboard();
  render("search",{});
  const prior=content().find(item=>item.type==="search");
  prior.focus();
  prior.setSelectionRange(1,2);
  render("search",{conversations:[{id:"test",title:"Example"}]});
  const next=content().find(item=>item.type==="search");
  assert.notEqual(next,prior);
  assert.equal(document.activeElement,next);
  assert.deepEqual([next.selectionStart,next.selectionEnd],[1,2]);
  assert.equal(render("home",{}),true);
  assert.ok(!content().some(item=>item.type==="search"));
});

test("failed refresh distinguishes cached devices from an empty directory and removes the notice on recovery", () => {
  const {render,content}=dashboard();
  const directoryNotice="暂时无法更新电脑列表。";
  const contains=label=>content().some(item=>item.label===label);
  render("devices",{});
  assert.ok(contains("还没有可用电脑"));
  render("devices",{directoryNotice});
  assert.ok(contains(directoryNotice)&&!contains("还没有可用电脑"));
  const agentComputers=[{id:"pc",label:"电脑",statusKnown:false,online:false}];
  render("devices",{directoryNotice,agentComputers});
  assert.ok(contains("待确认")&&contains("电脑")&&!contains("在线"));
  assert.equal(content().find(item=>item.attributes.role==="status").label,directoryNotice);
  render("devices",{agentComputers});
  assert.ok(!contains(directoryNotice));
  render("devices",{agentComputers,settings:[{action:"widgets"}]});
  assert.ok(contains("眼镜与小组件"));
});

test("background activity keeps the current input and device controls mounted", () => {
  const {render, head, content}=dashboard();
  const pc={id:"pc",label:"电脑",statusKnown:true,online:true,guid:"paired"};
  const base={agentComputers:[pc],launchActions:["agent-services","roles"]};
  const updated={...base,agentActivity:[{key:"running",title:"任务"}],voice:{label:"正在聆听"}};
  for(const page of ["devices","roles","all","search"]) {
    render(page,base);
    const control=content().find(item=>item.tag===(page==="devices"?"button":"input"));
    assert.ok(control);
    const back=head.children[0];
    render(page,updated);
    assert.equal(head.children[0],back);
    assert.ok(content().includes(control));
  }
  render("devices",base);
  render("devices",{...updated,agentComputers:[{...pc,online:false}]});
  assert.ok(content().some(item=>item.label==="离线"));
});

test("Devices keeps an accessible leading back button while the directory loads and refreshes", () => {
  const { render, head, events } = dashboard();
  const pc = { id: "pc", label: "开发电脑", statusKnown: true };
  for (const state of [
    { directoryPending: true }, { agentComputers: [] },
    { agentComputers: [pc] }, { agentComputers: [{ ...pc, online: true, guid: "paired" }] },
  ]) {
    render("devices", state);
    const [back, title, reload, add] = head.children;
    assert.equal(back.tag, "button");
    assert.equal(back.attributes["aria-label"], "返回");
    assert.equal(title.children[0].label, "设备");
    back.click();
    reload.click();
    add.click();
    assert.deepEqual(events.splice(0), [
      { action: "navigate", page: "back" }, { action: "reload" }, { action: "addDevice" },
    ]);
  }
});

test("only an online computer with its verified identity opens sessions, and wearable art is bundled", () => {
  const { render, content, events } = dashboard();
  for (const [online, guid] of [[false, "paired"], [true, ""], [true, "paired"]]) {
    render("devices", { agentComputers: [{ id: "pc", online, guid }], healthAt: 0 });
    const items = content();
    items.find(item => item.className === "primary").click();
    assert.deepEqual(events.pop(), online && guid ? { action: "openAgentServices", id: "pc", guid } : { action: "manageDevices" });
    const watch = items.find(item => item.className === "dash-row" && item.children[1].children[0].label === "手表 / 手环");
    assert.match(decodeURIComponent(watch.children[0].src), /^data:image\/svg\+xml;[^,]+,<svg\b/);
    watch.click();
    assert.deepEqual(events.pop(), { action: "wearable" });
  }
});

test("home prioritizes voice tasks and persona chats and shows the conversation source only once", () => {
  const { render, content, events } = dashboard();
  render("home", {
    voice: { enabled: true }, launchActions: ["records", "roles", "voiceTask", "devices"],
    conversations: [{ id: "demo", title: "示例角色", source: "开发电脑", destination: "开发电脑 · 示例角色" }],
  });
  assert.equal(content().find(item => item.className === "origin").label, "开发电脑");
  const shortcuts = content().filter(item => item.className === "quick");
  assert.deepEqual(shortcuts.map(item => item.label), ["语音任务", "角色聊天", "全天记录", "全部功能"]);
  for (const shortcut of shortcuts) shortcut.click();
  assert.deepEqual(events, [
    { action: "voiceTask" }, { action: "navigate", page: "roles" },
    { action: "records" }, { action: "navigate", page: "all" },
  ]);
});

test("home separates waiting Agent entries from unread messages and running activity, and excludes the hero", () => {
  const { render, content, events } = dashboard();
  const snapshot = {
    launchActions:["agent-services","roles","messages"],
    conversations:[
      { id:"current", title:"本次会话", time:10, source:"电脑" },
      { id:"unread", title:"未读聊天", time:9, unread:3, source:"电脑" },
      { id:"recent", title:"最近聊天", time:8, source:"手机" },
    ],
    agentActivity:[
      { key:"desk", title:"后台任务", state:"waiting", agent:"Codex", device:"电脑", updated:6, live:false },
      { key:"phone", title:"本机任务", state:"running", agent:"本机 Agent", device:"手机", updated:7, live:true },
      { key:"desk", title:"后台任务", state:"running", updated:3, live:false },
    ]
  };
  render("home",snapshot);
  const rows = () => content().filter(item=>item.className==="dash-row");
  const titles = () => rows().map(item=>item.children[1].children[0].label);
  assert.deepEqual(titles(),["后台任务","未读聊天","本机任务","最近聊天"]);
  assert.equal(content().find(item=>item.className==="dash-count").label,"2");
  assert.match(rows()[0].children[1].children[1].label,/上次同步.*待回复/);
  assert.match(rows()[1].children[1].children[1].label,/3 条未读消息/);
  rows().forEach(item=>item.click());
  assert.deepEqual(events,[
    {action:"navigate",page:"agent-services"}, {action:"open",id:"unread"},
    {action:"navigate",page:"agent-services"}, {action:"open",id:"recent"},
  ]);
  render("home",{...snapshot,conversations:[...snapshot.conversations,
    ...[11,12,13,14,15].map(time=>({id:String(time),title:"聊天"+time,time}))]});
  assert.deepEqual(titles().slice(-4),["本机任务","聊天14","聊天13","聊天12"]);
  render("home",{...snapshot,agentActivity:[]});
  assert.deepEqual(titles(),["未读聊天","最近聊天"]);
  render("home",{...snapshot,homeOptions:{hidePending:true}});
  assert.deepEqual(titles(),["本机任务","未读聊天","最近聊天"]);
});

test("launch capability gates and placement of accounts, presence and devices preserve their actual actions", () => {
  const { render, content, events } = dashboard();
  const data={
    launchActions:["roles","devices","messages"],
    shortcuts:[{action:"account",label:"用户"},{action:"status",label:"在线",color:"#00a282"}],
    agentActivity:[{key:"hidden",title:"隐藏",state:"running"}],
    conversations:[{id:"one",title:"会话"}]
  };
  render("home",data);
  assert.equal(content().some(item=>item.label==="隐藏"),false);
  render("roles",data);
  const controls=content();
  controls.find(item=>item.attributes["aria-label"]==="我的账号").click();
  controls.find(item=>item.className==="account-status").click();
  controls.find(item=>item.attributes["aria-label"]==="设备").click();
  assert.deepEqual(events,[{action:"account"},{action:"status"},{action:"navigate",page:"devices"}]);
  render("roles",{...data,launchActions:["roles"],shortcuts:[]});
  assert.equal(content().some(item=>item.className==="profile-actions"),false);
});

test("opening waiting items keeps the three original rows and survives a directory poll", () => {
  const {render, content, events} = dashboard();
  const conversations = Array.from({length: 5}, (_, i) => ({
    id: "r" + i, title: "会话" + i, time: 100 - i, unread: i,
  }));
  const snapshot = {
    conversations, launchActions:["agent-services","roles"],
    agentActivity:[{key:"a", state:"waiting", title:"等待确认", live:true}],
  };
  render("home",snapshot);
  const rows=()=>content().find(item=>item.className==="dash-group").children;
  const more=content().find(item=>item.attributes["aria-expanded"]==="false");
  const initial=rows().slice();
  assert.equal(initial.length,3);
  more.click();
  assert.equal(more.attributes["aria-expanded"],"true");
  assert.equal(rows().length,5);
  assert.deepEqual(rows().slice(0,3),initial);
  assert.deepEqual(rows().map(item=>item.children[1].children[0].label),
    ["等待确认","会话1","会话2","会话3","会话4"]);
  render("home",{...snapshot,agentComputers:[{id:"pc",online:true}],directoryPending:true});
  assert.equal(rows()[0],initial[0]);
  assert.ok(content().includes(more));
  rows()[4].click();
  assert.deepEqual(events,[{action:"open",id:"r4"}]);
  more.click();
  assert.equal(more.attributes["aria-expanded"],"false");
  assert.deepEqual(rows(),initial);
});

test("the inbox heading and shortcuts use only capabilities declared by the host", () => {
  const html=readFileSync(new URL("../resources/web/mobile-home.html",import.meta.url),"utf8");
  const renderShortcuts=html.slice(html.indexOf("function renderShortcuts()"),html.indexOf("function showStatus("));
  const event=[];
  const element=()=>({
    children:[],append(...items){this.children.push(...items)},replaceChildren(){this.children.length=0},
    setAttribute(name,value){this[name]=value},addEventListener(name,fn){this[name]=fn}
  });
  const shortcuts=element(),items=element();
  const render=snapshot=>vm.runInNewContext(renderShortcuts+"\nrenderShortcuts()",{
    snapshot,shortcuts,document:{getElementById:()=>items},element,icon:name=>name,
    emit:name=>event.push(name),navigate:key=>event.push("navigate/"+key)
  });
  const snapshot={nativeNavigation:true,launchActions:["roles","history"],shortcuts:[{action:"assistant"}]};
  render(snapshot);
  assert.deepEqual(shortcuts.children.map(item=>item["aria-label"]),["消息记录","发起聊天"]);
  for (const item of [...shortcuts.children,...items.children]) item.click();
  assert.deepEqual(event,["history","navigate/roles","assistant","navigate/roles","history"]);
  render({...snapshot,nativeNavigation:false,launchActions:["roles"]});
  assert.equal(shortcuts.children.length,1);
  assert.equal(items.children.length,1);
  assert.equal(items.children[0].children[0],"messages");
});

test("the legacy home bridge keeps the original label-based voice colors and actions",()=>{
  const {render,head,events}=dashboard();
  for(const [label,enabled,phase] of [
    ["转写电脑离线",true,"attention"],["等待收音",true,"waiting"],["常驻转写已就绪",true,"live"],
    ["常驻转写中",true,"live"],["语音助手已关闭",false,"off"],["检查转写设置",true,"attention"]
  ]){
    render("home",{voice:{label,enabled}});
    const status=head.children[0].children[1];
    assert.equal(status.className,"voice-state "+phase);
    assert.equal(status.children[0].label,label);
    status.click();
    assert.deepEqual(events.pop(),{action:"assistant"});
  }
});

test("home voice changes keep the button, cards and tap target while ASR fails, retries and recovers",()=>{
  const {render,head,content,events}=dashboard();
  const update=(label,tone,enabled=true)=>render("home",{voice:{label,tone,enabled}});
  update("等待收音","waiting");
  const original=head.children[0].children[1],caption=original.children[0],firstCard=content()[1];
  assert.ok(firstCard);
  for(const [label,tone,enabled,phase=tone] of [
    ["已开启，本机未收音","waiting"],["正在恢复记录","waiting"],
    ["等待转写结果","waiting"],["正在收音 · 识别超时","attention"],
    ["正在收音 · 超时重试","attention"],["正在收音 · 识别超时","attention"],
    ["转写已就绪","waiting"],["常驻转写中","live"],["等待收音","waiting"],
    ["正在收音 · 电脑离线","attention"],["语音助手已关闭","off",false],
    ["已关闭","live",false,"off"],["常驻转写中","unknown",true,"waiting"],
  ]){
    update(label,tone,enabled);
    const status=head.children[0].children[1];
    assert.equal(status,original);
    assert.equal(status.children[0],caption);
    assert.equal(caption.textContent,label);
    assert.equal(status.className,"voice-state "+phase);
    assert.equal(content()[1],firstCard);
    status.click();
    assert.deepEqual(events.pop(),{action:"assistant"});
  }
  render("home",{});
  assert.equal(head.children[0].children.length,1);
});

test("paired hero titles keep the subject intact and switching themes updates every cover",()=>{
  const {render,content,events}=dashboard();
  const item={id:"one",title:"项目简报 · 表格与群消息",time:100,source:"办公室",unread:120};
  const view={conversations:[item],voice:{label:"等待收音",enabled:true}};
  const current=()=>content().find(node=>node.className==="dash-hero");
  const themes=[];
  for(const dark of [false,true]){
    render("custom",{...view,dark});
    const title=content().find(node=>node.className==="hero-pair");
    assert.equal(title.attributes["aria-label"],item.title);
    assert.deepEqual(title.children.map(x=>x.label),["项目简报","表格与群消息"]);
    assert.equal(content().find(node=>node.className==="hero-unread").label,"120 条未读");
    const choices=content().filter(node=>node.className==="cover-choice");
    assert.equal(choices.length,6);
    const urls=choices.map(node=>node.children[0].src);
    assert.equal(new Set(urls).size,6);
    assert.ok(urls.every(url=>decodeURIComponent(url).includes('<svg xmlns=')));
    themes.push(urls);
    choices[2].click();
    assert.equal(current().children[0].src,urls[2]);
    assert.equal(choices[2].attributes["aria-pressed"],"true");
    current().children.at(-1).click();
    assert.deepEqual(events.pop(),{action:"open",id:item.id});
  }
  assert.ok(themes[0].every((day,i)=>day!==themes[1][i]));
});

test("changing home shortcuts in place preserves order, card choice and the save payload",()=>{
  const {render,content,events}=dashboard();
  const view={voice:{enabled:true},nativeNavigation:true,launchActions:["roles","voiceTask","records","history"],
    conversations:[{id:"a",title:"首个"},{id:"b",title:"第二个"}]};
  render("custom",view);
  const group=content().find(node=>node.className==="quick-select");
  const [roles,voice,records,history]=group.children;
  assert.equal(history.disabled,true);
  roles.click();
  assert.equal(history.disabled,false);
  assert.equal(records.children[0].textContent,"2");
  history.click();
  assert.equal(history.children[0].textContent,"3");
  assert.equal(voice.children[0].textContent,"1");
  assert.ok(content().includes(group));
  content().filter(node=>node.className==="cover-choice")[3].click();
  const pins=content().find(node=>node.className==="hero-options").children;
  pins[2].click();
  assert.equal(pins[2].attributes["aria-pressed"],"true");
  assert.equal(pins[0].attributes["aria-pressed"],"false");
  const feature=content().find(node=>node.className==="featured-copy");
  assert.equal(feature.children.find(node=>node.tag==="h2").label,"第二个");
  content().find(node=>node.label==="保存首页").click();
  assert.deepEqual(JSON.parse(JSON.stringify(events.pop())),{action:"saveHome",options:{
    shortcuts:["voiceTask","records","history"],cover:3,hero:"b",hidePending:false,hideRecent:false
  }});
});

test("an offline PC offers a single connection action and empty directory remains navigable",()=>{
  const {render,content,events}=dashboard();
  render("devices",{agentComputers:[{id:"a",label:"电脑",online:false,statusKnown:true,active:true}]});
  const actions=content().find(node=>node.className==="dash-actions").children;
  assert.equal(actions.length,1);
  actions[0].click();
  assert.deepEqual(events.pop(),{action:"manageDevices"});
  for(const pending of [false,true]){
    render("devices",{directoryPending:pending,agentComputers:[]});
    assert.equal(content().find(node=>node.className==="state").label,pending?"正在更新电脑列表":"还没有可用电脑");
    content().find(node=>node.label==="管理").click();
    assert.deepEqual(events.pop(),{action:"manageDevices"});
  }
});
