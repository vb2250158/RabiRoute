import type { ApiOperationDefinition, ApiOperationResult } from "@rabiroute/host-api/manager/apiOperationContract";
import { createAgentProviderControlOperationContract as contract } from "@rabiroute/host-api/shared/agentProviderControlContract";

const json = (schema: Record<string, unknown>) => ({ mediaType: "application/json", schema });
const failure = {
  type: "object",
  additionalProperties: false,
  required: ["ok"],
  properties: { ok: { const: false }, error: { type: "string" } }
} as const;
const success = { type: "object", additionalProperties: true } as const;

export type WarpControlOperationsContext = Readonly<{
  getWarpStatus(): Promise<Record<string, unknown>>;
  openWarp(request: Readonly<{ executable?: string; workspace?: string }>): Record<string, unknown> | Promise<Record<string, unknown>>;
}>;

/**
 * Two read/act contracts for the manual-handoff adapter. Neither can deliver a message:
 * `status` only stats documented local paths and reports the closed programmatic
 * surfaces, and `open` only launches the user's own Warp window through a documented deep
 * link or executable. There is no prompt, session or turn endpoint to publish.
 */
export function createWarpControlOperations(context: WarpControlOperationsContext): readonly ApiOperationDefinition[] {
  return [
    {
      contract: contract(
        "manager.agent.warp.status",
        "GET",
        "/api/agent/warp-status",
        "Read Warp app and Warp Agent CLI discovery, documented configuration paths, the closed programmatic surface inventory and the manual-handoff capabilities without installing, logging in or opening Warp.",
        { "200": json(success), "500": json(failure) },
        {
          mode: "read",
          description: "Stats the documented Warp install and `~/.warp` paths, inspects the Warp Agent CLI launcher, and reports which programmatic surfaces exist. It never launches Warp, writes configuration or reads conversation content."
        },
        {
          strategy: "repeatable-read",
          description: "Read the same native status again. A documented config folder or a `warp` launcher on PATH does not prove that a prompt was delivered or that an agent turn ran."
        }
      ),
      handler: async (input): Promise<ApiOperationResult> => {
        try {
          input.signal?.throwIfAborted();
          return { status: 200, body: await context.getWarpStatus() };
        } catch (error) {
          return { status: 500, body: { ok: false, error: error instanceof Error ? error.message : String(error) } };
        }
      }
    },
    {
      contract: contract(
        "manager.agent.warp.open",
        "POST",
        "/api/agent/warp-open",
        "Open the user's Warp window, optionally on a workspace folder, using the documented `warp://action/new_window` deep link or a configured executable. This is a handoff target only and never injects a prompt or claims a Warp conversation.",
        { "200": json(success), "500": json(failure) },
        {
          mode: "open-external-app",
          description: "Launches the configured or discovered Warp executable with an optional existing workspace directory, falling back to the documented deep link on Windows and Linux and `open -a Warp` on macOS. No prompt, conversation or configuration is handed to Warp."
        },
        {
          strategy: "inspect-external-app-no-replay",
          description: "Warp belongs to the user and may already be running; opening it again only focuses or starts it. There is no delivery idempotency key because no message crosses this boundary."
        },
        true
      ),
      handler: async (input): Promise<ApiOperationResult> => {
        try {
          input.signal?.throwIfAborted();
          const body = (input.body ?? {}) as { executable?: unknown; workspace?: unknown };
          const executable = typeof body.executable === "string" ? body.executable : undefined;
          const workspace = typeof body.workspace === "string" ? body.workspace : undefined;
          return {
            status: 200,
            body: await context.openWarp({
              ...(executable ? { executable } : {}),
              ...(workspace ? { workspace } : {})
            })
          };
        } catch (error) {
          return { status: 500, body: { ok: false, error: error instanceof Error ? error.message : String(error) } };
        }
      }
    }
  ];
}
