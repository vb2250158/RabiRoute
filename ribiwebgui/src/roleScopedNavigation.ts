export function roleConfigPath(roleId: string): string {
  return roleId ? `/roles/${encodeURIComponent(roleId)}/config` : "/roles";
}
export function roleKnowledgePath(roleId: string): string {
  return roleId ? `/roles/${encodeURIComponent(roleId)}/knowledge` : "/roles/knowledge";
}
export function isRolePage(path: string): boolean { return path === "/roles" || path.startsWith("/roles/"); }

export function roleMessageHistoryPath(roleId: string): string {
  return roleId ? `/roles/${encodeURIComponent(roleId)}/message-history` : "/roles/message-history";
}

export function messageServicesPath(): string {
  return "/message-services";
}

export function roleAgentSessionsPath(roleId: string): string {
  return roleId ? `/roles/${encodeURIComponent(roleId)}/agent-sessions` : "/roles/agent-sessions";
}

export function rolePathForSelection(currentPath: string, roleId: string): string {
  if (currentPath.endsWith("/agent-sessions")) return roleAgentSessionsPath(roleId);
  if (currentPath.endsWith("/message-services")) return messageServicesPath();
  if (currentPath.endsWith("/message-history")) return roleMessageHistoryPath(roleId);
  if (currentPath.endsWith("/knowledge") || currentPath.includes("/plan/")) return roleKnowledgePath(roleId);
  return roleConfigPath(roleId);
}
