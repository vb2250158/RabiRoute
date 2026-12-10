import assert from "node:assert/strict";
import processTools from "node:child_process";
import { EventEmitter } from "node:events";
import { syncBuiltinESMExports } from "node:module";
import { Readable } from "node:stream";
import { mock, test } from "node:test";
import { desktopEncoderCommands, desktopRtpPacer, startDesktopMp4, validDesktopOffer } from "../lib/desktop-video.mjs";
import { ComputerControlService } from "../lib/computer-control-service.mjs";

const bounds = { x: 0, y: 0, width: 1920, height: 1080 };
const offer = { sdp: "v=0\r\nm=video 9 UDP/TLS/RTP/SAVPF 96\r\na=recvonly\r\na=rtpmap:96 H264/90000\r\n", fps: 60 };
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
function pacerFixture() {
  let tick = 0, timer;
  const sent = [];
  const pacer = desktopRtpPacer({kbps:500, now:() => tick, send:async packet => {
    sent.push({seq:packet.readUInt16BE(2), ts:packet.readUInt32BE(4), at:tick});
  }, fail:assert.fail, schedule(fn, wait) { timer = {fn, wait}; return timer; }, cancel() { timer = undefined; }});
  const packet = (seq, ts, marker, payload) => {
    const bytes = Buffer.alloc(1000);
    bytes[0] = 0x80; bytes[1] = marker ? 0xe0 : 0x60;
    bytes.writeUInt16BE(seq,2); bytes.writeUInt32BE(ts,4);
    Buffer.from(payload).copy(bytes,12);
    return pacer.push(bytes);
  };
  async function flush() {
    await new Promise(resolve => setImmediate(resolve));
    for (let count = 0; timer; count++) {
      assert.ok(count < 500);
      const {fn, wait} = timer; timer = undefined; tick += wait; fn();
      await new Promise(resolve => setImmediate(resolve));
    }
  }
  return {pacer, packet, sent, flush};
}
test("complete H.264 frames are paced, damaged access units and their dependents stay off the wire", async () => {
  const {pacer,packet,sent,flush} = pacerFixture();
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
  pacer.requestKeyframe(); packet(4,5,true,[0x61]); packet(5,6,true,[0x65]); await flush();
  assert.deepEqual(sent.at(-1),{seq:0,ts:6,at:sent.at(-1).at});
  assert.equal(pacer.stats.sentFrames,3); assert.equal(pacer.stats.pli,1);
  pacer.close(); packet(6,7,true,[0x65]); await flush(); assert.equal(sent.length,5);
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

test("desktop MP4 chunks use one encoder and replay only the last sequence to the live owner", async () => {
  let layout = "a", encoders = 0, reads = 0, stop, release;
  const native = { request: async (action, payload) => {
    if (action === "displays.list") return { layoutRevision: layout, displays: [{ nativeBounds: bounds }] };
    if (action !== "screen.capture") return {};
    return { width: 1280, height: 720, rawBounds: bounds, data: payload.desktopVideoMetadataOnly ? "" : "preview",
      source: { kind: "desktop", layoutRevision: layout, frameId: "view" } };
  } };
  const control = new ComputerControlService({ native, startMp4: async (geometry, fps, signal) => {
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
  assert.deepEqual(await command("read", { sequence: 0 }), received);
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
});
