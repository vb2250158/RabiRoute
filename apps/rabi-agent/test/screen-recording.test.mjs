
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import test from "node:test";
import { promisify } from "node:util";
import { execFile } from "node:child_process";
import { ComputerService } from "../lib/computer-service.mjs";
import { ComputerControlService } from "../lib/computer-control-service.mjs";
import { RecordingStorage } from "../lib/screen-recording-storage.mjs";
import { ScreenRecording } from "../lib/screen-recording.mjs";

const exec = promisify(execFile);

test("uses the current user's WinGet FFmpeg with a stale PATH", { skip: process.platform !== "win32" }, async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "rabi-recording-winget-"));
  const original = { LOCALAPPDATA: process.env.LOCALAPPDATA, RABI_AGENT_FFMPEG: process.env.RABI_AGENT_FFMPEG };
  t.after(async () => {
    for (const [key, value] of Object.entries(original)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    await fs.rm(root, { recursive: true, force: true });
  });
  process.env.LOCALAPPDATA = root;
  delete process.env.RABI_AGENT_FFMPEG;
  assert.equal(new ScreenRecording({}).executable, "ffmpeg.exe");
  const executable = path.join(root, "Microsoft", "WinGet", "Links", "ffmpeg.exe");
  await fs.mkdir(path.dirname(executable), { recursive: true });
  await fs.writeFile(executable, "");
  assert.equal(new ScreenRecording({}).executable, executable);
  process.env.RABI_AGENT_FFMPEG = "override.exe";
  assert.equal(new ScreenRecording({}).executable, "override.exe");
});

test("a saved operation video returns a JPEG preview and reports a removed segment", async t => {
  const executable = process.env.RABI_AGENT_FFMPEG || (process.platform === "win32" ? "ffmpeg.exe" : "ffmpeg");
  try { await exec(executable, ["-version"]); }
  catch (error) { if (error.code === "ENOENT") return t.skip("FFmpeg is unavailable"); throw error; }
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "rabi-recording-preview-"));
  const service = new ScreenRecording({ root, executable });
  t.after(async () => { await service.close(); await fs.rm(root, { recursive: true, force: true }); });
  const recordingId = randomUUID(), startedAt = Date.now();
  const directory = path.join(root, recordingId);
  await fs.mkdir(directory);
  const file = path.join(directory, "segment-1-track-1.mp4");
  await exec(executable, ["-loglevel", "error", "-f", "lavfi", "-i", "color=blue:s=320x180:r=10", "-t", "1", "-pix_fmt", "yuv420p", file]);
  const finishedAt = startedAt + 1000;
  await service.storage.write({ recordingId, state: "completed", finishedAt,
    files: [{ path: file, size: (await fs.stat(file)).size, mimeType: "video/mp4", startedAt, endedAt: finishedAt }] });
  const request = { action: "recording.status", recordingId, previewAt: startedAt + 400 };
  const result = await service.execute(request);
  assert.equal(result.state, "completed");
  assert.equal(result.preview?.mimeType, "image/jpeg");
  assert.deepEqual([...Buffer.from(result.preview.data, "base64").subarray(0, 2)], [255, 216]);
  await fs.unlink(file);
  assert.equal((await service.execute(request)).state, "expired");
});

async function waitFor(read, accept) {
  for (let attempt = 0; attempt < 120; attempt++) {
    const value = await read();
    if (accept(value)) return value;
    await delay(40);
  }
  assert.fail("Recording did not reach the expected state.");
}

test("scheduled recording pauses, resumes, completes, and serves its original result after restart", async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "rabi-recording-test-"));
  const windows = [{ windowId: "a1", pid: 42 }, { windowId: "b2", pid: 43 }];
  let now = Date.now();
  let starts = 0;
  const notices = [];
  const options = { root, now: () => now, listWindows: async () => ({ windows }), authorize: () => {},
    present: async payload => { notices.push(payload); return { visible: payload.state !== "completed" }; },
    openCapture: (_exe, _target, file) => {
      starts++;
      let finish;
      const done = new Promise(resolve => { finish = resolve; });
      return { done, async stop() { await fs.writeFile(file, "fixture"); finish({}); return done; } };
    }
  };
  const service = new ScreenRecording(options);
  t.after(async () => { await service.close(); await fs.rm(root, { recursive: true, force: true }); });
  const recordingId = randomUUID();
  const startAt = now + 300, pauseAt = startAt + 500, resumeAt = pauseAt + 500, endAt = resumeAt + 500;
  const status = () => service.execute({ action: "recording.status", recordingId });
  assert.equal((await service.execute({ action: "recording.start", recordingId, startAt, endAt, windows,
    pauses: [{ startAt: pauseAt, endAt: resumeAt }] }, undefined, "Agent Test")).state, "scheduled");
  assert.equal(starts, 0);
  now = startAt;
  await waitFor(status, result => result.state === "recording");
  now = pauseAt;
  assert.equal((await waitFor(status, result => result.state === "paused")).files.length, 2);
  now = resumeAt;
  await waitFor(status, result => result.state === "recording");
  now = endAt;
  const finished = await waitFor(status, result => result.state === "completed");
  assert.equal(finished.files.length, 4);
  assert.equal(starts, 4);
  assert.ok(notices.some(notice => notice.state === "paused" && notice.sourceLabel === "Agent Test"));
  assert.equal(notices.at(-1).state, "completed");
  const restarted = new ScreenRecording(options);
  assert.deepEqual(await restarted.execute({ action: "recording.status" }), finished);
  assert.deepEqual(await restarted.execute({ action: "recording.status", recordingId }), finished);
  assert.deepEqual(await restarted.execute({ action: "recording.start", recordingId, endAt }), finished);
  assert.equal((await restarted.execute({ action: "recording.save", recordingId })).permanent, true);
  assert.equal((await restarted.execute({ action: "recording.status", recordingId })).permanent, true);
  const storage = await restarted.execute({ action: "recording.cache.status" });
  assert.equal(storage.cacheBytes, 0);
  assert.equal(storage.permanentBytes, 4 * Buffer.byteLength("fixture"));
  await assert.rejects(restarted.execute({ action: "recording.start", recordingId: randomUUID(),
    endAt: now + 61 * 60_000 }), /maximum duration/);
  await restarted.close();
});

test("cache expiry starts at completion and permanently saved or protected clips survive", async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "rabi-recording-expiry-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const finishedAt = Date.now();
  let now = finishedAt + 86_399_999;
  const policy = { cacheMaxGiB: 8, retentionDays: 1, maxDurationMinutes: 60 };
  const storage = new RecordingStorage(root, () => policy, () => now);
  const ids = [randomUUID(), randomUUID(), randomUUID()];
  for (const [index, recordingId] of ids.entries()) {
    const folder = path.join(root, recordingId);
    await fs.mkdir(folder);
    await fs.writeFile(path.join(folder, "segment-1-track-1.mkv"), "test video");
    await fs.writeFile(path.join(folder, "unrelated.txt"), "keep");
    await storage.write({ recordingId, finishedAt, state: "completed", files: [], permanent: index === 1 });
  }
  const beforeDeadline = await storage.inventory([], true, 0, true);
  assert.equal(beforeDeadline.cacheBytes, 20);
  assert.equal(beforeDeadline.nextCleanupAt, finishedAt + 86_400_000);
  now++;
  const result = await storage.inventory([ids[2]], true, 0, true);
  assert.equal(result.cacheBytes, 10);
  assert.equal(result.nextCleanupAt, undefined);
  assert.equal(result.permanentBytes, 10);
  assert.equal((await storage.read(ids[0])).state, "expired");
  assert.equal(await fs.readFile(path.join(root, ids[0], "unrelated.txt"), "utf8"), "keep");
  assert.equal((await storage.read(ids[1])).state, "completed");
  assert.equal((await storage.inventory([], true)).cacheBytes, 0);
  assert.equal((await storage.read(ids[2])).state, "expired");
});

test("quota evicts the oldest cached clips and zero disables quota eviction", async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "rabi-recording-quota-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const policy = { cacheMaxGiB: 0, retentionDays: 0, maxDurationMinutes: 60 };
  const storage = new RecordingStorage(root, () => policy, Date.now);
  const ids = [randomUUID(), randomUUID(), randomUUID()];
  const gib = 1024 ** 3;
  for (const [index, recordingId] of ids.entries()) {
    const folder = path.join(root, recordingId);
    await fs.mkdir(folder);
    await fs.writeFile(path.join(folder, "segment-1-track-1.mp4"), Buffer.alloc(12));
    await storage.write({ recordingId, finishedAt: index + 1, state: "completed", files: [] });
  }
  assert.equal((await storage.inventory([], true, gib)).cacheBytes, 36);
  policy.cacheMaxGiB = 1;
  assert.equal((await storage.inventory([ids[1]], true, gib - 24)).cacheBytes, 24);
  assert.equal((await storage.read(ids[0])).state, "expired");
  assert.equal((await storage.read(ids[1])).state, "completed");
  assert.equal((await storage.read(ids[2])).state, "completed");
});

test("a burst of operations shares a ready MP4 recording and publishes the original replay", async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "rabi-control-replay-"));
  let starts = 0;
  const recorder = new ScreenRecording({ root, authorize() {},
    policy: () => ({ cacheMaxGiB: 10, retentionDays: 0, maxDurationMinutes: 60, fps: 8, maxWidth: 960 }),
    openCapture: (_exe, _window, file, fps, _duration, _capture, _bytes, automatic, maxWidth) => {
      assert.equal(automatic, true);
      assert.equal(fps, 8);
      assert.equal(maxWidth, 960);
      starts++;
      let finish;
      const done = new Promise(resolve => { finish = resolve; });
      return { ready: Promise.resolve(true), done, async stop() {
        await fs.writeFile(file, "mp4 fixture");
        finish({});
        return done;
      } };
    } });
  t.after(async () => { await recorder.close(); await fs.rm(root, { recursive: true, force: true }); });
  const [first, second] = await Promise.all([
    recorder.startForOperation({ action: "input.perform" }, "fixture"),
    recorder.startForOperation({ action: "input.gamepad" }, "fixture")
  ]);
  await waitFor(() => first.evidence, status => status.coverage !== "startup-pending");
  assert.equal(starts, 1);
  assert.equal(first.evidence.coverage, "recording");
  assert.equal(second.evidence.recordingId, first.evidence.recordingId);
  assert.equal(first.current({ action: "input.perform" }), true);
  assert.equal(first.current({ action: "input.background", windowId: "other", pid: 2 }), false);
  first.release();
  second.release();
  const replay = await waitFor(() => recorder.execute({ action: "recording.status", recordingId: first.evidence.recordingId }),
    receipt => receipt.state === "completed");
  assert.equal(replay.files[0].mimeType, "video/mp4");
  assert.equal(replay.fps, 8);
  assert.equal(replay.maxWidth, 960);
});

const liveMove = {
  action: "input.execute", inputMode: "shared", controlSessionId: randomUUID(), webLiveInput: true,
  source: { kind: "desktop" }, actions: [{ type: "move", x: 20, y: 30 }]
};
const liveHold = { ...liveMove, source: undefined, actions: [{ type: "wait", durationMs: 0 }] };

async function delayedRecorder(t, authorize = () => {}) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "rabi-live-recording-"));
  const frame = Promise.withResolvers(), starts = [];
  const recorder = new ScreenRecording({ root, authorize,
    openCapture: (_exe, _window, file) => {
      starts.push(file);
      const done = Promise.withResolvers();
      return { ready: frame.promise, done: done.promise, async stop() {
        await fs.writeFile(file, "fixture");
        done.resolve({});
        return done.promise;
      } };
    } });
  t.after(async () => {
    frame.resolve(false);
    await recorder.close();
    await fs.rm(root, { recursive: true, force: true });
  });
  return { start: input => recorder.startForOperation(input, "fixture"), recorder, frame, starts };
}

test("live moves and hold heartbeats share the original recording without waiting for its first frame", async t => {
  const { start, recorder, frame, starts } = await delayedRecorder(t);
  assert.equal(starts.length, 0);
  const early = await Promise.race([
    Promise.all([start(liveMove), start(liveHold)]),
    new Promise(resolve => setImmediate(resolve, []))
  ]);
  assert.deepEqual(early.map(entry => entry.evidence.coverage), ["startup-pending", "startup-pending"]);
  const { recordingId } = early[0].evidence;
  assert.equal(early[1].evidence.recordingId, recordingId);
  await recorder.operations;
  assert.equal(starts.length, 1);
  for (const entry of early) entry.release();

  const settled = [];
  const other = [
    { webLiveInput: false }, { action: "input.perform" }, { inputMode: "exclusive" }, { captureAfter: true },
    { controlSessionId: undefined }, { recordingGroupId: randomUUID() },
    { actions: [{ ...liveMove.actions[0], durationMs: 10 }] },
    { actions: [{ type: "wait", durationMs: 1 }] }, { actions: [{ type: "keyDown", keys: ["Shift"] }] },
    { actions: [{ type: "press", x: 1, y: 2 }] }, { actions: [{ type: "release" }] },
    { actions: [{ type: "click", x: 1, y: 2 }] }, { actions: [...liveMove.actions, { type: "release" }] }
  ].map(async override => {
    const capture = await start({ ...liveMove, ...override });
    settled.push(capture);
  });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(settled.length, 0);
  frame.resolve(true);
  await Promise.all(other);
  settled.push(await start(liveMove));
  for (const entry of settled) {
    assert.deepEqual(entry.evidence, { recordingId, coverage: "recording" });
    entry.release();
  }
  const saved = await waitFor(() => recorder.execute({ action: "recording.status", recordingId }),
    status => status.state === "completed");
  assert.equal(saved.files.length, 1);
  assert.equal(starts.length, 1);
});

test("a denied live recording stays unavailable and never opens a capture", async t => {
  const { start, starts } = await delayedRecorder(t, () => { throw new Error("disabled"); });
  const first = await start(liveHold);
  const click = await start({ ...liveMove, actions: [{ type: "click", x: 1, y: 2 }] });
  const move = await start(liveMove);
  assert.equal(click.evidence.coverage, "unavailable");
  assert.deepEqual(move.evidence, click.evidence);
  assert.equal(starts.length, 0);
  for (const entry of [first, click, move]) entry.release();
});

test("live recording still requires the original control owner and preserves the move receipt", async t => {
  const { start, frame, starts } = await delayedRecorder(t);
  const actions = [];
  const native = {
    async request(action, body) {
      if (action === "control.begin") return { state: "active", webLiveInput: true };
      if (action === "input.execute") {
        actions.push(body.actions[0].type);
        return { state: "injected", completedActions: 1 };
      }
      return { state: "ended" };
    },
    async close() {}
  };
  const control = new ComputerControlService({ native, startRecording: start });
  t.after(() => control.stop());
  const owner = { sourceId: "webgui:fixture" };
  const { controlSessionId } = await control.execute({ action: "control.begin", requestId: randomUUID() }, owner);
  const input = { ...liveMove, controlSessionId, requestId: randomUUID() };
  await assert.rejects(control.execute({ ...input, requestId: randomUUID() }, { sourceId: "webgui:other" }),
    { code: "COMPUTER_CONTROL_BUSY" });
  assert.equal(starts.length, 0);
  const moved = await control.execute(input, owner);
  assert.equal(moved.recording.coverage, "startup-pending");
  const press = control.execute({ ...input, requestId: randomUUID(), actions: [{ type: "press", x: 20, y: 30 }] }, owner);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(actions, ["move"]);
  frame.resolve(true);
  const pressed = await press;
  assert.equal(pressed.recording.coverage, "recording");
  assert.equal(pressed.recording.recordingId, moved.recording.recordingId);
  assert.deepEqual(await control.execute(input, owner), moved);
  assert.deepEqual(actions, ["move", "press"]);
  assert.equal(starts.length, 1);
});

test("recording failure preserves the input result and operation data across restart", async t => {
  const receiptRoot = await fs.mkdtemp(path.join(os.tmpdir(), "rabi-control-receipt-"));
  t.after(() => fs.rm(receiptRoot, { recursive: true, force: true }));
  let executions = 0;
  const native = { async request(action) {
    assert.equal(action, "input.background");
    executions++;
    return { state: "posted", completedActions: 1 };
  } };
  const control = new ComputerControlService({ native, receiptRoot, startRecording: async () => { throw new Error("no recorder"); } });
  const input = { action: "input.background", requestId: randomUUID(), windowId: "a1", pid: 42, actions: [{ type: "text", text: "fixture" }] };
  const result = await control.execute(input);
  assert.equal(result.state, "posted");
  assert.equal(result.recording.coverage, "unavailable");
  assert.deepEqual(await control.execute(input), result);
  assert.equal(executions, 1);
  const restarted = new ComputerControlService({ native, receiptRoot });
  const receipt = await restarted.execute({ action: "input.status", requestId: input.requestId });
  assert.deepEqual(receipt.operationData, input);
  assert.deepEqual(receipt.recording, result.recording);
});

async function recordingWindow(t, animation = []) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "rabi-window-video-test-"));
  const ps = [
    "Add-Type -AssemblyName System.Windows.Forms,System.Drawing",
    "$form = New-Object System.Windows.Forms.Form",
    "$form.Text = 'Rabi Recording Test Fixture'",
    "$form.ShowInTaskbar = $false",
    "$form.StartPosition = 'Manual'",
    "$form.Location = New-Object System.Drawing.Point(30000,30000)",
    "$form.ClientSize = New-Object System.Drawing.Size(320,200)",
    "$form.BackColor = [System.Drawing.Color]::CornflowerBlue",
    ...animation,
    "$form.Add_Shown({ [Console]::WriteLine(('READY:{0:x}' -f $form.Handle.ToInt64())); [Console]::Out.Flush() })",
    "[System.Windows.Forms.Application]::Run($form)"
  ].join("\n");
  const helper = spawn(path.join(process.env.SystemRoot, "System32/WindowsPowerShell/v1.0/powershell.exe"),
    ["-NoProfile", "-EncodedCommand", Buffer.from(ps, "utf16le").toString("base64")], { windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
  let output = "";
  helper.stdout.setEncoding("utf8").on("data", text => { output += text; });
  const helperDone = new Promise(resolve => helper.once("close", resolve));
  let service;
  t.after(async () => { await service?.stop(); helper.kill(); await helperDone; await fs.rm(root, { recursive: true, force: true }); });
  const match = await waitFor(() => output.match(/READY:([0-9a-f]+)/), Boolean);
  const window = { windowId: match[1], pid: helper.pid };
  service = new ComputerService({ uploadHistoryRoot: path.join(root, "uploads") });
  return { service, window };
}

test("Windows feedback keeps animated samples below the current clickable frame", {
  skip: process.platform !== "win32" || !process.env.RABI_TEST_SCREEN_RECORDING, timeout: 60000
}, async t => {
  const { service, window } = await recordingWindow(t, [
    "$script:animate = $false; $script:index = 0",
    "$form.Add_MouseDown({ $script:animate = $true })",
    "$form.Add_Paint({ param($sender, $eventArgs) if($script:animate) { $script:index++; $eventArgs.Graphics.Clear(@([System.Drawing.Color]::SeaGreen,[System.Drawing.Color]::OrangeRed,[System.Drawing.Color]::CornflowerBlue)[$script:index % 3]) } })"
  ]);
  const context = { taskId: "fixture", sourceId: "test", agentType: "codex", sourceLabel: "Feedback test" };
  const perform = action => service.execute({ ...window, action: "input.background", requestId: randomUUID(), actions: [action] }, context);
  const stable = await perform({ type: "move", x: 20, y: 20 });
  assert.equal(stable.capture.mimeType, "image/jpeg", stable.capture.reason);
  assert.equal(stable.capture.samples.atMs.length, 2);
  assert.deepEqual(stable.capture.samples.earlier, []);
  assert.equal(stable.capture.height, stable.capture.source.height);
  const { capture, controlSessionId } = await perform({ type: "click", x: 20, y: 20 });
  assert.ok([2, 3].includes(capture.samples.atMs.length));
  assert.equal(capture.samples.earlier.length, capture.samples.atMs.length - 1);
  assert.equal(capture.samples.latest.width, capture.source.width);
  assert.equal(capture.samples.latest.height, capture.source.height);
  assert.ok(capture.height > capture.source.height);
  assert.ok(capture.samples.earlier[0].rect.y >= capture.source.height);
  await service.execute({ action: "control.end", controlSessionId }, context);
});

test("two Agents share a Windows recording with independent controls and post-action frames", {
  skip: process.platform !== "win32" || !process.env.RABI_TEST_SCREEN_RECORDING, timeout: 60000
}, async t => {
  const { service, window } = await recordingWindow(t);
  const owner = id => ({ taskId: id, sourceId: "fixture-" + id, sourceLabel: "Test Agent " + id, agentType: "codex" });
  const a = owner("A"), b = owner("B");
  const perform = who => service.execute({ ...window, action: "input.background", requestId: randomUUID(),
    actions: [{ type: "text", text: "fixture " + who.taskId }] }, who);
  const first = await perform(a);
  const second = await perform(b);
  const third = await perform(a);
  assert.ok(first.controlSessionId);
  assert.notEqual(first.controlSessionId, second.controlSessionId);
  assert.equal(third.controlSessionId, first.controlSessionId);
  await service.execute({ action: "control.end", controlSessionId: first.controlSessionId });
  await assert.rejects(perform(a), { code: "COMPUTER_USER_EXITED" });
  const fourth = await perform(b);
  assert.equal(fourth.controlSessionId, second.controlSessionId);
  const { recordingId } = first.recording;
  assert.ok(recordingId);
  for (const result of [first, second, third, fourth]) {
    assert.equal(result.state, "posted", result.reason);
    assert.ok(result.capture?.data, result.capture?.reason);
    assert.equal(result.recording.recordingId, recordingId);
  }
  await service.execute({ action: "control.end", controlSessionId: second.controlSessionId }, b);
  const replay = await waitFor(() => service.execute({ action: "recording.status", recordingId }),
    result => ["completed", "failed"].includes(result.state));
  assert.equal(replay.state, "completed", replay.error);
  assert.ok((await fs.stat(replay.files[0].path)).size > 0);
});

test("records and replays input on an owned Windows test window", {
  skip: process.platform !== "win32" || !process.env.RABI_TEST_SCREEN_RECORDING, timeout: 90000
}, async t => {
  const { service, window } = await recordingWindow(t);
  const frame = await service.execute({ ...window, action: "screen.capture.background" });
  const recordingId = randomUUID();
  await service.execute({ action: "recording.start", recordingId, endAt: Date.now() + 4000, windows: [window] });
  const receipt = await waitFor(() => service.execute({ action: "recording.status", recordingId }), result => ["completed", "failed"].includes(result.state));
  assert.equal(receipt.state, "completed", receipt.error);
  assert.equal(receipt.files.length, 1);
  const { stdout } = await exec("ffprobe.exe", ["-v", "error", "-show_streams", "-of", "json", receipt.files[0].path], { windowsHide: true });
  const stream = JSON.parse(stdout).streams[0];
  assert.equal(stream.codec_name, "ffv1");
  assert.equal(stream.pix_fmt, "bgr0");
  assert.equal(stream.width, frame.width);
  assert.equal(stream.height, frame.height);
  const clipId = randomUUID();
  const startAt = receipt.files[0].startedAt + 700;
  const endAt = startAt + 1000;
  const requested = await service.execute({ action: "recording.clip", recordingId: clipId, sourceRecordingId: recordingId, startAt, endAt, permanent: true });
  assert.equal(requested.state, "clipping");
  const clip = await waitFor(() => service.execute({ action: "recording.status", recordingId: clipId }), result => ["completed", "failed"].includes(result.state));
  assert.equal(clip.state, "completed", clip.error);
  assert.equal(clip.permanent, true);
  assert.deepEqual([clip.files[0].startedAt, clip.files[0].endedAt], [startAt, endAt]);
  const clipProbe = await exec("ffprobe.exe", ["-v", "error", "-show_entries", "format=duration", "-of", "json", clip.files[0].path], { windowsHide: true });
  const seconds = Number(JSON.parse(clipProbe.stdout).format.duration);
  assert.ok(seconds > 0.7 && seconds < 1.2, seconds);
  const input = { ...window, action: "input.background", requestId: randomUUID(), actions: [{ type: "text", text: "recording fixture" }] };
  const operated = await service.execute(input);
  assert.ok(operated.recording.recordingId);
  const automatic = await waitFor(() => service.execute({ action: "recording.status", recordingId: operated.recording.recordingId }),
    result => ["completed", "failed", "cancelled"].includes(result.state));
  assert.equal(automatic.state, "completed", automatic.error);
  assert.equal(automatic.files[0].mimeType, "video/mp4");
  const rendered = await exec("ffprobe.exe", ["-v", "error", "-show_streams", "-of", "json", automatic.files[0].path], { windowsHide: true });
  assert.equal(JSON.parse(rendered.stdout).streams[0].codec_name, "h264");

  const groupId = randomUUID();
  const group = await service.execute({ action: "recording.start", purpose: "operation-group", recordingId: groupId,
    endAt: Date.now() + 8000, windows: [window] });
  assert.equal(group.groupReplay, true);
  const actions = [{ type: "text", text: "group fixture" }, { type: "move", x: 10, y: 10 }];
  const performed = [];
  for (let index = 0; index < 2; index++) {
    const result = await service.execute({ ...input, requestId: randomUUID(), recordingGroupId: groupId, actions });
    assert.equal(result.state, "posted", result.reason);
    assert.equal(result.recording.recordingId, groupId);
    assert.deepEqual(result.results.map(step => step.index), [0, 1]);
    assert.ok(result.results[0].startedAt <= result.results[0].endedAt);
    assert.ok(result.results[0].endedAt <= result.results[1].startedAt);
    performed.push(result);
    await new Promise(resolve => setTimeout(resolve, 220));
  }
  const grouped = await service.execute({ action: "recording.stop", recordingId: groupId });
  assert.equal(grouped.state, "completed", grouped.error);
  assert.equal(grouped.files.length, 1);
  assert.equal(grouped.files[0].mimeType, "video/mp4");
  const exportId = randomUUID();
  const exported = await service.execute({
    action: "recording.export", sourceRecordingId: groupId, recordingId: exportId, format: "webp",
    timeline: [{ type: "caption", atMs: 0, durationMs: 250, text: "Window replay" }]
  });
  assert.equal(exported.state, "clipping");
  const replay = await waitFor(() => service.execute({ action: "recording.status", recordingId: exportId }), result => result.state !== "clipping");
  assert.equal(replay.state, "completed", replay.error);
  assert.equal(replay.files[0].mimeType, "image/webp");
  assert.ok((await service.execute({ action: "file.stat", path: replay.files[0].path })).size > 0);
  for (const result of performed) {
    assert.ok(grouped.files[0].startedAt <= result.results[0].startedAt);
    assert.ok(grouped.files[0].endedAt >= result.results[1].endedAt);
  }
});
