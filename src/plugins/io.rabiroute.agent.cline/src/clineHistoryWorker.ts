import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { parentPort, workerData } from "node:worker_threads";

export type HistoryCommand = Readonly<{ file: string; args: string[]; windowsVerbatimArguments: boolean; shim?: string }>;
export type HistoryOutput = { code: number | null; stdout: string; stderr: string };

/** Used by the scanner and Gateway directly, and by the Manager in a dedicated worker. */
export function runHistoryProcess(command: HistoryCommand, signal: AbortSignal, stop: (child: ChildProcess) => void): Promise<HistoryOutput> {
  return new Promise(resolve => {
    let stdout = "";
    let stderr = "";
    let child: ChildProcess;
    try {
      signal.throwIfAborted();
      child = spawn(command.file, command.args, {
        env: process.env, shell: false, windowsHide: true, windowsVerbatimArguments: command.windowsVerbatimArguments
      });
    } catch (error) {
      resolve({ code: null, stdout, stderr: error instanceof Error ? error.message : String(error) });
      return;
    }
    const abort = () => {
      if (child.exitCode === null && child.signalCode === null && child.pid) stop(child);
      resolve({ code: null, stdout, stderr });
    };
    signal.addEventListener("abort", abort, { once: true });
    child.stdout?.setEncoding("utf8").on("data", data => { stdout += data; });
    child.stderr?.setEncoding("utf8").on("data", data => { stderr += data; });
    child.once("error", error => { stderr ||= error.message; });
    child.once("close", code => {
      signal.removeEventListener("abort", abort);
      resolve({ code: signal.aborted ? null : code, stdout, stderr });
    });
    child.stdin?.end();
  });
}

// A missing default CLI is common during all-adapter discovery. Check the same
// command search locations off the Manager thread, without launching where/which.
function commandMissing(file: string) {
  if (file !== "cline" && !path.isAbsolute(file)) return false;
  const win = process.platform === "win32";
  const search = win ? Object.entries(process.env).find(([key]) => key.toUpperCase() === "PATH")?.[1] : process.env.PATH;
  if (search === undefined && !path.isAbsolute(file)) return false;
  const directories = path.isAbsolute(file) ? [""] : search!.split(path.delimiter);
  if (win && !path.isAbsolute(file)) directories.unshift(process.cwd());
  for (const directory of directories) {
    for (const suffix of win ? [".exe", ".com", ".cmd", ".bat", ""] : [""]) {
      const dir = win ? directory.replace(/^"|"$/g, "") : directory;
      try {
        fs.accessSync(path.join(dir, file + suffix), fs.constants.X_OK);
        return false;
      } catch (error) {
        // Let spawn report permission errors and ambiguous filesystem failures.
        if (!["ENOENT", "ENOTDIR"].includes((error as NodeJS.ErrnoException).code ?? "")) return false;
      }
    }
  }
  return true;
}

if (parentPort && workerData?.kind === "cline-history") {
  const port = parentPort;
  const command: HistoryCommand = workerData.command;
  if (commandMissing(command.shim ?? command.file)) {
    port.postMessage({ code: null, stdout: "", stderr: "Cline CLI executable not found (ENOENT)." });
  } else {
    // A canceled request may have expired while the worker was loading or checking PATH.
    port.once("message", (start: boolean) => {
      if (!start) { port.close(); return; }
      const controller = new AbortController();
      port.once("message", () => controller.abort());
      void runHistoryProcess(command, controller.signal, child => {
        if (process.platform === "win32") port.postMessage({ stopPid: child.pid });
        else child.kill();
      }).then(output => {
        port.postMessage(output);
        port.close();
      });
    });
    port.postMessage({ ready: true });
  }
}
