import { setTimeout as delay } from 'node:timers/promises';
import { readSubscriptionCatalog, withSubscriptionResponse } from './subscription-responses-http.mjs';

const site = 'https://www.codebuddy.cn';
const api = site + '/v2/plugin';
const loginError = reason => Error('MODEL_SERVICE_WORKBUDDY_LOGIN_' + reason);
const success = response => response?.code === 0 || response?.code === 200;

function verificationPage(data, state) {
  if (typeof state !== 'string' || !state || state.length > 512 || /[\s\x00-\x1f]/.test(state)) throw loginError('INVALID');
  const issued = data.authUrl ?? data.auth_url ?? data.url ?? data.Url;
  if (issued !== undefined) {
    let page;
    try { page = new URL(issued); } catch { throw loginError('INVALID'); }
    if (page.origin !== site || page.username || page.password || page.pathname !== '/login' ||
        page.searchParams.getAll('state').length !== 1 || page.searchParams.get('state') !== state) {
      throw loginError('INVALID');
    }
  }
  // Rebuild the fixed domestic login page. Never forward redirect parameters from an upstream response.
  return site + '/login?' + new URLSearchParams({ platform: 'workbuddy', state });
}

function domesticDomain(value) {
  if (!value) return;
  if (typeof value !== 'string' || !/^(?:https:\/\/)?(?:(?:www\.)?(?:codebuddy|workbuddy)\.cn|copilot\.tencent\.com)\/?$/i.test(value)) {
    throw loginError('INVALID');
  }
  return value.toLowerCase().replace(/^https:\/\//, '').replace(/\/$/, '');
}

function headerValue(value) {
  if (typeof value === 'string' && /^[\x21-\x7e]{1,16384}$/.test(value)) return value;
}

function identifier(value) {
  return Number.isSafeInteger(value) ? String(value) : headerValue(value);
}

function expiry(absolute, seconds, now) {
  const stamp = Number(absolute);
  const ms = stamp > 0 ? (stamp < 1e12 ? stamp * 1000 : stamp) : seconds > 0 ? now + Number(seconds) * 1000 : 0;
  return Number.isSafeInteger(ms) && ms > 0 ? ms : undefined;
}

function profileId(profile) {
  return identifier(profile?.uid ?? profile?.Uid ?? profile?.userId ?? profile?.UserID);
}

async function resolveProfile(token, auth, read) {
  // Some deployments still serve only one of these routes. An empty account-selection result contains no identity.
  for (const path of ['/account', '/login/account']) {
    let response;
    try {
      response = await read(path, auth);
    } catch (error) {
      if (path === '/account' && error.message === 'MODEL_SERVICE_WORKBUDDY_LOGIN_UNAVAILABLE') continue;
      throw error;
    }
    if (success(response) && profileId(response.data)) return response.data;
  }
  if (profileId(token)) return token;
  throw loginError('IDENTITY_REQUIRED');
}

async function resolveGrant(token, accessToken, read) {
  const updatedAt = Date.now();
  const domain = domesticDomain(token.domain ?? token.Domain);
  const headers = domain ? { 'x-domain': domain } : {};
  const profile = await resolveProfile(token, { accessToken, headers }, read);
  const username = profile.nickname ?? profile.NickName ?? profile.ScreenName;
  const enterpriseId = identifier(profile.enterpriseId ?? profile.EnterpriseId);
  const expiresAt = expiry(token.expiresAt ?? token.expires_at, token.expiresIn ?? token.expires_in, updatedAt);
  const refreshExpiresAt = expiry(token.refreshExpiresAt ?? token.refresh_expires_at,
    token.refreshExpiresIn ?? token.refresh_expires_in, updatedAt);
  const refreshToken = headerValue(token.refreshToken ?? token.refresh_token ?? token.RefreshToken);
  return {
    id: profileId(profile), accessToken, updatedAt, expiresAt: expiresAt ?? 0,
    domain: domain ?? domesticDomain(profile.domain ?? profile.Domain) ?? 'www.codebuddy.cn',
    ...(typeof username === 'string' && username.trim() ? { username: username.trim() } : {}),
    ...(enterpriseId && { enterpriseId }),
    ...(refreshToken && { refreshToken }),
    ...(refreshExpiresAt && { refreshExpiresAt }),
  };
}

/** Start a domestic browser sign-in. Only the credential owner should await and persist the completed grant. */
export async function startWorkBuddyLogin({ signal, request = withSubscriptionResponse, pollMs = 2000, timeoutMs = 600_000 } = {}) {
  const deadline = AbortSignal.timeout(timeoutMs);
  const session = signal ? AbortSignal.any([signal, deadline]) : deadline;
  function checkSession() {
    if (session.aborted) throw loginError(signal?.aborted ? 'CANCELLED' : 'TIMEOUT');
  }
  async function read(path, { accessToken, headers, body } = {}) {
    checkSession();
    const attempt = AbortSignal.any([session, AbortSignal.timeout(15_000)]);
    try {
      const response = await request('WORKBUDDY', api + path, { accessToken }, attempt, readSubscriptionCatalog,
        body, { accept: 'application/json', ...headers }, { useMachineProxy: true });
      checkSession();
      return response;
    } catch {
      checkSession();
      // Transport errors can contain the state URL or a provider response. Keep them private.
      throw loginError('UNAVAILABLE');
    }
  }

  const initial = await read('/auth/state?platform=workbuddy', { body: '{}' });
  if (!success(initial)) throw loginError('UNAVAILABLE');
  const state = initial.data?.state ?? initial.data?.State;
  const verificationUrl = verificationPage(initial.data, state);
  const pollPath = '/auth/token?' + new URLSearchParams({ state });
  async function complete() {
    let failures = 0;
    while (true) {
      await delay(pollMs, undefined, { signal: session }).catch(checkSession);
      let result;
      try {
        result = await read(pollPath);
        failures = 0;
      } catch (error) {
        if (session.aborted || ++failures >= 3) throw error;
        continue;
      }
      // The provider can return a business status or empty data while the user is signing in.
      if (!Number.isInteger(result?.code)) throw loginError('INVALID');
      if (!success(result) || !result.data || !Object.keys(result.data).length) continue;
      const token = result.data;
      const accessToken = headerValue(token?.accessToken ?? token?.access_token ?? token?.AccessToken);
      if (!accessToken) throw loginError('INVALID');
      const grant = await resolveGrant(token, accessToken, read);
      checkSession();
      return grant;
    }
  }
  return { verificationUrl, completion: complete() };
}
