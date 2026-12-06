import { getTimeoutMs } from "../shared/timeoutSettings.js";
import { EventEmitter } from "node:events";
import type { PeerConnectionStatus, TunnelTransport } from "../shared/peerTunnelContract.js";
import { PEER_TRANSPORT_PRIORITY } from "../shared/peerTunnelContract.js";
import { TunnelDenied } from "./security.js";
import type { TunnelSession } from "./session.js";
export type TunnelCandidate = { id: string; name: string; online: boolean; supported: boolean; trusted: boolean; peerUrls: string[]; reverseLan?: boolean };
const directRetryIntervalMs = 30_000;
export function reverseLanConnectTimeoutMs(): number {
  return getTimeoutMs("peer.reverseLanConnect", 4_500);
}
function connectionBudgetMs(peer: TunnelCandidate, transport: TunnelTransport): number {
  if (transport === "lan") {
    const dialMs = getTimeoutMs("peer.lanConnect", 2_000);
    // The reverse peer starts its LAN dial only after Relay delivers the invitation.
    if (!peer.reverseLan) return dialMs;
    const reverseMs = reverseLanConnectTimeoutMs() + getTimeoutMs("peer.reverseLanSignal", 2_500);
    return Math.min(2_147_483_647, Math.max(dialMs, reverseMs));
  }
  return transport === "p2p" ? getTimeoutMs("peer.p2pConnect", 15_000) : getTimeoutMs("peer.relayConnect", 5_000);
}
type ConnectionEntry = {
  peer: TunnelCandidate;
  status: PeerConnectionStatus;
  session?: TunnelSession;
  flight?: Promise<TunnelSession>;
  retryDirectAt?: number;
  retryDirectTimer?: ReturnType<typeof setTimeout>;
};
export class PeerConnections extends EventEmitter {
  private readonly entries = new Map<string, ConnectionEntry>();
  private readonly sessionTransports = new WeakMap<TunnelSession, TunnelTransport>();
  private readonly controller = new AbortController();
  private active = 0;
  private readonly queue: Array<() => void> = [];
  private selected = "";
  private readonly upgrading = new Set<string>();
  private readonly retired = new Map<TunnelSession, string>();
  private readonly idleTimers = new Map<TunnelSession, ReturnType<typeof setTimeout>>();
  private readonly ownedSessions = new Set<TunnelSession>();
  private readonly upgrades = new Set<Promise<void>>();
  private retirement?: Promise<void>;
  constructor(private readonly connect: (target: TunnelCandidate, transport: TunnelTransport, signal: AbortSignal) => Promise<TunnelSession>) {
    super();

  }
  select(id: string) {
    this.selected = id;
    for (const [peerId, entry] of this.entries) if (entry.session) this.armIdle(entry.session, peerId);
    const selected = this.entries.get(id);
    if (selected) this.armRelayRetry(selected);
  }
  private armIdle(session: TunnelSession, id: string) {
    clearTimeout(this.idleTimers.get(session)); this.idleTimers.delete(session);
    if (session.closed || id === this.selected) return;
    const timer = setTimeout(() => { this.idleTimers.delete(session); if (!session.streams.size) session.close(); }, getTimeoutMs("peer.idle", 60000));
    timer.unref(); this.idleTimers.set(session, timer);
  }
  transportOf(session: TunnelSession): TunnelTransport | undefined {
    return this.sessionTransports.get(session);
  }

  establishedDirect(peer: TunnelCandidate): { session: TunnelSession; transport: "lan" | "p2p" } {
    this.controller.signal.throwIfAborted();
    const entry = this.entry(peer);
    this.assertTrusted(entry);
    const session = entry.session;
    const transport = session && this.transportOf(session);
    if (!session || session.closed || (transport !== "lan" && transport !== "p2p")) {
      throw new TunnelDenied("peer_direct_transport_unavailable");
    }
    return { session, transport };
  }

  private own(session: TunnelSession, id: string, transport: TunnelTransport) {
    this.sessionTransports.set(session, transport);
    this.ownedSessions.add(session);
    const activity = () => {
      this.armIdle(session, id);
      const entry = this.entries.get(id);
      if (entry?.session === session && session.streams.size) this.retryDirect(entry);
    };
    session.on("activity", activity); this.armIdle(session, id);
    session.once("close", () => {
      session.removeListener("activity", activity);
      clearTimeout(this.idleTimers.get(session));
      this.idleTimers.delete(session);
      const entry = this.entries.get(id);
      if (entry?.session === session) clearTimeout(entry.retryDirectTimer);
      void session.close().then(() => this.ownedSessions.delete(session), () => undefined);
    });
  }
  private entry(peer: TunnelCandidate) {
    let entry = this.entries.get(peer.id);
    if (!entry) {
      entry = { peer, status: { deviceId: peer.id, name: peer.name, online: peer.online, supported: peer.supported, trusted: peer.trusted,
        state: peer.online ? "idle" : "offline", transport: null, latencyMs: null, measuredAt: null } };
      this.entries.set(peer.id, entry);
    }
    entry.peer = peer;
    Object.assign(entry.status, { name: peer.name, online: peer.online, supported: peer.supported, trusted: peer.trusted });
    if (!peer.supported || !peer.trusted) this.closePeerSessions(entry);
    return entry;
  }
  private publish(status: PeerConnectionStatus) { this.emit("status", { ...status }); }
  snapshot(peer: TunnelCandidate): PeerConnectionStatus {
    const entry = this.entry(peer);
    // A verified live direct channel is stronger evidence than stale Relay presence.
    if (!peer.online && !entry.session) entry.status.state = "offline";
    if (entry.session && !entry.session.closed) entry.status.online = true;
    const value = { ...entry.status };
    if (!value.measuredAt || Date.now() - value.measuredAt > 30_000) value.latencyMs = null;
    return value;
  }
  revoke(id: string): void {
    const entry = this.entries.get(id);
    if (!entry) return;
    entry.status.trusted = false;
    this.closePeerSessions(entry);
  }
  private closePeerSessions(entry: ConnectionEntry) {
    void entry.session?.close();
    for (const [session, owner] of this.retired) {
      if (owner === entry.peer.id) void session.close();
    }
  }
  async get(peer: TunnelCandidate, probe = false): Promise<TunnelSession> {
    if (this.controller.signal.aborted) throw new Error("Tunnel manager stopped.");
    const entry = this.entry(peer);
    if (!peer.supported || !peer.trusted) throw new TunnelDenied("peer_upgrade_or_trust_required");
    if (entry.flight) return entry.flight;
    if (entry.session && !entry.session.closed) {
      if (probe && (!entry.status.measuredAt || Date.now() - entry.status.measuredAt > 5_000)) {
        try { await this.measure(entry, entry.session); } catch { /* Only the connectivity probe is retried below. */ }
      }
      if (entry.session && !entry.session.closed) {
        this.retryDirect(entry);
        return entry.session;
      }
    }
    const flight = this.establish(entry);
    entry.flight = flight;
    try { return await flight; } finally { if (entry.flight === flight) entry.flight = undefined; }
  }
  private retryDirect(entry: ConnectionEntry) {
    if (entry.status.transport === "relay" && entry.status.trusted && entry.status.supported && Date.now() >= (entry.retryDirectAt ?? 0)) {
      void this.reconsider(entry.peer);
    }
  }
  private armRelayRetry(entry: ConnectionEntry) {
    clearTimeout(entry.retryDirectTimer);
    entry.retryDirectTimer = undefined;
    const session = entry.session;
    if (this.controller.signal.aborted || !session || session.closed || entry.status.transport !== "relay"
      || !entry.status.trusted || !entry.status.supported) return;
    // A quiet stream may receive no traffic before the direct path recovers.
    const wait = Math.max(1000, (entry.retryDirectAt ?? Date.now()) - Date.now());
    entry.retryDirectTimer = setTimeout(() => {
      if (entry.session !== session || (!session.streams.size && entry.peer.id !== this.selected)) return;
      if (Date.now() < (entry.retryDirectAt ?? 0)) this.armRelayRetry(entry);
      else this.retryDirect(entry);
    }, wait);
    entry.retryDirectTimer.unref();
  }
  private async measure(entry: ConnectionEntry, session: TunnelSession) {
    const latency = await session.ping();
    if (entry.session !== session || session.closed) return;
    entry.status.latencyMs = Math.round(latency * 10) / 10;
    entry.status.measuredAt = Date.now(); this.publish(entry.status);
  }
  private newLanCandidate(previous: TunnelCandidate, current: TunnelCandidate): TunnelCandidate | undefined {
    const peerUrls = current.peerUrls.filter(url => !previous.peerUrls.includes(url));
    const reverseLan = current.reverseLan && !previous.reverseLan;
    if (peerUrls.length || reverseLan) return { ...current, peerUrls, reverseLan };
  }
  private *connectionAttempts(entry: ConnectionEntry): Iterable<{ transport: TunnelTransport; target: TunnelCandidate }> {
    let attemptedLan: TunnelCandidate | undefined;
    for (const transport of PEER_TRANSPORT_PRIORITY) {
      const target = entry.peer;
      if (transport === "lan") {
        attemptedLan = target;
        if (!target.peerUrls.length && !target.reverseLan) continue;
      }
      const previousLan = attemptedLan;
      if (transport === "relay" && previousLan) {
        // Discovery may deliver a new address while public P2P is negotiating.
        const discovered = this.newLanCandidate(previousLan, target);
        if (discovered) yield { transport: "lan", target: discovered };
      }
      yield { transport, target: entry.peer };
    }
  }
  private assertTrusted(entry: ConnectionEntry) {
    if (!entry.status.trusted || !entry.status.supported) throw new TunnelDenied("peer_upgrade_or_trust_required");
  }
  private async connectVerified(entry: ConnectionEntry, target: TunnelCandidate, transport: TunnelTransport) {
    this.controller.signal.throwIfAborted();
    this.assertTrusted(entry);
    const timeout = connectionBudgetMs(target, transport);
    const attempt = new AbortController();
    const timer = setTimeout(() => attempt.abort(), timeout);
    const signal = AbortSignal.any([attempt.signal, this.controller.signal]);
    let session: TunnelSession | undefined;
    try {
      session = await this.connect(target, transport, signal);
      signal.throwIfAborted();
      this.assertTrusted(entry);
      const latency = await session.ping();
      signal.throwIfAborted();
      this.assertTrusted(entry);
      return { session, transport, latency };
    } catch (error) {
      await session?.close();
      throw error;
    } finally { clearTimeout(timer); }
  }
  private async resolveConnectionAttempt(entry: ConnectionEntry, target: TunnelCandidate, transport: TunnelTransport) {
    const connected = await this.connectVerified(entry, target, transport);
    if (transport !== "relay") return connected;
    // Signaling can run over Relay while discovery learns of a direct route.
    // Keep the verified fallback until the new LAN route has been checked.
    const discovered = this.newLanCandidate(target, entry.peer);
    if (!discovered) return connected;
    let direct;
    try {
      direct = await this.connectVerified(entry, discovered, "lan");
    } catch (error) {
      if (!(error instanceof TunnelDenied) && !this.controller.signal.aborted && !connected.session.closed) return connected;
      await connected.session.close();
      throw error;
    }
    this.ownedSessions.add(connected.session);
    void connected.session.close().then(() => this.ownedSessions.delete(connected.session), () => undefined);
    return direct;
  }
  private async establish(entry: ConnectionEntry) {
    if (this.active >= 2) await new Promise<void>(resolve => entry.peer.id === this.selected ? this.queue.unshift(resolve) : this.queue.push(resolve));
    if (this.controller.signal.aborted) throw new Error("Tunnel manager stopped.");
    this.active++;
    Object.assign(entry.status, { state: "connecting", latencyMs: null, measuredAt: null, transport: null, error: undefined }); this.publish(entry.status);
    try {
      for (const { transport: candidateTransport, target } of this.connectionAttempts(entry)) {
        try {
          const { session, transport, latency } = await this.resolveConnectionAttempt(entry, target, candidateTransport);
          if (this.controller.signal.aborted || !entry.status.trusted || !entry.status.supported || session.closed) {
            await session.close();
            this.controller.signal.throwIfAborted();
            this.assertTrusted(entry);
            continue;
          }
          entry.session = session; this.own(session, target.id, transport);
          if (transport === "relay") entry.retryDirectAt = Date.now() + directRetryIntervalMs;
          Object.assign(entry.status, { state: "connected", online: true, transport, error: undefined,
            latencyMs: Math.round(latency * 10) / 10, measuredAt: Date.now() }); this.publish(entry.status);
          this.armRelayRetry(entry);
          session.once("close", () => {
            if (entry.session !== session) return;
            entry.session = undefined;
            Object.assign(entry.status, { state: "idle", transport: null, latencyMs: null, measuredAt: null }); this.publish(entry.status);
          });
          return session;
        } catch (error) { if (error instanceof TunnelDenied || this.controller.signal.aborted) throw error; }
      }
      throw new Error("peer_connection_failed");
    } catch (error) {
      Object.assign(entry.status, { state: "failed", transport: null, latencyMs: null, measuredAt: null, error: error instanceof TunnelDenied ? error.message : "peer_connection_failed" }); this.publish(entry.status); throw error;
    } finally { this.active--; this.queue.shift()?.(); }
  }
  reconsider(peer: TunnelCandidate): Promise<void> {
    if (this.controller.signal.aborted) return Promise.resolve();
    const work = this.reconsiderCurrent(peer);
    this.upgrades.add(work);
    const finished = () => {
      this.upgrades.delete(work);
      const entry = this.entries.get(peer.id);
      if (entry) this.armRelayRetry(entry);
    };
    void work.then(finished, finished);
    return work;
  }
  private async reconsiderCurrent(peer: TunnelCandidate) {
    const entry = this.entry(peer), previous = entry.session;
    if (!peer.trusted || !peer.supported || !previous || previous.closed || entry.status.transport === "lan" || this.upgrading.has(peer.id) || this.active >= 2) return;
    this.upgrading.add(peer.id); this.active++;
    entry.retryDirectAt = Date.now() + directRetryIntervalMs;
    const superseded = () => this.controller.signal.aborted || entry.session !== previous || !entry.status.trusted || !entry.status.supported;
    try {
      const transports = entry.status.transport === "p2p" ? ["lan"] as const : ["lan", "p2p"] as const;
      for (const transport of transports) {
        if (transport === "lan" && !peer.peerUrls.length && !peer.reverseLan) continue;
        const controller = new AbortController(), timer = setTimeout(() => controller.abort(), connectionBudgetMs(peer, transport));
        try {
          const session = await this.connect(peer, transport, AbortSignal.any([controller.signal, this.controller.signal]));
          if (superseded()) { await session.close(); return; }
          if (controller.signal.aborted) { await session.close(); continue; }
          let latency: number;
          try { latency = await session.ping(); } catch (error) { await session.close(); throw error; }
          if (superseded()) { await session.close(); return; }
          if (controller.signal.aborted) { await session.close(); continue; }
          entry.session = session; this.own(session, peer.id, transport); entry.status.transport = transport; entry.status.latencyMs = Math.round(latency * 10) / 10; entry.status.measuredAt = Date.now();
          this.publish(entry.status);
          session.once("close", () => { if (entry.session === session) { entry.session = undefined; Object.assign(entry.status, { state: "idle", transport: null, latencyMs: null, measuredAt: null }); this.publish(entry.status); } });
          this.retired.set(previous, peer.id);
          const finish = () => { if (!previous.streams.size) { this.retired.delete(previous); previous.close(); } };
          previous.once("close", () => this.retired.delete(previous));
          // Calls already handed the old session still need to open their streams.
          // New calls see the promoted session immediately.
          setImmediate(() => {
            if (previous.closed) return;
            for (const stream of previous.streams.values()) stream.once("close", finish);
            finish();
          });
          return;
        } catch (error) { if (superseded() || error instanceof TunnelDenied) return; }
        finally { clearTimeout(timer); }
      }
    } finally { this.active--; this.upgrading.delete(peer.id); this.queue.shift()?.(); }
  }
  async refreshLatency(ids: string[]) {
    await Promise.all(ids.map(async id => { const entry = this.entries.get(id); if (entry?.session && !entry.session.closed) {
      try { await this.measure(entry, entry.session); } catch { /* Close event clears stale transport/RTT. */ }
    } }));
  }
  stop(): Promise<void> {
    if (this.retirement) return this.retirement;
    let resolve!: () => void, reject!: (error: unknown) => void;
    this.retirement = new Promise<void>((done, failed) => { resolve = done; reject = failed; });
    for (const timer of this.idleTimers.values()) clearTimeout(timer);
    this.idleTimers.clear(); this.controller.abort();
    const sessions = new Set([...this.ownedSessions, ...this.retired.keys()]);
    for (const entry of this.entries.values()) {
      clearTimeout(entry.retryDirectTimer);
      if (entry.session) sessions.add(entry.session);
    }
    const closures = [...sessions].map(session => { try { return session.close(); } catch (error) { return Promise.reject(error); } });
    this.retired.clear();
    while (this.queue.length) this.queue.shift()?.();
    void Promise.all([
      Promise.allSettled(closures), Promise.allSettled([...this.upgrades,
        ...[...this.entries.values()].flatMap(entry => entry.flight ? [entry.flight] : [])])
    ]).then(([results]) => {
      const errors = results.flatMap(result => result.status === "rejected" ? [result.reason] : []);
      if (errors.length === 1) throw errors[0];
      if (errors.length) throw new AggregateError(errors, "Peer connections cleanup failed.");
    }).then(resolve, reject);
    return this.retirement;
  }
}
