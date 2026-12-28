import { Worker } from "node:worker_threads";
import { runWindowsTaskkill } from "@rabiroute/host-api/runtime/windowsProcessTree";
import { clineBinary, readClineHistory, type ClineHistoryReadResult, type HistoryRunner } from "./clineCli.js";
import type { HistoryCommand, HistoryOutput } from "./clineHistoryWorker.js";

type HistoryWorker = (command: HistoryCommand, signal: AbortSignal, env?: NodeJS.ProcessEnv) => Promise<HistoryOutput>;

// Node's spawn can block before it returns a child, even for an absent executable.
// The worker uses this activation's environment, including any scoped Route values.
export const runThreadHistory: HistoryWorker = (command, signal, env = process.env) => new Promise((resolve, reject) => {
  signal.throwIfAborted();
  const source = import.meta.url.endsWith(".ts");
  const worker = new Worker(new URL(source ? "./clineHistoryWorker.ts" : "./clineHistoryWorker.js", import.meta.url), {
    execArgv: source ? ["--experimental-strip-types"] : [],
    env,
    workerData: { kind: "cline-history", command }
  });
  const abort = () => worker.postMessage(false);
  signal.addEventListener("abort", abort, { once: true });
  let output: HistoryOutput | undefined;
  let failure: Error | undefined;
  let stopping: Promise<void> | undefined;
  worker.on("message", (message: HistoryOutput | { stopPid: number } | { ready: true }) => {
    if ("ready" in message) {
      worker.postMessage(!signal.aborted);
    } else if ("stopPid" in message) {
      // The Windows taskkill implementation is owned by the host.
      stopping = runWindowsTaskkill(message.stopPid).catch(error => { failure = error; });
    } else {
      output = message;
    }
  });
  worker.once("error", error => { failure = error; });
  worker.once("exit", async code => {
    signal.removeEventListener("abort", abort);
    await stopping;
    if (failure) reject(failure);
    else if (signal.aborted) resolve({ code: null, stdout: "", stderr: "" });
    else if (code !== 0 || !output) reject(new Error("Cline history worker exited without a result."));
    else resolve(output);
  });
});

/** One worker per activation. Cancellation can remove a waiter long before a slow PATH probe exits. */
export function createHistoryWorkerQueue(start = runThreadHistory): HistoryRunner {
  const waiting = new Set<() => Promise<void>>();
  let running = false;
  return (command, signal) => new Promise((resolve, reject) => {
    signal.throwIfAborted();
    // Packaged activations already freeze their environment. Capture mutable source-mode values at admission.
    const env = Object.isFrozen(process.env) ? process.env : { ...process.env };
    const cancel = () => {
      waiting.delete(run);
      resolve({ code: null, stdout: "", stderr: "" });
    };
    const run = async () => {
      waiting.delete(run);
      signal.removeEventListener("abort", cancel);
      running = true;
      try {
        // runThreadHistory settles on exit, including when the active caller has already left.
        resolve(await start(command, signal, env));
      } catch (error) {
        reject(error);
      } finally {
        running = false;
        const next = waiting.values().next().value;
        if (next) void next();
      }
    };
    if (!running) void run();
    else {
      waiting.add(run);
      signal.addEventListener("abort", cancel, { once: true });
    }
  });
}

type PendingRead = {
  controller: AbortController;
  waiters: number;
  result: Promise<ClineHistoryReadResult>;
};

/** Share concurrent directory requests only. Lookups before delivery always read the owner again. */
export function createClineDirectory(run: HistoryRunner, read = readClineHistory) {
  const pending = new Map<string, PendingRead>();
  return async (limit: number, signal?: AbortSignal) => {
    signal?.throwIfAborted();
    const bin = clineBinary();
    const env = process.env;
    const key = JSON.stringify([limit, bin, process.cwd(), env.PATH, env.Path, env.HOME, env.USERPROFILE,
      env.CLINE_DIR, env.CLINE_DATA_DIR, env.CLINE_SESSION_DATA_DIR]);
    let request = pending.get(key);
    if (!request) {
      const controller = new AbortController();
      const result = read({ bin, limit, signal: controller.signal, run }).finally(() => {
        if (pending.get(key)?.controller === controller) pending.delete(key);
      });
      request = { controller, waiters: 0, result };
      pending.set(key, request);
    }
    request.waiters++;
    let abort: (() => void) | undefined;
    try {
      if (!signal) return await request.result;
      const canceled = new Promise<never>((_, reject) => {
        abort = () => reject(signal.reason);
        signal.addEventListener("abort", abort, { once: true });
      });
      return await Promise.race([request.result, canceled]);
    } finally {
      if (abort) signal?.removeEventListener("abort", abort);
      if (--request.waiters === 0 && pending.get(key) === request) {
        pending.delete(key);
        request.controller.abort();
      }
    }
  };
}
