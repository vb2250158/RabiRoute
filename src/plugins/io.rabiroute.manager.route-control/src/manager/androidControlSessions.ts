import { randomUUID } from "node:crypto";
import type { ApiOperationResult } from "@rabiroute/host-api/manager/apiOperationContract";

const idleMs = 60_000;
const receiptMs = 5 * 60_000;
const headers = { "cache-control": "no-store" };
const reply = (data: object): ApiOperationResult => ({ status: 200, headers, body: { code: 0, data } });
const rejected = (errorCode: string, message: string): ApiOperationResult =>
  ({ status: 409, headers, body: { code: -1, errorCode, message } });

const sessionActions = new Set(["control.begin", "control.status", "control.end"]);
export const isAndroidSessionAction = (action: string) => sessionActions.has(action);
export const androidSessionWrites = new Set(["input.perform", "input.gamepad", "apps.open", "adb.apps.open",
  "adb.install.begin", "adb.install.chunk", "adb.install.commit"]);

type Session = {
  target: string; owner: string; id: string; requestId: string; expiresAt: number; controller: AbortController;
  work: Set<Promise<ApiOperationResult>>; expiry?: ReturnType<typeof setTimeout>; endedAt?: number; stopping?: Promise<void>;
};

/** Admission runs on the bridge owner. An opaque lease is tied to both the target and the authenticated caller. */
export class AndroidControlSessions {
  private readonly current = new Map<string, Session>();
  private readonly receipts = new Map<string, Session>();
  private readonly running = new Map<string, number>();
  private readonly closing = new Set<string>();

  constructor(private readonly cleanup: (target: string, id: string) => Promise<void>) {}

  private view(session: Session) {
    return reply({ state: session.endedAt === undefined ? "active" : "ended",
      controlSessionId: session.id, requestId: session.requestId,
      ...(session.endedAt === undefined ? { expiresAt: new Date(session.expiresAt).toISOString() } : {}) });
  }

  private sweep() {
    const now = Date.now();
    for (const [key, record] of this.receipts) {
      if (record.endedAt !== undefined && record.endedAt + receiptMs <= now) {
        this.receipts.delete(key);
      }
    }
  }

  private async active(target: string) {
    const session = this.current.get(target);
    if (session && (session.stopping || session.controller.signal.aborted || session.expiresAt <= Date.now())) {
      await this.end(session);
      return this.current.get(target);
    }
    return session;
  }

  private renew(session: Session) {
    clearTimeout(session.expiry);
    session.expiresAt = Date.now() + idleMs;
    session.expiry = setTimeout(() => {
      // Preserve the aborted lease on cleanup failure so the next call can retry that cleanup.
      void this.end(session).catch(() => undefined);
    }, idleMs);
    session.expiry.unref();
  }

  private end(session: Session) {
    if (!session.stopping) {
      clearTimeout(session.expiry);
      session.controller.abort();
      session.stopping = Promise.allSettled([...session.work]).then(async () => {
        await this.cleanup(session.target, session.id);
        session.endedAt = Date.now();
        if (this.current.get(session.target) === session) this.current.delete(session.target);
      }).catch(error => {
        session.stopping = undefined;
        throw error;
      });
    }
    return session.stopping;
  }

  async closeTarget(target: string, owner: string | undefined, id: unknown, signal: AbortSignal | undefined,
    perform: () => Promise<ApiOperationResult>) {
    signal?.throwIfAborted();
    if (this.closing.has(target)) return rejected("ANDROID_CONTROL_BUSY", "The original display is still closing.");
    const session = this.current.get(target);
    if (session ? !owner || session.owner !== owner || session.id !== id : id !== undefined) {
      return rejected("ANDROID_CONTROL_SESSION_CHANGED", "Use the active control session for this target and caller.");
    }
    this.closing.add(target);
    try {
      if (session) await this.end(session);
      signal?.throwIfAborted();
      return await perform();
    } finally {
      this.closing.delete(target);
    }
  }

  async close() {
    await Promise.allSettled([...this.current.values()].map(session => this.end(session)));
  }

  async control(target: string, owner: string | undefined, body: Record<string, unknown>, signal?: AbortSignal,
    canBegin: () => boolean = () => true): Promise<ApiOperationResult> {
    const session = await this.active(target);
    signal?.throwIfAborted();
    const id = body.controlSessionId;
    if (body.action === "control.status" && !id) {
      return reply({ state: session || this.running.has(target) || this.closing.has(target) ? "busy" : "absent" });
    }
    if (!owner) return rejected("ANDROID_CONTROL_SOURCE_REQUIRED", "Use the original authenticated control caller.");
    if (body.action === "control.begin") {
      this.sweep();
      const requestId = String(body.requestId), key = JSON.stringify([target, owner, requestId]);
      const previous = this.receipts.get(key);
      if (previous) return this.view(previous);
      if (this.current.has(target) || this.running.has(target) || this.closing.has(target) || !canBegin()) return reply({ state: "busy" });
      if (this.receipts.size >= 1024) return rejected("ANDROID_CONTROL_BUSY", "Try again after an older control receipt expires.");
      const next: Session = { target, owner, id: randomUUID(), requestId, expiresAt: 0,
        controller: new AbortController(), work: new Set() };
      this.current.set(target, next);
      this.receipts.set(key, next);
      this.renew(next);
      return this.view(next);
    }
    const original = session?.id === id ? session : [...this.receipts.values()].find(item => item.target === target && item.id === id);
    if (!original || original.owner !== owner) return rejected("ANDROID_CONTROL_SESSION_CHANGED", "Use the original target, caller and control session.");
    if (body.action === "control.end" && original.endedAt === undefined) await this.end(original);
    return this.view(original);
  }

  async write(target: string, owner: string | undefined, id: unknown, signal: AbortSignal | undefined,
    perform: (signal?: AbortSignal) => Promise<ApiOperationResult>): Promise<ApiOperationResult> {
    await this.active(target);
    signal?.throwIfAborted();
    if (this.closing.has(target)) return rejected("ANDROID_CONTROL_BUSY", "The original display is still closing.");
    const session = this.current.get(target);
    if (id !== undefined) {
      if (!owner || !session || session.owner !== owner || session.id !== id || session.controller.signal.aborted) {
        return rejected("ANDROID_CONTROL_SESSION_CHANGED", "Use the active control session for this target and caller.");
      }
      this.renew(session);
      const operationSignal = signal ? AbortSignal.any([signal, session.controller.signal]) : session.controller.signal;
      const work = perform(operationSignal);
      session.work.add(work);
      try { return await work; }
      finally { session.work.delete(work); }
    }
    if (session) return rejected("ANDROID_CONTROL_SESSION_REQUIRED", "Another control session owns this target. Wait for it to end.");
    this.running.set(target, (this.running.get(target) ?? 0) + 1);
    try { return await perform(signal); }
    finally {
      const remaining = this.running.get(target)! - 1;
      if (remaining) this.running.set(target, remaining);
      else this.running.delete(target);
    }
  }
}
