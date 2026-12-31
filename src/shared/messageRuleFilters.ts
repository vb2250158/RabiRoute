type MessageFilters = {
  routeKinds?: unknown;
  sourceRouteIds?: unknown;
  triggerIds?: unknown;
  allowedSpeakerNames?: unknown;
  targetGroupId?: unknown;
  targetUserId?: unknown;
  regex?: unknown;
};

// Omitted and explicitly empty lists match all. Never widen an unreadable
// restriction into a wildcard during the conversion to automations.
function malformedList(value: unknown): boolean {
  return value != null && !Array.isArray(value);
}

function malformedText(value: unknown): boolean {
  return value != null && typeof value !== "string";
}

export function hasMalformedMessageFilter(rule: MessageFilters | null | undefined): boolean {
  if (!rule) return false;
  const speakers = rule.allowedSpeakerNames;
  return malformedList(rule.routeKinds) || malformedList(rule.sourceRouteIds)
    || malformedList(rule.triggerIds) || malformedList(speakers)
    || (Array.isArray(speakers) && speakers.length > 0 && !speakers.some(item => typeof item === "string" && item.trim()))
    || malformedText(rule.targetGroupId) || malformedText(rule.targetUserId) || malformedText(rule.regex);
}

export function messageFilterValues(value: unknown): string[] {
  if (Array.isArray(value)) return value.map(String);
  return typeof value === "string" && value.trim() ? [value.trim()] : [];
}
