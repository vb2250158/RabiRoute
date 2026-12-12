import { ref } from "vue";
import { activeWebPlugins, type WebPluginCatalogStatus } from "./pluginContributions";
import { prefetchWebPluginModuleCatalog, refreshWebPluginModules, webPluginModulesPending } from "./pluginModules";
import { pluginCatalogStore } from "./pluginCatalogStore";

type Refresh = () => Promise<void>;
type ReportFailure = (message: string, error: unknown) => void;

const pendingRefreshes = ref(0);
const initialRefreshSettled = ref(false);
let catalogFlight: Promise<void> | undefined;
let catalogChangedDuringRead = false;
let initialModuleRead: AbortController | undefined;

async function refreshInitialCatalog(): Promise<void> {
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
      await refreshWebPluginModules({ initialization: "background", prefetched: matches ? result.value : undefined });
    });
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
  catalogFlight = (async () => {
    do {
      catalogChangedDuringRead = false;
      if (pluginCatalogStore.status.value === "idle") {
        await refreshInitialCatalog();
      } else {
        await pluginCatalogStore.refresh();
        if (pluginCatalogStore.status.value === "ready") await refreshWebPluginModulesSafely();
      }
    } while (catalogChangedDuringRead);
  })().finally(() => { catalogFlight = undefined; });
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
  refresh: Refresh = () => refreshWebPluginModules({ initialization: "background" }),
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
