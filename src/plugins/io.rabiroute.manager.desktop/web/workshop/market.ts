import { sha256 as sha256Bytes } from "@noble/hashes/sha256";
import {
  THEME_INDEX, THEME_LIMIT, compareThemeVersion, describeTheme, parseThemeIndex, parseThemeText, themeLink,
  type ThemeEntry, type ThemePack, type StartupDesign
} from "../../src/themePackage";
export * from "../../src/themePackage";

export type VerifiedTheme = { entry: ThemeEntry; pack: ThemePack; text: string };
export type StartupSettings = { personal: StartupDesign | null; inherited: StartupDesign | null; revision: string };
export type ThemeLibrary = {
  startup?(): Promise<StartupSettings>;
  customize?(personal: StartupDesign | null, previous: string): Promise<StartupSettings>;
  list(): Promise<ThemeEntry[]>;
  read(entry: ThemeEntry): Promise<VerifiedTheme>;
  install(file: VerifiedTheme): Promise<void>;
  remove(entry: ThemeEntry): Promise<void>;
  apply(file: VerifiedTheme): Promise<void>;
  reset(): Promise<void>;
  current(): string;
  draft(): Promise<ThemePack | null>;
};

export async function download(url: string, limit: number, signal?: AbortSignal): Promise<string> {
  const abort = new AbortController();
  const cancel = () => abort.abort();
  if (signal?.aborted) cancel();
  signal?.addEventListener("abort", cancel, { once: true });
  const timeout = setTimeout(cancel, 18000);
  try {
    const response = await fetch(themeLink(url).archive, {
      credentials: "omit", referrerPolicy: "no-referrer", redirect: "error", signal: abort.signal, cache: "no-store"
    });
    if (!response.ok || !response.body) throw new Error("GitHub HTTP " + response.status);
    const reader = response.body.getReader();
    const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
    let text = "", size = 0;
    for (;;) {
      const result = await reader.read();
      if (result.done) break;
      size += result.value.byteLength;
      if (size > limit) {
        await reader.cancel();
        throw new Error("下载文件过大，请选择较小的文件。");
      }
      text += decoder.decode(result.value, { stream: true });
    }
    return text + decoder.decode();
  } finally {
    clearTimeout(timeout);
    signal?.removeEventListener("abort", cancel);
  }
}

export async function readThemeIndex(signal?: AbortSignal): Promise<ThemeEntry[]> {
  return parseThemeIndex(JSON.parse(await download(THEME_INDEX, 1024 * 1024, signal)));
}

export async function verifyTheme(text: string, expected?: Partial<ThemeEntry>): Promise<VerifiedTheme> {
  const bytes = new TextEncoder().encode(text);
  if (bytes.length > THEME_LIMIT) throw new Error("主题包不能超过 12 MB。");
  const sha256 = Array.from(sha256Bytes(bytes), v => v.toString(16).padStart(2, "0")).join("");
  if ((expected?.sha256 && expected.sha256 !== sha256) || (expected?.bytes && bytes.length !== expected.bytes)) {
    throw new Error("文件与 SHA-256 校验值不匹配，已停止安装。");
  }
  const pack = parseThemeText(text);
  const entry = describeTheme(pack, sha256, bytes.length, expected?.archive ? themeLink(expected.archive).archive : undefined);
  for (const key of ["themeId", "version", "name", "author", "source", "mode", "description", "colors"] as const) {
    if (expected?.[key] !== undefined && JSON.stringify(expected[key]) !== JSON.stringify(entry[key])) {
      throw new Error("主题内容和目录信息不一致，已停止安装。");
    }
  }
  return { entry, text, pack };
}

export async function downloadTheme(from: string | ThemeEntry, signal?: AbortSignal): Promise<VerifiedTheme> {
  const expected = typeof from === "string" ? themeLink(from) : from;
  if (!expected.archive) throw new Error("主题缺少 GitHub 文件链接。");
  return verifyTheme(await download(expected.archive, THEME_LIMIT, signal), expected);
}

export function marketRows(catalog: ThemeEntry[], installed: ThemeEntry[]) {
  const latest = new Map<string, ThemeEntry>();
  for (const e of catalog) {
    const prev = latest.get(e.themeId);
    if (!prev || compareThemeVersion(e.version, prev.version) > 0) latest.set(e.themeId, e);
  }
  const local = (e: ThemeEntry) => installed.filter(i => i.themeId === e.themeId);
  return [...latest.values()].map(entry => ({
    entry, installed: local(entry).some(i => i.sha256 === entry.sha256),
    update: local(entry).length > 0 && local(entry).every(i => compareThemeVersion(i.version, entry.version) < 0)
  }));
}

export function downloadFile(file: VerifiedTheme): void {
  const link = document.createElement("a");
  link.href = URL.createObjectURL(new Blob([file.text], { type: "application/json" }));
  link.download = file.entry.themeId + "-" + file.entry.version + ".json";
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 30000);
}

export function shareUrl(entry: ThemeEntry): string {
  return entry.archive ? themeLink(entry.archive).archive + "#sha256=" + entry.sha256 : "";
}
