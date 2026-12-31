import { browserUuid } from "./browserUuid";
import { readWithinDeadline } from "./readWithinDeadline";

// Only a random namespace enters the thumbnail cache. Account and relay identifiers
// stay in this shell's memory and are never serialized into an IndexedDB key.
const previewScopes = new WeakMap<object, { source: string; id: string }>();
export function rabiLinkPreviewScope(
  owner: object, parts: readonly (string | null | undefined)[], retire = false
): string {
  const source = JSON.stringify(parts.map(value => value === undefined ? [] : [value]));
  const previous = previewScopes.get(owner);
  if (!retire && previous?.source === source) return previous.id;
  const id = browserUuid();
  previewScopes.set(owner, { source, id });
  return id;
}

export function transientDirectoryError(reason: unknown): boolean {
  const status = (reason as { status?: number } | undefined)?.status;
  if (status !== undefined) return status === 408 || status === 429 || (status >= 500 && status <= 599);
  return reason instanceof TypeError || (reason instanceof DOMException && (reason.name === "AbortError" || reason.name === "TimeoutError"));
}

/** Ephemeral view state; authorization and peer selection remain Manager-owned. */
export type RabiLinkHomeState<T> =
  | { phase: "idle" | "loading"; data?: never; error?: never }
  | { phase: "ready"; data: T; error?: never }
  | { phase: "error"; data?: never; error: string; previous?: T };

export function createRabiLinkHomeLoader<T>(
  load: (signal: AbortSignal) => Promise<T>,
  publish: (state: RabiLinkHomeState<T>) => void,
  errorMessage: (reason: unknown) => string
) {
  let epoch = 0;
  let disposed = false;
  let pending: { controller: AbortController; changed: boolean } | undefined;
  let hasSnapshot = false;
  let last: T | undefined;
  function pause() {
    epoch += 1;
    pending?.controller.abort();
    pending = undefined;
    if (!hasSnapshot && !disposed) publish({ phase: "idle" });
  }
  function invalidate() {
    hasSnapshot = false;
    last = undefined;
    pause();
  }
  return {
    invalidate,
    pause,
    refresh: async function refresh(mode: "replace" | "ensure" | "changed" = "replace", followup = false) {
      if (disposed) return;
      // A tab activation and its child mount can request the same snapshot.
      // A device event, unlike a second mount, needs one subsequent observation.
      if (pending && mode !== "replace") {
        if (mode === "changed") pending.changed = true;
        return;
      }
      const revision = ++epoch;
      pending?.controller.abort();
      const controller = new AbortController();
      const current = { controller, changed: false };
      let followFailedRead = false;
      let committed = false;
      pending = current;
      if (!hasSnapshot) publish({ phase: "loading" });
      // Match the aggregate computer directory budget, including response decoding.
      try {
        const data = await readWithinDeadline(controller.signal, 35_000, load);
        if (!disposed && revision === epoch) {
          committed = true;
          last = data;
          hasSnapshot = true;
          publish({ phase: "ready", data });
        }
      } catch (reason) {
        if (!disposed && revision === epoch) {
          const transient = transientDirectoryError(reason);
          followFailedRead = !followup && transient;
          if (!transient) last = undefined;
          hasSnapshot = last !== undefined;
          const error = errorMessage(reason);
          publish(last === undefined ? { phase: "error", error } : { phase: "error", error, previous: last });
        }
      } finally {
        if (revision === epoch) {
          pending = undefined;
          if (current.changed && (committed || followFailedRead)) void refresh("replace", !committed);
        }
      }
    },
    dispose() { invalidate(); disposed = true; }
  };
}
