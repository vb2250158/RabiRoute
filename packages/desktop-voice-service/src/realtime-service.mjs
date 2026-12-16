import {randomUUID} from 'node:crypto';
import {createAiuiAssistantRuntime} from '@rabilink/assistant-runtime/aiui';
import {openSpeechSocket} from './speech-socket.mjs';

const outputRate = 24000;
const maxTranscript = 64000;

// Both the recorder and RabiSpeech leases supply mono 16 kHz little-endian PCM.
// Carry the fractional position over chunk boundaries, including odd sample counts.
export function toRealtimePcm() {
  let previous, phase = 0, low;
  return bytes => {
    if (low !== undefined) bytes = Buffer.concat([Buffer.from([low]), bytes]);
    low = bytes.length % 2 ? bytes.at(-1) : undefined;
    const result = Buffer.allocUnsafe(Math.ceil(bytes.length * 1.5) + 4);
    let offset = 0;
    for (let i = 1; i < bytes.length; i += 2) {
      const sample = (bytes[i] << 24 | bytes[i - 1] << 16) >> 16;
      if (previous === undefined) previous = sample;
      for (; phase < 3; phase += 2) {
        result.writeInt16LE(Math.round(previous + (sample - previous) * phase / 3), offset);
        offset += 2;
      }
      phase -= 3;
      previous = sample;
    }
    return result.subarray(0, offset);
  };
}

function updateSession(config) {
  const format = {type:'audio/pcm',rate:outputRate};
  return {type:'session.update',session:{
    type:'realtime',instructions:config.instructions,output_modalities:['audio'],
    audio:{
      input:{format,turn_detection:{type:'server_vad',create_response:true,
        interrupt_response:config.interrupt,silence_duration_ms:config.silenceMs},
        ...(config.transcription ? {transcription:{model:config.transcription}} : {})},
      output:{format,voice:config.voice},
    },
  }};
}

// The host leases one recorder and one stream player. Only the provider generates
// speech. Transcripts update this role's history and are never sent to the text loop.
export async function openRealtimeServices({device,createRecording,config,signal,outputEnabled,
    onRecord,onPresentation,onError,onActivity,connect = openSpeechSocket}) {
  const url = new URL(config.endpoint);
  url.searchParams.set('model',config.model);
  const cleanups = new Set();
  const dead = () => disposed || signal.aborted;
  let disposed = false, round, muted = !outputEnabled, last;
  const status = {inputPending:false,outputActive:false,outputQueued:0};
  const changed = patch => {
    Object.assign(status,patch);
    if (!dead()) onPresentation?.({...status});
  };
  const valid = lease => !dead() && lease === round && !lease.stopped;
  function send(lease,message) {
    if (!valid(lease)||lease.failed) return;
    return lease.socket.send(JSON.stringify(message)).catch(lease.fail);
  }
  function track(work) {
    cleanups.add(work);
    work.then(()=>cleanups.delete(work),error=>{onError(error);cleanups.delete(work)});
    return work;
  }
  function record(item,role,status) {
    if (!dead()) onRecord({id:item.id,role,text:item.text,status,source:'speech'});
  }
  function releaseOutput(item,stop) {
    if (item.release) return item.release;
    if (last === item) {
      last = null;
      changed({outputActive:false,outputQueued:0});
    }
    item.release = track((async()=>{
      const player = await item.player?.catch(()=>null);
      if (!player) return;
      try { if (stop) await player.stop(); }
      finally { await player.destroy(); }
    })());
    item.release.then(item.drained.resolve,item.drained.reject);
    return item.release;
  }
  function interrupt(reason) {
    const item = last;
    if (!item) return false;
    item.ignored = true;
    if (reason !== 'speech' && !item.done)
      send(item.lease,{type:'response.cancel',response_id:item.response});
    if (item.item && item.total > item.heard) {
      send(item.lease,{type:'conversation.item.truncate',item_id:item.item,content_index:item.index,
        audio_end_ms:Math.floor(item.heard * 1000 / outputRate)});
    }
    if (item.text) record(item,'assistant','interrupted');
    void releaseOutput(item,true);
    return true;
  }
  async function output(item,event) {
    if (item.ignored || muted || item.done) return;
    if (typeof event.delta !== 'string') throw Error('ASSISTANT_REALTIME_RESPONSE_INVALID');
    const pcm = Buffer.from(event.delta,'base64');
    if (!pcm.length || pcm.length % 2) throw Error('ASSISTANT_REALTIME_RESPONSE_INVALID');
    item.item = event.item_id;
    item.index = event.content_index ?? 0;
    item.total += pcm.length / 2;
    if (!item.player) {
      changed({outputQueued:1});
      item.player = device.createStreamPlayer({sampleRate:outputRate});
      const player = await item.player;
      if (last !== item || !valid(item.lease)) return;
      player.events.addEventListener('progress',evt=>{
        if (last === item && Number.isFinite(evt.seconds))
          item.heard = Math.min(item.total,Math.max(0,Math.floor(evt.seconds * outputRate)));
      });
      player.events.addEventListener('error',()=>{if(last===item)item.lease.fail(Error('SPEECH_PLAYBACK_FAILED'))});
      player.events.addEventListener('ended',()=>{if(last===item)void releaseOutput(item,false)});
      await player.play();
      if (last===item) changed({outputActive:true,outputQueued:0});
    }
    const player = await item.player;
    if (last===item && valid(item.lease)) await player.append(pcm);
  }
  const asr = {
    createRound(handlers) {
      return {handlers,abort:new AbortController(),users:new Map(),ready:Promise.withResolvers()};
    },
    async start(lease) {
      if (dead()) throw Error('RESIDENT_START_EXPIRED');
      round = lease;
      const {ready} = lease;
      void ready.promise.catch(()=>{});
      lease.fail = error => {
        if (!valid(lease) || lease.failed) return;
        lease.failed = true;
        ready.reject(error);
        if (lease.started) lease.handlers.onError(error);
      };
      const input = id => {
        if (typeof id !== 'string' || !id) throw Error('ASSISTANT_REALTIME_RESPONSE_INVALID');
        if (!lease.users.has(id)) {
          if (lease.users.size >= 64) lease.users.delete(lease.users.keys().next().value);
          lease.users.set(id,{id:randomUUID(),text:''});
        }
        return lease.users.get(id);
      };
      async function receive(bytes) {
        if (!valid(lease) || lease.failed) return;
        let event;
        try { event = JSON.parse(bytes.toString('utf8')); }
        catch { throw Error('ASSISTANT_REALTIME_RESPONSE_INVALID'); }
        if (!event || typeof event.type !== 'string') throw Error('ASSISTANT_REALTIME_RESPONSE_INVALID');
        switch (event.type) {
          case 'error': {
            // A stop racing the provider's response.done can already be satisfied.
            if (event.error?.code === 'response_cancel_not_active') return;
            throw Error('ASSISTANT_REALTIME_REJECTED');
          }
          case 'session.updated':
            ready.resolve();return;
          case 'input_audio_buffer.speech_started':
            if (config.interrupt) interrupt('speech');
            changed({inputPending:true});onActivity?.(false);return;
          case 'input_audio_buffer.speech_stopped':
            changed({inputPending:false});return;
          case 'input_audio_buffer.committed': {
            onActivity?.(true);
            const user = input(event.item_id);
            if (!user.complete) {
              user.text = '语音消息';
              record(user,'user',config.transcription?'generating':'completed');
            }
            return;
          }
          case 'conversation.item.input_audio_transcription.completed':
          case 'conversation.item.input_audio_transcription.failed': {
            const user = input(event.item_id);
            user.complete = true;
            user.text = String(event.transcript || '语音消息').slice(0,maxTranscript);
            record(user,'user','completed');
            onPresentation?.({role:'user',text:user.text,id:user.id});
            return;
          }
          case 'response.created': {
            if (!event.response?.id) throw Error('ASSISTANT_REALTIME_RESPONSE_INVALID');
            if (last) {
              // With interruptions off, a completed response may still be playing
              // locally when the provider starts the next one. Preserve that tail.
              if(config.interrupt) interrupt('speech');
              else if(last.done) await last.drained.promise;
              else throw Error('ASSISTANT_REALTIME_RESPONSE_INVALID');
            }
            if(!valid(lease))return;
            const drained=Promise.withResolvers();
            void drained.promise.catch(()=>{});
            last = {lease,id:randomUUID(),response:event.response.id,total:0,heard:0,text:'',drained};
            changed({outputQueued:1});
            return;
          }
        }
        const item = last;
        if (!item || item.lease !== lease || item.ignored ||
            item.response !== (event.response_id ?? event.response?.id)) return;
        if (event.type === 'response.output_audio.delta') return output(item,event);
        if (event.type === 'response.output_audio_transcript.delta' || event.type === 'response.output_audio_transcript.done') {
          item.text = String(event.transcript ?? item.text + (event.delta || '')).slice(0,maxTranscript);
          record(item,'assistant','generating');
          onPresentation?.({role:'assistant',id:item.id,text:item.text});
        }
        if (event.type === 'response.done') {
          item.done = true;
          const complete = event.response?.status === 'completed';
          if (item.text) record(item,'assistant',complete?'completed':'interrupted');
          onActivity?.(true);
          if (event.response?.status === 'failed') throw Error('ASSISTANT_REALTIME_REJECTED');
          if (!item.player || !complete) void releaseOutput(item,true);
          else await (await item.player).finish();
        }
      }
      const lifecycle = AbortSignal.any([signal,lease.abort.signal]);
      const cancel = () => ready.reject(Error('RESIDENT_START_EXPIRED'));
      lifecycle.addEventListener('abort',cancel,{once:true});
      let timeout;
      try {
        lease.socket = await connect({endpoint:url.href,headers:{Authorization:'Bearer '+config.key},textFrames:true,
          signal:lifecycle,onMessage:receive,onError:lease.fail});
        lifecycle.throwIfAborted();
        timeout = setTimeout(()=>ready.reject(Error('ASSISTANT_REALTIME_TIMEOUT')),12000);
        await send(lease,updateSession(config));
        await ready.promise;
        lifecycle.throwIfAborted();
        if (lease.failed) throw Error('ASSISTANT_REALTIME_REJECTED');
        lease.recording = createRecording ? createRecording() : device.createRecording();
        const convert = toRealtimePcm();
        await lease.recording.start(lease.fail,{onPcm(bytes) {
          if (!valid(lease) || lease.failed) return;
          const pcm = convert(bytes);
          if (pcm.length) return send(lease,{type:'input_audio_buffer.append',audio:pcm.toString('base64')});
        }});
        lifecycle.throwIfAborted();
        if (lease.failed) throw Error('ASSISTANT_REALTIME_REJECTED');
        lease.started = true;
        lease.handlers.onStart();
      } finally {
        clearTimeout(timeout);
        lifecycle.removeEventListener('abort',cancel);
      }
    },
    stop(lease) {
      if (lease.stopped) return lease.stopped;
      if (round===lease) {
        round = undefined;
        if (last) interrupt('stop');
        changed({inputPending:false,outputActive:false,outputQueued:0});
      }
      lease.abort.abort();
      lease.stopped = track(Promise.all([lease.recording?.dispose(),lease.socket?.close()]));
      return lease.stopped;
    },
  };
  const runtime = createAiuiAssistantRuntime({asr,tts:{synthesize(){throw Error('ASSISTANT_REALTIME_VOICE_ONLY')}},onCleanupError:onError});
  return {runtime, status, interrupt,
    setOutputEnabled(value){muted=!value;if(muted)interrupt('mute')},
    async dispose(){
      if (disposed) return;
      disposed = true;
      runtime.dispose();
      if (round) asr.stop(round);
      try {await Promise.all([...cleanups]);} finally {await device.close();}
    },
  };
}
