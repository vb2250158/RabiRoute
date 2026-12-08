const providersByKind = {
  llm: new Set(['compatible', 'workbuddy-cn', 'chatgpt-plan', 'workbuddy-http', 'codex-subscription', 'grok-subscription']),
  tts: new Set(['compatible', 'volcengine', 'autodl-comfyui']),
  asr: new Set(['compatible', 'volcengine']),
  search: new Set(['tavily']),
  video: new Set(['autodl-comfyui']),
};

export function sharedApiModelRows(services, kind, allowed) {
  const rows = [];
  for (const { id, kind: category, name, provider, model, configured, catalogProvider, connectionId, connectionName, modelLabel } of services) {
    if (!id || provider === 'model-native' || category !== kind || !allowed(kind, 'api:' + id)) continue;
    rows.push({ id, kind, name, provider, model, configured: configured === true,
      ...(catalogProvider ? { catalogProvider, connectionId, connectionName, modelLabel } : {}),
      callable: providersByKind[kind]?.has(provider) ?? false });
  }
  return rows;
}
