import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

export function isLocalPeerProxy(row, discovered, env = process.env) {
  const url = URL.parse(row.endpoint);
  return !!url && row.provider === 'compatible' && url.protocol === 'http:' &&
    ['localhost','127.0.0.1','[::1]'].includes(url.hostname) && !url.username && !url.password &&
    url.port === (env.RABIROUTE_MODEL_PROXY_PORT || '18777') &&
    discovered.some(item => item.peerRoute && item.model === row.model);
}

// The local adapter selects upstreams by exact label. Never infer an account from the provider name.
async function routeFor(root, model, signal) {
  const raw = process.env.RABIROUTE_MODEL_PROXY_ROUTES ||
    await readFile(join(root,'plugin-adapters','model-proxy','routes.json'), { encoding:'utf8', signal });
  const routes = JSON.parse(raw);
  const route = routes && Object.hasOwn(routes,model) && routes[model];
  if (typeof route?.deviceId !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,127}$/.test(route.deviceId) ||
      typeof route.serviceId !== 'string' || !/^[a-zA-Z0-9_-]{1,96}$/.test(route.serviceId)) return;
  return route;
}

const noQuota = proxyState => ({ accounts:[], proxyState });
export function peerQuotaReadings(data) {
  const account = data?.accounts?.[0];
  const bucket = Array.isArray(account?.buckets) && account.buckets.find(b => b?.id === 'opencode-go');
  const windows = Array.isArray(bucket?.windows) ? bucket.windows.flatMap(w => {
    if (![300,10080,43200].includes(w?.durationMinutes) || !Number.isFinite(w.remainingPercent) ||
        w.remainingPercent < 0 || w.remainingPercent > 100) return [];
    const at = typeof w.resetsAt === 'string' ? Date.parse(w.resetsAt) : NaN;
    return [{durationMinutes:w.durationMinutes, remainingPercent:w.remainingPercent,
      resetsAt:Number.isFinite(at) ? new Date(at).toISOString() : null}];
  }).slice(0,3) : [];
  if (!windows.length) return noQuota(account?.authorizationRequired ? 'sign-in' : 'unavailable');
  return {proxyState:'opencode-go', accounts:[{number:1, buckets:[{id:'opencode-go',name:null,windows}],
    ...(account.stale ? {stale:true} : {})}]};
}

export async function readPeerProxyQuota({stateRoot,row,ports,signal,guard,resolveRoute=routeFor}) {
  const target = await resolveRoute(stateRoot,row.model,signal).catch(()=>undefined);
  if (!target) return noQuota('unknown');
  const {deviceId,serviceId} = target;
  const tunnel = ports?.activePeerTunnel;
  if (!tunnel || ports.managerReadOnly || tunnel.identity?.deviceId === deviceId) return noQuota('unavailable');
  const check = () => {
    guard();
    signal.throwIfAborted();
    if (ports.activePeerTunnel !== tunnel) throw Error('MODEL_SERVICE_CONNECTION_CHANGED');
  };
  async function get(path) {
    check();
    const response = await tunnel.fetch(deviceId,'manager',path,{method:'GET', signal});
    const result = await response.json();
    check();
    if (!response.ok || result?.code !== 0) throw Error('MODEL_SERVICE_PROVIDER_QUOTA_UNAVAILABLE');
    return result.data;
  }
  try {
    check();
    const {peers} = await tunnel.directory(false,'observation');
    const peer = peers.find(p=>p.deviceId === deviceId);
    if (!peer || peer.online === false) return noQuota('offline');
    const {services} = await get('/api/model-services/shared?kind=llm');
    const upstream = services.find(s=>s.id === serviceId && s.kind === 'llm' && !s.catalogReference &&
      s.catalogProvider === 'opencode-go' && typeof s.connectionId === 'string' && /^[a-zA-Z0-9_-]{1,64}$/.test(s.connectionId));
    if (!upstream) return noQuota('unknown');
    const data = await get('/api/model-services/provider-quota?provider=opencode-go&connectionId='+upstream.connectionId);
    const current = await resolveRoute(stateRoot,row.model,signal);
    if (current?.deviceId !== deviceId || current?.serviceId !== serviceId) return noQuota('unknown');
    return peerQuotaReadings(data);
  } catch {
    guard();
    return noQuota('unavailable');
  }
}
