export const sharedInboxOrigin = 'https://icloud.mida.vip';
const linkPrefix = sharedInboxOrigin + '/messages/';

export type SharedInboxAccess = { account: string; token: string };

// Both a pasted link and a saved account must identify one mailbox and one token.
export function validSharedInboxAccess({ account, token }: SharedInboxAccess): boolean {
  if (typeof account !== 'string' || account.length > 254 || typeof token !== 'string' || !/^[a-f0-9]{64}$/i.test(token)) return false;
  const [local, domain, extra] = account.split('@');
  if (!local || !domain || extra !== undefined || local.length > 64 || !/^[a-z0-9_+-]+(?:\.[a-z0-9_+-]+)*$/i.test(local)) return false;
  const labels = domain.split('.');
  return labels.length >= 2 && labels.every(label => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(label));
}

/** Parse the service's public link without URL normalization of credentials, slashes or dot segments. */
export function parseSharedInbox(value: string): SharedInboxAccess | undefined {
  const link = value.trim();
  if (!link.startsWith(linkPrefix)) return;
  const match = /^([^/?#\\]+)\?token=([^&?#]+)$/.exec(link.slice(linkPrefix.length));
  if (!match) return;
  try {
    const access = { account: decodeURIComponent(match[1]), token: match[2] };
    if (validSharedInboxAccess(access)) return access;
  } catch {
    // A partially pasted percent escape is not a usable link.
    return;
  }
}
