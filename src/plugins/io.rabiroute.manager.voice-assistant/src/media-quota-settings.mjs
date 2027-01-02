import { createHash, randomUUID } from 'node:crypto';
import { readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { transformWindowsSecret } from '@rabilink/desktop-voice-service/windows-secrets';
import { mediaQuotaReader } from './media-provider-quota.mjs';

const invalid = 'MODEL_SERVICE_QUOTA_CREDENTIAL_INVALID';
function checked(value, limit = 8192) {
  if (typeof value !== 'string' || !value.trim() || value.length > limit || /[\x00-\x1f\x7f]/.test(value)) throw Error(invalid);
  return value.trim();
}

function credentials(input) {
  const auto = input.provider === 'autodl-comfyui';
  const fields = input.clear === true ? [] : auto ? ['token'] : ['accessKeyId','secretAccessKey','project'];
  if (Object.keys(input).some(key => !['connectionId','provider','clear',...fields].includes(key)) ||
      (input.clear !== undefined && typeof input.clear !== 'boolean')) throw Error(invalid);
  if (input.clear) return;
  return auto ? { RABIROUTE_AUTODL_DEVELOPER_TOKEN: checked(input.token) } : {
    RABIROUTE_VOLCENGINE_ACCESS_KEY_ID: checked(input.accessKeyId),
    RABIROUTE_VOLCENGINE_SECRET_ACCESS_KEY: checked(input.secretAccessKey),
    RABIROUTE_VOLCENGINE_SPEECH_PROJECT: input.project === undefined || input.project === '' ? 'default' : checked(input.project,128),
  };
}

function connection(services, provider, id) {
  const row = services.get(id);
  if (!row || row.provider !== provider || !services.describe(id)?.configured ||
      !(provider === 'volcengine' && row.kind === 'tts' ||
        provider === 'autodl-comfyui' && ['tts','video','image'].includes(row.kind))) throw Error('MODEL_SERVICE_NOT_FOUND');
  return row;
}

// AutoDL represents one wallet for the host's workflow group. Volcengine groups
// are separate accounts, even when they use the same speech model or label.
function quotaSlot(row) {
  return [row.provider, row.provider === 'autodl-comfyui' ? 'wallet' : row.providerAccountId || row.id];
}

export function createMediaQuotaSettings({ directory, snapshots, signal, readOnly, env = process.env,
  supported = process.platform === 'win32' && process.arch === 'x64', protect = transformWindowsSecret }) {
  const revisions = new Map();
  const pathFor = slot => join(directory, 'quota-' + createHash('sha256').update(JSON.stringify(slot)).digest('hex') + '.dpapi');
  const writable = () => supported && !readOnly() && !signal.aborted;

  async function source(row, file) {
    let saved;
    if (supported) {
      try { saved = await readFile(file,'utf8'); }
      catch (error) { if (error.code !== 'ENOENT') throw error; }
    }
    // A saved credential pair is always complete. Never mix it with environment fields.
    const reader = mediaQuotaReader(row.provider,row,saved === undefined ? env : JSON.parse(protect(saved,true)));
    return { reader, metadata: { credentialSource: saved !== undefined ? 'saved' : reader ? 'environment' : 'none',
      configurationRequired: !reader, canConfigure: writable() } };
  }

  return {
    // Writes run under the model selection lock shared by connection edits.
    async save(services, input, guard) {
      guard();
      if (!writable()) throw Error('MODEL_SERVICE_ACCESS_DENIED');
      const row = connection(services,input?.provider,input?.connectionId);
      const slot = quotaSlot(row);
      const file = pathFor(slot);
      const value = credentials(input);
      if (value) {
        const temporary = file + '.' + randomUUID() + '.tmp';
        try {
          await writeFile(temporary,protect(JSON.stringify(value)),{flag:'wx',mode:0o600});
          guard();
          await rename(temporary,file);
        } finally {
          await rm(temporary,{force:true});
        }
      } else {
        guard();
        await rm(file,{force:true});
      }
      revisions.set(file,(revisions.get(file) ?? 0) + 1);
      await snapshots.clear(slot);
      return (await source(row,file)).metadata;
    },

    async read(services, provider, id, requestSignal, preview, authorize) {
      const row = connection(services,provider,id);
      const slot = quotaSlot(row);
      const file = pathFor(slot);
      const revision = revisions.get(file);
      const keyRevision = services.credentialRevision(id);
      function check() {
        requestSignal?.throwIfAborted();
        signal.throwIfAborted();
        const current = services.get(id);
        if (current?.provider !== provider || current.providerAccountId !== row.providerAccountId ||
            current.resourceId !== row.resourceId || current.model !== row.model ||
            services.credentialRevision(id) !== keyRevision || revisions.get(file) !== revision)
          throw Error('MODEL_SERVICE_CONNECTION_CHANGED');
        authorize(row.kind,'api:' + id);
      }
      check();
      const { reader, metadata } = await source(row,file);
      check();
      const accounts = [];
      if (reader) {
        const scope = [provider,reader.identity];
        const abort = AbortSignal.any([signal,requestSignal,AbortSignal.timeout(10000)].filter(Boolean));
        const account = await snapshots.resolve(slot,scope,()=>reader.read(abort),{preview,signal:requestSignal});
        accounts.push({number:1,...account});
      } else {
        await snapshots.clear(slot);
      }
      check();
      return {accounts,...metadata};
    },
  };
}
