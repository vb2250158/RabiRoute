import { Session, type Profiler } from "node:inspector";
import { performance } from "node:perf_hooks";

const checkIntervalMs = 1_000;
const stallThresholdMs = 2_000;
const minimumWindowMs = 10_000;

export function summarizeCpuProfile(profile: Profiler.Profile, recentMs = Infinity) {
  const nodes = new Map(profile.nodes.map(node => [node.id, node]));
  const parents = new Map<number, number>();
  for (const node of profile.nodes) for (const child of node.children ?? []) parents.set(child, node.id);
  const describe = (id: number) => {
    const frame = nodes.get(id)?.callFrame;
    const url = frame?.url ?? "";
    const marker = url.lastIndexOf("/dist/");
    return { function: (frame?.functionName ?? "unknown").slice(0, 160),
      file: marker >= 0 ? url.slice(marker + 1) : url.startsWith("node:") ? url : "<external>",
      line: (frame?.lineNumber ?? -1) + 1 };
  };
  const totals = new Map<number, number>();
  let remaining = recentMs * 1000;
  for (let index = (profile.samples?.length ?? 0) - 1; index >= 0 && remaining > 0; index--) {
    const id = profile.samples![index];
    const delta = profile.timeDeltas?.[index] ?? 0;
    totals.set(id, (totals.get(id) ?? 0) + Math.min(remaining, delta));
    remaining -= delta;
  }
  return [...totals.entries()].sort((left, right) => right[1] - left[1]).slice(0, 12).map(([id, micros]) => {
    const callers: ReturnType<typeof describe>[] = [];
    let parent = parents.get(id);
    const seen = new Set<number>();
    while (parent !== undefined && callers.length < 8 && !seen.has(parent)) {
      seen.add(parent);
      const caller = describe(parent);
      if (caller.file !== "dist/plugin-kernel/automaticCodeRuntime.js"
          && !caller.file.startsWith("node:internal/async_local_storage/")
          && !(caller.file === "<external>" && !caller.function)) callers.push(caller);
      parent = parents.get(parent);
    }
    return {
      ...describe(id), selfMs: Math.round(micros / 1000), callers
    };
  });
}

export function startManagerStallDiagnostics(
  record: (detail: { elapsedMs: number; delayedMs: number; frames?: ReturnType<typeof summarizeCpuProfile>; error?: string }) => void,
  durationMs = 600_000
): () => void {
  const session = new Session();
  let stopped = false;
  let timer: NodeJS.Timeout | undefined;
  const started = performance.now();
  const deadline = started + Math.max(durationMs, minimumWindowMs);
  let windowStart = started;
  let delayedMs = 0;
  const stop = () => {
    if (stopped) return;
    stopped = true;
    if (timer) clearTimeout(timer);
    try { session.disconnect(); } catch {}
  };
  // Restarting the V8 profiler repeatedly scans loaded code on the Manager thread.
  // Check for stalls with a timer, leaving an uninterrupted profile on healthy starts.
  function scheduleCheck() {
    const expected = performance.now() + checkIntervalMs;
    timer = setTimeout(() => check(expected), checkIntervalMs);
    timer.unref();
  }
  function check(expected: number) {
    if (stopped) return;
    const now = performance.now();
    delayedMs = Math.max(delayedMs, Math.round(now - expected));
    const stalled = delayedMs >= stallThresholdMs;
    if (now < deadline && (!stalled || now - windowStart < minimumWindowMs)) {
      scheduleCheck();
      return;
    }
    session.post("Profiler.stop", (error, result) => {
      if (stopped) return;
      const elapsedMs = Math.round(now - started);
      // Keep a late stall visible even if the preceding minutes were mostly idle.
      const recentMs = stalled ? minimumWindowMs + delayedMs : undefined;
      record({ elapsedMs, delayedMs, ...(error ? { error: error.message } : { frames: summarizeCpuProfile(result.profile, recentMs) }) });
      if (error || stopped || performance.now() >= deadline) { stop(); return; }
      // Let pending I/O run before starting the next profile.
      timer = setTimeout(start, 0);
      timer.unref();
    });
  }
  function start() {
    if (stopped) return;
    if (performance.now() >= deadline) { stop(); return; }
    session.post("Profiler.start", error => {
      if (stopped) return;
      if (error) {
        record({ elapsedMs: Math.round(performance.now() - started), delayedMs: 0, error: error.message });
        stop();
        return;
      }
      windowStart = performance.now();
      delayedMs = 0;
      scheduleCheck();
    });
  }
  try {
    session.connect();
    session.post("Profiler.enable");
    session.post("Profiler.setSamplingInterval", { interval: 10_000 });
    start();
  } catch (error) {
    record({ elapsedMs: 0, delayedMs: 0, error: error instanceof Error ? error.message : String(error) });
    stop();
  }
  return stop;
}
