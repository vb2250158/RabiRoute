// One foreground allowance across discovery, optional instance transport,
// dispatch and body consumption. Embedded hosts can share a signal across events.
export const HOOK_BUDGET_MS = 800;
export function hookSignal(parent, ms = HOOK_BUDGET_MS) {
  const limit = AbortSignal.timeout(Math.max(1, Math.min(HOOK_BUDGET_MS, Math.floor(ms))));
  return parent ? AbortSignal.any([parent, limit]) : limit;
}

export function withinHook(signal, run) {
  if (signal.aborted) return Promise.reject(signal.reason);
  return new Promise((resolve, reject) => {
    const abort = () => reject(signal.reason);
    signal.addEventListener("abort", abort, { once: true });
    const clean = () => signal.removeEventListener("abort", abort);
    try { Promise.resolve(run()).then(resolve, reject).finally(clean); }
    catch (error) { clean(); reject(error); }
  });
}

// Keep the original input for policy decisions and write detection. Manager
// uses only a bounded head/tail of tool output, plus a full failure check.
export function hookBody(input) {
  const body = JSON.stringify(input);
  if (Buffer.byteLength(body) <= 256 * 1024 || (input.eventName ?? input.hook_event_name) !== "PostToolUse") return body;
  const key = input.tool_response != null ? "tool_response" : "toolResponse";
  const value = input[key];
  if (value == null) return body;
  const text = typeof value === "string" ? value : JSON.stringify(value);
  if (text.length <= 18000) return body;
  const failed = /(?:\bfailed\b|\berror\b|\bno changes?\b|\bunchanged\b|exit code\s*[1-9])/i.test(text);
  return JSON.stringify({ ...input, [key]: text.slice(0, 17150) + (failed ? "\n… failed …\n" : "\n…\n") + text.slice(-800) });
}
