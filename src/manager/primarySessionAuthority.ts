import { randomBytes, timingSafeEqual } from "node:crypto";
import { readAgentSessionBinding, type AgentSessionBindingDescriptor } from "../agentAdapters/agentPluginSessionBinding.js";
import type { GatewayDefinition } from "../shared/gatewayConfigModel.js";
import { resolvePrimaryAgentTarget } from "../shared/routeAgentTargets.js";
import type { GatewayRuntime } from "./runtimeRegistry.js";

type RuntimeOwner = Pick<GatewayRuntime, "definition" | "agentStateGeneration">;
type Descriptors = ReadonlyMap<string, AgentSessionBindingDescriptor>;
type Grant = { key: string; generation?: string; token: string };

function bindingKey(definition: GatewayDefinition, descriptors: Descriptors): string | undefined {
  if (!definition.enabled || !definition.id || definition.agentRoleId || definition.agentRoleDeviceId) return;
  if (!definition.primaryAgentTarget && !definition.primaryAgentAdapter && !definition.agentAdapters?.length) return;
  const target = resolvePrimaryAgentTarget(definition);
  if (!target || target.binding || (target.id === "local:dsh" && definition.dshPrimaryBot)) return;
  const fields = readAgentSessionBinding(descriptors.get(target.provider), definition);
  const sessionId = fields.sessionId?.trim(), name = fields.sessionName?.trim(), workspace = fields.workspace?.trim();
  if (!sessionId || !name || !workspace) return;
  return JSON.stringify([definition.id, target.id, sessionId, name, workspace,
    ...(target.provider === "dsh" ? [definition.dshBaseUrl, definition.dshAgentPreset] : [])]);
}

/** An unbound account can recover only its original local primary task. Never a persona or another Gateway generation. */
export function createPrimarySessionAuthority(descriptors: () => Descriptors) {
  const grants = new WeakMap<RuntimeOwner, Grant>();

  function currentKey(owner: RuntimeOwner, snapshot: GatewayDefinition, mapping = descriptors()) {
    const key = bindingKey(snapshot, mapping);
    return key && (snapshot === owner.definition || key === bindingKey(owner.definition, mapping)) ? key : undefined;
  }

  function matches(grant: Grant, owner: RuntimeOwner, token: string) {
    return owner.agentStateGeneration === grant.generation && Buffer.byteLength(token) === grant.token.length
      && timingSafeEqual(Buffer.from(token), Buffer.from(grant.token));
  }

  return {
    issue(owner: RuntimeOwner | undefined, snapshot: GatewayDefinition, generation = owner?.agentStateGeneration): string {
      if (!owner || !snapshot.enabled || snapshot.agentRoleId || snapshot.agentRoleDeviceId) return "";
      const key = currentKey(owner, snapshot);
      if (!key) return "";
      const prior = grants.get(owner);
      if (prior?.key === key && prior.generation === generation) return prior.token;
      const token = randomBytes(32).toString("base64url");
      grants.set(owner, { key, generation, token });
      return token;
    },

    verify(owner: RuntimeOwner, active: GatewayDefinition | undefined, token: string): boolean {
      const grant = grants.get(owner);
      return Boolean(grant && active && matches(grant, owner, token) && grant.key === currentKey(owner, active));
    },

    /** Only the original successful recovery CAS may advance the binding of a still-running Gateway. */
    committed(owner: RuntimeOwner, previous: GatewayDefinition, next: GatewayDefinition, token: string): void {
      const grant = grants.get(owner);
      if (!grant || !matches(grant, owner, token)) return;
      const mapping = descriptors();
      if (grant.key !== bindingKey(previous, mapping)) return;
      const target = resolvePrimaryAgentTarget(previous);
      const descriptor = target && mapping.get(target.provider);
      const field = descriptor?.sessionBinding?.sessionId;
      if (!field) return;
      const replacement = { ...previous, [field]: readAgentSessionBinding(descriptor, next).sessionId,
        ...(target?.provider === "dsh" ? { dshBaseUrl: next.dshBaseUrl } : {}) };
      const key = currentKey(owner, replacement, mapping);
      if (key) grant.key = key;
    }
  };
}
