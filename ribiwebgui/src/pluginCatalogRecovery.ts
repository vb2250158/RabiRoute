import { readonly, ref, shallowRef } from "vue";
import type { WebPluginCatalog, WebPluginCatalogRequestError } from "./pluginCatalogClient";

// The recovery view and the module loader belong to the shell. Keep their
// snapshot private to it and preserve catalog identity across the handoff.
export const webPluginRecoverySnapshot = shallowRef<{
  presentation: WebPluginCatalog;
  instances: ReadonlySet<string>;
  retained: ReadonlySet<string>;
}>();

// Cover a slow worker restart even when the event stream stays open. Never poll healthy tabs.
const retryLimit = 14;
const maxDelayMs = 12_000;

export function createPluginCatalogRecovery() {
  const recovering = ref(false);
  const denied = ref(false);
  let attempt = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let due = 0;
  let reload: (() => void) | undefined;

  function cancelTimer() {
    if (timer !== undefined) clearTimeout(timer);
    timer = undefined;
  }

  function schedule() {
    cancelTimer();
    if (!reload || !due || document.hidden || !navigator.onLine) return;
    timer = setTimeout(() => {
      timer = undefined;
      if (!reload || !due || document.hidden || !navigator.onLine) return;
      due = 0;
      reload();
    }, Math.max(0, due - Date.now()));
  }

  function start(refresh: () => void) {
    reload = refresh;
    document.addEventListener("visibilitychange", schedule);
    window.addEventListener("online", schedule);
    window.addEventListener("offline", schedule);
    window.addEventListener("pageshow", schedule);
    window.addEventListener("pagehide", cancelTimer);
    schedule();
  }

  function stop() {
    reload = undefined;
    cancelTimer();
    document.removeEventListener("visibilitychange", schedule);
    window.removeEventListener("online", schedule);
    window.removeEventListener("offline", schedule);
    window.removeEventListener("pageshow", schedule);
    window.removeEventListener("pagehide", cancelTimer);
    due = attempt = 0;
    recovering.value = denied.value = false;
  }

  function reading() {
    // A manual read or publication supersedes an outstanding timer, never another request.
    cancelTimer();
    due = 0;
  }

  function settled(failure?: WebPluginCatalogRequestError) {
    reading();
    if (!reload) return;
    denied.value = failure?.denied === true;
    const minimum = failure?.retryAfterMs ?? 0;
    if (!failure?.temporary || attempt >= retryLimit || minimum > 180_000) {
      recovering.value = false;
      attempt = 0;
      return;
    }
    const backoff = Math.min(maxDelayMs, 1000 * 2 ** attempt++);
    due = Date.now() + Math.max(minimum, backoff + Math.floor(Math.random() * 250));
    recovering.value = true;
    schedule();
  }

  return { recovering: readonly(recovering), denied: readonly(denied), start, stop, reading, settled };
}
