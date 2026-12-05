export function subscriptionModelFamily(provider: string): "WorkBuddy" | "Codex" | "Grok" | undefined {
  switch (provider) {
    case "workbuddy-http": return "WorkBuddy";
    case "chatgpt-plan":
    case "codex-subscription": return "Codex";
    case "grok-subscription": return "Grok";
  }
}
