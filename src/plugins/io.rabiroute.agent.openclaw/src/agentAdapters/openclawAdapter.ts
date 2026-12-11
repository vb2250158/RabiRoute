import { config } from "@rabiroute/host-api/config";
import { reportAgentState } from "@rabiroute/host-api/agentAdapters/stateReporter";
import type { AgentDeliveryOptions } from "@rabiroute/host-api/agentAdapters/contracts";
import type { RabiDeliveryEnvelope } from "@rabiroute/host-api/shared/rabiMessage";
import { renderRabiDelivery } from "@rabiroute/host-api/shared/rabiMessage";
import { deliverOpenClawAgent, openClawCommandTimeout, type OpenClawDeliveryReport } from "../openclawCli.js";
import { openClawFailureMessage } from "../openclawErrors.js";

export type OpenClawRouteValues = Readonly<{
  agentId: string;
  sessionId: string;
  sessionName: string;
  gatewayUrl: string;
  runtimeRoot: string;
  timeoutMs: number;
}>;

export type OpenClawAdapterState = Record<string, unknown> & {
  agentAdapterType: "openclaw";
  monitorThreadId?: string;
  monitorThreadName: string;
  monitorThreadSource: string;
  notificationCount: number;
  lastNotificationAt?: string;
  lastNotificationError?: string;
  lastNotificationErrorAt?: string;
  lastMessageLength?: number;
  lastInlined?: boolean;
};

/** Route fields arrive as environment projections, so one reader owns their names. */
export function readOpenClawRouteValues(env: NodeJS.ProcessEnv = process.env): OpenClawRouteValues {
  return {
    agentId: env.RABIROUTE_OPENCLAW_AGENT_ID?.trim() || "main",
    sessionId: env.RABIROUTE_OPENCLAW_SESSION_ID?.trim() || "",
    sessionName: env.RABIROUTE_OPENCLAW_SESSION_NAME?.trim() || "OpenClaw",
    gatewayUrl: env.RABIROUTE_OPENCLAW_GATEWAY_URL?.trim() || "",
    runtimeRoot: env.RABIROUTE_OPENCLAW_RUNTIME_ROOT?.trim() || "",
    timeoutMs: openClawCommandTimeout(env)
  };
}

let memoryState: OpenClawAdapterState = baseState(readOpenClawRouteValues());

function baseState(route: OpenClawRouteValues): OpenClawAdapterState {
  return {
    agentAdapterType: "openclaw",
    monitorThreadName: route.sessionName,
    monitorThreadSource: route.sessionId || route.agentId,
    notificationCount: 0
  };
}

function writeState(state: OpenClawAdapterState): void {
  memoryState = state;
  reportAgentState("openclaw", state);
}

export function readOpenClawAdapterState(): OpenClawAdapterState {
  return memoryState;
}

/** Serialize turns: OpenClaw sessions reject concurrent agent runs on the same key. */
let deliveryQueue: Promise<unknown> = Promise.resolve();

export type OpenClawNotifyOptions = Readonly<
  Pick<AgentDeliveryOptions, "threadId" | "workspace"> & {
    /** Explicit route values; defaults to the environment projection. */
    route?: OpenClawRouteValues;
    promptDir?: string;
    deliveryId?: string;
  }
>;

export async function notifyOpenClaw(message: string, options: OpenClawNotifyOptions = {}): Promise<OpenClawDeliveryReport> {
  const run = deliveryQueue.catch(() => undefined).then(() => notifyOpenClawInternal(message, options));
  deliveryQueue = run.catch(() => undefined);
  return run;
}

async function notifyOpenClawInternal(message: string, options: OpenClawNotifyOptions): Promise<OpenClawDeliveryReport> {
  const route = options.route ?? readOpenClawRouteValues();
  const sessionId = options.threadId?.trim() || route.sessionId;
  const promptDir = options.promptDir ?? (config.dataDir ? `${config.dataDir}/openclaw-prompts` : undefined);
  const state = memoryState;
  try {
    const report = await deliverOpenClawAgent({
      message,
      sessionId,
      agentId: route.agentId,
      deliveryId: options.deliveryId,
      gatewayUrl: route.gatewayUrl,
      runtimeRoot: route.runtimeRoot || undefined,
      timeoutMs: route.timeoutMs,
      ...(promptDir ? { promptDir } : {})
    });
    writeState({
      ...state,
      monitorThreadId: sessionId || undefined,
      monitorThreadName: route.sessionName,
      monitorThreadSource: report.gatewayUrl,
      notificationCount: (state.notificationCount ?? 0) + 1,
      lastNotificationAt: new Date().toISOString(),
      lastNotificationError: undefined,
      lastNotificationErrorAt: undefined,
      lastMessageLength: report.messageLength,
      lastInlined: report.inlined
    });
    return report;
  } catch (error) {
    writeState({
      ...state,
      monitorThreadId: sessionId || undefined,
      monitorThreadName: route.sessionName,
      monitorThreadSource: route.gatewayUrl || route.agentId,
      lastNotificationError: openClawFailureMessage(error),
      lastNotificationErrorAt: new Date().toISOString(),
      lastMessageLength: message.length
    });
    throw error;
  }
}

/** Adapter entry point used by the owned Agent operations. */
export function createOpenClawAdapter() {
  return {
    async deliver(envelope: RabiDeliveryEnvelope, options?: AgentDeliveryOptions): Promise<void> {
      await notifyOpenClaw(renderRabiDelivery(envelope), {
        deliveryId: envelope.deliveryId,
        ...(options?.threadId ? { threadId: options.threadId } : {}),
        ...(options?.workspace ? { workspace: options.workspace } : {})
      });
    }
  };
}
