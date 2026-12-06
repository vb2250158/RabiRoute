import test from "node:test";
import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { setImmediate as turn } from "node:timers/promises";
import { companionRecordingPage, NativeCompanionCapture } from "./companionCaptureAdapter.js";
import { CompanionRecordingConsumer } from "./companionRecordingConsumer.js";
import { CompanionRecordingPublisher } from "./companionRecordingPublisher.js";

test("native retention receipt commits the missing prefix before offering the surviving raw part", async () => {
  let through = 0;
  const receipt: string[] = [];
  const consumer = new CompanionRecordingConsumer({
    read: async () => companionRecordingPage({
      cursor: { through, atS: through === 8 ? 24 : through === 9 ? 27 : 0 },
      retainedFromS: 24, indexedThroughS: 84, capture: { state: "recording", throughS: 84 },
      ...(through === 0 ? { expired: { startS: 0, endS: 24, acknowledgeThrough: 8 } } : {}),
      ...(through < 9 ? { acknowledgeThrough: 9 } : {}),
      items: through < 9 ? [{ sequence: 9, startS: 24, endS: 27, state: "ready", asr: { state: "deferred" },
        video: { file: "segments/000000008/video.mkv" }, audio: { file: "segments/000000008/playback.wav", missingS: 0 } }] : [],
    }),
    acknowledge: async sequence => {
      receipt.push(`ack ${sequence}`);
      through = sequence;
      return { through };
    },
    expired: async range => { receipt.push(`expired ${range.start_s}–${range.end_s}`); },
    part: async part => { receipt.push(`${part.state} ${part.start_s}–${part.end_s}`); },
  });
  await consumer.drain(new AbortController().signal);
  assert.deepEqual(receipt, ["expired 0–24", "ack 8", "ready 24–27", "ack 9"]);
});

test("slow playback ASR does not stop the native cursor, raw review, or the next part", async context => {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "rabi-companion-publisher-")));
  context.after(() => fs.rm(root, { recursive: true, force: true }));
  const lease = path.join(root, "capture");
  const start = Date.now();
  const nativeParts = [1, 2, 3, 4].map(sequence => {
    const slot = `segments/${String(sequence).padStart(9, "0")}`, startS = (sequence - 1) * 3, endS = sequence * 3;
    return { sequence, state: "ready", startS, endS, startUtc: new Date(start + startS * 1000).toISOString(),
      endUtc: new Date(start + endS * 1000).toISOString(), video: { file: slot + "/video.mkv" },
      audio: { file: slot + "/playback.wav", missingS: 0 }, storyboard: { state: "deferred" },
      asr: { state: "pending" },
    };
  });
  for (const part of nativeParts) {
    await fs.mkdir(path.dirname(path.join(lease, part.audio.file)), { recursive: true });
    await fs.writeFile(path.join(lease, part.audio.file), "RIFF0000WAVE");
    await fs.writeFile(path.join(lease, part.video.file), "mock h264");
  }
  let through = 0;
  const calls: string[] = [];
  const capture = new NativeCompanionCapture({ exited: Promise.resolve(), close: async () => {},
    request: async <T>(op: string, body: object) => {
      const data = body as { through: number; sequence: number; state: string; startS: number; endS: number };
      const cursor = { through, atS: through * 3 };
      if (op === "read") return { cursor, items: nativeParts.slice(through, through + 1),
        acknowledgeThrough: through < nativeParts.length ? through + 1 : undefined, capture: { state: "recording" } } as T;
      if (op === "ack") { through = data.through; calls.push("ack:" + through); return { cursor: { through, atS: through * 3 } } as T; }
      if (op === "review") return { cursor, items: nativeParts.filter(part => part.startS < data.endS && part.endS > data.startS) } as T;
      if (op === "asrState") { calls.push(data.state + ":" + data.sequence); return {} as T; }
      throw new Error("Unexpected operation " + op);
    },
  }, { activityId: "scope", revision: 1, token: "fixture" }, lease, root, start);
  const source = { activityId: "scope", roleId: "fixture", startedAt: start, target: { windowId: "10", pid: 123 } };
  const owner = new AbortController();
  let release!: (text: string) => void;
  let runs = 0;
  const speech = new Promise<string>(resolve => { release = resolve; });
  const publishing = new CompanionRecordingPublisher({ active: () => !owner.signal.aborted, publish: () => {},
    transcribe: async () => { runs++; return speech; },
  });
  const consumer = new CompanionRecordingConsumer({
    read: signal => capture.read(signal),
    acknowledge: (sequence, signal) => capture.acknowledge(sequence, signal),
    expired: async () => { throw new Error("Unexpected expiry"); },
    part: (part, signal) => publishing.consume(source, part, capture, signal),
  });
  await consumer.drain(owner.signal);
  assert.equal(through, 4);
  assert.equal((await capture.media(4, 9, 12, "video", owner.signal))?.toString(), "mock h264");
  assert.deepEqual(calls.filter(call => call.startsWith("deferred:")), ["deferred:2", "deferred:3", "deferred:4"]);
  for (let wait = 0; wait < 20 && !runs; wait++) await turn();
  assert.equal(runs, 1);
  release("done");
  owner.abort();
});
