import assert from "node:assert/strict";
import test from "node:test";
import { DesktopVideoReceiver } from "../../src/plugins/io.rabiroute.manager.core/web/computer/desktopVideoReceiver";

test("60 FPS playout falls back to its original live track and releases private resources", async t => {
  const workers: TestWorker[] = [], clones: Track[] = [], outputs: Track[] = [];
  let blocked = false, failed = 0, peer: { ontrack?: (e: { track: Track }) => void };
  class Track {
    stopped = false;
    clone() { const copy = new Track(); clones.push(copy); return copy; }
    stop() { this.stopped = true; }
  }
  class Stream { constructor(readonly tracks: Track[]) {} }
  class TestWorker {
    terminated = false;
    onerror?: () => void;
    constructor() { workers.push(this); }
    postMessage() { if (blocked) throw new Error("Transfer blocked"); }
    terminate() { this.terminated = true; }
  }
  const api = {
    Worker:TestWorker,
    MediaStream:Stream,
    MediaStreamTrackProcessor:class {readable = {};},
    MediaStreamTrackGenerator:class extends Track {writable = {}; constructor(){super(); outputs.push(this);}},
    RTCPeerConnection:class {constructor() { peer = this as typeof peer; } async close() {}}
  };
  for (const [key,value] of Object.entries(api)) {
    const previous = Object.getOwnPropertyDescriptor(globalThis,key);
    Object.defineProperty(globalThis,key,{value,configurable:true});
    t.after(()=>{ if (previous) Object.defineProperty(globalThis,key,previous); else Reflect.deleteProperty(globalThis,key); });
  }
  const player = { srcObject:null as Stream | null, play:async()=>{}, requestVideoFrameCallback:()=>1, cancelVideoFrameCallback:()=>{} };
  const source = new Track();
  const start = (fps:number) => {
    const receiver = new DesktopVideoReceiver(player as unknown as HTMLVideoElement,()=>{},()=>{failed++;},fps);
    peer.ontrack!({track:source});
    return receiver;
  };
  const live = start(60);
  assert.equal(player.srcObject?.tracks[0], outputs[0]);
  workers[0]?.onerror?.();
  assert.equal(player.srcObject?.tracks[0], source);
  assert.ok(clones[0]?.stopped && outputs[0]?.stopped && workers[0]?.terminated);
  live.close();
  assert.equal(player.srcObject,null);
  blocked = true;
  const fallback = start(60);
  assert.equal(player.srcObject?.tracks[0],source);
  assert.ok(clones[1]?.stopped && outputs[1]?.stopped && workers[1]?.terminated);
  fallback.close();
  const slow = start(24);
  assert.equal(workers.length,2);
  assert.equal(player.srcObject?.tracks[0],source);
  slow.close();
  blocked = false;
  const final = start(60); final.close();
  assert.ok(clones[2]?.stopped && outputs[2]?.stopped && workers[2]?.terminated);
  assert.equal(source.stopped,false);
  assert.equal(failed,0);
});
