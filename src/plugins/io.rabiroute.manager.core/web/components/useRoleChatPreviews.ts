import { onBeforeUnmount, onMounted, reactive, ref, watch, type Ref } from "vue";
import { managerEventSource } from "../../../../../ribiwebgui/src/managerApi";
import { previewAccessDenied } from "../../../../../ribiwebgui/src/readPreviewCache";
import { readRoleChatPreview, type RoleChatPreview, type RoleChatPreviewTarget } from "./roleChatPreview";

type PreviewState = { latest: RoleChatPreview | null; failed?: true };
const MAX_READS = 6;

export function useRoleChatPreviews(targets: Readonly<Ref<ReadonlyMap<string, RoleChatPreviewTarget | null>>>) {
  const previews = reactive(new Map<string, PreviewState>());
  const now = ref(new Date());
  const visible = new Set<string>();
  const pending = new Set<string>();
  const running = new Map<string, AbortController>();
  let stream: ReturnType<typeof managerEventSource> | undefined;
  let midnightTimer: number | undefined;
  let mounted = false;
  let disposed = false;
  let previouslyActive = false;

  function pageActive() {
    return mounted && !disposed && !document.hidden && document.hasFocus();
  }

  function pump() {
    if (!pageActive()) return;
    for (const key of pending) {
      if (running.size >= MAX_READS) break;
      if (running.has(key)) continue;
      pending.delete(key);
      const target = targets.value.get(key);
      if (!target || !visible.has(key)) continue;
      const controller = new AbortController();
      running.set(key, controller);
      void readRoleChatPreview(target, controller.signal).then(latest => {
        if (!controller.signal.aborted) previews.set(key, { latest });
      }).catch(error => {
        if (controller.signal.aborted) return;
        const latest = previewAccessDenied((error as { status?: number }).status)
          ? null : previews.get(key)?.latest ?? null;
        previews.set(key, { latest, failed: true });
      }).finally(() => {
        running.delete(key);
        pump();
      });
    }
  }

  function refresh() {
    now.value = new Date();
    for (const key of visible) if (targets.value.get(key)) pending.add(key);
    pump();
  }

  function syncStream() {
    // The authenticated peer HTTP proxy supports finite reads. Local previews
    // share the Manager event stream without opening a stream for each card.
    if (!pageActive() || ![...visible].some(key => targets.value.get(key)?.source === "")) {
      stream?.close();
      stream = undefined;
      return;
    }
    if (stream) return;
    const subscription = managerEventSource("/api/events");
    stream = subscription;
    let ready = false;
    const refreshLocal = (roleId?: string, archiveOnly = false) => {
      if (!pageActive() || stream !== subscription) return;
      for (const key of visible) {
        const target = targets.value.get(key);
        if (target?.source === "" && (roleId === undefined || target.roleId === roleId)
          && (!archiveOnly || previews.get(key)?.latest?.source !== "ledger")) pending.add(key);
      }
      pump();
    };
    subscription.addEventListener("ready", () => {
      // Opening the visible list already requested its first read.
      if (ready) refreshLocal();
      ready = true;
    });
    for (const eventType of ["role_chat_changed", "persona_chat_history_changed"]) {
      subscription.addEventListener(eventType, event => {
        let roleId: unknown;
        try { roleId = JSON.parse((event as MessageEvent<string>).data)?.roleId; }
        catch { return; }
        if (typeof roleId === "string" && roleId) refreshLocal(roleId, eventType === "persona_chat_history_changed");
      });
    }
  }

  function syncClock() {
    window.clearTimeout(midnightTimer);
    now.value = new Date();
    if (!pageActive() || !visible.size) return;
    const midnight = new Date(now.value);
    midnight.setHours(24, 0, 0, 0);
    midnightTimer = window.setTimeout(syncClock, midnight.getTime() - now.value.getTime());
  }

  function onVisibilityChange() {
    const active = pageActive();
    if (active === previouslyActive) return;
    previouslyActive = active;
    syncClock();
    syncStream();
    if (!active) {
      pending.clear();
      for (const controller of running.values()) controller.abort();
      return;
    }
    refresh();
  }

  function setVisible(key: string, onScreen: boolean) {
    if (visible.has(key) === onScreen) return;
    const wasVisible = visible.size > 0;
    if (onScreen) {
      visible.add(key);
      if (targets.value.get(key)) pending.add(key);
    } else {
      visible.delete(key);
      pending.delete(key);
      running.get(key)?.abort();
    }
    if (wasVisible !== (visible.size > 0)) syncClock();
    syncStream();
    pump();
  }

  watch(targets, (current, previous) => {
    const sameTarget = (left: RoleChatPreviewTarget | null | undefined, right: RoleChatPreviewTarget | null | undefined) =>
      left?.source === right?.source && left?.roleId === right?.roleId;
    for (const [key, old] of previous) {
      if (!current.has(key)) visible.delete(key);
      if (sameTarget(current.get(key), old)) continue;
      pending.delete(key);
      running.get(key)?.abort();
      previews.delete(key);
    }
    for (const key of visible) if (current.get(key) && !sameTarget(current.get(key), previous.get(key))) pending.add(key);
    syncStream();
    pump();
  }, { flush: "sync" });

  onMounted(() => {
    mounted = true;
    onVisibilityChange();
    document.addEventListener("visibilitychange", onVisibilityChange);
    window.addEventListener("focus", onVisibilityChange);
    window.addEventListener("blur", onVisibilityChange);
  });
  onBeforeUnmount(() => {
    disposed = true;
    mounted = false;
    syncStream();
    window.clearTimeout(midnightTimer);
    document.removeEventListener("visibilitychange", onVisibilityChange);
    window.removeEventListener("focus", onVisibilityChange);
    window.removeEventListener("blur", onVisibilityChange);
    for (const controller of running.values()) controller.abort();
  });
  function reset() {
    previews.clear();
    pending.clear();
    for (const controller of running.values()) controller.abort();
    refresh();
  }

  return { previews, now, setVisible, refresh, reset };
}
