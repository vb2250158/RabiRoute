import { setTimeout as delay } from 'node:timers/promises';

const sampleRate = 16_000;
const maxBytes = sampleRate * 2 * 35;
const preRollBytes = sampleRate * 2 * 2;
const replayUnavailable = 'ASSISTANT_CAPTURE_REPLAY_UNAVAILABLE';
const captureBusy = 'ASSISTANT_CAPTURE_UNAVAILABLE';
const captureConflicts = new Set([captureBusy, 'ASSISTANT_CAPTURE_CURSOR_EXPIRED', 'ASSISTANT_CAPTURE_LOCAL_MICROPHONE_REQUIRED']);

function pcmWave(data) {
  const header = Buffer.alloc(44);
  header.write('RIFF', 0); header.writeUInt32LE(36 + data.length, 4);
  header.write('WAVEfmt ', 8); header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20); header.writeUInt16LE(1, 22);
  header.writeUInt32LE(sampleRate, 24); header.writeUInt32LE(sampleRate * 2, 28);
  header.writeUInt16LE(2, 32); header.writeUInt16LE(16, 34);
  header.write('data', 36); header.writeUInt32LE(data.length, 40);
  return Buffer.concat([header, data]);
}

function rms(bytes) {
  let sum = 0;
  for (let i = 0; i < bytes.length; i += 2) {
    const sample = bytes.readInt16LE(i) / 32768;
    sum += sample * sample;
  }
  return Math.sqrt(sum / (bytes.length / 2));
}

async function captureConflict(response) {
  const chunks = [];
  let size = 0;
  try {
    for await (const chunk of response) {
      size += chunk.length;
      if (size > 1024) return replayUnavailable;
      chunks.push(chunk);
    }
    const { detail } = JSON.parse(Buffer.concat(chunks, size).toString('utf8'));
    if (captureConflicts.has(detail)) return detail;
  } catch { /* The capture service did not return a recognized conflict. */ }
  return replayUnavailable;
}

async function openRecording(open, signal, cursor) {
  let retryDelay = 100;
  for (;;) {
    signal.throwIfAborted();
    const response = await open(signal, cursor);
    if (response.statusCode !== 409) return response;
    const code = await captureConflict(response);
    response.destroy();
    signal.throwIfAborted();
    if (code !== captureBusy || retryDelay > 200) throw Error(code);
    // The retired stream can still hold its reader slot while closing on the speech worker.
    await delay(retryDelay, undefined, { signal });
    retryDelay *= 2;
  }
}

/** The service keeps capturing while this borrower opens, reads or closes. */
export function createResidentRecording(open, cursor, { onLevel = () => {} } = {}) {
  const abort = new AbortController();
  let response, reader, starting, lastLevel = 0, observedPeak = 0;
  let speaking = false, first = true, buffered = 0, chunks = [];
  let odd = Buffer.alloc(0), origin, receivedSamples = 0;
  const take = () => {
    const audio = pcmWave(Buffer.concat(chunks, buffered));
    speaking = false; first = false; chunks = []; buffered = 0;
    return audio;
  };
  return {
    async start(onError, { onPcm, onLevel: onCaptureLevel } = {}) {
      if (starting) throw Error('ASSISTANT_CAPTURE_ALREADY_STARTED');
      abort.signal.throwIfAborted();
      starting = openRecording(open, abort.signal, cursor);
      response = await starting;
      if (abort.signal.aborted) {
        response.destroy();
        abort.signal.throwIfAborted();
      }
      if (response.statusCode !== 200 || response.headers['content-type'] !== 'application/octet-stream'
        || Number(response.headers['x-rabispeech-sample-rate']) !== sampleRate
        || (cursor && (response.headers['x-rabispeech-capture-id'] !== cursor.captureId
          || Number(response.headers['x-rabispeech-start-sample']) !== cursor.sample))) {
        response.destroy();
        throw Error(replayUnavailable);
      }
      const captureId = response.headers['x-rabispeech-capture-id'];
      const start = response.headers['x-rabispeech-start-sample'];
      const startSample = typeof start === 'string' && /^\d+$/.test(start) ? Number(start) : NaN;
      if (typeof captureId === 'string' && /^[a-f0-9]{32}$/.test(captureId) && Number.isSafeInteger(startSample)) {
        origin = {captureId, sample: startSample};
      }
      reader = (async () => {
        for await (const value of response) {
          if (abort.signal.aborted) return;
          const incoming = odd.length ? Buffer.concat([odd, value]) : Buffer.from(value);
          const end = incoming.length - incoming.length % 2;
          const bytes = incoming.subarray(0, end);
          odd = incoming.subarray(end);
          if (!bytes.length) continue;
          receivedSamples += bytes.length / 2;
          lastLevel = rms(bytes);
          observedPeak = Math.max(observedPeak, lastLevel);
          onLevel(lastLevel);
          if (onPcm) {
            onCaptureLevel?.(lastLevel);
            onPcm(bytes);
            continue;
          }
          // Keep the first replay while the recording start acknowledgment is pending.
          chunks.push(bytes);
          buffered += bytes.length;
          onCaptureLevel?.(lastLevel);
          if (speaking && buffered > maxBytes) throw Error('ASSISTANT_CAPTURE_AUDIO_LIMIT');
          const limit = first ? maxBytes : preRollBytes;
          if (!speaking && buffered > limit) {
            while (buffered - chunks[0].length >= limit) buffered -= chunks.shift().length;
            chunks[0] = chunks[0].subarray(buffered - limit);
            buffered = limit;
          }
        }
        if (!abort.signal.aborted) throw Error('ASSISTANT_CAPTURE_ENDED');
      })().catch(error => {
        response.destroy();
        if (!abort.signal.aborted) onError(error);
      });
    },
    amplitude() {
      const level = Math.max(lastLevel, observedPeak);
      observedPeak = 0;
      return level;
    },
    markSpeech() { speaking = true; },
    replayCursor(offset) {
      if (!origin || !Number.isSafeInteger(offset) || offset < 0 || offset > receivedSamples
          || !Number.isSafeInteger(origin.sample + offset)) return undefined;
      return {captureId: origin.captureId, sample: origin.sample + offset};
    },
    take: async () => take(),
    stop: async () => take(),
    async dispose() {
      abort.abort();
      response?.destroy();
      await starting?.catch(() => {});
      await reader;
      chunks = []; buffered = 0;
    },
  };
}
