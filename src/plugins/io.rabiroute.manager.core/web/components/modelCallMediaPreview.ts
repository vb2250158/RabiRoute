import { makePreviewThumbnail } from '../computer/deviceCardPreviewCache';

const decoders = [Promise.resolve(), Promise.resolve()];
let turn = 0;

/** At most two background decoders. Full playback is owned by the details dialog. */
export function readModelCallThumbnail(src: string, video: boolean, signal: AbortSignal) {
  const lane = turn++ % decoders.length;
  const result = decoders[lane].then(() => signal.aborted ? undefined : loadThumbnail(src, video, signal));
  decoders[lane] = result.then(() => undefined, () => undefined);
  return result;
}

function loadThumbnail(src: string, video: boolean, signal: AbortSignal): Promise<Blob | undefined> {
  const media = video ? document.createElement('video') : new Image();
  return new Promise((resolve, reject) => {
    const budget = AbortSignal.any([signal, AbortSignal.timeout(8000)]);
    const readyEvent = video ? 'loadeddata' : 'load';
    function close() {
      budget.removeEventListener('abort', cancel);
      media.removeEventListener('error', cancel);
      media.removeEventListener(readyEvent, loaded);
      media.removeAttribute('src');
      if (media instanceof HTMLVideoElement) media.load();
    }
    function cancel() {
      close();
      resolve(undefined);
    }
    function loaded() {
      makePreviewThumbnail(media, media instanceof HTMLVideoElement ? media.videoWidth : media.naturalWidth,
        media instanceof HTMLVideoElement ? media.videoHeight : media.naturalHeight)
        .then(blob => resolve(budget.aborted ? undefined : blob), reject).finally(close);
    }
    if (media instanceof HTMLVideoElement) {
      media.preload = 'metadata';
      media.muted = true;
      media.playsInline = true;
    }
    media.addEventListener(readyEvent, loaded, { once: true });
    media.addEventListener('error', cancel, { once: true });
    budget.addEventListener('abort', cancel, { once: true });
    media.src = video ? src + '#t=0.1' : src;
  });
}
