import type { NativeThreadMessageEntry } from "@rabiroute/host-api/agentAdapters/managerNativeOperations";

type Field = readonly [number, bigint | Buffer];

/** Warp persists prost-encoded Task values. Only the public transcript fields are projected. */
function fields(bytes: Uint8Array): Field[] {
  let offset = 0;
  const buffer = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const result: Field[] = [];
  function varint() {
    let value = 0n;
    for (let shift = 0n; offset < buffer.length && shift < 70n; shift += 7n) {
      const byte = buffer[offset++];
      value |= BigInt(byte & 127) << shift;
      if ((byte & 128) === 0) return value;
    }
    throw new Error("Warp's native transcript contains a truncated protobuf field.");
  }
  while (offset < buffer.length) {
    const tag = varint();
    const number = Number(tag >> 3n);
    if (number < 1 || number > 0x1fffffff) throw new Error("Warp's native transcript contains an invalid protobuf field.");
    const wire = Number(tag & 7n);
    if (wire === 0) result.push([number, varint()]);
    else {
      const size = wire === 2 ? Number(varint()) : wire === 1 ? 8 : wire === 5 ? 4 : -1;
      if (!Number.isSafeInteger(size) || size < 0 || size > buffer.length - offset) throw new Error("Warp's native transcript contains an invalid protobuf payload.");
      if (wire === 2) result.push([number, buffer.subarray(offset, offset + size)]);
      offset += size;
    }
  }
  return result;
}

function payload(entries: Field[], field: number): Buffer | undefined {
  for (let index = entries.length - 1; index >= 0; index--) {
    const [key, value] = entries[index];
    if (key === field && Buffer.isBuffer(value)) return value;
  }
  return undefined;
}

function text(entries: Field[], field: number): string | undefined {
  const value = payload(entries, field)?.toString("utf8").trim();
  return value || undefined;
}

function timestamp(encoded?: Buffer): string | undefined {
  if (!encoded) return undefined;
  const time = fields(encoded);
  const seconds = time.find(([key]) => key === 1)?.[1];
  const nanos = time.find(([key]) => key === 2)?.[1];
  if (typeof seconds !== "bigint") return undefined;
  const date = new Date(Number(BigInt.asIntN(64, seconds)) * 1000 + (typeof nanos === "bigint" ? Number(nanos) / 1_000_000 : 0));
  return Number.isFinite(date.getTime()) ? date.toISOString() : undefined;
}

function task(bytes: Uint8Array) {
  const entries = fields(bytes);
  const messages = entries.filter(([number, value]) => number === 5 && Buffer.isBuffer(value)).map(([, value]) => fields(value as Buffer));
  const dependencies = payload(entries, 3);
  return { id: text(entries, 1), title: text(entries, 2), dependent: Boolean(dependencies && text(fields(dependencies), 1)), messages };
}

export function projectWarpTranscript(rows: readonly { nativeId: string; bytes: Uint8Array }[]) {
  const decoded = rows.map(row => {
    const result = task(row.bytes);
    if (row.nativeId !== result.id) throw new Error("A Warp task payload belongs to a different native task.");
    return result;
  });
  const roots = decoded.filter(row => !row.dependent);
  const withMessages = roots.filter(row => row.messages.length > 0);
  // Warp's current restore also resolves an old duplicate root only when there is one real root transcript.
  const root = roots.length === 1 ? roots[0] : withMessages.length === 1 ? withMessages[0] : undefined;
  if (!root && decoded.length) throw new Error("Warp could not identify one original root task for this conversation.");
  let cwd: string | undefined;
  const entries: NativeThreadMessageEntry[] = [];
  for (const [index, message] of (root?.messages ?? []).entries()) {
    const user = payload(message, 2);
    const output = payload(message, 3);
    if (!user && !output) continue;
    const body = fields((user ?? output)!);
    if (user && !cwd) {
      const context = payload(body, 2);
      const directory = context && payload(fields(context), 1);
      cwd = directory && text(fields(directory), 1);
    }
    const content = text(body, 1);
    if (!content) continue;
    entries.push({ sequence: index + 1, record: { type: "message", role: user ? "user" : "assistant", content,
      id: text(message, 1), timestamp: timestamp(payload(message, 14)) } });
  }
  const title = root?.title ?? entries.find(entry => entry.record.role === "user")?.record.content.replace(/\s+/g, " ").slice(0, 130);
  return { entries, title, cwd };
}
