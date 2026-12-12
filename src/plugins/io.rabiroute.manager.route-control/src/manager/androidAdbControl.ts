import { execFile } from "node:child_process";
import { mkdtemp, open, rm, rmdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import type { ApiOperationResult } from "@rabiroute/host-api/manager/apiOperationContract";

const run = promisify(execFile);
const headers = { "cache-control": "no-store" };
const apkMaxBytes = 512 * 1024 * 1024;
// Relay also encodes the JSON body when it forwards the chunk to the PC worker.
export const adbChunkMaxBytes = 128 * 1024;
const receiptLifetime = 30 * 60_000;
const packageName = /^[A-Za-z][A-Za-z0-9_]*(?:\.[A-Za-z][A-Za-z0-9_]*)+$/;
const operation = "adb";
const ok = (data: object): ApiOperationResult => ({ status: 200, headers, body: { code: 0, data: { operation, ...data } } });
const fail = (status: number, errorCode: string, message: string): ApiOperationResult =>
  ({ status, headers, body: { code: -1, errorCode, message } });
const conflict = () => fail(409, "ANDROID_ADB_REQUEST_CONFLICT", "Resume the original APK at the offset reported for this request.");

type Device = { adb?: string; serial: string; aapt?: string };
type PackageVersion = { packageId: string; versionCode: string; versionName?: string };
type InstallResult = { state: "installed" | "failed" | "uncertain"; app?: PackageVersion; detail?: string };
type Install = { requestId: string; owner: string | undefined; controlSessionId?: string; fileName: string; size: number; received: number;
  directory?: string; work?: Promise<InstallResult>; result?: InstallResult | { state: "cancelled" } };
type Launch = { packageId: string; owner: string | undefined; result: Promise<ApiOperationResult>; expiresAt: number };

/** Uses the selected bridge's existing ADB authorization and keeps APK data on its owner. */
export class AndroidAdbControl {
  readonly capabilities: readonly string[];
  private upload?: Install;
  private tail: Promise<unknown> = Promise.resolve();
  private readonly launches = new Map<string, Launch>();
  private readonly receipts = new Map<string, Install & { expiresAt: number }>();
  private expiry?: ReturnType<typeof setTimeout>;

  constructor(private readonly device: Device, private readonly retired: AbortSignal, private readonly installChanged?: () => void) {
    this.capabilities = ["adb.status", "adb.apps.list", "adb.apps.open", "adb.logs.read",
      ...(device.aapt ? ["adb.install.begin", "adb.install.chunk", "adb.install.commit", "adb.install.status", "adb.install.cancel"] : [])];
  }

  get hasInstall() { return this.upload !== undefined; }

  async online(signal?: AbortSignal) {
    return this.adb(["get-state"], signal, 1500).then(reply => reply.trim() === "device").catch(() => false);
  }

  private async adb(args: string[], signal?: AbortSignal, timeout = 12_000, maxBuffer = 512 * 1024) {
    return (await run(this.device.adb ?? "adb", ["-s", this.device.serial, ...args],
      { windowsHide: true, timeout, maxBuffer, signal: signal ? AbortSignal.any([signal, this.retired]) : this.retired })).stdout;
  }

  private async apps(filter: string[], signal?: AbortSignal): Promise<PackageVersion[]> {
    const output = await this.adb(["shell", "cmd", "package", "list", "packages", "--user", "current", "--show-versioncode", ...filter], signal);
    return output.split(/\r?\n/).flatMap(line => {
      const match = /^package:([\w.]+)\s+versionCode:(\d+)\s*$/.exec(line);
      return match && packageName.test(match[1]!) ? [{ packageId: match[1]!, versionCode: match[2]! }] : [];
    }).sort((a, b) => a.packageId.localeCompare(b.packageId));
  }

  async execute(body: Record<string, unknown>, signal?: AbortSignal, owner?: string): Promise<ApiOperationResult> {
    const action = String(body.action);
    if (!this.capabilities.includes(action)) return fail(404, "ANDROID_ADB_ACTION_UNAVAILABLE", "This action is not enabled on the selected Android bridge.");
    const id = String(body.packageId ?? "");
    if ((action === "adb.apps.open" || action === "adb.logs.read") && !packageName.test(id)) {
      return fail(400, "ANDROID_ADB_INVALID_PACKAGE", "Select a valid Android package.");
    }
    try {
      switch (action) {
        case "adb.status":
          return ok({ state: await this.online(signal) ? "online" : "offline", maxApkBytes: apkMaxBytes, chunkBytes: adbChunkMaxBytes });
        case "adb.apps.list":
          return ok({ state: "ready", apps: await this.apps(["-3"], signal) });
        case "adb.apps.open":
          return this.launch(id, String(body.requestId), owner, signal);
        case "adb.logs.read":
          return await this.logs(id, signal);
        default:
          return await this.serialized(() => { signal?.throwIfAborted(); return this.staging(action, body, owner); });
      }
    } catch {
      signal?.throwIfAborted();
      return fail(503, "ANDROID_ADB_UNAVAILABLE", "The Android bridge could not read the device or stage the APK. Check the bridge and the original request.");
    }
  }

  private launch(packageId: string, requestId: string, owner: string | undefined, signal?: AbortSignal): Promise<ApiOperationResult> {
    const now = Date.now();
    for (const [key, value] of this.launches) if (value.expiresAt <= now) this.launches.delete(key);
    const previous = this.launches.get(requestId);
    if (previous) return previous.packageId === packageId && previous.owner === owner ? previous.result : Promise.resolve(conflict());
    if (this.launches.size >= 128) return Promise.resolve(fail(429, "ANDROID_ADB_LAUNCH_LIMIT", "Wait for older launch receipts to expire."));
    const result = this.openApp(packageId, signal)
      .then(state => ok({ state, requestId }))
      .catch(() => ok({ state: "uncertain", requestId }));
    this.launches.set(requestId, { packageId, owner, result, expiresAt: now + receiptLifetime });
    return result;
  }

  private async openApp(packageId: string, signal?: AbortSignal) {
    const intent = ["-a", "android.intent.action.MAIN", "-c", "android.intent.category.LAUNCHER"];
    const resolved = await this.adb(["shell", "cmd", "package", "resolve-activity", "--brief", "--user", "current", ...intent, packageId], signal);
    const component = resolved.trim().split(/\r?\n/).at(-1) ?? "";
    if (!component.startsWith(packageId + "/") || !/^[\w.]+\/[\w.$]+$/.test(component)) return "failed";
    signal?.throwIfAborted();
    const output = await this.adb(["shell", "am", "start", "--user", "current", "-W", ...intent, "-n", "'" + component + "'"], signal);
    return /(?:^|\n)Status:\s+ok\b/i.test(output) ? "opened" : "failed";
  }

  private async logs(packageId: string, signal?: AbortSignal) {
    const belongsToPackage = (name: string) => name === packageId || name.startsWith(packageId + ":");
    const [processes, crashBuffer] = await Promise.all([
      this.adb(["shell", "ps", "-A", "-o", "PID,NAME"], signal),
      this.adb(["logcat", "-d", "-b", "crash", "-t", "160", "-v", "threadtime", "AndroidRuntime:E", "*:S"], signal)
    ]);
    const pids = processes.split(/\r?\n/).flatMap(line => {
      const match = /^\s*(\d+)\s+(\S+)\s*$/.exec(line);
      return match && belongsToPackage(match[2]!) ? [match[1]!] : [];
    }).slice(0, 8);
    const logs = await Promise.all(pids.map(pid => this.adb(["logcat", "-d", "-b", "main", "-b", "system",
      "--pid=" + pid, "-t", "100", "-v", "threadtime"], signal).then(value => ({ pid, text: value.trim().slice(-30_000) }))));
    const blocks = new Map<string, string[]>();
    const crashes: Array<{ pid: string; text: string }> = [];
    for (const line of crashBuffer.split(/\r?\n/)) {
      const match = /^\S+\s+\S+\s+(\d+)\s+\d+\s+E\s+AndroidRuntime:\s+(.*)$/.exec(line);
      if (!match) continue;
      const pid = match[1]!;
      const entry = match[2]!;
      if (entry.startsWith("FATAL EXCEPTION:")) {
        blocks.set(pid, [line]);
      } else {
        blocks.get(pid)?.push(line);
      }
    }
    for (const [pid, block] of blocks) {
      const processLine = block[1]?.match(/AndroidRuntime:\s+Process: ([^,]+), PID: (\d+)\s*$/);
      if (processLine && processLine[2] === pid && belongsToPackage(processLine[1]!)) {
        crashes.push({ pid, text: block.join("\n").slice(-30_000) });
      }
    }
    return ok({ state: pids.length || crashes.length ? "ready" : "app-stopped", logs: [...logs, ...crashes.slice(-4)] });
  }

  private serialized<T>(work: () => Promise<T>) {
    const next = this.tail.then(work);
    this.tail = next.catch(() => undefined);
    return next;
  }

  private async staging(action: string, body: Record<string, unknown>, owner: string | undefined): Promise<ApiOperationResult> {
    this.retired.throwIfAborted();
    const requestId = String(body.requestId);
    const controlSessionId = typeof body.controlSessionId === "string" ? body.controlSessionId : undefined;
    for (const [key, value] of this.receipts) if (value.expiresAt <= Date.now()) this.receipts.delete(key);
    const previous = this.receipts.get(requestId);
    if (previous) {
      return action !== "adb.install.status" && (previous.owner !== owner ||
        (action === "adb.install.begin" && (previous.fileName !== body.fileName || previous.size !== body.size)))
        ? conflict() : this.receipt(previous);
    }
    const row = this.upload;
    if (action === "adb.install.begin") {
      const fileName = String(body.fileName);
      const size = Number(body.size);
      if (row?.requestId === requestId) return row.fileName === fileName && row.size === size && row.owner === owner &&
        row.controlSessionId === controlSessionId ? this.receipt(row) : conflict();
      if (row) return fail(409, "ANDROID_ADB_INSTALL_BUSY", "An APK is already being prepared or installed on this device.");
      if (this.receipts.size >= 32) return fail(429, "ANDROID_ADB_INSTALL_LIMIT", "Wait for older installation receipts to expire.");
      const directory = await mkdtemp(join(tmpdir(), "rabi-adb-"));
      const next = { requestId, owner, controlSessionId, fileName, size, directory, received: 0 };
      this.upload = next;
      this.touch(next);
      return this.receipt(next);
    }
    if (!row || row.requestId !== requestId) return ok({ state: "absent", requestId });
    if (action === "adb.install.status") return this.receipt(row);
    if (row.owner !== owner || (action !== "adb.install.cancel" && row.controlSessionId !== controlSessionId)) return conflict();
    if (action === "adb.install.cancel" && !row.work && !row.result) {
      await this.complete(row, { state: "cancelled" });
      return this.receipt(row);
    }
    if (row.work || row.result || action === "adb.install.cancel") return this.receipt(row);
    if (action === "adb.install.commit") {
      if (row.received !== row.size) return conflict();
      const apk = join(row.directory!, "install.apk");
      row.work = this.install(apk).then(async result => {
        try { await this.complete(row, result); }
        catch {
          const newlySettled = !row.result;
          row.result = result;
          this.touch(row);
          if (newlySettled) this.publishInstallChange();
        }
        return result;
      });
      return this.receipt(row);
    }
    const base64 = String(body.data);
    const data = Buffer.from(base64, "base64");
    const offset = Number(body.offset);
    if (!data.length || data.length > adbChunkMaxBytes || data.toString("base64") !== base64 ||
      offset > row.received || offset + data.length > row.size) return conflict();
    const file = await open(join(row.directory!, "install.apk"), row.received ? "r+" : "w+");
    try {
      if (offset < row.received) {
        if (offset + data.length > row.received) return conflict();
        const existing = await file.read(Buffer.alloc(data.length), 0, data.length, offset);
        if (existing.bytesRead !== data.length || !existing.buffer.equals(data)) return conflict();
      } else {
        const { bytesWritten } = await file.write(data, 0, data.length, offset);
        if (bytesWritten !== data.length) throw new Error("Incomplete APK write.");
        row.received += data.length;
      }
    } finally { await file.close(); }
    this.touch(row);
    return this.receipt(row);
  }

  /** Cancel staging, or wait for accepted install work without blocking status reads. */
  async releaseControlSession(id: string) {
    const submitted = await this.serialized(async () => {
      const row = this.upload;
      if (!row || row.controlSessionId !== id) return;
      if (row.work) return { row, work: row.work };
      await this.complete(row, row.result ?? { state: "cancelled" });
    });
    if (!submitted) return;
    const result = await submitted.work;
    await this.serialized(async () => {
      if (this.upload === submitted.row) await this.complete(submitted.row, result);
    });
  }

  private async install(apk: string): Promise<InstallResult> {
    let app: PackageVersion;
    try {
      const { stdout } = await run(this.device.aapt!, ["dump", "badging", apk],
        { signal: this.retired, windowsHide: true, timeout: 15_000, maxBuffer: 512 * 1024 });
      const match = /^package: name='([^']+)' versionCode='(\d+)' versionName='([^']*)'/m.exec(stdout);
      if (!match || !packageName.test(match[1]!)) return { state: "failed", detail: "APK_INVALID" };
      app = { packageId: match[1]!, versionCode: match[2]!, versionName: match[3] };
    } catch { return { state: "failed", detail: "APK_UNREADABLE" }; }
    try {
      const output = await this.adb(["install", "-r", apk], undefined, 180_000);
      if (!/^Success\s*$/m.test(output)) return { state: "uncertain", app };
      const installed = (await this.apps([app.packageId])).find(item => item.packageId === app.packageId);
      return { state: installed?.versionCode === app.versionCode ? "installed" : "uncertain", app };
    } catch (error) {
      const stderr = (error as { stderr?: string }).stderr;
      const detail = /\bINSTALL_(?:FAILED|PARSE_FAILED)_[A-Z0-9_]+\b/.exec(stderr ?? "")?.[0];
      return detail ? { state: "failed", app, detail } : { state: "uncertain", app };
    }
  }

  private receipt(row: Install) {
    return ok({ requestId: row.requestId, size: row.size, received: row.received,
      ...(row.result ?? { state: row.work ? "installing" : "uploading" }) });
  }

  private touch(row: Install) {
    clearTimeout(this.expiry);
    this.expiry = setTimeout(() => void this.serialized(async () => {
      if (this.upload === row && (!row.work || row.result)) {
        await this.complete(row, row.result ?? { state: "cancelled" });
      }
    }).catch(() => undefined), receiptLifetime);
    this.expiry.unref();
  }

  private async complete(row: Install, result: NonNullable<Install["result"]>) {
    await this.release(row);
    clearTimeout(this.expiry);
    const newlySettled = !row.result;
    row.result = result;
    this.receipts.set(row.requestId, { ...row, work: undefined, expiresAt: Date.now() + receiptLifetime });
    this.upload = undefined;
    if (newlySettled) this.publishInstallChange();
  }

  private publishInstallChange() {
    if (this.retired.aborted) return;
    try { this.installChanged?.(); }
    catch { /* The stored receipt remains available through its original status operation. */ }
  }

  private async release(row?: Install) {
    if (!row?.directory) return;
    await rm(join(row.directory, "install.apk"), { force: true });
    await rmdir(row.directory);
    row.directory = undefined;
  }

  async stop() {
    await this.serialized(async () => {
      const row = this.upload;
      await row?.work;
      clearTimeout(this.expiry);
      await this.release(row);
    });
  }
}
