import type { SearchLane } from '@rabiroute/host-api/manager/apiOperationContract';
import type { MailAccount, MailHeader, MailResult } from './mailReader.js';

type Entry = MailHeader & { folder: string; uidValidity: number; body?: string };
type Index = { entries: Map<string, Entry>; updated: number; complete: boolean; pending?: Promise<void> };
type ReadPage = (owner: MailAccount, folder: string, signal: AbortSignal) => Promise<MailResult>;

export const detailPath = '/api/message/email/item';

// Keep the index in this plugin activation. Never send a general Rabi query to a mail provider.
export function createMailSearch(signal: AbortSignal, readPage: ReadPage) {
  const indexes = new Map<string, Index>();
  signal.addEventListener('abort', () => indexes.clear(), { once: true });
  const indexFor = (owner: MailAccount): Index => {
    let index = indexes.get(owner.binding);
    if (!index) {
      index = { entries: new Map(), updated: 0, complete: false };
      indexes.set(owner.binding, index);
    }
    return index;
  };

  function remember(owner: MailAccount, result: MailResult) {
    if (signal.aborted || 'folders' in result) return;
    const index = indexFor(owner);
    const { folder, uidValidity } = result;
    for (const [key, row] of index.entries) {
      if (row.folder === folder && row.uidValidity !== uidValidity) index.entries.delete(key);
    }
    const rows = 'items' in result ? result.items : [result.message];
    for (const row of rows) {
      const key = JSON.stringify([folder, uidValidity, row.uid]);
      const body = 'text' in row && typeof row.text === 'string' ? row.text.slice(0, 4096) : index.entries.get(key)?.body;
      index.entries.delete(key);
      index.entries.set(key, { folder, uidValidity, uid: row.uid, date: row.date, unread: row.unread,
        subject: row.subject.slice(0, 512), from: row.from.slice(0, 512), to: row.to.slice(0, 512), body });
    }
    while (index.entries.size > 2000) index.entries.delete(index.entries.keys().next().value!);
    if (folder === 'INBOX' && 'items' in result) {
      index.complete = result.total === Array.from(index.entries.values()).filter(item => item.folder === folder).length;
    }
  }

  function lanes(owners: MailAccount[], current: (owner: MailAccount) => boolean): SearchLane[] {
    const active = new Set(owners.map(item => item.binding));
    for (const key of indexes.keys()) if (!active.has(key)) indexes.delete(key);
    return owners.map(owner => ({
      key: owner.binding, source: 'email', agent: owner.role || null,
      async read({ query, signal: requestSignal }) {
        const empty = { items: [], version: owner.binding, complete: true };
        if (signal.aborted || query.adapter && query.adapter !== 'email' || query.agent && query.agent !== owner.role
          || query.kinds.length && !query.kinds.includes('email-message') || !current(owner)) return empty;
        const index = indexFor(owner);
        if (!query.cursor && Date.now() - index.updated >= 60000) {
          index.pending ??= readPage(owner, 'INBOX', AbortSignal.any([signal, requestSignal])).then(page => {
            if (signal.aborted || !current(owner)) return;
            remember(owner, page);
            index.updated = Date.now();
          }).catch(() => { index.complete = false; }).finally(() => { index.pending = undefined; });
          await index.pending;
        }
        requestSignal.throwIfAborted();
        if (signal.aborted || !current(owner)) return empty;
        const items = Array.from(index.entries.values(), row => {
          const origin = { routeId: owner.routeId, binding: owner.binding, folder: row.folder, uid: row.uid, uidValidity: row.uidValidity };
          const params = new URLSearchParams(Object.entries(origin).map(([k, v]) => [k, String(v)]));
          const detailUrl = detailPath + '?' + params;
          const date = row.date ? new Date(row.date * 1000) : undefined;
          const observedAt = date && Number.isFinite(date.getTime()) ? date.toISOString() : undefined;
          return { source: 'email', kind: 'email-message', agent: owner.role || null,
            label: row.subject || '（无主题）', excerpt: [row.from, row.to].filter(Boolean).join(' → '),
            origin, detailUrl, updatedAt: observedAt, ...(observedAt && { evidence: { observedAt } }),
            handle: { detailUrl, operationId: 'manager.email.item', query: Object.fromEntries(params) },
            searchText: [owner.account, row.folder, row.subject, row.from, row.to, row.body].join(' ') };
        });
        return { items, version: owner.binding, complete: index.complete && owner.readOnly,
          ...(!index.complete || !owner.readOnly ? { gaps: [{ code: 'MAIL_INDEX_PARTIAL',
            message: '包含最近的收件箱、已浏览的邮件列表和已打开的正文片段。请在邮箱中翻阅其余邮件。' }] } : {}) };
      }
    }));
  }
  return { remember, lanes };
}
