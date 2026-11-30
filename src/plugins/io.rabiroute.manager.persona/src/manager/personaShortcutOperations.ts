import { constants } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import { assertRoleAcceptsWork, atomicRoleJson, checkedRoleDirectory, RoleLifecycleError, withRoleLock } from "@rabiroute/host-api/roleLifecycle";
import { apiDigest, type ApiOperationDefinition, type ApiOperationInput } from "@rabiroute/host-api/manager/apiOperationContract";
import { preparePersonaResourceAdmission, type PersonaResourceIdentity } from "./personaResourceAdmission.js";

const operation = "manager.personas.shortcuts";
const route = "/api/roles/:roleId/shortcuts";
const maxFileBytes = 32 * 1024;
const shortcutId = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const windowsDeviceName = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])$/;
const validId = (value: string) => shortcutId.test(value) && !windowsDeviceName.test(value);
const missing = (error: unknown) => (error as NodeJS.ErrnoException)?.code === "ENOENT";
const text = (maxLength: number) => ({ type: "string", minLength: 1, maxLength, pattern: "\\S" });
const labels = { type: "array", maxItems: 16, uniqueItems: true, items: text(100) };
const properties = {
  title: text(120), description: text(1000), game: text(100), app: text(100), devices: labels, tags: labels,
  steps: { type: "array", minItems: 1, maxItems: 16, items: text(600) }, successCondition: text(600)
};
const definitionSchema = { type: "object", additionalProperties: false, required: ["title", "steps", "successCondition"], properties };

type Definition = {
  title: string; description?: string; game?: string; app?: string; devices?: string[]; tags?: string[];
  steps: string[]; successCondition: string;
};
type Shortcut = Definition & { id: string; updatedAt: string; revision: string };
type Context = {
  rolesRoot(): string;
  identity(): PersonaResourceIdentity;
  isReadOnly(): boolean;
  changed(roleId: string): void;
};

function fault(status: number, errorCode: string, message: string) {
  return Object.assign(new Error(message), { status, errorCode });
}

function readDefinition(value: unknown): Definition {
  const raw = value as Record<string, unknown>;
  if (!raw || typeof raw !== "object" || Array.isArray(raw) || Object.keys(raw).some(key => !Object.hasOwn(properties, key))) {
    throw fault(400, "SHORTCUT_INVALID", "Invalid shortcut definition.");
  }
  function readText(key: string, limit: number, required = false) {
    const value = raw[key];
    if (!required && value === undefined) return undefined;
    if (typeof value !== "string" || !value.trim() || [...value].length > limit) throw fault(400, "SHORTCUT_INVALID", `Invalid ${key}.`);
    return value.trim();
  }
  function readList(key: string, limit: number, required = false) {
    const value = raw[key];
    if (!required && value === undefined) return undefined;
    if (!Array.isArray(value) || value.length > 16 || (required && !value.length) ||
        value.some(item => typeof item !== "string" || !item.trim() || [...item].length > limit)) {
      throw fault(400, "SHORTCUT_INVALID", `Invalid ${key}.`);
    }
    const normalized = value.map(item => (item as string).trim());
    return required ? normalized : [...new Set(normalized)];
  }
  const description = readText("description", 1000), game = readText("game", 100), app = readText("app", 100);
  const devices = readList("devices", 100), tags = readList("tags", 100);
  return {
    title: readText("title", 120, true)!, ...(description && { description }), ...(game && { game }), ...(app && { app }),
    ...(devices?.length && { devices }), ...(tags?.length && { tags }),
    steps: readList("steps", 600, true)!, successCondition: readText("successCondition", 600, true)!
  };
}

async function checkedStorage(roleDirectory: string) {
  const storage = path.join(roleDirectory, "shortcuts");
  const stat = await fs.lstat(storage).catch(error => { if (!missing(error)) throw error; });
  if (stat && !stat.isDirectory()) throw fault(409, "SHORTCUT_STORAGE_INVALID", "Shortcut storage is not a regular directory.");
  return storage;
}

async function readShortcut(storage: string, id: string): Promise<Shortcut | undefined> {
  const file = path.join(storage, `${id}.json`);
  try {
    const info = await fs.lstat(file);
    if (!info.isFile() || info.nlink !== 1 || info.size > maxFileBytes) throw Error("Invalid shortcut file");
    const handle = await fs.open(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
    try {
      const stat = await handle.stat();
      if (stat.ino !== info.ino || stat.dev !== info.dev || !stat.isFile() || stat.nlink !== 1 || stat.size > maxFileBytes) throw Error("Invalid shortcut file");
      const { schemaVersion, updatedAt, definition } = JSON.parse(await handle.readFile("utf8"));
      if (schemaVersion !== 1 || typeof updatedAt !== "string" || !Number.isFinite(Date.parse(updatedAt))) throw Error("Invalid shortcut record");
      const content = readDefinition(definition);
      return { id, ...content, updatedAt, revision: apiDigest({ updatedAt, definition: content }) };
    } finally { await handle.close(); }
  } catch (error) {
    if (missing(error)) return undefined;
    if (error instanceof SyntaxError || (error as { errorCode?: string }).errorCode === "SHORTCUT_INVALID" ||
        (error as Error).message.startsWith("Invalid shortcut")) {
      throw fault(409, "SHORTCUT_FILE_INVALID", "Shortcut file is invalid.");
    }
    throw error;
  }
}

async function readCatalog(storage: string, signal?: AbortSignal) {
  const files = await fs.readdir(storage).catch(error => { if (missing(error)) return []; throw error; });
  const items: Shortcut[] = [], warnings: { id: string; code: string }[] = [];
  for (const file of files) {
    signal?.throwIfAborted();
    if (!file.endsWith(".json") || !validId(file.slice(0, -5))) continue;
    const id = file.slice(0, -5);
    try {
      const item = await readShortcut(storage, id);
      if (item) items.push(item);
    } catch (error) {
      warnings.push({ id, code: (error as { errorCode?: string }).errorCode ?? "SHORTCUT_FILE_UNAVAILABLE" });
    }
  }
  items.sort((a, b) => a.title.localeCompare(b.title) || a.id.localeCompare(b.id));
  return { total: items.length, items, warnings };
}

export function createPersonaShortcutOperations(context: Context): readonly ApiOperationDefinition[] {
  const idSchema = { type: "string", pattern: shortcutId.source };
  const roleSchema = { type: "string", minLength: 1, maxLength: 200, pattern: "^[\\p{L}\\p{N}_-]+$" };
  const baseResponse = { mediaType: "application/json", schema: { type: "object" } };
  return (["list", "detail", "save"] as const).map(kind => {
    const list = kind === "list", write = kind === "save", operationId = `${operation}.${kind}`;
    const title = { list: "查看角色快捷操作", detail: "读取角色快捷操作", save: "保存角色快捷操作" }[kind];
    const operationDefinition: ApiOperationDefinition = {
      contract: {
        operationId, contractVersion: "1.0.0", method: write ? "PUT" : "GET", pathTemplate: list ? route : `${route}/:shortcutId`,
        exposure: "public", transport: "http", description: title,
        ...(list ? { searchable: { scope: "shortcuts", legend: "角色的可复用设备操作，可用游戏、应用、设备或标签查找", kinds: ["shortcut"] } } : {}),
        request: {
          path: { type: "object", required: list ? ["roleId"] : ["roleId", "shortcutId"], additionalProperties: false,
            properties: { roleId: roleSchema, ...(list ? {} : { shortcutId: idSchema }) } },
          query: { type: "object", additionalProperties: false }, headers: { type: "object" },
          body: write ? { kind: "json", maxBytes: maxFileBytes, schema: { type: "object", additionalProperties: false,
            required: ["expectedRevision", "definition"], properties: {
              expectedRevision: { type: "string", pattern: "^(new|sha256:[a-f0-9]{64})$" }, definition: definitionSchema
            } } } : { kind: "none" }
        },
        responses: Object.fromEntries([200, 400, 403, 404, 409, 412, 500].map(status => [String(status), baseResponse])),
        effects: { mode: write ? "role-shortcut-write" : "read", description: write ? "Save the selected role shortcut definition. No device input is sent." : "Read role-owned shortcut definitions." },
        recovery: { strategy: write ? "revision-checked-put" : "repeatable-read", description: write
          ? "Use new for the first save or reuse the returned revision. Re-read the original id on a stale revision. An identical replay returns the current record."
          : "Read the same role and shortcut id." }, validators: []
      },
      discovery: { title, summary: "按角色保存及查找可复用的游戏、应用或设备操作。运行时先选择并观察当前设备，按步骤使用设备控制接口，并确认成功条件。",
        category: { id: "devices", title: "电脑与设备" }, keywords: ["快捷操作", "可复用动作", "游戏", "设备", "shortcuts"],
        inputSources: [{ field: "path.roleId", operationId: "manager.roles.list", resultPath: "/data/roles", valuePath: "/roleId" }],
        relatedOperations: ["manager.device-control.targets.list", "manager.device-control.execute"] },
      async handler(input: ApiOperationInput) {
        try {
          const assertCurrent = preparePersonaResourceAdmission(input.request, input.signal, context.identity);
          const { roleId, shortcutId: id } = input.path;
          if (!list && !validId(id)) throw fault(400, "SHORTCUT_ID_INVALID", "Use a portable lowercase shortcut id.");
          const directory = await checkedRoleDirectory(context.rolesRoot(), roleId);
          const storage = await checkedStorage(directory);
          assertCurrent();
          if (list) {
            const data = await readCatalog(storage, input.signal);
            assertCurrent();
            return { status: 200, headers: { "cache-control": "no-store" }, body: { code: 0, data } };
          }
          if (!write) {
            const item = await readShortcut(storage, id);
            assertCurrent();
            if (!item) throw fault(404, "SHORTCUT_NOT_FOUND", "Shortcut was not found.");
            return { status: 200, headers: { "cache-control": "no-store" }, body: { code: 0, data: item } };
          }
          if (context.isReadOnly()) throw fault(403, "MANAGER_READ_ONLY", "This Manager is read-only.");
          const body = input.body as { expectedRevision: string; definition: unknown };
          const definition = readDefinition(body.definition);
          const item = await withRoleLock(directory, async () => {
            await assertRoleAcceptsWork(directory);
            const target = await checkedStorage(directory);
            const previous = await readShortcut(target, id);
            assertCurrent();
            if (previous) {
              const { id: _, updatedAt: __, revision: ___, ...content } = previous;
              if (apiDigest(content) === apiDigest(definition)) return previous;
            }
            if ((previous?.revision ?? "new") !== body.expectedRevision) throw fault(412, "SHORTCUT_REVISION_CHANGED", "Shortcut changed. Reload it before saving.");
            const updatedAt = new Date().toISOString();
            const record = { schemaVersion: 1, updatedAt, definition };
            if (Buffer.byteLength(JSON.stringify(record, null, 2), "utf8") + 1 > maxFileBytes) throw fault(400, "SHORTCUT_INVALID", "Shortcut definition is too large.");
            await atomicRoleJson(path.join(target, `${id}.json`), record, assertCurrent);
            context.changed(roleId);
            return { id, ...definition, updatedAt, revision: apiDigest({ updatedAt, definition }) };
          });
          return { status: 200, body: { code: 0, data: item } };
        } catch (error) {
          input.signal?.throwIfAborted();
          const failure = error as { status?: number; statusCode?: number; errorCode?: string; message?: string };
          const status = missing(error) ? 404 : failure.status ?? failure.statusCode ?? 500;
          return { status, body: { code: -1, errorCode: failure.errorCode ?? (error instanceof RoleLifecycleError ? error.code : "SHORTCUT_UNAVAILABLE"),
            message: status === 500 ? "Shortcut storage is unavailable." : failure.message } };
        }
      }
    };
    const searchLanes: NonNullable<ApiOperationDefinition["searchLanes"]> = ({ request, roles }) => roles.map(({ roleId }) => ({
      key: roleId, source: "shortcuts", agent: roleId,
      async read({ signal }) {
        const assertCurrent = preparePersonaResourceAdmission(request, signal, context.identity);
        const storage = await checkedStorage(await checkedRoleDirectory(context.rolesRoot(), roleId));
        const { items: shortcuts, warnings } = await readCatalog(storage, signal);
        assertCurrent();
        const items = shortcuts.map(({ id, title, description, game, app, devices, tags, steps, successCondition, updatedAt }) => {
          const detailUrl = `/api/roles/${encodeURIComponent(roleId)}/shortcuts/${id}`;
          return { source: "shortcuts", kind: "shortcut", agent: roleId, label: title, excerpt: description ?? successCondition,
            detailUrl, updatedAt, origin: { roleId, shortcutId: id, ...(game && { game }), ...(app && { app }),
              ...(devices && { devices }), ...(tags && { tags }) },
            handle: { detailUrl, operationId: `${operation}.detail`, path: { roleId, shortcutId: id } },
            searchText: [id, title, description, game, app, ...devices ?? [], ...tags ?? [], ...steps, successCondition].filter(Boolean).join(" ") };
        });
        return { items, version: apiDigest({ items, warnings }), complete: !warnings.length,
          gaps: warnings.map(({ id, code }) => ({ code, message: `Shortcut ${id} is unavailable.` })) };
      }
    }));
    return list ? { ...operationDefinition, searchLanes } : operationDefinition;
  });
}
