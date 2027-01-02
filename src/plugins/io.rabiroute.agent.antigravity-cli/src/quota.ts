import { execFile } from "node:child_process";
import os from "node:os";
import { promisify } from "node:util";
import type { AgentOperationInvoker } from "@rabiroute/host-api/agentAdapters/managerNativeOperations";
import type { AgentManagerHostPorts } from "@rabiroute/host-api/manager/agentManagerHostPorts";
import type { ApiOperationDefinition } from "@rabiroute/host-api/manager/apiOperationContract";
import { localModelSettingsRequestAllowed } from "@rabiroute/host-api/manager/speechModelSettingsAccess";
import { cliAdapterType, cliExecutable } from "./acp.js";
import { acpProcessEnvironment } from "./windowsProxy.js";

const exec = promisify(execFile);
const families = [
  { name: "Gemini Models", model: /^gemini-/i },
  { name: "Claude and GPT models", model: /^(?:claude|gpt)-/i }
] as const;
type Bucket = { windowMinutes: number; remainingFraction: number; resetsAt: string | null };
type Quota = { groups: { name: string; buckets: Bucket[] }[] };

// The native command also includes free-form text and session metadata. Only
// expose known quota groups and numeric windows, never the command envelope.
export function normalizeAntigravityQuota(value: unknown): Quota {
  const response = value as { status?: unknown; command?: { name?: unknown; data?: { groups?: unknown } } } | null;
  const groups = response?.command?.data?.groups;
  if (response?.status !== "SUCCESS" || response.command?.name !== "usage" || !Array.isArray(groups)) {
    throw new Error("Antigravity CLI quota unavailable.");
  }
  const result: Quota = { groups: [] };
  for (const family of families) {
    const source = groups.find(group => group?.name === family.name);
    if (!Array.isArray(source?.buckets)) continue;
    const buckets = new Map<number, Bucket>();
    for (const bucket of source.buckets) {
      const windowMinutes = bucket?.window === "5h" ? 300 : bucket?.window === "weekly" ? 10_080 : undefined;
      const remainingFraction = bucket?.remaining_fraction;
      if (!windowMinutes || !Number.isFinite(remainingFraction) || remainingFraction < 0 || remainingFraction > 1) continue;
      const reset = typeof bucket.reset_time === "string" ? Date.parse(bucket.reset_time) : NaN;
      buckets.set(windowMinutes, { windowMinutes, remainingFraction, resetsAt: Number.isFinite(reset) ? new Date(reset).toISOString() : null });
    }
    if (buckets.size) result.groups.push({ name: family.name, buckets: [...buckets.values()].sort((a, b) => a.windowMinutes - b.windowMinutes) });
  }
  return result;
}

async function inspectQuota(signal: AbortSignal): Promise<Quota> {
  const env = await acpProcessEnvironment(process.env, signal);
  signal.throwIfAborted();
  const { stdout } = await exec(cliExecutable(), ["usage", "--json"], {
    cwd: os.homedir(), env, windowsHide: true, signal, timeout: 32_000, maxBuffer: 128 * 1024
  });
  return normalizeAntigravityQuota(JSON.parse(stdout));
}

// Each activation owns one in-flight observation. A single viewer leaving must
// not cancel another viewer's read. Never persist account state across owners.
export function createQuotaReader(ownerSignal: AbortSignal, inspect = inspectQuota, clock = Date.now) {
  const shutdown = new AbortController();
  const signal = AbortSignal.any([ownerSignal, shutdown.signal]);
  let cached: { at: number; data?: Quota } | undefined;
  let pending: Promise<Quota> | undefined;
  const unavailable = () => new Error("Antigravity CLI quota unavailable.");

  async function refresh(): Promise<Quota> {
    const deadline = AbortSignal.any([signal, AbortSignal.timeout(36_000)]);
    try {
      const data = await inspect(deadline);
      deadline.throwIfAborted();
      cached = { at: clock(), data };
      return data;
    } catch {
      if (!signal.aborted) cached = { at: clock() };
      throw unavailable();
    }
  }

  return {
    async read(force = false, requestSignal?: AbortSignal): Promise<Quota> {
      signal.throwIfAborted();
      requestSignal?.throwIfAborted();
      const age = cached && clock() - cached.at;
      if (!pending && !force && cached && age !== undefined && age >= 0 && age < (cached.data ? 60_000 : 10_000)) {
        if (!cached.data) throw unavailable();
        return cached.data;
      }
      const data = await (pending ??= refresh().finally(() => { pending = undefined; }));
      signal.throwIfAborted();
      requestSignal?.throwIfAborted();
      return data;
    },
    async drain() {
      shutdown.abort();
      await pending?.catch(() => {});
    }
  };
}

export function quotaOperation(invoke: AgentOperationInvoker, modelSharingForRequest: AgentManagerHostPorts["modelSharingForRequest"]): ApiOperationDefinition {
  const empty = { type: "object", additionalProperties: false };
  const error = { mediaType: "application/json", schema: { type: "object", required: ["code"], properties: { code: { const: -1 } } } };
  const bucket = { ...empty, required: ["windowMinutes", "remainingFraction", "resetsAt"], properties: {
    windowMinutes: { type: "integer", minimum: 1 }, remainingFraction: { type: "number", minimum: 0, maximum: 1 },
    resetsAt: { type: ["string", "null"], format: "date-time" }
  } };
  const group = { ...empty, required: ["name", "buckets"], properties: {
    name: { type: "string" }, buckets: { type: "array", items: bucket }
  } };
  return {
    contract: {
      operationId: "agent.adapters.antigravityCli.quota.read", contractVersion: "1.0.0",
      method: "GET", pathTemplate: "/api/agent-adapters/antigravityCli/quota", exposure: "public", transport: "http",
      description: "Read quota percentages and reset times for each model group in the local Antigravity CLI.",
      request: { path: empty, query: { ...empty, properties: { refresh: { enum: ["1"] } } },
        headers: { type: "object" }, body: { kind: "none" }, deadlineMs: 75_000 },
      responses: {
        "200": { mediaType: "application/json", schema: { ...empty, required: ["code", "data"], properties: {
          code: { const: 0 }, data: { ...empty, required: ["groups"], properties: { groups: { type: "array", items: group } } }
        } } },
        "403": error, "503": error
      },
      effects: { mode: "read", description: "Reads agy usage without starting a model turn." },
      recovery: { strategy: "repeatable-read", description: "Refresh usage from the same Antigravity CLI owner." },
      validators: []
    },
    async handler(input) {
      const headers = { "Cache-Control": "private, no-store" };
      const denied = { status: 403, headers, body: { code: -1 } };
      if (!localModelSettingsRequestAllowed(input.request)) return denied;
      const invocation = { signal: input.signal, assertCurrent: () => input.signal?.throwIfAborted() };
      try {
        const sharing = modelSharingForRequest?.(input.request);
        const catalog = sharing ? await invoke<{ models: { id: string }[] }>("models.list", {}, invocation) : undefined;
        const visible = (name: string) => !sharing || catalog?.models.some(({ id }) =>
          families.some(family => family.name === name && family.model.test(id)) && sharing("llm", `cli:${cliAdapterType}:${id}`));
        if (!families.some(group => visible(group.name))) return denied;
        const quota = await invoke<Quota>("quota.read", { refresh: input.query.refresh }, invocation);
        invocation.assertCurrent();
        if (!localModelSettingsRequestAllowed(input.request)) return denied;
        const groups = quota.groups.filter(group => visible(group.name));
        return { status: 200, headers, body: { code: 0, data: { groups } } };
      } catch (error) {
        if (input.signal?.aborted) throw error;
        return { status: 503, headers, body: { code: -1 } };
      }
    }
  };
}
