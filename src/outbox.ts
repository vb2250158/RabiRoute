import { getTimeoutMs } from "./shared/timeoutSettings.js";
import fs from "node:fs";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import type { NapCatEndpoint, OneBotMessage } from "./plugins/io.rabiroute.endpoint.napcat/src/napcat.js";
import { NapCatRequestError, napcatFailureAdvice, projectNapCatDeliveryError } from "./shared/napcatDeliveryError.js";
import type { MessageEndpointEgressProvider, MessageEndpointEgressLease } from "@rabiroute/plugin-sdk";
import { normalizePipelineDefinition, resolvePipeline, type PipelineDefinition, type ResolvedPipeline } from "./pipelines.js";
import type { WeComEndpoint } from "./plugins/io.rabiroute.endpoint.wecom/src/wecom.js";
import type { FeishuEndpoint } from "./plugins/io.rabiroute.endpoint.feishu/src/feishu.js";
import type { QqBotMessageRecord } from "./history.js";
import {
  normalizeRolePanelAttachments,
  type RolePanelAttachment,
  type RolePanelTimelineAppendResult,
  type RolePanelTimelineMessage
} from "./rolePanelTimeline.js";
import { appendRoleChat, archiveRoleChatAttachment, findRoleChatMessage, type RoleChatAttachment } from "./roleChatLedger.js";
import {
  messageAdapterPolicyFor,
  type MessageEndpointType,
  type MessageAdapterPolicies,
  type NormalizedMessageAdapterPolicy,
  type MessagePayloadKind
} from "./shared/gatewayConfigModel.js";
import type { LanguageStyleBinding } from "./shared/languageStyle.js";
import { resolveSpeechRouteProfile } from "./shared/speechControlContract.js";
import {
  appendRabiLinkConversationEntry,
  DEFAULT_RABILINK_CONVERSATION_SPLIT_AFTER_MS
} from "./rabilinkConversationLedger.js";
import {
  appendMessageContextToDir,
  messageContextFromOutboxEvent,
  resolveMessageConversationKey
} from "./messageContextStore.js";
import { recordDataMutationAudit } from "./observability/dataMutationAudit.js";
import { renderMarkdownToPngPages, mermaidDiagramSource, markdownImageSettings, checkMarkdownQuota } from "./markdownImage.js";
import { QQ_STICKER_ID } from "./shared/qqStickerContract.js";
import type { AgentSendVariant } from "./agentSendVariant.js";

export type AgentReplyRequest = {
  questionOptions?: import("./agentSend.js").AgentQuestionOption[];
  text?: unknown;
  message?: unknown;
  content?: unknown;
  payload?: unknown;
  payloadType?: unknown;
  imageUrl?: unknown;
  imagePath?: unknown;
  voiceUrl?: unknown;
  voicePath?: unknown;
  audioUrl?: unknown;
  audioPath?: unknown;
  fileUrl?: unknown;
  filePath?: unknown;
  fileName?: unknown;
  planAttachment?: unknown;
  routeProfileId?: unknown;
  messageId?: unknown;
  targetType?: unknown;
  groupId?: unknown;
  userId?: unknown;
  instanceId?: unknown;
  adapterType?: unknown;
  botUserId?: unknown;
  roleId?: unknown;
  replyContext?: unknown;
  wecomReqId?: unknown;
  wecomConversationId?: unknown;
  wecomChatId?: unknown;
  wecomSenderId?: unknown;
  wecomMessageType?: unknown;
  feishuChatId?: unknown;
  feishuMessageId?: unknown;
  weixinSessionId?: unknown;
  weixinUserId?: unknown;
  weixinMessageType?: unknown;
  proactive?: unknown;
  source?: unknown;
  deliveryId?: unknown;
  /** Internal-only calling Agent type from the strict send contract. */
  senderAgentType?: unknown;
  /** Internal-only calling Agent session from the strict send contract. */
  senderSessionId?: unknown;
  targetDeviceIds?: unknown;
  targetDeviceKinds?: unknown;
  presentation?: unknown;
  priority?: unknown;
  sessionId?: unknown;
  /** Internal-only marker used by the strict /api/agent/send contract. */
  explicitTarget?: unknown;
  /** Internal-only explicit channel selected by the strict send contract. */
  sendChannel?: unknown;
};

export type AgentReplyNapCatInstance = NapCatEndpoint & {
  id: string;
  name?: string;
  enabled?: boolean;
};

export type AgentReplyRouteProfile = {
  id: string;
  name?: string;
  enabled?: boolean;
  pipelinePreset?: string;
  pipeline?: PipelineDefinition;
  dataDir?: string;
  agentRoleId?: string;
  agentRoleDeviceId?: string;
  languageStyle?: LanguageStyleBinding;
  rolesDir?: string;
  routeVariables?: Record<string, string>;
};

export type AgentReplyRuntime = {
  id: string;
  name?: string;
  configName?: string;
  enabled?: boolean;
  targetGroupId?: string;
  pipelinePreset?: string;
  pipeline?: PipelineDefinition;
  dataDir?: string;
  agentRoleId?: string;
  agentRoleDeviceId?: string;
  languageStyle?: LanguageStyleBinding;
  rolesDir?: string;
  routeVariables?: Record<string, string>;
  napcatInstances?: AgentReplyNapCatInstance[];
  wecomBotId?: string;
  wecomBotSecret?: string;
  wecomWsUrl?: string;
  feishuAppId?: string;
  qqbotAccountId?: string;
  feishuAppSecret?: string;
  feishuEventSubscriptionEnabled?: boolean;
  routeProfiles?: AgentReplyRouteProfile[];
  messageAdapters?: string[];
  messageAdaptersDisabled?: string[];
  messageAdapterPolicies?: MessageAdapterPolicies;
  rabiLinkRelay?: {
    enabled?: boolean;
    url?: string;
    token?: string;
    deviceId?: string;
    deviceGuid?: string;
  };
};

export type AgentPlanFeedbackSubmitRequest = Readonly<{
  roleId: string;
  planId: string;
  feedbackId: string;
  deliveryId: string;
  stepId?: string;
  gatewayId: string;
  kind: "approval_response" | "guidance_response";
  text: string;
}>;

export type AgentPlanFeedbackSubmitResult = Readonly<{
  record: Readonly<{ id: string }>;
  created: boolean;
}>;

export type AgentPlanFeedbackSubmitPort = (
  input: AgentPlanFeedbackSubmitRequest
) => Promise<AgentPlanFeedbackSubmitResult>;

export type AgentReplyOptions = {
  /** Trusted quoted-source guard; recheck immediately before each QQ provider call. */
  assertReplySourceCurrent?: () => void;
  assertEndpointCurrent?: () => void;
  /** Original Manager call authority. Rechecked after resolving any managed variant attachment. */
  assertVariantAuthority?: () => void;
  /** Published HTML feature owner; ordinary replies have no dependency on it. */
  publishHtmlAttachment?: (file: string, deliveryId: string) => Promise<{ url: string; thumbnail?: Buffer }>;
  /** Trusted native service owner; never accepted from request JSON. */
  endpointEgress?: (capability: string) => MessageEndpointEgressProvider | undefined;
  sendVariant?: Readonly<{ variant: AgentSendVariant; target: Readonly<Record<string, unknown>> }>;
  rootDir: string;
  routeRoot: string;
  rolesRoot: string;
  runtimes: AgentReplyRuntime[];
  fenneNotePlaybackUrl?: string;
  fenneNotePlaybackToken?: string;
  fenneNoteReplyUrl?: string;
  fenneNoteReplyToken?: string;
  speechServiceUrl?: string | (() => string);
  publishEvent?: (eventType: string, data: Record<string, unknown>) => void;
  appendRolePanelTimeline?: (
    roleId: string,
    message: RolePanelTimelineMessage
  ) => Promise<RolePanelTimelineAppendResult>;
  submitPlanFeedback?: AgentPlanFeedbackSubmitPort;
  /**
   * Trusted code only: resolves a managed plan attachment to a concrete, validated file on
   * disk. Attachment IDs are resolved against this host's managed plan storage and
   * checked for ownership and integrity. The resolver is never supplied by request JSON.
   */
  withManagedPlanAttachment?: <T>(
    reference: { roleId?: string; planId: string; attachmentId: string },
    send: (file: { path: string; fileName: string }) => Promise<T>
  ) => Promise<T>;
  /** Trusted code only: authorize ownership and retain the file lease until send settles. Never supplied by request JSON. */
  withManagedGroupFile?: (
    fileId: string,
    expectedSha256: string,
    send: (file: { path: string; fileName: string }) => Promise<AgentReplyResult>
  ) => Promise<AgentReplyResult>;
};

export type AgentReplyResult = {
  ok: boolean;
  status: "sent" | "acknowledged" | "draft" | "blocked" | "failed";
  reason?: string;
  deliveryError?: NapCatRequestError["diagnostic"];
  routeProfileId?: string;
  messageId?: string;
  targetType?: "group" | "private" | "role_panel" | "plan_feedback" | "voice_transcript" | "rabilink";
  groupId?: string;
  userId?: string;
  instanceId?: string;
  sentMessageId?: string;
  receiptMode?: "ack-only";
  sentFileId?: string;
  sentFileName?: string;
  draft?: {
    text: string;
    targetType?: string;
    groupId?: string;
    userId?: string;
  };
};

export type AgentReplyDeliveryInspection =
  | { state: "completed"; result: AgentReplyResult }
  | { state: "missing" }
  | { state: "uncertain"; reason: string };

type SourceRecord = {
  messageId?: string;
  targetType?: "group" | "private" | "role_panel" | "plan_feedback" | "voice_transcript" | "rabilink";
  groupId?: string;
  userId?: string;
  instanceId?: string;
  sourceDeviceId?: string;
  sourceDeviceName?: string;
  sourceDeviceKind?: string;
  adapterType?: string;
  botUserId?: string;
  roleId?: string;
  reqId?: string;
  conversationId?: string;
  chatId?: string;
  messageType?: string;
  sessionId?: string;
  raw?: Record<string, unknown>;
};

type ResolvedRoute = {
  runtime: AgentReplyRuntime;
  profile?: AgentReplyRouteProfile;
};

type ResolvedReplyRoute = ResolvedRoute & {
  sourceRecord?: SourceRecord;
};

type ReplyContent = {
  stickerId?: string;
  text: string;
  kind: MessagePayloadKind;
  message: OneBotMessage;
  explicitText?: string;
  managedFileId?: string;
  managedFileSha256?: string;
  file?: string;
  fileName?: string;
  /** Trusted resolution of a managed plan attachment; never a raw request path. */
  managedPlanAttachment?: { roleId?: string; planId: string; attachmentId: string };
};

function valueString(value: unknown): string | undefined {
  if (value == null) return undefined;
  const text = String(value).trim();
  return text ? text : undefined;
}

function contextObject(request: AgentReplyRequest): Record<string, unknown> {
  if (request.replyContext && typeof request.replyContext === "object" && !Array.isArray(request.replyContext)) {
    return request.replyContext as Record<string, unknown>;
  }
  if (typeof request.replyContext === "string" && request.replyContext.trim()) {
    try {
      const parsed = JSON.parse(request.replyContext) as unknown;
      return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed as Record<string, unknown> : {};
    } catch {
      return {};
    }
  }
  return {};
}

function payloadObject(request: AgentReplyRequest): Record<string, unknown> {
  const raw = request.payload;
  if (raw && typeof raw === "object" && !Array.isArray(raw)) return raw as Record<string, unknown>;
  if (typeof raw === "string" && raw.trim()) {
    try {
      const parsed = JSON.parse(raw) as unknown;
      return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed as Record<string, unknown> : {};
    } catch {
      return {};
    }
  }
  return {};
}

function payloadValue(request: AgentReplyRequest, payload: Record<string, unknown>, ...keys: Array<keyof AgentReplyRequest | string>): string | undefined {
  for (const key of keys) {
    const value = (request as Record<string, unknown>)[key] ?? payload[key];
    const text = valueString(value);
    if (text) return text;
  }
  return undefined;
}

function rolePanelAttachmentsForRequest(request: AgentReplyRequest, content: ReplyContent): RolePanelAttachment[] {
  const payload = payloadObject(request);
  const rawAttachments = normalizeRolePanelAttachments(payload.attachments ?? (request as Record<string, unknown>).attachments);
  if (rawAttachments.length > 0) return rawAttachments;
  if (content.kind === "text") return [];
  const filePath = payloadValue(request, payload, "filePath", "imagePath", "voicePath", "audioPath", "path", "file");
  const url = payloadValue(request, payload, "fileUrl", "imageUrl", "voiceUrl", "audioUrl", "url");
  const name = payloadValue(request, payload, "fileName", "name") ?? filePath?.split(/[\\/]/).pop() ?? url?.split("/").pop();
  return normalizeRolePanelAttachments([{ kind: content.kind, name, path: filePath, url }]);
}

const NAPCAT_CQ_CODE_PATTERN = /\[CQ:([A-Za-z][A-Za-z0-9_]*)((?:,[^\]]*)?)\]/g;
/** CQ codes that must never be reconstructed from untrusted Agent text. */
const NAPCAT_REJECTED_CQ_TYPES = new Set(["image", "record", "video", "file", "json", "xml", "forward", "node"]);

function decodeCqParamValue(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

function parseNapCatCqParams(rawParams: string): Record<string, string> {
  const params: Record<string, string> = {};
  for (const pair of (rawParams ?? "").replace(/^,/, "").split(",")) {
    if (!pair) continue;
    const separator = pair.indexOf("=");
    if (separator <= 0) continue;
    params[pair.slice(0, separator)] = decodeCqParamValue(pair.slice(separator + 1));
  }
  return params;
}

function napCatCqSegmentFor(type: string, params: Record<string, string>): { type: string; data: Record<string, string> } | undefined {
  if (type === "reply") return params.id ? { type: "reply", data: { id: params.id } } : undefined;
  if (type === "at") {
    if (!params.qq) return undefined;
    return { type: "at", data: { qq: params.qq.toLowerCase() === "all" ? "all" : params.qq } };
  }
  if (type === "face") return params.id ? { type: "face", data: { id: params.id } } : undefined;
  return undefined;
}

/**
 * Converts the strict CQ subset an Agent may legitimately author in `payload.text`
 * (reply / at / face) into real OneBot segments, and drops every other CQ-looking
 * token so NapCat cannot silently render it as literal group text.
 *
 * Media, forward and node codes are rejected: letting Agent text inject them would
 * bypass the route policy's payload-kind check and typed image/file validation.
 */
export function napcatSegmentsFromAgentText(text: string): OneBotMessage {
  const source = String(text ?? "");
  // Validate emptiness without removing whitespace owned by the sender/chunker.
  if (!source.trim()) return [];
  const codes = [...source.matchAll(NAPCAT_CQ_CODE_PATTERN)];
  if (codes.length === 0) return source;

  const rejected = [...new Set(codes.map((match) => match[1].toLowerCase()).filter((type) => NAPCAT_REJECTED_CQ_TYPES.has(type)))];
  if (rejected.length > 0) {
    throw new Error(
      `NapCat text payload cannot embed [CQ:${rejected[0]}] media or forward codes; `
      + "use a typed payload with payload.path so the route policy can validate the file."
    );
  }

  const segments: OneBotMessage = [];
  const pushText = (value: string) => {
    if (value) segments.push({ type: "text", data: { text: value } });
  };
  let cursor = 0;
  for (const match of codes) {
    const index = match.index ?? 0;
    pushText(source.slice(cursor, index));
    cursor = index + match[0].length;
    const segment = napCatCqSegmentFor(match[1].toLowerCase(), parseNapCatCqParams(match[2] ?? ""));
    if (segment) segments.push(segment);
  }
  pushText(source.slice(cursor));

  // A malformed or unsupported code inside a literal run must not reach NapCat as text.
  return segments
    .map((segment) => segment.type !== "text"
      ? segment
      : { type: "text" as const, data: { text: String(segment.data.text ?? "").replace(NAPCAT_CQ_CODE_PATTERN, "") } })
    .filter((segment) => segment.type !== "text" || String(segment.data.text ?? "").length > 0);
}

function validatedNapCatAtSegments(segments: OneBotMessage): OneBotMessage {
  if (typeof segments === "string") return segments;
  return segments.map((segment) => {
    if (segment.type.toLowerCase() !== "at") return segment;
    const qq = String(segment.data.qq ?? "").trim();
    if (qq.toLowerCase() === "all" || /^\d+$/.test(qq)) return segment;
    throw new Error(`NapCat at segment requires a numeric QQ or "all": ${qq || "(empty)"}.`);
  });
}

/**
 * Text segments for a typed payload that also carries media. `napcatSegmentsFromAgentText`
 * returns a bare string when the text holds no CQ code, which cannot be spliced into a
 * segment array, so this normalizes it to segments and preserves an empty text run.
 */
function textSegmentsForAgentText(text: string): Array<{ type: string; data: Record<string, string> }> {
  const converted = napcatSegmentsFromAgentText(text);
  if (typeof converted === "string") {
    return converted ? [{ type: "text", data: { text: converted } }] : [];
  }
  return converted as Array<{ type: string; data: Record<string, string> }>;
}
/**
 * A managed plan attachment is addressed by id, never by a filesystem path. The Manager
 * resolves ownership and integrity against real plan storage through
 * `withManagedPlanAttachment`.
 */
function managedPlanAttachmentReference(
  payload: Record<string, unknown>,
  kind: MessagePayloadKind | undefined
): { roleId?: string; planId: string; attachmentId: string } | undefined {
  const raw = payload.planAttachment;
  if (raw == null) return undefined;
  if (typeof raw !== "object" || Array.isArray(raw)) throw new Error("planAttachment must be an object.");
  const reference = raw as Record<string, unknown>;
  if (kind !== "image" && kind !== "file") {
    throw new Error(`Managed plan attachments are not supported for ${kind ?? "text"} payloads.`);
  }
  const planId = valueString(reference.planId);
  const attachmentId = valueString(reference.attachmentId);
  if (!planId || !attachmentId) {
    throw new Error("A managed plan attachment requires planId and attachmentId.");
  }
  const roleId = valueString(reference.roleId);
  return { ...(roleId ? { roleId } : {}), planId, attachmentId };
}

function requestContent(request: AgentReplyRequest): ReplyContent {
  const payload = payloadObject(request);
  const rawText = request.text ?? request.message ?? request.content ?? payload.text ?? payload.message ?? payload.content;
  const text = valueString(rawText) ? String(rawText) : "";
  if (payload.type === "sticker") {
    if (request.explicitTarget !== true || request.sendChannel !== "napcat" || typeof payload.stickerId !== "string" || !QQ_STICKER_ID.test(payload.stickerId)) {
      throw new Error("A favorite sticker requires a typed NapCat send and a valid stickerId.");
    }
    return { text: text || "[表情]", kind: "image", stickerId: payload.stickerId, message: textSegmentsForAgentText(text) };
  }
  const kind = valueString(request.payloadType ?? payload.type ?? payload.payloadType) as MessagePayloadKind | undefined;
  if (Object.prototype.hasOwnProperty.call(payload, "segments")) {
    if (request.explicitTarget !== true || request.sendChannel !== "napcat" || kind !== "image" || !Array.isArray(payload.segments)) {
      throw new Error("Ordered text/image segments require a typed NapCat image send.");
    }
    const message: Array<{ type: string; data: Record<string, string> }> = [];
    for (const item of payload.segments) {
      if (!item || typeof item !== "object" || Array.isArray(item)) throw new Error("Invalid ordered message segment.");
      const segment = item as Record<string, unknown>;
      if (segment.type === "text" && typeof segment.text === "string") {
        message.push(...textSegmentsForAgentText(segment.text));
      } else if (segment.type === "markdown" && typeof segment.text === "string") {
        message.push({ type: "markdown", data: { text: segment.text } });
      } else if (segment.type === "image") {
        const file = valueString(segment.path ?? segment.url);
        if (!file) throw new Error("Missing ordered image url/path.");
        message.push({ type: "image", data: { file } });
      } else {
        throw new Error("Invalid ordered text/image segment.");
      }
    }
    return { text: text || "[image]", kind: "image", message };
  }
  if (payload.type === "markdown") {
    if (request.explicitTarget !== true || request.sendChannel !== "napcat" || kind !== "image" || !text) {
      throw new Error("Markdown image rendering requires a typed NapCat send with Markdown text.");
    }
    return { text, kind: "image", message: [{ type: "markdown", data: { text } }] };
  }
  if (Object.prototype.hasOwnProperty.call(payload, "fileId")) {
    const fileId = payload.fileId;
    if (typeof fileId !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(fileId)
      || kind !== "file" || request.explicitTarget !== true || request.sendChannel !== "napcat"
      || request.targetType !== "group" || request.adapterType !== "napcat") {
      throw new Error("Managed fileId requires an explicit NapCat group file send with a UUID.");
    }
    if (payloadValue(request, payload, "fileUrl", "filePath", "imageUrl", "imagePath", "voiceUrl", "voicePath", "audioUrl", "audioPath", "url", "file", "path", "fileName", "name")) {
      throw new Error("Managed fileId cannot be combined with a file path, URL, or name.");
    }
    const fileSha256 = payload.fileSha256;
    if (typeof fileSha256 !== "string" || !/^[0-9a-f]{64}$/.test(fileSha256)) {
      throw new Error("Managed fileId requires a lowercase SHA-256 digest.");
    }
    return { text: text || "[file]", kind: "file", managedFileId: fileId, managedFileSha256: fileSha256, explicitText: text || undefined, message: [] };
  }
  if (Object.prototype.hasOwnProperty.call(payload, "fileSha256")) throw new Error("fileSha256 requires fileId.");
  const planAttachment = managedPlanAttachmentReference(payload, kind);
  if (kind === "image") {
    const file = payloadValue(request, payload, "imageUrl", "imagePath", "url", "file", "path");
    if (planAttachment) {
      return { text: text || "[image]", kind: "image", file: "", fileName: undefined, managedPlanAttachment: planAttachment, message: [] };
    }
    if (!file) throw new Error("Missing image url/path.");
    return {
      text: text || "[image]",
      kind: "image",
      file,
      fileName: file.split(/[\\/]/).pop(),
      message: [...textSegmentsForAgentText(text), { type: "image" as const, data: { file } }]
    };
  }
  if (kind === "voice") {
    const file = payloadValue(request, payload, "voiceUrl", "voicePath", "audioUrl", "audioPath", "url", "file", "path");
    if (!file) throw new Error("Missing voice url/path.");
    return {
      text: text || "[voice]",
      kind: "voice",
      file,
      fileName: file.split(/[\\/]/).pop(),
      message: [...textSegmentsForAgentText(text), { type: "record" as const, data: { file } }]
    };
  }
  if (kind === "file") {
    const file = payloadValue(request, payload, "fileUrl", "filePath", "url", "file", "path");
    const name = payloadValue(request, payload, "fileName", "name");
    if (planAttachment) {
      return {
        text: text || name || "[file]",
        kind: "file",
        message: [],
        explicitText: text || undefined,
        fileName: name,
        managedPlanAttachment: planAttachment
      };
    }
    if (!file) throw new Error("Missing file url/path.");
    return {
      text: text || name || "[file]",
      kind: "file",
      message: [...textSegmentsForAgentText(text), { type: "file" as const, data: { file, name } }],
      explicitText: text || undefined,
      file,
      fileName: name
    };
  }
  if (!text) {
    throw new Error("Missing reply text.");
  }
  return { text, kind: "text", message: text };
}

function requestField(request: AgentReplyRequest, key: keyof AgentReplyRequest): string | undefined {
  const ctx = contextObject(request);
  return valueString(request[key] ?? ctx[key]);
}
function requestFlag(request: AgentReplyRequest, key: keyof AgentReplyRequest): boolean {
  const ctx = contextObject(request);
  const value = request[key] ?? ctx[key];
  if (typeof value === "boolean") return value;
  return ["1", "true", "yes", "on"].includes(String(value || "").trim().toLowerCase());
}

function requestStringList(request: AgentReplyRequest, key: keyof AgentReplyRequest): string[] {
  const ctx = contextObject(request);
  const raw = request[key] ?? ctx[key];
  const values = Array.isArray(raw) ? raw : raw == null || raw === "" ? [] : [raw];
  return [...new Set(values.map(valueString).filter((item): item is string => Boolean(item)))];
}

function routeConfigName(runtimeId: string): string {
  const parts = runtimeId.split("__");
  return parts[1] || runtimeId;
}

function resolvePath(rootDir: string, filePath: string | undefined): string | undefined {
  if (!filePath) return undefined;
  return path.resolve(rootDir, filePath);
}

function isRemoteFileReference(value: string): boolean {
  return /^https?:\/\//i.test(value);
}

function validatedOutboundFilePath(rootDir: string, filePath: string): string {
  if (isRemoteFileReference(filePath)) {
    throw new Error("Remote URLs are not uploaded through the local QQ group-file API.");
  }
  const candidate = path.resolve(rootDir, filePath);
  if (!fs.existsSync(candidate)) {
    throw new Error(`Outbound file does not exist: ${candidate}`);
  }
  const stat = fs.statSync(candidate);
  if (!stat.isFile()) {
    throw new Error(`Outbound file is not a regular file: ${candidate}`);
  }
  return fs.realpathSync(candidate);
}

function validatedNapCatImageMessage(rootDir: string, message: OneBotMessage): OneBotMessage {
  if (typeof message === "string") return message;
  return message.map((segment) => {
    if (segment.type.toLowerCase() !== "image") return segment;
    const file = valueString(segment.data.file);
    if (!file) throw new Error("Missing image url/path.");
    if (file.startsWith("base64://")) {
      const bytes = Buffer.from(file.slice(9), "base64");
      const valid = bytes.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10]))
        || (bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255)
        || (bytes.toString("ascii",0,4) === "RIFF" && bytes.toString("ascii",8,12) === "WEBP");
      if (!valid) throw new Error("Inline image must contain PNG, JPEG or WebP bytes.");
      return segment;
    }
    const validatedFile = isRemoteFileReference(file)
      ? file
      : validatedOutboundFilePath(rootDir, file);
    return { ...segment, data: { ...segment.data, file: validatedFile } };
  });
}

async function renderNapCatMarkdownSegments(message: OneBotMessage): Promise<OneBotMessage> {
  if (typeof message === "string") return message;
  const rendered: Exclude<OneBotMessage, string> = [];
  let totalPngBytes = 0;
  for (const segment of message) {
    if (segment.type !== "markdown") {
      rendered.push(segment);
      continue;
    }
    const source = String(segment.data.text ?? "");
    let pages: Buffer[];
    try { pages = await renderMarkdownToPngPages(source); }
    catch (error) {
      if (mermaidDiagramSource(source) === undefined) throw error;
      rendered.push({ type: "text", data: { text: `[图表转换失败，已保留源码]\n${source}` } });
      continue;
    }
    totalPngBytes += pages.reduce((sum, png) => sum + png.length, 0);
    checkMarkdownQuota("RABIROUTE_MARKDOWN_MAX_MESSAGE_PNG_BYTES", markdownImageSettings.messagePngBytes, totalPngBytes);
    for (const [index, png] of pages.entries()) {
      if (pages.length > 1) rendered.push({ type: "text", data: { text: `\n[流程图 ${index + 1}/${pages.length}]\n` } });
      rendered.push({ type: "image", data: { file: `base64://${png.toString("base64")}` } });
    }
  }
  return rendered;
}

/**
 * Resolves a managed plan attachment through the Manager-owned port. The port is
 * responsible for proving the attachment belongs to managed plan storage; this function
 * only refuses to proceed when no port is wired, so a missing resolver fails closed.
 */
async function resolveManagedPlanAttachment<T>(
  options: AgentReplyOptions,
  reference: { roleId?: string; planId: string; attachmentId: string },
  send: (file: { path: string; fileName: string }) => Promise<T>
): Promise<T> {
  if (!options.withManagedPlanAttachment) {
    throw new Error("Managed plan attachment resolver is unavailable for this route.");
  }
  return await options.withManagedPlanAttachment(reference, send);
}

function mobileAttachmentContentType(kind: MessagePayloadKind, filePath: string): string {
  if (kind === "image") {
    const ext = path.extname(filePath).toLowerCase();
    return ext === ".png" ? "image/png" : ext === ".webp" ? "image/webp" : "image/jpeg";
  }
  if (kind === "voice") {
    const ext = path.extname(filePath).toLowerCase();
    return ext === ".mp3" ? "audio/mpeg" : ext === ".ogg" ? "audio/ogg" : "audio/wav";
  }
  return "application/octet-stream";
}

function roleDirFor(rootDir: string, rolesRoot: string, item: { rolesDir?: string; agentRoleId?: string; agentRoleDeviceId?: string }): string | undefined {
  if (valueString(item.agentRoleDeviceId)) return undefined;
  const roleId = valueString(item.agentRoleId);
  if (!roleId) return undefined;
  const base = path.resolve(rootDir, item.rolesDir ?? rolesRoot);
  return path.join(base, roleId);
}

/** The selected Route decides persona ownership; request JSON cannot change it. */
export function agentReplyPersonaDeviceId(route: ResolvedRoute): string | undefined {
  return valueString(route.profile?.agentRoleDeviceId ?? route.runtime.agentRoleDeviceId);
}

/** Local Route audit sources remain readable when its persona is remote; local same-named roles do not. */
export function agentReplyDataDirsForRoute(options: AgentReplyOptions, route: ResolvedRoute): string[] {
  const dirs = new Set<string>();
  const isRemote = Boolean(agentReplyPersonaDeviceId(route));
  // The configured audit directory is the forwarding owner for remote-persona Routes.
  if (isRemote) {
    const preferredDataDir = resolvePath(options.rootDir, route.profile?.dataDir)
      || resolvePath(options.rootDir, route.runtime.dataDir);
    if (preferredDataDir) dirs.add(preferredDataDir);
  }
  dirs.add(path.resolve(options.routeRoot, routeConfigName(route.runtime.id)));
  const runtimeDataDir = resolvePath(options.rootDir, route.runtime.dataDir);
  if (runtimeDataDir) dirs.add(runtimeDataDir);
  const runtimeRoleDir = isRemote ? undefined : roleDirFor(options.rootDir, options.rolesRoot, route.runtime);
  if (runtimeRoleDir) dirs.add(runtimeRoleDir);
  if (route.profile) {
    const profileDataDir = resolvePath(options.rootDir, route.profile.dataDir);
    if (profileDataDir) dirs.add(profileDataDir);
    const profileRoleDir = isRemote ? undefined : roleDirFor(options.rootDir, options.rolesRoot, {
      rolesDir: route.profile.rolesDir ?? route.runtime.rolesDir,
      agentRoleId: route.profile.agentRoleId ?? route.runtime.agentRoleId,
      agentRoleDeviceId: route.profile.agentRoleDeviceId ?? route.runtime.agentRoleDeviceId
    });
    if (profileRoleDir) dirs.add(profileRoleDir);
  }
  return [...dirs];
}

export function conversationDataDirForRoute(options: AgentReplyOptions, route: ResolvedRoute): string {
  if (agentReplyPersonaDeviceId(route)) {
    return resolvePath(options.rootDir, route.profile?.dataDir)
      || resolvePath(options.rootDir, route.runtime.dataDir)
      || path.resolve(options.routeRoot, routeConfigName(route.runtime.id));
  }
  if (route.profile) {
    const profileRoleDir = roleDirFor(options.rootDir, options.rolesRoot, {
      rolesDir: route.profile.rolesDir ?? route.runtime.rolesDir,
      agentRoleId: route.profile.agentRoleId ?? route.runtime.agentRoleId,
      agentRoleDeviceId: route.profile.agentRoleDeviceId ?? route.runtime.agentRoleDeviceId
    });
    if (profileRoleDir) return profileRoleDir;
    const profileDataDir = resolvePath(options.rootDir, route.profile.dataDir);
    if (profileDataDir) return profileDataDir;
  }
  const runtimeRoleDir = roleDirFor(options.rootDir, options.rolesRoot, route.runtime);
  if (runtimeRoleDir) return runtimeRoleDir;
  const runtimeDataDir = resolvePath(options.rootDir, route.runtime.dataDir);
  if (runtimeDataDir) return runtimeDataDir;
  return path.resolve(options.routeRoot, routeConfigName(route.runtime.id));
}

function rabiLinkConversationDataDir(options: AgentReplyOptions, route: ResolvedRoute): string {
  return conversationDataDirForRoute(options, route);
}

function rabiLinkConversationSplitAfterMs(route: ResolvedRoute): number {
  const value = route.profile?.routeVariables?.rabilinkConversationSplitAfterHours
    ?? route.runtime.routeVariables?.rabilinkConversationSplitAfterHours;
  const hours = Number(value);
  return Number.isFinite(hours) && hours > 0
    ? Math.max(60 * 1000, hours * 60 * 60 * 1000)
    : DEFAULT_RABILINK_CONVERSATION_SPLIT_AFTER_MS;
}

function idMatches(value: unknown, expected?: string): boolean {
  return Boolean(expected && value != null && String(value) === expected);
}

function routeCandidates(options: AgentReplyOptions): ResolvedRoute[] {
  return options.runtimes.flatMap((runtime) => {
    const profiles = runtime.routeProfiles ?? [];
    if (profiles.length === 0) {
      return [{ runtime }];
    }
    return profiles.map((profile) => ({ runtime, profile }));
  });
}

function readJsonl(filePath: string): Record<string, unknown>[] {
  if (!fs.existsSync(filePath)) return [];
  return fs.readFileSync(filePath, "utf8")
    .split(/\r?\n/)
    .filter(Boolean)
    .flatMap((line) => {
      try {
        return [JSON.parse(line) as Record<string, unknown>];
      } catch {
        return [];
      }
    });
}

function sourceRecordFromLog(record: Record<string, unknown>, targetType: "group" | "private" | "voice_transcript" | "rabilink", adapterType?: string): SourceRecord {
  const normalizedAdapterType = valueString(record.adapterType) ?? adapterType;
  return {
    messageId: valueString(record.messageId ?? record.message_id),
    targetType: normalizedAdapterType === "rabilink" ? "rabilink" : targetType,
    groupId: valueString(record.groupId ?? record.group_id ?? record.chatId ?? record.chatid ?? record.conversationId),
    userId: valueString(record.userId ?? record.user_id ?? record.senderId),
    instanceId: valueString(record.instanceId),
    sourceDeviceId: valueString(record.sourceDeviceId),
    sourceDeviceName: valueString(record.sourceDeviceName),
    sourceDeviceKind: valueString(record.sourceDeviceKind),
    adapterType: normalizedAdapterType,
    botUserId: valueString(record.botUserId),
    reqId: valueString(record.reqId),
    conversationId: valueString(record.conversationId),
    chatId: valueString(record.chatId ?? record.chatid),
    messageType: valueString(record.messageType ?? record.msgtype),
    sessionId: valueString(record.sessionId),
    raw: record
  };
}

function findSourceRecord(options: AgentReplyOptions, route: ResolvedRoute, messageId?: string): SourceRecord | undefined {
  if (!messageId) return undefined;
  for (const dir of agentReplyDataDirsForRoute(options, route)) {
    for (const [fileName, targetType] of [
      ["group-messages.jsonl", "group"],
      ["private-messages.jsonl", "private"],
      ["voice-transcripts.jsonl", "voice_transcript"],
      ["fennenote-voice-transcripts.jsonl", "voice_transcript"],
      ["rabilink-voice-transcripts.jsonl", "rabilink"],
      ["wecom-messages.jsonl", "group"],
      ["weixin-messages.jsonl", "private"],
      ["feishu-messages.jsonl", "group"]
    ] as const) {
      const found = readJsonl(path.join(dir, fileName))
        .reverse()
        .find((record) => String(record.messageId ?? record.message_id ?? "") === messageId);
      if (found) {
        return sourceRecordFromLog(
          found,
          targetType,
          fileName === "wecom-messages.jsonl"
            ? "wecom"
            : fileName === "weixin-messages.jsonl"
              ? "weixin"
              : fileName === "feishu-messages.jsonl"
                ? "feishu"
                : undefined
        );
      }
    }
  }
  return undefined;
}

function findSourceRoute(options: AgentReplyOptions, messageId?: string, contextTarget?: SourceRecord): ResolvedReplyRoute | undefined {
  if (messageId) {
    for (const route of routeCandidates(options)) {
      const sourceRecord = findSourceRecord(options, route, messageId);
      if (sourceRecord) {
        return { ...route, sourceRecord };
      }
    }
  }

  if (contextTarget?.instanceId) {
    const runtime = options.runtimes.find((item) =>
      (item.napcatInstances ?? []).some((instance) => instance.id === contextTarget.instanceId && instance.enabled !== false)
    );
    if (runtime) {
      return { runtime, profile: runtime.routeProfiles?.[0] };
    }
  }

  return undefined;
}

function runtimeCanUseNapCat(runtime: AgentReplyRuntime): boolean {
  return (runtime.napcatInstances ?? []).some((instance) => instance.enabled !== false);
}

function runtimeCanUseWeCom(runtime: AgentReplyRuntime): boolean {
  return Boolean(runtime.wecomBotId?.trim() || process.env.WECOM_BOT_ID?.trim());
}

function runtimeCanUseFeishu(runtime: AgentReplyRuntime): boolean {
  return Boolean(
    (runtime.feishuAppId?.trim() || process.env.FEISHU_APP_ID?.trim())
    && (runtime.feishuAppSecret?.trim() || process.env.FEISHU_APP_SECRET?.trim())
    && (runtime.feishuEventSubscriptionEnabled === true
      || process.env.FEISHU_EVENT_SUBSCRIPTION_ENABLED?.trim().toLowerCase() === "true")
  );
}

function resolveExplicitTargetRoute(options: AgentReplyOptions, contextTarget?: SourceRecord): ResolvedReplyRoute | undefined {
  if (!contextTarget?.targetType || (!contextTarget.groupId && !contextTarget.userId)) {
    return undefined;
  }

  if (contextTarget.adapterType === "wecom") {
    const runtime = options.runtimes.find(runtimeCanUseWeCom) ?? options.runtimes[0];
    return runtime ? { runtime, profile: runtime.routeProfiles?.[0] } : undefined;
  }

  if (contextTarget.adapterType === "feishu") {
    const runtime = options.runtimes.find(runtimeCanUseFeishu);
    return runtime ? { runtime, profile: runtime.routeProfiles?.[0] } : undefined;
  }

  if (contextTarget.targetType === "group" && contextTarget.groupId) {
    const matched = options.runtimes.find((runtime) => runtime.targetGroupId && String(runtime.targetGroupId) === String(contextTarget.groupId));
    if (matched) return { runtime: matched, profile: matched.routeProfiles?.[0] };
  }

  const runtime = options.runtimes.find(runtimeCanUseNapCat) ?? options.runtimes[0];
  return runtime ? { runtime, profile: runtime.routeProfiles?.[0] } : undefined;
}

function resolveRouteById(options: AgentReplyOptions, routeProfileId?: string, runtimeRouteId?: string): ResolvedRoute | undefined {
  if (routeProfileId || runtimeRouteId) {
    for (const runtime of options.runtimes) {
      const runtimeMatched = idMatches(runtime.id, runtimeRouteId)
        || idMatches(runtime.configName, runtimeRouteId)
        || idMatches(runtime.name, runtimeRouteId)
        || idMatches(runtime.id, routeProfileId)
        || idMatches(runtime.configName, routeProfileId)
        || idMatches(runtime.name, routeProfileId)
        || (!runtime.agentRoleDeviceId && idMatches(runtime.agentRoleId, routeProfileId));
      const profile = runtime.routeProfiles?.find((item) =>
        idMatches(item.id, routeProfileId)
        || idMatches(item.name, routeProfileId)
        || (!(item.agentRoleDeviceId ?? runtime.agentRoleDeviceId) && idMatches(item.agentRoleId, routeProfileId))
      );
      if (profile) return { runtime, profile };
      if (runtimeMatched) return { runtime, profile: runtime.routeProfiles?.[0] };
    }
  }
  if (options.runtimes.length === 1) {
    return { runtime: options.runtimes[0], profile: options.runtimes[0].routeProfiles?.[0] };
  }
  return undefined;
}

function resolveExplicitSendRoute(options: AgentReplyOptions, routeId?: string): ResolvedRoute | undefined {
  if (!routeId) return undefined;
  for (const runtime of options.runtimes) {
    if (runtime.enabled === false) continue;
    const profile = runtime.routeProfiles?.find(item => item.id === routeId && item.enabled !== false);
    if (profile) return { runtime, profile };
    if (runtime.id === routeId || runtime.configName === routeId) {
      if ((runtime.routeProfiles?.length ?? 0) > 1) return undefined;
      const onlyProfile = runtime.routeProfiles?.[0];
      if (onlyProfile?.enabled === false) return undefined;
      return { runtime, profile: onlyProfile };
    }
  }
  return undefined;
}

function resolveRoute(options: AgentReplyOptions, routeProfileId?: string, messageId?: string, contextTarget?: SourceRecord, runtimeRouteId?: string): ResolvedReplyRoute | undefined {
  const sourceRoute = findSourceRoute(options, messageId, contextTarget);
  if (sourceRoute) return sourceRoute;
  const explicitTargetRoute = resolveExplicitTargetRoute(options, contextTarget);
  if (explicitTargetRoute) return explicitTargetRoute;
  const routeById = resolveRouteById(options, routeProfileId, runtimeRouteId);
  if (routeById) return routeById;
  return undefined;
}

function appendOutboxLog(options: AgentReplyOptions, route: ResolvedRoute | undefined, level: "info" | "warning" | "error", event: string, message: string, data: unknown): void {
  const dir = route ? agentReplyDataDirsForRoute(options, route)[0] : path.join(options.rootDir, "data", "route", "default");
  fs.mkdirSync(dir, { recursive: true });
  fs.appendFileSync(path.join(dir, "outbox-adapter.log.jsonl"), `${JSON.stringify({
    time: Math.floor(Date.now() / 1000),
    adapter: "outbox",
    level,
    event,
    message,
    data
  })}\n`, "utf8");
  if (!route) return;
  const contextRecord = messageContextFromOutboxEvent(event, message, data);
  if (!contextRecord) return;
  try {
    appendMessageContextToDir(conversationDataDirForRoute(options, route), contextRecord);
  } catch (error) {
    console.warn(`Failed to append outbound conversation context event=${event}: ${error instanceof Error ? error.message : String(error)}`);
  }
}

function outboundConversationData(
  route: ResolvedRoute,
  target: SourceRecord,
  context: Record<string, unknown>,
  text: string,
  data: Record<string, unknown>
): Record<string, unknown> {
  const logicalAdapter = valueString(context.logicalAdapter)
    || target.adapterType
    || (target.targetType === "voice_transcript" ? "speech" : target.targetType === "group" || target.targetType === "private" ? "napcat" : undefined);
  const personaId = route.profile?.agentRoleId ?? route.runtime.agentRoleId;
  const voiceReply = logicalAdapter === "speech" || logicalAdapter === "fennenote" || logicalAdapter === "xiaoai";
  return {
    ...data,
    text: valueString(data.text) || text,
    gatewayId: route.runtime.id,
    routeProfileId: route.profile?.id ?? route.runtime.id,
    logicalAdapter,
    adapterType: logicalAdapter,
    transport: valueString(context.transport) || logicalAdapter,
    conversationKey: valueString(context.conversationKey),
    targetType: target.targetType ?? data.targetType,
    groupId: target.groupId ?? data.groupId,
    userId: target.userId ?? data.userId,
    instanceId: target.instanceId ?? data.instanceId,
    conversationId: target.conversationId ?? data.conversationId,
    chatId: target.chatId ?? data.chatId,
    roleId: target.roleId ?? data.roleId,
    agentRoleDeviceId: agentReplyPersonaDeviceId(route),
    sessionId: valueString(context.sessionId),
    speakerId: voiceReply ? personaId : undefined,
    speakerName: voiceReply ? personaId : undefined,
    speakerKind: voiceReply ? "persona" : undefined,
    speakerDecision: voiceReply ? "persona" : undefined,
    speakerVerified: voiceReply ? true : undefined
  };
}

function endpointFor(route: ResolvedRoute, instanceId?: string): AgentReplyNapCatInstance | undefined {
  const instances = route.runtime.napcatInstances ?? [];
  if (instanceId) {
    return instances.find((item) => item.id === instanceId && item.enabled !== false);
  }
  return instances.find((item) => item.enabled !== false) ?? instances[0];
}

export type AgentReplyCurrentQqBinding = Readonly<{
  routeId: string;
  instanceId: string;
  groupId: string;
  /** Trusted in-process use only. Never include the endpoint in a public result or log. */
  endpoint: Readonly<NapCatEndpoint>;
  bindingRevision: string;
}>;

/** The only binding fingerprint generator for current reads and upload-owner evidence.
 * Stable configuration, not message content, account observations or application generation.
 * Credential rotation invalidates the binding without persisting the credential itself. */
function qqBindingForRoute(route: ResolvedRoute, groupId: string, instanceId?: string): AgentReplyCurrentQqBinding | undefined {
  const enabled = (route.runtime.napcatInstances ?? []).filter(item => item.enabled !== false);
  if (enabled.length !== 1 || !/^[1-9][0-9]{0,15}$/.test(groupId)) return undefined;
  const selected = endpointFor(route, instanceId);
  if (!selected || selected !== enabled[0] || !selected.id || !selected.httpUrl?.trim()
    || typeof selected.accessToken !== "string") return undefined;
  const endpoint = Object.freeze({ httpUrl: selected.httpUrl.replace(/\/$/, ""), accessToken: selected.accessToken });
  const routeId = route.profile?.id ?? route.runtime.id;
  const bindingRevision = `sha256:${createHash("sha256").update(stableDeliveryJson({
    version: 1, runtimeId: route.runtime.id, routeId, instanceId: selected.id, groupId,
    httpUrl: endpoint.httpUrl, accessToken: endpoint.accessToken
  }), "utf8").digest("hex")}`;
  return Object.freeze({ routeId, instanceId: selected.id, groupId, endpoint, bindingRevision });
}

/** Read-only configuration snapshot for Lead's presence verifier; no network or log writes.
 * Requires an exact enabled routeProfileId, groupId and the route's unique enabled instance.
 * Optional instanceId must select that same instance. No source-history/default route fallback.
 * Undefined means the current binding cannot be proved, not a new feature permission denial. */
export function agentReplyCurrentQqBinding(request: AgentReplyRequest, options: AgentReplyOptions): AgentReplyCurrentQqBinding | undefined {
  const route = resolveExplicitSendRoute(options, requestField(request, "routeProfileId"));
  const groupId = requestField(request, "groupId");
  return route && groupId ? qqBindingForRoute(route, groupId, requestField(request, "instanceId")) : undefined;
}

async function observeQqUploadOwner(
  expected: AgentReplyCurrentQqBinding | undefined,
  options: AgentReplyOptions,
  getLoginInfo: typeof import("./plugins/io.rabiroute.endpoint.napcat/src/napcat.js").getLoginInfo
): Promise<{ selfId: string; bindingRevision: string } | undefined> {
  if (!expected) return undefined;
  const request = { routeProfileId: expected.routeId, instanceId: expected.instanceId, groupId: expected.groupId };
  if (agentReplyCurrentQqBinding(request, options)?.bindingRevision !== expected.bindingRevision) return undefined;
  try {
    const login = await getLoginInfo(expected.endpoint, { timeoutMs: getTimeoutMs("backend.outbox.observeQqUploadOwner.getLoginInfo.timeoutMs", 2_000) });
    const selfId = typeof login.userId === "string" ? login.userId
      : typeof login.userId === "number" && Number.isSafeInteger(login.userId) ? String(login.userId) : "";
    if (!/^[1-9][0-9]{0,15}$/.test(selfId)
      || agentReplyCurrentQqBinding(request, options)?.bindingRevision !== expected.bindingRevision) return undefined;
    return { selfId, bindingRevision: expected.bindingRevision };
  } catch {
    // Evidence unavailable is not evidence of absence or a new send-policy gate.
    return undefined;
  }
}

function routePipeline(route: ResolvedRoute): ResolvedPipeline {
  return resolvePipeline(
    route.profile?.pipelinePreset ?? route.runtime.pipelinePreset,
    route.profile?.pipeline ?? route.runtime.pipeline
  );
}

function replyPipeline(route: ResolvedRoute, request: AgentReplyRequest, target: SourceRecord): ResolvedPipeline {
  const pipeline = routePipeline(route);
  const context = contextObject(request);
  const explicitChannel = valueString(request.sendChannel);
  const explicitOutputAdapter = explicitChannel === "napcat"
    ? "qq"
    : explicitChannel === "speech"
      ? "tts"
      : explicitChannel === "fennenote"
        ? "tts"
        : explicitChannel === "wecom"
          ? "wecom"
          : explicitChannel === "feishu"
            ? "feishu"
            : explicitChannel === "weixin"
              ? "weixin"
              : undefined;
  if (request.explicitTarget === true && explicitOutputAdapter) {
    return {
      ...pipeline,
      outputAdapter: explicitOutputAdapter,
      outputPipeline: explicitOutputAdapter,
      ...(explicitChannel === "speech" ? {
        ttsPlay: resolveSpeechRouteProfile(
          route.profile?.routeVariables ?? route.runtime.routeVariables,
          valueString(route.profile?.agentRoleId ?? route.runtime.agentRoleId) || "default"
        ).autoPlay
      } : {}),
      replyToSource: context.replyToSource === true
    };
  }
  const characterTtsDialogue = context.characterTtsDialogue === true
    && target.targetType === "voice_transcript"
    && (target.adapterType === "speech" || valueString(context.adapterType) === "speech");
  if (characterTtsDialogue) {
    const roleId = valueString(route.profile?.agentRoleId ?? route.runtime.agentRoleId) || "default";
    const speechProfile = resolveSpeechRouteProfile(
      route.profile?.routeVariables ?? route.runtime.routeVariables,
      roleId
    );
    return resolvePipeline("voice_chat", {
      inputAdapter: "speech",
      ttsProvider: pipeline.ttsProvider || undefined,
      ttsVoice: speechProfile.voice,
      ttsPlay: speechProfile.autoPlay,
      preventFeedbackLoop: true,
      replyToSource: false
    });
  }
  const contextPipeline = normalizePipelineDefinition({
    outputAdapter: valueString(context.outputAdapter),
    outputPipeline: valueString(context.outputPipeline)
  });
  return {
    ...pipeline,
    outputAdapter: contextPipeline?.outputAdapter ?? pipeline.outputAdapter,
    outputPipeline: contextPipeline?.outputPipeline ?? pipeline.outputPipeline,
    replyToSource: typeof context.replyToSource === "boolean" ? context.replyToSource : pipeline.replyToSource
  };
}

function hasNapCatReplySegment(message: OneBotMessage): boolean {
  if (typeof message === "string") {
    return /\[CQ:reply\b[^\]]*\]/i.test(message);
  }
  return message.some((segment) => segment.type.toLowerCase() === "reply");
}


function stableDeliveryJson(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stableDeliveryJson).join(",")}]`;
  return `{${Object.entries(value as Record<string, unknown>)
    .filter(([, item]) => item !== undefined)
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([key, item]) => `${JSON.stringify(key)}:${stableDeliveryJson(item)}`)
    .join(",")}}`;
}

export function agentReplyDeliveryTrace(request: AgentReplyRequest): { deliveryId?: string; deliveryRequestDigest?: string } {
  const deliveryId = requestField(request, "deliveryId");
  if (!deliveryId) return {};
  return {
    deliveryId,
    deliveryRequestDigest: createHash("sha256").update(stableDeliveryJson(request), "utf8").digest("hex")
  };
}

/** Business projection owned by Outbox: audit metadata is not a send result. */
export function projectAgentReplyHistoryResult(data: Readonly<Record<string, unknown>>, allowDraft = false): AgentReplyResult {
  if (typeof data.ok !== "boolean" || !["sent", "draft", "blocked", "failed"].includes(String(data.status))) {
    throw new Error("Original Outbox result is invalid.");
  }
  const result: AgentReplyResult = { ok: data.ok, status: data.status as AgentReplyResult["status"] };
  const deliveryError = projectNapCatDeliveryError(data.deliveryError);
  if (deliveryError) result.deliveryError = deliveryError;
  if (data.targetType !== undefined) {
    if (data.targetType !== "group" && data.targetType !== "private" && data.targetType !== "role_panel"
      && data.targetType !== "plan_feedback" && data.targetType !== "voice_transcript" && data.targetType !== "rabilink") {
      throw new Error("Original Outbox result is invalid.");
    }
    result.targetType = data.targetType;
  }
  const stringFields = ["reason", "routeProfileId", "messageId", "groupId", "userId",
    "instanceId", "sentMessageId", "sentFileId", "sentFileName"] as const;
  for (const key of stringFields) {
    if (data[key] === undefined) continue;
    if (typeof data[key] !== "string") throw new Error("Original Outbox result is invalid.");
    Object.assign(result, { [key]: data[key] });
  }
  if (data.draft !== undefined) {
    if (!allowDraft) throw new Error("Draft history cannot prove original terminal delivery.");
    const draft = data.draft as Record<string, unknown>;
    if (!draft || typeof draft !== "object" || typeof draft.text !== "string") throw new Error("Original Outbox draft is invalid.");
    result.draft = { text: draft.text };
    for (const key of ["targetType", "groupId", "userId"] as const) {
      if (draft[key] === undefined) continue;
      if (typeof draft[key] !== "string") throw new Error("Original Outbox draft is invalid.");
      result.draft[key] = draft[key];
    }
  }
  return result;
}

/** Select only the same explicit-route log used by this owner; never scan other routes. */
export function agentReplyHistorySource(request: AgentReplyRequest, options: AgentReplyOptions) {
  const route = resolveExplicitSendRoute(options, requestField(request, "routeProfileId"));
  if (!route) throw new Error("Original Outbox route is unavailable.");
  return { logPath: path.join(agentReplyDataDirsForRoute(options, route)[0], "outbox-adapter.log.jsonl"),
    traceReplyRequest: agentReplyDeliveryTrace, projectResult: projectAgentReplyHistoryResult };
}

function outboxData(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

export async function inspectAgentReplyDelivery(
  request: AgentReplyRequest,
  options: AgentReplyOptions
): Promise<AgentReplyDeliveryInspection> {
  const trace = agentReplyDeliveryTrace(request);
  if (!trace.deliveryId || !trace.deliveryRequestDigest) {
    return { state: "uncertain", reason: "Delivery readback requires a stable deliveryId." };
  }
  const route = resolveExplicitSendRoute(options, requestField(request, "routeProfileId"));
  if (!route) {
    return { state: "uncertain", reason: "The explicit route cannot be resolved for authoritative Outbox readback." };
  }
  const logPath = path.join(agentReplyDataDirsForRoute(options, route)[0], "outbox-adapter.log.jsonl");
  if (!fs.existsSync(logPath)) return { state: "missing" };

  let logText: string;
  try {
    logText = await fs.promises.readFile(logPath, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return { state: "missing" };
    return {
      state: "uncertain",
      reason: `The Outbox log could not be read authoritatively: ${error instanceof Error ? error.message : String(error)}`
    };
  }

  let requestSeen = false;
  let mismatchedPayload = false;
  let completed: AgentReplyResult | undefined;
  for (const line of logText.split(/\r?\n/)) {
    if (!line.trim()) continue;
    let entry: Record<string, unknown>;
    try {
      entry = JSON.parse(line) as Record<string, unknown>;
    } catch {
      continue;
    }
    const data = outboxData(entry.data);
    if (!data) continue;
    const nestedRequest = outboxData(data.request);
    const recordedDeliveryId = String(data.deliveryId ?? nestedRequest?.deliveryId ?? "").trim();
    if (recordedDeliveryId !== trace.deliveryId) continue;
    const recordedDigest = String(data.deliveryRequestDigest ?? "").trim()
      || (nestedRequest ? agentReplyDeliveryTrace(nestedRequest).deliveryRequestDigest : "");
    if (recordedDigest !== trace.deliveryRequestDigest) {
      mismatchedPayload = true;
      continue;
    }
    if (entry.event === "send_requested") requestSeen = true;
    const status = String(data.status ?? "");
    if (["sent", "failed", "blocked", "draft"].includes(status)) {
      const speechSynthesisReceipt = entry.event === "rabispeech_tts_sent"
        && data.targetType === "voice_transcript" && Boolean(outboxData(data.speech));
      if (status === "sent" && !String(data.sentMessageId ?? data.sentFileId ?? "").trim() && !speechSynthesisReceipt) {
        requestSeen = true;
        continue;
      }
      try { completed = projectAgentReplyHistoryResult(data, true); }
      catch { return { state: "uncertain", reason: "Original Outbox result is invalid." }; }
    }
  }
  if (completed) return { state: "completed", result: completed };
  if (mismatchedPayload) {
    return { state: "uncertain", reason: "The deliveryId exists in Outbox with a different payload digest." };
  }
  if (requestSeen) {
    return { state: "uncertain", reason: "Outbox recorded the send request without an authoritative terminal result." };
  }
  return { state: "missing" };
}

function normalizedNapCatUserId(value: string | undefined): string | undefined {
  const userId = value?.trim();
  return userId && /^\d+$/.test(userId) ? userId : undefined;
}

function hasNapCatAtSegment(message: OneBotMessage, userId: string): boolean {
  if (typeof message === "string") {
    return new RegExp(`\\[CQ:at,qq=${userId}(?:[,\\]])`, "i").test(message);
  }
  return message.some((segment) => segment.type.toLowerCase() === "at" && String(segment.data.qq ?? "") === userId);
}

export function napcatGroupReplyMessage(
  message: OneBotMessage,
  sourceMessageId: string | undefined,
  replyToSource: boolean,
  sourceUserId?: string
): OneBotMessage {
  if (!replyToSource || !sourceMessageId) {
    return message;
  }
  const userId = normalizedNapCatUserId(sourceUserId);
  const shouldMentionSource = Boolean(userId && !hasNapCatAtSegment(message, userId));
  if (typeof message === "string") {
    const reply = `[CQ:reply,id=${sourceMessageId}]`;
    const mention = shouldMentionSource ? `[CQ:at,qq=${userId}]` : "";
    if (!hasNapCatReplySegment(message)) return `${reply}${mention}${message}`;
    if (!mention) return message;
    return message.replace(/(\[CQ:reply\b[^\]]*\])/i, `$1${mention}`);
  }
  const result = [...message];
  let replyIndex = result.findIndex((segment) => segment.type.toLowerCase() === "reply");
  if (replyIndex < 0) {
    result.unshift({ type: "reply", data: { id: sourceMessageId } });
    replyIndex = 0;
  }
  if (shouldMentionSource && userId) {
    result.splice(replyIndex + 1, 0, { type: "at", data: { qq: userId } });
  }
  return result;
}

function napcatPolicy(route: ResolvedRoute): NormalizedMessageAdapterPolicy {
  return messageAdapterPolicyFor({
    id: route.runtime.id,
    gatewayPort: 0,
    messageAdapters: ["napcat"],
    messageAdapterPolicies: route.runtime.messageAdapterPolicies
  }, "napcat");
}

function speechPolicy(route: ResolvedRoute): NormalizedMessageAdapterPolicy {
  return messageAdapterPolicyFor({
    id: route.runtime.id,
    gatewayPort: 0,
    messageAdapters: ["speech"],
    messageAdapterPolicies: route.runtime.messageAdapterPolicies
  }, "speech");
}

function wecomPolicy(route: ResolvedRoute): NormalizedMessageAdapterPolicy {
  return messageAdapterPolicyFor({
    id: route.runtime.id,
    gatewayPort: 0,
    messageAdapters: ["wecom"],
    messageAdapterPolicies: route.runtime.messageAdapterPolicies
  }, "wecom");
}

function feishuPolicy(route: ResolvedRoute): NormalizedMessageAdapterPolicy {
  return messageAdapterPolicyFor({
    id: route.runtime.id,
    gatewayPort: 0,
    messageAdapters: ["feishu"],
    messageAdapterPolicies: route.runtime.messageAdapterPolicies
  }, "feishu");
}

function rabiLinkPolicy(route: ResolvedRoute): NormalizedMessageAdapterPolicy {
  return messageAdapterPolicyFor({
    id: route.runtime.id,
    gatewayPort: 0,
    messageAdapters: ["rabilink"],
    messageAdapterPolicies: route.runtime.messageAdapterPolicies
  }, "rabilink");
}
function wecomEndpoint(route: ResolvedRoute): WeComEndpoint | undefined {
  const botId = route.runtime.wecomBotId?.trim() || process.env.WECOM_BOT_ID?.trim() || "";
  const secret = route.runtime.wecomBotSecret?.trim() || process.env.WECOM_BOT_SECRET?.trim() || "";
  if (!botId || !secret) return undefined;
  return {
    botId,
    secret,
    wsUrl: route.runtime.wecomWsUrl?.trim() || process.env.WECOM_WS_URL?.trim() || undefined
  };
}

function feishuEndpoint(route: ResolvedRoute): FeishuEndpoint | undefined {
  const subscriptionEnabled = route.runtime.feishuEventSubscriptionEnabled === true
    || process.env.FEISHU_EVENT_SUBSCRIPTION_ENABLED?.trim().toLowerCase() === "true";
  if (!subscriptionEnabled) return undefined;
  const appId = route.runtime.feishuAppId?.trim() || process.env.FEISHU_APP_ID?.trim() || "";
  const appSecret = route.runtime.feishuAppSecret?.trim() || process.env.FEISHU_APP_SECRET?.trim() || "";
  return appId && appSecret ? { appId, appSecret } : undefined;
}

function appendAdapterReply(
  options: AgentReplyOptions,
  route: ResolvedRoute,
  adapterType: MessageEndpointType,
  target: SourceRecord,
  content: ReplyContent,
  request: AgentReplyRequest
): AgentReplyResult {
  const dir = agentReplyDataDirsForRoute(options, route)[0];
  fs.mkdirSync(dir, { recursive: true });
  const id = `${adapterType}-reply-${Date.now()}`;
  const replyFileName = `${adapterType}-replies.jsonl`;
  const serialized = `${JSON.stringify({
    time: Math.floor(Date.now() / 1000),
    id,
    messageId: target.messageId,
    targetType: target.targetType,
    adapterType,
    text: content.text,
    payloadType: content.kind,
    deliveryId: requestField(request, "deliveryId"),
    sender: requestField(request, "senderAgentType") && requestField(request, "senderSessionId")
      ? {
          agentType: requestField(request, "senderAgentType"),
          sessionId: requestField(request, "senderSessionId")
        }
      : undefined,
    ...(adapterType === "rabilink" ? { final: true } : {}),
    replyContext: contextObject(request),
    payload: payloadObject(request)
  })}\n`;
  try {
    fs.appendFileSync(path.join(dir, replyFileName), serialized, "utf8");
  } catch (error) {
    recordDataMutationAudit({
      level: "error",
      group: "delivery",
      event: "adapter_reply_append_failed",
      owner: "outbox",
      action: "append-adapter-reply",
      target: { type: "adapter-reply", id },
      dataSource: { kind: "ledger", id: replyFileName },
      outcome: "failed",
      error
    });
    throw error;
  }
  recordDataMutationAudit({
    group: "delivery",
    event: "adapter_reply_appended",
    owner: "outbox",
    action: "append-adapter-reply",
    target: { type: "adapter-reply", id },
    dataSource: { kind: "ledger", id: replyFileName },
    outcome: "committed",
    after: { revision: id },
    result: adapterType
  });
  return {
    ok: true,
    status: "sent",
    reason: `Queued for ${adapterType} output.`,
    routeProfileId: route.profile?.id ?? route.runtime.id,
    messageId: target.messageId,
    targetType: target.targetType,
    groupId: target.groupId,
    userId: target.userId,
    instanceId: target.instanceId,
    sentMessageId: id
  };
}

function draft(reason: string, text: string, target: SourceRecord, routeProfileId?: string): AgentReplyResult {
  return {
    ok: false,
    status: "draft",
    reason,
    routeProfileId,
    messageId: target.messageId,
    targetType: target.targetType,
    groupId: target.groupId,
    userId: target.userId,
    instanceId: target.instanceId,
    draft: {
      text,
      targetType: target.targetType,
      groupId: target.groupId,
      userId: target.userId
    }
  };
}

async function appendRolePanelReply(
  options: AgentReplyOptions,
  route: ResolvedRoute,
  target: SourceRecord,
  text: string,
  attachments: RolePanelAttachment[],
  request: AgentReplyRequest
): Promise<AgentReplyResult> {
  if (agentReplyPersonaDeviceId(route)) {
    return { ok: false, status: "blocked", reason: "REMOTE_PERSONA_OWNER_REQUIRED: role panel replies must use the explicit remote persona owner.", routeProfileId: route.profile?.id ?? route.runtime.id, messageId: target.messageId, targetType: "role_panel" };
  }
  const roleId = valueString(target.roleId ?? route.profile?.agentRoleId ?? route.runtime.agentRoleId);
  if (!roleId) {
    return { ok: false, status: "blocked", reason: "Role panel reply requires a role id.", routeProfileId: route.profile?.id ?? route.runtime.id, messageId: target.messageId };
  }
  const deliveryId = requestField(request, "deliveryId");
  if (!deliveryId) {
    return { ok: false, status: "blocked", reason: "Role panel reply requires a stable deliveryId.", routeProfileId: route.profile?.id ?? route.runtime.id, messageId: target.messageId };
  }
  if (!options.appendRolePanelTimeline) {
    return { ok: false, status: "blocked", reason: "Role panel timeline storage is unavailable.", routeProfileId: route.profile?.id ?? route.runtime.id, messageId: target.messageId };
  }
  const timelineMessageId = `role-panel-assistant-${createHash("sha256")
    .update(`${roleId}\u0000${deliveryId}`, "utf8")
    .digest("hex")
    .slice(0, 24)}`;
  await options.appendRolePanelTimeline(roleId, {
    id: timelineMessageId,
    time: Math.floor(Date.now() / 1000),
    roleId,
    gatewayId: route.runtime.id,
    routeProfileId: route.profile?.id ?? route.runtime.id,
    direction: "assistant",
    sender: "Agent",
    text,
    attachments,
    status: "sent",
    replyToMessageId: target.messageId,
    replyContext: contextObject(request)
  });
  return {
    ok: true,
    status: "sent",
    reason: "Sent to role panel timeline.",
    routeProfileId: route.profile?.id ?? route.runtime.id,
    messageId: target.messageId,
    targetType: "role_panel"
  };
}

function weixinPolicy(route: ResolvedRoute): NormalizedMessageAdapterPolicy {
  return messageAdapterPolicyFor({
    id: route.runtime.id,
    gatewayPort: 0,
    messageAdapters: ["weixin"],
    messageAdapterPolicies: route.runtime.messageAdapterPolicies
  }, "weixin");
}

async function appendPlanFeedbackReply(
  options: AgentReplyOptions,
  route: ResolvedRoute,
  target: SourceRecord,
  text: string,
  request: AgentReplyRequest
): Promise<AgentReplyResult> {
  if (agentReplyPersonaDeviceId(route)) {
    return { ok: false, status: "blocked", reason: "REMOTE_PERSONA_OWNER_REQUIRED: plan feedback must use the explicit remote plan owner.", routeProfileId: route.profile?.id ?? route.runtime.id, messageId: target.messageId, targetType: "plan_feedback" };
  }
  const context = contextObject(request);
  const routeRoleId = valueString(route.profile?.agentRoleId ?? route.runtime.agentRoleId);
  const roleId = valueString(context.roleId ?? target.roleId ?? routeRoleId);
  const planId = typeof context.planId === "string" ? context.planId : undefined;
  const stepId = valueString(context.planStepId);
  if (!roleId || !planId) {
    return {
      ok: false,
      status: "blocked",
      reason: "Plan feedback reply requires roleId and planId in replyContext.",
      routeProfileId: route.profile?.id ?? route.runtime.id,
      messageId: target.messageId,
      targetType: "plan_feedback"
    };
  }
  if (routeRoleId && routeRoleId !== roleId) {
    return {
      ok: false,
      status: "blocked",
      reason: `Plan feedback role ${roleId} does not match route role ${routeRoleId}.`,
      routeProfileId: route.profile?.id ?? route.runtime.id,
      messageId: target.messageId,
      targetType: "plan_feedback"
    };
  }
  const deliveryId = valueString(request.deliveryId);
  if (!deliveryId) {
    return {
      ok: false,
      status: "blocked",
      reason: "Plan feedback reply requires a stable deliveryId.",
      routeProfileId: route.profile?.id ?? route.runtime.id,
      messageId: target.messageId,
      targetType: "plan_feedback"
    };
  }
  const responseId = valueString(context.planFeedbackResponseId)
    || deliveryId;
  const responseKind = valueString(context.planFeedbackKind) === "guidance"
    ? "guidance_response"
    : "approval_response";
  if (!options.submitPlanFeedback) {
    return {
      ok: false,
      status: "blocked",
      reason: "PLAN_FEEDBACK_SUBMIT_UNAVAILABLE: plan feedback submit port is not available.",
      routeProfileId: route.profile?.id ?? route.runtime.id,
      messageId: target.messageId,
      targetType: "plan_feedback"
    };
  }
  let submitted: AgentPlanFeedbackSubmitResult;
  try {
    submitted = await options.submitPlanFeedback({
      roleId,
      planId,
      feedbackId: responseId,
      deliveryId,
      stepId,
      gatewayId: route.runtime.id,
      kind: responseKind,
      text
    });
  } catch (error) {
    return {
      ok: false,
      status: "blocked",
      reason: error instanceof Error ? error.message : String(error),
      routeProfileId: route.profile?.id ?? route.runtime.id,
      messageId: target.messageId,
      targetType: "plan_feedback"
    };
  }
  const { record, created } = submitted;
  if (created) {
    options.publishEvent?.("plan_feedback_changed", {
      roleId,
      planId,
      feedbackId: record.id,
      replyToFeedbackId: valueString(context.planFeedbackId)
    });
  }
  return {
    ok: true,
    status: "sent",
    reason: responseKind === "guidance_response"
      ? "Saved as a plan guidance response."
      : "Saved as a plan approval response.",
    routeProfileId: route.profile?.id ?? route.runtime.id,
    messageId: target.messageId,
    targetType: "plan_feedback",
    sentMessageId: record.id
  };
}

function routeVariable(route: ResolvedRoute, key: string): string {
  return String(route.profile?.routeVariables?.[key] ?? route.runtime.routeVariables?.[key] ?? "").trim();
}

async function postRabiSpeechOutput(
  options: AgentReplyOptions,
  request: AgentReplyRequest,
  route: ResolvedRoute,
  pipeline: ResolvedPipeline,
  text: string,
  requestLocalSpeech: typeof import("./speech/localSpeechClient.js").requestLocalSpeech
): Promise<{ playbackJob?: string; provider?: string; model?: string }> {
  const context = contextObject(request);
  const roleId = valueString(route.profile?.agentRoleId ?? route.runtime.agentRoleId) || "default";
  const speed = Number(routeVariable(route, "speechSpeed") || "1");
  const serviceUrl = typeof options.speechServiceUrl === "function" ? options.speechServiceUrl() : options.speechServiceUrl ?? process.env.RABISPEECH_URL;
  if (!serviceUrl?.trim()) throw new Error("RabiSpeech endpoint is unavailable; start the managed service or configure an explicit service URL.");
  const result = await requestLocalSpeech(serviceUrl, "/v1/audio/speech", {
    method: "POST",
    headers: { "content-type": "application/json; charset=utf-8" },
    body: JSON.stringify({
      model: routeVariable(route, "speechTtsModel") || "tts-local",
      input: text,
      voice: roleId,
      response_format: "wav",
      speed: Number.isFinite(speed) && speed >= 0.25 && speed <= 4 ? speed : 1,
      language: routeVariable(route, "speechLanguage") || null,
      instructions: routeVariable(route, "speechInstructions") || null,
      play: pipeline.ttsPlay,
      session_id: valueString(context.sessionId) || valueString(request.sessionId) || null,
      route_id: route.profile?.id ?? route.runtime.id
    })
  });
  if (result.status < 200 || result.status >= 300) {
    throw new Error(`RabiSpeech returned HTTP ${result.status}: ${result.body.toString("utf8").slice(0, 500)}`);
  }
  return {
    playbackJob: result.headers["x-rabispeech-playback-job"],
    provider: result.headers["x-rabispeech-provider"],
    model: result.headers["x-rabispeech-model"]
  };
}

export async function handleAgentReply(request: AgentReplyRequest, options: AgentReplyOptions): Promise<AgentReplyResult> {
  const leases = new Map<string, MessageEndpointEgressLease>();
  const captured = structuredClone(request);
  const snapshotOptions = { ...options, runtimes: structuredClone(options.runtimes) };
  const bind = <T extends (...args: any[]) => any>(type: string, operation: string): T => ((...args: unknown[]) => {
    options.assertEndpointCurrent?.();
    if (type === "napcat") options.assertReplySourceCurrent?.();
    let lease = leases.get(type);
    if (!lease) {
      const provider = options.endpointEgress?.(`endpoint.${type}.egress@1`);
      if (!provider) { throw Object.assign(new Error(`Endpoint ${type} is disabled or unavailable.`), { code: "ENDPOINT_EGRESS_UNAVAILABLE" }); }
      lease = provider.acquire({ request: captured });
      leases.set(type, lease);
    }
    return lease.call(operation, args);
  }) as T;
  try {
    return await handleAgentReplyWithEgress(captured, snapshotOptions, options, bind);
  } finally { for (const lease of leases.values()) lease.release(); }
}

function egressFailureStatus(error: unknown): "blocked" | "failed" {
  return (error as {code?: string} | undefined)?.code === "ENDPOINT_EGRESS_UNAVAILABLE" ? "blocked" : "failed";
}

function normalizeWeComError(error: unknown): string {
  if (!(error instanceof Error)) return String(error);
  const code = (error as Error & {code?: string}).code;
  return code ? `${code}: ${error.message}` : error.message;
}

async function handleAgentReplyWithEgress(request: AgentReplyRequest, options: AgentReplyOptions, currentOptions: AgentReplyOptions,
  bind: <T extends (...args: any[]) => any>(type: string, operation: string) => T): Promise<AgentReplyResult> {
  const getLoginInfo = bind<typeof import("./plugins/io.rabiroute.endpoint.napcat/src/napcat.js").getLoginInfo>("napcat", "getLoginInfo");
  const sendGroupMessage = bind<typeof import("./plugins/io.rabiroute.endpoint.napcat/src/napcat.js").sendGroupMessage>("napcat", "sendGroupMessage");
  const sendPrivateMessage = bind<typeof import("./plugins/io.rabiroute.endpoint.napcat/src/napcat.js").sendPrivateMessage>("napcat", "sendPrivateMessage");
  const uploadGroupFile = bind<typeof import("./plugins/io.rabiroute.endpoint.napcat/src/napcat.js").uploadGroupFile>("napcat", "uploadGroupFile");
  const uploadPrivateFile = bind<typeof import("./plugins/io.rabiroute.endpoint.napcat/src/napcat.js").uploadPrivateFile>("napcat", "uploadPrivateFile");
  const napcatStickerMessage = bind<typeof import("./plugins/io.rabiroute.endpoint.napcat/src/napcatStickers.js").napcatStickerMessage>("napcat", "napcatStickerMessage");
  const sendWeComMessage = bind<typeof import("./plugins/io.rabiroute.endpoint.wecom/src/wecom.js").sendWeComMessage>("wecom", "sendWeComMessage");
  const sendFeishuText = bind<typeof import("./plugins/io.rabiroute.endpoint.feishu/src/feishu.js").sendFeishuText>("feishu", "sendFeishuText");
  const sendWeixinText = bind<typeof import("./plugins/io.rabiroute.endpoint.weixin/src/weixinOpenClaw.js").sendWeixinText>("weixin", "sendWeixinText");
  const sendWeixinFile = bind<typeof import("./plugins/io.rabiroute.endpoint.weixin/src/weixinOpenClaw.js").sendWeixinFile>("weixin", "sendWeixinFile");
  const sendWeixinImage = bind<typeof import("./plugins/io.rabiroute.endpoint.weixin/src/weixinOpenClaw.js").sendWeixinImage>("weixin", "sendWeixinImage");
  const publishRabiLinkRelayMessage = bind<typeof import("./plugins/io.rabiroute.endpoint.rabilink/src/adapters/rabilinkRelayWorker.js").publishRabiLinkRelayMessage>("rabilink", "publishRabiLinkRelayMessage");
  const uploadRabiLinkRelayAttachment = bind<typeof import("./plugins/io.rabiroute.endpoint.rabilink/src/adapters/rabilinkRelayWorker.js").uploadRabiLinkRelayAttachment>("rabilink", "uploadRabiLinkRelayAttachment");
  const requestLocalSpeech = bind<typeof import("./speech/localSpeechClient.js").requestLocalSpeech>("speech", "requestLocalSpeech");
  const content: ReplyContent = options.sendVariant
    ? { kind: "text", text: options.sendVariant.variant.text, message: [] }
    : requestContent(request);
  const text = content.text;
  const context = contextObject(request);
  const explicitTarget = request.explicitTarget === true;
  const routeProfileId = requestField(request, "routeProfileId");
  const runtimeRouteId = explicitTarget ? undefined : valueString(context.runtimeRouteId ?? context.gatewayId);
  const messageId = requestField(request, "messageId");
  const contextTarget: SourceRecord = {
    messageId,
    targetType: requestField(request, "targetType") === "plan_feedback"
      ? "plan_feedback"
      : requestField(request, "targetType") === "group"
      ? "group"
      : requestField(request, "targetType") === "private"
        ? "private"
        : requestField(request, "targetType") === "role_panel" || requestField(request, "adapterType") === "rolePanel"
          ? "role_panel"
          : requestField(request, "targetType") === "rabilink" || requestField(request, "adapterType") === "rabilink"
            ? "rabilink"
            : requestField(request, "targetType") === "voice_transcript" || requestField(request, "adapterType") === "fennenote"
            ? "voice_transcript"
            : requestField(request, "groupId")
              ? "group"
              : requestField(request, "userId")
                ? "private"
                : undefined,
    groupId: requestField(request, "groupId"),
    userId: requestField(request, "userId"),
    instanceId: requestField(request, "instanceId"),
    sourceDeviceId: valueString(context.sourceDeviceId),
    sourceDeviceName: valueString(context.sourceDeviceName),
    sourceDeviceKind: valueString(context.sourceDeviceKind),
    adapterType: requestField(request, "adapterType"),
    botUserId: requestField(request, "botUserId"),
    roleId: requestField(request, "roleId"),
    reqId: requestField(request, "wecomReqId"),
    conversationId: requestField(request, "wecomConversationId"),
    chatId: requestField(request, "wecomChatId") || requestField(request, "feishuChatId"),
    messageType: requestField(request, "wecomMessageType")
      || requestField(request, "weixinMessageType"),
    sessionId: requestField(request, "weixinSessionId") || requestField(request, "sessionId")
  };
  const route = explicitTarget
    ? resolveExplicitSendRoute(options, routeProfileId)
    : resolveRoute(options, routeProfileId, messageId, contextTarget, runtimeRouteId);
  const withConversation = (data: Record<string, unknown>): Record<string, unknown> => route
    ? outboundConversationData(route, contextTarget, context, text, data)
    : data;
  const deliveryTrace = agentReplyDeliveryTrace(request);
  const withDeliveryTrace = (data: Record<string, unknown>): Record<string, unknown> => ({ ...data, ...deliveryTrace });
  appendOutboxLog(options, route, "info", explicitTarget ? "send_requested" : "reply_requested", text.slice(0, 500), { routeProfileId, messageId, payloadKind: content.kind, request, ...deliveryTrace });

  if (!route) {
    const result: AgentReplyResult = { ok: false, status: "blocked", reason: explicitTarget ? "An exact enabled routeId is required for sending." : "Route source context is required when multiple routes are configured.", routeProfileId, messageId, draft: { text } };
    appendOutboxLog(options, route, "warning", "reply_blocked", result.reason ?? "blocked", result);
    return result;
  }

  if (agentReplyPersonaDeviceId(route) && content.managedPlanAttachment) {
    const result: AgentReplyResult = {
      ok: false, status: "blocked", routeProfileId: route.profile?.id ?? route.runtime.id, messageId,
      reason: "REMOTE_PERSONA_OWNER_REQUIRED: a remote persona plan attachment cannot be resolved through local plan storage."
    };
    appendOutboxLog(options, route, "warning", "reply_blocked", result.reason!, result);
    return result;
  }

  if (options.sendVariant) {
    const { variant, target } = options.sendVariant;
    const selectedRouteId = route.profile?.id ?? route.runtime.id;
    const channel = variant.channel as Parameters<typeof messageAdapterPolicyFor>[1];
    const policy = messageAdapterPolicyFor({ id: route.runtime.id, gatewayPort: 0, messageAdapters: [channel],
      messageAdapterPolicies: route.runtime.messageAdapterPolicies }, channel);
    const kinds = text.trim() || !variant.mediaKinds.length ? ["text" as const, ...variant.mediaKinds] : variant.mediaKinds;
    if (!explicitTarget || channel !== request.sendChannel || !route.runtime.messageAdapters?.includes(channel)
      || route.runtime.messageAdaptersDisabled?.includes(channel) || !policy.outputEnabled || kinds.some(kind => !policy.supportedOutputs.includes(kind))) {
      const result: AgentReplyResult = { ...draft("The selected Route does not allow this endpoint's requested output.", text, contextTarget, selectedRouteId), status: "blocked" };
      appendOutboxLog(options, route, "warning", "reply_blocked", result.reason!, withDeliveryTrace(result));
      return result;
    }
    if (agentReplyPersonaDeviceId(route) && variant.attachments.some(attachment => "planAttachment" in attachment)) {
      const result: AgentReplyResult = { ok: false, status: "blocked", routeProfileId: selectedRouteId, messageId,
        reason: "REMOTE_PERSONA_OWNER_REQUIRED: a remote persona plan attachment cannot be resolved through local plan storage." };
      appendOutboxLog(options, route, "warning", "reply_blocked", result.reason!, withDeliveryTrace(result));
      return result;
    }
    type ResolvedAttachment = NonNullable<Parameters<AgentSendVariant["send"]>[0]["attachments"]>[number];
    const send = async (attachments: readonly ResolvedAttachment[]): Promise<AgentReplyResult> => {
      const attachment = variant.attachments[attachments.length];
      if (attachment) {
        const next = (file: { path: string; fileName: string }) => send([...attachments, { kind: attachment.kind, ...file }]);
        if ("fileId" in attachment) {
          if (!options.withManagedGroupFile) throw new Error("Managed upload resolver is unavailable for this route.");
          return options.withManagedGroupFile(attachment.fileId, attachment.fileSha256, next);
        }
        const reference = managedPlanAttachmentReference({ planAttachment: attachment.planAttachment }, attachment.kind)!;
        return resolveManagedPlanAttachment(options, reference, next);
      }
      options.assertVariantAuthority?.();
      options.assertEndpointCurrent?.();
      options.assertReplySourceCurrent?.();
      const sent = await variant.send({ deliveryId: variant.deliveryId, gatewayId: route.runtime.id, routeId: selectedRouteId, target,
        sourceDataDirs: agentReplyDataDirsForRoute(options, route), ...(attachments.length ? { attachments } : {}) });
      const destination = { ...contextTarget, ...sent.target };
      const result = { ok: true, routeProfileId: selectedRouteId, messageId,
        targetType: destination.targetType, groupId: destination.groupId, userId: destination.userId, instanceId: destination.instanceId };
      if ("acknowledged" in sent) {
        const ack: AgentReplyResult = { ...result, status: "acknowledged", receiptMode: "ack-only" };
        appendOutboxLog(options, route, "info", "reply_acknowledged", "Native action acknowledged.", withDeliveryTrace(ack));
        return ack;
      }
      const message: AgentReplyResult = { ...result, status: "sent", sentMessageId: sent.messageId };
      appendOutboxLog(options, route, "info", "reply_sent", text.slice(0, 500), withDeliveryTrace(outboundConversationData(route,
        destination, { ...context, ...(sent.conversationKey ? { conversationKey: sent.conversationKey } : {}) }, text, message)));
      return message;
    };
    return send([]);
  }

  const routeSourceRecord = "sourceRecord" in route ? route.sourceRecord : undefined;
  if (contextTarget.adapterType === "qqbot") {
    const policy = messageAdapterPolicyFor({
      id: route.runtime.id,
      gatewayPort: 0,
      messageAdapters: ["qqbot"],
      messageAdapterPolicies: route.runtime.messageAdapterPolicies
    }, "qqbot");
    const source = messageId?.startsWith("qqbot-") && route.runtime.qqbotAccountId
      && route.runtime.messageAdapters?.includes("qqbot") && !route.runtime.messageAdaptersDisabled?.includes("qqbot")
      ? agentReplyDataDirsForRoute(options, route).map(dir => path.join(dir, "qqbot-messages.jsonl"))
        .map(file => readJsonl(file).find(item => item.messageId === messageId && item.adapterType === "qqbot"
          && item.gatewayId === route.runtime.id && item.instanceId === route.runtime.qqbotAccountId))
        .find(Boolean) as QqBotMessageRecord | undefined
      : undefined;
    if (!source?.platformMessageId || !policy.outputEnabled || !policy.supportedOutputs.includes("text") || content.kind !== "text" || !text.trim()) {
      const result: AgentReplyResult = { ...draft("QQ 机器人回复需要当前 Route 的来源消息和已启用的文本发送。", text, contextTarget, routeProfileId), status: "blocked" };
      appendOutboxLog(options, route, "warning", "reply_blocked", result.reason ?? "blocked", result);
      return result;
    }
    const groupId = source.groupId ?? (!source.dmGuildId ? source.channelId : undefined);
    const target = sourceRecordFromLog({ ...source, groupId }, groupId ? "group" : "private", "qqbot");
    try {
      const send = bind<(source: QqBotMessageRecord, text: string) => Promise<{ messageId: string }>>("qqbot", "reply");
      const sent = await send(source, text);
      const result: AgentReplyResult = { ok: true, status: "sent", routeProfileId: route.profile?.id ?? route.runtime.id, messageId,
        targetType: target.targetType, groupId: target.groupId, userId: target.userId, instanceId: target.instanceId, sentMessageId: sent.messageId };
      const conversationKey = resolveMessageConversationKey({ adapter: "qqbot", gatewayId: source.gatewayId,
        instanceId: source.instanceId, groupId: source.groupId, userId: source.userId,
        qqbotChannelId: source.channelId, qqbotDmGuildId: source.dmGuildId });
      appendOutboxLog(options, route, "info", "qqbot_reply_sent", text.slice(0, 500), outboundConversationData(route, target, { conversationKey }, text, result));
      return result;
    } catch (error) {
      const result: AgentReplyResult = { ...draft(error instanceof Error ? error.message : "QQ 机器人回复失败。", text, target, routeProfileId), status: egressFailureStatus(error) };
      appendOutboxLog(options, route, "error", "qqbot_reply_failed", result.reason ?? "failed", result);
      return result;
    }
  }
  const loggedTarget = routeSourceRecord ?? findSourceRecord(options, route, messageId);
  const definedContextTarget = Object.fromEntries(
    Object.entries(contextTarget).filter(([, value]) => value !== undefined)
  ) as SourceRecord;
  const target = explicitTarget
    ? { ...loggedTarget, ...definedContextTarget }
    : contextTarget.targetType === "plan_feedback"
      ? { ...loggedTarget, ...contextTarget }
      : { ...contextTarget, ...loggedTarget };
  if (!explicitTarget && target.targetType === "group" && !target.groupId && route.runtime.targetGroupId) {
    target.groupId = String(route.runtime.targetGroupId);
  }
  if (target.targetType === "plan_feedback") {
    const result = await appendPlanFeedbackReply(options, route, target, text, request);
    appendOutboxLog(options, route, result.ok ? "info" : "warning", result.ok ? "plan_feedback_reply_sent" : "reply_blocked", result.reason ?? "", result);
    return result;
  }
  if (target.targetType === "role_panel" || target.adapterType === "rolePanel") {
    const roleDir = !agentReplyPersonaDeviceId(route) ? conversationDataDirForRoute(options, route) : undefined;
    const sourceId = target.messageId;
    const source = roleDir && sourceId?.startsWith("web-") ? findRoleChatMessage(roleDir, sourceId) : undefined;
    if (roleDir && source) {
      const deliveryId = requestField(request, "deliveryId");
      const roleId = valueString(route.profile?.agentRoleId ?? route.runtime.agentRoleId);
      if (!deliveryId || !roleId) return { ok: false, status: "blocked", reason: "Role chat reply requires an owning role and a stable delivery ID." };
      const id = `reply-${createHash("sha256").update(deliveryId).digest("hex")}`;
      const attachments: RoleChatAttachment[] = [];
      if (content.kind !== "text" && content.file) {
        const file = validatedOutboundFilePath(options.rootDir, content.file);
        attachments.push(await archiveRoleChatAttachment(roleDir, roleId, file, {
          kind: content.kind === "image" ? "image" : content.kind === "voice" ? "voice" : "file",
          name: content.fileName || path.basename(file)
        }));
      }
      const { row, inserted } = appendRoleChat(roleDir, { id, direction: "assistant", time: Date.now(), text,
        attachments, replyToMessageId: source.id });
      if (inserted) options.publishEvent?.("role_chat_changed", { roleId, cursor: row.cursor });
      try {
        await publishRabiLinkRelayMessage("角色聊天有新消息", { source: "RabiRoute role chat", deliveryId: `role-chat:${id}`,
          proactive: false, targetDeviceKinds: ["phone"], presentation: ["notification"], relay: route.runtime.rabiLinkRelay,
          metadata: { routeProfileId: route.profile?.id ?? route.runtime.id } });
      } catch (error) {
        appendOutboxLog(options, route, "warning", "role_chat_notification_unavailable", error instanceof Error ? error.message : String(error), { id });
      }
      return { ok: true, status: "sent", reason: "Saved in role chat.", routeProfileId: route.profile?.id ?? route.runtime.id,
        messageId: source.id, targetType: "role_panel" };
    }
    const result = await appendRolePanelReply(options, route, target, text, rolePanelAttachmentsForRequest(request, content), request);
    appendOutboxLog(options, route, result.ok ? "info" : "warning", result.ok ? "role_panel_reply_sent" : "reply_blocked", result.reason ?? "", withConversation({ ...result }));
    return result;
  }
  if (target.adapterType === "rabilink" || target.targetType === "rabilink") {
    const policy = rabiLinkPolicy(route);
    if (!policy.outputEnabled) {
      const result: AgentReplyResult = { ...draft("RabiLink message sending is disabled by this route policy.", text, target, route.profile?.id ?? route.runtime.id), status: "blocked" };
      appendOutboxLog(options, route, "warning", "reply_blocked", result.reason ?? "blocked", result);
      return result;
    }
    if (!policy.supportedOutputs.includes(content.kind)) {
      const result: AgentReplyResult = { ...draft(`RabiLink route policy does not allow ${content.kind} payloads.`, text, target, route.profile?.id ?? route.runtime.id), status: "blocked" };
      appendOutboxLog(options, route, "warning", "reply_blocked", result.reason ?? "blocked", result);
      return result;
    }
    const proactive = requestFlag(request, "proactive") || (!messageId && contextTarget.targetType === "rabilink");
    const deliveryId = requestField(request, "deliveryId") || randomUUID();
    // A source-bound reply must go back to the device recorded for that message.
    const recordedDeviceId = typeof loggedTarget === "object" && loggedTarget !== null && "sourceDeviceId" in loggedTarget
      ? valueString(loggedTarget.sourceDeviceId)
      : "";
    const replyDeviceId = proactive ? undefined : recordedDeviceId || target.sourceDeviceId;
    const targetDeviceIds = replyDeviceId ? [replyDeviceId] : requestStringList(request, "targetDeviceIds");
    if (targetDeviceIds.length === 0 && target.sourceDeviceId) targetDeviceIds.push(target.sourceDeviceId);
    const targetDeviceKinds = replyDeviceId ? [] : requestStringList(request, "targetDeviceKinds").map((value) => value.toLowerCase());
    const presentation = requestStringList(request, "presentation")
      .map((value) => value.toLowerCase())
      .filter((value): value is "text" | "tts" | "notification" | "haptic" => value === "text" || value === "tts" || value === "notification" || value === "haptic");
    const requestedPriority = requestField(request, "priority")?.toLowerCase();
    const priority = requestedPriority === "quiet" || requestedPriority === "urgent" ? requestedPriority : "normal";
    try {
      const attachments: Array<Record<string, unknown>> = [];
      let roleChatAttachment: RoleChatAttachment | undefined;
      const roleDir = !proactive && !agentReplyPersonaDeviceId(route) ? conversationDataDirForRoute(options, route) : undefined;
      const originalId = target.messageId || messageId;
      const roleChatParent = roleDir && originalId ? findRoleChatMessage(roleDir, `phone-${originalId}`) : undefined;
      const chatRoleId = roleChatParent ? valueString(route.profile?.agentRoleId ?? route.runtime.agentRoleId) : undefined;
      if (content.kind !== "text" && content.file) {
        const filePath = validatedOutboundFilePath(options.rootDir, content.file);
        if (chatRoleId && roleDir) roleChatAttachment = await archiveRoleChatAttachment(roleDir, chatRoleId, filePath, {
          kind: content.kind === "image" ? "image" : content.kind === "voice" ? "voice" : "file",
          name: content.fileName || path.basename(filePath)
        });
        attachments.push(await uploadRabiLinkRelayAttachment(
          filePath,
          mobileAttachmentContentType(content.kind, filePath),
          content.fileName || path.basename(filePath),
          { url: route.runtime.rabiLinkRelay?.url, token: route.runtime.rabiLinkRelay?.token }
        ));
      }
      if (chatRoleId && roleDir && roleChatParent && !request.questionOptions) {
        const id = `reply-${createHash("sha256").update(deliveryId).digest("hex")}`;
        const { row, inserted } = appendRoleChat(roleDir, { id, direction: "assistant", time: Date.now(), text: content.text,
          attachments: roleChatAttachment ? [roleChatAttachment] : [], replyToMessageId: roleChatParent.id });
        if (inserted) options.publishEvent?.("role_chat_changed", { roleId: chatRoleId, cursor: row.cursor });
      }
      const relayResult = await publishRabiLinkRelayMessage(content.text, {
        source: chatRoleId && !request.questionOptions ? "RabiRoute role chat reply"
          : requestField(request, "source") || (proactive ? "RabiRoute active intelligence" : "RabiRoute Agent reply"),
        taskId: proactive ? undefined : target.messageId || messageId,
        deliveryId,
        proactive,
        final: true,
        targetDeviceIds,
        targetDeviceKinds,
        presentation,
        priority,
        attachments,
        relay: route.runtime.rabiLinkRelay,
        metadata: {
          routeProfileId: route.profile?.id ?? route.runtime.id,
          payloadType: content.kind,
          deliveryKind: proactive ? "proactive" : "reply",
          ...(request.questionOptions ? { questionOptions: request.questionOptions } : {})
        }
      });
      appendRabiLinkConversationEntry(rabiLinkConversationDataDir(options, route), {
        entryId: `rabilink-agent:${deliveryId}`,
        direction: "agent_to_user",
        kind: "agent_message",
        text: content.text,
        source: requestField(request, "source") || (proactive ? "RabiRoute active intelligence" : "RabiRoute Agent reply"),
        sender: "Agent",
        messageId: valueString((relayResult.messages as Array<Record<string, unknown>> | undefined)?.[0]?.id),
        taskId: proactive ? undefined : target.messageId || messageId,
        deliveryId,
        routeProfileId: route.profile?.id ?? route.runtime.id,
        targetDeviceIds,
        targetDeviceKinds,
        presentation,
        priority,
        attachments: attachments.map((item) => ({
          id: valueString(item.id),
          kind: valueString(item.kind) === "audio" ? "audio" : valueString(item.kind) === "image" ? "image" : valueString(item.kind) === "video" ? "video" : "file",
          fileName: valueString(item.fileName),
          contentType: valueString(item.contentType),
          size: Number(item.size || 0)
        })),
        proactive,
        final: true,
        requiresReview: false
      }, { splitAfterMs: rabiLinkConversationSplitAfterMs(route) });
      const result = appendAdapterReply(options, route, "rabilink", target, content, request);
      result.reason = proactive
        ? "Queued in the RabiLink continuous message stream."
        : "Queued in the RabiLink outbound message stream.";
      appendOutboxLog(
        options,
        route,
        "info",
        proactive ? "rabilink_proactive_queued" : "rabilink_reply_queued",
        text.slice(0, 500),
        withConversation({ ...result, relayResult, deliveryId, targetDeviceIds, targetDeviceKinds })
      );
      return result;
    } catch (error) {
      const result: AgentReplyResult = {
        ok: false,
        status: egressFailureStatus(error),
        reason: error instanceof Error ? error.message : String(error),
        routeProfileId: route.profile?.id ?? route.runtime.id,
        messageId: target.messageId,
        targetType: "rabilink"
      };
      appendOutboxLog(
        options,
        route,
        "error",
        proactive ? "rabilink_proactive_failed" : "rabilink_reply_failed",
        text.slice(0, 500),
        result
      );
      return result;
    }
  }
  const shouldUseWeixin = target.adapterType === "weixin" || contextTarget.adapterType === "weixin";
  if (shouldUseWeixin) {
    const policy = weixinPolicy(route);
    if (!policy.outputEnabled) {
      const result: AgentReplyResult = { ...draft("Personal Weixin message sending is disabled by this route policy.", text, target, route.profile?.id ?? route.runtime.id), status: "blocked" };
      appendOutboxLog(options, route, "warning", "reply_blocked", result.reason ?? "blocked", result);
      return result;
    }
    if (!policy.supportedOutputs.includes(content.kind) || (content.kind !== "text" && content.kind !== "file" && content.kind !== "image")) {
      const result: AgentReplyResult = { ...draft("The personal Weixin route policy does not allow this payload type.", text, target, route.profile?.id ?? route.runtime.id), status: "blocked" };
      appendOutboxLog(options, route, "warning", "reply_blocked", result.reason ?? "blocked", result);
      return result;
    }
    const sessionId = target.sessionId || target.userId || requestField(request, "weixinSessionId");
    if (!sessionId) {
      const result: AgentReplyResult = { ...draft("Only replies to a known personal Weixin source session can be sent automatically.", text, target, route.profile?.id ?? route.runtime.id), status: "blocked" };
      appendOutboxLog(options, route, "warning", "reply_blocked", result.reason ?? "blocked", result);
      return result;
    }
    const deliveryId = requestField(request, "deliveryId") || randomUUID();
    try {
      const filePath = content.file
        ? validatedOutboundFilePath(options.rootDir, content.file)
        : undefined;
      const sent = content.kind === "image" && filePath
        ? await sendWeixinImage(
            agentReplyDataDirsForRoute(options, route)[0],
            sessionId,
            filePath,
            deliveryId
          )
        : content.kind === "file" && filePath
          ? await sendWeixinFile(
            agentReplyDataDirsForRoute(options, route)[0],
            sessionId,
            filePath,
            content.fileName || path.basename(filePath),
            deliveryId
          )
          : await sendWeixinText(agentReplyDataDirsForRoute(options, route)[0], sessionId, text, deliveryId);
      const result: AgentReplyResult = {
        ok: true,
        status: "sent",
        reason: "Sent to the personal Weixin source session.",
        routeProfileId: route.profile?.id ?? route.runtime.id,
        messageId,
        targetType: "private",
        userId: sessionId,
        sentMessageId: deliveryId
      };
      appendOutboxLog(options, route, "info", "weixin_reply_sent", `Personal Weixin ${content.kind} reply sent.`, withConversation({ ...result, sessionId, deliveryId, sent }));
      return result;
    } catch (error) {
      const result: AgentReplyResult = {
        ok: false,
        status: egressFailureStatus(error),
        reason: error instanceof Error ? error.message : String(error),
        routeProfileId: route.profile?.id ?? route.runtime.id,
        messageId,
        targetType: "private",
        userId: sessionId,
        draft: { text, targetType: "private", userId: sessionId }
      };
      appendOutboxLog(options, route, "error", "weixin_reply_failed", result.reason ?? "failed", result);
      return result;
    }
  }
  const pipeline = replyPipeline(route, request, target);
  const policy = napcatPolicy(route);
  const hasExplicitQqTarget = Boolean(target.targetType && (target.groupId || target.userId));
  const isSourceReply = Boolean(
    target.adapterType === "napcat" ||
    (messageId && loggedTarget) ||
    hasExplicitQqTarget
  );

  if (pipeline.outputAdapter === "tts") {
    const policy = speechPolicy(route);
    if (!policy.outputEnabled) {
      const result: AgentReplyResult = { ...draft("Speech output is disabled by this route policy.", text, target, route.profile?.id ?? route.runtime.id), status: "blocked" };
      appendOutboxLog(options, route, "warning", "reply_blocked", result.reason ?? "blocked", result);
      return result;
    }
    if (content.kind !== "text") {
      const result: AgentReplyResult = { ...draft("RabiSpeech TTS accepts text replies only.", text, target, route.profile?.id ?? route.runtime.id), status: "blocked" };
      appendOutboxLog(options, route, "warning", "reply_blocked", result.reason ?? "blocked", result);
      return result;
    }
    try {
      const speech = await postRabiSpeechOutput(options, request, route, pipeline, text, requestLocalSpeech);
      const result: AgentReplyResult = {
        ok: true,
        status: "sent",
        reason: pipeline.ttsPlay ? "Queued in the RabiSpeech host-wide playback queue." : "Synthesized by RabiSpeech.",
        routeProfileId: route.profile?.id ?? route.runtime.id,
        messageId,
        targetType: "voice_transcript",
        sentMessageId: speech.playbackJob
      };
      appendOutboxLog(options, route, "info", "rabispeech_tts_sent", text.slice(0, 500), withDeliveryTrace(withConversation({ ...result, speech })));
      return result;
    } catch (error) {
      const result: AgentReplyResult = {
        ok: false,
        status: egressFailureStatus(error),
        reason: error instanceof Error ? error.message : String(error),
        routeProfileId: route.profile?.id ?? route.runtime.id,
        messageId,
        targetType: "voice_transcript",
        draft: { text, targetType: "voice_transcript" }
      };
      appendOutboxLog(options, route, "error", "rabispeech_tts_failed", result.reason ?? "failed", withDeliveryTrace({ ...result }));
      return result;
    }
  }

  if (pipeline.outputAdapter === "agent" && !isSourceReply) {
    const result: AgentReplyResult = {
      ok: true,
      status: "sent",
      reason: "Reply kept in the local Agent session.",
      routeProfileId: route.profile?.id ?? route.runtime.id,
      messageId,
      targetType: target.targetType,
      groupId: target.groupId,
      userId: target.userId,
      instanceId: target.instanceId
    };
    appendOutboxLog(options, route, "info", "agent_reply_retained", text.slice(0, 500), withConversation({
      ...result,
      text
    }));
    return result;
  }

  const shouldUseWeCom = pipeline.outputAdapter === "wecom" || target.adapterType === "wecom" || contextTarget.adapterType === "wecom";
  const shouldUseFeishu = pipeline.outputAdapter === "feishu" || target.adapterType === "feishu" || contextTarget.adapterType === "feishu";
  if (shouldUseFeishu) {
    const policy = feishuPolicy(route);
    if (!policy.outputEnabled || !policy.supportedOutputs.includes(content.kind)) {
      const result: AgentReplyResult = { ...draft("Feishu message sending is disabled by this route policy.", text, target, route.profile?.id ?? route.runtime.id), status: "blocked" };
      appendOutboxLog(options, route, "warning", "reply_blocked", result.reason ?? "blocked", result);
      return result;
    }
    const endpoint = feishuEndpoint(route);
    const chatId = valueString(request.feishuChatId) || valueString(contextObject(request).feishuChatId) || target.chatId || target.groupId;
    if (!endpoint || !chatId) {
      const result: AgentReplyResult = { ...draft(!endpoint ? "Feishu sending requires App ID/App Secret and an explicitly confirmed event subscription for this route." : "No Feishu source chat is available for this reply.", text, target, route.profile?.id ?? route.runtime.id), status: "blocked" };
      appendOutboxLog(options, route, "warning", "reply_blocked", result.reason ?? "blocked", result);
      return result;
    }
    try {
      const sent = await sendFeishuText(endpoint, chatId, text);
      const result: AgentReplyResult = { ok: true, status: "sent", reason: "Sent to Feishu source chat.", routeProfileId: route.profile?.id ?? route.runtime.id, messageId, targetType: "group", groupId: chatId, userId: target.userId, instanceId: target.instanceId, sentMessageId: sent.messageId };
      appendOutboxLog(options, route, "info", "feishu_reply_sent", text.slice(0, 500), withConversation({ ...result, sent }));
      return result;
    } catch (error) {
      const result: AgentReplyResult = { ok: false, status: egressFailureStatus(error), reason: error instanceof Error ? error.message : String(error), routeProfileId: route.profile?.id ?? route.runtime.id, messageId, targetType: "group", groupId: chatId, userId: target.userId, instanceId: target.instanceId, draft: { text, targetType: "group", groupId: chatId, userId: target.userId } };
      appendOutboxLog(options, route, "error", "feishu_reply_failed", result.reason ?? "failed", result);
      return result;
    }
  }
  if (shouldUseWeCom) {
    const policy = wecomPolicy(route);
    if (!policy.outputEnabled) {
      const result: AgentReplyResult = { ...draft("WeCom message sending is disabled by this route policy.", text, target, route.profile?.id ?? route.runtime.id), status: "blocked" };
      appendOutboxLog(options, route, "warning", "reply_blocked", result.reason ?? "blocked", result);
      return result;
    }
    if (!policy.supportedOutputs.includes(content.kind)) {
      const result: AgentReplyResult = { ...draft(`WeCom route policy does not allow ${content.kind} payloads.`, text, target, route.profile?.id ?? route.runtime.id), status: "blocked" };
      appendOutboxLog(options, route, "warning", "reply_blocked", result.reason ?? "blocked", result);
      return result;
    }

    const endpoint = wecomEndpoint(route);
    if (!endpoint) {
      const result: AgentReplyResult = { ...draft("No WeCom bot id/secret is configured for this route.", text, target, route.profile?.id ?? route.runtime.id), status: "blocked" };
      appendOutboxLog(options, route, "warning", "reply_blocked", result.reason ?? "blocked", result);
      return result;
    }
    const chatId = target.chatId || target.groupId || target.conversationId;
    if (!chatId) {
      const result: AgentReplyResult = { ...draft("Only current WeCom group source replies or explicit WeCom group targets can be sent automatically.", text, target, route.profile?.id ?? route.runtime.id), status: "blocked" };
      appendOutboxLog(options, route, "warning", "reply_blocked", result.reason ?? "blocked", result);
      return result;
    }
    try {
      const payload = payloadObject(request);
      const sent = await sendWeComMessage(endpoint, {
        chatId,
        text,
        markdown: text,
        payloadType: content.kind === "text" ? "text" : content.kind,
        filePath: payloadValue(request, payload, "filePath", "imagePath", "voicePath", "audioPath", "path", "file"),
        fileUrl: payloadValue(request, payload, "fileUrl", "imageUrl", "voiceUrl", "audioUrl", "url"),
        fileName: payloadValue(request, payload, "fileName", "name")
      });
      const result: AgentReplyResult = {
        ok: true,
        status: "sent",
        reason: target.reqId ? "Sent to WeCom source chat." : "Sent to WeCom chat.",
        routeProfileId: route.profile?.id ?? route.runtime.id,
        messageId,
        targetType: "group",
        groupId: chatId,
        userId: target.userId,
        instanceId: target.instanceId,
        sentMessageId: valueString(sent.messageId ?? sent.reqId)
      };
      appendOutboxLog(options, route, "info", "wecom_reply_sent", text.slice(0, 500), withConversation({ ...result, sent }));
      return result;
    } catch (error) {
      const result: AgentReplyResult = {
        ok: false,
        status: egressFailureStatus(error),
        reason: normalizeWeComError(error),
        routeProfileId: route.profile?.id ?? route.runtime.id,
        messageId,
        targetType: "group",
        groupId: chatId,
        userId: target.userId,
        instanceId: target.instanceId,
        draft: { text, targetType: "group", groupId: chatId, userId: target.userId }
      };
      appendOutboxLog(options, route, "error", "wecom_reply_failed", result.reason ?? "failed", result);
      return result;
    }
  }

  if (pipeline.outputAdapter !== "qq" && !isSourceReply) {
    const result = draft(`Pipeline does not use QQ output: outputAdapter=${pipeline.outputAdapter}.`, text, target, route.profile?.id ?? route.runtime.id);
    appendOutboxLog(options, route, "warning", "reply_draft", result.reason ?? "draft", result);
    return result;
  }

  if (!policy.outputEnabled) {
    const result: AgentReplyResult = { ...draft("NapCat message sending is disabled by this route policy.", text, target, route.profile?.id ?? route.runtime.id), status: "blocked" };
    result.deliveryError = { action: "route_policy", kind: "rejected", ...napcatFailureAdvice("RABI_ROUTE_PERMISSION_DENIED"), platformResult: "not_sent" };
    result.reason = result.deliveryError.message;
    appendOutboxLog(options, route, "warning", "reply_blocked", result.reason ?? "blocked", withDeliveryTrace(result));
    return result;
  }

  if (!policy.supportedOutputs.includes(content.kind)) {
    const result: AgentReplyResult = { ...draft(`NapCat route policy does not allow ${content.kind} payloads.`, text, target, route.profile?.id ?? route.runtime.id), status: "blocked" };
    result.deliveryError = { action: "route_policy", kind: "rejected", ...napcatFailureAdvice("RABI_ROUTE_PERMISSION_DENIED"), platformResult: "not_sent" };
    result.reason = result.deliveryError.message;
    appendOutboxLog(options, route, "warning", "reply_blocked", result.reason ?? "blocked", withDeliveryTrace(result));
    return result;
  }

  if (target.adapterType && target.adapterType !== "napcat") {
    const result: AgentReplyResult = { ...draft(`Source adapter is not QQ/NapCat: ${target.adapterType}.`, text, target, route.profile?.id ?? route.runtime.id), status: "blocked" };
    appendOutboxLog(options, route, "warning", "reply_blocked", result.reason ?? "blocked", result);
    return result;
  }

  if (target.botUserId && target.userId && target.botUserId === target.userId) {
    const result: AgentReplyResult = { ...draft("Original source message is from the bot itself.", text, target, route.profile?.id ?? route.runtime.id), status: "blocked" };
    appendOutboxLog(options, route, "warning", "reply_blocked", result.reason ?? "blocked", result);
    return result;
  }

  const endpoint = endpointFor(route, target.instanceId);
  if (!endpoint) {
    const result: AgentReplyResult = { ...draft("No NapCat HTTP endpoint is configured for this route.", text, target, route.profile?.id ?? route.runtime.id), status: "blocked" };
    appendOutboxLog(options, route, "warning", "reply_blocked", result.reason ?? "blocked", result);
    return result;
  }

  try {
    if (content.stickerId) content.message = await napcatStickerMessage(endpoint, content.stickerId, content.message);
    if (target.targetType === "group" && target.groupId) {
      if (content.kind === "file" && (content.managedFileId || (content.file && !isRemoteFileReference(content.file)))) {
        const groupId = target.groupId;
        let uploadedResult: AgentReplyResult | undefined;
        const sendFile = async ({ path: filePath, fileName }: { path: string; fileName: string }): Promise<AgentReplyResult> => {
          const fileSize = fs.statSync(filePath).size;
          // Pin the actual upload endpoint; mutable configuration must not silently change it.
          const uploadEndpoint = { httpUrl: endpoint.httpUrl, accessToken: endpoint.accessToken };
          const uploadInstanceId = endpoint.id;
          const binding = qqBindingForRoute(route, groupId, uploadInstanceId);
          const before = await observeQqUploadOwner(binding, currentOptions, getLoginInfo);
          const uploaded = await uploadGroupFile({ groupId, filePath, fileName }, uploadEndpoint);
          const after = before ? await observeQqUploadOwner(binding, currentOptions, getLoginInfo) : undefined;
          const ownerEvidence = before && after && before.selfId === after.selfId
            && before.bindingRevision === after.bindingRevision
            ? { selfId: before.selfId, bindingRevision: before.bindingRevision }
            : { qqOwnerEvidence: "unknown" };
          const result: AgentReplyResult = {
            ok: true,
            status: "sent",
            routeProfileId: route.profile?.id ?? route.runtime.id,
            messageId,
            targetType: "group",
            groupId,
            instanceId: uploadInstanceId,
            sentFileId: valueString(uploaded.fileId),
            sentFileName: content.managedFileId ? fileName : uploaded.fileName || fileName
          };
          uploadedResult = result;
          appendOutboxLog(options, route, "info", "group_file_uploaded", fileName, withConversation(withDeliveryTrace({
            ...result,
            ...ownerEvidence,
            attachments: [{ kind: "file", name: fileName, size: fileSize }]
          })));

          if (content.explicitText) {
            try {
              const caption = await sendGroupMessage({
                groupId,
                message: validatedNapCatAtSegments(napcatGroupReplyMessage(
                  napcatSegmentsFromAgentText(content.explicitText),
                  target.messageId ?? messageId,
                  pipeline.replyToSource,
                  target.userId
                ))
              }, endpoint);
              result.sentMessageId = valueString(caption.messageId);
              appendOutboxLog(options, route, "info", "group_file_caption_sent", content.explicitText.slice(0, 500), withConversation(withDeliveryTrace({ ...result, text: content.explicitText })));
            } catch (captionError) {
              result.reason = content.managedFileId
                ? "File uploaded, but the follow-up text failed."
                : `File uploaded, but the follow-up text failed: ${captionError instanceof Error ? captionError.message : String(captionError)}`;
              appendOutboxLog(options, route, "warning", "group_file_caption_failed", result.reason, withDeliveryTrace(result));
            }
          }
          return result;
        };
        if (content.managedFileId) {
          if (!options.withManagedGroupFile) throw new Error("Managed group file resolver is unavailable.");
          try {
            return await options.withManagedGroupFile(content.managedFileId, content.managedFileSha256!, sendFile);
          } catch (error) {
            // A lease-release failure must not turn an uploaded file into a retryable failure.
            if (uploadedResult) return { ...uploadedResult, reason: uploadedResult.reason || "File uploaded, but managed delivery finalization failed." };
            throw error;
          }
        }
        if (content.managedPlanAttachment) {
          return await resolveManagedPlanAttachment(options, content.managedPlanAttachment, sendFile);
        }
        const filePath = validatedOutboundFilePath(options.rootDir, content.file!);
        return await sendFile({ path: filePath, fileName: content.fileName || path.basename(filePath) });
      }
      if (content.managedPlanAttachment) {
        return await resolveManagedPlanAttachment(options, content.managedPlanAttachment, async ({ path: filePath }) => {
          const sent = await sendGroupMessage({
            groupId: target.groupId!,
            message: validatedNapCatAtSegments(napcatGroupReplyMessage(
              [
                ...napcatSegmentsFromAgentText(text) as Array<{ type: string; data: Record<string, unknown> }>,
                { type: "image", data: { file: filePath } }
              ],
              target.messageId ?? messageId,
              pipeline.replyToSource,
              target.userId
            ))
          }, endpoint);
          const result: AgentReplyResult = { ok: true, status: "sent", routeProfileId: route.profile?.id ?? route.runtime.id, messageId, targetType: "group", groupId: target.groupId, instanceId: endpoint.id, sentMessageId: valueString(sent.messageId) };
          appendOutboxLog(options, route, "info", "reply_sent", text.slice(0, 500), withConversation(withDeliveryTrace({ ...result })));
          return result;
        });
      }
      const outboundMessage = content.kind === "image"
        ? validatedNapCatImageMessage(options.rootDir, content.message)
        : napcatSegmentsFromAgentText(text);
      const renderedMessage = await renderNapCatMarkdownSegments(outboundMessage);
      const sent = await sendGroupMessage({
        groupId: target.groupId,
        message: validatedNapCatAtSegments(napcatGroupReplyMessage(
          renderedMessage,
          target.messageId ?? messageId,
          pipeline.replyToSource,
          target.userId
        ))
      }, endpoint);
      const result: AgentReplyResult = { ok: true, status: "sent", routeProfileId: route.profile?.id ?? route.runtime.id, messageId, targetType: "group", groupId: target.groupId, instanceId: endpoint.id, sentMessageId: valueString(sent.messageId) };
      appendOutboxLog(options, route, "info", "reply_sent", text.slice(0, 500), withConversation(withDeliveryTrace({ ...result })));
      return result;
    }
    if (target.targetType === "private" && target.userId) {
      if (content.kind === "file") {
        const filePath = validatedOutboundFilePath(options.rootDir, content.file!);
        const fileName = content.fileName || path.basename(filePath);
        const uploaded = await uploadPrivateFile({ userId: target.userId, filePath, fileName }, endpoint);
        const result: AgentReplyResult = { ok: true, status: "sent", routeProfileId: route.profile?.id ?? route.runtime.id,
          messageId, targetType: "private", userId: target.userId, instanceId: endpoint.id,
          sentFileId: uploaded.fileId, sentMessageId: uploaded.messageId, sentFileName: fileName };
        appendOutboxLog(options, route, "info", "private_file_uploaded", fileName, withConversation(withDeliveryTrace({ ...result,
          attachments: [{ kind: "file", name: fileName, size: fs.statSync(filePath).size }] })));
        return result;
      }
      const privateMessage = content.kind === "image"
        ? validatedNapCatImageMessage(options.rootDir, content.message)
        : napcatSegmentsFromAgentText(text);
      const sent = await sendPrivateMessage({
        userId: target.userId,
        message: validatedNapCatAtSegments(await renderNapCatMarkdownSegments(privateMessage))
      }, endpoint);
      const result: AgentReplyResult = { ok: true, status: "sent", routeProfileId: route.profile?.id ?? route.runtime.id, messageId, targetType: "private", userId: target.userId, instanceId: endpoint.id, sentMessageId: valueString(sent.messageId) };
      appendOutboxLog(options, route, "info", "reply_sent", text.slice(0, 500), withConversation(withDeliveryTrace({ ...result })));
      return result;
    }
    const result: AgentReplyResult = { ...draft("Only current QQ group/private source replies can be sent automatically.", text, target, route.profile?.id ?? route.runtime.id), status: "blocked" };
    appendOutboxLog(options, route, "warning", "reply_blocked", result.reason ?? "blocked", result);
    return result;
  } catch (error) {
    const deliveryError = error instanceof NapCatRequestError ? error.diagnostic : undefined;
    let reason = content.managedFileId
      ? (options.withManagedGroupFile ? "Managed group file delivery failed." : "Managed group file resolver is unavailable.")
      : deliveryError ? deliveryError.message ?? "NapCat delivery failed." : error instanceof Error ? error.message : String(error);
    if (deliveryError) {
      const details = [deliveryError.kind,
        ...(deliveryError.httpStatus === undefined ? [] : [`HTTP ${deliveryError.httpStatus}`]),
        ...(deliveryError.retcode === undefined ? [] : [`retcode=${deliveryError.retcode}`]),
        ...(deliveryError.transportCode ? [deliveryError.transportCode] : [])];
      reason += ` NapCat ${deliveryError.action}: ${details.join(" ")}; inspect the original receipt before any retry.`;
    }
    const result: AgentReplyResult = { ok: false, status: egressFailureStatus(error), reason, ...(deliveryError ? { deliveryError } : {}), routeProfileId: route.profile?.id ?? route.runtime.id, messageId, targetType: target.targetType, groupId: target.groupId, userId: target.userId, instanceId: endpoint.id, draft: { text, targetType: target.targetType, groupId: target.groupId, userId: target.userId } };
    appendOutboxLog(options, route, "error", "reply_failed", result.reason ?? "failed", withDeliveryTrace(result));
    return result;
  }
}
