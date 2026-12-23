import { createHash } from 'node:crypto';
import type { SearchLane } from '@rabiroute/host-api/manager/apiOperationContract';
import type { MailAccount, MailHeader, MailResult, SearchPages } from './mailReader.js';
import { validMailTerm } from './mailbox.js';

type Entry = MailHeader & { folder: string; uidValidity: number; body?: string };
type Index = { entries: Map<string, Entry>; hits: Map<string, Set<string>>; updated: number; complete: boolean; pending?: Promise<void> };
type ReadPage = (owner: MailAccount, folder: string, signal: AbortSignal) => Promise<MailResult>;
type SearchFolders = (owner: MailAccount, terms: string[], match: 'all' | 'any', signal: AbortSignal) => Promise<SearchPages>;

export const detailPath = '/api/message/email/item';
const mailKey = (row: Pick<Entry, 'folder' | 'uidValidity' | 'uid'>) => JSON.stringify([row.folder, row.uidValidity, row.uid]);

// A provider can match an address or body not shown in the preview. Keep only a query
// fingerprint and row keys for the last few searches, scoped to this authenticated account.
function searchKey(q: string, match: 'all' | 'any') {
  const terms = [...new Set(q.toLowerCase().split(/[\s,，、]+/).filter(Boolean))].sort();
  return createHash('sha256').update(JSON.stringify([terms.length > 1 ? match : 'any', terms])).digest('hex');
}

// Keep the index in this plugin activation. Never send a general Rabi query to a mail provider.
export function createMailSearch(signal: AbortSignal, readPage: ReadPage, searchFolders: SearchFolders) {
  const indexes = new Map<string, Index>();
  signal.addEventListener('abort', () => indexes.clear(), { once: true });
  const indexFor = (owner: MailAccount): Index => {
    let index = indexes.get(owner.binding);
    if (!index) {
      index = { entries: new Map(), hits: new Map(), updated: 0, complete: false };
      indexes.set(owner.binding, index);
    }
    return index;
  };

  function remember(owner: MailAccount, result: MailResult, fromSearch = false) {
    if (signal.aborted || 'folders' in result) return;
    const index = indexFor(owner);
    const { folder, uidValidity } = result;
    for (const [key, row] of index.entries) {
      if (row.folder === folder && row.uidValidity !== uidValidity) index.entries.delete(key);
    }
    const rows = 'items' in result ? result.items : [result.message];
    for (const row of rows) {
      const key = mailKey({ folder, uidValidity, uid: row.uid });
      const body = 'text' in row && typeof row.text === 'string' ? row.text.slice(0, 4096) : index.entries.get(key)?.body;
      index.entries.delete(key);
      index.entries.set(key, { folder, uidValidity, uid: row.uid, date: row.date, unread: row.unread,
        subject: row.subject.slice(0, 512), from: row.from.slice(0, 512), to: row.to.slice(0, 512), body });
    }
    while (index.entries.size > 2000) index.entries.delete(index.entries.keys().next().value!);
    if (!fromSearch && folder === 'INBOX' && 'items' in result) {
      index.complete = result.total === Array.from(index.entries.values()).filter(item => item.folder === folder).length;
    }
  }

  function lanes(owners: MailAccount[], current: (owner: MailAccount) => boolean, mailOnly: boolean,
    validate: (owner: MailAccount) => Promise<boolean>): SearchLane[] {
    const active = new Set(owners.map(item => item.binding));
    for (const key of indexes.keys()) if (!active.has(key)) indexes.delete(key);
    return owners.map(owner => ({
      key: owner.binding, source: 'email', agent: owner.role || null,
      async read({ query, signal: requestSignal }) {
        const empty = { items: [], version: owner.binding, complete: true };
        if (signal.aborted || query.adapter && query.adapter !== 'email' || query.agent && query.agent !== owner.role
          || query.kinds.length && !query.kinds.includes('email-message') || !current(owner)) return empty;
        const index = indexFor(owner);
        const provider = mailOnly && query.scopes?.length === 1 && query.scopes[0] === 'email' && !!query.q;
        const key = validMailTerm(query.q) ? searchKey(query.q, query.match) : undefined;
        let matches: Entry[] | undefined;
        let complete = false;
        if (provider && key) {
          const terms = [...new Set(query.q.split(/[\s,，、]+/).filter(Boolean))];
          if (terms.length && terms.length <= 12) {
            try {
              const result = await searchFolders(owner, terms, query.match, AbortSignal.any([signal, requestSignal]));
              requestSignal.throwIfAborted();
              if (signal.aborted || !current(owner)) return empty;
              complete = result.complete;
              matches = result.pages.flatMap(page => {
                remember(owner, page, true);
                return page.items.map(row => ({ ...row, folder: page.folder, uidValidity: page.uidValidity }));
              });
              index.hits.delete(key);
              if (complete && matches.length && matches.length <= 2000) {
                index.hits.set(key, new Set(matches.map(mailKey)));
                while (index.hits.size > 8) index.hits.delete(index.hits.keys().next().value!);
              }
            } catch {
              // Report a provider gap. A disconnected browser never falls back to old previews.
            }
          }
        } else if (!provider && !owner.source && !query.cursor && Date.now() - index.updated >= 60000) {
          index.pending ??= readPage(owner, 'INBOX', AbortSignal.any([signal, requestSignal])).then(page => {
            if (signal.aborted || !current(owner)) return;
            remember(owner, page);
            index.updated = Date.now();
          }).catch(() => { index.complete = false; }).finally(() => { index.pending = undefined; });
          await index.pending;
        }
        requestSignal.throwIfAborted();
        if (signal.aborted || !current(owner)) return empty;
        if (owner.source && (!await validate(owner) || !current(owner))) {
          indexes.delete(owner.binding);
          return { ...empty, complete: false, gaps: [{ code: 'MAIL_WEB_OFFLINE', message: '请重新登录 QQ 邮箱。' }] };
        }
        const confirmed = !provider && key ? index.hits.get(key) : undefined;
        const items = Array.from(matches ?? (provider && owner.source ? [] : index.entries.values()), (row: Entry) => {
          const origin = { routeId: owner.routeId, binding: owner.binding, folder: row.folder, uid: row.uid, uidValidity: row.uidValidity };
          const params = new URLSearchParams(Object.entries(origin).map(([k, v]) => [k, String(v)]));
          const detailUrl = detailPath + '?' + params;
          const date = row.date ? new Date(row.date * 1000) : undefined;
          const observedAt = date && Number.isFinite(date.getTime()) ? date.toISOString() : undefined;
          return { source: 'email', kind: 'email-message', agent: owner.role || null,
            label: row.subject || '（无主题）', excerpt: [row.from, row.to].filter(Boolean).join(' → '),
            origin, detailUrl, updatedAt: observedAt, ...(observedAt && { evidence: { observedAt } }),
            handle: { detailUrl, operationId: 'manager.email.item', query: Object.fromEntries(params) },
            ...((matches || confirmed?.has(mailKey(row))) && { searchScore: 1 }),
            searchText: [owner.account, row.folder, row.subject, row.from, row.to, row.body].join(' ') };
        });
        if (!provider) complete = !owner.source && index.complete && owner.readOnly && !query.q;
        return { items, version: owner.binding, complete,
          ...(!complete ? { gaps: [provider
            ? { code: 'MAIL_SEARCH_PARTIAL', message: '部分文件夹或邮件未能查完。可在邮箱内按文件夹继续搜索。' }
            : { code: 'MAIL_INDEX_PARTIAL', message: '当前只查最近和已浏览的邮件。单选「邮件」并输入关键词可向邮箱服务商查询历史邮件。' }] } : {}) };
      }
    }));
  }
  return { remember, lanes };
}
