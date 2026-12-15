import { ApiContractError } from "./apiOperationContract.js";
import { createHash } from "node:crypto";
import type { IncomingMessage } from "node:http";
import { readComputerAgentIdentity } from "./computerTaskLifecycle.js";
import { getTrustedLanAgentSource } from "./lanAgentBodyAuthority.js";
import { DEVICE_DESKTOP_VIDEO_OPERATION, LAN_AGENT_DESKTOP_VIDEO_OPERATION } from "../shared/peerTunnelContract.js";

const directComputerOperation = "manager.lan-agent.computer.execute";
const localComputerOperation = (id: string) => id === directComputerOperation || id === LAN_AGENT_DESKTOP_VIDEO_OPERATION;
const desktopVideoOperation = (id: string) => id === DEVICE_DESKTOP_VIDEO_OPERATION || id === LAN_AGENT_DESKTOP_VIDEO_OPERATION;
export const deviceControlOperations = ["manager.device-control.execute", directComputerOperation, DEVICE_DESKTOP_VIDEO_OPERATION, LAN_AGENT_DESKTOP_VIDEO_OPERATION];

type DeviceControlCall = { controlAction?: string; intent?: string; targetKey?: string; agentType?: string; sessionId?: string; controllerDeviceId?: string; agentName?: string; webgui?: boolean; webDesktop?: boolean };
const observed = new WeakMap<IncomingMessage, DeviceControlCall>();
const peerIntents = new WeakMap<IncomingMessage, string>();

const forwardedWebGui = new WeakSet<IncomingMessage>();
export function markForwardedWebGui(request: IncomingMessage): void {
  forwardedWebGui.add(request);
}
function isWebGuiControlRequest(request: IncomingMessage): boolean {
  if (forwardedWebGui.has(request)) return true;
  if (request.headers["x-rabilink-internal-hop"]) return false;
  const origin = request.headers.origin;
  const site = request.headers["sec-fetch-site"];
  if (typeof origin !== "string" || (site && site !== "same-origin")) return false;
  try {
    const url = new URL(origin);
    return (url.protocol === "http:" || url.protocol === "https:") && url.host === request.headers.host;
  } catch { return false; }
}

export function recordTrustedPeerComputerIntent(request: IncomingMessage, value: string): void {
  if (!/^[a-zA-Z0-9_-]{1,1280}$/.test(value)) return;
  const intent = Buffer.from(value, "base64url").toString("utf8").trim();
  if (intent && Array.from(intent).length <= 240) peerIntents.set(request, intent);
}

export function deviceControlCallMetadata(operationId: string, pathname: string, body: Record<string, unknown> = {}): DeviceControlCall {
  const target = body.target as { kind?: string; instanceId?: string; deviceId?: string; bridgeId?: string } | undefined;
  const kind = localComputerOperation(operationId) ? "computer" : target?.kind;
  const id = localComputerOperation(operationId) ? pathname.match(/^\/api\/lan-agent\/instances\/([^/]+)\/(?:computer|desktop-video)$/)?.[1]
    : kind === "computer" ? target?.instanceId : kind === "phone" ? target?.deviceId : kind === "android-display" ? target?.bridgeId : undefined;
  const intent = typeof body.intent === "string" ? Array.from(body.intent.trim()).slice(0, 240).join("") : undefined;
  return { controlAction: typeof body.action === "string" ? body.action.slice(0, 80) : undefined,
    intent: intent || undefined, targetKey: kind && typeof id === "string" && id.length > 0 && id.length <= 256 ? `${kind}:${id}` : undefined };
}

export function observeDeviceControlInput(operationId: string, request: IncomingMessage, pathname: string, input: unknown, instanceId?: string): boolean {
  if (!deviceControlOperations.includes(operationId)) return true;
  const body = input as Record<string, unknown>;
  const metadata = deviceControlCallMetadata(operationId, pathname, body);
  if (localComputerOperation(operationId) && instanceId) metadata.targetKey = `computer:${instanceId}`;
  if (operationId === directComputerOperation) metadata.intent ??= peerIntents.get(request);
  const node = getTrustedLanAgentSource(request);
  const agent = readComputerAgentIdentity(request, body);
  metadata.agentType = agent?.agentType ?? node?.provider;
  metadata.sessionId = agent?.taskId ?? node?.sessionId;
  metadata.controllerDeviceId = node?.nodeId;
  observed.set(request, metadata);
  const source = request.headers["x-rabiroute-call-source"];
  const declaresAgent = node || source === "mcp" || source === "cli" || source === "sdk"
    || request.headers["x-rabiroute-agent-type"] !== undefined || request.headers["x-rabiroute-session-id"] !== undefined
    || body.agentType !== undefined || body.id !== undefined;
  metadata.webgui = !declaresAgent && isWebGuiControlRequest(request);
  metadata.webDesktop = metadata.webgui && validWebDesktopToken(body.webSessionToken);
  if (desktopVideoOperation(operationId) && !metadata.webDesktop && !(metadata.agentType && metadata.sessionId && !body.webSessionToken && metadata.intent)) {
    throw new ApiContractError(403, "COMPUTER_WEB_SESSION_REQUIRED", "webSessionToken", operationId, false, "not_started",
      "Open remote desktop from the authenticated WebGUI");
  }
  if (!metadata.webgui && !(metadata.agentType && metadata.sessionId)) {
    throw new ApiContractError(400, "COMPUTER_AGENT_IDENTITY_REQUIRED", "agentType,id", operationId, false, "not_started",
      "Provide x-rabiroute-agent-type and x-rabiroute-session-id, or the supported agentType and id body fields");
  }
  return metadata.webgui || !metadata.targetKey?.startsWith("computer:") || Boolean(metadata.intent);
}

export function observedDeviceControlInput(request: IncomingMessage): DeviceControlCall | undefined {
  return observed.get(request);
}

/** One explicit execution ID can span many device calls, within its original controller. */
export function deviceExecutionKey(executionId: unknown, source: DeviceControlCall | undefined): string | undefined {
  if (typeof executionId !== "string" || !validWebDesktopToken(executionId) || !source) return undefined;
  const owner = source.webgui ? ["webgui"] : source.agentType && source.sessionId
    ? [source.controllerDeviceId, source.agentType, source.sessionId] : undefined;
  return owner && `execution:${createHash("sha256").update(JSON.stringify([...owner, executionId])).digest("hex")}`;
}

export function webGuiComputerSource(request: IncomingMessage, body: Record<string, unknown> | undefined, ownerId: string) {
  const session = body?.webSessionToken;
  if (!observed.get(request)?.webDesktop || !validWebDesktopToken(session)) return;
  const id = createHash("sha256").update(JSON.stringify([ownerId, session])).digest("hex");
  return { sourceId: `webgui:${id}`, sourceLabel: "WebGUI" };
}

function validWebDesktopToken(value: unknown): value is string {
  return typeof value === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(value);
}
