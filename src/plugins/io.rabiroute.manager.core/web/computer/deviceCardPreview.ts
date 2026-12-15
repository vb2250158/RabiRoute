import { shallowReactive } from "vue";
import { deviceThumbnailLimit, makePreviewThumbnail, writeDeviceThumbnail } from "./deviceCardPreviewCache";

// Share the result with the card even if the row remounts during JPEG encoding.
const frames = shallowReactive(new Map<string, Blob>());
const encoding = new Map<string, Promise<Blob | undefined>>();

export function lastDesktopFrame(key: string) {
  return frames.get(key);
}

export function forgetThumbnail(key: string) {
  frames.delete(key);
  encoding.delete(key);
  void writeDeviceThumbnail(key).catch(() => {});
}

export function pendingThumbnail(key: string) {
  return encoding.get(key);
}

export function rememberDesktopFrame(key: string, video?: HTMLVideoElement, image?: HTMLImageElement) {
  const thumbnail = video && video.readyState >= 2 && video.videoWidth && video.videoHeight
    ? makePreviewThumbnail(video, video.videoWidth, video.videoHeight)
    : image?.naturalWidth && image.naturalHeight
      ? makePreviewThumbnail(image, image.naturalWidth, image.naturalHeight)
      : undefined;
  if (!thumbnail) return;
  void publishThumbnail(key, thumbnail);
}

export async function publishThumbnail(key: string, thumbnail: Promise<Blob | undefined>) {
  encoding.set(key, thumbnail);
  await thumbnail.then(blob => {
    if (!blob || encoding.get(key) !== thumbnail) return;
    frames.delete(key);
    frames.set(key, blob);
    if (frames.size > deviceThumbnailLimit) frames.delete(frames.keys().next().value!);
    return writeDeviceThumbnail(key, blob);
  }).catch(() => {
    // Capture and storage failures leave the last good thumbnail in place.
  }).finally(() => {
    if (encoding.get(key) === thumbnail) encoding.delete(key);
  });
}

const waiters: Array<() => void> = [];
let running = 0;

// A visible card gets one attempt, with at most two computers capturing at once.
export async function queueThumbnail(signal: AbortSignal, run: (signal: AbortSignal) => Promise<void>) {
  if (running >= 2) await new Promise<void>(resolve => waiters.push(resolve));
  running++;
  try {
    if (!signal.aborted) await run(AbortSignal.any([signal, AbortSignal.timeout(9000)]));
  } finally {
    running--;
    waiters.shift()?.();
  }
}
