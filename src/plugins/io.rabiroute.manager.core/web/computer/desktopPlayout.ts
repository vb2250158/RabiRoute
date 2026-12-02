type TrackApis = {
  MediaStreamTrackProcessor?: new (init: { track: MediaStreamTrack; maxBufferSize: number }) => { readable: ReadableStream<VideoFrame> };
  MediaStreamTrackGenerator?: new (init: { kind: "video" }) => MediaStreamTrack & { writable: WritableStream<VideoFrame> };
};

/** Keep the received track available for immediate fallback. Only the clone and generated track belong to us. */
export function createDesktopPlayout(source: MediaStreamTrack, onFailure: () => void) {
  const { MediaStreamTrackProcessor, MediaStreamTrackGenerator } = globalThis as typeof globalThis & TrackApis;
  if (!MediaStreamTrackProcessor || !MediaStreamTrackGenerator || typeof Worker === "undefined") return;
  let clone: MediaStreamTrack | undefined, output: MediaStreamTrack | undefined, worker: Worker | undefined;
  function close() {
    worker?.terminate();
    clone?.stop();
    output?.stop();
  }
  try {
    clone = source.clone();
    const input = new MediaStreamTrackProcessor({ track: clone, maxBufferSize: 4 }).readable;
    const generated = new MediaStreamTrackGenerator({ kind: "video" });
    output = generated;
    worker = new Worker(new URL("./desktopPlayoutWorker.ts", import.meta.url), { type: "module" });
    worker.onerror = onFailure;
    worker.onmessageerror = onFailure;
    worker.onmessage = onFailure; // The worker only posts when it cannot continue.
    worker.postMessage({ input, output: generated.writable }, [input, generated.writable]);
    return { track: generated, close };
  } catch { close(); }
}
