// Embeddable transport for adapters with their own native event/output shape.
// Import once per provider. The host owns session identity and event timing.
import { fileURLToPath } from "node:url";
import { createHookClient, commandSignal } from "./agent-hook-runtime.mjs";
import { discoverWindowsHostIdentity } from "./windows-host-discovery.mjs";

export function createAgentHook(agentType) {
  if (typeof agentType !== "string" || !agentType.trim()) throw new Error("Missing Agent type");
  const { submitHook } = createHookClient(agentType.trim(), discoverWindowsHostIdentity);
  return async (event, options = {}) => {
    const session = event.session_id ?? event.sessionId;
    const name = event.hook_event_name ?? event.eventName;
    if (typeof session !== "string" || !session.trim() || typeof name !== "string" || !name.trim()) {
      throw new Error("Missing native session or event");
    }
    if ((event.sessionId != null && event.sessionId !== session) ||
        (event.eventName != null && event.eventName !== name)) {
      throw new Error("Conflicting native identities");
    }
    return submitHook({ ...event, agentType: agentType.trim() }, options);
  };
}

// Native hosts without module loading can pipe one normalized event. This
// returns the Manager decision unmodified, never a fabricated success.
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    const submit = createAgentHook(process.argv[2]);
    const chunks = [];
    for await (const chunk of process.stdin) chunks.push(chunk);
    const event = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    const result = await submit(event, { signal: commandSignal() });
    if (!result || typeof result !== "object") throw new Error("Missing receipt");
    process.stdout.write(JSON.stringify(result) + "\n");
  } catch {
    process.stderr.write("No confirmed Hook receipt. Check the original event before retrying.\n");
    process.exitCode = 1;
  }
}
