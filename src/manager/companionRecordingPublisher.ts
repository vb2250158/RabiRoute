import { createHash } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import type { CompanionRecordedObservation } from "./companionActivity.js";
import { NativeCompanionCapture } from "./companionCaptureAdapter.js";
import type { CompanionCapture, CompanionCaptureSource } from "./companionRecordingRuntime.js";
import type { CompanionRecordingPart, CompanionRecordingRange } from "./companionRecordingConsumer.js";

type PublisherPorts = {
  active(source: CompanionCaptureSource): boolean;
  publish(source: CompanionCaptureSource, observation: CompanionRecordedObservation, signal: AbortSignal): void;
  transcribe(id: string, wav: Buffer, signal: AbortSignal, assertCurrent: () => void): Promise<string>;
};

export class CompanionRecordingPublisher {
  private transcription?: Promise<void>;

  constructor(private readonly ports: PublisherPorts) {}

  async gap(gap: CompanionRecordingRange & { reason: string }, sequence: number,
    capture: CompanionCapture, signal: AbortSignal) {
    if (!(capture instanceof NativeCompanionCapture)) throw new Error("Unknown companion capture worker");
    await capture.recordGap(gap, sequence, signal);
  }

  async consume(source: CompanionCaptureSource, part: CompanionRecordingPart, capture: CompanionCapture, signal: AbortSignal) {
    if (!(capture instanceof NativeCompanionCapture)) throw new Error("Unknown companion capture worker");
    const ready = await capture.ready(part, signal);
    const offset = Math.max(0, (capture.startedAt - source.startedAt) / 1000);
    for (const gap of ready.sourceGaps) {
      const start = Math.max(gap.start_s, part.start_s), end = Math.min(gap.end_s, part.end_s);
      if (end > start) await this.gap({ start_s: start + offset, end_s: end + offset, reason: gap.reason }, part.seq, capture, signal);
    }
    if (!ready.foreground || !this.ports.active(source)) {
      if (ready.audioStatus === "pending") void capture.markAsr(part.seq, "deferred", signal).catch(() => undefined);
      return;
    }
    const note: CompanionRecordedObservation = { windowId: source.target.windowId + ":" + source.target.pid,
      startedAt: ready.startedAt, endedAt: ready.endedAt, missingAudioMs: ready.missingAudioMs,
      audioStatus: ready.audioStatus === "pending" ? "transcription_pending" : "unavailable", transcript: "" };
    const assertCurrent = () => {
      signal.throwIfAborted();
      if (!this.ports.active(source)) throw new Error("Companion window changed");
    };
    const publish = () => {
      assertCurrent();
      this.ports.publish(source, { ...note }, signal);
    };
    const read = (kind: "storyboard" | "audio") => capture.media(part.seq, part.start_s, part.end_s, kind, signal);
    const asr = (state: "processing" | "deferred" | "transcribed" | "empty" | "unavailable") => capture.markAsr(part.seq, state, signal);
    publish();
    if (ready.storyboard === "ready" || ready.storyboard === "pending") {
      void (async () => {
        for (let attempt = 0; attempt < 8; attempt++) {
          assertCurrent();
          const bytes = await read("storyboard");
          if (bytes && bytes[0] === 0xff && bytes[1] === 0xd8) {
            note.frame = bytes;
            publish();
            return;
          }
          await delay(300, undefined, { signal });
        }
      })().catch(() => undefined);
    }
    if (ready.audioStatus !== "pending") return;
    if (this.transcription) {
      void asr("deferred").catch(() => undefined);
      note.audioStatus = "transcription_deferred";
      if (!signal.aborted && this.ports.active(source)) publish();
      return;
    }
    this.transcription = (async () => {
      try {
        const audio = await read("audio");
        if (!audio || audio.toString("ascii", 0, 4) !== "RIFF" || audio.toString("ascii", 8, 12) !== "WAVE") {
          throw new Error("Missing companion playback audio");
        }
        assertCurrent();
        await asr("processing");
        const id = createHash("sha256").update(source.activityId + ":" + capture.startedAt + ":" + part.seq).digest("hex");
        note.transcript = (await this.ports.transcribe(id, audio, signal, assertCurrent)).trim().slice(0, 10_000);
        assertCurrent();
        await asr(note.transcript ? "transcribed" : "empty");
        note.audioStatus = note.transcript ? "transcribed" : "transcription_empty";
        publish();
      } catch {
        if (signal.aborted) {
          await capture.markAsr(part.seq, "deferred", AbortSignal.timeout(1500)).catch(() => undefined);
          return;
        }
        if (!signal.aborted && this.ports.active(source)) {
          await asr("unavailable").catch(() => undefined);
          note.audioStatus = "transcription_failed";
          note.transcript = "";
          if (!signal.aborted && this.ports.active(source)) publish();
        }
      }
    })().finally(() => { this.transcription = undefined; });
    void this.transcription.catch(() => undefined);
  }
}
