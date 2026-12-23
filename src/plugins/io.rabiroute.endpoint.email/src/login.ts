import { canAuthorize, mailProfile, passwordSettings, validQqCode, type MailServers, type OAuthProvider } from './providers.js';

export type LoginMethod = 'password' | 'web' | 'code' | 'oauth';
export type Availability = Record<OAuthProvider, boolean>;

export function mailbox(input: string) {
  const value = input.trim();
  return /^\d+$/.test(value) ? value + '@qq.com' : value;
}

export function loginMethods(address: string, available?: Availability): LoginMethod[] {
  const kind = mailProfile(address)?.kind;
  if (!kind) return ['password', 'code', 'oauth'];
  if (kind === 'qq') return ['web', 'code'];
  if (kind === 'microsoft') return ['oauth'];
  if (kind === 'google') return available?.google ? ['oauth', 'code'] : ['code', 'oauth'];
  if (kind === 'password') return ['password', 'code'];
  return ['code'];
}

export function loginSettings(address: string, method: LoginMethod, secret: string, manual?: MailServers) {
  if (method === 'oauth' || method === 'web' || !loginMethods(address).includes(method)) return;
  const kind = mailProfile(address)?.kind;
  const password = method === 'code' && (kind === 'qq' || kind === 'google') ? secret.replace(/ /g, '') : secret;
  if (kind === 'qq' && !validQqCode(password)) return;
  return passwordSettings(address, password, manual);
}

export function availableProviders(address: string, available?: Availability) {
  return (['google', 'microsoft'] as const).filter(provider => available?.[provider] && canAuthorize(provider, address));
}
