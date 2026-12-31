import { ref } from "vue";
import { matchesWebPluginModuleCatalog, type WebPluginCatalogStatus } from "./pluginContributions";
import { disposeWebPluginModules, prefetchWebPluginModuleCatalog, refreshWebPluginModules, webPluginModulesPending } from "./pluginModules";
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

const progress = ref({ pending: 0, settled: false });
type CatalogRead = {
  owner: AbortController;
  speculative?: AbortController;
  changed: boolean;
  done?: Promise<void>;
};
let current: CatalogRead | undefined;
let trailingRefresh: ReturnType<typeof setTimeout> | undefined;

async function refreshInitialCatalog(read: CatalogRead, report: ReportFailure): Promise<void> {
  const controller = new AbortController();
  read.speculative = controller;
  const modules = prefetchWebPluginModuleCatalog(controller.signal).then(value => ({ value }), error => {
    // An explicit rejection must win even while the directory is waiting for its body.
    if (read.speculative === controller && !read.owner.signal.aborted && error instanceof WebPluginCatalogRequestError && error.denied) {
      report("Web plugin module access denied.", error);
      controller.abort();
    }
    return { error };
  });
  try {
    await pluginCatalogStore.refresh(controller.signal);
    if (controller.signal.aborted || pluginCatalogStore.status.value !== "ready") return;
    await refreshWebPluginModulesSafely(async () => {
      const result = await modules;
      if (controller.signal.aborted || pluginCatalogStore.status.value !== "ready") return;
      if ("error" in result) throw result.error;
      const confirmed = pluginCatalogStore.currentCatalog();
      const matches = matchesWebPluginModuleCatalog(result.value.catalog, confirmed);
      await refreshWebPluginModules({ initialization: "background", presentation: confirmed, prefetched: matches ? result.value : undefined });
    }, report);
  } finally {
    read.speculative = undefined;
    controller.abort();
  }
}

export function refreshWebPluginCatalog(catalogChanged = false): Promise<void> {
  if (current?.done) {
    if (catalogChanged) {
      current.changed = true;
      current.speculative?.abort();
    }
    return current.done;
  }
  clearTimeout(trailingRefresh);
  catalogRecovery.reading();
  const read: CatalogRead = { owner: new AbortController(), changed: false };
  current = read;
  let moduleFailure: WebPluginCatalogRequestError | undefined;
  const report: ReportFailure = (message, error) => {
    if (read.owner.signal.aborted) return;
    if (error instanceof WebPluginCatalogRequestError) {
      moduleFailure = error;
      if (error.denied) pluginCatalogStore.revokeAccess(error);
    }
    console.error(message, error);
  };
  read.done = (async () => {
    // A burst may supersede the speculative pair. Finish a confirmed read even
    // during a stream of notifications so a busy host cannot starve startup.
    for (let pass = 0; pass < 2; pass++) {
      read.changed = false;
      moduleFailure = undefined;
      if (pass === 0 && pluginCatalogStore.status.value === "idle") {
        await refreshInitialCatalog(read, report);
        // EventSource can deliver consecutive publications as separate tasks. Abort
        // stale prefetches immediately, then collect the burst before resampling once.
        if (read.changed && !read.owner.signal.aborted && !pluginCatalogStore.lastReadFailure()?.denied) {
          await new Promise<void>(resolve => setTimeout(resolve, 40));
          if (read.owner.signal.aborted) break;
        }
      } else {
        await pluginCatalogStore.refresh(read.owner.signal);
        if (!read.owner.signal.aborted && pluginCatalogStore.status.value === "ready" && !pluginCatalogStore.lastRefreshError.value) {
          await refreshWebPluginModulesSafely(undefined, report);
        }
      }
      if (read.owner.signal.aborted || !read.changed || pluginCatalogStore.lastReadFailure()?.denied) break;
    }
  })().finally(() => {
    if (current !== read) return;
    progress.value.settled = true;
    current = undefined;
    const failure = pluginCatalogStore.lastReadFailure() ?? moduleFailure;
    catalogRecovery.settled(failure);
    // Retain one trailing notification, without extending the promise awaited by navigation.
    if (read.changed && !failure) {
      trailingRefresh = setTimeout(() => { void refreshWebPluginCatalog(); }, 250);
    }
  });
  return read.done;
}

export function disposeWebPluginCatalog(): Promise<void> {
  clearTimeout(trailingRefresh);
  const read = current;
  current = undefined;
  read?.owner.abort();
  read?.speculative?.abort();
  pluginCatalogStore.reset();
  progress.value = { pending: 0, settled: false };
  return disposeWebPluginModules();
}

/** Reading a catalog and registering its module graph are distinct startup phases. */
export function webPluginPageLoading(status: WebPluginCatalogStatus): boolean {
  return status === "idle" || status === "loading"
    || (status === "ready" && (!progress.value.settled || progress.value.pending > 0 || webPluginModulesPending(pluginCatalogStore.currentCatalog())));
}

/**
 * A broken optional Web Bundle must not prevent the fixed WebGUI host from
 * rendering its recovery controls or other active Bundle pages.
 */
export async function refreshWebPluginModulesSafely(
  refresh: Refresh = () => refreshWebPluginModules({ initialization: "background", presentation: pluginCatalogStore.currentCatalog() }),
  reportFailure: ReportFailure = (message, error) => console.error(message, error)
): Promise<boolean> {
  const session = progress.value;
  session.pending++;
  try {
    await refresh();
    return true;
  } catch (error) {
    reportFailure("Web plugin module refresh failed; the fixed WebGUI host remains available.", error);
    return false;
  } finally {
    session.pending--;
    session.settled = true;
  }
}
