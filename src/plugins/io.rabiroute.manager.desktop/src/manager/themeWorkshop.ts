import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { crc32, inflateSync } from "node:zlib";
import { atomicWriteFileSync } from "@rabiroute/host-api/shared/filePersistence";
import { normalizeDesktopSettings } from "@rabiroute/host-api/shared/desktopSettingsContract";
import { writeDesktopSettingsPayload } from "@rabiroute/host-api/manager/desktopSettings";
import type { ApiOperationDefinition, ApiOperationInput } from "@rabiroute/host-api/manager/apiOperationContract";
import type { DesktopControlOperationsContext } from "./desktopControlRoutes.js";
import {
  describeTheme, parseStartupDesign, parseThemeText, THEME_DIGEST, THEME_LIMIT, themeLink, themeResourceId,
  type StartupDesign, type ThemeEntry
} from "../themePackage.js";

const libraryPath = "/api/desktop/theme-packages";
const empty = { type: "object", additionalProperties: false } as const;
const hashSchema = { type: "string", pattern: "^[a-f0-9]{64}$" } as const;
const digest = (text: string) => createHash("sha256").update(text).digest("hex");

function checkHash(value: unknown): string {
  if (typeof value !== "string" || !THEME_DIGEST.test(value)) throw new Error("主题校验值有误。");
  return value;
}

// parseStartupDesign already bounds the image and validates chunk boundaries.
// Before persisting a package, check the row data with a fixed decompression limit.
export function verifyIcon(design?: StartupDesign | null) {
  if (!design?.icon) return;
  const png = Buffer.from(design.icon.slice(22), "base64");
  const stride = 1 + 256 * (png[25] === 6 ? 4 : 3);
  const chunks: Buffer[] = [];
  const invalid = new Error("启动图标无效，请重新选择图片。");
  for (let p = 8; p < png.length;) {
    const end = p + 8 + png.readUInt32BE(p);
    if (crc32(png.subarray(p + 4, end)) !== png.readUInt32BE(end)) throw invalid;
    const kind = png.toString("latin1", p + 4, p + 8);
    if (kind === "IDAT") chunks.push(png.subarray(p + 8, end));
    else if (!["IHDR", "IEND", "sRGB", "pHYs", "gAMA", "cHRM"].includes(kind)) throw invalid;
    p = end + 4;
  }
  let decoded: Buffer;
  try { decoded = inflateSync(Buffer.concat(chunks), { maxOutputLength: stride * 256 }); }
  catch { throw invalid; }
  if (decoded.length !== stride * 256) throw invalid;
  for (let i = 0; i < decoded.length; i += stride) if (decoded[i] > 4) throw invalid;
}

function createThemeLibrary(context: DesktopControlOperationsContext) {
  const directory = path.join(context.rootDir, "data", "desktop", "themes");
  const index = path.join(directory, "installed.json");
  const file = (hash: string) => path.join(directory, checkHash(hash) + ".json");
  const list = (): ThemeEntry[] => {
    if (!fs.existsSync(index)) return [];
    const rows: ThemeEntry[] = JSON.parse(fs.readFileSync(index, "utf8"));
    if (!Array.isArray(rows) || rows.some(row => !row || !THEME_DIGEST.test(row.sha256))) throw new Error("主题库目录损坏，请先恢复目录文件。");
    return rows;
  };
  const save = (rows: ThemeEntry[]) => atomicWriteFileSync(index, JSON.stringify(rows, null, 2) + "\n");
  const requireEntry = (rows: ThemeEntry[], hash: string) => {
    const found = rows.find(item => item.sha256 === hash);
    if (!found) throw new Error("该版本未安装，请刷新主题库。");
    return found;
  };
  const content = (row: ThemeEntry) => {
    const filename = file(row.sha256);
    if (!fs.existsSync(filename) || fs.statSync(filename).size !== row.bytes) throw new Error("主题文件有缺失，请重新安装。");
    const text = fs.readFileSync(filename, "utf8");
    if (digest(text) !== row.sha256) throw new Error("主题校验失败，请重新安装。");
    return text;
  };
  // These small, data-only records feed the startup projector. It owns the live
  // file and native icon, so switching palettes and uninstalling a skin stay atomic.
  const designs = path.join(context.rootDir, "data", "desktop", "startup-designs");
  const designFile = (id: string) => {
    if (fs.lstatSync(designs, { throwIfNoEntry: false })?.isSymbolicLink()) throw new Error("启动画面目录不可用。");
    return path.join(designs, digest(id) + ".json");
  };
  const readDesign = (id: string) => {
    const name = designFile(id);
    const stat = fs.lstatSync(name, { throwIfNoEntry: false });
    if (!stat?.isFile() || stat.size > 410_000) return null;
    try {
      const saved = JSON.parse(fs.readFileSync(name, "utf8"));
      if (saved?.schemaVersion !== 1 || saved.themeId !== id || !saved.design) return null;
      return parseStartupDesign(saved.design);
    } catch { return null; }
  };
  const snapshot = () => {
    const personal = readDesign("*");
    return { personal, inherited: readDesign(context.settings.read().webTheme), revision: digest(JSON.stringify(personal)) };
  };
  const saveDesign = (themeId: string, design: StartupDesign | null, palette?: Record<string, string>) => {
    if (!design) { fs.rmSync(designFile(themeId), { force: true }); return; }
    fs.mkdirSync(designs, { recursive: true });
    atomicWriteFileSync(designFile(themeId), JSON.stringify({ schemaVersion: 1, themeId, design, palette }) + "\n");
  };
  return {
    startup() { return snapshot(); },
    customize(input: ApiOperationInput) {
      const { personal, previous } = input.body as { personal: unknown; previous: string };
      const before = snapshot();
      if (checkHash(previous) !== before.revision) throw new Error("启动画面已在其他窗口更改，请重新打开。");
      const design = personal === null ? null : parseStartupDesign(personal);
      verifyIcon(design);
      if (JSON.stringify(design) === JSON.stringify(before.personal)) return before;
      const settings = context.settings.read();
      saveDesign("*", design);
      context.settingsChanged(settings);
      return snapshot();
    },
    read(input: ApiOperationInput) {
      const rows = list();
      const query = input.query;
      if (query.resource !== undefined) {
        const item = rows.find(row => themeResourceId(row.sha256) === query.resource);
        return item ? { entry: item, text: content(item) } : { entry: null };
      }
      if (query.sha256 === undefined) return { themes: rows };
      const item = requireEntry(rows, checkHash(query.sha256));
      return { entry: item, text: content(item) };
    },
    install(input: ApiOperationInput) {
      const { text, sha256, archive } = input.body as { text: string; sha256: string; archive?: string };
      if (typeof text !== "string" || digest(text) !== checkHash(sha256)) throw new Error("主题包 SHA-256 校验失败。");
      const pack = parseThemeText(text);
      verifyIcon(pack.theme.startup);
      const link = archive ? themeLink(archive) : undefined;
      if (link?.sha256 && link.sha256 !== sha256) throw new Error("分享链接与文件不匹配。");
      const entry = describeTheme(pack, sha256, Buffer.byteLength(text), link?.archive);
      const rows = list();
      const existing = rows.find(item => item.themeId === entry.themeId && item.version === entry.version);
      if (existing && existing.sha256 !== sha256) throw new Error("已安装的同版本内容不同，请使用新版本号。");
      if (!existing && (rows.length >= 256 || rows.reduce((sum, item) => sum + item.bytes, entry.bytes) > 256 * 1024 * 1024)) {
        throw new Error("主题库已满，请先移除不用的版本。");
      }
      if (existing?.archive) entry.archive = existing.archive;
      atomicWriteFileSync(file(sha256), text);
      save([...rows.filter(item => item.sha256 !== sha256), entry]);
      return { entry };
    },
    apply(input: ApiOperationInput) {
      const { sha256, palette, previous } = input.body as { sha256: string; palette: object; previous: string };
      const rows = list();
      const entry = requireEntry(rows, checkHash(sha256));
      const pack = parseThemeText(content(entry));
      verifyIcon(pack.theme.startup);
      const before = context.settings.read();
      if (previous !== before.webTheme) throw new Error("当前主题已在其他窗口切换，请刷新后重试。");
      const id = themeResourceId(sha256);
      // The workshop keeps version history in the library, occupying a single native palette slot.
      const slots = new Set(rows.map(row => themeResourceId(row.sha256)));
      const others = before.customThemes.filter(item => !slots.has(item.id));
      if (others.length >= 24) throw new Error("自定义主题已达 24 个，请先腾出一个位置。");
      let name = pack.name;
      for (let n = 2; others.some(item => item.name.toLowerCase() === name.toLowerCase()); ++n) name = pack.name.slice(0, 34) + " · " + n;
      const customThemes = [...others, { ...palette, name, id }];
      const normalized = normalizeDesktopSettings({ ...before, theme: id, webTheme: id, customThemes });
      if (normalized.webTheme !== id || normalized.theme !== id || normalized.customThemes.length !== customThemes.length) {
        throw new Error("主题配色未通过可读性检查，已保留原设置。");
      }
      const paletteColors = normalized.customThemes.find(item => item.id === id)!.colors;
      saveDesign(id, pack.theme.startup ?? { motion: "orbit" }, {
        background: paletteColors.surface, foreground: paletteColors.text, accent: paletteColors.accent
      });
      return writeDesktopSettingsPayload(context.settings, { theme: id, webTheme: id, customThemes: normalized.customThemes }, context.settingsChanged).data;
    },
    remove(input: ApiOperationInput) {
      const hash = checkHash(input.query.sha256);
      const rows = list();
      if (!rows.some(row => row.sha256 === hash)) return { removed: hash };
      const id = themeResourceId(hash);
      const settings = context.settings.read();
      if (settings.webTheme === id || settings.theme === id) throw new Error("请先切换到其他主题，再移除此版本。");
      if (settings.customThemes.some(item => item.id === id)) {
        writeDesktopSettingsPayload(context.settings, { customThemes: settings.customThemes.filter(item => item.id !== id) }, context.settingsChanged);
      }
      save(rows.filter(item => item.sha256 !== hash));
      saveDesign(id, null);
      fs.rmSync(file(hash), { force: true });
      return { removed: hash };
    }
  };
}

export function createThemeOperations(context: DesktopControlOperationsContext): ApiOperationDefinition[] {
  const library = createThemeLibrary(context);
  const operations = [
    ["startup", "GET", "Read personal and inherited startup artwork. Personal settings are not part of a shared theme."],
    ["customize", "PUT", "Replace the local startup override or clear it to follow the selected theme. Requires the current revision."],
    ["read", "GET", "List installed theme versions or read one verified package by sha256 or web resource ID."],
    ["install", "PUT", "Install a verified, data-only theme package without changing the selected theme."],
    ["apply", "POST", "Apply an installed theme using the shared desktop settings owner and expected previous web theme."],
    ["remove", "DELETE", "Remove one inactive theme version by digest. Active versions stay protected."]
  ] as const;
  return operations.map(([action, method, description]): ApiOperationDefinition => {
    const appearance = action === "startup" || action === "customize";
    const reading = action === "read" || action === "startup";
    const endpoint = libraryPath + (action === "apply" ? "/apply" : appearance ? "/startup" : "");
    const handler = (input: ApiOperationInput) => {
      if (!reading && context.readOnly) return { status: 403, body: { code: -1, message: "Manager is read-only." } };
      try {
        input.signal?.throwIfAborted();
        return { status: 200, body: { code: 0, data: library[action](input) } };
      } catch (error) {
        const safe = error instanceof Error && !(error instanceof SyntaxError) && !("code" in error);
        return { status: safe ? 400 : 500, body: { code: -1, message: safe ? error.message : "主题库读写失败，请检查磁盘和文件权限。" } };
      }
    };
    return { contract: {
      operationId: "manager.desktop.theme-packages." + action, contractVersion: "1.0.0", method,
      pathTemplate: endpoint, exposure: "public", transport: "http",
      description,
      request: {
        path: empty, headers: { type: "object" },
        query: action === "read" ? { type: "object", additionalProperties: false, properties: { sha256: hashSchema, resource: { type: "string" } } }
          : action === "remove" ? { type: "object", required: ["sha256"], additionalProperties: false, properties: { sha256: hashSchema } } : empty,
        body: action === "install" ? { kind: "json", maxBytes: THEME_LIMIT + 512 * 1024,
          schema: { type: "object", additionalProperties: false, required: ["sha256", "text"],
            properties: { sha256: hashSchema, text: { type: "string" }, archive: { type: "string" } } } }
          : action === "customize" ? { kind: "json", maxBytes: 410000,
            schema: { type: "object", additionalProperties: false, required: ["personal", "previous"],
              properties: { previous: hashSchema, personal: { anyOf: [{ type: "null" }, { type: "object", additionalProperties: false,
                required: ["motion"], properties: { motion: { enum: ["orbit", "aurora", "breathe", "none"] }, icon: { type: "string" } } }] } } } }
          : action === "apply" ? { kind: "json", maxBytes: 8192,
            schema: { type: "object", additionalProperties: false, required: ["sha256", "palette", "previous"],
              properties: { sha256: hashSchema, palette: { type: "object", required: ["colors", "styles", "baseTheme"],
                properties: { colors: { type: "object" }, styles: { type: "object" }, baseTheme: { enum: ["dark", "light"] } } },
                previous: { type: "string" } } } }
          : { kind: "none" }
      },
      responses: {
        "200": { mediaType: "application/json", schema: { type: "object", required: ["code", "data"], properties: { code: { const: 0 }, data: { type: "object" } } } },
        default: { mediaType: "application/json", schema: { type: "object", required: ["code", "message"], properties: { code: { const: -1 }, message: { type: "string" } } } }
      },
      effects: { mode: reading ? "read" : "native-settings-write", description },
      recovery: { strategy: reading ? "repeatable-read" : "inspect-settings-no-automatic-replay",
        receiptPath: action === "apply" ? "/api/desktop/settings" : appearance ? endpoint : libraryPath,
        description: "Read the original digest and desktop selection before retrying any uncertain write." },
      validators: [{ id: "desktop-theme-package", description: "SHA-256, package format, bounded media and version identity. Native settings normalization and read-only mode remain authoritative." }]
    }, handler };
  });
}
