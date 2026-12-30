import { createHash } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import { hasAuthenticatedConnectionRequest } from './connectionRequestAccess.js';
import { validateInternalManagerHop } from '../shared/internalManagerHop.js';
import type { RabiLinkAgentPrincipal } from './rabiLinkAgentDevices.js';
import { isLoopbackRemoteAddress } from './webguiLanAccess.js';
import { COMPUTER_PEER_SOURCE_HEADER } from '../shared/peerTunnelContract.js';

export type RabiLinkConnectionConfig = { enabled: boolean; url: string; token: string; deviceId: string };
export function rabiLinkConnectionScope(config: RabiLinkConnectionConfig): string {
  if (!config.enabled || !config.url.trim() || !config.token.trim() || !config.deviceId.trim()) return '';
  return createHash('sha256').update(config.url.replace(/\/+$/, '') + '\n' + config.token).digest('hex');
}

/** Only the current local transport owner may assert an originating device. */
export function rabiLinkTrustedTransport(request: IncomingMessage, generation: string, scope?: string): boolean {
  return Boolean(generation) && isLoopbackRemoteAddress(request.socket.remoteAddress)
    && Boolean(validateInternalManagerHop(request, { generation, ...(scope === undefined ? {} : { scope }) }));
}

export function rabiLinkTransportAssertionPresent(request: IncomingMessage): boolean {
  return ['x-rabilink-internal-hop', 'x-rabilink-tunnel-local', 'x-rabilink-tunnel-device-id', 'x-rabiroute-peer-proxy', 'x-rabiroute-relay-proxy']
    .some(name => request.headers[name] !== undefined);
}

export function rabiLinkAgentDevicePrincipal(request: IncomingMessage, config: RabiLinkConnectionConfig, generation: string): RabiLinkAgentPrincipal | null {
  // The native transport marker must not bypass the original ingress fence.
  try { hasAuthenticatedConnectionRequest(request); } catch { return null; }
  const scope = rabiLinkConnectionScope(config);
  if (!scope) return null;
  if (rabiLinkTrustedTransport(request, generation, scope)) {
    const source = request.headers['x-rabilink-tunnel-device-id'];
    if (source === '$application') return { scope, sourceDeviceId: 'application', deviceOwner: false };
    if (typeof source !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(source)) return null;
    return { scope, sourceDeviceId: source, deviceOwner: true };
  }
  if (rabiLinkTransportAssertionPresent(request)) return null;
  try {
    return hasAuthenticatedConnectionRequest(request) ? { scope, sourceDeviceId: config.deviceId, deviceOwner: false } : null;
  } catch { return null; }
}

/** Application access is not a native device task source; ordinary Agents keep their original resolver. */
export function rabiLinkAgentTaskSource(request: IncomingMessage, config: RabiLinkConnectionConfig, generation: string): RabiLinkAgentPrincipal | undefined {
  const principal = rabiLinkAgentDevicePrincipal(request, config, generation);
  return principal?.deviceOwner ? principal : undefined;
}

/** Only the signed hop of this Manager's current account can own a prepared request. */
export function rabiLinkPreparedAccountSource(request: IncomingMessage, account: RabiLinkConnectionConfig | undefined,
  localDeviceId: string, generation: string): RabiLinkAgentPrincipal | undefined {
  if (!account || account.deviceId !== localDeviceId || !hasAuthenticatedConnectionRequest(request)) return undefined;
  return rabiLinkAgentTaskSource(request, account, generation);
}

/** Keep a stable origin-issued session key even when its display title changes. */
export function encodeComputerPeerSource(sourceId: string, label?: string): string {
  const key = createHash('sha256').update(sourceId).digest('hex');
  const title = [...(label ?? '').replace(/[\x00-\x1f\x7f]/g, '').trim()].slice(0, 80).join('');
  return key + '.' + Buffer.from(title, 'utf8').toString('base64url');
}

export function rabiLinkPeerComputerSource(request: IncomingMessage, generation: string, scope: string):
  { sourceId: string; sourceLabel: string; sourceName?: string; peerDeviceId?: string } | undefined {
  hasAuthenticatedConnectionRequest(request);
  const hop = validateInternalManagerHop(request, { generation, scope });
  if (!hop || hop.deviceId.startsWith('$')) return undefined;
  const raw = request.headers[COMPUTER_PEER_SOURCE_HEADER];
  const actor = typeof raw === 'string' && raw.length <= 492 ? /^([a-f0-9]{64})\.([A-Za-z0-9_-]*)$/.exec(raw) : null;
  if (!actor) return { sourceId: 'peer:' + hop.deviceId, sourceLabel: hop.deviceId };
  const title = Buffer.from(actor[2]!, 'base64url').toString('utf8').replace(/[\x00-\x1f\x7f]/g, '').trim();
  return { sourceId: JSON.stringify(['peer', hop.deviceId, actor[1]]), sourceLabel: title || hop.deviceId, peerDeviceId: hop.deviceId,
    ...(title ? { sourceName: title } : {}) };
}
