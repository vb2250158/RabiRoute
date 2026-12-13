import type { ApiOperationDefinition } from "@rabiroute/host-api/manager/apiOperationContract";
import { localModelSettingsRequestAllowed } from "@rabiroute/host-api/manager/speechModelSettingsAccess";

type QuotaWindow = {
  remainingPercent: number;
  durationMinutes: number | null;
  resetsAt: string | null;
};

type QuotaBucket = { id: string; name: string | null; windows: QuotaWindow[] };

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function readWindow(value: unknown): QuotaWindow[] {
  const { usedPercent, windowDurationMins, resetsAt } = record(value);
  if (typeof usedPercent !== "number" || !Number.isFinite(usedPercent) || usedPercent < 0) return [];
  const reset = new Date(typeof resetsAt === "number" && resetsAt > 0 ? resetsAt * 1000 : NaN);
  return [{
    remainingPercent: Math.max(0, 100 - usedPercent),
    durationMinutes: typeof windowDurationMins === "number" && Number.isSafeInteger(windowDurationMins) && windowDurationMins > 0
      ? windowDurationMins : null,
    resetsAt: Number.isFinite(reset.getTime()) ? reset.toISOString() : null
  }];
}

export function normalizeCodexQuota(value: unknown): { buckets: QuotaBucket[] } {
  const { rateLimits, rateLimitsByLimitId } = record(value);
  const entries = Object.entries(record(rateLimitsByLimitId));
  const defaultBucket = record(rateLimits);
  const defaultId = typeof defaultBucket.limitId === "string" && defaultBucket.limitId ? defaultBucket.limitId : "codex";
  if (!entries.some(([id]) => id === defaultId)) entries.unshift([defaultId, defaultBucket]);
  return { buckets: entries.flatMap(([id, value]) => {
    const { limitName, primary, secondary } = record(value);
    const windows = [...readWindow(primary), ...readWindow(secondary)];
    return windows.length ? [{ id, name: typeof limitName === "string" && limitName.trim() ? limitName : null, windows }] : [];
  }) };
}

// One observation per active owner. No quota request is made by the Agent directory.
export function createCodexQuotaEvidence(ownerSignal: AbortSignal, now = Date.now) {
  const freshnessMs = 5 * 60_000;
  let latest = 0;
  let last: { at: number; state: 'ready' | 'failed' } | undefined;
  return {
    begin() {
      const id = ++latest;
      return (state: 'ready' | 'failed') => {
        if (id === latest && !ownerSignal.aborted) last = { state, at: now() };
      };
    },
    inspect() {
      ownerSignal.throwIfAborted();
      const age = last && now() - last.at;
      return { quota: { state: last && age !== undefined && age >= 0 && age < freshnessMs ? last.state : 'unchecked' } };
    }
  };
}

export function createCodexQuotaOperation(readQuota: (signal: AbortSignal) => Promise<unknown>, ownerSignal: AbortSignal,
  evidence?: ReturnType<typeof createCodexQuotaEvidence>): ApiOperationDefinition {
  const empty = { type: "object", additionalProperties: false };
  return {
    contract: {
      operationId: "agent.providers.codex.quota.read",
      contractVersion: "1.0.0",
      method: "GET",
      pathTemplate: "/api/agent/providers/codex/quota",
      exposure: "public",
      transport: "http",
      description: "Read the signed-in Codex CLI account's remaining percentages and reset times.",
      request: { path: empty, query: empty, headers: { type: "object" }, body: { kind: "none" } },
      responses: {
        "200": { mediaType: "application/json", schema: {
          type: "object", required: ["code", "data"], properties: {
            code: { const: 0 },
            data: { type: "object", required: ["buckets"], properties: {
              buckets: { type: "array", items: { type: "object", required: ["id", "name", "windows"], properties: {
                id: { type: "string" }, name: { type: ["string", "null"] },
                windows: { type: "array", items: { type: "object", required: ["remainingPercent", "durationMinutes", "resetsAt"], properties: {
                  remainingPercent: { type: "number", minimum: 0, maximum: 100 },
                  durationMinutes: { type: ["integer", "null"], minimum: 1 },
                  resetsAt: { type: ["string", "null"], format: "date-time" }
                } } }
              } } }
            } }
          }
        } },
        "403": { mediaType: "application/json", schema: { type: "object", required: ["code"], properties: { code: { const: -1 } } } },
        "503": { mediaType: "application/json", schema: { type: "object", required: ["code"], properties: { code: { const: -1 } } } }
      },
      effects: { mode: "read", description: "Reads account quota without starting a model turn." },
      recovery: { strategy: "owner-read", description: "Retry against the current Codex CLI account." },
      validators: []
    },
    async handler(input) {
      const headers = { "Cache-Control": "private, no-store" };
      if (!localModelSettingsRequestAllowed(input.request)) return { status: 403, headers, body: { code: -1 } };
      const signal = input.signal ? AbortSignal.any([input.signal, ownerSignal]) : ownerSignal;
      signal.throwIfAborted();
      const observe = evidence?.begin();
      try {
        const data = normalizeCodexQuota(await readQuota(signal));
        signal.throwIfAborted();
        if (!localModelSettingsRequestAllowed(input.request)) return { status: 403, headers, body: { code: -1 } };
        observe?.(data.buckets.length ? 'ready' : 'failed');
        return { status: 200, headers, body: { code: 0, data } };
      } catch (error) {
        if (signal.aborted) throw error;
        if (localModelSettingsRequestAllowed(input.request)) observe?.('failed');
        return { status: 503, headers, body: { code: -1 } };
      }
    }
  };
}
