import { createHash, randomUUID } from 'node:crypto';
import { createChatModel } from '../../../../packages/desktop-voice-service/src/chat-model.mjs';

const origin = 'https://copilot.tencent.com';
const completionUrl = origin + '/v2/chat/completions';
const catalogUrl = origin + '/v3/config';
const productHeaders = {
  origin: 'https://www.workbuddy.cn',
  referer: 'https://www.workbuddy.cn/',
  'user-agent': 'WorkBuddy/5.8.3 WorkBuddy/5.8.3 CLI/2.161.0',
};
const modelId = name => 'wb-http-' + createHash('sha256').update(name).digest('hex').slice(0, 40);

function accountHeaders(account) {
  return {
    'x-user-id': account.id,
    ...(account.domain && { 'x-domain': account.domain }),
    ...(account.enterpriseId && { 'x-enterprise-id': account.enterpriseId, 'x-tenant-id': account.enterpriseId }),
  };
}

function checkStatus(response) {
  if (response.status === 401 || response.status === 403) throw Error('MODEL_SERVICE_WORKBUDDY_SIGNIN_REQUIRED');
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

export function workBuddyHttpServices({ fetcher = fetch, lifecycleSignal, resolveDesktopAuthorization } = {}) {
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

  async function list() {
    try {
      const account = await resolveDesktopAuthorization?.();
      return account ? await listForAccount(account) : [];
    } catch {
      return [];
    }
  }

  async function generate(id, input, parts, signal, onPreview) {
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
      timeoutMs: 120000,
      resolveCredential: async () => account.accessToken,
      initialPrompts: [{ role: 'system', content: 'You are a helpful assistant.' }],
      async fetcher(url, options) {
        const response = await fetcher(url, { ...options, headers: {
          ...options.headers, ...productHeaders, ...accountHeaders(account), accept: 'text/event-stream',
          'x-conversation-id': randomUUID(),
          'x-conversation-request-id': randomUUID(),
          'x-conversation-message-id': randomUUID(),
        } });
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

  return { list, generate };
}
