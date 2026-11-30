import { planActivationStatus } from "../planState.js";
import type { IncomingMessage } from "node:http";
import { hasAuthenticatedConnectionRequest } from "./connectionRequestAccess.js";
import { getTrustedLanAgentSource } from "./lanAgentBodyAuthority.js";
import type { LanAgentRegistry } from "./lanAgentRegistry.js";
export function computerAgentSourceId(nodeId: string, provider?: string, sessionId?: string): string {
  return JSON.stringify([nodeId, provider ?? null, sessionId ?? null]);
}

export function readComputerAgentIdentity(request: IncomingMessage, body?: Record<string, unknown>) {
  const fromPair = (type: unknown, id: unknown) => {
    const agentType = typeof type === "string" ? type.trim() : "";
    const taskId = typeof id === "string" ? id.trim() : "";
    return agentType && taskId ? { agentType, taskId } : undefined;
  };
  return fromPair(request.headers["x-rabiroute-agent-type"], request.headers["x-rabiroute-session-id"])
    ?? fromPair(body?.agentType, body?.id);
}

export function computerAgentSession(request: IncomingMessage, localInstanceId: string, body?: Record<string, unknown>) {
  const admitted = getTrustedLanAgentSource(request);
  if (!admitted && !hasAuthenticatedConnectionRequest(request)) return undefined;
  const identity = readComputerAgentIdentity(request, body);
  if (!identity) return undefined;
  const { agentType, taskId } = identity;
  return { ...identity, sourceId: computerAgentSourceId(admitted?.nodeId ?? localInstanceId, agentType, taskId), sourceLabel: admitted?.sessionName || agentType };
}
type ComputerPlan = Parameters<typeof planActivationStatus>[0] & {
  id?: string; taskBinding?: {agentType: string; sessionId: string; instanceBinding?: {instanceId: string; ownerDeviceId?: string}};
};
/** A plan ending is business evidence; a model turn ending is not. No task/address is invented. */
export async function endComputerTrackingForPlan(plan: ComputerPlan, registry: Pick<LanAgentRegistry,"listInstances"|"endComputerTask">,
  localDeviceId: string, diagnostic: (instanceId:string,error:unknown)=>void): Promise<void> {
  if (planActivationStatus(plan) === "进行中") return;
  const binding=plan.taskBinding, source=binding?.instanceBinding;
  if (!binding?.sessionId || !source?.instanceId || source.ownerDeviceId && source.ownerDeviceId !== localDeviceId) return;
  const sourceId=computerAgentSourceId(source.instanceId,binding.agentType,binding.sessionId);
  const targets=registry.listInstances().filter(row=>row.connected && row.computerCapabilities?.includes("annotation"));
  await Promise.all(targets.map(async row=>{try{await registry.endComputerTask(row.instanceId,binding.sessionId,sourceId);}catch(error){diagnostic(row.instanceId,error);}}));
}
