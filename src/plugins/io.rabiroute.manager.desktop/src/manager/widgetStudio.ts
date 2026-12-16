import fs from "node:fs";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { atomicWriteFileSync } from "@rabiroute/host-api/shared/filePersistence";
import type { ApiOperationDefinition, ApiOperationInput } from "@rabiroute/host-api/manager/apiOperationContract";
import type { DesktopControlOperationsContext } from "./desktopControlRoutes.js";
import { verifyIcon } from "./themeWorkshop.js";
import { WIDGET_LIMIT, builtins, isBuiltin, newWidget, parseWidget, type WidgetEntry, type WidgetUpdate } from "../widgetPackage.js";

const route = "/api/desktop/widgets";
const empty = { type: "object", additionalProperties: false } as const;
const hash = (data: string) => createHash("sha256").update(data).digest("hex");
const key = /^widget-[a-f0-9-]{36}$/;
const maximum = 8 * 1024 * 1024;

function readIndex(file: string) {
  const stat = fs.lstatSync(file, { throwIfNoEntry: false });
  if (!stat) return { revision: hash(""), widgets: [] as WidgetEntry[] };
  if (!stat.isFile() || stat.size > maximum) throw new Error("组件库文件不可用。");
  const raw = fs.readFileSync(file, "utf8");
  const data = JSON.parse(raw);
  if (data?.schemaVersion !== 1 || !Array.isArray(data.widgets)) throw new Error("组件库版本不受支持。");
  const widgets: WidgetEntry[] = data.widgets;
  const ids = new Set<string>();
  for (const item of widgets) {
    if (!item || typeof item.id !== "string" || ids.has(item.id) || typeof item.enabled !== "boolean"
        || typeof item.pinned !== "boolean" || !Number.isSafeInteger(item.placement) || item.placement < 0
        || !Number.isInteger(item.anchor) || item.anchor < -1 || item.anchor > 8) throw new Error("组件记录损坏。");
    ids.add(item.id);
    if (isBuiltin(item.id) ? item.pack?.kind !== item.id : !key.test(item.id) || isBuiltin(item.pack?.kind)) {
      throw new Error("组件标识有误。");
    }
    item.pack = parseWidget(item.pack);
  }
  return { widgets, revision: hash(raw) };
}

function library(directory: string) {
  const file = path.join(directory, "widget-library.json");
  const enabled = (id: string) => !fs.existsSync(path.join(directory, id + ".disabled"));
  const snapshot = (state: ReturnType<typeof readIndex>) => {
    const widgets = [...state.widgets];
    for (const id of builtins) {
      if (!widgets.some(item => item.id === id)) {
        widgets.push({ id, enabled: true, pinned: false, anchor: -1, placement: 0, pack: newWidget(id) });
      }
    }
    return { revision: state.revision, widgets: widgets.map(item => {
      // Cards fetch square artwork on demand. Searching and pinning do not transfer the library's photos.
      const { photo: _image, ...content } = item.pack.content;
      return { ...item, enabled: isBuiltin(item.id) ? enabled(item.id) : item.enabled, pack: { ...item.pack, content } };
    }) };
  };
  return (input: ApiOperationInput, writing: boolean) => {
    const state = readIndex(file);
    if (!writing) {
      if (input.query.id === undefined) return snapshot(state);
      const found = state.widgets.find(item => item.id === input.query.id);
      if (!found || found.pack.kind !== "photo") throw new Error("找不到这张照片。");
      return { photo: found.pack.content.photo, revision: state.revision };
    }
    const change = input.body as WidgetUpdate;
    if (change.previous !== state.revision) throw new Error("组件库已在其他窗口更新，请刷新后重试。");
    const creating = change.id === undefined;
    const id = change.id ?? "widget-" + randomUUID();
    const index = state.widgets.findIndex(it => it.id === id);
    const existing = state.widgets[index];
    if (!creating && !existing && !isBuiltin(id)) throw new Error("未找到组件，请刷新后重试。");
    if (change.remove) {
      if (!existing || isBuiltin(id) || Object.keys(change).length !== 3) throw new Error("只能移除自己添加的组件。");
      state.widgets.splice(index, 1);
    } else {
      const pack = change.pack !== undefined ? parseWidget(change.pack) : existing?.pack ?? (isBuiltin(id) ? newWidget(id) : null);
      if (!pack || (isBuiltin(id) ? pack.kind !== id || change.enabled !== undefined : isBuiltin(pack.kind))
        || (existing && existing.pack.kind !== pack.kind)) throw new Error("组件类型与目标不匹配。");
      if (change.pack && pack.content.photo) {
        try { verifyIcon({ motion: "none", icon: pack.content.photo }); }
        catch { throw new Error("照片读取失败，请重新选择。"); }
      }
      const entry = {
        id, pack, enabled: change.enabled ?? existing?.enabled ?? false, pinned: change.pinned ?? existing?.pinned ?? false,
        anchor: change.anchor ?? existing?.anchor ?? (creating ? [2, 5, 8, 0, 3, 6, 1, 7, 4][state.widgets.filter(it => !isBuiltin(it.id)).length % 9] : -1),
        placement: (existing?.placement ?? 0) + (change.anchor !== undefined || creating ? 1 : 0)
      };
      if (typeof entry.enabled !== "boolean" || typeof entry.pinned !== "boolean"
        || !Number.isInteger(entry.anchor) || entry.anchor < -1 || entry.anchor > 8) throw new Error("组件设置有误。");
      if (existing) state.widgets[index] = entry;
      else state.widgets.push(entry);
    }
    const raw = JSON.stringify({ schemaVersion: 1, widgets: state.widgets }) + "\n";
    if (Buffer.byteLength(raw) > maximum || state.widgets.length > 256) throw new Error("组件库已满，请先移除不用的组件。");
    input.signal?.throwIfAborted();
    atomicWriteFileSync(file, raw);
    return snapshot({ ...state, revision: hash(raw) });
  };
}

export function createWidgetOperations(context: DesktopControlOperationsContext): ApiOperationDefinition[] {
  const handle = library(path.join(context.rootDir, "data", "desktop"));
  return (["GET", "PUT"] as const).map((method): ApiOperationDefinition => {
    const writing = method === "PUT";
    const description = writing ? "Create or update one desktop widget by revision. Omit id to create a disabled instance. Built-in activation uses its existing endpoint."
      : "Read the desktop widget library and revision. Pass a photo widget id to fetch its image.";
    return { contract: {
      operationId: "manager.desktop.widgets." + (writing ? "write" : "read"), method, description, contractVersion: "1.0.0",
      pathTemplate: route, exposure: "public", transport: "http",
      request: { path: empty, headers: { type: "object" }, query: writing ? empty :
        { type: "object", properties: { id: { type: "string" } }, additionalProperties: false },
        body: !writing ? { kind: "none" } : { kind: "json", maxBytes: WIDGET_LIMIT,
          schema: { type: "object", additionalProperties: false, required: ["previous"], properties: {
            previous: { type: "string", pattern: "^[a-f0-9]{64}$" }, id: { type: "string" },
            enabled: { type: "boolean" }, pinned: { type: "boolean" }, remove: { type: "boolean" },
            anchor: { type: "integer", minimum: 0, maximum: 8 }, pack: { type: "object" }
          } } }
      },
      responses: { "200": { mediaType: "application/json", schema: { type: "object", required: ["code","data"],
        properties: { code: { const: 0 }, data: { type: "object" } } } },
        default: { mediaType: "application/json", schema: { type: "object", required: ["code","message"],
          properties: { code: { const: -1 }, message: { type: "string" } } } } },
      effects: { mode: writing ? "native-settings-write" : "read", description },
      recovery: { strategy: writing ? "inspect-settings-no-automatic-replay" : "repeatable-read", receiptPath: route,
        description: "Fetch the library and match revision and instance before retrying a write." },
      validators: [{ id: "widget-package", description: "Data only. Strict fields, image, instance kind, size, revision and read-only mode." }]
    }, handler(input) {
      if (writing && context.readOnly) return { status: 403, body: { code: -1, message: "Manager is read-only." } };
      try {
        input.signal?.throwIfAborted();
        return { status: 200, body: { code: 0, data: handle(input, writing) } };
      } catch (error) {
        const safe = error instanceof Error && !(error instanceof SyntaxError) && !("code" in error);
        const message = safe ? error.message : "组件库读写失败，请检查磁盘和文件权限。";
        return { status: !safe ? 500 : message.startsWith("组件库已在") ? 409 : 400, body: { code: -1, message } };
      }
    } };
  });
}
