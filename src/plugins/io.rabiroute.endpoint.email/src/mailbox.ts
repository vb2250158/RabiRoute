import {
  DEFAULT_EMAIL_IMAP_MAILBOX, DEFAULT_EMAIL_TIMEOUT_MS, EmailAuthError, decodeRfc2047,
  normalizeEmailMessage, parseEmailHeaders, parseImapSearchUids, quoteImapString, withImapSession,
  type EmailEndpoint, type ImapCommand, type ImapConnectionOptions
} from './email.js';
import type { MailHeader, MailPage, MailResult, SearchPages } from './mailReader.js';

export type MailQuery = {
  action: 'folders' | 'list' | 'read' | 'search';
  q?: string;
  folder?: string;
  beforeUid?: number;
  limit?: number;
  uid?: number;
  uidValidity?: number;
};

const messageBytes = 512 * 1024;
const headerBytes = 16 * 1024;
const sessionBytes = 4 * 1024 * 1024;
const validFolder = (id: string) => typeof id === 'string' && /^[\x20-\x7e]{1,512}$/.test(id);
const validUid = (id: number | undefined): id is number =>
  typeof id === 'number' && Number.isInteger(id) && id > 0 && id <= 0xffffffff;

export const validMailTerm = (q: unknown): q is string =>
  typeof q === 'string' && q.length <= 256 && !!q.trim() && !/[\x00-\x1f\x7f]/.test(q);

export function validMailQuery(query: MailQuery, shared = false) {
  if (!query || (query.folder !== undefined && !validFolder(query.folder))) return false;
  const { action, uid, uidValidity, limit, beforeUid } = query;
  const validId = shared ? (n: unknown) => Number.isSafeInteger(n) && Number(n) > 0 : validUid;
  if (action === 'search' ? !validMailTerm(query.q) : query.q !== undefined) return false;
  if (uidValidity !== undefined && !validUid(uidValidity)) return false;
  if (action === 'read') return validId(uid) && validUid(uidValidity) && beforeUid === undefined && limit === undefined;
  if (uid !== undefined) return false;
  if (action === 'folders') return beforeUid === undefined && limit === undefined && uidValidity === undefined;
  return (action === 'list' || action === 'search') && (limit === undefined || validUid(limit) && limit <= 50)
    && (beforeUid === undefined || validId(beforeUid) && validUid(uidValidity));
}

// RFC 3501 modified UTF-7 仅用于显示，后续命令使用服务器返回的原始名称。
function displayName(id: string): string {
  return id.replace(/&([A-Za-z0-9+,]*)-/g, (match, encoded: string) => {
    if (!encoded) return '&';
    const bytes = Buffer.from(encoded.replace(/,/g, '/'), 'base64');
    if (!bytes.length || bytes.length % 2) return match;
    return bytes.swap16().toString('utf16le');
  });
}

// IMAP 协议行不能携带 NUL。用它标记字面量在数组中的位置，原文字节不再参与命令解析。
async function response(execute: ImapCommand, command: string) {
  const literals: string[] = [];
  const result = await execute(command, value => '\0' + (literals.push(value) - 1) + '\0');
  const valueOf = (token: string): string => {
    if (token.startsWith('\0')) return literals[Number(token.slice(1, -1))];
    return token.startsWith('"') ? token.slice(1, -1).replace(/\\(["\\])/g, '$1') : token;
  };
  return { lines: result.split('\r\n'), valueOf };
}

async function folders(execute: ImapCommand) {
  const { lines, valueOf } = await response(execute, 'LIST "" "*"');
  const names = new Map<string, string>();
  for (const line of lines) {
    const match = /^\*\s+LIST\s+\(([^)]*)\)\s+(?:NIL|"(?:[^"\\]|\\.)*")\s+("(?:[^"\\]|\\.)*"|\S+)/i.exec(line);
    if (!match || /\\(?:Noselect|NonExistent)\b/i.test(match[1])) continue;
    const id = valueOf(match[2]);
    if (validFolder(id)) names.set(id, displayName(id));
  }
  return { folders: Array.from(names, ([id, name]) => ({ id, name })) };
}

type FetchRecord = { sequence: number; uid: number; unread: boolean; raw?: string; size?: number };

async function fetchRows(execute: ImapCommand, command: string): Promise<FetchRecord[]> {
  const { lines, valueOf } = await response(execute, command);
  const rows: FetchRecord[] = [];
  for (const line of lines) {
    if (/^\* \d+ EXPUNGE\b/i.test(line)) throw new Error('MAILBOX_CHANGED');
    const sequence = Number(/^\*\s+(\d+)\s+FETCH\s+\(/i.exec(line)?.[1]);
    if (!validUid(sequence)) continue;
    const body = /\bBODY\[[^\]]*\](?:<\d+>)?\s+(\0\d+\0|"(?:[^"\\]|\\.)*")/i.exec(line);
    const attrs = body ? line.replace(body[0], '') : line;
    const uid = Number(/\bUID\s+(\d+)\b/i.exec(attrs)?.[1]);
    if (!validUid(uid)) continue;
    const flags = /\bFLAGS\s+\(([^)]*)\)/i.exec(attrs)?.[1];
    const size = /\bRFC822\.SIZE\s+(\d+)/i.exec(attrs)?.[1];
    rows.push({ sequence, uid, unread: !/\\Seen\b/i.test(flags ?? ''),
      raw: body ? valueOf(body[1]) : undefined, size: size ? Number(size) : undefined });
  }
  return rows;
}

// IMAP 序号只在本次 EXAMINE 会话内使用。游标邮件已删除时按 UID 单调性二分找前一封，
// 即使 UID 大量跳号，仍只取本页邮件头，最多另查 32 个 UID。
async function lastSequence(execute: ImapCommand, total: number, beforeUid?: number) {
  if (!beforeUid || !total) return total;
  if (beforeUid === 1) return 0;
  const anchor = await fetchRows(execute, 'UID FETCH ' + beforeUid + ' (UID)');
  const cursor = anchor.find(row => row.uid === beforeUid);
  if (cursor) return cursor.sequence - 1;
  let low = 0, high = total + 1;
  while (low + 1 < high) {
    const mid = Math.floor((low + high) / 2);
    const rows = await fetchRows(execute, 'FETCH ' + mid + ' (UID)');
    const item = rows.find(row => row.sequence === mid);
    if (!item) throw new Error('MAILBOX_CHANGED');
    if (item.uid < beforeUid) low = mid;
    else high = mid;
  }
  return low;
}

function header(row: FetchRecord): MailHeader {
  const fields = parseEmailHeaders(row.raw?.split(/\r?\n\r?\n/, 1)[0] ?? '');
  const date = Date.parse(fields.date);
  return { uid: row.uid, subject: decodeRfc2047(fields.subject), from: decodeRfc2047(fields.from),
    to: decodeRfc2047(fields.to), unread: row.unread, ...(Number.isFinite(date) && { date: Math.floor(date / 1000) }) };
}

const headerFetch = '(UID FLAGS BODY.PEEK[HEADER.FIELDS (SUBJECT FROM TO DATE)]<0.' + headerBytes + '>)';

async function examine(execute: ImapCommand, folder: string) {
  const selected = await execute('EXAMINE ' + quoteImapString(folder));
  const total = Number(/^\*\s+(\d+)\s+EXISTS\b/im.exec(selected)?.[1]);
  const uidValidity = Number(/\[UIDVALIDITY\s+(\d+)\]/i.exec(selected)?.[1]);
  if (!validUid(uidValidity) || (total !== 0 && !validUid(total))) throw new Error('MAIL_INVALID_RESPONSE');
  return { total, uidValidity, folder };
}

async function matchingUids(execute: ImapCommand, terms: string[], match: 'any' | 'all') {
  let found: number[] = [];
  for (const term of terms) {
    const reply = /^[\x20-\x7e]+$/.test(term)
      ? await execute('UID SEARCH TEXT ' + quoteImapString(term))
      : await execute('UID SEARCH CHARSET UTF-8 TEXT', undefined, term);
    const lines = reply.split(/\r?\n/).filter(line => /^\* SEARCH\b/i.test(line));
    if (!lines.length || lines.some(line => !/^\* SEARCH(?: +[1-9][0-9]*)* *$/i.test(line))
      || /^\* \d+ EXPUNGE\b/im.test(reply)) throw new Error('MAIL_INVALID_RESPONSE');
    const ids = new Set(parseImapSearchUids(reply));
    if (Array.from(ids).some(id => !validUid(id))) throw new Error('MAIL_INVALID_RESPONSE');
    if (match === 'any') found = [...new Set([...found, ...ids])];
    else {
      found = found.length ? found.filter(id => ids.has(id)) : Array.from(ids);
      if (!found.length) break;
    }
  }
  return found.sort((a, b) => b - a);
}

async function searchPage(execute: ImapCommand, box: Awaited<ReturnType<typeof examine>>,
  uids: number[], start: number, limit: number): Promise<MailPage> {
  const selected = uids.slice(start, start + limit);
  const items: MailHeader[] = [];
  if (selected.length) {
    const rows = await fetchRows(execute, 'UID FETCH ' + selected.join(',') + ' ' + headerFetch);
    const byUid = new Map(rows.filter(row => row.raw !== undefined).map(row => [row.uid, row]));
    for (const uid of selected) {
      const row = byUid.get(uid);
      if (!row) throw new Error('MAILBOX_CHANGED');
      items.push(header(row));
    }
  }
  return { ...box, total: uids.length, items, ...(start + items.length < uids.length && { nextBeforeUid: items.at(-1)!.uid }) };
}

async function browse(execute: ImapCommand, query: MailQuery): Promise<MailResult> {
  if (query.action === 'folders') return folders(execute);
  const folder = query.folder ?? DEFAULT_EMAIL_IMAP_MAILBOX;
  const box = await examine(execute, folder);
  const { total, uidValidity } = box;
  if (query.uidValidity !== undefined && query.uidValidity !== uidValidity) throw new Error('MAILBOX_CHANGED');
  if (query.action === 'search') {
    const uids = total ? await matchingUids(execute, [query.q!.trim()], 'all') : [];
    const start = query.beforeUid ? uids.findIndex(uid => uid < query.beforeUid!) : 0;
    return searchPage(execute, box, uids, start < 0 ? uids.length : start, query.limit ?? 20);
  }

  if (query.action === 'read') {
    const rows = await fetchRows(execute, `UID FETCH ${query.uid} (UID FLAGS RFC822.SIZE BODY.PEEK[]<0.${messageBytes}>)`);
    const item = rows.find(row => row.uid === query.uid && row.raw !== undefined);
    if (!item || item.raw === undefined) throw new Error('MAIL_NOT_FOUND');
    const received = Buffer.byteLength(item.raw);
    const truncated = received > messageBytes || (item.size === undefined ? received === messageBytes : item.size > received);
    const raw = received > messageBytes ? Buffer.from(item.raw).subarray(0, messageBytes).toString('utf8') : item.raw;
    const { text } = normalizeEmailMessage(raw);
    return { folder, uidValidity, message: { ...header(item), text, ...(truncated && { truncated }) } };
  }

  const end = await lastSequence(execute, total, query.beforeUid);
  const start = Math.max(1, end - (query.limit ?? 20) + 1);
  if (!end) return { folder, uidValidity, total, items: [] };
  const rows = await fetchRows(execute, `FETCH ${start}:${end} ${headerFetch}`);
  const page = rows.filter(row => row.raw !== undefined && row.sequence >= start && row.sequence <= end
    && (!query.beforeUid || row.uid < query.beforeUid)).sort((a, b) => b.uid - a.uid);
  if (page.length !== end - start + 1 || new Set(page.map(row => row.uid)).size !== page.length
    || new Set(page.map(row => row.sequence)).size !== page.length) throw new Error('MAILBOX_CHANGED');
  const items = page.map(header);
  return { folder, uidValidity, total, items, ...(start > 1 && { nextBeforeUid: items.at(-1)!.uid }) };
}

/** 仅打开临时只读会话，不改变轮询游标，不给调用方返回服务器原始错误或邮件内容片段。 */
export async function browseMailbox(endpoint: EmailEndpoint, query: MailQuery,
  options: ImapConnectionOptions = {}): Promise<MailResult> {
  if (!validMailQuery(query)) throw new Error('MAIL_INVALID_QUERY');
  return withReadSession(endpoint, options, execute => browse(execute, query));
}

// The Manager only uses provider search for a deliberate mail-only query. Reuse one TLS login across folders.
export async function searchImapFolders(endpoint: EmailEndpoint, terms: string[], match: 'any' | 'all',
  options: ImapConnectionOptions = {}): Promise<SearchPages> {
  if (!terms.length || terms.length > 12 || !terms.every(validMailTerm)) throw new Error('MAIL_INVALID_QUERY');
  return withReadSession(endpoint, options, async execute => {
    const { folders: names } = await folders(execute);
    const pages: MailPage[] = [];
    let complete = names.some(row => row.id.toUpperCase() === 'INBOX');
    let remaining = 2000;
    for (const { id } of names) {
      try {
        const box = await examine(execute, id);
        if (!box.total) continue;
        const uids = await matchingUids(execute, terms, match);
        for (let start = 0; start < uids.length; start += 50) {
          if (!remaining) return { pages, complete: false };
          const page = await searchPage(execute, box, uids, start, Math.min(remaining, 50));
          pages.push(page);
          remaining -= page.items.length;
        }
      } catch {
        options.signal?.throwIfAborted();
        complete = false;
      }
    }
    return { pages, complete };
  });
}

async function withReadSession<T>(endpoint: EmailEndpoint, options: ImapConnectionOptions,
  run: (execute: ImapCommand) => Promise<T>) {
  const timeoutMs = options.timeoutMs ?? DEFAULT_EMAIL_TIMEOUT_MS;
  const deadline = AbortSignal.timeout(timeoutMs);
  const signal = options.signal ? AbortSignal.any([deadline, options.signal]) : deadline;
  let abort: () => void;
  const aborted = new Promise<never>((_, reject) => {
    abort = () => reject(new Error('MAIL_ABORTED'));
    signal.addEventListener('abort', abort, { once: true });
  });
  try {
    return await Promise.race([aborted, withImapSession(endpoint, { ...options, signal, maxBytes: sessionBytes }, run)]);
  } catch (error) {
    if (signal.aborted) throw new Error(deadline.aborted ? 'MAIL_TIMEOUT' : 'MAIL_ABORTED');
    if (error instanceof EmailAuthError) throw new Error('MAIL_AUTH_FAILED');
    if (error instanceof Error && ['MAILBOX_CHANGED', 'MAIL_NOT_FOUND'].includes(error.message)) throw error;
    throw new Error('MAIL_READ_FAILED');
  } finally {
    signal.removeEventListener('abort', abort!);
  }
}
