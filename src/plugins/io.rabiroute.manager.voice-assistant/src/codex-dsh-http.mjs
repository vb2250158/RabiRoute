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

export function generateWithDshCodex(account, model, prompt, parts, signal, onPreview) {
  const body = JSON.stringify({
    model, input: subscriptionInput(prompt,parts),
    instructions: '根据用户给出的输入和附件生成当前文本节点的正文。直接返回正文。',
    store: false, stream: true, include: ['reasoning.encrypted_content'],
  });
  return withSubscriptionResponse('CODEX', origin+'/responses', account, signal, response=>readSubscriptionText(response,onPreview), body,
    {...accountHeaders(account), 'session-id':randomUUID()});
}
