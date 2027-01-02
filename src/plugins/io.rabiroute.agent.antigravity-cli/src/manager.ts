import { mkdtemp, rmdir } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { cliAdapterType, runTurn } from "./acp.js";
import { scanAntigravityCli } from "./discovery.js";
import { antigravityModelIdPattern } from "./models.js";
import { createModelCatalogCache } from "./modelCatalogCache.js";
import { createQuotaReader, quotaOperation } from "./quota.js";
import { createWorkbenchTextOperations } from "./workbenchText.js";
import { createAntigravityCliSessionOperations } from "./sessions.js";
import { commonManagerOperations, createAgentScanOperations, type AgentOperationInvoker, type AgentOwnedManager } from "@rabiroute/host-api/agentAdapters/managerNativeOperations";
import type { ApiOperationDefinition } from "@rabiroute/host-api/manager/apiOperationContract";
import type { AgentManagerHostPorts, AgentManagerImplementationOptions } from "@rabiroute/host-api/manager/agentManagerHostPorts";
import type { AgentManagerDescriptor } from "@rabiroute/host-api/manager/agentManagerProviders";

type InteractiveTurn = { routeId: string; cwd: string; sessionId?: string; prompt: string };

function modelOperations(invoke: AgentOperationInvoker, modelSharingForRequest: AgentManagerHostPorts["modelSharingForRequest"]): ApiOperationDefinition[] {
  const empty = { type: "object", additionalProperties: false };
  const json = { mediaType: "application/json", schema: { type: "object", additionalProperties: true } };
  return [false, true].map<ApiOperationDefinition>(test => ({
    contract: {
      operationId: test ? "agent.adapters.antigravityCli.models.test" : "agent.adapters.antigravityCli.models.list",
      contractVersion: "1.0.0", method: test ? "POST" : "GET",
      pathTemplate: `/api/agent-adapters/antigravityCli/models${test ? "/test" : ""}`,
      description: test ? "Run the selected native Antigravity model once with a fixed verification prompt." : "Read models advertised by the local Antigravity CLI.",
      exposure: test ? "internal" : "public", transport: "http",
      request: { path: empty, query: test ? empty : { ...empty, properties: { refresh: { enum: ["1", "pending"] } } },
        headers: { type: "object" }, deadlineMs: test ? 160_000 : 60_000,
        body: test ? { kind: "json", maxBytes: 1024, schema: { ...empty, required: ["modelId"],
          properties: { modelId: { type: "string", pattern: antigravityModelIdPattern } } } } : { kind: "none" } },
      responses: { "200": json, "409": json },
      effects: { mode: test ? "execute" : "explicit-scan", description: test ? "Executes one user-requested native verification turn." : "Reads the installed CLI model list." },
      recovery: { strategy: test ? "owner-read" : "repeatable-read", description: test ? "Check the original native session before retrying an uncertain test." : "Refresh the list from the same CLI owner." },
      validators: []
    },
    async handler(input) {
      try {
        const payload = test ? input.body : { refresh: input.query.refresh };
        const sharing = test ? undefined : modelSharingForRequest?.(input.request);
        const body = await invoke(test ? "models.test" : "models.list", payload ?? {}, { signal: input.signal, assertCurrent: () => input.signal?.throwIfAborted() });
        if (!sharing) return { status: 200, body };
        const catalog = body as Awaited<ReturnType<ReturnType<typeof createModelCatalogCache>["read"]>>;
        const models = catalog.models.filter(model => sharing("llm", `cli:${cliAdapterType}:${model.id}`));
        return { status: 200, body: { ...catalog, models } };
      } catch (error) {
        const details = error as { code?: string; sessionId?: string };
        return { status: 409, ...(details.code === "AGENT_DELIVERY_UNCONFIRMED" ? { mutationOutcome: "unknown" as const } : {}),
          body: { message: error instanceof Error ? error.message : String(error), code: details.code, sessionId: details.sessionId } };
      }
    }
  }));
}

export function createManager(options: AgentManagerImplementationOptions, descriptor: AgentManagerDescriptor, signal: AbortSignal): AgentOwnedManager {
  const activeRoutes = new Set<string>();
  const catalog = createModelCatalogCache({
    file: path.join(options.runtimeLayout?.stateRoot ?? options.host.rootDir, "data", "plugins",
      "io.rabiroute.agent.antigravity-cli", "model-catalog.json"),
    signal, readOnly: () => options.host.readOnly(),
  });
  const quota = createQuotaReader(signal);
  let modelTestActive = false;
  return {
    async dispose() { await Promise.all([catalog.drain(), quota.drain()]); },
    operations: {
      ...commonManagerOperations(options, descriptor, signal),
      ...createAntigravityCliSessionOperations(signal, () => options.host.readOnly()),
      ...createWorkbenchTextOperations(catalog),
      async scan(_payload, invocation) {
        invocation?.assertCurrent?.();
        const scanSignal = invocation?.signal ? AbortSignal.any([signal, invocation.signal]) : signal;
        const result = await scanAntigravityCli({ signal: scanSignal });
        invocation?.assertCurrent?.();
        return result;
      },
      "models.list": (payload: { refresh?: "1" | "pending" } | undefined, invocation) =>
        catalog.read(payload?.refresh === "1" ? "refresh" : payload?.refresh === "pending" ? "wait" : "cached", invocation?.signal),
      "quota.read": (payload: { refresh?: "1" } | undefined, invocation) =>
        quota.read(payload?.refresh === "1", invocation?.signal),
      async "models.test"({ modelId }: { modelId: string }, invocation) {
        const assertCurrent = () => {
          invocation?.assertCurrent?.();
          signal.throwIfAborted();
          if (options.host.readOnly()) throw new Error("Manager is read-only.");
        };
        assertCurrent();
        if (modelTestActive) throw new Error("Antigravity CLI 正在执行上一次连接测试。");
        modelTestActive = true;
        let cwd: string | undefined;
        try {
          cwd = await mkdtemp(path.join(os.tmpdir(), "rabi-antigravity-model-test-"));
          const result = await runTurn({ cwd, modelId, prompt: "Reply with exactly RABI_MODEL_OK.", assertCurrent,
            signal: invocation?.signal ? AbortSignal.any([signal, invocation.signal]) : signal });
          return { ...result, ok: result.stopReason === "end_turn" && result.text.trim() === "RABI_MODEL_OK" };
        } finally {
          if (cwd) await rmdir(cwd).catch(() => {});
          modelTestActive = false;
        }
      },
      async "turn.interactive"(body: InteractiveTurn, invocation) {
        const assertCurrent = () => {
          invocation?.assertCurrent?.();
          signal.throwIfAborted();
          if (options.host.readOnly()) throw new Error("Manager is read-only.");
        };
        assertCurrent();
        const route = [...options.host.getRuntimes()].map(runtime => runtime.definition).find(definition => definition.id === body.routeId);
        if (!route?.agentAdapters?.includes(cliAdapterType)) throw new Error("请先在当前路由添加并保存 Antigravity CLI。");
        if (activeRoutes.has(body.routeId)) throw new Error("此路由的 Antigravity CLI 正在处理上一条消息。");
        activeRoutes.add(body.routeId);
        try {
          return await runTurn({ ...body, assertCurrent, signal: invocation?.signal ? AbortSignal.any([signal, invocation.signal]) : signal });
        } finally {
          activeRoutes.delete(body.routeId);
        }
      }
    },
    apiOperations: invoke => [...createAgentScanOperations(cliAdapterType, {}, invoke), ...modelOperations(invoke, options.host.modelSharingForRequest),
      quotaOperation(invoke, options.host.modelSharingForRequest), {
      contract: {
        operationId: "agent.adapters.antigravityCli.interactive.turn",
        contractVersion: "1.0.0", method: "POST", pathTemplate: "/api/agent-adapters/antigravityCli/interactive-turn",
        description: "Send one user-entered turn using the official Antigravity ACP client integration.",
        exposure: "internal", transport: "http",
        request: {
          path: { type: "object", additionalProperties: false }, query: { type: "object", additionalProperties: false },
          headers: { type: "object" }, deadlineMs: 610_000,
          body: { kind: "json", maxBytes: 128_000, schema: {
            type: "object", required: ["routeId", "cwd", "prompt"], additionalProperties: false,
            properties: { routeId: { type: "string", minLength: 1 }, cwd: { type: "string", minLength: 1 },
              sessionId: { type: "string", minLength: 1 }, prompt: { type: "string", minLength: 1 } }
          } }
        },
        responses: {
          "200": { mediaType: "application/json", schema: { type: "object", additionalProperties: true } },
          "409": { mediaType: "application/json", schema: { type: "object", additionalProperties: true } }
        },
        effects: { mode: "execute", description: "Starts one turn in the selected Antigravity CLI session." },
        recovery: { strategy: "owner-read", description: "After an uncertain result, inspect the returned Antigravity CLI session; do not automatically resend." },
        validators: []
      },
      async handler(input) {
        try {
          return { status: 200, body: await invoke("turn.interactive", input.body, {
            signal: input.signal, assertCurrent: () => input.signal?.throwIfAborted()
          }) };
        } catch (error) {
          const details = error as { code?: string; sessionId?: string };
          return { status: 409, ...(details.code === "AGENT_DELIVERY_UNCONFIRMED" ? { mutationOutcome: "unknown" as const } : {}),
            body: { message: error instanceof Error ? error.message : String(error), code: details.code, sessionId: details.sessionId } };
        }
      }
    }]
  };
}
