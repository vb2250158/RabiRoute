import { isAgentAdapterType } from "./agentAdapterCapabilities.js";

/** Computer identity is independent of its current network address and provider. */
export type AgentInstanceBinding = { instanceId: string; agentId: string; ownerDeviceId?: string };

export type InstanceAgent = {
  agentId: string;
  name: string;
  provider: string;
  enabled: boolean;
  workspace?: string;
  sessionId?: string;
  managedSessionIds?: string[];
  model?: string;
  reasoningEffort?: string;
  routeId?: string;
  configRevision?: string;
  dshBaseUrl?: string;
};

/** Live node evidence only; absence means unverified, not an empty configuration. */
export type AgentPresence = { version: 1; verified: Pick<InstanceAgent, "agentId" | "provider">[] };

export type AgentInstance = {
  agentPresence?: AgentPresence;
  instanceId: string;
  /** RabiLink Manager owning this instance; absent for the current Manager. */
  ownerDeviceId?: string;
  terminalShells?: string[];
  computerCapabilities?: string[];
  computerSettingsDefinitionVersions?: number[];
  computerSettingsIssue?: string;
  computerSettings?: Record<string,unknown>;
  platform?: string;
  /** Manager-owned display alias; empty restores the reported hostname. */
  name?: string;
  hostname?: string;
  local: boolean;
  enabled?: boolean;
  address?: string;
  connected: boolean;
  lastSeenAt?: string;
  version?: string;
  agents: InstanceAgent[];
};

export function agentInstanceDisplayName(instance: Pick<AgentInstance, "instanceId" | "name" | "hostname">): string {
  return instance.name || instance.hostname || instance.instanceId;
}

export function normalizeAgentInstanceBinding(value: unknown): AgentInstanceBinding | undefined {
  if (value == null) return undefined;
  const raw = value as Partial<AgentInstanceBinding>;
  const validId = (id: unknown): id is string => typeof id === "string" && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,191}$/.test(id);
  if (!validId(raw.instanceId) || !validId(raw.agentId)) throw new Error("Agent binding requires stable instanceId and agentId.");
  if (raw.ownerDeviceId !== undefined && !validId(raw.ownerDeviceId)) throw new Error("Invalid Agent instance owner device.");
  return { instanceId: raw.instanceId, agentId: raw.agentId, ...(raw.ownerDeviceId ? { ownerDeviceId: raw.ownerDeviceId } : {}) };
}

export function normalizeAgentInstanceBindings(value: unknown): Record<string, AgentInstanceBinding> | undefined {
  if (value == null) return undefined;
  if (typeof value !== "object" || Array.isArray(value)) throw new Error("Invalid instance bindings.");
  const bindings = Object.fromEntries(Object.entries(value).map(([provider, binding]) => {
    // Query the adapter registry instead of a local list: a hardcoded array is
    // the direct cause of every "new adapter cannot be bound" gap.
    if (!isAgentAdapterType(provider)) throw new Error("Unknown bound Agent provider.");
    const normalized = normalizeAgentInstanceBinding(binding);
    if (!normalized) throw new Error("Empty instance binding.");
    return [provider, normalized];
  }));
  return Object.keys(bindings).length ? bindings : undefined;
}

export function normalizeInstanceAgents(value: unknown): InstanceAgent[] {
  if (!Array.isArray(value) || value.length > 128) throw new Error("Invalid instance Agent catalog.");
  const ids = new Set<string>();
  return value.map(raw => {
    const binding = normalizeAgentInstanceBinding({ instanceId: "instance", agentId: raw?.agentId })!;
    if (ids.has(binding.agentId)) throw new Error("Duplicate instance Agent identity.");
    ids.add(binding.agentId);
    if (typeof raw.provider !== "string" || !raw.provider.trim() || raw.provider.length > 80) throw new Error("Agent provider is required.");
    const text = (value: unknown, limit = 1024) => typeof value === "string" ? value.trim().slice(0, limit) || undefined : undefined;
    return { agentId: binding.agentId, name: text(raw.name, 160) || binding.agentId, provider: raw.provider, enabled: true,
      workspace: text(raw.workspace),
      model: text(raw.model, 160), reasoningEffort: text(raw.reasoningEffort, 32), dshBaseUrl: text(raw.dshBaseUrl) };
  });
}

/** Preserve advertised new desktop capabilities instead of dropping them at the old three-capability boundary. */
export function normalizeComputerCapabilities(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return [...new Set(value.filter((entry): entry is string => typeof entry === "string" && /^[a-z][a-zA-Z0-9.-]{0,63}$/.test(entry)))];
}
