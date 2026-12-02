import assert from "node:assert/strict";
import { test } from "node:test";
import { desktopEncoderCommands, validDesktopOffer } from "../lib/desktop-video.mjs";
import { ComputerControlService } from "../lib/computer-control-service.mjs";

const bounds = { x: 0, y: 0, width: 1920, height: 1080 };
const offer = { sdp: "v=0\r\nm=video 9 UDP/TLS/RTP/SAVPF 96\r\na=recvonly\r\na=rtpmap:96 H264/90000\r\n", fps: 60 };
test("only one recvonly video section is accepted", () => {
  assert.ok(validDesktopOffer(offer));
  for (const invalid of [{ ...offer, fps: 100 }, { ...offer, sdp: offer.sdp + "m=audio 9 RTP/AVP 96\r\n" },
    { ...offer, sdp: offer.sdp.replace("recvonly", "sendrecv") }]) assert.ok(!validDesktopOffer(invalid));
});
test("multi-display capture encodes exactly the selected source rectangle", () => {
  const commands = desktopEncoderCommands({ bounds: { ...bounds, x: -1920 }, width: 1024, height: 576, fps: 60, singleDisplay: false, port: 30000 });
  for (const args of commands) {
    assert.equal(args[args.indexOf("-offset_x") + 1], "-1920");
    assert.equal(args[args.indexOf("-video_size") + 1], "1920x1080");
    assert.ok(args.includes("gdigrab"));
  }
  assert.ok(commands.at(-1).includes("libx264"));
});
test("video is scoped to the live web owner and retired on layout change, end and observation disable", async () => {
  let layout = "a", attempts = 0, last;
  const native = { request: async action => action === "displays.list" ? { layoutRevision: layout, displays: [{ nativeBounds: bounds }] }
    : { width: 1280, height: 720, rawBounds: bounds, source: { kind: "desktop", layoutRevision: layout } } };
  const control = new ComputerControlService({ native, startVideo: async (_, geo, signal) => {
    attempts++; last = signal; assert.equal(geo.singleDisplay, true); return { sdp: "answer" };
  } });
  const owner = { sourceId: "webgui:one" }, other = { sourceId: "webgui:two" };
  control.session = { state: "active", source: { id: owner.sourceId }, controlSessionId: "one", webLiveInput: true };
  const input = { action: "screen.capture", controlSessionId: "one", desktopVideoOffer: offer };
  assert.equal((await control.capture(input, other)).desktopVideoAnswer, undefined);
  assert.equal(attempts, 0);
  assert.equal((await control.capture(input, owner)).desktopVideoAnswer.sdp, "answer");
  assert.equal(last.aborted, false);
  await control.capture({ action: "screen.capture", controlSessionId: "one" }, owner);
  assert.equal(last.aborted, false);
  await control.capture({ action: "screen.capture" }, owner);
  assert.equal(last.aborted, true);
  await control.capture(input, owner);
  layout = "b";
  await control.capture({ action: "screen.capture", controlSessionId: "one" }, owner);
  assert.equal(last.aborted, true);
  await control.capture(input, owner);
  await control.reconcile({ settings: { features: { observation: false } } });
  assert.equal(last.aborted, true);
  await control.capture(input, owner);
  control.nativeEnded({ controlSessionId: "one" });
  assert.equal(last.aborted, true);
});
