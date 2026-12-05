import type { CompanionRecordingStatus, CompanionSession } from "../shared/companionActivity.js";
import { CompanionRecordingConsumer, type CompanionRecordingPage, type CompanionRecordingPart, type CompanionRecordingRange } from "./companionRecordingConsumer.js";
import type { CompanionRecordingMedia } from "./companionCaptureAdapter.js";

type Target = { windowId: string; pid: number };
export type CompanionCaptureSource = {
  activityId: string;
  roleId: string;
  startedAt: number;
  target: Target;
};
export type CompanionCapture = {
  /** UTC timestamp of the producer's first usable video frame. */
  startedAt: number;
  endedAt?: number;
  read(signal: AbortSignal): Promise<CompanionRecordingPage>;
  acknowledge(through: number, signal: AbortSignal): Promise<{ through: number; atS?: number }>;
  review(startSeconds: number, endSeconds: number, signal: AbortSignal): Promise<unknown>;
  media?(sequence: number, start: number, end: number, kind: CompanionRecordingMedia, signal: AbortSignal): Promise<Buffer | undefined>;
  watch(changed: () => void, interrupted?: (fault: string) => void): () => void;
  stop(): Promise<void>;
  release?(): Promise<void>;
};
type RecordingGap = CompanionRecordingRange & { reason: string };
type CaptureSpan = {
  capture: CompanionCapture; startedAt: number; stoppedAt?: number; consumer?: CompanionRecordingConsumer; confirmedSequence?: number;
};
type Activity = {
  id: string;
  roleId: string;
  startedAt: number;
  desired?: Target;
  capture?: CompanionCapture;
  spans: CaptureSpan[];
  controller: AbortController;
  cancelWatch?: () => void;
  state: CompanionRecordingStatus["state"];
  acknowledgedThrough: number;
  acknowledgedThroughSeconds: number;
  gaps: RecordingGap[];
  fault?: string;
  retryAt?: number;
  expiredThrough?: number;
  lastCoverageEnd?: number;
};
type RuntimePorts = {
  start(source: CompanionCaptureSource, signal: AbortSignal): Promise<CompanionCapture>;
  consume(source: CompanionCaptureSource, part: CompanionRecordingPart, capture: CompanionCapture, signal: AbortSignal): Promise<void>;
  gap(source: CompanionCaptureSource, gap: RecordingGap, sequence: number, capture: CompanionCapture, signal: AbortSignal): Promise<void>;
  changed?(roleId: string, status: CompanionRecordingStatus): void;
  now?: () => number;
};

function captureTarget(session: CompanionSession): Target | undefined {
  const match = /^([0-9]{1,20}):([0-9]{1,10})$/.exec(session.window?.id ?? "");
  if (!match || BigInt(match[1]) === 0n) return;
  const pid = Number(match[2]);
  if (!Number.isSafeInteger(pid) || pid < 1 || pid > 0xffffffff) return;
  return { windowId: match[1], pid };
}

/** One recording intent belongs to one companion activity. Only a fresh foreground owner can acquire it. */
export class CompanionRecordingRuntime {
  private activity?: Activity;
  private flight: Promise<void> = Promise.resolve();
  private retired = new Map<CompanionCapture, Activity>();
  private readonly releases = new Set<CompanionCapture>();

  constructor(private readonly ports: RuntimePorts) {}

  reconcile(session: CompanionSession): void {
    if (session.observationOwner !== "desktop") return;
    let activity = this.activity;
    if (activity?.id !== session.id) {
      if (activity) {
        this.retire(activity);
        const previous = activity;
        this.queue(async () => {
          await this.drainRetired();
          for (const span of previous.spans) await this.release(span.capture);
        });
      }
      activity = { id: session.id, roleId: session.roleId, startedAt: session.startedAt, controller: new AbortController(),
        state: "awaiting-window", acknowledgedThrough: 0, acknowledgedThroughSeconds: 0, gaps: [], spans: [] };
      this.activity = activity;
    }
    this.prune(activity);
    if (session.status !== "active") {
      this.retire(activity);
      activity.state = session.status === "ended" ? "stopping" : "paused";
      this.publish(activity);
      if (session.status === "ended") this.queue(async () => {
        if (activity.state === "stopping" && await this.drainRetired()) {
          activity.state = "stopped";
          this.publish(activity);
        }
      });
      return;
    }
    const target = captureTarget(session);
    if (!target) {
      this.retire(activity);
      activity.state = "awaiting-window";
      this.publish(activity);
      return;
    }
    if (activity.desired?.windowId === target.windowId && activity.desired.pid === target.pid) return;
    if (activity.retryAt && this.now() < activity.retryAt) return;
    this.retire(activity);
    activity.state = "starting";
    activity.fault = undefined;
    activity.desired = target;
    this.publish(activity);
    const owner = activity.controller = new AbortController();
    const source = { activityId: activity.id, roleId: activity.roleId, startedAt: activity.startedAt, target };
    this.queue(async () => {
      if (owner.signal.aborted) return;
      if (!await this.drainRetired()) {
        if (!owner.signal.aborted) {
          activity.desired = undefined;
          activity.state = "unavailable";
          activity.fault = "capture_stop_unconfirmed";
          this.publish(activity);
        }
        return;
      }
      if (owner.signal.aborted) return;
      let capture: CompanionCapture;
      try {
        capture = await this.ports.start(source, owner.signal);
      } catch {
        if (!owner.signal.aborted) {
          activity.desired = undefined;
          activity.state = "unavailable";
          activity.fault = "capture_start_failed";
          activity.retryAt = this.now() + 3000;
          this.publish(activity);
        }
        return;
      }
      if (owner.signal.aborted) {
        this.retired.set(capture, activity);
        await this.drainRetired();
        await this.release(capture);
        return;
      }
      activity.capture = capture;
      const span: CaptureSpan = { capture, startedAt: capture.startedAt };
      activity.spans.push(span);
      this.releases.add(capture);
      activity.state = "recording";
      this.publish(activity);
      const lastCoverage = activity.lastCoverageEnd ?? activity.startedAt;
      const unbound = capture.startedAt - lastCoverage;
      const waiting: RecordingGap | undefined = unbound > 120 ? {
        start_s: (lastCoverage - activity.startedAt) / 1000,
        end_s: (capture.startedAt - activity.startedAt) / 1000,
        reason: "foreground_capture_unbound",
      } : undefined;
      let waitingPublished = false;
      const publishGap = async (range: CompanionRecordingRange, sequence: number, reason: string, signal: AbortSignal) => {
        const offset = Math.max(0, capture.startedAt - activity.startedAt) / 1000;
        const gap = { start_s: range.start_s + offset, end_s: range.end_s + offset, reason };
        await this.ports.gap(source, gap, sequence, capture, signal);
        signal.throwIfAborted();
        activity.gaps = [...activity.gaps.slice(-63), gap];
      };
      const consumer = new CompanionRecordingConsumer({
        read: async signal => {
          if (waiting && !waitingPublished) {
            await this.ports.gap(source, waiting, 0, capture, signal);
            signal.throwIfAborted();
            activity.gaps = [...activity.gaps.slice(-63), waiting];
            waitingPublished = true;
          }
          return capture.read(signal);
        },
        acknowledge: async (through, signal) => {
          const result = await capture.acknowledge(through, signal);
          if (!signal.aborted && result.through >= through) {
            activity.acknowledgedThrough += result.through - (span.confirmedSequence ?? 0);
            span.confirmedSequence = result.through;
            if (Number.isFinite(result.atS)) {
              activity.acknowledgedThroughSeconds = Math.max(activity.acknowledgedThroughSeconds,
                Math.max(0, capture.startedAt - activity.startedAt) / 1000 + result.atS!);
            }
            activity.fault = undefined;
            this.publish(activity);
          }
          return result;
        },
        part: (part, signal) => {
          if (part.state === "ready") return this.ports.consume(source, part, capture, signal);
          const reason = typeof part.reason === "string" && /^[a-z][a-z0-9_]{0,63}$/.test(part.reason) ? part.reason : "capture_gap";
          return publishGap(part, part.seq, reason, signal);
        },
        expired: (range, sequence, signal) => publishGap(range, sequence, "retention_expired", signal),
      });
      span.consumer = consumer;
      let retry: ReturnType<typeof setTimeout> | undefined;
      const consume = (retryOnce = true) => {
        if (!owner.signal.aborted) void consumer.drain(owner.signal).catch(() => {
          if (!owner.signal.aborted) {
            activity.fault = "recording_consumption_unconfirmed";
            this.publish(activity);
            if (retryOnce && !retry) {
              retry = setTimeout(() => { retry = undefined; consume(false); }, 250);
              retry.unref();
            }
          }
        });
      };
      owner.signal.addEventListener("abort", () => clearTimeout(retry), { once: true });
      const interrupt = (fault: string) => {
        if (owner.signal.aborted) return;
        this.retire(activity);
        activity.state = "unavailable";
        activity.fault = fault;
        activity.retryAt = this.now() + 1000;
        this.publish(activity);
      };
      try { activity.cancelWatch = capture.watch(() => consume(), interrupt); }
      catch { interrupt("publication_watch_failed"); return; }
      consume();
    });
  }

  private now() { return this.ports.now?.() ?? Date.now(); }

  private publish(activity: Activity) {
    const status = this.status(activity.roleId, activity.id);
    if (status) this.ports.changed?.(activity.roleId, status);
  }

  private async release(capture: CompanionCapture) {
    await capture.release?.();
    this.releases.delete(capture);
  }

  private prune(activity: Activity) {
    const cutoff = this.now() - 60_000;
    while (activity.spans[0]?.stoppedAt !== undefined && activity.spans[0].stoppedAt <= cutoff) {
      const span = activity.spans.shift()!;
      activity.expiredThrough = Math.max(0, span.stoppedAt! - activity.startedAt) / 1000;
      this.queue(async () => this.release(span.capture));
    }
  }

  private queue(action: () => Promise<void>): void {
    this.flight = this.flight.catch(() => undefined).then(action);
    void this.flight.catch(() => undefined);
  }

  private retire(activity: Activity): void {
    activity.desired = undefined;
    activity.controller.abort();
    activity.cancelWatch?.();
    activity.cancelWatch = undefined;
    const capture = activity.capture;
    activity.capture = undefined;
    if (capture) {
      const span = activity.spans.at(-1);
      if (span?.capture === capture) span.stoppedAt = this.now();
      this.retired.set(capture, activity);
      this.queue(async () => { await this.drainRetired(); });
    }
  }

  private async drainRetired(): Promise<boolean> {
    for (const [capture, activity] of this.retired) {
      try {
        await capture.stop();
        const span = activity.spans.find(span => span.capture === capture);
        if (span && Number.isFinite(capture.endedAt)) {
          span.stoppedAt = capture.endedAt;
          activity.lastCoverageEnd = Math.max(activity.lastCoverageEnd ?? activity.startedAt, capture.endedAt!);
        }
        // Seal and index a final short fragment. The retired owner cannot publish a new dialogue.
        await span?.consumer?.settle();
        await span?.consumer?.drain(AbortSignal.timeout(4500)).catch(() => undefined);
        this.retired.delete(capture);
      } catch {
        activity.fault = "capture_stop_unconfirmed";
        this.publish(activity);
      }
    }
    return this.retired.size === 0;
  }

  status(roleId: string, sessionId: string): CompanionRecordingStatus | undefined {
    const activity = this.activity;
    if (!activity || activity.id !== sessionId || activity.roleId !== roleId) return;
    return { activityId: activity.id, state: activity.state, startedAt: activity.startedAt,
      acknowledgedThrough: activity.acknowledgedThrough, acknowledgedThroughSeconds: activity.acknowledgedThroughSeconds,
      gaps: structuredClone(activity.gaps),
      ...(activity.fault ? { fault: activity.fault } : {}) };
  }

  async review(roleId: string, sessionId: string, start: number, end: number, signal: AbortSignal) {
    const activity = this.activity;
    if (!activity || activity.id !== sessionId || activity.roleId !== roleId) return;
    if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || end <= start) return;
    this.prune(activity);
    const spans = [];
    for (const span of [...activity.spans]) {
      const offset = Math.max(0, span.startedAt - activity.startedAt) / 1000;
      const until = span.stoppedAt === undefined ? end : (span.stoppedAt - activity.startedAt) / 1000;
      const left = Math.max(start, offset), right = Math.min(end, until);
      if (right <= left) continue;
      signal.throwIfAborted();
      spans.push({ offset_s: offset, data: await span.capture.review(left - offset, right - offset, signal) });
      if (this.activity !== activity) return;
    }
    const expired = Math.min(end, activity.expiredThrough ?? 0);
    return { activityId: activity.id, requested: { start_s: start, end_s: end }, spans,
      gaps: activity.gaps.filter(gap => gap.end_s > start && gap.start_s < end),
      ...(expired > start ? { expired: { start_s: start, end_s: expired } } : {}) };
  }

  async media(roleId: string, sessionId: string, offset: number, sequence: number, start: number, end: number,
    kind: CompanionRecordingMedia, signal: AbortSignal) {
    const activity = this.activity;
    if (!activity || activity.id !== sessionId || activity.roleId !== roleId) return;
    this.prune(activity);
    const span = activity.spans.find(item => Math.max(0, item.startedAt - activity.startedAt) / 1000 === offset);
    const bytes = await span?.capture.media?.(sequence, start, end, kind, signal);
    signal.throwIfAborted();
    if (this.activity === activity) return bytes;
  }

  async close(): Promise<void> {
    if (this.activity) this.retire(this.activity);
    await this.flight;
    if (!await this.drainRetired()) throw new Error("Companion recording stop could not be confirmed");
    await Promise.all([...this.releases].map(capture => this.release(capture)));
  }
}
