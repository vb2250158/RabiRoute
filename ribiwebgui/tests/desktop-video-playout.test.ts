import assert from "node:assert/strict";
import test from "node:test";
import { DesktopVideoReceiver } from "../../src/plugins/io.rabiroute.manager.core/web/computer/desktopVideoReceiver";
import { DesktopMp4Receiver } from "../../src/plugins/io.rabiroute.manager.core/web/computer/desktopMp4Receiver";

test("desktop video presents the received track directly with and without the jitter-buffer preference", async t => {
  let peer: TestPeer | undefined;
  let failed = 0;
  const frames: number[] = [];
  let nextFrame: VideoFrameRequestCallback;
  const cancelled: number[] = [];
  class Track { onended?: () => void; }
  class Stream { constructor(readonly tracks: Track[]) {} }
  class TestPeer {
    ontrack?: (event: { track: Track; receiver: object }) => void;
    closed = false;
    constructor() { peer = this; }
    close() { this.closed = true; }
  }
  for (const [key, value] of Object.entries({ MediaStream: Stream, RTCPeerConnection: TestPeer })) {
    const previous = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { value, configurable: true });
    t.after(() => {
      if (previous) Object.defineProperty(globalThis, key, previous);
      else Reflect.deleteProperty(globalThis, key);
    });
  }
  const player = {
    srcObject: null as Stream | null,
    videoWidth: 640,
    videoHeight: 360,
    play: async () => {},
    requestVideoFrameCallback: (callback: VideoFrameRequestCallback) => { nextFrame = callback; return 1; },
    cancelVideoFrameCallback: (id: number) => cancelled.push(id)
  };
  for (const rtcReceiver of [{ jitterBufferTarget: 120 }, {}]) {
    const preferencesSupported = "jitterBufferTarget" in rtcReceiver;
    const receiver = new DesktopVideoReceiver(player as unknown as HTMLVideoElement, () => {}, () => { failed++; }, false, at => frames.push(at));
    const source = new Track();
    peer!.ontrack!({ track: source, receiver: rtcReceiver });
    assert.equal(player.srcObject?.tracks[0], source);
    if (preferencesSupported) assert.equal(rtcReceiver.jitterBufferTarget, 0);
    else assert.ok(!Object.hasOwn(rtcReceiver, "jitterBufferTarget"));
    const frame = { presentedFrames: 1 } as VideoFrameCallbackMetadata;
    nextFrame!(12, frame);
    nextFrame!(24, frame);
    source.onended!();
    receiver.close();
    assert.equal(player.srcObject, null);
    assert.equal(peer!.closed, true);
    source.onended!();
    nextFrame!(36, frame);
  }
  assert.deepEqual(cancelled, [1, 1]);
  assert.deepEqual(frames, [12, 24, 12, 24]);
  assert.equal(failed, 2, "track endings only trigger recovery while the receiver is open");
});

test("MP4 playback exposes every presented frame, while the resolution callback runs on the first frame", t => {
  const mediaSource = Object.getOwnPropertyDescriptor(globalThis, "MediaSource");
  Object.defineProperty(globalThis, "MediaSource", { value: class {}, configurable: true });
  t.mock.method(URL, "createObjectURL", () => "blob:desktop-fixture");
  t.mock.method(URL, "revokeObjectURL", () => {});
  t.after(() => {
    if (mediaSource) Object.defineProperty(globalThis, "MediaSource", mediaSource);
    else Reflect.deleteProperty(globalThis, "MediaSource");
  });
  const frames: number[] = [], resolutions: string[] = [];
  let nextFrame: VideoFrameRequestCallback;
  const player = {
    getAttribute: () => null,
    requestVideoFrameCallback: (callback: VideoFrameRequestCallback) => { nextFrame = callback; return 1; },
    cancelVideoFrameCallback: () => {},
  };
  const receiver = new DesktopMp4Receiver(player as unknown as HTMLVideoElement, size => resolutions.push(size), at => frames.push(at));
  const initial = { presentedFrames: 1, width: 800, height: 600 } as VideoFrameCallbackMetadata;
  (receiver as unknown as { onFrame: VideoFrameRequestCallback }).onFrame(16, initial);
  nextFrame!(32, { ...initial, presentedFrames: 2 });
  receiver.close();
  nextFrame!(48, { ...initial, presentedFrames: 3 });
  assert.deepEqual(frames, [16, 32]);
  assert.deepEqual(resolutions, ["800 × 600"]);
});
