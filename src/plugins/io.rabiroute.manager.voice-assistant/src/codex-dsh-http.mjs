import { randomUUID } from 'node:crypto';
import { readSubscriptionCatalog, readSubscriptionText, subscriptionInput, withSubscriptionResponse } from './subscription-responses-http.mjs';

const origin = 'https://chatgpt.com/backend-api/codex';
const discoveryClientVersion = '0.163.0';
const accountHeaders = account => ({ 'chatgpt-account-id': account.accountId, originator: 'codex_cli_rs' });

export function discoverDshCodexModels(account, signal) {
  return withSubscriptionResponse('CODEX', origin + '/models?client_version=' + discoveryClientVersion, account, signal, async response => {
    const { models } = await readSubscriptionCatalog(response);
    if (!Array.isArray(models)) throw Error('MODEL_SERVICE_CODEX_CATALOG_INVALID');
    return models.flatMap(model => {
      if (typeof model.slug !== 'string' || !model.slug || ['hide', 'none'].includes(model.visibility)) return [];
      return [{ id: model.slug, name: model.display_name || model.slug }];
    });
  }, undefined, accountHeaders(account));
}

export function normalizeDshCodexQuota(usage) {
  const additional = Array.isArray(usage?.additional_rate_limits) ? usage.additional_rate_limits : [];
  return [
    { id: 'codex', name: null, limit: usage?.rate_limit },
    ...additional.flatMap(item => typeof item?.metered_feature === 'string' && item.metered_feature
      ? [{ id: item.metered_feature, name: typeof item.limit_name === 'string' ? item.limit_name : null, limit: item.rate_limit }]
      : [])
  ].flatMap(({ id, name, limit }) => {
    const windows = [limit?.primary_window, limit?.secondary_window].flatMap(window => {
      if (!Number.isFinite(window?.used_percent) || window.used_percent < 0) return [];
      const seconds = window.limit_window_seconds;
      const reset = new Date(Number.isFinite(window.reset_at) && window.reset_at > 0 ? window.reset_at * 1000 : NaN);
      return [{
        remainingPercent: Math.max(0, 100 - window.used_percent),
        durationMinutes: Number.isSafeInteger(seconds) && seconds > 0 ? seconds / 60 : null,
        resetsAt: Number.isFinite(reset.getTime()) ? reset.toISOString() : null,
      }];
    });
    return windows.length ? [{ id, name, windows }] : [];
  });
}

export function readDshCodexQuota(account, signal) {
  return withSubscriptionResponse('CODEX', 'https://chatgpt.com/backend-api/wham/usage', account, signal,
    async response => normalizeDshCodexQuota(await readSubscriptionCatalog(response)), undefined, accountHeaders(account));
}

export function generateWithDshCodex(account, model, prompt, parts, signal, onPreview) {
  const body = JSON.stringify({
    model, input: subscriptionInput(prompt,parts),
    instructions: '根据用户给出的输入和附件生成当前文本节点的正文。直接返回正文。',
    store: false, stream: true, include: ['reasoning.encrypted_content'],
  });
  return withSubscriptionResponse('CODEX', origin+'/responses', account, signal, response=>readSubscriptionText(response,onPreview), body,
    {...accountHeaders(account), 'session-id':randomUUID()});
}
