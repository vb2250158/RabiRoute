import {confirmedModels} from './codex-confirmed.mjs';
import {accountNote} from './codex-account-note.mjs';
import {chatGPTPlanServices} from './chatgpt-plan-services.mjs';
import {workBuddyHttpServices} from './workbuddy-http-services.mjs';
import {createModelServiceTransfer} from './model-service-transfer.mjs';
import {codexSubscriptionServices} from './codex-subscription-services.mjs';
import {createCodexSyncRecords} from './codex-sync-records.mjs';
import {createCodexSyncOwner} from './codex-sync-owner.mjs';
import {codexRenewalSchedule} from './codex-renewal-schedule.mjs';
import {createCodexDesktopAutoSwitch} from './codex-desktop-auto-switch.mjs';
import {createDshSubscriptionAccountSource} from './dsh-subscription-import.mjs';
import {grokSubscriptionServices} from './grok-subscription-services.mjs';
import {createQuotaSnapshots} from './quota-snapshots.mjs';
import {createMediaQuotaSettings} from './media-quota-settings.mjs';
import {transformWindowsSecret} from '@rabilink/desktop-voice-service/windows-secrets';
import {hostAsrDictionaryPolicy,hostAsrDictionaryPrompt,hostSpeechDefaultModel,hostSpeechExpressionPolicy,hostSpeechCommand,hostSpeechModelSummary} from './host-speech.mjs';
import {mkdir,readFile,writeFile,rename,copyFile} from 'node:fs/promises';
import {join} from 'node:path';
import {createHash,randomUUID} from 'node:crypto';
import {openAssistantRuntime} from '../../../../apps/desktop-assistant/src/runtime.mjs';
import {snapshotRecentSpeech} from '../../../../packages/assistant-runtime/src/speech-observation.js';
import {openSettingsStore} from '../../../../apps/desktop-assistant/src/settings-store.mjs';
import {createModelUsageStore} from '../../../../apps/desktop-assistant/src/model-usage-store.mjs';
import {createModelCallHistory} from '../../io.rabiroute.manager.video/modelCallStore.mjs';
import {createTrackedChatModel} from './tracked-chat-model.mjs';
import {createOpenCodeGoCatalog,isOpenCodeGoConnection,openCodeGoDisplayRow,readLocalOpenCodeCredential,readOpenCodeGoQuota,withOpenCodeGoSession} from './opencode-go.mjs';
import {compatibleChildOf,compatibleModelRows,createCompatibleCatalog,isDiscoverableCompatibleConnection} from './compatible-model-catalog.mjs';
import {isLocalPeerProxy, readPeerProxyQuota} from './peer-proxy-quota.mjs';
import {miniMaxReferenceModels} from './minimax-model-catalog.mjs';
import {readableWave,runAutodlSpeech} from './autodl-speech.mjs';
import {createVideoModelService} from './video-model-service.mjs';
import {cliModelService,localCliModelOptions} from '../../../../apps/desktop-assistant/src/cli-model-services.mjs';
import {createVolcengineCatalog} from './volcengine-catalog.mjs';
import {arkRequest} from './ark-request.mjs';
import {arkReasoningLevels,createChatModel} from '../../../../packages/desktop-voice-service/src/chat-model.mjs';
import {createCodexCliModel} from './codex-cli-model.mjs';
import {discoverLocalCli} from '../../io.rabiroute.manager.video/workbenchCli.mjs';
import {createWorkBuddyDesktopAuthDiscovery, scanWorkBuddyProfiles} from './workbuddy-desktop-auth.mjs';
import { createSubscriptionLogin } from './subscription-login.mjs';
import { startCodexLogin } from './codex-account-login.mjs';
import { startWorkBuddyLogin } from './workbuddy-account-login.mjs';
import {createOwnedWorkBuddyAuthorization} from './workbuddy-owned-auth.mjs';
import {homedir} from 'node:os';
import {assistantServiceKinds,defaultModelServiceId,modelServiceIdField,serviceSettings} from '../../../../apps/desktop-assistant/src/model-services.mjs';
import {createHostEndpointSession} from '../../../../apps/rabi-agent/lib/host-endpoint.mjs';
import {createManagerClient} from '../../../../apps/rabi-agent/lib/manager-client.mjs';
import {asrDictionaryPolicy,createSpeechProviders} from '@rabilink/desktop-voice-service/speech-providers';
import {listProviderModels} from '@rabilink/desktop-voice-service/model-providers';
import {openDesktopDevice} from '@rabilink/desktop-voice-service/node';
import {createRabiOperationTools} from './operation-tools.mjs';
import {modelServiceInvocation,sharedApiModelRows,supportsSavedTextProvider,withModelServiceInvocation} from './shared-model-services.mjs';
import {createSubscriptionModelCatalogCache} from './subscription-model-catalog-cache.mjs';
import {createModelCatalogSnapshots} from './model-catalog-snapshots.mjs';
import {readCatalogWithin} from './catalog-discovery-window.mjs';
import {createResidentWake,normalizeWakeAliases} from '../../../../packages/desktop-voice-service/src/resident-wake.mjs';
import {mobileAsrSampleRate,openMobileAsrStream} from './mobile-asr-stream.mjs';
import {createMobileTts,mobileCustomTtsReady,mobileTtsAudioLimit,mobileTtsTextLimit,renderWav} from './mobile-tts.mjs';
import {initialAssistantSettings} from '@rabilink/desktop-voice-service/settings';
import {recognizeStreamSample} from '@rabilink/desktop-voice-service/speech-sample';
import {createWebSearchService} from '@rabilink/desktop-voice-service/web-search';
import {personaWakeCatalog} from './persona-wake-catalog.mjs';

const hash=value=>createHash('sha256').update(value).digest('hex');
function waitForCompanionWork(work,signal){
  if(signal.aborted)return Promise.resolve(undefined);
  return new Promise((resolve,reject)=>{
    const abort=()=>resolve(undefined);
    signal.addEventListener('abort',abort,{once:true});
    void work.then(resolve,reject).finally(()=>signal.removeEventListener('abort',abort));
  });
}
const payload=result=>{if(!result.ok)throw Object.assign(Error(result.data?.message||'RABI_OPERATION_FAILED'),{receipt:result});return result.data?.data??result.data};
const validSource=value=>['host','custom'].includes(value);
const hostModelRef=(deviceId,modelId)=>'host:'+JSON.stringify([deviceId,modelId]);
const hostModelKinds=['asr','tts','backgroundAsr'];
// Catalog installation aliases and service inference identities are distinct.
const speechUsageIds=Object.freeze({
  'tts-qwen3-0.6b':'local-tts/qwen3-tts-0.6b-base','tts-qwen3-1.7b':'local-tts/qwen3-tts-1.7b-base',
  'tts-cosyvoice3-0.5b':'local-tts/cosyvoice3-0.5b','tts-gpt-sovits':'local-tts/gpt-sovits','tts-indextts2':'local-tts/indextts2',
  'asr-whisper-tiny':'faster-whisper/tiny','asr-whisper-small':'faster-whisper/small','asr-whisper-large-v3-turbo':'faster-whisper/large-v3-turbo',
  'asr-qwen3-0.6b':'qwen3-asr/qwen3-asr-0.6b','asr-qwen3-1.7b':'qwen3-asr/qwen3-asr-1.7b',
  'asr-sensevoice-small':'sensevoice/sensevoice-small','asr-fireredasr2-aed':'fireredasr2/fireredasr2-aed'
});
const defaultBackgroundAsrModel=speechUsageIds['asr-fireredasr2-aed'];
function backgroundAsrModel(value){
  return !value||value==='fireredasr2-aed'||value==='asr-fireredasr2-aed'?defaultBackgroundAsrModel:value;
}
const mobileRequestId=/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;
const mobileObservationValidators=Object.freeze({
  emotion:value=>typeof value==='string'&&/^[a-z][a-z_-]{0,31}$/i.test(value),
  gender:value=>typeof value==='string'&&/^[a-z][a-z_-]{0,31}$/i.test(value),
  age:value=>Number.isFinite(value)&&value>=0,
  language:value=>typeof value==='string'&&/^[a-z]{2,8}(?:-[a-z0-9]{2,8}){0,3}$/i.test(value),
  confidence:value=>Number.isFinite(value),
});

function mobileAsrDetails(observation){
  if(observation===undefined)return undefined;
  if(!observation||typeof observation!=='object'||Array.isArray(observation))throw Error('ASSISTANT_SPEECH_OBSERVATION_INVALID');
  const entries=Object.entries(observation);
  for(const [key,value] of entries){
    if(!Object.hasOwn(mobileObservationValidators,key)||!mobileObservationValidators[key](value))throw Error('ASSISTANT_SPEECH_OBSERVATION_INVALID');
  }
  return entries.length?{kind:'asr',result:Object.fromEntries(entries)}:undefined;
}
function mobileProviderObservation(values){
  const observation={};
  for(const [key,validate] of Object.entries(mobileObservationValidators)){
    const raw=values?.[key];
    const value=(key==='age'||key==='confidence')&&typeof raw==='string'&&/^\d+(?:\.\d+)?$/.test(raw.trim())?Number(raw):raw;
    if(validate(value))observation[key]=value;
  }
  return Object.keys(observation).length?observation:undefined;
}
export async function createVoiceAssistantOwner({identity,stateRoot,speech,publish,publishDesktopPresentation,publishCompanionPlayback,prepareCompanionContext,wakeCompanion,readWakeCompanionContext,wakePersonaAliases,activeCompanionRole,prepareCompanionExit,signal,hostOptions={},clientFactory,deviceFactory,runtimeEntry,recognitionSampleUrl,createModel,modelCatalog=listProviderModels,customProviderFactory=createSpeechProviders,managerEndpoint,sendAgent,readOnly=()=>false,codexDesktop}){
  const directory=join(stateRoot,'data','voice-assistant');await mkdir(directory,{recursive:true});
  let profile={personaId:'',asrSource:'host',ttsSource:'host',mobileLocalFallback:true},closed=false,runtime,opening,client,clientOpening,profileRevision=0,lastHostError=null;
  let profileSwap;
  let lastPresentationStartedAt=0;
  const profilePath=join(directory,'host-profile.json');
  try{profile={...profile,...JSON.parse(await readFile(profilePath,'utf8'))}}catch(error){if(error.code!=='ENOENT')throw Error('ASSISTANT_HOST_PROFILE_INVALID')}
  delete profile.wakeEnabled; // Older profiles saved a separate PC wake switch.
  if(!validSource(profile.asrSource)||!validSource(profile.ttsSource))throw Error('ASSISTANT_HOST_PROFILE_INVALID');
  try{hostOptions={...JSON.parse(await readFile(join(directory,'host-options.json'),'utf8')),...hostOptions}}catch(error){if(error.code!=='ENOENT')throw Error('ASSISTANT_HOST_OPTIONS_INVALID')}
  if(hostOptions.workbuddyDshHome&&process.platform==='win32'){
    const workbuddyCli=await createWorkBuddyDesktopAuthDiscovery({dshHome:hostOptions.workbuddyDshHome})();
    hostOptions={...hostOptions,workbuddyCli};
  }else if(!hostOptions.workbuddyCli?.node&&!hostOptions.workbuddyCli?.entry&&!process.env.ASSISTANT_WORKBUDDY_NODE&&!process.env.ASSISTANT_WORKBUDDY_CLI){
    const desktop=await createWorkBuddyDesktopAuthDiscovery()();
    hostOptions={...hostOptions,workbuddyCli:desktop??{async resolveLauncher(){
      const command=await discoverLocalCli('workbuddy');
      if(!command)throw Error('WORKBUDDY_CLI_NOT_INSTALLED');
      return command;
    }}};
  }
  const connectionDirectory=join(directory,'connection');await mkdir(connectionDirectory,{recursive:true});
  const modelUsageStore=createModelUsageStore(join(connectionDirectory,'model-usage.sqlite'));
  const callHistory=createModelCallHistory(stateRoot,()=>publish('voice_assistant_model_usage_failed',{code:'MODEL_CALL_HISTORY_WRITE_FAILED'}));
  const callDetails=(source,kind,row,extra={})=>{
    let device='';
    try { device=new URL(row?.endpoint).hostname; } catch { /* CLI or a built-in model has no provider URL. */ }
    return {source,kind,model:row?.model||row?.id,provider:row?.provider,connection:row?.connectionName||row?.name,device,...extra};
  };
  function recordUsage(row,usage={}) {
    if(!row||closed||readOnly())return;
    try { modelUsageStore.record(row,usage); }
    catch { publish('voice_assistant_model_usage_failed',{code:'MODEL_USAGE_WRITE_FAILED'}); }
  }
  // Preserve the first installed connection profile; only conversation context is persona-scoped.
  for(const source of [join(directory,'sessions',hash('default'),'settings.json'),join(directory,'sessions',hash(profile.personaId||'default'),'settings.json')]){
    try{await copyFile(source,join(connectionDirectory,'settings.json'),1);break}catch(error){if(error.code==='EEXIST')break;if(error.code!=='ENOENT')throw error}
  }
  const assertCurrent=()=>{if(closed)throw Error('ASSISTANT_CLOSED');signal.throwIfAborted()};
  const assertWritable=()=>{assertCurrent();if(readOnly())throw Error('ASSISTANT_READ_ONLY')};
  let settingsOpening;
  const connectionSettings=()=>settingsOpening??=openSettingsStore(connectionDirectory).then(async settings=>{
    const previous=settings.modelServices.get(profile.llmServiceId||defaultModelServiceId('llm'),'llm');
    const replacement=previous?.provider==='workbuddy-cli'&&cliModelService('cli:workbuddy:'+previous.model);
    if(!readOnly()){
      for(const row of settings.modelServices.list()){
        if(row.provider!=='workbuddy-cli')continue;
        const canonical=cliModelService('cli:workbuddy:'+row.model);
        if(canonical)modelUsageStore.move(row,canonical);
      }
    }
    if(replacement){
      const next={...profile,llmServiceId:replacement.id};
      if(!readOnly())await writeHostProfile(next);
      profile=next;
    }
    if(!readOnly())await settings.modelServices.retireLegacyWorkBuddyServices(assertWritable);
    return settings;
  }).catch(error=>{settingsOpening=undefined;throw error});
  async function writeHostProfile(value){
    const pending=profilePath+'.'+randomUUID()+'.tmp';
    await writeFile(pending,JSON.stringify(value),{mode:0o600});
    assertWritable();
    await rename(pending,profilePath);
  }
  const catalogSnapshots=createModelCatalogSnapshots({file:join(connectionDirectory,'provider-model-catalog-v1.json'),
    canWrite:()=>!closed&&!readOnly()&&!signal?.aborted});
  const openCodeGoCatalog=createOpenCodeGoCatalog({signal,snapshots:catalogSnapshots});
  const compatibleCatalog=createCompatibleCatalog({signal});
  const volcengineCatalog=createVolcengineCatalog({signal});
  function volcengineCatalogs(services) {
    const rows=volcengineCatalog.snapshot(services);
    return rows.length ? {volcengineCatalogs:rows} : {};
  }
  const catalogTimeout = source => () => publish('voice_assistant_model_catalog_timeout', { source });
  async function listOpenCodeGoModels(modelServices, forDisplay = false) {
    const connections=modelServices.list().filter(row=>isOpenCodeGoConnection(row));
    const displayWindow=forDisplay ? { onTimeout: catalogTimeout('opencode-go') } : undefined;
    // 本机 OpenCode 客户端可能已登录，而 RabiRoute 的该连接并未单独保存密钥；
    // 回落到那份既有凭据，避免明明能用却只显示一个模型。只读使用，不写回配置。
    const catalogs=await Promise.all(connections.map(row=>openCodeGoCatalog.models(
      row,async()=>{
        const saved=await modelServices.resolve(row.id).catch(()=>undefined);
        if (typeof saved==='string' && saved.trim()) return saved;
        return row.configured ? saved : readLocalOpenCodeCredential();
      },displayWindow,modelServices.credentialRevision(row.id))));
    return catalogs.flat();
  }
  async function listCompatibleModels(modelServices, childId, connectionId) {
    const connections=modelServices.list().filter(row=>row.kind==='llm' && row.provider==='compatible'
      && (!connectionId || connectionId===row.id) && (!isOpenCodeGoConnection(row)||row.models?.length) && (!childId || compatibleChildOf(childId,row.id)));
    const catalogs=await Promise.all(connections.map(async row=>{
      if(isOpenCodeGoConnection(row))return compatibleModelRows(row,[]).filter(item=>item.id!==row.id);
      const revision=modelServices.credentialRevision(row.id);
      const references=miniMaxReferenceModels(row);
      const catalogHints=[...row.models??[],...references];
      const discovered=isDiscoverableCompatibleConnection(row)
        ? await compatibleCatalog.models({...row,credentialRevision:revision,catalogHints},()=>modelServices.resolve(row.id)) : [];
      const current=modelServices.get(row.id,'llm');
      if(current?.endpoint!==row.endpoint || current.provider!==row.provider ||
          modelServices.credentialRevision(row.id)!==revision)return [];
      if(!discovered.length&&!current.models?.length&&!references.length)return [];
      const rows=compatibleModelRows({...current,configured:row.configured},discovered,references);
      if(isLocalPeerProxy(current,discovered)) {
        for(const item of rows) if(!item.catalogReference && item.kind==='llm') item.peerProxy=true;
      }
      return rows;
    }));
    return catalogs.flat();
  }
  async function selectedModelService(settings,id,kind){
    const saved=(kind==='llm'?cliModelService(id):undefined)||settings.modelServices.get(id,kind);
    if(saved?.provider==='volcengine' && saved.kind==='llm' && withModelServiceInvocation(saved).invocation!=='generate-text')return undefined;
    if(saved||kind!=='llm')return saved;
    if(id.startsWith('oc-go-'))return (await listOpenCodeGoModels(settings.modelServices)).find(row=>row.id===id);
    if(id.startsWith('cm-')){
      const ark=settings.modelServices.arkConnections().some(row=>compatibleChildOf(id,row.id));
      const models=ark ? await volcengineCatalog.list(settings.modelServices,id) : await listCompatibleModels(settings.modelServices,id);
      return models.find(row=>row.id===id && withModelServiceInvocation(row).invocation==='generate-text');
    }
  }
  const planServices=chatGPTPlanServices();
  const workBuddyDesktop=await createWorkBuddyDesktopAuthDiscovery({dshHome:hostOptions.workbuddyDshHome||process.env.DSH_HOME?.trim()||join(homedir(),'.dsh')})();
  const workBuddyAuthorization=createOwnedWorkBuddyAuthorization({
    scan:scanWorkBuddyProfiles,
    source:async()=>workBuddyDesktop?.desktopCredential(await workBuddyDesktop.resolveLauncher()),
    snapshotFile:process.platform==='win32'&&process.arch==='x64'?join(connectionDirectory,'workbuddy-authorization.json'):undefined,
    protect:value=>transformWindowsSecret(value),unprotect:value=>transformWindowsSecret(value,true),lifecycleSignal:signal,
    assertWritable:()=>!closed&&!readOnly()&&!signal?.aborted,
  });
  const quotaSnapshots=createQuotaSnapshots({file:join(connectionDirectory,'model-quota-previews.json'),
    canWrite:()=>!readOnly()&&!signal?.aborted});
  const mediaQuotas=createMediaQuotaSettings({directory:connectionDirectory,snapshots:quotaSnapshots,signal,readOnly});
  const workBuddyServices=workBuddyHttpServices({lifecycleSignal:signal,resolveDesktopAuthorization:workBuddyAuthorization,snapshots:quotaSnapshots});
  const importAccounts=provider=>createDshSubscriptionAccountSource({provider,dshHome:hostOptions.dshHome,manage:provider==='codex',
    codexDesktop,
    snapshotFile:process.platform==='win32' && process.arch==='x64' ? join(connectionDirectory,provider+'-dsh-authorization.json') : undefined,
    protect:value=>transformWindowsSecret(value),unprotect:value=>transformWindowsSecret(value,true),lifecycleSignal:signal,
    assertWritable:()=>!closed&&!readOnly()&&!signal?.aborted});
  const codexAccounts=importAccounts('codex');
  const codexRenewals=codexRenewalSchedule({source:codexAccounts,signal,readOnly,publish});
  const codexServices=codexSubscriptionServices({confirmed:confirmedModels(connectionDirectory),lifecycleSignal:signal,importedAccounts:codexAccounts,snapshots:quotaSnapshots,catalogSnapshots});
  const syncRecords=createCodexSyncRecords(connectionDirectory);
  const autoSwitch=createCodexDesktopAutoSwitch({file:join(connectionDirectory,'codex-desktop-auto-switch.json'),
    source:codexAccounts,service:codexServices,desktop:codexDesktop,assertWritable,signal,readOnly});
  const grokAccounts=importAccounts('grok');
  const grokServices=grokSubscriptionServices({lifecycleSignal:signal,importedAccounts:grokAccounts,snapshots:quotaSnapshots});
  const subscriptionServices=[['plan-',planServices],['wb-http-',workBuddyServices],['codex-sub-',codexServices],['grok-sub-',grokServices]];
  async function registeredChatModel(id, trialModel) {
    assertWritable();
    const {modelServices}=await connectionSettings();
    assertWritable();
    const subscription=subscriptionServices.find(([prefix])=>id.startsWith(prefix))?.[1];
    if (subscription) {
      const service=trialModel && subscription===codexServices ? await codexServices.batchRow(id,trialModel)
        : subscription===codexServices || subscription===planServices ? await subscription.get(id)
        : (await subscription.list()).find(service=>service.id===id);
      assertWritable();
      if (!service) throw Error('MODEL_SERVICE_LLM_UNAVAILABLE');
      const {modelLabel,accountUsername,...row}=service;
      return {row,subscription};
    }
    const row=await selectedModelService({modelServices},id,'llm');
    const connectionId=row?.connectionId??id;
    const connection=modelServices.get(connectionId,'llm');
    assertWritable();
    if(!row||!supportsSavedTextProvider(row.provider)||!modelServices.describe(connectionId)?.configured
      ||!connection||connection.provider!==row.provider||connection.endpoint!==row.endpoint)throw Error('MODEL_SERVICE_LLM_UNAVAILABLE');
    return {modelServices,row,connection,connectionId};
  }
  function listConfiguredModels(modelServices, kind) {
    return modelServices.list().filter(row => row.provider !== 'workbuddy-cli' && (!kind || row.kind === kind));
  }
  async function discoveredModelRows(modelServices,kind) {
    const [openCode,compatible,ark]=await Promise.all([
      !kind||kind==='llm'?listOpenCodeGoModels(modelServices,true):[],
      listCompatibleModels(modelServices),
      volcengineCatalog.list(modelServices),
    ]);
    const dedicated=new Set(openCode.map(row=>row.connectionId+':'+row.model));
    return [...openCode,...ark.filter(row=>!kind||row.kind===kind),...compatible.filter(row=>(!kind||row.kind===kind) &&
      (row.kind!=='llm'||!dedicated.has(row.connectionId+':'+row.model)))];
  }
  async function catalogModelRows(modelServices, kind) {
    const discovered=await discoveredModelRows(modelServices,kind);
    const expanded=new Set(discovered.map(row=>row.connectionId));
    return [
      ...listConfiguredModels(modelServices,kind).filter(row=>!expanded.has(row.id)),
      ...discovered,
    ];
  }
  const cachedSubscriptionModels = createSubscriptionModelCatalogCache({
    file: join(connectionDirectory, 'subscription-model-catalog-v1.json'),
    excludedProviders: ['codex-subscription'],
    discover: async previousRows => {
      const sources = subscriptionServices.filter(([, service]) => service !== codexServices);
      let complete = true;
      const rows = await Promise.all(sources.map(([prefix, service]) => readCatalogWithin(
        () => service.list(),
        () => {
          complete = false;
          return previousRows.filter(row => row.id.startsWith(prefix));
        },
        { onTimeout: catalogTimeout(prefix.slice(0, -1)) },
      )));
      return { rows: rows.flat(), complete };
    },
    canWrite: () => !closed && !readOnly() && !signal?.aborted,
  });
  const logins = createSubscriptionLogin({ signal, drivers: {
    codex: { start: startCodexLogin, async save(...args) {
      const account = await codexAccounts.saveLogin(...args);
      codexServices.invalidate();
      return account;
    } },
    workbuddy: { start: startWorkBuddyLogin, prepare: workBuddyAuthorization.prepareLogin, async save(...args) {
      const account = await workBuddyAuthorization.saveLogin(...args);
      cachedSubscriptionModels.invalidate();
      return account;
    } },
  } });
  let lastDesktop;
  async function subscriptionCatalog(includeAccountNames = false, progress) {
    const desktop = await scanWorkBuddyProfiles();
    const signature = JSON.stringify(desktop.map(({ id, state }) => [id, state]));
    if (lastDesktop !== undefined && signature !== lastDesktop) cachedSubscriptionModels.invalidate();
    lastDesktop = signature;
    if (progress && desktop.length) progress.workBuddyDesktop = desktop.map(({ region, state }) => ({ region, state }));
    const [other, codex] = await Promise.all([
      cachedSubscriptionModels({includeAccountNames}),
      readCatalogWithin(() => codexServices.displayList(), () => {
        if (progress) progress.pending = true;
        return codexServices.displaySnapshot();
      }, { onTimeout: catalogTimeout('codex-subscription') }),
    ]);
    return [...other, ...codex.map(({accountUsername, ...row}) => includeAccountNames ? {...row, accountUsername} : row)];
  }
  async function savedService(id, kind, abort, authorize) {
    assertWritable();
    authorize();
    abort.throwIfAborted();
    const {modelServices} = await connectionSettings();
    const row = modelServices.get(id, kind);
    const revision = modelServices.credentialRevision(id);
    const fingerprint = JSON.stringify(row);
    const guard = () => {
      assertWritable();
      authorize();
      abort.throwIfAborted();
      if (modelServices.credentialRevision(id) !== revision || JSON.stringify(modelServices.get(id, kind)) !== fingerprint) throw Error('MODEL_SERVICE_CONNECTION_CHANGED');
    };
    guard();
    const credentials = { async resolve(selectedKind, endpoint, provider) {
      guard();
      if (selectedKind !== kind || endpoint !== row?.endpoint || provider !== row?.provider) throw Error('MODEL_SERVICE_CONNECTION_CHANGED');
      const token = await modelServices.resolve(id);
      guard();
      return token;
    } };
    return { row, configured: modelServices.describe(id), guard, credentials };
  }
  const selectedServiceId=(bound,kind)=>['asr','tts'].includes(kind)&&bound[kind+'Source']==='host'?'':bound[modelServiceIdField(kind)]||defaultModelServiceId(kind);
  const supportsResidentCapture=()=>typeof speech.speechRuntimeControl?.setAssistantResident==='function';
  const residentOwner=identity.activationId||identity.managerInstanceId;
  const compute=(deviceId,operation)=>speech.invokeOnComputeTarget?.(deviceId||'',operation) ?? operation();
  let residentFlight=Promise.resolve(), residentState={phase:'disabled'};
  let residentMigration,residentTimer,residentRevision=0,residentFailures=0,modelCheck=0;
  const residentCurrent=revision=>revision===residentRevision&&!closed&&!signal.aborted;
  function scheduleResident(revision,operation,failed){
    if(!residentCurrent(revision))return;
    clearTimeout(residentTimer);
    residentFailures=failed?Math.min(residentFailures+1,5):0;
    residentTimer=setTimeout(()=>{
      residentTimer=undefined;
      if(residentCurrent(revision))void operation().catch(()=>{ /* The owner schedules its next attempt. */ });
    },failed?1000*2**residentFailures:20000);
    residentTimer.unref?.();
  }

  // The background model can be on a different computer from live recognition.
  async function checkResidentModel(settings,explicit,revision){
    const check=++modelCheck;
    let issue;
    try{
      const models=await compute(settings.computeDeviceId,()=>speech.speechControl.models(assertCurrent));
      const model=models.find(item=>item.capability==='asr'&&item.id===settings.model);
      if(!model)issue=explicit?'missing':'unconfigured';
      else if(!model.enabled||!model.available)issue='unavailable';
    }catch{
      issue='error';
      if(settings.computeDeviceId){
        try{
          const peers=(await speech.computeServers?.())?.peers;
          if(peers?.some(row=>row.deviceId===settings.computeDeviceId&&row.online===false))issue='offline';
        }catch{ /* The directory may itself be unavailable. */ }
      }
    }
    if(check===modelCheck&&residentCurrent(revision)&&residentState.phase==='recording')
      residentState={phase:'recording',...(issue?{issue}:{})};
  }

  const pcCaptureEnabled = settings => settings.voiceEnabled && !settings.mobileInputOnly;
  function applyResidentCapture(enabled,bound=profile,revision=++residentRevision){
    clearTimeout(residentTimer);
    if(readOnly()||!residentCurrent(revision))return Promise.resolve();
    const settings={enabled,ownerId:residentOwner,model:backgroundAsrModel(bound.backgroundAsrModel),computeDeviceId:bound.backgroundAsrDeviceId||''};
    const retry=()=>applyResidentCapture(enabled,bound,revision);
    const result=residentFlight.then(async()=>{
      if(!residentCurrent(revision))return;
      try{
        assertWritable();
        if(!supportsResidentCapture())return;
        // configure_assistant is idempotent for the same model and PC. It restores
        // the existing selection after an engine restart without opening a page.
        if(!enabled||residentState.phase==='disabled')residentState={phase:enabled?'starting':'stopping'};
        await speech.speechRuntimeControl.setAssistantResident(settings,signal,assertWritable);
        if(!residentCurrent(revision))return;
        if(!enabled||residentState.phase!=='recording')residentState={phase:enabled?'recording':'disabled'};
        residentFailures=0;
        if(enabled){
          scheduleResident(revision,retry,false);
          void checkResidentModel(settings,Boolean(bound.backgroundAsrModel),revision);
          if(wakePublished)armWake();
        }
      }catch(error){
        if(residentCurrent(revision)){
          residentState={phase:'error',issue:/microphone|麦克风|audio device/i.test(error.message)?'capture':'error',
            message:error.message||'ASSISTANT_BACKGROUND_CAPTURE_FAILED'};
          scheduleResident(revision,retry,true);
        }
        throw error;
      }
    });
    residentFlight=result.catch(()=>{});
    return result;
  }

  async function restoreResident(revision){
    try{
      await speech.whenReady?.();
      if(!residentCurrent(revision))return;
      assertCurrent();
      if(supportsResidentCapture()&&!readOnly()){
        await prepareResidentPreference();
        const settings=await connectionSettings();
        if(!residentCurrent(revision))return;
        wakePublished=true;
        await applyResidentCapture(pcCaptureEnabled(settings.read()),profile,revision);
      }
      if(!residentCurrent(revision))return;
      wakePublished=true;
      armWake();
    }catch(error){
      if(!residentCurrent(revision))return;
      if(!residentTimer){
        residentState={phase:'error',issue:'error',message:error.message};
        scheduleResident(revision,()=>restoreResident(revision),true);
      }
    }
  }

  async function migrateResidentPreference(settings) {
    if(!supportsResidentCapture()||readOnly()||settings.read().hostResidentVoiceConfigured)return;
    let enabled=false;
    if(settings.read().voiceEnabled){
      // An unreachable engine gives no evidence that the user turned capture off.
      await speech.speechRuntimeControl.ensureReady?.(assertWritable);
      enabled=(await speech.speechControl.microphoneStatus(assertWritable)).config.streamingEnabled===true;
    }
    assertWritable();
    await settings.save({voiceEnabled:enabled,hostResidentVoiceConfigured:true});
  }
  function prepareResidentPreference() {
    if(!supportsResidentCapture()||readOnly())return Promise.resolve();
    return residentMigration??=connectionSettings().then(migrateResidentPreference).catch(error=>{
      residentMigration=undefined;
      throw error;
    });
  }
  async function manager(){
    assertCurrent();if(client)return client;if(clientOpening)return clientOpening;
    clientOpening=(async()=>{
      const session=clientFactory?undefined:managerEndpoint?{async ensure(){
        const captured=managerEndpoint();
        if(captured.applicationGenerationId!==identity.applicationGenerationId||captured.managerInstanceId!==identity.managerInstanceId)throw Error('ASSISTANT_MANAGER_IDENTITY_CHANGED');
        const response=await fetch(new URL('/meta',captured.managerUrl),{signal,redirect:'error'});if(!response.ok)throw Error('ASSISTANT_MANAGER_UNAVAILABLE');
        const raw=await response.json(),meta=raw.code===0?raw.data:raw;assertCurrent();
        if(meta.applicationGenerationId!==captured.applicationGenerationId||meta.managerInstanceId!==captured.managerInstanceId)throw Error('ASSISTANT_MANAGER_IDENTITY_CHANGED');
        return {managerUrl:captured.managerUrl,meta};
      }}:createHostEndpointSession();
      if(session){const ensure=session.ensure;session.ensure=async options=>{const endpoint=await ensure(options);if(endpoint.meta.applicationGenerationId!==identity.applicationGenerationId||endpoint.meta.managerInstanceId!==identity.managerInstanceId)throw Error('ASSISTANT_MANAGER_IDENTITY_CHANGED');return endpoint}}
      const endpoint=await session?.ensure({diagnostic:true});
      if(endpoint&&(endpoint.meta.applicationGenerationId!==identity.applicationGenerationId||endpoint.meta.managerInstanceId!==identity.managerInstanceId))throw Error('ASSISTANT_MANAGER_IDENTITY_CHANGED');
      const next=clientFactory?await clientFactory():createManagerClient({managerUrl:endpoint.managerUrl,endpointSession:session,localHost:true});
      if(closed){await next.close();throw Error('ASSISTANT_CLOSED')}client=next;return next;
    })();try{return await clientOpening}finally{clientOpening=undefined}
  }
  const call=async(operation,input={})=>{
    try{return payload(await (await manager()).operations.call(operation,input,{signal}))}
    catch(error){const receipt=error.receipt,details=error.details||receipt?.bodyJson||error.receipt?.data||{};
      lastHostError={operationId:operation,statusCode:receipt?.statusCode,errorCode:details.errorCode||error.code||'RABI_OPERATION_FAILED',...(typeof details.repair==='string'?{repair:details.repair.slice(0,1200)}:{})};
      throw Object.assign(Error(operation.includes('personas.resources.reference')?'ASSISTANT_PERSONA_READ_FAILED':'ASSISTANT_HOST_OPERATION_FAILED'),{details:lastHostError});
    }
  };
  // The lobby needs the last directory, not a fresh cross-computer discovery for every frame.
  // A pending directory read is shared. Only display data uses this cache. Commands validate afresh.
  function directoryPreview(load){
    let pending,latest,refreshAfter=0;
    return async()=>{
      if(!pending&&Date.now()>=refreshAfter){
        pending=Promise.resolve().then(load).then(rows=>{
          assertCurrent();
          latest=rows;
        }).catch(()=>{ latest=[]; }).finally(()=>{
          pending=undefined;
          refreshAfter=Date.now()+5000;
        });
      }
      if(latest===undefined&&pending){
        let timer;
        try{
          await Promise.race([pending,new Promise(resolve=>{timer=setTimeout(resolve,200);})]);
        }finally{clearTimeout(timer);}
      }
      assertCurrent();
      return latest??[];
    };
  }
  const peoplePreview=directoryPreview(personas);
  const computersPreview=directoryPreview(async()=>(await speech.computeServers?.())?.peers??[]);
  async function personas(){
    const rows=[],seen=new Set();let cursor;
    do{const result=await call('manager.roles.list',{query:{...(cursor?{cursor}:{}),limit:200}});rows.push(...(Array.isArray(result)?result:result.roles||result.personas||[]));cursor=result.nextCursor;if(cursor&&seen.has(cursor))throw Error('ASSISTANT_PERSONA_CATALOG_INVALID');seen.add(cursor)}while(cursor);
    return rows.filter(item=>!item.archivedAt).map(item=>({id:item.roleId||item.personaId||item.id,label:item.title||item.name||item.roleId||item.personaId||item.id})).filter(item=>item.id)
  }
  let arming, wakeError, wakeCatalog, wakeDirty=true, wakeRetiring=false, wakePublished=false;
  let wakeCatalogRevision=0;
  let mobileAsr, mobileBatch;
  async function stopMobileAsr(){
    const lease=mobileAsr;
    mobileBatch?.abort();
    if(!lease)return;
    try{await lease.cancel()}finally{if(mobileAsr===lease)mobileAsr=undefined}
  }
  const wake = createResidentWake({
    speechRuntime:speech.speechRuntimeControl,
    acquireTarget:(alias,wakeSignal)=>alias===undefined?open():selectWakePersona(alias,wakeSignal),
    assertCurrent:assertWritable,
    canStart:target=>target.conversation.mode==='duplex'||!target.hostSources.asrIssue&&!target.hostSources.ttsIssue,
    shouldUseFallback:target=>target.conversation.mode!=='duplex'&&target.hostSources.asrSource==='custom',
    hasResidentCapture:()=>residentState.phase==='recording',
    onWakeStart:(target,wakeSignal)=>target.beginCompanionWake(wakeSignal),
  });
  function wakeCaptureBusy() {
    return Boolean(mobileAsr || ['starting','running'].includes(runtime?.host.captureState().phase));
  }
  async function selectWakePersona(alias,wakeSignal) {
    if(profileCommandBusy||wakeCaptureBusy()||wakeDirty)return;
    const personaId=wakeCatalog?.owner(alias);
    if(!personaId)return;
    const allowed=()=>{const active=activeCompanionRole?.();return !active||active===personaId};
    if(!allowed())return;
    const guard=()=>{
      assertWritable();wakeSignal.throwIfAborted();
      if(!allowed()||wakeCaptureBusy()||wakeDirty)throw Error('ASSISTANT_WAKE_PERSONA_LOCKED');
    };
    profileCommandBusy=true;
    try{
      const current=await open();
      guard();
      if(!current.host.voiceEnabled())return;
      if(profile.personaId===personaId)return current;
      await saveHostProfile(current,{personaId},{forVoice:true,preserveWake:true,admit:guard});
      guard();
      return open();
    }finally{profileCommandBusy=false;}
  }
  function refreshWakePersonas() {
    wakeDirty=true;wakeCatalogRevision++;
    queueMicrotask(armWake);
  }
  function armWake() {
    if (!wakePublished || closed || !wakeDirty ||
      readOnly() || wakeRetiring || wakeCaptureBusy() || profileCommandBusy || arming) return;
    const revision = wakeCatalogRevision;
    arming = (async () => {
      await residentFlight;
      // The Speech service port can reject property access while its owner changes.
      if (typeof speech.speechRuntimeControl?.openAssistantWake !== 'function') return;
      if (!pcCaptureEnabled((await connectionSettings()).read())) return;
      let rows;
      if(wakePersonaAliases)rows=await wakePersonaAliases();
      else if(profile.personaId){
        const role=await call('manager.roles.detail',{pathParams:{roleId:profile.personaId}});
        rows=[{personaId:profile.personaId,aliases:role.config?.speechTriggerKeywords??role.personaConfig?.speechTriggerKeywords}];
      }else rows=[];
      assertWritable();
      if (revision!==wakeCatalogRevision || wakeRetiring || wakeCaptureBusy() || profileCommandBusy) return;
      const catalogue=personaWakeCatalog(rows);
      await wake.stop();
      if (revision!==wakeCatalogRevision || wakeRetiring || wakeCaptureBusy() || profileCommandBusy) return;
      wakeCatalog=catalogue;wakeDirty=false;wakeError=null;
      if(!catalogue.aliases.length){
        wakeError=catalogue.conflicts?'ASSISTANT_WAKE_ALIAS_AMBIGUOUS':'ASSISTANT_WAKE_ALIASES_REQUIRED';
        return;
      }
      wake.arm(catalogue.aliases);
    })().catch(error => {
      if (revision===wakeCatalogRevision && !closed) {
        wakeDirty=error?.status===409;
        wakeError = error.message || 'ASSISTANT_WAKE_CONFIGURATION_REQUIRED';
      }
    }).finally(() => { arming = undefined; if(revision!==wakeCatalogRevision)armWake(); });
  }
  function wakeSnapshot() {
    return {...wake.snapshot(), ...(arming?{phase:'starting'}:{}),
      ...(wakeError?{phase:'unavailable',error:wakeError}:{}),
      ...(wakeCatalog?.conflicts?{conflictingAliases:wakeCatalog.conflicts}:{})};
  }
  async function retireWake() {
    wakeRetiring=true;
    try{
      await wake.stop();
      await arming;
      wakeCatalog=undefined;
      wakeDirty=true;
      wakeError=null;
    }finally{wakeRetiring=false;}
  }
  async function open(){
    assertCurrent();if(runtime)return runtime;if(opening)return opening;
    opening=(async()=>{
      const settings=await connectionSettings();
      const bound=structuredClone(profile),epoch=profileRevision;
      const role=bound.personaId?await call('manager.personas.resources.reference.read',{pathParams:{roleId:bound.personaId}}):undefined;
      const personaLabel=(await peoplePreview()).find(item=>item.id===bound.personaId)?.label||bound.personaId;
      const service=async deviceId=>{
        let models=[],modelsError,status;
        try{models=await compute(deviceId,()=>speech.speechControl.models())}catch{modelsError='HOST_SPEECH_UNAVAILABLE'}
        try{status=await compute(deviceId,()=>speech.speechControl.status?.())}catch{ /* Catalog may still be usable. */ }
        return {models,modelsError,status};
      };
      const asrService=service(bound.asrDeviceId);
      const ttsService=(bound.asrDeviceId||'')===(bound.ttsDeviceId||'')?asrService:service(bound.ttsDeviceId);
      const [{models,modelsError,status:serviceStatus},{models:ttsModels,modelsError:ttsModelsError,status:ttsStatus}]
        =await Promise.all([asrService,ttsService]);
      const asrModel=bound.asrModel||hostSpeechDefaultModel('asr',models,serviceStatus);
      const readyModel=(catalog,id)=>catalog.some(item=>item.id===id&&item.enabled&&item.available);
      const aliases=normalizeWakeAliases(role?.config?.speechTriggerKeywords ?? role?.personaConfig?.speechTriggerKeywords);
      const wakeAliases=aliases.length<=64?aliases:[];
      async function mobileLocalState(){
        if(!bound.mobileLocalFallback)return {};
        const deadline=AbortSignal.timeout(200);
        try{
          const passiveModel=await speech.speechRuntimeControl?.assistantLocalAsrModel?.(AbortSignal.any([signal,deadline]));
          return passiveModel?{passiveModel,dictionary:null}:{};
        }catch(error){return error===deadline.reason&&!signal.aborted?{passiveAsrStatus:'checking'}:{};}
      }
      const keywordOwner=speech.speechRuntimeControl;
      let keywordProfile, keywordRequest, keywordRetryAfter=0;
      async function mobileWakeSettings(){
        const localState=mobileLocalState();
        if(wakeAliases.length&&keywordOwner&&!keywordProfile&&!keywordRequest&&Date.now()>=keywordRetryAfter){
          const timeout=AbortSignal.any([signal,AbortSignal.timeout(2500)]);
          keywordRequest=Promise.resolve().then(()=>keywordOwner.assistantKeywordProfile?.(wakeAliases,timeout))
            .catch(()=>undefined).then(value=>{
              keywordProfile=value;
              if(!value)keywordRetryAfter=Date.now()+30_000;
            })
            .finally(()=>{keywordRequest=undefined;});
        }
        const [local]=await Promise.all([localState,keywordRequest]);
        return {wakeAliases,...local,
          ...(keywordProfile?{kws:keywordProfile}:{})};
      }
      const asrIssue=bound.asrSource!=='host'?null:modelsError?'无法连接所选识别服务':!asrModel?'未找到可用的识别模型':!readyModel(models,asrModel)?'所选识别模型不可用，请重新选择':null;
      const hostVoice=()=>{
        // The route catalogue may publish the selected persona after the assistant opens.
        const persona=speech.speechControl.personas().find(item=>item.id===bound.personaId);
        const model=bound.ttsModel||hostSpeechDefaultModel('tts',ttsModels,ttsStatus,persona?.defaultModel);
        return {persona,model};
      };
      const hostVoiceSettings=()=>{
        const {persona,model}=hostVoice();
        return {ttsProvider:'compatible',ttsModel:model||'',ttsVoice:persona?.voiceReady?bound.personaId:'',ttsSpeed:persona?.speed||1};
      };
      const ownDirectory=join(directory,'sessions',hash(bound.personaId||'default'));
      // Keep settings and history readable when the first migration needs a service retry.
      await prepareResidentPreference().catch(error=>{
        assertCurrent();
        residentState={phase:'error',issue:'error',message:error.message};
      });
      if(!settings.read().llmModel&&!bound.llmServiceId&&!settings.modelServices.getSaved(defaultModelServiceId('llm'),'llm')){
        const available=await modelCatalog({kind:'llm',provider:'workbuddy-cli',endpoint:'codebuddy://cn',workbuddyCli:hostOptions.workbuddyCli}).catch(()=>[]);
        const selected=available.find(item=>item.id===hostOptions.llmModel)||available.find(item=>item.isDefault);
        await settings.save({llmProvider:'workbuddy-cli',llmEndpoint:'codebuddy://cn',...(selected?{llmModel:selected.id}:{})});
      }
      const activeServices = new Map();
      for (const kind of assistantServiceKinds) {
        const id = selectedServiceId(bound, kind);
        if (!id) continue;
        const row = bound[modelServiceIdField(kind)] ? await selectedModelService(settings,id,kind) : settings.modelServices.getSaved(id,kind);
        if (row) activeServices.set(kind,row);
        else if (bound[modelServiceIdField(kind)]) {
          // A revoked key or an unavailable catalog must not lock the owner out of settings.
          // Keep the binding, with no callable model and no fallback to another provider.
          const account = kind==='llm' && settings.modelServices.arkConnections().find(item=>compatibleChildOf(id,item.id));
          if (!account) throw Error('MODEL_SERVICE_NOT_FOUND');
          activeServices.set(kind,{...account,connectionId:account.id,id,model:'',unavailable:true});
        }
      }
      const serviceOverlay=Object.assign({},...Array.from(activeServices.values(),serviceSettings));
      const tracked=(kind,config)=>{
        const row=(kind==='llm' && config.agentModelService) || activeServices.get(kind) ||
          settings.modelServices.get(selectedServiceId(bound,kind),kind);
        if(kind==='search')return row?.provider===config.webSearchProvider?row:undefined;
        const provider=kind==='llm'?config.provider:kind==='asr'?config.asrMode:config.ttsProvider;
        const endpoint=kind==='llm'?config.endpoint:config[kind+'Endpoint'];
        const model=kind==='llm'?config.model:config[kind+'Model'];
        return row&&row.provider===provider&&row.endpoint===endpoint&&row.model===model?row:undefined;
      };
      function configuredService(kind,endpoint,provider){
        const row=activeServices.get(kind);
        return row&&row.provider===provider&&row.endpoint===endpoint?row:undefined;
      }
      const settingsStore={...settings,
        agentModelCatalog:async childId=>(await volcengineCatalog.list(settings.modelServices,childId))
          .filter(row=>withModelServiceInvocation(row).invocation==='generate-text'),
        credentials:{...settings.credentials,
        async describe(kind,endpoint,provider){
          const row=configuredService(kind,endpoint,provider);
          if (row?.unavailable) return {configured:false,writable:false,mode:'key'};
          if(!row)return settings.credentials.describe(kind,endpoint,provider);
          const description=cliModelService(row.id)?{credentialMode:'official-login'}:settings.modelServices.describe(row.connectionId??row.id);
          return {configured:Boolean(description?.configured||description?.credentialMode==='official-login'),writable:false,mode:description?.credentialMode};
        },
        async resolve(kind,endpoint,provider){
          const row=configuredService(kind,endpoint,provider);
          if (row?.unavailable) throw Error('MODEL_SERVICE_NOT_FOUND');
          if(!row)return settings.credentials.resolve(kind,endpoint,provider);
          if(cliModelService(row.id))return undefined;
          const connectionId=row.connectionId??row.id;
          if(kind==='llm'&&row.provider==='volcengine'&&row.connectionId){
            const current=await selectedModelService(settings,row.id,kind);
            if(!current||current.connectionId!==connectionId||current.model!==row.model||current.arkProtocol!==row.arkProtocol)
              throw Error('MODEL_SERVICE_CONNECTION_CHANGED');
          }
          const latest=settings.modelServices.get(connectionId,kind);
          if(latest?.provider!==row.provider||latest.endpoint!==row.endpoint)throw Error('MODEL_SERVICE_CONNECTION_CHANGED');
          return settings.modelServices.resolve(connectionId);
        },
        set(kind,endpoint,key,provider){
          if(activeServices.has(kind))throw Error('MODEL_SERVICE_CONFIGURATION_REQUIRED');
          return settings.credentials.set(kind,endpoint,key,provider);
        },
      }};
      const overlay=value=>({...value,...serviceOverlay,...(role?{persona:role.document,assistantName:personaLabel}:{}),...(hostOptions.electronExecutable&&!value.electronExecutable?{electronExecutable:hostOptions.electronExecutable}:{}),
        ...(bound.asrSource==='host'?{asrMode:'compatible',asrModel:asrModel||''}:{}),
        ...(bound.ttsSource==='host'?hostVoiceSettings():{}),petId:bound.personaId});
      async function hostRecognize(model, dictionary, audio, abort) {
        if(!model) throw Error('HOST_ASR_MODEL_REQUIRED');
        const prompt = hostAsrDictionaryPrompt(models.find(item=>item.id===model), dictionary);
        abort.throwIfAborted();assertCurrent();
        const form=new FormData();form.set('file',new Blob([audio],{type:'audio/wav'}),'speech.wav');form.set('model',model);
        if (prompt) form.set('prompt',prompt);
        const request=new Request('http://localhost/',{method:'POST',body:form});
        const bytes=Buffer.from(await request.arrayBuffer());
        return callHistory.track(callDetails('voice','asr',{model,provider:'RabiSpeech'},{caller:personaLabel,device:bound.asrDeviceId}),async()=>{
          const result=await compute(bound.asrDeviceId,()=>speech.speechControl.transcribe(request.headers.get('content-type'),bytes,()=>{assertCurrent();abort.throwIfAborted()},abort));
          if(result.status<200||result.status>=300)throw Error('HOST_ASR_FAILED');
          return JSON.parse(Buffer.from(result.body).toString('utf8'));
        },{signal:abort,usage:result=>({audioSeconds:result?.duration})});
      }
      const providerFactory=options=>{
        const provider=customProviderFactory(options);
        const asr=tracked('asr',options.config),tts=tracked('tts',options.config);
        const asrCall=callDetails('voice','asr',asr??{model:options.config.asrModel,provider:options.config.asrMode},{caller:personaLabel});
        const ttsCall=callDetails('voice','tts',tts??{model:options.config.ttsModel,provider:options.config.ttsMode},{caller:personaLabel});
        if(provider.recognize){
          const recognize=provider.recognize.bind(provider);
          provider.recognize=async(...args)=>{
            const result=await callHistory.track(asrCall,()=>recognize(...args),{signal:args[1],usage:value=>({audioSeconds:value?.duration})});
            recordUsage(asr,{audioSeconds:result?.duration});
            return result;
          };
        }
        if(provider.createAsr){
          const createAsr=provider.createAsr.bind(provider);
          provider.createAsr=options=>{
            const stream=createAsr(options),start=stream.start.bind(stream);
            return {...stream,async start(round){const result=await callHistory.track(asrCall,()=>start(round));recordUsage(asr);return result;}};
          };
        }
        if(provider.synthesize){
          const synthesize=provider.synthesize.bind(provider);
          provider.synthesize=async(...args)=>{
            const audio=await callHistory.track(ttsCall,()=>synthesize(...args),{signal:args[1]});
            recordUsage(tts);
            return audio;
          };
        }
        if(provider.openSpeechStream){
          const openSpeech=provider.openSpeechStream.bind(provider);
          provider.openSpeechStream=async options=>{
            const finish=callHistory.start(ttsCall);
            try {
              const stream=await openSpeech(options);
              void stream.finished.then(result=>{const usage={audioSeconds:result?.duration};recordUsage(tts,usage);finish('succeeded',usage);},
                error=>finish(error?.name==='AbortError'?'cancelled':'failed'));
              return stream;
            } catch(error) {finish(error?.name==='AbortError'?'cancelled':'failed');throw error;}
          };
        }
        if(bound.asrSource==='host'){
          delete provider.createAsr;provider.asrFeedback={mode:'utterance',label:'整句转录'};
          provider.recognize=(audio,abort)=>hostRecognize(asrModel,options.config.asrDictionary,audio,abort);
        }
        if(bound.ttsSource==='host'){
          delete provider.openSpeechStream;
          provider.synthesize=async(text,abort,expression,trace={})=>{
            const {persona,model}=hostVoice();
            if(!persona?.voiceReady)throw Error('HOST_PERSONA_VOICE_REQUIRED');
            if(!model)throw Error('HOST_TTS_MODEL_REQUIRED');
            abort.throwIfAborted();assertCurrent();
            const command=hostSpeechCommand({model:ttsModels.find(item=>item.id===model)||{id:model},persona,text,expression,sessionId:runtime?.conversation.getSessionId()});
            const requestId=randomUUID(),notify=(stage,error)=>trace.onRequest?.({requestId,protocol:'rabi-host-speech',stage,parameters:command,...(error?{error}:{})});notify('sent');
            try{return await callHistory.track(callDetails('voice','tts',{model,provider:'RabiSpeech'},{caller:personaLabel,device:bound.ttsDeviceId}),async()=>{
              const result=await compute(bound.ttsDeviceId,()=>speech.speechControl.synthesize(command,()=>{assertCurrent();abort.throwIfAborted()},abort));
              if(result.status<200||result.status>=300)throw Error('HOST_TTS_FAILED');notify('accepted');return new Uint8Array(result.body);
            },{signal:abort});
            }catch(error){notify('failed','HOST_TTS_FAILED');throw error}
          };
        }
        return provider;
      };
      const seen=new Set(),petPending=new Set();
      const ownerStartedAt=lastPresentationStartedAt=Math.max(Date.now(),lastPresentationStartedAt+1);
      let presentationRevision=0,companionPresentation=false,presentationScope;
      let assistantPlaying=false;
      function reportCompanionPlayback(playing){
        if(!bound.personaId||assistantPlaying===playing)return;
        assistantPlaying=playing;
        publishCompanionPlayback?.(bound.personaId,playing);
      }
      let pendingCompanionWake, pendingCompanionExit;
      const companionCurrent=()=>!closed&&epoch===profileRevision&&!signal.aborted&&!readOnly();
      function requestCompanionExit(){
        const current=runtime,sessionId=current.conversation.getSessionId(),requestId=current.conversation.activity().requestId;
        const capture=current.host.captureState();
        if(!companionCurrent()||!requestId||capture.phase!=='running')return {ok:false,mutation:false,error:'COMPANION_EXIT_NOT_ACTIVE'};
        if(!pendingCompanionExit){
          const stop=prepareCompanionExit?.(bound.personaId);
          if(!stop)return {ok:false,mutation:false,error:'COMPANION_EXIT_NOT_ACTIVE'};
          pendingCompanionExit={current,sessionId,requestId,captureGeneration:capture.generation,stop};
        }
        if(pendingCompanionExit.requestId!==requestId)return {ok:false,mutation:false,error:'COMPANION_EXIT_PENDING'};
        return {ok:true,mutation:true,status:'accepted_after_farewell',requestId};
      }
      function finishCompanionExit(requestId){
        const exit=pendingCompanionExit;
        if(!exit||exit.requestId!==requestId)return;
        const {current,sessionId,captureGeneration,stop}=exit;
        const guard=()=>{
          if(!companionCurrent()||runtime!==current||current.conversation.getSessionId()!==sessionId||
             current.host.captureState().generation!==captureGeneration)throw Error('COMPANION_EXIT_TARGET_CHANGED');
        };
        void (async()=>{
          guard();
          await current.host.waitForSpeechIdle(signal);
          guard();
          const receipt=await stop(guard);
          guard();
          wake.captureStopped();
          await current.command({action:'stop'});
          await wake.drainHandoff();
          publish('voice_assistant_companion_exit',{requestId,sessionId,activitySessionId:receipt.sessionId,status:receipt.status,voiceStopped:true});
        })().catch(()=>publish('voice_assistant_companion_exit',{requestId,sessionId,status:'unconfirmed'}))
          .finally(()=>{if(pendingCompanionExit===exit)pendingCompanionExit=undefined;});
      }
      function beginCompanionWake(wakeSignal){
        if(!bound.personaId||!wakeCompanion||!readWakeCompanionContext)return;
        const notBefore=Date.now();
        const work=Promise.resolve().then(()=>wakeCompanion(bound.personaId,()=>{
          wakeSignal.throwIfAborted();
          if(!companionCurrent())throw Error('ASSISTANT_CONTEXT_CHANGED');
        })).catch(()=>undefined);
        pendingCompanionWake={notBefore,work,wakeSignal};
      }
      const emitPet=(data,scope)=>{
        const event={personaId:bound.personaId,ownerId:identity.activationId,ownerStartedAt,revision:++presentationRevision,...data};
        if(publishDesktopPresentation)publishDesktopPresentation(event,scope==='public');
        else if(scope==='public'){
          const {inputPreview,...publicData}=event;
          publish('voice_assistant_presentation',publicData);
        }
      };
      const clearPet=()=>{if(presentationScope)emitPet({clear:true},presentationScope);presentationScope=undefined;};
      const record=value=>{const work=call('manager.desktop-pet.transcripts.append',{pathParams:{roleId:bound.personaId},body:{personaId:bound.personaId,...value}});petPending.add(work);void work.catch(()=>{}).finally(()=>petPending.delete(work))};
      const pet={state:()=>({available:Boolean(bound.personaId),pets:bound.personaId?[{id:bound.personaId,name:bound.personaId}]:[]}),
        present(config,presentation){
          if(!bound.personaId)return;
          reportCompanionPlayback(presentation.speechStatus==='playing');
          const scope=config.petEnabled?'public':companionPresentation&&publishDesktopPresentation?'desktop':undefined;
          if(scope!==presentationScope)clearPet();
          if(!scope)return;
          presentationScope=scope;
          emitPet({...presentation,tts:false},scope);
          const key=presentation.responseId+':'+presentation.playbackId;
          if(config.petEnabled&&presentation.responseId&&presentation.speechStatus==='ended'&&!seen.has(key)){seen.add(key);record({voice:bound.personaId,kind:'tts',id:key,text:presentation.speechText||presentation.text,time:Date.now()})}},
        async dispose(){reportCompanionPlayback(false);clearPet();await Promise.allSettled([...petPending]);seen.clear()}};
      const next=await openAssistantRuntime({directory:ownDirectory,settingsStore,hostOptions,settingsOverlay:overlay,providerFactory,pet,recognitionSampleUrl,
        modeRoleReady:()=>Boolean(bound.personaId&&role?.document?.trim()),
        assertModeCurrent:()=>{assertCurrent();if(epoch!==profileRevision)throw Error('ASSISTANT_CONTEXT_CHANGED')},
        onTurnSettled:finishCompanionExit,
        prepareCompanionContext:bound.personaId&&prepareCompanionContext?({output})=>{
          if(output!=='resident')return;
          const pending=pendingCompanionWake;
          pendingCompanionWake=undefined;
          if(pending)return async()=>{
            const deadline=AbortSignal.any([signal,pending.wakeSignal,AbortSignal.timeout(2500)]);
            const sessionId=await waitForCompanionWork(pending.work,deadline);
            if(!sessionId||!companionCurrent()||deadline.aborted)return;
            return readWakeCompanionContext(bound.personaId,{sessionId,notBefore:pending.notBefore},deadline);
          };
          const read=prepareCompanionContext(bound.personaId);
          return read?()=>companionCurrent()?read():undefined:undefined;
        }:undefined,
        createModel:(options,sessionId)=>createTrackedChatModel(createModel||(options.provider==='codex-cli'?createCodexCliModel:createChatModel),
          withOpenCodeGoSession(options.provider==='volcengine' ? {...options,arkProtocol:tracked('llm',options)?.arkProtocol} : options,()=>sessionId), callHistory,
          callDetails('voice','llm',tracked('llm',options)??options,{caller:personaLabel}),usage=>recordUsage(tracked('llm',options),usage)),
        onSearchUsage:()=>{
          const model=tracked('search',overlay(settings.read()));recordUsage(model,{});
          callHistory.start(callDetails('voice','search',model,{caller:personaLabel}))('succeeded');
        },
        dictionaryPolicy:config=>bound.asrSource==='host'?hostAsrDictionaryPolicy(models.find(item=>item.id===asrModel)):asrDictionaryPolicy(config),
        ...(bound.ttsSource==='host'?{expressionPolicy:config=>hostSpeechExpressionPolicy(ttsModels.find(item=>item.id===config.ttsModel),config)}:{}),
        credentialDescription:(value,kind)=>bound[kind+'Source']==='host'?{configured:true,writable:false,mode:'host-service'}:value,
        onCaptureActivity:wake.captureActivity,
        onCaptureStopped(){pendingCompanionWake=undefined;companionPresentation=false;wake.captureStopped();queueMicrotask(armWake);},
        onSubmitted:(message,config)=>{if(config.petEnabled&&bound.personaId&&message.source==='speech')record({kind:'asr',source:'voice-assistant',id:message.id,text:message.text,time:Date.now()})},
        deviceFactory:options=>{assertWritable();return deviceFactory?deviceFactory(options):openDesktopDevice({...options,runtimeEntry})},capabilities:{host:'rabi',modelConfiguration:true,mobileVoiceSubmit:true,managedModelServices:true},
        discoverTools:async({sessionId})=>{const connection=await manager();if(epoch!==profileRevision)throw Error('ASSISTANT_CONTEXT_CHANGED');return createRabiOperationTools({sdk:connection.operations,personaId:bound.personaId,
          requestCompanionExit:bound.personaId&&prepareCompanionExit?requestCompanionExit:undefined,
          sendAgent:sendAgent?request=>sendAgent(request,sessionId):undefined,assertCurrent:()=>{assertCurrent();if(epoch!==profileRevision)throw Error('ASSISTANT_CONTEXT_CHANGED')}})} });
      if(closed||epoch!==profileRevision){await next.dispose();throw Error('ASSISTANT_CONTEXT_CHANGED')}
      const mobileTts=createMobileTts({conversation:next.delivery,settings:()=>next.speechSettings(),signal,
        assertCurrent(){assertCurrent();if(epoch!==profileRevision)throw Error('ASSISTANT_CONTEXT_CHANGED');},
        ready:async config=>mobileCustomTtsReady(bound.ttsSource,config,await next.speechCredentialDescription(config)),
        createProviders:next.speechProviders,
      });
      const hostModelSummary=[...models.filter(row=>row.capability==='asr'),...ttsModels.filter(row=>row.capability==='tts')].map(hostSpeechModelSummary);
      runtime={...next,mobileWakeSettings,mobileTts,
        unavailableLlm:activeServices.get('llm')?.unavailable===true,
        async dispose(){await mobileTts.dispose();await next.dispose();},
        setCompanionPresentation(enabled){companionPresentation=enabled;},
        beginCompanionWake,
        companionExitPending:()=>Boolean(pendingCompanionExit),
        recognizeMobileLocal:async(audio,abort)=>{
          try{
            if(!bound.mobileLocalFallback)throw Error('MOBILE_LOCAL_ASR_UNAVAILABLE');
            const local=speech.speechRuntimeControl;
            if(typeof local?.transcribeMobileAssistantAudio!=='function')throw Error('MOBILE_LOCAL_ASR_UNAVAILABLE');
            await local.ensureReady?.(()=>{assertCurrent();abort.throwIfAborted()});
            return await local.transcribeMobileAssistantAudio(audio,abort);
          }catch(error){
            abort.throwIfAborted();
            if(error?.message==='MOBILE_LOCAL_ASR_UNAVAILABLE')throw error;
            throw new Error('MOBILE_LOCAL_ASR_UNAVAILABLE',{cause:error});
          }
        },
        get hostSources(){
        const {persona,model}=hostVoice();
        const voiceReady=Boolean(persona?.voiceReady);
        const ttsIssue=bound.ttsSource!=='host'?null:ttsModelsError?'无法连接所选播报服务':!voiceReady?'请选择具备声线的人格，或选择已配置的 API 播报服务':!model?'未找到可用的播报模型':!readyModel(ttsModels,model)?'所选播报模型不可用，请重新选择':null;
        return {...bound,personaLabel,asrModel:asrModel||'',ttsModel:model||'',asrIssue,ttsIssue,voiceReady,models:hostModelSummary,modelsError,identitySource:role?'Rabi 人格正文全文；声线由宿主管理':'自定义人设'};
      }};
      return runtime;
    })();try{return await opening}finally{opening=undefined}
  }
  let profileCommandBusy=false,startingDuplex;
  const serviceFields=assistantServiceKinds.map(modelServiceIdField);
  function assertVoiceReady(current){
    if(current.conversation.mode==='duplex')return;
    if(current.hostSources.asrIssue)throw Error('HOST_ASR_CONFIGURATION_REQUIRED');
    if(current.hostSources.ttsIssue)throw Error('HOST_TTS_CONFIGURATION_REQUIRED');
  }
  async function saveHostProfile(current,patch,{forVoice=false,modelBinding=false,preserveWake=false,admit=()=>{}}={}){
    if(current.conversation.switching||current.conversation.activity().pending)throw Error('ASSISTANT_CONTEXT_BUSY');
    const profileFields=['personaId','asrSource','ttsSource','asrModel','ttsModel','asrDeviceId','ttsDeviceId','backgroundAsrModel','backgroundAsrDeviceId',...(modelBinding?serviceFields:[])];
    for(const [key,value] of Object.entries(patch))if(key==='mobileLocalFallback'?typeof value!=='boolean':!profileFields.includes(key)||typeof value!=='string'||value.length>200&&!(key==='llmServiceId'&&cliModelService(value)))throw Error('ASSISTANT_HOST_PROFILE_INVALID');
    const next={...profile,...patch};
    if(!validSource(next.asrSource)||!validSource(next.ttsSource))throw Error('ASSISTANT_HOST_PROFILE_INVALID');
    if(next.personaId&&!(await personas()).some(item=>item.id===next.personaId))throw Error('ASSISTANT_PERSONA_UNAVAILABLE');
    if(forVoice&&(mobileAsr||['starting','running'].includes(current.host.captureState().phase)))throw Error('ASSISTANT_OTHER_PERSONA_ACTIVE');
    await stopMobileAsr();
    assertWritable();
    admit();
    if(current.conversation.switching||current.conversation.activity().pending)throw Error('ASSISTANT_CONTEXT_BUSY');
    const old=profile, swap=Promise.withResolvers();
    profileSwap=swap.promise;
    profileRevision++;
    try{
      const retirement=preserveWake?undefined:retireWake();
      await current.dispose();runtime=undefined;await retirement;profile=next;
      try{
        const candidate=await open();
        assertWritable();
        if(forVoice)assertVoiceReady(candidate);
        admit();
        await writeHostProfile(profile);
      }catch(error){
        const candidate=runtime;
        runtime=undefined;profile=old;profileRevision++;
        await candidate?.dispose();
        if(!preserveWake)armWake();
        throw error;
      }
      lastHostError=null;
      if (Object.hasOwn(patch,'backgroundAsrModel') || Object.hasOwn(patch,'backgroundAsrDeviceId')) {
        const active=await open();
        await applyResidentCapture(pcCaptureEnabled(active.speechSettings()),next);
      }
      if(!forVoice)armWake();
      return {saved:true,settingsScopeChanged:true};
    }finally{
      profileSwap=undefined;
      swap.resolve();
    }
  }
  async function withModelSelection(operation) {
    if(profileCommandBusy)throw Error('ASSISTANT_CONTEXT_BUSY');
    profileCommandBusy=true;
    try { return await operation(); }
    finally { profileCommandBusy=false; }
  }
  async function modelOptions(kind,group) {
    assertCurrent();
    let apiModels=[];
    if ((group==='host/'||group==='api') && assistantServiceKinds.includes(kind)) {
      const settings=await connectionSettings();
      assertCurrent();
      apiModels=(await catalogModelRows(settings.modelServices,kind))
        .filter(row=>row.catalogProvider!=='compatible'||row.id===row.connectionId||withModelServiceInvocation(row).invocation==='generate-text')
        .map(row=>({value:row.id,title:row.name,subtitle:row.model}));
      if(kind==='llm'&&group==='host/'){
        const inventory=await call('manager.video.workbench.cli-list').catch(()=>undefined);
        let providers=inventory?.providers||[];
        if(hostOptions.workbuddyCli?.desktopAuth){
          const shared=providers.find(row=>row.id==='workbuddy')?.models?.filter(model=>model.desktopAuthorized===true);
          const models=inventory?shared||[]:await modelCatalog({kind:'llm',provider:'workbuddy-cli',endpoint:'codebuddy://cn',workbuddyCli:hostOptions.workbuddyCli}).catch(()=>[]);
          providers=[...providers.filter(row=>row.id!=='workbuddy'),{id:'workbuddy',label:'WorkBuddy CLI',ready:models.length>0,models}];
        }
        assertCurrent();
        return [...localCliModelOptions(providers),...apiModels];
      }
      if (group==='api'||!hostModelKinds.includes(kind)) return apiModels;
    }
    if (!hostModelKinds.includes(kind)||typeof group!=='string'||!group.startsWith('host/')||group.length>205) throw Error('MODEL_SERVICE_NOT_FOUND');
    const deviceId=group.slice(5);
    const capability=kind==='backgroundAsr'?'asr':kind;
    let rows;
    try {
      rows=await compute(deviceId,()=>speech.speechControl.models(assertCurrent));
    } catch(error) {
      assertCurrent();
      if (apiModels.length) return apiModels;
      throw error;
    }
    assertCurrent();
    const deviceModels=rows.filter(row=>row.capability===capability&&row.enabled).map(row=>({
      value:hostModelRef(deviceId,row.id),title:row.name||row.id,subtitle:row.id,props:{disabled:!row.available}
    }));
    return [...deviceModels,...apiModels];
  }
  async function chosenModelOptions(sources,settings) {
    const entries={};
    for(const kind of [...assistantServiceKinds,'backgroundAsr']){
      const apiId=kind==='backgroundAsr'?'':selectedServiceId(profile,kind);
      if(apiId){
        const service=await selectedModelService(settings,apiId,kind);
        entries[kind]={group:'host/',id:service?.id||'',label:service?(cliModelService(apiId)?service.model:service.name):''};
        continue;
      }
      const deviceId=sources[kind+'DeviceId']||'';
      const modelId=kind==='backgroundAsr'?backgroundAsrModel(sources.backgroundAsrModel):sources[kind+'Model']||'';
      entries[kind]={group:'host/'+deviceId,id:modelId?hostModelRef(deviceId,modelId):'',
        label:sources.models.find(row=>row.id===modelId&&row.capability===(kind==='backgroundAsr'?'asr':kind))?.name||modelId};
    }
    return entries;
  }
  async function selectService({kind,id}) {
    return withModelSelection(async()=>{
      if(typeof id!=='string'||id.length>1200)throw Error('MODEL_SERVICE_NOT_FOUND');
      if(id.startsWith('host:')&&hostModelKinds.includes(kind)){
        let target;
        try { target=JSON.parse(id.slice(5)); } catch { throw Error('MODEL_SERVICE_NOT_FOUND'); }
        if(!Array.isArray(target)||target.length!==2||target.some(value=>typeof value!=='string'||value.length>200)||!target[1])throw Error('MODEL_SERVICE_NOT_FOUND');
        const [deviceId,modelId]=target;
        const options=await modelOptions(kind,'host/'+deviceId);
        if(!options.some(row=>row.value===id&&!row.props?.disabled))throw Error('MODEL_SERVICE_NOT_FOUND');
        const current=await open();
        assertWritable();
        return saveHostProfile(current,{[kind+'DeviceId']:deviceId,[kind+'Model']:modelId,...(kind==='backgroundAsr'?{}:{[kind+'Source']:'host'})});
      }
      if(!assistantServiceKinds.includes(kind))throw Error('MODEL_SERVICE_NOT_FOUND');
      const settings=await connectionSettings();
      if(cliModelService(id)){
        if(kind!=='llm'||!(await modelOptions(kind,'host/')).some(row=>row.value===id))throw Error('MODEL_SERVICE_NOT_FOUND');
      }else {
        const row=await selectedModelService(settings,id,kind);
        if(!row||row.provider==='workbuddy-cli')throw Error('MODEL_SERVICE_NOT_FOUND');
      }
      if(id===profile[modelServiceIdField(kind)]&&selectedServiceId(profile,kind)===id&&!(kind==='llm'&&runtime?.unavailableLlm))return {saved:true};
      const current=await open();
      assertWritable();
      return saveHostProfile(current,{[modelServiceIdField(kind)]:id,...(['asr','tts'].includes(kind)?{[kind+'Source']:'custom'}:{})},{modelBinding:true});
    });
  }
  async function startOrConfigure(request,companionGuard){
    if(profileCommandBusy)throw Error('ASSISTANT_CONTEXT_BUSY');
    profileCommandBusy=true;
    let switchedPersona=false;
    let companionRuntime;
    try{
      let current=await open();
      assertWritable();
      companionGuard?.();
      if(request.action==='host-settings')return await saveHostProfile(current,request.patch||{});
      if(request.action==='persona-select'){
        if(request.sessionId!==current.delivery.getSessionId()&&request.sessionId!==current.conversation.getSessionId())throw Error('ASSISTANT_CONTEXT_CHANGED');
        if(typeof request.personaId!=='string'||!request.personaId&&request.custom!==true||request.personaId.length>128)throw Error('ASSISTANT_PERSONA_UNAVAILABLE');
        if(request.personaId===profile.personaId)return {saved:true};
        if(mobileAsr||['starting','running'].includes(current.host.captureState().phase))throw Error('ASSISTANT_OTHER_PERSONA_ACTIVE');
        return await saveHostProfile(current,{personaId:request.personaId});
      }
      if(request.action==='start-for-persona'){
        if(typeof request.personaId!=='string'||!request.personaId||request.personaId.length>128)throw Error('ASSISTANT_PERSONA_UNAVAILABLE');
        if(!current.host.voiceEnabled())throw Error('ASSISTANT_VOICE_DISABLED');
        if(request.personaId!==profile.personaId){
          await saveHostProfile(current,{personaId:request.personaId},{forVoice:true});
          switchedPersona=true;
          current=await open();
          companionGuard?.();
        }
        const active=current.host.captureState();
        if(active.phase==='running'){
          companionRuntime=current;
          current.setCompanionPresentation(true);
          if(active.capture==='listening')return current.host.state();
          return await current.command({action:'resume'});
        }
      }
      assertVoiceReady(current);
      if(request.action==='start-for-persona'){
        companionRuntime=current;
        current.setCompanionPresentation(true);
      }
      companionGuard?.();
      if(current.conversation.mode==='duplex')startingDuplex=current;
      if(await wake.startManual())return current.host.state();
      companionGuard?.();
      return await current.command({action:'start'});
    }catch(error){
      companionRuntime?.setCompanionPresentation(false);
      throw error;
    }finally{
      startingDuplex=undefined;
      profileCommandBusy=false;
      if(switchedPersona)armWake();
    }
  }
  // The original registered delivery target stays addressable while the desktop
  // works in a separate local Agent. A realtime audio channel accepts no text.
  function endpointChats(current) {
    const label=current.hostSources.personaLabel||profile.personaId||'语音助手';
    const describe=(chat,name)=>({chat,id:chat.getSessionId(),name,cwd:directory,updatedAt:chat.contextState().savedAt||null});
    const list=[describe(current.delivery,label)];
    if(current.conversation.mode==='agent')list.push(describe(current.conversation,label+' · Agent'));
    return list;
  }
  function endpointChat(current,sessionId){
    const list=endpointChats(current);
    const item=sessionId===undefined?list[0]:list.find(row=>row.id===sessionId);
    if(!item)throw Error('ASSISTANT_CONTEXT_CHANGED');
    return item;
  }
  return {
    refreshWakePersonas,
    ...createCodexSyncOwner(codexAccounts, syncRecords, codexServices.invalidate, assertWritable, assertCurrent),
    ...createModelServiceTransfer({connectionSettings, assertWritable, withModelSelection,
      linkedCatalog:(services,connection)=>volcengineCatalog.forConnection(services,connection),
      subscriptions:[
      {provider:'codex-subscription', name:'Codex API', accounts:codexAccounts, catalog:codexServices.displayList,
        belongsTo:codexServices.belongsTo, invalidate:codexServices.invalidate},
      {provider:'grok-subscription', name:'Grok API', accounts:grokAccounts, catalog:grokServices.list,
        belongsTo:grokServices.belongsTo, invalidate() { grokServices.invalidate(); cachedSubscriptionModels.invalidate(); }},
    ]}),
    startCompanion: (personaId,guard)=>startOrConfigure({action:'start-for-persona',personaId},guard),
    async observeCompanion(personaId,review,assertReview){
      const current=runtime,epoch=profileRevision;
      const conversationId=current?.conversation.getSessionId();
      const deadline=AbortSignal.any([signal,review.signal,AbortSignal.timeout(Math.max(1,review.expiresAt-Date.now()))]);
      const guard=()=>{
        assertReview();
        deadline.throwIfAborted();
        assertWritable();
        if(!current||runtime!==current||epoch!==profileRevision||profile.personaId!==personaId||current.companionExitPending()||
          !current.host.voiceEnabled()||current.host.captureState().phase!=='running'||
          current.conversation.getSessionId()!==conversationId)throw Error('COMPANION_VOICE_ASSISTANT_UNAVAILABLE');
      };
      guard();
      const result=await waitForCompanionWork(current.conversation.observeCompanion(review,guard),deadline);
      guard();
      return {...result,async present(text,expiresAt,assertReaction){
        guard();assertReaction();
        const playback=AbortSignal.any([deadline,AbortSignal.timeout(Math.max(1,expiresAt-Date.now()))]);
        current.conversation.presentCompanionComment(review.id,text,playback,guard);
      }};
    },
    videoModelService:createVideoModelService(connectionSettings,assertCurrent),
    startCodexRenewals(run,accepting){
      codexRenewals.start(run,accepting);
      autoSwitch.start(run,accepting);
    },
    startWake(){
      clearTimeout(residentTimer);
      residentTimer=undefined;
      void restoreResident(++residentRevision);
    },
    async state(view){
      if(view==='voice'){
        const settings=(await connectionSettings()).read();
        assertCurrent();
        return {settings:{voiceEnabled:settings.voiceEnabled,wakeContextLimit:settings.wakeContextLimit??6},
          capabilities:{sharedVoiceSettings:true}};
      }
      const readState=async revision=>{
        const current=await open(),state=await current.state(view);
        armWake();
        const [people,mobileWake,modelComputers]=await Promise.all([
          peoplePreview(),current.mobileWakeSettings(),computersPreview()
        ]);
        assertCurrent();
        if(runtime!==current||revision!==profileRevision)throw Error('ASSISTANT_CONTEXT_CHANGED');
        if (view === 'mobile') {
          const {asrDictionary, ...settings} = state.settings;
          state.settings = settings;
        }
        assertCurrent();
        const sources=current.hostSources;
      const modelSelections=view==='mobile'?undefined:await chosenModelOptions(sources,await connectionSettings());
        if(runtime!==current||revision!==profileRevision)throw Error('ASSISTANT_CONTEXT_CHANGED');
        return {...state,hostSettings:{...sources,personaLabel:people.find(item=>item.id===sources.personaId)?.label||sources.personaLabel,wake:wakeSnapshot(),lastError:lastHostError,personas:people,
          ...(modelSelections?{modelSelections}:{}),
          ...(supportsResidentCapture()&&view!=='mobile'?{residentTranscription:residentState}:{}),modelComputers,
          mobileAudio:{recognition:current.streamingAsr()?'streaming':'utterance',sampleRate:mobileAsrSampleRate,...mobileWake}},
          capabilities:{...state.capabilities,host:'rabi',tools:true,modelConfiguration:true,sharedVoiceSettings:true,
            mobileTextSubmit:true,mobilePersonaSelection:true,mobileCustomTts:mobileCustomTtsReady(current.hostSources.ttsSource,state.settings,state.credentials?.tts)}};
      };
      for(let retry=0;;retry++){
        await profileSwap;
        const revision=profileRevision;
        try{return await readState(revision)}
        catch(error){if(retry||closed||(revision===profileRevision&&!profileSwap))throw error}
      }
    },
    async codexSubscriptionQuota(requestSignal, preview) {
      assertCurrent();
      const quota = await codexServices.quota(requestSignal, preview);
      assertCurrent();
      return quota;
    },
    async subscriptionLogin(body, authorize, requestSignal) {
      if (process.platform !== 'win32' || process.arch !== 'x64') throw Error('MODEL_SERVICE_SUBSCRIPTION_MANAGEMENT_UNAVAILABLE');
      return logins.update(body, () => { assertWritable(); authorize(); }, requestSignal);
    },
    async workBuddyAccounts(change, authorize) {
      assertCurrent();
      if (!change) return workBuddyAuthorization.roster();
      const roster = await workBuddyAuthorization.update(change.action, change.id, () => { assertWritable(); authorize(); });
      cachedSubscriptionModels.invalidate();
      return roster;
    },
    async codexDesktopAutoSwitch(change, authorize) {
      assertCurrent();
      return autoSwitch.settings(change, authorize);
    },
    async codexDesktopAccount(change, authorize) {
      assertCurrent();
      if (!change) return codexAccounts.desktop.status();
      try {
        const result = await codexAccounts.desktop.switchAccount(change, () => { assertWritable(); authorize(); });
        await autoSwitch.loginChanged(result.currentId);
        return result;
      } finally {
        codexServices.invalidate();
      }
    },
    async codexAccountNote(id, update, authorize) {
      const roster = await codexAccounts.roster();
      authorize();
      assertCurrent();
      if (!roster.accounts.some(a => a.id === id)) throw Error('MODEL_SERVICE_SUBSCRIPTION_ACCOUNT_NOT_FOUND');
      if (update) assertWritable();
      return accountNote(connectionDirectory, id, update);
    },
    async codexSubscriptionAccounts() {
      assertCurrent();
      const roster=await codexAccounts.roster();
      assertCurrent();
      return roster;
    },
    async updateCodexSubscriptionAccount(action, id, authorize) {
      const roster=await codexAccounts.update(action,id,()=>{
        assertWritable();
        authorize();
      });
      codexServices.invalidate();
      return roster;
    },
    async saveMediaQuotaCredentials(input, guard) {
      return withModelSelection(async()=>{
        const check=()=>{assertWritable();guard();};
        check();
        const {modelServices}=await connectionSettings();
        return mediaQuotas.save(modelServices,input,check);
      });
    },
    async peerProxyQuota(id,requestSignal,ports,authorize) {
      assertCurrent();
      const {modelServices}=await connectionSettings();
      const row=modelServices.get(id,'llm');
      if(!row || row.provider!=='compatible')throw Error('MODEL_SERVICE_NOT_FOUND');
      const revision=modelServices.credentialRevision(id);
      const guard=()=>{
        assertCurrent();
        requestSignal?.throwIfAborted();
        authorize('llm','api:'+id);
        const current=modelServices.get(id,'llm');
        if(current?.endpoint!==row.endpoint || current.model!==row.model || modelServices.credentialRevision(id)!==revision)
          throw Error('MODEL_SERVICE_CONNECTION_CHANGED');
      };
      guard();
      const rows=(await listCompatibleModels(modelServices,undefined,id)).filter(item=>item.peerProxy);
      guard();
      if(!rows.some(item=>item.id===id)) return {accounts:[],proxyState:'unknown'};
      const requests=rows.reduce((count,item)=>count+modelUsageStore.read(item).requests,0);
      const abort=AbortSignal.any([signal,requestSignal,AbortSignal.timeout(25000)].filter(Boolean));
      const result=await readPeerProxyQuota({stateRoot,row,ports,signal:abort,guard});
      guard();
      return {...result,requests};
    },
    async modelProviderQuota(provider, connectionId, requestSignal, preview, authorize = () => {}) {
      assertCurrent();
      let quota;
      if (provider === 'grok-subscription') quota = await grokServices.quota(requestSignal, preview);
      else if (provider === 'workbuddy-http') quota = await workBuddyServices.quota(requestSignal, preview);
      else if (provider === 'opencode-go') {
        const {modelServices}=await connectionSettings();
        const connection=modelServices.get(connectionId,'llm');
        if (!isOpenCodeGoConnection(connection)) {
          await quotaSnapshots.clear(['opencode-go',connectionId]);
          throw Error('MODEL_SERVICE_NOT_FOUND');
        }
        const key=await modelServices.resolve(connection.id);
        if (!key) {
          await quotaSnapshots.clear(['opencode-go',connection.id]);
          throw Error('MODEL_SERVICE_LLM_UNAVAILABLE');
        }
        const account=await quotaSnapshots.resolve(['opencode-go',connection.id],key,async()=>({
          buckets:await readOpenCodeGoQuota(key,AbortSignal.any([signal,requestSignal].filter(Boolean))),
        }),{preview,signal:requestSignal});
        quota={accounts:[{number:1,...account}]};
      } else if (provider === 'autodl-comfyui' || provider === 'volcengine') {
        const {modelServices}=await connectionSettings();
        quota=await mediaQuotas.read(modelServices,provider,connectionId,requestSignal,preview,authorize);
      } else throw Error('MODEL_SERVICE_PROVIDER_INVALID');
      assertCurrent();
      return quota;
    },
    async modelServices(view,refreshArk){
      assertCurrent();
      const {modelServices}=await connectionSettings();
      if (view === 'subscriptions') {
        if (refreshArk) volcengineCatalog.refresh(modelServices,refreshArk);
        const progress = {};
        const [subscriptions,discovered]=await Promise.all([
          subscriptionCatalog(false, progress),discoveredModelRows(modelServices),
        ]);
        if (cachedSubscriptionModels.pending() || codexServices.pending()) progress.pending = true;
        const issue = workBuddyServices.catalogIssue();
        if (issue && !subscriptions.some(row => row.provider === 'workbuddy-http')) {
          progress.workBuddyIssue = issue;
          if (!cachedSubscriptionModels.pending()) cachedSubscriptionModels.invalidate();
        }
        return {view,services:[...subscriptions,...discovered].map(withModelServiceInvocation),providers:{},...progress,...volcengineCatalogs(modelServices)};
      }
      const providers=modelServices.definitions();
      providers.llm=providers.llm.filter(row=>row.id!=='workbuddy-cli');
      if (view === 'configured') {
        const services=listConfiguredModels(modelServices).map(row=>isOpenCodeGoConnection(row)?openCodeGoDisplayRow(row):row);
        return {view,services:services.map(withModelServiceInvocation),providers,...volcengineCatalogs(modelServices)};
      }
      const [services,subscriptions]=await Promise.all([catalogModelRows(modelServices),subscriptionCatalog(view==='workbench')]);
      return {services:[...services,...subscriptions].map(withModelServiceInvocation),providers,...volcengineCatalogs(modelServices)};
    },
    async sharedModelServices(kind, allowed) {
      assertCurrent();
      const {modelServices} = await connectionSettings();
      const [models,subscriptions]=await Promise.all([
        catalogModelRows(modelServices, kind), kind==='llm' ? subscriptionCatalog() : [],
      ]);
      assertCurrent();
      return {services:sharedApiModelRows([...models,...subscriptions], kind, allowed)};
    },
    modelOptions,
    async modelUsage({kind,id,deviceId}){
      assertCurrent();
      if(deviceId===undefined){
        const settings=await connectionSettings();
        const row=await selectedModelService(settings,id,kind) ?? (id.startsWith('cm-')
          ? (await volcengineCatalog.list(settings.modelServices,id)).find(v=>v.id===id&&v.kind===kind&&v.arkOperation)
          : undefined);
        if(!row)throw Error('MODEL_SERVICE_NOT_FOUND');
        assertCurrent();
        return {...modelUsageStore.read(row),source:'observed-calls',credits:row.provider==='workbuddy-cli'};
      }
      if(kind==='asr'||kind==='tts'){
        const limit=1000;
        const records=await compute(deviceId,()=>speech.speechControl.records({kind,limit},assertCurrent));
        assertCurrent();
        const modelId=Object.hasOwn(speechUsageIds,id)?speechUsageIds[id]:id;
        const separator=modelId.indexOf('/');
        const rows=records.filter(row=>row.kind===kind&&(row.model===modelId||separator>0
          && row.provider===modelId.slice(0,separator)&&row.model===modelId.slice(separator+1)));
        const audio=rows.filter(row=>typeof row.duration==='number'&&Number.isFinite(row.duration)&&row.duration>0);
        return {requests:rows.length,metrics:audio.length?{audioSeconds:{value:audio.reduce((sum,row)=>sum+row.duration,0),measured:audio.length}}:{},
          source:'speech-records',limited:records.length===limit};
      }
      if(kind==='image'||kind==='video'){
        const value=await call('manager.video.jobs.list',{});
        const rows=(value.jobs||[]).filter(row=>row.model===id&&(row.computeDeviceId||'')===deviceId
          && (row.providerJobId||row.startedAt||row.status==='completed'));
        return {requests:rows.length,metrics:{},source:'manager-media-jobs'};
      }
      return {requests:null,metrics:{},source:'unavailable'};
    },
    checkCodexBatchProxy: codexServices.checkBatchProxy,
    async chatModelServiceRevision(id, trialModel){
      const {modelServices,row,connectionId}=await registeredChatModel(id,trialModel);
      return hash(JSON.stringify([row,modelServices?.credentialRevision(connectionId)]));
    },
    async invokeArkModel(body,requestSignal,authorize){
      const abort=AbortSignal.any([signal,requestSignal,AbortSignal.timeout(150_000)].filter(Boolean));
      const guard=()=>{abort.throwIfAborted();assertWritable();authorize()};
      guard();
      const {modelServices}=await connectionSettings();
      return arkRequest({body,modelServices,catalog:volcengineCatalog,signal:abort,guard,record:recordUsage});
    },
    generateCodexImage(input,signal,authorize){
      return codexServices.generateImage(input,signal,authorize);
    },
    async generateModelServiceText({id,revision,input,parts=[],onPreview,callContext,reasoningEffort,onTool,generationTimeoutMs=150_000,batchStream,trialModel}, requestSignal, authorize=()=>{}){
      authorize();
      // 2026-12-06：48000 字上限挡住早报的上下文包（任务书 + 全部原料 264 KB）。
      // 1M 上下文时代的模型吃得下，瓶颈只是这个随手写的常量。放到 500000。
      if(!Array.isArray(parts)||parts.length>24||typeof input!=='string'||input.length>500000||(!input.trim()&&!parts.length))throw Error('MODEL_SERVICE_LLM_INPUT_INVALID');
      let totalLength=0;
      for(const part of parts){
        const value=part?.type==='image_url' ? part.image_url?.url : part?.type==='video_url' ? part.video_url?.url : part?.type==='input_audio' && part.input_audio?.format==='wav' ? part.input_audio.data : undefined;
        if(typeof value!=='string'||(totalLength+=value.length)>90*1024*1024)throw Error('MODEL_SERVICE_LLM_INPUT_INVALID');
        const pattern=part.type==='image_url' ? /^data:image\/png;base64,[A-Za-z0-9+/]+=*$/ : part.type==='video_url' ? /^data:video\/mp4;base64,[A-Za-z0-9+/]+=*$/ : /^[A-Za-z0-9+/]+=*$/;
        if(!pattern.test(value))throw Error('MODEL_SERVICE_LLM_INPUT_INVALID');
      }
      const {modelServices,row,subscription,connection,connectionId}=await registeredChatModel(id,batchStream ? trialModel : undefined);
      if(reasoningEffort !== undefined) {
        const supported = row.provider==='volcengine'
          ? arkReasoningLevels(row.arkProtocol).includes(reasoningEffort) && (!row.reasoningLevels || row.reasoningLevels.includes(reasoningEffort))
          : subscription===codexServices && ['low','medium','high','xhigh'].includes(reasoningEffort);
        if (!supported) throw Error('MODEL_SERVICE_LLM_INPUT_INVALID');
      }
      const abort=AbortSignal.any([signal,requestSignal].filter(Boolean));
      const credentialRevision=modelServices?.credentialRevision(connectionId);
      const fingerprint=JSON.stringify([row,credentialRevision]);
      if(hash(fingerprint)!==revision)throw Error('MODEL_SERVICE_CONNECTION_CHANGED');
      const details=callDetails(callContext && callContext.source!=='api'?'workbench':'api','llm',row,callContext);
      if(subscription){
        authorize();
        let usage;
        const text=await callHistory.track(details,()=>subscription.generate(id,input,parts,abort,onPreview,sample=>{usage=sample;},reasoningEffort,onTool,generationTimeoutMs,batchStream ? Infinity : undefined,batchStream ? trialModel : undefined),
          {signal:abort,usage:()=>usage});
        authorize();
        return text;
      }
      const connectionFingerprint=JSON.stringify(connection);
      const guard=()=>{
        assertWritable();authorize(connectionId);abort.throwIfAborted();
        if(modelServices.credentialRevision(connectionId)!==credentialRevision || JSON.stringify(modelServices.get(connectionId,'llm'))!==connectionFingerprint)throw Error('MODEL_SERVICE_CONNECTION_CHANGED');
      };
      guard();
      const model=createTrackedChatModel(createModel||createChatModel,withOpenCodeGoSession({provider:row.provider,endpoint:row.endpoint,model:row.model,signal:abort,timeoutMs:generationTimeoutMs,
        ...(row.provider==='volcengine'?{arkProtocol:row.arkProtocol,reasoningEffort}:{}),
        async resolveCredential(endpoint){
          guard();
          if(endpoint!==row.endpoint)throw Error('MODEL_SERVICE_CONNECTION_CHANGED');
          const token=await modelServices.resolve(connectionId);
          guard();
          if(!token)throw Error('MODEL_SERVICE_LLM_UNAVAILABLE');
          return token;
        },
      }),callHistory,details,usage=>recordUsage(row,usage));
      let reply;
      try{
        reply=await model.promptStreaming([{role:'user',content:parts.length?[...(input?[{type:'text',text:input}]:[]),...parts]:input}], { retainHistory:false });
        let text='';
        for(;;){
          const part=await reply.read();
          if(part.done)break;
          text+=part.value;
          // 2026-12-06：24000 字输出上限挡住核验/审稿这类长文本产物（14 条 story × 2 份回执）。
      if(text.length>200000)throw Error('MODEL_SERVICE_LLM_OUTPUT_LIMIT');
          onPreview?.(text);
        }
        guard();
        if(!text.trim())throw Error('MODEL_SERVICE_LLM_EMPTY');
        return text;
      }finally{try{await reply?.cancel();}finally{model.destroy();}}
    },
    async synthesizeAutodlSpeech(request,requestSignal,authorize=()=>{},attribution){
      const guard=()=>{assertWritable();authorize()};
      guard();const settings=await connectionSettings();
      const abort=AbortSignal.any([signal,requestSignal,AbortSignal.timeout(120000)].filter(Boolean));
      const generate=()=>runAutodlSpeech({request,store:settings.modelServices,directory:join(directory,'autodl-speech'),guard,signal:abort});
      if(request.resumeOnly===true || typeof request.requestId!=='string'||!/^[a-f0-9-]{36}$/i.test(request.requestId))return generate();
      return callHistory.track(callDetails('api','tts',{model:request.workflowId,provider:'AutoDL'},attribution),generate,{id:`autodl-speech:${request.requestId.toLowerCase()}`,signal:abort});
    },
    async synthesizeModelService({id,input}, requestSignal,authorize=()=>{}, attribution){
      if(typeof input!=='string'||!input.trim()||input.length>mobileTtsTextLimit)throw Error('MODEL_SERVICE_TTS_INPUT_INVALID');
      const abort=AbortSignal.any([signal,requestSignal,AbortSignal.timeout(60000)].filter(Boolean));
      const {row,configured,guard,credentials}=await savedService(id,'tts',abort,authorize);
      const config={...initialAssistantSettings(),...serviceSettings(row),ttsEncoding:'pcm'};
      if(!row||!mobileCustomTtsReady('custom',config,configured))throw Error('MODEL_SERVICE_TTS_UNAVAILABLE');
      guard();
      const provider=customProviderFactory({config,credentials});
      const wav=Buffer.from(await callHistory.track(callDetails('api','tts',row,attribution),()=>renderWav(provider,config,input,undefined,abort),{signal:abort}));
      guard();
      if(wav.length<44||wav.length>mobileTtsAudioLimit||wav.toString('ascii',0,4)!=='RIFF'||wav.toString('ascii',8,12)!=='WAVE'||wav.readUInt32LE(4)+8!==wav.length)throw Error('MODEL_SERVICE_TTS_AUDIO_INVALID');
      recordUsage(row,{});
      return wav;
    },
    async transcribeModelService({id,audio}, requestSignal, authorize, attribution) {
      if (!(audio instanceof Uint8Array) || !readableWave(Buffer.from(audio))) throw Error('MODEL_SERVICE_ASR_AUDIO_INVALID');
      const abort = AbortSignal.any([signal, requestSignal, AbortSignal.timeout(67_000)].filter(Boolean));
      const {row,configured,guard,credentials} = await savedService(id, 'asr', abort, authorize);
      if (modelServiceInvocation('asr',row?.provider)!=='transcribe' || (row.provider==='volcengine' && !configured?.configured)) {
        throw Error('MODEL_SERVICE_ASR_UNAVAILABLE');
      }
      const config = {...initialAssistantSettings(), ...serviceSettings(row), asrUseContext:false};
      const provider = customProviderFactory({config,credentials});
      const result = await callHistory.track(callDetails('api','asr',row,attribution),()=>provider.createAsr
        ? recognizeStreamSample({createAsr:provider.createAsr,audio,signal:abort,timeoutMs:65_000})
        : provider.recognize(audio,abort),{signal:abort,usage:value=>({audioSeconds:value?.duration})});
      guard();
      recordUsage(row,{audioSeconds:result?.duration});
      return {text:result.text, ...mobileProviderObservation({...result,...result.additions})};
    },
    async listWorkbenchSearch(allowed = () => true, { automatic = false, pooled = false } = {}) {
      const {modelServices} = await connectionSettings();
      assertCurrent();
      const configured = modelServices.list().filter(row => row.kind === 'search' && row.configured &&
        modelServiceInvocation('search', row.provider) === 'search' && allowed('search', 'api:' + row.id));
      const services = configured.map(({id, name, provider, kind}) => ({id, name, provider, kind}));
      if (automatic && services.length) return services;
      const models = await codexServices.listSearch(allowed, pooled);
      assertCurrent();
      return [...services, ...models];
    },
    async selectWorkbenchSearch(allowed, options) {
      const [selection] = await this.listWorkbenchSearch(allowed, {...options, automatic:true});
      return selection;
    },
    async searchWorkbench({selection, query, attribution}, requestSignal) {
      const guard = () => { assertWritable(); requestSignal?.throwIfAborted(); };
      guard();
      if (typeof query !== 'string' || !query.trim() || query.length > 2000) throw Error('WEB_SEARCH_QUERY_INVALID');
      if (selection.kind === 'search') return this.searchModelService({id:selection.id,query}, requestSignal, guard, attribution);
      const abort = AbortSignal.any([signal, requestSignal].filter(Boolean));
      let usage;
      const observeUsage = sample => { usage = sample; };
      const result = await callHistory.track(callDetails('workbench','search',selection,attribution),
        () => selection.aliases
          ? codexServices.searchPool(selection, query, abort, observeUsage)
          : codexServices.search(selection.id, query, abort, observeUsage),
        {signal:abort,usage:()=>usage});
      guard();
      return result;
    },
    async searchModelService({id,query}, requestSignal, authorize, attribution) {
      const abort = AbortSignal.any([signal, requestSignal].filter(Boolean));
      const {row,configured,guard,credentials} = await savedService(id, 'search', abort, authorize);
      if (!configured?.configured || modelServiceInvocation('search',row?.provider)!=='search') throw Error('MODEL_SERVICE_SEARCH_UNAVAILABLE');
      const config = {...initialAssistantSettings(), ...serviceSettings(row), webSearchEnabled:true};
      const search = createWebSearchService({settings:()=>config,credentials,onUsage:()=>recordUsage(row)});
      try {
        const result = await callHistory.track(callDetails(attribution?.source === 'workbench' ? 'workbench' : 'api','search',row,attribution),()=>search.search(query,{signal:abort}),{signal:abort});
        guard();
        return result;
      } finally { search.dispose(); }
    },
    async saveModelService(request, guard){
      return withModelSelection(async()=>{
        assertWritable();guard();
        if(!request||typeof request!=='object'||Array.isArray(request))throw Error('MODEL_SERVICE_INVALID');
        const settings=await connectionSettings();
        if(request.provider==='workbuddy-cli'||settings.modelServices.get(request.id)?.provider==='workbuddy-cli')throw Error('MODEL_SERVICE_PROVIDER_INVALID');
        const selectedId=selectedServiceId(profile,'llm');
        const openCodeChild=isOpenCodeGoConnection(settings.modelServices.get(request.id,'llm'))
          && (await selectedModelService(settings,selectedId,'llm'))?.connectionId===request.id;
        const selectedChild=openCodeChild||Boolean(request.id&&compatibleChildOf(selectedId,request.id));
        const affected=request.kind==='provider' ? settings.modelServices.providerMembers(request.id) : [];
        const agentId=runtime?.conversation?.agentServiceId;
        const active=typeof request.id==='string'&&(selectedChild||agentId===request.id||
          affected.some(id=>compatibleChildOf(selectedId,id)||compatibleChildOf(agentId,id))||
          assistantServiceKinds.some(kind=>[request.id,...affected].includes(selectedServiceId(profile,kind))));
        const current=active?await open():undefined;
        if(current&&(current.conversation.activity().pending||current.host.captureState().phase!=='stopped'||mobileAsr||mobileBatch))throw Error('MODEL_SERVICE_IN_USE');
        const oldCredential=request.id && settings.modelServices.credentialRevision(request.id);
        const result=await settings.modelServices.save(request,()=>{assertWritable();guard()});
        openCodeGoCatalog.invalidate(result.id,isOpenCodeGoConnection(result)&&oldCredential===settings.modelServices.credentialRevision(result.id));
        compatibleCatalog.invalidate(result.id);
        for(const id of affected)volcengineCatalog.invalidate(id);
        if(current){
          const removedSelection=selectedChild
            && !await selectedModelService(settings,selectedId,'llm');
          await saveHostProfile(current,removedSelection?{llmServiceId:result.id}:{},{modelBinding:removedSelection});
        }
        return result;
      });
    },
    async synthesizeMobile(request,requestSignal){
      assertWritable();if(profileCommandBusy)throw Error('ASSISTANT_CONTEXT_BUSY');const current=await open();assertWritable();
      if(!current.host.voiceEnabled())throw Error('ASSISTANT_VOICE_DISABLED');
      return current.mobileTts.synthesize(request,requestSignal);
    },
    async transcribeMobile({audio,sessionId,source,signal:requestSignal}){
      assertWritable();if(profileCommandBusy)throw Error('ASSISTANT_CONTEXT_BUSY');
      const current=await open(),epoch=profileRevision;
      const batch = new AbortController();
      const abort=AbortSignal.any([signal,batch.signal,...(requestSignal?[requestSignal]:[])]);
      const assertSession=()=>{
        assertWritable();abort.throwIfAborted();
        if(!current.host.voiceEnabled())throw Error('ASSISTANT_VOICE_DISABLED');
        if(epoch!==profileRevision||sessionId!==current.delivery.getSessionId())throw Error('ASSISTANT_CONTEXT_CHANGED');
      };
      assertSession();
      if (!['active','local'].includes(source)) throw Error('MOBILE_ASR_SOURCE_INVALID');
      if (!(audio instanceof Uint8Array) || audio.byteLength <= 44 ||
          Buffer.from(audio.subarray(0,4)).toString() !== 'RIFF' ||
          Buffer.from(audio.subarray(8,12)).toString() !== 'WAVE') throw Error('MOBILE_ASR_AUDIO_INVALID');
      if (mobileBatch && !mobileBatch.signal.aborted) throw Error('MOBILE_ASR_BUSY');
      mobileBatch=batch;
      try {
        const result = source === 'local'
          ? await current.recognizeMobileLocal(audio,abort)
          : await current.recognizeAudio(audio,abort);
        assertSession();
        return {text:result.text, ...mobileProviderObservation({...result,...result.additions})};
      } finally {
        if (mobileBatch===batch) mobileBatch=undefined;
      }
    },
    async openMobileAsr({request,sessionId,signal:requestSignal}){
      assertWritable();if(profileCommandBusy)throw Error('ASSISTANT_CONTEXT_BUSY');
      const current=await open(),epoch=profileRevision;
      assertWritable();requestSignal?.throwIfAborted();
      if(sessionId!==current.delivery.getSessionId())throw Error('ASSISTANT_CONTEXT_CHANGED');
      if(!current.host.voiceEnabled())throw Error('ASSISTANT_VOICE_DISABLED');
      if(mobileAsr)throw Error('MOBILE_STREAM_ASR_BUSY');
      const createAsr=current.streamingAsr();
      if(!createAsr)throw Error('MOBILE_STREAM_ASR_UNAVAILABLE');
      const stream=openMobileAsrStream({request,createAsr,signal:requestSignal,observationOf:mobileProviderObservation,assertCurrent(){
        assertWritable();
        if(epoch!==profileRevision||sessionId!==current.delivery.getSessionId())throw Error('ASSISTANT_CONTEXT_CHANGED');
      }});
      mobileAsr=stream;
      return {async cancel(){try{await stream.cancel()}finally{if(mobileAsr===stream)mobileAsr=undefined}},frames:(async function*(){
        try{yield* stream.frames}finally{if(mobileAsr===stream)mobileAsr=undefined}
      })()};
    },
    async messages(view){
      const current=await open();
      let messages=view==='mobile'?current.delivery.messages():current.messages();
      if(view!=='mobile')return messages;
      const latest=messages.findLast(row=>row.role==='assistant'&&!row.notice);
      if(latest?.hasDetails){
        const ends=current.delivery.messageDetails(latest.id).speechSegmentEnds||[];
        const speechSegmentEnds=ends.filter((end,index)=>Number.isSafeInteger(end)&&end>0&&end<=latest.text.length&&(index===0||end>ends[index-1]));
        messages=messages.map(row=>row.id===latest.id?{...row,speechSegmentEnds}:row);
      }
      const {status,requestId,responseId,tool}=current.delivery.activity();
      return {sessionId:current.delivery.getSessionId(),messages,
        hasMore:current.delivery.contextState().messageCount>messages.length,
        canvas:current.delivery.canvasState(),activity:{status,requestId,responseId,tool}};
    },
    async command(request){
      assertWritable();
      if(request.action==='model-service-select')return selectService(request);
      if(request.action==='speech-models'){
        if(typeof request.deviceId!=='string'||request.deviceId.length>200)throw Error('ASSISTANT_HOST_PROFILE_INVALID');
        const models=await compute(request.deviceId,()=>speech.speechControl.models(assertCurrent));
        return models.map(hostSpeechModelSummary);
      }
      // A slow realtime handshake must remain cancellable from another device.
      // Keep persona, model and unrelated settings writes serialized as before.
      if(profileCommandBusy){
        const switchingOff=['settings','mobile-voice-settings'].includes(request.action)&&
          request.patches===undefined&&request.patch?.voiceEnabled===false&&
          Object.keys(request.patch).every(key=>key==='voiceEnabled'||key==='wakeContextLimit');
        if(!startingDuplex||runtime!==startingDuplex||request.action!=='stop'&&!switchingOff||
            !['starting','running'].includes(startingDuplex.host.captureState().phase))
          throw Error('ASSISTANT_CONTEXT_BUSY');
      }
      if(['start','start-for-persona','host-settings','persona-select'].includes(request.action))return startOrConfigure(request);
      const current=await open();assertWritable();
      // Mobile clients retain the original paired chat while the PC changes mode.
      if(current.conversation.mode!=='delivery'){
        const delivery=current.delivery;
        const target=request.sessionId===delivery.getSessionId();
        if(request.action==='message-history'&&(target||request.view==='mobile'||request.sessionId===undefined&&request.view!=='desktop')){
          if(request.sessionId!==undefined&&!target)throw Error('ASSISTANT_CONTEXT_CHANGED');
          return delivery.messageHistory(request.before);
        }
        if(target&&request.action==='canvas-close'){
          if(request.revision!==delivery.canvasState().revision)throw Error('ASSISTANT_CANVAS_CHANGED');
          return delivery.closeCanvas();
        }
        if(target&&request.action==='clear-context'&&request.confirm===true){
          current.mobileTts.invalidate();
          return delivery.clearContext(request.sessionId);
        }
      }
      if(request.action==='canvas-close'&&request.sessionId!==undefined){
        if(request.sessionId!==current.conversation.getSessionId())throw Error('ASSISTANT_CONTEXT_CHANGED');
        if(request.revision!==current.conversation.canvasState().revision)throw Error('ASSISTANT_CANVAS_CHANGED');
      }
      if(request.action==='mobile-voice-submit'||request.action==='mobile-text-submit'){
        if(request.sessionId!==current.delivery.getSessionId())throw Error('ASSISTANT_CONTEXT_CHANGED');
        if(typeof request.requestId!=='string'||!mobileRequestId.test(request.requestId))throw Error('ASSISTANT_INPUT_INVALID');
        if(request.action==='mobile-text-submit'){
          return current.delivery.submit(request.text,request.requestId,{conversationId:request.sessionId,output:'client'});
        }
        if(!current.host.voiceEnabled())throw Error('ASSISTANT_VOICE_DISABLED');
        const details=mobileAsrDetails(request.observation);
        const recentSpeech=snapshotRecentSpeech(request.recentSpeech,current.speechSettings().wakeContextLimit ?? 6);
        return current.delivery.submit(request.text,request.requestId,{source:'speech',details,recentSpeech,conversationId:request.sessionId,output:'client'});
      }
      if(['stop','exit'].includes(request.action))wake.captureStopped();
      if(request.action==='exit'){await current.host.command({action:'stop'});await wake.drainHandoff();return {stopped:true}}
      if(request.action==='stop'){const result=await current.command(request);await wake.drainHandoff();return result}
      if(request.action==='clear-context'&&request.confirm===true&&request.sessionId===current.conversation.getSessionId()&&!current.conversation.activity().pending)await stopMobileAsr();
      if(request.action==='settings'||request.action==='mobile-voice-settings'){
        const mobile=request.action==='mobile-voice-settings';
        const patch=request.patch;
        if(mobile&&(!patch||typeof patch!=='object'||Array.isArray(patch)||!Object.keys(patch).length||
            Object.keys(patch).some(key=>!['voiceEnabled','wakeContextLimit'].includes(key))))throw Error('ASSISTANT_SETTINGS_INVALID');
        const changes=request.patches ?? [patch];
        if(!Array.isArray(changes)||changes.some(row=>!row||typeof row!=='object'||Object.hasOwn(row,'mobileInputOnly')))
          throw Error('ASSISTANT_SETTINGS_INVALID');
        const before=current.speechSettings();
        const hasSwitch=changes.some(row=>Object.hasOwn(row,'voiceEnabled'));
        const normalize=row=>row.voiceEnabled===true?{...row,
          mobileInputOnly:mobile&&(!before.voiceEnabled||Boolean(before.mobileInputOnly))}:row;
        const command=mobile?{action:'settings',patch:normalize(patch)}:
          request.patches!==undefined?{...request,patches:changes.map(normalize)}:{...request,patch:normalize(patch)};
        if(changes.some(row=>row.voiceEnabled===false||Object.keys(row).some(key=>!['voiceEnabled','wakeContextLimit'].includes(key)))){
          await stopMobileAsr();
          current.mobileTts.invalidate();
        }
        const result=await current.command(command);
        const after=current.speechSettings();
        if(hasSwitch&&(pcCaptureEnabled(before)!==pcCaptureEnabled(after)||residentState.phase==='error')){
          await retireWake();
          await applyResidentCapture(pcCaptureEnabled(after));
          if(pcCaptureEnabled(after))armWake();
        }
        if(mobile)return {voiceEnabled:after.voiceEnabled,wakeContextLimit:after.wakeContextLimit??6};
        return result;
      }
      if(request.action==='credential'&&request.kind==='tts')current.mobileTts.invalidate();
      return current.command(request);
    },
    async sessions(){return endpointChats(await open()).map(({chat,...session})=>session)},
    async session(sessionId){const {chat,...session}=endpointChat(await open(),sessionId);return session},
    async sessionMessages(sessionId){return endpointChat(await open(),sessionId).chat.messages()},
    async submit(text,requestId,expectedSession){
      assertWritable();
      if(profileCommandBusy)throw Error('ASSISTANT_CONTEXT_BUSY');
      const current=await open();
      assertWritable();
      if(profileCommandBusy||current.conversation.switching)throw Error('ASSISTANT_CONTEXT_BUSY');
      return endpointChat(current,expectedSession).chat.submit(text,requestId);
    },
    async recover(requestId,text,expectedSession){
      assertWritable();
      const current=await open();
      assertWritable();
      return endpointChat(current,expectedSession).chat.acceptedRequest(requestId,text);
    },
    async dispose(){
      if(closed)return;
      closed=true;profileRevision++;residentRevision++;
      logins.close();
      clearTimeout(residentTimer);
      await Promise.all([codexRenewals.stop(),autoSwitch.stop()]);
      await opening?.catch(()=>{});
      const retirement=retireWake();
      await stopMobileAsr();await runtime?.dispose();await retirement;await residentFlight;
      if(residentState.phase==='recording'||residentState.phase==='error'){
        await Promise.resolve().then(()=>speech.speechRuntimeControl.setAssistantResident(
          {enabled:false,ownerId:residentOwner,release:true},AbortSignal.timeout(5000))).catch(()=>{});
      }
      await Promise.all([catalogSnapshots.flush(),cachedSubscriptionModels.flush(),quotaSnapshots.flush()]);
      await clientOpening?.catch(()=>{});await client?.close();modelUsageStore.close();callHistory.close();runtime=undefined;
    }
  };
}
