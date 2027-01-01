import { computed, onScopeDispose, ref, shallowRef, type ComputedRef } from "vue";
import { requestApiModel } from "./apiModelCatalog";
import { type PelicanResult, type PelicanTool, restoreCssPreview, savePelicanHistory } from "./pelicanHistory";
import { noSvg, pelicanPrompt, pelicanServiceId, previewDocument } from "./pelicanTest";

const api = "/api/model-services/codex-batch";
const viewedKey = "rabiroute.codex.pelican.viewed.v1";
type Label = (zh: string, en: string) => string;
type Selection = { ids: string[]; trials: string[]; model: string; reasoningEffort: string };
export type PelicanJob = Omit<Selection, "trials"> & { id: string; start: number; running: boolean };
type Frame = {
  index: number; state: string; text?: string; offset?: number; tools?: PelicanTool[];
  code?: string; end?: number; retrying?: boolean; attempt?: number;
};

// A complete non-SVG response still has a generation time. Saved results
// identify it by the same localized reason that the live job records.
function generated(row: PelicanResult): row is PelicanResult & { end: number } {
  return row.end !== undefined && (row.phase === "ready" || row.phase === "recovered" || row.phase === "css" ||
    (row.phase === "error" && !!row.text && noSvg.some(reason => reason === row.reason)));
}

type Quotas = ReadonlyMap<string, number | null>;
const durationBandMs = 100_000;

export function comparePelicanDuration(a?: PelicanResult, b?: PelicanResult, quotas?: Quotas) {
  if (!a || !b) return Number(!a) - Number(!b);
  if (!generated(a)) return generated(b) ? 1 : 0;
  if (!generated(b)) return -1;
  const left = a.end - a.start, right = b.end - b.start;
  return Math.floor(left / durationBandMs) - Math.floor(right / durationBandMs)
    || (quotas?.get(b.account) ?? -1) - (quotas?.get(a.account) ?? -1)
    || left - right;
}

export async function* pelicanFrames(stream: NonNullable<Response["body"]>) {
  const reader = stream.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = "";
  try {
    for (;;) {
      const { value, done } = await reader.read();
      const lines = (buffer + (done ? "\n" : value)).split("\n");
      buffer = lines.pop()!;
      for (const line of lines) {
        if (!line.startsWith("data:")) continue;
        const frame = JSON.parse(line.slice(5));
        yield (frame.data ?? frame) as Frame;
      }
      if (done) return;
    }
  } finally { await reader.cancel().catch(() => {}); }
}

export function applyPelicanFrame(row: PelicanResult, data: Frame, reason: (code: string) => string, t: Label) {
  if (row.end !== undefined) return;
  if (typeof data.text === "string") {
    const offset = data.offset ?? 0;
    if (!Number.isSafeInteger(offset) || offset < 0 || offset > row.text.length) throw Error("STREAM_GAP");
    // A tool-only retry can arrive before its first text. Keep the interrupted
    // source visible until the replacement snapshot or final result arrives.
    if (data.attempt !== 2 || data.state !== "output" || data.text) {
      row.text = row.text.slice(0, offset) + data.text;
    }
  }
  if (Array.isArray(data.tools)) row.tools = data.tools;
  if (data.attempt === 2) row.attempt = 2;
  if (row.phase === "retry-wait") delete row.reason;
  if (data.state === "output" && data.retrying === true) {
    row.phase = "retry-wait";
    row.reason = reason(data.code || "");
    return;
  }
  if (data.state === "output") { row.phase = "output"; return; }
  if (!["complete", "stopped", "error"].includes(data.state)) return;
  row.end = data.end ?? Date.now();
  if (data.state === "stopped") { row.phase = "stopped"; return; }
  const complete = data.state === "complete";
  if (complete && restoreCssPreview(row)) {
    row.reason = t(...noSvg);
    return;
  }
  if (complete || /INCOMPLETE|TIMEOUT/.test(data.code ?? "")) row.html = previewDocument(row.text, !complete);
  row.phase = row.html ? (complete ? "ready" : "recovered") : "error";
  if (!row.html) row.reason = complete ? t(...noSvg) : reason(data.code || "");
}

// The Manager owns generation. Only the event subscription belongs to the dialog.
export function usePelicanJob(
  names: ComputedRef<Map<string, string>>, t: Label, reason: (code: string) => string,
  onFrame: (row: PelicanResult, complete: boolean) => void,
  quotas?: ComputedRef<Quotas>,
) {
  const job = shallowRef<PelicanJob>();
  const rows = ref<PelicanResult[]>([]);
  const running = computed(() => !!job.value?.running);
  const syncing = ref(false);
  const stopping = ref(false);
  const retrySupported = ref(false);
  const retryTransient = ref(true);
  const warning = ref("");
  const cacheError = ref(false);
  const viewed = ref("");
  const saved = ref("");
  // Keep the stream's service order until every terminal frame has arrived,
  // including when replaying an already finished job.
  const displayRows = computed(() => saved.value === job.value?.id
    ? [...rows.value].sort((a, b) => comparePelicanDuration(a, b, quotas?.value)) : rows.value);
  const lifetime = new AbortController();
  let subscription: AbortController | undefined;
  onScopeDispose(() => lifetime.abort());

  function readViewed() {
    try { viewed.value = localStorage.getItem(viewedKey) || ""; }
    catch { cacheError.value = true; }
  }
  function markViewed(id: string) {
    if (id !== saved.value || id !== job.value?.id || running.value) return;
    viewed.value = id;
    try { localStorage.setItem(viewedKey, id); }
    catch { cacheError.value = true; }
  }
  const unseen = computed(() => !!job.value && (running.value || viewed.value !== job.value.id));

  async function request(path: string, method = "GET", body?: object) {
    const data = await requestApiModel<{ job: PelicanJob | null; retrySupported?: boolean }>(api + path, {
      method, cache: "no-store", keepalive: method !== "GET",
      signal: method === "GET" ? AbortSignal.any([lifetime.signal, AbortSignal.timeout(30000)]) : AbortSignal.timeout(30000),
      ...(body && {headers: { "Content-Type": "application/json" }, body: JSON.stringify(body)}),
    });
    if (!data || !("job" in data)) throw Error("MODEL_SERVICE_OPERATION_FAILED");
    if (method !== "DELETE") retrySupported.value = data.retrySupported === true;
    return data.job;
  }

  async function follow(batch: PelicanJob, controller: AbortController) {
    const signal = AbortSignal.any([controller.signal, lifetime.signal]);
    try {
      const response = await fetch(api + "/" + encodeURIComponent(batch.id) + "/events", {
        headers: { Accept: "text/event-stream" }, cache: "no-store", signal,
      });
      if (!response.ok || !response.body) throw Error();
      const byService = new Map(rows.value.map(r => [r.service, r]));
      for await (const frame of pelicanFrames(response.body)) {
        if (signal.aborted) return;
        if (frame.state === "started") continue;
        const row = byService.get(batch.ids[frame.index]);
        if (!row || row.end !== undefined) continue;
        applyPelicanFrame(row, frame, reason, t);
        onFrame(row, frame.state === "complete");
      }
      if (signal.aborted) return;
      if (rows.value.some(r => r.end === undefined)) throw Error();
      const active = rows.value.filter(r => names.value.has(r.account));
      try { await savePelicanHistory(active, batch.model, batch.reasoningEffort); }
      catch { cacheError.value = true; }
      if (signal.aborted) return;
      saved.value = batch.id;
      job.value = { ...batch, running: false };
      if (!active.length) markViewed(batch.id);
    } catch {
      if (!signal.aborted) warning.value = t("进度连接已断开，请重新查看。", "Progress disconnected. Reconnect to check the test.");
    } finally {
      if (subscription === controller) subscription = undefined;
    }
  }

  async function attach(batch: PelicanJob | null) {
    if (lifetime.signal.aborted) return;
    if (batch && batch.id === job.value?.id && (subscription || saved.value === batch.id)) return;
    subscription?.abort();
    job.value = batch ?? undefined;
    rows.value = [];
    if (!batch || !unseen.value) return;
    const accounts = new Map(await Promise.all([...names.value].map(async ([account, name]) =>
      [await pelicanServiceId(account, batch.model), { account, name }] as const)));
    if (lifetime.signal.aborted) return;
    // Indexes in the stream always refer to the submitted order, even if an account has since been removed.
    rows.value = batch.ids.flatMap(service => {
      const account = accounts.get(service);
      return account ? [{ ...account, service, start: batch.start, tools: [], phase: "waiting", html: "", text: "" }] : [];
    });
    subscription = new AbortController();
    void follow(batch, subscription);
  }

  let checking: Promise<void> | undefined;
  async function sync(selection?: Selection) {
    if (checking) return checking;
    if (selection && (running.value || unseen.value)) return;
    syncing.value = true;
    warning.value = "";
    readViewed();
    checking = (async () => {
      try {
        if (!selection) return await attach(await request("/current"));
        const id = crypto.randomUUID();
        try {
          const started = await request("/start", "POST", {
            ...selection, id, input: pelicanPrompt,
            ...(retrySupported.value && retryTransient.value && { retryTransient: true }),
          });
          if (!started) throw Error();
          await attach(started);
        } catch (error) {
          // A lost receipt can represent a live generation. Never replay a start.
          const actual = await request("/current");
          await attach(actual);
          if (actual?.id !== id && !unseen.value) warning.value = reason((error as Error).message);
        }
      } catch {
        if (!lifetime.signal.aborted) warning.value = t("无法确认测试状态，请重试。", "Could not check test status. Retry.");
      } finally { syncing.value = false; checking = undefined; }
    })();
    return checking;
  }

  async function stop() {
    if (!job.value || stopping.value || !running.value) return;
    stopping.value = true;
    try {
      const actual = await request("/" + encodeURIComponent(job.value.id), "DELETE");
      await attach(actual);
    } catch { warning.value = t("未确认停止，请重新查看进度。", "Stop unconfirmed. Check progress again."); }
    finally { stopping.value = false; }
  }
  return { job, rows: displayRows, running, syncing, warning, cacheError, unseen, saved, stopping,
    retrySupported, retryTransient, sync, stop, markViewed };
}
