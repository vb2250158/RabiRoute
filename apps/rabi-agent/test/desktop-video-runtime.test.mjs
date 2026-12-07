import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { gzipSync } from "node:zlib";
import { prepareDesktopVideoRuntime } from "../lib/desktop-video-runtime.mjs";

test("the packaged encoder is materialized only after its full size and hash verify", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "rabi-desktop-video-runtime-"));
  const executable = path.join(root, "ffmpeg.exe");
  const archive = path.join(root, "ffmpeg.exe.gz");
  const encoder = Buffer.from("verified encoder fixture");
  try {
    await prepareDesktopVideoRuntime(root);
    await writeFile(path.join(root, "ffmpeg.json"), JSON.stringify({
      size: encoder.length, sha256: createHash("sha256").update(encoder).digest("hex")
    }));
    await writeFile(archive, gzipSync(Buffer.alloc(encoder.length, 1)));
    await assert.rejects(prepareDesktopVideoRuntime(root), /SHA-256 verification/);
    await assert.rejects(readFile(executable), { code: "ENOENT" });
    assert.deepEqual((await readdir(root)).sort(), ["ffmpeg.exe.gz", "ffmpeg.json"]);

    await writeFile(archive, gzipSync(encoder));
    await prepareDesktopVideoRuntime(root);
    assert.deepEqual(await readFile(executable), encoder);
    await rm(archive);
    await prepareDesktopVideoRuntime(root);
  } finally { await rm(root, { recursive: true, force: true }); }
});
