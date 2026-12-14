import { discoverWindowsHostIdentity } from "./windows-host-discovery.mjs";
import { createHookClient, createCommandHook } from "./agent-hook-runtime.mjs";
export { hookBody } from "./agent-hook-runtime.mjs";
const AGENT_TYPE = "codex";
const { resolveManagerUrl, requestManager, submitHook } = createHookClient(AGENT_TYPE, discoverWindowsHostIdentity);
export { resolveManagerUrl, requestManager };

export const handleHookInput = createCommandHook({ submitHook, name: "Codex" });
