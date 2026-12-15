import { commandSignal } from "./lib/agent-hook-runtime.mjs";
import { handleHookInput } from "./lib/rabi-manager-client.mjs";
// Read the JSON payload supplied by Codex for the current lifecycle event.
async function readStdin() {
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(Buffer.from(chunk));
  const text = Buffer.concat(chunks).toString("utf8").trim();
  return text ? JSON.parse(text) : {};
}

export function processEvent(input, signal) {
  return handleHookInput(input, { signal });
}

if (process.argv[2] !== "--rabi-worker") {
  try {
    const output = await processEvent(await readStdin(), commandSignal());
    if (output) process.stdout.write(JSON.stringify(output) + "\n");
  } catch (error) {
    process.stderr.write(`[rabi-codex-context] ${error instanceof Error ? error.message : String(error)}\n`);
  }
}
