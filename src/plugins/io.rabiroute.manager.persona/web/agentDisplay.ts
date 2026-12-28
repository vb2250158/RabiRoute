// Compatibility for published packages that dropped descriptor fields during activation.
// Only supplement an exact active package, never advertise availability or drive delivery.
type Display = {
  type: string;
  agentStateReporting?: boolean;
  capabilities: { rabiEnhancements?: unknown; turnDelivery?: unknown };
};

type PublishedFields = {
  type: string;
  capability: string;
  agentStateReporting?: boolean;
  rabiEnhancements?: unknown;
  turnDelivery?: unknown;
};

// Frozen from the matching agent-adapter.json files. Remove entries as those versions retire.
const legacy: Readonly<Record<string, PublishedFields>> = {
  "io.rabiroute.agent.aider@0.1.0": {"type":"aider","capability":"agent.adapter.aider@1","agentStateReporting":true},
  "io.rabiroute.agent.amp@0.1.2": {"type":"amp","capability":"agent.adapter.amp@1","agentStateReporting":true,"rabiEnhancements":[{"id":"skills","label":"Skills"}]},
  "io.rabiroute.agent.astrbot@0.1.11": {"type":"astrbot","capability":"agent.adapter.astrbot@1","agentStateReporting":true},
  "io.rabiroute.agent.claude-code@0.1.2": {"type":"claudeCode","capability":"agent.adapter.claude-code@1","agentStateReporting":true,"rabiEnhancements":[{"id":"skills","label":"Skills"}]},
  "io.rabiroute.agent.cline@0.1.2": {"type":"cline","capability":"agent.adapter.cline@1","agentStateReporting":true},
  "io.rabiroute.agent.codebuddy@0.1.2": {"type":"codebuddy","capability":"agent.adapter.codebuddy@1","agentStateReporting":true},
  "io.rabiroute.agent.copilot-cli@0.1.10": {"type":"copilotCli","capability":"agent.adapter.copilot-cli@1","agentStateReporting":true,"rabiEnhancements":[{"id":"skills","label":"Skills"}]},
  "io.rabiroute.agent.copilot-cli@0.1.11": {"type":"copilotCli","capability":"agent.adapter.copilot-cli@1","agentStateReporting":true,"rabiEnhancements":[{"id":"skills","label":"Skills"}]},
  "io.rabiroute.agent.crush@0.1.1": {"type":"crush","capability":"agent.adapter.crush@1","agentStateReporting":true},
  "io.rabiroute.agent.cursor-cli@0.1.3": {"type":"cursorCli","capability":"agent.adapter.cursor-cli@1","agentStateReporting":true,"rabiEnhancements":[{"id":"skills","label":"Skills"}]},
  "io.rabiroute.agent.dsh@0.1.38": {"type":"dsh","capability":"agent.adapter.dsh@1","turnDelivery":{"insert":true,"queue":true,"field":"dshDeliveryMode"}},
  "io.rabiroute.agent.dsh@0.1.39": {"type":"dsh","capability":"agent.adapter.dsh@1","turnDelivery":{"insert":true,"queue":true,"field":"dshDeliveryMode"}},
  "io.rabiroute.agent.gemini-cli@0.1.2": {"type":"geminiCli","capability":"agent.adapter.gemini-cli@1","agentStateReporting":true,"rabiEnhancements":[{"id":"skills","label":"Skills"}]},
  "io.rabiroute.agent.goose@0.1.2": {"type":"goose","capability":"agent.adapter.goose@1","agentStateReporting":true,"rabiEnhancements":[{"id":"skills","label":"Skills"}]},
  "io.rabiroute.agent.grok-bot@0.1.8": {"type":"grokBot","capability":"agent.adapter.grok-bot@1","agentStateReporting":true},
  "io.rabiroute.agent.iflow@0.1.2": {"type":"iflow","capability":"agent.adapter.iflow@1","agentStateReporting":true,"rabiEnhancements":[{"id":"skills","label":"Skills"}]},
  "io.rabiroute.agent.kilo-code@0.1.2": {"type":"kiloCode","capability":"agent.adapter.kilo-code@1","agentStateReporting":true},
  "io.rabiroute.agent.kimi-cli@0.1.2": {"type":"kimiCli","capability":"agent.adapter.kimi-cli@1","agentStateReporting":true,"rabiEnhancements":[{"id":"skills","label":"Skills"}]},
  "io.rabiroute.agent.kiro@0.1.2": {"type":"kiro","capability":"agent.adapter.kiro@1","agentStateReporting":true,"rabiEnhancements":[{"id":"skills","label":"Skills"}]},
  "io.rabiroute.agent.marvis@0.1.6": {"type":"marvis","capability":"agent.adapter.marvis@1","agentStateReporting":true},
  "io.rabiroute.agent.openclaw@0.1.2": {"type":"openclaw","capability":"agent.adapter.openclaw@1","agentStateReporting":true,"rabiEnhancements":[{"id":"skills","label":"Skills"}]},
  "io.rabiroute.agent.opencode@0.1.4": {"type":"opencode","capability":"agent.adapter.opencode@1","agentStateReporting":true,"rabiEnhancements":[{"id":"skills","label":"Skills"}]},
  "io.rabiroute.agent.openhands@0.1.2": {"type":"openhands","capability":"agent.adapter.openhands@1","agentStateReporting":true,"rabiEnhancements":[{"id":"skills","label":"Skills"}]},
  "io.rabiroute.agent.qoder@0.1.2": {"type":"qoder","capability":"agent.adapter.qoder@1","agentStateReporting":true},
  "io.rabiroute.agent.qwen-code@0.1.2": {"type":"qwenCode","capability":"agent.adapter.qwen-code@1","agentStateReporting":true,"rabiEnhancements":[{"id":"skills","label":"Skills"}]},
  "io.rabiroute.agent.roo-code@0.1.2": {"type":"rooCode","capability":"agent.adapter.roo-code@1","agentStateReporting":true,"rabiEnhancements":[{"id":"skills","label":"Skills"}]},
  "io.rabiroute.agent.roo-code@0.1.3": {"type":"rooCode","capability":"agent.adapter.roo-code@1","agentStateReporting":true,"rabiEnhancements":[{"id":"skills","label":"Skills"}]},
  "io.rabiroute.agent.trae@0.1.3": {"type":"trae","capability":"agent.adapter.trae@1","agentStateReporting":true},
  "io.rabiroute.agent.warp@0.1.1": {"type":"warp","capability":"agent.adapter.warp@1","agentStateReporting":true,"rabiEnhancements":[{"id":"skills","label":"Skills"}]},
  "io.rabiroute.agent.windsurf@0.1.2": {"type":"windsurf","capability":"agent.adapter.windsurf@1","agentStateReporting":true,"rabiEnhancements":[{"id":"skills","label":"Skills"}]},
  "io.rabiroute.agent.zed@0.1.1": {"type":"zed","capability":"agent.adapter.zed@1","agentStateReporting":true}
};

export function publishedDisplay<T extends Display>(manifest: T, pluginId: string, version: string | undefined, capability: string): T {
  const fields = legacy[pluginId + "@" + version];
  if (!fields || fields.type !== manifest.type || fields.capability !== capability) return manifest;
  return {
    ...manifest,
    agentStateReporting: manifest.agentStateReporting ?? fields.agentStateReporting,
    capabilities: {
      ...manifest.capabilities,
      turnDelivery: manifest.capabilities.turnDelivery ?? fields.turnDelivery,
      rabiEnhancements: manifest.capabilities.rabiEnhancements ?? fields.rabiEnhancements
    }
  };
}
