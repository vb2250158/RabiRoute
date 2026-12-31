import type { GatewayDefinition, PersonaAutomationRuleDefinition } from "../../../../../ribiwebgui/src/types";
import { automationRulesForGateway, defaultHeartbeatSchedule, syncAutomationRuleProjection } from "../../../../../ribiwebgui/src/utils/gatewayHelpers";
import { browserUuid } from "../../../../../ribiwebgui/src/browserUuid";

type AutomationTriggerType = PersonaAutomationRuleDefinition["trigger"]["type"];
type AutomationActionType = PersonaAutomationRuleDefinition["action"]["type"];

export function newAutomationAction(type: AutomationActionType): PersonaAutomationRuleDefinition["action"] {
  switch (type) {
    case "run_script": return { type, scriptPath: "", arguments: [], timeoutSeconds: 300 };
    case "run_workflow": return { type, projectId: "", canvasId: "" };
    case "record_history": return { type };
    case "deliver_agent": return { type, target: { kind: "recipient", recipientId: "primary" }, message: "", template: "" };
  }
}

export function newAutomationDraft(gateway: GatewayDefinition, triggerType: AutomationTriggerType, actionType: AutomationActionType): PersonaAutomationRuleDefinition {
  return {
    id: `automation-${browserUuid()}`,
    name: triggerType === "schedule" ? "新定时任务" : "新消息动作",
    enabled: true,
    trigger: triggerType === "schedule"
      ? { type: "schedule", schedule: defaultHeartbeatSchedule(gateway, "触发时间") }
      : { type: "message", routeKinds: [], targetGroupId: "", allowedSpeakerNames: [], regex: "" },
    action: newAutomationAction(actionType)
  };
}

export function applyAutomationPatch(current: PersonaAutomationRuleDefinition, patch: Partial<PersonaAutomationRuleDefinition>): PersonaAutomationRuleDefinition {
  const trigger = patch.trigger ?? current.trigger;
  return {
    ...current,
    ...patch,
    trigger: patch.enabled !== undefined && trigger.type === "schedule"
      ? { ...trigger, schedule: { ...trigger.schedule, enabled: patch.enabled } }
      : trigger,
    action: patch.action ?? current.action
  };
}

export function createRoleEditorActions(read: () => GatewayDefinition | null, touch: () => void) {
  const selectedGateway = { get value() { return read(); } };
  function insertAutomation(draft: PersonaAutomationRuleDefinition): string | undefined {
    const gateway = selectedGateway.value;
    if (!gateway) return undefined;
    const automations = gateway.automationRules ?? automationRulesForGateway(gateway);
    if (automations.some(rule => rule.id === draft.id)) return draft.id;
    automations.push(draft);
    syncAutomationRuleProjection(gateway);
    touch();
    return draft.id;
  }

  function addAutomation(triggerType: AutomationTriggerType, actionType: AutomationActionType): string | undefined {
    const gateway = selectedGateway.value;
    return gateway ? insertAutomation(newAutomationDraft(gateway, triggerType, actionType)) : undefined;
  }

  function updateAutomation(ruleId: string, patch: Partial<PersonaAutomationRuleDefinition>): void {
    const gateway = selectedGateway.value;
    if (!gateway) return;
    const automations = gateway.automationRules ?? automationRulesForGateway(gateway);
    const index = automations.findIndex(rule => rule.id === ruleId);
    if (index < 0) return;
    automations[index] = applyAutomationPatch(automations[index], patch);
    syncAutomationRuleProjection(gateway);
    touch();
  }

  function removeAutomation(ruleId: string): void {
    const gateway = selectedGateway.value;
    if (!gateway) return;
    const automations = gateway.automationRules ?? automationRulesForGateway(gateway);
    const index = automations.findIndex(rule => rule.id === ruleId);
    if (index < 0) return;
    automations.splice(index, 1);
    syncAutomationRuleProjection(gateway);
    touch();
  }

  return { addAutomation, insertAutomation, updateAutomation, removeAutomation };
}
