/* Both hosts supply a read-only projection and resolve the opaque keys in its actions. */
(() => {
  'use strict';
  const ui = Object.fromEntries([...document.querySelectorAll('[id]')].map(node => [node.id, node]));
  const paths = {
    devices:'M14 17H4a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v1M9 17v3m-3 0h6M16 9h5a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1h-5a1 1 0 0 1-1-1V10a1 1 0 0 1 1-1Zm3 9h.1',
    chart:'M3 3v16a2 2 0 0 0 2 2h16M8 17v-4m5 4V5m5 12V9',
    compose:'M12 3H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7M16 5l3 3m-9 9-4 1 1-4L18 3a2.1 2.1 0 0 1 3 3Z',
    monitor:'M4 3h16q2 0 2 2v11q0 2-2 2H4q-2 0-2-2V5Q2 3 4 3ZM12 18v4m-4 0h8',
    phone:'M8 2h8q3 0 3 3v14q0 3-3 3H8q-3 0-3-3V5q0-3 3-3ZM11 18h2',
    bot:'M12 8V4H9M6 8h12a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2v-8a2 2 0 0 1 2-2ZM2 14h2m16 0h2M9 13v2m6-2v2',
    search:'M19 11a8 8 0 1 1-16 0 8 8 0 0 1 16 0Zm-2.4 5.6L21 21',
    close:'M6 6l12 12M18 6 6 18', back:'m15 5-7 7 7 7', next:'m9 5 7 7-7 7', down:'m5 9 7 7 7-7',
    arrow:'M4 12h16m-7-7 7 7-7 7', send:'m3 4 18 8-18 8 3-8Zm3 8h15',
    reply:'M21 13a5 5 0 0 1-5 5h-5l-5 3v-4a5 5 0 0 1-3-4V9a5 5 0 0 1 5-5h8a5 5 0 0 1 5 5Zm-13-2h.1m3.9 0h.1m3.9 0h.1',
    activity:'M3 12h5l3-8 4 16 3-8h3', check:'m4 12 5 5L20 6',
    refresh:'M3 11a9 9 0 0 1 15-6l3 3m0-5v5h-5m5 5a9 9 0 0 1-15 6l-3-3m0 5v-5h5',
    folder:'M3 18V6a2 2 0 0 1 2-2h5l2 3h7a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2ZM3 10h18',
    history:'M3 11a9 9 0 1 1 2 7M3 4v7h7M12 7v6l3 2',
    pin:'m15 3 6 6m-1-1-8 7 1 4-8-8 4 1 7-8M3 21l6-6',
    cloud:'M3 3l18 18M9 5a7 7 0 0 1 10 6 4 4 0 0 1 2 6M5.5 7A7 7 0 0 0 9 20h6',
  };
  const status = {running:'进行中',waiting:'待回复',completed:'已完成',paused:'已暂停',pending:'待确认',failed:'未完成',
    interrupted:'已中断',idle:'空闲',ready:'可继续',cached:'上次记录',offline:'离线',loading:'更新中'};
  const svg = name => {
    const node = document.createElementNS('http://www.w3.org/2000/svg','svg');
    node.setAttribute('viewBox','0 0 24 24');
    node.setAttribute('aria-hidden','true');
    const path = document.createElementNS(node.namespaceURI,'path');
    path.setAttribute('d',paths[name] || paths.bot);
    node.append(path);
    return node;
  };
  const el = (tag, cls, ...children) => {
    const node = document.createElement(tag);
    if (cls) node.className = cls;
    node.append(...children);
    return node;
  };
  const span = (cls, ...children) => el('span',cls,...children);
  const button = (cls, fn, ...children) => {
    const node = el('button',cls,...children);
    node.addEventListener('click',fn);
    return node;
  };
  const link = (name, title, action) => button('link',action,svg(name),title);
  const send = (action,fields = {}) => {
    const event = {action,...fields};
    const channel = window.webkit?.messageHandlers?.mobileAgents;
    if (channel) channel.postMessage(event);
    else window.mobileAgents.postMessage(JSON.stringify(event));
  };
  const matches = (needle,...words) => {
    const value = words.join(' ').toLocaleLowerCase();
    return needle.trim().toLocaleLowerCase().split(/\s+/u).every(word => value.includes(word));
  };
  const numeric = value => Number(value).toLocaleString('zh-CN');
  const clock = new Intl.DateTimeFormat('zh-CN',{hour:'2-digit',minute:'2-digit',hour12:false});
  const when = ms => {
    if (!Number.isFinite(ms) || ms <= 0) return '';
    const date = new Date(ms), today = new Date(), yesterday = new Date();
    if (!Number.isFinite(date.getTime())) return '';
    yesterday.setDate(today.getDate()-1);
    const time = clock.format(date);
    return date.toDateString() === today.toDateString() ? time :
      date.toDateString() === yesterday.toDateString() ? '昨天 ' + time :
      (date.getFullYear() === today.getFullYear() ? '' : date.getFullYear() + '/') + (date.getMonth()+1) + '/' + date.getDate();
  };
  let state = {devices:[],loading:true}, page = 'sessions', filter = 'all', device = '', sheet = null;
  let usageKey = '', range = 1, targetKey = 'phone', workspaceKey = '', creating = false;
  let pending = '';
  const signature = () => JSON.stringify([targetKey,workspaceKey,ui.draft.value.trim()]);
  const computers = () => state.devices.filter(pc => !pc.phone);
  const selected = key => state.devices.find(pc => pc.key === key);
  const endpoints = pc => (pc?.agents || []).map(agent => ({...agent, pc}));
  const target = () => state.devices.flatMap(endpoints).find(row => row.key === targetKey);
  const logo = (provider, glyph = 'bot') => {
    const result = span('avatar');
    result.dataset.brand = provider || '';
    const src = state.brands?.[provider];
    if (typeof src === 'string' && /^data:image\/(png|webp|jpeg|svg\+xml);base64,/.test(src)) {
      const image = el('img');
      image.alt = '';
      image.onerror = () => result.replaceChildren(svg(glyph));
      image.src = src;
      result.append(image);
    } else result.append(svg(provider === 'phone' ? 'phone' : glyph));
    return result;
  };
  function label(title,note) {
    const col = span('grow',span('title',title));
    if (note) col.append(span('hint',note));
    return col;
  }
  function item(icon, title, note, action, active = false) {
    const node = button('item',action,icon,label(title,note),svg(active ? 'check' : 'next'));
    if (active) {
      node.classList.add('selected');
      node.setAttribute('aria-pressed','true');
    }
    return node;
  }
  function blank(icon,title,text,...actions) {
    const node = el('div','blank',logo('',icon),el('h2','',title),el('p','hint',text));
    if (actions.length) node.append(el('div','tools',...actions));
    return node;
  }
  const write = (node, text) => { if (node.textContent !== text) node.textContent = text; };
  const entrances = new WeakMap();
  function enter(node, direction = 1) {
    if (!node?.animate || !window.matchMedia?.('(prefers-reduced-motion: no-preference)').matches) return;
    const style = getComputedStyle(document.documentElement);
    const token = name => style.getPropertyValue('--motion-' + name).trim();
    const duration = parseFloat(token('duration-exit'));
    const distance = parseFloat(token('distance-exit'));
    if (!duration || !distance) return;
    entrances.get(node)?.cancel();
    const animation = node.animate([
      { transform:'translateY(' + direction * distance + 'px)', opacity:.94 },
      { transform:'translateY(0)', opacity:1 },
    ],{duration,easing:token('ease-enter')});
    entrances.set(node,animation);
  }

  // Reconcile the ordered projection without disconnecting a focused or pressed task.
  function reconcile(parent, nodes) {
    const keep = new Set(nodes);
    for (const child of [...parent.children]) if (!keep.has(child)) parent.removeChild(child);
    nodes.forEach((node,index)=>{
      if (parent.children[index] !== node) parent.insertBefore(node, parent.children[index] || null);
    });
  }
  let trigger, sheetSignature, composeSignature, usageSignature, sheetTask;
  function pageTo(key) {
    closeSheet();
    if (page === 'usage' && key !== 'usage') send('closeUsage');
    const previous = page;
    page = key;
    for (const name of ['sessions','usage','new']) ui[name].hidden = key !== name;
    render();
    if (previous !== key) enter(ui[page],page === 'sessions' ? -1 : 1);
  }
  window.agentServicesBack = () => {
    if (sheet) closeSheet();
    else if (shared?.back()) return true;
    else if (page !== 'sessions') pageTo('sessions');
    else if (ui.query.value) {
      ui.query.value = '';
      renderFeed();
    }
    else return false;
    return true;
  };
  function popup(title, render, placeholder, source, taskKey) {
    sheetTask = taskKey;
    trigger?.setAttribute('aria-expanded','false');
    trigger = source;
    trigger?.setAttribute('aria-expanded','true');
    sheet = render;
    ui.sheetTitle.textContent = title;
    ui.sheetFind.hidden = !placeholder;
    ui.sheetQuery.value = '';
    ui.sheetQuery.placeholder = placeholder || '';
    ui.options.scrollTop = 0;
    updateSheet();
    if (sheet && !ui.sheet.open) ui.sheet.showModal();
  }
  function closeSheet() {
    sheet = null;
    sheetTask = null;
    trigger?.setAttribute('aria-expanded','false');
    trigger = null;
    if (ui.sheet.open) ui.sheet.close();
  }
  function updateSheet(refresh = false) {
    if (!sheet) return;
    const entry = tasks.get(sheetTask);
    if (sheetTask && !entry) return closeSheet();
    const next = JSON.stringify([entry?.row,state.devices.map(pc=>[pc.key,pc.name,pc.online,pc.offline,pc.agents,pc.issue,pc.sync])]);
    if (refresh === true && next === sheetSignature) return;
    sheetSignature = next;
    const prior = ui.options.querySelectorAll?.('.groups .scroll');
    ui.options.replaceChildren(...sheet(ui.sheetQuery.value));
    if (refresh === true && prior?.length) {
      ui.options.querySelectorAll('.groups .scroll').forEach((col,i)=>{ col.scrollTop = prior[i]?.scrollTop || 0; });
    }
  }
  function phoneTools() {
    return [link('history','本机会话',()=>{closeSheet();send('phoneSessions')}),
      link('folder','工作区',()=>{closeSheet();send('phoneFiles')})];
  }
  function chooseDevice(stats = false) {
    popup(stats ? '查看电脑用量' : '按设备筛选',query => {
      const entries = [], current = stats ? usageKey : device;
      function choose(id) {
        closeSheet();
        if (id === current) return;
        if (stats) {
          usageKey = id;
          getUsage();
        } else {
          device = id;
          ui.feed.scrollTop = 0;
          renderFeed();
        }
        enter(stats ? ui.trend : ui.rows);
      }
      if (!stats && matches(query,'全部设备')) entries.push(item(logo('','devices'),'全部设备','',()=>choose(''),!current));
      for (const pc of stats ? computers() : state.devices) {
        if (!matches(query,pc.name,pc.phone ? '手机 本机 Agent' : '电脑')) continue;
        const note = pc.phone ? '本机 Agent' : pc.offline ? '离线' : pc.issue ? pc.issue :
          pc.sync === 'syncing' ? '正在同步' : pc.sync === 'partial' ? '部分已更新' :
          pc.sync === 'stale' || pc.sync === 'unavailable' ? '在线 · 状态待更新' : pc.online ? '在线' : '等待连接';
        entries.push(item(logo(pc.phone ? 'phone' : '','monitor'),pc.name,note,()=>choose(pc.key),pc.key===current));
      }
      if (!entries.length) entries.push(blank('search','没有匹配的设备','换个名称试试'));
      if (!stats && selected('phone')) entries.push(el('div','tools',...phoneTools()));
      return entries;
    },'搜索设备',stats ? ui.usageDevice : ui.devices);
  }
  function times(row) {
    const changed = when(row.updated), observed = when(row.observedAt);
    return [changed && '会话更新 '+changed, observed && '上次同步 '+observed].filter(Boolean).join(' · ');
  }
  function openRow(row,pc) {
    if (row.shared) return shared.open(row.shared);
    if (row.live) send('open',{key:row.key});
    else popup(pc.name,()=>{
      const current = tasks.get(row.key);
      const note = current.row.live ? '连接已恢复' : current.pc.offline ? '电脑已离线' :
        current.pc.issue ? '同步失败' : current.pc.sync === 'syncing' ? '正在同步会话' : 'Agent 状态待更新';
      return [
        label(current.row.title,[note,times(current.row)].filter(Boolean).join(' · ')),
        current.row.live ? link('history','打开原会话',()=>{closeSheet();openRow(current.row,current.pc)}) :
          link('refresh','更新列表',()=>{closeSheet();send('refresh')}),
      ];
    },null,null,row.key);
  }
  const tasks = new Map();
  const statusIcons = {running:'activity',waiting:'reply',completed:'check'};
  const counts = new Map();
  for (const tab of ui.states.children) {
    if (tab.value !== 'running' && tab.value !== 'waiting') continue;
    const count = span('count');
    count.hidden = true;
    tab.append(count);
    counts.set(tab.value,count);
  }
  function task(row,pc,grouped) {
    let entry = tasks.get(row.key);
    if (!entry) {
      const title = span('title'), time = span('time'), tag = span('tag');
      const deviceName = span('device-title cut'), agentName = span('agent-name cut');
      const who = span('who',deviceName,agentName);
      const pin = svg('pin'), avatar = logo(row.provider);
      const body = span('grow',span('split',title,time),span('details',who,pin,tag));
      const node = button('task',()=>openRow(entry.row,entry.pc),avatar,body);
      node.dataset.key = row.key;
      node.setAttribute('aria-haspopup','dialog');
      node.addEventListener('contextmenu',event=>{
        event.preventDefault();
        popup('会话详情',()=>{
          const {row,pc} = entry;
          return [
            label(row.title,[row.project,row.preview,times(row)].filter(Boolean).join(' · ')),
            ...(row.live && !row.shared ? [item(logo('','pin'),row.pinned?'取消置顶':'置顶会话','',()=>{closeSheet();send('pin',{key:row.key})})] : []),
            row.live ? item(logo('','history'),'打开原会话',pc.name+' · '+row.agent,()=>{closeSheet();openRow(entry.row,entry.pc)}) :
              link('refresh','更新列表',()=>{closeSheet();send('refresh')}),
          ];
        },null,node,row.key);
      });
      entry = {title,time,tag,deviceName,agentName,pin,avatar,node,provider:row.provider,src:state.brands?.[row.provider]};
      tasks.set(row.key,entry);
    }
    entry.row = row;
    entry.pc = pc;
    const {title,time,tag,deviceName,agentName,pin,node} = entry;
    const kind = row.live ? row.state : pc.offline ? 'offline' :
      pc.sync === 'syncing' && !state.notice ? 'loading' : 'cached';
    write(title,row.title);
    write(time,when(row.updated));
    write(deviceName,pc.name);
    write(agentName,row.agent);
    const stateName = status[kind] || status.ready;
    const repeated = grouped && (kind === 'cached' || kind === 'loading');
    if (tag.hidden !== repeated) tag.hidden = repeated;
    if (tag.dataset.kind !== kind) {
      tag.dataset.kind = kind;
      const icon = statusIcons[kind];
      tag.replaceChildren(...(icon ? [svg(icon)] : []),stateName);
    }
    if (entry.provider !== row.provider || entry.src !== state.brands?.[row.provider]) {
      const avatar = logo(row.provider);
      entry.avatar.replaceWith(avatar);
      entry.avatar = avatar;
      entry.provider = row.provider;
      entry.src = state.brands?.[row.provider];
    }
    if (entry.pinned !== !!row.pinned) {
      node.className = row.pinned ? 'task pinned' : 'task';
      pin.style.display = row.pinned ? '' : 'none';
      entry.pinned = !!row.pinned;
    }
    const desc = [row.title,pc.name,row.agent,stateName,times(row)].filter(Boolean).join('，');
    if (entry.desc !== desc) node.setAttribute('aria-label',entry.desc = desc);
    return node;
  }
  function clearFilters() {
    device = '';
    ui.query.value = '';
    filter = 'all';
    ui.feed.scrollTop = 0;
    renderFeed();
  }
  // Provider readiness is independent of PC connectivity. Keep one quiet retry in the list.
  function feedIssue(pcs,chosen) {
    if (chosen?.phone) return '';
    if (state.notice) return state.notice;
    const remote = pcs.filter(pc=>!pc.phone);
    const errors = remote.filter(pc=>pc.issue && !pc.offline);
    if (errors.length > 1) return errors.length+' 台电脑同步失败';
    if (errors.length) return errors[0].issue;
    if (remote.length && remote.every(pc=>pc.offline)) return '电脑已离线';
    const pending = remote.filter(pc=>pc.sync === 'partial' || pc.sync === 'stale' || pc.sync === 'unavailable');
    if (!pending.length) return '';
    if (pending.some(pc=>pc.sync === 'partial') || remote.some(pc=>pc.sync === 'ready')) return '部分 Agent 状态待更新';
    if (pending.every(pc=>pc.sync === 'unavailable')) return '电脑在线，Agent 暂未响应';
    return '电脑在线，Agent 状态待更新';
  }
  // A common source status stays above the list. Mixed sources keep a label on every row.
  function historyNotice(list,alert,pcs) {
    if (state.notice || list.length < 2) return '';
    const {pc,row} = list[0];
    if (pc.phone || pc.offline || list.some(item=>item.pc !== pc || item.row.live)) return '';
    if (pcs.some(other=>other !== pc && other.issue && !other.offline)) return '';
    const failed = !!pc.issue && pc.issue === alert;
    if (!failed && !pc.refreshing) return '';
    const stamp = list.every(item=>item.row.observedAt === row.observedAt) && when(row.observedAt);
    const history = stamp ? '上次同步 ' + stamp : '显示上次记录';
    return failed ? alert + ' · ' + history : history;
  }
  const retryText = span('');
  const retry = link('refresh',retryText,()=>send('refresh'));
  const issueText = span('');
  function renderFeed(refresh = false) {
    const chosen = selected(device);
    if (!chosen && !state.loading) device = '';
    const primary = chosen ? [chosen] : state.devices;
    const pcs = shared?.devices(chosen,primary) ?? primary;
    const q = ui.query.value.trim();
    ui.clear.hidden = !ui.query.value;
    write(ui.deviceName,chosen?.name || '全部设备');
    const icon = !chosen ? 'devices' : chosen.phone ? 'phone' : 'monitor';
    if (ui.deviceIcon.dataset.icon !== icon) {
      ui.deviceIcon.dataset.icon = icon;
      ui.deviceIcon.replaceChildren(svg(icon));
    }
    const list = [];
    const totals = {running:0,waiting:0};
    for (const pc of pcs) {
      for (const row of pc.rows) {
        if (q && !matches(q,pc.name,row.title,row.agent,row.provider,row.project,row.preview)) continue;
        if (row.live && counts.has(row.state)) totals[row.state]++;
        if (filter !== 'all' && (!row.live || row.state !== filter)) continue;
        list.push({pc,row,running:row.live === true && row.state === 'running'});
      }
    }
    for (const button of ui.states.children) {
      button.setAttribute('aria-pressed',String(button.value === filter));
      const badge = counts.get(button.value);
      if (!badge) continue;
      const n = totals[button.value];
      badge.hidden = !n;
      write(badge,n > 99 ? '99+' : String(n));
    }
    list.sort((a,b)=>Number(b.running)-Number(a.running)
      || Number(!!b.row.pinned)-Number(!!a.row.pinned)
      || b.row.updated-a.row.updated);
    const query = !!q || filter !== 'all' || !!device;
    const alert = shared?.active ? '' : feedIssue(primary,chosen);
    const syncing = pcs.some(pc=>pc.sync === 'syncing');
    // Keep the task under the reader's finger still when a newer task appears above it.
    const anchor = refresh && ui.feed.scrollTop > 0 && [...ui.rows.children].find(node =>
      node.dataset.key && node.offsetTop + node.offsetHeight > ui.feed.scrollTop);
    const top = anchor && anchor.offsetTop;
    const scroll = ui.feed.scrollTop;
    const history = historyNotice(list,alert,pcs);
    const affected = pcs.filter(pc=>!pc.phone && !pc.offline && (pc.issue || pc.sync !== 'ready'));
    const refreshing = affected.length > 0 && affected.every(pc=>pc.refreshing);
    const partial = !!alert && pcs.some(pc=>!pc.phone && pc.sync === 'ready' && !pc.issue);
    ui.notice.dataset.history = String(!!history);
    if ((list.length || partial) && (alert || history)) {
      write(issueText,history || alert);
      retry.disabled = refreshing;
      retry.setAttribute('aria-busy',String(refreshing));
      write(retryText,refreshing ? '同步中' : '刷新');
      if (!ui.notice.children.length) ui.notice.append(issueText,retry);
    } else if (ui.notice.children.length) ui.notice.replaceChildren();
    const focus = document.activeElement?.dataset.key;
    const contents = list.map(({row,pc})=>task(row,pc,!!history));
    if (!list.length) {
      if (shared?.active && !query) contents.push(shared.empty());
      else if (state.loading && !query) contents.push(blank('history','正在读取会话','进行中的会话排在前面。'));
      else if (state.signIn) contents.push(blank('monitor','连接 RabiLink','先登录并连接你的设备。',link('monitor','打开设置',()=>send('settings'))));
      else if (partial) {
        const heading = q ? '没有匹配的会话' : filter === 'all' ? '暂无会话' : '暂无'+status[filter]+'的会话';
        contents.push(blank('search',heading,'当前只显示已同步的设备。',...(query?[button('soft',clearFilters,'清除筛选')]:[])));
      }
      else if (alert) {
        const again = link('refresh',refreshing?'同步中':'重新读取',()=>send('refresh'));
        again.disabled = refreshing;
        again.setAttribute('aria-busy',String(refreshing));
        contents.push(blank('cloud',alert === '电脑已离线'?'电脑已离线':'会话暂时不可用',
          alert === '电脑已离线'?'电脑上线后，可以继续查看会话。':alert,
          again,...(query?[link('close','清除筛选',clearFilters)]:[])));
      }
      else if (syncing && !q) contents.push(blank('history','正在同步会话','同步后会显示最新状态。',
        ...(refreshing?[]:[link('refresh','刷新',()=>send('refresh'))])));
      else if (query) {
        const heading = !q && filter !== 'all' ? '暂无'+status[filter]+'的会话' : '没有匹配的会话';
        const hint = q ? '试试任务名、设备名或 Agent 名。' : '可以切换设备或查看全部会话。';
        contents.push(blank('search',heading,hint,button('soft',clearFilters,'清除筛选')));
      }
      else contents.push(blank('bot','还没有会话','选择一台设备，和 Agent 开始对话。',link('compose','新建会话',compose)));
    }
    const actions = [];
    if (pcs.some(pc=>pc.more)) {
      const more = link('down',state.moreLoading?'正在读取…':'加载更多会话',()=>send('more',{device}));
      more.disabled = !!state.moreLoading;
      actions.push(more);
    }
    if (chosen?.phone) actions.push(...phoneTools());
    if (chosen?.online && !chosen.phone) actions.push(link('bot','查看 Agent',()=>send('agents',{device:chosen.key})));
    reconcile(ui.rows,contents);
    ui.footer.replaceChildren(...actions);
    ui.feed.scrollTop = anchor?.isConnected ? scroll + anchor.offsetTop - top : scroll;
    if (focus && document.activeElement?.dataset.key !== focus) contents.find(node=>node.dataset.key===focus)?.focus({preventScroll:true});
  }

  function getUsage() {
    if (!usageKey) usageKey = computers().find(pc=>pc.online)?.key || computers()[0]?.key || '';
    if (selected(usageKey)?.online) send('usage',{device:usageKey,days:range});
    renderUsage();
  }
  function showUsage() {
    usageKey = selected(device)?.phone ? '' : device;
    pageTo('usage');
    getUsage();
  }
  function renderUsage() {
    const pc = selected(usageKey);
    const next = JSON.stringify([usageKey,range,pc?.online,pc?.name,computers().length,state.usage,Object.keys(state.brands || {})]);
    if (usageSignature === next) return;
    usageSignature = next;
    for (const button of ui.ranges.children) button.setAttribute('aria-pressed',String(Number(button.value)===range));
    ui.usageName.textContent = pc?.name || '选择电脑';
    const active = state.usage;
    const data = active && active.device===usageKey && active.days===range ? active : null;
    ui.refreshUsage.disabled = !pc?.online || !!data?.loading;
    ui.total.textContent = '—';
    ui.trend.replaceChildren();
    ui.breakdown.replaceChildren();
    ui.moreUsage.replaceChildren();
    if (!pc) {
      ui.usageNotice.textContent = computers().length ? '选择要查看用量的电脑。' : '连接电脑后可查看该电脑上各个 Agent 的用量。';
      return;
    }
    if (pc.online) ui.moreUsage.append(link('chart','查看完整统计',()=>send('usageDetails',{device:pc.key,days:range})));
    const note = !pc.online ? '电脑离线，请切换到在线电脑。' : data?.notice || (!data || data.loading ? '正在读取用量…':'');
    ui.usageNotice.textContent = note;
    if (!data?.totals) return;
    const {input,output} = data.totals, total = input + output;
    ui.total.textContent = numeric(total);
    if (range === 7 && data.trend?.length) {
      const chart = el('div','bars');
      const max = Math.max(1,...data.trend.map(point=>point.tokens));
      for (const point of data.trend) {
        const bar = span('');
        bar.style.height = (point.tokens / max * 100) + '%';
        bar.setAttribute('aria-label',point.day+'，'+numeric(point.tokens)+' Token');
        bar.title = bar.getAttribute('aria-label');
        chart.append(bar);
      }
      ui.trend.append(chart,el('div','split',span('',data.trend[0].day),span('',data.trend.at(-1).day)));
    } else {
      const bars = el('div','stat-line');
      for (const num of [input,output]) {
        const bar = span('');
        bar.style.width = (num / Math.max(1,total) * 100) + '%';
        bars.append(bar);
      }
      ui.trend.append(bars,el('div','split',span('','输入 '+numeric(input)),span('','输出 '+numeric(output))));
    }
    if (!data.items?.length) {
      ui.breakdown.append(blank('chart','暂无用量','所选时段没有可用的模型记录。'));
      return;
    }
    ui.breakdown.append(el('h2','','按 Agent 查看'));
    for (const entry of data.items) {
      const note = (entry.tokens / Math.max(total,1) * 100).toFixed(1).replace(/\.0$/,'')+'%';
      ui.breakdown.append(el('div','item',logo(entry.provider),label(entry.name,note),el('strong','',numeric(entry.tokens))));
    }
  }
  function chooseAgent() {
    let pcKey = target()?.pc.key;
    popup('选择设备与 Agent',query=>{
      const matchesPc = pc => matches(query,pc.name,pc.phone?'本机 手机':'');
      const options = pc => endpoints(pc).filter(a=>matchesPc(pc) || matches(query,a.provider,a.name));
      const pcs = state.devices.filter(pc=>matchesPc(pc)||options(pc).length);
      if (!pcs.length) return [blank('search','没有匹配的 Agent','试试设备名或 Agent 名')];
      const current = pcs.find(pc=>pc.key===pcKey) || pcs[0];
      const column = heading => {
        const node = el('div','scroll');
        node.dataset.heading = heading;
        node.setAttribute('role','group');
        node.setAttribute('aria-label',heading);
        return node;
      };
      const left = column('设备'), right = column('Agent');
      for (const pc of pcs) left.append(item(logo(pc.phone?'phone':'','monitor'),pc.name,pc.offline?'离线':'',()=>{
        if (pc.key === current.key) return;
        const top = left.scrollTop;
        pcKey = pc.key;
        updateSheet();
        ui.options.querySelector('.scroll').scrollTop = top;
        enter(ui.options.querySelector('.groups .scroll:last-child'));
      },pc===current));
      for (const a of options(current)) {
        const btn = item(logo(a.provider),a.name,a.note,()=>{
          const changed = targetKey !== a.key;
          targetKey = a.key;
          if (changed) workspaceKey = '';
          closeSheet();
          renderCompose();
          if (changed) enter(ui.target);
        },a.key===targetKey);
        btn.disabled = !a.available || !current.online;
        right.append(btn);
      }
      if (!right.childElementCount) {
        const note = current.offline ? '设备上线后即可新建会话。' : current.issue ? '暂时读不到 Agent 列表。' :
          state.loading ? '正在读取…' : '这台设备暂无可用的 Agent。';
        right.append(el('p','hint',note));
      }
      if (!current.phone && current.online) right.append(link('bot','查看 Agent',()=>{closeSheet();send('agents',{device:current.key})}));
      return [el('div','groups',left,right)];
    },'搜索设备或 Agent',ui.target);
  }
  function chooseWorkspace() {
    popup('选择工作区',query=>{
      const rows = [{key:'',name:'默认工作区'},...(target()?.workspaces || [])]
        .filter(w=>matches(query,w.name)).map(w=>item(logo('','folder'),w.name,'',()=>{
          const changed = workspaceKey !== w.key;
          workspaceKey = w.key;
          closeSheet();
          renderCompose();
          if (changed) enter(ui.workspaces);
        },w.key===workspaceKey));
      return rows.length ? rows : [blank('search','没有匹配的工作区','换个名称试试')];
    },'搜索工作区');
  }
  function compose() {
    const first = endpoints(selected(device)).find(a=>a.available);
    if (state.signIn) return send('settings');
    if (!ui.draft.value && !creating) {
      targetKey = first?.key || (device ? '' : 'phone');
      ui.receipt.replaceChildren();
      workspaceKey = '';
    }
    pageTo('new');
  }
  function updateSubmit() {
    const a = target();
    const changed = workspaceKey && !a?.workspaces?.some(row=>row.key===workspaceKey);
    const draft = ui.draft.value.trim();
    const phone = a?.pc.phone;
    const tooLong = phone && draft.length > 6000;
    ui.optional.hidden = !phone;
    write(ui.draftMeter,a ? numeric(draft.length) + (phone ? ' / 6,000' : ' / 12,000') : '');
    ui.draftMeter.className = tooLong ? 'problem' : '';
    ui.create.disabled = creating || pending === signature() || !a?.available || !a.pc.online || !!changed || !!tooLong || (!phone && !draft);
    ui.create.setAttribute('aria-busy',String(creating));
    write(ui.createLabel,creating ? '正在新建…' : phone ? '下一步' : '新建并发送');
    ui.createNote.className = tooLong ? 'hint problem' : 'hint';
    write(ui.createNote,!a ? '请选择可用的设备与 Agent。' :
      !a.available || !a.pc.online ? '当前 Agent 暂不可用，请重新选择。' :
      changed ? '原工作区已变更，请重新选择。' :
      tooLong ? '本机首条消息最多 6000 字。草稿已保留，请缩短内容。' :
      phone ? '下一步选择模型，人格可选。首条消息会保留为草稿。' :
      '首条消息会直接发送到所选电脑。');
  }
  function renderCompose() {
    const a = target();
    updateSubmit();
    const next = JSON.stringify([targetKey,workspaceKey,creating,a?.pc.name,a?.name,a?.provider,
      a?.workspaces?.find(w=>w.key===workspaceKey)?.name,!!state.brands?.[a?.provider]]);
    if (composeSignature === next) return;
    composeSignature = next;
    ui.createIcon.replaceChildren(svg(a?.pc.phone ? 'arrow' : 'send'));
    ui.target.replaceChildren(logo(a?.provider),label(a?.name || '选择 Agent',a?.pc.phone ? '' : a?.pc.name),svg('down'));
    ui.target.disabled = creating;
    ui.draft.disabled = creating;
    ui.workspaces.replaceChildren();
    if (a?.pc.phone) ui.workspaces.append(...phoneTools());
    else if (a) {
      const w = a.workspaces?.find(row=>row.key===workspaceKey);
      const picker = link('folder',span('project',w?.name || (workspaceKey ? '重新选择工作区':'默认工作区')),chooseWorkspace);
      picker.append(svg('down'));
      picker.disabled = creating;
      ui.workspaces.append(picker);
    }
  }
  function commit() {
    if (ui.create.disabled) return;
    const prompt = ui.draft.value.trim();
    if (target()?.pc.phone) {
      send('phoneNew',{draft:prompt});
      return;
    }
    creating = true;
    ui.receipt.textContent = '';
    renderCompose();
    send('create',{key:targetKey,workspace:workspaceKey,prompt});
  }
  function render(refresh = false) {
    if (page==='sessions') renderFeed(refresh);
    if (page==='usage') renderUsage();
    if (page==='new') renderCompose();
    updateSheet(true);
  }
  const shared = window.createMobileAgentShares?.({ui,send,el,button,span,svg,label,logo,when,matches,
    render:()=>{if(page==='sessions')renderFeed(true);},
    reset:()=>{device='';filter='all';ui.query.value='';ui.feed.scrollTop=0;}});
  for (const node of document.querySelectorAll('[data-icon]')) node.prepend(svg(node.dataset.icon));
  for (const node of document.querySelectorAll('.back')) node.addEventListener('click',window.agentServicesBack);
  ui.devices.addEventListener('click',()=>chooseDevice());
  ui.stats.addEventListener('click',showUsage);
  ui.compose.addEventListener('click',compose);
  ui.target.addEventListener('click',chooseAgent);
  ui.create.addEventListener('click',commit);
  ui.draft.addEventListener('input',()=>{
    if (!pending) ui.receipt.replaceChildren();
    updateSubmit();
  });
  ui.usageDevice.addEventListener('click',()=>chooseDevice(true));
  ui.refreshUsage.addEventListener('click',getUsage);
  ui.query.addEventListener('input',()=>{ui.feed.scrollTop=0;renderFeed()});
  ui.clear.addEventListener('click',()=>{ui.query.value='';ui.query.dispatchEvent(new Event('input'));ui.query.focus()});
  ui.sheetQuery.addEventListener('input',updateSheet);
  ui.dismiss.addEventListener('click',closeSheet);
  ui.sheet.addEventListener('cancel',event=>{event.preventDefault();closeSheet()});
  ui.sheet.addEventListener('click',event=>{
    if (event.target===ui.sheet && event.clientY < ui.sheet.getBoundingClientRect().top) closeSheet();
  });
  for (const row of ui.states.children) row.addEventListener('click',()=>{
    if (filter === row.value) return;
    filter = row.value;
    ui.feed.scrollTop = 0;
    renderFeed();
    enter(ui.rows);
  });
  for (const row of ui.ranges.children) row.addEventListener('click',()=>{
    if (Number(row.value)===range) return;
    range = Number(row.value);
    getUsage();
    enter(ui.trend);
  });
  window.phoneTaskCreated = () => {
    if (page !== 'new' || !target()?.pc.phone) return;
    ui.draft.value = '';
    ui.receipt.replaceChildren();
    pageTo('sessions');
  };
  window.agentServiceReceipt = (message,done,review) => {
    creating = false;
    pending = review ? signature() : '';
    ui.receipt.replaceChildren(span('',message));
    if (review) {
      const check = link('history','核对会话列表',()=>pageTo('sessions'));
      const reset = link('check','我已核对',()=>popup('已核对原会话？',()=>[
        label('保留草稿','只解除重复新建保护，不会发送消息。'),
        link('check','已核对，保留草稿',()=>{
          closeSheet();
          send('checked');
          pending = '';
          ui.receipt.replaceChildren();
          updateSubmit();
        }),
      ]));
      ui.receipt.append(el('div','tools',check,reset));
    }
    if (done) {
      ui.draft.value = '';
      if (page === 'new') pageTo('sessions');
    }
    renderCompose();
    if (!done && page === 'new') enter(ui.receipt);
  };
  window.renderAgentServices = data => {
    const prior = selected(usageKey)?.online;
    state = data;
    shared?.connect(data.sharedWorkspaces === true);
    if (data.selectDevice) {
      device = data.selectDevice;
      filter = 'all';
      ui.query.value = '';
      ui.feed.scrollTop = 0;
      if (page !== 'sessions') pageTo('sessions');
    }
    const present = new Set();
    for (const pc of state.devices) for (const row of pc.rows) {
      present.add(row.key);
      // Refresh open details even if a state change removes the row from this filter.
      if (row.key === sheetTask && tasks.has(row.key)) Object.assign(tasks.get(row.key),{row,pc});
    }
    for (const key of shared?.keys || []) present.add(key);
    for (const key of tasks.keys()) if (!present.has(key)) tasks.delete(key);
    const root = document.documentElement;
    root.dataset.dark = String(data.dark === true);
    for (const [name,value] of Object.entries(data.palette || {})) root.style.setProperty('--'+name,value);
    if (data.allowSubmitAgain) creating = false;
    if (page==='usage' && (!usageKey || (!prior && selected(usageKey)?.online)) && computers().some(pc=>pc.online)) getUsage();
    render(true);
  };
  render();
})();
