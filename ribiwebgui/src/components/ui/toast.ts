import { readonly, ref } from "vue";

export type RrToastKind = "success" | "info" | "warning" | "error" | "progress";

export type RrToast = Readonly<{ id: number; message: string; kind: RrToastKind; timeout: number }>;

const DEFAULT_TIMEOUT: Record<RrToastKind, number> = { success: 2600, info: 2600, warning: 6000, error: 6000, progress: -1 };
const MAX_VISIBLE = 4;

const items = ref<RrToast[]>([]);
let nextId = 1;

export function notify(message: string, kind: RrToastKind = "success", timeout?: number): number {
  const text = message.trim();
  if (!text) return 0;
  const id = nextId++;
  const next = [...items.value, { id, message: text, kind, timeout: timeout ?? DEFAULT_TIMEOUT[kind] }];
  items.value = next.slice(-MAX_VISIBLE);
  return id;
}

export function dismissToast(id: number): void {
  if (!id) return;
  items.value = items.value.filter(item => item.id !== id);
}

export function clearToasts(kind?: RrToastKind): void {
  items.value = kind ? items.value.filter(item => item.kind !== kind) : [];
}

export const toasts = readonly(items);
