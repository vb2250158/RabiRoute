import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { constants, promises as fs, watch as watchDirectory } from "node:fs";
import path from "node:path";
import { createInterface } from "node:readline";
import { setTimeout as delay } from "node:timers/promises";
import { atomicRecordingJson } from "./allDayRecording.js";
import type { CompanionRecordingPage, CompanionRecordingPart, CompanionRecordingRange } from "./companionRecordingConsumer.js";
import type { CompanionCapture, CompanionCaptureSource } from "./companionRecordingRuntime.js";

const retentionSeconds = 60;
const shutdownMs = 18_000;
const terminal = new Set(["stopped", "interrupted", "failed"]);
const fragmentName = /^segments\/[0-9]{9}\/(?:video\.mkv|playback\.wav|storyboard\.jpg)$/;
const reasonCode = /^[a-z][a-z0-9_]{0,63}$/;
const media = {
  video: { name: "video.mkv", maxBytes: 32 * 1024 * 1024 },
  audio: { name: "playback.wav", maxBytes: 4 * 1024 * 1024 },
  storyboard: { name: "storyboard.jpg", maxBytes: 2 * 1024 * 1024 },
} as const;
export type CompanionRecordingMedia = keyof typeof media;

type Range = { startS: number; endS: number };
type Stage = { state: string; file?: string };
type NativePart = Range & {
  sequence: number; state: "ready" | "gap"; reason?: string; startUtc?: string; endUtc?: string;
  reviewStartS?: number; reviewEndS?: number;
  video?: { file: string }; audio?: { file: string; missingS: number };
  storyboard?: Stage; asr?: Stage;
  foreground?: { atS: number; targetForeground: boolean }[];
  sourceGaps?: (Range & { reason: string; missingS?: number })[];
};
type NativeRead = {
  cursor: { through: number; atS: number }; items: NativePart[];
  expired?: Range & { acknowledgeThrough?: number }; acknowledgeThrough?: number;
  retainedFromS: number; indexedThroughS: number; capture: NativeStatus;
};
type NativeStatus = {
  state: string; startedUtc?: string; throughS: number; sourceError?: string;
};
type Lease = { activityId: string; revision: number; token: string };
type CaptureConnection = {
  exited: Promise<void>;
  request<T>(op: string, body: object, signal: AbortSignal): Promise<T>;
  close(): Promise<void>;
};

function validRange(value: Range) {
  return Number.isFinite(value.startS) && Number.isFinite(value.endS) && value.startS >= 0 && value.endS > value.startS;
}

function code(reason?: string) {
  return reason && reasonCode.test(reason) ? reason : "capture_gap";
}

function partRange(part: Range) {
  return { start_s: part.startS, end_s: part.endS };
}

// Confirm only the expired prefix when the producer offers both expiry and surviving media.
export function companionRecordingPage(page: NativeRead): CompanionRecordingPage {
  const cursor = { through: page.cursor.through, at_s: page.cursor.atS };
  if (page.expired && validRange(page.expired)) {
    return { cursor, items: [], expired_range: partRange(page.expired), acknowledge_through: page.expired.acknowledgeThrough };
  }
  const [part] = page.items;
  if (!part || !validRange(part) || !Number.isSafeInteger(part.sequence) || part.sequence <= 0) {
    if (part) throw new Error("Invalid companion capture fragment");
    return { cursor, items: [] };
  }
  return { cursor, items: [{ ...partRange(part), seq: part.sequence, state: part.state, reason: code(part.reason) }],
    acknowledge_through: page.acknowledgeThrough };
}

function within(root: string, file: string) {
  const relative = path.relative(root, file);
  return Boolean(relative) && !path.isAbsolute(relative) && relative !== ".." && !relative.startsWith(".." + path.sep);
}

function mediaFile(part: NativePart, kind: CompanionRecordingMedia) {
  const file = part[kind]?.file;
  return part.state === "ready" && typeof file === "string" && fragmentName.test(file) && path.posix.basename(file) === media[kind].name
    ? file : undefined;
}

function publicRecordingPart(part: NativePart) {
  const gaps = part.sourceGaps?.filter(validRange).map(gap => ({
    ...partRange(gap), reason: code(gap.reason), ...(Number.isFinite(gap.missingS) ? { missing_s: gap.missingS } : {}),
  }));
  return { ...partRange(part), sequence: part.sequence, state: part.state,
    ...(part.state === "gap" ? { reason: code(part.reason) } : {
      startUtc: part.startUtc, endUtc: part.endUtc, reviewStartSeconds: part.reviewStartS, reviewEndSeconds: part.reviewEndS,
      playbackMissingSeconds: part.audio?.missingS, asr: part.asr?.state, storyboard: part.storyboard?.state,
      gaps, media: (Object.keys(media) as CompanionRecordingMedia[]).filter(kind => mediaFile(part, kind)),
    }),
  };
}

class CaptureWorker implements CaptureConnection {
  private readonly child: ChildProcessWithoutNullStreams;
  private readonly calls = new Map<number, { resolve(data: never): void; reject(error: Error): void }>();
  private id = 0;
  private closed = false;
  readonly exited: Promise<void>;

  constructor(python: string, entry: string, ffmpeg: string, loopback: string, root: string) {
    this.child = spawn(python, ["-I", "-B", "-c",
      "import runpy,sys; p=sys.argv.pop(1); sys.path.insert(0,p.rsplit(chr(92),1)[0]); runpy.run_path(p,run_name='__main__')",
      entry, "--private-root", root, "--ffmpeg", ffmpeg, "--loopback", loopback],
    { cwd: path.dirname(entry), windowsHide: true });
    const finish = () => {
      this.closed = true;
      for (const call of this.calls.values()) call.reject(new Error("Companion capture worker exited"));
      this.calls.clear();
    };
    this.exited = new Promise(resolve => this.child.once("close", () => { finish(); resolve(); }));
    this.child.once("error", finish);
    this.child.stdin.on("error", finish);
    this.child.stderr.resume();
    createInterface({ input: this.child.stdout }).on("line", line => {
      try {
        if (line.length > 256 * 1024) throw new Error("Companion capture response exceeded the limit");
        const response = JSON.parse(line);
        const pending = this.calls.get(response.id);
        if (response.ok === true) pending?.resolve(response.data as never);
        else pending?.reject(new Error(code(response.error?.code)));
      } catch {
        finish();
      }
    });
  }

  async request<T>(op: string, body: object, signal: AbortSignal): Promise<T> {
    signal = AbortSignal.any([signal, AbortSignal.timeout(6500)]);
    signal.throwIfAborted();
    if (this.closed) throw new Error("Companion capture worker is unavailable");
    const id = ++this.id;
    const onAbort = () => this.calls.get(id)?.reject(new Error("Companion capture command expired"));
    try {
      return await new Promise<T>((resolve, reject) => {
        this.calls.set(id, { resolve, reject });
        signal.addEventListener("abort", onAbort, { once: true });
        this.child.stdin.write(JSON.stringify({ id, op, ...body }) + "\n");
      });
    } finally {
      signal.removeEventListener("abort", onAbort);
      this.calls.delete(id);
    }
  }

  async close() {
    this.child.stdin.end();
    const watchdog = AbortSignal.timeout(shutdownMs);
    await Promise.race([this.exited, once(watchdog, "abort")]);
    if (this.child.exitCode === null && this.child.signalCode === null) {
      this.child.kill();
      await Promise.race([this.exited, delay(2_000)]);
    }
    if (this.child.exitCode === null && this.child.signalCode === null) throw new Error("Companion capture worker exit is unconfirmed");
  }
}

export class NativeCompanionCapture implements CompanionCapture {
  private readonly offered = new Map<number, NativePart>();
  private committedGaps: (CompanionRecordingRange & { sequence: number; reason: string })[] = [];
  private retirement?: Promise<void>;
  private released?: Promise<void>;
  private health?: (reason: string) => void;
  endedAt?: number;
  private readonly expiry = new AbortController();

  constructor(private readonly worker: CaptureConnection, private readonly lease: Lease, private readonly root: string,
    private readonly privateRoot: string, readonly startedAt: number) {}

  async read(signal: AbortSignal) {
    const page = await this.worker.request<NativeRead>("read", { lease: this.lease, limit: 1 }, signal);
    const result = companionRecordingPage(page);
    const first = page.items[0];
    if (result.items.length && first) {
      this.offered.set(first.sequence, first);
      if (this.offered.size > 24) this.offered.delete(this.offered.keys().next().value!);
    }
    if (result.acknowledge_through === undefined && terminal.has(page.capture.state) && !this.retirement) {
      this.health?.(code(page.capture.sourceError || "capture_interrupted"));
    }
    return result;
  }

  async acknowledge(through: number, signal: AbortSignal) {
    const response = await this.worker.request<{ cursor: { through: number; atS: number } }>("ack", { lease: this.lease, through }, signal);
    return response.cursor;
  }

  async ready(part: CompanionRecordingPart, signal: AbortSignal) {
    const found = this.offered.get(part.seq);
    if (!found || found.state !== "ready") throw new Error("Capture no longer owns the offered part");
    const startedAt = Date.parse(found.startUtc ?? ""), endedAt = Date.parse(found.endUtc ?? "");
    if (!Number.isFinite(startedAt) || !Number.isFinite(endedAt) || endedAt <= startedAt || !mediaFile(found, "video") || !mediaFile(found, "audio")) {
      throw new Error("Invalid companion capture media");
    }
    signal.throwIfAborted();
    return { startedAt, endedAt, audioStatus: found.asr?.state ?? "unavailable", storyboard: found.storyboard?.state,
      missingAudioMs: Math.max(0, Math.round((found.audio?.missingS ?? 0) * 1000)),
      sourceGaps: found.sourceGaps?.filter(gap => validRange(gap) && gap.reason !== "playback_coverage_gap")
        .map(gap => ({ ...partRange(gap), reason: code(gap.reason) })) ?? [],
      foreground: !found.foreground?.some(change => change.targetForeground !== true),
    };
  }

  async media(sequence: number, start: number, end: number, kind: CompanionRecordingMedia, signal: AbortSignal) {
    const page = await this.readRange(start, end, signal);
    const item = page.items.find(part => part.sequence === sequence && (!part.foreground || part.foreground.every(change => change.targetForeground)));
    const file = item && mediaFile(item, kind);
    if (!file) return;
    try {
      const resolved = await fs.realpath(path.resolve(this.root, file));
      if (!within(this.root, resolved)) throw new Error("Companion capture file escaped its lease");
      const handle = await fs.open(resolved, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
      try {
        const stat = await handle.stat();
        if (!stat.isFile() || stat.size < 1 || stat.size > media[kind].maxBytes) throw new Error("Invalid capture file size");
        const bytes = Buffer.allocUnsafe(stat.size);
        const result = await handle.read(bytes, 0, bytes.length, 0);
        signal.throwIfAborted();
        if (result.bytesRead !== bytes.length) return;
        return bytes;
      } finally {
        await handle.close();
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  }

  private readRange(startS: number, endS: number, signal: AbortSignal) {
    return this.worker.request<NativeRead>("review", { lease: this.lease, startS, endS, limit: 32 }, signal);
  }

  async review(start: number, end: number, signal: AbortSignal) {
    if (this.released) return { expired: { start_s: start, end_s: end }, items: [] };
    const page = await this.readRange(start, end, signal);
    return { retainedFromSeconds: page.retainedFromS, indexedThroughSeconds: page.indexedThroughS,
      ...(page.expired ? { expired: partRange(page.expired) } : {}),
      items: page.items.filter(part => validRange(part) && !part.foreground?.some(change => !change.targetForeground)).map(publicRecordingPart),
    };
  }

  async markAsr(sequence: number, state: "processing" | "deferred" | "transcribed" | "empty" | "unavailable", signal: AbortSignal) {
    await this.worker.request("asrState", { lease: this.lease, sequence, state }, signal);
  }

  async recordGap(gap: CompanionRecordingRange & { reason: string }, sequence: number, signal: AbortSignal) {
    signal.throwIfAborted();
    const same = (item: typeof this.committedGaps[number]) =>
      item.sequence === sequence && item.start_s === gap.start_s && item.end_s === gap.end_s && item.reason === gap.reason;
    if (this.committedGaps.some(same)) return;
    const next = [...this.committedGaps.slice(-63), { ...gap, sequence }];
    await atomicRecordingJson(path.join(this.root, "delivery-gaps.json"), {
      activityId: this.lease.activityId, startedAt: this.startedAt, gaps: next,
    }, () => signal.throwIfAborted());
    this.committedGaps = next;
  }

  watch(changed: () => void, interrupted?: (reason: string) => void) {
    this.health = interrupted;
    const watcher = watchDirectory(this.root, { persistent: false }, (_event, file) => {
      if (file === "publication.json" || !file) changed();
    });
    watcher.on("error", () => { watcher.close(); this.health?.("publication_watch_failed"); });
    void this.worker.exited.then(() => this.health?.("capture_worker_exited"));
    return () => { this.health = undefined; watcher.close(); };
  }

  stop() {
    return this.retirement ??= this.seal().catch(error => { this.retirement = undefined; throw error; });
  }

  private async seal() {
    const signal = AbortSignal.timeout(shutdownMs);
    try {
      await this.worker.request("stop", { lease: this.lease }, signal);
      let state = (await this.worker.request<{ capture: NativeStatus }>("status", { lease: this.lease }, signal)).capture;
      while (!terminal.has(state.state)) {
        await delay(100, undefined, { signal });
        state = (await this.worker.request<{ capture: NativeStatus }>("status", { lease: this.lease }, signal)).capture;
      }
      if (Number.isFinite(state.throughS)) this.endedAt = this.startedAt + state.throughS * 1000;
    } catch {
      await this.release();
      return;
    }
    const timer = setTimeout(() => { void this.release().catch(() => undefined); }, retentionSeconds * 1000);
    timer.unref();
    this.expiry.signal.addEventListener("abort", () => clearTimeout(timer), { once: true });
  }

  release() {
    this.expiry.abort();
    return this.released ??= this.worker.close().then(async () => {
      if (within(this.privateRoot, this.root)) await fs.rm(this.root, { recursive: true, force: true });
    }).catch(error => { this.released = undefined; throw error; });
  }
}

async function managedFfmpeg(adapter: string) {
  const receipt = JSON.parse(await fs.readFile(path.join(adapter, "build-receipt.json"), "utf8"));
  const digest: unknown = receipt.ffmpegSha256;
  if (typeof digest !== "string" || !/^[a-f0-9]{64}$/i.test(digest)) throw new Error("Companion FFmpeg build receipt is missing");
  const verified = async (candidate: string) => {
    const real = await fs.realpath(candidate).catch(() => undefined);
    if (!real) return;
    const stat = await fs.stat(real);
    if (!stat.isFile() || stat.size > 128 * 1024 * 1024) return;
    const found = createHash("sha256").update(await fs.readFile(real)).digest("hex");
    if (found === digest.toLowerCase()) return real;
  };
  const explicit = process.env.RABIROUTE_COMPANION_FFMPEG_PATH;
  if (explicit) {
    if (!path.isAbsolute(explicit)) throw new Error("Companion FFmpeg path must be absolute");
    const resolved = await verified(explicit);
    if (!resolved) throw new Error("Managed companion FFmpeg does not match the build receipt");
    return resolved;
  }
  const packaged = path.join(adapter, "ffmpeg", "bin", "ffmpeg.exe");
  const packagedPath = await verified(packaged);
  if (packagedPath) return packagedPath;
  if (!process.env.LOCALAPPDATA) throw new Error("Managed companion FFmpeg is unavailable");
  const root = path.join(process.env.LOCALAPPDATA, "RabiRoute", "tools", "ffmpeg");
  const folders = await fs.readdir(root, { withFileTypes: true });
  for (const folder of folders.filter(item => item.isDirectory() && /^ffmpeg-[0-9.]+-full_build-shared$/.test(item.name))
    .sort((left, right) => right.name.localeCompare(left.name, "en", { numeric: true }))) {
    const file = path.join(root, folder.name, "bin", "ffmpeg.exe");
    const resolved = await verified(file);
    if (resolved) return resolved;
  }
  throw new Error("Managed companion FFmpeg is unavailable");
}

export function createNativeCompanionCapture(adapter: string, storage: string) {
  let revision = 0;
  let recovered = false;
  return async (source: CompanionCaptureSource, signal: AbortSignal) => {
    if (process.platform !== "win32") throw new Error("Desktop window recording requires Windows");
    const hwnd = Number(source.target.windowId);
    if (!Number.isSafeInteger(hwnd) || hwnd < 1) throw new Error("Invalid companion capture window");
    const entry = await fs.realpath(path.join(adapter, "runtime.py"));
    const ffmpeg = await managedFfmpeg(adapter);
    const python = await fs.realpath(path.join(adapter, "python", "python.exe"));
    const loopback = await fs.realpath(path.join(adapter, "process_loopback.exe"));
    await fs.mkdir(storage, { recursive: true, mode: 0o700 });
    const privateRoot = await fs.realpath(storage);
    if (!recovered) {
      const orphanCutoff = Date.now() - 120_000;
      for (const item of await fs.readdir(privateRoot, { withFileTypes: true })) {
        if (!item.isDirectory() || !/^[a-f0-9]{24}$/.test(item.name)) continue;
        const directory = await fs.realpath(path.join(privateRoot, item.name)).catch(() => undefined);
        if (!directory || !within(privateRoot, directory)) continue;
        const lastChanged = await fs.stat(directory).then(entry => entry.mtimeMs, () => Infinity);
        if (lastChanged < orphanCutoff) await fs.rm(directory, { recursive: true, force: true });
      }
      recovered = true;
    }
    signal.throwIfAborted();
    const worker = new CaptureWorker(python, entry, ffmpeg, loopback, privateRoot);
    const startSignal = AbortSignal.any([signal, AbortSignal.timeout(12_000)]);
    let root: string | undefined;
    try {
      const hello = await worker.request<{ version: number }>("hello", {}, startSignal);
      if (hello.version !== 1) throw new Error("Incompatible companion capture worker");
      const binding = await worker.request<{ lease: Lease; captureRoot: string; capture: NativeStatus }>("start", {
        activityId: source.activityId, revision: ++revision, window: { hwnd, pid: source.target.pid },
        options: { segmentSeconds: 3, retentionSeconds, foregroundOnly: true },
      }, startSignal);
      const candidate = await fs.realpath(binding.captureRoot);
      if (!within(privateRoot, candidate) || !/^[a-f0-9]{24}$/.test(path.basename(candidate))) throw new Error("Invalid companion capture lease directory");
      root = candidate;
      let state = binding.capture;
      while (state.state !== "recording") {
        if (terminal.has(state.state)) throw new Error("Companion window capture failed");
        await delay(125, undefined, { signal: startSignal });
        state = (await worker.request<{ capture: NativeStatus }>("status", { lease: binding.lease }, startSignal)).capture;
      }
      const startedAt = Date.parse(state.startedUtc ?? "");
      if (!Number.isFinite(startedAt) || startedAt < source.startedAt - 1000) throw new Error("Invalid companion capture start");
      return new NativeCompanionCapture(worker, binding.lease, root, privateRoot, startedAt);
    } catch (error) {
      await worker.close();
      if (root && within(privateRoot, root)) await fs.rm(root, { recursive: true, force: true });
      throw error;
    }
  };
}
