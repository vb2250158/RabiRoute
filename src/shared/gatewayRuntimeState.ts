const gatewayLifecycleStates = ["stopped", "starting", "ready", "blocked", "failed", "stopping"] as const;

export type GatewayRuntimeState = Readonly<{
  id: string;
  lifecycleState: typeof gatewayLifecycleStates[number];
  running: boolean;
  pid: number | null;
  startedAt: string | null;
  stoppedAt: string | null;
}>;

/** Runtime messages may also contain diagnostics. Only merge the lifecycle fields. */
export function readGatewayRuntimeState(value: unknown): GatewayRuntimeState | undefined {
  if (!value || typeof value !== "object") return;
  const input = value as Record<string, unknown>;
  const lifecycleState = gatewayLifecycleStates.find(state => state === input.lifecycleState);
  if (typeof input.id !== "string" || !input.id || !lifecycleState) return;
  return {
    id: input.id,
    lifecycleState,
    running: lifecycleState === "ready",
    pid: typeof input.pid === "number" ? input.pid : null,
    startedAt: typeof input.startedAt === "string" ? input.startedAt : null,
    stoppedAt: typeof input.stoppedAt === "string" ? input.stoppedAt : null
  };
}
