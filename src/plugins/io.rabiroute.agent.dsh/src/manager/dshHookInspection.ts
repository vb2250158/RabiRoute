import { DshConnectionError } from "../dshConnectionStore.js";
import { resolveDshBaseUrl } from "../dshDiscovery.js";
import { readDshPluginInventory } from "../dshSessionBridge.js";

// Exact package/module identity declared by the bundled Hook's cordis.patch.yml.
const HOOK_MODULE = "rabi-dsh-context";
type HookFailure = "owner_unavailable" | "authorization_required" | "access_denied" | "not_loaded" | "disabled" | "load_failed" | "ambiguous" | "inventory_failed" | "timeout";
function report(state: "ready" | "unsupported" | "failed", reason?: HookFailure) {
  return { hooks: { state, ...(reason ? { reason } : {}) } };
}

// Only a valid reply from this exact authenticated DSH runtime proves presence.
function fromRuntime(state: "ready" | "failed", reason?: HookFailure) {
  return { installed: true, ...report(state, reason) };
}

/** Project inventory evidence only; MCP and quota have no verified inspection here. */
export async function inspectDshHook(options: { assertAuthorized?: () => void; signal: AbortSignal }) {
  const { signal, assertAuthorized } = options;
  signal.throwIfAborted();
  assertAuthorized?.();
  try {
    // The setup catalog has no owner selector: use the existing local DSH discovery, not a request URL.
    let origin: string;
    try { origin = resolveDshBaseUrl(); } catch { return report("failed", "owner_unavailable"); }
    const plugins = await readDshPluginInventory(origin, assertAuthorized, signal);
    if (!plugins.ok || !Array.isArray(plugins.value)) return report("failed", "inventory_failed");
    const hooks = plugins.value.filter((row: unknown): row is Record<string, unknown> =>
      row !== null && typeof row === "object" && !Array.isArray(row) && (row as Record<string, unknown>).moduleName === HOOK_MODULE);
    // The list covers Loader entries, not every installed module. No exact active entry is not proof of absence.
    if (!hooks.length) {
      const malformed = plugins.value.some(row => !row || typeof row.moduleName !== "string" || !row.moduleName);
      return malformed ? report("failed", "inventory_failed") : fromRuntime("failed", "not_loaded");
    }
    if (hooks.length > 1) return fromRuntime("failed", "ambiguous");
    const [hook] = hooks;
    if (hook.enabled === false) return fromRuntime("failed", "disabled");
    if (hook.enabled !== true) return report("failed", "inventory_failed");
    if (hook.fiberPhase === "active") return fromRuntime("ready");
    return fromRuntime("failed", hook.fiberPhase === "failed" ? "load_failed" : "not_loaded");
  } catch (error) {
    signal.throwIfAborted();
    assertAuthorized?.();
    // Never disclose the origin, saved authentication, native error, or inventory.
    if (error instanceof DshConnectionError) {
      if (error.status === 501) return report("unsupported");
      if (error.status === 401) return report("failed", "authorization_required");
      if (error.status === 403) return report("failed", "access_denied");
    }
    return report("failed", error instanceof Error && error.name === "TimeoutError" ? "timeout" : "inventory_failed");
  }
}
