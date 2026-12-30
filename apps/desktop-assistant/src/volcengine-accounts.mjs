import {createHash, randomUUID} from 'node:crypto';
import {volcanoCatalog} from '@rabilink/desktop-voice-service/speech-catalog';
import {modelServiceDefinitions, validateModelService} from './model-services.mjs';

const definitions = modelServiceDefinitions();
const defaults = kind => definitions[kind].find(item => item.id === 'volcengine').defaults;
const name = '火山引擎';
const speechKinds = ['tts', 'asr'];
const accountFields = new Set(['kind','provider','name','id','apiKey','arkApiKey','useSharedArkKey']);
export const arkSecret = id => 'volcengine-ark:' + id;
export const arkConnectionId = id => 'ark-' + createHash('sha256').update(id).digest('hex').slice(0,32);

// A URL entered for a custom speech gateway must never receive a provider account's secret.
export function officialSpeech(row) {
  if (row?.provider !== 'volcengine') return false;
  if (row.kind === 'tts') return row.endpoint === defaults('tts').endpoint;
  return row.kind === 'asr' && volcanoCatalog.asr.modes.some(mode => mode.endpoint === row.endpoint);
}

// Validate new selections without making a previously saved account unreadable.
// Keep private voice IDs and enterprise resources that aren't in our public catalog.
export function checkSpeechSelection(row) {
  if (!officialSpeech(row)) return;
  const model = volcanoCatalog[row.kind].models.find(entry => entry.id === row.model);
  if (!model?.supported) throw Error('SPEECH_MODEL_UNSUPPORTED');
  if (!Object.values(model.resources).includes(row.resourceId) &&
      speechKinds.some(kind => volcanoCatalog[kind].models.some(item => Object.values(item.resources ?? {}).includes(row.resourceId)))) {
    throw Error('SPEECH_RESOURCE_UNSUPPORTED');
  }
  if (row.kind === 'asr') {
    if (!volcanoCatalog.asr.modes.some(mode => mode.id === row.recognitionMode && mode.endpoint === row.endpoint)) {
      throw Error('SPEECH_MODE_UNSUPPORTED');
    }
  } else {
    const matches = volcanoCatalog.tts.voices.filter(item => item.id === row.voice);
    if (row.voice === '---' || (matches.length && !matches.some(item => item.model === row.model && item.bidirectional))) {
      throw Error('SPEECH_VOICE_UNSUPPORTED');
    }
  }
}

function defaultService(kind, accountName) {
  const config = defaults(kind);
  return validateModelService({kind, provider:'volcengine', name:accountName, ...config,
    ...(kind === 'tts' ? {voice:'zh_female_xiaohe_uranus_bigtts'} : {})},randomUUID());
}

function matchingName(row) {
  return !row.name || row.name === '火山豆包' ? name : row.name;
}

// Importing the old speech settings is a read-only projection. Discovery starts only
// when the local owner has explicitly saved this provider, never on an unrelated read.
export async function indexVolcengineAccounts(rows, accounts, encrypted, directKey, unprotect) {
  const candidates = new Map(rows.filter(officialSpeech).map(row => [row.id,row]));
  const members = new Map(), connections = new Map();
  function join(id, account, enabled) {
    const ids = speechKinds.map(kind => account[kind]).filter(Boolean);
    if (!ids.includes(id) || ids.some(member => !candidates.has(member) || members.has(member)) ||
        ids.some(member => account[candidates.get(member).kind] !== member)) return;
    const fields = {providerAccountId:id,providerAccountName:account.name,...(enabled && {name:account.name}),
      arkCredential:enabled && encrypted[arkSecret(id)] ? 'separate' : 'shared'};
    const record = {id,...account,fields,enabled};
    for (const member of ids) members.set(member,record);
    if (enabled) {
      const connectionId = arkConnectionId(id);
      connections.set(connectionId,{id:connectionId,provider:'volcengine',kind:'llm',model:'',
        name:account.name,endpoint:defaults('llm').endpoint,...fields});
    }
  }
  for (const [id,account] of Object.entries(accounts)) {
    if (account && typeof account.name === 'string' && account.name && account.asr && account.tts) join(id,account,true);
  }
  const available = kind => [...candidates.values()].filter(row => row.kind === kind && !members.has(row.id));
  const legacy = kind => available(kind).find(row => row.id === 'saved-'+kind || row.id === 'saved-'+kind+'-volcengine');
  // Only a unique, proven pair is presented as one account. Never select the first key in a list.
  const [tts,asr] = speechKinds.map(kind => legacy(kind) ?? (available(kind).length === 1 ? available(kind)[0] : undefined));
  if (tts && asr && directKey(tts) && directKey(asr)) {
    let equal = false;
    try {
      const left = await unprotect(directKey(tts));
      equal = Boolean(left) && left === await unprotect(directKey(asr));
    } catch { /* Locked secrets stay independent until the owner can resolve them. */ }
    if (equal) join(tts.id,{name:matchingName(tts),tts:tts.id,asr:asr.id},false);
  }
  for (const row of candidates.values()) {
    if (!members.has(row.id)) join(row.id,{name:matchingName(row),[row.kind]:row.id},false);
  }
  return {members,connections};
}

export function planVolcengineAccount(request, index, service) {
  if (request.provider !== 'volcengine' || Object.keys(request).some(key => !accountFields.has(key)) ||
      typeof request.name !== 'string' || !request.name.trim() || request.name.length > 128 ||
      /[\x00-\x1f\x7f]/.test(request.name) || (request.useSharedArkKey !== undefined && typeof request.useSharedArkKey !== 'boolean') ||
      (request.useSharedArkKey && request.arkApiKey)) throw Error('MODEL_SERVICE_INVALID');
  const previous = index.members.get(request.id);
  if (request.id !== undefined && (!previous || previous.id !== request.id)) throw Error('MODEL_SERVICE_NOT_FOUND');
  const accountName = request.name.trim();
  const rows = speechKinds.map(kind => previous?.[kind] ? service(previous[kind],kind) : defaultService(kind,accountName));
  if (!rows.every(officialSpeech)) throw Error('MODEL_SERVICE_INVALID');
  const [tts,asr] = rows;
  return {id:previous?.id ?? tts.id, account:{name:accountName,tts:tts.id,asr:asr.id}, rows};
}
