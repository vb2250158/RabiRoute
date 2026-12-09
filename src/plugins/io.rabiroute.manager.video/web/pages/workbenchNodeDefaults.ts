import { applyAgentSelection, type WorkbenchAgentEntry, type WorkbenchAgentSelection } from "./workbenchAgentCatalog";

export type NodeModelSelection = Exclude<WorkbenchAgentSelection, { kind: "session" }>;
export type AgentNodeKind = "text" | "agent";
export type MediaNodeKind = "image" | "video" | "audio";
export type WorkbenchNodeDefaults = {
  text?: NodeModelSelection | null;
  agent?: NodeModelSelection | null;
  media?: Record<string, Partial<Record<MediaNodeKind, string>>>;
};

export const nodeDefaultsStorageKey = "rabiroute.workbench.node-model-defaults";
export const requestedTextModelLabel = "DeepSeek V4.1 Flash 1017";

export function readWorkbenchNodeDefaults(): WorkbenchNodeDefaults {
  try {
    const value = JSON.parse(localStorage.getItem(nodeDefaultsStorageKey) ?? "{}");
    return value && typeof value === "object" && !Array.isArray(value) ? value : {};
  } catch {
    return {};
  }
}

export function openCodeTextDefault(models: readonly WorkbenchAgentEntry[]): NodeModelSelection | undefined {
  const matches = models.filter(row => row.kind === "model-service"
    && row.modelProvider?.id.startsWith("api-family:OpenCode:")
    && row.label.toLowerCase() === requestedTextModelLabel.toLowerCase());
  if (matches.length === 1) return { kind: "model-service", id: matches[0]!.provider };
}

export function agentNodeConfig(config: Record<string, unknown>, selection: NodeModelSelection | undefined) {
  return selection ? applyAgentSelection(config, selection) : config;
}
