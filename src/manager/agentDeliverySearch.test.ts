import assert from "node:assert/strict";
import test from "node:test";
import { agentDeliverySearchLane } from "./agentDeliverySearch.js";
import type { AgentDeliveryRecord } from "../shared/agentDeliveryRecord.js";

test("old connection IDs and current delivery IDs find original receipts within verified role scope", async () => {
  const rows: AgentDeliveryRecord[] = [{
    id: "agent-original-1", deliveryId: "agent-original-1", intentId: "caller-original-1",
    state: "awaiting_confirmation", ownerScope: "manager",
    source: { kind: "connection", connection: { managerInstanceId: "manager", transport: "local", id: "test-connection-1" } },
    target: { kind: "local", provider: "codex", sessionId: "test-session-1" },
  }];
  const read = (q: string, role?: string) => agentDeliverySearchLane(
    () => rows, session => session === "test-session-1" ? "Role" : undefined, role,
  ).read({ signal: new AbortController().signal, query: { q } } as Parameters<ReturnType<typeof agentDeliverySearchLane>["read"]>[0]);
  for (const id of ["test-connection-1", "AGENT-ORIGINAL-1", "caller-original-1", "test-session-1"]) {
    const [item] = (await read(id, "Role")).items;
    assert.equal(item?.detailUrl, "/api/agent/deliveries/agent-original-1");
    assert.equal(item?.status, "awaiting_confirmation");
  }
  assert.deepEqual((await read("test-connection-1", "Other")).items, []);
  assert.deepEqual((await read("test-connection")).items, []);
});
