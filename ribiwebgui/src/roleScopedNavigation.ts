import type { LocationQuery, RouteParams } from "vue-router";

export function roleConfigPath(roleId: string): string {
  return roleId ? `/roles/${encodeURIComponent(roleId)}/config` : "/roles";
}
export function roleConfigLocation(roleId: string, source?: string | null) {
  return { path: roleConfigPath(roleId), query: source ? { source } : {} };
}
export function roleKnowledgePath(roleId: string): string {
  return roleId ? `/roles/${encodeURIComponent(roleId)}/knowledge` : "/roles/knowledge";
}
// Only older role-scoped Persona registrations require a selection for these bookmarks.
const agentSessionBookmark = /^\/roles\/(?:[^/]+\/)?agent-sessions\/?$/i;
export function isRolePage(path: string, legacyRoleScope = false): boolean {
  return path === "/roles" || (path.startsWith("/roles/") && (legacyRoleScope || !agentSessionBookmark.test(path)));
}

export function roleMessageHistoryPath(roleId: string): string {
  return roleId ? `/roles/${encodeURIComponent(roleId)}/message-history` : "/roles/message-history";
}

export function messageServicesPath(): string {
  return "/message-services";
}

/** Resolve old bookmarks before a role or route can be selected. */
export function legacyMessageServiceLocation({ path, params, query }: { path: string; params: RouteParams; query: LocationQuery }) {
  if (/^\/roles\/(?:[^/]+\/)?message-services\/?$/.test(path)) {
    const { source, ...local } = query;
    return { path: messageServicesPath(), query: local };
  }
  if (!("qqLogin" in query)) return;
  const legacyRoute = /^\/routes\/[^/]+(?:\/adapters)?\/?$/.test(path);
  const redirected = /^\/roles\/[^/]+\/config\/?$/.test(path) && query.tab === "messages";
  if (!legacyRoute && !redirected) return;
  // Old sign-in links carried the gateway ID. Preserve invalid selectors for the missing-instance notice.
  const gatewayId = legacyRoute ? params.id : query.route;
  return { path: messageServicesPath(), query: { gatewayId, adapter: "napcat", instanceId: query.qqLogin } };
}

export function roleAgentSessionsPath(roleId: string): string {
  return roleId ? `/roles/${encodeURIComponent(roleId)}/agent-sessions` : "/roles/agent-sessions";
}

export function rolePathForSelection(currentPath: string, roleId: string, legacyRoleScope = false): string {
  if (agentSessionBookmark.test(currentPath)) return roleAgentSessionsPath(legacyRoleScope ? roleId : "");
  if (currentPath.endsWith("/message-services")) return messageServicesPath();
  if (currentPath.endsWith("/message-history")) return roleMessageHistoryPath(roleId);
  if (currentPath.endsWith("/knowledge") || currentPath.includes("/plan/")) return roleKnowledgePath(roleId);
  return roleConfigPath(roleId);
}
