import { shallowReactive } from "vue";
import { deviceThumbnailLimit, makePreviewThumbnail, writeDeviceThumbnail } from "./deviceCardPreviewCache";

// Share the result with the card even if the row remounts during JPEG encoding.
const frames = shallowReactive(new Map<string, Blob>());
const encoding = new Map<string, Promise<Blob | undefined>>();

export function lastDesktopFrame(key: string) {
  return frames.get(key);
}

export function rememberDesktopFrame(key: string, video?: HTMLVideoElement, image?: HTMLImageElement) {
  const thumbnail = video && video.readyState >= 2 && video.videoWidth && video.videoHeight
    ? makePreviewThumbnail(video, video.videoWidth, video.videoHeight)
    : image?.naturalWidth && image.naturalHeight
      ? makePreviewThumbnail(image, image.naturalWidth, image.naturalHeight)
      : undefined;
  if (!thumbnail) return;
  encoding.set(key, thumbnail);
  void thumbnail.then(blob => {
    if (!blob || encoding.get(key) !== thumbnail) return;
    frames.delete(key);
    frames.set(key, blob);
    if (frames.size > deviceThumbnailLimit) frames.delete(frames.keys().next().value!);
    return writeDeviceThumbnail(key, blob);
  }).catch(() => {
    // The local preview is optional. Never request another screen capture.
  }).finally(() => {
    if (encoding.get(key) === thumbnail) encoding.delete(key);
  });
}
