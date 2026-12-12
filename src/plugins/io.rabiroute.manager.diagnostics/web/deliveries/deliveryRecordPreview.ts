import type { AgentDeliveryRecordPage, AgentDeliveryRecordParty } from "@shared/agentDeliveryRecord";
import type { AgentInstance } from "@shared/agentInstance";

export const deliveryFirstPageSize = 50;

function previewParty({ kind, connection, instanceId, nodeId, provider, sessionId }: AgentDeliveryRecordParty): AgentDeliveryRecordParty {
  return { kind, instanceId, nodeId, provider, sessionId,
    ...(connection && { connection: { id: connection.id, transport: connection.transport, managerInstanceId: connection.managerInstanceId } })
  };
}

/** Keep the first list page displayable without storing readback evidence or provider error text. */
export function deliveryRecordPreview(page: AgentDeliveryRecordPage): AgentDeliveryRecordPage {
  const { scope, nodeId, connected, includesDisconnectedNodeQueues } = page.coverage;
  return {
    observedAt: page.observedAt,
    coverage: { scope, nodeId, connected, includesDisconnectedNodeQueues },
    records: page.records.slice(0, deliveryFirstPageSize)
      .map(({ id, deliveryId, intentId, state, source, target, ownerScope, createdAt, updatedAt, managerCancelPending }) => ({
        id, deliveryId, intentId, state, source: previewParty(source), target: previewParty(target),
        ownerScope, createdAt, updatedAt, managerCancelPending
      }))
  };
}

export function deliveryComputerPreview(instances: AgentInstance[]): AgentInstance[] {
  return instances.map(({ instanceId, name, hostname, local, connected }) => ({
    instanceId, name, hostname, local, connected, agents: []
  }));
}
