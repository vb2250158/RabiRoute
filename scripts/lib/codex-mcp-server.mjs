// Copied into the Desktop plugin beside its existing Manager client. Only the
// owning Codex process has this stdio transport. There is no network listener.
import { createInterface } from "node:readline";
import { handleHookInput } from "./lib/rabi-manager-client.mjs";

const calls = new Map();
const lines = createInterface({ input: process.stdin, crlfDelay: Infinity });
function disconnect() {
  lines.close();
  process.stdin.destroy();
}
process.stdout.on("error", disconnect);
lines.on("error", disconnect);
function write(id, response) {
  if (lines.closed || process.stdout.destroyed) return;
  try { process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id, ...response }) + "\n"); }
  catch { disconnect(); }
}
const fail = (id, code, message) => write(id, { error: { code, message } });

async function call(id, params) {
  const event = params?.arguments?.event;
  if (params?.name !== "codex_event" || !event || typeof event.session_id !== "string" || !event.session_id ||
      !["SessionStart", "UserPromptSubmit", "PreToolUse", "PostToolUse", "Stop"].includes(event.hook_event_name)) {
    return fail(id, -32602, "Expected a Codex hook event");
  }
  if (calls.has(id)) return fail(id, -32600, "Request already active");
  const controller = new AbortController();
  calls.set(id, controller);
  try {
    // Use the same discovery, deadline, policy and output mapping as command
    // hooks. A Manager receipt envelope would hide decisions from Codex.
    const result = await handleHookInput({ ...event, agentType: "codex" }, { signal: controller.signal }) ?? {};
    if (!controller.signal.aborted) {
      write(id, { result: { content: [{ type: "text", text: JSON.stringify(result) }], structuredContent: result } });
    }
  } catch {
    if (!controller.signal.aborted) fail(id, -32603, "Codex hook failed");
  } finally {
    calls.delete(id);
  }
}

lines.on("line", line => {
  let request;
  try { request = JSON.parse(line); }
  catch { return fail(null, -32700, "Invalid JSON"); }
  if (request?.jsonrpc !== "2.0") return fail(null, -32600, "Invalid request");
  const { id, method, params } = request;
  if (id === undefined) {
    if (method === "notifications/cancelled") calls.get(params?.requestId)?.abort();
    return;
  }
  switch (method) {
    case "initialize":
      if (typeof params?.protocolVersion !== "string") return fail(id, -32602, "Expected a protocol version");
      return write(id, { result: {
        protocolVersion: params.protocolVersion, capabilities: { tools: {} },
        serverInfo: { name: "rabiroute_codex_hook", version: "1.0.0" },
      } });
    case "ping": return write(id, { result: {} });
    // Codex dispatches trusted lifecycle callbacks by their manifest name.
    // Keep them out of the model's ordinary callable tool inventory.
    case "tools/list": return write(id, { result: { tools: [] } });
    case "tools/call": return void call(id, params);
    default: return fail(id, -32601, "Unknown method");
  }
});
lines.on("close", () => {
  for (const controller of calls.values()) controller.abort();
});
