import type { PerformanceMonitoringConfig, PerformanceSample } from "../shared/performanceContract.js";
import { normalizePerformanceMonitoringConfig } from "../shared/performanceContract.js";
import { createNodePerformanceCollector } from "./nodePerformanceCollector.js";
import { installPerformanceOperationSink } from "./performanceInstrumentation.js";

const refreshMs = 30_000;
const maxQueued = 20;

export function startGatewayPerformanceReporter(options: {
  managerUrl?: string;
  gatewayId?: string;
} = {}): () => void {
  const managerUrl = String(options.managerUrl || process.env.GATEWAY_MANAGER_URL || "").replace(/\/+$/, "");
  const gatewayId = String(options.gatewayId || process.env.GATEWAY_ID || "").trim();
  if (!managerUrl || !gatewayId) return () => undefined;
  let stopped = false;
  let config: PerformanceMonitoringConfig = normalizePerformanceMonitoringConfig(undefined);
  let collecting = false;
  let refreshTimer: NodeJS.Timeout | undefined;
  let checking: AbortController | undefined;
  let sending: AbortController | undefined;
  let queued: PerformanceSample[] = [];
  let retryMs = 1_000;

  // One status poll owns recovery. New samples can fill the bounded queue while
  // history loads, but cannot start parallel retry chains.
  function scheduleRefresh(retry: boolean): void {
    if (stopped || checking) return;
    if (refreshTimer) clearTimeout(refreshTimer);
    const delay = retry ? retryMs : refreshMs;
    if (retry) retryMs = Math.min(retryMs * 2, refreshMs / 2);
    refreshTimer = setTimeout(() => { void refreshStatus(); }, delay);
    refreshTimer.unref();
  }

  async function sendQueued(): Promise<void> {
    if (sending || !collecting || stopped || !queued.length) return;
    const request = new AbortController();
    sending = request;
    const batch = queued.splice(0, maxQueued);
    const timeout = setTimeout(() => request.abort(), refreshMs).unref();
    let admitted = false;
    try {
      const response = await fetch(`${managerUrl}/api/performance/batches`, {
        method: "POST", signal: request.signal,
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ samples: batch })
      });
      admitted = response.ok;
      await response.body?.cancel();
    } catch {
      // A transport failure uses the same retry budget as a rejected batch.
    } finally {
      clearTimeout(timeout);
      if (sending === request) {
        sending = undefined;
        if (!stopped && config.enabled) {
          if (admitted) {
            retryMs = 1_000;
            void sendQueued();
          } else {
            queued = [...batch, ...queued].slice(-maxQueued);
            collecting = false;
            scheduleRefresh(true);
          }
        }
      }
    }
  }

  const collector = createNodePerformanceCollector({
    sourceKind: "gateway",
    sourceId: gatewayId,
    emit(sample) {
      queued.push(sample);
      if (queued.length > maxQueued) queued.shift();
      void sendQueued();
    }
  });
  const uninstallOperationSink = installPerformanceOperationSink(record => collector.recordOperation(record));

  async function refreshStatus(): Promise<void> {
    if (stopped || checking) return;
    const request = new AbortController();
    checking = request;
    const timeout = setTimeout(() => request.abort(), refreshMs).unref();
    let retry = true;
    try {
      // The status operation returns both configuration and actual collector
      // readiness. Config.enabled alone is true during history hydration.
      const response = await fetch(`${managerUrl}/api/performance/status`, {
        headers: { accept: "application/json" }, signal: request.signal
      });
      const payload = await response.json() as { config?: unknown; data?: { collecting?: boolean } };
      if (stopped || !response.ok || !payload.config || typeof payload.data?.collecting !== "boolean") return;
      config = normalizePerformanceMonitoringConfig(payload.config);
      collector.update(config);
      collecting = config.enabled && payload.data.collecting;
      retry = config.enabled && !collecting;
      if (!config.enabled) {
        retryMs = 1_000;
        queued = [];
        sending?.abort();
        sending = undefined;
      } else if (collecting) {
        void sendQueued();
      }
    } catch {
      // Keep the last confirmed settings when the Manager cannot be reached.
    } finally {
      clearTimeout(timeout);
      checking = undefined;
      scheduleRefresh(retry);
    }
  }

  collector.start(config);
  void refreshStatus();
  return () => {
    if (stopped) return;
    stopped = true;
    if (refreshTimer) clearTimeout(refreshTimer);
    checking?.abort();
    sending?.abort();
    uninstallOperationSink();
    collector.stop();
    queued = [];
  };
}
