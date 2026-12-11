import type { AgentAdapterType, GatewayDefinition } from "./types";
import { addRemoteAgentTarget, configuredRouteAgentTarget, isRouteAgentTargetEnabled, localAgentTargetKey, normalizeRouteAgentTargets, removeRouteAgentTarget, type AgentTargetSession } from "@shared/routeAgentTargets";

/** Route drafts use the same target identity and migration rules as Manager. */
export function addRouteAgent(gateway: GatewayDefinition, provider: AgentAdapterType, instanceId?: string, agentId?: string, ownerDeviceId?: string): void {
  // Resolve any legacy primary against the original members, then keep it while adding the connection.
  const current = normalizeRouteAgentTargets({
    ...gateway,
    agentAdapters: gateway.agentAdapters ?? (gateway.primaryAgentAdapter || gateway.primaryAgentTarget ? undefined : [])
  });
  const next = instanceId && agentId
    ? addRemoteAgentTarget(current, { provider, instanceId, agentId, ...(ownerDeviceId ? { ownerDeviceId } : {}) })
    : normalizeRouteAgentTargets({ ...current, agentAdapters: [...current.agentAdapters, provider] });
  applyRouteAgentDraft(gateway, next);
}

const withoutSelectableSession = new Set(["aider", "deviceAgent", "marvis", "trae", "voice-assistant", "warp", "windsurf", "zed"]);
const sessionAndWorkspaceRequired = new Set(["antigravityCli", "doubaoCli", "dsh", "minimaxCode", "workbuddy"]);

function filled(value: string | undefined): boolean {
  return Boolean(value?.trim());
}

/** Check saved requirements for this target. Availability and sign-in belong to connection status. */
export function routeAgentNeedsPrimarySetup(gateway: GatewayDefinition, targetId: string): boolean {
  const target = configuredRouteAgentTarget(normalizeRouteAgentTargets(gateway), targetId);
  if (!target || withoutSelectableSession.has(target.provider)) return false;
  if (target.binding) {
    if (!target.binding.ownerDeviceId) return false; // Registered remote instances own their configuration.
    return !filled(target.sessionId) || (sessionAndWorkspaceRequired.has(target.provider) && !filled(target.workspace));
  }
  const pluginFields = gateway as GatewayDefinition & {
    antigravityCliSessionId?: string;
    antigravityCliCwd?: string;
    doubaoCliSessionId?: string;
    doubaoCliCwd?: string;
    minimaxCodeSessionId?: string;
    minimaxCodeCwd?: string;
  };
  switch (target.provider) {
    case "antigravityCli":
      return !filled(pluginFields.antigravityCliSessionId) || !filled(pluginFields.antigravityCliCwd);
    case "doubaoCli":
      return !filled(pluginFields.doubaoCliSessionId) || !filled(pluginFields.doubaoCliCwd);
    case "minimaxCode":
      return !filled(pluginFields.minimaxCodeSessionId) || !filled(pluginFields.minimaxCodeCwd);
    case "dsh":
      if (gateway.dshPrimaryBot?.agentTargetId === targetId
        && filled(gateway.dshPrimaryBot.botScopeId) && filled(gateway.dshPrimaryBot.botId)) return false;
      return !filled(gateway.dshSessionId) || !filled(gateway.dshCwd);
    case "workbuddy":
      return !filled(gateway.workbuddySessionId) || !filled(gateway.workbuddyCwd);
    case "astrbot":
      return !filled(gateway.astrbotUrl) || !filled(gateway.astrbotSessionId);
    case "grokBot": {
      const id = gateway.grokBotSessionId?.trim();
      return !id || (!id.startsWith("grokBot:") && !filled(gateway.grokBotAgentId));
    }
    case "qoder":
      return filled(gateway.qoderSessionId) && !gateway.qoderResumeArgs?.includes("{sessionId}");
    default:
      return false;
  }
}

export function removeRouteAgent(gateway: GatewayDefinition, targetId: string): void {
  applyRouteAgentDraft(gateway, removeRouteAgentTarget(gateway, targetId));
}

/** Update only this Route's selected remote reference; never mutate a target Manager's Route or provider-wide defaults. */
export function selectPeerRouteSession(gateway: GatewayDefinition, targetId: string, session: AgentTargetSession): void {
  const normalized = normalizeRouteAgentTargets(gateway);
  const target = normalized.remoteAgentTargets.find(item => item.id === targetId && item.ownerDeviceId);
  if (!target) throw new Error("远端主机目标已移除，请刷新后选择。");
  applyRouteAgentDraft(gateway, normalizeRouteAgentTargets({ ...normalized,
    remoteAgentTargets: normalized.remoteAgentTargets.map(item => item.id === targetId ? { ...item, ...session } : item) }));
}

export function selectRouteAgent(gateway: GatewayDefinition, targetId: string): void {
  const current = normalizeRouteAgentTargets(gateway);
  const exists = current.agentAdapters.some(provider => localAgentTargetKey(provider) === targetId)
    || current.remoteAgentTargets.some(target => target.id === targetId);
  if (!exists || !isRouteAgentTargetEnabled(current, targetId)) return;
  applyRouteAgentDraft(gateway, normalizeRouteAgentTargets({ ...current, primaryAgentTarget: targetId }));
}

export function applyRouteAgentDraft(gateway: GatewayDefinition, normalized = normalizeRouteAgentTargets(gateway)): void {
  Object.assign(gateway, normalized);
  delete gateway.agentInstanceBindings;
  if (!normalized.disabledAgentTargets) delete gateway.disabledAgentTargets;
}
