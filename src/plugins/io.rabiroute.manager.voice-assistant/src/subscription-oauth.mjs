import { readSubscriptionCatalog, withSubscriptionResponse } from './subscription-responses-http.mjs';

const endpoints = {
  codex: { url:'https://auth.openai.com/oauth/token', client:'app_EMoamEEZ73f0CkXaXp7hrann', json:true },
  grok: { url:'https://auth.x.ai/oauth2/token', client:'b1a00492-073a-47ea-816f-4c329264a828' },
};

/** Scheduling/display hints only. The provider always authenticates the grant. */
export function subscriptionClaims(token) {
  if (typeof token !== 'string') return undefined;
  try {
    return JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString('utf8'));
  } catch { return undefined; }
}

export function subscriptionTokenUsername(token) {
  const claims = subscriptionClaims(token);
  return [claims?.email, claims?.['https://api.openai.com/profile']?.email, claims?.preferred_username]
    .find(value => typeof value === 'string' && value.trim())?.trim();
}

export async function refreshSubscriptionAccount(provider, account, signal, request=withSubscriptionResponse) {
  const route=endpoints[provider];
  if (!route || typeof account.refreshToken!=='string' || !account.refreshToken) throw Error('MODEL_SERVICE_SUBSCRIPTION_SIGNIN_REQUIRED');
  const params={grant_type:'refresh_token',client_id:route.client,refresh_token:account.refreshToken};
  const body=route.json ? JSON.stringify(params) : new URLSearchParams(params).toString();
  const token=await request(provider.toUpperCase(),route.url,{proxyUrl:account.proxyUrl},signal,readSubscriptionCatalog,body,
    {accept:'application/json','content-type':route.json?'application/json':'application/x-www-form-urlencoded'},
    {useMachineProxy:provider==='codex',renewal:true});
  const expiry = provider === 'codex' ? subscriptionClaims(token?.access_token)?.exp : undefined;
  const expiresAt = Number.isFinite(token?.expires_in) ? Date.now() + token.expires_in * 1000
    : Number.isSafeInteger(expiry) ? expiry * 1000 : NaN;
  if(typeof token?.access_token!=='string'||!token.access_token||
     !Number.isFinite(expiresAt)||expiresAt<=Date.now())
    throw Error('MODEL_SERVICE_SUBSCRIPTION_REFRESH_INVALID');
  return {...account,accessToken:token.access_token,
    ...(provider==='codex' && typeof token.id_token==='string' && token.id_token ? {idToken:token.id_token} : {}),
    refreshToken:typeof token.refresh_token==='string'&&token.refresh_token?token.refresh_token:account.refreshToken,
    expiresAt};
}
