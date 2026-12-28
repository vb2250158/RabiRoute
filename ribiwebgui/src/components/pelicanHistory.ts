import { pelicanPrompt, previewDocument } from "./pelicanTest";

export type PelicanTool = { index: number; name: string; state: string };
export type PelicanResult = {
  tools: PelicanTool[]; name: string; service: string; account: string; phase: string;
  reason?: string; start: number; end?: number; html: string; text: string;
};
export type PelicanRecord = PelicanResult & { model: string; effort: string };
type Stored = Omit<PelicanRecord, "name" | "html"> & { end: number; prompt: string };

const legacyKey = "rabiroute.codex.pelican.last.v1";

// Only retain the latest terminal result per account. Names come from the live
// roster and the sandbox document is always rebuilt from the original output.
function snapshot(row: Partial<PelicanResult> | null, model: string, effort: string): Stored | undefined {
  if (!row || typeof model !== "string" || !model || !["low", "medium", "high", "xhigh"].includes(effort)) return;
  const { account, service, start, end, phase, text, reason, tools = [] } = row;
  if (typeof account !== "string" || !/^[a-f0-9]{64}$/.test(account) ||
      typeof service !== "string" || !/^codex-sub-[a-f0-9]{40}$/.test(service) ||
      start === undefined || !Number.isSafeInteger(start) || start < 0 ||
      end === undefined || !Number.isSafeInteger(end) || end < start ||
      !phase || !["ready", "recovered", "error", "stopped"].includes(phase) ||
      typeof text !== "string" || !Array.isArray(tools)) return;
  return {
    account, service, start, end, phase, text, model, effort, prompt: pelicanPrompt,
    reason: typeof reason === "string" ? reason : undefined,
    tools: tools.filter(tool => tool && Number.isSafeInteger(tool.index) &&
      typeof tool.name === "string" && typeof tool.state === "string")
      .map(({ index, name, state }) => ({ index, name, state })),
  };
}

function access(mode: IDBTransactionMode, apply: (store: IDBObjectStore) => void): Promise<void> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open("rabiroute-codex-pelican", 1);
    request.onupgradeneeded = () => request.result.createObjectStore("latest", { keyPath: "account" });
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      const db = request.result;
      try {
        const tx = db.transaction("latest", mode);
        tx.oncomplete = () => resolve();
        tx.onabort = () => reject(tx.error);
        apply(tx.objectStore("latest"));
      } catch (error) { reject(error); }
      finally { db.close(); }
    };
  });
}

export async function savePelicanHistory(rows: PelicanResult[], model: string, effort: string): Promise<void> {
  const latest = new Map<string, Stored>();
  for (const row of rows) {
    const item = snapshot(row, model, effort);
    if (item && item.start > (latest.get(item.account)?.start ?? -1)) latest.set(item.account, item);
  }
  if (!latest.size) return;
  // Compare and put in the same transaction so a late tab cannot roll back a newer run.
  await access("readwrite", store => {
    for (const item of latest.values()) {
      const read = store.get(item.account);
      read.onsuccess = () => {
        const prior = read.result as Stored | undefined;
        if (prior?.prompt === pelicanPrompt && prior.start >= item.start &&
            snapshot(prior, prior.model, prior.effort)) return;
        store.put(item);
      };
    }
  });
}

async function migrateLastBatch() {
  const raw = localStorage.getItem(legacyKey);
  if (!raw) return;
  let last;
  try { last = JSON.parse(raw); } catch { return; }
  if (last?.prompt !== pelicanPrompt || !Array.isArray(last.rows)) return;
  await savePelicanHistory(last.rows, last.model, last.effort);
  if (localStorage.getItem(legacyKey) === raw) localStorage.removeItem(legacyKey);
}

export async function readPelicanHistory(names: ReadonlyMap<string, string>): Promise<Map<string, PelicanRecord>> {
  await migrateLastBatch();
  const history = new Map<string, PelicanRecord>();
  await access("readonly", store => {
    for (const [account, name] of names) {
      const read = store.get(account);
      read.onsuccess = () => {
        const value = read.result as Stored | undefined;
        if (value?.account !== account || value.prompt !== pelicanPrompt) return;
        const item = snapshot(value, value.model, value.effort);
        if (!item) return;
        const { prompt, ...row } = item;
        const preview = row.phase === "ready" || row.phase === "recovered";
        const html = preview ? previewDocument(row.text, row.phase === "recovered") : "";
        if (preview && !html) return;
        history.set(account, { ...row, html, name });
      };
    }
  });
  return history;
}

export async function deletePelicanHistory(account: string): Promise<void> {
  await migrateLastBatch();
  await access("readwrite", store => store.delete(account));
}

export async function clearPelicanHistory(): Promise<void> {
  await access("readwrite", store => store.clear());
  localStorage.removeItem(legacyKey);
}
