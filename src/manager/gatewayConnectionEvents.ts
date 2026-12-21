import fs from "node:fs";
import path from "node:path";

const statusName = "gateway-status.json";
const retryDelays = [80, 320, 1_250, 4_000];

function retryableRead(error: unknown): boolean {
  const failure = error as { code?: string; message?: string } | null;
  if (failure?.code === "busy" || failure?.code === "timeout") return true;
  // Third-party endpoints may still replace the status JSON in place.
  return error instanceof SyntaxError || (failure?.code === "worker_failed"
    && /JSON|Unexpected end of input/i.test(failure.message ?? ""));
}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" ? value as Record<string, unknown> : {};
}

/** Keep message counters, timestamps, and credentials out of the connection comparison. */
function connectionSignature(status: Record<string, unknown>): string {
  const instances = status.napcatInstances;
  const rows = instances && typeof instances === "object" ? Object.entries(instances) : [["default", status.napcat]];
  const napcat = rows.map(([id, value]) => {
    const row = record(value);
    return [row.id ?? row.instanceId ?? id, row.gatewayPort ?? row.port ?? row.wsPort, row.botUserId, row.connected, row.online];
  });
  const adapters = record(status.messageAdapters);
  const connections = ["qqbot", "weixin", "wecom", "feishu"].map(type => {
    const entry = record(adapters[type] ?? status[type]);
    return [entry.accountId, entry.status, entry.connected, entry.authenticated, entry.loggedIn, entry.credentialsRetained, entry.sessionPhase];
  });
  return JSON.stringify([napcat, connections]);
}

/** Watches the directory so both in-place writes and atomic file replacements are observed. */
export function watchGatewayConnection(directory: string, options: {
  load(file: string, signal: AbortSignal): Promise<Record<string, unknown>>;
  changed(signal: AbortSignal): Promise<void>;
  onError(error: unknown): void;
}): () => void {
  const controller = new AbortController();
  const signal = controller.signal;
  const statusFile = path.join(directory, statusName);
  let watcher: fs.FSWatcher | undefined;
  let pending = false;
  let reading = false;
  let published: string | undefined;
  let timer: NodeJS.Timeout | undefined;
  let retries = 0;

  function schedule(delay = 35): void {
    if (signal.aborted) return;
    pending = true;
    if (timer || reading) return;
    timer = setTimeout(() => {
      timer = undefined;
      void refresh();
    }, delay);
    timer.unref();
  }

  async function refresh(): Promise<void> {
    if (reading || signal.aborted) return;
    pending = false;
    reading = true;
    let delay: number | undefined;
    try {
      let status: Record<string, unknown>;
      try {
        status = await options.load(statusFile, signal);
      } catch (error) {
        if (retryableRead(error) && retries < retryDelays.length) {
          delay = retryDelays[retries++];
          return;
        }
        throw error;
      }
      retries = 0;
      const next = connectionSignature(status);
      if (signal.aborted || next === published) return;
      await options.changed(signal);
      published = next;
    } catch (error) {
      retries = 0;
      if (!signal.aborted) options.onError(error);
    } finally {
      reading = false;
      if (pending || delay !== undefined) schedule(delay);
    }
  }

  function stop(): void {
    controller.abort();
    if (timer) clearTimeout(timer);
    watcher?.close();
    watcher = undefined;
  }

  try {
    watcher = fs.watch(directory, { persistent: false }, (_event, filename) => {
      if (filename == null || filename === statusName) schedule();
    });
    watcher.on("error", error => {
      stop();
      options.onError(error);
    });
  } catch (error) { options.onError(error); }
  void refresh();
  return stop;
}
