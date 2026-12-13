import { createHash } from "node:crypto";
import { isAgentDeliveryMode, type AgentDeliveryMode } from "../shared/agentDeliveryTarget.js";
import type { AgentThreadRequest, AgentThreadRequestOptions } from "../agentThreads.js";
import type { CodexDesktopReasoningEffort } from "../agentAdapters/codexContracts.js";
import type { CodexTurnSandbox } from "../agentAdapters/codexContracts.js";
import { normalizeLocalDeliveryImages, snapshotLocalDeliveryImages, type LocalDeliveryImage } from "./localDeliveryImages.js";
import { agentSessionUsesOwnerDirectory } from "../agentAdapters/managerInvocation.js";

/** Immutable per-delivery snapshot; owner identity and live permissions are separate. */
export type EndpointExecutionOptions = {
  localImages?: LocalDeliveryImage[];
  cwd?: string;
  model?: string;
  reasoningEffort?: CodexDesktopReasoningEffort;
  /** Compatibility input only: Desktop retains its own sandbox and approval policy. */
  sandbox?: CodexTurnSandbox;
  dshDeliveryMode?: "queue" | "steer";
  codexDeliveryMode?: AgentDeliveryMode;
  workbuddyDeliveryMode?: "steer" | "direct";
  /** MiniMax Code keeps its own session context; queue is the only reachable busy-session behavior. */
  minimaxCodeDeliveryMode?: AgentDeliveryMode;
  /** Local DSH owner address captured when the delivery is prepared. */
  dshBaseUrl?: string;
  grokBotDelivery?: AgentThreadRequest["grokBotDelivery"];
};

function boundedText(value: unknown, name: string, max: number): string {
  if (typeof value !== "string" || !value.trim() || value.length > max || value.includes("\0")) {
    throw new Error(`Invalid endpoint execution ${name}.`);
  }
  return value.trim();
}

/** Canonical ordering and strict fields prevent silent option drops at transport boundaries. */
export function normalizeEndpointExecutionOptions(value: unknown): EndpointExecutionOptions {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Endpoint execution options are required.");
  const input = value as Record<string, unknown>;
  const fields = ["cwd", "model", "reasoningEffort", "sandbox", "dshDeliveryMode", "codexDeliveryMode", "workbuddyDeliveryMode", "minimaxCodeDeliveryMode", "dshBaseUrl", "grokBotDelivery", "localImages"];
  if (Object.keys(input).some(key => !fields.includes(key))) throw new Error("Unsupported endpoint execution option.");
  const result: EndpointExecutionOptions = input.cwd === undefined ? {} : { cwd: boundedText(input.cwd, "cwd", 32_768) };
  if (input.model !== undefined) result.model = boundedText(input.model, "model", 500);
  if (input.reasoningEffort !== undefined) {
    if (!["none", "minimal", "low", "medium", "high", "xhigh", "max", "ultra"].includes(String(input.reasoningEffort))) {
      throw new Error("Invalid endpoint execution reasoningEffort.");
    }
    result.reasoningEffort = input.reasoningEffort as CodexDesktopReasoningEffort;
  }
  if (input.sandbox !== undefined) {
    if (!["read-only", "workspace-write", "danger-full-access"].includes(String(input.sandbox))) throw new Error("Invalid endpoint execution sandbox.");
    result.sandbox = input.sandbox as CodexTurnSandbox;
  }
  if (input.dshDeliveryMode !== undefined) {
    if (input.dshDeliveryMode !== "queue" && input.dshDeliveryMode !== "steer") throw new Error("Invalid endpoint execution dshDeliveryMode.");
    result.dshDeliveryMode = input.dshDeliveryMode;
  }
  if (input.codexDeliveryMode !== undefined) {
    if (!isAgentDeliveryMode(input.codexDeliveryMode)) throw new Error("Invalid endpoint execution codexDeliveryMode.");
    result.codexDeliveryMode = input.codexDeliveryMode;
  }
  if (input.workbuddyDeliveryMode !== undefined) {
    if (input.workbuddyDeliveryMode !== "steer" && input.workbuddyDeliveryMode !== "direct") throw new Error("Invalid endpoint execution workbuddyDeliveryMode.");
    result.workbuddyDeliveryMode = input.workbuddyDeliveryMode;
  }
  if (input.minimaxCodeDeliveryMode !== undefined) {
    if (!isAgentDeliveryMode(input.minimaxCodeDeliveryMode)) throw new Error("Invalid endpoint execution minimaxCodeDeliveryMode.");
    result.minimaxCodeDeliveryMode = input.minimaxCodeDeliveryMode;
  }
  if (input.dshBaseUrl !== undefined) {
    const baseUrl = boundedText(input.dshBaseUrl, "dshBaseUrl", 2048).replace(/\/+$/, "");
    const url = new URL(baseUrl);
    if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) throw new Error("Invalid DSH owner URL.");
    result.dshBaseUrl = baseUrl;
  }
  if (input.grokBotDelivery !== undefined) {
    const delivery = input.grokBotDelivery as Record<string, unknown>;
    if (!delivery || typeof delivery !== "object" || Array.isArray(delivery)
      || Object.keys(delivery).some(key => !["deliveryType", "sendMode", "senderAgentId"].includes(key))
      || !["private", "group"].includes(String(delivery.deliveryType)) || !["direct", "identity"].includes(String(delivery.sendMode))) {
      throw new Error("Invalid Grok Bot delivery options.");
    }
    if (delivery.sendMode === "direct" && delivery.senderAgentId !== undefined) throw new Error("Direct delivery cannot carry a sender identity.");
    result.grokBotDelivery = { deliveryType: delivery.deliveryType as "private" | "group", sendMode: delivery.sendMode as "direct" | "identity",
      ...(delivery.sendMode === "identity" ? { senderAgentId: boundedText(delivery.senderAgentId, "senderAgentId", 4096) } : {}) };
  }
  if (input.localImages !== undefined) result.localImages = normalizeLocalDeliveryImages(input.localImages);
  return result;
}

export function endpointExecutionOptionsHash(value: unknown): string {
  return createHash("sha256").update(JSON.stringify(normalizeEndpointExecutionOptions(value))).digest("hex");
}

export function resolveEndpointDeliveryModes(request: AgentThreadRequest, defaultDeliveryMode?: AgentDeliveryMode) {
  const explicit = request.deliveryMode;
  if (explicit !== undefined && !isAgentDeliveryMode(explicit)) throw new Error("Invalid deliveryMode. Use steer or queue.");
  if (explicit && (request.codexDeliveryMode || request.dshDeliveryMode || request.workbuddyDeliveryMode || request.minimaxCodeDeliveryMode)) {
    throw new Error("Use deliveryMode by itself or use the existing provider-specific mode.");
  }
  const provider = request.agentAdapter;
  if (explicit && provider !== "codex" && provider !== "dsh" && provider !== "workbuddy" && provider !== "minimaxCode") {
    throw new Error("This Agent provider does not support selecting a delivery mode.");
  }
  const mode = explicit ?? defaultDeliveryMode;
  const dshDeliveryMode = request.dshDeliveryMode ?? (provider === "dsh" ? mode : undefined);
  const codexDeliveryMode = request.codexDeliveryMode ?? (provider === "codex" ? mode : undefined);
  const workbuddyDeliveryMode = request.workbuddyDeliveryMode ?? (provider === "workbuddy" && mode === "steer" ? (explicit ? "steer" : "direct") : undefined);
  // MiniMax Code can only join a running turn from the desktop process that owns it.
  // An inherited default therefore becomes queue; only an explicit steer keeps that meaning.
  const minimaxCodeDeliveryMode = request.minimaxCodeDeliveryMode
    ?? (provider === "minimaxCode" ? (explicit === "steer" ? "steer" : "queue") : undefined);
  return { codexDeliveryMode, dshDeliveryMode, workbuddyDeliveryMode, minimaxCodeDeliveryMode };
}

export function resolveEndpointExecutionOptions(request: AgentThreadRequest, ownerWorkspace: string | undefined,
  defaults: AgentThreadRequestOptions["codexDefaults"], defaultDeliveryMode?: AgentDeliveryMode): EndpointExecutionOptions {
  const { codexDeliveryMode, dshDeliveryMode, workbuddyDeliveryMode, minimaxCodeDeliveryMode } = resolveEndpointDeliveryModes(request, defaultDeliveryMode);
  if (request.agentAdapter === "deviceAgent") {
    if (request.cwd !== undefined || request.model !== undefined || request.reasoningEffort !== undefined || request.sandbox !== undefined || request.dshDeliveryMode !== undefined || request.codexDeliveryMode !== undefined || request.workbuddyDeliveryMode !== undefined) {
      throw new Error("Device endpoint uses its own runtime and cannot apply PC execution options.");
    }
    return {};
  }
  const explicitModel = request.model !== undefined;
  const model = explicitModel ? request.model : request.agentAdapter === "codex" ? defaults?.model : undefined;
  const reasoningEffort = request.reasoningEffort ?? (!explicitModel && request.agentAdapter === "codex" ? defaults?.reasoningEffort : undefined);
  const usesOwnerDirectory = agentSessionUsesOwnerDirectory(request.agentAdapter);
  const options = normalizeEndpointExecutionOptions({ cwd: request.cwd ?? (usesOwnerDirectory ? ownerWorkspace : undefined),
    ...(request.imagePaths?.length ? { localImages: snapshotLocalDeliveryImages(request.imagePaths) } : {}),
    ...(model !== undefined ? { model } : {}), ...(reasoningEffort !== undefined ? { reasoningEffort } : {}),
    ...(request.sandbox !== undefined ? { sandbox: request.sandbox } : {}),
    ...(dshDeliveryMode !== undefined ? { dshDeliveryMode } : {}),
    ...(codexDeliveryMode !== undefined ? { codexDeliveryMode } : {}),
    ...(workbuddyDeliveryMode !== undefined ? { workbuddyDeliveryMode } : {}),
    ...(minimaxCodeDeliveryMode !== undefined ? { minimaxCodeDeliveryMode } : {}),
    ...(request.agentAdapter === "dsh" && request.dshBaseUrl?.trim() ? { dshBaseUrl: request.dshBaseUrl } : {}) });
  if (usesOwnerDirectory && !options.cwd) throw new Error("This PC endpoint requires its actual owner execution directory.");
  if (request.agentAdapter !== "codex" && (options.model !== undefined || options.reasoningEffort !== undefined || options.sandbox !== undefined)) {
    throw new Error("This endpoint provider cannot apply model, reasoningEffort or sandbox through the prepared delivery contract.");
  }
  if (options.reasoningEffort && !options.model) throw new Error("Reasoning effort requires an explicit or target Route model; owner settings were not changed.");
  if (request.agentAdapter !== "dsh" && options.dshDeliveryMode !== undefined) throw new Error("dshDeliveryMode is only supported by DSH.");
  if (request.agentAdapter !== "codex" && options.codexDeliveryMode !== undefined) throw new Error("codexDeliveryMode is only supported by Codex.");
  if (request.agentAdapter !== "workbuddy" && options.workbuddyDeliveryMode !== undefined) throw new Error("workbuddyDeliveryMode is only supported by WorkBuddy.");
  if (request.agentAdapter !== "minimaxCode" && options.minimaxCodeDeliveryMode !== undefined) throw new Error("minimaxCodeDeliveryMode is only supported by MiniMax Code.");
  return options;
}
