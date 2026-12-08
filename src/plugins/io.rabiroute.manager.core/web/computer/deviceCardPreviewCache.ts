import { browserUuid } from "../../../../../ribiwebgui/src/browserUuid";

const databaseName = "rabiroute-device-card-previews";
const storeName = "thumbnails";
const retention = 5 * 60_000;
const maxEntries = 64;
const maxBytes = 64 * 1024;
let database: Promise<IDBDatabase> | undefined;

type CachedThumbnail = { key: string; at: number; blob: Blob };

function cacheDatabase() {
  return database ??= new Promise<IDBDatabase>((resolve, reject) => {
    const open = indexedDB.open(databaseName, 1);
    open.onupgradeneeded = () => open.result.createObjectStore(storeName, { keyPath: "key" }).createIndex("at", "at");
    open.onsuccess = () => resolve(open.result);
    open.onerror = () => reject(open.error);
  });
}

export function devicePreviewCacheKey(managerId: string, targetKey: string): string | undefined {
  try {
    const storageKey = "rabiroute:device-preview-session";
    let session = sessionStorage.getItem(storageKey);
    if (!session) {
      session = browserUuid();
      sessionStorage.setItem(storageKey, session);
    }
    return JSON.stringify([session, managerId, targetKey]);
  } catch { return undefined; }
}

export async function readDeviceThumbnail(key: string): Promise<CachedThumbnail | undefined> {
  const db = await cacheDatabase();
  return new Promise((resolve, reject) => {
    const read = db.transaction(storeName).objectStore(storeName).get(key);
    read.onsuccess = () => {
      const entry = read.result as CachedThumbnail | undefined;
      resolve(entry && entry.at <= Date.now() && Date.now() - entry.at < retention ? entry : undefined);
    };
    read.onerror = () => reject(read.error);
  });
}

export async function writeDeviceThumbnail(key: string, blob?: Blob, at = Date.now()) {
  if (blob && blob.size > maxBytes) return;
  const db = await cacheDatabase();
  const transaction = db.transaction(storeName, "readwrite");
  const store = transaction.objectStore(storeName);
  if (blob) store.put({ key, blob, at });
  else store.delete(key);
  const cursor = store.index("at").openKeyCursor(null, "prev");
  const cutoff = Date.now() - retention;
  let retained = 0;
  cursor.onsuccess = () => {
    const entry = cursor.result;
    if (!entry) return;
    if (Number(entry.key) < cutoff || retained++ >= maxEntries) store.delete(entry.primaryKey);
    entry.continue();
  };
}

export async function makeDeviceThumbnail(frame: Record<string, unknown>): Promise<Blob | undefined> {
  if (typeof frame.data !== "string" || frame.data.length > 512 * 1024 ||
      (frame.mimeType !== "image/png" && frame.mimeType !== "image/jpeg")) return;
  const encoded = Uint8Array.from(atob(frame.data), byte => byte.charCodeAt(0));
  const image = await createImageBitmap(new Blob([encoded], { type: frame.mimeType }));
  try {
    const scale = Math.min(1, 320 / image.width, 180 / image.height);
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(image.width * scale));
    canvas.height = Math.max(1, Math.round(image.height * scale));
    const context = canvas.getContext("2d", { alpha: false });
    if (!context) return;
    context.drawImage(image, 0, 0, canvas.width, canvas.height);
    return (await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, "image/jpeg", 0.72))) ?? undefined;
  } finally { image.close(); }
}
