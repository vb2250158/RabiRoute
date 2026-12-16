import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

const source = extension => readFileSync(new URL('../resources/web/mobile-agent-services.' + extension, import.meta.url), 'utf8');

function workspace() {
  const events = [];
  function element(tag) {
    return {
      tag, children: [], data: {}, dataset: {}, listeners: {}, style: {setProperty() {}},
      classList: {add() {}}, scrollTop: 0, value: '', textContent: '',
      append(...nodes) { this.children.push(...nodes); },
      prepend(...nodes) { this.children.unshift(...nodes); },
      replaceChildren(...nodes) { this.children.splice(0, this.children.length, ...nodes); },
      removeChild(node) { this.children.splice(this.children.indexOf(node),1); },
      insertBefore(node,before) {
        if(this.children.includes(node)) this.removeChild(node);
        this.children.splice(before?this.children.indexOf(before):this.children.length,0,node);
      },
      addEventListener(key, fn) { this.listeners[key] = fn; },
      setAttribute(key, value) { this.data[key] = value; },
      click() { if (!this.disabled) this.listeners.click?.({target: this}); },
      input(value) { this.value = value; this.listeners.input(); },
      showModal() { this.open = true; }, close() { this.open = false; },
      get childElementCount() { return this.children.length; }
    };
  }
  const ids = Object.fromEntries([...source('html').matchAll(/id="(\w+)"/g)].map(([,id]) => [id,{...element('div'),id}]));
  for (const [nav, values] of [[ids.states, ['all','running','waiting','completed']], [ids.ranges, ['1','7']]]) {
    nav.append(...values.map(value => ({...element('button'),value})));
  }
  const document = {
    documentElement: element('html'), createElement: element, createElementNS: (_,tag) => element(tag),
    querySelectorAll: selector => selector === '[id]' ? Object.values(ids) : []
  };
  const window = {mobileAgents: {postMessage: payload => events.push(JSON.parse(payload))}};
  vm.runInNewContext(source('js'), {document,window});
  const phone = {key:'phone',name:'手机',phone:true,online:true,
    agents:[{key:'phone',name:'本机 Agent',provider:'phone',available:true}],
    rows:[{key:'mobile',updated:7,agent:'本机 Agent',provider:'phone',state:'running',title:'整理日程',live:true}]};
  const pc = {key:'desk',name:'工作电脑',online:true,
    agents:[{key:'local',name:'Codex',provider:'codex',available:true,workspaces:[]}],
    rows:[{key:'desktop',updated:8,agent:'Codex',provider:'codex',state:'waiting',title:'阅读计划',live:true}]};
  const render = data => window.renderAgentServices({devices:[phone,pc],...data});
  render();
  return {window,events,ids,render,phone,pc};
}

test('same activity list contains phone and PC, preserves filters, and addresses the offered row', () => {
  const {ids,events,render} = workspace();
  assert.deepEqual(ids.rows.children.map(node => node.dataset.key), ['desktop','mobile']);
  ids.states.children[2].click();
  render();
  assert.equal(ids.rows.children.length,1);
  ids.rows.children[0].click();
  assert.deepEqual(events,[{action:'open',key:'desktop'}]);
  ids.states.children[0].click();
  ids.query.input('手机 日程');
  ids.rows.children[0].click();
  assert.deepEqual(events.at(-1),{action:'open',key:'mobile'});
  ids.query.input('COdex');
  assert.deepEqual(ids.rows.children.map(node=>node.dataset.key),['desktop']);
});

test('a disconnected worker cannot trigger a live session action, and back closes only one level', () => {
  const {ids,events,pc,render,window} = workspace();
  pc.offline=true;
  pc.online=false;
  pc.rows[0].live=false;
  render();
  ids.rows.children[0].click();
  assert.equal(ids.sheet.open,true);
  assert.deepEqual(events,[]);
  assert.equal(window.agentServicesBack(),true);
  assert.equal(ids.sheet.open,false);
  assert.equal(window.agentServicesBack(),false);
  ids.stats.click();
  assert.equal(ids.usage.hidden,false);
  assert.equal(ids.refreshUsage.disabled,true);
  window.agentServicesBack();
  assert.equal(ids.sessions.hidden,false);
});

test('phone forwards only a draft; a PC needs a separate submit and uncertain results cannot double-submit', () => {
  const {ids,events,window} = workspace();
  ids.compose.click();
  ids.draft.input('本机草稿');
  ids.create.click();
  assert.deepEqual(events,[{action:'phoneNew',draft:'本机草稿'}]);
  window.agentServicesBack();
  ids.draft.input('');
  ids.devices.click();
  ids.options.children[2].click();
  ids.compose.click();
  assert.equal(ids.create.disabled,true);
  ids.draft.input('检查状态');
  ids.create.click();
  ids.create.click();
  assert.equal(events.length,2);
  assert.deepEqual(events.at(-1),{action:'create',key:'local',workspace:'',prompt:'检查状态'});
  window.agentServiceReceipt('等待确认',false,true);
  ids.create.click();
  assert.equal(events.length,2);
  assert.equal(ids.draft.value,'检查状态');
  window.agentServiceReceipt('已送达',true,false);
  assert.equal(ids.draft.value,'');
  assert.equal(ids.sessions.hidden,false);
});

test('only requests usage from the selected computer and ignores results for other periods', () => {
  const {ids,events,render} = workspace();
  ids.stats.click();
  assert.deepEqual(events.at(-1),{action:'usage',device:'desk',days:1});
  ids.ranges.children[1].click();
  assert.deepEqual(events.at(-1),{action:'usage',device:'desk',days:7});
  render({usage:{device:'desk',days:1,totals:{input:8,output:5}}});
  assert.equal(ids.total.textContent,'—');
  render({usage:{device:'desk',days:7,totals:{input:8,output:5}}});
  assert.equal(ids.total.textContent,'13');
});

test('background activity changes and typing retain the active task, avatar, input and picker',()=>{
  const {ids,render,pc,events,window}=workspace();
  const row=ids.rows.children[0],avatar=row.children[0];
  ids.query.input('Codex');
  assert.equal(ids.rows.children[0],row);
  pc.rows[0].state='running';
  pc.rows[0].title='新进度';
  render();
  assert.equal(ids.rows.children[0],row);
  assert.equal(row.children[0],avatar);
  assert.match(row.data['aria-label'],/新进度.*进行中/);
  ids.devices.click();
  const active=ids.options.children[0];
  assert.equal(ids.devices.data['aria-expanded'],'true');
  render();
  assert.equal(ids.options.children[0],active);
  window.agentServicesBack();
  assert.equal(ids.devices.data['aria-expanded'],'false');
  row.click();
  assert.deepEqual(events.at(-1),{action:'open',key:'desktop'});
});

test('phone creation keeps the draft and describes the existing role accurately',()=>{
  const {ids,render,events}=workspace();
  ids.compose.click();
  const first=ids.target.children[0];
  assert.match(ids.createNote.textContent,/沿用当前角色/);
  assert.doesNotMatch(ids.createLabel.textContent,/选择角色/);
  ids.draft.input('字'.repeat(6001));
  assert.equal(ids.create.disabled,true);
  assert.match(ids.createNote.textContent,/6000/);
  render();
  assert.equal(ids.target.children[0],first);
  assert.equal(ids.draft.value.length,6001);
  ids.draft.input('好了');
  ids.create.click();
  assert.deepEqual(events,[{action:'phoneNew',draft:'好了'}]);
});

test('motion parameters track the shared tokens and never require animation to complete',()=>{
  const tokens=JSON.parse(readFileSync(new URL('../motion/motion.json',import.meta.url),'utf8'));
  const style=source('css');
  for(const [key,duration] of Object.entries(tokens.duration)) assert.ok(style.includes('--motion-duration-'+key+':'+duration+'ms'));
  for(const [key,values] of Object.entries(tokens.easing)) assert.ok(style.includes('--motion-ease-'+key+':cubic-bezier('+values.join(', ')+')'));
  for(const [key,value] of Object.entries(tokens.distance)) assert.ok(style.includes('--motion-distance-'+key+':'+value+'px'));
  for(const [key,value] of Object.entries(tokens.scale)) assert.ok(style.includes('--motion-scale-'+key+':'+value));
  assert.match(style,/prefers-reduced-motion:reduce/);
  const {ids,window}=workspace();
  ids.rows.animate=()=>assert.fail('animation requested with reduced motion');
  window.matchMedia=()=>({matches:false});
  ids.states.children[2].click();
  assert.equal(ids.rows.children[0].dataset.key,'desktop');
  assert.equal(ids.states.children[2].data['aria-pressed'],'true');
});

test('filter totals reflect current search and live states, never stale activity',()=>{
  const {ids,events,pc,phone,render}=workspace();
  const [all,running,waiting]=ids.states.children;
  assert.equal(running.children[0].textContent,'1');
  assert.equal(waiting.children[0].textContent,'1');
  ids.query.input('工作电脑');
  assert.equal(running.children[0].hidden,true);
  assert.equal(waiting.children[0].hidden,false);
  ids.query.input('');
  pc.rows[0].live=false;
  render();
  assert.equal(waiting.children[0].hidden,true);
  waiting.click();
  assert.equal(ids.rows.children[0].className,'blank');
  all.click();
  assert.deepEqual(ids.rows.children.map(node=>node.dataset.key),['desktop','mobile']);
  running.click();
  ids.rows.children[0].click();
  assert.deepEqual(events,[{action:'open',key:phone.rows[0].key}]);
});

test('a failed initial directory has one retry, cached details update or close on revocation',()=>{
  const {ids,pc,render,events}=workspace();
  const initial={...pc,rows:[],agents:[],issue:'电脑暂时不可用'};
  render({devices:[initial]});
  assert.equal(ids.footer.children.length,0);
  ids.rows.children[0].children.at(-1).children[0].click();
  assert.deepEqual(events,[{action:'refresh'}]);
  render({devices:[{...initial,rows:[{...pc.rows[0],live:false}]}]});
  ids.rows.children[0].click();
  assert.equal(ids.sheet.open,true);
  render({devices:[pc]});
  ids.options.children[1].click();
  assert.deepEqual(events.at(-1),{action:'open',key:'desktop'});
  ids.rows.children[0].listeners.contextmenu({preventDefault(){}});
  assert.equal(ids.sheet.open,true);
  render({devices:[]});
  assert.equal(ids.sheet.open,false);
});

test('the two columns keep search, draft, workspace and target separate when availability changes',()=>{
  const {ids,render,pc,phone,events}=workspace();
  const agent=pc.agents[0];
  agent.workspaces=[{key:'workspace',name:'LongFolder'.repeat(30)}];
  ids.compose.click();
  assert.equal(ids.draftMeter.textContent,'0 / 6,000');
  ids.draft.input('草稿');
  assert.equal(ids.optional.hidden,false);
  assert.match(ids.draftMeter.textContent,/2 .*6,000/);
  ids.target.click();
  ids.sheetQuery.input('CodeX');
  const [devices,agents]=ids.options.children[0].children;
  assert.equal(devices.data['aria-label'],'设备');
  assert.equal(agents.data['aria-label'],'Agent');
  assert.equal(devices.children.length,1);
  agents.children[0].click();
  assert.equal(ids.sheet.open,false);
  assert.equal(ids.optional.hidden,true);
  assert.match(ids.draftMeter.textContent,/2 .*12,000/);
  ids.workspaces.children[0].click();
  ids.options.children[1].click();
  render({devices:[phone,{...pc,agents:[]}]});
  assert.equal(ids.create.disabled,true);
  assert.equal(ids.draft.value,'草稿');
  render();
  assert.equal(ids.create.disabled,false);
  agent.workspaces=[];
  render();
  assert.equal(ids.create.disabled,true);
  assert.match(ids.createNote.textContent,/工作区/);
  ids.create.click();
  assert.deepEqual(events,[]);
});
