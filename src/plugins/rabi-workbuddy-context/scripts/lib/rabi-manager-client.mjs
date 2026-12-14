import { discoverWindowsHostIdentity } from "./windows-host-discovery.mjs";
import { createHookClient, createCommandHook } from "./agent-hook-runtime.mjs";
export const AGENT_TYPE = String(process.env.RABI_AGENT_TYPE || "workbuddy").trim() || "workbuddy";

const { resolveManagerUrl, requestManager, submitHook } = createHookClient(AGENT_TYPE, discoverWindowsHostIdentity);
export { resolveManagerUrl, requestManager };

export const handleHookInput = createCommandHook({ submitHook, name: "WorkBuddy", toManager: input => ({ ...input, agentType: AGENT_TYPE }) });
