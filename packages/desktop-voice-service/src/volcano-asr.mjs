import { encodeAsr, decodeFrame } from './volcano-codec.mjs';
import { openSpeechSocket } from './speech-socket.mjs';
import { encodeVolcanoAsrRequest } from './speech-catalog.mjs';
import {safeSpeechDetails} from './speech-details.mjs';

/** Real-time 16k mono PCM input. Local onset reports capture activity only. */
export function createVolcanoAsr({ createRecording, settings, connection, recognitionContext=()=>[], connect = openSpeechSocket }) {
  const rounds = new WeakMap();
  const stop = state => {
    if (!state) return Promise.resolve();
    if (state.disposal) return state.disposal;
    state.closed = true; state.abort.abort(); clearTimeout(state.silenceTimer); clearTimeout(state.backlogTimer);
    state.disposal = (async () => { await Promise.all([state.recording.dispose(), state.socket?.close()]); await state.chain; })();
    return state.disposal;
  };
  return {
    createRound(handlers) {
      const round = {}, state = { handlers, recording: createRecording(), closed: false, abort: new AbortController(), chain: Promise.resolve(), pendingBytes: 0, sentSamples: 0, pcm: Buffer.alloc(0), speaking: false, committedEnd: -1, interim: '' };
      rounds.set(round, state); return round;
    },
    async start(round) {
      const state = rounds.get(round);
      if (!state || state.closed) throw Error('DESKTOP_ASR_ROUND_INVALID');
      const fail = error => { if (!state.closed) { state.handlers.onError?.(error); void stop(state).catch(() => {}); } };
      const pendingLimit = 16000 * 2 * 5;
      const checkBacklog = () => {
        if (state.closed || state.pendingBytes <= pendingLimit) {
          clearTimeout(state.backlogTimer); state.backlogTimer = undefined;
        } else if (state.backlogTimer === undefined) {
          // A single IPC burst is queued synchronously. Give actual send callbacks
          // time to drain it before classifying sustained pressure as a failure.
          state.backlogTimer = setTimeout(() => {
            state.backlogTimer = undefined;
            if (!state.closed && state.pendingBytes > pendingLimit) fail(Error('SPEECH_SEND_BACKLOG'));
          }, 500);
        }
      };
      try {
        const config = settings(), options = await connection();
        state.abort.signal.throwIfAborted();
        state.socket = await connect({ ...options, signal: state.abort.signal, onError: fail,
          onMessage(bytes) {
            if (state.closed) return;
            const frame = decodeFrame(bytes), result = frame.data?.result;
            if (result) {
              const utterances = result.utterances || [];
              for (const item of utterances) {
                if (item.definite === true && typeof item.text === 'string' && item.text.trim() && Number.isFinite(item.end_time) && item.end_time > state.committedEnd) {
                  state.committedEnd = item.end_time;
                  const endSample = item.end_time * 16; // Volcano reports milliseconds on a 16 kHz PCM timeline.
                  state.handlers.onFinal?.({ text: item.text, additions: item.additions, startTime:item.start_time,endTime:item.end_time,
                    ...(Number.isSafeInteger(endSample) && endSample > 0 && endSample <= state.sentSamples ? {endSample} : {}),
                    providerDetails:safeSpeechDetails({request:state.request,result:{...item,additions:{...result.additions,...item.additions}}}) });
                }
              }
              const partial = utterances.filter(item => item.definite !== true).map(item => item.text || '').join('');
              if (partial && partial !== state.interim) state.handlers.onInterim?.({ text: partial });
              state.interim = partial;
            }
            if (frame.last) { state.handlers.onEnd?.(); void stop(state).catch(fail); }
          },
        });
        if (state.closed) { await state.socket.close(); return; }
        state.request=encodeVolcanoAsrRequest(config,config.asrUseContext===false?{}:{context:recognitionContext()});
        await state.socket.send(encodeAsr({ user: { uid: 'desktop-assistant' }, audio: { format: 'pcm', codec: 'raw', rate: 16000, bits: 16, channel: 1 },request:state.request }));
        let started = false, startupPeak = 0;
        const observeLevel = level => {
          if (state.closed || state.inputFinished) return;
          if (!started) { startupPeak = Math.max(startupPeak, level); return; }
          if (level >= config.silenceThreshold) {
            clearTimeout(state.silenceTimer); state.silenceTimer = undefined;
            if (!state.speaking) { state.speaking = true; state.handlers.onSpeechStart?.(); }
          } else if (state.speaking && state.silenceTimer === undefined) {
            state.silenceTimer = setTimeout(() => {
              state.silenceTimer = undefined;
              state.speaking = false; state.handlers.onSpeechEnd?.();
            }, config.silenceDurationMs);
          }
        };
        await state.recording.start(fail, { onLevel: observeLevel, onPcm(bytes) {
          if (state.closed || state.inputFinished) return;
          state.pcm = Buffer.concat([state.pcm, bytes]);
          // Two 64ms capture chunks form one 128ms protocol frame.
          while (state.pcm.length >= 4096) {
            const chunk = state.pcm.subarray(0, 4096); state.pcm = state.pcm.subarray(4096);
            // IPC may deliver several seconds of captured PCM in one tick after
            // startup or a scheduling delay. Bound queued audio duration, not
            // callback count; ordinary batches must drain without losing words.
            state.pendingBytes += chunk.length;
            checkBacklog();
            state.chain = state.chain.then(() => {
              if (state.closed) return;
              state.sentSamples += chunk.length / 2;
              return state.socket.send(encodeAsr(chunk, { audio: true }));
            }).catch(fail).finally(() => { state.pendingBytes -= chunk.length; checkBacklog(); });
          }
        } });
        if (state.closed) return;
        state.handlers.onStart?.();
        started = true; observeLevel(startupPeak);
      } catch (error) { await stop(state); throw error; }
    },
    async finish(round) {
      const state=rounds.get(round);if(!state||state.closed||state.inputFinished)return;
      state.inputFinished=true;clearTimeout(state.silenceTimer);await state.chain;
      if(!state.closed){
        state.sentSamples += state.pcm.length / 2;
        await state.socket.send(encodeAsr(state.pcm,{audio:true,last:true}));
      }
    },
    stop(round) { return stop(rounds.get(round)); },
  };
}
