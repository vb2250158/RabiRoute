import { createHash } from 'node:crypto';
import { createAsyncLocalSecretProtector } from '@rabiroute/host-api/shared/localSecretProtection';
import { mailDir } from './oauth.js';
import { EmailAuthError, parseEmailAddress, type NormalizedEmail } from './email.js';
import { validSharedInboxAccess, type SharedInboxAccess } from './sharedInboxLink.js';
import { readSharedInbox } from './sharedInbox.js';

const kind = 'mail.shared.v1';
export async function sealMailbox(access: SharedInboxAccess, signal?: AbortSignal) {
  if (!validSharedInboxAccess(access)) throw new EmailAuthError('分享链接无效。');
  return createAsyncLocalSecretProtector(mailDir).protect(JSON.stringify({ ...access, kind }), signal);
}

export async function openMailbox(ref: string, account: string, signal?: AbortSignal): Promise<SharedInboxAccess> {
  try {
    const value = JSON.parse(await createAsyncLocalSecretProtector(mailDir).unprotect(ref, signal));
    if (value.kind === kind && value.account === account && validSharedInboxAccess(value)) {
      return { account, token: value.token };
    }
  } catch { signal?.throwIfAborted(); }
  throw new EmailAuthError('请重新粘贴该账号的分享链接。');
}

// A replacement link must invalidate any page or message handle from the old grant.
export function mailboxGeneration(ref: string) {
  return createHash('sha256').update(ref).digest().readUInt32BE() || 1;
}

export function createSharedPoll(account: string, ref: string, signal: AbortSignal, read = readSharedInbox) {
  let access: SharedInboxAccess | undefined;
  let startTime: string | undefined;
  let cursor: number | undefined;
  return async () => {
    access ??= await openMailbox(ref, account, signal);
    const result = await read(access, { signal, range: cursor === undefined ? 'latest' : 'all', startTime });
    const messages: NormalizedEmail[] = [];
    // The initial poll sets a high-water mark. Reading the archive never sends any events.
    const previous = cursor;
    cursor ??= 0;
    for (const item of result.emails.slice().reverse()) {
      if (item.uid <= cursor) continue;
      cursor = item.uid;
      // Include ties in the next request. IDs above the cursor distinguish new arrivals.
      const created = Date.parse(item.createdAt);
      if (Number.isFinite(created) && created > 1000) startTime = new Date(created - 1000).toISOString();
      if (previous !== undefined) {
        messages.push({ from: parseEmailAddress(item.from), subject: item.subject, text: item.text,
          date: item.date, attachments: [], messageId: 'shared-' + mailboxGeneration(ref) + '-' + item.uid });
      }
    }
    return { messages, expired: result.expired };
  };
}
