import { createHash, randomUUID } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { mkdir, rename, rm, stat } from "node:fs/promises";
import path from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { setTimeout as delay } from "node:timers/promises";
import { assetUrl, channelUrl, maxCatalogBytes } from "./catalog.js";
import type { Artifact, Channel } from "./contract.js";
import { updateRequest } from "./request.js";

const cdn = new Set(["release-assets.githubusercontent.com", "objects.githubusercontent.com", "github-releases.githubusercontent.com"]);
class InvalidRelease extends Error {}

async function get(url: string, signal: AbortSignal, request: typeof fetch, etag?: string) {
  let target = assetUrl(url);
  for (let n = 0; n < 5; n++) {
    const reply = await request(target, { redirect: "manual", credentials: "omit", referrerPolicy: "no-referrer", signal,
      headers: { "User-Agent": "RabiRoute-UpdateCenter", Accept: "application/octet-stream", ...(etag ? { "If-None-Match": etag } : {}) } });
    if (reply.status === 304 || reply.status === 200) return reply;
    await reply.body?.cancel();
    if (![301, 302, 303, 307, 308].includes(reply.status)) {
      if (reply.status === 404) throw new InvalidRelease("GitHub 暂未发布这个渠道的更新包");
      throw new Error(`GitHub 下载失败（${reply.status}）`);
    }
    const location = reply.headers.get("location");
    if (!location) throw new InvalidRelease("GitHub 未提供下载地址");
    target = new URL(location, target);
    if (target.origin === "https://github.com") assetUrl(target.href);
    else if (target.protocol !== "https:" || target.port || target.username || target.password || target.hash || !cdn.has(target.hostname)) {
      throw new InvalidRelease("已拒绝跳转到未经信任的下载站");
    }
  }
  throw new InvalidRelease("GitHub 下载跳转次数过多");
}

async function retry<T>(work: () => Promise<T>, signal: AbortSignal) {
  for (let n = 0; ; n++) {
    try { return await work(); }
    catch (error) {
      if (n >= 2 || signal.aborted || error instanceof InvalidRelease) throw error;
      await delay(1000 * (n + 1), undefined, { signal });
    }
  }
}

export async function fetchCatalog(channel: Channel, options: { etag?: string; signal?: AbortSignal; request?: typeof fetch } = {}) {
  const signal = AbortSignal.any([AbortSignal.timeout(30000), ...(options.signal ? [options.signal] : [])]);
  return retry(async () => {
    const reply = await get(channelUrl(channel), signal, options.request ?? updateRequest, options.etag);
    if (reply.status === 304 && options.etag) return undefined;
    if (!reply.body) throw new InvalidRelease("更新目录为空");
    const chunks: Uint8Array[] = [];
    let received = 0;
    for await (const chunk of reply.body as unknown as AsyncIterable<Uint8Array>) {
      received += chunk.byteLength;
      if (received > maxCatalogBytes) throw new InvalidRelease("更新目录过大");
      chunks.push(chunk);
    }
    return { raw: Buffer.concat(chunks).toString("utf8"), etag: reply.headers.get("etag") ?? undefined };
  }, signal);
}

export async function matches(file: string, a: Artifact): Promise<boolean> {
  if ((await stat(file).catch(() => undefined))?.size !== a.bytes) return false;
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest("hex") === a.sha256;
}

/** A verified object is its own cache key. Never write through a user path,
 * execute an unverified installer or pass GitHub redirect credentials on. */
export async function download(a: Artifact, directory: string, options: {
  request?: typeof fetch; signal?: AbortSignal; progress?: (received: number) => void;
} = {}): Promise<string> {
  const ext = path.extname(assetUrl(a.url).pathname);
  if (![".zip", ".exe"].includes(ext) || !/^[a-f0-9]{64}$/.test(a.sha256)) throw new InvalidRelease("发布资产格式无效");
  const file = path.join(directory, a.sha256 + ext);
  await mkdir(directory, { recursive: true });
  if (await matches(file, a)) { options.progress?.(a.bytes); return file; }
  const signal = AbortSignal.any([AbortSignal.timeout(1800000), ...(options.signal ? [options.signal] : [])]);
  return retry(async () => {
    const part = path.join(directory, randomUUID() + ".part");
    const res = await get(a.url, signal, options.request ?? updateRequest);
    if (!res.body) throw new Error("更新包下载中断");
    const hash = createHash("sha256");
    let received = 0;
    const measure = new Transform({ transform(chunk: Buffer, _encoding, cb) {
      received += chunk.length;
      if (received > a.bytes) return cb(new InvalidRelease("更新包大小超出签名记录"));
      hash.update(chunk);
      options.progress?.(received);
      cb(null, chunk);
    } });
    try {
      await pipeline(Readable.fromWeb(res.body as Parameters<typeof Readable.fromWeb>[0]), measure,
        createWriteStream(part, { flags: "wx", mode: 0o600 }), { signal });
      if (received !== a.bytes) throw new Error("更新包下载不完整");
      if (hash.digest("hex") !== a.sha256) throw new InvalidRelease("更新包 SHA-256 校验失败，已保留原版");
      await rename(part, file);
      return file;
    } finally { await rm(part, { force: true }); }
  }, signal);
}
