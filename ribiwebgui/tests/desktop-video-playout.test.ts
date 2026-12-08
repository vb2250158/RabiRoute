import assert from "node:assert/strict";
import test from "node:test";
import { DesktopVideoReceiver } from "../../src/plugins/io.rabiroute.manager.core/web/computer/desktopVideoReceiver";

test("desktop video presents the received track directly with and without the jitter-buffer preference", async t => {
  let peer: TestPeer | undefined;
  let failed = 0;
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
    play: async () => {},
    requestVideoFrameCallback: () => 1,
    cancelVideoFrameCallback: (id: number) => cancelled.push(id)
  };
  for (const rtcReceiver of [{ jitterBufferTarget: 120 }, {}]) {
    const preferencesSupported = "jitterBufferTarget" in rtcReceiver;
    const receiver = new DesktopVideoReceiver(player as unknown as HTMLVideoElement, () => {}, () => { failed++; });
    const source = new Track();
    peer!.ontrack!({ track: source, receiver: rtcReceiver });
    assert.equal(player.srcObject?.tracks[0], source);
    if (preferencesSupported) assert.equal(rtcReceiver.jitterBufferTarget, 0);
    else assert.ok(!Object.hasOwn(rtcReceiver, "jitterBufferTarget"));
    source.onended!();
    receiver.close();
    assert.equal(player.srcObject, null);
    assert.equal(peer!.closed, true);
    source.onended!();
  }
  assert.deepEqual(cancelled, [1, 1]);
  assert.equal(failed, 2, "track endings only trigger recovery while the receiver is open");
});
