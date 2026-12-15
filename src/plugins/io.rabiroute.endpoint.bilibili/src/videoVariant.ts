import type { MessageEndpointSendVariant, MessageEndpointVariantSendInput, MessageEndpointVariantSendResult } from "@rabiroute/plugin-sdk";
import { messageAdapterPolicyFor, type GatewayDefinition } from "@rabiroute/host-api/shared/gatewayConfigModel";
import { createCredentialStore } from "./credentials.js";
import { withStagedMedia, type MediaFiles, type StagedReference } from "./stagedMedia.js";

type Upload = Readonly<{ fileId: string; fileSha256: string }>;
type VideoFields = Readonly<{
  title: string; desc: string; tid: number; tags: string[]; original: boolean; noReprint: boolean;
  source?: string; neutralMark?: string; delayTime?: number;
}>;
type VideoMedia<T> = Readonly<{ video: T; cover: T; cover43?: T }>;
type VideoData = VideoFields & (VideoMedia<Upload> | VideoMedia<StagedReference>);
type Submission = VideoFields & Readonly<{
  expectedUid: string; file: string; fileName: string; cover: string; coverName: string;
  cover43?: string; cover43Name?: string;
}>;
type SubmissionResult = Readonly<{ submitted: boolean; uncertain: boolean; bvid?: string; safeReason?: string }>;
type SocialMedia = Readonly<{ submitBilibiliVideo?(input: Submission): Promise<SubmissionResult> }>;
type VideoManager = Readonly<{
  readOnly: boolean;
  readRoute(gatewayId: string): (GatewayDefinition & { bilibiliPublishUid?: string }) | undefined;
  routeDataDir(gatewayId: string): string | undefined;
}>;

const uidPattern = /^[1-9][0-9]{0,15}$/;
const sha256 = { type: "string", pattern: "^[0-9a-f]{64}$" };
const upload = {
  type: "object", additionalProperties: false, required: ["fileId", "fileSha256"],
  properties: {
    fileId: { type: "string", pattern: "^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[1-8][0-9a-fA-F]{3}-[89aAbB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}$" },
    fileSha256: sha256
  }
};
const staged = { type: "object", additionalProperties: false, required: ["stagedSha256"], properties: { stagedSha256: sha256 } };
const nonBlank = { type: "string", pattern: "\\S" };

function isStaged(data: VideoData): data is VideoFields & VideoMedia<StagedReference> {
  return "stagedSha256" in data.video;
}

const videoVariant: MessageEndpointSendVariant = Object.freeze({
  type: "bilibili.video-submit", contractVersion: 1, receiptMode: "message", operation: "submitBilibiliVideo",
  description: "向当前 Route 绑定的 B 站 UID 投稿送审。媒体全部使用托管上传回执，或全部使用同一账号在本机预置的暂存摘要。成功的 sentMessageId 是 BV 号，不代表已过审；结果不明时请用原 deliveryId 和创作中心核对，不要重投。",
  paramsSchema: {
    type: "object", additionalProperties: false, required: ["accountId"],
    properties: { accountId: { type: "string", pattern: uidPattern.source, description: "当前 Route 的 B 站数字 UID，不是 Open ID。" } }
  },
  dataSchema: {
    type: "object", additionalProperties: false,
    required: ["video", "cover", "title", "desc", "tid", "tags", "original", "noReprint"],
    properties: {
      video: { description: "视频，暂存文件为 MP4，最多 4 GB。" },
      cover: { description: "16:9 主封面，暂存文件为 JPG，最多 10 MiB。" },
      cover43: { description: "可选 4:3 副封面，暂存文件为 JPG，最多 10 MiB。" },
      title: { ...nonBlank, maxLength: 80 }, desc: { type: "string", maxLength: 2000 }, tid: { type: "integer", minimum: 1 },
      tags: { type: "array", minItems: 1, maxItems: 10, items: nonBlank }, original: { type: "boolean" }, noReprint: { type: "boolean" },
      source: { ...nonBlank, maxLength: 200 }, neutralMark: nonBlank,
      delayTime: { type: "integer", minimum: 1, description: "定时发布时间（Unix 秒），距现在 2 小时至 15 天。" }
    },
    oneOf: [upload, staged].map(reference => ({ properties: { video: reference, cover: reference, cover43: reference } })),
    if: { properties: { original: { const: false } } },
    then: { properties: { source: nonBlank }, required: ["source"] }, else: { properties: { source: false } }
  },
  readText(data) {
    const { title, desc, tags, source, neutralMark } = data as VideoData;
    return [title, desc, ...tags, source, neutralMark].filter(value => value !== undefined).join("\n");
  },
  readMedia(value) {
    const data = value as VideoData;
    if (isStaged(data)) return { kinds: ["file", "image"] as const };
    return { attachments: [
      { ...data.video, kind: "file" as const }, { ...data.cover, kind: "image" as const },
      ...(data.cover43 ? [{ ...data.cover43, kind: "image" as const }] : [])
    ] };
  }
});

/** Resolve the current gateway again after the host has acquired all upload leases. */
function requireAccount(manager: VideoManager, input: MessageEndpointVariantSendInput, readInboxUid: (dir: string) => string | undefined) {
  const { gatewayId, routeId, target: { accountId } } = input;
  const route = manager.readRoute(gatewayId);
  const ownsRoute = route?.routeProfiles?.length
    ? route.routeProfiles.some(profile => profile.id === routeId && profile.enabled !== false)
    : routeId === gatewayId;
  if (manager.readOnly || !route || route.id !== gatewayId || route.enabled === false || !ownsRoute
    || !route.messageAdapters?.includes("bilibili") || route.messageAdaptersDisabled?.includes("bilibili")) {
    throw new Error("当前 Route 没有启用 B 站消息端。");
  }
  const policy = messageAdapterPolicyFor(route, "bilibili");
  if (!policy.outputEnabled || !policy.supportedOutputs.includes("text") || !policy.supportedOutputs.includes("file")
    || !policy.supportedOutputs.includes("image")) throw new Error("当前 Route 不允许 B 站投稿所需的文本、文件和图片输出。");

  const dataDir = manager.routeDataDir(gatewayId);
  if (!dataDir) throw new Error("无法核对当前 Route 的 B 站消息账号。");
  let inboxUid: string | undefined;
  try { inboxUid = readInboxUid(dataDir); }
  catch { throw new Error("无法核对当前 Route 的 B 站消息账号。"); }
  // The Open API creator reference is not a UID. Never infer a binding from a global login.
  const configured = route.bilibiliPublishUid;
  const publishUid = typeof configured === "string" ? configured.trim() : configured;
  if (typeof accountId !== "string" || !uidPattern.test(accountId)
    || (configured !== undefined && typeof configured !== "string")
    || (!publishUid && !inboxUid) || (publishUid && publishUid !== accountId) || (inboxUid && inboxUid !== accountId)) {
    throw new Error("当前 Route 的 B 站账号与投稿目标不符或未绑定。请核对消息账号和 bilibiliPublishUid。");
  }
  return { expectedUid: accountId, dataDir };
}

export function createBilibiliVideoEgress(manager: VideoManager, socialMedia?: SocialMedia,
  readInboxUid: (dir: string) => string | undefined = dir => createCredentialStore(dir).summary()?.uid): {
    type: "bilibili";
    operations: { submitBilibiliVideo?: (input: MessageEndpointVariantSendInput) => Promise<MessageEndpointVariantSendResult> };
    sendVariants?: readonly MessageEndpointSendVariant[];
  } {
  // An older or disabled publication service must not disable the existing inbox and live adapter.
  if (manager.readOnly || typeof socialMedia?.submitBilibiliVideo !== "function") return { type: "bilibili", operations: {} };
  const submit = socialMedia.submitBilibiliVideo.bind(socialMedia);
  async function publish(expectedUid: string, data: VideoData, files: MediaFiles): Promise<MessageEndpointVariantSendResult> {
    const [video, cover, cover43] = files;
    if (files.length !== (data.cover43 ? 3 : 2) || video?.kind !== "file" || cover?.kind !== "image"
      || (data.cover43 && cover43?.kind !== "image") || files.some(file => !file.path || !file.fileName)) {
      throw new Error("B 站投稿需要已核验的视频和封面附件。");
    }
    const { title, desc, tags, tid, original, noReprint, source, neutralMark, delayTime } = data;
    const unknown = "B 站投稿结果待核对，请查询原投递回执和创作中心，不要重投。";
    let result: SubmissionResult;
    try {
      result = await submit({ expectedUid, file: video.path, fileName: video.fileName, cover: cover.path, coverName: cover.fileName,
        ...(cover43 ? { cover43: cover43.path, cover43Name: cover43.fileName } : {}),
        title, desc, tags, tid, original, noReprint, source, neutralMark, delayTime });
    } catch { throw new Error(unknown); }
    if (result?.submitted === false && result.uncertain === false) {
      // The social-media owner supplies only its own sanitized reason. Never echo SDK errors or paths.
      throw new Error(result.safeReason || "B 站投稿未获受理，请核对账号、投稿要求和原稿件记录。");
    }
    if (result?.submitted !== true || result.uncertain !== false || typeof result.bvid !== "string"
      || !/^BV[0-9A-Za-z]{10}$/.test(result.bvid)) throw new Error(unknown);
    return { messageId: result.bvid, target: { instanceId: expectedUid } };
  }
  async function submitBilibiliVideo(input: MessageEndpointVariantSendInput) {
    const data = input.data as VideoData;
    const { expectedUid, dataDir } = requireAccount(manager, input, readInboxUid);
    if (!isStaged(data)) return publish(expectedUid, data, input.attachments ?? []);
    if (input.attachments?.length) throw new Error("不能混用暂存文件和托管上传附件。");
    return withStagedMedia(dataDir, expectedUid, data, files => {
      const current = requireAccount(manager, input, readInboxUid);
      if (current.dataDir !== dataDir || current.expectedUid !== expectedUid) throw new Error("B 站投稿账号或 Route 已变化。");
      return publish(expectedUid, data, files);
    });
  }
  return { type: "bilibili", operations: { submitBilibiliVideo }, sendVariants: [videoVariant] };
}
