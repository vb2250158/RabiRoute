function subscriptionModelFamily(provider: string): "WorkBuddy" | "Codex" | "Grok" | undefined {
  switch (provider) {
    case "workbuddy-http": return "WorkBuddy";
    case "chatgpt-plan":
    case "codex-subscription": return "Codex";
    case "grok-subscription": return "Grok";
  }
}

export function apiModelGroup(row: { provider: string; catalogProvider?: string; connectionId?: string; connectionName?: string }) {
  if (row.catalogProvider === "opencode-go" && row.connectionId) {
    return { id: `api-family:OpenCode:${row.connectionId}`, label: row.connectionName || "OpenCode API" };
  }
  if (row.catalogProvider === "compatible" && row.connectionId) {
    return { id: row.connectionId, label: row.connectionName || row.connectionId };
  }
  const family = subscriptionModelFamily(row.provider);
  if (family) return { id: `api-family:${family.toLowerCase()}`, label: `${family} API`, family };
}
