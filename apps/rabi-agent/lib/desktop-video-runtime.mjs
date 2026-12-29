import { createHash, randomUUID } from "node:crypto";
import { createReadStream, createWriteStream, existsSync } from "node:fs";
import { readFile, rename, rm, stat } from "node:fs/promises";
import path from "node:path";
import { Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { fileURLToPath } from "node:url";
import { createGunzip } from "node:zlib";

// Large recorder assets are verified before the worker declares itself ready.
// Bound stream buffers while avoiding thousands of small reads and writes on cold installs.
const recorderChunkBytes = 1024 * 1024;
const bundledDirectory = fileURLToPath(new URL("../dist/desktop-video/win-x64/", import.meta.url));
const previousDirectory = fileURLToPath(new URL("../runtime/desktop-video/win-x64/", import.meta.url));
const runtimeDirectory = existsSync(path.join(bundledDirectory, "ffmpeg.json")) ? bundledDirectory : previousDirectory;
export const packagedDesktopEncoder = path.join(runtimeDirectory, "RabiAgent.DesktopVideo.exe");
export const packagedWindowsRecorder = path.join(runtimeDirectory, "ffmpeg.exe");

export async function prepareDesktopVideoRuntime(directory = runtimeDirectory) {
  const manifest = path.join(directory, "ffmpeg.json");
  if (!existsSync(manifest)) return;
  const { size, sha256 } = JSON.parse((await readFile(manifest, "utf8")).replace(/^\uFEFF/, ""));
  if (!Number.isSafeInteger(size) || size < 1 || size > 160 * 1024 * 1024 || !/^[a-f0-9]{64}$/.test(sha256)) {
    throw new Error("Invalid packaged FFmpeg identity.");
  }
  const executable = path.join(directory, "ffmpeg.exe");
  if ((await stat(executable).catch(error => { if (error.code !== "ENOENT") throw error; }))?.size === size) {
    const currentHash = createHash("sha256");
    for await (const chunk of createReadStream(executable, { highWaterMark: recorderChunkBytes })) currentHash.update(chunk);
    if (currentHash.digest("hex") === sha256) return;
  }
  const temporary = path.join(directory, `.ffmpeg-${randomUUID()}.tmp`);
  const hash = createHash("sha256");
  let bytes = 0;
  const verify = new Transform({ transform(chunk, _encoding, callback) {
    bytes += chunk.length;
    if (bytes > size) return callback(new Error("Packaged FFmpeg exceeds its verified size."));
    hash.update(chunk);
    callback(null, chunk);
  } });
  try {
    await pipeline(
      createReadStream(path.join(directory, "ffmpeg.exe.gz"), { highWaterMark: recorderChunkBytes }),
      createGunzip({ chunkSize: recorderChunkBytes }),
      verify,
      createWriteStream(temporary, { flags: "wx", highWaterMark: recorderChunkBytes })
    );
    if (bytes !== size || hash.digest("hex") !== sha256) throw new Error("Packaged FFmpeg failed SHA-256 verification.");
    await rename(temporary, executable);
  } finally { await rm(temporary, { force: true }); }
}
