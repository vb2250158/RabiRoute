import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { existsSync,readFileSync } from 'node:fs';
import { test } from 'node:test';

const { chromium }=createRequire(import.meta.url)('playwright');
const executablePath=[process.env.CHROME_PATH,chromium.executablePath(),
  process.env.ProgramFiles && process.env.ProgramFiles+'/Google/Chrome/Application/chrome.exe',
  process.env['ProgramFiles(x86)'] && process.env['ProgramFiles(x86)']+'/Microsoft/Edge/Application/msedge.exe',
  '/usr/bin/chromium','/usr/bin/google-chrome','/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
].find(file=>file && existsSync(file));
const read=name=>readFileSync(new URL('../resources/web/'+name,import.meta.url),'utf8');
// Exercise the inline document and CSP used by both native hosts.
const html=read('phone-agent.html')
  .replace(/<link rel="stylesheet" href="([^"]+)">/g,(_,name)=>'<style>'+read(name)+'</style>')
  .replace(/<script src="([^"]+)"><\/script>/g,(_,name)=>'<script>'+read(name)+'</script>');

function mockPhone({entry='phoneNew',draft='',dark=false,noModels=false,failSubmit=false,waiting=false,ios=false}={}) {
  const permissions={workspaceWrite:true,phone:true,transcripts:true,glasses:true,mcp:false};
  const profile={id:'phone-1',model:'reason',title:'整理工作记录',provider:'开发服务 · Reason',name:'本机 Agent',role:'',worker:'',busy:false,permissions,workspace:'',mcp:'',skills:[]};
  const info={permissions,models:noModels?[]:[{id:'reason',name:'DeepSeek V3.2',service:'DeepSeek',available:true},{id:'other',name:'GPT-5 mini',service:'OpenAI',available:true}],
    sessions:[profile],services:[],directories:[{id:'docs',name:'项目资料',writable:true}]};
  const skills=[{id:'s1',name:'信息整理'},{id:'s2',name:'Markdown 编辑'}];
  const messages=[{id:'u1',role:'user',text:'整理一下**本周**的工作记录。\n\n`工作记录` [链接](https://example.org)',status:'completed'},
    {id:'a1',role:'assistant',text:'**本周进展**\n\n- 完成移动端交互验收\n- 更新会话说明',status:'completed'}];
  window.sent=[];
  window.phoneAgent={postMessage(json) {
    const req=JSON.parse(json);
    window.sent.push(req);
    let data;
    switch(req.action) {
      case 'info': data=info;break;
      case 'select': data=profile;break;
      case 'create': data={...profile,...req,title:'新会话',id:'phone-2'};messages.length=0;break;
      case 'configure': data={...profile,...req,id:req.sessionId};break;
      case 'submit':
        if (failSubmit) return queueMicrotask(()=>window.phoneReply(req.requestId,false,'服务不可用'));
        data={accepted:true,sessionId:req.sessionId,requestId:req.requestId};
        messages.push({id:req.requestId,role:'user',text:req.text,status:'completed'},
          {id:'reply-'+req.requestId,role:'assistant',text:'**已完成**\n\n内容保存在工作目录。',status:'completed'});
        break;
      case 'messages': {
        data={messages:req.before?[{id:'earlier',role:'user',text:'更早的任务',status:'completed'}]:messages,
          hasMore:!req.before && req.sessionId==='phone-1',activity:{status:waiting?'thinking':'idle'}};
        waiting=false;
        break;
      }
      case 'roles': data={roles:[{id:'p1',worker:'pc',computer:'笔记本',label:'研究助理'}]};break;
      case 'chooseDirectory':data={id:'extra',name:'新授权目录',writable:true};break;
      case 'files':data={files:[{name:'brief.txt',bytes:2000}]};break;
      case 'file':data={text:'文本内容 <b>文件</b>'};break;
      case 'skills':data={skills};break;
      case 'saveSkill':case 'importSkill':data={id:'s'+(skills.length+1),name:req.name};skills.push(data);break;
      case 'saveMcp':data={id:'mcp-1',name:req.name,url:req.url,hasToken:!!req.token};break;
      case 'probeMcp':data={tools:[{name:'search',description:'搜索文档'}]};break;
      case 'removeMcp':data={};break;
      case 'models':info.models.push({id:'added',name:'新模型',service:'服务',available:true});return window.phoneResume();
      case 'call':messages.push({id:'call-1',role:'user',source:'call',text:'来自通话',status:'completed'},
        {id:'reply-call-1',role:'assistant',source:'callAgent',text:'已发给当前会话',status:'completed'},
        {id:'forward',role:'user',source:'callAgent',text:'用户要求整理，我建议先看**目录**。',status:'completed'},
        {id:'reply-forward',role:'assistant',source:'phoneAgent',text:'已整理',status:'completed'});return;
      case 'close':case 'control':return;
      default:throw new Error(req.action);
    }
    queueMicrotask(()=>window.phoneReply(req.requestId,true,JSON.parse(JSON.stringify(data))));
  }};
  if (ios) {
    info.permissions=profile.permissions={workspaceWrite:true,mcp:false};
    info.capabilities={call:false};
    window.webkit={messageHandlers:{phoneAgent:window.phoneAgent}};
    delete window.phoneAgent;
    Object.defineProperty(crypto,'randomUUID',{value:undefined});
  }
  window.renderPhoneAgent({entry,draft,dark,sessionId:'phone-1'});
}

test('phone task WebView', {skip:executablePath?false:'Set CHROME_PATH or install Playwright Chromium'},async t=>{
  const browser=await chromium.launch({headless:true,executablePath});
  t.after(()=>browser.close());
  const page=await browser.newPage({viewport:{width:390,height:844},isMobile:true,hasTouch:true});
  const errors=[];
  page.on('pageerror',error=>errors.push(error.message));
  page.setDefaultTimeout(5000);
  await page.route('https://agent.test/**',route=>route.fulfill({contentType:'text/html',body:html}));
  const open=async(options={},width=390,height=844)=>{
    await page.setViewportSize({width,height});
    await page.goto('https://agent.test/');
    await page.evaluate(mockPhone,options);
    await page.locator('#issue:empty').waitFor({state:'attached'});
  };
  const presses=action=>page.evaluate(key=>window.sent.filter(row=>row.action===key),action);
  const button=name=>page.getByRole('button',{name}).first().click();
  const click=id=>page.locator('#'+id).click();
  const contains=async(id,text)=>assert.ok((await page.locator('#'+id).innerText()).includes(text));
  const visible=async id=>assert.ok(await page.locator('#'+id).isVisible());

  await t.test('WebKit uses the same task protocol and offers only available permissions',async()=>{
    await open({ios:true,draft:'继续整理'});
    await button('任务权限');
    assert.equal(await page.getByRole('switch').count(),2);
    assert.equal(await page.getByText('管理手机控制授权').count(),0);
    await page.getByRole('switch',{name:/调用 MCP/}).click();
    await button('完成');
    await button('新建并发送');
    await visible('settings');
    assert.equal(await page.locator('#call').isVisible(),false);
    const [create]=await presses('create');
    assert.deepEqual(create.permissions,{workspaceWrite:true,mcp:true});
    assert.match(create.requestId,/^[0-9a-f-]{36}$/);
    assert.equal((await presses('submit'))[0].text,'继续整理');
  });

  await t.test('default task uses no persona, preserves draft until submission and continues by session ID',async()=>{
    await open({draft:'整理清单',waiting:true});
    await contains('choices','不绑定');
    assert.equal(await page.locator('#text').inputValue(),'整理清单');
    assert.deepEqual(await presses('roles'),[]);
    assert.deepEqual(await presses('submit'),[]);
    await button('新建并发送');
    await visible('thinking');
    await page.locator('#thinking').waitFor({state:'hidden'});
    const [create]=await presses('create');
    assert.equal(create.role,'');
    assert.equal(create.worker,'');
    assert.equal(create.workspace,'');
    assert.equal(create.permissions.mcp,false);
    assert.match(create.requestId,/^[0-9a-f-]{36}$/);
    await page.locator('#text').fill('继续');
    await click('submit');
    assert.deepEqual((await presses('submit')).map(r=>[r.text,r.sessionId]),[['整理清单','phone-2'],['继续','phone-2']]);
    assert.equal((await presses('create')).length,1);
  });

  await t.test('empty task, selectable persona and model, reversible directory and skill choice',async()=>{
    await open();
    await button('人格');
    await button('研究助理');
    await button('人格');
    await button('不绑定人格');
    await button('人格');
    await button('研究助理');
    await click('model');
    await page.locator('#query').fill('mini');
    await button('GPT-5');
    await button('Skill');
    await button('信息整理');
    await button('完成');
    await button('工作目录');
    await button('选择手机目录');
    await contains('choices','新授权目录');
    await contains('choices','未选择');
    await button('Skill');
    await button('Markdown 编辑');
    await button('添加 Skill');
    await page.getByLabel('名称',{exact:true}).fill('新指令');
    await page.locator('#options textarea').fill('按日期分组。');
    await button('保存并选用');
    await button('添加 Skill');
    await page.getByLabel('名称',{exact:true}).fill('文件指令');
    await button('导入文件');
    await button('完成');
    await button('新建会话');
    const [create]=await presses('create');
    assert.deepEqual([create.model,create.worker,create.role,create.workspace],['other','pc','p1','extra']);
    assert.deepEqual(create.skills,['s2','s3','s4']);
    assert.deepEqual(await presses('submit'),[]);
  });

  await t.test('task settings persist explicit MCP permission and connection separately',async()=>{
    await open({entry:'phoneSessions',dark:true});
    await button('整理工作记录');
    await click('settings');
    await button('MCP');
    await button('添加 MCP 服务');
    await page.getByLabel('服务名称').fill('项目文档');
    await page.getByLabel('服务地址').fill('https://example.org/mcp');
    await button('保存服务');
    await button('项目文档');
    await button('测试连接');
    await contains('options','已连接');
    await button('选用服务');
    await contains('options','权限关闭');
    await button('任务权限');
    await page.getByRole('switch',{name:/调用 MCP/}).click();
    await page.getByRole('switch',{name:/写入工作目录/}).click();
    await button('完成');
    await button('保存设置');
    const [save]=await presses('configure');
    assert.equal(save.sessionId,'phone-1');
    assert.equal(save.mcp,'mcp-1');
    assert.equal(save.permissions.mcp,true);
    assert.equal(save.permissions.workspaceWrite,false);
    await click('settings');
    await button('MCP');
    await button('项目文档');
    await button('移除');
    await button('确认移除');
    assert.equal((await presses('removeMcp'))[0].id,'mcp-1');
  });

  await t.test('history, escaped workspace content, calls and return use the same chat',async()=>{
    await open({entry:'phoneSession'});
    await click('older');
    await contains('messages','更早的任务');
    assert.equal((await presses('messages'))[1].before,'u1');
    await click('files');
    await button('brief.txt');
    await contains('options','<b>文件</b>');
    assert.equal(await page.locator('#options b').count(),0);
    await click('dismiss');
    await click('call');
    assert.equal((await presses('call'))[0].sessionId,'phone-1');
    await page.evaluate(()=>window.phoneResume());
    await contains('messages','来自通话');
    await contains('messages','通话 Agent 转达');
    await contains('messages','已整理');
    assert.equal(await page.locator('#messages .mine strong').first().textContent(),'本周');
    assert.equal(await page.locator('#messages .mine code').first().textContent(),'工作记录');
    assert.equal(await page.locator('#messages .response strong').filter({hasText:'目录'}).count(),1);
    assert.equal(await page.locator('#messages article :is(a,img)').count(),0);
    assert.equal(await page.locator('#messages .mine').filter({hasText:'我建议'}).count(),0);
    if (process.env.PHONE_CALL_PREVIEW) await page.screenshot({path:process.env.PHONE_CALL_PREVIEW});
    await contains('messages','更早的任务');
    assert.equal((await presses('select')).length,1);
  });

  await t.test('missing model and unavailable submit keep drafts and never auto-send',async()=>{
    await open({draft:'保留',noModels:true,failSubmit:true});
    assert.ok(await page.locator('#submit').isDisabled());
    await click('model');
    await button('管理模型服务');
    await page.locator('#options').getByRole('button',{name:'新模型'}).click();
    await click('submit');
    await contains('issue','服务不可用');
    assert.equal(await page.locator('#text').inputValue(),'保留');
    assert.equal((await presses('submit')).length,1);
    assert.equal((await presses('create')).length,1);
  });
  await t.test('oversized pasted Skill stays editable and never reaches the native bridge',async()=>{
    await open();
    await button('Skill');
    await button('添加 Skill');
    await page.getByLabel('名称',{exact:true}).fill('示例');
    await page.locator('#options textarea').fill('文'.repeat(100000));
    await button('保存并选用');
    await contains('problem','内容过长');
    assert.deepEqual(await presses('saveSkill'),[]);
    assert.equal((await page.locator('#options textarea').inputValue()).length,100000);
  });
  await t.test('compact and wide layouts fit the available width in either theme',async()=>{
    for (const [width,height] of [[320,568],[390,844],[844,390],[1024,768]]) {
      await open({dark:width>390,draft:'示例'},width,height);
      const metrics=await page.evaluate(()=>{
        const main=document.querySelector('main').getBoundingClientRect();
        return {left:main.left,right:innerWidth-main.right,
          overflow:[...document.querySelectorAll('html,section,#content,#composer')].some(el=>el.scrollWidth>el.clientWidth+1),
          fits:document.querySelector('#submit').getBoundingClientRect().bottom<=innerHeight};
      });
      assert.ok(Math.abs(metrics.left-metrics.right)<1);
      assert.equal(metrics.overflow,false);
      assert.equal(metrics.fits,true);
    }
  });
  assert.deepEqual(errors,[]);
});
