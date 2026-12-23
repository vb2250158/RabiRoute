import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import type { ApiOperationDefinition } from '@rabiroute/host-api/manager/apiOperationContract';
import { exchange, mailClients, nonce, oauthHosts, persistGrant, type Grant } from './oauth.js';
import { canAuthorize, type OAuthProvider } from './providers.js';

type Manager = { access(request: unknown, url: unknown): boolean; readOnly: boolean };
type Attempt = { grant?: Grant; failed?: boolean; ref?: string; close(): void };
const empty = { type: 'object', additionalProperties: false } as const;
const response = { mediaType: 'application/json', schema: { type: 'object', additionalProperties: true } } as const;

export function createMailAuthorization(manager: Manager, lifetime: AbortSignal): ApiOperationDefinition[] {
  const pending = new Map<string, Attempt>();
  lifetime.addEventListener('abort', () => { for (const attempt of pending.values()) attempt.close(); }, { once: true });

  async function begin(provider: OAuthProvider, username: string) {
    const client = (await mailClients())[provider];
    if (!client) return { state: 'unconfigured' };
    if (pending.size >= 12 || lifetime.aborted) throw new Error();
    // The browser holds the poll key. Only the state nonce goes to the provider.
    const key = nonce(), state = nonce(), verifier = nonce();
    let redirect = '';
    let used = false;
    const server = createServer(async (req, res) => {
      const url = new URL(req.url || '/', 'http://127.0.0.1');
      res.setHeader('Content-Type', 'text/plain; charset=utf-8');
      res.setHeader('Cache-Control', 'no-store');
      if (used || req.method !== 'GET' || url.pathname !== '/' || url.searchParams.get('state') !== state) {
        res.writeHead(400).end('Invalid authorization response');
        return;
      }
      used = true;
      server.close();
      try {
        const code = url.searchParams.get('code');
        if (!code) throw new Error();
        attempt.grant = await exchange(provider, username, {
          grant_type: 'authorization_code', code, code_verifier: verifier, redirect_uri: redirect
        });
        res.end('授权完成，请返回 RabiRoute。');
      } catch {
        attempt.failed = true;
        res.end('授权未完成，请返回 RabiRoute 重试。');
      }
    });
    const attempt: Attempt = { close() {
      clearTimeout(timer);
      if (server.listening) server.close();
      pending.delete(key);
    } };
    const timer = setTimeout(attempt.close, 300000);
    timer.unref();
    pending.set(key, attempt);
    try {
      await new Promise<void>((resolve, reject) => {
        server.once('error', reject);
        server.listen(0, '127.0.0.1', resolve);
      });
      const address = server.address();
      if (!address || typeof address === 'string' || lifetime.aborted) throw new Error();
      redirect = 'http://127.0.0.1:' + address.port + '/';
      const target = oauthHosts[provider];
      const query = new URLSearchParams({
        client_id: client.clientId, response_type: 'code', redirect_uri: redirect, state,
        code_challenge: createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256',
        scope: target.scope, login_hint: username,
        ...(provider === 'google' ? { access_type: 'offline', prompt: 'consent' } : { prompt: 'select_account' })
      });
      return { state: 'waiting', key, url: target.authorize + '?' + query };
    } catch { attempt.close(); throw new Error(); }
  }

  const title = '管理邮件官方授权';
  const field = { type: 'string', maxLength: 320 };
  return [{
    contract: {
      operationId: 'manager.email.authorization', contractVersion: '1.1.0', method: 'POST',
      pathTemplate: '/api/message/email/authorization', exposure: 'public', transport: 'http', description: title,
      request: { path: empty, query: empty, headers: { type: 'object', additionalProperties: true },
        body: { kind: 'json', maxBytes: 2048, schema: { ...empty, properties: {
          provider: field, username: field, key: field, action: { enum: ['availability', 'start', 'poll', 'cancel'] }
        }, required: ['action'] } } },
      responses: { '200': response, default: response },
      effects: { mode: 'credential-management', description: title,
        request: { bodyPath: ['action'], modes: { availability: 'read' } } },
      recovery: { strategy: 'read-current-state', description: '用原请求的 key 查询授权状态。' },
      validators: [{ id: 'email-authorization', description: '核对访问权限、服务商与本次浏览器授权。' }]
    },
    discovery: { title, summary: '用 availability 查询本机已配置的登录方式，用 start 发起邮箱授权。', tags: ['邮件', 'OAuth'], provider: 'email' },
    async handler(input) {
      const fail = (status: number) => ({ status, body: { code: -1, message: '邮箱授权未完成。' } });
      const ok = (data: object) => ({ status: 200, body: { code: 0, data } });
      if (!manager.access(input.request, input.url) || manager.readOnly || lifetime.aborted) return fail(403);
      const { provider, username, action, key } = input.body as Record<string, string>;
      try {
        if (action === 'availability') {
          const clients = await mailClients();
          return ok({ google: Boolean(clients.google), microsoft: Boolean(clients.microsoft) });
        }
        if (action === 'start') {
          if ((provider !== 'google' && provider !== 'microsoft') || !username || !canAuthorize(provider, username)) return fail(400);
          return ok(await begin(provider, username));
        }
        const attempt = pending.get(key);
        if (!attempt || attempt.failed) { attempt?.close(); return ok({ state: 'failed' }); }
        if (action === 'cancel') { attempt.close(); return ok({ state: 'cancelled' }); }
        if (action !== 'poll') return fail(400);
        if (!attempt.grant) return ok({ state: 'waiting' });
        if (!attempt.ref) {
          const ref = nonce();
          await persistGrant(ref, attempt.grant);
          attempt.ref = ref;
        }
        return ok({ state: 'authorized', ref: attempt.ref });
      } catch { return fail(502); }
    }
  }];
}
