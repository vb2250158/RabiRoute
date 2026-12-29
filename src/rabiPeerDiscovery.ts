import { getTimeoutMs } from "./shared/timeoutSettings.js";
import { rabiPcVersionFromCapabilities } from "./shared/rabiPcVersionContract.js";

export type DiscoveredRabiPeer = {
  id: string; guid?: string; name: string; deviceKind: string; online: boolean; capabilities: string[]; peerUrls: string[];
  rabiPcVersion?: string | null;
  legacyIds?: string[];
};
export function peerDeviceKind(value: unknown): string {
  const kind = typeof value === "string" ? value.trim().toLowerCase() : "";
  return /^[a-z][a-z0-9._-]{0,31}$/.test(kind) ? kind : "unknown";
}

/** Counts registrations, not physical computers. Unknown legacy identities remain unknown. */
export function peerDiscoveryPage<T extends { deviceKind?: string; online: boolean }>(peers: T[], query: URLSearchParams) {
  const kind = query.get("deviceKind");
  const online = query.get("online");
  if (kind !== null && peerDeviceKind(kind) !== kind) throw new Error("Invalid deviceKind filter.");
  if (online !== null && online !== "true" && online !== "false") throw new Error("Invalid online filter.");
  const selected = peers.map(peer => ({ ...peer, deviceKind: peerDeviceKind(peer.deviceKind) }))
    .filter(peer => kind === null || peer.deviceKind === kind)
    .filter(peer => online === null || peer.online === (online === "true"));
  const byDeviceKind: Record<string, number> = Object.create(null);
  for (const peer of selected) byDeviceKind[peer.deviceKind] = (byDeviceKind[peer.deviceKind] ?? 0) + 1;
  return { peers: selected, summary: { total: selected.length, online: selected.filter(peer => peer.online).length, byDeviceKind } };
}
export async function discoverRabiPeers(relay: { url: string; token: string; deviceId: string; deviceGuid: string }, caller?: AbortSignal): Promise<DiscoveredRabiPeer[]> {
  if (!relay.url.trim() || !relay.token.trim()) throw new Error("RabiLink Relay is not configured.");
  // This is a capability directory: the connected local PC is eligible too.
  // Transport requests still name their destination explicitly.
  const params = new URLSearchParams();
  const timeout = getTimeoutMs("backend.rabiPeerDiscovery.discoverRabiPeers.AbortSignal.timeout.request", 5_000);
  const controller = new AbortController();
  const signal = caller ? AbortSignal.any([controller.signal, caller]) : controller.signal;
  const read = async () => {
    signal.throwIfAborted();
    const response = await fetch(`${relay.url.replace(/\/+$/, "")}/api/rabilink/peers?${params}`, {
      headers: { "x-rabilink-token": relay.token }, redirect: "error", signal
    });
    signal.throwIfAborted();
    if (!response.ok) {
      void response.body?.cancel().catch(() => {});
      throw new Error("RabiLink device discovery failed.");
    }
    return await response.json() as { peers?: unknown } | null;
  };
  // A single flight serves every directory reader. A transport ignoring abort
  // (including while reading the body) must not retain that flight indefinitely.
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      const error = new DOMException("RabiLink device discovery timed out.", "TimeoutError");
      reject(error);
      controller.abort(error);
    }, timeout);
  });
  const body = await Promise.race([read(), deadline]).finally(() => clearTimeout(timer));
  signal.throwIfAborted();
  if (!Array.isArray(body?.peers)) throw new Error("RabiLink device discovery failed.");
  const peers: DiscoveredRabiPeer[] = [];
  const strings = (value: unknown): string[] => Array.isArray(value) ? value.filter(item => typeof item === "string") : [];
  for (const row of body.peers) {
    if (!row || typeof row !== "object" || Array.isArray(row)) continue;
    const peer = row as Record<string, unknown>;
    if (typeof peer.id !== "string" || !peer.id.trim() || typeof peer.online !== "boolean") continue;
    const deviceKind = peerDeviceKind(peer.deviceKind);
    const capabilities = strings(peer.capabilities);
    const legacyIds = Array.isArray(peer.legacyIds) ? strings(peer.legacyIds).filter(id => /^legacy-[a-f0-9]{32}$/.test(id)) : undefined;
    peers.push({ id: peer.id, guid: typeof peer.guid === "string" ? peer.guid : undefined,
      name: typeof peer.name === "string" ? peer.name : peer.id, online: peer.online, deviceKind, capabilities,
      peerUrls: strings(peer.peerUrls), legacyIds, rabiPcVersion: deviceKind === "pc" ? rabiPcVersionFromCapabilities(capabilities) : null });
  }
  return peers;
}
