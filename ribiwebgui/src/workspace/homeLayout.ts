import { WEBGUI_TOKEN_SESSION_KEY } from "../webguiAccessToken";
import { validateWallpaperCode } from "../../../src/plugins/io.rabiroute.manager.desktop/src/themePackage";

export const heroKinds = ["courier", "landscape", "theme", "image", "video", "html"] as const;
export type HeroKind = typeof heroKinds[number];
export const homeBlocks = ["banner", "recent", "pending", "devices"] as const;
export type HomeBlock = typeof homeBlocks[number];
export type HomeLayout = {
  type: HeroKind; media?: Blob; code?: string; shade: number; x: number; y: number; zoom: number;
  headline: string; caption: string; action: string; order: HomeBlock[]; hidden: HomeBlock[];
};
export const starterCode = '<style>body{background:linear-gradient(125deg,#b4ecdf,#286aa0)}i{position:absolute;right:13%;top:22%;width:9em;height:9em;border-radius:50%;background:#ffdb90;animation:rise 8s ease-in-out alternate infinite}@keyframes rise{to{transform:translateY(-18%)}}</style><i></i>';
export function defaultHome(): HomeLayout {
  return { type: "courier", x: 50, y: 50, shade: 0, zoom: 100, headline: "", caption: "", action: "",
    order: [...homeBlocks], hidden: [] };
}
export function resetHomeSection(layout: HomeLayout, section: "card" | "modules"): HomeLayout {
  const fresh = defaultHome();
  if (section === "modules") return { ...layout, order: fresh.order, hidden: fresh.hidden };
  return { ...fresh, order: [...layout.order], hidden: [...layout.hidden] };
}
export function lastVisibleBlock(layout: HomeLayout, block: HomeBlock) {
  return !layout.hidden.includes(block) && layout.order.every(id => id === block || layout.hidden.includes(id));
}
export function validateMedia(blob: Blob, type: HeroKind) {
  const video = type === "video";
  const valid = video ? /^(video\/(mp4|webm|ogg))$/ : /^image\/(png|jpeg|gif|webp|avif)$/;
  if (!valid.test(blob.type) || blob.size === 0 || blob.size > (video ? 64 : 16) * 1024 * 1024) {
    throw new Error(video ? "请选择 64 MB 以内的 MP4、WebM 或 Ogg 视频。" : "请选择 16 MB 以内的 JPG、PNG、GIF、WebP 或 AVIF 图片。");
  }
}
export function cleanLayout(value: HomeLayout): HomeLayout {
  if (!value || !heroKinds.includes(value.type)) return defaultHome();
  const bars = (ids: HomeBlock[]) => [...new Set((Array.isArray(ids) ? ids : []).filter(id => homeBlocks.includes(id)))];
  const order = bars(value.order);
  order.push(...homeBlocks.filter(k => !order.includes(k)));
  const hidden = bars(value.hidden);
  if (hidden.length === homeBlocks.length) throw new Error("请至少保留一个首页模块。");
  const number = (v: number, min: number, max: number) => Math.max(min, Math.min(max, Number.isFinite(v) ? v : 50));
  const clean: HomeLayout = {
    type: value.type, x: number(value.x, 0, 100), y: number(value.y, 0, 100), zoom: number(value.zoom, 100, 240),
    shade: number(value.shade, 0, 80), headline: String(value.headline || "").trim().slice(0, 70),
    caption: String(value.caption || "").trim().slice(0, 120), action: String(value.action || "").slice(0, 120),
    order, hidden
  };
  if (value.type === "html") clean.code = validateWallpaperCode(value.code);
  if (value.type === "image" || value.type === "video") {
    if (!(value.media instanceof Blob)) throw new Error("请先选择文件。");
    validateMedia(value.media, value.type);
    clean.media = value.media;
  }
  return clean;
}

// Media stays in this browser. Token-authenticated sessions use a one-way scope, never the token as a key.
async function identity() {
  const base = window.__RABI_MANAGER_API_BASE__ || location.origin;
  const token = sessionStorage.getItem(WEBGUI_TOKEN_SESSION_KEY);
  if (!token) return base;
  if (!crypto.subtle) throw new Error("请通过安全连接保存首页设置。");
  const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token));
  return base + ":" + Array.from(new Uint8Array(hash), b => b.toString(16).padStart(2, "0")).join("");
}
async function access(layout?: HomeLayout): Promise<HomeLayout | undefined> {
  const key = await identity();
  return new Promise((resolve, reject) => {
    const request = indexedDB.open("rabiroute-home", 1);
    request.onerror = () => reject(request.error);
    request.onupgradeneeded = () => request.result.createObjectStore("layout");
    request.onsuccess = () => {
      const db = request.result;
      try {
        const txn = db.transaction("layout", layout ? "readwrite" : "readonly");
        const store = txn.objectStore("layout");
        const op = layout ? store.put(layout, key) : store.get(key);
        txn.onabort = () => reject(txn.error);
        txn.oncomplete = () => {
          try { resolve(layout ?? (op.result === undefined ? undefined : cleanLayout(op.result))); } catch (e) { reject(e); }
        };
      } catch (e) { reject(e); }
      finally { db.close(); }
    };
  });
}
// Only a successful read with no stored record is a fresh layout. A saved default is still a user's choice.
export const readSavedHome = () => access();
export const readHome = async () => (await readSavedHome()) ?? defaultHome();
export async function saveHome(draft: HomeLayout) {
  const layout = cleanLayout(draft);
  await access(layout);
  return layout;
}
