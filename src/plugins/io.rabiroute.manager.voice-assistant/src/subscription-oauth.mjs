import { readSubscriptionCatalog, withSubscriptionResponse } from './subscription-responses-http.mjs';

const endpoints = {
  codex: { url:'https://auth.openai.com/oauth/token', client:'app_EMoamEEZ73f0CkXaXp7hrann', json:true },
  grok: { url:'https://auth.x.ai/oauth2/token', client:'b1a00492-073a-47ea-816f-4c329264a828' },
};

/** Reads a display label from an already-owned token. Authentication still uses the grant itself. */
export function subscriptionTokenUsername(token) {
  if (typeof token !== 'string') return undefined;
  try {
    const claims = JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString('utf8'));
    return [claims?.email, claims?.['https://api.openai.com/profile']?.email, claims?.preferred_username]
      .find(value => typeof value === 'string' && value.trim())?.trim();
  } catch { return undefined; }
}

export async function refreshSubscriptionAccount(provider, account, signal, request=withSubscriptionResponse) {
  const route=endpoints[provider];
  if (!route || typeof account.refreshToken!=='string' || !account.refreshToken) throw Error('MODEL_SERVICE_SUBSCRIPTION_SIGNIN_REQUIRED');
  const params={grant_type:'refresh_token',client_id:route.client,refresh_token:account.refreshToken};
  const body=route.json ? JSON.stringify(params) : new URLSearchParams(params).toString();
  const token=await request(provider.toUpperCase(),route.url,{proxyUrl:account.proxyUrl},signal,readSubscriptionCatalog,body,
    {accept:'application/json','content-type':route.json?'application/json':'application/x-www-form-urlencoded'});
  if(typeof token.access_token!=='string'||!token.access_token||
     typeof token.expires_in!=='number'||!Number.isFinite(token.expires_in)||token.expires_in<=0)
    throw Error('MODEL_SERVICE_SUBSCRIPTION_REFRESH_INVALID');
  return {...account,accessToken:token.access_token,
    ...(provider==='codex' && typeof token.id_token==='string' && token.id_token ? {idToken:token.id_token} : {}),
    refreshToken:typeof token.refresh_token==='string'&&token.refresh_token?token.refresh_token:account.refreshToken,
    expiresAt:Date.now()+token.expires_in*1000};
}
