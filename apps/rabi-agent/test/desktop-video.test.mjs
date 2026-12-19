import assert from "node:assert/strict";
import processTools from "node:child_process";
import { EventEmitter } from "node:events";
import { syncBuiltinESMExports } from "node:module";
import { Readable } from "node:stream";
import { mock, test } from "node:test";
import { desktopOfferFps, desktopVideoOptions, desktopEncoderCommands, desktopRtpPacer, observeDesktopReceiver, startDesktopMp4, stopDesktopEncoder, validDesktopOffer } from "../lib/desktop-video.mjs";
import { ComputerControlService } from "../lib/computer-control-service.mjs";

const bounds = { x: 0, y: 0, width: 1920, height: 1080 };
const offer = { sdp: "v=0\r\nm=video 9 UDP/TLS/RTP/SAVPF 96\r\na=recvonly\r\na=rtpmap:96 H264/90000\r\n", fps: 60 };
test("native frame rates require an explicit, unambiguous video offer and stay out of MP4", () => {
  const request = fps => ({ ...offer, sdp: offer.sdp + "a=x-rabi-desktop-fps:" + fps + "\r\n" });
  assert.equal(desktopOfferFps(offer), 60);
  assert.equal(desktopOfferFps(request(999)), 60);
  assert.equal(desktopOfferFps({ ...request(240), fps: 30 }), 30);
  assert.equal(desktopOfferFps(request("90\r\na=x-rabi-desktop-fps:120")), 60);
  for (const fps of [90, 120, 144, 165, 240]) {
    assert.equal(desktopOfferFps(request(fps)), fps);
    const geometry = { bounds, width: 1920, height: 1080, singleDisplay: true, fps, port: 5000 };
    assert.ok(desktopEncoderCommands(geometry)[0].some(arg => arg.includes("framerate=" + fps + ":")));
    assert.throws(() => desktopEncoderCommands({ ...geometry, format: "mp4" }));
  }
});

test("native encoder shutdown drains stdout and has a bounded kill fallback", () => {
  const proc = new EventEmitter();
  proc.exitCode = null;
  proc.signalCode = null;
  proc.killed = false;
  let ended = 0, resumed = 0, killed = 0, cancelled = 0, scheduled;
  proc.stdin = { end() { ended++; } };
  proc.stdout = { resume() { resumed++; } };
  proc.kill = () => { killed++; proc.killed = true; };
  const cancel = timer => { assert.equal(timer, scheduled); cancelled++; };
  const clear = stopDesktopEncoder(proc, {
    graceful: true,
    timeout: 3500,
    schedule(fn, delay) { scheduled = { fn, delay, unref() {} }; return scheduled; },
    cancel,
  });
  assert.equal(ended, 1);
  assert.equal(resumed, 1);
  assert.equal(scheduled.delay, 3500);
  assert.equal(killed, 0);
  proc.emit("close");
  assert.equal(cancelled, 1);
  clear();
  assert.equal(cancelled, 1);

  const fallback = new EventEmitter();
  fallback.exitCode = null;
  fallback.signalCode = null;
  fallback.killed = false;
  fallback.kill = () => { killed++; fallback.killed = true; };
  stopDesktopEncoder(fallback);
  assert.equal(killed, 1);
});

test("native encoder shutdown kills a stuck child after the grace period", () => {
  const proc = new EventEmitter();
  proc.exitCode = null;
  proc.signalCode = null;
  proc.killed = false;
  let kill = 0, scheduled;
  proc.stdin = { end() {} };
  proc.stdout = { resume() {} };
  proc.kill = () => { kill++; proc.killed = true; };
  stopDesktopEncoder(proc, {
    graceful: true,
    schedule(fn) { scheduled = { fn, unref() {} }; return scheduled; },
    cancel() { assert.fail("timer should remain armed"); },
  });
  scheduled.fn();
  assert.equal(kill, 1);
});

test("only a single explicit local cursor offer is acknowledged, independently of FPS and input channels", () => {
  const cursor = "a=x-rabi-local-cursor:1";
  const options = extra => desktopVideoOptions({ ...offer, sdp: offer.sdp + extra });
  for (const value of ["", "0", "01", "1 ", "true", "1\r\na=x-rabi-local-cursor:0", "1\na=x-rabi-local-cursor:1"]) {
    assert.deepEqual(options("a=x-rabi-local-cursor:" + value + "\r\n"), { fps: 60, localCursor: false, answerAttributes: "" });
  }
  assert.deepEqual(options(""), { fps: 60, localCursor: false, answerAttributes: "" });
  assert.deepEqual(options(cursor + "\n"), { fps: 60, localCursor: true, answerAttributes: cursor + "\r\n" });
  const input = "m=application 9 UDP/DTLS/SCTP webrtc-datachannel\r\na=sctp-port:5000\r\n";
  const highRate = "a=x-rabi-desktop-fps:144\r\n";
  assert.deepEqual(options(input + highRate + cursor + "\r\na=x-rabi-lan:1\r\n"),
    { fps: 144, localCursor: true, answerAttributes: highRate + cursor + "\r\n" });
  assert.deepEqual(options(highRate), { fps: 144, localCursor: false, answerAttributes: highRate });
});

test("all FFmpeg RTP fallbacks honor a local cursor, leaving legacy streams and MP4 unchanged", () => {
  for (const singleDisplay of [true, false]) {
    const args = { bounds, width: 1280, height: 720, singleDisplay, port: 5000, fps: 60 };
    const legacy = desktopEncoderCommands(args);
    const local = desktopEncoderCommands({ ...args, localCursor: true });
    assert.equal(local.length, legacy.length);
    assert.ok(local.some(command => command.includes("gdigrab")));
    assert.equal(local.some(command => command.some(arg => arg.startsWith("ddagrab="))), singleDisplay);
    for (const [index, command] of local.entries()) {
      const original = legacy[index];
      const capture = command.indexOf("-i") + 1;
      if (command.includes("gdigrab")) {
        const draw = command.indexOf("-draw_mouse") + 1;
        assert.equal(original[draw], "1");
        assert.equal(command[draw], "0");
      } else {
        assert.equal(command[capture], original[capture] + ":draw_mouse=0");
      }
    }
    const mp4 = { ...args, format: "mp4" };
    assert.deepEqual(desktopEncoderCommands({ ...mp4, localCursor: true }), desktopEncoderCommands(mp4));
  }
});

test("fragmented MP4 tries another encoder when the first exits after its init segment", async () => {
  const box = (kind, payload = Buffer.alloc(0)) => {
    const header = Buffer.alloc(8);
    header.writeUInt32BE(header.length + payload.length);
    header.write(kind, 4, "ascii");
    return Buffer.concat([header, payload]);
  };
  const init = Buffer.concat([box("ftyp"), box("moov")]);
  const fragment = Buffer.concat([box("moof"), box("mdat", Buffer.from("sample"))]);
  const streams = [
    [init],
    [init, fragment.subarray(0, 5), fragment.subarray(5, 18), fragment.subarray(18)],
  ];
  const spawn = mock.method(processTools, "spawn", () => {
    const producer = new EventEmitter();
    const chunks = streams.shift();
    assert.ok(chunks);
    producer.stdout = Readable.from(chunks);
    producer.stdout.once("close", () => producer.emit("close"));
    producer.kill = () => producer.stdout.destroy();
    return producer;
  });
  syncBuiltinESMExports();
  const controller = new AbortController();
  try {
    const reader = await startDesktopMp4({bounds, width: 1920, height: 1080}, 60, controller.signal);
    assert.equal(spawn.mock.callCount(), 2);
    assert.deepEqual(await reader.read(), Buffer.concat([init, fragment]));
    assert.equal(await reader.read(), null);
  } finally {
    controller.abort();
    spawn.mock.restore();
    syncBuiltinESMExports();
  }
});

test("desktop offers accept receive-only H.264 and at most one ordered SCTP media section", () => {
  assert.ok(validDesktopOffer(offer));
  const input = "m=application 9 UDP/DTLS/SCTP webrtc-datachannel\r\na=sctp-port:5000\r\n";
  assert.ok(validDesktopOffer({ ...offer, sdp: offer.sdp + input }));
  for (const invalid of [{ ...offer, fps: 100 }, { ...offer, sdp: offer.sdp + "m=audio 9 RTP/AVP 96\r\n" },
    { ...offer, sdp: offer.sdp.replace("recvonly", "sendrecv") + input + "a=recvonly\r\n" },
    { ...offer, sdp: offer.sdp + input + input }]) assert.ok(!validDesktopOffer(invalid));
});
test("multi-display capture encodes exactly the selected source rectangle", () => {
  const commands = desktopEncoderCommands({ bounds: { ...bounds, x: -1920 }, width: 1024, height: 576, fps: 60, singleDisplay: false, port: 30000 });
  for (const args of commands) {
    assert.equal(args[args.indexOf("-offset_x") + 1], "-1920");
    assert.equal(args[args.indexOf("-video_size") + 1], "1920x1080");
    assert.ok(args.includes("gdigrab"));
  }
  assert.ok(commands.at(-1).includes("libx264"));
  const nvenc = commands.find(args => args.includes("h264_nvenc") && args.includes("-fps_mode"));
  assert.equal(nvenc[nvenc.indexOf("-forced-idr") + 1], "1");
  const mf = commands.find(args => args.includes("h264_mf"));
  assert.ok(mf, "Windows system encoder is tried before software encoding");
  assert.equal(mf[mf.indexOf("-hw_encoding") + 1], "1");
  assert.equal(mf[mf.indexOf("-profile:v") + 1], "66");
  assert.equal(mf[mf.indexOf("-bf") + 1], "0");
  const single = desktopEncoderCommands({bounds, width:1920,height:1080,fps:60,singleDisplay:true,port:30000});
  assert.ok(single[0].includes("h264_nvenc"));
  assert.ok(!single[0].includes("-vf"), "native GPU surfaces never cross into the duplicate-frame filter");
  assert.ok(single[1].includes("h264_mf") && single[1].some(arg=>arg.startsWith("hwdownload,format=bgra,")));
  assert.ok(single[1].some(arg=>arg.startsWith("ddagrab=")));
  assert.ok(single[1].some(arg=>arg.includes("mpdecimate=hi=0:lo=0:frac=0:max=29")));
  assert.equal(single[1][single[1].indexOf("-fps_mode") + 1], "passthrough");
  assert.ok(!single[2].includes("-fps_mode"), "fall back to the original encoder on unsupported FFmpeg builds");
});

test("single-display resizing stays on D3D11 first with the CPU fallback preserved", () => {
  const resized = desktopEncoderCommands({ bounds, width: 1280, height: 720, fps: 60, singleDisplay: true, port: 30000 });
  assert.ok(resized[0].includes("h264_nvenc"));
  assert.ok(resized[0].includes("scale_d3d11=width=1280:height=720:format=nv12"));
  assert.ok(!resized[0].some(arg => arg.includes("hwdownload")));
  assert.equal(resized[0][resized[0].indexOf("-delay") + 1], "0");
  assert.ok(resized[1].some(arg => arg.startsWith("hwdownload,format=bgra,")));
});
function pacerFixture(onBacklog, hold, onFrameSent) {
  let tick = 0, timer;
  const sent = [], sentFrames = [];
  const pacer = desktopRtpPacer({kbps:500, onBacklog, onFrameSent, now:() => tick, send:async packet => {
    if (hold) await hold;
    sent.push({seq:packet.readUInt16BE(2), ts:packet.readUInt32BE(4), at:tick});
    if (packet[1] & 0x80) sentFrames.push(sent.at(-1).ts);
  },
  fail:assert.fail, schedule(fn, wait) { timer = {fn, due: tick + wait}; return timer; }, cancel() { timer = undefined; }});
  const packet = (seq, ts, marker, payload) => {
    const bytes = Buffer.alloc(1000);
    bytes[0] = 0x80; bytes[1] = marker ? 0xe0 : 0x60;
    bytes.writeUInt16BE(seq,2); bytes.writeUInt32BE(ts,4);
    Buffer.from(payload).copy(bytes,12);
    return pacer.push(bytes);
  };
  function picture(seq, ts, count, type = 5) {
    for (let i = 0; i < count; i++) {
      const last = i === count - 1;
      const accepted = packet(seq + i, ts, last, [28, type | (i ? 0 : 128) | (last ? 64 : 0)]);
      if (last) return accepted;
    }
  }
  async function flush(until = Infinity) {
    await new Promise(resolve => setImmediate(resolve));
    for (let count = 0; timer && timer.due <= until; count++) {
      assert.ok(count < 500);
      const {fn, due} = timer; timer = undefined; tick = due; fn();
      await new Promise(resolve => setImmediate(resolve));
    }
    if (Number.isFinite(until)) tick = until;
  }
  return {pacer, packet, picture, sent, sentFrames, flush};
}
test("complete H.264 frames are paced, damaged access units and their dependents stay off the wire", async () => {
  const {pacer,packet,sent,sentFrames,flush} = pacerFixture();
  assert.equal(packet(65530,0,false,[0x67]), undefined); // SPS alone isn't a ready picture.
  assert.equal(packet(65531,0,true,[0x61]), undefined);
  assert.equal(packet(65532,1,false,[28,0x85]), undefined); // First IDR fragment.
  packet(65533,1,false,[28,5]);
  assert.equal(packet(65534,1,true,[28,0x45]), true);
  packet(65535,2,false,[28,0x81]); packet(1,2,true,[28,0x41]); // Lost FU-A in the middle of a P frame.
  packet(2,3,true,[0x61]);
  packet(3,4,true,[24,0,1,0x65]); // STAP-A containing an IDR
  await flush();
  assert.deepEqual(sent.map(p=>p.ts),[1,1,1,4]);
  assert.deepEqual(sent.map(p=>p.seq),[65532,65533,65534,65535]);
  assert.ok(sent[2].at > sent[0].at);
  assert.equal(pacer.stats.inputGaps,1);
  assert.deepEqual(sentFrames,[1,4]);
  pacer.requestKeyframe(); packet(4,5,true,[0x61]); packet(5,6,true,[0x65]); await flush();
  assert.deepEqual(sent.at(-1),{seq:0,ts:6,at:sent.at(-1).at});
  assert.equal(pacer.stats.sentFrames,3); assert.equal(pacer.stats.pli,1);
  pacer.close(); packet(6,7,true,[0x65]); await flush(); assert.equal(sent.length,5);
  assert.deepEqual(sentFrames,[1,4,6]);
});
test("a blocked encoder burst cannot accumulate stale delta pictures ahead of a new keyframe", async () => {
  const {pacer,packet,sent,flush} = pacerFixture();
  packet(0,0,true,[0x65]);
  for (let i=1;i<=200;i++) packet(i,i,true,[0x61]);
  packet(201,201,true,[0x65]); await flush();
  assert.deepEqual(sent.map(p=>p.ts),[0,201]);
  assert.equal(pacer.stats.discardedFrames,200);
  pacer.close();
});
test("a bitrate drop still admits a complete recovery frame and paces every fragment", async () => {
  const {pacer, packet, picture, sent, sentFrames, flush} = pacerFixture();
  pacer.setRate(4000);
  packet(0, 0, true, [0x65]);
  await flush();
  pacer.setRate(500);
  assert.equal(picture(1, 1, 72), true);
  await flush();
  packet(73, 2, true, [0x61]);
  await flush();
  assert.deepEqual(sentFrames, [0, 1, 2]);
  assert.equal(sent.length, 74);
  assert.ok(sent.at(-1).at > 800);
  assert.equal(pacer.stats.discardedFrames, 0);
  pacer.close();
});
test("the expected transmission time of an IDR does not trigger another IDR request", async () => {
  let backlog = 0;
  const {pacer, packet, picture, sentFrames, flush} = pacerFixture(() => backlog++);
  pacer.setRate(1991);
  assert.equal(picture(0, 1, 72), true);
  for (let i = 1; i <= 6; i++) {
    await flush(i * 40);
    packet(71 + i, i + 1, true, [0x61]);
  }
  await flush();
  assert.equal(backlog, 0);
  assert.deepEqual(sentFrames, [1, 2, 3, 4, 5, 6, 7]);
  pacer.close();
});
test("a recovery frame queued behind an active send keeps room for bounded dependent frames", async () => {
  const {pacer, packet, picture, sentFrames, flush} = pacerFixture();
  packet(0, 0, true, [0x65]);
  assert.equal(picture(1, 1, 72), true);
  assert.equal(packet(73, 2, true, [0x61]), true);
  await flush();
  assert.deepEqual(sentFrames, [0, 1, 2]);
  assert.equal(pacer.stats.discardedFrames, 0);
  pacer.close();
});
test("a bitrate cut mid-IDR only reschedules the remaining transmission time", async () => {
  let backlog = 0;
  const {pacer, packet, picture, sentFrames, flush} = pacerFixture(() => backlog++);
  pacer.setRate(4000);
  picture(0, 1, 72);
  await flush(20);
  pacer.setRate(500);
  packet(72, 2, true, [0x61]);
  await flush(200);
  assert.equal(packet(73, 3, true, [0x61]), true);
  await flush();
  assert.deepEqual(sentFrames, [1, 2, 3]);
  assert.equal(backlog, 0);
  pacer.close();
});
test("a stalled IDR send expires its dependents after the pacing allowance", async () => {
  let backlog = 0, resume;
  const hold = new Promise(resolve => { resume = resolve; });
  const {pacer, packet, picture, sentFrames, flush} = pacerFixture(() => backlog++, hold);
  pacer.setRate(1991); // The IDR takes about 214 ms at the paced rate.
  assert.equal(picture(0, 1, 72), true);
  packet(72, 2, true, [0x61]);
  await flush(125);
  assert.equal(packet(73, 3, true, [0x61]), true);
  await flush(225);
  pacer.setRate(1991); // An unchanged or late rate must not renew the allowance.
  await flush(300);
  assert.equal(packet(74, 4, true, [0x61]), undefined);
  assert.equal(packet(75, 5, true, [0x61]), undefined);
  assert.equal(backlog, 1);
  assert.equal(packet(76, 6, true, [0x65]), true);
  resume();
  await flush();
  assert.deepEqual(sentFrames, [1, 6]);
  assert.equal(pacer.stats.discardedFrames, 4);
  pacer.close();
});
test("speeding up an in-flight IDR shortens its allowance and keeps its elapsed time", async () => {
  let backlog = 0, resume;
  const hold = new Promise(resolve => { resume = resolve; });
  const {pacer, packet, picture, flush} = pacerFixture(() => backlog++, hold);
  picture(0, 1, 72);
  packet(72, 2, true, [0x61]);
  await flush(400);
  pacer.setRate(4000); // 38,250 bytes left at 675 bytes/ms, plus 75 ms of slack.
  await flush(525);
  assert.equal(packet(73, 3, true, [0x61]), true);
  await flush(540);
  assert.equal(packet(74, 4, true, [0x61]), undefined);
  assert.equal(backlog, 1);
  resume();
  await flush();
  pacer.close();
});
test("a new complete IDR supersedes the queued chain without dropping its first delta", async () => {
  const {pacer, packet, picture, sentFrames, flush} = pacerFixture();
  packet(0, 0, true, [0x65]);
  packet(1, 1, true, [0x61]);
  picture(2, 2, 64);
  assert.equal(packet(66, 3, true, [0x61]), true);
  await flush();
  assert.deepEqual(sentFrames, [0, 2, 3]);
  assert.equal(pacer.stats.discardedFrames, 1);
  pacer.close();
});
test("the stream idle timer only gets progress after the last packet was sent", async () => {
  let progress = 0, resume;
  const hold = new Promise(resolve => { resume = resolve; });
  const {pacer, packet, picture, sentFrames, flush} = pacerFixture(undefined, hold, () => progress++);
  picture(0, 0, 72);
  for (let i = 1; i <= 4; ++i) {
    await flush(i * 1000);
    assert.equal(packet(71 + i, i, true, [0x65]), true);
    assert.equal(progress, 0);
  }
  resume();
  await flush(4100);
  assert.ok(pacer.stats.sentPackets > 0);
  assert.equal(progress, 0);
  await flush();
  assert.equal(progress, 2);
  assert.deepEqual(sentFrames, [0, 4]);
  pacer.close();
});
test("large deltas and unbounded IDRs cannot bypass the frame budget", async () => {
  const {pacer, packet, picture, sentFrames, flush} = pacerFixture();
  packet(0, 1, true, [0x65]);
  await flush();
  assert.equal(picture(1, 2, 70, 1), undefined);
  assert.equal(picture(71, 3, 150), undefined);
  packet(221, 4, true, [0x61]);
  packet(222, 5, true, [0x65]);
  await flush();
  assert.deepEqual(sentFrames, [1, 5]);
  assert.equal(pacer.stats.discardedFrames, 3);
  assert.equal(pacer.stats.inputGaps, 0);
  pacer.close();
});
test("JPEG encoding is requested only for opt-in WebGUI desktop snapshots", async () => {
  const requests = [];
  const control = new ComputerControlService({ native: { request: async (action, payload) => {
    requests.push([action, payload.desktopJpeg, payload.desktopImageFormat]);
    return { mimeType: payload.desktopJpeg ? "image/jpeg" : "image/png", data: "fixture" };
  } } });
  const snapshot = { action: "screen.capture", scope: "virtual", desktopImageFormat: "jpeg" };
  const web = { sourceId: "webgui:viewer" };
  assert.equal((await control.capture(snapshot, web)).mimeType, "image/jpeg");
  assert.equal((await control.capture({ ...snapshot, desktopImageFormat: undefined }, web)).mimeType, "image/png");
  assert.equal((await control.capture({ ...snapshot, desktopJpeg: true }, { sourceId: "agent:viewer" })).mimeType, "image/png");
  assert.equal((await control.capture({ ...snapshot, scope: "window", windowId: "1", pid: 1 }, web)).mimeType, "image/png");
  assert.deepEqual(requests.map(([, jpeg, format]) => [jpeg, format]), [
    [true, undefined], [false, undefined], [false, undefined], [false, undefined],
  ]);
});

test("video is scoped to the live web owner and retired on layout change, end and observation disable", async () => {
  let layout = "a", attempts = 0, last, frameId = 0;
  const png = "x".repeat(1_000_000);
  const captured = [];
  const native = { request: async (action, payload) => {
    if (action === "displays.list") return { layoutRevision: layout, displays: [{ nativeBounds: bounds }] };
    if (action !== "screen.capture") return {};
    captured.push(payload.desktopVideoMetadataOnly);
    return { width: 1280, height: 720, rawBounds: bounds, data: payload.desktopVideoMetadataOnly ? "" : png,
      source: { kind: "desktop", layoutRevision: layout, frameId: String(++frameId) } };
  } };
  const control = new ComputerControlService({ native, startVideo: async (_, geo, signal) => {
    attempts++; last = signal; assert.equal(geo.singleDisplay, true); return { sdp: "answer" };
  } });
  const owner = { sourceId: "webgui:one" }, other = { sourceId: "webgui:two" };
  control.session = { state: "active", source: { id: owner.sourceId }, controlSessionId: "one", webLiveInput: true };
  const input = { action: "screen.capture", controlSessionId: "one", desktopVideoOffer: offer };
  assert.equal((await control.capture(input, other)).desktopVideoAnswer, undefined);
  assert.equal(attempts, 0);
  const negotiated = await control.capture(input, owner);
  assert.equal(negotiated.desktopVideoAnswer.sdp, "answer");
  assert.equal(negotiated.desktopVideoMetadataSupported, true);
  assert.equal(negotiated.data, png);
  assert.equal(last.aborted, false);
  const poll = { action: "screen.capture", controlSessionId: "one", desktopVideoMetadata: true };
  assert.equal((await control.capture(poll, other)).data, png);
  assert.equal((await control.capture({ action: "screen.capture", controlSessionId: "one" }, owner)).data, png);
  assert.deepEqual(captured.slice(-2), [false, false]);
  assert.match(negotiated.desktopFrameHash, /^[0-9a-f]{64}$/);
  const conditional = { action: "screen.capture", controlSessionId: "one", desktopPreviousFrameHash: negotiated.desktopFrameHash };
  const unchanged = await control.capture(conditional, owner);
  assert.equal(unchanged.desktopFrameUnchanged, true);
  assert.equal(unchanged.data, "");
  assert.notEqual(unchanged.source.frameId, negotiated.source.frameId);
  assert.equal((await control.capture(conditional, other)).data, png);
  assert.equal((await control.capture({ ...conditional, desktopPreviousFrameHash: "1".repeat(64) }, owner)).data, png);
  const metadata = await control.capture(poll, owner);
  assert.equal(captured.at(-1), true);
  assert.equal(metadata.desktopVideoMetadata, true);
  assert.equal(metadata.data, "");
  assert.notEqual(metadata.source.frameId, negotiated.source.frameId);
  assert.ok(JSON.stringify(metadata).length < 1024);
  assert.equal(last.aborted, false);
  await control.capture({ action: "screen.capture" }, owner);
  assert.equal(last.aborted, true);
  await control.capture(input, owner);
  layout = "b";
  const changed = await control.capture(poll, owner);
  assert.deepEqual(captured.slice(-2), [true, false]);
  assert.equal(changed.desktopVideoMetadata, undefined);
  assert.equal(changed.data, png);
  assert.equal(last.aborted, true);
  await control.capture(input, owner);
  await control.reconcile({ settings: { features: { observation: false } } });
  assert.equal(last.aborted, true);
  await control.capture(input, owner);
  control.nativeEnded({ controlSessionId: "one" });
  assert.equal(last.aborted, true);
});

test("fragmented MP4 supports change-driven encoding with a constant-rate hardware fallback", () => {
  const args = desktopEncoderCommands({ bounds, width: 1280, height: 720, fps: 60, singleDisplay: true, format: "mp4" });
  assert.ok(args.length > 1);
  for (const command of args) {
    assert.equal(command[command.indexOf("-g") + 1], command.includes("-fps_mode") ? "60" : "9");
    assert.equal(command[command.indexOf("-frag_duration") + 1], "150000");
    assert.deepEqual(command.slice(-3), ["-f", "mp4", "pipe:1"]);
    assert.ok(!command.some(value => value.includes("rtp://")));
  }
  assert.ok(args[0].some(value => value.includes("mpdecimate")));
});

test("native layout events retire only the media bound to the original session and old epoch", async () => {
  let epoch = 1, enumeratedEpoch = 1, nativeCaptures = 0;
  const native = new EventEmitter();
  native.request = async (action, body) => {
    if (action === "displays.list") {
      assert.equal(body.desktopLayoutEpoch, true);
      return { layoutRevision: "same-hash", desktopLayoutEpoch: enumeratedEpoch, displays: [{ nativeBounds: bounds }] };
    }
    if (action === "screen.capture") {
      nativeCaptures++;
      return { width: 1280, height: 720, rawBounds: bounds, desktopLayoutEpoch: epoch, data: "preview",
        source: { kind: "desktop", layoutRevision: "same-hash" } };
    }
    return { state: "active" };
  };
  const producers = [];
  const control = new ComputerControlService({ native,
    startVideo: async (_offer, _geometry, signal) => { producers.push(signal); return { sdp: "answer" }; },
    startMp4: async (_geometry, _fps, signal) => { producers.push(signal); return { read: async () => Buffer.from("media") }; },
  });
  const context = { sourceId: "webgui:one" };
  control.session = { state: "active", source: { id: context.sourceId }, controlSessionId: "one", webLiveInput: true };
  const capture = { action: "screen.capture", controlSessionId: "one", desktopVideoOffer: offer };
  await control.capture(capture, context);

  native.emit("desktop-layout-changed", { controlSessionId: "retired", desktopLayoutEpoch: 9 });
  native.emit("desktop-layout-changed", { controlSessionId: "one", desktopLayoutEpoch: 1 });
  assert.equal(producers[0].aborted, false);
  native.emit("desktop-layout-changed", { controlSessionId: "one", desktopLayoutEpoch: 2 });
  assert.equal(producers[0].aborted, true);
  assert.equal(nativeCaptures, 1);

  assert.equal((await control.capture(capture, context)).desktopVideoAnswer, undefined);
  assert.equal(producers.length, 1, "a delayed capture from before an event cannot open another encoder");
  epoch = 2;
  assert.equal((await control.capture(capture, context)).desktopVideoAnswer, undefined);
  assert.equal(producers.length, 1, "enumeration must confirm the same native epoch as the capture");

  enumeratedEpoch = 2;
  const opened = await control.capture({ action: "screen.capture", controlSessionId: "one", desktopStream: {
    action: "open", streamId: "a43e6ff6-84d5-4afa-9d11-07076ce073bf", fps: 60,
  } }, context);
  assert.equal(opened.state, "streaming");
  native.emit("desktop-layout-changed", { controlSessionId: "one", desktopLayoutEpoch: 1 });
  assert.equal(producers[1].aborted, false);
  native.emit("desktop-layout-changed", { controlSessionId: "one", desktopLayoutEpoch: 3 });
  assert.equal(producers[1].aborted, true);
  assert.equal(nativeCaptures, 4);
  control.nativeEnded({ controlSessionId: "one" });
});

test("only advancing RTCP reports for the desktop sender establish receiver progress", () => {
  const events = new EventEmitter(), received = [];
  const sender = { ssrc: 42, onRtcp: { subscribe: fn => events.on("rtcp", fn) } };
  observeDesktopReceiver(sender, report => received.push(report.highestSequence));
  const report = (highestSequence, ssrc = 42) =>
    events.emit("rtcp", { reports: [{ ssrc, highestSequence }] });
  events.emit("rtcp", {});
  report(500, 41);
  report(undefined);
  assert.deepEqual(received, []);
  report(0xfffffff0);
  report(0xfffffff0);
  report(0xffffffef);
  report(0);
  report(0xfffffff2);
  report(0);
  events.emit("rtcp", { reports: [{ ssrc: 41, highestSequence: 100 }, { ssrc: 42, highestSequence: 105 }] });
  assert.deepEqual(received, [0xfffffff0, 0, 105]);
});

test("desktop viewer reports keep progressing through a 16-bit wrap and reject a delayed prior cycle", () => {
  const received = [];
  let emit;
  observeDesktopReceiver({ ssrc: 7, onRtcp: { subscribe(fn) { emit = fn; } } },
    report => received.push(report.highestSequence));
  for (const highestSequence of [64950, 65535, 0, 65535, 0, 10, 4, 3200, 65537, 65536, 65600]) {
    emit({ reports: [{ ssrc: 7, highestSequence }] });
  }
  assert.deepEqual(received, [64950, 65535, 0, 10, 3200, 65537, 65600]);
});

test("WebRTC receiver progress renews only the original authorized desktop lease without requiring another snapshot", async () => {
  const pulses = [], activity = [];
  let now = 0, allowed = true, connected = true;
  const native = { request: async (action, body, options) => {
    options?.beforeSend?.();
    if (action === "control.activity") { activity.push(body.controlSessionId); return { state: "active" }; }
    if (action === "control.begin") return { state: "active", webLiveInput: true };
    if (action === "displays.list") return { layoutRevision: "a", displays: [{ nativeBounds: bounds }] };
    if (action === "screen.capture") return { width: 1280, height: 720, rawBounds: bounds, data: "preview",
      source: { kind: "desktop", layoutRevision: "a", frameId: "view" } };
    return {};
  } };
  const control = new ComputerControlService({ native, now: () => now,
    startVideo: async (_offer, _geometry, signal, progress) => { pulses.push({ progress, signal }); return { sdp: "answer" }; } });
  const captureRequest = new AbortController();
  const context = {
    sourceId: "webgui:one",
    getSettings: () => allowed ? undefined : { features: { observation: false } },
    guard() { if (!connected) throw new Error("connection closed"); },
  };
  const begun = await control.execute({ action: "control.begin", requestId: "open-original" }, context);
  const id = begun.controlSessionId;
  const capture = { action: "screen.capture", controlSessionId: id, desktopVideoOffer: offer };
  await control.capture(capture, { ...context, signal: captureRequest.signal });
  assert.deepEqual(activity.splice(0), [id]);
  captureRequest.abort();

  const originalLease = control.session.browserLease;
  const originalEncoderDeadline = control.desktopVideo.timer;
  now = 1200;
  pulses[0].progress();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(activity.splice(0), [id]);
  assert.notEqual(control.session.browserLease, originalLease);
  assert.notEqual(control.desktopVideo.timer, originalEncoderDeadline);

  const sampledLease = control.session.browserLease;
  now = 1500;
  pulses[0].progress();
  assert.equal(control.session.browserLease, sampledLease);
  assert.deepEqual(activity, []);

  await control.capture(capture, context);
  assert.equal(pulses[0].signal.aborted, true);
  activity.length = 0;
  now = 3000;
  const replacementLease = control.session.browserLease;
  pulses[0].progress();
  assert.equal(control.session.browserLease, replacementLease);
  assert.deepEqual(activity, []);
  allowed = false;
  pulses[1].progress();
  assert.equal(pulses[1].signal.aborted, true);
  assert.equal(control.session.browserLease, replacementLease);

  allowed = true;
  await control.capture(capture, context);
  connected = false;
  pulses[2].progress();
  assert.equal(pulses[2].signal.aborted, true);
  control.nativeEnded({ controlSessionId: id });
  assert.equal(control.session.state, "ended");
});

test("negotiated native coordinate sources keep the preview contract and release the original media grant", async () => {
  const events = [];
  let supportsPin = false;
  const native = { child: {}, request: async (action, body = {}, options) => {
    options?.beforeSend?.();
    events.push({ action, body });
    if (action === "capabilities") return supportsPin ? { desktopCoordinateSourceVersion: 1 } : {};
    if (action === "displays.list") return { layoutRevision: "a", desktopLayoutEpoch: 2, displays: [{ nativeBounds: bounds }] };
    if (action === "screen.capture") return { width: 1280, height: 720, rawBounds: bounds, data: "preview", desktopLayoutEpoch: 2,
      source: { kind: "desktop", layoutRevision: "a", frameId: "frame", imageItemId: "image" } };
    if (action === "desktop.source.bind") return { state: "bound", source: { ...body.source, desktopCoordinateId: body.desktopCoordinateId } };
    return { state: "active" };
  } };
  const control = new ComputerControlService({ native, startVideo: async () => ({ sdp: "answer" }) });
  const context = { sourceId: "webgui:one", instanceId: "node-a" };
  control.session = { state: "active", source: { id: context.sourceId }, controlSessionId: "one", webLiveInput: true };
  const capture = { action: "screen.capture", controlSessionId: "one", desktopVideoOffer: offer };
  const legacy = await control.capture(capture, context);
  assert.equal(legacy.desktopVideoAnswer.sdp, "answer");
  assert.equal(legacy.desktopVideoInputSource, undefined);
  assert.ok(!events.some(event => event.action === "desktop.source.bind"));

  supportsPin = true;
  const negotiated = await control.capture(capture, context);
  const grant = negotiated.desktopVideoInputSource;
  assert.equal(control.controlStatus("one").desktopVideoInputEpoch, 2);
  assert.equal(negotiated.source.desktopCoordinateId, undefined);
  assert.equal(grant.frameId, negotiated.source.frameId);
  assert.equal(grant.imageItemId, negotiated.source.imageItemId);
  assert.deepEqual(events.find(event => event.action === "desktop.source.bind").body, {
    controlSessionId: "one", desktopCoordinateId: grant.desktopCoordinateId, desktopLayoutEpoch: 2,
    source: negotiated.source, instanceId: "node-a",
  });
  control.nativeEnded({ controlSessionId: "one" });
  assert.equal(control.controlStatus("one").desktopVideoInputEpoch, undefined);
  assert.deepEqual(events.at(-1), { action: "desktop.source.release",
    body: { controlSessionId: "one", desktopCoordinateId: grant.desktopCoordinateId } });
});

test("desktop MP4 chunks use one encoder and replay only the last sequence to the live owner", async () => {
  let layout = "a", encoders = 0, reads = 0, now = 0, stop, release;
  const native = { request: async (action, payload) => {
    if (action === "control.activity") return { state: "active" };
    if (action === "displays.list") return { layoutRevision: layout, displays: [{ nativeBounds: bounds }] };
    if (action !== "screen.capture") return {};
    return { width: 1280, height: 720, rawBounds: bounds, data: payload.desktopVideoMetadataOnly ? "" : "preview",
      source: { kind: "desktop", layoutRevision: layout, frameId: "view" } };
  } };
  const control = new ComputerControlService({ native, now: () => now, startMp4: async (geometry, fps, signal) => {
    assert.equal(geometry.singleDisplay, true); assert.equal(fps, 60);
    encoders++; stop = signal;
    return { read: async () => { reads++; return new Promise(resolve => { release = resolve; }); } };
  } });
  const owner = { sourceId: "webgui:one" }, other = { sourceId: "webgui:two" };
  control.session = { state: "active", source: { id: owner.sourceId }, controlSessionId: "one", webLiveInput: true };
  const streamId = "a43e6ff6-84d5-4afa-9d11-07076ce073bf";
  const command = (action, fields = {}, source = owner) => control.capture({ action: "screen.capture",
    controlSessionId: "one", desktopStream: { action, streamId, ...fields } }, source);
  await assert.rejects(command("open", { fps: 60 }, other), { code: "COMPUTER_DESKTOP_STREAM_OWNER_REQUIRED" });
  await Promise.all([command("open", { fps: 60 }), command("open", { fps: 60 })]);
  assert.equal(encoders, 1);
  const first = command("read", { sequence: 0 });
  const retry = command("read", { sequence: 0 });
  await assert.rejects(command("read", { sequence: 1 }), { code: "COMPUTER_DESKTOP_STREAM_SEQUENCE" });
  assert.equal(reads, 1);
  release(Buffer.from("ftyp"));
  const received = await first;
  assert.equal(received.data, Buffer.from("ftyp").toString("base64"));
  assert.deepEqual(await retry, received);
  const lastMediaLease = control.session.browserLease;
  assert.ok(lastMediaLease);
  now += 1100;
  assert.deepEqual(await command("read", { sequence: 0 }), received);
  assert.equal(control.session.browserLease, lastMediaLease);
  assert.equal(reads, 1);
  await assert.rejects(command("read", { sequence: 0 }, other), { code: "COMPUTER_DESKTOP_STREAM_OWNER_REQUIRED" });
  await assert.rejects(command("close", {}, other), { code: "COMPUTER_DESKTOP_STREAM_OWNER_REQUIRED" });
  assert.equal(stop.aborted, false);
  layout = "b";
  const still = await control.capture({ action: "screen.capture", controlSessionId: "one", desktopVideoMetadata: true }, owner);
  assert.equal(still.data, "preview");
  assert.equal(stop.aborted, true);
  await assert.rejects(command("read", { sequence: 1 }), { code: "COMPUTER_DESKTOP_STREAM_NOT_OPEN" });
  await command("close");
  control.nativeEnded({ controlSessionId: "one" });
});
