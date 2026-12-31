import { subscriptionClaims } from './subscription-oauth.mjs';

// This address is a local check, never an instruction for the identity provider.
// Accept one plain address. In particular, do not parse a line of credentials.
export function plainMailbox(value) {
  if (typeof value !== 'string' || value.length > 254 || value.includes('----') ||
      value.includes('..') || /\s/.test(value)) return;
  const [local, domain, ...extra] = value.split('@');
  if (!domain || extra.length || !/^[A-Za-z0-9_+%-][A-Za-z0-9._+%-]{0,63}$/.test(local) ||
      local.endsWith('.') || !domain.includes('.') || !domain.split('.').every(label =>
        /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(label))) return;
  return value.toLowerCase();
}

// The existing Codex CLI owns verification. Don't substitute a display name
// for a provider email or silently accept contradictory claims.
export function appleMailbox(grant) {
  const addresses = new Set();
  for (const token of [grant.idToken, grant.accessToken]) {
    const claims = subscriptionClaims(token);
    for (const profile of [claims, claims?.['https://api.openai.com/profile']]) {
      if (profile?.email_verified === false || profile?.email_verified === 'false') return;
      if (profile?.email === undefined) continue;
      const address = plainMailbox(profile.email);
      if (!address) return;
      addresses.add(address);
    }
  }
  if (addresses.size === 1) return addresses.values().next().value;
}

export function checkAppleRequest(body) {
  if (body.reopenConfirmation !== undefined &&
      (body.reopenConfirmation !== true || body.provider !== 'codex' || body.action !== 'poll')) {
    throw Error('MODEL_SERVICE_LOGIN_INVALID');
  }
  const apple = body.mode === 'apple';
  if (apple ? body.provider !== 'codex' || body.action !== 'start' ||
      body.accountId !== undefined || !plainMailbox(body.email) : body.email !== undefined) {
    throw Error('MODEL_SERVICE_LOGIN_INVALID');
  }
}
