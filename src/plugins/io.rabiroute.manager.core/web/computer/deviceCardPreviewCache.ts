import { browserUuid } from "../../../../../ribiwebgui/src/browserUuid";

const databaseName = "rabiroute-device-card-previews";
const storeName = "thumbnails";
const maxBytes = 64 * 1024;
export const deviceThumbnailLimit = 64;
const cacheLimits = {
  device: { retention: 5 * 60_000, maxEntries: deviceThumbnailLimit },
  modelCall: { retention: 24 * 60 * 60_000, maxEntries: 128 },
};
let database: Promise<IDBDatabase> | undefined;

type CachedThumbnail = { key: string; at: number; blob: Blob };
const cacheBucket = (key: IDBValidKey) => typeof key === "string" && key.startsWith("model-call:") ? "modelCall" : "device";

function cacheDatabase() {
  return database ??= new Promise<IDBDatabase>((resolve, reject) => {
    const open = indexedDB.open(databaseName, 1);
    open.onupgradeneeded = () => open.result.createObjectStore(storeName, { keyPath: "key" }).createIndex("at", "at");
    open.onsuccess = () => resolve(open.result);
    open.onerror = () => reject(open.error);
  });
}

export function devicePreviewCacheKey(managerId: string, targetKey: string, bucket: "device" | "modelCall" = "device"): string | undefined {
  try {
    const storageKey = "rabiroute:device-preview-session";
    let session = sessionStorage.getItem(storageKey);
    if (!session) {
      session = browserUuid();
      sessionStorage.setItem(storageKey, session);
    }
    const scope = JSON.stringify([session, managerId, targetKey]);
    return bucket === "modelCall" ? "model-call:" + scope : scope;
  } catch { return undefined; }
}

export async function readDeviceThumbnail(key: string): Promise<CachedThumbnail | undefined> {
  const db = await cacheDatabase();
  return new Promise((resolve, reject) => {
    const read = db.transaction(storeName).objectStore(storeName).get(key);
    read.onsuccess = () => {
      const entry = read.result as CachedThumbnail | undefined;
      resolve(entry && entry.at <= Date.now() && Date.now() - entry.at < cacheLimits[cacheBucket(key)].retention ? entry : undefined);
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
  const retained = { device: 0, modelCall: 0 };
  cursor.onsuccess = () => {
    const entry = cursor.result;
    if (!entry) return;
    const bucket = cacheBucket(entry.primaryKey);
    const limits = cacheLimits[bucket];
    if (Date.now() - Number(entry.key) >= limits.retention || retained[bucket]++ >= limits.maxEntries) store.delete(entry.primaryKey);
    entry.continue();
  };
}

export async function decodeDeviceThumbnail(frame: Record<string, unknown>) {
  if (typeof frame.data !== "string" || frame.data.length > 512 * 1024 ||
      (frame.mimeType !== "image/png" && frame.mimeType !== "image/jpeg")) return;
  const encoded = Uint8Array.from(atob(frame.data), byte => byte.charCodeAt(0));
  const image = await createImageBitmap(new Blob([encoded], { type: frame.mimeType }));
  try { return await makePreviewThumbnail(image, image.width, image.height); }
  finally { image.close(); }
}

export async function makePreviewThumbnail(image: CanvasImageSource, width: number, height: number): Promise<Blob | undefined> {
  if (!width || !height) return;
  const scale = Math.min(1, 320 / width, 180 / height);
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(width * scale));
  canvas.height = Math.max(1, Math.round(height * scale));
  const context = canvas.getContext("2d", { alpha: false });
  if (!context) return;
  context.drawImage(image, 0, 0, canvas.width, canvas.height);
  return (await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, "image/jpeg", 0.72))) ?? undefined;
}
