import { onBeforeUnmount, ref, shallowRef, watch, type Ref } from "vue";
import type { DesktopPetLibraryState } from "../../../../../../ribiwebgui/src/desktopPetLibrary";

const MAX_CACHED_FRAMES = 180;
const cache = new Map<string, Promise<HTMLImageElement>>();

/** Frames are shared by the stage and every thumbnail; the oldest entries leave first. */
export function loadPetFrame(url: string): Promise<HTMLImageElement> {
  const cached = cache.get(url);
  if (cached) return cached;
  const pending = new Promise<HTMLImageElement>((resolve, reject) => {
    const image = new Image();
    image.decoding = "async";
    image.onload = () => resolve(image);
    image.onerror = () => { cache.delete(url); reject(new Error(`Pet frame failed to load: ${url}`)); };
    image.src = url;
  });
  cache.set(url, pending);
  while (cache.size > MAX_CACHED_FRAMES) {
    const oldest = cache.keys().next().value;
    if (oldest === undefined) break;
    cache.delete(oldest);
  }
  return pending;
}

export type PetFramePlayer = {
  frame: Ref<number>;
  total: Ref<number>;
  ready: Ref<boolean>;
  failed: Ref<boolean>;
  image: Ref<HTMLImageElement | null>;
  seek: (index: number) => void;
  restart: () => void;
};

/**
 * Drives a png-sequence by elapsed time so speed changes and scrubbing stay exact.
 * GIF and WebP animations are left to the browser; only `ready` is meaningful for them.
 */
export function usePetFramePlayer(options: {
  state: () => DesktopPetLibraryState | null | undefined;
  playing: () => boolean;
  speed?: () => number;
  loop?: () => boolean;
  resolve: (asset: string) => string;
  /** Load every frame as soon as the animation changes; otherwise only the cover until playback starts. */
  eager?: boolean;
  onEnded?: () => void;
}): PetFramePlayer {
  const frame = ref(0);
  const total = ref(0);
  const ready = ref(false);
  const failed = ref(false);
  const image = shallowRef<HTMLImageElement | null>(null);
  let images: HTMLImageElement[] = [];
  let pending: Promise<boolean> | null = null;
  let elapsed = 0;
  let last = 0;
  let raf = 0;
  let token = 0;
  let ended = false;

  const isSequence = () => options.state()?.type === "png-sequence";
  const frameMs = () => {
    const fps = options.state()?.fps ?? 0;
    return 1000 / (fps > 0 ? fps : 12);
  };

  function show(index: number): void {
    frame.value = index;
    image.value = images[index] ?? null;
  }

  function loadAll(): Promise<boolean> {
    if (pending) return pending;
    const state = options.state();
    if (!state || state.type !== "png-sequence") return Promise.resolve(true);
    const current = token;
    pending = Promise.all(state.assets.map(asset => loadPetFrame(options.resolve(asset))))
      .then(loaded => {
        if (current !== token) return false;
        images = loaded;
        ready.value = true;
        return true;
      })
      .catch(() => {
        if (current === token) failed.value = true;
        return false;
      })
      .finally(() => { pending = null; });
    return pending;
  }

  function tick(now: number): void {
    const state = options.state();
    if (!state || !options.playing()) { raf = 0; return; }
    const duration = total.value * frameMs();
    elapsed += Math.min(100, now - last) * (options.speed?.() ?? 1);
    last = now;
    if (elapsed >= duration) {
      if (options.loop?.() ?? state.loop) {
        elapsed %= duration;
      } else {
        show(total.value - 1);
        ended = true;
        raf = 0;
        options.onEnded?.();
        return;
      }
    }
    show(Math.min(total.value - 1, Math.floor(elapsed / frameMs())));
    raf = requestAnimationFrame(tick);
  }

  function start(fromStart: boolean): void {
    cancelAnimationFrame(raf);
    if (fromStart || ended) { elapsed = 0; ended = false; }
    last = performance.now();
    raf = requestAnimationFrame(tick);
  }

  function reset(): void {
    token += 1;
    cancelAnimationFrame(raf);
    raf = 0;
    images = [];
    pending = null;
    elapsed = 0;
    ended = false;
    failed.value = false;
    image.value = null;
    frame.value = 0;
    const state = options.state();
    if (!state) { total.value = 0; ready.value = false; return; }
    if (state.type !== "png-sequence") { total.value = 1; ready.value = true; return; }
    total.value = state.assets.length;
    ready.value = false;
    const current = token;
    if (options.eager) {
      void loadAll().then(ok => {
        if (!ok || current !== token) return;
        show(0);
        if (options.playing()) start(true);
      });
      return;
    }
    const cover = Math.floor(state.assets.length / 2);
    void loadPetFrame(options.resolve(state.assets[cover])).then(loaded => {
      if (current !== token) return;
      images[cover] = loaded;
      ready.value = true;
      show(cover);
    }).catch(() => { if (current === token) failed.value = true; });
  }

  watch(() => options.state(), reset, { immediate: true });

  watch(() => options.playing(), playing => {
    if (!playing) { cancelAnimationFrame(raf); raf = 0; return; }
    if (!isSequence() || total.value < 2) return;
    if (ready.value && images.length === total.value) { start(ended); return; }
    void loadAll().then(ok => { if (ok && options.playing()) start(true); });
  });

  onBeforeUnmount(() => {
    token += 1;
    cancelAnimationFrame(raf);
  });

  return {
    frame,
    total,
    ready,
    failed,
    image,
    seek(index: number): void {
      const bounded = Math.max(0, Math.min(total.value - 1, Math.round(index)));
      elapsed = bounded * frameMs();
      ended = false;
      show(bounded);
    },
    restart(): void {
      elapsed = 0;
      ended = false;
      show(0);
      if (options.playing()) start(true);
    }
  };
}

/** Draws a frame centred and contained, at device resolution. */
export function drawPetFrame(canvas: HTMLCanvasElement, image: HTMLImageElement, padding = 0): void {
  const width = canvas.clientWidth;
  const height = canvas.clientHeight;
  if (!width || !height || !image.naturalWidth || !image.naturalHeight) return;
  const ratio = Math.min(2, window.devicePixelRatio || 1);
  const pixelWidth = Math.round(width * ratio);
  const pixelHeight = Math.round(height * ratio);
  if (canvas.width !== pixelWidth || canvas.height !== pixelHeight) {
    canvas.width = pixelWidth;
    canvas.height = pixelHeight;
  }
  const context = canvas.getContext("2d");
  if (!context) return;
  context.clearRect(0, 0, pixelWidth, pixelHeight);
  const scale = Math.min((pixelWidth - padding * 2) / image.naturalWidth, (pixelHeight - padding * 2) / image.naturalHeight);
  const drawWidth = image.naturalWidth * scale;
  const drawHeight = image.naturalHeight * scale;
  context.imageSmoothingQuality = "high";
  context.drawImage(image, (pixelWidth - drawWidth) / 2, (pixelHeight - drawHeight) / 2, drawWidth, drawHeight);
}
