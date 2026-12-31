import { WEBGUI_TOKEN_SESSION_KEY } from "./webguiAccessToken";

const sessionKey = "rabiroute:read-previews:v1";
export const focusedPlanSessionPrefix = "rabi:focused-plans:";
const persistentKey = "rabiroute:persistent-read-previews:v1";
const retentionMs = 24 * 60 * 60 * 1000;
const maxEntryChars = 120_000;
const maxTotalChars = 600_000;
const maxEntries = 32;

type Entry = { key: string; at: number; json: string };
type StorageKind = "sessionStorage" | "localStorage";
type PreviewKey = readonly (string | number)[];

function keyFor(parts: PreviewKey): string {
  return JSON.stringify([window.__RABI_MANAGER_API_BASE__ || "", ...parts]);
}

function readEntries(storage: Storage, storageKey: string): Entry[] {
  const raw = storage.getItem(storageKey);
  if (!raw || raw.length > maxTotalChars) return [];
  let entries: unknown;
  try { entries = JSON.parse(raw); }
  catch { return []; }
  const now = Date.now();
  return Array.isArray(entries) ? entries.filter((entry): entry is Entry =>
    entry && typeof entry.key === "string" && typeof entry.json === "string" &&
    entry.json.length <= maxEntryChars && Number.isFinite(entry.at) &&
    entry.at <= now && now - entry.at < retentionMs
  ) : [];
}

function read<T>(kind: StorageKind, storageKey: string, parts: PreviewKey, maxAgeMs: number): T | undefined {
  try {
    const key = keyFor(parts);
    const now = Date.now();
    const entry = readEntries(window[kind], storageKey).find(item => item.key === key && now - item.at < maxAgeMs);
    return entry ? JSON.parse(entry.json) as T : undefined;
  } catch { return undefined; }
}

function write(kind: StorageKind, storageKey: string, parts: PreviewKey, value: unknown): void {
  try {
    const storage = window[kind];
    const key = keyFor(parts);
    const entries = readEntries(storage, storageKey).filter(item => item.key !== key);
    if (value !== undefined) {
      const json = JSON.stringify(value);
      if (json.length <= maxEntryChars) entries.unshift({ key, at: Date.now(), json });
    }
    entries.length = Math.min(entries.length, maxEntries);
    let encoded = JSON.stringify(entries);
    while (encoded.length > maxTotalChars) {
      entries.pop();
      encoded = JSON.stringify(entries);
    }
    if (entries.length) storage.setItem(storageKey, encoded);
    else storage.removeItem(storageKey);
  } catch { /* Disabled or full browser storage does not affect the live request. */ }
}

/** First-paint data only. The caller still owns live reads, authorization and actions. */
export function readPreview<T>(parts: PreviewKey, maxAgeMs = retentionMs): T | undefined {
  return read<T>("sessionStorage", sessionKey, parts, maxAgeMs);
}

export function writePreview(parts: PreviewKey, value: unknown): void {
  write("sessionStorage", sessionKey, parts, value);
}

function clearPrefix(kind: StorageKind, storageKey: string, keys: PreviewKey[]): void {
  try {
    const storage = window[kind];
    const prefixes = keys.map(key => keyFor(key).slice(0, -1));
    const entries = readEntries(storage, storageKey);
    const remaining = entries.filter(entry =>
      !prefixes.some(prefix => entry.key === prefix + "]" || entry.key.startsWith(prefix + ",")));
    if (remaining.length === entries.length) return;
    if (remaining.length) storage.setItem(storageKey, JSON.stringify(remaining));
    else storage.removeItem(storageKey);
  } catch { /* Storage is unavailable. */ }
}

export function clearPreviewPrefix(parts: PreviewKey, ...additional: PreviewKey[]): void {
  clearPrefix("sessionStorage", sessionKey, [parts, ...additional]);
}

/** Revoke related dates or filters without clearing unrelated pages or Manager origins. */
export function clearPersistentPreviewPrefix(parts: readonly string[]): void {
  try {
    if (window.sessionStorage.getItem(WEBGUI_TOKEN_SESSION_KEY)) clearPreviewPrefix(parts);
    else clearPrefix("localStorage", persistentKey, [parts]);
  } catch { /* Storage is unavailable. */ }
}

export function readPersistentPreview<T>(parts: readonly string[], maxAgeMs = retentionMs): T | undefined {
  try {
    if (window.sessionStorage.getItem(WEBGUI_TOKEN_SESSION_KEY)) return readPreview<T>(parts, maxAgeMs);
    return read<T>("localStorage", persistentKey, parts, maxAgeMs);
  } catch { return undefined; }
}

/** Only store display fields that may survive a browser session. Pass undefined to discard the preview. */
export function writePersistentPreview(parts: readonly string[], value: unknown): void {
  try {
    if (window.sessionStorage.getItem(WEBGUI_TOKEN_SESSION_KEY)) writePreview(parts, value);
    else write("localStorage", persistentKey, parts, value);
  } catch { /* Storage is unavailable. */ }
}

export function clearReadPreviews(): void {
  try {
    window.sessionStorage.removeItem(sessionKey);
    window.sessionStorage.removeItem("rabiroute:device-preview-session");
    // Plan bodies live in a separate, larger session cache. Revoke all sources,
    // including older keys, when the browser switches access credentials.
    const storage = window.sessionStorage;
    for (let i = storage.length - 1; i >= 0; i--) {
      const key = storage.key(i);
      if (key?.startsWith(focusedPlanSessionPrefix)) storage.removeItem(key);
    }
  }
  catch { /* Storage is unavailable. */ }
  try { window.localStorage.removeItem(persistentKey); }
  catch { /* Storage is unavailable. */ }
}

export function previewAccessDenied(status: unknown): boolean {
  return status === 401 || status === 403 || status === 404;
}
