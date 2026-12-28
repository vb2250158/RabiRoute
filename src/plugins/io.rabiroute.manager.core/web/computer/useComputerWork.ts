import { computed, ref, watch, type Ref } from "vue";
import type { ComputerControlClient } from "./computerControlClient";
import type { ComputerControlEvents } from "./computerControlEvents";
import { computerTargetKey, type ComputerTarget, type ComputerWorkEntry } from "./computerControlPresentation";

type Options = {
  active: boolean; target: ComputerTarget; settingsOpen: boolean;
  client: ComputerControlClient; events?: ComputerControlEvents;
};

/** Read at most one snapshot at a time, and run once more if a later event arrived during the read. */
export function coalesceRead(read: () => Promise<void>, signal: AbortSignal) {
  let dirty = false;
  let busy = false;
  return async () => {
    dirty = true;
    if (busy || signal.aborted) return;
    busy = true;
    try {
      while (dirty && !signal.aborted) { dirty = false; await read(); }
    } finally { busy = false; }
  };
}

export function useComputerWork(props: Options, control: Ref<Record<string, unknown> | undefined>, readAt: Ref<number | undefined>) {
  const entries = ref<ComputerWorkEntry[]>([]);
  const stale = ref(false);
  const controlStale = ref(false);
  const identity = computed(() => computerTargetKey(props.target));
  const visible = computed(() => props.active && !!props.target.instanceId && props.target.status === "online");
  const supported = computed(() => Array.isArray(props.target.work));
  watch([identity, visible, () => props.target.work], () => {
    entries.value = visible.value ? props.target.work ?? [] : [];
    stale.value = false;
  }, { immediate: true });

  watch([identity, visible, supported, () => props.events], (_, __, cleanup) => {
    if (!visible.value || !supported.value || !props.events?.subscribeWork) return;
    const controller = new AbortController();
    const { signal } = controller;
    const update = coalesceRead(async () => {
      try {
        const snapshot = await props.client.readWork(props.target, signal);
        if (signal.aborted) return;
        entries.value = snapshot ?? [];
        stale.value = snapshot === undefined;
      } catch { if (!signal.aborted) stale.value = true; }
    }, signal);
    const off = props.events.subscribeWork(props.target, update);
    cleanup(() => { controller.abort(); off(); });
  }, { immediate: true });

  // The settings panel has its own full work reader. Closed cards never request frames or annotations.
  watch([identity, visible, supported, () => props.events, () => props.settingsOpen], (_, __, cleanup) => {
    controlStale.value = false;
    if (!visible.value || !supported.value || !props.events || props.settingsOpen ||
        !props.target.capabilities?.some(value => ["input", "screenshots", "backgroundInput", "gamepad"].includes(value))) return;
    const controller = new AbortController();
    const { signal } = controller;
    const update = coalesceRead(async () => {
      const original = control.value;
      try {
        const status = await props.client.action(props.target, { action: "control.status" }, signal);
        if (signal.aborted || original !== control.value) return;
        control.value = status;
        readAt.value = Date.now();
        controlStale.value = false;
      } catch { if (!signal.aborted) controlStale.value = true; }
    }, signal);
    const off = props.events.subscribe(props.target, update);
    cleanup(() => { controller.abort(); off(); });
  }, { immediate: true });

  const terminals = computed(() => entries.value.filter(row => row.kind === "terminal" || row.kind === "command"));
  const transfers = computed(() => entries.value.filter(row => row.kind === "upload" || row.kind === "download"));
  const observers = computed(() => entries.value.filter(row => row.kind === "observation"));
  return { terminals, transfers, observers, stale, controlStale, supported };
}
