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
  measurement?: { session: TunnelSession; task: Promise<void> };
  pendingLan?: TunnelCandidate;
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
  private readonly closingCandidates = new Set<Promise<void>>();
  private candidateCloseFailure?: { error: unknown };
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
    entry.pendingLan = undefined;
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
        // A failed ping wakes every waiter. Only the first may start a reconnect.
        this.controller.signal.throwIfAborted();
        this.assertTrusted(entry);
        if (entry.flight) return entry.flight;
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
    if (entry.measurement?.session === session) return entry.measurement.task;
    const task = session.ping().then(latency => {
      if (entry.session !== session || session.closed) return;
      entry.status.latencyMs = Math.round(latency * 10) / 10;
      entry.status.measuredAt = Date.now(); this.publish(entry.status);
    }, error => {
      // A busy session can survive a missed sample. Do not publish its previous RTT as current.
      if (entry.session === session && !session.closed) {
        entry.status.latencyMs = null; entry.status.measuredAt = null;
        this.publish(entry.status);
      }
      throw error;
    });
    entry.measurement = { session, task };
    try { await task; }
    finally { if (entry.measurement?.task === task) entry.measurement = undefined; }
  }
  private newLanCandidate(previous: TunnelCandidate, current: TunnelCandidate): TunnelCandidate | undefined {
    const peerUrls = current.peerUrls.filter(url => !previous.peerUrls.includes(url));
    const reverseLan = current.reverseLan && !previous.reverseLan;
    if (peerUrls.length || reverseLan) return { ...current, peerUrls, reverseLan };
  }
  private *connectionAttempts(entry: ConnectionEntry) {
    let attemptedLan: TunnelCandidate | undefined;
    for (const transport of PEER_TRANSPORT_PRIORITY) {
      const target = entry.pendingLan ?? entry.peer;
      if (transport === "lan") {
        attemptedLan = target;
        if (!target.peerUrls.length && !target.reverseLan) continue;
      } else if (attemptedLan) {
        // A new address can arrive during any dial. Count only LAN routes
        // we actually tried, even if the directory subsequently changes.
        const discovered = this.newLanCandidate(attemptedLan, target);
        if (discovered) {
          attemptedLan = { ...target, peerUrls: [...attemptedLan.peerUrls, ...discovered.peerUrls],
            reverseLan: attemptedLan.reverseLan || discovered.reverseLan };
          yield { transport: "lan" as const, target: discovered, attemptedLan };
        }
      }
      yield { transport, target, attemptedLan };
    }
  }
  private assertTrusted(entry: ConnectionEntry) {
    if (!entry.status.trusted || !entry.status.supported) throw new TunnelDenied("peer_upgrade_or_trust_required");
  }
  // A failed or superseded dial is expected. Failure to close a session it
  // already returned must survive the dial's error handling and reach stop().
  private closeCandidate(session: TunnelSession): Promise<void> {
    const closing = Promise.resolve().then(() => session.close());
    this.closingCandidates.add(closing);
    void closing.then(() => this.closingCandidates.delete(closing), error => {
      this.candidateCloseFailure ??= { error };
      this.closingCandidates.delete(closing);
    });
    return closing;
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
      if (session) await this.closeCandidate(session);
      throw error;
    } finally { clearTimeout(timer); }
  }
  private async resolveConnectionAttempt(entry: ConnectionEntry, target: TunnelCandidate, transport: TunnelTransport, attemptedLan?: TunnelCandidate) {
    const connected = await this.connectVerified(entry, target, transport);
    if (transport === "lan") return connected;
    // Discovery can finish while either P2P or Relay is connecting. Keep
    // the verified fallback until the new LAN route has been checked.
    const discovered = this.newLanCandidate(attemptedLan ?? target, entry.pendingLan ?? entry.peer);
    if (!discovered) return connected;
    let direct;
    try {
      direct = await this.connectVerified(entry, discovered, "lan");
    } catch (error) {
      if (!(error instanceof TunnelDenied) && !this.controller.signal.aborted && !connected.session.closed) return connected;
      await this.closeCandidate(connected.session);
      throw error;
    }
    if (direct.session.closed) { void this.closeCandidate(direct.session); return connected; }
    void this.closeCandidate(connected.session);
    return direct;
  }
  private async establish(entry: ConnectionEntry) {
    while (this.active >= 2 && !this.controller.signal.aborted) {
      await new Promise<void>(resolve => entry.peer.id === this.selected ? this.queue.unshift(resolve) : this.queue.push(resolve));
    }
    if (this.controller.signal.aborted) throw new Error("Tunnel manager stopped.");
    this.active++;
    Object.assign(entry.status, { state: "connecting", latencyMs: null, measuredAt: null, transport: null, error: undefined }); this.publish(entry.status);
    try {
      for (const { transport: candidateTransport, target, attemptedLan } of this.connectionAttempts(entry)) {
        try {
          const { session, transport, latency } = await this.resolveConnectionAttempt(entry, target, candidateTransport, attemptedLan);
          if (this.controller.signal.aborted || !entry.status.trusted || !entry.status.supported || session.closed) {
            await this.closeCandidate(session);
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
    } finally { entry.pendingLan = undefined; this.active--; this.queue.shift()?.(); }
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
    if (!peer.trusted || !peer.supported || entry.status.transport === "lan") return;
    if (!previous || previous.closed || this.upgrading.has(peer.id)) {
      // A later directory snapshot may omit this mDNS announcement.
      if ((entry.flight || this.upgrading.has(peer.id)) && (peer.peerUrls.length || peer.reverseLan)) entry.pendingLan = peer;
      return;
    }
    // A LAN announcement may be the only one. Coalesce it before waiting for a dial slot.
    this.upgrading.add(peer.id);
    while (this.active >= 2 && !this.controller.signal.aborted) {
      await new Promise<void>(resolve => this.queue.push(resolve));
    }
    this.active++;
    let expected = previous;
    const superseded = () => this.controller.signal.aborted || entry.session !== expected || expected.closed || !entry.status.trusted || !entry.status.supported;
    let retry: TunnelCandidate | undefined;
    try {
      if (superseded()) return;
      // A directory read while waiting can omit the announced LAN address.
      const latest = entry.pendingLan ?? entry.peer;
      if (this.newLanCandidate(peer, latest)) peer = latest;
      entry.retryDirectAt = Date.now() + directRetryIntervalMs;
      const transports = entry.status.transport === "p2p" ? ["lan"] as const : ["lan", "p2p"] as const;
      for (const transport of transports) {
        if (transport === "lan" && !peer.peerUrls.length && !peer.reverseLan) continue;
        const controller = new AbortController(), timer = setTimeout(() => controller.abort(), connectionBudgetMs(peer, transport));
        try {
          const session = await this.connect(peer, transport, AbortSignal.any([controller.signal, this.controller.signal]));
          if (superseded()) { await this.closeCandidate(session); return; }
          if (controller.signal.aborted || session.closed) { await this.closeCandidate(session); continue; }
          let latency: number;
          try { latency = await session.ping(); } catch (error) { await this.closeCandidate(session); throw error; }
          if (superseded()) { await this.closeCandidate(session); return; }
          if (controller.signal.aborted || session.closed) { await this.closeCandidate(session); continue; }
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
          if (transport === "lan") return;
          expected = session;
          break;
        } catch (error) { if (superseded() || error instanceof TunnelDenied) return; }
        finally { clearTimeout(timer); }
      }
      // A failed upgrade or a successful P2P upgrade may have raced a LAN announcement.
      // Release the slot before checking that route. Never retry a denial.
      if (entry.pendingLan) retry = this.newLanCandidate(peer, entry.pendingLan);
    } finally {
      entry.pendingLan = undefined;
      this.active--; this.upgrading.delete(peer.id); this.queue.shift()?.();
    }
    if (retry && !superseded()) await this.reconsider(retry);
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
    ]).then(async ([results]) => {
      // An in-flight dial can hand back an unadmitted session after the snapshot.
      await Promise.allSettled([...this.closingCandidates]);
      const errors = results.flatMap(result => result.status === "rejected" ? [result.reason] : []);
      if (this.candidateCloseFailure) errors.push(this.candidateCloseFailure.error);
      if (errors.length === 1) throw errors[0];
      if (errors.length) throw new AggregateError(errors, "Peer connections cleanup failed.");
    }).then(resolve, reject);
    return this.retirement;
  }
}
