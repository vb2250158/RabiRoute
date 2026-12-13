import { request } from 'node:https';
import { execFile } from 'node:child_process';
import proxyAgent from 'https-proxy-agent';
const { HttpsProxyAgent } = proxyAgent;
import { createInterface } from 'node:readline';

function normalizeProxy(value) {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  if (!/^https?:\/\//i.test(trimmed)) return undefined;
  try { return new URL(trimmed).hostname ? trimmed : undefined; }
  catch { return undefined; }
}

function bypassedHost(url, env) {
  const { hostname, port, protocol } = new URL(url);
  const resolvedPort = port || (protocol === 'https:' ? '443' : '80');
  const entries = (env.NO_PROXY || env.no_proxy || '').trim().toLowerCase().split(/[,\s]+/);
  return entries.some(entry => {
    if (entry === '*') return true;
    const rule = /^(\[[^\]]+\]|[^:]+)(?::(\d+))?$/.exec(entry);
    if (!rule || (rule[2] && rule[2] !== resolvedPort)) return false;
    const host = rule[1].replace(/^\*(?=\.)/, '');
    return host.startsWith('.') ? hostname === host.slice(1) || hostname.endsWith(host) : hostname === host;
  });
}

/** A Windows service can miss user environment variables. Keep the fallback bounded and read-only. */
function registryProxy() {
  if (process.platform !== 'win32') return undefined;
  return new Promise(resolve => {
    execFile('reg', ['query', 'HKCU\\Environment', '/v', 'HTTPS_PROXY'],
      { encoding: 'utf8', timeout: 3000, windowsHide: true, maxBuffer: 16 * 1024 },
      (error, stdout) => resolve(error ? undefined : /HTTPS_PROXY\s+REG_SZ\s+(\S+)/i.exec(stdout)?.[1]));
  });
}

function awaitProxy(pending, signal) {
  if (!signal) return pending;
  signal.throwIfAborted();
  let onAbort;
  return new Promise((resolve, reject) => {
    onAbort = () => reject(signal.reason);
    signal.addEventListener('abort', onAbort, { once: true });
    pending.then(resolve, reject);
  }).finally(() => signal.removeEventListener('abort', onAbort));
}

/** Share a short-lived user registry result among quota requests. Process environment is read each time. */
export function createMachineQuotaProxy({ readUserProxy = registryProxy, now = Date.now } = {}) {
  let current;
  let pending;
  return async (url, { env = process.env, signal } = {}) => {
    signal?.throwIfAborted();
    if (bypassedHost(url, env)) return undefined;
    for (const value of [env.HTTPS_PROXY, env.https_proxy, env.HTTP_PROXY, env.http_proxy]) {
      const proxy = normalizeProxy(value);
      if (proxy) return proxy;
    }
    if (current && now() < current.expiresAt) return current.proxy;
    pending ??= Promise.resolve().then(readUserProxy).then(normalizeProxy, () => undefined).then(proxy => {
      current = { proxy, expiresAt: now() + (proxy ? 30_000 : 5_000) };
      return proxy;
    }).finally(() => { pending = undefined; });
    return awaitProxy(pending, signal);
  };
}

const machineProxy = createMachineQuotaProxy();

export async function withSubscriptionResponse(provider, url, account, signal, consume, body, extraHeaders = {}, { useMachineProxy = false } = {}) {
  let proxy = account.proxyUrl;
  if (!proxy && useMachineProxy) {
    proxy = await machineProxy(url, { signal });
    signal?.throwIfAborted();
  }
  const agent = proxy ? new HttpsProxyAgent(proxy) : undefined;
  let response;
  try {
    response = await new Promise((resolve, reject) => {
      const req = request(url, {
        method: body === undefined ? 'GET' : 'POST', signal, agent,
        ...(useMachineProxy ? { rejectUnauthorized: true } : {}),
        headers: {
          ...(account.accessToken ? { authorization:'Bearer '+account.accessToken } : {}),
          accept: body ? 'text/event-stream' : 'application/json',
          ...(body ? { 'content-type': 'application/json' } : {}),
          ...extraHeaders,
        },
      }, resolve);
      req.once('error', reject);
      req.end(body);
    });
    const code = 'MODEL_SERVICE_' + provider + '_';
    if (response.statusCode === 401 || response.statusCode === 403) throw Error(code + 'SIGNIN_REQUIRED');
    if (response.statusCode === 429) {
      const error = Error(code + 'RATE_LIMITED');
      const retryAfter = response.headers['retry-after'];
      if (typeof retryAfter === 'string') {
        const delay = /^\d+$/.test(retryAfter) ? Number(retryAfter) * 1000 : Date.parse(retryAfter) - Date.now();
        if (Number.isSafeInteger(delay) && delay >= 0) error.retryAfterMs = delay;
      }
      throw error;
    }
    if (response.statusCode < 200 || response.statusCode >= 300) throw Error(code + 'HTTP_' + response.statusCode);
    return await consume(response);
  } finally {
    response?.destroy();
    agent?.destroy();
  }
}

export async function readSubscriptionCatalog(response) {
    response.setEncoding('utf8');
    let source = '';
    for await (const chunk of response) {
      source += chunk;
      if (source.length > 2_000_000) throw Error('MODEL_SERVICE_CODEX_CATALOG_LIMIT');
    }
    return JSON.parse(source);
}

function messageText(item) {
  if (item?.type !== 'message' || !Array.isArray(item.content)) return undefined;
  const parts = item.content.filter(part => part?.type === 'output_text' && typeof part.text === 'string');
  return parts.length ? parts.map(part => part.text).join('') : undefined;
}

export function observedResponseTokens(response) {
  const usage = response?.usage;
  const valid = value => Number.isSafeInteger(value) && value >= 0 ? value : undefined;
  const inputTokens = valid(usage?.input_tokens);
  const outputTokens = valid(usage?.output_tokens);
  const cached = valid(usage?.input_tokens_details?.cached_tokens);
  const cachedTokens = cached !== undefined && (inputTokens === undefined || cached <= inputTokens) ? cached : undefined;
  if (inputTokens === undefined && outputTokens === undefined && cachedTokens === undefined) return;
  return {
    inputTokens, outputTokens, cachedTokens,
    ...(inputTokens !== undefined && cachedTokens !== undefined
      ? { uncachedTokens: inputTokens - cachedTokens, measuredCacheInput: inputTokens } : {}),
  };
}

export async function readSubscriptionText(response, onPreview, onUsage) {
  const lines = createInterface({ input: response, crlfDelay: Infinity });
  const messages = new Map();
  let length = 0;
  const outputText = () => [...messages.keys()].sort((a, b) => a - b).map(key => messages.get(key)).join('');
  function setMessage(index, text) {
    length += text.length - (messages.get(index)?.length ?? 0);
    if (length > 24_000) throw Error('MODEL_SERVICE_LLM_OUTPUT_LIMIT');
    messages.set(index, text);
  }
  try {
    for await (const line of lines) {
      const data = line.startsWith('data:') ? line.slice(5).trimStart() : '';
      if (!data || data === '[DONE]') continue;
      const event = JSON.parse(data);
      const index = event.output_index ?? 0;
      if (event.type === 'response.output_text.delta' && typeof event.delta === 'string') {
        setMessage(index, (messages.get(index) ?? '') + event.delta);
        if (onPreview) onPreview(outputText());
      }
      if (event.type === 'response.output_item.done') {
        const text = messageText(event.item);
        if (text !== undefined) setMessage(index, text);
      }
      const completed = event.type === 'response.completed';
      if (completed || ['response.failed', 'response.incomplete', 'error'].includes(event.type)) {
        const sample = observedResponseTokens(event.response);
        if (sample) onUsage?.(sample);
        if (!completed) break;
        if (Array.isArray(event.response?.output)) {
          event.response.output.forEach((item, outputIndex) => {
            const text = messageText(item);
            if (text !== undefined) setMessage(outputIndex, text);
          });
        }
        const output = outputText();
        if (output.trim()) return output;
        break;
      }
    }
  } finally {
    lines.close();
  }
  throw Error('MODEL_SERVICE_LLM_INCOMPLETE');
}

export function subscriptionInput(prompt, parts) {
  const content = prompt ? [{ type: 'input_text', text: prompt }] : [];
  for (const part of parts) {
    if (part.type !== 'image_url') throw Error('MODEL_SERVICE_ATTACHMENT_UNSUPPORTED');
    content.push({type:'input_image',image_url:part.image_url.url});
  }
  return [{ type:'message',role:'user',content }];
}
