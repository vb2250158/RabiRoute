import { createHash } from "node:crypto";
import { isAgentDeliveryMode, type AgentDeliveryMode } from "../shared/agentDeliveryTarget.js";
import { agentDeliverySupport, agentDeliveryFields, agentDeliveryFieldOwner } from "../shared/agentDeliverySupport.js";
import { agentExecutionControls } from "../shared/agentExecutionControls.js";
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

/**
 * 把投递方式决议成本次请求要用的端方字段。
 *
 * 这里**不认任何具体端名**：谁支持 insert / queue、写哪个字段、未指定时用什么兜底，
 * 全部由各端在启动时通过 `registerAgentDeliverySupport` 登记（见 shared/agentDeliverySupport.ts）。
 * 新增一个端支持选择投递方式时，只改它自己的 manifest 与注册，不需要回来改这个函数。
 */
export function resolveEndpointDeliveryModes(request: AgentThreadRequest, defaultDeliveryMode?: AgentDeliveryMode) {
  const explicit = request.deliveryMode;
  if (explicit !== undefined && !isAgentDeliveryMode(explicit)) throw new Error("Invalid deliveryMode. Use steer or queue.");
  if (explicit && (request.codexDeliveryMode || request.dshDeliveryMode || request.workbuddyDeliveryMode || request.minimaxCodeDeliveryMode)) {
    throw new Error("Use deliveryMode by itself or use the existing provider-specific mode.");
  }
  const support = agentDeliverySupport(request.agentAdapter);
  if (explicit && !support) throw new Error("This Agent provider does not support selecting a delivery mode.");
  const mode = explicit ?? defaultDeliveryMode;
  // 端方不支持的方式按「不提要求」处理（保持既有合同：WorkBuddy 收到 queue 时不下发该字段），
  // 汇报与拒绝由调用方的能力检查负责，这里不改成抛错。
  const accepts = (value: string | undefined) => {
    if (value === undefined || !support) return true;
    if (value === "steer") return support.insert;
    if (value === "queue") return support.queue;
    return true; // `direct` 一类端专属值放行，由端自己解释
  };
  const fallback = explicit !== undefined
    ? (accepts(explicit) ? explicit : undefined)
    : support?.fallbackMode ?? mode;
  const resolve = (own: string | undefined, field: string) => {
    // 端专属字段原样透传，好让下游「该字段只属于某端」的校验看得见并报出明确错误；
    // 只有确实属于本端时才按能力收敛。
    if (support?.field !== field) return own;
    const value = own ?? fallback;
    return accepts(value) ? value : undefined;
  };
  return {
    codexDeliveryMode: resolve(request.codexDeliveryMode, "codexDeliveryMode"),
    dshDeliveryMode: resolve(request.dshDeliveryMode, "dshDeliveryMode"),
    workbuddyDeliveryMode: resolve(request.workbuddyDeliveryMode, "workbuddyDeliveryMode"),
    minimaxCodeDeliveryMode: resolve(request.minimaxCodeDeliveryMode, "minimaxCodeDeliveryMode")
  };
}

export function resolveEndpointExecutionOptions(request: AgentThreadRequest, ownerWorkspace: string | undefined,
  defaults: AgentThreadRequestOptions["codexDefaults"], defaultDeliveryMode?: AgentDeliveryMode): EndpointExecutionOptions {
  const { codexDeliveryMode, dshDeliveryMode, workbuddyDeliveryMode, minimaxCodeDeliveryMode } = resolveEndpointDeliveryModes(request, defaultDeliveryMode);
  // 执行选项能力同样查表，不认端名：自管运行时拒绝一切，modelControls 才允许 model/sandbox。
  const controls = agentExecutionControls(request.agentAdapter);
  if (controls.selfManagedRuntime) {
    if (request.cwd !== undefined || request.model !== undefined || request.reasoningEffort !== undefined
      || request.sandbox !== undefined
      || agentDeliveryFields().some(field => (request as Record<string, unknown>)[field] !== undefined)) {
      throw new Error("Device endpoint uses its own runtime and cannot apply PC execution options.");
    }
    return {};
  }
  const explicitModel = request.model !== undefined;
  const model = explicitModel ? request.model : controls.inheritsRouteDefaults ? defaults?.model : undefined;
  const reasoningEffort = request.reasoningEffort
    ?? (!explicitModel && controls.inheritsRouteDefaults ? defaults?.reasoningEffort : undefined);
  const usesOwnerDirectory = agentSessionUsesOwnerDirectory(request.agentAdapter);
  const options = normalizeEndpointExecutionOptions({ cwd: request.cwd ?? (usesOwnerDirectory ? ownerWorkspace : undefined),
    ...(request.imagePaths?.length ? { localImages: snapshotLocalDeliveryImages(request.imagePaths) } : {}),
    ...(model !== undefined ? { model } : {}), ...(reasoningEffort !== undefined ? { reasoningEffort } : {}),
    ...(request.sandbox !== undefined ? { sandbox: request.sandbox } : {}),
    ...(dshDeliveryMode !== undefined ? { dshDeliveryMode } : {}),
    ...(codexDeliveryMode !== undefined ? { codexDeliveryMode } : {}),
    ...(workbuddyDeliveryMode !== undefined ? { workbuddyDeliveryMode } : {}),
    ...(minimaxCodeDeliveryMode !== undefined ? { minimaxCodeDeliveryMode } : {}),
    ...(controls.connectionFields.includes("dshBaseUrl") && request.dshBaseUrl?.trim() ? { dshBaseUrl: request.dshBaseUrl } : {}) });
  if (usesOwnerDirectory && !options.cwd) throw new Error("This PC endpoint requires its actual owner execution directory.");
  if (!controls.modelControls && (options.model !== undefined || options.reasoningEffort !== undefined || options.sandbox !== undefined)) {
    throw new Error("This endpoint provider cannot apply model, reasoningEffort or sandbox through the prepared delivery contract.");
  }
  if (options.reasoningEffort && !options.model) throw new Error("Reasoning effort requires an explicit or target Route model; owner settings were not changed.");
  // 端专属投递字段只允许出现在它自己的端上。字段归属由登记表反查，这里不列举端名，
  // 新增一个带专属字段的端时只改它自己的 manifest。
  for (const field of agentDeliveryFields()) {
    const value = (options as Record<string, unknown>)[field];
    if (value === undefined) continue;
    const owner = agentDeliveryFieldOwner(field);
    if (owner && owner.type !== request.agentAdapter) {
      throw new Error(`${field} is only supported by ${owner.label}.`);
    }
  }
  return options;
}
