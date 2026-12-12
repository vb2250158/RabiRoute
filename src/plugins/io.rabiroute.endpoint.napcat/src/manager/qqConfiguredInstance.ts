import { normalizeNapCatInstances, validateNapcatRouteCardinality, type GatewayDefinition, type NapCatInstanceDefinition } from "@rabiroute/host-api/shared/gatewayConfigModel";

export const QQ_INSTANCE_ID_QUERY = { type: "string", minLength: 1, maxLength: 256 } as const;

/** An omitted instance ID is safe only when the exact Route has one enabled account. */
export function selectEnabledQqInstance(definition: GatewayDefinition, instanceId: string | undefined): NapCatInstanceDefinition | undefined {
  try {
    validateNapcatRouteCardinality(definition);
    const enabled = normalizeNapCatInstances(definition).filter(instance => instance.enabled !== false);
    if (instanceId !== undefined) return enabled.find(instance => instance.id === instanceId);
    return enabled.length === 1 ? enabled[0] : undefined;
  } catch { return undefined; }
}

export function sameEnabledQqInstance(definition: GatewayDefinition, instanceId: string | undefined, original: NapCatInstanceDefinition): boolean {
  const selected = selectEnabledQqInstance(definition, instanceId);
  return Boolean(selected && selected.id === original.id && selected.httpUrl === original.httpUrl
    && (selected.accessToken ?? "") === (original.accessToken ?? "") && selected.botUserId === original.botUserId);
}
