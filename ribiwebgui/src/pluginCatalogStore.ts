import { computed, readonly, ref } from "vue";
import { pluginCatalogClient, WebPluginCatalogRequestError, type WebPluginCatalog } from "./pluginCatalogClient";
import { availableWebContributions, type WebPluginCatalogStatus } from "./pluginContributions";
import { resolveWebCommandCatalog } from "./pluginCommands";
import { resolveWebPageCatalog } from "./pluginPages";
import { resolveWebSettingsCatalog, resolveWebStatusCatalog } from "./pluginRenderers";
import { resolveWebThemeCatalog } from "./pluginThemes";
import { gatewayEndpointTypesForWebCatalog } from "./messageEndpoints/messageEndpointCatalog";
import { agentAdapterCatalog } from "./agentAdapters/agentAdapterCatalog";
import { disposeWebPluginModules } from "./pluginModules";

const catalog = ref<WebPluginCatalog | null>(null);
const status = ref<WebPluginCatalogStatus>("idle");
const lastRefreshError = ref("");
let refreshSequence = 0;
let lastReadFailure: WebPluginCatalogRequestError | undefined;
const partial = computed(() => catalog.value?.partial === true);
const diagnostics = computed(() => catalog.value?.diagnostics ?? []);
const contributions = computed<readonly unknown[] | null>(() => (
  catalog.value ? availableWebContributions(catalog.value) : null
));
const commands = computed(() => resolveWebCommandCatalog(contributions.value));
const pages = computed(() => resolveWebPageCatalog(contributions.value, status.value));
const settingsRenderers = computed(() => resolveWebSettingsCatalog(contributions.value));
const gatewayEndpointTypes = computed(() => gatewayEndpointTypesForWebCatalog(catalog.value?.plugins ?? [], settingsRenderers.value));
const agentAdapters = computed(() => agentAdapterCatalog(catalog.value?.plugins ?? [], catalog.value?.contributions ?? [], settingsRenderers.value));
const statusRenderers = computed(() => resolveWebStatusCatalog(contributions.value));
const themes = computed(() => resolveWebThemeCatalog(contributions.value));

function revokeAccess(failure: WebPluginCatalogRequestError): void {
  if (!failure.denied) return;
  refreshSequence++;
  lastReadFailure = failure;
  catalog.value = null;
  status.value = "unavailable";
  lastRefreshError.value = "";
  void disposeWebPluginModules().catch(error => console.error("Web plugin retirement failed after authentication was lost.", error));
}

async function refresh(signal?: AbortSignal): Promise<void> {
  const sequence = ++refreshSequence;
  if (!catalog.value) status.value = "loading";
  try {
    const next = await pluginCatalogClient.readWeb(signal);
    if (sequence !== refreshSequence) return;
    signal?.throwIfAborted();
    lastReadFailure = undefined;
    catalog.value = next;
    status.value = "ready";
    lastRefreshError.value = "";
  } catch (error) {
    if (sequence !== refreshSequence) return;
    const failure = error instanceof WebPluginCatalogRequestError ? error : undefined;
    if (failure?.denied) return revokeAccess(failure);
    // A newer publication superseded this read. Its cancellation says nothing about availability.
    if (signal?.aborted) {
      if (!catalog.value) status.value = "idle";
      return;
    }
    lastReadFailure = failure;
    if (catalog.value) {
      // Catalog availability is distinct from the latest request outcome.
      status.value = "ready";
      lastRefreshError.value = "插件目录暂时无法刷新，正在显示上次读取的界面。";
    } else {
      catalog.value = null;
      status.value = "unavailable";
      lastRefreshError.value = "";
    }
  }
}

function reset(): void {
  refreshSequence++;
  catalog.value = null;
  lastReadFailure = undefined;
  status.value = "idle";
  lastRefreshError.value = "";
}

export const pluginCatalogStore = {
  reset,
  currentCatalog: () => catalog.value,
  lastReadFailure: () => lastReadFailure,
  revokeAccess,
  contributions,
  hasActivePlugin: (pluginId: string) => catalog.value?.plugins.some(plugin => plugin.pluginId === pluginId && plugin.status === "active") === true,
  status: readonly(status),
  lastRefreshError: readonly(lastRefreshError),
  partial,
  diagnostics,
  commands,
  pages,
  settingsRenderers,
  gatewayEndpointTypes,
  agentAdapters,
  statusRenderers,
  themes,
  refresh
};
