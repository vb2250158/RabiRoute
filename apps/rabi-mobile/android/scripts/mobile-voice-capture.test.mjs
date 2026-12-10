import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { createAiuiAssistantRuntime } from '../../../../packages/assistant-runtime/src/aiui-runtime.js';
import { createVoiceIdleTimer } from '../../../../packages/assistant-runtime/src/voice-interaction.js';

async function load(name) {
  const bytes = await readFile(new URL('../app/src/main/assets/mobile-assistant/' + name, import.meta.url));
  return import('data:text/javascript;base64,' + bytes.toString('base64'));
}
const { createPhoneCapture } = await load('capture.js');
const { createStreamingRecognition, matchWakeWord } = await load('asr-stream.js');

test('matches the earliest complete alias and preserves the original command', () => {
  assert.deepEqual(matchWakeWord('𠮷，星，河小助手，帮我查 GPU。', ['星河', '星河小助手']), { alias:'星河小助手', text:'帮我查 GPU。' });
  assert.deepEqual(matchWakeWord('Hi RABI, Search A.', ['rabi']), { alias:'rabi', text:'Search A.' });
  assert.equal(matchWakeWord('Rabid news', ['Rabi']), null);
});

test('writes ordered signed PCM16 chunks and retires old stream callbacks', () => {
  const sent = [], notices = [];
  let active;
  const bridge = {
    recognitionStart(id,sessionId) { active=id; assert.equal(sessionId,'session'); return true; },
    recognitionPcm(id,sequence,wave,ready) { assert.equal(id,active); sent.push([sequence,Buffer.from(wave,'base64'),ready]); return true; },
    recognitionCancel(id) { assert.equal(active,id); },
  };
  const streams = createStreamingRecognition(bridge);
  const round = streams.open('session', { receive:value=>notices.push(value.type), end() {}, error() {} });
  assert.equal(round.write(Float32Array.of(-1,0,1)),true);
  streams.receive(active, '{"type":"ready"}');
  assert.equal(round.write(Float32Array.of(0)),true);
  streams.receive(active, '{"type":"interim","text":"你好"}');
  round.close();
  streams.receive(active, '{"type":"final","text":"这是迟到结果"}');
  assert.deepEqual(notices,['ready','interim']);
  assert.deepEqual(sent.map(item=>item[0]),[0,1]);
  assert.deepEqual(sent.map(item=>item[2]),[false,true]);
  assert.deepEqual([...sent[0][1]],[0,128,0,0,255,127]);
});

function microphone(t, applyConstraints = async () => {}, actualSampleRate = 16000) {
  let calls = 0, processor;
  const openedWith = [], processingUpdates = [];
  const descriptions = Object.fromEntries(['navigator','AudioContext'].map(key=>[key,Object.getOwnPropertyDescriptor(globalThis,key)]));
  t.after(()=>{
    for (const [key, descriptor] of Object.entries(descriptions)) {
      if (descriptor) Object.defineProperty(globalThis,key,descriptor);
      else delete globalThis[key];
    }
  });
  const track = {
    stop() {}, addEventListener() {},
    applyConstraints(options) {
      processingUpdates.push(options);
      return applyConstraints(options);
    },
  };
  Object.defineProperty(globalThis,'navigator',{configurable:true,value:{mediaDevices:{
    async getUserMedia(options) {
      calls++;
      openedWith.push(options.audio);
      return { getTracks:()=>[track], getAudioTracks:()=>[track] };
    },
  }}});
  function endpoint() { return {connect(){},disconnect(){}}; }
  globalThis.AudioContext = class {
    sampleRate = actualSampleRate;
    destination = {};
    async resume() {}
    async close() {}
    createMediaStreamSource() { return endpoint(); }
    createScriptProcessor() { processor = endpoint(); return processor; }
    createGain() { return { ...endpoint(),gain:{} }; }
  };
  return {
    frames(amplitude,quantity) {
      for(let index=0;index<quantity;index++) {
        const frame = new Float32Array(1024).fill(amplitude);
        processor.onaudioprocess({inputBuffer:{getChannelData:()=>frame}});
      }
    },
    calls:()=>calls,
    openedWith,
    processingUpdates,
  };
}

test('streaming speech and its final transcript release the mobile idle timer', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  microphone(t);
  const output = [];
  let live;
  let standby = false;
  const asr = createPhoneCapture({
    waveform() {}, phase() {}, mayRecord: () => true,
    getPolicy: () => ({ kind: 'streaming' }),
    openStream(handlers) { live = handlers; return { write: () => true, close() {} }; },
  });
  const runtime = createAiuiAssistantRuntime({ asr, tts: { synthesize() {} } });
  const idle = createVoiceIdleTimer({
    timeoutMs: 100,
    isEligible: () => !standby,
    isBusy: () => runtime.getState().inputPending,
    onIdle() { standby = true; },
  });
  const round = runtime.asr.createRound({ onFinal: result => output.push(result.text) });
  await runtime.asr.start(round);
  live.receive({ type: 'speech-start' });
  idle.renew();
  t.mock.timers.tick(100);
  assert.equal(standby, false);

  live.receive({ type: 'speech-end' });
  assert.equal(runtime.getState().inputPending, true);
  live.receive({ type: 'final', text: '已经说完' });
  t.mock.timers.tick(100);
  assert.deepEqual(output, ['已经说完']);
  assert.equal(standby, true);
  runtime.asr.stop(round);
});

test('wake keeps capture local and promotes the same microphone without duplicate delivery', async t => {
  const mic = microphone(t);
  const recognized = ['普通背景文字', '星河，查一查'];
  const transcribes = [], output = [], state = [];
  let background;
  let live;
  const adapter = createPhoneCapture({ waveform(){}, phase:value=>state.push(value), mayRecord:()=>true,
    getPolicy:()=>({kind:'wake',model:'local-kws-asr',aliases:['星河','小助手']}),
    matchWake:matchWakeWord,
    onWake(_alias, recent) {
      background = recent;
      return {kind:'streaming',fallbackModel:'local-kws-asr'};
    },
    async transcribe(wave, signal, policy) { transcribes.push([wave.length,policy]); return {text:recognized.shift()}; },
    openStream(handlers) { live=handlers; return {write:()=>true,close(){}}; },
  });
  const round = adapter.createRound({onFinal:result=>output.push(result.text)});
  await adapter.start(round);
  mic.frames(0,32);
  await round.queue;
  assert.deepEqual(transcribes,[]);
  mic.frames(.1,7);mic.frames(0,12);
  await round.queue;
  assert.deepEqual(output,[]);assert.equal(live,undefined);
  mic.frames(.1,7);mic.frames(0,12);
  await round.queue;
  assert.deepEqual(output,['查一查']);assert.ok(live);
  assert.deepEqual(background.map(item => item.text),['普通背景文字']);
  assert.ok(background.every(item => Number.isSafeInteger(item.capturedAt)));
  live.receive({type:'ready'});
  mic.frames(.1,7);mic.frames(0,12);
  await round.queue;
  assert.equal(transcribes.length,2);
  assert.ok(transcribes.every(([,policy])=>policy.kind==='wake'));
  live.receive({type:'interim',text:'在吗'});
  live.receive({type:'final',text:'在吗'});
  assert.deepEqual(output,['查一查','在吗']);
  assert.equal(mic.calls(),1);
  assert.ok(state.includes('等待唤醒词'));
  adapter.stop(round);
});

test('before the first valid streaming result, disconnect recognizes the buffered continuation locally', async t => {
  const mic= microphone(t);
  const rows = ['小助手', '本机已接续'];
  const output=[];
  let plugin, fallback=0;
  const adapter=createPhoneCapture({ waveform(){}, phase(){}, mayRecord:()=>true,
    getPolicy:()=>({kind:'wake',model:'local',aliases:['小助手']}),matchWake:matchWakeWord,
    onWake:()=>({kind:'streaming',fallbackWhileChecking:true}),onFallback:()=>fallback++,
    async transcribe(){return {text:rows.shift()};},
    openStream(handlers) {plugin=handlers;return {write:()=>true,close(){}};},
  });
  const round=adapter.createRound({onFinal:result=>output.push(result.text)});
  await adapter.start(round);
  mic.frames(.1,7);mic.frames(0,12);
  await round.queue;
  plugin.receive({type:'ready'});
  mic.frames(.1,7);mic.frames(0,12);
  await round.queue;
  assert.deepEqual(output,[]);
  plugin.error(new Error('disconnect'));
  plugin.receive({type:'final',text:'stale'});
  await round.queue;
  assert.equal(fallback,1);
  assert.deepEqual(output,['本机已接续']);
  assert.equal(mic.calls(),1);
  adapter.stop(round);
});

test('disconnect after a nonempty interim recovers the full sentence from the same microphone exactly once', async t => {
  const mic = microphone(t);
  const output = [], heard = [], recognized = [];
  let live;
  let fallbackCount = 0;
  const adapter = createPhoneCapture({ waveform(){}, phase(){}, mayRecord:()=>true,
    getPolicy:()=>({ kind:'streaming', fallbackModel:'verified-local' }),
    onFallback() { fallbackCount++; },
    async transcribe(wave, _signal, policy) {
      const pcm = new DataView(wave.buffer, wave.byteOffset);
      recognized.push({ policy, first:pcm.getInt16(44, true), lastSpoken:pcm.getInt16(44 + 7 * 1024 * 2, true) });
      return { text:'完整的一句话' };
    },
    openStream(handlers) { live=handlers; return { write:()=>true, close(){} }; },
  });
  const round = adapter.createRound({ onInterim:value=>heard.push(value.text), onFinal:value=>output.push(value.text) });
  await adapter.start(round);
  live.receive({ type:'ready' });
  mic.frames(.1, 4);
  live.receive({ type:'interim', text:'完整的' });
  mic.frames(.2, 2);
  live.end();
  live.receive({ type:'final', text:'延迟到达的云端结果' });
  live.error(new Error('duplicated close'));
  mic.frames(.3, 2);
  mic.frames(0, 10);
  await round.queue;
  assert.deepEqual(heard, ['完整的']);
  assert.deepEqual(recognized, [{ policy:{kind:'utterance',local:true}, first:3277, lastSpoken:9830 }]);
  assert.deepEqual(output, ['完整的一句话']);
  assert.equal(fallbackCount, 1);
  assert.equal(mic.calls(), 1);
  adapter.stop(round);
});

test('48 kHz capture preserves speech buffered during keyword handoff when streaming cannot start', async t => {
  const mic = microphone(t, undefined, 48000);
  const output = [], recognized = [];
  let finishWake;
  const wake = new Promise(resolve => { finishWake = resolve; });
  let fallbacks = 0;
  const adapter = createPhoneCapture({ waveform(){}, phase(){}, mayRecord:()=>true,
    getPolicy:()=>({ kind:'wake', model:'local', aliases:['小助手'] }), matchWake:matchWakeWord,
    onWake:()=>({ kind:'streaming', fallbackModel:'local' }),
    onFallback() { fallbacks++; },
    async transcribe(wave, _signal, policy) {
      if (policy.kind === 'wake') return wake;
      const pcm = new DataView(wave.buffer, wave.byteOffset);
      recognized.push([pcm.getUint32(24, true), pcm.getInt16(44, true)]);
      return { text:'接续指令' };
    },
    openStream() { assert.fail('48 kHz audio cannot go directly to realtime recognition'); },
  });
  const round = adapter.createRound({ onFinal:value=>output.push(value.text) });
  await adapter.start(round);
  t.after(()=>adapter.stop(round));
  mic.frames(.1, 7);
  mic.frames(0, 29);
  mic.frames(.25, 10);
  mic.frames(.1, 85);
  mic.frames(0, 29);
  finishWake({ text:'小助手' });
  await round.queue;
  await round.queue;
  assert.equal(fallbacks, 1);
  assert.deepEqual(recognized, [[16000, 8192]]);
  assert.deepEqual(output, ['接续指令']);
  assert.equal(mic.calls(), 1);
});

test('slow text-based wake preserves the first command past the fast keyword replay window', async t => {
  const mic = microphone(t);
  const output = [];
  let completeWake, live, firstSample;
  const wake = new Promise(resolve => { completeWake = resolve; });
  const adapter = createPhoneCapture({ waveform(){}, phase(){}, mayRecord:()=>true,
    getPolicy:()=>({ kind:'wake', model:'local', aliases:['小助手'] }), matchWake:matchWakeWord,
    onWake:()=>({ kind:'streaming', fallbackModel:'local' }),
    openStream(handlers) { live=handlers; return { write:()=>true, close(){} }; },
    async transcribe(wave, _signal, policy) {
      if (policy.kind === 'wake') return wake;
      firstSample = new DataView(wave.buffer, wave.byteOffset).getInt16(44, true);
      return { text:'本地保留首句' };
    },
  });
  const round = adapter.createRound({ onFinal:value=>output.push(value.text) });
  await adapter.start(round);
  t.after(()=>adapter.stop(round));
  mic.frames(.1, 7);
  mic.frames(0, 10);
  mic.frames(.25, 12);
  mic.frames(.15, 10);
  mic.frames(0, 90);
  completeWake({ text:'小助手' });
  await round.queue;
  live.error(new Error('disconnect'));
  await round.queue;
  assert.equal(firstSample, 8192);
  assert.deepEqual(output, ['本地保留首句']);
  assert.equal(mic.calls(), 1);
});

test('a timed final acknowledges only its audio, even if the next words are already buffered', async t => {
  const mic = microphone(t);
  const output = [], recognized = [];
  let live;
  const adapter = createPhoneCapture({ waveform(){}, phase(){}, mayRecord:()=>true,
    getPolicy:()=>({ kind:'streaming', fallbackModel:'verified-local' }),
    async transcribe(wave) {
      const pcm = new DataView(wave.buffer, wave.byteOffset);
      const firstAudible = Array.from({ length:(wave.length - 44) / 2048 }, (_, index)=>pcm.getInt16(44 + index * 2048, true)).find(Boolean);
      recognized.push(firstAudible);
      return { text:'补齐下一句话' };
    },
    openStream(handlers) { live=handlers; return { write:()=>true, close(){} }; },
  });
  const round = adapter.createRound({ onFinal:value=>output.push(value.text) });
  await adapter.start(round);
  mic.frames(.1, 7);
  mic.frames(0, 4);
  mic.frames(.25, 4); // Matches a new sentence for the remote provider, inside one local VAD segment.
  live.receive({ type:'final', text:'已经发过的第一句', endSample:7 * 1024 });
  live.receive({ type:'interim', text:'下一句' });
  mic.frames(0, 10);
  live.error(new Error('disconnect'));
  await round.queue;
  assert.deepEqual(recognized, [8192]);
  assert.deepEqual(output, ['已经发过的第一句', '补齐下一句话']);
  assert.equal(mic.calls(), 1);
  adapter.stop(round);
});

test('timed recognition after keyword replay uses the beginning of the replay as stream origin', async t => {
  const mic = microphone(t);
  const output = [];
  let completeWake, live, replayed = 0, recovered;
  const wake = new Promise(resolve => { completeWake = resolve; });
  const adapter = createPhoneCapture({ waveform(){}, phase(){}, mayRecord:()=>true,
    getPolicy:()=>({ kind:'wake', model:'local', aliases:['星河'] }), matchWake:matchWakeWord,
    onWake:()=>({ kind:'streaming', fallbackModel:'local' }),
    async transcribe(wave) {
      if (!live) return wake;
      const pcm = new DataView(wave.buffer, wave.byteOffset);
      recovered = pcm.getInt16(44 + 4 * 2048, true);
      return { text:'下一句' };
    },
    openStream(handlers) {
      live = handlers;
      return { write() { replayed++; return true; }, close(){} };
    },
  });
  const round = adapter.createRound({ onFinal:value=>output.push(value.text) });
  await adapter.start(round);
  mic.frames(.1, 7);
  mic.frames(0, 10);
  mic.frames(.1, 4);
  mic.frames(0, 4);
  mic.frames(.2, 4);
  completeWake({ text:'星河' });
  await round.queue;
  assert.equal(replayed, 12);
  live.receive({ type:'final', text:'已经提交', endSample:4 * 1024 });
  live.receive({ type:'final', text:'迟到重复', endSample:4 * 1024 });
  live.error(new Error('disconnect'));
  mic.frames(0, 10);
  await round.queue;
  assert.equal(recovered, 6553);
  assert.deepEqual(output, ['已经提交', '下一句']);
  assert.equal(mic.calls(), 1);
  adapter.stop(round);
});

test('Android edge wake keeps standby audio on-device and starts streaming from the exact keyword boundary', async t => {
  const mic = microphone(t);
  const pcm = [], events = [];
  let edge;
  let laneClosed = 0;
  const kws = { model:'fixture-model', keywords:'y è y ǔ @rabi-0/N AY1 T R EY1 N @rabi-1', tokensSha256:'hash' };
  const adapter = createPhoneCapture({ waveform(){}, phase(){}, mayRecord:()=>true,
    getPolicy:()=>({ kind:'wake', aliases:['星河','star river'], kws }),
    openWake(config, aliasCount, handlers) {
      assert.equal(config, kws);
      assert.equal(aliasCount, 2);
      edge = handlers;
      return { write:(_frame, after)=>{ events.push(after); return true; }, close(){ laneClosed++; } };
    },
    onWake(alias, recent) {
      assert.equal(alias, 'star river');
      assert.deepEqual(recent, []);
      return { kind:'streaming' };
    },
    async transcribe() { assert.fail('standby audio must not reach the PC without opt-in'); },
    openStream() { return { write:frame=>{ pcm.push(frame); return true; }, close(){} }; },
  });
  const round = adapter.createRound({});
  await adapter.start(round);
  edge.ready();
  mic.frames(.1, 2);
  mic.frames(.2, 2);
  assert.deepEqual(events, [1024, 2048, 3072, 4096]);
  assert.deepEqual(pcm, []);
  edge.hit({ aliasIndex:1, utteranceStartSample:0, replayFromSample:2148 });
  assert.deepEqual(pcm.map(frame=>frame.length), [924, 1024]);
  assert.ok(pcm.every(frame => frame[0] === Math.fround(.2)));
  edge.hit({ aliasIndex:1, utteranceStartSample:0, replayFromSample:2148 });
  assert.equal(pcm.length, 2);
  assert.equal(laneClosed, 1);
  assert.equal(mic.calls(), 1);
  adapter.stop(round);
});

test('explicit standby transcription populates context without racing ahead of the local wake detector', async t => {
  const mic = microphone(t);
  let edge;
  let promoted = false;
  const adapter = createPhoneCapture({ waveform(){}, phase(){}, mayRecord:()=>true,
    getPolicy:()=>({ kind:'wake', model:'verified-local', aliases:['星河'], kws:{} }), matchWake:matchWakeWord,
    openWake(_config, _count, handlers) { edge = handlers; return { write:()=>true, close(){} }; },
    async transcribe() { return { text: '听起来像星河的背景内容' }; },
    onWake(_alias, recent) {
      assert.deepEqual(recent.map(item=>item.text), ['听起来像星河的背景内容']);
      promoted = true;
      return { kind:'streaming' };
    },
    openStream() { return { write:()=>true, close(){} }; },
  });
  const round = adapter.createRound({});
  await adapter.start(round);
  mic.frames(.1, 7);
  mic.frames(0, 10);
  await round.queue;
  assert.equal(promoted, false);
  mic.frames(.2, 4);
  edge.hit({ aliasIndex:0, utteranceStartSample:17 * 1024, replayFromSample:18 * 1024 + 80 });
  assert.equal(promoted, true);
  adapter.stop(round);
});

test('edge wake keeps raw capture through the first final and switches processing on the same track', async t => {
  const mic = microphone(t);
  const keyword = {echoCancellation:false, noiseSuppression:false, autoGainControl:false};
  const realtime = {echoCancellation:true, noiseSuppression:true, autoGainControl:true};
  const wake = {kind:'wake', aliases:['星河'], kws:{}};
  const active = {kind:'streaming'};
  const finals = [];
  let edge, stream;
  const adapter = createPhoneCapture({ waveform(){}, phase(){}, mayRecord:()=>true,
    getPolicy:()=>wake, onWake:()=>active,
    openWake(_config, _count, handlers) { edge = handlers; return {write:()=>true,close(){}}; },
    openStream(handlers) { stream = handlers; return {write:()=>true,close(){}}; },
  });
  const round = adapter.createRound({onFinal:value=>finals.push(value.text)});
  await adapter.start(round);
  assert.deepEqual(mic.openedWith,[keyword]);
  mic.frames(.1,3);
  edge.hit({aliasIndex:0,utteranceStartSample:0,replayFromSample:1600});
  stream.receive({type:'interim',text:'查'});
  await adapter.beforePlayback();
  assert.deepEqual(mic.processingUpdates,[]);
  stream.receive({type:'final',text:'查天气'});
  await adapter.beforePlayback();
  assert.deepEqual(mic.processingUpdates,[realtime]);
  assert.deepEqual(finals,['查天气']);
  adapter.setPolicy(wake);
  await adapter.beforePlayback();
  assert.deepEqual(mic.processingUpdates,[realtime,keyword]);
  adapter.setPolicy(active);
  await adapter.beforePlayback();
  assert.deepEqual(mic.processingUpdates,[realtime,keyword,realtime]);
  assert.equal(mic.calls(),1);
  adapter.stop(round);
});

test('unsupported track updates leave manual voice and finalized wake audio usable', async t => {
  const mic = microphone(t, async () => { throw new Error('Track update unsupported'); });
  let recognized = 0;
  const adapter = createPhoneCapture({ waveform(){}, phase(){}, mayRecord:()=>true,
    getPolicy:()=>({kind:'utterance'}),
    openWake() { return {write:()=>true,close(){}}; },
    async transcribe() { return {text:'已完成'}; },
  });
  const round = adapter.createRound({onFinal:()=>recognized++});
  await adapter.start(round);
  assert.equal(mic.openedWith[0].echoCancellation,true);
  adapter.setPolicy({kind:'wake',kws:{},aliases:['星河']});
  await adapter.beforePlayback();
  adapter.setPolicy({kind:'utterance'});
  await adapter.beforePlayback();
  mic.frames(.1,7);
  mic.frames(0,10);
  await round.queue;
  assert.equal(recognized,1);
  assert.equal(mic.calls(),1);
  adapter.stop(round);
});

for (const delivery of ['streaming-buffered', 'streaming-live', 'utterance']) {
  const kind = delivery === 'utterance' ? 'utterance' : 'streaming';
  const livePrefix = delivery === 'streaming-live';
  test('fast keyword wake preserves the low command prefix in local PCM (' + delivery + ')', async t => {
    const mic = microphone(t);
    const finals = [], localPcm = [];
    let edge, stream;
    let fallbackCount = 0;
    const adapter = createPhoneCapture({ waveform(){}, phase(){}, mayRecord:()=>true,
      getPolicy:()=>({ kind:'wake', aliases:['小助手'], kws:{} }),
      onWake:()=>kind === 'streaming' ? { kind, fallbackModel:'verified-local' } : { kind, local:true },
      openWake(_config, _count, handlers) {
        edge = handlers;
        return { write:()=>true, close(){} };
      },
      openStream(handlers) {
        stream = handlers;
        return { write:()=>true, close(){} };
      },
      onFallback() { fallbackCount++; },
      async transcribe(wave, _signal, policy) {
        assert.deepEqual(policy, { kind:'utterance', local:true });
        const pcm = Buffer.from(wave);
        assert.equal(pcm.toString('ascii', 0, 4), 'RIFF');
        assert.equal(pcm.readUInt32LE(24), 16_000);
        assert.equal(pcm.readUInt32LE(40), pcm.length - 44);
        localPcm.push(Array.from({ length:(pcm.length - 44) / 2 }, (_, index) => pcm.readInt16LE(44 + index * 2)));
        return { text:'完整的低声指令' };
      },
    });
    const round = adapter.createRound({ onFinal:result=>finals.push(result.text) });
    await adapter.start(round);
    mic.frames(.04, 15);
    mic.frames(.006, 1);
    mic.frames(.013, livePrefix ? 3 : 7);
    if (!livePrefix) mic.frames(.1, 1);
    const wake = { aliasIndex:0, utteranceStartSample:10_912, replayFromSample:16_032 };
    edge.hit(wake);
    edge.hit(wake);
    if (stream) {
      stream.receive({ type:'interim', text:'指令' });
      if (livePrefix) mic.frames(.013, 2);
      stream.error(new Error('offline'));
      stream.receive({ type:'final', text:'迟到的返回' });
      stream.end();
    }
    if (livePrefix) {
      mic.frames(.013, 2);
      mic.frames(.1, 1);
    }
    mic.frames(.24, 2);
    mic.frames(0, 10);
    await round.queue;
    assert.equal(localPcm.length, 1);
    assert.equal(localPcm[0][0], 197, 'first WAV sample must be from the original replay offset');
    assert.deepEqual(localPcm[0].slice(0, 10_592), [
      ...Array(352).fill(197),
      ...Array(7_168).fill(426),
      ...Array(1_024).fill(3_277),
      ...Array(2_048).fill(7_864),
    ]);
    assert.deepEqual(finals, ['完整的低声指令']);
    assert.equal(fallbackCount, stream ? 1 : 0);
    assert.equal(mic.calls(), 1);
    adapter.stop(round);
  });
}

test('fast keyword wake bounds quiet audio and keeps the ordinary gate', async t => {
  const mic = microphone(t);
  const localPcm = [];
  let edge, speechStarts = 0;
  const adapter = createPhoneCapture({ waveform(){}, phase(){}, mayRecord:()=>true,
    getPolicy:()=>({ kind:'wake', aliases:['小助手'], kws:{} }),
    openWake(_config, _count, handlers) {
      edge = handlers;
      return { write:()=>true, close(){} };
    },
    onWake:()=>({ kind:'utterance', local:true }),
    async transcribe(wave) {
      const pcm = Buffer.from(wave);
      localPcm.push({ samples:pcm.readUInt32LE(40) / 2, first:pcm.readInt16LE(44) });
      return { text:'完成' };
    },
  });
  const round = adapter.createRound({ onSpeechStart(){ speechStarts++; } });
  await adapter.start(round);
  mic.frames(.018, 2);
  edge.hit({ aliasIndex:0, utteranceStartSample:0, replayFromSample:900 });
  mic.frames(.018, 90);
  await round.queue;
  assert.equal(speechStarts, 0);
  assert.deepEqual(localPcm, []);
  mic.frames(.2, 1);
  mic.frames(0, 10);
  await round.queue;
  assert.equal(speechStarts, 1);
  assert.deepEqual(localPcm, [{ samples:64_000 + 11 * 1_024, first:590 }]);
  mic.frames(.013, 8);
  mic.frames(.2, 1);
  mic.frames(0, 10);
  await round.queue;
  assert.deepEqual(localPcm[1], { samples:15 * 1_024, first:426 });
  adapter.stop(round);
});

test('a cloud final immediately restores the usual short pre-roll after a fast wake', async t => {
  const mic = microphone(t);
  const localPcm = [], finals = [];
  let edge, stream;
  const adapter = createPhoneCapture({ waveform(){}, phase(){}, mayRecord:()=>true,
    getPolicy:()=>({ kind:'wake', aliases:['小助手'], kws:{} }),
    openWake(_config, _count, handlers) {
      edge = handlers;
      return { write:()=>true, close(){} };
    },
    onWake:()=>({ kind:'streaming', fallbackModel:'verified-local' }),
    openStream(handlers) { stream=handlers; return { write:()=>true, close(){} }; },
    async transcribe(wave) {
      const pcm = Buffer.from(wave);
      localPcm.push({ samples:pcm.readUInt32LE(40) / 2, first:pcm.readInt16LE(44) });
      return { text:'第二句' };
    },
  });
  const round = adapter.createRound({ onFinal:result=>finals.push(result.text) });
  await adapter.start(round);
  mic.frames(.012, 2);
  edge.hit({ aliasIndex:0, utteranceStartSample:0, replayFromSample:900 });
  mic.frames(.018, 15);
  stream.receive({ type:'final', text:'第一句', endSample:1_024 });
  mic.frames(.2, 1);
  stream.end();
  mic.frames(0, 10);
  await round.queue;
  assert.deepEqual(localPcm, [{ samples:15 * 1_024, first:590 }]);
  assert.deepEqual(finals, ['第一句', '第二句']);
  adapter.stop(round);
});
