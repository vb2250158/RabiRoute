import type { MessageServiceInstance } from "../messageEndpoints/messageServiceDirectory.js";
import type { GatewayDefinition } from "../shared/gatewayConfigModel.js";
import type { GatewayRuntimeState } from "../shared/gatewayRuntimeState.js";
import { indexNapcatAccounts, napcatObservation, napcatAccountLabel, type MessageAccountState } from "../shared/messageAccountState.js";
import type { GatewayDiagnosticsSnapshotRead } from "./gatewayDiagnosticsSnapshot.js";

type Row = Record<string, unknown>;
function row(value: unknown): Row | undefined {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Row : undefined;
}

/** Read one published snapshot. No status-file access, diagnostics serialization or role enumeration. */
export function messageAccountStates(
  instances: readonly MessageServiceInstance[],
  routes: readonly GatewayDefinition[],
  snapshot: Pick<GatewayDiagnosticsSnapshotRead, "records" | "state" | "refreshError">,
  runtimeFor: (id: string) => GatewayRuntimeState | undefined
): MessageAccountState[] {
  const routesById = new Map(routes.map(route => [route.id, route]));
  const configuredAccounts = new Map<string, NonNullable<GatewayDefinition["napcatInstances"]>[number]>();
  for (const route of routes) {
    for (const account of route.napcatInstances ?? []) {
      configuredAccounts.set(JSON.stringify([route.id, account.id]), account);
    }
  }
  const fresh = !snapshot.refreshError && (snapshot.state === "ready" || snapshot.state === "refreshing");
  const records = new Map(fresh ? snapshot.records.map(item => [item.id, item] as const) : []);
  // The worker shares the Manager-wide QQ array between all rows of one snapshot.
  const accounts = new Map<unknown[], ReturnType<typeof indexNapcatAccounts>>();
  const savedAccounts = new Map<string, Map<string, Row | undefined> | undefined>();
  return instances.map(({ gatewayId, adapter, instanceId, acceptsLegacyInstance, name }) => {
    const route = routesById.get(gatewayId);
    const result: MessageAccountState = { gatewayId, adapter, instanceId, enabled: !!route && route.enabled !== false };
    if (!route) return result;
    const current = runtimeFor(gatewayId);
    const saved = records.get(gatewayId);
    const matching = current?.id === gatewayId && !!saved && saved.pid === current.pid
      && saved.startedAt === current.startedAt && saved.lifecycleState === current.lifecycleState;
    const status = matching && current.running && (current.pid !== null || !!current.startedAt)
      ? row(saved.gatewayStatus) : undefined;
    if (current?.id === gatewayId) result.running = current.running;
    const roleId = route.agentRoleId?.trim();
    if (roleId) {
      result.roleId = roleId;
      const role = matching ? row(saved.roleInfo) : undefined;
      if (route.agentRoleDeviceId) result.remoteRole = true;
      else if (role?.selectedRoleId === roleId && !role.selectedRoleDeviceId && typeof role.selectedRoleTitle === "string") {
        result.roleTitle = role.selectedRoleTitle;
      }
    }
    let connection: Row | undefined;
    if (adapter === "napcat" && instanceId) {
      const configured = configuredAccounts.get(JSON.stringify([gatewayId, instanceId]));
      if (!configured || configured.enabled === false) result.enabled = false;
      if (status && configured) {
        // A connection can switch accounts without changing process or port.
        // The cached configuration and the live observation are different records.
        const cached = saved?.napcatInstances;
        if (Array.isArray(cached) && !savedAccounts.has(gatewayId)) {
          savedAccounts.set(gatewayId, indexNapcatAccounts(cached, gatewayId).get(gatewayId));
        }
        const previous = savedAccounts.get(gatewayId)?.get(instanceId);
        if (cached === undefined || (previous
          && String(previous.botUserId ?? "").trim() === String(configured.botUserId ?? "").trim()
          && (previous.gatewayPort === undefined || previous.gatewayPort === configured.gatewayPort))) {
          const list = status.napcatInstances;
          if (Array.isArray(list) && !accounts.has(list)) accounts.set(list, indexNapcatAccounts(list));
          connection = napcatObservation({ gatewayId, instanceId, acceptsLegacyInstance },
            Array.isArray(list) ? accounts.get(list) : undefined, status.napcat, route.napcatInstances?.length);
        }
      }
      result.label = napcatAccountLabel(name, configured, connection);
    } else if (status && (!instanceId || acceptsLegacyInstance)) {
      const adapters = row(status.messageAdapters);
      if (adapters && Object.hasOwn(adapters, adapter)) connection = row(adapters[adapter]);
      else if (Object.hasOwn(status, adapter)) connection = row(status[adapter]);
    }
    if (connection?.enabled === false) result.enabled = false;
    for (const field of ["connected", "loggedIn", "authenticated"] as const) {
      if (typeof connection?.[field] === "boolean") result[field] = connection[field];
    }
    return result;
  });
}
