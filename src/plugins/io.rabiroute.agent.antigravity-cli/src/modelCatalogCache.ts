import { randomUUID } from "node:crypto";
import { mkdir, open, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { antigravityCatalogInfo, antigravityModelIdPattern, inspectAntigravityModels } from "./models.js";

const refreshAfterMs = 5 * 60_000;
const maxSnapshotAgeMs = 24 * 60 * 60_000;
const retryAfterMs = 30_000;
const maxFileBytes = 512 * 1024;
const modelId = new RegExp(antigravityModelIdPattern);

type Scan = Awaited<ReturnType<typeof inspectAntigravityModels>>;
type Catalog = Scan & { catalogState?: "refreshing" | "refresh-failed" };
type Snapshot = { schemaVersion: 1; checkedAt: number; models: Scan["models"] };

async function readSnapshot(file: string): Promise<Snapshot | undefined> {
  try {
    const handle = await open(file, "r");
    try {
      const { size } = await handle.stat();
      if (size === 0 || size > maxFileBytes) return;
      const bytes = Buffer.alloc(size);
      const { bytesRead } = await handle.read(bytes, 0, size, 0);
      const data: Partial<Snapshot> = JSON.parse(bytes.toString("utf8", 0, bytesRead));
      if (data?.schemaVersion !== 1 || !Number.isSafeInteger(data.checkedAt) || !Array.isArray(data.models) || !data.models.length) return;
      const models = data.models.filter(item => typeof item?.id === "string" && modelId.test(item.id)
        && typeof item.label === "string" && item.label.trim() && item.label.length <= 120).map(({ id, label }) => ({ id, label }));
      if (models.length) return { schemaVersion: 1, checkedAt: data.checkedAt!, models };
    } finally {
      await handle.close();
    }
  } catch { /* A missing, corrupt, or inaccessible preview can be rebuilt from the CLI. */ }
}

async function writeSnapshot(file: string, snapshot: Snapshot, signal: AbortSignal) {
  const data = JSON.stringify(snapshot);
  if (Buffer.byteLength(data) > maxFileBytes) return;
  const temporary = `${file}.${randomUUID()}.tmp`;
  try {
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(temporary, data, { flag: "wx", mode: 0o600, signal });
    signal.throwIfAborted();
    await rename(temporary, file);
  } finally {
    await rm(temporary, { force: true }).catch(() => {});
  }
}

export function createModelCatalogCache({ file, signal, readOnly, inspect = inspectAntigravityModels, clock = Date.now }: {
  file: string; signal: AbortSignal; readOnly: () => boolean; inspect?: typeof inspectAntigravityModels; clock?: () => number;
}) {
  let initialized: Promise<void> | undefined;
  let snapshot: Snapshot | undefined;
  let pending: Promise<Catalog> | undefined;
  let failure: { at: number; result: Scan } | undefined;

  function usableSnapshot() {
    if (!snapshot) return;
    const age = clock() - snapshot.checkedAt;
    if (age >= 0 && age < maxSnapshotAgeMs) return snapshot;
  }

  function fromFile(cached: Snapshot, catalogState?: Catalog["catalogState"]): Catalog {
    return { ...antigravityCatalogInfo, installed: true, ready: true, models: cached.models,
      ...(catalogState ? { catalogState } : {}),
      ...(catalogState === "refresh-failed" && failure?.result.refreshError ? { refreshError: failure.result.refreshError } : {}) };
  }

  function refresh() {
    return pending ??= (async () => {
      const result = await inspect(signal);
      signal.throwIfAborted();
      if (result.ready && result.models.length) {
        failure = undefined;
        snapshot = { schemaVersion: 1, checkedAt: clock(), models: result.models };
        if (!readOnly()) await writeSnapshot(file, snapshot, signal).catch(() => {});
        return result;
      }
      failure = { at: clock(), result };
      if (!result.installed) {
        snapshot = undefined;
        if (!readOnly()) await rm(file, { force: true }).catch(() => {});
      }
      const cached = usableSnapshot();
      return cached ? fromFile(cached, "refresh-failed") : result;
    })().finally(() => { pending = undefined; });
  }

  return {
    async read(mode: "cached" | "refresh" | "wait" = "cached", requestSignal?: AbortSignal): Promise<Catalog> {
      signal.throwIfAborted();
      requestSignal?.throwIfAborted();
      await (initialized ??= readSnapshot(file).then(fileSnapshot => { snapshot = fileSnapshot; }));
      signal.throwIfAborted();
      requestSignal?.throwIfAborted();
      const cached = usableSnapshot();
      const recentlyFailed = failure && clock() - failure.at < retryAfterMs;
      const force = mode === "refresh";
      if (!force && cached && !(mode === "wait" && pending)) {
        if (pending) return fromFile(cached, "refreshing");
        if (recentlyFailed) return fromFile(cached, "refresh-failed");
        if (clock() - cached.checkedAt < refreshAfterMs) return fromFile(cached);
        void refresh().catch(() => {});
        return fromFile(cached, "refreshing");
      }
      if (!force && !pending && failure && recentlyFailed) return failure.result;
      const result = await refresh();
      requestSignal?.throwIfAborted();
      return result;
    },
    async drain() { await pending?.catch(() => {}); },
  };
}
