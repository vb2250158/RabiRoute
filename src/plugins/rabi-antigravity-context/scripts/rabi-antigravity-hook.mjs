import { commandSignal } from "./lib/agent-hook-runtime.mjs";
import { handleAntigravityHookInput } from "./lib/rabi-manager-client.mjs";

// Antigravity runs hook commands with the plugin directory as the working
// directory and passes the payload as one JSON object on stdin.
async function readStdin() {
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(Buffer.from(chunk));
  const text = Buffer.concat(chunks).toString("utf8").trim();
  return text ? JSON.parse(text) : {};
}

export function processEvent(input, signal) {
  return handleAntigravityHookInput(input, { signal });
}

if (process.argv[2] !== "--rabi-worker") {
  try {
    const output = await processEvent(await readStdin(), commandSignal());
    if (output) process.stdout.write(JSON.stringify(output) + "\n");
  } catch (error) {
    process.stderr.write(`[rabi-antigravity-context] ${error instanceof Error ? error.message : String(error)}\n`);
  }
}
