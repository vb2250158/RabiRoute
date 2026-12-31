import { getTimeoutMs } from "../../../../../ribiwebgui/src/timeoutSettingsClient";
import type { PerformanceMonitoringConfig, PerformanceSample, PerformanceSummary } from "@shared/performanceContract";

type ApiEnvelope<T> = { code: number; data: T; message?: string };

export class PerformanceReadError extends Error {
  constructor(readonly status: number, message?: string) { super(message || `HTTP ${status}`); }
}

async function apiJson<T>(pathname: string, init?: RequestInit): Promise<T> {
  const response = await fetch(pathname, init);
  const body = await response.json().catch(error => {
    if (!response.ok) throw new PerformanceReadError(response.status);
    throw error;
  }) as ApiEnvelope<T>;
  if (!response.ok || body.code < 0) throw new PerformanceReadError(response.status, body?.message);
  return body.data;
}

function readJson<T>(pathname: string, signal?: AbortSignal): Promise<T> {
  const deadline = AbortSignal.timeout(getTimeoutMs("webgui.performance.read", 15_000));
  return apiJson<T>(pathname, { signal: signal ? AbortSignal.any([signal, deadline]) : deadline });
}

export function loadPerformanceSummary(rangeMs: number, signal?: AbortSignal): Promise<PerformanceSummary> {
  return readJson(`/api/performance/summary?rangeMs=${encodeURIComponent(String(rangeMs))}`, signal);
}

export function loadPerformanceConfig(signal?: AbortSignal): Promise<PerformanceMonitoringConfig> {
  return readJson("/api/performance/config", signal);
}

export function savePerformanceConfig(config: PerformanceMonitoringConfig): Promise<PerformanceMonitoringConfig> {
  return apiJson("/api/performance/config", {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(config)
  });
}

export async function loadPerformanceLogs(limit = 40, signal?: AbortSignal): Promise<PerformanceSample[]> {
  const logs = await readJson<PerformanceSample[] | undefined>(`/api/performance/logs?limit=${encodeURIComponent(String(limit))}`, signal);
  return logs ?? [];
}
