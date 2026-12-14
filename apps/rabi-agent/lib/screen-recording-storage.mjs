
import fs from "node:fs/promises";
import path from "node:path";

export const recordingIdPattern = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
export const recordingMovieName = /^segment-[1-9]\d*-track-[1-9]\d*\.(?:mkv|mp4|gif|webp)$/;
const dayMs = 86_400_000;
const gib = 1024 ** 3;
const inventoryReadConcurrency = 8;
export const recordingIsTerminal = job => ["completed", "failed", "cancelled", "expired"].includes(job.state);

export class RecordingStorage {
  constructor(root, policy, now) {
    Object.assign(this, { root, policy, now });
  }

  async atomic(file, value) {
    const temporary = file + ".pending";
    await fs.writeFile(temporary, value);
    await fs.rename(temporary, file);
  }

  async read(id) {
    if (!this.root || !recordingIdPattern.test(id ?? "")) return null;
    const directory = path.join(this.root, id);
    const dir = await fs.lstat(directory).catch(error => {
      if (error.code === "ENOENT") return null;
      throw error;
    });
    if (!dir?.isDirectory() || dir.isSymbolicLink()) return null;
    return fs.readFile(path.join(directory, "status.json"), "utf8").then(text => {
      const receipt = JSON.parse(text);
      return receipt?.recordingId === id ? receipt : null;
    }, error => {
      if (error.code === "ENOENT") return null;
      throw error;
    });
  }

  write(view) {
    if (!recordingIdPattern.test(view.recordingId)) throw new Error("Invalid recording receipt ID.");
    return this.atomic(path.join(this.root, view.recordingId, "status.json"), JSON.stringify(view));
  }

  expiresAt(receipt, policy = this.policy()) {
    return !receipt.permanent && receipt.finishedAt && policy.retentionDays > 0
      ? receipt.finishedAt + policy.retentionDays * dayMs : null;
  }

  async inventory(protectedIds, clean, reserveBytes = 0, includeDeadline = false) {
    const policy = this.policy();
    let cacheBytes = 0, permanentBytes = 0, cleanupPending = 0;
    let nextCleanupAt;
    if (!this.root) return { cacheBytes, permanentBytes, ...policy };
    const directories = await fs.readdir(this.root, { withFileTypes: true }).catch(error => {
      if (error.code === "ENOENT") return [];
      throw error;
    });
    const evictable = [];
    const expire = async (receipt, directory, files) => {
      // Keep the receipt so a historical link still resolves after the video is removed.
      if (receipt.state !== "expired") await this.write({ ...receipt, state: "expired", files: [] });
      let removed = 0;
      for (const { name, size } of files) {
        try { await fs.unlink(path.join(directory, name)); removed += size; }
        catch (error) { if (error.code === "ENOENT") removed += size; else cleanupPending++; }
      }
      return removed;
    };
    const inspect = async ({ name }) => {
      const receipt = await this.read(name).catch(error => {
        if (error instanceof SyntaxError) return null;
        throw error;
      });
      const directory = path.join(this.root, name);
      const files = [];
      let bytes = 0;
      for (const file of await fs.readdir(directory)) {
        if (!recordingMovieName.test(file)) continue;
        const stat = await fs.lstat(path.join(directory, file)).catch(error => {
          if (error.code === "ENOENT") return null;
          throw error;
        });
        if (!stat?.isFile()) continue;
        bytes += stat.size;
        files.push({ name: file, size: stat.size });
      }
      return { name, receipt, directory, files, bytes };
    };
    const recordings = directories.filter(dir => dir.isDirectory() && recordingIdPattern.test(dir.name));
    for (let start = 0; start < recordings.length; start += inventoryReadConcurrency) {
      // Read a bounded set at once. Expiry and capacity eviction remain ordered.
      const batch = await Promise.all(recordings.slice(start, start + inventoryReadConcurrency).map(inspect));
      for (const { name, receipt, directory, files, bytes } of batch) {
        if (receipt?.permanent) { permanentBytes += bytes; continue; }
        cacheBytes += bytes;
        if (!clean || !receipt || protectedIds?.includes(name)) continue;
        const expiry = this.expiresAt(receipt, policy);
        const interruptedExpiry = !recordingIsTerminal(receipt) && Number.isSafeInteger(receipt.endAt)
          && policy.retentionDays > 0 ? receipt.endAt + Math.max(30_000, policy.retentionDays * dayMs) : null;
        const deadline = expiry ?? interruptedExpiry;
        if (receipt.state === "expired" || deadline != null && this.now() >= deadline) {
          cacheBytes -= await expire(receipt, directory, files);
          continue;
        }
        if (includeDeadline && deadline != null) nextCleanupAt = Math.min(nextCleanupAt ?? Infinity, deadline);
        if (bytes && recordingIsTerminal(receipt) && Number.isSafeInteger(receipt.finishedAt)) {
          evictable.push({ receipt, directory, files });
        }
      }
    }
    if (clean && policy.cacheMaxGiB > 0 && cacheBytes + reserveBytes > policy.cacheMaxGiB * gib) {
      evictable.sort((a, b) => a.receipt.finishedAt - b.receipt.finishedAt || a.receipt.recordingId.localeCompare(b.receipt.recordingId));
      for (const { receipt, directory, files } of evictable) {
        cacheBytes -= await expire(receipt, directory, files);
        if (cacheBytes + reserveBytes <= policy.cacheMaxGiB * gib) break;
      }
    }
    return { cacheBytes, permanentBytes, cleanupPending, ...policy, ...(includeDeadline && { nextCleanupAt }) };
  }

  async availableBytes(view, tracks, clean = true) {
    const minimumPerTrack = 48 * 1024 ** 2;
    const current = await this.inventory([view.recordingId, view.sourceRecordingId], clean, view.permanent ? 0 : tracks * minimumPerTrack);
    const disk = await fs.statfs(this.root);
    const diskBytes = disk.bavail * disk.bsize - 256 * 1024 ** 2;
    const available = view.permanent || current.cacheMaxGiB === 0 ? diskBytes : Math.min(diskBytes, current.cacheMaxGiB * gib - current.cacheBytes);
    // Each lossless encoder may write a final packet and container index after its byte limit.
    const perTrack = Math.floor(available / tracks) - 32 * 1024 ** 2;
    if (perTrack < 16 * 1024 ** 2) throw new Error("Recording capacity reached. Save cached videos permanently, change the cache limit, or free disk space.");
    return perTrack;
  }
}
