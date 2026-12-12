import { request } from 'node:https';
import { execFileSync } from 'node:child_process';
import proxyAgent from 'https-proxy-agent';
const { HttpsProxyAgent } = proxyAgent;
import { createInterface } from 'node:readline';

function normalizeProxy(value) {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return /^https?:\/\//i.test(trimmed) ? trimmed : undefined;
}

function bypassedHost(env) {
  const list = (env.NO_PROXY || env.no_proxy || '').split(',').map(entry => entry.trim().toLowerCase()).filter(Boolean);
  return list.some(entry => entry === '*' || entry === 'chatgpt.com' || entry === '.chatgpt.com');
}

/** 进程没有继承用户级环境时，只读地补取一次用户级注册表里的代理。 */
function registryProxy() {
  if (process.platform !== 'win32') return undefined;
  try {
    const output = execFileSync('reg', ['query', 'HKCU\\Environment', '/v', 'HTTPS_PROXY'],
      { encoding: 'utf8', timeout: 3000, windowsHide: true });
    return normalizeProxy(/HTTPS_PROXY\s+REG_SZ\s+(\S+)/i.exec(output)?.[1]);
  } catch {
    return undefined;
  }
}

/**
 * 订阅请求的出口代理。
 *
 * 产品自带账号可以带 proxyUrl；从 DSH 导入的账号没有该字段，过去会直连。
 * 需要经代理上网的机器上，直连会被上游拒绝或超时。Node 只有 24 及以上才认
 * NODE_USE_ENV_PROXY，而 Manager 常运行在较旧的运行时；以 Windows 服务方式
 * 启动时还可能拿不到用户级变量。因此这里显式解析：环境变量优先，其次用户级
 * 注册表，保证同一台机器上导入账号和自带账号行为一致。
 */
export function environmentProxy(env = process.env) {
  const proxy = normalizeProxy(env.HTTPS_PROXY || env.https_proxy || env.HTTP_PROXY || env.http_proxy) ?? registryProxy();
  if (!proxy) return undefined;
  if (bypassedHost(env)) return undefined;
  return proxy;
}

function subscriptionAgent(account, env = process.env) {
  if (account.proxyUrl) return new HttpsProxyAgent(account.proxyUrl);
  const proxy = environmentProxy(env);
  return proxy ? new HttpsProxyAgent(proxy) : undefined;
}

export async function withSubscriptionResponse(provider, url, account, signal, consume, body, extraHeaders = {}) {
  const agent = subscriptionAgent(account);
  let response;
  try {
    response = await new Promise((resolve, reject) => {
      const req = request(url, {
        method: body === undefined ? 'GET' : 'POST', signal, agent,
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
