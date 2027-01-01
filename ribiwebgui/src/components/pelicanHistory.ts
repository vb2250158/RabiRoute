import { requestApiModel } from "./apiModelCatalog";
import { cssAnimationDocument, noSvg, pelicanPrompt, pelicanServiceId, previewDocument } from "./pelicanTest";

export type PelicanTool = { index: number; name: string; state: string };
export type PelicanResult = {
  tools: PelicanTool[]; name: string; service: string; account: string; phase: string;
  reason?: string; attempt?: 2; start: number; end?: number; html: string; text: string;
};
export type PelicanRecord = PelicanResult & { model: string; effort: string };
type Stored = Omit<PelicanRecord, "name" | "html"> & { end: number; prompt: string };

const legacyKey = "rabiroute.codex.pelican.last.v1";
const historyPath = "/api/model-services/codex-pelican-history";
type Roster = ReadonlyMap<string, string>;
type Identity = { applicationGenerationId: string; managerInstanceId: string };
type Report = (issue: "browser" | "manager") => void;
type History = Map<string, Stored>;

// A completed CSS document can mention SVG in prose or a comment.
// Pick its scriptless preview before looking for an SVG fragment.
export function restoreCssPreview(row: PelicanResult) {
  const html = cssAnimationDocument(row.text);
  if (!html) return false;
  row.phase = "css";
  row.html = html;
  return true;
}

// Only retain the latest terminal result per account. Names come from the live
// roster and the sandbox document is always rebuilt from the original output.
function snapshot(row: Partial<PelicanResult> | null, model: string, effort: string): Stored | undefined {
  if (!row || typeof model !== "string" || !/^[a-zA-Z0-9._:/-]{1,128}$/.test(model) ||
      !["low", "medium", "high", "xhigh"].includes(effort)) return;
  const { account, service, start, end, text, reason, tools = [] } = row;
  // CSS is a display state. Preserve the original reason and wire format.
  const phase = row.phase === "css" ? "error" : row.phase;
  if (typeof account !== "string" || !/^[a-f0-9]{64}$/.test(account) ||
      service !== pelicanServiceId(account, model) ||
      start === undefined || !Number.isSafeInteger(start) || start < 0 ||
      end === undefined || !Number.isSafeInteger(end) || end < start || end > 8640000000000000 ||
      !phase || !["ready", "recovered", "error", "stopped"].includes(phase) ||
      typeof text !== "string" || !Array.isArray(tools) ||
      ((phase === "ready" || phase === "recovered") && !previewDocument(text, phase === "recovered"))) return;
  return {
    account, service, start, end, phase, text, model, effort, prompt: pelicanPrompt,
    reason: typeof reason === "string" ? reason.slice(0, 1024) : undefined,
    tools: tools.filter(tool => tool && Number.isSafeInteger(tool.index) && tool.index >= 0 &&
      typeof tool.name === "string" && /^[a-zA-Z0-9_.:-]{1,96}$/.test(tool.name) &&
      ["started", "completed", "failed", "reported"].includes(tool.state)).slice(0, 64)
      .map(({ index, name, state }) => ({ index, name, state })),
  };
}

function validate(value?: Stored): Stored | undefined {
  return value?.prompt === pelicanPrompt ? snapshot(value, value.model, value.effort) : undefined;
}

function merge(rows: History, item?: Stored) {
  if (item && item.end > (rows.get(item.account)?.end ?? -1)) rows.set(item.account, item);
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
  for (const row of rows) merge(latest, snapshot(row, model, effort));
  await persist(latest);
}

async function persist(latest: History, cleared = new Map<string, number>()) {
  if (!latest.size && !cleared.size) return;
  // Compare and put in the same transaction so a late tab cannot roll back a newer run.
  await access("readwrite", store => {
    for (const id of new Set([...latest.keys(), ...cleared.keys()])) {
      const read = store.get(id);
      read.onsuccess = () => {
        const prior = validate(read.result);
        const item = latest.get(id);
        if (item && (!prior || prior.end < item.end)) store.put(item);
        else if (prior && prior.end <= (cleared.get(id) ?? -1)) store.delete(id);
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

async function localRows(names: Roster): Promise<History> {
  await migrateLastBatch();
  const history: History = new Map();
  await access("readonly", store => {
    for (const account of names.keys()) {
      const read = store.get(account);
      read.onsuccess = () => {
        if (read.result?.account === account) merge(history, validate(read.result));
      };
    }
  });
  return history;
}

function present(rows: History, names: Roster) {
  const history = new Map<string, PelicanRecord>();
  for (const [account, { prompt, ...row }] of rows) {
    const record = { ...row, html: "", name: names.get(account)! };
    const completed = row.phase === "ready" || (row.phase === "error" && noSvg.some(reason => reason === row.reason));
    if (completed) restoreCssPreview(record);
    if (record.phase === "ready" || record.phase === "recovered") {
      record.html = previewDocument(row.text, record.phase === "recovered");
    }
    history.set(account, record);
  }
  return history;
}

export async function readPelicanHistory(names: Roster) {
  return present(await localRows(names), names);
}

async function request(target?: Identity, body?: string) {
  type Reply = { rows: Stored[]; identity: Identity; clearedThrough?: Record<string, number> };
  const data = await requestApiModel<Reply>(historyPath, {
    cache: "no-store", signal: AbortSignal.timeout(15000),
    ...(target && { method: "POST", body, headers: {
      "Content-Type": "application/json",
      "x-rabiroute-expected-application-generation-id": target.applicationGenerationId,
      "x-rabiroute-expected-manager-instance-id": target.managerInstanceId,
    } }),
  });
  const id = data?.identity;
  if (!Array.isArray(data?.rows) || typeof id?.applicationGenerationId !== "string" || !id.applicationGenerationId ||
      typeof id.managerInstanceId !== "string" || !id.managerInstanceId ||
      (target && (target.applicationGenerationId !== id.applicationGenerationId || target.managerInstanceId !== id.managerInstanceId))) {
    throw Error("PELICAN_HISTORY_UNCONFIRMED");
  }
  return data;
}

const maxBytes = Math.floor(1.8 * 1024 * 1024);
const encoder = new TextEncoder();
function* batches(rows: Stored[]) {
  let batch: Stored[] = [], size = 32;
  let oversized = false;
  for (const row of rows) {
    const bytes = encoder.encode(JSON.stringify(row)).length + 1;
    if (bytes + 32 > maxBytes || row.text.length > 1024 * 1024) { oversized = true; continue; }
    if (size + bytes > maxBytes || batch.length >= 64) {
      yield batch;
      batch = [];
      size = 32;
    }
    batch.push(row);
    size += bytes;
  }
  if (batch.length) yield batch;
  if (oversized) throw Error("PELICAN_HISTORY_TOO_LARGE");
}

// Serialize read/merge/clear in the page. IndexedDB transactions protect against
// late writes from other tabs, and Manager clear timestamps fence old imports.
let pending = Promise.resolve();
function ordered<T>(operation: () => Promise<T>) {
  const work = pending.then(operation);
  pending = work.then(() => {}, () => {});
  return work;
}

export function syncPelicanHistory(names: Roster, report?: Report) {
  return ordered(async () => {
    const local = await localRows(names).catch(error => {
      if (!report) throw error;
      report("browser");
      return new Map<string, Stored>();
    });
    const cleared = new Map<string, number>();
    const incoming: History = new Map();
    function absorb(data: Awaited<ReturnType<typeof request>>) {
      const remote: History = new Map();
      for (const [id, end] of Object.entries(data.clearedThrough ?? {})) {
        if (!names.has(id) || !Number.isSafeInteger(end) || end < 0) continue;
        cleared.set(id, end);
        if ((local.get(id)?.end ?? Infinity) <= end) local.delete(id);
        if ((incoming.get(id)?.end ?? Infinity) <= end) incoming.delete(id);
      }
      for (const row of data.rows) {
        if (!names.has(row?.account) || row.end <= (cleared.get(row.account) ?? -1)) continue;
        const item = validate(row);
        merge(remote, item);
        if (item && item.end > (local.get(item.account)?.end ?? -1)) merge(incoming, item);
        merge(local, item);
      }
      return remote;
    }
    try {
      const data = await request();
      const remote = absorb(data);
      const newer = [...local.values()].filter(item => item.end > (remote.get(item.account)?.end ?? -1));
      for (const rows of batches(newer)) {
        const receipt = absorb(await request(data.identity, JSON.stringify({ mode: "merge", rows })));
        if (rows.some(row => row.end > (receipt.get(row.account)?.end ?? cleared.get(row.account) ?? -1))) {
          throw Error("PELICAN_HISTORY_UNCONFIRMED");
        }
      }
    } catch (error) {
      if (!report) throw error;
      report("manager");
    }
    await persist(incoming, cleared).catch(error => {
      if (!report) throw error;
      report("browser");
    });
    return present(local, names);
  });
}

export function deletePelicanHistory(account: string): Promise<void> {
  return ordered(async () => {
    await migrateLastBatch();
    await access("readwrite", store => store.delete(account));
  });
}

export function clearPelicanHistory(ids?: string[]): Promise<void> {
  return ordered(async () => {
    if (!ids) {
      await access("readwrite", store => store.clear());
      localStorage.removeItem(legacyKey);
      return;
    }
    if (!ids.length) return;
    await migrateLastBatch();
    const data = await request().catch(error => {
      if (error?.status !== 404) throw error;
      return undefined; // Browser-only history on older installations.
    });
    if (data) {
      const body = JSON.stringify({ mode: "clear", rows: [], ids });
      if (encoder.encode(body).length > maxBytes) throw Error("PELICAN_HISTORY_TOO_LARGE");
      const receipt = await request(data.identity, body);
      if (receipt.rows.some(item => ids.includes(item.account))) throw Error("PELICAN_HISTORY_UNCONFIRMED");
    }
    await access("readwrite", store => { for (const id of ids) store.delete(id); });
  });
}
