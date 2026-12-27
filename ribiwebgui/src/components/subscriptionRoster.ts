import type { DesktopProfile } from "./apiModelCatalog";

export type Account = { id: string; username: string | null; authorizationRequired: boolean; active?: boolean };
export type Roster = {
  accounts: Account[];
  available: Account[];
  desktop?: (DesktopProfile & { id?: string; username?: string | null })[];
  writable: boolean;
  identity: { applicationGenerationId: string; managerInstanceId: string };
};

export function subscriptionWriteOptions(identity: Roster["identity"], signal: AbortSignal, action: object | "DELETE", closing = false): RequestInit {
  const body = action === "DELETE" ? undefined : action;
  return {
    method: action === "DELETE" ? "DELETE" : "POST", cache: "no-store", keepalive: closing,
    signal: closing ? undefined : AbortSignal.any([signal, AbortSignal.timeout(40_000)]),
    headers: {
      "x-rabiroute-expected-application-generation-id": identity.applicationGenerationId,
      "x-rabiroute-expected-manager-instance-id": identity.managerInstanceId,
      ...(body && { "content-type": "application/json" }),
    },
    body: body && JSON.stringify(body),
  };
}
