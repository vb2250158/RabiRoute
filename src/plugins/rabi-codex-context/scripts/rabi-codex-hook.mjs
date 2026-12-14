import { commandSignal } from "./lib/agent-hook-runtime.mjs";
import { handleHookInput } from "./lib/rabi-manager-client.mjs";
// Read the JSON payload supplied by Codex for the current lifecycle event.
async function readStdin() {
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(Buffer.from(chunk));
  const text = Buffer.concat(chunks).toString("utf8").trim();
  return text ? JSON.parse(text) : {};
}

try {
  const input = await readStdin();
  const output = await handleHookInput(input, { signal: commandSignal() });
  if (output) process.stdout.write(JSON.stringify(output) + "\n");
} catch (error) {
  // Hook failures are reported to stderr so they do not corrupt Codex's JSON
  // protocol; the Manager remains the source of truth for binding state.
  process.stderr.write(`[rabi-codex-context] ${error instanceof Error ? error.message : String(error)}\n`);
}
