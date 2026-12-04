import { readSubscriptionCatalog, withSubscriptionResponse } from './subscription-responses-http.mjs';

const refreshUrl='https://copilot.tencent.com/v2/plugin/auth/token/refresh';
const site='https://www.codebuddy.cn';

export async function refreshWorkBuddyAuthorization(account,signal,request=withSubscriptionResponse) {
  const data=await request('WORKBUDDY',refreshUrl,{},signal,readSubscriptionCatalog,'',{
    accept:'application/json, text/plain, */*',
    'x-requested-with':'XMLHttpRequest',
    origin:site,referer:site+'/',
    'user-agent':'CLI/2.63.2 CodeBuddy/2.63.2',
    'x-refresh-token':account.refreshToken,
    'x-auth-refresh-source':'workbuddy',
    ...(account.enterpriseId?{'x-enterprise-id':account.enterpriseId}:{}),
  });
  const next=data?.data;
  if(data?.code!==0 || typeof next?.accessToken!=='string' || !next.accessToken ||
    typeof next.expiresIn!=='number' || !Number.isFinite(next.expiresIn) || next.expiresIn<=0)
    throw Error('MODEL_SERVICE_WORKBUDDY_REFRESH_INVALID');
  return {...account,accessToken:next.accessToken,updatedAt:Date.now(),
    expiresAt:Date.now()+next.expiresIn*1000,
    refreshToken:typeof next.refreshToken==='string'&&next.refreshToken?next.refreshToken:account.refreshToken};
}
