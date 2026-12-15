/** Portable, data-only packages. This module is shared by the Manager, WebGUI and offline preview. */
export const THEME_INDEX = "https://raw.githubusercontent.com/vb2250158/RabiRoute/main/themes/marketplace.json";
export const THEME_LIMIT = 12 * 1024 * 1024;
export const THEME_FORMAT = "rabiroute-theme-v1";
export const THEME_DIGEST = /^[0-9a-f]{64}$/;
export const WORKSHOP_PREFIX = "custom:workshop-";
const slug = /^[a-z0-9][a-z0-9-]{1,31}(?:\.[a-z0-9][a-z0-9-]{0,31}){1,4}$/;
const semver = /^(?:0|[1-9]\d{0,5})(?:\.(?:0|[1-9]\d{0,5})){2}$/;
const hex = /^#[0-9a-fA-F]{6}$/;
const ranges = {
  x: [0, 1], y: [0, 1], zoom: [1, 4], blur: [0, 26], shade: [0, 75],
  sat: [0, 175], opacity: [70, 100], strength: [0, 2], contrast: [0, 100],
  size: [12, 18], codeSize: [11, 18], width: [0, 100], face: [0, 6], codeFace: [0, 6]
} as const;

export type StartupDesign = {
  motion: "orbit" | "aurora" | "breathe" | "none";
  icon?: string;
};

// Portable startup art contains a normalized, square PNG. Never accept a file path or a URL.
export function parseStartupDesign(value: unknown): StartupDesign {
  const row = object(value);
  const { motion, icon } = row;
  if (motion !== "orbit" && motion !== "aurora" && motion !== "breathe" && motion !== "none") {
    throw new Error("请选择支持的启动特效。");
  }
  if (icon === undefined) return { motion };
  if (typeof icon !== "string" || icon.length > 400_000 || !/^data:image\/png;base64,iVBORw0KGgoAAAANSUhEUgAAAQAAAAEA[A-Za-z0-9+/]+={0,2}$/.test(icon)) {
    throw new Error("启动图标无效，请重新选择图片。");
  }
  let bytes: string;
  try { bytes = atob(icon.slice(22)); } catch { throw new Error("启动图标无效，请重新选择图片。"); }
  const header = new DataView(Uint8Array.from(bytes, c => c.charCodeAt(0)).buffer);
  let data = false;
  for (let i = 8; i + 12 <= bytes.length;) {
    const length = header.getUint32(i);
    const kind = bytes.slice(i + 4, i + 8);
    const end = i + length + 12;
    if (end > bytes.length || ["acTL", "fcTL", "fdAT"].includes(kind) || (i > 8 && kind === "IHDR")) break;
    if (i === 8 && (length !== 13 || header.getUint8(24) !== 8 || ![2, 6].includes(header.getUint8(25))
      || header.getUint16(26) !== 0 || header.getUint8(28) !== 0)) break;
    if (kind === "IDAT" && length > 0) data = true;
    if (kind === "IEND") {
      if (data && !length && end === bytes.length) return { motion, icon };
      break;
    }
    i = end;
  }
  throw new Error("启动图标无效，请重新选择图片。");
}

export type ThemeData = {
  startup?: StartupDesign;
  source: "off" | "image" | "html";
  mode: "dark" | "light" | "auto";
  colors: string[];
  manual?: string;
  auto?: boolean;
  motion?: boolean;
  scope?: "all" | "chat" | "home" | "color";
  paper?: string;
  image?: string;
  code?: string;
  native?: {
    colors: Record<string, string>;
    styles: { cornerRadius: number; shadow: "none" | "soft" | "strong"; glassOpacity: number };
  };
} & Partial<Record<keyof typeof ranges, number>>;
export type ThemeIdentity = {
  themeId: string; version: string; name: string; author: string; description: string;
};
export type ThemePack = ThemeIdentity & { type: typeof THEME_FORMAT; theme: ThemeData };
export type ThemeEntry = ThemeIdentity & Pick<ThemeData, "source" | "mode" | "colors"> & {
  sha256: string; bytes: number; archive?: string;
};

export function themeResourceId(hash: string): `custom:${string}` {
  if (!THEME_DIGEST.test(hash)) throw new Error("主题校验值有误。");
  return `${WORKSHOP_PREFIX}${hash.slice(0, 48)}`;
}

function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("主题文件格式不正确。");
  return value as Record<string, unknown>;
}

function line(value: unknown, max: number, empty = false): string {
  if (typeof value !== "string" || value.length > max || (!empty && !value.trim())
    || /[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/.test(value)) throw new Error("请检查主题名称、作者和简介。");
  return value.trim();
}

function identity(row: Record<string, unknown>): ThemeIdentity {
  const themeId = line(row.themeId, 100);
  const version = line(row.version, 20);
  if (!slug.test(themeId)) throw new Error("主题 ID 请用小写英文和点号，如 lin.morning。");
  if (!semver.test(version)) throw new Error("版本号请用 1.0.0 这样的格式。");
  return { themeId, version, name: line(row.name, 40), author: line(row.author, 60), description: line(row.description ?? "", 200, true) };
}

function appearance(row: Record<string, unknown>): Pick<ThemeData, "source" | "mode" | "colors"> {
  const { source, mode, colors } = row;
  if (source !== "off" && source !== "image" && source !== "html") throw new Error("请选择图片、HTML 或纯色主题。");
  if (mode !== "light" && mode !== "dark" && mode !== "auto") throw new Error("请检查主题明暗模式。");
  if (!Array.isArray(colors) || !colors.length || colors.length > 10
    || !colors.every(color => typeof color === "string" && hex.test(color))) throw new Error("主题配色有误。");
  return { source, mode, colors: [...colors] };
}

export function validateWallpaperCode(code: unknown): string {
  // Independent of the renderer. No scripts, navigations, imports, event handlers or remote resources.
  if (typeof code === "string") {
    code = code.replace(/<!doctype\s+html\s*>/gi, "")
      .replace(/<\/?(?:html|body|head)(?:\s+lang=["'][\w-]+["'])?\s*>/gi, "")
      .replace(/<meta\s+charset=["']?utf-8["']?\s*\/?>/gi, "")
      .replace(/<title>[^<>]*<\/title>/gi, "");
  }
  if (typeof code !== "string" || !code.trim() || new TextEncoder().encode(code).length > 96 * 1024
    || /<(?!\/?(?:style|div|span|i|b|p|em|strong|section|main|header|footer|small|br|h[1-6])(?:[\s/>]))|[\s/]on[a-z]+\s*=|(?:url|image-set|expression)\s*\(|@import|javascript:|\\|[\u0000-\u0008]/i.test(code)) {
    throw new Error("背景只支持 96 KB 以内的静态 HTML 和 CSS 动画，请移除脚本、链接和外部资源。");
  }
  return code;
}

export function parseThemePack(value: unknown): ThemePack {
  const row = object(value);
  if (row.type !== THEME_FORMAT) throw new Error("请选择 RabiRoute 主题包。");
  const raw = object(row.theme);
  const theme: ThemeData = appearance(raw);
  if (raw.startup !== undefined) theme.startup = parseStartupDesign(raw.startup);
  if (theme.source === "image") {
    if (typeof raw.image !== "string" || raw.image.length > THEME_LIMIT
      || !/^data:image\/(?:png|jpeg|webp|gif|avif|apng);base64,[A-Za-z0-9+/]+={0,2}$/.test(raw.image)) {
      throw new Error("请选择完整的 PNG、JPEG、WebP、GIF 或 AVIF 图片。");
    }
    theme.image = raw.image;
  }
  if (theme.source === "html") theme.code = validateWallpaperCode(raw.code);
  if (raw.native) {
    const native = object(raw.native);
    const colors = object(native.colors);
    const styles = object(native.styles);
    const keys = ["pageCanvas", "canvas", "surface", "subtle", "input", "border", "borderStrong", "text", "heading", "muted",
      "accent", "accentStrong", "success", "warning", "error", "info", "switchTrack", "switchThumb"];
    const { cornerRadius, glassOpacity, shadow } = styles;
    if (!keys.every(k => typeof colors[k] === "string" && hex.test(colors[k] as string))
      || typeof cornerRadius !== "number" || cornerRadius < 0 || cornerRadius > 24
      || typeof glassOpacity !== "number" || glassOpacity < 70 || glassOpacity > 100
      || (shadow !== "none" && shadow !== "soft" && shadow !== "strong")) throw new Error("请检查自定义配色和样式。");
    theme.native = { colors: Object.fromEntries(keys.map(key => [key, colors[key] as string])),
      styles: { cornerRadius, glassOpacity, shadow } };
  }
  if (typeof raw.auto === "boolean") theme.auto = raw.auto;
  if (typeof raw.motion === "boolean") theme.motion = raw.motion;
  for (const key of ["manual", "paper"] as const) {
    const color = raw[key];
    if (typeof color === "string" && hex.test(color)) theme[key] = color;
  }
  if (raw.scope === "all" || raw.scope === "chat" || raw.scope === "home" || raw.scope === "color") theme.scope = raw.scope;
  for (const key of Object.keys(ranges) as (keyof typeof ranges)[]) {
    const n = raw[key];
    if (n == null) continue;
    const [min, max] = ranges[key];
    if (typeof n !== "number" || !Number.isFinite(n) || n < min || n > max) throw new Error("主题参数超出范围。");
    theme[key] = key === "x" || key === "y" || key === "zoom" ? n : Math.round(n);
  }
  return { type: THEME_FORMAT, ...identity(row), theme };
}

export function parseThemeText(text: string): ThemePack {
  if (typeof text !== "string" || new TextEncoder().encode(text).length > THEME_LIMIT) throw new Error("主题包不能超过 12 MB。");
  let parsed: unknown;
  try { parsed = JSON.parse(text); } catch { throw new Error("无法读取主题 JSON 文件。"); }
  return parseThemePack(parsed);
}

export function describeTheme(pack: ThemePack, sha256: string, bytes: number, archive?: string): ThemeEntry {
  return { ...identity(pack), ...appearance(pack.theme), sha256, bytes, ...(archive ? { archive } : {}) };
}

export function compareThemeVersion(left: string, right: string): number {
  const a = left.split(".").map(Number);
  const b = right.split(".").map(Number);
  return a[0] - b[0] || a[1] - b[1] || a[2] - b[2];
}

/** Normalize file links, never forward credentials or arbitrary query parameters. */
export function themeLink(value: string): { archive: string; sha256?: string } {
  const bad = () => new Error("请粘贴公开 GitHub 仓库中的主题 JSON 文件链接。");
  let url: URL;
  try { url = new URL(value.trim()); } catch { throw bad(); }
  if (url.protocol !== "https:" || url.username || url.password || url.port
    || (url.search && url.search !== "?raw=true") || !url.pathname.endsWith(".json")
    || !["github.com", "raw.githubusercontent.com"].includes(url.hostname)) throw bad();
  const parts = url.pathname.slice(1).split("/");
  if (url.hostname === "github.com") {
    if (parts[2] !== "blob" && parts[2] !== "raw") throw bad();
    parts.splice(2, 1);
  }
  if (parts.length < 4 || !parts.slice(0, 2).every(part => /^[\w.-]+$/.test(part)) ||
    parts.some(part => !part || /%2f|%5c/i.test(part)) || url.href.length > 1200) throw bad();
  const archive = "https://raw.githubusercontent.com/" + parts.join("/");
  if (!url.hash) return { archive };
  if (!/^#sha256=[a-f0-9]{64}$/.test(url.hash)) throw new Error("分享链接中的校验值有误。");
  return { archive, sha256: url.hash.slice(8) };
}

export function parseThemeIndex(value: unknown): ThemeEntry[] {
  const root = object(value);
  if (root.schemaVersion !== 1 || !Array.isArray(root.themes) || root.themes.length > 500) throw new Error("暂不支持这个主题目录版本。");
  const unique = new Map<string, ThemeEntry>();
  for (const item of root.themes) {
    const row = object(item);
    if (typeof row.archive !== "string" || typeof row.sha256 !== "string" || !THEME_DIGEST.test(row.sha256)
      || !Number.isSafeInteger(row.bytes) || Number(row.bytes) <= 0 || Number(row.bytes) > THEME_LIMIT) throw new Error("主题目录缺少文件信息。");
    const { archive, sha256 } = themeLink(row.archive);
    if (sha256 && sha256 !== row.sha256) throw new Error("目录与链接的校验值不一致。");
    const entry = { ...identity(row), ...appearance(row), archive, sha256: row.sha256, bytes: Number(row.bytes) };
    const key = entry.themeId + "@" + entry.version;
    if (unique.has(key) && unique.get(key)?.sha256 !== entry.sha256) throw new Error("目录中有同版本的不同主题包。");
    unique.set(key, entry);
  }
  return [...unique.values()];
}
