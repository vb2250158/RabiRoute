import { onMounted, shallowRef, watch, type Ref } from "vue";

/** Milliseconds until the next change in the text currently on screen. */
export type DisplayBoundary = (now: Date) => number;
export const nextSecond: DisplayBoundary = now => 1_000 - now.getMilliseconds();
export const nextMinute: DisplayBoundary = now => (60 - now.getSeconds()) * 1_000 - now.getMilliseconds();
export const nextMidnight: DisplayBoundary = now =>
  new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1).getTime() - now.getTime();

type Listener = (now: Date) => void;
// A grid of clocks shares one deadline per precision. Only visible faces subscribe.
const clocks = new Map<DisplayBoundary, { listeners: Set<Listener>; stop: () => void }>();

export function subscribeDisplayTime(boundary: DisplayBoundary, update: Listener) {
  let clock = clocks.get(boundary);
  if (!clock) {
    const listeners = new Set<Listener>();
    let timer: number | undefined;
    function pause() {
      window.clearTimeout(timer);
      timer = undefined;
    }
    function sync() {
      pause();
      if (document.hidden || !listeners.size) return;
      const now = new Date();
      timer = window.setTimeout(sync, boundary(now));
      for (const listener of listeners) listener(now);
    }
    function stop() {
      pause();
      document.removeEventListener("visibilitychange", sync);
      window.removeEventListener("pagehide", pause);
      window.removeEventListener("pageshow", sync);
      window.removeEventListener("focus", sync);
      clocks.delete(boundary);
    }
    document.addEventListener("visibilitychange", sync);
    window.addEventListener("pagehide", pause);
    window.addEventListener("pageshow", sync);
    window.addEventListener("focus", sync);
    clock = { listeners, stop };
    clocks.set(boundary, clock);
    listeners.add(update);
    sync();
  } else {
    clock.listeners.add(update);
    if (!document.hidden) update(new Date());
  }
  return () => {
    if (clock.listeners.delete(update) && !clock.listeners.size) clock.stop();
  };
}

export function useDisplayTime(read: () => DisplayBoundary | undefined, face?: Ref<HTMLElement | undefined>) {
  const now = shallowRef(new Date());
  onMounted(() => {
    watch([read, () => face?.value], ([boundary, element], _, cleanup) => {
      if (!boundary || (face && !element)) return;
      let unsubscribe: (() => void) | undefined;
      let disposed = false;
      const visible = (show: boolean) => {
        if (show && !disposed) unsubscribe ??= subscribeDisplayTime(boundary, date => { now.value = date; });
        else {
          unsubscribe?.();
          unsubscribe = undefined;
        }
      };
      let observer: IntersectionObserver | undefined;
      if (element && typeof IntersectionObserver !== "undefined") {
        observer = new IntersectionObserver(entries => visible(!!entries.at(-1)?.isIntersecting));
        observer.observe(element);
      } else visible(true);
      cleanup(() => {
        disposed = true;
        observer?.disconnect();
        visible(false);
      });
    }, { immediate: true, flush: "post" });
  });
  return now;
}
