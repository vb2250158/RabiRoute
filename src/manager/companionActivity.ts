import { getTimeoutMs } from "../shared/timeoutSettings.js";
import { createHash, randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import { atomicRecordingJson } from "./allDayRecording.js";
import { COMPANION_ACTIVITY_KINDS, type CompanionCommand, type CompanionObservationPolicy, type CompanionObservation, type CompanionPreset, type CompanionRecordingStatus, type CompanionSession, type CompanionSnapshot, type CompanionVoiceContext } from "../shared/companionActivity.js";
import { companionJpeg, CompanionIntervalAudio, validateCompanionInterval, validateCompanionClip } from "./companionObservationInterval.js";
import { classifyCompanionScene, readCompanionSceneRules } from "./companionScene.js";
import type { CompanionWindowTypes } from "./companionWindowTypes.js";
import type { CompanionRecordingMedia } from "./companionCaptureAdapter.js";

export class CompanionError extends Error { constructor(message: string, readonly statusCode = 400) { super(message); } }
type Review = { clip: Buffer | null; id: string; sessionId: string; revision: number; createdAt: number; expiresAt: number; reactionExpiresAt: number; frame: Buffer | null; window: CompanionSession["window"]; replied: boolean; userInitiated: boolean; abort: AbortController };
type Start = { requestId: string; gatewayId: string; presetId: string; title: string; autoReview: boolean; voice: boolean; voiceLinked?: boolean; saveSummary: boolean; observationOwner?: "desktop" | "browser" };
export type CompanionRecordedObservation = {
  windowId: string;
  startedAt: number;
  endedAt: number;
  frame?: Buffer;
  audioStatus: string;
  transcript: string;
  missingAudioMs: number;
};
export type LinkedCompanionReview = {
  id: string; expiresAt: number; signal: AbortSignal; guidance: string; context: unknown;
  accepted(): void; readImage(): Buffer | undefined;
};
export type LinkedCompanionReply = {
  text: string; activityKind?: CompanionSession["activityKind"];
  present(text: string, expiresAt: number, assertCurrent: () => void): Promise<void>;
};
export type CompanionRecordingPort = {
  /** One logical recording follows this desktop activity, including its authorized foreground changes. */
  reconcile(session: CompanionSession): void;
  status(roleId: string, sessionId: string): CompanionRecordingStatus | undefined;
  review(roleId: string, sessionId: string, startSeconds: number, endSeconds: number, signal: AbortSignal): Promise<unknown>;
  media?(roleId: string, sessionId: string, offset: number, sequence: number, start: number, end: number,
    kind: CompanionRecordingMedia, signal: AbortSignal): Promise<Buffer | undefined>;
  close(): Promise<void>;
};
export type CompanionPorts = {
  presets: CompanionPreset[]; now?(): number;
  screenGuidance?: string;
  recording?: CompanionRecordingPort;
  sceneRules?: ReturnType<typeof readCompanionSceneRules>;
  windowTypes?: CompanionWindowTypes;
  observationPolicy?: CompanionObservationPolicy;
  transcribe?(reviewId: string, wav: Buffer, signal: AbortSignal, interval: { roleId: string; startedAt: number; endedAt: number }, assertCurrent?: () => void): Promise<string>;
  transcripts?(roleId: string, startedAt: number, endedAt: number, assertCurrent?: () => void): Promise<{ events: { id: string; startedAt: number; endedAt: number; text: string; source: string }[]; loading?: boolean; readError?: string }>;
  changed(roleId: string, session: CompanionSession | null): void;
  reaction(event: { roleId: string; sessionId: string; revision: number; text: string; state: string; expiresAt: number }): void;
  deliver(session: CompanionSession, review: { id: string; revision: number; text: string; expiresAt: number; frame: Buffer | null }, assertCurrent?: () => void): Promise<void>;
  deliverVoice?(session: CompanionSession, review: LinkedCompanionReview, assertCurrent: () => void): Promise<LinkedCompanionReply>;
  speak(session: CompanionSession, text: string, expiresAt: number, assertCurrent?: () => void): Promise<void>;
  cancelSpeech(scope: string, assertCurrent?: () => void): Promise<void>;
  context(session: CompanionSession, assertCurrent?: () => void): Promise<string>;
  startVoiceAssistant?(roleId: string, assertCurrent: () => void): Promise<void>;
  record?(session: CompanionSession, assertCurrent?: () => void): Promise<void>;
  save(session: CompanionSession, assertCurrent?: () => void): Promise<void>;
};
const clone = <T>(value: T): T => structuredClone(value);
const observationMaxAgeMs = 15_000;
export function companionSpeechScope(session: CompanionSession): string { return `companion.${session.id}.${session.revision}`; }
export function readCompanionPresets(value: unknown): CompanionPreset[] {
  const rows = (value as { presets?: unknown })?.presets;
  if (!Array.isArray(rows) || !rows.length || rows.length > 32) throw new Error("Invalid companion preset catalog");
  const ids = new Set<string>();
  return rows.map(row => {
    if (!row || !/^[a-z][a-z0-9-]{0,39}$/.test(row.id) || ids.has(row.id)
      || typeof row.label !== "string" || typeof row.labelEn !== "string" || typeof row.guidance !== "string"
      || row.guidance.length > 4000 || !Number.isInteger(row.reviewSeconds) || row.reviewSeconds < 0 || row.reviewSeconds > 3600
      || !Number.isInteger(row.replyAgeSeconds) || row.replyAgeSeconds < 5 || row.replyAgeSeconds > 300) throw new Error("Invalid companion preset");
    if (row.reactionAgeSeconds !== undefined && (!Number.isInteger(row.reactionAgeSeconds) || row.reactionAgeSeconds < 5 || row.reactionAgeSeconds > row.replyAgeSeconds)) throw new Error("Invalid companion reaction age");
    if (row.activityKind !== undefined && (row.activityKind === "uncertain" || !COMPANION_ACTIVITY_KINDS.includes(row.activityKind))) throw new Error("Invalid companion preset activity kind");
    if (row.allowAutomaticReplies !== undefined && typeof row.allowAutomaticReplies !== "boolean") throw new Error("Invalid companion automatic reply setting");
    if (row.silenceReviewSeconds !== undefined && (!Number.isInteger(row.silenceReviewSeconds) || row.silenceReviewSeconds < row.reviewSeconds || row.silenceReviewSeconds > 3600)) throw new Error("Invalid companion silence review interval");
    ids.add(row.id); return { ...row } as CompanionPreset;
  });
}
/** One Manager owns one explicitly started activity. Frames stay in bounded memory. */
export class CompanionActivity {
  private session: CompanionSession | null = null;
  private frame: Buffer | null = null;
  private clip: Buffer | null = null;
  private currentFrame: Buffer | null = null;
  private recordedObservation?: CompanionRecordedObservation;
  private media: CompanionObservation["media"];
  private interval: Omit<NonNullable<CompanionObservation["interval"]>, "jpeg"> | null = null;
  private audio = new CompanionIntervalAudio();
  private sequence = -1;
  private lastReviewAt = 0;
  private lastReviewedFingerprint = "";
  private lastReviewedSubtitle = "";
  private acknowledgedPreset?: string;
  private reviews = new Map<string, Review>();
  private starts = new Map<string, { fingerprint: string; sessionId: string }>();
  private delivering = false;
  private retryAt = 0;
  private failures = 0;
  private commands: Promise<unknown> = Promise.resolve();
  private persistence: Promise<void> = Promise.resolve();
  private lease: ReturnType<typeof setTimeout> | undefined;
  private readonly observationListeners = new Set<() => void>();
  constructor(private readonly ports: CompanionPorts) {}
  private now() { return this.ports.now?.() ?? Date.now(); }
  private persist(session: CompanionSession, ending = false, assertCurrent?: () => void): Promise<void> {
    if (!session.saveSummary) return Promise.resolve();
    const snapshot = clone(session);
    const work = this.persistence.catch(() => undefined).then(async () => {
      assertCurrent?.();
      if (ending) await this.ports.save(snapshot, assertCurrent);
      else await this.ports.record?.(snapshot, assertCurrent);
      assertCurrent?.();
    });
    this.persistence = work;
    return work;
  }
  private async recordInteraction(session: CompanionSession, assertCurrent?: () => void): Promise<void> {
    try { await this.persist(session, false, assertCurrent); }
    catch (error) { if (this.session === session) session.error = "互动状态未保存：" + (error instanceof Error ? error.message : String(error)); }
  }
  snapshot(roleId: string): CompanionSnapshot {
    const session = this.session?.roleId === roleId ? clone(this.session) : null;
    const recording = session && this.ports.recording?.status(roleId, session.id);
    return { presets: clone(this.ports.presets), session,
      ...(recording ? { recording } : {}),
      ...(this.ports.observationPolicy ? { observationPolicy: clone(this.ports.observationPolicy) } : {}) };
  }
  async reviewRecording(roleId: string, sessionId: string, start: number, end: number, signal: AbortSignal, assertCurrent?: () => void) {
    const session = this.current(roleId, sessionId);
    if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || end <= start) {
      throw new CompanionError("Invalid companion recording time range");
    }
    assertCurrent?.();
    const result = await this.ports.recording?.review(roleId, session.id, start, end, signal);
    signal.throwIfAborted();
    assertCurrent?.();
    if (session !== this.session || result === undefined) throw new CompanionError("Recording unavailable", 404);
    return result;
  }
  async recordingMedia(roleId: string, sessionId: string, offset: number, sequence: number, start: number, end: number,
    kind: CompanionRecordingMedia, signal: AbortSignal, assertCurrent?: () => void) {
    const session = this.current(roleId, sessionId);
    if (!Number.isFinite(offset) || offset < 0 || !Number.isSafeInteger(sequence) || sequence < 1 ||
      !Number.isFinite(start) || !Number.isFinite(end) || start < 0 || end <= start || end - start > 12) {
      throw new CompanionError("Invalid companion recording fragment");
    }
    assertCurrent?.();
    const result = await this.ports.recording?.media?.(roleId, session.id, offset, sequence, start, end, kind, signal);
    signal.throwIfAborted();
    assertCurrent?.();
    if (session !== this.session || !result) throw new CompanionError("Recording fragment unavailable", 404);
    return result;
  }
  acceptRecordedObservation(roleId: string, sessionId: string, part: CompanionRecordedObservation, signal: AbortSignal): void {
    signal.throwIfAborted();
    const session = this.session;
    if (!session || session.id !== sessionId || session.roleId !== roleId || session.status !== "active" ||
      session.observationOwner !== "desktop" || session.window?.id !== part.windowId) return;
    const boundary = session.observationStartedAt ?? session.startedAt;
    const previous = this.recordedObservation;
    if (!Number.isFinite(part.startedAt) || !Number.isFinite(part.endedAt) || part.startedAt < boundary || part.endedAt <= part.startedAt
      || part.endedAt < (previous?.endedAt ?? 0)) return;
    this.recordedObservation = previous && previous.endedAt === part.endedAt && previous.startedAt === part.startedAt
      ? { ...part, frame: part.frame ?? previous.frame } : part;
  }
  desktopCaptureRoles(): string[] | undefined {
    const session = this.session;
    if (session && session.status !== "ended") return session.observationOwner === "desktop" ? [session.roleId] : [];
  }
  activeRoleId(): string | undefined {
    return this.session && this.session.status !== "ended" ? this.session.roleId : undefined;
  }
  stopLinkedActivity(roleId: string, sessionId: string, assertCurrent: () => void): Promise<CompanionSnapshot> {
    return this.command(roleId, { sessionId, revision: 0, action: "stop" }, assertCurrent, true);
  }
  startLinkedAssistant(roleId: string, sessionId: string, assertCurrent?: () => void): Promise<CompanionSnapshot> {
    return this.serial(async () => {
      const session = this.current(roleId, sessionId);
      const guard = () => {
        assertCurrent?.();
        if (session !== this.session || session.status === "ended" || !session.voiceLinked) throw new CompanionError("语音联动设置已改变", 409);
      };
      guard();
      if (!this.ports.startVoiceAssistant) throw new CompanionError("语音助手不可用", 409);
      await this.ports.startVoiceAssistant(roleId, guard);
      guard();
      return this.snapshot(roleId);
    });
  }
  prepareVoiceContext(roleId: string, authorize: (session: CompanionSession) => void, wake?: { sessionId: string; notBefore: number }) {
    const session = this.session;
    if (!session || session.roleId !== roleId || session.status !== "active" || !session.voiceLinked) return;
    const { id, revision } = session;
    const submittedAt = this.now();
    const observedAt = session.lastObservationAt;
    if (observedAt === null || Math.abs(submittedAt - observedAt) > observationMaxAgeMs ||
        wake && (wake.sessionId !== id || observedAt < wake.notBefore || !this.currentFrame)) return;
    const frame = this.currentFrame;
    const context: CompanionVoiceContext = { sessionId: id, revision, observedAt, activityKind: session.activityKind,
      mode: this.ports.presets.find(preset => preset.id === session.presetId)!.label,
      ...(session.window ? { window: { title: session.window.title, processName: session.window.processName } } : {}),
      ...(this.media ? { media: clone(this.media) } : {}),
      ...(session.title ? { title: session.title } : {}),
      ...(session.subtitle ? { subtitle: session.subtitle } : {}),
      ...(session.positionSeconds !== null ? { positionSeconds: session.positionSeconds } : {}) };
    const valid = () => {
      if (this.session !== session || session.revision !== revision || session.status !== "active" ||
          this.now() - observedAt > observationMaxAgeMs) return false;
      try { authorize(session); return true; } catch { return false; }
    };
    return () => valid() ? { context, ...(frame ? { readImage: () => valid() ? frame : undefined } : {}) } : undefined;
  }
  waitForWakeObservation(roleId: string, wake: { sessionId: string; notBefore: number }, authorize: (session: CompanionSession) => void,
    signal: AbortSignal): Promise<ReturnType<CompanionActivity["prepareVoiceContext"]>> {
    return new Promise(resolve => {
      const finish = (result?: ReturnType<CompanionActivity["prepareVoiceContext"]>) => {
        this.observationListeners.delete(check);
        signal.removeEventListener("abort", abort);
        resolve(result);
      };
      const abort = () => finish();
      const check = () => {
        if (signal.aborted || this.session?.id !== wake.sessionId || this.session.status !== "active" || !this.session.voiceLinked) return finish();
        const read = this.prepareVoiceContext(roleId, authorize, wake);
        if (read) finish(read);
      };
      this.observationListeners.add(check);
      signal.addEventListener("abort", abort, { once: true });
      check();
    });
  }
  private clearReviews() { for (const review of this.reviews.values()) review.abort.abort(); this.reviews.clear(); }
  private serial<T>(action: () => Promise<T>): Promise<T> {
    const work = this.commands.catch(() => undefined).then(action); this.commands = work; return work;
  }
  private current(roleId: string, sessionId: unknown, revision?: unknown): CompanionSession {
    const s = this.session;
    if (!s || s.roleId !== roleId || s.id !== sessionId) throw new CompanionError("共同活动已改变，请重新读取", 409);
    if (revision !== undefined && s.revision !== revision) throw new CompanionError("活动版本已改变，请重新读取", 409);
    return s;
  }
  private publish() {
    if (this.session) { this.session.version++; this.ports.changed(this.session.roleId, clone(this.session)); }
    for (const listener of this.observationListeners) listener();
  }
  private reconcileRecording(session: CompanionSession) {
    if (session.observationOwner === "desktop") this.ports.recording?.reconcile(clone(session));
  }
  private armLease() {
    clearTimeout(this.lease);
    const s = this.session;
    if (!s || s.status !== "active") return;
    const id = s.id, revision = s.revision;
    // This is a liveness deadline renewed by actual frames, not a business poll.
    this.lease = setTimeout(() => {
      void this.command(s.roleId, { sessionId: id, revision, action: "pause", pauseReason: "capture_lost" }).catch(() => undefined);
    }, getTimeoutMs("deadline.manager.companionActivity.armLease", 20_000));
    this.lease.unref?.();
  }
  start(roleId: string, input: Start, assertCurrent?: () => void): Promise<CompanionSnapshot> {
    return this.serial(async () => {
      assertCurrent?.();
      if (!input || !/^[a-zA-Z0-9_.-]{8,128}$/.test(input.requestId) || !input.gatewayId || input.gatewayId.length > 128
        || !this.ports.presets.some(p => p.id === input.presetId) || typeof input.title !== "string" || input.title.length > 200
        || [input.autoReview, input.voice, input.saveSummary].some(v => typeof v !== "boolean")
        || input.voiceLinked !== undefined && typeof input.voiceLinked !== "boolean"
        || input.observationOwner !== undefined && !["desktop", "browser"].includes(input.observationOwner)) throw new CompanionError("Invalid activity settings");
      const key = `${roleId}:${input.requestId}`, fingerprint = JSON.stringify(input), old = this.starts.get(key);
      if (old) {
        if (old.fingerprint !== fingerprint || this.session?.id !== old.sessionId) throw new CompanionError("Start request was already used", 409);
        return this.snapshot(roleId);
      }
      if (this.session && this.session.status !== "ended") throw new CompanionError("请先结束当前共同活动", 409);
      const preset = this.ports.presets.find(p => p.id === input.presetId)!;
      await this.ports.windowTypes?.load(roleId, assertCurrent);
      assertCurrent?.();
      this.session = { id: randomUUID(), roleId, gatewayId: input.gatewayId, presetId: input.presetId, title: input.title.trim(),
        status: "active", revision: 1, startedAt: this.now(), lastObservationAt: null, positionSeconds: null, subtitle: "",
        autoReview: input.autoReview, voice: input.voice, voiceLinked: input.voiceLinked === true, saveSummary: input.saveSummary, notes: [], review: null, error: "",
        participation: { lastCommentAt: null, quietReplies: 0 },
        observationStartedAt: this.now(), audioThrough: this.now(),
        observationOwner: input.observationOwner || "browser", window: null, activityKind: preset.activityKind || "uncertain", version: 0 };
      this.frame = null; this.currentFrame = null; this.recordedObservation = undefined; this.media = undefined; this.clip = null; this.interval = null; this.audio.reset(); this.sequence = -1; this.lastReviewAt = 0; this.lastReviewedFingerprint = ""; this.clearReviews();
      this.retryAt = 0; this.failures = 0;
      this.acknowledgedPreset = undefined; this.lastReviewedSubtitle = "";
      this.starts.set(key, { fingerprint, sessionId: this.session.id });
      if (this.starts.size > 128) this.starts.delete(this.starts.keys().next().value!);
      this.session.lastInteractionAt = this.session.startedAt;
      this.reconcileRecording(this.session);
      await this.recordInteraction(this.session, assertCurrent);
      this.armLease(); this.publish(); return this.snapshot(roleId);
    });
  }
  command(roleId: string, input: CompanionCommand, assertCurrent?: () => void, linkedExit = false): Promise<CompanionSnapshot> {
    return this.serial(async () => {
      assertCurrent?.();
      const s = this.current(roleId, input.sessionId, linkedExit ? undefined : input.revision);
      if (linkedExit && (!s.voiceLinked || s.status === "ended")) throw new CompanionError("联动陪伴已改变", 409);
      if (!["pause", "resume", "seek", "stop", "interrupt", "set-mode", "set-voice-link"].includes(input.action)) throw new CompanionError("Invalid activity action");
      if (input.action === "seek" && (!Number.isFinite(input.positionSeconds) || input.positionSeconds! < 0)) throw new CompanionError("Invalid playback position");
      if (input.action === "set-mode" && !this.ports.presets.some(p => p.id === input.presetId)) throw new CompanionError("Invalid companion mode");
      if (input.action === "set-voice-link" && typeof input.voiceLinked !== "boolean") throw new CompanionError("Invalid companion voice link");
      if (s.status === "ended") {
        if (input.action !== "stop") throw new CompanionError("活动已结束", 409);
        return this.snapshot(roleId);
      }
      if (input.action === "set-mode" && input.presetId === s.presetId) return this.snapshot(roleId);
      if (input.action === "set-voice-link" && input.voiceLinked === Boolean(s.voiceLinked)) return this.snapshot(roleId);
      const oldScope = companionSpeechScope(s);
      // Fence late Agent/TTS completions before awaiting an external service.
      s.revision++; s.review = null; this.clearReviews(); this.frame = null; this.currentFrame = null; this.recordedObservation = undefined; this.media = undefined; this.clip = null; this.interval = null; this.audio.reset(); this.sequence = -1;
      s.observationStartedAt = this.now(); s.audioThrough = this.now();
      s.subtitle = ""; s.lastObservationAt = null;
      s.window = null;
      if (input.action === "set-mode") s.presetId = input.presetId!;
      if (input.action === "set-voice-link") s.voiceLinked = input.voiceLinked!;
      s.activityKind = this.ports.presets.find(p => p.id === s.presetId)!.activityKind || "uncertain";
      this.lastReviewAt = 0; this.lastReviewedFingerprint = ""; this.lastReviewedSubtitle = "";
      if (s.participation) s.participation.quietReplies = 0;
      if (input.action === "pause") { s.status = "paused"; s.pauseReason = input.pauseReason || "user"; }
      if (input.action === "resume") { s.status = "active"; delete s.pauseReason; }
      if (input.action === "seek") {
        s.positionSeconds = input.positionSeconds!;
      }
      if (input.action === "stop") { s.status = "ended"; s.endedAt = this.now(); }
      if (input.action === "stop" || input.action === "pause" || input.action === "resume") this.reconcileRecording(s);
      this.armLease(); this.publish();
      if (s.voice) {
        try { await this.ports.cancelSpeech(oldScope, assertCurrent); } catch (error) { s.error = `语音取消未确认：${error instanceof Error ? error.message : String(error)}`; }
      }
      assertCurrent?.();
      if (s.status === "ended" && s.saveSummary) {
        try { await this.persist(s, true, assertCurrent); } catch (error) { s.error = `活动摘要未保存：${error instanceof Error ? error.message : String(error)}`; }
      } else await this.recordInteraction(s, assertCurrent);
      this.publish(); return this.snapshot(roleId);
    });
  }
  observe(roleId: string, sessionId: string, revision: number, input: CompanionObservation, assertCurrent?: () => void,
    captureAllowed = true): CompanionSnapshot {
    assertCurrent?.();
    const s = this.current(roleId, sessionId, revision), now = this.now();
    if (s.status === "ended") throw new CompanionError("活动已结束", 409);
    if (!input || !Number.isInteger(input.sequence) || input.sequence < 0 || !Number.isFinite(input.capturedAt)
      || !["window", "player"].includes(input.source)
      || input.subtitle !== undefined && (typeof input.subtitle !== "string" || input.subtitle.length > 2000)
      || input.positionSeconds !== undefined && (!Number.isFinite(input.positionSeconds) || input.positionSeconds < 0)) throw new CompanionError("Invalid or stale observation");
    if (Math.abs(now - input.capturedAt) > 10_000) throw new CompanionError("Observation is stale; acquire a fresh frame", 409);
    if (input.window && (typeof input.window.id !== "string" || !input.window.id || input.window.id.length > 128 || typeof input.window.title !== "string"
      || input.window.title.length > 200 || typeof input.window.processName !== "string" || input.window.processName.length > 120)) throw new CompanionError("Invalid foreground context");
    if (input.media && (!["video", "audio", "unknown"].includes(input.media.kind)
      || !["playing", "paused"].includes(input.media.status) || typeof input.media.title !== "string"
      || input.media.title.length > 200)) throw new CompanionError("Invalid media evidence");
    if (input.sequence <= this.sequence) return this.snapshot(roleId);
    let image: Buffer | null;
    try { image = input.jpeg ? companionJpeg(input.jpeg) : null; } catch (error) { throw new CompanionError((error as Error).message); }
    if (!image && !input.subtitle) throw new CompanionError("Observation has no visible content");
    const windowChanged = Boolean(s.window && input.window
      && (s.window.id !== input.window.id || s.window.title !== input.window.title));
    const boundary = windowChanged ? input.capturedAt : s.observationStartedAt ?? s.startedAt;
    let storyboard: Buffer | null, clip: Buffer | null, audio: ReturnType<CompanionIntervalAudio["validate"]>;
    try { storyboard = validateCompanionInterval(input, boundary); clip = validateCompanionClip(input, boundary); audio = this.audio.validate(input); }
    catch (error) { throw new CompanionError((error as Error).message); }
    if (windowChanged) {
      const oldScope = companionSpeechScope(s);
      this.recordedObservation = undefined;
      const pending = s.review ? this.reviews.get(s.review.id) : undefined;
      s.revision++; s.activityKind = "uncertain";
      if (!pending?.userInitiated || pending.replied || s.review?.status === "failed") {
        s.review = null; this.clearReviews();
      }
      s.observationStartedAt = input.capturedAt; s.audioThrough = input.capturedAt; this.audio.reset();
      this.lastReviewAt = 0; this.lastReviewedFingerprint = ""; this.lastReviewedSubtitle = "";
      if (s.participation) s.participation.quietReplies = 0;
      const revision = s.revision;
      // Fence the old scene immediately. Cancelling playback must not delay the fresh frame.
      if (s.voice) void this.ports.cancelSpeech(oldScope).catch(error => {
        if (this.session?.id === s.id && s.revision === revision) {
          s.error = `语音取消未确认：${error instanceof Error ? error.message : String(error)}`; this.publish();
        }
      });
    }
    // The producer starts a new sequence when it receives the new revision.
    this.sequence = windowChanged ? -1 : input.sequence;
    this.frame = storyboard || image;
    this.currentFrame = image;
    this.clip = clip;
    this.interval = input.interval ? { startedAt: input.interval.startedAt, endedAt: input.interval.endedAt,
      frameTimes: [...input.interval.frameTimes], sampleCount: input.interval.sampleCount, coverageStartedAt: input.interval.coverageStartedAt } : null;
    s.audioThrough = this.audio.append(audio, boundary, input.capturedAt) || s.audioThrough;
    s.lastObservationAt = input.capturedAt;
    s.version++;
    s.window = input.window || null;
    this.media = input.media ? clone(input.media) : undefined;
    s.positionSeconds = input.positionSeconds ?? null; s.subtitle = input.subtitle ?? ""; this.armLease();
    if (captureAllowed) this.reconcileRecording(s);
    for (const listener of this.observationListeners) listener();
    const preset = this.ports.presets.find(p => p.id === s.presetId)!;
    const learned = this.ports.windowTypes?.classify(roleId, input.window) || "uncertain";
    const inferred = preset.activityKind || (learned !== "uncertain" ? learned : classifyCompanionScene(input, this.ports.sceneRules || []));
    if (inferred !== "uncertain" && inferred !== s.activityKind) {
      s.activityKind = inferred;
      this.publish();
    }
    else if (windowChanged) this.publish();
    const sceneCanAsk = preset.activityKind
      ? preset.allowAutomaticReplies !== false
      : s.activityKind !== "work" && s.activityKind !== "other";
    if (s.review?.status === "delivered") {
      const r = this.reviews.get(s.review.id);
      // Once a comment can no longer play, a fresh interval replaces the stalled review.
      if (r && !r.userInitiated && now > Math.min(r.expiresAt, r.reactionExpiresAt)) {
        s.review.status = "expired"; this.publish();
      }
    }
    if (!sceneCanAsk || s.status !== "active" || !s.autoReview || preset.reviewSeconds <= 0 || input.paused || this.delivering
      || now < this.retryAt || s.review && ["dispatching", "delivered"].includes(s.review.status)) return this.snapshot(roleId);
    const fingerprint = createHash("sha256").update(s.subtitle || image || "").update(audio?.pcm || "").digest("hex");
    const quietReplies = s.participation?.quietReplies ?? 0;
    const newSubtitle = Boolean(s.subtitle && s.subtitle !== this.lastReviewedSubtitle);
    const quietDelay = (preset.silenceReviewSeconds ?? preset.reviewSeconds) * 2 ** Math.min(2, Math.max(0, quietReplies - 1));
    const reviewDelay = quietReplies && !newSubtitle ? quietDelay : preset.reviewSeconds;
    const silenceReviewDue = preset.silenceReviewSeconds !== undefined
      && now - this.lastReviewAt >= Math.max(reviewDelay, preset.silenceReviewSeconds) * 1000
      && now - (s.participation?.lastCommentAt ?? s.startedAt) >= preset.silenceReviewSeconds * 1000;
    if ((fingerprint !== this.lastReviewedFingerprint || silenceReviewDue) && (this.lastReviewAt
        ? now - this.lastReviewAt >= reviewDelay * 1000
        : !this.ports.observationPolicy || now - s.startedAt >= this.ports.observationPolicy.initialReviewSeconds * 1000)) {
      this.lastReviewedFingerprint = fingerprint;
      this.lastReviewedSubtitle = s.subtitle;
      void this.review(roleId, sessionId, s.revision, "").catch(error => {
        if (this.session?.id === sessionId) { this.session.error = error.message; this.publish(); }
      });
    }
    // Snapshots are returned to the producer; no image-per-second SSE broadcasts.
    return this.snapshot(roleId);
  }
  async review(roleId: string, sessionId: string, revision: number, userText: string, assertCurrent?: () => void): Promise<CompanionSnapshot> {
    assertCurrent?.();
    const s = this.current(roleId, sessionId, revision), now = this.now();
    if (s.status === "ended" || typeof userText !== "string" || userText.length > 2000) throw new CompanionError("Invalid activity discussion");
    if (!s.lastObservationAt || now - s.lastObservationAt > observationMaxAgeMs) throw new CompanionError("当前画面已中断，请恢复陪伴采集", 409);
    if (s.voiceLinked && userText.trim()) throw new CompanionError("语音联动期间请在语音助手中交流", 409);
    if (this.delivering) throw new CompanionError("Agent 正在接收上一段内容", 409);
    if (userText.trim()) {
      const oldScope = companionSpeechScope(s);
      s.revision++; revision = s.revision; this.clearReviews(); this.sequence = -1;
      if (s.participation) s.participation.quietReplies = 0;
      if (s.voice) await this.ports.cancelSpeech(oldScope, assertCurrent);
      this.current(roleId, sessionId, revision);
    }
    const preset = this.ports.presets.find(p => p.id === s.presetId)!;
    const startedAt = s.observationStartedAt ?? s.startedAt, endedAt = s.lastObservationAt;
    const interval = this.interval?.startedAt === startedAt ? this.interval : null;
    const latest = this.recordedObservation;
    const recorded = !userText.trim() && latest && latest.windowId === s.window?.id
      && latest.startedAt >= startedAt && Math.abs(now - latest.endedAt) <= observationMaxAgeMs ? latest : undefined;
    const r: Review = { id: randomUUID(), sessionId, revision, createdAt: now,
      expiresAt: now + (userText ? 180 : preset.replyAgeSeconds) * 1000,
      reactionExpiresAt: now + (userText ? 180 : preset.reactionAgeSeconds ?? preset.replyAgeSeconds) * 1000,
      frame: recorded?.frame ?? (interval ? this.frame : this.currentFrame), clip: !recorded && interval ? this.clip : null, window: clone(s.window), replied: false, userInitiated: Boolean(userText.trim()), abort: new AbortController() };
    const audio = this.audio.freeze(startedAt, endedAt);
    s.observationStartedAt = endedAt;
    this.clearReviews(); this.reviews.set(r.id, r); this.lastReviewAt = now;
    s.review = { id: r.id, status: "dispatching", observation: { startedAt, endedAt, frameCount: interval?.frameTimes.length ?? 1,
      sampleCount: interval?.sampleCount ?? 1, audioStatus: recorded?.audioStatus ?? (audio.wav ? "transcribing" : audio.status),
      transcriptCharacters: 0, missingAudioMs: recorded?.missingAudioMs ?? audio.missingMs, excludedPetVoiceMs: recorded ? 0 : audio.suppressedMs } }; s.error = "";
    if (userText.trim()) {
      s.notes = [...s.notes, { at: now, speaker: "user" as const, text: userText.trim() }].slice(-40);
      s.lastInteractionAt = now;
    }
    const contextValues = { activityKind: s.activityKind, window: clone(s.window),
      ...(s.title ? { title: s.title } : {}), ...(s.positionSeconds !== null ? { positionSeconds: s.positionSeconds } : {}),
      ...(s.subtitle ? { subtitle: s.subtitle } : {}), ...(userText.trim() ? { userText: userText.trim() } : {}),
      ...(s.notes.length ? { recentDiscussion: clone(s.notes.slice(-3)) } : {}), observedAt: endedAt,
      observationInterval: recorded ? { startedAt: recorded.startedAt, endedAt: recorded.endedAt } :
        { startedAt, endedAt, ...(interval ? { frameTimes: interval.frameTimes, sampledFrom: interval.sampleCount,
        coverageStartedAt: interval.coverageStartedAt } : {}) } };
    this.publish(); this.delivering = true;
    try {
      if (userText.trim()) await this.recordInteraction(s, assertCurrent);
      let transcript = recorded?.transcript ?? "", audioStatus = recorded?.audioStatus ?? audio.status;
    if (!recorded && audio.wav) {
        try {
          if (!this.ports.transcribe) throw new Error("System audio transcription is unavailable");
          assertCurrent?.();
          transcript = (await this.ports.transcribe(r.id, audio.wav, r.abort.signal, { roleId, startedAt, endedAt }, assertCurrent)).trim().slice(0, 10000);
          assertCurrent?.();
          audioStatus = "transcribed";
        } catch (error) {
          if (r.abort.signal.aborted) return this.snapshot(roleId);
          audioStatus = "transcription_failed";
          audio.error = error instanceof Error ? error.message.slice(0, 200) : "ASR failed";
        }
      }
      let microphone: { status: string; segments?: { id: string; startedAt: number; endedAt: number; text: string }[]; error?: string } = { status: "unavailable" };
      if (this.ports.transcripts) {
        try {
          assertCurrent?.();
          const records = await this.ports.transcripts(roleId, startedAt, endedAt, assertCurrent);
          assertCurrent?.();
          let characters = 0;
          const segments = records.events.filter(row => row.source === "microphone").sort((a,b) => a.startedAt - b.startedAt || a.id.localeCompare(b.id))
            .slice(-64).map(row => { const text = row.text.slice(0, Math.max(0, 10000 - characters)); characters += text.length; return { id: row.id, startedAt: row.startedAt, endedAt: row.endedAt, text }; }).filter(row => row.text);
          microphone = { status: records.readError ? "read_failed" : records.loading ? "history_loading" : segments.length ? "transcribed" : "no_speech", segments,
            ...(records.readError ? { error: records.readError.slice(0,200) } : {}) };
        } catch (error) { microphone = { status: "read_failed", error: error instanceof Error ? error.message.slice(0,200) : "ASR history unavailable" }; }
      }
      if (r.abort.signal.aborted || this.session !== s || !r.userInitiated && s.revision !== revision) return this.snapshot(roleId);
      // ASR preparation does not spend the Agent's response budget. Still cap total
      // scene age by the original classification deadline, so old footage cannot revive.
      r.reactionExpiresAt = Math.min(r.expiresAt, this.now() + (userText ? 180 : preset.reactionAgeSeconds ?? preset.replyAgeSeconds) * 1000);
      if (this.now() > r.expiresAt) {
        s.review = { ...s.review, id: r.id, status: "expired" }; return this.snapshot(roleId);
      }
      if (s.review?.id === r.id) s.review.reactionExpiresAt = r.reactionExpiresAt;
      if (s.review?.id === r.id && s.review.observation) {
        s.review.observation.audioStatus = audioStatus;
        s.review.observation.transcriptCharacters = transcript.length + (microphone.segments?.reduce((sum,row) => sum + row.text.length, 0) ?? 0);
        this.publish();
      }
      const sinceCommentSeconds = Math.floor((this.now() - (s.participation?.lastCommentAt ?? s.startedAt)) / 1000);
      const missingAudioMs = recorded?.missingAudioMs ?? audio.missingMs;
      const context = JSON.stringify({ ...contextValues, participation: { sinceCommentSeconds, quietReplies: s.participation?.quietReplies ?? 0,
        invitation: preset.silenceReviewSeconds !== undefined && sinceCommentSeconds >= preset.silenceReviewSeconds ? "已经安静了一会儿，看看这一段有没有想分享的感受或吐槽" : "一起参与眼前这段内容" },
        microphone, frameLayout: "按时间从左到右、从上到下排列；角标为距本段开始的秒数", systemPlayback: { source: recorded ? "当前窗口连续录制" : "本段电脑播放声音", status: audioStatus,
        ...(transcript ? { transcript } : {}), ...(missingAudioMs ? { missingMs: missingAudioMs } : {}),
        ...(!recorded && audio.suppressedMs ? { petVoiceExcludedMs: audio.suppressedMs } : {}), ...(!recorded && audio.error ? { error: audio.error } : {}) } });
      assertCurrent?.();
      const assertDeliveryCurrent = () => {
        assertCurrent?.();
        if (r.abort.signal.aborted || this.session !== s || this.reviews.get(r.id) !== r ||
            s.status !== "active" || this.now() > r.expiresAt) {
          throw new CompanionError("陪伴场景已改变或观察已过期", 409);
        }
      };
      if (s.voiceLinked) {
        if (!this.ports.deliverVoice) throw new CompanionError("语音助手不可用", 409);
        assertDeliveryCurrent();
        const result = await this.ports.deliverVoice(clone(s), {
          id: r.id, expiresAt: r.expiresAt, signal: r.abort.signal, guidance: preset.guidance, context: JSON.parse(context),
          accepted: () => {
            assertDeliveryCurrent();
            if (s.review?.id === r.id && s.review.status === "dispatching") {
              s.review.status = "delivered";
              s.review.deliveredAt = this.now();
              this.publish();
            }
          },
          readImage: () => {
            try { assertDeliveryCurrent(); return r.frame ?? undefined; } catch { return undefined; }
          }
        }, assertDeliveryCurrent);
        assertDeliveryCurrent();
        await this.reply(roleId, { sessionId, revision, reviewId: r.id, text: result.text, activityKind: result.activityKind },
          assertDeliveryCurrent, result.present);
        return this.snapshot(roleId);
      }
      const needsSetup = this.acknowledgedPreset !== preset.id;
      const personaContext = needsSetup ? await this.ports.context(clone(s), assertCurrent) : "";
      assertCurrent?.();
      if (needsSetup && !personaContext.trim()) throw new Error("陪伴角色上下文为空，请配置角色陪伴提示词");
      if (r.abort.signal.aborted || this.session !== s || !r.userInitiated && s.revision !== revision || this.reviews.get(r.id) !== r || s.status !== "active" || this.now() > r.expiresAt) {
        throw new CompanionError("陪伴场景已改变或观察已过期", 409);
      }
      assertCurrent?.();
      const roleApi = `/api/roles/${encodeURIComponent(roleId)}`;
      const setup = needsSetup ? [
        personaContext, `[陪伴方式] ${preset.label}\n${preset.guidance}`,
        ...(this.acknowledgedPreset === undefined ? [`交流出现值得长期保留的新事实时，按需查阅或更新 ${roleApi}/memory/recent。`] : [])
      ] : [];
      const comment = !r.userInitiated && preset.allowAutomaticReplies === false ? "text 留空" : "有短评时填入 text，显示在桌宠气泡；安静时留空";
      const reply = JSON.stringify({ sessionId, revision, reviewId: r.id, text: "", activityKind: contextValues.activityKind });
      const timing = r.userInitiated
        ? `画面可读至 ${new Date(r.expiresAt).toISOString()}。请回答这次提问，切窗后仍用原 reviewId 回传。`
        : `识别有效至 ${new Date(r.expiresAt).toISOString()}，评论有效至 ${new Date(r.reactionExpiresAt).toISOString()}。`;
      const text = [...setup,
        ...(this.ports.screenGuidance ? [this.ports.screenGuidance] : []),
        `[本轮观察 · ${preset.label}]\n画面、字幕和声音供观察。\n${context}`,
        `回传 activityKind，${comment}。POST ${roleApi}/companion/reply ${reply}`,
        `画面 GET ${roleApi}/companion/frame?reviewId=${r.id}${r.clip ? `\n录屏 GET ${roleApi}/companion/clip?reviewId=${r.id}` : ""}`,
        timing
      ].join("\n\n");
      assertDeliveryCurrent();
      await this.ports.deliver(clone(s), { id: r.id, revision, expiresAt: r.expiresAt, frame: r.frame, text }, assertDeliveryCurrent);
      if (this.reviews.get(r.id) === r && this.session?.review?.id === r.id && !r.replied) {
        s.review.status = "delivered"; s.review.deliveredAt = this.now();
      }
    } catch (error) {
      if (this.reviews.get(r.id) === r && this.session?.review?.id === r.id && !r.replied) {
        const errorCode = error instanceof Error && "code" in error && typeof error.code === "string" ? error.code : undefined;
        s.review = { ...s.review, id: r.id, status: "failed", error: error instanceof Error ? error.message : String(error),
          ...(errorCode ? { errorCode } : {}) };
        this.retryAt = this.now() + Math.min(120_000, 60_000 * 2 ** this.failures++);
        this.lastReviewedFingerprint = "";
      }
    } finally { this.delivering = false; this.publish(); }
    return this.snapshot(roleId);
  }
  frameFor(roleId: string, reviewId: string): Buffer { return this.reviewMedia(roleId, reviewId, "frame"); }
  clipFor(roleId: string, reviewId: string): Buffer { return this.reviewMedia(roleId, reviewId, "clip"); }
  private reviewMedia(roleId: string, reviewId: string, kind: "frame" | "clip"): Buffer {
    const r = this.reviews.get(reviewId);
    if (!r || !this.session || this.session.roleId !== roleId || this.session.id !== r.sessionId
      || !r.userInitiated && this.session.revision !== r.revision || this.now() > r.expiresAt || !r[kind]) throw new CompanionError("Media expired or unavailable", 404);
    return r[kind];
  }
  async reply(roleId: string, input: { sessionId: string; revision: number; reviewId: string; text: string; state?: string; activityKind?: CompanionSession["activityKind"] },
    assertCurrent?: () => void, presentVoice?: LinkedCompanionReply["present"]): Promise<CompanionSnapshot> {
    assertCurrent?.();
    const s = this.current(roleId, input.sessionId), r = this.reviews.get(input.reviewId);
    const sameScene = s.revision === input.revision;
    if (!sameScene && (!r?.userInitiated || r.revision !== input.revision)) {
      throw new CompanionError("活动版本已改变，请重新读取", 409);
    }
    const acceptedQuestion = r?.userInitiated && s.review?.id === r.id && s.review.status === "delivered";
    if (!r || r.sessionId !== s.id || r.revision !== input.revision || s.status === "ended" || !r.replied && !acceptedQuestion && this.now() > r.expiresAt) {
      throw new CompanionError("回应已过期", 409);
    }
    if (Boolean(s.voiceLinked) !== Boolean(presentVoice)) throw new CompanionError("回应来源已改变", 409);
    if (r.replied) return this.snapshot(roleId);
    if (typeof input.text !== "string" || input.text.length > 1000 || input.state !== undefined && !/^[a-z][a-z0-9-]{0,79}$/.test(input.state)) throw new CompanionError("Invalid companion reply");
    if (input.activityKind !== undefined && !COMPANION_ACTIVITY_KINDS.includes(input.activityKind)) throw new CompanionError("Invalid activity kind");
    const preset = this.ports.presets.find(p => p.id === s.presetId)!;
    if (sameScene && preset.activityKind) s.activityKind = preset.activityKind;
    if (sameScene && !preset.activityKind && input.activityKind && input.activityKind !== "uncertain") {
      s.activityKind = input.activityKind;
      if (r.window) {
        const learning = this.ports.windowTypes?.learn(roleId, r.window, input.activityKind, assertCurrent).catch(error => {
        if (this.session?.id === s.id && this.session.revision === r.revision) {
          s.error = `窗口类型未保存：${error instanceof Error ? error.message : String(error)}`; this.publish();
        }
        });
        if (assertCurrent) { await learning; assertCurrent(); }
      }
    }
    if (this.session !== s || this.reviews.get(r.id) !== r || (!r.userInitiated && s.revision !== r.revision)) {
      throw new CompanionError("回应已过期", 409);
    }
    if (r.replied) return this.snapshot(roleId);
    this.retryAt = 0; this.failures = 0;
    r.replied = true;
    if (!s.voiceLinked && this.session === s && this.reviews.get(r.id) === r) {
      this.acknowledgedPreset = preset.id;
    }
    const now = this.now();
    const reactionExpiresAt = r.userInitiated ? now + (preset.reactionAgeSeconds ?? preset.replyAgeSeconds) * 1000 : r.reactionExpiresAt;
    const canComment = r.userInitiated || (now <= reactionExpiresAt && preset.allowAutomaticReplies !== false);
    const text = canComment ? input.text.trim() : "";
    s.review = { ...s.review, id: r.id, status: "replied", outcome: text ? "commented" : input.text.trim() ? "comment_expired" : "quiet" };
    const participation = s.participation ??= { lastCommentAt: null, quietReplies: 0 };
    if (text) { participation.lastCommentAt = this.now(); participation.quietReplies = 0; }
    else if (!r.userInitiated && !input.text.trim()) participation.quietReplies++;
    if (text) {
      s.notes = [...s.notes, { at: this.now(), speaker: "assistant" as const, text }].slice(-40);
      s.lastInteractionAt = this.now();
    }
    await this.recordInteraction(s, assertCurrent);
    if (this.session !== s || !r.userInitiated && s.revision !== r.revision || this.reviews.get(r.id) !== r) return this.snapshot(roleId);
    assertCurrent?.();
    if (text && this.now() <= reactionExpiresAt) {
      const reactionRevision = s.revision;
      if (!presentVoice) this.ports.reaction({ roleId, sessionId: s.id, revision: reactionRevision, text, state: input.state || "attention", expiresAt: reactionExpiresAt });
      if (s.voice || presentVoice) {
        const assertReactionCurrent = () => {
          assertCurrent?.();
          if (this.session !== s || s.revision !== reactionRevision ||
              this.now() > reactionExpiresAt) throw new CompanionError("陪伴回应已过期", 409);
        };
        try {
          assertReactionCurrent();
          if (presentVoice) await presentVoice(text, reactionExpiresAt, assertReactionCurrent);
          else await this.ports.speak(clone(s), text, reactionExpiresAt, assertReactionCurrent);
        }
        catch (error) { if (this.session?.id === s.id && this.session.revision === reactionRevision) s.error = `语音未播放：${error instanceof Error ? error.message : String(error)}`; }
      }
    }
    this.publish(); return this.snapshot(roleId);
  }
  async dispose() {
    clearTimeout(this.lease);
    if (this.session && this.session.status !== "ended") await this.command(this.session.roleId,
      { sessionId: this.session.id, revision: this.session.revision, action: "stop" });
    await this.ports.recording?.close();
    await this.ports.windowTypes?.flush();
  }
}

export async function recordCompanionInteraction(roleDirectory: string, session: CompanionSession, assertCurrent?: () => void): Promise<void> {
  assertCurrent?.();
  if (!session.saveSummary) return;
  const directory = path.join(roleDirectory, "companion", "sessions");
  await atomicRecordingJson(path.join(directory, `${session.id}.json`), { schemaVersion: 1, ...session,
    subtitle: "", window: null, lastObservationAt: null, review: null, error: "" }, assertCurrent);
  await atomicRecordingJson(path.join(roleDirectory, "companion", "state.json"), {
    id: session.id, roleId: session.roleId, status: session.status, lastInteractionAt: session.lastInteractionAt
  }, assertCurrent);
}
export async function saveCompanionSummary(roleDirectory: string, session: CompanionSession, assertCurrent?: () => void): Promise<void> {
  assertCurrent?.();
  if (!session.saveSummary) return;
  await recordCompanionInteraction(roleDirectory, session, assertCurrent);
  await atomicRecordingJson(path.join(roleDirectory, "companion", "last.json"), { id: session.id }, assertCurrent);
}
export async function lastCompanionSummary(roleDirectory: string): Promise<CompanionSession | null> {
  try {
    const pointer = JSON.parse(await fs.readFile(path.join(roleDirectory, "companion", "last.json"), "utf8"));
    if (!/^[a-f0-9-]{36}$/.test(pointer.id)) throw new Error("Invalid activity summary pointer");
    return JSON.parse(await fs.readFile(path.join(roleDirectory, "companion", "sessions", `${pointer.id}.json`), "utf8"));
  } catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return null; throw error; }
}
