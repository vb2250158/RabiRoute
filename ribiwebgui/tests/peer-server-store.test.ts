import test from "node:test";
import { deferred } from "./deferred";
import assert from "node:assert/strict";
import { createPinia, setActivePinia } from "pinia";
import { useSpeechStore } from "../src/stores/speechStore";
import { speechControlClient } from "../../src/plugins/io.rabiroute.manager.speech/web/speech/speechControlClient";
import type { SpeechRuntimeStatus } from "@shared/speechControlContract";

const online: SpeechRuntimeStatus = {
  state: "online",
  checkedAt: "",
  configuredUrl: "http://127.0.0.1:1",
  defaults: {},
  providers: { tts: [], asr: [] }
};

test("a slow status response cannot overwrite a newer refresh", async t => {
  setActivePinia(createPinia());
  let resolveOld!: (status: SpeechRuntimeStatus) => void;
  const oldStatus = new Promise<SpeechRuntimeStatus>(resolve => { resolveOld = resolve; });
  const responses = [oldStatus, Promise.resolve(online)];
  t.mock.method(speechControlClient, "status", () => responses.shift());
  const store = useSpeechStore();
  const old = store.refreshStatus(true);
  await store.refreshStatus();
  resolveOld({ ...online, state: "offline" });
  await old;
  assert.deepEqual(store.status, online);
  assert.equal(store.loading, false);
});

test("leaving during the initial check allows the next visit to read fresh status", async t => {
  setActivePinia(createPinia());
  let resolveOld!: (status: SpeechRuntimeStatus) => void;
  const offline = { ...online, state: "offline" as const };
  const oldStatus = new Promise<SpeechRuntimeStatus>(resolve => { resolveOld = resolve; });
  const responses = [oldStatus, Promise.resolve(offline)];
  const readStatus = t.mock.method(speechControlClient, "status", () => responses.shift());
  const store = useSpeechStore();
  let releaseFirst!: () => void;
  const first = store.acquire(release => { releaseFirst = release; });
  releaseFirst();
  const releaseSecond = await store.acquire();
  assert.equal(readStatus.mock.callCount(), 2);
  assert.deepEqual(store.status, offline);
  resolveOld(online);
  await first;
  assert.deepEqual(store.status, offline);
  releaseSecond();
});

test("switching servers discards pending records and speaker responses", async t => {
  setActivePinia(createPinia());
  let recordsDone!: (value: any) => void, speakersDone!: (value: any) => void;
  t.mock.method(speechControlClient,"records",()=>new Promise(resolve=>{recordsDone=resolve;}));
  t.mock.method(speechControlClient,"speakers",()=>new Promise(resolve=>{speakersDone=resolve;}));
  t.mock.method(speechControlClient,"status",async()=>({state:"offline"}));
  t.mock.method(speechControlClient,"models",async()=>({models:[]}));
  const store = useSpeechStore();
  const records = store.refreshRecords(), speakers = store.refreshSpeakers();
  await store.changeServer();
  recordsDone({records:[{id:"old-server"}]}); speakersDone({speakers:[{id:"old-server"}]});
  await Promise.all([records,speakers]);
  assert.deepEqual(store.records,[]); assert.equal(store.speakerRegistry,null);
  assert.equal(store.recordsLoading,false); assert.equal(store.speakersLoading,false);
});

test("a voice identity observer skips unrelated catalog and host I/O and releases synchronously", async t => {
  setActivePinia(createPinia());
  const status = deferred<SpeechRuntimeStatus>();
  const readStatus = t.mock.method(speechControlClient, "status", () => status.promise);
  const unused = ["models", "personas", "microphoneDevices", "audioStreams", "playbackStatus", "microphoneStatus"] as const;
  const reads = unused.map(key => t.mock.method(speechControlClient, key, assert.fail));
  const store = useSpeechStore();
  const first = store.acquireStatus("records");
  const second = store.acquireStatus("records");
  assert.equal(readStatus.mock.callCount(), 1);
  first();
  first();
  second();
  status.resolve(online);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(store.error, "");
  assert.equal(store.loading, false);
  assert.equal(store.status?.state, "online");
  assert.ok(reads.every(read => read.mock.callCount() === 0));
});

test("diagnostics publish local snapshots while server status is still pending", async t => {
  setActivePinia(createPinia());
  const status = deferred<SpeechRuntimeStatus>();
  t.mock.method(speechControlClient, "status", () => status.promise);
  t.mock.method(speechControlClient, "microphoneStatus", async () => ({ running: true }));
  t.mock.method(speechControlClient, "playbackStatus", async () => ({ volume: 40 }));
  t.mock.method(speechControlClient, "audioStreams", async () => ({ audioStream: { source: "local" } }));
  const store = useSpeechStore();
  const release = store.acquireStatus("diagnostics");
  await Promise.all([store.refreshAudioStreams(), store.refreshMicrophone(), store.refreshPlayback()]);
  assert.equal(store.loading, true);
  assert.equal(store.microphone?.running, true);
  assert.equal(store.playback?.volume, 40);
  assert.equal(store.audioStream?.source, "local");
  status.resolve({ ...online, state: "offline" });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(store.loading, false);
  assert.equal(store.playback?.volume, 40);
  release();
});

test("overlapping reads join, a later volume change wins, and denied reads clear stale controls", async t => {
  setActivePinia(createPinia());
  const late = deferred<{ volume: number }>();
  let fail = 0;
  const reads = t.mock.method(speechControlClient, "playbackStatus", async () => {
    if (fail) throw Object.assign(new Error("playback unavailable"), { status: fail });
    return late.promise;
  });
  t.mock.method(speechControlClient, "setPlaybackVolume", async () => ({ volume: 88 }));
  const store = useSpeechStore();
  const a = store.refreshPlayback(), b = store.refreshPlayback();
  assert.equal(reads.mock.callCount(), 1);
  await store.setPlaybackVolume(88);
  late.resolve({ volume: 12 });
  await Promise.all([a, b]);
  assert.equal(store.playback?.volume, 88);
  for (const code of [503, 403]) {
    fail = code;
    await assert.rejects(store.refreshPlayback(), /unavailable/);
    assert.equal(store.audioReadError, "playback unavailable");
    assert.equal(store.playback?.volume, code === 503 ? 88 : undefined);
  }
  fail = 0;
  await store.refreshPlayback();
  assert.equal(store.audioReadError, "");
  assert.equal(store.playback?.volume, 12);
});

test("unauthorized server status retires older diagnostic reads even if transport resolves late", async t => {
  setActivePinia(createPinia());
  const playback = deferred<{ volume: number }>();
  t.mock.method(speechControlClient, "status", async () => { throw Object.assign(new Error("access"), { status: 401 }); });
  t.mock.method(speechControlClient, "playbackStatus", () => playback.promise);
  const store = useSpeechStore();
  const old = store.refreshPlayback();
  await assert.rejects(store.refreshStatus(), /access/);
  playback.resolve({ volume: 15 });
  await old;
  assert.equal(store.playback, null);
  assert.equal(store.status, null);
});

test("a confirmed command retains its receipt without reviving state after access is revoked", async t => {
  setActivePinia(createPinia());
  const command = deferred<{ volume: number }>();
  const selection = deferred<{ source: string }>();
  const volume = t.mock.method(speechControlClient, "setPlaybackVolume", () => command.promise);
  t.mock.method(speechControlClient, "selectAudioStream", () => selection.promise);
  const probes = t.mock.method(speechControlClient, "microphoneStatus", async () => ({}));
  t.mock.method(speechControlClient, "status", async () => { throw Object.assign(new Error("access"), { status: 403 }); });
  const store = useSpeechStore();
  const older = store.setPlaybackVolume(15);
  const other = store.selectAudioStream({ source: "local" });
  await assert.rejects(store.refreshStatus(), /access/);
  command.resolve({ volume: 15 });
  selection.resolve({ source: "local" });
  assert.equal((await older).volume, 15);
  assert.equal((await other).source, "local");
  assert.equal(volume.mock.callCount(), 1);
  assert.equal(probes.mock.callCount(), 0);
  assert.equal(store.playback, null);
  assert.equal(store.audioStream, null);
});

test("reconnecting to voice records catches up once and does not subscribe to audio I/O", async t => {
  setActivePinia(createPinia());
  const events: EventTarget[] = [];
  class Stream extends EventTarget {
    constructor() { super(); events.push(this); }
    close() {}
  }
  for (const [key, value] of Object.entries({ window: { location: { href: "http://127.0.0.1/" } }, EventSource: Stream })) {
    const prior = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { configurable: true, value });
    t.after(() => {
      if (prior) Object.defineProperty(globalThis, key, prior);
      else Reflect.deleteProperty(globalThis, key);
    });
  }
  const checks = t.mock.method(speechControlClient, "status", async () => online);
  const mic = t.mock.method(speechControlClient, "microphoneStatus", async () => ({}));
  const output = t.mock.method(speechControlClient, "playbackStatus", async () => ({}));
  const stream = t.mock.method(speechControlClient, "audioStreams", async () => ({}));
  const store = useSpeechStore();
  const stop = store.acquireStatus("records");
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(events.length, 1);
  for (const type of ["ready", "error", "ready", "microphone_event", "playback_changed", "audio_stream_changed"]) {
    events[0].dispatchEvent(new Event(type));
  }
  assert.equal(store.recordsVersion, 1);
  assert.equal(checks.mock.callCount(), 2);
  assert.equal(mic.mock.callCount() + output.mock.callCount() + stream.mock.callCount(), 0);
  stop();
  events[0].dispatchEvent(new Event("records_changed"));
  assert.equal(store.recordsVersion, 1);
});
