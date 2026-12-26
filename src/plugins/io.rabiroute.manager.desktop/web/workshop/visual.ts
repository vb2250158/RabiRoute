import { cloneBuiltinInterfaceTheme, interfaceThemeContrastFailures, type CustomInterfaceTheme } from "@shared/interfaceThemeContract";
import { themeResourceId, type ThemeData, type ThemePack } from "../../src/themePackage";

// Sample screenshot pixels stay fixed so switching app themes doesn't change the contrast test.
export const screenshotTextPreview = {
  samples: [
    { kind: "light", background: "#ffffff", color: "#142637" },
    { kind: "dark", background: "#142637", color: "#ffffff" },
    { kind: "busy", background: "#edf1f5", color: "#476176" }
  ],
  shadow: "0 1px 2px #08141c99"
} as const;

const rgb = (hex: string) => [1, 3, 5].map(n => parseInt(hex.slice(n, n + 2), 16));
const toHex = (rgb: number[]) => "#" + rgb.map(v => Math.round(Math.min(255, Math.max(0, v))).toString(16).padStart(2, "0")).join("");
function mix(a: string, b: string, amount: number) {
  const second = rgb(b);
  return toHex(rgb(a).map((v, i) => v * (1 - amount) + second[i] * amount));
}

export function nativeTheme(pack: ThemePack, hash: string, preferDark: boolean): CustomInterfaceTheme {
  const d = pack.theme;
  const dark = d.mode === "dark" || (d.mode === "auto" && preferDark);
  const base = cloneBuiltinInterfaceTheme(dark ? "dark" : "light");
  if (d.native) {
    Object.assign(base.colors, d.native.colors);
    Object.assign(base.styles, d.native.styles);
    if (interfaceThemeContrastFailures(base).length) throw new Error("自定义配色对比度不足。");
    return { ...base, id: themeResourceId(hash), name: pack.name };
  }
  const c = base.colors;
  const seed = d.auto === false && d.manual ? d.manual : d.colors[0];
  const weight = [.54, .82, 1][d.strength ?? 1];
  const ink = dark ? "#ffffff" : "#000000";
  const canvas = dark ? "#000000" : "#ffffff";
  for (const key of ["pageCanvas", "canvas", "surface", "input", "subtle"] as const) {
    const amount = key === "surface" || key === "input" ? .045 : .11;
    c[key] = mix(c[key], d.paper ?? seed, amount * weight);
  }
  for (const key of ["border", "borderStrong", "switchTrack"] as const) c[key] = mix(c[key], seed, .3 * weight);
  c.accent = mix(c.accent, seed, weight);
  c.accentStrong = mix(c.accentStrong, seed, weight);
  base.styles.glassOpacity = d.opacity ?? 88;
  base.styles.cornerRadius = 12;
  // Use the same contrast tests as the native settings store, including raised and tonal surfaces.
  for (let i = 0; i < 14; i++) {
    const failures = interfaceThemeContrastFailures(base);
    if (!failures.length) return { ...base, id: themeResourceId(hash), name: pack.name };
    const keys = new Set(failures.map(failure => failure.foreground));
    for (const key of ["text", "heading", "accentStrong", "muted"] as const) if (keys.has(key)) c[key] = mix(c[key], ink, .14);
    if (failures.some(f => f.kind !== "text")) {
      for (const key of ["pageCanvas", "canvas", "surface", "input", "subtle"] as const) c[key] = mix(c[key], canvas, .12);
    }
  }
  throw new Error("配色对比度不足，请尝试更浅或更深的主题色。");
}

export function wallpaperDocument(d: ThemeData, freeze = false): string {
  const pause = freeze || !d.motion ? "*,*::before,*::after{animation-play-state:paused!important}" : "";
  return '<!doctype html><meta charset="UTF-8"><meta http-equiv="Content-Security-Policy" content="default-src \'none\'; style-src \'unsafe-inline\'; base-uri \'none\'; form-action \'none\'; connect-src \'none\'"><style>html,body{margin:0;height:100%;overflow:hidden}*{box-sizing:border-box}@media(prefers-reduced-motion:reduce){*,*::before,*::after{animation-play-state:paused!important}}</style>' +
    d.code + "<style>" + pause + "</style>";
}

export function wallpaperStyle(d: ThemeData) {
  return {
    objectPosition: ((d.x ?? .5) * 100) + "% " + ((d.y ?? .5) * 100) + "%",
    transformOrigin: ((d.x ?? .5) * 100) + "% " + ((d.y ?? .5) * 100) + "%",
    transform: "scale(" + (d.zoom ?? 1) * (1 + (d.blur ?? 0) * .006) + ")",
    filter: "blur(" + (d.blur ?? 0) + "px) brightness(" + (100 - (d.shade ?? 8)) + "%) saturate(" + (d.sat ?? 100) + "%)"
  };
}

export function rankColors(pixels: Uint8ClampedArray): string[] {
  const bins = new Map<number, number[]>();
  for (let n = 0; n + 3 < pixels.length; n += 4) {
    const r = pixels[n], g = pixels[n + 1], b = pixels[n + 2];
    if (pixels[n + 3] < 96) continue;
    const key = (r >> 5) * 64 + (g >> 5) * 8 + (b >> 5);
    const hit = bins.get(key) ?? [0, 0, 0, 0];
    hit[0]++; hit[1] += r; hit[2] += g; hit[3] += b;
    bins.set(key, hit);
  }
  const ranked = [...bins.values()].map(([count, r, g, b]) => {
    const values = [r / count, g / count, b / count];
    const range = Math.max(...values) - Math.min(...values);
    return { values, score: Math.pow(count, .5) * (.1 + range / 120) };
  }).sort((a, b) => b.score - a.score);
  const palette: number[][] = [];
  for (const { values } of ranked) {
    if (palette.every(c => Math.hypot(...c.map((v, i) => v - values[i])) > 48)) palette.push(values);
    if (palette.length === 5) break;
  }
  return palette.map(toHex);
}

export async function sampleImage(source: string, d: ThemeData) {
  const image = new Image();
  image.src = source;
  await image.decode();
  const { naturalWidth: w, naturalHeight: h } = image;
  if (w * h > 60000000 || !w || !h) throw new Error("请选择 6000 万像素以内的有效图片。");
  const sample = document.createElement("canvas");
  sample.width = 96; sample.height = 54;
  const scale = Math.max(96 / w, 54 / h) * (d.zoom ?? 1);
  const context = sample.getContext("2d", { willReadFrequently: true })!;
  context.drawImage(image, (96 - w * scale) * (d.x ?? .5), (54 - h * scale) * (d.y ?? .5), w * scale, h * scale);
  return rankColors(context.getImageData(0, 0, 96, 54).data);
}

export function sampleCode(code: string): string[] {
  const colors: string[] = [];
  for (const match of code.matchAll(/#([a-f\d]{6}|[a-f\d]{3})(?![a-f\d])/gi)) {
    const value = "#" + (match[1].length === 3 ? match[1].split("").map(d => d + d).join("") : match[1]).toLowerCase();
    if (!colors.includes(value)) colors.push(value);
  }
  return colors.sort((a, b) => {
    const spread = (c: string) => Math.max(...rgb(c)) - Math.min(...rgb(c));
    return spread(b) - spread(a);
  }).slice(0, 5);
}
