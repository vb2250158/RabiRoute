import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { atomicWriteFileSync, withFileLockSync } from "@rabiroute/host-api/shared/filePersistence";
import { recordDataMutationAudit } from "@rabiroute/host-api/observability/dataMutationAudit";

/**
 * Connection facts for one NapCat account.
 *
 * A QQ account exists independently of any Route: it owns its OneBot origin,
 * WebUI origin, launcher and working directory, so it can be prepared, signed in
 * and diagnosed before anyone decides which Route should consume its messages.
 * Routes hold bindings (id + enable/auto-login + the Route-owned WS port), not
 * these facts.
 */
export type NapcatPoolInstance = {
  id: string;
  name?: string;
  httpUrl: string;
  webuiUrl?: string;
  accessToken?: string;
  webuiToken?: string;
  launchCommand?: string;
  workingDir?: string;
  botUserId?: string;
  botNickname?: string;
  createdAt?: string;
  updatedAt?: string;
};

type NapcatPoolFile = {
  schemaVersion: 1;
  instances: NapcatPoolInstance[];
};

const POOL_SCHEMA_VERSION = 1;

/** The pool lives once per Manager data root, not inside a Route directory. */
export function napcatPoolPath(rootDir: string): string {
  return path.join(rootDir, "data", "endpoints", "napcat", "instances.json");
}

function emptyPool(): NapcatPoolFile {
  return { schemaVersion: POOL_SCHEMA_VERSION, instances: [] };
}

function readPoolFile(filePath: string): NapcatPoolFile {
  let raw: string;
  try {
    raw = fs.readFileSync(filePath, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return emptyPool();
    throw error;
  }
  const parsed = JSON.parse(raw.replace(/^\uFEFF/, "")) as Partial<NapcatPoolFile>;
  if (parsed.schemaVersion !== POOL_SCHEMA_VERSION || !Array.isArray(parsed.instances)) {
    throw new Error("NapCat 实例池文件格式不正确，请检查 data/endpoints/napcat/instances.json。");
  }
  return {
    schemaVersion: POOL_SCHEMA_VERSION,
    instances: parsed.instances.filter(instance => Boolean(instance) && typeof instance.id === "string" && instance.id.trim())
  };
}

function writePoolFile(filePath: string, pool: NapcatPoolFile): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  // Protected credentials stay in place: only connection facts travel here.
  atomicWriteFileSync(filePath, JSON.stringify(pool, null, 2), { mode: 0o600 });
}

function normalizeText(value: unknown): string | undefined {
  const text = String(value ?? "").trim();
  return text || undefined;
}

/** Keep one stable entry per id; later writes replace earlier facts. */
function upsertInstance(list: NapcatPoolInstance[], instance: NapcatPoolInstance): NapcatPoolInstance[] {
  const next = list.filter(item => item.id !== instance.id);
  next.push(instance);
  return next;
}

export type NapcatPool = ReturnType<typeof createNapcatPool>;

/**
 * Read/write the Manager-wide NapCat account pool.
 *
 * Reads are tolerant: a missing file is an empty pool, so an installation that
 * has never used the pool still works. Writes are serialized through a file lock
 * because the Manager, the plugin owner and startup migration may all write.
 */
export function createNapcatPool(rootDir: string) {
  const filePath = napcatPoolPath(rootDir);

  function read(): NapcatPoolInstance[] {
    return readPoolFile(filePath).instances;
  }

  function get(id: string): NapcatPoolInstance | undefined {
    const wanted = normalizeText(id);
    if (!wanted) return undefined;
    return read().find(instance => instance.id === wanted);
  }

  function mutate(operation: (instances: NapcatPoolInstance[]) => NapcatPoolInstance[],
    audit?: { event: string; action: string; targetId?: string }): NapcatPoolInstance[] {
    return withFileLockSync(`${filePath}.lock`, () => {
      const current = readPoolFile(filePath);
      const next = operation(current.instances);
      const unchanged = next.length === current.instances.length
        && next.every((instance, index) => JSON.stringify(instance) === JSON.stringify(current.instances[index]));
      if (unchanged) return next;
      writePoolFile(filePath, { schemaVersion: POOL_SCHEMA_VERSION, instances: next });
      if (audit) {
        recordDataMutationAudit({
          group: "napcat",
          event: audit.event,
          owner: "napcat-manager",
          action: audit.action,
          target: { type: "napcat-instance", id: audit.targetId ?? "pool" },
          dataSource: { kind: "file", id: "data/endpoints/napcat/instances.json" },
          outcome: "committed"
        });
      }
      return next;
    });
  }

  return {
    path: filePath,
    read,
    get,
    /** Insert or replace one account's connection facts. */
    save(input: NapcatPoolInstance, action = "save-instance"): NapcatPoolInstance {
      const id = normalizeText(input.id);
      if (!id) throw new Error("NapCat 实例缺少标识，无法写入实例池。");
      const httpUrl = normalizeText(input.httpUrl);
      if (!httpUrl) throw new Error(`NapCat 实例 ${id} 缺少 OneBot HTTP 地址。`);
      const now = new Date().toISOString();
      const existing = get(id);
      const instance: NapcatPoolInstance = {
        ...input,
        id,
        httpUrl,
        name: normalizeText(input.name),
        webuiUrl: normalizeText(input.webuiUrl),
        accessToken: input.accessToken ?? "",
        webuiToken: input.webuiToken ?? "",
        launchCommand: normalizeText(input.launchCommand),
        workingDir: normalizeText(input.workingDir),
        botUserId: normalizeText(input.botUserId),
        botNickname: normalizeText(input.botNickname),
        createdAt: existing?.createdAt ?? now,
        updatedAt: now
      };
      mutate(instances => upsertInstance(instances, instance), { event: "napcat_instance_saved", action, targetId: id });
      return instance;
    },
    /**
     * Insert only when the id is unknown. Used by the startup migration, so a
     * Route re-reading an old config cannot overwrite facts edited in the pool.
     */
    ensure(input: NapcatPoolInstance): NapcatPoolInstance | undefined {
      const id = normalizeText(input.id);
      if (!id || get(id)) return undefined;
      return this.save({ ...input, id }, "migrate-instance");
    },
    remove(id: string): boolean {
      const wanted = normalizeText(id);
      if (!wanted) return false;
      let removed = false;
      mutate(instances => {
        const next = instances.filter(instance => instance.id !== wanted);
        removed = next.length !== instances.length;
        return next;
      }, { event: "napcat_instance_removed", action: "remove-instance", targetId: wanted });
      return removed;
    },
    /** Allocate an unused pool-side instance id. */
    nextId(): string {
      const used = new Set(read().map(instance => instance.id));
      let candidate = `napcat-${randomUUID()}`;
      while (used.has(candidate)) candidate = `napcat-${randomUUID()}`;
      return candidate;
    }
  };
}
