import { constants, createWriteStream } from "node:fs";
import { lstat, mkdtemp, open, realpath, rm, stat } from "node:fs/promises";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import path from "node:path";
import { Transform, Writable } from "node:stream";
import { pipeline } from "node:stream/promises";

export const SMALL_VIDEO_BYTES = 100_000_000;
export const MAX_VIDEO_BYTES = 4_000_000_000;
export const PART_BYTES = 10 * 1024 * 1024;
export const SHA256 = /^[a-f0-9]{64}$/;

function within(root, file) {
  const relative = path.relative(root, file);
  return relative && relative !== ".." && !relative.startsWith(".." + path.sep) && !path.isAbsolute(relative);
}

/** Check and snapshot only explicitly designated files, before exposing any bytes to Bilibili. */
export function stageBilibiliVideo(root, file, expectedHash, signal) {
  return readVideo(root, file, expectedHash, signal, true);
}

export function inspectBilibiliVideo(root, file, signal) {
  return readVideo(root, file, undefined, signal, false);
}

async function readVideo(rootValue, relativePath, expectedHash, signal, stage) {
  if (typeof rootValue !== "string" || !path.isAbsolute(rootValue)) throw new Error("Configure an absolute video upload directory for this account.");
  if (typeof relativePath !== "string" || !relativePath || relativePath.length > 800
      || /[<>:"|?*\x00-\x1f]/u.test(relativePath) || path.isAbsolute(relativePath) || path.win32.isAbsolute(relativePath)
      || relativePath.split(/[\\/]/).some(component => !component || component === "." || component === ".." || /[. ]$/.test(component))
      || !/\.(mp4|flv)$/i.test(relativePath) || (stage && !SHA256.test(expectedHash ?? ""))) {
    throw new Error("Provide a relative MP4 or FLV file and its lowercase SHA-256 digest.");
  }
  signal?.throwIfAborted();
  const root = await realpath(rootValue);
  if (!(await stat(root)).isDirectory()) throw new Error("The account video source directory is unavailable.");
  const requested = path.resolve(root, ...relativePath.split(/[\\/]/));
  if (!within(root, requested)) throw new Error("Video lies outside the account upload directory.");
  const resolved = await realpath(requested);
  // Link paths, junctions and mount redirects do not grant additional file access.
  if (path.relative(requested, resolved) || !within(root, resolved) || !(await lstat(requested)).isFile()) {
    throw new Error("The video must be a regular file inside its account directory.");
  }
  const source = await open(requested, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  let directory;
  try {
    const before = await source.stat();
    const current = await stat(await realpath(requested));
    if (!before.isFile() || before.nlink !== 1 || before.ino !== current.ino || before.dev !== current.dev
        || !within(root, await realpath(requested)) || before.size < 1 || before.size > MAX_VIDEO_BYTES) {
      throw new Error("The authorized file must be a regular, unlinked video of at most 4 GB.");
    }
    if (stage) directory = await mkdtemp(path.join(tmpdir(), "rabi-bilibili-video-"));
    const staged = directory && path.join(directory, "verified-video");
    const hash = createHash("sha256");
    let bytes = 0;
    const hashCopy = new Transform({ transform(chunk, _encoding, callback) {
      bytes += chunk.byteLength;
      if (bytes > before.size) return callback(new Error("The source file grew while it was being verified."));
      hash.update(chunk);
      callback(null, chunk);
    } });
    await pipeline(source.createReadStream({ autoClose: false }), hashCopy,
      staged ? createWriteStream(staged, { flags: "wx", mode: 0o600 })
        : new Writable({ write(_chunk, _encoding, done) { done(); } }), { signal });
    const after = await source.stat();
    const sha256 = hash.digest("hex");
    if (bytes !== before.size || after.size !== before.size || after.mtimeMs !== before.mtimeMs || (stage && sha256 !== expectedHash)) {
      throw new Error("The source file changed or did not match its declared SHA-256 digest.");
    }
    signal?.throwIfAborted();
    if (!stage) return { bytes, sha256 };
    const dir = directory;
    directory = undefined;
    return { staged, bytes, name: path.basename(requested), dispose: () => rm(dir, { recursive: true, force: true }) };
  } finally {
    await source.close();
    if (directory) await rm(directory, { recursive: true, force: true });
  }
}
