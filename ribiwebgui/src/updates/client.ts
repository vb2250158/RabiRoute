import { shallowRef } from "vue";
import { getTimeoutMs } from "../timeoutSettingsClient";
import { finished, type UpdateView, type Summary, type Plan, type UpdateJob, type Scope, type UpdateRow } from "@shared/updateCenterContract";
export type { UpdateView, Summary, Plan, UpdateJob, Scope, UpdateRow, Relation, Compatibility, Settings, Phase } from "@shared/updateCenterContract";
export const updateLocation = { path: "/plugins", query: { tab: "updates" } };
export const actions = { all: "全部更新", plugins: "只更新插件", host: "只更新宿主" };
export const scopes: Scope[] = ["all", "plugins", "host"];
export const summary = shallowRef<Summary>({ count: 0 });
export function ongoing(job?: UpdateJob) { return Boolean(job && !finished(job.phase)); }
export function total(plan: Plan) { return plan.changes.length + Number(Boolean(plan.releaseId)); }
export function size(bytes: number) {
  if (bytes < 1024) return bytes + " B";
  const unit = bytes >= 1024 ** 3 ? 3 : bytes >= 1024 ** 2 ? 2 : 1;
  return Number((bytes / 1024 ** unit).toFixed(1)) + " " + ["B", "KB", "MB", "GB"][unit];
}
export function isNewer(current: string, next?: string) {
  if (!next) return false;
  const parts = current.split(".").map(Number);
  const diff = next.split(".").map((n, i) => Number(n) - parts[i]).find(n => n !== 0);
  return diff !== undefined && diff > 0;
}
export function pinnedUpdates(view?: UpdateView) {
  return view?.valid ? view.rows.filter(row => row.enabled && row.pinned && isNewer(row.current, row.latest)).length : 0;
}
export function targets(view: UpdateView, row: UpdateRow) {
  const find = (scope: Scope) => view.plans[scope].changes.find(c => c.instanceId === row.id)?.to;
  return { all: find("all"), plugins: find("plugins") };
}

export async function requestUpdate<T>(operation: string, body?: object, signal?: AbortSignal): Promise<T> {
  const timeout = AbortSignal.timeout(body ? getTimeoutMs("webgui.plugins.update", 45000) : getTimeoutMs("webgui.plugins.read", 15000));
  const res = await fetch("/api/updates/" + operation, { method: body ? "POST" : "GET", cache: "no-store",
    headers: { accept: "application/json", ...(body ? { "content-type": "application/json" } : {}) },
    signal: signal ? AbortSignal.any([signal, timeout]) : timeout, ...(body && { body: JSON.stringify(body) }) });
  const value = await res.json().catch(() => undefined);
  if (!res.ok || value?.code !== 0 || typeof value?.data !== "object" || value?.data === null) {
    throw new Error(value?.message || (res.status === 404 ? "当前宿主还未提供更新服务" : "未能读取更新信息，请重试"));
  }
  return value.data as T;
}

let sequence = 0;
let pulling = false;
export function noteSummary(view: Summary) {
  sequence++;
  const { count, job, checked, error } = view;
  summary.value = { count, job, checked, error };
}
export async function refreshSummary() {
  if (pulling) return;
  const request = ++sequence;
  pulling = true;
  try {
    const data = await requestUpdate<Summary>("summary");
    if (request === sequence) noteSummary(data);
  } catch { /* Opening the center shows diagnostics. Other pages remain usable offline. */ }
  finally { pulling = false; }
}
export function monitorSummary() {
  const focus = () => { if (!document.hidden) void refreshSummary(); };
  focus();
  const firstCheck = window.setTimeout(() => { if (!summary.value.checked) focus(); }, 35000);
  window.addEventListener("focus", focus);
  return () => { window.clearTimeout(firstCheck); window.removeEventListener("focus", focus); };
}

export function loadView(refresh = false, signal?: AbortSignal) {
  return requestUpdate<UpdateView>(refresh ? "check" : "status", refresh ? {} : undefined, signal);
}
export function applyPlan(plan: Plan, confirmed = false) {
  const prior = summary.value.job;
  return requestUpdate<UpdateJob>("apply", {
    scope: plan.scope, planId: plan.id, confirmed, ...(plan.target && { instanceId: plan.target }),
    ...(prior?.plan.id === plan.id && finished(prior.phase) && prior.phase !== "done" && { retryOf: prior.id })
  });
}
