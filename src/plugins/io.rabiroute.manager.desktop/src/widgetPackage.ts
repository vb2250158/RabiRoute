import { parseStartupDesign, themeLink } from "./themePackage.js";

export const WIDGET_FORMAT = "rabiroute-widget-v1";
export const WIDGET_LIMIT = 420_000;
export const WIDGET_CATALOG = "https://raw.githubusercontent.com/vb2250158/RabiRoute/main/widgets/marketplace.json";
export const builtins = ["agent-overlay", "agent-questions", "agent-completion", "agent-delivery"] as const;
export const templates = ["clock", "note", "countdown", "photo"] as const;
export type Builtin = typeof builtins[number];
export type Template = typeof templates[number];
export type WidgetKind = Builtin | Template;
export type WidgetStyle = {
  theme: "follow" | "accent" | "custom";
  accent: string;
  background: string;
  opacity: number;
  radius: number;
};
export type WidgetPack = {
  type: typeof WIDGET_FORMAT;
  kind: WidgetKind;
  name: string;
  version: string;
  author: string;
  style: WidgetStyle;
  /** The archive contains no instance IDs, enabled state, device position, targets, or actions. */
  content: {
    text?: string; date?: string; photo?: string;
    seconds?: boolean; clock12?: boolean;
    title?: boolean; align?: "left" | "center" | "right"; width?: number; size?: number;
    hold?: number; private?: boolean;
  };
};
export type WidgetEntry = { id: string; enabled: boolean; pinned: boolean; anchor: number; placement: number; pack: WidgetPack };
export type WidgetLibrary = { revision: string; widgets: WidgetEntry[] };
export type WidgetUpdate = {
  previous: string; id?: string; pack?: WidgetPack; enabled?: boolean; pinned?: boolean;
  /** Explicit placement changes reset a manual drag. Other edits preserve it. */
  anchor?: number; remove?: boolean;
};

export function isBuiltin(kind: string): kind is Builtin {
  return builtins.some(v => v === kind);
}

export function defaultStyle(): WidgetStyle {
  return { theme: "follow", accent: "#0a8183", background: "#eaf7f6", opacity: 84, radius: 18 };
}

export function newWidget(kind: WidgetKind): WidgetPack {
  const names: Record<WidgetKind, string> = {
    "agent-overlay": "Agent 动态", "agent-questions": "Agent 待答", "agent-completion": "任务完成通知",
    "agent-delivery": "Agent 间投递",
    clock: "桌面时钟", note: "便签", countdown: "纪念日", photo: "相框"
  };
  const style = defaultStyle();
  if (kind === "agent-completion") style.radius = 28;
  const base = { title: true, align: "left", width: 252, size: 16 } as const;
  const content: WidgetPack["content"] =
    kind === "agent-questions" ? {} :
    kind === "agent-overlay" ? { private: false } :
    kind === "agent-completion" || kind === "agent-delivery" ? { private: false, hold: 3 } :
    kind === "clock" ? { ...base, size: 36, seconds: false, clock12: false, title: false, align: "center" } :
    kind === "countdown" ? { ...base, size: 28, date: String(new Date().getFullYear() + 1) + "-01-01" } :
    kind === "photo" ? { ...base, title: false, width: 210, align: "center" } : { ...base, text: "" };
  return { type: WIDGET_FORMAT, kind, name: names[kind], version: "1.0.0", author: "", style, content };
}

function fail(): never { throw new Error("组件格式有误，请检查文件内容和版本。"); }
function object(input: unknown, fields: string[]) {
  if (!input || typeof input !== "object" || Array.isArray(input) || Object.keys(input).some(k => !fields.includes(k))) fail();
  return input as Record<string, unknown>;
}
function word(value: unknown, max: number, paragraph = false) {
  if (typeof value !== "string" || value.length > max || /[\0-\x08\x0b\x0c\x0e-\x1f\x7f\u202a-\u202e\u2066-\u2069]/u.test(value)
      || (!paragraph && /[\r\n\t]/.test(value))) fail();
  return value.trim();
}
function flag(v: unknown) { return typeof v === "boolean" ? v : fail(); }
function integer(v: unknown, min: number, max: number) {
  return typeof v === "number" && Number.isSafeInteger(v) && v >= min && v <= max ? v : fail();
}
function color(v: unknown) { return typeof v === "string" && /^#[a-f\d]{6}$/i.test(v) ? v.toLowerCase() : fail(); }

export function parseWidget(input: unknown): WidgetPack {
  const row = object(input, ["type", "name", "author", "version", "kind", "style", "content"]);
  if (row.type !== WIDGET_FORMAT) throw new Error("请选择 RabiRoute 桌面组件包。");
  const kind = row.kind as WidgetKind;
  if (!isBuiltin(kind) && !templates.includes(kind)) fail();
  const name = word(row.name, 40);
  const author = word(row.author, 60);
  const version = word(row.version, 24);
  if (!name || !/^\d{1,6}\.\d{1,6}\.\d{1,6}$/.test(version)) fail();
  const { theme, accent, background, opacity, radius } = object(row.style, ["theme", "accent", "background", "opacity", "radius"]);
  if (theme !== "follow" && theme !== "custom" && theme !== "accent") fail();
  const style: WidgetStyle = {
    theme, accent: color(accent), background: color(background), opacity: integer(opacity, 50, 100), radius: integer(radius, 0, 32)
  };
  const content: WidgetPack["content"] = {};
  const allowed = Object.keys(newWidget(kind).content);
  if (kind === "photo") allowed.push("photo");
  const c = object(row.content, allowed);
  if (!isBuiltin(kind)) {
    content.width = integer(c.width, 168, 460);
    content.size = integer(c.size, 12, 48);
    content.title = flag(c.title);
    if (c.align !== "left" && c.align !== "center" && c.align !== "right") fail();
    content.align = c.align;
    if (kind === "note") {
      content.text = word(c.text, 600, true);
      if (!content.text) throw new Error("请填写便签内容。");
    } else if (kind === "clock") {
      content.seconds = flag(c.seconds);
      content.clock12 = flag(c.clock12);
    } else if (kind === "countdown") {
      const date = word(c.date, 10);
      if (!/^[1-9]\d{3}-\d\d-\d\d$/.test(date) || !Number.isFinite(Date.parse(date))
        || new Date(date).toISOString().slice(0, 10) !== date) throw new Error("请选择有效日期。");
      content.date = date;
    } else {
      if (!c.photo) throw new Error("请添加一张照片。");
      try { content.photo = parseStartupDesign({ motion: "none", icon: c.photo }).icon; }
      catch { throw new Error("照片读取失败，请重新选择。"); }
    }
  } else {
    if (kind !== "agent-questions") content.private = flag(c.private);
    if (kind === "agent-completion" || kind === "agent-delivery") content.hold = integer(c.hold, 1, 60);
  }
  return { type: WIDGET_FORMAT, kind, name, author, version, style, content };
}

export function parseWidgetText(text: string): WidgetPack {
  if (new TextEncoder().encode(text).length > WIDGET_LIMIT) throw new Error("组件包不能超过 420 KB。");
  let data: unknown;
  try { data = JSON.parse(text); } catch { fail(); }
  return parseWidget(data);
}

export function widgetLink(value: string) {
  try { return themeLink(value); }
  catch { throw new Error("请粘贴公开 GitHub 仓库中的组件 JSON 文件链接。"); }
}
