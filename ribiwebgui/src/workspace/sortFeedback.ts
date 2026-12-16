import { nextTick } from "vue";
import type { NavGroup } from "./navigation";

/** Highlight the same gap that moveLink will use, excluding both sides of the source row. */
export function menuGap(group: NavGroup, source: string, index: number) {
  if (!source || group.items[index]?.routeId === source || group.items[index - 1]?.routeId === source) return;
  return { group: group.key, index, before: group.items[index]?.routeId };
}

/** Moving a keyed row between groups replaces its DOM. Keep keyboard input on the same item. */
export function followMove(event: MouseEvent, id: string) {
  if (event.detail !== 0) return;
  const trigger = event.currentTarget as HTMLElement;
  const list = trigger.closest(".workspace-dialog-scroll");
  if (!list) return;
  void nextTick(() => {
    const row = [...list.querySelectorAll<HTMLElement>("[data-sort-id]")].find(item => item.dataset.sortId === id);
    const buttons = [...row?.querySelectorAll<HTMLButtonElement>("button[data-move]:enabled") ?? []];
    const next = buttons.find(button => button.dataset.move === trigger.dataset.move) ?? buttons[0];
    next?.focus({ preventScroll: true });
    row?.scrollIntoView({ block: "nearest" });
  });
}
