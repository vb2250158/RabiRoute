import { Worker, type WorkerOptions } from "node:worker_threads";
import path from "node:path";
import { getTimeoutMs } from "../shared/timeoutSettings.js";
import { requiresWorkerFilesystemAccess } from "../shared/pathPolicy.js";
import { sanitizeConfigName, sanitizeRoleId } from "../shared/routeIdentity.js";
import type { StorageAttempt, StorageChildPhase } from "./boundedStorageStartup.js";
import type { DirectoryRead } from "./startupDirectoryNames.js";

// A mapped drive or UNC redirector may wedge the process-wide filesystem pool.
// Keep those reads in the independently disposable startup process.
export function useCatalogDirectoryThread(root: string): boolean {
  return process.platform === "win32" && /^(?:\\\\\?\\)?[A-Za-z]:[\\/]/.test(root) && !requiresWorkerFilesystemAccess(root);
}

/** A private one-shot port binds one directory to one capture. Publish only after exit. */
export function readCatalogDirectory(
  task: DirectoryRead,
  terminateTimeoutMs = getTimeoutMs("backend.manager.storageStartupProcess.createStorageStartupProcess.terminateTimeoutMs", 5_000),
  spawn: (url: URL, options: WorkerOptions) => Worker = (url, options) => new Worker(url, options)
): StorageAttempt<string[]> {
  const { requestId, attemptToken, root, catalog } = task;
  if (!requestId?.trim() || !attemptToken?.trim() || !path.isAbsolute(root) || root.includes("\0") || (catalog !== "routes" && catalog !== "roles")) {
    throw new Error("Invalid startup directory identity.");
  }
  const source = import.meta.url.endsWith(".ts");
  const worker = spawn(new URL(source ? "./startupDirectoryNames.ts" : "./startupDirectoryNames.js", import.meta.url), {
    execArgv: source ? ["--experimental-strip-types"] : [],
    env: {}, workerData: { kind: "startup-directory", task: { requestId, attemptToken, root, catalog } }
  });
  let phase: StorageChildPhase = "starting";
  let invalid = false, exited = false;
  let names: string[] | undefined;
  let release!: () => void;
  const closed = new Promise<void>(resolve => { release = resolve; });
  const result = new Promise<string[]>((resolve, reject) => {
    worker.once("online", () => { if (phase === "starting") phase = "awaiting_result"; });
    worker.on("message", reply => {
      phase = "awaiting_close";
      if (invalid || names || reply?.requestId !== requestId || reply.attemptToken !== attemptToken
        || reply.catalog !== catalog || reply.root !== root || !Array.isArray(reply.names)) {
        invalid = true;
        return;
      }
      const sanitize = catalog === "routes" ? sanitizeConfigName : sanitizeRoleId;
      for (const name of reply.names) {
        if (typeof name !== "string" || !name || sanitize(name) !== name) {
          invalid = true;
          return;
        }
      }
      names = reply.names;
    });
    worker.on("messageerror", () => { invalid = true; });
    worker.on("error", () => { invalid = true; });
    worker.once("exit", code => {
      exited = true;
      release();
      if (!invalid && code === 0 && names) resolve(names);
      else reject(new Error("Storage directory read failed."));
    });
  });
  let stopping: Promise<void> | undefined;
  return {
    result,
    get phase() { return phase; },
    waitForExit: () => closed,
    cancel() {
      if (exited) return Promise.resolve();
      invalid = true;
      stopping ??= (async () => {
        // Keep the original two bounded shutdown windows. No timer confirms exit.
        for (let i = 0; i < 2 && !exited; i++) {
          void worker.terminate().catch(() => {});
          let timer: NodeJS.Timeout | undefined;
          try {
            await Promise.race([closed, new Promise<void>(resolve => { timer = setTimeout(resolve, terminateTimeoutMs); })]);
          } finally { if (timer) clearTimeout(timer); }
        }
        if (!exited) throw new Error("Storage directory worker exit is unconfirmed.");
      })();
      return stopping;
    }
  };
}
