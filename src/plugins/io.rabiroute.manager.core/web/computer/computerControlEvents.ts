import { peerManagerPath } from "../../../../../ribiwebgui/src/peerManagerTarget";
import type { ComputerTarget } from "./computerControlPresentation";
type Source = Pick<EventSource,"addEventListener" | "removeEventListener" | "close">;
type Target = Pick<ComputerTarget, "ownerDeviceId" | "instanceId">;
type Listener = () => void;
type Topic = "computer_control_changed" | "computer_work_changed";
type Owner = {
  source: Source;
  listeners: Map<string, Set<Listener>>;
  dispose: () => void;
};

/** One Manager stream per visible owner. Events are invalidations, never trusted status snapshots. */
export function createComputerControlEvents(open: (path: string) => Source) {
  const owners = new Map<string, Owner>();
  function listen(target: Target, topic: Topic, listener: Listener) {
    const owner = target.ownerDeviceId || "";
    let entry = owners.get(owner);
    if (!entry) {
      const source = open(peerManagerPath(owner, "/api/events"));
      const listeners = new Map<string, Set<Listener>>();
      const changed = (channel: Topic): EventListener => raw => {
        if (owners.get(owner)?.source !== source) return;
        let value;
        try { value = JSON.parse((raw as MessageEvent).data); } catch { return; }
        if (typeof value?.instanceId !== "string") return;
        for (const callback of listeners.get(channel + ":" + value.instanceId) ?? []) callback();
      };
      const opened: EventListener = () => {
        if (owners.get(owner)?.source !== source) return;
        for (const group of listeners.values()) for (const callback of group) callback();
      };
      const bindings: [string, EventListener][] = [
        ["computer_control_changed", changed("computer_control_changed")],
        ["computer_work_changed", changed("computer_work_changed")], ["open", opened]
      ];
      for (const [name, handler] of bindings) source.addEventListener(name, handler);
      entry = { source, listeners, dispose() {
        for (const [name, handler] of bindings) source.removeEventListener(name, handler);
        source.close();
      } };
      owners.set(owner, entry);
    }
    const key = topic + ":" + target.instanceId;
    const group = entry.listeners.get(key) ?? new Set<Listener>();
    entry.listeners.set(key, group);
    group.add(listener);
    let closed = false;
    return () => {
      if (closed) return;
      closed = true;
      group.delete(listener);
      if (!group.size) entry.listeners.delete(key);
      if (!entry.listeners.size && owners.get(owner) === entry) {
        owners.delete(owner);
        entry.dispose();
      }
    };
  }
  const subscribe = (target: Target, listener: Listener) => listen(target, "computer_control_changed", listener);
  const subscribeWork = (target: Target, listener: Listener) => listen(target, "computer_work_changed", listener);
  return {
    subscribe, subscribeWork,
    dispose() { for (const entry of owners.values()) entry.dispose(); owners.clear(); }
  };
}
export type ComputerControlEvents = ReturnType<typeof createComputerControlEvents>;
