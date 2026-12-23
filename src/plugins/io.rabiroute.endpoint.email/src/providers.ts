export type OAuthProvider = 'google' | 'microsoft';
export type MailServers = {
  emailImapHost: string;
  emailImapPort: number;
  emailSmtpHost: string;
  emailSmtpPort: number;
  emailSmtpSecure: boolean;
};
function servers(imap: string, smtp: string, port = 465): MailServers {
  return { emailImapHost: imap, emailImapPort: 993, emailSmtpHost: smtp, emailSmtpPort: port, emailSmtpSecure: port === 465 };
}

export const officialServers = {
  google: servers('imap.gmail.com', 'smtp.gmail.com'),
  microsoft: servers('outlook.office365.com', 'smtp.office365.com', 587)
};
export const outlook = servers('outlook.office365.com', 'smtp-mail.outlook.com', 587);
export const validAddress = (value: string) => /^[^\s@<>\x00-\x1f]+@[^\s@<>]+\.[^\s@<>]+$/.test(value);
export const validQqCode = (value: string) => /^\S{16}$/.test(value);

export const profiles = [
  { domains: ['gmail.com', 'googlemail.com'], settings: officialServers.google, kind: 'google' },
  { domains: ['outlook.com', 'hotmail.com', 'live.com', 'msn.com', 'outlook.cn'], settings: outlook, kind: 'microsoft' },
  { domains: ['qq.com', 'foxmail.com'], settings: servers('imap.qq.com', 'smtp.qq.com'), kind: 'qq' },
  ...['163.com', '126.com', 'yeah.net'].map(domain => ({
    domains: [domain], settings: servers('imap.' + domain, 'smtp.' + domain), kind: 'netease'
  })),
  { domains: ['icloud.com', 'me.com', 'mac.com'], settings: servers('imap.mail.me.com', 'smtp.mail.me.com', 587), kind: 'apple' },
  { domains: ['yahoo.com', 'ymail.com', 'rocketmail.com'], settings: servers('imap.mail.yahoo.com', 'smtp.mail.yahoo.com'), kind: 'app' },
  { domains: ['aol.com'], settings: servers('imap.aol.com', 'smtp.aol.com'), kind: 'app' },
  { domains: ['fastmail.com', 'fastmail.fm'], settings: servers('imap.fastmail.com', 'smtp.fastmail.com'), kind: 'app' },
  { domains: ['zoho.com'], settings: servers('imap.zoho.com', 'smtp.zoho.com'), kind: 'app' },
  { domains: ['sina.com'], settings: servers('imap.sina.com', 'smtp.sina.com'), kind: 'code' },
  { domains: ['sohu.com'], settings: servers('imap.sohu.com', 'smtp.sohu.com'), kind: 'code' },
  { domains: ['139.com'], settings: servers('imap.139.com', 'smtp.139.com'), kind: 'code' },
  { domains: ['189.cn'], settings: servers('imap.189.cn', 'smtp.189.cn'), kind: 'code' },
  { domains: ['gmx.com'], settings: servers('imap.gmx.com', 'mail.gmx.com'), kind: 'password' },
  { domains: ['mail.com'], settings: servers('imap.mail.com', 'smtp.mail.com'), kind: 'password' },
  { domains: ['yandex.com', 'yandex.ru'], settings: servers('imap.yandex.com', 'smtp.yandex.com'), kind: 'app' }
];
export function mailProfile(address: string) {
  const domain = address.trim().toLowerCase().split('@')[1];
  return profiles.find(row => row.domains.includes(domain));
}
export function canAuthorize(provider: OAuthProvider, address: string) {
  if (!address || !validAddress(address)) return false;
  const profile = mailProfile(address);
  return !profile || profile.kind === provider;
}
export function oauthServers(provider: OAuthProvider, address: string) {
  return provider === 'microsoft' && mailProfile(address)?.kind === 'microsoft' ? outlook : officialServers[provider];
}

export function passwordSettings(address: string, password: string, manual?: MailServers) {
  const username = address.trim();
  const profile = mailProfile(username);
  const settings = manual ?? profile?.settings;
  if (!validAddress(username) || !password.trim() || /[\r\n\0]/.test(password) ||
      !settings || (!manual && profile?.kind === 'microsoft')) return;
  if (![settings.emailSmtpPort, settings.emailImapPort].every(port => Number.isInteger(port) && port > 0 && port < 65536) ||
      ![settings.emailSmtpHost, settings.emailImapHost].every(host => /^[a-z0-9][a-z0-9.-]*$/i.test(host))) return;
  return { ...settings, emailUsername: username, emailPassword: !manual && profile?.kind === 'google' ? password.replace(/ /g, '') : password,
    emailOAuthRef: '' };
}
