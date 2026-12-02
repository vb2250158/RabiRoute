import { apiDigest } from "./apiOperationContract.js";
import type { SearchLane } from "./unifiedSearch.js";
import type { AgentDeliveryRecord } from "../shared/agentDeliveryRecord.js";

export function agentDeliverySearchLane(
  readRecords: () => AgentDeliveryRecord[],
  roleForTask: (sessionId: string) => string | undefined,
  agent?: string,
): SearchLane {
  return {
    key: "agent-delivery-receipts", source: "messages", agent: agent ?? null,
    async read({ query, signal }) {
      const identifier = query.q.trim().toLowerCase();
      if (query.adapter || !/^[a-z0-9][a-z0-9:._-]{7,299}$/.test(identifier)) {
        return { items: [], version: "filtered", complete: true };
      }
      const items = readRecords().flatMap(record => {
        signal.throwIfAborted();
        const identifiers = [record.deliveryId, record.intentId, record.source.connection?.id,
          record.source.sessionId, record.target.sessionId].filter((id): id is string => Boolean(id));
        if (!identifiers.some(id => id.toLowerCase() === identifier)) return [];
        const roles = [record.target, record.source].flatMap(party =>
          party.kind === "local" && party.sessionId ? [roleForTask(party.sessionId)] : []);
        if (agent && !roles.includes(agent)) return [];
        const role = agent ?? roles.find(Boolean) ?? null;
        const detailUrl = "/api/agent/deliveries/" + encodeURIComponent(record.deliveryId);
        return [{
          source: "messages", kind: "agent_delivery", agent: role, label: "Agent 投递回执",
          excerpt: [record.deliveryId, record.intentId, record.target.sessionId].filter(Boolean).join(" · "),
          origin: { ledger: "agent-deliveries", recordId: record.deliveryId },
          detailUrl, handle: { detailUrl }, searchText: identifiers.join(" "),
          status: record.state, evidence: { observedAt: record.createdAt ?? null },
        }];
      });
      return { items, version: apiDigest(items), complete: true };
    },
  };
}
