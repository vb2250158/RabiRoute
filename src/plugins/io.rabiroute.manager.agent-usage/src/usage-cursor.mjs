import { createHash } from "node:crypto";
import { open } from "node:fs/promises";

// Store a digest, never the log text. A final unterminated record may still be
// edited by the writer, so only resume after a complete newline.
async function boundary(handle, size) {
  const length = Math.min(size, 4096);
  const bytes = Buffer.allocUnsafe(length);
  const { bytesRead } = await handle.read(bytes, 0, length, size - length);
  if (bytesRead !== length) throw new Error("USAGE_LOG_TRUNCATED");
  if (bytes.at(-1) !== 10) return null;
  const hash = createHash("sha256").update(bytes);
  if (size > length) {
    const headLength = Math.min(size - length, length);
    const head = await handle.read(bytes, 0, headLength, 0);
    if (head.bytesRead !== headLength) throw new Error("USAGE_LOG_TRUNCATED");
    hash.update(bytes.subarray(0, headLength));
  }
  return hash.digest("hex");
}

export async function readLogUpdate(path, info, read, saved) {
  const handle = await open(path, "r");
  try {
    const cursor = saved?.cursor;
    const append = cursor && cursor.ino === info.ino && cursor.size < info.size &&
      await boundary(handle, cursor.size) === cursor.digest;
    const health = {
      start: append ? cursor.size : 0, end: info.size - 1, handle,
      invalid: append ? saved.invalid : 0, context: append ? cursor.context : undefined
    };
    const digest = await boundary(handle, info.size);
    const events = info.size ? await read(path, health) : [];
    const after = await handle.stat();
    if (after.ino !== info.ino || after.size < info.size ||
        (after.size === info.size && after.mtimeMs !== info.mtimeMs)) throw new Error("USAGE_LOG_CHANGED");
    return {
      events, append, invalid: health.invalid,
      cursor: digest && { ino: info.ino, size: info.size, digest, context: health.context }
    };
  } finally {
    await handle.close();
  }
}
