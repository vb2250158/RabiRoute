import { constants } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import { assertRoleAcceptsWork, atomicRoleJson, checkedRoleDirectory, RoleLifecycleError, withRoleLock } from "@rabiroute/host-api/roleLifecycle";
import { apiDigest, compilePluginDataSchema, type ApiOperationDefinition, type ApiOperationInput, type ApiOperationResult } from "@rabiroute/host-api/manager/apiOperationContract";
import { preparePersonaResourceAdmission, type PersonaResourceIdentity } from "./personaResourceAdmission.js";
import { executeShortcutProgram, recordsVisualInput, validateShortcutParameterReferences, type ShortcutExecution, type ShortcutStepReceipt, type ShortcutTarget } from "./shortcutProgram.js";
import { matchShortcutTemplate, parseShortcutAttachment, readShortcutResource, writeShortcutResource, type ShortcutAttachment, type ShortcutResource } from "./shortcutResources.js";
import { recognizeShortcutImage } from "./shortcutOcr.js";

const operation = "manager.personas.shortcuts";
const route = "/api/roles/:roleId/shortcuts";
const roleSource = { field: "path.roleId", operationId: "manager.roles.list", resultPath: "/data/roles", valuePath: "/roleId" };
const shortcutSource = { field: "path.shortcutId", operationId: `${operation}.list`, resultPath: "/data/items", valuePath: "/id" };
const targetSource = { field: "body.target", operationId: "manager.device-control.targets.list", resultPath: "/data/targets", valuePath: "/target" };
const shortcutKeywords = ["快捷操作", "可复用动作", "重复操作", "操作流程", "操控指令组", "设备控制", "shortcuts", "repeatable workflow", "macro"];
const maxFileBytes = 32 * 1024;
const resourceName = { type: "string", pattern: "^[A-Za-z0-9][A-Za-z0-9._-]{0,69}\\.(?:[Jj][Ss]|[Pp][Nn][Gg])$" };
const shortcutId = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const windowsDeviceName = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])$/;
const validId = (value: string) => shortcutId.test(value) && !windowsDeviceName.test(value);
const missing = (error: unknown) => (error as NodeJS.ErrnoException)?.code === "ENOENT";
const text = (maxLength: number) => ({ type: "string", minLength: 1, maxLength, pattern: "\\S" });
const labels = { type: "array", maxItems: 16, uniqueItems: true, items: text(100) };
const variableName = { type: "string", pattern: "^[a-z][a-z0-9_]{0,47}$" };
const maxParameters = 16;
const parameterTypes = ["string", "number", "boolean", "json"] as const;
const parameterDefinitions = { type: "array", maxItems: maxParameters, items: {
  type: "object", additionalProperties: false, required: ["name", "type"], properties: {
    name: variableName, type: { enum: parameterTypes }, label: text(120), default: {}
  }
} };
const comparison = { type: "object", additionalProperties: false, required: ["step", "path", "equals"], properties: {
  step: variableName, path: { type: "string", maxLength: 320, pattern: "^(?:/[^/]+)*$" },
  equals: { anyOf: [{ type: "string" }, { type: "number" }, { type: "boolean" }, { type: "null" }] }
} };
const stepHeader = { id: variableName, label: text(160), when: comparison };
const visionLanguage = { type: "array", minItems: 1, maxItems: 2, uniqueItems: true, items: { enum: ["eng", "chi_sim"] } };
const executableStep = { anyOf: [
  { type: "object", additionalProperties: false, required: ["id", "kind", "action"], properties: {
    ...stepHeader, kind: { const: "device" }, action: { type: "string", pattern: "^[a-z][a-z0-9.]{0,79}$" }, parameters: { type: "object" }
  } },
  { type: "object", additionalProperties: false, required: ["id", "kind", "milliseconds"], properties: {
    ...stepHeader, kind: { const: "wait" }, milliseconds: { type: "integer", minimum: 0, maximum: 15_000 }
  } },
  { type: "object", additionalProperties: false, required: ["id", "kind", "resource"], properties: {
    ...stepHeader, kind: { const: "script" }, resource: resourceName, parameters: { type: "object" },
    maxCommands: { type: "integer", minimum: 1, maximum: 100 }
  } },
  { type: "object", additionalProperties: false, required: ["id", "kind", "resource", "image"], properties: {
    ...stepHeader, kind: { const: "template" }, resource: resourceName, image: variableName,
    threshold: { type: "number", minimum: 0.75, maximum: 1 }
  } },
  { type: "object", additionalProperties: false, required: ["id", "kind", "image"], properties: {
    ...stepHeader, kind: { const: "ocr" }, image: variableName, text: text(320), languages: visionLanguage
  } },
] };
const executable = { type: "object", additionalProperties: false, required: ["steps", "completeWhen"], properties: {
  steps: { type: "array", items: executableStep, minItems: 1, maxItems: 32 }, completeWhen: comparison, parameters: parameterDefinitions
} };
const verifyExecutable = compilePluginDataSchema(executable);
const properties = {
  title: text(120), description: text(1000), game: text(100), app: text(100), devices: labels, tags: labels,
  steps: { type: "array", minItems: 1, maxItems: 16, items: text(600) }, successCondition: text(600),
  folder: { type: "array", maxItems: 16, items: text(100) }, executable
};
const definitionSchema = { anyOf: ["steps", "executable"].map(key => ({ type: "object", additionalProperties: false,
  required: ["title", "successCondition", key], properties })) };

type Comparison = { step: string; path: string; equals: string | number | boolean | null };
export type ShortcutStep = { id: string; label?: string; when?: Comparison } & (
  { kind: "device"; action: string; parameters?: Record<string, unknown> } |
  { kind: "wait"; milliseconds: number } |
  { kind: "script"; resource: string; parameters?: Record<string, unknown>; maxCommands?: number } |
  { kind: "template"; resource: string; image: string; threshold?: number } |
  { kind: "ocr"; image: string; text?: string; languages?: ("eng" | "chi_sim")[] }
);
type ShortcutParameter = { name: string; type: typeof parameterTypes[number]; label?: string; default?: unknown };
export type ShortcutProgram = { steps: ShortcutStep[]; completeWhen: Comparison; parameters?: ShortcutParameter[] };

type Definition = {
  title: string; description?: string; game?: string; app?: string; devices?: string[]; tags?: string[];
  steps?: string[]; successCondition: string; folder?: string[]; executable?: ShortcutProgram;
};
type Shortcut = Definition & { id: string; updatedAt: string; revision: string; resources?: ShortcutResource[] };
type Context = {
  rolesRoot(): string;
  identity(): PersonaResourceIdentity;
  isReadOnly(): boolean;
  changed(roleId: string): void;
  runChanged?(roleId: string, shortcutId: string, executionId: string): void;
  invokeDevice?(input: ApiOperationInput, body: Record<string, unknown>, group?: { executionId: string; intent: string; recordingId?: string }): Promise<ApiOperationResult>;
  observeStep?(input: ApiOperationInput, execution: ShortcutExecution, step: ShortcutStepReceipt, webSessionToken?: string): void;
};

function fault(status: number, errorCode: string, message: string) {
  return Object.assign(new Error(message), { status, errorCode });
}

function matchesParameterType(parameter: ShortcutParameter, value: unknown) {
  if (parameter.type === "json") return true;
  if (parameter.type === "number") return typeof value === "number" && Number.isFinite(value);
  return typeof value === parameter.type;
}

function readProgram(value: unknown): ShortcutProgram | undefined {
  if (value === undefined) return undefined;
  if (!verifyExecutable(value)) throw fault(400, "SHORTCUT_INVALID", "Invalid executable shortcut.");
  const program = value as ShortcutProgram;
  const parameterNames = new Set<string>();
  for (const parameter of program.parameters ?? []) {
    if (parameterNames.has(parameter.name)) throw fault(400, "SHORTCUT_INVALID", `Duplicate shortcut parameter ${parameter.name}.`);
    if (Object.hasOwn(parameter, "default") && !matchesParameterType(parameter, parameter.default)) {
      throw fault(400, "SHORTCUT_INVALID", `Default for ${parameter.name} must be ${parameter.type}.`);
    }
    parameterNames.add(parameter.name);
  }
  const prior = new Set<string>();
  for (const step of program.steps) {
    if (prior.has(step.id) || step.when && !prior.has(step.when.step)) throw fault(400, "SHORTCUT_INVALID", "Step IDs must be unique and conditions must refer to earlier steps.");
    if ((step.kind === "template" || step.kind === "ocr") && !prior.has(step.image)) throw fault(400, "SHORTCUT_INVALID", "Image recognition must refer to an earlier screenshot step.");
    if (step.kind === "device" || step.kind === "script") {
      try { validateShortcutParameterReferences(step.parameters, parameterNames); }
      catch (error) { throw fault(400, "SHORTCUT_INVALID", `${step.id}: ${(error as Error).message}`); }
    }
    prior.add(step.id);
  }
  if (!prior.has(program.completeWhen.step)) throw fault(400, "SHORTCUT_INVALID", "Completion must refer to a defined step.");
  return program;
}

function resolveRunParameters(program: ShortcutProgram, supplied: Record<string, unknown>) {
  const definitions = new Map(program.parameters?.map(parameter => [parameter.name, parameter]));
  for (const name of Object.keys(supplied)) {
    if (!definitions.has(name)) throw fault(400, "SHORTCUT_PARAMETER_INVALID", `Unknown shortcut parameter ${name}.`);
  }
  const resolved = new Map<string, unknown>();
  for (const [name, parameter] of definitions) {
    const value = Object.hasOwn(supplied, name) ? supplied[name] : parameter.default;
    if (value === undefined) throw fault(400, "SHORTCUT_PARAMETER_INVALID", `Missing shortcut parameter ${name}.`);
    if (!matchesParameterType(parameter, value)) throw fault(400, "SHORTCUT_PARAMETER_INVALID", `Shortcut parameter ${name} must be ${parameter.type}.`);
    resolved.set(name, value);
  }
  return resolved;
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
  function readList(key: string, limit: number, required = false, preserveOrder = false) {
    const value = raw[key];
    if (!required && value === undefined) return undefined;
    if (!Array.isArray(value) || value.length > 16 || (required && !value.length) ||
        value.some(item => typeof item !== "string" || !item.trim() || [...item].length > limit)) {
      throw fault(400, "SHORTCUT_INVALID", `Invalid ${key}.`);
    }
    const normalized = value.map(item => (item as string).trim());
    return required || preserveOrder ? normalized : [...new Set(normalized)];
  }
  const description = readText("description", 1000), game = readText("game", 100), app = readText("app", 100);
  const devices = readList("devices", 100), tags = readList("tags", 100);
  const folder = readList("folder", 100, false, true), program = readProgram(raw.executable), steps = readList("steps", 600, !program, true);
  return {
    title: readText("title", 120, true)!, ...(description && { description }), ...(game && { game }), ...(app && { app }),
    ...(devices?.length && { devices }), ...(tags?.length && { tags }),
    ...(steps && { steps }), ...(folder?.length && { folder }), ...(program && { executable: program }), successCondition: readText("successCondition", 600, true)!
  };
}

async function checkedStorage(roleDirectory: string) {
  const storage = path.join(roleDirectory, "shortcuts");
  const stat = await fs.lstat(storage).catch(error => { if (!missing(error)) throw error; });
  if (stat && !stat.isDirectory()) throw fault(409, "SHORTCUT_STORAGE_INVALID", "Shortcut storage is not a regular directory.");
  return storage;
}

async function readShortcut(storage: string, id: string): Promise<Shortcut | undefined> {
  const directory = path.join(storage, id);
  const group = await fs.lstat(directory).catch(error => { if (!missing(error)) throw error; });
  if (group && !group.isDirectory()) throw fault(409, "SHORTCUT_STORAGE_INVALID", "Shortcut group is not a regular directory.");
  const manifest = path.join(directory, "definition.json");
  const file = group && await fs.lstat(manifest).catch(error => { if (!missing(error)) throw error; }) ? manifest : path.join(storage, `${id}.json`);
  try {
    const info = await fs.lstat(file);
    if (!info.isFile() || info.nlink !== 1 || info.size > maxFileBytes) throw Error("Invalid shortcut file");
    const handle = await fs.open(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
    try {
      const stat = await handle.stat();
      if (stat.ino !== info.ino || stat.dev !== info.dev || !stat.isFile() || stat.nlink !== 1 || stat.size > maxFileBytes) throw Error("Invalid shortcut file");
      const { schemaVersion, updatedAt, definition, resources } = JSON.parse(await handle.readFile("utf8"));
      if (![1, 2].includes(schemaVersion) || typeof updatedAt !== "string" || !Number.isFinite(Date.parse(updatedAt))) throw Error("Invalid shortcut record");
      const content = readDefinition(definition);
      return { id, ...content, updatedAt, ...(resources?.length && { resources }),
        revision: apiDigest({ updatedAt, definition: content, ...(resources?.length && { resources }) }) };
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
  const files = await fs.readdir(storage, { withFileTypes: true }).catch(error => { if (missing(error)) return []; throw error; });
  const items: Shortcut[] = [], warnings: { id: string; code: string }[] = [];
  const ids = new Set(files.map(file => file.name.endsWith(".json") ? file.name.slice(0, -5) : file.name).filter(validId));
  for (const id of ids) {
    signal?.throwIfAborted();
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
  const definitions = (["list", "detail", "save"] as const).map(kind => {
    const list = kind === "list", write = kind === "save", operationId = `${operation}.${kind}`;
    const title = { list: "查看角色快捷操作", detail: "读取角色快捷操作", save: "保存角色快捷操作" }[kind];
    const summary = {
      list: "操作游戏、应用或设备的重复流程前，先查当前角色已有的快捷操作；也可用 manager.search 的 scope=shortcuts 按用途查找。",
      detail: "查看快捷操作的起始条件、可执行步骤、完成条件、附件与运行参数。核对适用目标后调用执行入口。",
      save: "把已走通且可重复使用的流程保存到所属角色。首次保存用 expectedRevision=new，更新沿用原 ID 与最新 revision，保存后读取同一操作确认。"
    }[kind];
    const operationDefinition: ApiOperationDefinition = {
      contract: {
        operationId, contractVersion: "1.0.0", method: write ? "PUT" : "GET", pathTemplate: list ? route : `${route}/:shortcutId`,
        exposure: "public", transport: "http", description: title,
        ...(list ? { searchable: { scope: "shortcuts", legend: "角色的可复用设备操作，可用游戏、应用、设备或标签查找", kinds: ["shortcut"] } } : {}),
        request: {
          path: { type: "object", required: list ? ["roleId"] : ["roleId", "shortcutId"], additionalProperties: false,
            properties: { roleId: roleSchema, ...(list ? {} : { shortcutId: idSchema }) } },
          query: { type: "object", additionalProperties: false }, headers: { type: "object" },
          body: write ? { kind: "json", maxBytes: 4 * 1024 * 1024, schema: { type: "object", additionalProperties: false,
            required: ["expectedRevision", "definition"], properties: {
              expectedRevision: { type: "string", pattern: "^(new|sha256:[a-f0-9]{64})$" }, definition: definitionSchema,
              attachments: { type: "array", maxItems: 16, items: { type: "object", additionalProperties: false,
                required: ["name", "content"], properties: { name: resourceName, content: { type: "string", minLength: 1, maxLength: 2_800_000 } } } }
            } } } : { kind: "none" }
        },
        responses: Object.fromEntries([200, 400, 403, 404, 409, 412, 500].map(status => [String(status), baseResponse])),
        effects: { mode: write ? "role-shortcut-write" : "read", description: write ? "Save the selected role shortcut definition. No device input is sent." : "Read role-owned shortcut definitions." },
        recovery: { strategy: write ? "revision-checked-put" : "repeatable-read", description: write
          ? "Use new for the first save or reuse the returned revision. Re-read the original id on a stale revision. An identical replay returns the current record."
          : "Read the same role and shortcut id." }, validators: []
      },
      discovery: { title, summary,
        category: { id: "devices", title: "电脑与设备" }, keywords: shortcutKeywords,
        inputSources: kind === "detail" ? [roleSource, shortcutSource] : [roleSource],
        relatedOperations: list ? [`${operation}.detail`, `${operation}.save`, "manager.search"]
          : write ? [`${operation}.detail`, `${operation}.run`] : [`${operation}.run`, `${operation}.save`, targetSource.operationId] },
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
          const body = input.body as { expectedRevision: string; definition: unknown; attachments?: ShortcutAttachment[] };
          const definition = readDefinition(body.definition);
          const attached = (body.attachments ?? []).map(parseShortcutAttachment);
          const item = await withRoleLock(directory, async () => {
            await assertRoleAcceptsWork(directory);
            const target = await checkedStorage(directory);
            const previous = await readShortcut(target, id);
            assertCurrent();
            const attachments = new Map((previous?.resources ?? []).map(resource => [resource.name, resource]));
            for (const asset of attached) attachments.set(asset.manifest.name, asset.manifest);
            const resources = [...attachments.values()];
            if (resources.length > 24) throw fault(400, "SHORTCUT_RESOURCE_INVALID", "Too many shortcut resources.");
            for (const step of definition.executable?.steps ?? []) {
              if ((step.kind === "script" || step.kind === "template") && (!attachments.has(step.resource) ||
                  !step.resource.toLowerCase().endsWith(step.kind === "script" ? ".js" : ".png"))) {
                throw fault(400, "SHORTCUT_RESOURCE_INVALID", `Missing resource for ${step.id}.`);
              }
            }
            if (previous) {
              const { id: _, updatedAt: __, revision: ___, resources: oldResources, ...content } = previous;
              if (apiDigest({ content, resources: oldResources ?? [] }) === apiDigest({ content: definition, resources })) return previous;
            }
            if ((previous?.revision ?? "new") !== body.expectedRevision) throw fault(412, "SHORTCUT_REVISION_CHANGED", "Shortcut changed. Reload it before saving.");
            const updatedAt = new Date().toISOString();
            const record = { schemaVersion: 2, updatedAt, definition, ...(resources.length && { resources }) };
            if (Buffer.byteLength(JSON.stringify(record, null, 2), "utf8") + 1 > maxFileBytes) throw fault(400, "SHORTCUT_INVALID", "Shortcut definition is too large.");
            const groupPath = path.join(target, id);
            await fs.mkdir(groupPath, { recursive: true });
            if (!(await fs.lstat(groupPath)).isDirectory()) throw fault(409, "SHORTCUT_STORAGE_INVALID", "Shortcut group is not a regular directory.");
            for (const asset of attached) { assertCurrent(); await writeShortcutResource(groupPath, asset); }
            await atomicRoleJson(path.join(groupPath, "definition.json"), record, assertCurrent);
            context.changed(roleId);
            return { id, ...definition, updatedAt, ...(resources.length && { resources }), revision: apiDigest({ updatedAt, definition, ...(resources.length && { resources }) }) };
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
        const items = shortcuts.map(({ id, title, description, game, app, devices, tags, steps, folder, executable, successCondition, updatedAt }) => {
          const detailUrl = `/api/roles/${encodeURIComponent(roleId)}/shortcuts/${id}`;
          return { source: "shortcuts", kind: "shortcut", agent: roleId, label: title, excerpt: description ?? successCondition,
            detailUrl, updatedAt, origin: { roleId, shortcutId: id, ...(game && { game }), ...(app && { app }),
              ...(devices && { devices }), ...(tags && { tags }) },
            handle: { detailUrl, operationId: `${operation}.detail`, path: { roleId, shortcutId: id } },
            searchText: [id, title, description, game, app, ...devices ?? [], ...tags ?? [], ...steps ?? [], ...folder ?? [],
              ...executable?.steps.map(step => step.label ?? (step.kind === "device" ? step.action : step.kind)) ?? [], successCondition].filter(Boolean).join(" ") };
        });
        return { items, version: apiDigest({ items, warnings }), complete: !warnings.length,
          gaps: warnings.map(({ id, code }) => ({ code, message: `Shortcut ${id} is unavailable.` })) };
      }
    }));
    return list ? { ...operationDefinition, searchLanes } : operationDefinition;
  });
  if (context.invokeDevice) definitions.push(...shortcutExecutionOperations(context, roleSchema, idSchema), deviceVisionOperation(context));
  return definitions;
}

const executionKey = { type: "string", pattern: "^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$" };
const targetIdentifier = { type: "string", minLength: 1, maxLength: 256 };
const executionTarget = { anyOf: [
  { type: "object", additionalProperties: false, required: ["kind", "instanceId"], properties: {
    kind: { const: "computer" }, instanceId: targetIdentifier, ownerDeviceId: targetIdentifier } },
  { type: "object", additionalProperties: false, required: ["kind", "deviceId"], properties: {
    kind: { const: "phone" }, deviceId: targetIdentifier, guid: targetIdentifier } },
  { type: "object", additionalProperties: false, required: ["kind", "bridgeId", "ownerDeviceId"], properties: {
    kind: { const: "android-display" }, bridgeId: targetIdentifier, ownerDeviceId: targetIdentifier, surfaceId: targetIdentifier } }
] };
type PersistedRun = { fingerprint: string; execution: ShortcutExecution };

function deviceVisionOperation(context: Context): ApiOperationDefinition {
  const action = "manager.device-control.vision.execute";
  const shared = { target: executionTarget, intent: text(240), webSessionToken: executionKey,
    capture: { type: "object", description: "Parameters of screen.capture, such as a bounded region or window." } };
  const response = { mediaType: "application/json", schema: { type: "object" } };
  return {
    contract: { operationId: action, contractVersion: "1.0.0", method: "POST", pathTemplate: "/api/device-control/vision", exposure: "public", transport: "http",
      description: "Capture a device region and recognize text or locate a PNG template.",
      request: { path: { type: "object", additionalProperties: false }, query: { type: "object", additionalProperties: false }, headers: { type: "object" },
        deadlineMs: 45_000, body: { kind: "json", maxBytes: 3 * 1024 * 1024, schema: { anyOf: [
          { type: "object", additionalProperties: false, required: ["target", "action"], properties: {
            ...shared, action: { const: "screen.ocr" }, text: text(320), languages: visionLanguage } },
          { type: "object", additionalProperties: false, required: ["target", "action", "template"], properties: {
            ...shared, action: { const: "screen.match-template" }, template: { type: "string", minLength: 1, maxLength: 2_800_000, pattern: "^[A-Za-z0-9+/]+={0,2}$" },
            threshold: { type: "number", minimum: 0.75, maximum: 1 } } }
        ] } } },
      responses: Object.fromEntries([200, 400, 401, 403, 404, 409, 500, 503].map(status => [String(status), response])),
      effects: { mode: "read", description: "Observe the selected device and return recognition results. Sends no input." },
      recovery: { strategy: "repeatable-read", description: "Run again for a new observation." }, validators: [] },
    discovery: { title: "识别设备画面", summary: "从指定区域或窗口截图，运行 OCR 或寻找 PNG 模板，返回匹配位置与原截图来源。",
      category: { id: "devices", title: "电脑与设备" }, keywords: ["OCR", "模板匹配", "截图", "文字识别", "screen.ocr"],
      relatedOperations: ["manager.device-control.targets.list", "manager.device-control.execute"] },
    async handler(input) {
      const check = preparePersonaResourceAdmission(input.request, input.signal, context.identity);
      const body = input.body as { target: ShortcutTarget; action: string; intent?: string; webSessionToken?: string; capture?: Record<string, unknown>;
        text?: string; languages?: ("eng" | "chi_sim")[]; template?: string; threshold?: number };
      try {
        const capture = await context.invokeDevice!(input, { ...body.capture, action: "screen.capture", target: body.target,
          ...(body.target.kind === "computer" && body.webSessionToken && { webSessionToken: body.webSessionToken }), intent: body.intent ?? "识别设备画面" });
        const reply = capture.body as { code?: number; data?: unknown } | undefined;
        if (capture.status !== 200 || reply?.code !== 0) return capture;
        const data = body.action === "screen.ocr"
          ? await recognizeShortcutImage(reply.data, body.text, body.languages ?? ["eng", "chi_sim"], input.signal)
          : matchShortcutTemplate(reply.data, Buffer.from(body.template!, "base64"), body.threshold ?? 0.98);
        check();
        return { status: 200, body: { code: 0, data } };
      } catch (reason) {
        check();
        const error = reason as { status?: number; statusCode?: number; message?: string };
        return { status: error.status ?? error.statusCode ?? 400, body: { code: -1, errorCode: "DEVICE_VISION_FAILED", message: error.message } };
      }
    }
  };
}

async function readExecution(file: string): Promise<PersistedRun | undefined> {
  try {
    const info = await fs.lstat(file);
    if (!info.isFile() || info.nlink !== 1 || info.size > 4 * 1024 * 1024) throw fault(409, "SHORTCUT_RUN_INVALID", "Invalid shortcut run receipt.");
    return JSON.parse(await fs.readFile(file, "utf8")) as PersistedRun;
  } catch (error) { if (!missing(error)) throw error; }
}

function shortcutExecutionOperations(context: Context, roleIdSchema: object, shortcutIdSchema: object): ApiOperationDefinition[] {
  const active = new Map<string, AbortController>();
  const response = { mediaType: "application/json", schema: { type: "object" } };
  const json = (status: number, data: unknown) => ({ status, headers: { "cache-control": "no-store" }, body: { code: 0, data } });
  return (["run", "runs", "status", "stop"] as const).map(mode => {
    const start = mode === "run", history = mode === "runs", stop = mode === "stop", collection = start || history;
    const id = `${operation}.${mode}`;
    const title = { run: "执行角色快捷操作", runs: "列出快捷操作执行记录", status: "读取快捷操作执行记录", stop: "停止快捷操作" }[mode];
    return {
      contract: {
        operationId: id, contractVersion: "1.0.0", method: stop || start ? "POST" : "GET",
        pathTemplate: `${route}/:shortcutId/runs${collection ? "" : `/:executionId${stop ? "/stop" : ""}`}`, exposure: "public", transport: "http",
        description: title,
        request: {
          ...(start && { deadlineMs: 120_000 }),
          path: { type: "object", additionalProperties: false, required: ["roleId", "shortcutId", ...collection ? [] : ["executionId"]],
            properties: { roleId: roleIdSchema, shortcutId: shortcutIdSchema, ...!collection && { executionId: executionKey } } },
          query: { type: "object", additionalProperties: false }, headers: { type: "object" },
          body: start ? { kind: "json", maxBytes: 8192, schema: { type: "object", additionalProperties: false, required: ["executionId", "target"], properties: {
            executionId: executionKey, target: executionTarget, webSessionToken: executionKey, revision: { type: "string", pattern: "^sha256:[a-f0-9]{64}$" },
            parameters: { type: "object", maxProperties: maxParameters, propertyNames: variableName,
              description: "Values for executable.parameters in the shortcut definition. Omit parameters with defaults." }
          } } } : { kind: "none" }
        },
        responses: Object.fromEntries([200, 202, 400, 403, 404, 409, 412, 500, 503].map(status => [String(status), response])),
        effects: { mode: start || stop ? "device-control" : "read", description: title },
        recovery: { strategy: "original-execution-id", description: "Keep executionId and read the original run before retrying." }, validators: []
      },
      discovery: { title, summary: start ? "用符合当前目标与起始状态的快捷操作执行整组步骤。读取定义中的 revision 和参数，使用目标目录返回的 target。断线时按原 executionId 查结果。" : "读取或管理快捷操作的步骤及执行回执。",
        category: { id: "devices", title: "电脑与设备" }, keywords: shortcutKeywords,
        ...(start && { inputSources: [roleSource, shortcutSource, targetSource] }),
        relatedOperations: start ? [`${operation}.detail`, `${operation}.status`, targetSource.operationId]
          : [`${operation}.run`, `${operation}.runs`] },
      async handler(input: ApiOperationInput) {
        try {
          const check = preparePersonaResourceAdmission(input.request, input.signal, context.identity);
          const { roleId, shortcutId } = input.path;
          if (!validId(shortcutId)) throw fault(400, "SHORTCUT_ID_INVALID", "Use a portable lowercase shortcut id.");
          const directory = await checkedRoleDirectory(context.rolesRoot(), roleId);
          const storage = await checkedStorage(directory);
          const command = input.body as { executionId: string; target: ShortcutTarget; webSessionToken?: string; revision?: string; parameters?: Record<string, unknown> } | undefined;
          const executionId = start ? command!.executionId : input.path.executionId;
          const group = path.join(storage, shortcutId);
          const groupStat = await fs.lstat(group).catch(error => { if (!missing(error)) throw error; });
          if (groupStat && !groupStat.isDirectory()) throw fault(409, "SHORTCUT_STORAGE_INVALID", "Shortcut group is not a regular directory.");
          const runDirectory = path.join(group, "runs");
          const runStat = await fs.lstat(runDirectory).catch(error => { if (!missing(error)) throw error; });
          if (runStat && !runStat.isDirectory()) throw fault(409, "SHORTCUT_STORAGE_INVALID", "Shortcut runs are not a regular directory.");
          const owningRun = (record: PersistedRun) => {
            const execution = record.execution;
            return execution.state === "running" && !active.has(`${roleId}/${shortcutId}/${execution.executionId}`)
              ? { ...execution, state: "uncertain", error: "Execution lost its active owner. Check the original device receipt." } : execution;
          };
          if (history) {
            const names = runStat ? await fs.readdir(runDirectory, { withFileTypes: true }) : [];
            const found: { name: string; mtime: number }[] = [];
            for (const entry of names) {
              if (!entry.isFile() || !/^[a-f0-9-]{36}\.json$/.test(entry.name)) continue;
              check();
              const file = path.join(runDirectory, entry.name);
              const stat = await fs.stat(file).catch(() => undefined);
              if (stat) found.push({ name: file, mtime: stat.mtimeMs });
            }
            found.sort((a, b) => b.mtime - a.mtime || a.name.localeCompare(b.name));
            const recent = await Promise.allSettled(found.slice(0, 20).map(entry => readExecution(entry.name)));
            check();
            return json(200, { items: recent.flatMap(result => result.status === "fulfilled" && result.value ? [owningRun(result.value)] : []) });
          }
          const receipt = path.join(runDirectory, `${executionId}.json`);
          const key = `${roleId}/${shortcutId}/${executionId}`;
          check();
          if (!start) {
            const record = await readExecution(receipt);
            check();
            if (!record) throw fault(404, "SHORTCUT_RUN_NOT_FOUND", "Shortcut execution was not found.");
            if (stop) {
              if (context.isReadOnly()) throw fault(403, "MANAGER_READ_ONLY", "This Manager is read-only.");
              active.get(key)?.abort(new Error("Stopped by the caller."));
            }
            return json(200, owningRun(record));
          }
          if (context.isReadOnly()) throw fault(403, "MANAGER_READ_ONLY", "This Manager is read-only.");
          const supplied = command!.parameters ?? {};
          const fingerprint = apiDigest({ target: command!.target, ...(command!.revision !== undefined && { revision: command!.revision }),
            ...(Object.keys(supplied).length > 0 && { parameters: supplied }) });
          const claim = await withRoleLock(directory, async () => {
            await assertRoleAcceptsWork(directory);
            const old = await readExecution(receipt);
            check();
            if (old) {
              if (old.fingerprint !== fingerprint) throw fault(409, "SHORTCUT_RUN_CONFLICT", "Execution ID already belongs to different input.");
              return { existing: owningRun(old) };
            }
            const item = await readShortcut(storage, shortcutId);
            if (!item) throw fault(404, "SHORTCUT_NOT_FOUND", "Shortcut was not found.");
            if (command!.revision && command!.revision !== item.revision) throw fault(412, "SHORTCUT_REVISION_CHANGED", "Shortcut changed. Reload its definition.");
            if (!item.executable) throw fault(409, "SHORTCUT_NOT_EXECUTABLE", "Save executable steps before running this shortcut.");
            const parameters = resolveRunParameters(item.executable, supplied);
            await fs.mkdir(runDirectory, { recursive: true });
            if (!(await fs.lstat(runDirectory)).isDirectory()) throw fault(409, "SHORTCUT_STORAGE_INVALID", "Shortcut runs are not a regular directory.");
            const controller = new AbortController();
            const provider = input.request.headers["x-rabiroute-agent-type"];
            const initiatedBy: ShortcutExecution["initiatedBy"] = typeof provider === "string" && provider
              ? { kind: "agent", provider }
              : { kind: command!.webSessionToken ? "web" : "api" };
            const execution: ShortcutExecution = { executionId, roleId, shortcutId, revision: item.revision, target: command!.target,
              intent: item.title, initiatedBy, state: "running", startedAt: Date.now(), steps: [] };
            await atomicRoleJson(receipt, { fingerprint, execution }, check);
            active.set(key, controller);
            context.runChanged?.(roleId, shortcutId, executionId);
            return { controller, execution, parameters, program: item.executable, resources: item.resources ?? [] };
          });
          if (claim.existing) return json(claim.existing.state === "running" ? 202 : 200, claim.existing);
          const { controller, execution, parameters, program, resources } = claim;
          const sources = [controller.signal, AbortSignal.timeout(110_000)];
          if (input.signal) sources.push(input.signal);
          const signal = AbortSignal.any(sources);
          const changed = async () => {
            await atomicRoleJson(receipt, { fingerprint, execution });
            context.runChanged?.(roleId, shortcutId, executionId);
          };
          const invoke = async (payload: Record<string, unknown>, audit = true, operationSignal = signal) => {
            const { agentType: _agent, id: _id, webSessionToken: _web, ...body } = payload;
            if (command!.target.kind === "computer" && command!.webSessionToken) body.webSessionToken = command!.webSessionToken;
            const result = await context.invokeDevice!({ ...input, signal: operationSignal }, body, audit ? { executionId, intent: execution.intent,
              recordingId: execution.recording?.state === "recording" ? execution.recording.id : undefined } : undefined);
            const value = result.body as { code?: number; data?: unknown; message?: string; errorCode?: string; uncertain?: boolean } | undefined;
            if (value?.uncertain || result.mutationOutcome === "unknown") return { state: "uncertain", reason: value?.message || value?.errorCode };
            if (result.status >= 400 || value?.code && value.code !== 0) throw Error(value?.message || value?.errorCode || `HTTP ${result.status}`);
            return value?.data ?? value;
          };
          let recordingId: string | undefined;
          try {
            if (execution.target.kind === "computer" && program.steps.some(step => step.kind === "script" || step.kind === "device" && recordsVisualInput.test(step.action))) {
              const id = execution.executionId;
              try {
                const recording = await invoke({ action: "recording.start", purpose: "operation-group", target: execution.target, intent: execution.intent,
                  recordingId: id, endAt: Date.now() + 115_000 }, false) as { state?: string; groupReplay?: boolean } | undefined;
                if (recording?.state === "recording" || recording?.state === "scheduled") recordingId = id;
                execution.recording = { id, state: recording?.groupReplay && recordingId ? "recording" : "unavailable" };
              } catch (reason) {
                execution.recording = { id, state: "unavailable", error: reason instanceof Error ? reason.message : String(reason) };
              }
            }
            const result = await executeShortcutProgram(program, execution, {
              signal, parameters, checkpoint: changed,
              observed: step => context.observeStep?.(input, execution, step, command!.webSessionToken),
              async resource(name) {
                const resource = resources.find(item => item.name === name);
                if (!resource) throw fault(400, "SHORTCUT_RESOURCE_INVALID", `Missing resource ${name}.`);
                return readShortcutResource(group, resource);
              },
              async invoke(payload) {
                check();
                return invoke(payload);
              }
            });
            if (recordingId) {
              try {
                const finish = await invoke({ action: "recording.stop", target: execution.target, intent: execution.intent, recordingId }, false,
                  AbortSignal.timeout(6_000)) as { state?: string } | undefined;
                if (execution.recording) execution.recording.state = finish?.state ?? "uncertain";
              } catch (reason) {
                if (execution.recording) execution.recording = { id: recordingId, state: "uncertain", error: reason instanceof Error ? reason.message : String(reason) };
              }
              await changed();
            }
            context.observeStep?.(input, execution, { id: "completion", action: "shortcut.complete", startedAt: execution.endedAt ?? Date.now(),
              endedAt: execution.endedAt, state: execution.state, error: execution.error }, command!.webSessionToken);
            return json(200, result);
          } finally { active.delete(key); }
        } catch (reason) {
          const error = reason as { status?: number; statusCode?: number; errorCode?: string; message?: string };
          const status = error.status ?? error.statusCode ?? (missing(reason) ? 404 : 500);
          return { status, body: { code: -1, errorCode: error.errorCode ?? "SHORTCUT_RUN_FAILED", message: status === 500 ? "Shortcut run could not be read or completed." : error.message } };
        }
      }
    };
  });
}
