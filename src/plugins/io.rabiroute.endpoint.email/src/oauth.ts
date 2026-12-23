import { request } from 'node:https';
import { connect } from 'node:tls';
import { gmailProxy, openTunnel } from './mailProxy.js';
import { randomBytes } from 'node:crypto';
import { createAsyncLocalSecretProtector } from '@rabiroute/host-api/shared/localSecretProtection';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { oauthServers, type OAuthProvider } from './providers.js';
import type { EmailEndpoint } from './email.js';

export const oauthHosts = {
  google: { authorize: 'https://accounts.google.com/o/oauth2/v2/auth', token: 'https://oauth2.googleapis.com/token',
    scope: 'https://mail.google.com/' },
  microsoft: { authorize: 'https://login.microsoftonline.com/common/oauth2/v2.0/authorize',
    token: 'https://login.microsoftonline.com/common/oauth2/v2.0/token',
    scope: 'offline_access https://outlook.office.com/IMAP.AccessAsUser.All https://outlook.office.com/SMTP.Send' }
};
export const mailDir = join(homedir(), '.rabiroute', 'mail');
export const nonce = () => randomBytes(32).toString('base64url');
type Client = { clientId: string; clientSecret?: string };
function mailClient(provider: OAuthProvider, client?: Client): Client | undefined {
  if (typeof client?.clientId !== 'string' || !client.clientId.trim()) return;
  if (provider === 'google' && (typeof client.clientSecret !== 'string' || !client.clientSecret.trim())) return;
  return client;
}

export async function mailClients(): Promise<Partial<Record<OAuthProvider, Client>>> {
  try {
    const config = JSON.parse(await readFile(join(mailDir, 'clients.json'), 'utf8'));
    return { google: mailClient('google', config.google), microsoft: mailClient('microsoft', config.microsoft) };
  } catch { return {}; }
}

export type Grant = { provider: OAuthProvider; username: string; refresh: string; token: string; expires: number };
async function tokenRequest(url: URL, body: URLSearchParams) {
  const signal = AbortSignal.timeout(15000);
  const proxy = await gmailProxy(url.hostname);
  if (!proxy) return fetch(url, { method: 'POST', redirect: 'error', signal, body });
  const socket = await openTunnel(proxy, url.hostname, 443, signal);
  return new Promise<Response>((resolve, reject) => {
    const req = request(url, { method: 'POST', signal, headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      createConnection: () => connect({ socket, servername: url.hostname }) }, res => {
      const chunks: Buffer[] = [];
      res.on('data', chunk => chunks.push(chunk));
      res.on('error', reject);
      res.on('end', () => resolve(new Response(Buffer.concat(chunks), { status: res.statusCode })));
    });
    req.on('error', reject);
    req.end(body.toString());
  });
}

export async function exchange(provider: OAuthProvider, username: string, params: Record<string, string>): Promise<Grant> {
  const client = (await mailClients())[provider];
  if (!client) throw new Error('缺少邮箱 OAuth 应用配置。');
  const response = await tokenRequest(new URL(oauthHosts[provider].token), new URLSearchParams({
    client_id: client.clientId, ...(client.clientSecret ? { client_secret: client.clientSecret } : {}), ...params
  }));
  if (!response.ok) throw new Error('邮箱授权已失效，请重新授权。');
  const data = await response.json() as { access_token?: string; expires_in?: number; refresh_token?: string };
  const refresh = data.refresh_token || params.refresh_token;
  if (!refresh || !data.access_token) throw new Error('未获得持续访问权限，请重新授权。');
  return { provider, username, refresh, token: data.access_token, expires: Date.now() + Number(data.expires_in || 3600) * 1000 };
}

function grantPath(ref: string) {
  if (!/^[\w-]{43}$/.test(ref)) throw new Error('无效的邮箱授权。');
  return join(mailDir, ref + '.json');
}
export async function persistGrant(ref: string, grant: Grant) {
  await mkdir(mailDir, { recursive: true, mode: 0o700 });
  const target = grantPath(ref);
  const temp = target + '.' + nonce();
  await writeFile(temp, await createAsyncLocalSecretProtector(mailDir).protect(JSON.stringify(grant)), { flag: 'wx', mode: 0o600 });
  await rename(temp, target);
}

export function validateGrant(endpoint: EmailEndpoint, grant: Grant) {
  if (grant.provider !== 'google' && grant.provider !== 'microsoft') throw new Error('无效的邮箱授权。');
  const target = oauthServers(grant.provider, grant.username);
  if (grant.username !== endpoint.username || endpoint.imapHost !== target.emailImapHost ||
      endpoint.smtpHost !== target.emailSmtpHost || endpoint.imapPort !== target.emailImapPort ||
      endpoint.smtpPort !== target.emailSmtpPort || endpoint.smtpSecure !== target.emailSmtpSecure)
    throw new Error('账号或服务器与授权不匹配，请重新授权。');
}

export async function xoauth(endpoint: EmailEndpoint) {
  const ref = endpoint.oauthRef;
  if (!ref) return;
  let grant: Grant = JSON.parse(await createAsyncLocalSecretProtector(mailDir).unprotect(await readFile(grantPath(ref), 'utf8')));
  validateGrant(endpoint, grant);
  if (grant.expires < Date.now() + 90000) {
    grant = await exchange(grant.provider, grant.username, { grant_type: 'refresh_token', refresh_token: grant.refresh });
    await persistGrant(ref, grant);
  }
  return Buffer.from('user=' + grant.username + '\x01auth=Bearer ' + grant.token + '\x01\x01').toString('base64');
}
