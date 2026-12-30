import workflows from '../../../../packages/autodl-workflows/catalog.json' with {type:'json'};
import {isDedicatedArkModel} from '../../../../packages/desktop-voice-service/src/ark-specialized.mjs';

const videoWorkflows = new Map(workflows.filter(row => row.outputType === 'video')
  .map(({ id, name, uuid, outputType, input_rules }) => [id, { id, name, uuid, outputType, input_rules }]));
const savedTextProviders = new Set(['compatible', 'volcengine', 'workbuddy-cn']);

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
  if (row.provider === 'volcengine' && row.arkOperation) {
    return { ...row, invocation: row.configured && !row.catalogReference ? 'invoke-ark' : null };
  }
  if (row.provider === 'volcengine' && row.kind === 'llm' && (!row.model || isDedicatedArkModel(row.model))) {
    return { ...row, invocation: null };
  }
  // The connection owns a chat endpoint. A catalog entry is not a speech or media endpoint.
  if (row.catalogProvider === 'compatible' && (row.kind !== 'llm' || !row.configured || row.catalogReference)) {
    return { ...row, invocation: null };
  }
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
    if (catalogProvider === 'compatible' && connectionId && connectionId !== id && !allowed(kind, 'api:' + connectionId)) continue;
    // The generic sharing protocol has no task receipts, media or vector schema.
    // Do not offer a dedicated model as a shortcut to a different operation.
    if (service.arkOperation) continue;
    const { invocation, workflow } = withModelServiceInvocation(service);
    rows.push({ id, kind, name, provider, model, configured: configured === true,
      ...(catalogProvider ? { catalogProvider, connectionId, connectionName, modelLabel } : {}),
      ...(service.providerAccountId ? { providerAccountId:service.providerAccountId,providerAccountName:service.providerAccountName } : {}),
      ...(service.reasoningLevels ? {reasoningLevels:service.reasoningLevels} : {}),
      ...(service.catalogReference ? { catalogReference:true } : {}),
      ...(workflow ? { workflow } : {}),
      invocation, callable: invocation !== null });
  }
  return rows;
}
