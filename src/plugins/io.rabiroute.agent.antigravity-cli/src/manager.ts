import { cliAdapterType, runTurn } from "./acp.js";
import { scanAntigravityCli } from "./discovery.js";
import { commonManagerOperations, createAgentScanOperations, type AgentOwnedManager } from "@rabiroute/host-api/agentAdapters/managerNativeOperations";
import type { AgentManagerImplementationOptions } from "@rabiroute/host-api/manager/agentManagerHostPorts";
import type { AgentManagerDescriptor } from "@rabiroute/host-api/manager/agentManagerProviders";

type InteractiveTurn = { routeId: string; cwd: string; sessionId?: string; prompt: string };

export function createManager(options: AgentManagerImplementationOptions, descriptor: AgentManagerDescriptor, signal: AbortSignal): AgentOwnedManager {
  const activeRoutes = new Set<string>();
  return {
    operations: {
      ...commonManagerOperations(options, descriptor, signal),
      async scan(_payload, invocation) {
        invocation?.assertCurrent?.();
        const scanSignal = invocation?.signal ? AbortSignal.any([signal, invocation.signal]) : signal;
        const result = await scanAntigravityCli({ signal: scanSignal });
        invocation?.assertCurrent?.();
        return result;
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
    apiOperations: invoke => [...createAgentScanOperations(cliAdapterType, {}, invoke), {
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
