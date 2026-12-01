import { appendMessageContextToDir, MESSAGE_CONTEXT_CURRENT_FILE, MESSAGE_CONTEXT_DIR } from "../messageContextStore.js";
import { recordDataMutationAudit } from "../observability/dataMutationAudit.js";
import { beginRoleWork } from "../roleLifecycle.js";

export type AutomationMessage = {
  adapter: "automation-message" | "automation-agent" | "heartbeat";
  ruleId: string;
  ruleName?: string;
  eventId: string;
  text: string;
  time: number;
  kind: string;
  routeId?: string;
};

function recordHistoryError(ruleId: string, error: unknown): void {
  recordDataMutationAudit({
    level: "warn", group: "automation", event: "automation_message_history_append_failed",
    owner: "persona-automation", action: "append-message-history",
    target: { type: "automation-rule", id: ruleId },
    dataSource: { kind: "ledger", id: `${MESSAGE_CONTEXT_DIR}/${MESSAGE_CONTEXT_CURRENT_FILE}` }, outcome: "failed", error
  });
}

/** Write the rule's attributed message while the caller owns a role work lease. */
export function recordPersonaAutomationMessage(roleDirectory: string, message: AutomationMessage): void {
  if (!roleDirectory || !message.text.trim()) return;
  const { adapter, ruleId, ruleName, eventId, text, time, kind, routeId } = message;
  try {
    appendMessageContextToDir(roleDirectory, {
      adapter, direction: "system", conversationKey: JSON.stringify([adapter, routeId, ruleId]),
      target: ruleName || ruleId, text, time, kind, messageId: eventId, routeProfileId: routeId
    });
  } catch (error) {
    recordHistoryError(ruleId, error);
  }
}

export async function recordActivePersonaAutomationMessage(roleDirectory: string, message: AutomationMessage): Promise<void> {
  try {
    const release = await beginRoleWork(roleDirectory);
    try { recordPersonaAutomationMessage(roleDirectory, message); }
    finally { await release(); }
  } catch (error) {
    recordHistoryError(message.ruleId, error);
  }
}
