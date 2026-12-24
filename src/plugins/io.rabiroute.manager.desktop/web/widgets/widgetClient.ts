import { sha256 } from "@noble/hashes/sha256";
import { download } from "../workshop/market";
import {
  WIDGET_CATALOG, WIDGET_LIMIT, parseWidget, parseWidgetText, widgetLink, newWidget, isBuiltin, templates,
  type WidgetPack, type WidgetEntry, type WidgetKind, type WidgetLibrary, type WidgetUpdate, type Builtin
} from "../../src/widgetPackage";
export * from "../../src/widgetPackage";

export const kindDetails: Record<WidgetKind, { icon: string; note: string }> = {
  "agent-overlay": { icon: "mdi-waveform", note: "查看各设备的会话进度，点击波形展开列表。" },
  "agent-questions": { icon: "mdi-comment-question-outline", note: "直接在提问窗口选择或输入回答。" },
  "agent-completion": { icon: "mdi-check-circle-outline", note: "在任务结束时提醒你，点击继续处理。" },
  "agent-delivery": { icon: "mdi-email-fast-outline", note: "查看 Agent 之间的投递内容和两端任务，点击打开接收方会话。" },
  clock: { icon: "mdi-clock-outline", note: "显示本机时间与日期。" },
  countdown: { icon: "mdi-calendar-heart-outline", note: "记录距离某一天还有多久，或已经过去多久。" },
  note: { icon: "mdi-note-text-outline", note: "把一段文字留在桌面，随时查看。" },
  photo: { icon: "mdi-image-outline", note: "选择一张图片，裁成方形放在桌面。" }
};
export type WidgetBehavior = { enabled: boolean; clickAction?: "open" | "compose"; completedRetentionSeconds?: number };
export type WidgetClient = {
  read(): Promise<WidgetLibrary>;
  change(update: WidgetUpdate): Promise<WidgetLibrary>;
  photo(id: string): Promise<{ photo: string; revision: string }>;
  behavior(id: Builtin, update?: WidgetBehavior): Promise<WidgetBehavior>;
};
export type WidgetListing = Pick<WidgetPack, "name" | "author" | "version" | "kind"> & {
  archive: string; sha256: string; bytes: number;
};
export type EditorInput = { pack: WidgetPack; item?: WidgetEntry; imported?: boolean; behavior?: WidgetBehavior };

async function request<T>(path: string, payload?: object): Promise<T> {
  const response = await fetch("/api/desktop/" + path, {
    cache: "no-store",
    ...(payload ? { method: "PUT", body: JSON.stringify(payload), headers: { "content-type": "application/json" } } : {})
  });
  const body = await response.json();
  if (!response.ok || body.code !== 0 || !body.data) throw new Error(body.message || "HTTP " + response.status);
  return body.data as T;
}
export const desktopWidgets: WidgetClient = {
  read: () => request<WidgetLibrary>("widgets"),
  change: update => request<WidgetLibrary>("widgets", update),
  photo: id => request("widgets?id=" + encodeURIComponent(id)),
  behavior: (id, update) => request<WidgetBehavior>(id, update)
};

export function widgetDigest(text: string) {
  return Array.from(sha256(new TextEncoder().encode(text)), b => b.toString(16).padStart(2, "0")).join("");
}
export function widgetFile(value: WidgetPack) {
  const pack = parseWidget(value);
  const text = JSON.stringify(pack, null, 2) + "\n";
  const filename = "rabi-" + pack.kind + "-" + pack.version + ".json";
  return { text, filename, hash: widgetDigest(text) };
}
export function saveWidget(value: WidgetPack) {
  const file = widgetFile(value);
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([file.text], { type: "application/json" }));
  a.download = file.filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 30_000);
}

export async function widgetIndex(signal?: AbortSignal): Promise<WidgetListing[]> {
  const data = JSON.parse(await download(WIDGET_CATALOG, 512 * 1024, signal));
  if (!data || data.schemaVersion !== 1 || !Array.isArray(data.widgets) || data.widgets.length > 500) throw new Error("不支持这个组件目录。");
  return data.widgets.map((item: WidgetListing) => {
    if (!item || typeof item.name !== "string" || item.name.length > 40 || typeof item.author !== "string" || item.author.length > 60 ||
        (!isBuiltin(item.kind) && !templates.some(type => type === item.kind)) || !/^\d{1,6}\.\d{1,6}\.\d{1,6}$/.test(item.version)
        || !Number.isInteger(item.bytes) || item.bytes < 1 || item.bytes > WIDGET_LIMIT || !/^[a-f0-9]{64}$/.test(item.sha256)) {
      throw new Error("组件目录缺少文件信息。");
    }
    const link = widgetLink(item.archive);
    if (link.sha256 && link.sha256 !== item.sha256) throw new Error("组件目录校验失败。");
    return { ...item, archive: link.archive };
  });
}

export async function downloadWidget(from: string | WidgetListing, signal?: AbortSignal) {
  const link = typeof from === "string" ? widgetLink(from) : from;
  const text = await download(link.archive, WIDGET_LIMIT, signal);
  const hash = widgetDigest(text);
  if (link.sha256 && link.sha256 !== hash) throw new Error("文件与 SHA-256 校验值不匹配，已停止安装。");
  const pack = parseWidgetText(text);
  if (typeof from !== "string" && (new TextEncoder().encode(text).length !== from.bytes ||
    (["kind", "name", "author", "version"] as const).some(k => pack[k] !== from[k]))) throw new Error("组件目录校验失败。");
  return { pack, hash };
}

export function widgetName(pack: WidgetPack, t: (key: string) => string) {
  return pack.name === newWidget(pack.kind).name ? t(pack.name) : pack.name;
}

export function filterWidgets(items: WidgetEntry[], filter: string, query: string, t: (key: string) => string) {
  const q = query.trim().toLocaleLowerCase();
  return items.filter(({ pack, enabled, pinned }) =>
    (filter === "all" || (filter === "enabled" && enabled) || (filter === "pinned" && pinned)
      || (filter === "custom" && !isBuiltin(pack.kind)) || filter === pack.kind)
    && [pack.name, widgetName(pack, t), t(newWidget(pack.kind).name), pack.author, pack.kind, t(kindDetails[pack.kind].note)]
      .some(s => s.toLocaleLowerCase().includes(q)))
    .sort((a, b) => Number(b.pinned) - Number(a.pinned) || Number(isBuiltin(b.id)) - Number(isBuiltin(a.id)));
}

export async function readPhoto(file: File): Promise<string> {
  if (!/^image\/(png|jpeg|webp)$/.test(file.type) || file.size > 16 * 1024 * 1024) throw new Error("请选择 16 MB 以内的 PNG、JPG 或 WebP 图片。");
  const source = await createImageBitmap(file);
  try {
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 256;
    const size = Math.min(source.width, source.height);
    const context = canvas.getContext("2d");
    if (!context || size < 1) throw new Error("照片读取失败，请重新选择。");
    context.drawImage(source, (source.width - size) / 2, (source.height - size) / 2, size, size, 0, 0, 256, 256);
    return canvas.toDataURL("image/png");
  } finally { source.close(); }
}
