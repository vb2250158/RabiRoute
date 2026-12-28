import { FsAwaitDiagnostics, traceFsAwait, type SlowFsReporter } from "../shared/fsAwaitDiagnostics.js";
import { createHash } from "node:crypto";
import type { Stats } from "node:fs";
import fs, { type FileHandle } from "node:fs/promises";
import path from "node:path";
import { PassThrough, Readable, Transform } from "node:stream";
import { finished, pipeline } from "node:stream/promises";
import { StringDecoder } from "node:string_decoder";
import { promisify } from "node:util";
import { gunzip } from "node:zlib";
import type { ApiHttpProxyInput } from "./apiOperationContract.js";
import { WEB_PATCH_HASH, WEB_PATCH_PREFIX, webPatchPath, type WebPatchManifest } from "./webPatchCatalog.js";
import type { WebPatchService } from "./webPatchService.js";

const webTypes: Readonly<Record<string, string>> = {
  ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8", ".json": "application/json; charset=utf-8", ".png": "image/png",
  ".svg": "image/svg+xml; charset=utf-8", ".woff": "font/woff", ".woff2": "font/woff2"
};
const patchTypes = { ...webTypes, ".md": "text/plain; charset=utf-8", ".svg": "image/svg+xml", ".ico": "image/x-icon" };
const missingBuild = "RabiRoute WebGUI build is missing. Run `npm run webgui:build` or `npm run build`.";
const immutable = "public, max-age=31536000, immutable";
const compressibleAsset = /^(?:web\/)?assets\/[^/]+-[A-Za-z0-9_-]{8,}\.(?:js|css)$/;
const gzipVerificationBudget = 8 * 1024 * 1024;
const maximumGzipVerifications = 32;
const decompressGzip = promisify(gunzip);
type OpenFile = { handle: FileHandle; root: string; realRoot: string; filename: string; rootStat: Stats; stat: Stats };

function gzipAsset(filename: string, input: ApiHttpProxyInput): string | undefined {
  if (!compressibleAsset.test(filename)) return undefined;
  const encodings = String(input.request.headers["accept-encoding"] ?? "").toLowerCase().split(",")
    .map(encoding => encoding.split(";").map(part => part.trim()));
  const explicit = encodings.filter(parts => parts[0] === "gzip");
  const matches = explicit.length ? explicit : encodings.filter(parts => parts[0] === "*");
  return matches.length && matches.every(([, ...parameters]) => {
    const weights = parameters.filter(parameter => /^q\s*=/.test(parameter));
    if (!weights.length) return true;
    const weight = weights[0]!.split("=")[1]?.trim() ?? "";
    return weights.length === 1 && /^(?:0\.\d{1,3}|1(?:\.0{0,3})?)$/.test(weight) && Number(weight) > 0;
  }) ? `${filename}.gz` : undefined;
}

function compressionHeaders(filename: string, file: OpenFile): Record<string, string> {
  if (!compressibleAsset.test(filename)) return {};
  return file.filename.endsWith(".gz")
    ? { vary: "Accept-Encoding", "content-encoding": "gzip" }
    : { vary: "Accept-Encoding" };
}

function within(root: string, filename: string): boolean {
  const relative = path.relative(root, filename);
  return relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
}
function sameFile(left: Stats, right: Stats): boolean {
  return left.dev === right.dev && left.ino === right.ino && left.size === right.size
    && left.mtimeMs === right.mtimeMs && left.ctimeMs === right.ctimeMs;
}
function sameRoot(left: Stats, right: Stats): boolean { return left.dev === right.dev && left.ino === right.ino; }

/** Fixed-width substitutions keep only a UTF-8 decoder and a 64-character boundary window. */
function documentRewrite(revision: string): Transform {
  const decoder = new StringDecoder("utf8"); let pending = ""; let html = false;
  const root = /<html\b/i;
  const assets = /((?:src|href)=["'])((?:\.\/|\/)?assets\/)(?=[^"'])/g;
  const flush = (final: boolean): string => {
    let end = final ? pending.length : Math.max(0, pending.length - 64);
    if (!final) for (const expression of [root, assets]) {
      for (const match of pending.matchAll(new RegExp(expression.source, expression.flags.includes("g") ? expression.flags : expression.flags + "g"))) {
        if (match.index! < end && match.index! + match[0].length >= end) end = match.index!;
      }
    }
    // StringDecoder preserves UTF-8 characters; the retained UTF-16 window must
    // also avoid splitting a surrogate pair before Transform encodes its output.
    if (!final && end > 0 && /[\uD800-\uDBFF]/.test(pending[end - 1]!) && /[\uDC00-\uDFFF]/.test(pending[end]!)) end--;
    let output = pending.slice(0, end); pending = pending.slice(end);
    if (!html) output = output.replace(root, match => { html = true; return `${match} data-rabi-web-release="${revision}"`; });
    return output.replace(assets, (_match, prefix: string) => `${prefix}${WEB_PATCH_PREFIX}${revision}/web/assets/`);
  };
  return new Transform({ transform(chunk, _encoding, done) { pending += decoder.write(chunk); done(null, flush(false)); },
    flush(done) { pending += decoder.end(); done(null, flush(true)); } });
}

/** Filesystem owner for the existing package/dist and immutable Web release resources. */
export class NativeWebguiStaticOwner {
  private activeFiles = 0;
  private gzipVerificationBytes = 0;
  private readonly verifiedGzip = new Set<string>();
  constructor(private readonly options: {
    packageRoot: string; webuiDistPath: string; onSlowFs?: SlowFsReporter;
    patches: Pick<WebPatchService, "candidates" | "status" | "staticManifest">;
    isControlPath(pathname: string): boolean;
  }) {}

  activeFileCount(): number { return this.activeFiles; }

  private async open(root: string, relative: string, input: ApiHttpProxyInput, trace?: FsAwaitDiagnostics): Promise<OpenFile | undefined> {
    input.assertCurrent();
    const filename = path.resolve(root, relative);
    if (!within(root, filename)) return undefined;
    let handle: FileHandle | undefined;
    try {
      const realRoot = await traceFsAwait(trace, "root.realpath", fs.realpath(root)); input.assertCurrent();
      const rootStat = await traceFsAwait(trace, "root.stat", fs.stat(realRoot)); input.assertCurrent();
      const realFile = await traceFsAwait(trace, "file.realpath", fs.realpath(filename)); input.assertCurrent();
      if (!within(realRoot, realFile)) return undefined;
      handle = await traceFsAwait(trace, "file.open", fs.open(realFile, "r")); input.assertCurrent();
      const stat = await traceFsAwait(trace, "file.fstat", handle.stat()); input.assertCurrent();
      if (!stat.isFile()) { await traceFsAwait(trace, "file.close", handle.close()); return undefined; }
      const file = { handle, root, realRoot, filename, rootStat, stat };
      await this.assertFile(file, input, trace);
      this.activeFiles++;
      return file;
    } catch (error) {
      handle && await traceFsAwait(trace, "file.close", handle.close());
      if (["ENOENT", "ENOTDIR", "ELOOP"].includes((error as NodeJS.ErrnoException).code ?? "")) return undefined;
      throw error;
    }
  }

  private async assertFile(file: OpenFile, input: ApiHttpProxyInput, trace?: FsAwaitDiagnostics): Promise<void> {
    input.assertCurrent();
    const realRoot = await traceFsAwait(trace, "root.realpath", fs.realpath(file.root)); input.assertCurrent();
    const rootStat = await traceFsAwait(trace, "root.stat", fs.stat(realRoot)); input.assertCurrent();
    if (realRoot !== file.realRoot || !sameRoot(rootStat, file.rootStat)) throw new Error("Static resource root changed.");
    const realFile = await traceFsAwait(trace, "file.realpath", fs.realpath(file.filename)); input.assertCurrent();
    if (!within(file.realRoot, realFile)) throw new Error("Static resource escaped its root.");
    const stat = await traceFsAwait(trace, "file.stat", fs.stat(realFile)); input.assertCurrent();
    if (!sameFile(stat, file.stat)) throw new Error("Static resource changed while reading.");
  }

  private async close(file: OpenFile, trace?: FsAwaitDiagnostics): Promise<void> {
    try { await traceFsAwait(trace, "file.close", file.handle.close()); } finally { this.activeFiles--; }
  }

  private async readGzipVerificationFile(file: OpenFile, input: ApiHttpProxyInput, trace?: FsAwaitDiagnostics): Promise<Buffer> {
    const bytes = Buffer.alloc(file.stat.size);
    let offset = 0;
    while (offset < bytes.length) {
      input.assertCurrent();
      const { bytesRead } = await traceFsAwait(trace, "gzip.verify.read", file.handle.read(bytes, offset, bytes.length - offset, offset));
      if (!bytesRead) throw new Error("Static resource changed while reading.");
      offset += bytesRead;
    }
    await this.assertFile(file, input, trace);
    return bytes;
  }

  private async verifyDistributionGzip(original: OpenFile, variant: OpenFile, input: ApiHttpProxyInput, trace?: FsAwaitDiagnostics): Promise<boolean> {
    if (original.realRoot !== variant.realRoot || !sameRoot(original.rootStat, variant.rootStat)
      || variant.stat.size >= original.stat.size) return false;
    const fingerprint = ({ filename, stat }: OpenFile) => [filename, stat.dev, stat.ino, stat.size, stat.mtimeMs, stat.ctimeMs];
    const key = JSON.stringify([original.realRoot, original.rootStat.dev, original.rootStat.ino, fingerprint(original), fingerprint(variant)]);
    if (this.verifiedGzip.has(key)) return true;
    // Bound identity, compressed and decoded bytes during optional validation.
    const bytes = original.stat.size * 2 + variant.stat.size;
    if (this.gzipVerificationBytes + bytes > gzipVerificationBudget) return false;
    this.gzipVerificationBytes += bytes;
    try {
      const encoded = await this.readGzipVerificationFile(variant, input, trace);
      const plain = await this.readGzipVerificationFile(original, input, trace);
      const decoded = await traceFsAwait(trace, "gzip.variant.decode", decompressGzip(encoded, { maxOutputLength: plain.length }));
      await this.assertFile(variant, input, trace);
      await this.assertFile(original, input, trace);
      if (!decoded.equals(plain)) return false;
      if (this.verifiedGzip.size >= maximumGzipVerifications) this.verifiedGzip.delete(this.verifiedGzip.values().next().value!);
      this.verifiedGzip.add(key);
      return true;
    } finally {
      this.gzipVerificationBytes -= bytes;
    }
  }

  private async distributionFile(root: string, filename: string, compressed: string | undefined, input: ApiHttpProxyInput, trace?: FsAwaitDiagnostics): Promise<OpenFile | undefined> {
    const original = await this.open(root, filename, input, trace);
    if (!original || !compressed) return original;
    let variant: OpenFile | undefined;
    let selected: OpenFile | undefined = original;
    try {
      variant = await this.open(root, compressed, input, trace);
      if (variant && await this.verifyDistributionGzip(original, variant, input, trace)) selected = variant;
    } catch {
      try { input.assertCurrent(); } catch (error) { selected = undefined; throw error; }
    } finally {
      if (selected !== original) await this.close(original, trace);
      if (variant && selected !== variant) await this.close(variant, trace);
    }
    return selected;
  }

  private async verify(file: OpenFile, expected: { size: number; sha256: string }, input: ApiHttpProxyInput, trace?: FsAwaitDiagnostics): Promise<void> {
    if (file.stat.size !== expected.size) throw new Error("Web patch asset integrity failed.");
    const hash = createHash("sha256");
    const buffer = Buffer.alloc(64 * 1024);
    let position = 0;
    while (position < expected.size) {
      input.assertCurrent();
      const { bytesRead } = await traceFsAwait(trace, "file.verify.read", file.handle.read(buffer, 0, Math.min(buffer.length, expected.size - position), position)); input.assertCurrent();
      if (!bytesRead) break;
      hash.update(buffer.subarray(0, bytesRead)); position += bytesRead;
    }
    await this.assertFile(file, input, trace);
    if (hash.digest("hex") !== expected.sha256) throw new Error("Web patch asset integrity failed.");
  }

  private async sendFile(file: OpenFile, input: ApiHttpProxyInput, headers: Record<string, string>, revision?: string, trace?: FsAwaitDiagnostics): Promise<void> {
    let source: Readable | undefined, pump: Transform | undefined;
    let transfer: Promise<void> | undefined, responseFinished: Promise<void> | undefined;
    try {
      await this.assertFile(file, input, trace);
      input.prepareResponse(200, headers); input.assertCurrent(); input.response.writeHead(200, headers);
      if (input.request.method === "HEAD") { input.response.end(); return; }
      const owner = this;
      const frameBytes = 64 * 1024;
      // A bounded disk read can cover two wire frames. Revalidate after each
      // read and again before yielding a buffered frame across backpressure.
      const readBytes = headers["content-type"] === webTypes[".js"] || headers["content-type"] === webTypes[".css"]
        ? 2 * frameBytes : frameBytes;
      source = Readable.from((async function* () {
        let position = 0;
        while (position < file.stat.size) {
          await owner.assertFile(file, input, trace);
          // With a frame already queued, keep the read-ahead within 128 KiB.
          const windowBytes = input.response.writableNeedDrain || pump?.readableLength ? frameBytes : readBytes;
          const buffer = Buffer.alloc(Math.min(windowBytes, file.stat.size - position));
          const { bytesRead } = await traceFsAwait(trace, "file.stream.read", file.handle.read(buffer, 0, buffer.length, position)); input.assertCurrent();
          if (!bytesRead) throw new Error("Static resource changed while reading.");
          position += bytesRead;
          for (let offset = 0; offset < bytesRead; offset += frameBytes) {
            await owner.assertFile(file, input, trace);
            yield buffer.subarray(offset, Math.min(offset + frameBytes, bytesRead));
          }
        }
        // Recheck identity when the final frame drains, including empty files.
        await owner.assertFile(file, input, trace);
      })(), { highWaterMark: 1 });
      pump = revision ? documentRewrite(revision) : new PassThrough({ highWaterMark: 64 * 1024 });
      responseFinished = finished(input.response, { cleanup: true });
      void responseFinished.catch(() => {});
      // Keep pipeline's producer listeners on its own stream, while joining the original HTTP completion.
      transfer = pipeline(source, pump, { signal: input.signal });
      pump.pipe(input.response);
      await Promise.all([transfer, responseFinished]);
    } catch (error) {
      if (input.response.headersSent && !input.response.destroyed) input.response.destroy();
      throw error;
    } finally {
      pump?.unpipe(input.response); pump?.destroy(); source?.destroy();
      await Promise.allSettled([...(transfer ? [transfer] : []), ...(responseFinished ? [responseFinished] : [])]);
      await this.close(file, trace);
    }
  }

  private send(input: ApiHttpProxyInput, status: number, body: string, headers: Record<string, string>): void {
    input.prepareResponse(status, headers); input.assertCurrent(); input.response.writeHead(status, headers);
    input.response.end(input.request.method === "HEAD" ? undefined : body);
  }
  private json(input: ApiHttpProxyInput, status: number, body: unknown): void {
    this.send(input, status, JSON.stringify(body), { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
  }

  private async manifest(revision: string, input: ApiHttpProxyInput, trace?: FsAwaitDiagnostics): Promise<Readonly<WebPatchManifest>> {
    // Publication identity, compatibility and manifest caching remain with WebPatchService.
    const manifest = await traceFsAwait(trace, "patch.staticManifest", this.options.patches.staticManifest(revision)); input.assertCurrent();
    const backend = this.options.patches.status().backend;
    if (backend !== undefined && backend !== manifest.backend) throw new Error("Web patch backend changed; a coordinated full release is required.");
    return manifest;
  }

  private async patchFile(revision: string, filename: string, input: ApiHttpProxyInput, trace?: FsAwaitDiagnostics, compressed?: string): Promise<OpenFile> {
    webPatchPath(filename);
    const root = path.join(this.options.patches.candidates, revision);
    const realRoot = await traceFsAwait(trace, "root.realpath", fs.realpath(root)); input.assertCurrent();
    const rootStat = await traceFsAwait(trace, "root.stat", fs.stat(realRoot)); input.assertCurrent();
    const manifest = await this.manifest(revision, input, trace);
    const original = manifest.files.find(file => file.path === filename);
    if (!original) throw new Error("Web patch asset was not found.");
    const variant = compressed ? manifest.files.find(file => file.path === compressed) : undefined;
    const openVerified = async (record: typeof original): Promise<OpenFile> => {
      const file = await this.open(root, record.path, input, trace);
      if (!file) throw new Error("Web patch asset was not found.");
      try {
        if (file.realRoot !== realRoot || !sameRoot(file.rootStat, rootStat)) throw new Error("Static resource root changed.");
        await this.verify(file, record, input, trace); return file;
      }
      catch (error) { await this.close(file, trace); throw error; }
    };
    if (variant && variant.size < original.size) {
      try { return await openVerified(variant); }
      catch { input.assertCurrent(); }
    }
    return openVerified(original);
  }

  async patch(input: ApiHttpProxyInput): Promise<void> {
    const trace = this.options.onSlowFs ? new FsAwaitDiagnostics("NativeWebguiStaticOwner", "patch", this.options.onSlowFs) : undefined;
    try { await this.patchOperation(input, trace); } finally { trace?.finish(); }
  }

  private async patchOperation(input: ApiHttpProxyInput, trace?: FsAwaitDiagnostics): Promise<void> {
    if (!["GET", "HEAD"].includes(input.request.method ?? "")) { this.json(input, 405, { code: -1 }); return; }
    const match = input.url.pathname.match(/^\/_rabiroute\/web\/([a-f0-9]{64})\/(.+)$/);
    if (!match) { this.json(input, 404, { code: -1 }); return; }
    let filename: string;
    try { filename = decodeURIComponent(match[2]!); } catch { this.json(input, 400, { code: -1 }); return; }
    try {
      const file = await this.patchFile(match[1]!, filename, input, trace, gzipAsset(filename, input));
      await this.sendFile(file, input, { "content-type": patchTypes[path.extname(filename) as keyof typeof patchTypes] ?? "application/octet-stream",
        "cache-control": immutable, "x-content-type-options": "nosniff", "x-rabiroute-web-revision": match[1]!, ...compressionHeaders(filename, file) }, undefined, trace);
    } catch (error) {
      input.assertCurrent(); if (input.response.headersSent) throw error;
      this.json(input, 404, { code: -1, message: "Web patch asset is unavailable or failed integrity verification." });
    }
  }

  async fallback(input: ApiHttpProxyInput): Promise<void> {
    const trace = this.options.onSlowFs ? new FsAwaitDiagnostics("NativeWebguiStaticOwner", "fallback", this.options.onSlowFs) : undefined;
    try { await this.fallbackOperation(input, trace); } finally { trace?.finish(); }
  }

  private async fallbackOperation(input: ApiHttpProxyInput, trace?: FsAwaitDiagnostics): Promise<void> {
    const pathname = input.url.pathname;
    // The controller's native API/private boundary must win before the SPA selector.
    if (this.options.isControlPath(pathname) || pathname.startsWith("/_rabiroute/")) {
      this.json(input, 404, { code: -1, message: "Manager API route not found." }); return;
    }
    const asset = input.request.method === "GET" && pathname.match(/^\/assets\/([a-zA-Z0-9_.-]+)$/);
    if (asset) {
      const file = await this.open(path.join(this.options.packageRoot, "assets"), asset[1]!, input, trace);
      if (file) {
        const extension = path.extname(asset[1]!).toLowerCase();
        await this.sendFile(file, input, { "content-type": extension === ".png" ? "image/png" : extension === ".svg" ? "image/svg+xml; charset=utf-8" : "application/octet-stream" }, undefined, trace); return;
      }
    }
    if (["GET", "HEAD"].includes(input.request.method ?? "") && (pathname === "/index.html" || !path.extname(pathname))) {
      const revision = this.options.patches.status().active;
      if (revision !== undefined) {
        try {
          if (!WEB_PATCH_HASH.test(revision)) throw new Error("Invalid Web release revision.");
          const file = await this.patchFile(revision, "web/index.html", input, trace);
          await this.sendFile(file, input, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "x-rabiroute-web-revision": revision }, revision, trace); return;
        } catch (error) {
          input.assertCurrent(); if (input.response.headersSent) throw error;
          this.json(input, 503, { code: -1, message: "Web document integrity is unavailable." }); return;
        }
      }
    }
    let decoded: string;
    try { decoded = decodeURIComponent(pathname); }
    catch { this.json(input, 500, { error: "URI malformed" }); return; }
    const relative = path.normalize(decoded === "/" ? "/index.html" : decoded).replace(/^[/\\]+/, "");
    const root = this.options.webuiDistPath;
    if (decoded.includes("\0") || !within(root, path.resolve(root, relative))) {
      this.send(input, 503, missingBuild, { "content-type": "text/plain; charset=utf-8" }); return;
    }
    const index = await this.open(root, "index.html", input, trace);
    if (index) {
      const serveIndex = relative === "index.html";
      if (!serveIndex) await this.close(index, trace);
      const assetPath = relative.split(path.sep).join("/");
      const file = serveIndex ? index : await this.distributionFile(root, relative, gzipAsset(assetPath, input), input, trace)
        ?? (!path.extname(relative) ? await this.open(root, "index.html", input, trace) : undefined);
      if (file) {
        if (file.realRoot !== index.realRoot || !sameRoot(file.rootStat, index.rootStat)) {
          await this.close(file, trace); throw new Error("Static resource root changed.");
        }
        const indexFile = path.resolve(file.filename) === path.resolve(root, "index.html");
        const filename = file.filename.endsWith(".gz") && compressibleAsset.test(assetPath) ? relative : file.filename;
        const cache = indexFile ? "no-store" : /-[A-Za-z0-9_-]{8,}\.[A-Za-z0-9]+$/.test(path.basename(filename)) ? immutable : "no-cache";
        await this.sendFile(file, input, { "content-type": webTypes[path.extname(filename).toLowerCase()] ?? "application/octet-stream",
          "cache-control": cache, ...compressionHeaders(assetPath, file) }, undefined, trace); return;
      }
    }
    this.send(input, 503, missingBuild, { "content-type": "text/plain; charset=utf-8" });
  }
}
