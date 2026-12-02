import type { PreparedEndpointDelivery } from "../agentRequests/endpointDelivery.js";
import type { AgentThreadRequest, AgentThreadRequestResult } from "../agentThreads.js";
import { appendPersonaChatReply } from "../personaChatHistory.js";
import { chatTaskOwner } from "../shared/personaChatHistory.js";
import { RABI_MESSAGE_UNKNOWN } from "../shared/rabiMessage.js";
import type { PersonaChatTaskMetadataContext } from "../plugins/io.rabiroute.manager.persona/src/manager/personaChatTaskMetadata.js";

type DeliveryHistoryDependencies = {
  roleForTask: (sessionId: string, workspace?: string) => string | undefined;
  roleDir: (roleId: string) => string;
  changed: (roleId: string) => void;
  readDeliveryParties?: PersonaChatTaskMetadataContext["readDeliveryParties"];
};

export async function recordPersonaAgentDelivery(
  request: AgentThreadRequest,
  result: AgentThreadRequestResult,
  dependencies: DeliveryHistoryDependencies
): Promise<void> {
  const delivery = result.data.delivery as { deliveryId?: string; status?: string } | undefined;
  const source = result.data.source as { threadId?: string; threadName?: string; workspace?: string } | undefined;
  if (request.messageSource?.type !== "agent" && request.messageSource?.type !== "agent_hook") return;
  const sessionId = source?.threadId || request.sourceThreadId;
  const targetSessionId = String(result.data.threadId || "");
  const text = request.prompt?.trim() || [request.result, request.nextAction].filter(Boolean).join("\n");
  if (!delivery?.deliveryId || !sessionId || !targetSessionId || !text) return;
  if (!["delivered", "unconfirmed", "accepted"].includes(delivery.status || "")) return;
  let parties;
  try { parties = dependencies.readDeliveryParties?.([delivery.deliveryId]).get(delivery.deliveryId); }
  catch { /* Delivery already happened; metadata failure must not invite a resend. */ }
  const target = result.data.thread as { id?: string; title?: string } | undefined;
  const roleIds = new Set([
    dependencies.roleForTask(sessionId, source?.workspace || request.messageSource.workspace),
    dependencies.roleForTask(targetSessionId, request.cwd)
  ].filter((id): id is string => Boolean(id)));
  for (const roleId of roleIds) {
    const added = await appendPersonaChatReply(dependencies.roleDir(roleId), {
      kind: "agent_delivery", sessionId, targetSessionId, text,
      sessionTitle: source?.threadName || request.messageSource.sessionName,
      targetSessionTitle: target?.id === targetSessionId ? target.title : parties?.target.threadId === targetSessionId ? parties.target.threadName : undefined,
      sourceTaskOwner: parties?.source.threadId === sessionId ? chatTaskOwner(parties.source) : undefined,
      targetTaskOwner: parties?.target.threadId === targetSessionId ? chatTaskOwner(parties.target) : request.instanceBinding ? {
        kind: "instance", provider: request.agentAdapter || "codex", agentId: request.instanceBinding.agentId, nodeId: request.instanceBinding.instanceId
      } : undefined,
      deliveryId: delivery.deliveryId,
      deliveryStatus: delivery.status === "unconfirmed" ? "unconfirmed" : "delivered"
    });
    if (added) dependencies.changed(roleId);
  }
}

/** Project a confirmed endpoint receipt, including receipts recovered after the original request. */
export async function recordCommittedEndpointHistory(
  delivery: PreparedEndpointDelivery,
  dependencies: DeliveryHistoryDependencies,
): Promise<void> {
  const { source, target } = delivery.preparation;
  const connection = delivery.source.kind === "connection" ? delivery.source : undefined;
  const sessionId = source.threadId || connection?.id;
  const targetSessionId = delivery.target.sessionId;
  const prompt = delivery.prompt.replace(/\r\n/g, "\n");
  const body = /^(?:## 消息源|\[消息源\])\n[\s\S]*?\n\n(?:## 消息内容|\[消息内容\])\n/.exec(prompt);
  const footer = body ? prompt.lastIndexOf("\n\n[回传参数]\n") : -1;
  const text = prompt.slice(body?.[0].length ?? 0, footer >= (body?.[0].length ?? 0) ? footer : undefined).trim();
  if (!sessionId || !targetSessionId || !text) return;
  const roles = new Set([
    delivery.source.kind === "local" || (connection?.transport === "local" && source.threadId)
      ? dependencies.roleForTask(sessionId, source.workspace) : undefined,
    delivery.target.kind === "local" ? dependencies.roleForTask(targetSessionId, target.workspace) : undefined,
  ].filter((role): role is string => Boolean(role)));
  for (const roleId of roles) {
    const added = await appendPersonaChatReply(dependencies.roleDir(roleId), {
      kind: "agent_delivery", sessionId, targetSessionId, text,
      deliveryId: delivery.deliveryId, deliveryStatus: "delivered",
      deliveryAliases: [delivery.callerDeliveryId, connection?.id, delivery.preparation.requestId]
        .filter((id): id is string => Boolean(id)),
      sourceTaskOwner: chatTaskOwner(source), targetTaskOwner: chatTaskOwner(target),
      sessionTitle: source.threadName || (connection ? RABI_MESSAGE_UNKNOWN : undefined),
      targetSessionTitle: target.threadName,
    });
    if (added) dependencies.changed(roleId);
  }
}
