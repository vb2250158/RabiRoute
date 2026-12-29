import type { IncomingMessage } from "node:http";
import { isDirectLoopbackRequest } from "./webguiLanAccess.js";
import { hasAuthenticatedConnectionRequest } from "./connectionRequestAccess.js";
import { assertTrustedLanAgentPrincipal } from "./lanAgentRequestAccess.js";

/** Revalidate remote admission before connection or safe local-origin access; denial never falls back. */
export function localModelSettingsRequestAllowed(request: Pick<IncomingMessage, "headers" | "socket">): boolean {
  try {
    if (assertTrustedLanAgentPrincipal(request as IncomingMessage)) return true;
    if (hasAuthenticatedConnectionRequest(request)) return true;
  } catch { return false; }
  return isDirectLoopbackRequest(request);
}
