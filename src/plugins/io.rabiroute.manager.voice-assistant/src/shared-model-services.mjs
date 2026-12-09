import workflows from '../../../../packages/autodl-workflows/catalog.json' with {type:'json'};

const videoWorkflows = new Map(workflows.filter(row => row.outputType === 'video')
  .map(({ id, name, uuid, outputType, input_rules }) => [id, { id, name, uuid, outputType, input_rules }]));
const savedTextProviders = new Set(['compatible', 'workbuddy-cn']);

export const supportsSavedTextProvider = provider => savedTextProviders.has(provider);

const invocationByKind = new Map([
  ['llm', new Map([
    ...[...savedTextProviders].map(provider => [provider, 'generate-text']),
    ['chatgpt-plan', 'generate-text'],
    ['workbuddy-http', 'generate-text'], ['codex-subscription', 'generate-text'], ['grok-subscription', 'generate-text'],
  ])],
  ['tts', new Map([
    ['compatible', 'synthesize'], ['volcengine', 'synthesize'], ['autodl-comfyui', 'autodl-speech'],
  ])],
  ['asr', new Map([['compatible', 'transcribe'], ['volcengine', 'transcribe']])],
  ['search', new Map([['tavily', 'search']])],
  ['video', new Map([['autodl-comfyui', 'video-workflow']])],
]);

export function modelServiceInvocation(kind, provider) {
  return invocationByKind.get(kind)?.get(provider) ?? null;
}

export function withModelServiceInvocation(row) {
  const invocation = modelServiceInvocation(row.kind, row.provider);
  if (invocation !== 'video-workflow') return { ...row, invocation };
  const workflow = videoWorkflows.get(row.model);
  return workflow ? { ...row, invocation, workflow } : { ...row, invocation: null };
}

export function sharedApiModelRows(services, kind, allowed) {
  const rows = [];
  for (const service of services) {
    const { id, kind: category, name, provider, model, configured, catalogProvider, connectionId, connectionName, modelLabel } = service;
    if (!id || provider === 'model-native' || category !== kind || !allowed(kind, 'api:' + id)) continue;
    const { invocation, workflow } = withModelServiceInvocation(service);
    rows.push({ id, kind, name, provider, model, configured: configured === true,
      ...(catalogProvider ? { catalogProvider, connectionId, connectionName, modelLabel } : {}),
      ...(workflow ? { workflow } : {}),
      invocation, callable: invocation !== null });
  }
  return rows;
}
