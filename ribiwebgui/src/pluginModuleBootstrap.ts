import { ref } from "vue";
import { activeWebPlugins, type WebPluginCatalogStatus } from "./pluginContributions";
import { prefetchWebPluginModuleCatalog, refreshWebPluginModules, webPluginModulesPending } from "./pluginModules";
import { pluginCatalogStore } from "./pluginCatalogStore";
import { pluginCatalogClient, WebPluginCatalogRequestError } from "./pluginCatalogClient";
import { createPluginCatalogRecovery } from "./pluginCatalogRecovery";

export const catalogRecovery = createPluginCatalogRecovery();
pluginCatalogClient.onDeferredAccessDenied = failure => {
  pluginCatalogStore.revokeAccess(failure);
  catalogRecovery.settled(failure);
};

type Refresh = () => Promise<void>;
type ReportFailure = (message: string, error: unknown) => void;

const pendingRefreshes = ref(0);
const initialRefreshSettled = ref(false);
let catalogFlight: Promise<void> | undefined;
let catalogChangedDuringRead = false;
let initialModuleRead: AbortController | undefined;

async function refreshInitialCatalog(report?: ReportFailure): Promise<void> {
  const controller = new AbortController();
  initialModuleRead = controller;
  const modules = prefetchWebPluginModuleCatalog(controller.signal).then(value => ({ value }), error => ({ error }));
  try {
    await pluginCatalogStore.refresh();
    if (pluginCatalogStore.status.value !== "ready" || catalogChangedDuringRead) return;
    await refreshWebPluginModulesSafely(async () => {
      const result = await modules;
      if (catalogChangedDuringRead || pluginCatalogStore.status.value !== "ready") return;
      if ("error" in result) throw result.error;

      const confirmed = pluginCatalogStore.currentCatalog();
      const snapshot = result.value.catalog.snapshot;
      const active = confirmed ? activeWebPlugins(confirmed) : undefined;
      const instances = result.value.catalog.modules.flatMap(module => module.instances
        .map(instance => [instance.instanceId, module.pluginId, module.version] as const));
      const matches = snapshot && confirmed && snapshot.generation === confirmed.generation
        && snapshot.revision.plugins === confirmed.revision.plugins
        && snapshot.revision.contributions === confirmed.revision.contributions
        && active?.size === instances.length && new Set(instances.map(([id]) => id)).size === instances.length
        && instances.every(([id, pluginId, version]) => {
          const plugin = active.get(id);
          return plugin?.pluginId === pluginId && plugin.manifest.version === version;
        });
      await refreshWebPluginModules({ initialization: "background", presentation: confirmed, prefetched: matches ? result.value : undefined });
    }, report);
  } finally {
    if (initialModuleRead === controller) initialModuleRead = undefined;
    controller.abort();
  }
}

export function refreshWebPluginCatalog(catalogChanged = false): Promise<void> {
  if (catalogFlight) {
    if (catalogChanged) {
      catalogChangedDuringRead = true;
      initialModuleRead?.abort();
    }
    return catalogFlight;
  }
  catalogRecovery.reading();
  let moduleFailure: WebPluginCatalogRequestError | undefined;
  const report: ReportFailure = (message, error) => {
    if (error instanceof WebPluginCatalogRequestError) {
      moduleFailure = error;
      if (error.denied) pluginCatalogStore.revokeAccess(error);
    }
    console.error(message, error);
  };
  catalogFlight = (async () => {
    do {
      catalogChangedDuringRead = false;
      moduleFailure = undefined;
      if (pluginCatalogStore.status.value === "idle") {
        await refreshInitialCatalog(report);
      } else {
        await pluginCatalogStore.refresh();
        // Keep the last confirmed graph intact if its matching catalog could not be read.
        if (!catalogChangedDuringRead && pluginCatalogStore.status.value === "ready" && !pluginCatalogStore.lastRefreshError.value) {
          await refreshWebPluginModulesSafely(undefined, report);
        }
      }
    } while (catalogChangedDuringRead);
  })().finally(() => {
    // A publication may cancel the prefetch just before the first catalog is
    // accepted. Even if its follow-up fails, leave the retry controls available.
    initialRefreshSettled.value = true;
    catalogFlight = undefined;
    catalogRecovery.settled(pluginCatalogStore.lastReadFailure() ?? moduleFailure);
  });
  return catalogFlight;
}

/** Reading a catalog and registering its module graph are distinct startup phases. */
export function webPluginPageLoading(status: WebPluginCatalogStatus): boolean {
  return status === "idle" || status === "loading"
    || (status === "ready" && (!initialRefreshSettled.value || pendingRefreshes.value > 0 || webPluginModulesPending()));
}

/**
 * A broken optional Web Bundle must not prevent the fixed WebGUI host from
 * rendering its recovery controls or other active Bundle pages.
 */
export async function refreshWebPluginModulesSafely(
  refresh: Refresh = () => refreshWebPluginModules({ initialization: "background", presentation: pluginCatalogStore.currentCatalog() }),
  reportFailure: ReportFailure = (message, error) => console.error(message, error)
): Promise<boolean> {
  pendingRefreshes.value++;
  try {
    await refresh();
    return true;
  } catch (error) {
    reportFailure("Web plugin module refresh failed; the fixed WebGUI host remains available.", error);
    return false;
  } finally {
    pendingRefreshes.value--;
    initialRefreshSettled.value = true;
  }
}
