const maxAudioBytes = 32 * 1024 * 1024;
const waveformCache = new Map<string, number[]>();

export const cachedAudioWaveform = (src: string) => waveformCache.get(src);

export function waveformPeaks(audio: Pick<AudioBuffer, "length" | "numberOfChannels" | "getChannelData">, count = 64): number[] {
  const peaks = Array.from({ length: count }, () => 0);
  for (let channel = 0; channel < audio.numberOfChannels; channel++) {
    const samples = audio.getChannelData(channel);
    for (let index = 0; index < count; index++) {
      const start = Math.floor(index * audio.length / count);
      const end = Math.min(audio.length, Math.max(start + 1, Math.floor((index + 1) * audio.length / count)));
      const stride = Math.max(1, Math.floor((end - start) / 256));
      for (let position = start; position < end; position += stride) {
        peaks[index] = Math.max(peaks[index]!, Math.abs(samples[position]!));
      }
    }
  }
  const ceiling = peaks.slice().sort((a, b) => a - b)[Math.floor(count * 0.92)] || 1;
  return peaks.map(value => Math.max(0.07, Math.min(1, (value / ceiling) ** 0.8)));
}

export async function fetchAudioPreview(src: string, signal: AbortSignal) {
  const response = await fetch(src, { signal, headers: { Range: `bytes=0-${maxAudioBytes - 1}` } });
  const length = Number(response.headers.get("content-length"));
  const range = response.headers.get("content-range");
  if (!response.ok || !Number.isSafeInteger(length) || length <= 0 || length > maxAudioBytes ||
      (response.status === 206 && Number(range?.split("/").at(-1)) !== length)) {
    await response.body?.cancel();
    return;
  }
  return response.blob();
}

export async function readAudioWaveform(src: string, file: Blob, duration: number, signal: AbortSignal) {
  if (!Number.isFinite(duration) || duration <= 0 || duration > 600 || typeof OfflineAudioContext === "undefined") return;
  const cached = waveformCache.get(src);
  if (cached) return cached;
  const buffer = await file.arrayBuffer();
  signal.throwIfAborted();
  const decoder = new OfflineAudioContext(1, 1, 12000);
  const audio = await decoder.decodeAudioData(buffer);
  signal.throwIfAborted();
  const waveform = waveformPeaks(audio);
  if (waveformCache.size >= 20) waveformCache.delete(waveformCache.keys().next().value!);
  waveformCache.set(src, waveform);
  return waveform;
}
