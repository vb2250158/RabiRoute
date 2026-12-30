import { mkdir, readFile, writeFile, rename } from 'node:fs/promises';
import { join } from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { transformWindowsSecret } from '@rabilink/desktop-voice-service/windows-secrets';
import { initialAssistantSettings, patchAssistantSettings, previewAssistantSettings } from '@rabilink/desktop-voice-service/settings';
import { speechCredentialRef } from '@rabilink/desktop-voice-service/provider-profiles';
import { modelCredentialRef } from '@rabilink/desktop-voice-service/model-providers';
import {webSearchCredentialRef} from '@rabilink/desktop-voice-service/web-search-catalog';
import { arkSecret, checkSpeechSelection, indexVolcengineAccounts, officialSpeech, planVolcengineAccount } from './volcengine-accounts.mjs';
import { legacyModelServices, modelServiceCredentialKey, modelServiceDefinitions, validateModelService } from './model-services.mjs';

export async function openSettingsStore(directory, { protect = value => transformWindowsSecret(value, false), unprotect = value => transformWindowsSecret(value, true) } = {}) {
  await mkdir(directory, { recursive: true });
  const path = join(directory, 'settings.json');
  let settings = initialAssistantSettings(), encrypted = {}, services = {}, accounts = {}, serial = Promise.resolve();
  try {
    const document = JSON.parse(await readFile(path, 'utf8'));
    if (document.version !== 1 || !document.encrypted || typeof document.encrypted !== 'object') throw Error('ASSISTANT_SETTINGS_FILE_INVALID');
    settings = initialAssistantSettings({overrides:document.settings}); encrypted = document.encrypted;
    if (document.volcengineAccounts !== undefined) {
      const saved = document.volcengineAccounts;
      if (!saved || typeof saved !== 'object' || Array.isArray(saved)) throw Error('MODEL_SERVICE_STORE_INVALID');
      accounts = saved;
    }
    if (document.modelServices !== undefined) {
      if (!document.modelServices || typeof document.modelServices !== 'object' || Array.isArray(document.modelServices)) throw Error('MODEL_SERVICE_STORE_INVALID');
      services = Object.fromEntries(Object.entries(document.modelServices).map(([id, row]) => [id, validateModelService(row?.kind === 'video' && row.provider === 'autodl-comfyui' && row.model === 'indextts2-v1' ? {...row,kind:'tts'} : row, id)]));
    }
  } catch (error) { if (error.code !== 'ENOENT') throw error; }
  const enqueue = action => { const operation = serial.then(action); serial = operation.catch(() => {}); return operation; };
  const commit = async (nextSettings, nextEncrypted, nextServices = services, assertCurrent = () => {}, nextAccounts = accounts) => {
    const index = await indexAccounts(nextSettings,nextEncrypted,nextServices,nextAccounts);
    const pending = path + '.' + randomUUID() + '.tmp';
    await writeFile(pending, JSON.stringify({ version: 1, settings: nextSettings, encrypted: nextEncrypted,
      ...(Object.keys(nextAccounts).length ? {volcengineAccounts: nextAccounts} : {}),
      ...(Object.keys(nextServices).length ? {modelServices: nextServices} : {}) }, null, 2), { mode: 0o600 });
    assertCurrent();
    await rename(pending, path);
    settings = nextSettings; encrypted = nextEncrypted; services = nextServices; accounts = nextAccounts; volcengine = index;
  };
  const reference = (kind, endpoint, provider) => {
    if(kind==='search')return webSearchCredentialRef(provider);
    if(kind==='realtime')return 'realtime:'+createHash('sha256').update(endpoint).digest('hex');
    if (kind === 'llm') {
      return modelCredentialRef(provider || settings.llmProvider || 'compatible',endpoint);
    }
    return speechCredentialRef(kind, provider || (kind === 'asr' ? settings.asrMode : settings.ttsProvider), endpoint);
  };
  const rawRows = (config = settings, secrets = encrypted, named = services) => [
    ...legacyModelServices(config, Boolean(secrets[webSearchCredentialRef('tavily')])).filter(row => !Object.hasOwn(named, row.id)),
    ...Object.values(named),
  ];
  const rawService = id => Object.hasOwn(services,id) ? services[id] : rawRows().find(row => row.id === id);
  const directKey = (row, secrets = encrypted, named = services) => {
    if (!row || ['workbuddy-cli','model-native','local-whisper'].includes(row.provider)) return undefined;
    return secrets[Object.hasOwn(named,row.id) ? modelServiceCredentialKey(row.id) : reference(row.kind,row.endpoint,row.provider)];
  };
  const indexAccounts = (config,secrets,named,groups) => indexVolcengineAccounts(
    rawRows(config,secrets,named),groups,secrets,row => directKey(row,secrets,named),unprotect);
  let volcengine = await indexAccounts(settings,encrypted,services,accounts);
  const annotate = row => ({...row,...volcengine.members.get(row.id)?.fields});
  const service = (id, kind) => {
    const found = rawService(id) ?? volcengine.connections.get(id);
    return found && (!kind || found.kind === kind) ? structuredClone(annotate(found)) : undefined;
  };
  const encryptedServiceKey = row => {
    if (!row) return undefined;
    const connection = volcengine.connections.get(row.id);
    if (connection) return encrypted[arkSecret(connection.providerAccountId)] ?? directKey(rawService(connection.providerAccountId));
    const account = volcengine.members.get(row.id);
    return directKey(account?.enabled ? rawService(account.id) : row);
  };
  const describeService = row => ({ ...annotate(row), ...(row.models ? { models: structuredClone(row.models) } : {}), configured: Boolean(encryptedServiceKey(row)),
    credentialMode: row.provider === 'workbuddy-cli' ? 'official-login' : ['model-native', 'local-whisper'].includes(row.provider) ? 'local' : 'key' });
  const listServices = () => rawRows().map(describeService);
  const checkedKey = key => {
    if (typeof key !== 'string' || key.length > 8192 || /[\x00-\x1f\x7f]/.test(key) || (key && !key.trim())) throw Error('SPEECH_CREDENTIAL_INVALID');
    return key;
  };
  async function saveProvider(request, assertCurrent) {
    const {id,account,rows} = planVolcengineAccount(request,volcengine,service);
    const next = {...encrypted}, named = {...services};
    const key = checkedKey(request.apiKey ?? ''), separate = checkedKey(request.arkApiKey ?? '');
    if ([key,separate].some(secret=>secret && (account.name===secret || secret.length>=8 && account.name.includes(secret)))) {
      throw Error('MODEL_SERVICE_INVALID');
    }
    const primary = key ? await protect(key) : directKey(rawService(id));
    if (!primary) throw Error('MODEL_SERVICE_KEY_REQUIRED');
    for (const row of rows) {
      const previous = rawService(row.id);
      // Pin the original IDs, selections and DPAPI envelopes when upgrading old connections.
      named[row.id] = validateModelService(row,row.id);
      const slot = modelServiceCredentialKey(row.id);
      if (row.id === id || previous && directKey(previous)) next[slot] = primary;
      if (key && previous && !Object.hasOwn(services,row.id) && directKey(previous)) {
        next[reference(row.kind,row.endpoint,row.provider)] = primary;
      }
    }
    if (Object.keys(named).length > 100 && Object.keys(named).length > Object.keys(services).length) throw Error('MODEL_SERVICE_LIMIT');
    if (separate) next[arkSecret(id)] = await protect(separate);
    else if (request.useSharedArkKey) delete next[arkSecret(id)];
    await commit(settings,next,named,assertCurrent,{...accounts,[id]:account});
    return describeService(service(id));
  }
  return {
    read: () => structuredClone(settings),
    preview: patches => previewAssistantSettings(settings,patches),
    saveBatch: patches => enqueue(async () => { const next=previewAssistantSettings(settings,patches);if(patches.length)await commit(next,encrypted);return structuredClone(next); }),
    save: patch => enqueue(async () => { const next = patchAssistantSettings(settings, patch); await commit(next, encrypted); return structuredClone(next); }),
    modelServices: {
      list: listServices,
      arkConnections: () => [...volcengine.connections.values()].map(describeService),
      providerMembers: id => {
        const group = volcengine.members.get(id);
        return group ? [group.tts,group.asr,...[...volcengine.connections.values()].filter(row => row.providerAccountId === group.id).map(row => row.id)].filter(Boolean) : [];
      },
      retireLegacyWorkBuddyServices: (assertCurrent) => enqueue(async () => {
        const nextServices = Object.fromEntries(Object.entries(services).filter(([, row]) => row.provider !== 'workbuddy-cli'));
        if (Object.keys(nextServices).length !== Object.keys(services).length) {
          await commit(settings, encrypted, nextServices, assertCurrent);
        }
      }),
      definitions: modelServiceDefinitions,
      get: service,
      getSaved: (id, kind) => Object.hasOwn(services, id) ? service(id, kind) : undefined,
      resolve: async id => { const row = service(id); const value = row && encryptedServiceKey(row); return value ? unprotect(value) : undefined; },
      credentialRevision: id => {
        const row = service(id);
        const value = row && encryptedServiceKey(row);
        return value ? createHash('sha256').update(value).digest('hex') : undefined;
      },
      describe: id => { const row = service(id); return row && describeService(row); },
      save: (request, assertCurrent) => enqueue(async () => {
        if (!request || typeof request !== 'object' || Array.isArray(request)) throw Error('MODEL_SERVICE_INVALID');
        if (request.id !== undefined && typeof request.id !== 'string') throw Error('MODEL_SERVICE_INVALID');
        if (request.kind === 'provider') return saveProvider(request,assertCurrent);
        if (request.arkApiKey !== undefined || request.useSharedArkKey !== undefined || volcengine.connections.has(request.id)) throw Error('MODEL_SERVICE_INVALID');
        const previous = request.id ? service(request.id) : undefined;
        if (request.id && !previous) throw Error('MODEL_SERVICE_NOT_FOUND');
        if (!previous && Object.keys(services).length >= 100) throw Error('MODEL_SERVICE_LIMIT');
        const row = validateModelService(request, previous?.id || randomUUID());
        if (previous && previous.kind !== row.kind) throw Error('MODEL_SERVICE_INVALID');
        const account = volcengine.members.get(row.id);
        if (account?.enabled && (!officialSpeech(row) || request.apiKey)) throw Error('MODEL_SERVICE_PROVIDER_CONFIGURATION_REQUIRED');
        checkSpeechSelection(row);
        if (row.models === undefined && previous?.models && previous.provider === row.provider) row.models = previous.models;
        const key = checkedKey(request.apiKey ?? '');
        const next = { ...encrypted };
        const secretId = modelServiceCredentialKey(row.id);
        if (['workbuddy-cli', 'model-native', 'local-whisper'].includes(row.provider)) {
          if (key) throw Error('MODEL_SERVICE_KEY_UNSUPPORTED');
          delete next[secretId];
        } else if (key) next[secretId] = await protect(key);
        else if (previous?.provider === row.provider && (previous.endpoint === row.endpoint || officialSpeech(previous) && officialSpeech(row))) {
          const saved = directKey(previous);
          if (saved) next[secretId] = saved;
        } else if (!account?.enabled) delete next[secretId];
        await commit(settings, next, { ...services, [row.id]: row }, assertCurrent);
        return describeService(row);
      }),
    },
    credentials: {
      async describe(kind, endpoint, provider) {
        if(kind==='llm'&&provider==='workbuddy-cli')return {configured:true,writable:false,mode:'official-login'};
        return { configured: Boolean(encrypted[reference(kind, endpoint, provider)]), writable: true };
      },
      async resolve(kind, endpoint, provider) { const value = encrypted[reference(kind, endpoint, provider)]; return value ? unprotect(value) : undefined; },
      set: (kind, endpoint, key, provider) => {
        if(kind==='llm'&&provider==='workbuddy-cli')throw Error('WORKBUDDY_USES_OFFICIAL_LOGIN');
        const id = reference(kind, endpoint, provider);
        return enqueue(async () => {
        if (typeof key !== 'string' || key.length > 8192 || /[\r\n]/.test(key)) throw Error('SPEECH_CREDENTIAL_INVALID');
        const next = { ...encrypted };
        if (key) next[id] = await protect(key); else delete next[id];
        await commit(settings, next);
        return { configured: Boolean(next[id]), writable: true };
        });
      },
    },
  };
}
