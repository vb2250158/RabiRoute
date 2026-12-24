import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { test } from "node:test";
import vm from "node:vm";

const read = name => readFileSync(new URL("../resources/web/" + name, import.meta.url), "utf8");
const renderer = read("mobile-thread.html").match(/<script>([\s\S]+)<\/script>/)[1];
const { chromium } = createRequire(import.meta.url)("playwright");
const executablePath = [process.env.CHROME_PATH, chromium.executablePath(),
  process.env.ProgramFiles + "/Google/Chrome/Application/chrome.exe",
  process.env["ProgramFiles(x86)"] + "/Microsoft/Edge/Application/msedge.exe",
  "/usr/bin/chromium", "/usr/bin/google-chrome", "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
].find(path => path && existsSync(path));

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

test("320px role chat renders both sides, copies exact content and keeps long replies readable", {
  skip: executablePath ? false : "Set CHROME_PATH or install Playwright Chromium",
}, async t => {
  const browser = await chromium.launch({ headless: true, executablePath });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 320, height: 640 }, isMobile: true, hasTouch: true });
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.setContent(read("mobile-thread.html")
    .replace(/<script src="([^"]+)"><\/script>/g, (_, file) => "<script>" + read(file) + "</script>"));
  const raw = "**长回复**\n" + "正文".repeat(4000);
  const code = "const value = '" + "x".repeat(300) + "';";
  await page.evaluate(({ raw, code }) => {
    window.events = [];
    window.mobileThread = { postMessage: payload => window.events.push(JSON.parse(payload)) };
    Object.defineProperty(navigator, "clipboard", { value: { writeText: async text => { window.copied = text; } } });
    const values = [
      "**我的问题** [链接](https://example.com/user)", "**角色回答** [链接](https://example.com/role)",
      "标题\n====", "    console.log", "www.example.com",
      "|说明|项目|编号|日期|功能|来源|详情|状态|\n|--|--|--|--|--|--|--|--|\n|一|二|三|四|五|六|七|八|",
      "~~~js\n" + code + "\n~~~", "[本地](file:///tmp/a) ![网络](https://example.com/remote.jpg) <b>原文</b>", raw,
      "手机上刚好超过一屏的回复。".repeat(30),
    ];
    window.threadData = {
      peer: { title: "角色" }, self: { title: "我" }, canSend: true, canAttach: true, chatFontSize: 24,
      messages: values.map((text, index) => ({
        id: String(index), text, role: index === 0 ? "user" : "assistant", time: Date.now() + index * 1000,
      })),
    };
    window.renderMobileThread(window.threadData);
  }, { raw, code });
  const row = i => page.locator('[data-message-id="' + i + '"]');
  for (const i of [0, 1]) {
    assert.equal(await row(i).locator("strong").count(), 1);
    await row(i).locator("a").tap();
  }
  assert.deepEqual(await page.evaluate(() => window.events.filter(e => e.action === "link").map(e => e.value)),
    ["https://example.com/user", "https://example.com/role"]);
  assert.equal(await row(2).locator("h1").textContent(), "标题");
  assert.equal(await row(2).locator(".avatar").isVisible(), false);
  assert.equal(await row(3).locator("pre code").count(), 1);
  assert.equal(await row(4).locator("a").count(), 1);
  assert.equal(await row(7).locator("img, b, a[href^='file:']").count(), 0);
  assert.equal(await row(7).locator("a").getAttribute("href"), "https://example.com/remote.jpg");
  assert.equal(await page.locator("#viewport").evaluate(el => el.clientWidth === el.scrollWidth), true);
  for (const [i, selector] of [[5, "table"], [6, "pre"]]) {
    assert.equal(await row(i).locator(selector).evaluate(el => el.scrollWidth > el.clientWidth), true);
  }
  await page.locator("#draft").fill("保留的草稿");
  assert.equal(await row(9).getByText("展开全文").count(), 1);
  assert.equal(await row(6).getByText("展开全文").count(), 0);
  await row(6).getByText("复制代码").tap();
  assert.equal(await page.evaluate(() => window.copied), code + "\n");
  const last = row(8);
  const height = () => last.locator(".content").evaluate(el => el.clientHeight);
  assert.ok(await height() < 400);
  await last.getByText("展开全文").tap();
  assert.ok(await height() > 10000);
  assert.ok(Math.abs((await last.locator(".content").boundingBox()).y) < 40);
  await page.evaluate(() => window.renderMobileThread({ ...window.threadData, peer: { title: "新角色名" } }));
  assert.equal(await last.getByText("收起").getAttribute("aria-expanded"), "true");
  await last.getByText("复制原文").tap();
  assert.equal(await page.evaluate(() => window.copied), raw);
  await last.getByText("收起").tap();
  assert.ok(await height() < 400);
  // Match a restricted WebView without touching the machine's system clipboard.
  await page.evaluate(() => {
    navigator.clipboard.writeText = async () => { throw new Error("denied"); };
    document.execCommand = command => {
      const input = document.querySelector("textarea[readonly]");
      window.selectionCopy = input.value.slice(input.selectionStart, input.selectionEnd);
      return command === "copy";
    };
  });
  await row(3).locator(".copy-code").tap();
  assert.equal(await page.evaluate(() => window.selectionCopy), "console.log\n");
  assert.equal(await page.locator("textarea[readonly]").count(), 0);
  await page.evaluate(() => { document.execCommand = () => false; });
  await row(6).locator(".copy-code").tap();
  assert.equal(await row(6).locator(".copy-code").textContent(), "请长按文字复制");
  assert.equal(await page.locator("#draft").inputValue(), "保留的草稿");
  assert.deepEqual(errors, []);
});
