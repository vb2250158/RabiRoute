import {discoverArkModels} from '../../../../packages/desktop-voice-service/src/ark-models.mjs';
import {compatibleChildOf,compatibleModelRows} from './compatible-model-catalog.mjs';
import {supportsArkSpecialized} from '../../../../packages/desktop-voice-service/src/ark-specialized.mjs';

function failed(error) {
  switch (error?.message) {
    case 'MODEL_CATALOG_HTTP_401': return 'auth-failed';
    case 'MODEL_CATALOG_HTTP_403': return 'forbidden';
    case 'MODEL_CATALOG_KEY_REQUIRED': return 'unconfigured';
    default: return 'unavailable';
  }
}

// The Ark connection is an internal credential scope, never a synthetic default model.
// Stable model IDs preserve assistant selections and usage across refreshes.
export function createVolcengineCatalog({signal,now=Date.now,fetcher=fetch}={}) {
  const cache = new Map();
  function snapshot(services) {
    const enabled = new Map(services.arkConnections().map(row=>[row.providerAccountId,row]));
    const result = [];
    for (const row of services.list()) {
      if (!row.providerAccountId || row.id !== row.providerAccountId) continue;
      const connection = enabled.get(row.id);
      const entry = cache.get(connection?.id);
      const current = entry && entry.revision === services.credentialRevision(connection.id) && entry;
      result.push({providerAccountId:row.id,
        status:connection ? current?.status || 'pending' : 'unconfigured',
        count:current?.count ?? 0});
    }
    return result;
  }
  async function models(services,connection) {
    const {id}=connection;
    const revision = services.credentialRevision(id);
    let entry = cache.get(id);
    if (!entry || entry.revision !== revision) {
      entry={revision,expires:0,models:[],count:0,status:'pending'};
      cache.set(id,entry);
    }
    const valid = () => cache.get(id)===entry && services.credentialRevision(id)===revision &&
      services.get(id,'llm')?.providerAccountId===connection.providerAccountId;
    if (entry.expires<=now()) {
      entry.pending ??= discoverArkModels({signal,fetcher,supportsOperation:supportsArkSpecialized,resolveCredential:async()=>{
        const key = await services.resolve(id);
        if (!valid()) throw Error('MODEL_SERVICE_CONNECTION_CHANGED');
        return key;
      }}).then(list=>{
        entry.models=list;
        entry.count=new Set(list.map(item=>item.model)).size;
        entry.status=list.length?'ok':'empty';
        entry.expires=now()+60_000;
      },error=>{
        entry.models=[]; entry.count=0;
        entry.status=failed(error);
        entry.expires=now()+(['auth-failed','forbidden'].includes(entry.status)?300_000:15_000);
      }).finally(()=>{entry.pending=undefined});
      await entry.pending;
    }
    if (!valid()) return [];
    const lookup = new Map(entry.models.map(item=>[item.kind+':'+item.model,item]));
    return compatibleModelRows(connection,entry.models).map(row=>({
      ...row,...lookup.get(row.kind+':'+row.model),
      providerAccountId:connection.providerAccountId,providerAccountName:connection.providerAccountName,
      arkCredential:connection.arkCredential,
    }));
  }
  return {
    snapshot,
    forConnection:models,
    refresh(services,accountId) {
      const connection = services.arkConnections().find(row=>row.providerAccountId===accountId);
      const entry = connection && cache.get(connection.id);
      if (entry && !entry.pending) entry.expires=0;
    },
    invalidate(id){cache.delete(id);},
    async list(services, childId) {
      const connections = services.arkConnections().filter(row=>!childId || compatibleChildOf(childId,row.id));
      return (await Promise.all(connections.map(row=>models(services,row)))).flat();
    },
  };
}
