import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { setTimeout as delay } from "node:timers/promises";
import { planDemo } from "../lib/recording-demo.mjs";
import { ScreenRecording } from "../lib/screen-recording.mjs";
import { computerRequestSchema } from "../lib/interactive-protocol.mjs";

const exec = promisify(execFile);
const request = { action: "recording.export", recordingId: randomUUID(), sourceRecordingId: randomUUID(), format: "mp4", fps: 12 };
const source = { recordingId: request.sourceRecordingId, state: "completed", fps: 24, finishedAt: Date.now(),
  files: [{ startedAt: 1000, endedAt: 3000, mimeType: "video/mp4" }] };
const timeline = [
  { type: "caption", atMs: 0, durationMs: 1000, text: "显示 {\\p1} 中文" },
  { type: "focus", atMs: 0, durationMs: 1000, x: 0.6, y: 0.3, zoom: 1.5 },
  { type: "highlight", atMs: 0, durationMs: 1000, x: 0.5, y: 0.2, width: 0.25, height: 0.2 },
  { type: "cursor", atMs: 0, durationMs: 900, fromX: 0.2, fromY: 0.7, x: 0.6, y: 0.35, click: true }
];

test("export uses the interactive contract and rejects invalid ranges and effect programs", () => {
  assert.ok(computerRequestSchema.anyOf.some(s => s.properties.action.const === request.action));
  const plan = args => planDemo({ ...request, ...args }, source, { maxDurationMinutes: 30 });
  assert.equal(plan({ speed: 2, timeline }).outputMs, 1000);
  for (const args of [{ format: "../webp" }, { speed: 0 }, { fileIndex: 1 }, { fromMs: 2500 },
    { timeline: [timeline[1],timeline[1]] }, { timeline: [{ ...timeline[1], zoom: "1,split" }] },
    { timeline: [{ ...timeline[2], x: 0.99 }] }, { timeline: [{ ...timeline[0], atMs: 1500 }] }]) {
    assert.throws(() => plan(args));
  }
});

test("MP4, GIF and WebP exports complete through the recording owner with persistent receipts", { timeout: 90000 }, async t => {
  const executable = process.env.RABI_AGENT_FFMPEG || "ffmpeg";
  try { await exec(executable, ["-version"]); }
  catch (error) { if (error.code === "ENOENT") return t.skip("FFmpeg unavailable"); throw error; }
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "rabi-demo-"));
  const service = new ScreenRecording({ root, executable });
  t.after(async () => { await service.close(); await fs.rm(root, { recursive: true, force: true }); });
  const directory = path.join(root, source.recordingId);
  await fs.mkdir(directory);
  const file = path.join(directory, "segment-1-track-1.mp4");
  await exec(executable, ["-loglevel", "error", "-f", "lavfi", "-i", "testsrc2=size=320x180:rate=24", "-t", "2", file]);
  source.files[0].path = file;
  await service.storage.write(source);
  await assert.rejects(service.execute({ ...request, recordingId: source.recordingId }), /fresh/);
  for (const format of ["mp4","gif","webp"]) {
    const recordingId = randomUUID();
    const input = { ...request, recordingId, format, timeline, speed: 1.5, fromMs: 250, durationMs: 1500 };
    let result = await service.execute(input);
    assert.equal(result.state, "clipping");
    while (result.state === "clipping") {
      await delay(50);
      result = await service.execute({ action: "recording.status", recordingId });
    }
    assert.equal(result.state, "completed", result.error);
    assert.equal(result.endAt - result.startAt, 1000);
    const [output] = result.files;
    assert.ok(output.size > 300);
    assert.equal(output.mimeType, format === "mp4" ? "video/mp4" : "image/" + format);
    const bytes = await fs.readFile(output.path);
    assert.ok(bytes.subarray(0,16).includes({ gif: "GIF89", webp: "WEBP", mp4: "ftyp" }[format]));
    assert.deepEqual(await service.execute(input),result);
    assert.equal((await fs.readdir(path.dirname(output.path))).some(name => name.endsWith(".ass")),false);
  }
  assert.ok((await fs.stat(file)).size);
});
