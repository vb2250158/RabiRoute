/** Per-generation display hints. All reads, cancelling and input still go to the original owner. */
type Stop = () => void;
type TerminalEvents = {
  subscribe(instanceId: string, terminalId: string, after: number, listener: (event: { type: string }) => void): Stop;
};
type Entry = {
  kind: "command" | "terminal" | "upload" | "download" | "observation";
  label: string;
  percent?: number;
  uploadId?: string;
  observers?: number;
  stop?: Stop;
};

export class ComputerWork {
  private rows = new Map<string, Map<string, Entry>>();
  private pending = new Map<string, ReturnType<typeof setTimeout>>();
  private disposed = false;

  constructor(private events: TerminalEvents, private notify: (instanceId: string) => void, signal: AbortSignal) {
    const dispose = () => {
      this.disposed = true;
      for (const timer of this.pending.values()) clearTimeout(timer);
      this.pending.clear();
      for (const entries of this.rows.values()) for (const entry of entries.values()) entry.stop?.();
      this.rows.clear();
    };
    if (signal.aborted) dispose();
    else signal.addEventListener("abort", dispose, { once: true });
  }

  private changed(instanceId: string) {
    if (this.pending.has(instanceId) || this.disposed) return;
    // A large upload may generate several hundred requests. Notify once per burst.
    const timer = setTimeout(() => {
      this.pending.delete(instanceId);
      if (!this.disposed) this.notify(instanceId);
    }, 250);
    timer.unref?.();
    this.pending.set(instanceId, timer);
  }

  private remove(instanceId: string, key: string) {
    const entries = this.rows.get(instanceId);
    const old = entries?.get(key);
    if (!entries || !old) return;
    entries.delete(key);
    old.stop?.();
    if (!entries.size) this.rows.delete(instanceId);
    this.changed(instanceId);
  }

  private put(instanceId: string, key: string, entry: Entry, ttl?: number) {
    const entries = this.rows.get(instanceId) ?? new Map<string, Entry>();
    const old = entries.get(key);
    if (!old && entries.size >= 128) return;
    old?.stop?.();
    if (ttl) {
      const expiry = setTimeout(() => this.remove(instanceId, key), ttl);
      expiry.unref?.();
      entry.stop = () => clearTimeout(expiry);
    }
    entries.set(key, entry);
    this.rows.set(instanceId, entries);
    if (!old || old.label !== entry.label || old.percent !== entry.percent) this.changed(instanceId);
  }

  terminal(instanceId: string, request: Record<string, unknown>, result: unknown, label: string) {
    if (this.disposed || !result || typeof result !== "object") return;
    const { terminalId, state } = result as Record<string, unknown>;
    if (typeof terminalId !== "string") return;
    const key = "terminal:" + terminalId;
    if (state === "exited") return this.remove(instanceId, key);
    if (request.action !== "open" || request.mode === "detached" || this.rows.get(instanceId)?.has(key)
        || (state !== "running" && state !== "starting")) return;
    const entry: Entry = { kind: request.command ? "command" : "terminal", label };
    // subscribe() can synchronously replay an exit. Never resurrect a completed command.
    let ended = false;
    try {
      entry.stop = this.events.subscribe(instanceId, terminalId, 0, event => {
        if (event.type !== "exit" && event.type !== "disconnected") return;
        ended = true;
        this.remove(instanceId, key);
      });
    } catch { return; } // No verified live stream on this executor.
    if (ended || (this.rows.get(instanceId)?.size ?? 0) >= 128) entry.stop();
    else this.put(instanceId, key, entry);
  }

  transfer(instanceId: string, action: string, result: unknown, label: string) {
    if (this.disposed || !result || typeof result !== "object") return;
    const data = result as Record<string, unknown>;
    const download = action === "file.read";
    if (download ? typeof data.version !== "string" : !action.startsWith("upload.") || typeof data.uploadId !== "string") return;
    const key = download ? "read:" + data.version : "upload:" + data.uploadId;
    if (download ? data.eof === true : data.state !== "uploading") return this.remove(instanceId, key);
    const size = Number(data.size);
    const offset = Number(download ? data.nextOffset : data.offset);
    if (!Number.isSafeInteger(size) || size < 0 || !Number.isSafeInteger(offset) || offset < 0 || offset > size) return;
    const percent = size > 0 ? Math.floor(100 * offset / size) : 0;
    const previous = this.rows.get(instanceId)?.get(key);
    this.put(instanceId, key, {
      kind: download ? "download" : "upload", label: previous?.label ?? label, percent,
      ...(!download ? { uploadId: String(data.uploadId) } : {})
    }, download ? 5000 : 60_000);
  }

  observe(instanceId: string, label: string) {
    if (this.disposed) return;
    const key = "observation:" + label;
    // A short capture can finish before a screen.wait with the same display label.
    const entry: Entry = this.rows.get(instanceId)?.get(key) ?? { kind: "observation", label };
    entry.observers = (entry.observers ?? 0) + 1;
    this.put(instanceId, key, entry, 60_000);
    let ended = false;
    return () => {
      if (ended || !entry.observers || this.rows.get(instanceId)?.get(key) !== entry) return;
      ended = true;
      if (--entry.observers === 0) this.remove(instanceId, key);
    };
  }

  snapshot(instanceId: string, allowRecovery: boolean) {
    return Array.from(this.rows.get(instanceId)?.values() ?? [], entry => ({
      kind: entry.kind, label: entry.label, ...(entry.percent !== undefined ? { percent: entry.percent } : {}),
      ...(allowRecovery && entry.uploadId ? { uploadId: entry.uploadId } : {})
    }));
  }
}
