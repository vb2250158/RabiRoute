import type { IncomingMessage } from 'node:http';
import { hasAuthenticatedConnectionRequest } from '@rabiroute/host-api/manager/connectionRequestAccess';
import { localIdentitySettingsRequest } from '@rabiroute/host-api/manager/identityResetRoutes';
import { getTrustedLanAgentSource } from '@rabiroute/host-api/manager/lanAgentBodyAuthority';
import { hasTrustedLanAgentPrincipal } from '@rabiroute/host-api/manager/lanAgentRequestAccess';

/** Manager ingress marks same-origin loopback as well as remote connections.
 * Require both admission and a direct browser request, never a forwarded scope. */
export function directSetupAccess(request: IncomingMessage): boolean {
  try {
    const { headers } = request;
    if (!localIdentitySettingsRequest(request) || hasTrustedLanAgentPrincipal(request) || headers['x-rabilink-tunnel-device-id'] !== undefined
      || getTrustedLanAgentSource(request) || !hasAuthenticatedConnectionRequest(request)
      || headers.authorization !== undefined || headers['sec-fetch-site'] !== 'same-origin') return false;
    return request.method === 'GET' || (request.method === 'POST' && headers.origin === `http://${headers.host}`);
  } catch { return false; }
}
