import { speechProviders, validateProviderEndpoint } from '@rabilink/desktop-voice-service/provider-profiles';
import { modelProviders, validateModelEndpoint } from '@rabilink/desktop-voice-service/model-providers';
import { webSearchProviders } from '@rabilink/desktop-voice-service/web-search-catalog';
import { speechSelectionDefinitions, volcanoCatalog } from '@rabilink/desktop-voice-service/speech-catalog';

import workflows from '../../../packages/autodl-workflows/catalog.json' with {type:'json'};
const generic = { id: 'http-api', label: 'HTTP API', defaults: {} };
const workflowProvider = (outputType,model) => ({id:'autodl-comfyui', label:'AutoDL ComfyUI', workflows:workflows.filter(row=>row.outputType===outputType), defaults:{endpoint:'https://autodl.art',model}});
const providers = {
  llm: modelProviders.map(({ id, label, endpoint, credentialMode }) => ({ id, label, credentialMode, defaults: { endpoint } })),
  asr: speechProviders.asr.filter(provider => provider.id !== 'native').map(provider=>provider.id==='volcengine'
    ? {...provider, modes:volcanoCatalog.asr.modes, defaults:{...provider.defaults,recognitionMode:speechSelectionDefinitions.asrRecognitionMode.default}}
    : provider),
  tts: [...speechProviders.tts, workflowProvider('audio','indextts2-v1')],
  search: webSearchProviders.map(({ id, label, endpoint }) => ({ id, label, defaults: { endpoint }, ...(endpoint ? {} : { credentialMode: 'local' }) })),
  speaker: [generic], image: [generic], video: [generic, workflowProvider('video','minimax_h3_lightx2v_no_pic')],
};

export const assistantServiceKinds = ['llm', 'search', 'asr', 'tts'];
export const modelServiceCatalogKinds = Object.freeze(['llm', 'image', 'video', 'tts', 'asr', 'speaker']);
export const modelServiceCatalogLimit = 256;
export const defaultModelServiceId = kind => `saved-${kind}`;
export const modelServiceCredentialKey = id => `model-service:${id}`;
export const modelServiceIdField = kind => `${kind}ServiceId`;

export function modelServiceDefinitions() { return structuredClone(providers); }

export function legacyModelServices(settings, hasSearchKey = false) {
  const rows = [];
  for (const kind of assistantServiceKinds) {
    const provider = kind === 'llm' ? settings.llmProvider : kind === 'asr' ? settings.asrMode : kind === 'tts' ? settings.ttsProvider : settings.webSearchProvider;
    const definition = providers[kind].find(item => item.id === provider);
    const model = settings[`${kind}Model`] || '';
    if (!definition || kind !== 'search' && !model) continue;
    rows.push({ id: defaultModelServiceId(kind), kind, provider, name: definition.label,
      endpoint: kind === 'search' ? definition.defaults.endpoint || '' : settings[`${kind}Endpoint`], model,
      ...(kind === 'asr' ? { resourceId: settings.asrResourceId, recognitionMode: settings.asrRecognitionMode } : {}),
      ...(kind === 'tts' ? { resourceId: settings.ttsResourceId, voice: settings.ttsVoice } : {}),
    });
  }
  for (const kind of ['llm','asr','tts']) {
    const active = rows.find(row => row.kind === kind)?.provider;
    const profiles = kind === 'llm' ? settings.llmProfiles : settings.speechProfiles?.[kind];
    for (const definition of providers[kind]) {
      const saved=profiles?.[definition.id];
      if (definition.id === active || !saved?.endpoint || !saved.model) continue;
      rows.push({id:`${defaultModelServiceId(kind)}-${definition.id}`,kind,provider:definition.id,name:definition.label,endpoint:saved.endpoint,model:saved.model,
        ...(kind==='asr'?{resourceId:saved.resourceId,recognitionMode:saved.asrRecognitionMode||speechSelectionDefinitions.asrRecognitionMode.default}:{}),
        ...(kind==='tts'?{resourceId:saved.resourceId,voice:saved.voice}:{})});
    }
  }
  if (hasSearchKey && settings.webSearchProvider !== 'tavily') {
    const definition = providers.search.find(item => item.id === 'tavily');
    rows.push({id:'saved-search-tavily',kind:'search',provider:definition.id,name:definition.label,endpoint:definition.defaults.endpoint,model:''});
  }
  return rows;
}

function field(request, name, max, required = false) {
  const value = request[name] ?? '';
  if (typeof value !== 'string' || value.length > max || /[\x00-\x1f\x7f]/.test(value) || required && !value.trim()) throw Error('MODEL_SERVICE_INVALID');
  return value.trim();
}

function manualModels(items) {
  if (!Array.isArray(items) || items.length > modelServiceCatalogLimit) throw Error('MODEL_SERVICE_INVALID');
  const catalog = new Map();
  for (const item of items) {
    if (!item || typeof item !== 'object' || Array.isArray(item) ||
        Object.keys(item).some(key => !['kind', 'model', 'modelLabel'].includes(key)) ||
        !modelServiceCatalogKinds.includes(item.kind) ||
        (item.modelLabel !== undefined && typeof item.modelLabel !== 'string')) throw Error('MODEL_SERVICE_INVALID');
    const kind = item.kind;
    const model = field(item, 'model', 256, true);
    const modelLabel = field(item, 'modelLabel', 256);
    const key = kind + ':' + model;
    const previous = catalog.get(key);
    if (!previous || (!previous.modelLabel && modelLabel)) {
      catalog.set(key, { kind, model, ...(modelLabel ? { modelLabel } : {}) });
    }
  }
  return [...catalog.values()];
}

export function validateModelService(request, id) {
  if (!request || typeof request !== 'object' || Array.isArray(request)) throw Error('MODEL_SERVICE_INVALID');
  const kind = field(request, 'kind', 20, true);
  const provider = field(request, 'provider', 40, true);
  const definition = Object.hasOwn(providers, kind) && providers[kind].find(item => item.id === provider);
  if (!definition) throw Error('MODEL_SERVICE_PROVIDER_INVALID');
  const name = field(request, 'name', 128, true);
  if (request.credentialProfileId !== undefined) throw Error('MODEL_SERVICE_PROFILE_UNSUPPORTED');
  const configuredEndpoint = field(request, 'endpoint', 2048);
  if (provider === 'autodl-comfyui' && configuredEndpoint && configuredEndpoint.replace(/\/$/, '') !== definition.defaults.endpoint) throw Error('MODEL_SERVICE_ENDPOINT_INVALID');
  const endpoint = provider === 'autodl-comfyui' ? definition.defaults.endpoint : kind === 'search' ? definition.defaults.endpoint || '' : kind === 'llm'
    ? validateModelEndpoint(configuredEndpoint, provider) : validateProviderEndpoint(configuredEndpoint, provider);
  const model = field(request, 'model', 256, kind !== 'search');
  if (provider === 'autodl-comfyui' && !definition.workflows.some(item => item.id === model)) throw Error('MODEL_SERVICE_WORKFLOW_INVALID');
  const row = { id, kind, provider, name, endpoint, model };
  if (request.models !== undefined) {
    if (kind !== 'llm' || provider !== 'compatible') throw Error('MODEL_SERVICE_INVALID');
    row.models = manualModels(request.models);
  }
  const volcSpeech = provider === 'volcengine' && (kind === 'tts' || kind === 'asr');
  if (volcSpeech) row.resourceId = field(request, 'resourceId', 256, true);
  if (kind === 'tts' && provider !== 'autodl-comfyui') row.voice = field(request, 'voice', 256, true);
  if (kind === 'asr' && provider === 'volcengine') {
    row.recognitionMode = field(request, 'recognitionMode', 30, true);
    if (!speechSelectionDefinitions.asrRecognitionMode.enum.includes(row.recognitionMode)) throw Error('MODEL_SERVICE_INVALID');
  }
  if (volcSpeech && !volcanoCatalog[kind].models.some(item=>item.id===model&&item.supported)) throw Error('SPEECH_MODEL_UNSUPPORTED');
  return row;
}

export function serviceSettings(row) {
  if (!row) return {};
  // Workflow TTS requires typed inputs and its own submission/receipt path.
  if (row.kind === 'tts' && row.provider === 'autodl-comfyui') throw Error('MODEL_SERVICE_TTS_WORKFLOW_REQUIRED');
  const { kind, provider, endpoint, model, voice, resourceId, recognitionMode } = row;
  switch (kind) {
    case 'llm': return { llmProvider: provider, llmEndpoint: endpoint, llmModel: model };
    case 'search': return { webSearchProvider: provider };
    case 'asr': return { asrMode: provider, asrEndpoint: endpoint, asrModel: model, asrResourceId: resourceId || '', ...(recognitionMode ? { asrRecognitionMode: recognitionMode } : {}) };
    case 'tts': return { ttsProvider: provider, ttsEndpoint: endpoint, ttsModel: model, ttsVoice: voice, ttsResourceId: resourceId || '' };
    default: return {};
  }
}
