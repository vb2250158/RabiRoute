import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { externalModelAuthorization } from "../../packages/rabi-api-contract/request.mjs";

type KeyMetadata = { id: string; name: string; models: string[]; expiresAt: string | null; createdAt: string };
type StoredKey = KeyMetadata & { hash: string };
const digest = (token: string) => createHash("sha256").update(token).digest();
const metadata = ({ hash: _hash, ...row }: StoredKey) => row;

export function createExternalModelKeys(file: () => string) {
  let loaded: Promise<Map<string, StoredKey>> | undefined;
  let rows: Map<string, StoredKey>;
  let pending = Promise.resolve();
  const ready = () => loaded ??= readFile(file(), "utf8").then(
    raw => new Map((JSON.parse(raw) as StoredKey[]).map(row => [row.id, row])),
    error => { if (error.code === "ENOENT") return new Map<string, StoredKey>(); throw error; }
  ).then(value => (rows = value)).catch(error => { loaded = undefined; throw error; });
  function change<T>(guard: () => void, update: (next: Map<string, StoredKey>) => T) {
    const result = pending.then(async () => {
      await ready();
      guard();
      const next = new Map(rows);
      const value = update(next);
      const target = file();
      const temp = target + "." + randomBytes(8).toString("hex") + ".tmp";
      await mkdir(path.dirname(target), { recursive: true });
      try {
        await writeFile(temp, JSON.stringify([...next.values()]), { flag: "wx", mode: 0o600 });
        guard();
        await rename(temp, target);
        rows = next;
      } finally {
        await rm(temp, { force: true }).catch(() => {});
      }
      return value;
    });
    pending = result.then(() => {}, () => {});
    return result;
  }
  return {
    async list() { await ready(); return [...rows.values()].map(metadata); },
    create(input: Pick<KeyMetadata, "name" | "models" | "expiresAt">, guard: () => void) {
      return change(guard, next => {
        const id = randomBytes(16).toString("hex");
        const apiKey = `rrm_${id}.${randomBytes(32).toString("hex")}`;
        const row = { ...input, id, createdAt: new Date().toISOString(), hash: digest(apiKey).toString("hex") };
        next.set(id, row);
        return { key: metadata(row), apiKey };
      });
    },
    update(id: string, expiresAt: string | null, guard: () => void) {
      return change(guard, next => {
        const row = next.get(id);
        if (!row) return null;
        const updated = { ...row, expiresAt };
        next.set(id, updated);
        return metadata(updated);
      });
    },
    remove(id: string, guard: () => void) { return change(guard, next => next.delete(id)); },
    async authenticate(header: string | undefined) {
      const token = header?.match(externalModelAuthorization)?.[1];
      if (!token) return;
      await ready();
      const id = token.slice(4, 36);
      const row = rows.get(id);
      const current = () => {
        const value = rows.get(id);
        return value && (value.expiresAt === null || Date.parse(value.expiresAt) > Date.now()) ? value : undefined;
      };
      if (!row || !current() || !timingSafeEqual(digest(token), Buffer.from(row.hash, "hex"))) return;
      return { id, models: new Set(row.models), active: () => Boolean(current()) };
    }
  };
}
