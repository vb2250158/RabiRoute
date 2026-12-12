import { reactive, readonly } from "vue";

export type ConfirmDialogTone = "default" | "danger";

export interface ConfirmDialogOptions {
  title: string;
  message: string;
  confirmText?: string;
  cancelText?: string;
  tone?: ConfirmDialogTone;
}

const state = reactive<{ open: boolean; options: ConfirmDialogOptions | null }>({ open: false, options: null });
let resolver: ((accepted: boolean) => void) | null = null;

/**
 * Ask the user to confirm an action with the in-app dialog mounted once in App.vue.
 * A request made while another dialog is open is declined, so a second action never
 * rides on the answer to the first one.
 */
export function confirmDialog(options: ConfirmDialogOptions): Promise<boolean> {
  if (state.open) return Promise.resolve(false);
  return new Promise<boolean>(resolve => {
    resolver = resolve;
    state.options = options;
    state.open = true;
  });
}

export function settleConfirmDialog(accepted: boolean): void {
  if (!state.open) return;
  state.open = false;
  state.options = null;
  const settle = resolver;
  resolver = null;
  settle?.(accepted);
}

export const confirmDialogState = readonly(state);
