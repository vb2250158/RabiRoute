import type { WebPluginCatalog } from "../../../../ribiwebgui/src/pluginCatalogClient";

export type ModuleDeclaration = {
  type: string;
  capability: string;
  manifest: { type: string; label: string; agentStateReporting?: boolean; capabilities: Record<string, unknown> };
  agentServices?: unknown;
  agentStateReporting?: boolean;
  turnDelivery?: unknown;
  rabiEnhancements?: unknown;
};

// Plugin inventory determines membership. A module can exist before it publishes a contribution.
export function declaredAdapters(catalog: WebPluginCatalog, descriptors: Record<string, ModuleDeclaration>, versions: Record<string, string>) {
  const modules = new Map(catalog.plugins.map(plugin => [plugin.instanceId, plugin]));
  const rows = new Map<string, ModuleDeclaration & { instanceId: string; pluginId: string; version?: string }>();
  for (const value of catalog.contributions) {
    if (!value || typeof value !== "object") continue;
    const item = value as ModuleDeclaration & { kind?: string; instanceId: string; pluginId: string };
    const owner = modules.get(item.instanceId);
    if (item.kind !== "agent-adapter" || !owner || owner.pluginId !== item.pluginId
      || !item.type || !item.capability || !owner.manifest.capabilities.includes(item.capability)
      || item.manifest?.type !== item.type || typeof item.manifest.label !== "string"
      || !item.manifest.capabilities || typeof item.manifest.capabilities !== "object") continue;
    rows.set(JSON.stringify([owner.instanceId, item.capability]), { ...item, version: owner.manifest.version });
  }
  const unavailable: string[] = [];
  for (const { pluginId, instanceId, manifest } of modules.values()) {
    const prefix = "../../../" + pluginId + "/";
    const declaration = descriptors[prefix + "agent-adapter.json"];
    for (const capability of manifest.capabilities) {
      if (!capability.startsWith("agent.adapter.")) continue;
      const key = JSON.stringify([instanceId, capability]);
      // Match the package and release exactly. A different release may declare different features.
      if (declaration && manifest.version && versions[prefix + "rabi.plugin.json"] === manifest.version
        && declaration.capability === capability && declaration.type === declaration.manifest.type) {
        const { agentServices, turnDelivery, rabiEnhancements, agentStateReporting } = declaration;
        rows.set(key, { instanceId, pluginId, version: manifest.version, type: declaration.type, capability,
          manifest: { ...declaration.manifest, agentStateReporting,
            capabilities: { ...declaration.manifest.capabilities, agentServices, turnDelivery, rabiEnhancements } }
        });
      } else if (!rows.has(key)) unavailable.push(pluginId);
    }
  }
  return { declarations: [...rows.values()], unavailable };
}
