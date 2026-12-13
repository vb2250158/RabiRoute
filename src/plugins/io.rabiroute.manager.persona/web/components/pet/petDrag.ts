import { inject, provide, ref, type InjectionKey, type Ref } from "vue";

export type PetDragPayload = { id: string; name: string; from?: string; index?: number };
export type PetDropVerdict = { ok: true } | { ok: false; reason: string };
export type PetDropZone = {
  key: string;
  element: HTMLElement;
  accepts: (payload: PetDragPayload) => PetDropVerdict;
  onDrop: (payload: PetDragPayload, index: number) => void;
  /** A slot item released far outside every zone is removed. */
  onDragOut?: (payload: PetDragPayload) => void;
};
export type PetDragOver = { key: string; index: number; ok: boolean; reason: string };
export type PetDragPoint = { left: number; top: number };

export type PetDragController = {
  active: Ref<boolean>;
  payload: Ref<PetDragPayload | null>;
  x: Ref<number>;
  y: Ref<number>;
  over: Ref<PetDragOver | null>;
  origin: Ref<PetDragPoint | null>;
  landing: Ref<PetDragPoint | null>;
  /** Timestamp of the last finished drag; clicks right after it belong to the drag, not the item. */
  endedAt: Ref<number>;
  /** Replaceable sink for user-facing messages such as a rejected drop. */
  message: (text: string) => void;
  begin: (event: PointerEvent, payload: PetDragPayload, source: HTMLElement) => void;
  register: (zone: PetDropZone) => () => void;
  cancel: () => void;
};

const DRAG_THRESHOLD_PX = 5;
const TOUCH_HOLD_MS = 240;
const TOUCH_SLOP_PX = 10;
const DRAG_OUT_DISTANCE_PX = 90;
const SETTLE_MS = 190;

export function createPetDrag(): PetDragController {
  const active = ref(false);
  const payload = ref<PetDragPayload | null>(null);
  const x = ref(0);
  const y = ref(0);
  const over = ref<PetDragOver | null>(null);
  const origin = ref<PetDragPoint | null>(null);
  const landing = ref<PetDragPoint | null>(null);
  const endedAt = ref(0);
  const zones = new Map<string, PetDropZone>();
  let source: HTMLElement | null = null;
  let startX = 0;
  let startY = 0;
  let pointerId = -1;
  let hold = 0;
  let closing = 0;
  let raf = 0;

  const controller: PetDragController = {
    active, payload, x, y, over, origin, landing, endedAt,
    message: () => {},
    begin,
    register(zone) {
      zones.set(zone.key, zone);
      return () => { if (zones.get(zone.key) === zone) zones.delete(zone.key); };
    },
    cancel() {
      if (active.value) settle(origin.value);
    }
  };

  function insertionIndex(zone: PetDropZone): number {
    const items = [...zone.element.querySelectorAll<HTMLElement>("[data-pet-item]")];
    for (let index = 0; index < items.length; index += 1) {
      const rect = items[index].getBoundingClientRect();
      if (y.value < rect.top) return index;
      if (y.value <= rect.bottom && x.value < rect.left + rect.width / 2) return index;
    }
    return items.length;
  }

  function hit(): { zone: PetDropZone; index: number; verdict: PetDropVerdict } | null {
    const item = payload.value;
    if (!item) return null;
    for (const element of document.elementsFromPoint(x.value, y.value)) {
      const host = element.closest<HTMLElement>("[data-pet-zone]");
      const zone = host ? zones.get(host.dataset.petZone ?? "") : undefined;
      if (!zone) continue;
      return { zone, index: insertionIndex(zone), verdict: zone.accepts(item) };
    }
    return null;
  }

  function frame(): void {
    if (!active.value) return;
    // Only the outermost strip scrolls the page, so a slot near the edge stays where it is dropped.
    const edge = 28;
    if (y.value < edge) window.scrollBy(0, -Math.min(16, Math.ceil((edge - y.value) / 3)));
    else if (y.value > window.innerHeight - edge) window.scrollBy(0, Math.min(16, Math.ceil((y.value - (window.innerHeight - edge)) / 3)));
    const found = hit();
    over.value = found
      ? { key: found.zone.key, index: found.index, ok: found.verdict.ok, reason: found.verdict.ok ? "" : found.verdict.reason }
      : null;
    raf = requestAnimationFrame(frame);
  }

  function finish(): void {
    cancelAnimationFrame(raf);
    raf = 0;
    active.value = false;
    payload.value = null;
    over.value = null;
    origin.value = null;
    landing.value = null;
    source = null;
    endedAt.value = performance.now();
    document.body.classList.remove("pet-drag-active");
  }

  function settle(target: PetDragPoint | null): void {
    cancelAnimationFrame(raf);
    raf = 0;
    landing.value = target;
    over.value = null;
    window.clearTimeout(closing);
    closing = window.setTimeout(finish, SETTLE_MS);
  }

  function reject(element: HTMLElement): void {
    element.classList.remove("pet-zone-reject");
    void element.offsetWidth;
    element.classList.add("pet-zone-reject");
    window.setTimeout(() => element.classList.remove("pet-zone-reject"), 460);
  }

  function release(): void {
    const item = payload.value;
    if (!item) { finish(); return; }
    const found = hit();
    if (found?.verdict.ok) {
      const items = [...found.zone.element.querySelectorAll<HTMLElement>("[data-pet-item]")];
      const target = items[found.index]?.getBoundingClientRect() ?? found.zone.element.getBoundingClientRect();
      found.zone.onDrop(item, found.index);
      settle({ left: target.left, top: target.top });
      return;
    }
    if (found) {
      controller.message(found.verdict.ok ? "" : found.verdict.reason);
      reject(found.zone.element);
      settle(origin.value);
      return;
    }
    const home = source?.getBoundingClientRect();
    const leftHome = home ? home.left + home.width / 2 : startX;
    const topHome = home ? home.top + home.height / 2 : startY;
    if (item.from && Math.hypot(x.value - leftHome, y.value - topHome) > DRAG_OUT_DISTANCE_PX) {
      zones.get(item.from)?.onDragOut?.(item);
      settle({ left: x.value, top: y.value + 48 });
      return;
    }
    settle(origin.value);
  }

  function start(): void {
    if (active.value) return;
    const rect = source?.getBoundingClientRect();
    origin.value = rect ? { left: rect.left, top: rect.top } : null;
    landing.value = null;
    active.value = true;
    document.body.classList.add("pet-drag-active");
    raf = requestAnimationFrame(frame);
  }

  function begin(event: PointerEvent, item: PetDragPayload, element: HTMLElement): void {
    if (event.button !== 0 || active.value || landing.value) return;
    if ((event.target as HTMLElement | null)?.closest("[data-pet-no-drag]")) return;
    payload.value = item;
    source = element;
    pointerId = event.pointerId;
    startX = x.value = event.clientX;
    startY = y.value = event.clientY;
    const touch = event.pointerType !== "mouse";

    const cleanup = (): void => {
      window.clearTimeout(hold);
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", up);
      window.removeEventListener("keydown", key);
    };
    const move = (current: PointerEvent): void => {
      if (current.pointerId !== pointerId) return;
      x.value = current.clientX;
      y.value = current.clientY;
      if (active.value) {
        if (current.cancelable) current.preventDefault();
        return;
      }
      const distance = Math.hypot(x.value - startX, y.value - startY);
      if (touch) { if (distance > TOUCH_SLOP_PX) { cleanup(); payload.value = null; source = null; } }
      else if (distance > DRAG_THRESHOLD_PX) start();
    };
    const up = (current: PointerEvent): void => {
      if (current.pointerId !== pointerId) return;
      cleanup();
      if (active.value) release();
      else { payload.value = null; source = null; }
    };
    const key = (current: KeyboardEvent): void => {
      if (current.key !== "Escape" || !active.value) return;
      cleanup();
      settle(origin.value);
    };

    window.addEventListener("pointermove", move, { passive: false });
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", up);
    window.addEventListener("keydown", key);
    if (touch) hold = window.setTimeout(start, TOUCH_HOLD_MS);
  }

  return controller;
}

const petDragKey: InjectionKey<PetDragController> = Symbol("pet-drag");

export function providePetDrag(): PetDragController {
  const controller = createPetDrag();
  provide(petDragKey, controller);
  return controller;
}

export function usePetDrag(): PetDragController {
  const controller = inject(petDragKey);
  if (!controller) throw new Error("Pet drag controller is missing.");
  return controller;
}
