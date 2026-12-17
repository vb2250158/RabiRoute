import type { AvailablePluginPackage, ManagedPlugin, RemovedPluginInstance } from "./pluginManagementClient";

export type PluginFamily = "agent" | "endpoint" | "service";
export type PluginEnabledFilter = "all" | "enabled" | "disabled";

export function pluginFamily(plugin: ManagedPlugin): PluginFamily {
  const capabilities = plugin.manifest.capabilities;
  if (plugin.pluginId.startsWith("io.rabiroute.agent.") || capabilities.some(key => key.startsWith("agent.adapter."))) return "agent";
  if (plugin.pluginId.startsWith("io.rabiroute.endpoint.") || capabilities.some(key => key.startsWith("endpoint."))) return "endpoint";
  return "service";
}

export function pluginMatches(plugin: ManagedPlugin, family: PluginFamily | "all", enabled: PluginEnabledFilter) {
  return (family === "all" || family === pluginFamily(plugin))
    && (enabled === "all" || plugin.enabled === (enabled === "enabled"));
}

export function recoveryPackages(
  removed: readonly RemovedPluginInstance[],
  plugins: readonly ManagedPlugin[],
  packages: readonly AvailablePluginPackage[],
) {
  // Recovery never replaces a configured or retiring instance, or substitutes another release.
  return removed.filter(item => !plugins.some(plugin =>
    plugin.instanceId === item.instanceId || plugin.pluginId === item.pluginId,
  )).map(item => ({
    ...item,
    pack: packages.find(pack => pack.pluginId === item.pluginId && pack.version === item.version && !pack.instanceIds.length),
  }));
}
