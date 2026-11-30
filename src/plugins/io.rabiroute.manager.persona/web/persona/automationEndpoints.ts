import { ALL_DAY_SOURCES, hasRecordingSources, type AllDaySettings } from "@shared/allDayRecording";
import type { PersonaAutomationRuleDefinition } from "../../../../../ribiwebgui/src/types";
import { MESSAGE_EVENT_CATEGORIES, RECORDING_CAPTURE_TYPES, VOICE_RECEIVED_ROUTE_KIND } from "../../../../shared/personaEventTypes";

// Shared by the rule list and editor so every category has the same meaning.
export const automationEndpoints: Array<{ value: string; title: string; english: string; icon: string; routeKinds: string[] }> = [
  ...MESSAGE_EVENT_CATEGORIES.map(category => ({
    ...category,
    ...(category.value === "weixin" ? { title: "微信机器人", english: "WeChat Bot" } : {}),
    routeKinds: category.value === "speech" ? [...category.routeKinds, VOICE_RECEIVED_ROUTE_KIND] : [...category.routeKinds]
  })),
  ...RECORDING_CAPTURE_TYPES.map(type => ({ ...type, routeKinds: [type.routeKind] }))
];

export function automationTriggerOptions(configured: ReadonlySet<string>, recording?: AllDaySettings) {
  const available = new Set(["schedule", "webhook", ...configured]);
  if (recording) {
    for (const source of ALL_DAY_SOURCES) {
      if (recording.sources[source]) available.add(source);
    }
    if (recording.mobileDeviceIds.length) available.add("mobile");
    if (hasRecordingSources(recording)) available.add("session");
  }
  return automationEndpoints.filter(option => available.has(option.value));
}

export function automationEndpoint(rule: PersonaAutomationRuleDefinition): string {
  if (rule.trigger.type === "schedule") return "schedule";
  const kinds = rule.trigger.routeKinds ?? [];
  const endpointType = "endpointType" in rule.trigger ? rule.trigger.endpointType : undefined;
  // Persisted rules keep their filters; only the retired display category is mapped.
  const currentEndpointType = endpointType === "fennenote" ? "speech" : endpointType;
  const explicit = automationEndpoints.find(option => option.value === currentEndpointType);
  // Empty kinds match all messages, including legacy rules without an endpoint.
  if (explicit && explicit.value !== "schedule"
    && (explicit.routeKinds.length === 0 || kinds.some(kind => explicit.routeKinds.includes(kind)))) return explicit.value;
  return automationEndpoints.find(option => option.value !== "schedule"
    && option.routeKinds.some(kind => kinds.includes(kind)))?.value ?? "webhook";
}
