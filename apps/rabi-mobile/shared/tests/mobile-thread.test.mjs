import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import vm from "node:vm";

const read = name => readFileSync(new URL("../resources/web/" + name, import.meta.url), "utf8");
const renderer = read("mobile-thread.html").match(/<script>([\s\S]+)<\/script>/)[1];

function draw(messages, now) {
  const events=[];
  const node=tag=>({
    tag, children:[], dataset:{}, style:{}, classList:{add(){}},
    append(...children){ this.children.push(...children); },
    addEventListener(name,callback){ this[name]=callback; },
  });
  const document={getElementById:node, createElement:node};
  const window={addEventListener(){},mobileThread:{postMessage:payload=>events.push(JSON.parse(payload))}};
  const context=vm.createContext({window,document});
  vm.runInContext(read("mobile-chat-time.js")+"\n"+renderer,context);
  const layout=vm.runInContext("placements",context)(messages,now);
  const render=vm.runInContext("draw",context);
  function flatten(element){return [element,...element.children.flatMap(flatten)];}
  const rows=messages.map((message,index)=>flatten(render(message,layout[index],{peer:{title:"雨晴"},self:{title:"小林"}},false,false)));
  return {rows,events};
}

test("thread draws local day and time once per group and does not repeat the account name above an outgoing bubble",()=>{
  const now=new Date(2026,11,16,14,17);
  const {rows}=draw([
    {id:"q",role:"user",text:"你好",time:+now},
    {id:"a",role:"assistant",text:"收到",time:+now+60000},
    {id:"b",role:"assistant",text:"继续",time:+now+120000},
  ],now);
  assert.equal(rows[0].find(item=>item.className==="separator").textContent,"今天　14:17");
  assert.equal(rows[0].find(item=>item.className==="group").ariaLabel,"小林");
  assert.equal(rows[1].find(item=>item.className==="name").textContent,"雨晴");
  assert.equal(rows[1].find(item=>item.tag==="time").textContent,"14:18");
  assert.equal(rows[2].some(item=>item.className==="sender"),false);
});

test("checkmark only represents acknowledged receipt, never unconfirmed, queued or failed delivery",()=>{
  const states=["host_received","submitted","sent","unconfirmed","queued","failed"];
  const {rows,events}=draw(states.map((delivery,id)=>({id:String(id),role:"user",text:"消息",delivery})),new Date());
  assert.deepEqual(rows.map(row=>row.find(item=>item.className==="status").dataset.tone),
    ["settled","settled","unconfirmed","unconfirmed","pending","attention"]);
  rows.at(-1).find(item=>item.tag==="button").click();
  assert.deepEqual(events,[{action:"delivery",id:"5"}]);
});

test("the latest-message control counts only the suffix after the last read message",()=>{
  const context=vm.createContext({window:{},document:{getElementById(){return {addEventListener(){}};}}});
  vm.runInContext(renderer,context);
  const label=vm.runInContext("tailLabel",context);
  const rows=Array.from({length:106},(_,i)=>({id:i}));
  assert.equal(label([],null),"回到最新");
  assert.equal(label(rows,105),"回到最新");
  assert.equal(label(rows,104),"1 条新消息");
  assert.equal(label(rows.slice(94),99),"6 条新消息");
  assert.equal(label(rows,0),"99+ 条新消息");
  assert.equal(label(rows.slice(5),1),"有新消息");
});
