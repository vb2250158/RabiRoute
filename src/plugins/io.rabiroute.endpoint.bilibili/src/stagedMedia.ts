import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { lstat, mkdtemp, open, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { MessageEndpointVariantSendInput } from "@rabiroute/plugin-sdk";

export type StagedReference = Readonly<{ stagedSha256: string }>;
export type MediaFiles = NonNullable<MessageEndpointVariantSendInput["attachments"]>;
const maxVideoBytes = 4_000_000_000;
const maxCoverBytes = 10 * 1024 * 1024;
const invalid = () => new Error("B 站暂存文件不可用，请核对账号、文件类型、大小和 SHA-256。");

async function checkDirectory(directory: string) {
  if (!(await lstat(directory)).isDirectory() || path.relative(directory, await realpath(directory))) throw invalid();
}

/** Use the same open handle for identity checks, hashing and copying. Never upload a caller-supplied path. */
async function snapshot(root: string, temporary: string, reference: StagedReference, name: "video.mp4" | "cover.jpg" | "cover43.jpg") {
  const digest = reference.stagedSha256;
  if (typeof digest !== "string" || !/^[0-9a-f]{64}$/.test(digest)) throw invalid();
  const file = path.join(root, digest + path.extname(name));
  const video = name === "video.mp4";
  const initial = await lstat(file);
  if (!initial.isFile() || initial.nlink !== 1 || initial.size < 1 || initial.size > (video ? maxVideoBytes : maxCoverBytes)
    || path.relative(file, await realpath(file))) throw invalid();
  const source = await open(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
  const target = path.join(temporary, name);
  try {
    const checkIdentity = async () => {
      const opened = await source.stat();
      const current = await lstat(file);
      if (path.relative(file, await realpath(file)) || [opened, current].some(info => !info.isFile() || info.nlink !== 1
        || info.dev !== initial.dev || info.ino !== initial.ino || info.size !== initial.size || info.mtimeMs !== initial.mtimeMs)) throw invalid();
    };
    await checkIdentity();
    const hash = createHash("sha256");
    const buffer = Buffer.allocUnsafe(Math.min(initial.size, 1024 * 1024));
    const copy = await open(target, "wx", 0o600);
    try {
      let copied = 0;
      while (copied < initial.size) {
        const { bytesRead } = await source.read(buffer, 0, Math.min(buffer.length, initial.size - copied), copied);
        if (!bytesRead) throw invalid();
        const bytes = buffer.subarray(0, bytesRead);
        hash.update(bytes);
        await copy.writeFile(bytes);
        copied += bytesRead;
      }
      if (hash.digest("hex") !== digest || (await copy.stat()).size !== initial.size) throw invalid();
    } finally { await copy.close(); }
    await checkIdentity();
  } finally { await source.close(); }
  return { kind: video ? "file" as const : "image" as const, path: target, fileName: name };
}

/** Staging is local to this Route and numeric UID. Only the private snapshots live for this send. */
export async function withStagedMedia<T>(dataDir: string, uid: string,
  data: { video: StagedReference; cover: StagedReference; cover43?: StagedReference }, send: (files: MediaFiles) => Promise<T>): Promise<T> {
  let temporary: string | undefined;
  try {
    let files: MediaFiles;
    try {
      if (!path.isAbsolute(dataDir) || !/^[1-9][0-9]{0,15}$/.test(uid)) throw invalid();
      const outbox = path.join(dataDir, "bilibili-outbox");
      const root = path.join(outbox, uid);
      for (const directory of [dataDir, outbox, root]) await checkDirectory(directory);
      temporary = await mkdtemp(path.join(tmpdir(), "rabi-bili-send-"));
      files = [await snapshot(root, temporary, data.video, "video.mp4"), await snapshot(root, temporary, data.cover, "cover.jpg"),
        ...(data.cover43 ? [await snapshot(root, temporary, data.cover43, "cover43.jpg")] : [])];
    } catch { throw invalid(); }
    return await send(files);
  } finally {
    // A failed cleanup must never turn a successful platform receipt into a second submission.
    if (temporary) await rm(temporary, { recursive: true, force: true, maxRetries: 3 }).catch(() => {});
  }
}
