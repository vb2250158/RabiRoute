import { createHash, randomBytes } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';

// Runs only on the dedicated QQ Mail page. All interactions are restricted to the navigation,
// search and scrolling controls. A message row is never opened during a read.
function qqPage(expected, { action, name, term, advance, offset }) {
  if (location.origin !== 'https://wx.mail.qq.com' || !location.pathname.startsWith('/home/')) return { state: 'waiting' };
  const visible = el => !!el && el.getBoundingClientRect().width > 0 && el.getBoundingClientRect().height > 0;
  const all = (selector, container = document) => Array.from(container.querySelectorAll(selector)).filter(visible);
  const first = (selector, container) => all(selector, container)[0];
  const label = el => el?.innerText?.trim() || '';
  const address = label(first('.frame-header .profile-user-info')).match(/\b\d+@qq\.com\b/i)?.[0]?.toLowerCase();
  if (address !== expected) return { state: 'wrong-account' };
  const searchPage = first('.search-mail-result-page');
  const current = label(first('.sidebar-menu-active .sidebar-menu-text'));
  const menu = all('.frame-sidebar .sidebar-menu-text');
  const scroll = first('.mail-list-page-items .ui-float-scroll-body');
  const items = all('.mail-list-page-item[data-mailid]');
  const countText = label(first(searchPage ? '.search-total' : '.mail-list-page-toolbar-mail-total')).replace(/,/g,'');
  const total = Number((searchPage ? /^(?:共\s*)?(\d+)(?:\s*封)?$/ : /共\s*(\d+)\s*封/).exec(countText)?.[1] ?? -1);
  const panel = first('.mail-search-advanced-panel');
  const input = panel && first('input.ui-input-element',panel);
  const matches = term && label(first('.search-keyword-wrap')).toLowerCase().includes(term.toLowerCase());
  const active = term ? !!searchPage && !!matches : current === name && !searchPage;
  if (action === 'folders') return { state: 'ready', folders: menu.map(label) };
  if (action === 'folder') {
    const target = menu.find(el => label(el) === name);
    if (!target) return { state: 'unknown' };
    if (!active) target.click();
    return { state: 'ready' };
  }
  if (action === 'focus') {
    if (panel) return {state:'ready'};
    const button = first('.mail-search-input-right:not(.is-placeholder) .advanced-button:not(.ui-btn-disabled)');
    if (!button) {first('.mail-lazy-search-wrap.is-placeholder')?.click();first('input.filter-input')?.focus();return{state:'loading'};}
    if (label(button)!=='高级搜索') return {state:'unknown'};
    button.click();
    return {state:'ready'};
  }
  if (action === 'type') {
    if (!input) return { state: 'loading' };
    if (all('.search-account-input', panel).some(el => el.value) || all('.select-placeholder', panel).filter(el => label(el) === '不限').length < 5) return { state: 'filters-changed' };
    input.focus();
    if (document.activeElement !== input) return { state: 'loading' };
    const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
    if (!set) return {state:'unknown'};
    set.call(input,'');
    input.dispatchEvent(new InputEvent('input',{bubbles:true,composed:true,inputType:'deleteContentBackward'}));
    set.call(input,term);
    input.dispatchEvent(new InputEvent('input', { bubbles: true, composed:true, data:term, inputType:'insertText' }));
    input.dispatchEvent(new Event('change', { bubbles: true }));
    input.blur();
    return { state: 'ready' };
  }
  if (action === 'submit') {
    if (!input || input.value !== term) return { state: 'input-changed' };
    const button = all('.advanced-panel-footer .advanced-btn:not(.ui-btn-disabled)',panel).find(el=>label(el)==='搜索');
    if (!button || label(button)!=='搜索') return {state:'loading'};
    button.click();
    return { state: 'ready' };
  }
  if (!active) return { state: 'loading' };
  if (action === 'scroll') {
    if (!scroll) return { state: 'loading' };
    const old = scroll.scrollTop;
    scroll.scrollTop = advance ? old + Math.max(1, Math.floor(scroll.clientHeight * .68)) : offset;
    if (document.visibilityState === 'hidden') {
      scroll.dispatchEvent(new Event('scroll'));
    }
    return { state: 'ready', moved: old !== scroll.scrollTop, top: scroll.scrollTop };
  }
  if (action !== 'rows') return { state: 'unknown' };
  const rows = [];
  for (const el of items) {
    const field = selector => label(first(selector, el));
    const key = el.getAttribute('data-mailid');
    if (!key || !field('.mail-time') || first('.gg-unread-count,.mail-gg-unread,.mail-gg-read', el)) continue;
    const position = scroll ? Math.max(0, Math.floor(scroll.scrollTop + el.getBoundingClientRect().top - scroll.getBoundingClientRect().top - 60)) : 0;
    rows.push({ key, position, subject: field('.mail-subject'), from: field('.mail-sender'), dateLabel: field('.mail-time'),
      folderName: field('.mail-folder-name') || (searchPage ? '' : current), digest: field('.mail-digest').slice(0, 2048), unread: !!first('.mail-unread', el) });
  }
  return { state: 'ready', rows, total, atEnd: !!scroll && scroll.scrollTop + scroll.clientHeight >= scroll.scrollHeight - 2,
    top: scroll?.scrollTop ?? 0 };
}

const menu = new Map([['收件箱','INBOX'],['已发送','Sent'],['草稿箱','Drafts'],['已删除','Trash'],['垃圾箱','Junk'],
  ['星标邮件','Starred'],['群邮件','Groups'],['订阅邮件','Subscriptions'],['广告邮件','Ads']]);
const fingerprint = value => createHash('sha256').update(value).digest('hex');
const folderKey = name => menu.get(name) ?? 'web-' + fingerprint(name).slice(0,20);

export function webDate(value, now = new Date()) {
  const day = new Date(now);
  day.setHours(0,0,0,0);
  const time = /^(今天|昨天|前天)?\s*(\d{1,2}):(\d{2})$/.exec(value);
  const date = /^(?:(\d{4})[\/.-])?(\d{1,2})[\/.-](\d{1,2})$/.exec(value);
  if (time) {
    day.setDate(day.getDate() - (time[1] === '昨天' ? 1 : time[1] === '前天' ? 2 : 0));
    day.setHours(Number(time[2]), Number(time[3]));
  } else if (date) {
    day.setFullYear(Number(date[1]) || day.getFullYear(), Number(date[2]) - 1, Number(date[3]));
    if (!date[1] && day > now) day.setFullYear(day.getFullYear() - 1);
  } else return undefined;
  return Math.floor(day.getTime()/1000);
}

export function createQqReader(win, account, lifetime) {
  let uidValidity = randomBytes(4).readUInt32BE() || 1;
  const summaries = new Map();
  const anchors = new Map();
  let queue = Promise.resolve();
  function clear() {
    summaries.clear();
    anchors.clear();
    uidValidity = (uidValidity + 1) >>> 0 || 1;
  }
  lifetime.addEventListener('abort', clear, { once: true });

  // The provider exposes one visible list per window. Serialize operations and verify the
  // displayed account before and after every operation, including cached previews.
  function enqueue(signal, fn) {
    const next = queue.then(async () => {
      const combined = AbortSignal.any([lifetime, signal, AbortSignal.timeout(60000)]);
      combined.throwIfAborted();
      const valid = uidValidity;
      async function call(action, args = {}) {
        combined.throwIfAborted();
        const result = await win.run(qqPage, { action, ...args });
        if (result.state === 'wrong-account' || result.state === 'waiting') {
          clear();
          throw Error('MAIL_WEB_ACCOUNT');
        }
        if (valid !== uidValidity) throw Error('MAILBOX_CHANGED');
        return result;
      }
      async function until(check, timeout = 10000) {
        const end = Date.now() + timeout;
        for (;;) {
          const result = await check();
          if (result) return result;
          if (Date.now() >= end) throw Error('MAIL_WEB_LOAD');
          await delay(110, undefined, { signal: combined });
        }
      }
      const result = await fn(call, until);
      combined.throwIfAborted();
      if (valid !== uidValidity || (await win.probe()).state !== 'ready') {
        clear();
        throw Error('MAIL_WEB_ACCOUNT');
      }
      return result;
    });
    queue = next.catch(() => {});
    return next;
  }

  const uidOf = row => parseInt(fingerprint(row.key).slice(0, 13), 16) || 1;
  function header(row, folder) {
    const uid = uidOf(row);
    const data = { uid, subject: row.subject, from: row.from, to: '', unread: row.unread,
      date: webDate(row.dateLabel), dateLabel: row.dateLabel };
    put(summaries, folder + '-' + uid, { ...data, text: row.digest, truncated: true, previewOnly: true }, 2500);
    return data;
  }
  function put(index, key, value, max) {
    index.delete(key);
    index.set(key, value);
    while (index.size > max) index.delete(index.keys().next().value);
  }
  async function directory(call) {
    const result = await call('folders');
    return [...new Set(result.folders)].filter(name => menu.has(name)).map(name => ({ id: menu.get(name), name }));
  }

  async function navigate(call, until, name) {
    if ((await call('folder', { name })).state !== 'ready') throw Error('MAIL_WEB_FOLDER');
    await until(async () => (await call('rows', { name })).state === 'ready');
  }
  async function collect(call, until, { name, term }, limit, anchor) {
    const args = { name, term };
    if (term) {
      // Start with a fresh query so the prior provider filter cannot narrow this one.
      await navigate(call, until, '收件箱');
      await until(async () => (await call('focus')).state === 'ready');
      await until(async () => (await call('type', args)).state === 'ready');
      await until(async () => (await call('submit', args)).state === 'ready', 4000);
    } else await navigate(call, until, name);

    await until(async () => {
      const page = await call('rows', args);
      return page.state === 'ready' && (page.rows.length || page.total === 0);
    });
    const move = await call('scroll', { ...args, offset: anchor?.position ?? 0 });
    if (move.moved) await delay(140);
    const unique = new Map();
    let last = [], total = anchor?.total ?? -1, complete = false;
    for (;;) {
      let previous;
      const page = await until(async () => {
        const p = await call('rows', args);
        if (p.state !== 'ready' || (!p.rows.length && p.total !== 0)) return;
        if (!last.length && anchor && !p.rows.some(row => uidOf(row) === anchor.uid)) return;
        if (!last.length && !anchor && (p.top > 1 || p.total < 0 && !p.atEnd)) return;
        const keys = p.rows.map(row => row.key).join(',');
        if (previous === keys && (p.atEnd || !last.length || p.rows.some(row => !unique.has(row.key)))) return p;
        previous = keys;
      });
      if (page.total >= 0) total = page.total;
      if (last.length && !page.rows.some(row => last.includes(row.key))) throw Error('MAIL_WEB_GAP');
      const start = !last.length && anchor ? page.rows.findIndex(row => uidOf(row) === anchor.uid) + 1 : 0;
      for (const row of page.rows.slice(start)) unique.set(row.key, row);
      last = page.rows.map(row => row.key);
      if ((term && total >= 0 && unique.size === total) || page.atEnd) {
        complete = total >= 0 && unique.size === total;
        break;
      }
      if (unique.size >= limit) break;
      const next = await call('scroll', { ...args, advance: true });
      if (!next.moved) throw Error('MAIL_WEB_GAP');
    }
    const rows = Array.from(unique.values()).slice(0, limit);
    return { rows, total: Math.max(rows.length, total), complete: complete && rows.length === total };
  }

  function read(query, signal) {
    return enqueue(signal, async (call, until) => {
      if (query.uidValidity && query.uidValidity !== uidValidity) throw Error('MAILBOX_CHANGED');
      const folder = query.folder ?? 'INBOX';
      if (query.action === 'folders') return { folders: await directory(call) };
      if (query.action === 'read') {
        const message = summaries.get(folder + '-' + query.uid);
        if (!message) throw Error('MAIL_NOT_FOUND');
        return { folder, uidValidity, message };
      }
      const name = (await directory(call)).find(row => row.id === folder)?.name;
      if (!name) throw Error('MAIL_WEB_FOLDER');
      const term = query.action === 'search' ? query.q.trim() : undefined;
      const key = uid => JSON.stringify([folder, term, uid]);
      const limit = query.limit ?? 20;
      const anchor = query.beforeUid ? anchors.get(key(query.beforeUid)) : undefined;
      if (query.beforeUid && !anchor) throw Error('MAILBOX_CHANGED');
      const found = await collect(call, until, { name, term }, term ? 2000 : limit + 1, term ? undefined : anchor);
      const filtered = term ? found.rows.filter(row => folderKey(row.folderName) === folder) : found.rows;
      const start = term && anchor ? filtered.findIndex(row => uidOf(row) === anchor.uid) + 1 : 0;
      if (term && anchor && !start) throw Error('MAILBOX_CHANGED');
      const selected = filtered.slice(start, start + limit);
      const items = selected.map(row => header(row, folder));
      const total = term ? filtered.length : found.total;
      const more = filtered.length > start + items.length;
      if (more) {
        const uid = items.at(-1).uid;
        put(anchors, key(uid), { uid, total, position: selected.at(-1).position }, 2000);
      }
      return { folder, uidValidity, total, items, ...(term && !found.complete && { partial: true }),
        ...(more && { nextBeforeUid: items.at(-1).uid }) };
    });
  }
  function search(terms, match, signal) {
    return enqueue(signal, async (call, until) => {
      const grouped = new Map();
      let ids, complete = true;
      for (const term of terms) {
        const result = await collect(call, until, { term }, 2000);
        complete &&= result.complete;
        const found = new Map(result.rows.map(row => [row.key, row]));
        if (!ids) ids = found;
        else if (match === 'all') {
          for (const id of ids.keys()) if (!found.has(id)) ids.delete(id);
        } else {
          for (const [id, row] of found) ids.set(id, row);
        }
      }
      for (const row of ids.values()) {
        if (!row.folderName) { complete = false; continue; }
        const folder = folderKey(row.folderName);
        if (!grouped.has(folder)) grouped.set(folder, []);
        grouped.get(folder).push(header(row, folder));
      }
      return { pages: [...grouped].map(([folder, items]) => ({ folder, uidValidity, total: items.length, items })), complete };
    });
  }
  return { clear, read, search };
}
