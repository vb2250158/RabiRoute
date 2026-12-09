import { spawn } from "node:child_process";
import type { GooseProcessOutcome, GooseProbeRunner } from "./gooseDiscovery.js";

/**
 * The read-only probe runner used by scans and status reads.
 *
 * It exists here (not in the delivery layer) so a Manager scan worker can read
 * goose without importing host configuration, while delivery keeps its own
 * stdin-aware runner in `gooseCli.ts`.
 */
export const spawnGooseProbe: GooseProbeRunner = ({ command, args, cwd, timeoutMs }) => new Promise<GooseProcessOutcome>((resolve, reject) => {
  let stdout = "";
  let stderr = "";
  let settled = false;
  const child = spawn(command, args, {
    ...(cwd ? { cwd } : {}),
    shell: false,
    windowsHide: true,
    stdio: ["ignore", "pipe", "pipe"]
  });
  const timer = setTimeout(() => {
    if (settled) return;
    try { child.kill(); } catch { /* The close handler still settles this probe. */ }
  }, timeoutMs);
  child.stdout?.on("data", data => { stdout += data.toString(); });
  child.stderr?.on("data", data => { stderr += data.toString(); });
  child.once("error", error => {
    if (settled) return;
    settled = true;
    clearTimeout(timer);
    reject(error);
  });
  child.once("close", (code, signal) => {
    if (settled) return;
    settled = true;
    clearTimeout(timer);
    resolve({ stdout, stderr, code, signal, timedOut: code === null && signal === "SIGTERM" });
  });
});
