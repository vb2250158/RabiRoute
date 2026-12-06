import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { XiaomiHomeClipCaptureWorker, parseHlsMediaPlaylist } from "./clipCapture.js";
import type { XiaomiHomeArtifactStore } from "./artifactStore.js";

test("camera capture status reports the probe lifecycle without exposing allowed hosts", async context => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "rabi-camera-probe-"));
  context.after(() => fs.rmdir(root));
  const worker = new XiaomiHomeClipCaptureWorker({
    cameraClipCaptureEnabled: true,
    cameraClipAllowedHosts: ["media.private.local"],
    ffmpegPath: path.join(root, "missing-ffmpeg.exe")
  }, {} as XiaomiHomeArtifactStore);
  assert.deepEqual(worker.status(), {
    enabled: true,
    ready: false,
    ffmpegStatus: "idle",
    allowedHostCount: 1,
    inFlight: 0,
    active: 0,
    queued: 0
  });
  assert.equal(JSON.stringify(worker.status()).includes("media.private.local"), false);
  worker.start();
  assert.equal(worker.status().ready, false);
  assert.equal(worker.status().ffmpegStatus, "checking");
  await worker.close();
  assert.equal(worker.status().ffmpegStatus, "stopped");
});

test("parses an encrypted Xiaomi motion playlist with stable media sequence", () => {
  const playlist = [
    "#EXTM3U",
    "#EXT-X-MEDIA-SEQUENCE:41",
    "#EXT-X-KEY:METHOD=AES-128,URI=\"key.bin\",IV=0x0000000000000000000000000000002a",
    "#EXTINF:5.0,",
    "segment-1.ts",
    "#EXTINF:5.0,",
    "https://cdn.example/segment-2.ts",
    "#EXT-X-ENDLIST"
  ].join("\n");
  const segments = parseHlsMediaPlaylist(playlist, new URL("https://media.example/event/index.m3u8"), ["media.example", "cdn.example"]);
  assert.equal(segments.length, 2);
  assert.equal(segments[0].sequence, 41);
  assert.equal(segments[1].sequence, 42);
  assert.equal(segments[0].key.method, "AES-128");
});

test("rejects media segments outside the explicit host allowlist", () => {
  assert.throws(() => parseHlsMediaPlaylist([
    "#EXTM3U",
    "#EXTINF:5.0,",
    "https://unexpected.example/segment.ts"
  ].join("\n"), new URL("https://media.example/event/index.m3u8"), ["media.example"]), /not allowed/);
});


test("camera clips have no implicit host restriction when the list is empty", () => {
  const worker = new XiaomiHomeClipCaptureWorker({ cameraClipCaptureEnabled: true }, {} as XiaomiHomeArtifactStore);
  assert.equal(worker.isEnabled(), true);
  const playlist = '#EXTM3U\n#EXTINF:5.0,\nhttp://new-cdn.example/segment.ts';
  assert.equal(parseHlsMediaPlaylist(playlist, new URL("https://media.example/index.m3u8"), []).length, 1);
});

test("camera capture bounds active and queued work while preserving same-event deduplication", async () => {
  let release!: () => void; const gate = new Promise<void>(resolve => { release = resolve; });
  let calls = 0;
  const worker = new XiaomiHomeClipCaptureWorker({cameraClipCaptureEnabled:true},
    {getBySourceEventId:()=>undefined} as unknown as XiaomiHomeArtifactStore,
    async () => { calls++; await gate; return new Response("invalid playlist"); }, undefined, undefined,
    {maxConcurrent:1,maxQueued:1});
  const candidate = {sourceEventId:"first",resourceId:"home:ha:camera.example",resourceName:"Fixture",occurredAt:"2026-01-01T00:00:00Z",eventType:"PeopleMotion",playlistUrl:"http://media.example/clip.m3u8"};
  const first = worker.capture(candidate), duplicate = worker.capture(candidate);
  const second = worker.capture({...candidate,sourceEventId:"second"});
  assert.equal(first,duplicate); assert.equal(calls,1);
  await assert.rejects(worker.capture({...candidate,sourceEventId:"third"}), {code:"camera_capture_queue_full"});
  assert.equal(worker.status().inFlight,2); release();
  await Promise.allSettled([first,second]); assert.equal(calls,2);
  await worker.close();
});

test("camera shutdown rejects queued work but joins the active capture", async () => {
  let release!: () => void; const gate = new Promise<void>(resolve => { release = resolve; });
  let calls = 0;
  const worker = new XiaomiHomeClipCaptureWorker({cameraClipCaptureEnabled:true},
    {getBySourceEventId:()=>undefined} as unknown as XiaomiHomeArtifactStore,
    async () => { calls++; await gate; return new Response("invalid playlist"); }, undefined, undefined,
    {maxConcurrent:1,maxQueued:1});
  const candidate = {sourceEventId:"active",resourceId:"home:ha:camera.example",resourceName:"Fixture",occurredAt:"2026-01-01T00:00:00Z",eventType:"PeopleMotion",playlistUrl:"http://media.example/clip.m3u8"};
  const active = worker.capture(candidate), queued = worker.capture({...candidate,sourceEventId:"queued"});
  const queuedFailure = assert.rejects(queued,/stopped before capture/);
  let stopped = false; const stopping = worker.close().then(() => { stopped = true; });
  await queuedFailure; assert.equal(stopped,false); assert.equal(calls,1);
  release(); await Promise.allSettled([active,stopping]); assert.equal(stopped,true); assert.equal(calls,1);
});


test("explicit camera hosts also constrain redirect targets before fetching them", async () => {
  let calls = 0;
  const worker = new XiaomiHomeClipCaptureWorker({ cameraClipCaptureEnabled: true, cameraClipAllowedHosts: ["media.example"] },
    { getBySourceEventId: () => undefined } as unknown as XiaomiHomeArtifactStore,
    async () => { calls++; return new Response(null, { status: 302, headers: { location: "http://other.example/clip.m3u8" } }); });
  await assert.rejects(worker.capture({ sourceEventId: "redirect-policy", resourceId: "home:ha:camera.example", resourceName: "Fixture", occurredAt: "2026-01-01T00:00:00Z", eventType: "PeopleMotion", playlistUrl: "http://media.example/clip.m3u8" }), /cameraClipAllowedHosts/);
  assert.equal(calls, 1);
});

for (const declaredLength of [undefined, "12"]) {
  test(`camera playlist is cancelled when streamed data exceeds its limit (length: ${declaredLength ?? "absent"})`, async () => {
    let cancelled = false;
    let pulls = 0;
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        pulls++;
        controller.enqueue(new Uint8Array(600_000));
      },
      cancel() { cancelled = true; }
    });
    const worker = new XiaomiHomeClipCaptureWorker({ cameraClipCaptureEnabled: true },
      { getBySourceEventId: () => undefined } as unknown as XiaomiHomeArtifactStore,
      async () => new Response(stream, { headers: declaredLength ? { "content-length": declaredLength } : undefined }));
    await assert.rejects(worker.capture({ sourceEventId: `oversize-${declaredLength}`, resourceId: "home:ha:camera.example", resourceName: "Fixture", occurredAt: "2026-01-01T00:00:00Z", eventType: "PeopleMotion", playlistUrl: "http://media.example/clip.m3u8" }), /exceeds the configured size limit/);
    assert.equal(cancelled, true);
    assert.ok(pulls <= 3);
  });
}

test("camera playlist with an oversized declared length is cancelled without reading", async () => {
  let cancelled = false;
  const stream = new ReadableStream<Uint8Array>({ cancel() { cancelled = true; } });
  const worker = new XiaomiHomeClipCaptureWorker({ cameraClipCaptureEnabled: true },
    { getBySourceEventId: () => undefined } as unknown as XiaomiHomeArtifactStore,
    async () => new Response(stream, { headers: { "content-length": "1048577" } }));
  await assert.rejects(worker.capture({ sourceEventId: "oversize-declared", resourceId: "home:ha:camera.example", resourceName: "Fixture", occurredAt: "2026-01-01T00:00:00Z", eventType: "PeopleMotion", playlistUrl: "http://media.example/clip.m3u8" }), /exceeds the configured size limit/);
  assert.equal(cancelled, true);
});
