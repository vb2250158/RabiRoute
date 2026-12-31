import { getTimeoutMs } from "../shared/timeoutSettings.js";
import { readFileSync, writeFileSync, mkdirSync, renameSync } from "node:fs";
import path from "node:path";
import { Bonjour, type Browser, type Service } from "bonjour-service";
import { randomUUID, verify, createHash, sign } from "node:crypto";
import type http from "node:http";
import { setTimeout as sleep } from "node:timers/promises";
import type { Duplex } from "node:stream";
import { WebSocketServer } from "ws";
import { connectWebsocket, websocketChannel, type TunnelChannel } from "./channel.js";
import { isTunnelPublicKey, loadTunnelIdentity, TunnelDenied, type TunnelGrant } from "./security.js";
import { establishTunnel, type TunnelSession } from "./session.js";
import { PeerConnections, reverseLanConnectTimeoutMs, type TunnelCandidate } from "./connections.js";
import { TunnelRtc } from "./rtc.js";
import { proxyTunnel, proxyTunnelUpgrade, peerProxyRequestHeaders, PEER_PROXY_TRANSPORT_HEADER, serveTunnel, tunnelFetch, tunnelHeaders, type TunnelService } from "./http.js";
import type { DiscoveredRabiPeer } from "../rabiPeerDiscovery.js";
import type { PeerCall } from "../rabiPeerClient.js";
import { PERSONA_PEER_SERVICE, PERSONA_REFERENCE_CAPABILITY, personaPeerRequestAllowed } from "../shared/personaPeerService.js";
import { fetchAccountHost, proxyAccountHost, type AccountProxyRelay } from "../manager/rabiLinkHostAccountProxy.js";
import { rabiLinkTransportAssertionPresent } from "../manager/rabiLinkAgentDeviceConnection.js";
import type { PeerConnectionStatus, TunnelTransport } from "../shared/peerTunnelContract.js";
import { issueInternalManagerHopHeaders } from "../shared/internalManagerHop.js";
import type { ApiUpgradeInput, ApiHttpProxyInput } from "../manager/apiOperationContract.js";
import { openPeerEvents, PEER_EVENT_LIMITS } from "./events.js";
import { createPeerModelCatalogPreview } from "./modelCatalogPreview.js";

type Config = { selectedDeviceId: string; accountSelections?: Record<string, string>; trustedDevices: TunnelGrant[]; services: Record<string, TunnelService> };
// The Relay directory accepts up to eight advertised addresses per peer.
const LAN_CANDIDATE_LIMIT = 8;
const PEER_FILE_REQUEST_LIMIT = 16 * 1024;
// One file.read reply carries at most 64 KiB of file data and its JSON/base64 envelope.
const PEER_FILE_RESPONSE_LIMIT = 160 * 1024;
const PEER_MANAGER_READ_RESPONSE_LIMIT = 2 * 1024 * 1024;

export class PeerRequestNotDispatchedError extends Error {
  constructor(readonly stage: "directory" | "connection", cause: unknown) {
    super(`Peer request stopped during ${stage}; the original HTTP request was not dispatched.`, { cause });
  }
}

async function waitForPeer<T>(pending: Promise<T>, signal?: AbortSignal | null): Promise<T> {
  if (!signal) return pending;
  // Discovery and dial promises belong to the connection pool. Cancelling
  // one HTTP request must release its wait without cancelling another caller.
  let abort!: () => void;
  const cancelled = new Promise<never>((_, reject) => {
    abort = () => reject(signal.reason);
    signal.addEventListener("abort", abort, { once: true });
    if (signal.aborted) abort();
  });
  try {
    const value = await Promise.race([cancelled, pending]);
    signal.throwIfAborted();
    return value;
  } finally {
    signal.removeEventListener("abort", abort);
  }
}

function computerJsonRequest(service: string | undefined, pathname: string, method: string | undefined, headers: Headers) {
  return service === "manager" && method?.toUpperCase() === "POST"
    && /^\/api\/lan-agent\/instances\/[^/%?]+\/computer$/.test(pathname)
    && /^application\/json(?:\s*;|$)/i.test(headers.get("content-type") ?? "")
    && !headers.get("accept")?.includes("text/event-stream");
}

function computerRead(bytes: Buffer) {
  try {
    const value = JSON.parse(bytes.toString("utf8"));
    if (typeof value?.path !== "string") return;
    if (value.action === "file.stat") return "file.stat";
    if (value.action === "file.read" && typeof value.version === "string"
      && Number.isSafeInteger(value.offset) && value.offset >= 0) return "file.read";
  } catch { /* The target owns JSON validation for other requests. */ }
}

function recoverableManagerRead(service: string | undefined, pathname: string, method: string, headers: Headers, bytes?: Buffer) {
  if (service !== "manager" || headers.get("accept")?.includes("text/event-stream")) return;
  const computer = bytes && computerJsonRequest(service, pathname, method, headers) && computerRead(bytes);
  if (computer) return { limit: PEER_FILE_RESPONSE_LIMIT, waitMs: 0, error: "peer_file_error_response_incomplete" };
  if (method !== "GET" && method !== "HEAD") return;
  const [route = "", query] = pathname.split("?", 2);
  const agentDirectoryRead = query === undefined && ["/api/agent-adapters/catalog", "/api/agent-adapters/setup"].includes(route);
  if (agentDirectoryRead || ["/meta", "/health", "/api/lan-agent/instances"].includes(route)) {
    return { limit: PEER_MANAGER_READ_RESPONSE_LIMIT, waitMs: 0, error: "peer_read_error_response_incomplete" };
  }
  if (method === "GET" && /^\/api\/lan-agent\/instances\/[^/%]+\/terminals(?:\/[^/%]+)?$/.test(route)) {
    const wait = new URLSearchParams(query).get("waitMs") ?? "0";
    const waitMs = Number(wait);
    if (/^[0-9]+$/.test(wait) && Number.isSafeInteger(waitMs) && waitMs <= getTimeoutMs("agent.terminalWait", 25_000)) {
      return { limit: PEER_MANAGER_READ_RESPONSE_LIMIT, waitMs, error: "peer_read_error_response_incomplete" };
    }
  }
}

function canUseAccountBeforeDispatch(service: string | undefined, pathname: string, method: string, headers: Headers) {
  return service === "manager" && method === "POST"
    && /^\/api\/lan-agent\/instances\/[^/%?]+\/(?:computer|terminals)$/.test(pathname)
    && /^application\/json(?:\s*;|$)/i.test(headers.get("content-type") ?? "")
    && !headers.get("accept")?.includes("text/event-stream");
}

function peerFetchHeaders(headers: Record<string, string | string[]>) {
  const result = new Headers();
  for (const [name, values] of Object.entries(headers)) {
    for (const value of Array.isArray(values) ? values : [values]) result.append(name, value);
  }
  return result;
}

async function inspectComputerRequest(input: ApiHttpProxyInput, pathname: string, headers: Headers) {
  const length = Number(input.request.headers["content-length"]);
  if (!computerJsonRequest(input.path.service, pathname, input.request.method, headers) || rabiLinkTransportAssertionPresent(input.request)
    || !Number.isSafeInteger(length) || length < 1 || length > PEER_FILE_REQUEST_LIMIT) return;
  const bytes = Buffer.alloc(length);
  let offset = 0;
  for await (const chunk of input.request) {
    input.signal.throwIfAborted();
    if (offset + chunk.length > length) throw new Error("Unexpected computer request size.");
    bytes.set(chunk, offset);
    offset += chunk.length;
  }
  if (offset !== length) throw new Error("Incomplete computer request body.");
  return bytes;
}
export const APPLICATION_ACCESS_CAPABILITY = "rabilink-application-access-v1";
export const REVERSE_LAN_CAPABILITY = "peer-reverse-lan-v1";
export const APPLICATION_BOOTSTRAP_DOMAIN = "rabi-application-bootstrap-v1";
export const DEVICE_DELEGATION_DOMAIN = "rabi-device-delegation-v1";
export type DeviceConnectionAuthority = { sourceDeviceId: string; scope: string; issuedAt: number; assertCurrent(): void };
type DeviceGrant = TunnelGrant & { kind: "device"; epoch: string; expiresAt: number; proofExpiresAt: number; nonce: string; timer: ReturnType<typeof setTimeout> };
type ReverseLanInvitation = { source: string; accept(channel: TunnelChannel): void };
export class PeerTunnelRuntime {
  private readonly file: string;
  private readonly rtc = new TunnelRtc();
  private readonly websocket = new WebSocketServer({ noServer: true, maxPayload: 40_000, perMessageDeflate: false });
  private readonly incoming = new Set<TunnelSession>();
  private readonly reverseLanInvitations = new Map<string, ReverseLanInvitation>();
  private readonly controller = new AbortController();
  private readonly observations = new AbortController();
  private accepting = 0;
  private bonjour?: Bonjour;
  private lanBrowser?: Browser;
  private lanPublication?: Service;
  private readonly lanPeers = new Map<string, DiscoveredRabiPeer>();
  readonly connections: PeerConnections;
  private peers: DiscoveredRabiPeer[] = [];
  private directoryFlight?: Promise<DiscoveredRabiPeer[]>;
  private directoryAt = 0;
  private readonly applicationBootstrapFlights = new Map<string, Promise<void>>();
  private readonly applicationBootstrapReady = new Map<string, { scope: string; publicKey: string }>();
  private readonly sessionScopes = new WeakMap<TunnelSession, string>();
  private readonly deviceGrants = new Map<string, DeviceGrant>();
  private readonly pending = new Set<Promise<unknown>>();
  private directoryAccount?: AccountProxyRelay;
  private readonly accountProbes = new Map<string, Pick<PeerConnectionStatus, "state" | "transport" | "latencyMs" | "measuredAt">>();
  private readonly revokedAccountPeers = new Set<string>();
  private retirement?: Promise<void>;
  private incomingCloseFailure?: { error: unknown };
  readonly identity;
  readonly modelCatalogPreview = createPeerModelCatalogPreview(() => {
    if (this.controller.signal.aborted) return;
    const account = this.options.accountRelay?.();
    if (account) return createHash("sha256").update(JSON.stringify([account.url, account.accountId, account.token])).digest("hex");
    if (!this.applicationConnectionAllowed()) return;
    return this.bootstrapScope();
  }, (deviceId, signal) => this.modelCatalogReader(deviceId, signal), this.observations.signal);
  private track<T>(work: Promise<T>): Promise<T> {
    this.pending.add(work);
    void work.then(() => this.pending.delete(work), () => this.pending.delete(work));
    return work;
  }
  constructor(private readonly options: {
    dataDir: string; deviceId: string; generation: string; readOnly?: boolean;
    discover(): Promise<DiscoveredRabiPeer[]>;
    signal(call: PeerCall, signal?: AbortSignal): Promise<unknown>;
    relay(): { url: string; token: string };
    accountRelay?(): AccountProxyRelay | undefined;
    accountTunnel?(): PeerTunnelRuntime | undefined;
    lanScope?: "account";
    services(): Record<string, TunnelService>;
    onStatus(value: unknown): void;
    allowControl?(request: http.IncomingMessage, url: URL): boolean;
    allowApplicationConnection(): boolean;
  }) {
    this.file = path.join(options.dataDir, "tunnel.json");
    this.identity = loadTunnelIdentity(path.join(options.dataDir, "tunnel-identity.json"), options.deviceId, options.generation, { persist: !options.readOnly });
    this.connections = new PeerConnections((peer, transport, signal) => this.connect(peer, transport, signal));
    this.connections.select(this.config().selectedDeviceId);
    this.connections.on("status", value => options.onStatus(value));
  }
  private config(): Config {
    try {
      const bytes = readFileSync(this.file); if (bytes.length > 65_536) throw new Error("Tunnel config too large.");
      const value = JSON.parse(bytes.toString()) as Config;
      if (typeof value.selectedDeviceId !== "string" || !Array.isArray(value.trustedDevices) || value.trustedDevices.some(grant => typeof grant.deviceId !== "string" || typeof grant.publicKey !== "string" || !Array.isArray(grant.services) || grant.services.some(service => typeof service !== "string") || grant.bootstrapScope !== undefined && (typeof grant.bootstrapScope !== "string" || !/^[a-f0-9]{64}$/.test(grant.bootstrapScope)))) throw new Error("Invalid tunnel grants.");
      return { ...value, services: value.services || {} };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return { selectedDeviceId: "", trustedDevices: [], services: {} };
      throw error; // Corrupt authorization must fail closed, not reset selection to local.
    }
  }
  private accountSelectionKey(account: AccountProxyRelay) { return createHash("sha256").update(`${account.url}\n${account.accountId}`).digest("hex"); }
  selected() {
    const config = this.config(), account = this.options.accountRelay?.();
    if (!account) return config.selectedDeviceId;
    const id = config.accountSelections?.[this.accountSelectionKey(account)];
    if (typeof id !== "string") return "";
    return this.directoryAccount?.token === account.token && this.directoryAccount?.url === account.url
      ? this.findAccountPeer(id)?.id ?? id : id;
  }
  private controlAllowed(request: http.IncomingMessage, url: URL): boolean {
    return this.options.allowControl ? this.options.allowControl(request, url) : ["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(request.socket.remoteAddress || "");
  }
  private grant(id: string): TunnelGrant & { epoch?: string } {
    if (this.revokedAccountPeers.has(id)) throw new TunnelDenied("peer_service_denied");
    if (id.startsWith("glasses-")) {
      const device = this.deviceGrants.get(id);
      if (!device || device.expiresAt <= Date.now() || !this.applicationConnectionAllowed() || device.bootstrapScope !== this.bootstrapScope()) throw new TunnelDenied("peer_device_authority_expired");
      return device;
    }
    const grant = this.config().trustedDevices.find(item => item.deviceId === id);
    if (!grant) throw new TunnelDenied("peer_device_not_trusted");
    if (!this.applicationConnectionAllowed() || grant.bootstrapScope !== this.bootstrapScope()) throw new TunnelDenied("peer_service_denied");
    return grant;
  }
  private applicationConnectionAllowed(): boolean {
    return !this.options.readOnly && !this.controller.signal.aborted && this.options.allowApplicationConnection()
      && Boolean(this.options.relay().token.trim());
  }
  private bootstrapScope() { const relay=this.options.relay(); return createHash("sha256").update(relay.url.replace(/\/+$/,"")+"\n"+relay.token).digest("hex"); }
  async grantDeviceConnection(input: unknown, authority: DeviceConnectionAuthority) {
    const value = input as { source?: string; publicKey?: string; target?: string; expiresAt?: number; nonce?: string; signature?: string };
    const assertCurrent = () => {
      authority.assertCurrent();
      if (!this.applicationConnectionAllowed() || authority.scope !== this.bootstrapScope()
        || !/^glasses-[a-f0-9]{16}$/.test(authority.sourceDeviceId)
        || !Number.isSafeInteger(authority.issuedAt) || authority.issuedAt > Date.now()
        || Date.now() >= authority.issuedAt + 45_000) throw new TunnelDenied("peer_device_authority_expired");
    };
    assertCurrent();
    if (!value || value.source !== authority.sourceDeviceId || value.target !== this.identity.deviceId
      || !isTunnelPublicKey(value.publicKey) || !Number.isSafeInteger(value.expiresAt)
      || value.expiresAt! <= Date.now() || value.expiresAt! > authority.issuedAt + 45_000
      || typeof value.nonce !== "string" || !/^[A-Za-z0-9_-]{32,128}$/.test(value.nonce)
      || typeof value.signature !== "string" || !/^[A-Za-z0-9+/]{86}==$/.test(value.signature)) throw new TunnelDenied("peer_device_bootstrap_denied");
    const fields = { source: value.source, publicKey: value.publicKey, target: value.target, expiresAt: value.expiresAt, nonce: value.nonce };
    if (!verify(null, Buffer.from(DEVICE_DELEGATION_DOMAIN + JSON.stringify(fields)), value.publicKey, Buffer.from(value.signature, "base64"))) throw new TunnelDenied("peer_signature_denied");
    assertCurrent();
    const prior = this.deviceGrants.get(value.source);
    if (prior?.nonce === value.nonce && (prior.publicKey !== value.publicKey || prior.proofExpiresAt !== value.expiresAt)) throw new TunnelDenied("peer_device_bootstrap_denied");
    const sameLease = prior && prior.publicKey === value.publicKey && prior.expiresAt > Date.now() && prior.bootstrapScope === authority.scope;
    const epoch = sameLease ? prior.epoch : randomUUID();
    // Replaying an earlier signed renewal cannot reduce or extend a newer lease.
    const expiresAt = sameLease ? Math.max(prior.expiresAt, value.expiresAt!) : value.expiresAt!;
    if (prior) clearTimeout(prior.timer);
    if (!sameLease) for (const session of this.incoming) if (session.remote.deviceId === value.source) session.close();
    if (!prior) {
      for (const [id, stale] of this.deviceGrants) if (stale.expiresAt <= Date.now()) {
        clearTimeout(stale.timer); this.deviceGrants.delete(id);
      }
      if (this.deviceGrants.size >= 512) throw new TunnelDenied("peer_device_capacity_exceeded");
    }
    const timer = setTimeout(() => {
      const current = this.deviceGrants.get(value.source!);
      if (current?.epoch === epoch && current.expiresAt <= Date.now()) {
        for (const session of this.incoming) if (session.remote.deviceId === value.source) session.close();
        this.deviceGrants.delete(value.source!);
      }
    }, Math.max(1, expiresAt - Date.now()));
    timer.unref();
    this.deviceGrants.set(value.source, { kind: "device", deviceId: value.source, publicKey: value.publicKey,
      services: [], bootstrapScope: authority.scope, epoch, expiresAt, proofExpiresAt: value.expiresAt!, nonce: value.nonce, timer });
    return { sourceDeviceId: value.source, deviceId: this.identity.deviceId, publicKey: this.identity.publicKey,
      generation: this.identity.generation, managerGeneration: this.options.generation, expiresAt, epoch };
  }
  assertControl(request: http.IncomingMessage, url: URL, mutation = false): void {
    if (this.controller.signal.aborted || !this.controlAllowed(request, url)) throw new TunnelDenied("peer_service_denied");
    if (mutation && this.options.readOnly) throw new TunnelDenied("manager_read_only");
  }
  events(ids: string[], assertCurrent: () => void) { return openPeerEvents(this.connections, this.controller.signal, ids, assertCurrent); }
  async select(id: string, assertCurrent?: () => void) {
    assertCurrent?.();
    if (this.options.readOnly) throw new TunnelDenied("manager_read_only");
    const account = this.options.accountRelay?.();
    if (id) {
      await this.ensureApplicationConnection(id);
      assertCurrent?.();
      const peer = await this.target(id);
      assertCurrent?.();
      if (!peer.supported) throw new Error("peer_upgrade_required");
      id = peer.id;
    }
    assertCurrent?.();
    if (account) this.assertAccountRelay(account);
    else if (this.options.accountRelay?.()) throw new TunnelDenied("peer_service_denied");
    const config = this.config();
    if (account) (config.accountSelections ??= {})[this.accountSelectionKey(account)] = id;
    else config.selectedDeviceId = id;
    mkdirSync(path.dirname(this.file), { recursive: true });
    const temp = this.file + "." + randomUUID() + ".tmp";
    writeFileSync(temp, JSON.stringify(config, null, 2), { flag: "wx", mode: 0o600 }); renameSync(temp, this.file);
    this.connections.select(id); this.connections.emit("selection", { selectedDeviceId: id }); this.options.onStatus({ selectedDeviceId: id });
    if (account) this.options.accountTunnel?.()?.connections.select(id);
  }
  startLanDiscovery(port: number) {
    if (this.options.readOnly || this.bonjour || !Number.isInteger(port) || port < 1) return;
    this.bonjour = new Bonjour({}, () => { /* LAN discovery may be unavailable; other transports remain usable. */ });
    this.lanPublication = this.bonjour.publish({ name: "RabiTunnel-" + this.options.generation.slice(0, 12), type: "rabitunnel", protocol: "tcp", port,
      txt: { protocol: "1", deviceId: this.identity.deviceId, generation: this.identity.generation, personaReference: "1", applicationAccess: "1", reverseLan: "1" } });
    this.lanBrowser = this.bonjour.find({ type: "rabitunnel", protocol: "tcp" });
    this.lanBrowser.on("up", service => {
      const id = String(service.txt?.deviceId || "");
      if (!id || id === this.identity.deviceId || String(service.txt?.protocol) !== "1" || this.lanPeers.size >= 32) return;
      try { this.grant(id); } catch { return; }
      const addresses = (service.addresses || []).filter(value => /^\d+\.\d+\.\d+\.\d+$/.test(value)).slice(0, LAN_CANDIDATE_LIMIT);
      const known = this.peers.find(peer => peer.id === id);
      const capabilities = ["peer-tunnel-v1", ...(String(service.txt?.personaReference) === "1" ? [PERSONA_REFERENCE_CAPABILITY] : []),
        ...(String(service.txt?.applicationAccess) === "1" ? [APPLICATION_ACCESS_CAPABILITY] : []),
        ...(String(service.txt?.reverseLan) === "1" ? [REVERSE_LAN_CAPABILITY] : [])];
      const peer: DiscoveredRabiPeer = { id, name: known?.name || id, online: true, deviceKind: "pc", capabilities,
        peerUrls: addresses.map(address => "http://" + address + ":" + service.port) };
      this.lanPeers.set(id, peer);
      void this.connections.reconsider(this.candidate(peer));
      this.options.onStatus(this.connections.snapshot(this.candidate(peer)));
    });
    this.lanBrowser.on("down", service => { this.lanPeers.delete(String(service.txt?.deviceId || "")); });
  }
  private mergedPeers() {
    if (this.options.accountRelay?.()) return this.peers;
    const map = new Map(this.peers.map(peer => [peer.id, peer]));
    for (const [id, peer] of this.lanPeers) {
      const old = map.get(id); map.set(id, { ...peer, name: old?.name || peer.name, capabilities: [...new Set([...peer.capabilities, ...(old?.capabilities || [])])], peerUrls: [...new Set([...peer.peerUrls, ...(old?.peerUrls || [])])].slice(0, LAN_CANDIDATE_LIMIT) });
    }
    return [...map.values()];
  }
  // On replacement the control registry drains before stop(). Release only
  // observers here. Accepted selections and bootstraps still own their waits.
  stopObservations() { this.observations.abort(); }
  private observationSignal(caller?: AbortSignal) {
    return caller ? AbortSignal.any([this.observations.signal, caller]) : this.observations.signal;
  }
  // The separate registration list uses the application Relay, even when the
  // server directory is account-scoped. Cancel its read, never a shared dial.
  async observeDiscovery<T>(read: (signal: AbortSignal) => Promise<T>, caller?: AbortSignal): Promise<T> {
    const signal = this.observationSignal(caller);
    signal.throwIfAborted();
    return waitForPeer(read(signal), signal);
  }
  async directory(force = false, mode?: "observation") {
    const observer = mode === "observation" ? this.observations.signal : undefined;
    observer?.throwIfAborted();
    this.controller.signal.throwIfAborted();
    const account = this.options.accountRelay?.();
    if (account?.token !== this.directoryAccount?.token || account?.url !== this.directoryAccount?.url) {
      this.directoryAccount = account;
      this.directoryFlight = undefined;
      this.directoryAt = 0;
      this.peers = [];
      this.accountProbes.clear();
    }
    if (!this.directoryFlight && (force || Date.now() - this.directoryAt > 5_000)) {
      // Discovery is supplied by the shared host. Fence this owner's cache
      // at native stop even when the provider cannot cancel its own request.
      const flight = waitForPeer(this.options.discover(), this.controller.signal).then(peers => {
        this.controller.signal.throwIfAborted();
        if (this.directoryFlight === flight) { this.peers = peers; this.directoryAt = Date.now(); }
        return peers;
      }).catch(error => {
        if (this.controller.signal.aborted || this.directoryFlight !== flight) throw error;
        if (!this.lanPeers.size && !this.peers.length) throw error;
        this.directoryAt = Date.now(); this.peers = this.peers.map(peer => ({ ...peer, online: false })); return this.peers;
      });
      this.directoryFlight = flight;
      void flight.finally(() => { if (this.directoryFlight === flight) this.directoryFlight = undefined; }).catch(() => {});
    }
    if (this.directoryFlight) await waitForPeer(this.directoryFlight, observer);
    if (this.options.accountRelay?.()?.token !== account?.token) throw new TunnelDenied("peer_service_denied");
    const peers = this.mergedPeers().filter(peer => peer.id !== this.identity.deviceId && (!account || peer.capabilities.includes("host-account-http-v1"))).map(peer => {
      const native = account && peer.capabilities.includes("host-account-tunnel-v1") ? this.options.accountTunnel?.() : undefined;
      const status = native ? native.connections.snapshot(native.candidate(peer)) : this.connections.snapshot(this.candidate(peer));
      const relayed = account && peer.online ? this.accountProbes.get(peer.id) : undefined;
      const snapshot = relayed && (!native || !status.measuredAt || (relayed.measuredAt ?? 0) > status.measuredAt) ? relayed : undefined;
      // An account Relay forwards the same authenticated Manager HTTP paths, so every peer listed through it
      // stays readable; a real 404 still reports the upgrade.
      return { ...status, ...snapshot, personaSupported: Boolean(account)
        || (peer.capabilities.includes(PERSONA_REFERENCE_CAPABILITY) && peer.capabilities.includes(APPLICATION_ACCESS_CAPABILITY)) };
    });
    return { selectedDeviceId: this.selected(), peers };
  }
  private candidate(peer: DiscoveredRabiPeer): TunnelCandidate & DiscoveredRabiPeer {
    if (this.options.accountRelay?.() && peer.capabilities.includes("host-account-http-v1")) return { ...peer, supported: true, trusted: true };
    let trusted = false; try { this.grant(peer.id); trusted = true; } catch { /* A pin is not a current application connection. */ }
    return { ...peer, supported: peer.capabilities.includes("peer-tunnel-v1") && peer.capabilities.includes(APPLICATION_ACCESS_CAPABILITY),
      trusted, reverseLan: !peer.id.startsWith("glasses-") && peer.capabilities.includes(REVERSE_LAN_CAPABILITY) };
  }
  private findAccountPeer(id: string) {
    return this.peers.find(peer => peer.id === id) ?? this.peers.find(peer => peer.legacyIds?.includes(id));
  }
  private async target(id: string) {
    await this.directory();
    const peer = this.options.accountRelay?.() ? this.findAccountPeer(id) : this.mergedPeers().find(item => item.id === id);
    if (!peer) throw new Error("peer_not_discovered"); return this.candidate(peer);
  }
  async session(id: string, probe = false, signal?: AbortSignal): Promise<TunnelSession> {
    const account = this.options.accountRelay?.();
    if (account) {
      const { tunnel, deviceId } = await this.accountPeerRoute(id, account);
      signal?.throwIfAborted();
      if (!tunnel) throw new Error("peer_upgrade_required");
      return tunnel.session(deviceId, probe, signal);
    }
    await this.ensureApplicationConnection(id);
    signal?.throwIfAborted();
    const grant = this.grant(id);
    const target = await this.target(id);
    signal?.throwIfAborted();
    const session = await this.connections.get(target, probe);
    this.assertSessionIdentity(session, grant);
    return session;
  }

  async establishedDirectSession(id: string): Promise<{ session: TunnelSession; transport: "lan" | "p2p" }> {
    if (this.options.readOnly || !this.applicationConnectionAllowed()) throw new TunnelDenied("peer_service_denied");
    const direct = this.connections.establishedDirect(await this.target(id));
    this.assertSessionIdentity(direct.session, this.grant(id));
    return direct;
  }

  private assertSessionIdentity(session: TunnelSession, grant: TunnelGrant): void {
    if (session.remote.publicKey !== grant.publicKey) { session.close(); throw new TunnelDenied("peer_identity_changed"); }
    if (this.sessionScopes.get(session) !== this.bootstrapScope()) { session.close(); throw new TunnelDenied("peer_service_denied"); }
  }
  async probe(ids: string[], assertCurrent?: () => void, caller?: AbortSignal) {
    const signal = this.observationSignal(caller);
    const check = () => { signal.throwIfAborted(); assertCurrent?.(); };
    check();
    if (ids.length > PEER_EVENT_LIMITS.ids) throw new Error("At most ten visible peers may be probed.");
    const account = this.options.accountRelay?.();
    if (account) {
      await Promise.all(ids.map(async id => {
        check();
        const peer = await waitForPeer(this.target(id).catch(() => undefined), signal);
        check();
        this.assertAccountRelay(account);
        if (!peer?.online) return;
        const { tunnel, deviceId } = await this.accountPeerRoute(id, account, peer);
        check();
        if (tunnel) {
          try {
            const session = await this.acquireAccountSession(tunnel.session(deviceId, true, signal), true, signal);
            check();
            this.assertAccountRelay(account);
            if (session) { this.accountProbes.delete(deviceId); return; }
          } catch (error) {
            check();
            this.assertAccountRelay(account);
            if (error instanceof TunnelDenied) return;
            throw error;
          }
        }
        const start = performance.now();
        let connected = false;
        try {
          const result = await fetchAccountHost(account, deviceId, "manager", "/meta", {
            signal: AbortSignal.any([signal, AbortSignal.timeout(getTimeoutMs("peer.accountReadFallback", 6_000))])
          }, () => { check(); this.assertAccountRelay(account); });
          connected = result.ok;
          await result.body?.cancel();
        } catch { /* Report a failed probe without changing the Relay registration. */ }
        check();
        this.assertAccountRelay(account);
        const snapshot = { state: connected ? "connected" : "failed", transport: connected ? "relay" : null,
          latencyMs: connected ? Math.round(performance.now() - start) : null, measuredAt: Date.now() } as const;
        this.accountProbes.set(deviceId, snapshot);
        this.connections.emit("status", { ...this.connections.snapshot(peer), ...snapshot });
      }));
      check();
      return waitForPeer(this.directory(true), signal);
    }
    await Promise.all(ids.map(async id => {
      check();
      try { await waitForPeer(this.session(id, true, signal), signal); }
      catch { /* Status remains visible in the directory. */ }
      check();
    }));
    check();
    return waitForPeer(this.directory(), signal);
  }
  /** Authenticate the current application once before using any offered service. */
  async ensureApplicationConnection(id: string): Promise<void> {
    if (this.options.readOnly) throw new TunnelDenied("manager_read_only");
    const account = this.options.accountRelay?.();
    if (account) {
      const peer = await this.target(id);
      this.assertAccountRelay(account);
      if (!peer.capabilities.includes("host-account-http-v1") || !peer.online) throw new TunnelDenied("peer_service_denied");
      const { tunnel, deviceId } = await this.accountPeerRoute(id, account, peer);
      await tunnel?.ensureApplicationConnection(deviceId);
      return;
    }
    if (!this.applicationConnectionAllowed()) throw new TunnelDenied("peer_service_denied");
    // A delegated Eye lease is already authenticated; it must never use application TOFU.
    if (id.startsWith("glasses-")) { this.grant(id); return; }
    const scope = this.bootstrapScope();
    const prior = this.config().trustedDevices.find(grant => grant.deviceId === id);
    const ready = this.applicationBootstrapReady.get(id);
    if (ready?.scope === scope && ready.publicKey === prior?.publicKey && prior.bootstrapScope === scope) return;
    const pending = this.applicationBootstrapFlights.get(id);
    if (pending) return pending;
    const flight = this.bootstrapApplicationConnection(id, scope);
    this.applicationBootstrapFlights.set(id, flight);
    try { await flight; }
    finally { if (this.applicationBootstrapFlights.get(id) === flight) this.applicationBootstrapFlights.delete(id); }
  }
  revokeAccountPeer(id: string) {
    this.revokedAccountPeers.add(id);
    this.applicationBootstrapReady.delete(id);
    this.directoryAt = 0;
    this.connections.revoke(id);
    for (const session of this.incoming) if (session.remote.deviceId === id) void session.close();
  }
  async remoteGeneration(id: string): Promise<string> {
    const account = this.options.accountRelay?.();
    if (!account) return (await this.session(id)).remote.generation;
    const { tunnel, deviceId } = await this.accountPeerRoute(id, account);
    if (tunnel) return (await tunnel.session(deviceId)).remote.generation;
    const response = await this.fetch(id, "manager", "/meta");
    if (!response.ok) { await response.body?.cancel(); throw new Error("Remote Manager identity is unavailable."); }
    const result = await response.json() as { applicationGenerationId?: string; managerInstanceId?: string };
    this.assertAccountRelay(account);
    const generation = result.applicationGenerationId || result.managerInstanceId;
    if (typeof generation !== "string" || !generation || generation.length > 128) throw new Error("Remote Manager identity is unavailable.");
    return generation;
  }
  private async bootstrapApplicationConnection(id: string, scope: string): Promise<void> {
    const peer = await this.target(id);
    if (!peer.supported) throw new Error("peer_upgrade_required");
    if (!peer.online) throw new Error("peer_device_offline");
    const fields = { source: this.identity.deviceId, publicKey: this.identity.publicKey, target: id, expiresAt: Date.now() + 30_000 };
    const input = { ...fields, kind: "bootstrap-application", signature: sign(null, Buffer.from(APPLICATION_BOOTSTRAP_DOMAIN + JSON.stringify(fields)), this.identity.privateKey).toString("base64") };
    // One bootstrap gates every transport for this peer. A stalled response body
    // must release the shared flight even if the provider ignores cancellation.
    const deadline = AbortSignal.any([this.controller.signal, AbortSignal.timeout(getTimeoutMs("peer.signal", 20_000))]);
    const reply = await waitForPeer(this.options.signal({ targetDeviceId: id, capability: "transport", operation: "tunnel", input }, deadline), deadline) as { deviceId?: string; publicKey?: string; generation?: string };
    if (!this.applicationConnectionAllowed() || this.bootstrapScope() !== scope) throw new TunnelDenied("peer_service_denied");
    if (reply?.deviceId !== id || typeof reply.generation !== "string" || !reply.generation.trim() || reply.generation.length > 128
      || !isTunnelPublicKey(reply.publicKey)) throw new TunnelDenied("peer_identity_denied");
    const config = this.config();
    const prior = config.trustedDevices.find(grant => grant.deviceId === id);
    if (prior && prior.publicKey !== reply.publicKey) throw new TunnelDenied("peer_identity_changed");
    if (!prior) config.trustedDevices.push({ deviceId: id, publicKey: reply.publicKey, services: [], bootstrapScope: scope });
    else { prior.bootstrapScope = scope; prior.services = []; }
    this.persist(config);
    this.revokedAccountPeers.delete(id);
    this.applicationBootstrapReady.set(id, { scope, publicKey: reply.publicKey });
    this.options.onStatus({ deviceId: id, trusted: true });
  }
  private persist(config: Config): void {
    mkdirSync(path.dirname(this.file), { recursive: true });
    const temporary = this.file + "." + randomUUID() + ".tmp";
    writeFileSync(temporary, JSON.stringify(config, null, 2), { flag: "wx", mode: 0o600 }); renameSync(temporary, this.file);
  }
  async proxySelected(request: http.IncomingMessage, url: URL, response: http.ServerResponse, authorize?: () => void) {
    authorize?.();
    const selected = this.selected();
    if (!selected) throw new Error("No remote server selected.");
    const session = await this.session(selected);
    authorize?.();
    await proxyTunnel(session, "manager", url.pathname + url.search, request, response, authorize);
    authorize?.();
  }
  async fetch(id: string, service: string, pathname: string, init: RequestInit = {}): Promise<Response> {
    return (await this.fetchWithTransport(id, service, pathname, init)).response;
  }

  async fetchWithTransport(id: string, service: string, pathname: string, init: RequestInit = {}, directOnly = false): Promise<{ response: Response; transport: TunnelTransport | undefined }> {
    if (service === PERSONA_PEER_SERVICE && !personaPeerRequestAllowed({ method: init.method || "GET", path: pathname })) throw new TunnelDenied("peer_service_denied");
    const preparedSend = service === "manager" && init.method === "POST" && pathname === "/api/agent/prepared-deliveries";
    const beforeDispatch = async <T>(work: Promise<T>, stage: "directory" | "connection") => {
      try { return await waitForPeer(work, init.signal); }
      catch (error) {
        if (preparedSend) throw new PeerRequestNotDispatchedError(stage, error);
        throw error;
      }
    };
    init.signal?.throwIfAborted();
    const account = this.options.accountRelay?.();
    if (account) {
      if (this.options.readOnly) throw new TunnelDenied("manager_read_only");
      const { tunnel, deviceId } = await beforeDispatch(this.accountPeerRoute(id, account), "directory");
      this.assertAccountRelay(account);
      if (tunnel) {
        if (directOnly) return tunnel.fetchWithTransport(deviceId, service, pathname, init, true);
        const method = (init.method ?? "GET").toUpperCase();
        const headers = new Headers(init.headers);
        const bytes = typeof init.body === "string" && computerJsonRequest(service, pathname, method, headers)
          && Buffer.byteLength(init.body) <= PEER_FILE_REQUEST_LIMIT ? Buffer.from(init.body) : undefined;
        const recoverable = recoverableManagerRead(service, pathname, method, headers, bytes);
        if (recoverable) {
          const result = await this.tryNativeRead(tunnel, deviceId, pathname, { method, headers, bytes, signal: init.signal }, recoverable, () => this.assertAccountRelay(account));
          if (result) {
            const body = method === "HEAD" || [204, 205, 304].includes(result.status) ? null : new Uint8Array(result.body);
            return { response: new Response(body, { status: result.status, headers: peerFetchHeaders(result.headers) }), transport: result.transport };
          }
        } else {
          init.signal?.throwIfAborted();
          const session = await beforeDispatch(
            this.acquireAccountSession(tunnel.session(deviceId), canUseAccountBeforeDispatch(service, pathname, method, headers), init.signal), "connection");
          this.assertAccountRelay(account);
          if (session) return { response: await tunnelFetch(session, service, pathname, init), transport: tunnel.connections.transportOf(session) };
        }
      }
      if (directOnly) throw new TunnelDenied("peer_direct_transport_unavailable");
      return { response: await fetchAccountHost(account, deviceId, service, pathname, init, () => this.assertAccountRelay(account)), transport: "relay" };
    }
    if (directOnly) {
      const { session, transport } = await waitForPeer(this.establishedDirectSession(id), init.signal);
      return { response: await tunnelFetch(session, service, pathname, init), transport };
    }
    const session = await beforeDispatch(this.session(id), "connection");
    return { response: await tunnelFetch(session, service, pathname, init), transport: this.connections.transportOf(session) };
  }
  private async modelCatalogReader(id: string, signal: AbortSignal) {
    const account = this.options.accountRelay?.();
    const target = account ? await waitForPeer(this.accountPeerRoute(id, account), signal) : { tunnel: this, deviceId: id, guid: undefined };
    if (target.tunnel) {
      const { tunnel, deviceId } = target;
      const session = await waitForPeer(tunnel.session(deviceId), signal);
      const authorize = () => {
        if (account) this.assertAccountRelay(account);
        else if (this.options.accountRelay?.()) throw new TunnelDenied("peer_service_denied");
        tunnel.assertSessionIdentity(session, tunnel.grant(deviceId));
      };
      authorize();
      return { fingerprint: session.remote.publicKey, read: async (pathname: string, options: RequestInit) => {
        authorize();
        const response = await tunnelFetch(session, "manager", pathname, options);
        try { authorize(); }
        catch (error) { await response.body?.cancel().catch(() => {}); throw error; }
        return response;
      } };
    }
    if (account && target.guid) {
      const guid = target.guid;
      return { fingerprint: guid, read: (pathname: string, options: RequestInit) =>
        fetchAccountHost(account, target.deviceId, "manager", pathname, options, () => this.assertAccountRelay(account), guid) };
    }
  }
  private async acquireAccountSession(pending: Promise<TunnelSession>, allowFallback: boolean, signal?: AbortSignal | null) {
    if (!allowFallback) return pending;
    const timer = new AbortController();
    try {
      return await Promise.race([
        pending.catch(error => {
          if (error instanceof TunnelDenied || signal?.aborted) throw error;
          return undefined;
        }),
        sleep(getTimeoutMs("peer.accountReadFallback", 6_000), undefined, {
          signal: signal ? AbortSignal.any([timer.signal, signal]) : timer.signal, ref: false
        })
      ]);
    } finally { timer.abort(); }
  }
  private async tryNativeRead(tunnel: PeerTunnelRuntime, deviceId: string, pathname: string,
    { method, headers, bytes, signal }: { method: string; headers: Headers; bytes?: Buffer; signal?: AbortSignal | null },
    policy: NonNullable<ReturnType<typeof recoverableManagerRead>>, authorize: () => void) {
    const attempt = new AbortController();
    const attemptSignal = signal ? AbortSignal.any([signal, attempt.signal]) : attempt.signal;
    let refusal: { status: number; headers: Record<string, string | string[]>; transport: TunnelTransport | undefined } | undefined;
    const receive = async () => {
      const session = await tunnel.session(deviceId);
      authorize();
      attemptSignal.throwIfAborted();
      const response = await tunnelFetch(session, "manager", pathname, {
        method, headers, ...(bytes ? { body: new Uint8Array(bytes) } : {}), signal: attemptSignal
      }, authorize);
      const head = { status: response.status, headers: tunnelHeaders(Object.fromEntries(response.headers), true), transport: tunnel.connections.transportOf(session) };
      if (!response.ok) refusal = head;
      const reader = response.body?.getReader();
      const chunks: Buffer[] = [];
      let size = 0;
      try {
        if (reader) {
          for (;;) {
            const next = await reader.read();
            if (next.done) break;
            authorize();
            size += next.value.byteLength;
            if (size > policy.limit) throw new Error("Peer response exceeds the bounded read size.");
            chunks.push(Buffer.from(next.value));
          }
        }
      } finally { reader?.releaseLock(); }
      return { ...head, body: Buffer.concat(chunks, size) };
    };
    let result;
    try {
      const timeout = Math.min(2_147_483_647, policy.waitMs + getTimeoutMs("peer.accountReadFallback", 6_000));
      result = await Promise.race([receive(), sleep(timeout, undefined, { signal: attemptSignal, ref: false })]);
    } catch (error) {
      authorize();
      signal?.throwIfAborted();
      if (error instanceof TunnelDenied) throw error;
    } finally { attempt.abort(); }
    authorize();
    signal?.throwIfAborted();
    if (result || !refusal) return result;
    const responseHeaders: Record<string, string | string[]> = { ...refusal.headers, "content-type": "application/json" };
    delete responseHeaders["content-encoding"];
    return { ...refusal, headers: responseHeaders, body: Buffer.from(JSON.stringify({ code: -1, error: policy.error })) };
  }
  private assertAccountRelay(account: AccountProxyRelay) {
    const current = this.options.accountRelay?.();
    if (this.controller.signal.aborted || current?.token !== account.token || current?.url !== account.url) throw new TunnelDenied("peer_service_denied");
  }
  private async accountPeerRoute(id: string, account: AccountProxyRelay, target?: DiscoveredRabiPeer) {
    const peer = target ?? await this.target(id);
    this.assertAccountRelay(account);
    if (!peer.capabilities.includes("host-account-tunnel-v1")) return { deviceId: peer.id, guid: peer.guid, tunnel: undefined };
    const tunnel = this.options.accountTunnel?.();
    if (!tunnel) throw new TunnelDenied("peer_service_denied");
    return { deviceId: peer.id, guid: peer.guid, tunnel };
  }
  private relayUrl(room: string) {
    const relay = this.options.relay(); const url = new URL(relay.url);
    if (!["https:", "http:"].includes(url.protocol) || url.username || url.password) throw new Error("Invalid Relay address.");
    url.protocol = url.protocol === "https:" ? "wss:" : "ws:"; url.pathname = "/api/rabilink/tunnel/socket"; url.search = new URLSearchParams({ room }).toString();
    return { url: url.toString(), headers: { "x-rabilink-token": relay.token } };
  }
  private accept(channel: TunnelChannel, source: string) {
    if (this.accepting + this.incoming.size >= 8 || this.controller.signal.aborted) { channel.close(); return; }
    let grant: TunnelGrant & { epoch?: string }; try { grant = this.grant(source); } catch { channel.close(); return; }
    const sessionScope = this.bootstrapScope();
    const sessionEpoch = grant.epoch;
    this.accepting++;
    void this.track(establishTunnel(channel, this.identity, grant, false, AbortSignal.any([this.controller.signal, AbortSignal.timeout(getTimeoutMs("peer.handshake", 5_000))]))
      .then(session => this.serveIncoming(session, source, sessionScope, sessionEpoch))
      .catch(() => channel.close()).finally(() => this.accepting--));
  }
  private async serveIncoming(session: TunnelSession, source: string, sessionScope: string, sessionEpoch?: string) {
    const assertSessionCurrent = () => {
      const current = this.grant(source);
      if (session.closed || current.publicKey !== session.remote.publicKey || current.bootstrapScope !== sessionScope || current.epoch !== sessionEpoch) throw new TunnelDenied("peer_service_denied");
    };
    try { assertSessionCurrent(); } catch (error) { await session.close(); throw error; }
    this.incoming.add(session);
    session.once("close", () => {
      // The transport has stopped accepting streams. Its asynchronous retirement still belongs to shutdown.
      this.incoming.delete(session);
      void this.track(session.close()).catch(error => { this.incomingCloseFailure ??= { error }; });
    });
    serveTunnel(session, () => {
      const builtIn = this.options.services();
      const services = { ...builtIn, ...this.config().services };
      const internalHeaders = (method: string, target: string) => issueInternalManagerHopHeaders({
        kind: "peer", generation: this.options.generation, scope: sessionScope,
        deviceId: session.remote.deviceId, method, target
      }, assertSessionCurrent);
      // Only the application may choose the Manager owner or attest a remote device.
      // serveTunnel strips caller identity headers before adding these owned headers.
      if (builtIn.manager) {
        const headers = { ...builtIn.manager.headers, "x-rabilink-tunnel-device-id": session.remote.deviceId };
        services.manager = { ...builtIn.manager, headers, internalHeaders };
        services[PERSONA_PEER_SERVICE] = { baseUrl: builtIn.manager.baseUrl, headers, internalHeaders, requestAllowed: personaPeerRequestAllowed };
      } else {
        delete services.manager;
        delete services[PERSONA_PEER_SERVICE];
      }
      if (builtIn.resources) services.resources = { ...builtIn.resources, internalHeaders,
        headers: { ...builtIn.resources.headers, "x-rabilink-resource-owner": source } };
      else delete services.resources;
      return services;
    }, () => {
      assertSessionCurrent(); return true;
    });
  }
  async offer(input: unknown): Promise<unknown> {
    if (this.options.readOnly) throw new TunnelDenied("manager_read_only");
    // This entry is owned by the application-authenticated encrypted signal dispatcher.
    // Eye owner identities require the separate, current device-credential lease.
    const bootstrap = input as { kind?: string; source?: string; publicKey?: string; target?: string; expiresAt?: number; signature?: string };
    if (bootstrap?.kind === "bootstrap-application") {
      if (!this.applicationConnectionAllowed()) throw new TunnelDenied("peer_service_denied");
      if (typeof bootstrap.source === "string" && bootstrap.source.startsWith("glasses-")) throw new TunnelDenied("peer_device_bootstrap_required");
      if (typeof bootstrap.source !== "string" || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(bootstrap.source)
          || bootstrap.target !== this.identity.deviceId || typeof bootstrap.publicKey !== "string" || bootstrap.publicKey.length > 2048
          || !Number.isFinite(bootstrap.expiresAt) || bootstrap.expiresAt! < Date.now() || bootstrap.expiresAt! > Date.now() + 60_000)
        throw new TunnelDenied("peer_bootstrap_denied");
      const fields = { source: bootstrap.source, publicKey: bootstrap.publicKey, target: bootstrap.target, expiresAt: bootstrap.expiresAt };
      if (!isTunnelPublicKey(bootstrap.publicKey) || !verify(null, Buffer.from(APPLICATION_BOOTSTRAP_DOMAIN + JSON.stringify(fields)), bootstrap.publicKey, Buffer.from(bootstrap.signature || "", "base64")))
        throw new TunnelDenied("peer_signature_denied");
      const config = this.config();
      const prior = config.trustedDevices.find(grant => grant.deviceId === bootstrap.source);
      if (prior && prior.publicKey !== bootstrap.publicKey) throw new TunnelDenied("peer_identity_changed");
      const scope = this.bootstrapScope();
      if (!prior) config.trustedDevices.push({ deviceId: bootstrap.source, publicKey: bootstrap.publicKey, services: [], bootstrapScope: scope });
      else { prior.services = []; prior.bootstrapScope = scope; }
      this.persist(config);
      this.revokedAccountPeers.delete(bootstrap.source);
      this.applicationBootstrapReady.set(bootstrap.source, { scope, publicKey: bootstrap.publicKey });
      return { deviceId: this.identity.deviceId, generation: this.identity.generation, publicKey: this.identity.publicKey };
    }
    if (typeof bootstrap?.kind === "string" && bootstrap.kind.startsWith("bootstrap-")) throw new TunnelDenied("peer_bootstrap_kind_denied");
    const value = input as { source?: string; kind?: string; sdp?: string; room?: string; invitationId?: string };
    if (!value || typeof value.source !== "string") throw new TunnelDenied("peer_source_required");
    const grant = this.grant(value.source);
    if (this.accepting + this.incoming.size >= 8) throw new Error("Tunnel connection limit reached.");
    if (value.kind === "reverse-lan" && typeof value.invitationId === "string" && /^[a-f0-9-]{36}$/.test(value.invitationId)
      && !value.source.startsWith("glasses-")) {
      const scope = this.bootstrapScope();
      const deadline = AbortSignal.timeout(reverseLanConnectTimeoutMs());
      const signal = AbortSignal.any([this.controller.signal, deadline]);
      this.accepting++;
      let phase = "discovery";
      try {
        // Only discovery is an observation. A registration must drain before native
        // stop, while selections sharing the read and admitted dials retain ownership.
        this.observations.signal.throwIfAborted();
        const peer = await waitForPeer(this.target(value.source), this.observationSignal(signal));
        signal.throwIfAborted();
        this.observations.signal.throwIfAborted();
        phase = "dial";
        const session = await this.raceLan(this.lanDials(peer, async (channel, attempt) =>
          establishTunnel(channel, this.identity, grant, false, attempt), value.invitationId), signal);
        await this.serveIncoming(session, value.source, scope, grant.epoch);
        return { ready: true };
      } catch (error) {
        if (deadline.aborted && !this.controller.signal.aborted) {
          throw new Error(phase === "discovery" ? "peer_reverse_lan_discovery_timeout" : "peer_reverse_lan_dial_timeout", { cause: error });
        }
        throw error;
      } finally { this.accepting--; }
    }
    if (value.kind === "p2p") return this.rtc.offer(value.sdp, channel => this.accept(channel, value.source!));
    if (value.kind === "relay" && typeof value.room === "string" && /^[a-f0-9-]{36}$/.test(value.room)) {
      const endpoint = this.relayUrl(value.room);
      const channel = await connectWebsocket(endpoint.url, endpoint.headers, AbortSignal.any([this.controller.signal, AbortSignal.timeout(getTimeoutMs("peer.handshake", 5_000))]));
      this.accept(channel, value.source); return { ready: true };
    }
    throw new Error("Invalid tunnel offer.");
  }
  async openProxyHttp(input: ApiHttpProxyInput): Promise<void> {
    const { request, url, response, path } = input;
    const pathname = "/" + path.path + url.search;
    const account = this.options.accountRelay?.();
    const authorize = () => {
      input.assertCurrent();
      if (this.options.readOnly) throw new TunnelDenied("manager_read_only");
      if (!this.controlAllowed(request, url)) throw new TunnelDenied("peer_service_denied");
      if (account) this.assertAccountRelay(account);
      else if (this.options.accountRelay?.() || !this.applicationConnectionAllowed()) throw new TunnelDenied("peer_service_denied");
    };
    authorize();
    if (path.service === PERSONA_PEER_SERVICE && !personaPeerRequestAllowed({ method: request.method || "GET", path: pathname })) throw new TunnelDenied("peer_service_denied");
    const transport = request.headers[PEER_PROXY_TRANSPORT_HEADER];
    if (transport !== undefined && transport !== "direct") throw new TunnelDenied("peer_transport_invalid");
    const forward = async (tunnel: PeerTunnelRuntime, deviceId: string, bufferedBody?: Buffer, allowAccountBeforeDispatch = false) => {
      const requestHeaders = peerProxyRequestHeaders(request.headers);
      const direct = transport === "direct" ? await tunnel.establishedDirectSession(deviceId) : undefined;
      input.signal.throwIfAborted();
      const session = direct?.session ?? await this.acquireAccountSession(tunnel.session(deviceId), allowAccountBeforeDispatch, input.signal);
      authorize();
      input.signal.throwIfAborted();
      if (!session) return false;
      await proxyTunnel(session, path.service!, pathname, request, response, authorize, { ...input, requestHeaders, verifiedTransport: direct?.transport, bufferedBody });
      return true;
    };
    if (account) {
      const { tunnel, deviceId } = await this.accountPeerRoute(path.deviceId!, account);
      authorize();
      const requestHeaders = tunnel && !transport ? peerFetchHeaders(peerProxyRequestHeaders(request.headers)) : undefined;
      const buffered = requestHeaders && await inspectComputerRequest(input, pathname, requestHeaders);
      const method = (request.method ?? "GET").toUpperCase();
      const recoverable = requestHeaders && recoverableManagerRead(path.service, pathname, method, requestHeaders, buffered);
      if (tunnel && requestHeaders && recoverable) {
        // Hold finite read responses until complete so that a stalled native body
        // can be read through the same account before any bytes reach the caller.
        const result = await this.tryNativeRead(tunnel, deviceId, pathname, { method, headers: requestHeaders, bytes: buffered, signal: input.signal }, recoverable, authorize);
        if (result) {
          if (typeof result.headers.location === "string") {
            result.headers.location = `/api/rabilink/peer/http/${encodeURIComponent(deviceId)}/manager${result.headers.location}`;
          }
          input.prepareResponse(result.status, result.headers);
          response.writeHead(result.status, result.headers).end(result.body);
          return;
        }
      } else if (tunnel) {
        const allowBeforeDispatch = requestHeaders && canUseAccountBeforeDispatch(path.service, pathname, method, requestHeaders);
        if (await forward(tunnel, deviceId, buffered, allowBeforeDispatch)) return;
      }
      if (transport === "direct") throw new TunnelDenied("peer_direct_transport_unavailable");
      await proxyAccountHost({ ...input, path: { ...path, deviceId } }, account, authorize, buffered);
      return;
    }
    await forward(this, path.deviceId!);
  }
  async openProxyUpgrade(input: ApiUpgradeInput): Promise<void> {
    const { request, url, socket } = input;
    if (this.options.readOnly || !this.controlAllowed(request, url)) { socket.destroy(); return; }
    const account = this.options.accountRelay?.();
    const authorize = () => {
      input.assertCurrent();
      if (this.options.readOnly || !this.controlAllowed(request, url)) throw new TunnelDenied("peer_service_denied");
      if (account) this.assertAccountRelay(account);
      else if (this.options.accountRelay?.() || !this.applicationConnectionAllowed()) throw new TunnelDenied("peer_service_denied");
    };
    authorize();
    const requestHeaders = peerProxyRequestHeaders(request.headers);
    const session = await this.session(input.path.deviceId!);
    authorize();
    await proxyTunnelUpgrade(session, input.path.service!, "/" + input.path.path + url.search, request, socket, Buffer.from(input.head), authorize, { ...input, requestHeaders });
  }
  upgrade(request: http.IncomingMessage, socket: Duplex, head: Buffer): boolean {
    const url = new URL(request.url || "/", "http://peer.local");
    if (url.pathname !== "/api/rabilink/peer/tunnel/socket") return false;
    if ((url.searchParams.get("scope") || undefined) !== this.options.lanScope) return false;
    const source = url.searchParams.get("source") || "";
    const invitationId = url.searchParams.get("reverse");
    if (invitationId !== null) {
      const invitation = this.reverseLanInvitations.get(invitationId);
      if (!invitation || invitation.source !== source || this.controller.signal.aborted || this.accepting + this.incoming.size >= 8) {
        socket.end("HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n");
      } else {
        this.websocket.handleUpgrade(request, socket, head, ws => invitation.accept(websocketChannel(ws)));
      }
      return true;
    }
    void this.ensureApplicationConnection(source).then(() => {
      this.grant(source);
      if (this.accepting + this.incoming.size >= 8 || socket.destroyed) throw new Error("busy");
      this.websocket.handleUpgrade(request, socket, head, ws => this.accept(websocketChannel(ws), source));
    }).catch(() => socket.end("HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n"));
    return true;
  }
  private lanDials(peer: TunnelCandidate, establish: (channel: TunnelChannel, signal: AbortSignal) => Promise<TunnelSession>, invitationId?: string) {
    return peer.peerUrls.slice(0, LAN_CANDIDATE_LIMIT).map(raw => async (attempt: AbortSignal) => {
      const url = new URL(raw); const parts = url.hostname.split(".").map(Number); const [a,b] = parts;
      if (url.protocol !== "http:" || url.username || url.password || parts.length !== 4 || !parts.every(n => Number.isInteger(n) && n >= 0 && n <= 255)
        || !(a === 10 || a === 127 || a === 172 && b >= 16 && b <= 31 || a === 192 && b === 168 || a === 169 && b === 254)) throw new Error("Invalid LAN candidate.");
      url.protocol = "ws:"; url.pathname = "/api/rabilink/peer/tunnel/socket"; url.search = new URLSearchParams({ source: this.identity.deviceId }).toString();
      if (this.options.lanScope) url.searchParams.set("scope", this.options.lanScope);
      if (invitationId) url.searchParams.set("reverse", invitationId);
      const session = await establish(await connectWebsocket(url.toString(), {}, attempt), attempt);
      if (attempt.aborted) { await session.close(); throw new Error("Candidate cancelled."); }
      return session;
    });
  }
  private async raceLan(dials: Array<(attempt: AbortSignal) => Promise<TunnelSession>>, signal: AbortSignal) {
    signal.throwIfAborted();
    const controllers = dials.map(() => new AbortController());
    const attempts = dials.map(async (dial, index) => ({ index, session: await dial(AbortSignal.any([signal, controllers[index].signal])) }));
    let winner: { index: number; session: TunnelSession } | undefined;
    try { winner = await Promise.any(attempts); return winner.session; }
    finally {
      controllers.forEach((controller, index) => { if (winner?.index !== index) controller.abort(); });
      const settled = await Promise.allSettled(attempts);
      await Promise.allSettled(settled.flatMap((result, index) => result.status === "fulfilled" && winner?.index !== index ? [result.value.session.close()] : []));
    }
  }
  private requestReverseLan(peer: TunnelCandidate, establish: (channel: TunnelChannel, signal: AbortSignal) => Promise<TunnelSession>, signal: AbortSignal) {
    signal.throwIfAborted();
    const invitationId = randomUUID();
    return new Promise<TunnelSession>((resolve, reject) => {
      const clean = () => {
        this.reverseLanInvitations.delete(invitationId);
        signal.removeEventListener("abort", abort);
      };
      const fail = (error: unknown) => { clean(); reject(error); };
      const abort = () => fail(signal.reason);
      this.reverseLanInvitations.set(invitationId, { source: peer.id, accept: channel => {
        this.accepting++;
        void this.track(establish(channel, signal).then(async session => {
          if (signal.aborted || !this.reverseLanInvitations.has(invitationId)) { await session.close(); return; }
          clean(); resolve(session);
        }).catch(() => channel.close()).finally(() => this.accepting--));
      } });
      signal.addEventListener("abort", abort, { once: true });
      void Promise.resolve().then(() => {
        signal.throwIfAborted();
        return this.options.signal({ targetDeviceId: peer.id, capability: "transport", operation: "tunnel", input: {
          source: this.identity.deviceId, kind: "reverse-lan", invitationId
        } }, signal);
      }).catch(fail);
    });
  }
  private async connect(peer: TunnelCandidate, transport: "lan" | "p2p" | "relay", signal: AbortSignal): Promise<TunnelSession> {
    await this.ensureApplicationConnection(peer.id);
    const grant = this.grant(peer.id);
    const scope = this.bootstrapScope();
    const establish = async (channel: TunnelChannel, attempt = signal) => {
      const session = await establishTunnel(channel, this.identity, grant, true, attempt);
      try {
        attempt.throwIfAborted();
        const current = this.grant(peer.id);
        if (current.publicKey !== grant.publicKey || current.epoch !== grant.epoch || scope !== this.bootstrapScope()) throw new TunnelDenied("peer_service_denied");
      } catch (error) { await session.close(); throw error; }
      this.sessionScopes.set(session, scope); return session;
    };
    if (transport === "lan") {
      const direct = this.lanDials(peer, establish);
      if (!peer.reverseLan) return this.raceLan(direct, signal);
      const directDeadline = AbortSignal.timeout(getTimeoutMs("peer.lanConnect", 2_000));
      return this.raceLan([
        ...direct.map(dial => (attempt: AbortSignal) => dial(AbortSignal.any([attempt, directDeadline]))),
        attempt => this.requestReverseLan(peer, establish, attempt)
      ], signal);
    }
    const signalRemote = (input: unknown) => waitForPeer(
      this.options.signal({ targetDeviceId: peer.id, capability: "transport", operation: "tunnel", input }, signal), signal);
    if (transport === "p2p") {
      const channel = await this.rtc.connect(async offer => await signalRemote({ ...offer, source: this.identity.deviceId, kind: "p2p" }) as { sdp: string }, signal);
      return establish(channel);
    }
    const room = randomUUID(); const endpoint = this.relayUrl(room);
    await signalRemote({ source: this.identity.deviceId, kind: "relay", room });
    if (signal.aborted) throw new Error("Tunnel attempt cancelled.");
    return establish(await connectWebsocket(endpoint.url, endpoint.headers, signal));
  }
  stop(): Promise<void> {
    if (this.retirement) return this.retirement;
    let resolve!: () => void, reject!: (error: unknown) => void;
    this.retirement = new Promise<void>((done, failed) => { resolve = done; reject = failed; });
    const errors: unknown[] = [];
    const attempt = (action: () => void) => { try { action(); } catch (error) { errors.push(error); } };
    for (const grant of this.deviceGrants.values()) clearTimeout(grant.timer);
    this.deviceGrants.clear(); this.stopObservations(); this.controller.abort();
    attempt(() => this.lanBrowser?.stop()); attempt(() => this.lanPublication?.stop()); attempt(() => this.bonjour?.destroy());
    const closures = [...this.incoming].map(session => Promise.resolve().then(() => session.close()));
    attempt(() => this.websocket.close());
    void (async () => {
      const cleanup = Promise.allSettled([
        Promise.resolve().then(() => this.connections.stop()), Promise.resolve().then(() => this.rtc.stop()), ...closures
      ]);
      await Promise.allSettled([
        ...(this.directoryFlight ? [this.directoryFlight] : []), ...this.applicationBootstrapFlights.values()
      ]);
      for (const result of await cleanup) if (result.status === "rejected") errors.push(result.reason);
      while (this.pending.size) await Promise.allSettled([...this.pending]);
      if (this.incomingCloseFailure && !errors.includes(this.incomingCloseFailure.error)) errors.push(this.incomingCloseFailure.error);
      this.incoming.clear();
      if (errors.length === 1) throw errors[0];
      if (errors.length) throw new AggregateError(errors, "Peer transport cleanup failed.");
    })().then(resolve, reject);
    return this.retirement;
  }
}
