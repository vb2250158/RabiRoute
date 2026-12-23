import { createHash } from 'node:crypto';
import type { GatewayDefinition } from '@rabiroute/host-api/shared/gatewayConfigModel';
import { emailEndpointFromSettings } from './emailEndpoint.js';
import { browseMailbox, type MailQuery } from './mailbox.js';
import { openMailbox, mailboxGeneration } from './sharedAccess.js';
import { readSharedInbox } from './sharedInbox.js';

export type MailRoute = GatewayDefinition & {
  emailUsername?: string; emailLinkRef?: string; emailImapHost?: string; emailImapPort?: number;
  emailOAuthRef?: string; emailPassword?: string;
};
export type MailAccount = { routeId: string; account: string; binding: string; readOnly: boolean; role: string };
export type MailHeader = { uid: number; from: string; to: string; subject: string; date?: number; unread: boolean };
export type MailResult =
  | { folders: { id: string; name: string }[] }
  | { folder: string; uidValidity: number; total: number; items: MailHeader[]; nextBeforeUid?: number }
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
  const start = query.beforeUid ? emails.findIndex(item => item.uid < query.beforeUid!) : 0;
  const list = start < 0 ? [] : emails.slice(start, start + (query.limit ?? 20));
  const items = list.map(({ uid, from, to, subject, date }) => ({ uid, from, to, subject, date, unread: false }));
  return { folder, uidValidity, total: emails.length, items,
    ...(start >= 0 && start + items.length < emails.length ? { nextBeforeUid: items.at(-1)?.uid } : {}) };
}
