import { createHmac, randomBytes } from "node:crypto";
import {
  EXPECTED_MANAGER_GENERATION_HEADER,
  EXPECTED_MANAGER_INSTANCE_HEADER,
  managerContextFromHeaders,
  type ManagerTransportContext
} from "../../apps/rabi-agent/lib/manager-transport-contract.mjs";
import { TunnelDenied } from "./security.js";

const catalogs = {
  cli: "/api/video/v2/cli",
  antigravity: "/api/agent-adapters/antigravityCli/models",
  speech: "/api/speech/models?computeDeviceId="
} as const;

type Catalog = keyof typeof catalogs;
export function isPeerModelCatalog(value: string): value is Catalog {
  return Object.hasOwn(catalogs, value);
}

export class PeerModelCatalogIdentityUnavailable extends Error {
  constructor() { super("The peer model identity could not be checked."); }
}

type ReadResult = { status: number; body: unknown };
type Reader = { fingerprint: string; read(path: string, options: RequestInit): Promise<Response> };
type Scope = { authority: string; deviceId: string; context: ManagerTransportContext; reader: Reader; expiresAt: number };
const sameManager = (a: ManagerTransportContext | undefined, b: ManagerTransportContext) =>
  a?.applicationGenerationId === b.applicationGenerationId && a.managerInstanceId === b.managerInstanceId
  && a.metadataRevision === b.metadataRevision;

/** Storage keys identify current authority and exact remote Manager. They do not authorize API calls. */
export function createPeerModelCatalogPreview(
  authority: () => string | undefined,
  resolve: (deviceId: string, signal: AbortSignal) => Promise<Reader | undefined>,
  retirement?: AbortSignal
) {
  const secret = randomBytes(32);
  const scopes = new Map<string, Scope>();
  const observation = (caller?: AbortSignal) => {
    const signal = retirement && caller ? AbortSignal.any([retirement, caller]) : retirement ?? caller;
    signal?.throwIfAborted();
    return signal;
  };
  function assertAuthority(original: string) {
    if (authority() !== original) throw new TunnelDenied("peer_service_denied");
  }
  return {
    async scope(deviceId: string, signal?: AbortSignal): Promise<string | null> {
      signal = observation(signal);
      const current = authority();
      if (!current) return null;
      const probe = AbortSignal.timeout(6_000);
      const deadline = signal ? AbortSignal.any([signal, probe]) : probe;
      const transient = (error: unknown): never => {
        signal?.throwIfAborted();
        assertAuthority(current);
        if (error instanceof TunnelDenied) throw error;
        throw new PeerModelCatalogIdentityUnavailable();
      };
      const reader = await resolve(deviceId, deadline).catch(transient);
      signal?.throwIfAborted();
      assertAuthority(current);
      if (!reader) return null;
      const meta = await reader.read("/meta", { signal: deadline }).catch(transient);
      signal?.throwIfAborted();
      assertAuthority(current);
      if (!meta.ok) {
        await meta.body?.cancel().catch(() => {});
        if ([401, 403].includes(meta.status)) throw new TunnelDenied("peer_service_denied");
        // A legacy route, prior unsupported Relay body shape or a verified target change cannot reopen this bucket.
        if ([400, 404, 409].includes(meta.status)) return null;
        throw new PeerModelCatalogIdentityUnavailable();
      }
      const context = managerContextFromHeaders(meta.headers);
      const identity = await meta.json().catch(transient);
      signal?.throwIfAborted();
      assertAuthority(current);
      if (!context || typeof identity?.rabiGuid !== "string" || !identity.rabiGuid
        || identity.applicationGenerationId !== context.applicationGenerationId || identity.managerInstanceId !== context.managerInstanceId) return null;
      const key = createHmac("sha256", secret).update(JSON.stringify([
        current, deviceId, reader.fingerprint, identity.rabiGuid, context.applicationGenerationId, context.managerInstanceId, context.metadataRevision
      ])).digest("hex");
      scopes.delete(key);
      scopes.set(key, { authority: current, deviceId, context, reader, expiresAt: Date.now() + 60_000 });
      while (scopes.size > 32) scopes.delete(scopes.keys().next().value!);
      return key;
    },

    async read(deviceId: string, source: Catalog, key: string, signal?: AbortSignal): Promise<ReadResult> {
      signal = observation(signal);
      const scope = scopes.get(key);
      if (!scope || scope.deviceId !== deviceId || scope.expiresAt <= Date.now()) {
        return { status: 409, body: { error: "peer_model_preview_scope_changed" } };
      }
      assertAuthority(scope.authority);
      const response = await scope.reader.read(catalogs[source], {
        signal, headers: {
          [EXPECTED_MANAGER_GENERATION_HEADER]: scope.context.applicationGenerationId,
          [EXPECTED_MANAGER_INSTANCE_HEADER]: scope.context.managerInstanceId
        }
      });
      try {
        signal?.throwIfAborted();
        assertAuthority(scope.authority);
        if (!response.ok) return { status: response.status, body: { error: "peer_model_catalog_unavailable" } };
        if (!sameManager(managerContextFromHeaders(response.headers), scope.context)) {
          return { status: 409, body: { error: "peer_model_preview_scope_changed" } };
        }
        const data: unknown = await response.json();
        signal?.throwIfAborted();
        assertAuthority(scope.authority);
        return { status: 200, body: { scope: key, data } };
      } finally {
        if (!response.bodyUsed) await response.body?.cancel().catch(() => {});
      }
    }
  };
}
