import { createHash, createHmac } from 'node:crypto';

const authError = 'MODEL_SERVICE_MEDIA_SIGNIN_REQUIRED';
const unavailable = 'MODEL_SERVICE_PROVIDER_QUOTA_UNAVAILABLE';
const sha256 = value => createHash('sha256').update(value).digest('hex');
const hmac = (key, value) => createHmac('sha256', key).update(value).digest();

async function readJson(fetcher, url, init, signal) {
  const timeout = AbortSignal.timeout(8000);
  const response = await fetcher(url, { ...init, redirect: 'error', signal: signal ? AbortSignal.any([signal, timeout]) : timeout });
  if ([401, 403].includes(response.status)) throw Error(authError);
  if (!response.ok) throw Error(unavailable);
  return response.json();
}

export function mediaQuotaReader(provider, row, env = process.env, fetcher = fetch, now = Date.now) {
  if (provider === 'autodl-comfyui') {
    const token = env.RABIROUTE_AUTODL_DEVELOPER_TOKEN?.trim();
    if (!token) return;
    return { identity: token, async read(signal) {
      const body = await readJson(fetcher, 'https://api.autodl.com/api/v1/dev/wallet/balance',
        { method: 'POST', headers: { authorization: token } }, signal);
      const amount = body?.data?.assets;
      if (body?.code !== 'Success' || !Number.isSafeInteger(amount)) throw Error(unavailable);
      return { buckets: [], credits: [{ remaining: amount / 1000, unit: 'cny', resetsAt: null }] };
    } };
  }
  const accessKeyId = env.RABIROUTE_VOLCENGINE_ACCESS_KEY_ID?.trim();
  const secretAccessKey = env.RABIROUTE_VOLCENGINE_SECRET_ACCESS_KEY?.trim();
  const project = env.RABIROUTE_VOLCENGINE_SPEECH_PROJECT?.trim() || 'default';
  const resource = row.resourceId || row.model;
  if (!accessKeyId || !secretAccessKey || !resource) return;
  return { identity: [accessKeyId, secretAccessKey, project, resource], async read(signal) {
    const host = 'open.volcengineapi.com';
    const query = 'Action=ResourcePacksStatus&Version=2025-05-20';
    const instant = now();
    const date = new Date(instant).toISOString().replace(/[-:]|\.\d{3}/g, '');
    const scope = `${date.slice(0, 8)}/cn-beijing/speech_saas_prod/request`;
    const signed = 'host;x-content-sha256;x-date';
    const key = scope.split('/').reduce(hmac, secretAccessKey);
    const credits = [];
    const pageSize = 20;
    for (let page = 1; page <= 10; page++) {
      const request = JSON.stringify({ ProjectName: project, ResourceIDs: [resource], Types: ['prepaid'], PageSize: pageSize, PageNumber: page });
      const hash = sha256(request);
      const canonical = ['POST', '/', query, `host:${host}\nx-content-sha256:${hash}\nx-date:${date}\n`, signed, hash].join('\n');
      const signature = hmac(key, ['HMAC-SHA256', date, scope, sha256(canonical)].join('\n')).toString('hex');
      const payload = await readJson(fetcher, `https://${host}/?${query}`, { method: 'POST', body: request, headers: {
        'content-type': 'application/json', 'x-date': date, 'x-content-sha256': hash,
        authorization: `HMAC-SHA256 Credential=${accessKeyId}/${scope}, SignedHeaders=${signed}, Signature=${signature}`,
      } }, signal);
      const error = payload?.ResponseMetadata?.Error;
      if (/AccessDenied|InvalidAccessKey|SignatureDoesNotMatch/i.test(error?.Code ?? '')) throw Error(authError);
      const result = payload?.Result;
      if (error || !Array.isArray(result?.Packs)) throw Error(unavailable);
      for (const pack of result.Packs) {
        const harvest = pack?.Harvest;
        if (pack?.ResourceID !== resource || pack.State !== 'active' || !['字数', 'text_words', 'characters'].includes(harvest?.Unit ?? pack.RawType)) continue;
        const expires = Date.parse(pack.Expires);
        const purchased = harvest?.PurchasedAmount ?? pack.PurchasedAmount;
        const current = harvest?.CurrentUsage ?? pack.CurrentUsage;
        if (purchased === undefined || current === undefined || purchased === '' || current === '') continue;
        const total = Number(purchased);
        const used = Number(current);
        if (!Number.isFinite(total) || !Number.isFinite(used) || total < 0 || used < 0 || (Number.isFinite(expires) && expires <= instant)) continue;
        credits.push({ remaining: Math.max(0, total - used), unit: 'characters', resetsAt: null,
          ...(Number.isFinite(expires) ? { expiresAt: new Date(expires).toISOString() } : {}) });
      }
      const hasMore = Number.isInteger(result.TotalCount) ? result.TotalCount > page * pageSize : result.Packs.length >= pageSize;
      if (!hasMore) return { buckets: [], credits };
    }
    throw Error(unavailable);
  } };
}
