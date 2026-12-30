function subscriptionModelFamily(provider: string): "WorkBuddy" | "Codex" | "Grok" | undefined {
  switch (provider) {
    case "workbuddy-http": return "WorkBuddy";
    case "chatgpt-plan":
    case "codex-subscription": return "Codex";
    case "grok-subscription": return "Grok";
  }
}

export const volcengineName = "火山引擎";

export function apiModelGroup(row: { provider: string; catalogProvider?: string; connectionId?: string; connectionName?: string;
  providerAccountId?: string; providerAccountName?: string }, english = false) {
  // The owner links speech and Ark connections. Older, independent services
  // stay editable under their original IDs when there is no account binding.
  if (row.provider === "volcengine" && row.providerAccountId) {
    const family = english ? "Volcengine" : volcengineName;
    const alias = row.providerAccountName?.trim();
    const label = alias && alias !== volcengineName && alias !== "Volcengine" ? `${family} · ${alias}` : family;
    return { id: `api-family:volcengine:${row.providerAccountId}`, label, family };
  }
  if (row.catalogProvider === "opencode-go" && row.connectionId) {
    return { id: `api-family:OpenCode:${row.connectionId}`, label: row.connectionName || "OpenCode API" };
  }
  if (row.catalogProvider === "compatible" && row.connectionId) {
    return { id: row.connectionId, label: row.connectionName || row.connectionId };
  }
  const family = subscriptionModelFamily(row.provider);
  if (family) return { id: `api-family:${family.toLowerCase()}`, label: `${family} API`, family };
}
