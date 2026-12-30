import { createHash, randomUUID } from 'node:crypto';
import { createChatModel } from '../../../../packages/desktop-voice-service/src/chat-model.mjs';
import { quotaResetTime } from './subscription-quota.mjs';

const origin = 'https://copilot.tencent.com';
const completionUrl = origin + '/v2/chat/completions';
const catalogUrl = origin + '/v3/config';
const billingOrigin = 'https://www.codebuddy.cn';
const billingClock = new Intl.DateTimeFormat('sv-SE', {
  timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', second: '2-digit',
});
const productHeaders = {
  origin: 'https://www.workbuddy.cn',
  referer: 'https://www.workbuddy.cn/',
  'user-agent': 'WorkBuddy/5.8.3 WorkBuddy/5.8.3 CLI/2.161.0',
};
const modelId = name => 'wb-http-' + createHash('sha256').update(name).digest('hex').slice(0, 40);

function billingInstant(value) {
  if (typeof value === 'number' && value > 1e12) return value;
  if (typeof value !== 'string' || !value.trim()) return NaN;
  const plain = /^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2})(?::(\d{2}))?$/.exec(value.trim());
  return Date.parse(plain ? plain[1] + 'T' + plain[2] + ':' + (plain[3] ?? '00') + '+08:00' : value);
}

function balanceField(account, key) {
  const precise = account?.[key + 'Precise'];
  const exact = typeof precise === 'string' && precise.trim() ? Number(precise) : precise;
  return Number.isFinite(exact) ? exact : account?.[key];
}

export function normalizeWorkBuddyQuota(data, enterprise, now = Date.now()) {
  if (enterprise) {
    const quota = data?.Data ?? data;
    if (!Number.isFinite(quota?.limitNum) || !Number.isFinite(quota?.credit)) return [];
    return [{ remaining: Math.max(0, quota.limitNum - quota.credit), resetsAt: quotaResetTime(billingInstant(quota.cycleResetTime)) }];
  }
  const accounts = data?.Response?.Data?.Accounts;
  if (!Array.isArray(accounts)) return [];
  const balances = accounts.flatMap(account => {
    const remaining = balanceField(account, 'CycleCapacityRemain') ?? balanceField(account, 'CapacityRemain');
    if (!Number.isFinite(remaining)) return [];
    const monthly = account.CapacityType === 4;
    const cycleEnd = billingInstant(account.CycleEndTime);
    const expires = billingInstant(account.ExpiredTime);
    const deadline = Number.isFinite(expires) ? expires : cycleEnd;
    if (!monthly && deadline <= now) return [];
    return [{ remaining: Math.max(0, remaining), refresh: monthly && cycleEnd >= now ? cycleEnd + 1000 : Infinity }];
  });
  if (!balances.length && accounts.length) return [];
  return [{
    remaining: balances.reduce((sum, balance) => sum + balance.remaining, 0),
    resetsAt: quotaResetTime(Math.min(...balances.map(balance => balance.refresh))),
  }];
}

function accountHeaders(account) {
  return {
    'x-user-id': account.id,
    ...(account.domain && { 'x-domain': account.domain }),
    ...(account.enterpriseId && { 'x-enterprise-id': account.enterpriseId, 'x-tenant-id': account.enterpriseId }),
  };
}

function checkStatus(response) {
  if (response.status === 401 || response.status === 403) {
    throw Object.assign(Error('MODEL_SERVICE_WORKBUDDY_SIGNIN_REQUIRED'), { status: response.status });
  }
  if (response.status === 429) throw Error('MODEL_SERVICE_WORKBUDDY_RATE_LIMITED');
  if (!response.ok) throw Error('MODEL_SERVICE_WORKBUDDY_HTTP_' + response.status);
  return response;
}

function catalogRows(data) {
  if (!Array.isArray(data?.models)) throw Error('MODEL_SERVICE_WORKBUDDY_CATALOG_INVALID');
  const cliModels = Array.isArray(data.agents) && data.agents.find(agent => agent?.name === 'cli')?.models;
  const available = Array.isArray(cliModels) && cliModels.length ? new Set(cliModels) : undefined;
  const rows = new Map();
  for (const model of data.models) {
    if (typeof model?.id !== 'string' || !model.id.trim() || model.disabled === true || model.id === 'auto') continue;
    if (available && !available.has(model.id)) continue;
    const id = modelId(model.id);
    rows.set(id, { id, name: 'WorkBuddy · ' + (model.name || model.id), model: model.id,
      kind: 'llm', provider: 'workbuddy-http', configured: true, credentialMode: 'subscription', endpoint: completionUrl });
  }
  return [...rows.values()];
}

export function workBuddyHttpServices({ fetcher = fetch, lifecycleSignal, resolveDesktopAuthorization, snapshots } = {}) {
  let cache;
  let flight;

  async function listForAccount(account) {
    const key = createHash('sha256').update(account.accessToken).digest('hex');
    if (cache?.key === key && cache.expires > Date.now()) return cache.rows;
    if (flight?.key === key) return flight.promise;
    const request = { key, promise: readCatalog(account) };
    flight = request;
    try {
      const rows = await request.promise;
      if (flight === request) cache = { key, rows, expires: Date.now() + 60000 };
      return rows;
    } finally {
      if (flight === request) flight = undefined;
    }
  }

  async function readCatalog(account) {
    const signal = AbortSignal.any([lifecycleSignal, AbortSignal.timeout(15000)].filter(Boolean));
    const response = await fetcher(catalogUrl, { signal, redirect: 'error', headers: {
      ...productHeaders, ...accountHeaders(account), accept: 'application/json', authorization: 'Bearer ' + account.accessToken,
    } });
    try {
      checkStatus(response);
      const body = await response.json();
      if (body?.code !== 0) throw Error('MODEL_SERVICE_WORKBUDDY_CATALOG_INVALID');
      return catalogRows(body.data);
    } finally {
      await response.body?.cancel().catch(() => {});
    }
  }

  let catalogIssue;
  async function readWithLogin(account, read, signal) {
    async function attempt(active) {
      try {
        const value = await read(active);
        resolveDesktopAuthorization.reportAccess?.(active, true);
        return value;
      } catch (error) {
        if (error?.status === 401 || error?.status === 403) resolveDesktopAuthorization.reportAccess?.(active, false);
        throw error;
      }
    }
    try { return await attempt(account); }
    catch (error) {
      if (error?.status !== 401 || signal?.aborted || lifecycleSignal?.aborted) throw error;
      const renewed = await resolveDesktopAuthorization(account);
      if (!renewed || renewed.accessToken === account.accessToken) throw error;
      signal?.throwIfAborted();
      return attempt(renewed);
    }
  }

  async function list() {
    try {
      const account = await resolveDesktopAuthorization?.();
      const rows = account ? await readWithLogin(account, listForAccount) : [];
      catalogIssue = undefined;
      return rows;
    } catch (error) {
      catalogIssue = error?.message === 'MODEL_SERVICE_WORKBUDDY_SIGNIN_REQUIRED' ? 'signin' : 'unavailable';
      return [];
    }
  }

  async function readQuota(account, requestSignal) {
    const enterprise = Boolean(account.enterpriseId);
    const path = enterprise ? '/billing/meter/get-enterprise-user-usage' : '/v2/billing/meter/get-user-resource';
    const now = Date.now();
    const body = enterprise ? {} : {
      PageNumber: 1, PageSize: 100, ProductCode: 'p_tcaca', Status: [0, 3],
      PackageEndTimeRangeBegin: billingClock.format(now),
      PackageEndTimeRangeEnd: billingClock.format(now + 365 * 101 * 86400000),
    };
    const signal = AbortSignal.any([lifecycleSignal, requestSignal, AbortSignal.timeout(12000)].filter(Boolean));
    const response = await fetcher(billingOrigin + path, { method: 'POST', redirect: 'error', signal,
      headers: { ...productHeaders, ...accountHeaders(account), accept: 'application/json',
        'content-type': 'application/json', authorization: 'Bearer ' + account.accessToken },
      body: JSON.stringify(body),
    });
    try {
      checkStatus(response);
      const payload = await response.json();
      if (payload?.code !== 0) throw Error('MODEL_SERVICE_WORKBUDDY_QUOTA_UNAVAILABLE');
      return { buckets: [], credits: normalizeWorkBuddyQuota(payload.data, enterprise, now) };
    } finally {
      await response.body?.cancel().catch(() => {});
    }
  }

  async function quota(signal, preview) {
    const account = await resolveDesktopAuthorization?.();
    if (!account) {
      await snapshots?.clear(['workbuddy']);
      return { accounts: [] };
    }
    const read = () => readWithLogin(account, active => readQuota(active, signal), signal);
    const value = snapshots ? await snapshots.resolve(['workbuddy'], [account.id, account.domain, account.enterpriseId],
      read, { preview, signal }) : await read();
    return { accounts: [{ number: 1, ...value }] };
  }

  async function generate(id, input, parts, signal, onPreview, onUsage, _effort, _tool, generationTimeoutMs=120000) {
    const account = await resolveDesktopAuthorization?.();
    if (!account) throw Error('MODEL_SERVICE_WORKBUDDY_SIGNIN_REQUIRED');
    const row = (await listForAccount(account)).find(model => model.id === id);
    if (!row) throw Error('MODEL_SERVICE_LLM_UNAVAILABLE');
    if (parts.some(part => part.type !== 'image_url')) throw Error('MODEL_SERVICE_ATTACHMENT_UNSUPPORTED');

    const content = parts.length ? [...(input ? [{ type: 'text', text: input }] : []), ...parts] : input;
    const model = createChatModel({
      endpoint: completionUrl,
      model: row.model,
      signal: AbortSignal.any([lifecycleSignal, signal].filter(Boolean)),
      timeoutMs: generationTimeoutMs,
      onUsage,
      resolveCredential: async () => account.accessToken,
      initialPrompts: [{ role: 'system', content: 'You are a helpful assistant.' }],
      async fetcher(url, options) {
        const response = await fetcher(url, { ...options, headers: {
          ...options.headers, ...productHeaders, ...accountHeaders(account), accept: 'text/event-stream',
          'x-conversation-id': randomUUID(),
          'x-conversation-request-id': randomUUID(),
          'x-conversation-message-id': randomUUID(),
        } });
        if (response.status === 401 || response.status === 403) resolveDesktopAuthorization.reportAccess?.(account, false);
        if (!response.ok) await response.body?.cancel().catch(() => {});
        return checkStatus(response);
      },
    });
    let reply;
    try {
      reply = await model.promptStreaming([{ role: 'user', content }], { retainHistory: false });
      let text = '';
      for (;;) {
        const part = await reply.read();
        if (part.done) break;
        text += part.value;
        // 2026-12-06：24000 字挡住早报采编（一次 16 条选题）。与 runtime.mjs 统一到 200000。
        if (text.length > 200000) throw Error('MODEL_SERVICE_LLM_OUTPUT_LIMIT');
        onPreview?.(text);
      }
      if (!text.trim()) throw Error('MODEL_SERVICE_WORKBUDDY_INCOMPLETE');
      return text;
    } finally {
      try { await reply?.cancel(); } finally { model.destroy(); }
    }
  }

  return { list, generate, quota, catalogIssue: () => catalogIssue };
}
