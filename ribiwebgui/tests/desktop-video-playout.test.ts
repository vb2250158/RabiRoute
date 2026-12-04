import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";
import { transformSync } from "esbuild";
import { DesktopVideoReceiver } from "../../src/plugins/io.rabiroute.manager.core/web/computer/desktopVideoReceiver";

test("60 FPS playout falls back to its original live track and releases private resources", async t => {
  const workers: TestWorker[] = [], clones: Track[] = [], outputs: Track[] = [];
  let blocked = false, failed = 0, peer: { ontrack?: (e: { track: Track }) => void };
  let configuration: RTCConfiguration | undefined;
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
    RTCPeerConnection:class {
      constructor(config: RTCConfiguration) { peer = this as typeof peer; configuration = config; }
      async close() {}
    }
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
  assert.deepEqual(configuration?.iceServers, [{ urls: "stun:stun.l.google.com:19302" }]);
});

test("sparse desktop frames are presented without waiting for a burst", async () => {
  let now = 100, deadline = Infinity, tick: (() => void) | undefined;
  const displayed: number[] = [];
  class Frame {
    constructor(readonly timestamp: number) {}
    close() {}
  }
  const self: { onmessage?: (event: { data: unknown }) => void } = {};
  const worker = new URL("../../src/plugins/io.rabiroute.manager.core/web/computer/desktopPlayoutWorker.ts", import.meta.url);
  vm.runInNewContext(transformSync(readFileSync(worker, "utf8"), {loader:"ts",format:"cjs"}).code, {
    module: {exports:{}}, self, performance: {now: () => now},
    setTimeout(fn: () => void, ms: number) { tick = fn; deadline = now + Math.max(ms, 1); },
    clearTimeout() { tick = undefined; deadline = Infinity; },
    VideoFrame: class extends Frame { constructor(_: Frame, init: { timestamp: number }) { super(init.timestamp); } }
  });
  let accept!: (value: { value: Frame }) => void;
  self.onmessage!({data:{
    input: {getReader: () => ({read: () => new Promise(resolve => { accept = resolve; })})},
    output: {getWriter: () => ({desiredSize:1, write: async (frame: Frame) => { displayed.push(frame.timestamp); }})}
  }});
  for (const timestamp of [0,333_333,666_666]) {
    accept({value:new Frame(timestamp)});
    await new Promise<void>(resolve => setImmediate(resolve));
    const end = now + 55;
    while (deadline <= end) {
      now = deadline;
      const callback = tick!;
      deadline = Infinity;
      callback();
    }
    assert.equal(deadline, Infinity, "idle playout leaves no tick running");
    assert.equal(displayed.length, timestamp === 0 ? 1 : timestamp === 333_333 ? 2 : 3);
    now = end + 278;
  }
});
