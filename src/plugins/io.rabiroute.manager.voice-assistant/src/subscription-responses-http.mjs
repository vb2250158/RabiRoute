import { request } from 'node:https';
import proxyAgent from 'https-proxy-agent';
const { HttpsProxyAgent } = proxyAgent;
import { createInterface } from 'node:readline';

export async function withSubscriptionResponse(provider, url, account, signal, consume, body, extraHeaders = {}) {
  const agent = account.proxyUrl ? new HttpsProxyAgent(account.proxyUrl) : undefined;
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
    if (response.statusCode === 429) throw Error(code + 'RATE_LIMITED');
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

export async function readSubscriptionText(response) {
    const lines = createInterface({ input: response, crlfDelay: Infinity });
    let output = '';
    try {
      for await (const line of lines) {
        const data = line.startsWith('data:') ? line.slice(5).trimStart() : '';
        if (!data || data === '[DONE]') continue;
        const event = JSON.parse(data);
        if (event.type === 'response.output_text.delta') output += event.delta;
        if (output.length > 24_000) throw Error('MODEL_SERVICE_LLM_OUTPUT_LIMIT');
        if (event.type === 'response.completed' && output.trim()) return output;
        if (['response.failed', 'response.incomplete', 'error'].includes(event.type)) break;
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
