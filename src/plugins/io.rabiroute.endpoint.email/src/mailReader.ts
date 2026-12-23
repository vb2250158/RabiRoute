import { createHash } from 'node:crypto';
import type { GatewayDefinition } from '@rabiroute/host-api/shared/gatewayConfigModel';
import { emailEndpointFromSettings } from './emailEndpoint.js';
import { browseMailbox, searchImapFolders, type MailQuery } from './mailbox.js';
import { openMailbox, mailboxGeneration } from './sharedAccess.js';
import { readSharedInbox, type SharedInboxEmail } from './sharedInbox.js';

export type MailRoute = GatewayDefinition & {
  emailUsername?: string; emailLinkRef?: string; emailImapHost?: string; emailImapPort?: number;
  emailOAuthRef?: string; emailPassword?: string;
};
export type MailAccount = { routeId: string; account: string; binding: string; readOnly: boolean; role: string; source?: 'qq-web' };
export type MailHeader = { uid: number; from: string; to: string; subject: string; date?: number; unread: boolean };
export type MailPage = { folder: string; uidValidity: number; total: number; items: MailHeader[]; nextBeforeUid?: number; partial?: boolean };
export type SearchPages = { pages: MailPage[]; complete: boolean };
export type WebMailbox = { owner: MailAccount; validate?: () => Promise<boolean>; reader: {
  read(query: MailQuery, signal: AbortSignal): Promise<MailResult>;
  search(terms: string[], match: 'any' | 'all', signal: AbortSignal): Promise<SearchPages>;
} };
export type MailResult =
  | { folders: { id: string; name: string }[] }
  | MailPage
  | { folder: string; uidValidity: number; message: MailHeader & { text: string; truncated?: boolean } };

export function connectedAccount(route: MailRoute, status?: Record<string, unknown>): MailAccount | undefined {
  const account = route.emailUsername?.trim();
  if (!account || !route.id || route.enabled === false || !route.messageAdapters?.includes('email')
    || route.messageAdaptersDisabled?.includes('email') || route.messageAdapterPolicies?.email?.inputEnabled === false
    || status?.authenticated !== true || status?.account !== account || status.readOnly !== !!route.emailLinkRef) return;
  const binding = createHash('sha256').update(JSON.stringify([route.id, account, route.emailImapHost,
    route.emailImapPort, route.emailLinkRef, route.emailOAuthRef, route.agentRoleId])).digest('base64url');
  return { routeId: route.id, account, binding, readOnly: !!route.emailLinkRef, role: route.agentRoleId || '' };
}

function sharedHeader({ uid, from, to, subject, date }: SharedInboxEmail): MailHeader {
  return { uid, from, to, subject, date, unread: false };
}

function filterShared(emails: SharedInboxEmail[], terms: string[], match: 'any' | 'all') {
  const keys = terms.map(term => term.trim().toLowerCase());
  return emails.filter(row => {
    const text = [row.subject, row.from, row.to, row.text].join(' ').toLowerCase();
    return match === 'any' ? keys.some(key => text.includes(key)) : keys.every(key => text.includes(key));
  });
}

export async function searchMailbox(route: MailRoute, terms: string[], match: 'any' | 'all', signal: AbortSignal): Promise<SearchPages> {
  signal.throwIfAborted();
  if (!route.emailLinkRef) return searchImapFolders(emailEndpointFromSettings(route), terms, match, { signal });
  const access = await openMailbox(route.emailLinkRef, route.emailUsername!, signal);
  const { emails } = await readSharedInbox(access, { signal });
  const hits = filterShared(emails, terms, match);
  const items = hits.slice(0, 2000).map(sharedHeader);
  return { pages: [{ folder: 'INBOX', uidValidity: mailboxGeneration(route.emailLinkRef), total: hits.length, items }],
    complete: hits.length === items.length && !emails.some(row => row.truncated) };
}

export async function readMailbox(route: MailRoute, query: MailQuery, signal: AbortSignal): Promise<MailResult> {
  signal.throwIfAborted();
  if (!route.emailLinkRef) return browseMailbox(emailEndpointFromSettings(route), query, { signal });
  const folder = 'INBOX';
  if (query.action === 'folders') return { folders: [{ id: folder, name: folder }] };
  const uidValidity = mailboxGeneration(route.emailLinkRef);
  if (query.folder && query.folder !== folder || query.uidValidity != null && query.uidValidity !== uidValidity)
    throw new Error('MAILBOX_CHANGED');
  const access = await openMailbox(route.emailLinkRef, route.emailUsername!, signal);
  const { emails } = await readSharedInbox(access, { signal });
  if (query.action === 'read') {
    const item = emails.find(row => row.uid === query.uid);
    if (!item) throw new Error('MAIL_NOT_FOUND');
    return { folder, uidValidity, message: { ...item, unread: false } };
  }
  const hits = query.action === 'search' ? filterShared(emails, [query.q!], 'all') : emails;
  const start = query.beforeUid ? hits.findIndex(item => item.uid < query.beforeUid!) : 0;
  const list = start < 0 ? [] : hits.slice(start, start + (query.limit ?? 20));
  const items = list.map(sharedHeader);
  return { folder, uidValidity, total: hits.length, items,
    ...(query.action === 'search' && emails.some(row => row.truncated) && { partial: true }),
    ...(start >= 0 && start + items.length < hits.length ? { nextBeforeUid: items.at(-1)?.uid } : {}) };
}
