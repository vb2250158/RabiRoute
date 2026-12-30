import { createHash, createHmac, randomBytes } from 'node:crypto';
import { isOpenCodeGoConnection, readLocalOpenCodeCredential } from './opencode-go.mjs';

const changed = 'MODEL_SERVICE_TRANSFER_CHANGED';
const fingerprint = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const settings = ({kind, provider, name, endpoint, model, voice, resourceId, recognitionMode, models}) =>
  ({kind, provider, name, endpoint, model, voice, resourceId, recognitionMode,
    ...(Array.isArray(models) && models.length ? {models:models.map(({kind,model,modelLabel}) => ({kind,model,modelLabel}))} : {})});

function portableEndpoint(row) {
  try {
    const url = new URL(row.endpoint);
    return ['https:', 'wss:'].includes(url.protocol) && !url.username && !url.password &&
      !['localhost', '[::1]'].includes(url.hostname) && !url.hostname.startsWith('127.');
  } catch { return false; }
}

function accountLabel(account) {
  const username = account.username?.trim();
  if (!username) return account.id.slice(0, 8);
  const [name, domain] = username.split('@');
  return name.slice(0, 2) + '…' + (domain ? '@' + domain : '') + ' · ' + account.id.slice(0, 4);
}

// Expose only stable, public selection data. A transfer never accepts a URL or credential from the selector.
export function createModelServiceTransfer({connectionSettings, assertWritable, withModelSelection, subscriptions, linkedCatalog,
  openCodeKey = readLocalOpenCodeCredential}) {
  // A local OpenCode login can change without a settings write. Bind the selection to that grant
  // without publishing a reusable credential digest, including when the user signs out mid-import.
  const selectionKey = randomBytes(32);
  const connectionId = (row, revision, localKey) => fingerprint([row.id, settings(row),
    revision ?? (localKey && createHmac('sha256', selectionKey).update(localKey).digest('hex'))]);

  // Sending one speech credential can grant access to the whole provider account.
  async function maySend(services, row, allowed) {
    if (!allowed(row.kind, 'api:' + row.id)) return false;
    if (row.provider !== 'volcengine' || !row.providerAccountId) return true;
    const members = services.providerMembers(row.id).map(id => services.get(id));
    const ark = members.find(item=>item?.kind==='llm');
    const linked = members.filter(item=>item && item.kind!=='llm');
    const permitted = () => linked.every(item => allowed(item.kind, 'api:' + item.id));
    if (members.some(item => !item) || !permitted()) return false;
    if (!ark) return true;
    const revision = services.credentialRevision(ark.id);
    const speechRevision = services.credentialRevision(row.id);
    const unchanged = () => revision && revision===services.credentialRevision(ark.id)
      && speechRevision && speechRevision===services.credentialRevision(row.id);
    if (row.arkCredential==='separate') {
      // A separately stored key could still be identical to the speech key.
      const key = await services.resolve(ark.id);
      if (!key) return false;
      if (key!==await services.resolve(row.id)) return unchanged() && permitted();
    }
    linked.push(ark);
    if (!linkedCatalog || !permitted()) return false;
    const models = await linkedCatalog(services, ark);
    return unchanged() && permitted() && models.length>0 && models.every(item=>allowed(item.kind, 'api:' + item.id));
  }

  async function choices(kind, allowed, { mobile = false } = {}) {
    assertWritable();
    if (mobile && kind !== 'llm') throw Error('MODEL_SERVICE_ACCESS_DENIED');
    const {modelServices} = await connectionSettings();
    const entries = [];
    for (const row of modelServices.list()) {
      if ((kind === 'all' ? row.kind === 'search' : row.kind !== kind) || row.credentialMode !== 'key' || !portableEndpoint(row) ||
          (mobile && (row.provider !== 'compatible' || !row.endpoint.startsWith('https://'))) ||
          !await maySend(modelServices,row,allowed)) continue;
      const localKey = !row.configured && !mobile && isOpenCodeGoConnection(row) ? openCodeKey() : undefined;
      if (!row.configured && !localKey) continue;
      const id = connectionId(row, modelServices.credentialRevision(row.id), localKey);
      entries.push({ public: {id, name:row.name, model:row.model, provider:row.provider, ...(kind === 'all' ? {kind:row.kind} : {})}, row });
    }
    if ((kind !== 'llm' && kind !== 'all') || mobile) return entries;
    const results = await Promise.allSettled(subscriptions.map(async source => {
      const accounts = await source.accounts.transferAccounts();
      if (!accounts.length) return [];
      const models = await source.catalog();
      return accounts.flatMap(account => {
        // An account grants access to its whole catalog. Never export it through a single allowed model.
        const rows = models.filter(row => source.belongsTo(row, account));
        if (!rows.length || !rows.every(row => allowed('llm', 'api:' + row.id))) return [];
        const id = fingerprint([source.provider, account.id]);
        return [{public:{id, name:source.name, model:accountLabel(account), provider:source.provider, ...(kind === 'all' ? {kind:'llm'} : {})}, account, rows}];
      });
    }));
    for (const result of results) if (result.status === 'fulfilled') entries.push(...result.value);
    return entries;
  }

  return {
    async transferableServices(kind, allowed, options) {
      return (await choices(kind, allowed, options)).map(item => item.public);
    },
    async prepareModelTransfer(kind, id, allowed, options) {
      const selection = (await choices(kind, allowed, options)).find(item => item.public.id === id);
      if (!selection) throw Error(changed);
      assertWritable();
      if (selection.account) {
        const {account, rows} = selection;
        return { account:{ ...account, models:rows.map(row => ({id:row.model, name:row.modelLabel || row.model})) } };
      }
      const {row} = selection;
      const {modelServices} = await connectionSettings();
      const apiKey = row.configured ? await modelServices.resolve(row.id)
        : !options?.mobile && isOpenCodeGoConnection(row) ? openCodeKey() : undefined;
      assertWritable();
      const current = modelServices.get(row.id, kind);
      if (!current || !apiKey || !await maySend(modelServices,current,allowed) ||
          id !== connectionId(current, modelServices.credentialRevision(row.id), row.configured ? undefined : apiKey) ||
          !allowed(kind, 'api:' + row.id)) throw Error(changed);
      return {service:{...settings(current), apiKey}};
    },
    async receiveModelTransfer(kind, id, payload, guard) {
      const authorize = () => { assertWritable(); guard(); };
      authorize();
      if (payload?.account && kind === 'llm') {
        const source = subscriptions.find(item => item.provider === payload.account.provider + '-subscription');
        if (!source || id !== fingerprint([source.provider, payload.account.id])) throw Error(changed);
        const imported = await source.accounts.importAccounts([payload.account], authorize);
        if (imported) source.invalidate();
        return {imported};
      }
      const incoming = payload?.service;
      if (incoming?.kind !== kind || !portableEndpoint(incoming) || !incoming.apiKey) throw Error(changed);
      const fields = settings(incoming);
      return withModelSelection(async () => {
        const {modelServices} = await connectionSettings();
        authorize();
        const signature = fingerprint(fields);
        const existing = modelServices.list().filter(row => fingerprint(settings(row)) === signature);
        for (const row of existing) {
          if (row.configured && await modelServices.resolve(row.id) === incoming.apiKey) return {imported:0};
        }
        // The destination assigns its own ID and protects the secret with its own OS key.
        await modelServices.save({...fields, apiKey:incoming.apiKey}, authorize);
        return {imported:1};
      });
    }
  };
}
