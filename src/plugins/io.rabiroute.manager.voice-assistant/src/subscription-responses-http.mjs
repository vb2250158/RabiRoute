import { request } from 'node:https';
import { isIP } from 'node:net';
import { execFile } from 'node:child_process';
import proxyAgent from 'https-proxy-agent';
const { HttpsProxyAgent } = proxyAgent;
import { createInterface } from 'node:readline';
import { codexDenial, codexFailure } from './codex-authorization.mjs';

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
    if (entry === '<local>') return !hostname.includes('.') && !hostname.includes(':');
    const rule = /^(\[[^\]]+\]|[^:]+)(?::(\d+))?$/.exec(entry);
    if (!rule || (rule[2] && rule[2] !== resolvedPort)) return false;
    const host = rule[1].replace(/^\*(?=\.)/, '');
    return host.startsWith('.') ? hostname === host.slice(1) || hostname.endsWith(host) : hostname === host;
  });
}

function readRegistry(...args) {
  return new Promise(resolve => {
    execFile('reg', ['query', ...args],
      { encoding: 'utf8', timeout: 3000, windowsHide: true, maxBuffer: 16 * 1024 },
      (error, stdout) => resolve(error ? '' : stdout));
  });
}

/** Manager may inherit neither the shell's proxy nor the user's manual HTTPS settings. */
async function registryProxy() {
  if (process.platform !== 'win32') return;
  const environment = await readRegistry('HKCU\\Environment', '/v', 'HTTPS_PROXY');
  const explicit = normalizeProxy(/HTTPS_PROXY\s+REG_SZ\s+(\S+)/i.exec(environment)?.[1]);
  if (explicit) return explicit;
  const settings = await readRegistry('HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings', '/f', 'Proxy*');
  if (!/^\s*ProxyEnable\s+REG_DWORD\s+(?:0x)?0*1\s*$/im.test(settings)) return;
  const server = /^\s*ProxyServer\s+REG_SZ\s+(.+)$/im.exec(settings)?.[1].trim();
  const address = server?.includes('=') ? /(?:^|;)\s*https\s*=\s*([^;]+)/i.exec(server)?.[1].trim() : server;
  if (!address) return;
  const proxy = normalizeProxy(address.includes('://') ? address : 'http://' + address);
  const noProxy = /^\s*ProxyOverride\s+REG_SZ\s+(.+)$/im.exec(settings)?.[1].replaceAll(';', ',');
  return { proxy, noProxy };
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
  return async (url, { env = process.env, signal, strict = false } = {}) => {
    signal?.throwIfAborted();
    if (bypassedHost(url, env)) return undefined;
    for (const value of [env.HTTPS_PROXY, env.https_proxy, env.HTTP_PROXY, env.http_proxy]) {
      const proxy = normalizeProxy(value);
      if (proxy || (strict && value?.trim())) return proxy;
    }
    if (!current || now() >= current.expiresAt) {
      pending ??= Promise.resolve().then(readUserProxy).catch(() => undefined).then(settings => {
        const proxy = normalizeProxy(settings?.proxy ?? settings);
        current = { proxy, NO_PROXY: settings?.noProxy, expiresAt: now() + (proxy ? 30_000 : 5_000) };
        return current;
      }).finally(() => { pending = undefined; });
      await awaitProxy(pending, signal);
    }
    return current.NO_PROXY && bypassedHost(url, current) ? undefined : current.proxy;
  };
}

const machineProxy = createMachineQuotaProxy();

// A bypass is not permission to make a direct Codex request. Never pass an
// empty agent to https.request, including when a registry lookup fails.
export async function requireCodexProxy(url, signal, accountProxy, lookup = machineProxy) {
  signal?.throwIfAborted();
  if (bypassedHost(url, process.env)) throw codexFailure('proxy_required');
  let proxy;
  try {
    proxy = normalizeProxy(accountProxy ?? await lookup(url, { signal, strict: true }));
  } catch {
    signal?.throwIfAborted();
    throw codexFailure('proxy_required');
  }
  signal?.throwIfAborted();
  if (!proxy || new URL(proxy).port === '0') throw codexFailure('proxy_required');
  return proxy;
}

export async function openCodexResponse(url, { method, signal, headers, body }, accountProxy) {
  const proxy = await requireCodexProxy(url, signal, accountProxy);
  let agent;
  try {
    const { protocol, hostname, port, username, password } = new URL(proxy);
    const host = hostname.replace(/^\[|\]$/g, '');
    // v5's default ALPN identifier is "http 1.1". A strict TLS proxy
    // rejects that handshake before it receives our CONNECT.
    agent = new HttpsProxyAgent({
      protocol, hostname: host, port: Number(port || (protocol === 'https:' ? 443 : 80)),
      ...(username || password ? { auth: decodeURIComponent(username) + ':' + decodeURIComponent(password) } : {}),
      ...(protocol === 'https:' && {
        ALPNProtocols: ['http/1.1'], rejectUnauthorized: true, servername: isIP(host) ? undefined : host,
      }),
    });
  }
  catch { throw codexFailure('proxy_required'); }
  try {
    const response = await new Promise((resolve, reject) => {
      const req = request(url, { method, signal, headers, agent, rejectUnauthorized: true }, resolve);
      // Once the tunnel has delivered a verified TLS connection, an upstream
      // interruption is not proof that the configured proxy is unavailable.
      let connected = false;
      req.once('socket', socket => socket.once('secureConnect', () => { connected = true; }));
      req.once('error', error => reject(connected ? error : codexFailure('proxy_unavailable')));
      req.end(body);
    });
    // https-proxy-agent replays a failed CONNECT on a plain socket. A proxy
    // denial must never be treated as an upstream account or token rejection.
    if (response.statusCode === 407 || (response.socket && !response.socket.encrypted)) {
      response.destroy();
      throw codexFailure('proxy_unavailable');
    }
    response.once('close', () => agent.destroy());
    return response;
  } catch (error) {
    agent.destroy();
    signal?.throwIfAborted();
    throw error;
  }
}

export async function withSubscriptionResponse(provider, url, account, signal, consume, body, extraHeaders = {}, { useMachineProxy = false, renewal = false } = {}) {
  const method = body === undefined ? 'GET' : 'POST';
  const headers = {
    ...(account.accessToken ? { authorization:'Bearer '+account.accessToken } : {}),
    accept: body ? 'text/event-stream' : 'application/json',
    ...(body ? { 'content-type': 'application/json' } : {}),
    ...extraHeaders,
  };
  let response, agent;
  try {
    if (provider.toUpperCase() === 'CODEX') {
      response = await openCodexResponse(url, { method, signal, headers, body }, account.proxyUrl);
    } else {
      const proxy = account.proxyUrl || (useMachineProxy && await machineProxy(url, { signal }));
      signal?.throwIfAborted();
      agent = proxy ? new HttpsProxyAgent(proxy) : undefined;
      response = await new Promise((resolve, reject) => {
        const req = request(url, { method, signal, headers, agent, ...(useMachineProxy && { rejectUnauthorized: true }) }, resolve);
        req.once('error', reject);
        req.end(body);
      });
    }
    const code = 'MODEL_SERVICE_' + provider + '_';
    if (provider === 'CODEX' && (response.statusCode === 403 ||
        (renewal && (response.statusCode === 400 || response.statusCode === 401)))) {
      throw await codexDenial(response, renewal);
    }
    if (response.statusCode === 401 || response.statusCode === 403) {
      throw Object.assign(Error(code + 'SIGNIN_REQUIRED'), { status: response.statusCode });
    }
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

// Publish only tool identity and lifecycle. Never forward arguments, tool output or reasoning.
function reportTool(item, index, finished, onTool) {
  if (!onTool || !item || !/^(?:[a-z_]+_call|mcp_list_tools)$/.test(item.type)) return;
  const name = typeof item.name === 'string' && /^[a-zA-Z0-9_.:-]{1,96}$/.test(item.name) ? item.name : item.type;
  const state = ['failed','incomplete','cancelled'].includes(item.status) ? 'failed'
    : item.status === 'completed' ? 'completed' : finished ? 'reported' : 'started';
  onTool({index, name, state});
}
export async function readSubscriptionText(response, onPreview, onUsage, onTool, outputLimit = 24_000) {
  const lines = createInterface({ input: response, crlfDelay: Infinity });
  const messages = new Map();
  let length = 0;
  const outputText = () => [...messages.keys()].sort((a, b) => a - b).map(key => messages.get(key)).join('');
  function setMessage(index, text) {
    length += text.length - (messages.get(index)?.length ?? 0);
    if (length > outputLimit) throw Error('MODEL_SERVICE_LLM_OUTPUT_LIMIT');
    messages.set(index, text);
  }
  try {
    for await (const line of lines) {
      const data = line.startsWith('data:') ? line.slice(5).trimStart() : '';
      if (!data || data === '[DONE]') continue;
      const event = JSON.parse(data);
      const index = event.output_index ?? 0;
      if (event.type === 'response.output_item.added' || event.type === 'response.output_item.done')
        reportTool(event.item, index, event.type.endsWith('.done'), onTool);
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
            reportTool(item, outputIndex, true, onTool);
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
