<script setup lang="ts">
import { browserUuid } from "../../../../../ribiwebgui/src/browserUuid";
import { computed, nextTick, onActivated, onBeforeUnmount, onDeactivated, onMounted, ref, shallowRef, useId, watch } from "vue";
import { useRouter } from "vue-router";
import { useI18n } from "../../../../../ribiwebgui/src/i18n/index";
import WorkbenchProjectLibrary from "./WorkbenchProjectLibrary.vue";
import type { NewProject, ProjectCard, ProjectFilter } from "./workbenchProjectLibrary";
import AutoDlFields from './AutoDlFields.vue';
import { workflowDefaults } from './workflowParameters';
import { autodlVideoModels, sharedAutodlVideoModels, autodlCommand } from './autodlVideo';
import { readApiModelCatalog, readSharedApiModels } from '../../../../../ribiwebgui/src/components/apiModelCatalog';
import { cachedLocalCliProviders, localCliCatalogRoute, localCliImageOptions, readLocalCliProviders, readPeerCliProviders } from "../../../../../ribiwebgui/src/localCliCatalog";
import { wireBend } from "../../workbenchThumbnail.mjs";
import { isSpeechStep, projectAttachmentType, projectResourceRefs, validateSpeechStep } from "../../workbenchGraph.mjs";
import { detachSpeechStep, joinSpeechStep, looksLikeSpeechScript, requireLocalSpeechModel, speechArtifact, speechCardSettings, type AudioCardSettings } from "./workbenchSpeechStep";
import WorkbenchRunPanel from "./WorkbenchRunPanel.vue";
import { attachmentMention, replaceLegacyParameterMentions } from "../../workbenchAttachmentReferences.mjs";
import TtsModelParameters from "../../../../../ribiwebgui/src/components/TtsModelParameters.vue";
import {normalizeTtsParameters,ttsCommandSettings,type TtsParameters} from "../../../io.rabiroute.manager.speech/web/speech/ttsParameters";
import AudioPromptEditor from "../components/AudioPromptEditor.vue";
import { synthesizeWithPauses } from "../../../io.rabiroute.manager.speech/web/speech/audioPause";
import { createSpeechControlClient } from "../../../io.rabiroute.manager.speech/web/speech/speechControlClient";
import { readRegisteredSpeechModels, synthesizeRegisteredSpeech, type WorkbenchSpeechModel } from "./workbenchSpeechModels";
import { readDraft, restoreMediaComputeSelection, retryCanvasRevision, sameDraftValue, saveCanvasMediaDraft, type DraftRecord } from "./videoDraftStorage";
import { sameCanvasValue } from "../../workbenchCanvasMerge.mjs";
import { useVideoCanvas, type NodeLayout } from "./useVideoCanvas";
import CanvasAttachments, { type CanvasAttachment } from "./CanvasAttachments.vue";
import WorkbenchInstanceRows from "./WorkbenchInstanceRows.vue";
import WorkbenchPanel from "./WorkbenchPanel.vue";
import WorkbenchProjectResources from "./WorkbenchProjectResources.vue";
import WorkbenchTextModelPicker from "./WorkbenchTextModelPicker.vue";
import WorkbenchDefaultMediaPicker from "./WorkbenchDefaultMediaPicker.vue";
import { agentNodeConfig, nodeDefaultsStorageKey, openCodeTextDefault, readWorkbenchNodeDefaults, requestedTextModelLabel, type AgentNodeKind, type MediaNodeKind, type NodeModelSelection, type WorkbenchNodeDefaults } from "./workbenchNodeDefaults";
import WorkbenchCanvasOutputs from "./WorkbenchCanvasOutputs.vue";
import type { CanvasOutput } from "./workbenchCanvasOutputs";
import WorkbenchAudioPreview from "./WorkbenchAudioPreview.vue";
import WorkbenchRunningWater from "./WorkbenchRunningWater.vue";
import WorkbenchNodeHistory from "./WorkbenchNodeHistory.vue";
import { cachedWorkbenchChatModels, loadWorkbenchAgentCatalog, readWorkbenchChatModels } from "./workbenchAgentCatalog";
import { scopedRunNodeIds, wirePath, connectGraph, linkedText, connectWorkflowInput, workflowArtifactKeys, workflowArtifactPath, workflowInputLinks, workflowArtifactLink, workflowRunArtifacts, initialFlowNodeConfig, isCliNode, producesWorkbenchText, workbenchRunDuration, resolveEdgeKind as resolveDropEdgeKind, type CanvasCover, type CanvasPreview, type Point, type FlowNode, type TextPreview, type WorkbenchCanvas, type WorkbenchDefinition, type WorkbenchRunActivity, type WorkbenchArtifactReference, type WorkbenchRunReceipt, type WorkbenchInstance } from "./workbenchEditor";
import { cardBadges, mergedInputs, artifactKindIcons, artifactKind, emptyTextCard, type MergedInput } from "./workbenchCardView";
import { artifactPreviewChoices, previewFor, previewText, readFullArtifactText, selectedArtifactPreview, type ArtifactPreviewChoice, type PreviewArtifact } from "./workbenchArtifactPreview";
import { describeRunReason, stalledAttempts, summarizeActivity } from "./workbenchRunRecord";
/** `@click` here feeds the action wrapper, which expects a promise. */
async function removeMergedInputAction(row: MergedInput, target: string) { await removeMergedInput(row, target); }
import { copiedNodeTitle, createCanvasClipboard, parseCanvasClipboard, pasteLayouts, type CanvasClipboard, type CanvasClipboardEntry } from "./canvasClipboard";
import { managerEventSource, managerResourceUrl } from "../../../../../ribiwebgui/src/managerApi";
import VideoGenerationProgress from "../components/VideoGenerationProgress.vue";
import MediaVideoPlayer from "../components/MediaVideoPlayer.vue";
import type { VideoProgressJob } from "./videoJobProgress";

import PeerServerSelect from "../../../../../ribiwebgui/src/components/PeerServerSelect.vue";
import ComputerModelPicker from "../../../../../ribiwebgui/src/components/ComputerModelPicker.vue";
import { createMediaServiceClient, MediaServiceChangedError } from "./mediaServiceClient";
import { previewAccessDenied } from "../../../../../ribiwebgui/src/readPreviewCache";
import { readWorkbenchPreview, workbenchCanvasListKey, writeWorkbenchPreview } from "./workbenchReadPreviews";
import { loadWorkbenchDefinition } from "./workbenchDefinition";
import { peerManagerPath } from "../../../../../ribiwebgui/src/peerManagerTarget";
const serviceDeviceId = ref("");
const homeTab = ref<"projects" | "settings">("projects");
const { t } = useI18n();
const projectQuery = ref("");
const projectFilter = ref<ProjectFilter>("all");
const defaultsDeviceId = ref("");
const nodeDefaults = ref(readWorkbenchNodeDefaults());
const suggestedTextModel = ref(openCodeTextDefault(cachedWorkbenchChatModels() ?? []));
const defaultsError = ref("");

function syncNodeDefaults(event: StorageEvent) {
  if (event.key === nodeDefaultsStorageKey || event.key === null) nodeDefaults.value = readWorkbenchNodeDefaults();
}
function saveNodeDefaults(defaults: WorkbenchNodeDefaults) {
  try {
    localStorage.setItem(nodeDefaultsStorageKey, JSON.stringify(defaults));
    nodeDefaults.value = defaults;
    defaultsError.value = "";
    return true;
  } catch {
    defaultsError.value = "无法保存工作台设置，请检查浏览器的存储权限。";
    return false;
  }
}
function setAgentDefault(kind: AgentNodeKind, model: NodeModelSelection | null) {
  saveNodeDefaults({ ...readWorkbenchNodeDefaults(), [kind]: model });
}
function agentDefault(kind: AgentNodeKind) {
  const selection = nodeDefaults.value[kind];
  if (kind === "agent") return selection?.kind === "cli" ? selection : undefined;
  return selection === undefined && kind === "text" ? suggestedTextModel.value : selection ?? undefined;
}
let defaultLookup: Promise<void> | undefined;
let defaultReadAt = 0;
function loadSuggestedTextModel() {
  if (nodeDefaults.value.text !== undefined || Date.now() - defaultReadAt < 30_000) return;
  defaultLookup ??= readWorkbenchChatModels(AbortSignal.timeout(8000)).then(rows => {
    suggestedTextModel.value = openCodeTextDefault(rows);
    defaultReadAt = Date.now();
  }, error => {
    if (previewAccessDenied(error?.status)) suggestedTextModel.value = undefined;
  }).finally(() => { defaultLookup = undefined; });
  return defaultLookup;
}
function mediaDefault(kind: MediaNodeKind, deviceId: string) {
  const model = nodeDefaults.value.media?.[deviceId]?.[kind];
  return typeof model === "string" ? model : undefined;
}
function setMediaDefault(kind: MediaNodeKind, deviceId: string, model: string) {
  const defaults = readWorkbenchNodeDefaults();
  const deviceDefaults = { ...defaults.media?.[deviceId] };
  if (model) deviceDefaults[kind] = model;
  else delete deviceDefaults[kind];
  const saved = saveNodeDefaults({ ...defaults, media: { ...defaults.media, [deviceId]: deviceDefaults } });
  if (saved) defaultsDeviceId.value = deviceId;
  return saved;
}
async function newTextNodeConfig(config: Record<string, unknown>) {
  await loadSuggestedTextModel();
  return agentNodeConfig(config, agentDefault("text"));
}
onMounted(() => {
  window.addEventListener("storage", syncNodeDefaults);
});
onBeforeUnmount(() => window.removeEventListener("storage", syncNodeDefaults));
watch(homeTab, tab => {
  if (tab === "settings") void loadSuggestedTextModel();
  else if (projectHome.value) void loadProjects();
});
const mediaService = createMediaServiceClient(() => serviceDeviceId.value);
const speechControlClient = createSpeechControlClient((input, init) => mediaService.fetchManager(String(input), init));

type WorkflowProfile = { kind?: string; label: string; steps: number };
type Model = { workflows?: Record<string, WorkflowProfile>; defaultWorkflow?: string; id: string; label: string; mode?: string; fps: number; width: number; height: number; frames: number };
type AssetKind = "image" | "video" | "audio";
type Asset = { id: string; kind: AssetKind; width?: number; height?: number; duration?: number; hasAudio?: boolean };
type Job = VideoProgressJob & { quickGeneration?: boolean; workflowId?: string; samplingSteps?: number; id: string; prompt: string; model?: string; width?: number; height?: number; frames?: number; seed?: number; references?: string[]; generateAudio?: boolean; referenceVideoSound?: boolean; hasFirstFrame?: boolean; hasLastFrame?: boolean; progress: number; error?: string; videoUrl?: string; imageUrl?: string; mediaKind?: string };
type Snapshot = { computeError?: string; availableWorkflows?: { model: string; workflowId: string; generateAudio: boolean }[]; online: boolean; availableModels?: string[]; models: Model[]; states: Record<string, { label: string; terminal: boolean }>; jobs: Job[] };
const snapshot = ref<Snapshot>();
const showLibrary = ref(false);
const error = ref("");
const busy = ref(false);
const prompt = ref("");
const model = ref("");
const width = ref(768), height = ref(768), frames = ref(107), seed = ref(1);
const firstFrame = ref(""), lastFrame = ref("");
const firstName = ref(""), lastName = ref("");
const mode = ref("text"), filter = ref("all"), search = ref(""), selectedId = ref("");
const notice = ref("");
const noticeVisible = computed({ get: () => !!notice.value, set: value => { if (!value) notice.value = ""; } });
const references = ref<Asset[]>([]), uploading = ref(false);
const quickGeneration = ref(false);
const generateAudio = ref(false), referenceVideoSound = ref(false);
const referenceKinds: { id: AssetKind; label: string; icon: string; accept: string; limit: number; bytes: number }[] = [
  { id: "image", label: "图片", icon: "mdi-image-outline", accept: "image/png,image/jpeg,image/webp,image/gif,.png,.jpg,.jpeg,.webp,.gif", limit: 9, bytes: 9 * 1024 ** 2 },
  { id: "video", label: "视频", icon: "mdi-video-outline", accept: "video/mp4", limit: 3, bytes: 64 * 1024 ** 2 },
  { id: "audio", label: "音频", icon: "mdi-music-note-outline", accept: ".wav", limit: 3, bytes: 16 * 1024 ** 2 },
];
function videoModels(models: Model[]) {
  return models.filter(item => item.mode !== "image" && (item.mode === "reference") === (mode.value === "reference"));
}
const availableModels = computed(() => videoModels(snapshot.value?.models || []));
const selectedWorkflow = computed(() => snapshot.value?.models.find(item => item.id === model.value)?.workflows?.[quickGeneration.value ? "fast" : "standard"]);
const workflowProblem = computed(() => {
  if (!snapshot.value?.models.find(item => item.id === model.value)?.workflows) return "请更新视频服务以使用标准／快速工作流。";
  if (snapshot.value.online && !snapshot.value.availableWorkflows?.some(item => item.model === model.value && (snapshot.value?.models.find(row => row.id === model.value)?.workflows?.[item.workflowId]?.kind || item.workflowId) === (quickGeneration.value ? "fast" : "standard") && item.generateAudio === generateAudio.value)) return "当前工作流或声音依赖未就绪，请前往「模型服务 → 视频生成模型」检查。";
  return "";
});
function setMode(value: string) {
  mode.value = value;
  if (!availableModels.value.some(item => item.id === model.value)) model.value = availableModels.value[0]?.id || "";
}
function cryptoSeed() { return crypto.getRandomValues(new Uint32Array(1))[0]!; }
function swapFrames() {
  [firstFrame.value, lastFrame.value] = [lastFrame.value, firstFrame.value];
  [firstName.value, lastName.value] = [lastName.value, firstName.value];
  [frameShapes.value.first, frameShapes.value.last] = [frameShapes.value.last!, frameShapes.value.first!];
}
function referenceLabel(asset: Asset) {
  const position = references.value.filter(item => item.kind === asset.kind).findIndex(item => item.id === asset.id) + 1;
  const audioOffset = asset.kind === "audio" && referenceVideoSound.value ? references.value.filter(item => item.kind === "video" && item.hasAudio).length : 0;
  return `<${{ image: "Picture", video: "Video", audio: "Audio" }[asset.kind]} ${position + audioOffset}>`;
}
function changeReferences(change: () => void) {
  const before = referenceTags();
  change();
  const after = new Map([...referenceTags()].map(([tag,id]) => [id,tag]));
  prompt.value = prompt.value.replace(/<(?:Picture|Video|Audio) \d+>/g, tag => before.has(tag) ? after.get(before.get(tag)!) || "" : tag);
}
function videoSoundLabel(asset: Asset) {
  return `<Audio ${references.value.filter(item => item.kind === "video" && item.hasAudio).findIndex(item => item.id === asset.id) + 1}>`;
}
function referenceTags() {
  const result = new Map(references.value.map(asset => [referenceLabel(asset),asset.id]));
  if (referenceVideoSound.value) for (const asset of references.value.filter(item => item.kind === "video" && item.hasAudio)) result.set(videoSoundLabel(asset),`${asset.id}:sound`);
  return result;
}
const referenceTiles = computed<CanvasAttachment[]>(() => references.value.map(asset => ({
  key: asset.id, name: referenceLabel(asset), role: referenceLabel(asset).slice(1,-1),
  kind: asset.kind, url: managerResourceUrl("/api/video/assets/" + asset.id),
})));
function removeReferenceById(id: string) {
  const index = references.value.findIndex(asset => asset.id === id);
  if (index >= 0) changeReferences(() => references.value.splice(index, 1));
}
function setVideoSound(value: boolean | null) { changeReferences(() => { referenceVideoSound.value = !!value; }); }
async function uploadReferences(event: Event, kind: AssetKind) {
  const input = event.target as HTMLInputElement, files = Array.from(input.files || []); input.value = "";
  if (!files.length || uploading.value) return;
  const rule = referenceKinds.find(item => item.id === kind)!;
  if (references.value.filter(item => item.kind === kind).length + files.length > rule.limit) { error.value = `${rule.label}最多 ${rule.limit} 个。`; return; }
  if (files.some(file => file.size > rule.bytes)) { error.value = `${rule.label}每个文件最大 ${rule.bytes / 1024 ** 2} MB。`; return; }
  uploading.value = true; error.value = "";
  try {
    for (const file of files) {
      const asset = await request<Asset>(`/assets?kind=${kind}`, { method: "POST", headers: { "content-type": "application/octet-stream" }, body: file });
      changeReferences(() => references.value.push(asset));
    }
  } catch (failure) { error.value = failure instanceof Error ? failure.message : "素材上传失败。"; }
  finally { uploading.value = false; }
}
const frameShapes = ref<Record<string, string>>({});
const ratios = [
  { label: "16:9", width: 1024, height: 576 },
  { label: "4:3", width: 896, height: 672 },
  { label: "1:1", width: 768, height: 768 },
  { label: "3:4", width: 672, height: 896 },
  { label: "9:16", width: 576, height: 1024 },
  { label: "21:9", width: 1120, height: 480 },
];
const resolutions = [{ label: "480P", edge: 480 }, { label: "720P", edge: 720 }];
function resolutionSize(ratio: number, edge: number) {
  return { width: Math.round(edge * Math.max(1, ratio) / 32) * 32, height: Math.round(edge * Math.max(1, 1 / ratio) / 32) * 32 };
}
const selectedRatio = computed(() => ratios.find(item => Math.abs((width.value / height.value) / (item.width / item.height) - 1) < 0.025));
const selectedResolution = computed(() => resolutions.find(item => {
  const ratio = selectedRatio.value;
  if (!ratio) return false;
  const size = resolutionSize(ratio.width / ratio.height, item.edge);
  return size.width === width.value && size.height === height.value;
}));
function resolutionAllowed(edge: number) {
  const ratio = selectedRatio.value;
  const size = resolutionSize(ratio ? ratio.width / ratio.height : width.value / height.value, edge);
  return size.width * size.height <= 1032192;
}
function applyResolution(edge: number) {
  if (!resolutionAllowed(edge)) return;
  const ratio = selectedRatio.value;
  const size = resolutionSize(ratio ? ratio.width / ratio.height : width.value / height.value, edge);
  width.value = size.width; height.value = size.height;
}
function applyRatio(ratio: typeof ratios[number]) {
  const resolution = selectedResolution.value;
  const size = resolution ? resolutionSize(ratio.width / ratio.height, resolution.edge) : ratio;
  if (size.width * size.height > 1032192) {
    notice.value = "此画幅在当前分辨率下超出像素上限，请先选择较低分辨率。";
    return;
  }
  width.value = size.width; height.value = size.height;
}
const filteredJobs = computed(() => (snapshot.value?.jobs || []).filter(job => (filter.value === "all" || (filter.value === "pending" ? !snapshot.value?.states[job.status]?.terminal : job.status === filter.value)) && job.prompt.toLowerCase().includes((search.value || "").trim().toLowerCase())));
/** §2.4：默认 206×128（原型尺寸），可拖拽调整，尺寸随画布保存。 */
const canvas = useVideoCanvas(id => {
  const node = flowNodesById.value.get(id);
  return node && node.config.textOutput !== true ? 80 : 214;
}, id => flowNodesById.value.get(id)?.requirements?.some(requirement => artifactKind(requirement?.path) === "audio") ? 144 : 80);
const minimapOpen = ref(true);
const minimap = canvas.minimap;
const selectedIds = canvas.selectedIds;
const deletingIds = ref<ReadonlySet<string>>(new Set());
const openPanelId = ref("");
watch(selectedIds, ids => {
  if (ids.length !== 1 || ids[0] !== openPanelId.value) openPanelId.value = "";
}, { flush: "sync" });
const minimapShapes = computed(() => {
  if (!minimapOpen.value) return { selected: "", unselected: "" };
  const selected = new Set(selectedIds.value);
  const paths = { selected: [] as string[], unselected: [] as string[] };
  for (const card of minimap.value.cards) {
    if (deletingIds.value.has(card.id)) continue;
    const bucket = selected.has(card.id) ? paths.selected : paths.unselected;
    bucket.push(`M${card.x.toFixed(2)} ${card.y.toFixed(2)}h${card.width.toFixed(2)}v${card.height.toFixed(2)}h${(-card.width).toFixed(2)}z`);
  }
  return { selected: paths.selected.join(""), unselected: paths.unselected.join("") };
});
const marquee = canvas.marquee;
let minimapGesture: { pointer: number; map: typeof minimap.value; x: number; y: number } | undefined;
function minimapPoint(event: PointerEvent) {
  const matrix = (event.currentTarget as SVGSVGElement).getScreenCTM();
  return matrix ? new DOMPoint(event.clientX, event.clientY).matrixTransform(matrix.inverse()) : undefined;
}
function beginMinimap(event: PointerEvent) {
  if (event.button !== 0 || !event.isPrimary) return;
  const point = minimapPoint(event);
  if (!point) return;
  event.preventDefault();
  const map = minimap.value, { view } = map;
  const inside = point.x >= view.x && point.x <= view.x + view.width && point.y >= view.y && point.y <= view.y + view.height;
  minimapGesture = { pointer: event.pointerId, map, x: inside ? point.x - view.x - view.width / 2 : 0, y: inside ? point.y - view.y - view.height / 2 : 0 };
  (event.currentTarget as SVGSVGElement).setPointerCapture(event.pointerId);
  if (!inside) moveMinimap(event);
}
function moveMinimap(event: PointerEvent) {
  const gesture = minimapGesture;
  if (!gesture || gesture.pointer !== event.pointerId) return;
  const point = minimapPoint(event);
  if (point) canvas.locateMinimap(point.x - gesture.x, point.y - gesture.y, gesture.map);
}
function endMinimap(event: PointerEvent) {
  if (minimapGesture?.pointer !== event.pointerId) return;
  if (event.type === "pointerup") moveMinimap(event);
  minimapGesture = undefined;
}
const { viewport, scale, handMode, canPan, dragging, canUndo, canRedo, transform: canvasTransform, grid: canvasGrid } = canvas;
type CanvasKind = "video" | "image" | "audio" | "text";
type CanvasItem = AudioCardSettings & { id: string; kind: CanvasKind; title: string; jobId?: string; asset?: Asset; text: string; imageModel?: string; imageSize?: string; imageTier?: string; imageKey?: string; imageBody?: string; imageComputeDeviceId?: string; audioSettingsOpen?: boolean; audioVoiceMode?: "default" | "custom"; audioUrl?: string; audioError?: string; audioBusy?: boolean };
const canvasItems = ref<CanvasItem[]>([{ id: "draft-1", kind: "video", title: "视频 1", text: "" }]);
const displayedMediaItems = computed(() => canvasItems.value.filter(item => !deletingIds.value.has(item.id)));
const activeVideoId = ref("draft-1");
const editingMediaTextId = ref("");
const selectedCanvasId = ref("draft-1");
const storedMediaSelection = ref(["draft-1"]);
watch(selectedIds, ids => {
  const visible = new Set(canvasItems.value.map(item => item.id));
  const media = ids.filter(id => visible.has(id));
  if ((!ids.length || media.length) && !sameCanvasValue(storedMediaSelection.value, media)) storedMediaSelection.value = media;
});
canvas.add("draft-1");
const activeVideo = computed(() => canvasItems.value.find(item => item.id === activeVideoId.value));
const visibleMediaItems = computed(() => displayedMediaItems.value.filter(item =>
  item.kind !== "video" && canvas.visibleCardIds.value.has(item.id)));
const visibleVideoItems = computed(() => displayedMediaItems.value.filter(item =>
  item.kind === "video" && (item.id === activeVideoId.value || canvas.visibleCardIds.value.has(item.id))));
const selected = computed(() => snapshot.value?.jobs.find(job => job.id === activeVideo.value?.jobId));
const openPopover = ref("");
function updatePopover(key: string, opened: boolean) {
  if (opened) openPopover.value = key;
  else if (openPopover.value === key) openPopover.value = "";
}
function workspacePointerDownCapture(event: PointerEvent) {
  canvas.clearDragClick();
  if (event.button === 1) {
    // Handle middle-button panning before groups and controls stop propagation.
    event.stopPropagation();
    if (event.isPrimary === false || groupGesture.value || workflowWire.value?.pointer !== undefined) return;
    cancelPort();
    canvas.begin(event);
    return;
  }
  const target = event.target as Element;
  if (!target.closest(".canvas-group")) selectedGroupId.value = undefined;
  if (target.closest(".canvas-object,.canvas-tools,.workspace-tools,.canvas-minimap,.canvas-menu,.output-library,.v-overlay")) return;
  openPopover.value = "";
  contextMenu.value = undefined;
}
const contextMenu = ref<{ x: number; y: number; world?: { x: number; y: number }; itemId?: string; groupId?: string; selection?: boolean }>();
const canvasKinds: { kind: CanvasKind; label: string; icon: string }[] = [
  { kind: "text", label: "文本", icon: "mdi-format-text" },
  { kind: "image", label: "图片", icon: "mdi-image-outline" },
  { kind: "video", label: "视频", icon: "mdi-video-outline" },
  { kind: "audio", label: "音频", icon: "mdi-music-note-outline" },
];
// 文本改由可生成的文本节点承担，菜单不再提供纯文本卡片；旧画布里的文本卡片仍照原样显示。
const mediaCanvasKinds = canvasKinds.filter((entry): entry is typeof entry & { kind: MediaNodeKind } => entry.kind !== "text");
function captureDraft() {
  return { prompt: prompt.value, model: model.value, mode: mode.value, width: width.value, height: height.value, frames: frames.value, seed: seed.value, firstFrame: firstFrame.value, lastFrame: lastFrame.value, firstName: firstName.value, lastName: lastName.value, shapes: { ...frameShapes.value }, references: [...references.value], quickGeneration: quickGeneration.value, generateAudio: generateAudio.value, referenceVideoSound: referenceVideoSound.value };
}
const drafts = new Map<string, ReturnType<typeof captureDraft>>();
function selectCanvasVideo(item: CanvasItem, initialModel?: string, replacingDeleted = false) {
  if (item.kind !== "video" || (!replacingDeleted && (busy.value || uploading.value)) || activeVideoId.value === item.id) return;
  drafts.set(activeVideoId.value, captureDraft());
  activeVideoId.value = item.id;
  const draft = drafts.get(item.id);
  prompt.value = draft?.prompt || ""; mode.value = draft?.mode || "text";
  model.value = draft?.model || initialModel || availableModels.value[0]?.id || "";
  width.value = draft?.width ?? 768; height.value = draft?.height ?? 768;
  frames.value = draft?.frames ?? 107; seed.value = draft?.seed ?? cryptoSeed();
  firstFrame.value = draft?.firstFrame || ""; lastFrame.value = draft?.lastFrame || "";
  firstName.value = draft?.firstName || ""; lastName.value = draft?.lastName || "";
  frameShapes.value = { ...draft?.shapes }; references.value = [...(draft?.references || [])];
  quickGeneration.value = draft?.quickGeneration ?? false;
  generateAudio.value = !!draft?.generateAudio; referenceVideoSound.value = !!draft?.referenceVideoSound;
  error.value = "";
}
function appendCardText(item: CanvasItem) {
  if (!activeVideo.value) return;
  prompt.value += (prompt.value ? "\n" : "") + item.text;
  selectCard(activeVideo.value);
  canvas.center(activeVideoId.value);
}
function selectCard(item: CanvasItem, initialVideoModel?: string) {
  if (item.kind === "audio") void loadAudioModels(item);
  openPopover.value = "";
  selectedCanvasId.value = item.id;
  selectedIds.value = [item.id];
  selectCanvasVideo(item, initialVideoModel);
}
watch(selectedIds, ids => {
  if (ids.length !== 1 || ids[0] !== editingMediaTextId.value) editingMediaTextId.value = "";
});
function editMediaText(item: CanvasItem) {
  selectCard(item);
  openPanelId.value = item.id;
  editingMediaTextId.value = item.id;
  void nextTick(() => viewport.value?.querySelector<HTMLTextAreaElement>(".node-editor textarea")?.focus());
}
function openMediaPanel(item: CanvasItem) {
  selectCard(item);
  openPanelId.value = item.id;
}
function nodePointerDown(event: PointerEvent, id: string, select: () => void) {
  if (event.isPrimary === false || event.button !== 0) return;
  const target = event.target as Element;
  if (target.closest(".composer,input,textarea,select,summary,label,a,audio[controls],video[controls],[contenteditable=true],button:not(.canvas-drag-handle)")) return;
  if (workflowWire.value?.pointer !== undefined) return;
  event.stopPropagation();
  cancelPort();
  contextMenu.value = undefined;
  openPopover.value = "";
  canvas.begin(event, id, () => {
    select();
    openPanelId.value = id;
  });
  capturePointerLayout(event.pointerId);
}
function cardPointerDown(event: PointerEvent, item: CanvasItem) {
  nodePointerDown(event, item.id, () => selectCard(item));
}
function openCanvasMenu(event: MouseEvent, groupId?: string) {
  if ((event.target as HTMLElement).closest("input,textarea,video,audio,.v-overlay")) return;
  event.preventDefault();
  openPopover.value = "";
  const element = viewport.value;
  if (!element) return;
  const bounds = element.getBoundingClientRect();
  const point = { x: event.clientX - bounds.left, y: event.clientY - bounds.top };
  const target = event.target as Element;
  const hit = target.closest<HTMLElement>("[data-canvas-node]")?.dataset.canvasNode;
  if (hit && !groupId && !selectedIds.value.includes(hit)) selectedIds.value = [hit];
  const selection = event.type === "contextmenu" && !groupId && selectedIds.value.length > 0;
  contextMenu.value = { groupId, selection, x: Math.max(8, Math.min(point.x, element.clientWidth - 210)), y: Math.max(8, Math.min(point.y, element.clientHeight - 450)), world: (event.target as HTMLElement).closest(".workspace-tools") ? undefined : canvas.world(point) };
}
function openCardMenu(event: MouseEvent, item: CanvasItem) {
  if ((event.target as HTMLElement).closest("input,textarea,.composer")) return;
  event.stopPropagation(); openCanvasMenu(event);
  if (contextMenu.value) contextMenu.value.itemId = item.id;
}
async function duplicateSelection(empty: boolean) {
  const entries = selectionEntries();
  contextMenu.value = undefined;
  for (const entry of entries) {
    if (!empty) continue;
    if (entry.type === "media") {
      Object.assign(entry.data, {text:"", asset:undefined, jobId:undefined, audioUrl:undefined, audioError:undefined, audioBusy:false});
      delete entry.draft;
    } else {
      const config = entry.data.config as Record<string, unknown>;
      for (const key of ["text","textPrompt","attachments","conversation","jobId","ref","assetId","noteSourceId"]) delete config[key];
      if (config.textOutput) config.textPrompt = "";
    }
  }
  await insertEntries(entries, {offset:60});
}
async function deleteSelection() {
  contextMenu.value = undefined;
  const ids = new Set(selectedIds.value.filter(id => !deletingIds.value.has(id)));
  if (!ids.size || disposed) return;
  const project = projectId.value, canvasId = mediaCanvasId.value;
  const isCurrent = () => !disposed && projectId.value === project && mediaCanvasId.value === canvasId;
  deletingIds.value = new Set([...deletingIds.value, ...ids]);
  selectedIds.value = selectedIds.value.filter(id => !ids.has(id));
  const remove = (current: WorkbenchCanvas) => {
    const removed = new Set(current.graph.nodes.filter(node => ids.has(node.id) || ids.has(node.config.legacyCardId)).map(node => node.id));
    const mediaLinks = current.mediaLinks?.filter(link => !ids.has(link.from) && !ids.has(link.to));
    if (!removed.size && mediaLinks?.length === current.mediaLinks?.length) return current;
    const nodes = current.graph.nodes.filter(node => !removed.has(node.id)).map(node => ({
      ...node, inputs:node.inputs?.filter(input => !removed.has(input.producerNodeId)),
    }));
    const edges = current.graph.edges.filter(edge => !removed.has(edge.from) && !removed.has(edge.to));
    const groups = current.graph.groups.map(group => ({...group,nodeIds:group.nodeIds.filter(id => !removed.has(id))}));
    return {...current, graph:{...current.graph,nodes,edges,groups},
      ...(current.outputs ? { outputs: current.outputs.filter(output => !removed.has(output.nodeId)) } : {}),
      mediaLinks};
  };
  try {
    await commitWorkflow(remove, undefined, false, () => {
      const removesMedia = canvasItems.value.some(item => ids.has(item.id));
      canvasItems.value = canvasItems.value.filter(item => !ids.has(item.id));
      if (ids.has(activeVideoId.value)) {
        const next = canvasItems.value.find(item => item.kind === "video");
        if (next) selectCanvasVideo(next, undefined, true);
        else activeVideoId.value = "";
      }
      if (ids.has(selectedCanvasId.value)) selectedCanvasId.value = activeVideoId.value;
      for (const id of ids) { drafts.delete(id); delete canvas.positions.value[id]; }
      if (removesMedia) {
        pendingDraft = true;
        if (draftWriteFailed.value) {
          draftFailure.value = "";
          draftWriteFailed.value = false;
        }
      }
    });
  } catch (failure) {
    if (isCurrent()) {
      notice.value = `删除未保存，可再试一次。${failure instanceof Error ? failure.message : ""}`;
      queueCanvasRefresh();
    }
  } finally {
    if (isCurrent()) {
      deletingIds.value = new Set([...deletingIds.value].filter(id => !ids.has(id)));
      refreshOpenCanvas();
    }
  }
}
function exportCard() {
  const entries = selectionEntries().map(entry => {
    const draft = entry.type === "media" ? entry.draft : undefined;
    const config = entry.data.config as FlowNode["config"] | undefined;
    return {format:"rabi-video-node", version:1, title:entry.data.title, kind:entry.data.kind,
      text:entry.data.text ?? config?.text,
      parameters:draft ? {prompt:draft.prompt,model:draft.model,mode:draft.mode,width:draft.width,height:draft.height,frames:draft.frames,seed:draft.seed,quickGeneration:draft.quickGeneration,generateAudio:draft.generateAudio,referenceVideoSound:draft.referenceVideoSound}
        : config ? {prompt:config.textPrompt,model:config.apiModelId,cli:config.cli,parameters:entry.data.parameters} : undefined};
  });
  if (!entries.length) return;
  const data = entries.length === 1 ? entries[0] : {format:"rabi-video-nodes",version:1,nodes:entries};
  const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: "application/json" }));
  const anchor = document.createElement("a"); anchor.href = url; anchor.download = "rabi-video-node.json"; anchor.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  contextMenu.value = undefined; notice.value = "已导出节点参数，不包含参考素材和生成文件。";
}
function addCanvasItem(kind: CanvasKind) {
  if (busy.value || uploading.value) return;
  if (!draftLoaded.value) throw new Error(mediaLoadError.value || "媒体正在加载。");
  const count = canvasItems.value.filter(item => item.kind === kind).length + 1;
  const item: CanvasItem = { id: browserUuid(), kind, title: `${canvasKinds.find(entry => entry.kind === kind)!.label} ${count}`, text: "" };
  if (kind === "image") item.imageModel = mediaDefault(kind, serviceDeviceId.value);
  if (kind === "audio") item.audioModel = mediaDefault(kind, serviceDeviceId.value);
  canvasItems.value.push(item); canvas.add(item.id);
  if (contextMenu.value?.world) canvas.positions.value[item.id] = contextMenu.value.world;
  contextMenu.value = undefined;
  selectCard(item, kind === "video" ? mediaDefault(kind, serviceDeviceId.value) : undefined);
  canvas.center(item.id);
}
function addJobToCanvas(job: Job) {
  if (busy.value || uploading.value || !draftLoaded.value) return;
  let item = canvasItems.value.find(row => row.jobId === job.id);
  if (!item) {
    item = { id: browserUuid(), kind: job.mediaKind === "image" ? "image" : "video", title: job.mediaKind === "image" ? "生成图片" : `视频 ${canvasItems.value.filter(row=>row.kind==='video').length + 1}`, text: job.prompt, jobId: job.id };
    canvasItems.value.push(item); canvas.add(item.id);
  }
  selectCard(item); showLibrary.value = false; canvas.center(item.id);
}
const cloudModels = ref<ReturnType<typeof autodlVideoModels>>([]);
let cloudRead = 0;
async function loadCloudModels(deviceId = serviceDeviceId.value, signal = AbortSignal.timeout(12000)) {
  const selection = mediaService.selectionRevision();
  const order = deviceId === serviceDeviceId.value ? ++cloudRead : undefined;
  const current = () => !disposed && !signal.aborted && order === cloudRead &&
    deviceId === serviceDeviceId.value && selection === mediaService.selectionRevision();
  try {
    const models = deviceId
      ? sharedAutodlVideoModels((await readSharedApiModels(deviceId, "video", signal)).services)
      : autodlVideoModels(await readApiModelCatalog(undefined, signal));
    if (current()) cloudModels.value = models;
    return signal.aborted || disposed ? [] : models;
  } catch (error) {
    if (!current()) return [];
    if (previewAccessDenied((error as { status?: number } | null)?.status)) cloudModels.value = [];
    return cloudModels.value;
  }
}
const cloudOption = computed(() => cloudModels.value.find(row=>row.id === model.value));
const cloudValues = ref<Record<string,unknown>>({});
watch(() => cloudOption.value?.id, () => {cloudValues.value = workflowDefaults(cloudOption.value?.workflow.input_rules || {});});
const cloudVideo = computed(() => model.value.startsWith("api:"));
const cliImageModels = ref(localCliImageOptions(cachedLocalCliProviders() ?? []));
const imageModels = computed(() => [
  ...(snapshot.value?.models || []).filter(row => row.mode === "image"),
  ...cliImageModels.value,
]);
const defaultImageModel = computed(() => snapshot.value?.models.find(row => row.mode === "image")?.id);
const workflowGenerationModels = computed(() => [...(snapshot.value?.models ?? []), ...cliImageModels.value, ...cloudModels.value]);
const hasCliImageModel = (item: CanvasItem) => item.imageModel?.startsWith("cli:") === true;
async function loadCliImageModels(deviceId = serviceDeviceId.value, signal = AbortSignal.timeout(12000)) {
  try {
    const models = localCliImageOptions(await (deviceId ? readPeerCliProviders(deviceId, signal) : readLocalCliProviders()));
    if (!signal.aborted && deviceId === serviceDeviceId.value) cliImageModels.value = models;
    return models;
  } catch (error) {
    if (signal.aborted || deviceId !== serviceDeviceId.value) return [];
    if (previewAccessDenied((error as { status?: number } | null)?.status)) cliImageModels.value = [];
    return cliImageModels.value;
  }
}
const imageRatios = [{label:"1:1",w:1024,h:1024},{label:"4:3",w:1152,h:864},{label:"3:4",w:864,h:1152},{label:"16:9",w:1344,h:768},{label:"9:16",w:768,h:1344},{label:"3:2",w:1248,h:832},{label:"2:3",w:832,h:1248}];
function imageRatio(item: CanvasItem) {
  const [w,h]=(item.imageSize || "1024x1024").split("x").map(Number);
  return imageRatios.reduce((best,row)=>Math.abs(row.w/row.h-w!/h!)<Math.abs(best.w/best.h-w!/h!) ? row : best,imageRatios[0]!);
}
function imageQuality(item: CanvasItem) { if (item.imageTier) return item.imageTier; return Math.max(...(item.imageSize || "1024x1024").split("x").map(Number))>=2048 ? "2K" : "1K"; }
function setImageFormat(item: CanvasItem, ratio=imageRatio(item), quality=imageQuality(item)) {
  const factor=quality==="480P" ? 480/Math.min(ratio.w,ratio.h) : quality==="720P" ? 720/Math.min(ratio.w,ratio.h) : quality==="2K" ? 2048/Math.max(ratio.w,ratio.h) : 1;
  item.imageTier=quality;
  item.imageSize=`${Math.round(ratio.w*factor/32)*32}x${Math.round(ratio.h*factor/32)*32}`;
}

function imageJob(item: CanvasItem) { return snapshot.value?.jobs.find(row=>row.id===item.jobId); }
function imageSource(item: CanvasItem) { const url=imageJob(item)?.imageUrl; return url ? managerResourceUrl(url) : item.asset ? managerResourceUrl(`/api/video/assets/${item.asset.id}`) : undefined; }
function imageCommand(item: CanvasItem) {
  const ratio = imageRatio(item);
  const [w,h]=hasCliImageModel(item) ? [ratio.w, ratio.h] : (item.imageSize || "1024x1024").split("x").map(Number);
  return {model:item.imageModel || defaultImageModel.value,prompt:mediaPrompt(item.id, item.text),width:w,height:h,seed:1};
}
async function generateImage(item: CanvasItem) {
  const body=JSON.stringify(imageCommand(item));
  if (item.imageKey && item.imageComputeDeviceId !== serviceDeviceId.value) {
    throw new Error("上次图片提交结果未确认，请切回原机器核对任务记录。");
  }
  if (!item.imageKey || item.imageBody !== body) {
    item.imageKey = browserUuid();
    item.imageBody = body;
    item.imageComputeDeviceId = serviceDeviceId.value;
  }
  const job=await request<Job>("/jobs",{method:"POST",headers:{"content-type":"application/json","Idempotency-Key":item.imageKey!},body});
  item.jobId = job.id;
  item.imageKey = item.imageBody = item.imageComputeDeviceId = undefined;
  showSubmittedJob(job);
}
async function useGeneratedImage(item: CanvasItem) {
  const url=imageSource(item); if(!url)return;
  if(imageJob(item)?.imageUrl) {
    const response=await fetch(url); if(!response.ok)throw new Error("读取生成图片失败。");
    const blob=await response.blob(); if(blob.size>9*1024**2)throw new Error("图片超过参考素材 9 MB 上限。");
    item.asset=await request<Asset>("/assets?kind=image",{method:"POST",headers:{"content-type":"application/octet-stream"},body:blob});
  }
  useCanvasReference(item); if (activeVideo.value) selectCard(activeVideo.value);
}
const audioModels = ref<WorkbenchSpeechModel[]>([]);
const audioCatalogError = ref("");
const audioEditors = new Map<string, InstanceType<typeof AudioPromptEditor>>();
const audioInsertGroups = [
  {id:"pause",label:"停顿",items:[{label:"短停顿 0.5s",detail:"<#0.5#>",text:"<#0.5#>"},{label:"中停顿 1s",detail:"<#1#>",text:"<#1#>"},{label:"长停顿 2s",detail:"<#2#>",text:"<#2#>"}]},
  {id:"interjection",label:"语气词",items:[{label:"嗯",detail:"思考 / 应答",text:"<[嗯]>"},{label:"啊",detail:"感叹",text:"<[啊]>"},{label:"哦",detail:"回应",text:"<[哦]>"},{label:"唉",detail:"叹息",text:"<[唉]>"}]}
];
function insertAudioText(item: CanvasItem, text: string) {
  audioEditors.get(item.id)?.insert(text);
  openPopover.value="";
}
const generatedAudio = new Map<string, Blob>();
let audioCatalogFlight: Promise<void> | undefined;
let audioCatalogAt = 0;
let audioCatalogDevice: string | undefined;
let audioCatalogLocalOnly = false;
const localSpeechComputer = { options:[{title:"本机",value:"",detail:"本机配音",props:{disabled:false}}],loading:false,error:"",menuChanged(){} };
function audioDevice(item: CanvasItem) {
  return mediaStep(item) ? "" : serviceDeviceId.value;
}
function loadAudioModels(item: CanvasItem) {
  const deviceId = audioDevice(item), localOnly = !!mediaStep(item);
  if (audioCatalogDevice !== deviceId || audioCatalogLocalOnly !== localOnly) {
    audioCatalogFlight = undefined;
    audioCatalogDevice = deviceId;
    audioCatalogLocalOnly = localOnly;
    audioCatalogAt = 0;
    audioModels.value = [];
    audioCatalogError.value = "";
  }
  if (audioCatalogFlight) return audioCatalogFlight;
  if (Date.now() - audioCatalogAt < 30_000) return Promise.resolve();
  const signal = AbortSignal.timeout(10000);
  const flight = readAudioModels(deviceId, signal, localOnly).then(models => {
    if (disposed || flight !== audioCatalogFlight) return;
    audioModels.value = models.filter(row => row.capability === "tts");
    audioCatalogAt = Date.now();
    audioCatalogError.value = "";
  }).catch(cause => {
    if (!disposed && flight === audioCatalogFlight && !(cause instanceof MediaServiceChangedError)) {
      audioCatalogError.value = "所选电脑的 TTS 服务未就绪，请启用后刷新。";
    }
  }).finally(() => { if (audioCatalogFlight === flight) audioCatalogFlight = undefined; });
  audioCatalogFlight = flight;
  return flight;
}
async function readAudioModels(deviceId: string, signal: AbortSignal, localOnly = false) {
  if (localOnly && deviceId) throw new Error("工作流音频仅支持本机模型。");
  // A workflow card remains on this Manager even while other cards use peer compute.
  const speech = createSpeechControlClient(async (input, init) => {
    const response = await fetch(input, init);
    if (previewAccessDenied(response.status)) {
      throw Object.assign(new Error("无法读取这台电脑的音频模型。"), { status: response.status });
    }
    return response;
  });
  const pending = speech.models({ computeDeviceId: deviceId, signal });
  // A workflow cannot use registered or peer models. Slow unrelated catalogs must not block it.
  if (localOnly) return (await pending).models.filter(row => row.capability === 'tts' && row.id.startsWith('local-tts/'));
  const [native, registered] = await Promise.allSettled([pending, readRegisteredSpeechModels(signal, deviceId)]);
  signal.throwIfAborted();
  if (native.status === "rejected" && registered.status === "rejected") throw native.reason;
  return [...(native.status === "fulfilled" ? native.value.models : []), ...(registered.status === "fulfilled" ? registered.value : [])];
}
function selectedAudioModel(item: CanvasItem) {
  if (audioCatalogDevice !== undefined && audioCatalogDevice !== audioDevice(item)) return;
  return audioModels.value.find(row => row.id === item.audioModel) ??
    (!item.audioModel && !mediaStep(item) ? audioModels.value.find(row => row.available) : undefined);
}
async function loadModelOptions(kind: MediaNodeKind, deviceId: string, signal: AbortSignal, defaultSelection = false) {
  const preview = createMediaServiceClient(() => deviceId);
  if (kind === "audio") {
    const localOnly = !defaultSelection && !!openSpeechStep.value;
    const models = !defaultSelection && deviceId === audioCatalogDevice && localOnly === audioCatalogLocalOnly && Date.now() - audioCatalogAt < 30_000
      ? audioModels.value : await readAudioModels(deviceId, signal, localOnly);
    return models.filter(row => row.capability === "tts").map(row => ({
      value: row.id, title: row.name, service: "RabiSpeech",
      subtitle: `${row.note || row.family} · ${row.available ? "可用" : "未就绪"}`
    }));
  }
  const status = !defaultSelection && deviceId === serviceDeviceId.value && !refreshFlight &&
    !statusError.value && Date.now() - snapshotAt < 10_000 ? snapshot.value : undefined;
  const cliOptions = kind === "image" ? (await loadCliImageModels(deviceId, signal)).map(row => ({
    value: row.id, title: row.label, service: row.provider, subtitle: row.label === row.provider ? "默认生图" : "",
  })) : [];
  if (kind === "video" && (defaultSelection || mode.value === "text")) {
    cliOptions.push(...(await loadCloudModels(deviceId, signal)).map(row => ({
      value: row.id, title: row.label, service: row.provider, subtitle: "云端视频",
    })));
  }
  const current = status ?? await preview.request<Snapshot>("/status", { signal }).catch(error => {
    if (!cliOptions.length || signal.aborted || defaultSelection && previewAccessDenied(error?.status)) throw error;
    return undefined;
  });
  if (!current || current.computeError && cliOptions.length) return cliOptions;
  if (current.computeError) throw new Error(current.computeError);
  const models = kind === "image" ? current.models.filter(row => row.mode === "image")
    : defaultSelection ? current.models.filter(row => row.mode !== "image" && row.mode !== "reference")
    : videoModels(current.models);
  return [...models.map(row => ({
    value: row.id, title: row.label, service: "ComfyUI",
    subtitle: current.availableModels?.includes(row.id) ? "可用" : "未就绪"
  })), ...cliOptions];
}
async function chooseMediaModel(target: CanvasItem | undefined, deviceId: string, id: string) {
  const step = target?.kind === "audio" ? mediaStep(target) : undefined;
  if (step) {
    if (deviceId || !id.startsWith("local-tts/")) throw new Error("工作流音频仅支持本机本地模型。要使用其他服务，请先解除工作流。");
  } else if (!(await selectModelService(deviceId))) return false;
  if (!target) model.value = id;
  else if (target.kind === "image") target.imageModel = id;
  else {
    await loadAudioModels(target);
    if (disposed || deviceId !== audioDevice(target) || mediaStep(target)?.id !== step?.id || !canvasItems.value.includes(target)) return false;
    const selected = audioModels.value.find(row => row.id === id);
    if (step) requireLocalSpeechModel(deviceId, selected);
    target.audioModel = id;
    target.audioComputeDeviceId = deviceId;
    target.audioParameters = normalizeTtsParameters(selected);
    target.audioVoice = undefined;
    target.audioSpeed = undefined;
    target.audioError = "";
  }
  return true;
}
function audioParameterValues(item:CanvasItem){return normalizeTtsParameters(selectedAudioModel(item),item.audioParameters || {voice:item.audioVoice,speed:item.audioSpeed});}
function updateAudioParameters(item: CanvasItem, values: TtsParameters) {
  const step = mediaStep(item);
  if (step) {
    try {
      const settings = speechCardSettings({ ...item, audioParameters: values }, audioDevice(item), selectedAudioModel(item));
      validateSpeechStep({ ...step, config: { ...step.config, command: { ...step.config.command, ...settings.command } } });
      Object.assign(item, settings.draft);
    } catch (cause) { notice.value = cause instanceof Error ? cause.message : "请重新选择本机语音模型。"; }
    return;
  }
  item.audioParameters = values;
}
function audioSource(item: CanvasItem) {
  const step = mediaStep(item);
  if (!step) return item.audioUrl || (item.asset ? managerResourceUrl(`/api/video/assets/${item.asset.id}`) : undefined);
  const activity = speechActivity.value ?? currentNodeActivity.value;
  const artifact = speechArtifact(canvasArtifacts.value[step.id] ?? [], activity?.runId, activity?.attemptStates[step.id]);
  return artifact && managerResourceUrl(artifact.href);
}
async function generateAudioCard(item: CanvasItem) {
  if (mediaStep(item) || item.audioBusy || busy.value) return;
  const text = mediaPrompt(item.id, item.text);
  if (!text.trim()) return;
  if (looksLikeSpeechScript(text)) {
    item.audioError = "分段脚本请加入工作流后运行，手动合成只朗读纯文本。";
    return;
  }
  const selectionRevision = mediaService.selectionRevision();
  item.audioBusy = true; item.audioError = "";
  try {
    const chosen=selectedAudioModel(item);if(!chosen?.available)throw new Error("所选 TTS 模型尚未就绪。");
    const apiServiceId = chosen.apiServiceId;
    const computeDeviceId = serviceDeviceId.value;
    const synthesize = apiServiceId
      ? (input: string) => synthesizeRegisteredSpeech(apiServiceId, input, AbortSignal.timeout(65000), computeDeviceId)
      : async (input: string) => (await speechControlClient.synthesize({ ...ttsCommandSettings(chosen,audioParameterValues(item)), input })).audio;
    const audio = await synthesizeWithPauses(text, async input=>{
      if (selectionRevision !== mediaService.selectionRevision()) throw new MediaServiceChangedError();
      const audio = await synthesize(input);
      if(!audio?.size)throw new Error("语音服务没有返回音频。");
      return audio;
    });
    if (selectionRevision !== mediaService.selectionRevision()) throw new MediaServiceChangedError();
    const url=URL.createObjectURL(audio);generatedAudio.set(url,audio);
    item.audioUrl = url; item.asset = undefined;
  } catch (cause) { item.audioError = cause instanceof Error ? cause.message : String(cause); }
  finally { item.audioBusy = false; }
}
async function useAudioReference(item: CanvasItem) {
  if (item.audioUrl) {
    const blob = generatedAudio.get(item.audioUrl); if (!blob) throw new Error("音频已失效，请重新生成。");
    if (blob.size > 16*1024**2) throw new Error("参考音频最大 16 MB。");
    item.asset = await request<Asset>("/assets?kind=audio",{method:"POST",headers:{"content-type":"application/octet-stream"},body:blob});
  }
  useCanvasReference(item); if (activeVideo.value) selectCard(activeVideo.value);
}
function canvasVideoUrl(item: CanvasItem) {
  const videoUrl = snapshot.value?.jobs.find(job => job.id === item.jobId)?.videoUrl;
  return videoUrl ? managerResourceUrl(videoUrl) : item.asset ? managerResourceUrl(`/api/video/assets/${item.asset.id}`) : undefined;
}
const assetPicker = ref<HTMLInputElement>();
const assetTarget = ref<CanvasItem>();
function pickCanvasAsset(item: CanvasItem) {
  const input = assetPicker.value;
  if (!input || busy.value || uploading.value || item.kind === "text") return;
  if (item.kind === "audio" && mediaStep(item)) {
    notice.value = "请先解除音频工作流，再上传参考音频。";
    return;
  }
  assetTarget.value = item;
  selectCard(item);
  input.accept = { video: "video/mp4", image: "image/png", audio: ".wav,audio/wav" }[item.kind];
  input.click();
}
async function uploadCanvasAsset(event: Event, item: CanvasItem) {
  const input = event.target as HTMLInputElement, file = input.files?.[0]; input.value = "";
  if (!file || item.kind === "text" || uploading.value || busy.value) return;
  const kind = item.kind as AssetKind, rule = referenceKinds.find(row=>row.id===kind)!;
  if (file.size > rule.bytes) { error.value = `${rule.label}文件最大 ${rule.bytes / 1024 ** 2} MB。`; return; }
  uploading.value = true;
  try {
    item.asset = await request<Asset>(`/assets?kind=${kind}`, { method: "POST", headers: { "content-type": "application/octet-stream" }, body: file });
    item.jobId = undefined;
    if (item.kind === "audio") item.audioUrl = undefined;
    if (item.kind === "video") {
      setMode("reference");
      const asset = item.asset;
      if (references.value.filter(row=>row.kind==='video').length < 3) changeReferences(()=>references.value.push(asset));
      else notice.value = "视频已上传，参考列表已满，请先移除一个视频参考。";
    }
  }
  catch (failure) { error.value = failure instanceof Error ? failure.message : "素材上传失败。"; }
  finally { uploading.value = false; }
}
function useCanvasReference(item: CanvasItem) {
  if (!item.asset || busy.value || uploading.value) return;
  const asset = item.asset, rule = referenceKinds.find(row=>row.id===asset.kind)!;
  if (references.value.some(row=>row.id===asset.id)) { notice.value = "素材已在当前参考列表中。"; return; }
  if (references.value.filter(row=>row.kind===asset.kind).length >= rule.limit) { error.value = `${rule.label}参考已达到上限。`; return; }
  setMode("reference"); changeReferences(()=>references.value.push(asset)); canvas.center(activeVideoId.value);
}
function resetCanvasView() {
  const id = selectedIds.value.length === 1 ? selectedIds.value[0] : activeVideoId.value;
  if (!id) { canvas.fit(); return; }
  canvas.zoom(1);
  canvas.center(id);
}

const inputProblem = computed(() => {
  if (!cloudVideo.value && snapshot.value?.computeError) return snapshot.value.computeError;
  if (cloudVideo.value) {
    if(!cloudOption.value) return '请选择已配置的 AutoDL 工作流。';
    try {autodlCommand(cloudOption.value,cloudValues.value); return '';}catch(error){return (error as Error).message;}
  }
  if (videoInputPrompt.value.length > 12000) return "当前提示词和连接的文本合计超过 12000 字。";
  if (!model.value) return "当前模式没有可用的生成方案。";

  if (workflowProblem.value) return workflowProblem.value;
  if (mode.value === "reference" && !references.value.length) return "请添加图片、视频或音频参考。";
  if (snapshot.value?.online && !snapshot.value.availableModels?.includes(model.value)) return "当前方案尚未就绪，请前往「模型服务 → 视频生成模型」检查下载。";
  if (mode.value === "image" && !firstFrame.value && !lastFrame.value) return "请添加首帧或尾帧。";
  if (![width.value, height.value].every(value => Number.isSafeInteger(value) && value >= 256 && value % 32 === 0) || width.value * height.value > 1032192) return "宽高须为 32 的倍数，总像素不超过 1032192。";
  if (!Number.isSafeInteger(frames.value) || frames.value < 22 || frames.value > 260 || (frames.value - 5) % 17 !== 0) return "帧数须为 17k+5，范围 22–260。";
  if (!Number.isSafeInteger(seed.value) || seed.value < 0) return "随机种子须为非负整数。";
  return "";
});
function clearImage(first: boolean) {
  if (first) { firstFrame.value = ""; firstName.value = ""; delete frameShapes.value.first; }
  else { lastFrame.value = ""; lastName.value = ""; delete frameShapes.value.last; }
}
async function reuse(job: Job) {
  if (uploading.value || busy.value) return;
  prompt.value = job.prompt;
  if (job.model) model.value = job.model;
  width.value = job.width ?? width.value; height.value = job.height ?? height.value;
  frames.value = job.frames ?? frames.value; seed.value = job.seed ?? seed.value;
  clearImage(true); clearImage(false);
  mode.value = job.references?.length ? "reference" : job.hasFirstFrame || job.hasLastFrame ? "image" : "text";
  quickGeneration.value = job.quickGeneration ?? ((job.workflowId || snapshot.value?.models.find(item => item.id === job.model)?.defaultWorkflow) === "fast");
  references.value = []; generateAudio.value = !!job.generateAudio; referenceVideoSound.value = !!job.referenceVideoSound;
  if (job.references?.length) {
    await action(async () => { references.value = await Promise.all(job.references!.map(id => request<Asset>(`/assets/${id}?metadata=1`))); });
    if (error.value) return;
  }
  notice.value = mode.value === "image" ? "参数已填入，请重新添加参考图片。" : "参数已填入，可修改后再次生成。";
}
async function copyPrompt(job: Job) {
  try { await navigator.clipboard.writeText(job.prompt); notice.value = "提示词已复制。"; }
  catch { error.value = "复制失败，请手动选择提示词复制。"; }
}
function cancelSelected() {
  const job = selected.value;
  if (job?.status === "queued") void action(async () => {
    await request(`/jobs/${job.id}/cancel`, { method: "POST" });
    void refresh(true);
  });
}
let events: EventSource | undefined;
let computeEvents: EventSource | undefined;
let refreshFlight: Promise<void> | undefined;
let pendingSubmission: { body: string; key: string; deviceId: string } | undefined;
let disposed = false;
const duration = computed(() => (frames.value / (snapshot.value?.models.find(item => item.id === model.value)?.fps || 24)).toFixed(2));
async function request<T>(route: string, init?: RequestInit): Promise<T> {
  return mediaService.request<T>(route, init);
}
let statusController: AbortController | undefined;
let statusInvalidated = false;
let snapshotAt = 0;
const statusError = ref("");
function refresh(changed = false): Promise<void> {
  if (disposed) return Promise.resolve();
  if (refreshFlight) {
    statusInvalidated ||= changed;
    return refreshFlight;
  }
  const controller = new AbortController();
  statusController = controller;
  const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(10000)]);
  const flight = request<Snapshot>("/status", { signal }).then(value => {
    if (disposed || signal.aborted) return;
    snapshot.value = value;
    snapshotAt = Date.now();
    statusError.value = "";
    if (!model.value) model.value = videoModels(value.models)[0]?.id || "";
  }).catch(failure => {
    if (!disposed && !controller.signal.aborted && !(failure instanceof MediaServiceChangedError)) {
      statusError.value = "服务状态更新失败。";
      if (previewAccessDenied((failure as { status?: number })?.status)) snapshot.value = undefined;
    }
  }).finally(() => {
    if (refreshFlight !== flight) return;
    refreshFlight = undefined;
    statusController = undefined;
    if (statusInvalidated) {
      statusInvalidated = false;
      void refresh();
    }
  });
  refreshFlight = flight;
  return flight;
}
function showSubmittedJob(job: Job) {
  if (snapshot.value) {
    const jobs = snapshot.value.jobs;
    const index = jobs.findIndex(item => item.id === job.id);
    if (index === -1) jobs.unshift(job);
    else jobs[index] = job;
  }
  void refresh(true);
}
async function action(operation: () => Promise<unknown>) {
  if (busy.value || disposed) return;
  busy.value = true; error.value = "";
  try { await operation(); }
  catch (failure) {
    if (disposed || failure instanceof MediaServiceChangedError) return;
    const message = failure instanceof Error ? failure.message : "请求失败。";
    if (!canvasOpen.value) error.value = message;
    else if (message !== draftFailure.value) notice.value = message;
  }
  finally { busy.value = false; }
}
async function pngBlobFromBitmap(bitmap: ImageBitmap) {
  const canvas = document.createElement("canvas");
  canvas.width = bitmap.width; canvas.height = bitmap.height;
  const context = canvas.getContext("2d");
  if (!context) throw new Error("无法编码图片。");
  context.drawImage(bitmap, 0, 0);
  return new Promise<Blob>((resolve, reject) => canvas.toBlob(value => value ? resolve(value) : reject(new Error("无法编码 PNG。")), "image/png"));
}
async function pngBase64FromBitmap(bitmap: ImageBitmap) {
  const blob = await pngBlobFromBitmap(bitmap);
  const buffer = new Uint8Array(await blob.arrayBuffer());
  let encoded = "";
  for (let i = 0; i < buffer.length; i += 0x8000) encoded += String.fromCharCode(...buffer.subarray(i, i + 0x8000));
  return btoa(encoded);
}
function isPngBase64(value: string) {
  return value.startsWith("iVBORw0KGgo");
}
async function ensurePngBase64(value: string) {
  if (isPngBase64(value)) return value;
  const binary = atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  const bitmap = await createImageBitmap(new Blob([bytes]));
  try { return await pngBase64FromBitmap(bitmap); } finally { bitmap.close(); }
}
async function loadImage(event: Event, first: boolean) {
  const file = (event.target as HTMLInputElement).files?.[0];
  (event.target as HTMLInputElement).value = "";
  if (!file) return;
  if (file.size > 9 * 1024 * 1024) { error.value = "请选择不超过 9 MB 的图片。"; return; }
  try {
    const bitmap = await createImageBitmap(file);
    const sourceWidth = bitmap.width, sourceHeight = bitmap.height;
    if (sourceWidth > 4096 || sourceHeight > 4096) { bitmap.close(); error.value = "首尾帧图片宽高不能超过 4096 像素。"; return; }
    const encoded = await pngBase64FromBitmap(bitmap); bitmap.close();
    frameShapes.value[first ? "first" : "last"] = `${sourceWidth}×${sourceHeight}`;
    if (first) { firstFrame.value = encoded; firstName.value = file.name; } else { lastFrame.value = encoded; lastName.value = file.name; }
  } catch { error.value = "图片读取失败，请重新选择 PNG、JPEG、WebP 或 GIF。"; }
}
const videoInputPrompt = computed(() => mediaPrompt(activeVideoId.value, prompt.value));
async function uploadCloudMedia(kind: string, file: File) {
  const option = cloudOption.value?.id;
  const limit = referenceKinds.find(rule => rule.id === kind);
  if (!limit || uploading.value) throw new Error("素材上传暂不可用。");
  if (file.size > limit.bytes) throw new Error(`素材最大 ${limit.bytes / 1024 ** 2} MB。`);
  uploading.value = true;
  try {
    let body: Blob = file;
    if (kind === "image" && file.type !== "image/png") {
      const bitmap = await createImageBitmap(file);
      try {
        if (bitmap.width > 4096 || bitmap.height > 4096) throw new Error("图片宽高不能超过 4096 像素。");
        body = await pngBlobFromBitmap(bitmap);
      } finally { bitmap.close(); }
      if (body.size > limit.bytes) throw new Error("转换后的 PNG 超过 9 MB。");
    }
    const asset = await request<Asset>(`/assets?kind=${kind}`, { method: "POST", headers: { "content-type": "application/octet-stream" }, body });
    if (option !== cloudOption.value?.id) throw new MediaServiceChangedError();
    return { assetId: asset.id };
  } finally { uploading.value = false; }
}
function videoCommand() { if (cloudOption.value) return autodlCommand(cloudOption.value, cloudValues.value); return { model: model.value, prompt: videoInputPrompt.value, width: width.value, height: height.value, frames: frames.value, seed: seed.value, quickGeneration: quickGeneration.value, generateAudio: generateAudio.value, ...(mode.value === "reference" ? { references: references.value.map(asset => asset.id), referenceVideoSound: referenceVideoSound.value } : {}), ...(mode.value === "image" && firstFrame.value ? { firstFrame: firstFrame.value } : {}), ...(mode.value === "image" && lastFrame.value ? { lastFrame: lastFrame.value } : {}) }; }
async function submit() {
  if (inputProblem.value) throw new Error(inputProblem.value);
  if (mode.value === "image") {
    if (firstFrame.value) firstFrame.value = await ensurePngBase64(firstFrame.value);
    if (lastFrame.value) lastFrame.value = await ensurePngBase64(lastFrame.value);
  }
  const body = JSON.stringify(videoCommand());
  if (pendingSubmission && pendingSubmission.deviceId !== serviceDeviceId.value) throw new Error("上次提交结果未确认，请切回原模型服务电脑核对任务记录。");
  if (!pendingSubmission || pendingSubmission.body !== body) pendingSubmission = { body, key: browserUuid(), deviceId:serviceDeviceId.value };
  const result = await request<Job>("/jobs", { method: "POST", headers: { "content-type": "application/json", "Idempotency-Key": pendingSubmission.key }, body });
  activeVideo.value!.jobId = result.id; selectedId.value = result.id; filter.value = "all"; search.value = ""; notice.value = "已加入生成队列。";
  pendingSubmission = undefined;
  showSubmittedJob(result);
}
type SavedCanvas = { version: 1; modelComputeDeviceId?: string; serviceDeviceId?: string; items: CanvasItem[]; active: string; selected: string[]; positions: Record<string, NodeLayout>; drafts: [string, ReturnType<typeof captureDraft>][]; audio: [string, Blob][] };
const draftLoaded = ref(true);
const draftFailure = ref("");
const mediaLoadError = ref("");
let mediaLoad: AbortController | undefined;
let draftRevision = 0;
let mediaDraftBase: DraftRecord<SavedCanvas> | undefined;
let draftSaveFlight: Promise<void> | undefined;
let graphSaveTail: Promise<unknown> | undefined;
const draftWriteFailed = ref(false);
let workflowLayoutFlight: Promise<void> | undefined;
const layoutSaveFailure = ref("");
const unsavedWorkflowLayouts = new Map<string, NodeLayout>();
const deferredWorkflowLayouts = new Set<string>();
let pointerLayoutBase: { pointerId: number; canvas: WorkbenchCanvas } | undefined;
let pendingDraft = false;
let draftSaveTimer: ReturnType<typeof setTimeout> | undefined;
let recentDraft: { projectId: string; canvasId: string; record: DraftRecord<SavedCanvas> } | undefined;
let canvasRefresh: AbortController | undefined;
let requestedCanvasRevision: number | undefined;
let canvasRefreshEpoch = 0;
const openingParams = new URL(location.href).searchParams;
const projectId = ref(openingParams.get("project") || "");
const openingCanvas = ["canvas", "run", "node"].some(key => openingParams.get(key)) || openingParams.get("view") === "flow";
const projectTitleKey = (id: string) => ["workbench", "project-title", id];
const catalogPreviewTitle = ref(projectId.value && !openingCanvas
  ? readWorkbenchPreview<string>(projectTitleKey(projectId.value)) : undefined);
const projectTitle = ref("未命名画布");
const workbenchProjectTitle = ref("");
const projectHome = ref(!projectId.value);
const mediaCanvasId = ref("");
const canvasRunError = ref("");
let canvasRunErrorTimer: ReturnType<typeof setTimeout> | undefined;
function clearCanvasRunError() {
  clearTimeout(canvasRunErrorTimer);
  canvasRunError.value = "";
}
function showCanvasRunError(message: string) {
  if (!message.trim()) return;
  clearTimeout(canvasRunErrorTimer);
  canvasRunError.value = message;
  canvasRunErrorTimer = setTimeout(clearCanvasRunError, 8000);
}
watch([projectId, mediaCanvasId], clearCanvasRunError);
onBeforeUnmount(clearCanvasRunError);
const canvasOpen = computed(() => !projectHome.value && !!mediaCanvasId.value);
const initialRunNodeIds = ref<string[]>();
const runSingleSelection = ref(false);
const upstreamResetStorageKey = "workbench-upstream-reset";
const upstreamResets = ref<string[]>([]);
try {
  const stored: unknown = JSON.parse(sessionStorage.getItem(upstreamResetStorageKey) ?? "[]");
  if (Array.isArray(stored)) upstreamResets.value = stored.filter((key): key is string => typeof key === "string");
} catch {}
const upstreamResetKey = (nodeId: string) => JSON.stringify([projectId.value, mediaCanvasId.value, nodeId]);
function rememberUpstreamReset(nodeId: string, reset: boolean) {
  const key = upstreamResetKey(nodeId);
  const updated = upstreamResets.value.filter(row => row !== key);
  if (reset) updated.push(key);
  upstreamResets.value = updated;
  try { sessionStorage.setItem(upstreamResetStorageKey, JSON.stringify(updated)); } catch {}
}
function upstreamMode(nodeId?: string) {
  if (!nodeId) return undefined;
  return upstreamResets.value.includes(upstreamResetKey(nodeId)) ? "rerun" as const : "auto" as const;
}
const workflowPanel = ref<"settings" | "run">();
const workflowDialog = ref<InstanceType<typeof WorkbenchPanel>>();
const outputsBase = shallowRef<WorkbenchCanvas>();
watch([projectId, mediaCanvasId], () => { outputsBase.value = undefined; });
function openOutputs() {
  outputsBase.value = workspaceGraph.value;
}
async function saveOutputs(outputs: CanvasOutput[]) {
  const base = outputsBase.value;
  if (!base || base.id !== workspaceGraph.value?.id) throw new Error("当前画布已切换。");
  await nodeInspector.value?.flushNodeEdits();
  await flushCanvasSaves();
  if (base !== outputsBase.value || base.id !== workspaceGraph.value?.id) throw new Error("当前画布已切换。");
  await commitWorkflow(current => ({ ...current, outputs }), base);
}
const router = useRouter();
let returningFromModelServices = false;
function openCliCatalog() {
  returningFromModelServices = true;
  window.open(router.resolve(localCliCatalogRoute).href, "_blank", "noopener");
}
function refreshCliCatalogAfterReturn() {
  if (!returningFromModelServices) return;
  returningFromModelServices = false;
  void loadWorkbenchAgentCatalog(false, true);
}
const nodeEditorId = ref("");
const nodeEditorNode = computed(() => nodeEditorId.value
  ? flowNodesById.value.get(nodeEditorId.value) ?? nodeEditorBase?.graph.nodes.find(node => node.id === nodeEditorId.value) : undefined);
const nodeEditorDraft = ref("");
const nodeEditorSavedText = ref("");
const nodeEditorVersionId = ref<string>();
const nodeEditorSize = ref(16);
const nodeEditorError = ref("");
const nodeEditorArtifact = shallowRef<{ id: string; name: string; key: string; route: string; revision: string }>();
type NodeEditorTab = ArtifactPreviewChoice & { kind: "file" | "text" | "cli" | "empty" };
const nodeEditorTabs = shallowRef<NodeEditorTab[]>([]);
const nodeEditorTabId = ref("");
const nodeEditorLoading = ref(false);
const nodeEditorFileFailed = ref(false);
const nodeEditorTextLoaded = ref(false);
const nodeEditorTab = computed(() => nodeEditorTabs.value.find(tab => tab.id === nodeEditorTabId.value));
const nodeEditorFile = computed(() => nodeEditorTab.value?.artifact ? previewFor(nodeEditorTab.value.artifact, managerResourceUrl) : undefined);
const nodeEditorWritable = computed(() => nodeEditorTextLoaded.value &&
  (nodeEditorTab.value?.kind === "text" || !!nodeEditorArtifact.value));
let nodeEditorRead: AbortController | undefined;
type EditableArtifactText = { text: string; revision: string };
type NodeTextVersion = {
  id: string; file?: string; key?: string; revision: string; at: string;
  source: "generated" | "edited"; available: boolean; preview?: boolean;
};
type NodeHistorySummary = Pick<NodeTextVersion, "id" | "file" | "at" | "source">;
const nodeHistory = shallowRef<NodeTextVersion[]>([]);
const nodeHistorySummaries = shallowRef<NodeHistorySummary[]>([]);
const nodeHistoryCursor = ref<string>();
const nodeHistoryLoading = ref(false);
const nodeHistoryLoadingMore = ref(false);
const nodeHistoryError = ref("");
const nodeHistoryPending = ref<string>();
const nodeHistoryPreview = shallowRef<{ id: string; name: string; text: string }>();
const nodeHistoryRows = computed(() => nodeHistory.value.length
  ? nodeHistory.value.map(version => ({ ...version, createdAt: version.at }))
  : nodeHistorySummaries.value.map(summary => ({ ...summary, createdAt: summary.at, available: false, preview: true })));
const nodeHistoryCurrent = computed(() => {
  const artifact = nodeEditorArtifact.value;
  return nodeHistory.value.find(version => version.available && (artifact
    ? version.revision === artifact.revision && version.key === artifact.key && version.file === artifact.name
    : version.id === nodeEditorVersionId.value))?.id;
});
let nodeHistoryRead: AbortController | undefined;
let nodeHistoryExpanded = false, nodeHistoryRefreshPending = false;
const nodeHistoryRunEvents = new Set<string>();
const nodeHistoryKey = () => ["workbench", "node-history-summary", projectId.value, mediaCanvasId.value, nodeEditorId.value];
let nodeEditorBase: WorkbenchCanvas | undefined;
function closeNodeEditor() {
  nodeEditorRead?.abort();
  nodeEditorRead = undefined;
  nodeEditorTabs.value = [];
  nodeEditorTabId.value = "";
  nodeEditorLoading.value = false;
  nodeHistoryRead?.abort();
  nodeHistoryRead = undefined;
  nodeHistory.value = [];
  nodeHistorySummaries.value = [];
  nodeHistoryExpanded = nodeHistoryRefreshPending = false;
  nodeHistoryRunEvents.clear();
  nodeHistoryCursor.value = undefined;
  nodeHistoryPending.value = undefined;
  nodeHistoryPreview.value = undefined;
  nodeHistoryLoading.value = nodeHistoryLoadingMore.value = false;
  nodeHistoryError.value = "";
  nodeEditorId.value = "";
  nodeEditorBase = undefined;
  nodeEditorVersionId.value = undefined;
  nodeEditorArtifact.value = undefined;
  nodeEditorError.value = "";
}
function nodeHistoryRoute(query: URLSearchParams) {
  query.set("node", nodeEditorId.value);
  return `/v2/projects/${encodeURIComponent(projectId.value)}/canvases/${encodeURIComponent(mediaCanvasId.value)}/text-versions?${query}`;
}
function displayNodeHistory(rows: readonly NodeHistorySummary[]) {
  return rows.filter(row => row && typeof row.id === "string" && typeof row.at === "string" &&
    (row.source === "generated" || row.source === "edited"))
    .map(({ id, file, at, source }) => ({ id, ...(typeof file === "string" && { file: file.split(/[\\/]/).at(-1) }), at, source }));
}
function refreshOpenNodeHistory(runEvent?: string) {
  if (disposed || !nodeEditorId.value || document.visibilityState === "hidden") return;
  if (runEvent !== undefined) {
    if (nodeHistoryRunEvents.has(runEvent)) return;
    nodeHistoryRunEvents.add(runEvent);
    if (nodeHistoryRunEvents.size > 64) nodeHistoryRunEvents.delete(nodeHistoryRunEvents.values().next().value!);
  }
  if (nodeHistoryRead) { nodeHistoryRefreshPending = true; return; }
  void loadNodeHistory();
}
async function loadNodeHistory(more = false) {
  if (disposed || !nodeEditorId.value || nodeHistoryRead || (more && !nodeHistoryCursor.value)) return;
  const key = nodeHistoryKey();
  if (!more && !nodeHistory.value.length) {
    const summaries = readWorkbenchPreview<NodeHistorySummary[]>(key);
    nodeHistorySummaries.value = Array.isArray(summaries) ? displayNodeHistory(summaries) : [];
  }
  const query = new URLSearchParams();
  if (more && nodeHistoryCursor.value) query.set("cursor", nodeHistoryCursor.value);
  const controller = new AbortController();
  nodeHistoryRead = controller;
  nodeHistoryError.value = "";
  if (more) nodeHistoryLoadingMore.value = true;
  else nodeHistoryLoading.value = true;
  try {
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(15000)]);
    const page = await request<{ versions: NodeTextVersion[]; nextCursor?: string }>(nodeHistoryRoute(query), { signal });
    if (disposed || signal.aborted || nodeHistoryRead !== controller) return;
    if (more) {
      nodeHistory.value = [...new Map([...nodeHistory.value, ...page.versions].map(version => [version.id, version])).values()];
    } else if (nodeHistoryExpanded) {
      const firstPage = new Set(page.versions.map(version => version.id));
      nodeHistory.value = [...page.versions, ...nodeHistory.value.filter(version => !firstPage.has(version.id))];
    } else nodeHistory.value = page.versions;
    if (!nodeHistoryExpanded || more) nodeHistoryCursor.value = page.nextCursor;
    if (more) nodeHistoryExpanded = true;
    else writeWorkbenchPreview(key, displayNodeHistory(page.versions));
    nodeHistorySummaries.value = [];
  } catch (error) {
    if (!controller.signal.aborted && nodeHistoryRead === controller) {
      if (previewAccessDenied((error as { status?: number } | null)?.status)) {
        nodeHistory.value = [];
        nodeHistorySummaries.value = [];
        nodeHistoryCursor.value = undefined;
        nodeHistoryExpanded = nodeHistoryRefreshPending = false;
        writeWorkbenchPreview(key, undefined);
      }
      nodeHistoryError.value = error instanceof Error ? error.message : "版本历史读取失败。";
    }
  } finally {
    if (nodeHistoryRead === controller) {
      nodeHistoryRead = undefined;
      nodeHistoryLoading.value = nodeHistoryLoadingMore.value = false;
      const refresh = nodeHistoryRefreshPending;
      nodeHistoryRefreshPending = false;
      if (refresh) refreshOpenNodeHistory();
    }
  }
}
async function saveNodeEditor(restoredText?: string, restoredTarget = nodeEditorArtifact.value, versionId?: string) {
  const base = nodeEditorBase, id = nodeEditorId.value;
  if (!base || !id || !nodeEditorWritable.value) return false;
  const text = restoredText ?? nodeEditorDraft.value;
  const artifact = restoredTarget;
  const changed = text !== nodeEditorSavedText.value || artifact?.id !== nodeEditorArtifact.value?.id;
  nodeEditorError.value = "";
  if (!changed) return true;
  try {
    if (artifact) {
      const saved = await request<EditableArtifactText>(artifact.route, {
        method: "PUT", headers: { "content-type": "application/json" },
        body: JSON.stringify({ text, revision: artifact.revision, ...(versionId ? { version: versionId } : {}) }),
      });
      if (disposed || nodeEditorBase !== base || nodeEditorId.value !== id) return false;
      previewTexts.value = { ...previewTexts.value, [artifact.id]: previewText(saved.text) };
      nodeEditorArtifact.value = { ...artifact, revision: saved.revision };
      nodeEditorDraft.value = nodeEditorSavedText.value = saved.text;
    } else {
      const saved = await commitWorkflow(current => ({ ...current, graph: { ...current.graph, nodes: current.graph.nodes.map(node =>
        node.id === id ? {
          ...node,
          config: { ...node.config, text },
          ...(node.kind === "agent" && node.config.textOutput === true && !node.requirements?.length &&
            node.config.text === text && !node.textPreview?.manual
            ? { textPreview: { attemptId: browserUuid(), text, manual: true } } : {}),
        } : node) } }), base, false);
      if (disposed || nodeEditorBase !== base || nodeEditorId.value !== id) return false;
      nodeEditorBase = cloneJson(saved);
      nodeEditorVersionId.value = saved.graph.nodes.find(node => node.id === id)?.textPreview?.attemptId;
      nodeEditorDraft.value = nodeEditorSavedText.value = text;
      nodeEditorArtifact.value = undefined;
    }
    notice.value = restoredText === undefined ? "产物已保存。" : "已将所选版本设为当前产物。";
    nodeHistoryRead?.abort();
    nodeHistoryRead = undefined;
    nodeHistoryLoadingMore.value = false;
    void loadNodeHistory();
  } catch (error) {
    nodeEditorError.value = error instanceof Error ? error.message : "保存失败。";
    return false;
  }
  const savedEditor = nodeEditorBase;
  void updateVersionConsumers(id, artifact?.key).catch(error => {
    if (disposed || nodeEditorBase !== savedEditor || nodeEditorId.value !== id) return;
    const message = error instanceof Error ? error.message : "请在运行面板核对。";
    nodeEditorError.value = `版本已保存。下游更新未确认 · ${message}`;
  });
  return true;
}
async function updateVersionConsumers(nodeId: string, artifactKey?: string) {
  const canvas = workspaceGraph.value, project = projectId.value;
  if (!canvas) return;
  const source = canvas.graph.nodes.find(node => node.id === nodeId);
  if (!source || source.enabled === false) return;
  const content = new Set((canvas.mediaLinks ?? [])
    .filter(link => link.from === (source.config.legacyCardId || nodeId) && link.parameter === undefined).map(link => link.to));
  const nodeIds = canvas.graph.nodes.filter(node => node.enabled !== false && node.id !== nodeId &&
    (!node.config.legacyCardId || node.kind === "generate") &&
    (node.inputs?.some(input => input.producerNodeId === nodeId && (!artifactKey || input.artifactKey === artifactKey)) ||
      (!artifactKey && content.has(node.config.legacyCardId || node.id)))).map(node => node.id);
  if (!nodeIds.length) return;
  const isCurrent = () => !disposed && projectId.value === project && workspaceGraph.value?.id === canvas.id;
  const activity = canvasActivity.value;
  if (activity?.canvasId === canvas.id && activity.projectId === project &&
    (activity.state === "running" || activity.state === "cancelling" ||
      Object.values(activity.attemptStates).some(state => state === "running" || state === "waiting_agent"))) {
    notice.value = "正文已保存。直连节点可在当前运行结束后使用新版正文。";
    return;
  }
  const revision = await prepareNodeRun();
  if (!isCurrent()) return;
  const id = browserUuid();
  const runRoute = `/v2/runs/${id}`;
  const submission = `/v2/projects/${encodeURIComponent(project)}/canvases/${encodeURIComponent(canvas.id)}/runs`;
  const run = await request<WorkbenchRunReceipt>(submission, {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ id, revision, nodeIds, updatedFromNodeId: nodeId }),
    signal: AbortSignal.timeout(15000),
  }).catch(async error => {
    const accepted = await request<WorkbenchRunReceipt>(runRoute, { signal: AbortSignal.timeout(5000) }).catch(() => undefined);
    if (!accepted) throw error;
    return accepted;
  });
  if (!isCurrent()) return;
  if (run.id !== id || run.projectId !== project || run.canvasId !== canvas.id) throw new Error("下游回执与原请求不符。");
  focusedRunId.value = run.id;
  applyRunActivity({
    runId: run.id, projectId: run.projectId, canvasId: run.canvasId,
    attemptStates: Object.fromEntries(Object.entries(run.attempts).flatMap(([id, attempt]) => attempt.state ? [[id, attempt.state]] : [])),
  });
  const blocked = Object.values(run.attempts).filter(attempt => attempt.state === "blocked");
  const submitted = nodeIds.length - blocked.length;
  if (submitted) notice.value = `已提交 ${submitted} 个直连节点更新。`;
  if (blocked.length) {
    nodeEditorError.value = `${blocked.length} 个直连节点等待有效的前置结果。${blocked[0]?.reason ?? ""}`;
  }
  refreshCanvasActivity();
}
async function selectNodeTextVersion(versionId: string) {
  if (nodeEditorLoading.value || nodeHistoryPending.value) return;
  if (versionId === nodeHistoryCurrent.value) {
    nodeHistoryPreview.value = undefined;
    return;
  }
  if (nodeEditorDraft.value !== nodeEditorSavedText.value) {
    nodeEditorError.value = "正文有未保存的修改。请先保存，再切换版本。";
    return;
  }
  const nodeId = nodeEditorId.value;
  const version = nodeHistory.value.find(row => row.id === versionId);
  if (!nodeId || !(version?.available || version?.preview)) return;
  nodeHistoryPending.value = versionId;
  nodeEditorError.value = "";
  try {
    const query = new URLSearchParams({ version: versionId, preview: "1" });
    const result = await request<{ text: string; version: NodeTextVersion }>(nodeHistoryRoute(query),
      { signal: AbortSignal.timeout(15000) });
    if (disposed || nodeEditorId.value !== nodeId || nodeHistoryPending.value !== versionId) return;
    const selected = result.version;
    if (selected.id !== versionId || selected.revision !== version.revision) throw new Error("返回的正文与所选版本不一致。");
    nodeHistory.value = nodeHistory.value.map(row => row.id === versionId ? selected : row);
    if (selected.preview || !nodeEditorWritable.value) {
      nodeHistoryPreview.value = { id: versionId, name: version.file ?? "历史正文", text: result.text };
      return;
    }
    let target = nodeEditorArtifact.value;
    if (version.key && (version.key !== target?.key || version.file !== target?.name)) {
      const artifact = nodeArtifactsFor(nodeId).find(row => row.key === version.key && row.name === version.file && row.textRoute);
      if (artifact?.textRoute) {
        const current = await request<EditableArtifactText>(artifact.textRoute, { signal: AbortSignal.timeout(15000) }).catch(() => undefined);
        target = current ? { id: artifact.id, key: version.key, name: artifact.name, route: artifact.textRoute, revision: current.revision } : undefined;
      }
      if (!artifact?.textRoute || !target) {
        nodeHistoryPreview.value = { id: versionId, name: version.file ?? "历史正文", text: result.text };
        return;
      }
    }
    if (!version.key && target) {
      nodeHistoryPreview.value = { id: versionId, name: version.file ?? "历史正文", text: result.text };
      return;
    }
    if (disposed || nodeEditorId.value !== nodeId || nodeHistoryPending.value !== versionId) return;
    if (await saveNodeEditor(result.text, target, versionId)) {
      nodeHistoryPreview.value = undefined;
      if (target) {
        if (nodeEditorTabs.value.some(tab => tab.id === target.id)) nodeEditorTabId.value = target.id;
        const output = outputChoicesByNode.value.get(nodeId)?.find(choice => choice.artifact?.id === target.id);
        if (output) outputSelection.value = { ...outputSelection.value, [nodeId]: output.id };
      }
    }
  } catch (error) {
    if (disposed || nodeEditorId.value !== nodeId || nodeHistoryPending.value !== versionId) return;
    if ((error as { status?: number } | null)?.status === 410) {
      nodeHistory.value = nodeHistory.value.map(row => row.id === versionId ? { ...row, available: false, preview: false } : row);
    }
    nodeEditorError.value = error instanceof Error ? error.message : "版本切换失败。";
  } finally {
    if (nodeHistoryPending.value === versionId) nodeHistoryPending.value = undefined;
  }
}
const selectedEdgeId = ref("");
// Stored edges still carry three kinds; the canvas only shows one in port and one out port.
// The kind is decided when the drop lands, so the user never picks a port.
type PortKind = "step" | "content" | "input";
const workflowWire = ref<{ from: string; point: Point; pointer?: number }>();
const pendingInput = ref<{ from: string; to: string; keys: string[]; allowText?: boolean }>();
const workspaceGraph = ref<WorkbenchCanvas>();
const workspaceDefinition = ref<WorkbenchDefinition>();
const canvasActivity = ref<WorkbenchRunActivity>();
// The canvas preview follows actual workflow activity, not the run selected in a separate inspector.
const speechActivity = shallowRef<WorkbenchRunActivity>();
const canvasArtifacts = shallowRef<Record<string, PreviewArtifact[]>>({});
type CliResultRef = { runId: string; attemptId: string };
type TextResultRef = CliResultRef & { versionId?: string };
type CliResult = {
  attemptId: string; state: string; exitCode?: number; output?: string; error?: string;
  fileAvailable?: boolean; logAvailable: boolean; lines: { stream: "stdout" | "stderr"; text: string }[]; truncated: boolean;
};
const canvasCliResultRefs = shallowRef<Record<string, CliResultRef>>({});
const canvasTextResultRefs = shallowRef<Record<string, TextResultRef>>({});
const cliResultsByRun = shallowRef<Record<string, Record<string, CliResult> | null>>({});
type CanvasActivityResponse = {
  activity: Omit<WorkbenchRunActivity, "projectId" | "canvasId"> | null;
  queuedRuns?: number;
  artifacts: Record<string, ({ runId: string } & WorkbenchArtifactReference)[]>;
  cliResults?: Record<string, CliResultRef>;
  textResults?: Record<string, TextResultRef>;
};
let activityRead: AbortController | undefined;
let activityQueued = false;
let activityRevision = 0;
const queuedCanvasRuns = ref(0);
watch([projectId, mediaCanvasId], () => { queuedCanvasRuns.value = 0; });
function refreshCanvasActivity() {
  const project = projectId.value, canvasId = mediaCanvasId.value;
  if (disposed || !project || !canvasId) return;
  if (activityRead) { activityQueued = true; return; }
  const controller = new AbortController();
  const revision = activityRevision;
  activityRead = controller;
  const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(10000)]);
  void request<CanvasActivityResponse>(`/v2/projects/${project}/canvases/${canvasId}/activity`, { signal })
    .then(result => {
      if (signal.aborted || project !== projectId.value || canvasId !== mediaCanvasId.value) return;
      canvasArtifacts.value = Object.fromEntries(Object.entries(result.artifacts).map(([id, rows]) =>
        [id, rows.map(row => workflowArtifactLink(row.runId, row))]));
      canvasCliResultRefs.value = result.cliResults ?? {};
      canvasTextResultRefs.value = result.textResults ?? {};
      queuedCanvasRuns.value = result.queuedRuns ?? 0;
      if (activityRevision === revision && result.activity) {
        const activity = { projectId:project, canvasId, ...result.activity };
        speechActivity.value = activity;
        if (!focusedRunId.value || focusedRunId.value === activity.runId) canvasActivity.value = activity;
      }
    })
    .catch(() => { /* Preserve the last successful activity and artifact projection during reconnect. */ })
    .finally(() => {
      if (activityRead !== controller) return;
      activityRead = undefined;
      if (activityQueued) { activityQueued = false; refreshCanvasActivity(); }
    });
}
function applyRunActivity(activity: WorkbenchRunActivity, fromPanel = false) {
  if (activity.projectId !== projectId.value || activity.canvasId !== mediaCanvasId.value) return;
  const previous = canvasActivity.value;
  const focused = focusedRunId.value;
  if ((!fromPanel || focused === activity.runId) && Object.keys(activity.attemptStates).some(id => speechStepsById.value.has(id))) {
    speechActivity.value = activity;
  }
  const newResults = Object.entries(activity.attemptStates).some(([id, state]) => {
    if (previous?.runId === activity.runId && previous.attemptStates[id] === state) return false;
    const node = flowNodesById.value.get(id) ?? speechStepsById.value.get(id);
    return Boolean(state === "succeeded" && (node?.requirements?.length || node?.kind === "asset" || node?.config.textOutput === true) ||
      isCliNode(node) && workspaceDefinition.value?.nodeStates[state]?.terminal && !["skipped", "blocked"].includes(state));
  });
  if (newResults && !fromPanel) refreshCanvasActivity();
  if (focused && focused !== activity.runId) return;
  if (fromPanel && !focused && previous && previous.runId !== activity.runId) return;
  activityRevision++;
  const sameCanvas = previous?.projectId === activity.projectId && previous.canvasId === activity.canvasId;
  const previousRun = sameCanvas ? previous : undefined;
  const retainedStates = Object.entries(previousRun?.attemptStates ?? {}).filter(([id, state]) =>
    !Object.hasOwn(activity.attemptStates, id) && workspaceDefinition.value?.nodeStates[state]?.terminal);
  const attemptTimes = { ...(previousRun?.runId === activity.runId && !activity.attemptTimes
    ? previousRun.attemptTimes : activity.attemptTimes) };
  for (const [id] of retainedStates) {
    const times = previousRun?.attemptTimes?.[id];
    if (times) attemptTimes[id] = times;
  }
  canvasActivity.value = {
    ...activity, itemLists: activity.itemLists ?? (previousRun?.runId === activity.runId ? previousRun.itemLists : undefined), attemptStates: { ...Object.fromEntries(retainedStates), ...activity.attemptStates }, attemptTimes,
  };
  if ((newResults && fromPanel) || previousRun?.runId !== activity.runId) refreshCanvasActivity();
}
function applyPanelRunActivity(activity: WorkbenchRunActivity) {
  applyRunActivity(activity, true);
}
const textPreviews = ref<Record<string, string>>({});
let previewRequest: AbortController | undefined;
let previewChanged = false;
function refreshTextPreviews() {
  const project = projectId.value, canvasId = mediaCanvasId.value;
  if (disposed || !project || !canvasId) return;
  if (previewRequest) { previewChanged = true; return; }
  const controller = new AbortController();
  previewRequest = controller;
  const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(10000)]);
  void request<{ texts: Record<string, string> }>(`/v2/projects/${project}/canvases/${canvasId}/text-previews`, { signal })
    .then(result => {
      if (!signal.aborted && project === projectId.value && canvasId === mediaCanvasId.value) textPreviews.value = result.texts;
    })
    .catch(() => {
      if (previewRequest === controller) textPreviews.value = {};
    })
    .finally(() => {
      if (previewRequest !== controller) return;
      previewRequest = undefined;
      if (previewChanged) { previewChanged = false; refreshTextPreviews(); }
    });
}
const focusedRunId = ref("");
const activeCanvasRunId = computed(() => focusedRunId.value || (canvasActivity.value?.canvasId === mediaCanvasId.value ? canvasActivity.value.runId : ""));
const flowNodes = computed(() => workspaceGraph.value?.graph.nodes.filter(node => !node.config.legacyCardId) ?? []);
const visibleFlowNodes = computed(() => flowNodes.value.filter(node => !deletingIds.value.has(node.id) && canvas.visibleCardIds.value.has(node.id)));
const flowNodesById = computed(() => new Map(flowNodes.value.map(node => [node.id, node])));
const mediaStepsByCard = computed(() => new Map((workspaceGraph.value?.graph.nodes ?? [])
  .filter(node => node.kind === "generate" && node.config.legacyCardId)
  .map(node => [String(node.config.legacyCardId), node])));
const speechStepsById = computed(() => new Map([...mediaStepsByCard.value.values()].filter(isSpeechStep).map(node => [node.id, node])));
const inputLinksByTarget = computed(() => workflowInputLinks([...flowNodes.value, ...speechStepsById.value.values()]));
/** §5.3: material links and text links are one list, keyed by the upstream node. */
const mergedInputsByTarget = computed(() => {
  const byTarget = new Map<string, ReturnType<typeof mergedInputs>>();
  const materialByTarget = inputLinksByTarget.value, textByTarget = contentRefs.value;
  for (const node of flowNodes.value) {
    const material = materialByTarget.get(node.id) ?? [];
    const text = (textByTarget.get(node.id) ?? []).map(source => ({ id: source.id, title: source.title }));
    if (!material.length && !text.length) continue;
    byTarget.set(node.id, mergedInputs({
      material, text,
      // A material link carries a declaration key; only the producer knows its path.
      pathByKey: (sourceId, key) => workflowArtifactPath(flowNodesById.value.get(sourceId), key),
    }));
  }
  return byTarget;
});
function nodeBadge(node: FlowNode) {
  return cardBadges(undefined, [], mergedInputsByTarget.value.get(node.id) ?? []);
}
const currentNodeActivity = computed(() => {
  const activity = canvasActivity.value;
  return activity?.canvasId === mediaCanvasId.value && activity.runId === activeCanvasRunId.value ? activity : undefined;
});
const nodeRunStates = computed(() => currentNodeActivity.value?.attemptStates);
const instanceRows = computed(() => {
  const byNode = new Map<string, WorkbenchInstance[]>();
  for (const row of currentNodeActivity.value?.instances ?? []) {
    if (row.instanceKey === undefined) continue;
    if (!byNode.has(row.nodeId)) byNode.set(row.nodeId, []);
    byNode.get(row.nodeId)!.push(row);
  }
  return byNode;
});
const itemWaits = computed(() => {
  const byNode = new Map<string, number[]>();
  for (const edge of workspaceGraph.value?.graph.edges ?? []) if (edge.waitForItems) {
    if (!byNode.has(edge.from)) byNode.set(edge.from, []);
    byNode.get(edge.from)!.push(edge.waitForItems);
  }
  return byNode;
});
const canRetryInstance = computed(() => ["failed", "completed_with_errors", "succeeded"].includes(currentNodeActivity.value?.state ?? ""));
const retryingInstance = ref(false);
const recheckNode = ref("");
async function retryItem(row: WorkbenchInstance) {
  const activity = currentNodeActivity.value;
  if (!activity || !activity.canvasRevision || !row.instanceKey || retryingInstance.value) return;
  const key = "rabi-workbench-item-retry:" + activity.runId + ":" + row.id;
  const id = sessionStorage.getItem(key) ?? browserUuid();
  sessionStorage.setItem(key, id);
  retryingInstance.value = true;
  try {
    const result = await request<WorkbenchRunReceipt>("/v2/projects/" + activity.projectId + "/canvases/" + activity.canvasId + "/runs", {
      method: "POST", headers: { "content-type": "application/json" }, signal: AbortSignal.timeout(15000),
      body: JSON.stringify({ id, revision: activity.canvasRevision, resumeRunId: activity.runId, nodeId: row.nodeId,
        instanceKey: row.instanceKey, attemptId: row.id }),
    });
    if (result.id !== activity.runId) throw new Error("重跑回执与父运行不符。");
    refreshCanvasActivity();
    sessionStorage.removeItem(key);
  } finally {
    retryingInstance.value = false;
  }
}
async function editRepairDraft(validatorId: string) {
  const edge = workspaceGraph.value?.graph.edges.find(edge => edge.condition === "failure" && edge.from === validatorId);
  const draft = edge && flowNodesById.value.get(edge.to);
  if (!draft) return;
  recheckNode.value = validatorId;
  await openNodeEditor(draft);
}
async function recheckRepairDraft(nodeId: string) {
  const revision = await prepareNodeRun();
  const key = "rabi-workbench-recheck:" + activeCanvasRunId.value + ":" + nodeId;
  const id = sessionStorage.getItem(key) ?? browserUuid(), project = projectId.value, canvasId = mediaCanvasId.value;
  sessionStorage.setItem(key, id);
  const result = await request<WorkbenchRunReceipt>("/v2/projects/" + project + "/canvases/" + canvasId + "/runs", {
    method: "POST", headers: { "content-type": "application/json" }, signal: AbortSignal.timeout(15000),
    body: JSON.stringify({ id, revision, nodeId, upstreamMode: "reuse" }),
  }).catch(async error => {
    const prior = await request<WorkbenchRunReceipt>("/v2/runs/" + id).catch(() => undefined);
    if (!prior) throw error;
    return prior;
  });
  if (result.id !== id || result.canvasId !== canvasId || result.projectId !== project) throw new Error("重验回执与原请求不符。");
  sessionStorage.removeItem(key);
  recheckNode.value = "";
  focusedRunId.value = result.id;
  refreshCanvasActivity();
}
const nodeRunClock = ref(0);
const nodeClockVisible = ref(true);
const isRunClockLive = (state: string) => state === "running" || state === "cancelling";
onActivated(() => { nodeClockVisible.value = true; });
onDeactivated(() => { nodeClockVisible.value = false; });
const runIsLive = computed(() => {
  const state = currentNodeActivity.value?.state;
  return !!state && !workspaceDefinition.value?.runStates?.[state]?.terminal;
});
watch(() => nodeClockVisible.value && (runIsLive.value || Object.entries(nodeRunStates.value ?? {}).some(([id, state]) =>
  isRunClockLive(state) && !!currentNodeActivity.value?.attemptTimes?.[id]?.startedAt)), (running, _previous, onCleanup) => {
  if (!running) return;
  nodeRunClock.value = Date.now();
  // event-driven-allow: local display clock; advances an elapsed-time label only, no business state.
  const timer = window.setInterval(() => { nodeRunClock.value = Date.now(); }, 1000);
  onCleanup(() => window.clearInterval(timer));
}, { immediate: true });
const nodeRunBadges = computed(() => Object.fromEntries(Object.entries(nodeRunStates.value ?? {}).map(([id, state]) => {
  const label = workspaceDefinition.value?.nodeStates[state]?.label || state;
  const live = isRunClockLive(state);
  const duration = workbenchRunDuration(currentNodeActivity.value?.attemptTimes?.[id], live, live ? nodeRunClock.value : 0);
  const outcome = state === "succeeded" || state === "failed";
  const reused = state === "succeeded" && currentNodeActivity.value?.attemptReused?.[id] === true;
  return [id, {
    text: outcome ? (reused ? `复用 ${duration ?? ""}`.trim() : duration) : live ? duration ?? label : label,
    description: `${reused ? "复用已核验结果" : label}${duration ? `，耗时 ${duration}` : ""}`,
    live,
  }];
})));
/** Running with no new output for a long time is only suspected; waiting for a person or an Agent is normal. */
const stalledNodes = computed(() => stalledAttempts(currentNodeActivity.value, id => flowNodesById.value.get(id)?.kind, nodeRunClock.value));
const runOverview = computed(() => currentNodeActivity.value
  ? summarizeActivity(currentNodeActivity.value, workspaceDefinition.value?.nodeStates, workspaceDefinition.value?.runStates, Object.keys(stalledNodes.value).length) : undefined);
const runElapsed = computed(() => {
  const createdAt = currentNodeActivity.value?.createdAt;
  return createdAt ? workbenchRunDuration({ startedAt: createdAt }, runIsLive.value, nodeRunClock.value) : undefined;
});
const nodeRunOutputs = computed(() => Object.fromEntries(Object.entries(currentNodeActivity.value?.attemptOutputs ?? {}).filter(([id, row]) =>
  (nodeRunStates.value?.[id] === "running" || nodeRunStates.value?.[id]?.startsWith("waiting_") === true) && row.text.trim()).map(([id, row]) => [id, row.text])));
const nodeRunReasons = computed(() => Object.fromEntries(Object.entries(currentNodeActivity.value?.attemptReasons ?? {}).filter(([id]) =>
  ["failed", "blocked", "interrupted", "cancelled"].includes(nodeRunStates.value?.[id] ?? "")).map(([id, reason]) => [id, describeRunReason(reason)])));
function nodeRunProgress(id: string) {
  const state = nodeRunStates.value?.[id];
  if (!state || workspaceDefinition.value?.nodeStates[state]?.terminal) return undefined;
  const progress = currentNodeActivity.value?.attemptProgress?.[id];
  if (!progress) return undefined;
  const percent = progress.total ? Math.min(100, Math.round(progress.current / progress.total * 100)) : undefined;
  const text = `${progress.label ? `${progress.label} ` : ""}${progress.current}${progress.total ? `/${progress.total}` : ""}${progress.unit ? ` ${progress.unit}` : ""}`;
  return { ...progress, percent, text };
}
/** The preview already carries the same wording for a command result; show the reason line only when it does not. */
function showRunReason(id: string) {
  const reason = nodeRunReasons.value[id];
  if (!reason) return false;
  const preview = cardPreviews.value.get(id);
  return !(preview?.mode === "text" && typeof preview.text === "string" && preview.text.includes(reason));
}
function nodeRunDetail(id: string) {
  return !!nodeRunProgress(id) || !!nodeRunOutputs.value[id] || showRunReason(id) || !!stalledNodes.value[id];
}
const mediaListSettings = ref("");
const selectedWorkflowNode = computed(() => selectedIds.value.length === 1 ? flowNodesById.value.get(selectedIds.value[0]!) ??
  (mediaListSettings.value === selectedIds.value[0] ? workspaceGraph.value?.graph.nodes.find(node => node.id === mediaListSettings.value) : undefined) : undefined);
const focusedArtifacts = shallowRef<{ nodeId: string; runId: string; rows: ReturnType<typeof workflowRunArtifacts> }>();
const focusedCliResultRef = shallowRef<{ nodeId: string; runId: string; source?: CliResultRef }>();
const selectedWorkflowNodeId = computed(() => selectedWorkflowNode.value?.id || "");
function nodeArtifactsFor(nodeId: string): PreviewArtifact[] {
  const focused = focusedArtifacts.value;
  const node = flowNodesById.value.get(nodeId);
  if (focused?.nodeId === nodeId && focused.runId === focusedRunId.value &&
    (focused.rows.length || (node?.kind === "agent" && node.config.textOutput !== true))) return focused.rows;
  return canvasArtifacts.value[nodeId] ?? [];
}
const nodeArtifacts = computed(() => nodeArtifactsFor(selectedWorkflowNodeId.value));
const nodeArtifactGroups = computed(() => {
  const auxiliaryKeys = new Set(selectedWorkflowNode.value?.requirements?.filter(row => row.auxiliary === true).map(row => row.key));
  const primary = nodeArtifacts.value.filter(artifact => !auxiliaryKeys.has(artifact.key));
  const auxiliary = nodeArtifacts.value.filter(artifact => auxiliaryKeys.has(artifact.key));
  return [
    { label: primary.some(artifact => artifact.existing) ? "产物" : "已核验产物", files: primary, open: true },
    { label: "辅助文件", files: auxiliary, open: false },
  ].filter(group => group.files.length);
});
const selectedAttemptState = computed(() => nodeRunStates.value?.[selectedWorkflowNodeId.value]);
watch([projectId, mediaCanvasId, focusedRunId, selectedWorkflowNodeId, selectedAttemptState],
  async ([selectedProject, selectedCanvas, runId, nodeId], previous, onCleanup) => {
    if (selectedProject !== previous[0] || selectedCanvas !== previous[1] || runId !== previous[2] || nodeId !== previous[3]) {
      focusedArtifacts.value = undefined;
      focusedCliResultRef.value = undefined;
    }
    if (!selectedProject || !selectedCanvas || !runId || !nodeId) return;
    const controller = new AbortController();
    onCleanup(() => controller.abort());
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(10000)]);
    try {
      const receipt = await request<WorkbenchRunReceipt>(`/v2/runs/${encodeURIComponent(runId)}`, { signal });
      if (signal.aborted) return;
      focusedArtifacts.value = {
        nodeId, runId, rows: workflowRunArtifacts(receipt, { runId, projectId: selectedProject, canvasId: selectedCanvas, nodeId }),
      };
      if (receipt.projectId === selectedProject && receipt.canvasId === selectedCanvas && receipt.id === runId) {
        const attempt = receipt.attempts[nodeId];
        const source = attempt?.nodeId === nodeId && attempt.id && attempt.startedAt && attempt.state &&
          workspaceDefinition.value?.nodeStates[attempt.state]?.terminal ? { runId, attemptId: attempt.id } : undefined;
        focusedCliResultRef.value = { nodeId, runId, source };
      }
    } catch {
      if (!controller.signal.aborted) focusedArtifacts.value = undefined;
    }
  });
const flowPositions = computed(() => Object.fromEntries(flowNodes.value.map(node => [node.id, node.layout ?? { x: 0, y: 0 }])));
const unloadedMediaCards = computed(() => draftLoaded.value ? [] : (workspaceGraph.value?.graph.nodes ?? [])
  .flatMap(node => typeof node.config.legacyCardId === "string"
    ? [{ id: node.config.legacyCardId, title: node.title, layout: node.layout ?? { x: 0, y: 0 } }] : []));
// 创作画布只突出「写东西和做素材」的节点；自动化节点默认收起，需要编排时再展开。
type CanvasNodeEntry = { kind: string; label: string; nodeKind: string; group: "creative" | "pipeline"; icon: string; config?: () => Record<string, unknown> };
const workflowCardKinds: CanvasNodeEntry[] = [
  { kind: "text", label: "文本", nodeKind: "agent", group: "creative", icon: "mdi-format-text", config: () => ({ textPrompt: "", textOutput: true }) },
  { kind: "web-search", label: "联网搜索", nodeKind: "web-search", group: "creative", icon: "mdi-web" },
  { kind: "agent", label: "Agent", nodeKind: "agent", group: "creative", icon: "mdi-robot-outline", config: () => ({ textPrompt: "", textOutput: false }) },
  { kind: "resource", label: "资源", nodeKind: "resource", group: "creative", icon: "mdi-folder-multiple-outline" },
  { kind: "command", label: "命令", nodeKind: "command", group: "pipeline", icon: "mdi-console" },
  { kind: "human", label: "人工检查", nodeKind: "human", group: "pipeline", icon: "mdi-account-check-outline" },
  { kind: "canvas", label: "子画布", nodeKind: "canvas", group: "pipeline", icon: "mdi-layers-outline" },

];
const pipelineNodeKinds = workflowCardKinds.filter(entry => entry.group === "pipeline");
const showPipelineNodes = ref(false);
const flowIcons: Record<string, string> = { command: "mdi-console", agent: "mdi-robot-outline", human: "mdi-account-check-outline", asset: "mdi-file-outline", resource: "mdi-folder-multiple-outline", generate: "mdi-creation", "web-search": "mdi-web" };
function nodeIcon(node: { kind: string; config?: Record<string, any> }) {
  if (node.kind === "agent" && node.config?.textOutput === true) return "mdi-format-text";
  return flowIcons[node.kind] || "mdi-sitemap-outline";
}
function portPosition(id: string, direction: "in" | "out") {
  if (deletingIds.value.has(id)) return;
  const point = canvas.positions.value[id];
  if (!point) return;
  return { x: point.x + 130 + (direction === "out" ? canvas.cardSize(id).width : 0), y: point.y + canvas.portOffsets(id).io };
}
/** What a drop from `from` onto `to` should create, judged from the source's own results. */
function workflowNodeForCard(id: string) {
  return flowNodesById.value.get(id) ?? mediaStepsByCard.value.get(id);
}
function mediaStep(item: CanvasItem) {
  return mediaStepsByCard.value.get(item.id);
}
const speechSupported = computed(() => !!workspaceDefinition.value?.capabilities.generate?.executionModes?.speech);
const openSpeechStep = computed(() => {
  const node = mediaStepsByCard.value.get(openPanelId.value);
  return isSpeechStep(node) ? node : undefined;
});
watch([openPanelId, () => openSpeechStep.value?.id, serviceDeviceId], ([id]) => {
  const card = canvasItems.value.find(row => row.id === id && row.kind === "audio");
  if (card) void loadAudioModels(card);
});
async function configureMediaStep(item: CanvasItem) {
  if (item.kind === "audio") {
    if (!speechSupported.value) throw new Error("当前工作台版本不支持音频工作流，请更新工作台插件。");
    if (!workspaceGraph.value?.workspaceBindingKey?.trim()) throw new Error("请先在「画布设置」中填写带输出目录的执行目录绑定。");
    if (item.audioBusy || item.audioMode === "reference" || item.asset) throw new Error("参考音频不能作为合成步骤，请另建音频生成卡。");
    const settings = speechCardSettings(item, audioDevice(item), selectedAudioModel(item));
    Object.assign(item, settings.draft, { audioError: "" });
    pendingDraft = true;
    await commitWorkflow(current => joinSpeechStep(current, item.id, item.text, settings.command));
    return;
  }
  if (item.kind !== "video" && item.kind !== "image") return;
  const command = item.kind === "image" ? imageCommand(item) : videoCommand();
  if (!command.model || ('prompt' in command && !command.prompt.trim())) throw new Error("请先选择模型并填写生成要求。");
  await saveWorkflowNodes(nodes=>{
    const current=nodes.find(node=>node.config.legacyCardId===item.id);
    if (!current) throw new Error("媒体卡片尚未保存。");
    return nodes.map(node=>node===current ? {...node,kind:"generate",config:{...node.config,command,deviceId:serviceDeviceId.value,jobId:undefined}} : node);
  });
}
function resolveEdgeKind(from: string, to: string): PortKind | undefined {
  return resolveDropEdgeKind({
    from, to,
    sourceNode: workflowNodeForCard(from),
    targetNode: workflowNodeForCard(to),
    sourceArtifacts: nodeArtifactsFor(from),
    textSourceIds: textSources.value.filter(row=>row.kind==="text").map(row => row.id),
    mediaIds: canvasItems.value.map(row => row.id),
  });
}
const edgeKindLabels: Record<PortKind, string> = { step: "控制", input: "材料", content: "文本" };
const wireTargetKind = ref<PortKind>();
const flowLinks = computed(() => {
  const graph = workspaceGraph.value;
  if (!graph) return [];
  return [
    ...graph.graph.edges.map(edge => ({ ...edge, kind: "step" as const,
      from: displayIdByNode.value.get(edge.from) ?? edge.from, to: displayIdByNode.value.get(edge.to) ?? edge.to })),
    ...(graph.mediaLinks ?? []).map(link => ({ ...link, id: JSON.stringify([link.from, link.to]), kind: "content" as const, condition: "" })),
    ...Array.from(inputLinksByTarget.value.values()).flatMap(rows => rows.map(link => ({
      ...link, from: displayIdByNode.value.get(link.from) ?? link.from, to: displayIdByNode.value.get(link.to) ?? link.to,
      id: JSON.stringify(["input", link.from, link.to]),
      kind: "input" as const,
      condition: ""
    })))
  ];
});
const wireLanes = computed(() => {
  const pairs = new Map<string, string[]>();
  for (const wire of flowLinks.value) {
    const pair = JSON.stringify([wire.from, wire.to]);
    const ids = pairs.get(pair) ?? [];
    ids.push(wire.id);
    pairs.set(pair, ids);
  }
  const lanes = new Map<string, number>();
  for (const ids of pairs.values()) {
    ids.forEach((id, index) => lanes.set(id, (index - (ids.length - 1) / 2) * 30));
  }
  return lanes;
});
type WireGeometry = { x1: number; y1: number; x2: number; y2: number; lane: number; path: string };
let visibleWireGeometry = new Map<string, WireGeometry>();
const flowWires = computed(() => {
  const view = canvas.visibleBounds.value;
  const next = new Map<string, WireGeometry>();
  const wires = flowLinks.value.flatMap(link => {
    const start = portPosition(link.from, "out"), end = portPosition(link.to, "in");
    if (!start || !end) return [];
    const bend = wireBend(start, end);
    const lane = wireLanes.value.get(link.id) ?? 0;
    if (Math.min(start.x, end.x - bend) > view.right || Math.max(start.x + bend, end.x) < view.left ||
      Math.min(start.y, end.y) + Math.min(lane, 0) > view.bottom ||
      Math.max(start.y, end.y) + Math.max(lane, 0) < view.top) return [];
    const previous = visibleWireGeometry.get(link.id);
    const geometry = previous && previous.x1 === start.x && previous.y1 === start.y && previous.x2 === end.x &&
      previous.y2 === end.y && previous.lane === lane ? previous : {
      x1: start.x, y1: start.y, x2: end.x, y2: end.y, lane,
      path: wirePath(start, end, lane),
    };
    next.set(link.id, geometry);
    return [{ ...link, ...geometry }];
  });
  visibleWireGeometry = next;
  return wires;
});
const wirePreview = computed(() => {
  const wire = workflowWire.value;
  const start = wire && portPosition(wire.from, "out");
  return start && wire ? wirePath(start, wire.point) : "";
});
const edgeLabels: Record<string, string> = { success: "前置成功后", completed: "前置结束后", failure: "未通过 · 返修" };
const wireArrowId = useId();
const hoveredEdgeId = ref("");
const hasVisibleSelectedWires = computed(() => flowWires.value.some(wire =>
  selectedIds.value.includes(wire.from) || selectedIds.value.includes(wire.to)));
function wireTitle(wire: { kind: PortKind; from: string; to: string; condition: string; artifactKeys?: string[] }) {
  const name = (id: string) => workflowNodeForCard(id)?.title || canvasItems.value.find(item => item.id === id)?.title || id;
  const label = wire.kind === "step" ? edgeLabels[wire.condition] :
    wire.kind === "input" && wire.artifactKeys?.length ? wire.artifactKeys.join("、") : edgeKindLabels[wire.kind];
  return `${name(wire.from)} → ${name(wire.to)} · ${label ?? "控制"}`;
}
function leaveEdge(event: PointerEvent, id: string) {
  if (hoveredEdgeId.value !== id) return;
  const next = event.relatedTarget;
  if (next instanceof Element && next.closest("[data-canvas-edge]")?.getAttribute("data-canvas-edge") === id) return;
  hoveredEdgeId.value = "";
}
const edgeBadges = computed(() => flowWires.value.flatMap(wire => {
  if (wire.kind !== "step") return [];
  return [{ id: wire.id, edgeId: wire.id, label: edgeLabels[wire.condition] ?? wire.condition, condition: wire.condition,
    x: (wire.x1 + wire.x2) / 2, y: (wire.y1 + wire.y2) / 2 + wire.lane * 0.75 }];
}));
async function toggleEdgeCondition(edgeId: string) {
  const current = workspaceGraph.value;
  const edge = current?.graph.edges.find(row => row.id === edgeId);
  if (!current || !edge) return;
  if (edge.condition === "failure" || edge.waitForItems) return openWorkflowPanel("settings", edgeId);
  const next = edge.condition === "completed" ? "success" : "completed";
  await commitWorkflow(graph => ({ ...graph, graph: { ...graph.graph,
    edges: graph.graph.edges.map(row => row.id === edgeId ? { ...row, condition: next } : row) } }));
}
/** Mid-point label that tells the user which edge the drop will create. */
const wireHint = computed(() => {
  const wire = workflowWire.value, kind = wireTargetKind.value;
  const start = wire && portPosition(wire.from, "out");
  if (!wire || !start || !kind) return undefined;
  return { kind, label: edgeKindLabels[kind], x: (start.x + wire.point.x) / 2, y: (start.y + wire.point.y) / 2 };
});
const textSources = computed(() => [
  ...displayedMediaItems.value,
  ...flowNodes.value.filter(node => !deletingIds.value.has(node.id) && producesWorkbenchText(node)).map(node => ({
    id: node.id, kind: "text", title: node.title || "文本", text: nodeText(node), generated: true
  }))
]);
const contentRefs = computed(() => {
  const byId = new Map(textSources.value.map(item => [item.id, item]));
  const refs = new Map<string, typeof textSources.value>();
  for (const link of workspaceGraph.value?.mediaLinks ?? []) {
    const source = byId.get(link.from);
    if (!source) continue;
    const items = refs.get(link.to) ?? [];
    items.push(source);
    refs.set(link.to, items);
  }
  return refs;
});
function linkedTextTiles(id: string): CanvasAttachment[] {
  return (contentRefs.value.get(id) ?? []).map(source => {
    const node = flowNodesById.value.get(source.id);
    const archived = node && producesWorkbenchText(node) && !node.config.manualContent && !node.textPreview?.manual
      ? canvasTextResultRefs.value[source.id] : undefined;
    return {
      key: source.id, name: source.title, kind: "text", text: source.text,
      textUrl: archived ? nodeResultFileHref(archived.runId, source.id) : undefined,
    };
  });
}
type SavedAttachment = { key:string; name:string; kind:AssetKind | "text"; assetId?:string; text?:string; projectPath?:string; parameterName?:string };
type AttachmentParameter = { name: string; type: string; value: string | number | boolean };
const attachmentParameters = computed(() => new Map(
  (workspaceGraph.value?.variables as AttachmentParameter[] | undefined ?? []).map(row => [row.name, row])));
const savedPanelAttachments = computed<SavedAttachment[]>(() => selectedWorkflowNode.value?.config.attachments ?? []);
const promptAttachments = computed(() => selectedWorkflowNode.value?.config.textOutput === true ? [
  ...[...attachmentParameters.value.keys()].map(name => ({
    key: "parameter:" + name, name, mention: attachmentMention({ parameterName: name }), parameterName: name,
  })),
  ...savedPanelAttachments.value.filter(file => !file.parameterName).map(file => ({
    key: file.key, name: file.name, mention: attachmentMention(file), kind: file.kind, attached: true,
  })),
] : undefined);
const attachedParameterNames = computed(() => new Set(savedPanelAttachments.value.map(file => file.parameterName)));
const parameterTypeLabels: Record<string, string> = { string: "文本", number: "数字", boolean: "开关", date: "日期" };
const attachmentPicker = ref<{ project: string; canvas: string; node: string }>();
const attachmentPickerTab = ref("files");
const parameterSearch = ref("");
const selectedParameters = ref<string[]>([]);
const filteredParameters = computed(() => [...attachmentParameters.value.values()].filter(row =>
  row.name.toLowerCase().includes(parameterSearch.value.trim().toLowerCase())));
function toggleAttachmentParameter(name: string, checked: boolean) {
  selectedParameters.value = checked ? [...selectedParameters.value, name] : selectedParameters.value.filter(item => item !== name);
}
const addingProjectAttachments = ref(false);
const attachmentPickerError = ref("");
function openAttachmentPicker() {
  attachmentPickerTab.value = "files";
  parameterSearch.value = "";
  selectedParameters.value = [];
  attachmentPickerError.value = "";
  attachmentPicker.value = { project: projectId.value, canvas: mediaCanvasId.value, node: parameterNodeId.value };
}
function attachProjectResources(paths: string[]) {
  return addPanelAttachments(paths, []);
}
async function addPanelAttachments(paths: string[], parameterNames: string[]) {
  const context = attachmentPicker.value;
  if (!context || addingProjectAttachments.value) return;
  addingProjectAttachments.value = true;
  attachmentPickerError.value = "";
  try {
    await nodeInspector.value?.flushNodeEdits();
    await canvasParameters.value?.flushNodeEdits();
    if (context.project !== projectId.value || context.canvas !== mediaCanvasId.value || context.node !== parameterNodeId.value)
      throw new Error("节点已切换，请重新打开附件选择。");
    const added: SavedAttachment[] = paths.map(projectPath => {
      const type = projectAttachmentType(projectPath);
      if (!type) throw new Error("所选文件类型无法用作节点附件。");
      return { key: browserUuid(), name: projectPath.split("/").at(-1)!, kind: type.kind, projectPath } satisfies SavedAttachment;
    });
    await commitWorkflow(current => {
      const node = current.graph.nodes.find(row => row.id === context.node && row.config.textOutput === true);
      if (!node) throw new Error("文本节点已不存在。");
      const attachments: SavedAttachment[] = node.config.attachments ?? [];
      const declared = new Set((current.variables as AttachmentParameter[]).map(row => row.name));
      const parameters = parameterNames.map(name => {
        if (!declared.has(name)) throw new Error(`画布参数 ${name} 已不存在，请重新选择。`);
        return { key: browserUuid(), name, kind: "text", parameterName: name } satisfies SavedAttachment;
      });
      const next = [...attachments,
        ...added.filter(file => !attachments.some(existing => existing.projectPath === file.projectPath)),
        ...parameters.filter(file => !attachments.some(existing => existing.parameterName === file.parameterName))];
      if (next.length > 24) throw new Error("每个节点最多添加 24 个附件。");
      if (next.length === attachments.length) return current;
      const config: FlowNode["config"] = { ...node.config, attachments: next };
      if (typeof config.textPrompt === "string" && parameters.length)
        config.textPrompt = replaceLegacyParameterMentions(config.textPrompt, new Set(parameterNames));
      const edited = { ...node, config };
      return { ...current, graph: { ...current.graph, nodes: current.graph.nodes.map(row => row.id === node.id ? edited : row) } };
    }, undefined, false);
    if (attachmentPicker.value === context) attachmentPicker.value = undefined;
  } catch (cause) {
    attachmentPickerError.value = cause instanceof Error ? cause.message : "无法添加附件。";
  } finally { addingProjectAttachments.value = false; }
}
type WorkflowPanelAttachment = CanvasAttachment & { material?: { from: string; artifactKey: string } };
const panelAttachmentPreview = ref<InstanceType<typeof CanvasAttachments>>();
function parameterAttachmentPreview(name: string) {
  const parameter = attachmentParameters.value.get(name);
  return {
    kind: "text" as const, parameter: true,
    text: parameter ? `默认值：${parameter.value === "" ? "（空）" : parameter.value}\n运行时使用本次运行的参数值。`
      : "此画布参数已不存在，请移除此附件后重新选择。",
  };
}
function previewPromptAttachment(item: { key: string; name: string; parameterName?: string }) {
  const attachment = item.parameterName
    ? { key: item.key, name: item.name, ...parameterAttachmentPreview(item.parameterName) }
    : workflowAttachments.value.find(file => file.key === item.key);
  if (attachment) void panelAttachmentPreview.value?.open(attachment);
}
function materialTiles(from: string, keys: readonly string[]): WorkflowPanelAttachment[] {
  const available = nodeArtifactsFor(from);
  return keys.map(artifactKey => {
    const artifact = available.find(item => item.key === artifactKey);
    const file = workflowArtifactPath(flowNodesById.value.get(from) ?? speechStepsById.value.get(from), artifactKey);
    const name = artifact?.name ?? file?.split(/[\\/]/).at(-1) ?? artifactKey;
    const preview = previewFor(artifact, managerResourceUrl);
    return {
      key: JSON.stringify([from, artifactKey]), name, material: { from, artifactKey },
      kind: preview.mode === "none" ? "file" : preview.mode,
      ...(preview.mode === "text" ? { textUrl: preview.url } : preview.mode !== "none" ? { url: preview.url } : {}),
    };
  });
}
const speechInputs = computed(() => (inputLinksByTarget.value.get(openSpeechStep.value?.id ?? "") ?? [])
  .flatMap(link => materialTiles(link.from, link.artifactKeys)));
async function removeSpeechInput(key: string) {
  const input = speechInputs.value.find(item => item.key === key)?.material;
  if (input && openSpeechStep.value) await removeWorkflowInput(input.from, openSpeechStep.value.id, input.artifactKey);
}
const workflowAttachments = computed<WorkflowPanelAttachment[]>(() => {
  const sources = new Map(linkedTextTiles(parameterNodeId.value).map(item => [item.key, item]));
  const linked = (mergedInputsByTarget.value.get(parameterNodeId.value) ?? []).flatMap<WorkflowPanelAttachment>(row => {
    const text = sources.get(row.from);
    const media = canvasItems.value.find(item => item.id === row.from);
    if (media && !row.artifactKeys.length) {
      const url = media.kind === "image" ? imageSource(media) : media.kind === "audio" ? audioSource(media) : media.kind === "video" ? canvasVideoUrl(media) : undefined;
      return [{ key: row.from, name: row.title, kind: media.kind, url, text: media.kind === "text" ? media.text : undefined }];
    }
    const materials = materialTiles(row.from, row.artifactKeys);
    return text ? [...materials, text] : materials;
  });
  return [...linked, ...savedPanelAttachments.value.map(file => {
    if (file.parameterName) return { ...file, ...parameterAttachmentPreview(file.parameterName) };
    if (file.projectPath) {
      const url = managerResourceUrl(projectResourceHref(file.projectPath));
      return { ...file, ...(file.kind === "text" ? { textUrl: url } : { url }) };
    }
    return { ...file, url: file.assetId ? managerResourceUrl("/api/video/assets/" + file.assetId) : undefined };
  })];
});
function removePanelAttachment(key: string) {
  const id = parameterNodeId.value;
  if (selectedWorkflowNode.value?.config.attachments?.some((file:SavedAttachment)=>file.key===key)) {
    void action(()=>saveWorkflowNodes(nodes=>nodes.map(node=>node.id===id ? {...node,config:{...node.config,attachments:node.config.attachments.filter((file:SavedAttachment)=>file.key!==key)}} : node)));
    return;
  }
  const material = workflowAttachments.value.find(item => item.key === key)?.material;
  if (material) {
    void action(() => removeWorkflowInput(material.from, id, material.artifactKey));
    return;
  }
  const row = mergedInputsByTarget.value.get(id)?.find(item => item.from === key);
  if (row) {
    const textLink = workspaceGraph.value?.mediaLinks?.some(link => link.from === key && link.to === id);
    void action(() => textLink ? removeContentLink(key, id) : removeMergedInputAction(row, id));
  }
}
function mediaPrompt(id: string, value: string) {
  const upstream = linkedText(textSources.value, workspaceGraph.value?.mediaLinks ?? [], id);
  return upstream ? [upstream, value.trim()].filter(Boolean).join("\n\n") : value;
}
const projectPreviewKey = ["workbench", "projects"];
const projectPreview = readWorkbenchPreview<ProjectCard[]>(projectPreviewKey);
const projects = ref<ProjectCard[]>(projectPreview ?? []);
const catalogProjectId = ref("");
const lastOpenedCanvasId = ref("");
const catalogRevision = ref(0);
const projectsLoading = ref(false);
const projectsLoaded = ref(!!projectPreview);
const projectsError = ref("");
let projectsRequest: AbortController | undefined;
const jobsById = computed(() => new Map(snapshot.value?.jobs.map(job => [job.id, job])));
const previewUnavailable = ref(new Set<string>());
function resolvePreview(preview?: CanvasPreview): CanvasCover | undefined {
  if (preview?.assetId && preview.kind) {
    return { kind: preview.kind, url: managerResourceUrl(`/api/video/assets/${encodeURIComponent(preview.assetId)}`) };
  }
  const job = preview?.jobId ? jobsById.value.get(preview.jobId) : undefined;
  if (job?.imageUrl) return { kind: "image", url: managerResourceUrl(job.imageUrl) };
  if (job?.videoUrl) return { kind: "video", url: managerResourceUrl(job.videoUrl) };
}
const projectPreviews = computed(() => new Map(projects.value.map(project => [project.id, previewUnavailable.value.has(project.id) ? undefined : resolvePreview(project.preview)])));
function failProjectPreview(id: string) { previewUnavailable.value.add(id); }
let projectsFlight: Promise<void> | undefined;
function loadProjects() {
  if (projectsFlight) return projectsFlight;
  const flight = readProjects().finally(() => { if (projectsFlight === flight) projectsFlight = undefined; });
  projectsFlight = flight;
  return flight;
}
onActivated(() => {
  if (projectHome.value && homeTab.value === "projects") void loadProjects();
});
async function readProjects() {
  const controller = new AbortController();
  projectsRequest = controller;
  const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(10000)]);
  projectsLoading.value = true;
  projectsError.value = "";
  try {
    const result = await request<{ projects: ProjectCard[] }>("/v2/projects", { signal });
    if (projectsRequest !== controller) return;
    signal.throwIfAborted();
    if (!Array.isArray(result.projects)) throw new Error("项目列表响应无效。");
    projects.value = result.projects;
    writeWorkbenchPreview(projectPreviewKey, result.projects);
    projectsLoaded.value = true;
    previewUnavailable.value.clear();
  } catch (failure) {
    if (projectsRequest !== controller || controller.signal.aborted) return;
    if (previewAccessDenied((failure as { status?: number })?.status)) {
      projects.value = [];
      projectsLoaded.value = false;
      writeWorkbenchPreview(projectPreviewKey, undefined);
    }
    projectsError.value = signal.aborted ? "项目列表加载超时。" : failure instanceof Error ? failure.message : "项目列表加载失败。";
  } finally {
    if (projectsRequest === controller) {
      projectsRequest = undefined;
      projectsLoading.value = false;
    }
  }
}
type CanvasRoute = { canvasId?: string; nodeId?: string; runId?: string; settings?: boolean; revision?: number };
const nodeInspector = ref<InstanceType<typeof WorkbenchPanel>>();
const canvasParameters = ref<InstanceType<typeof WorkbenchPanel>>();
const projectResourcesPanel = ref<InstanceType<typeof WorkbenchProjectResources>>();
const importingResources = ref(false);
function readCanvasGraph(projectId: string, canvasId: string, signal: AbortSignal) {
  return request<WorkbenchCanvas>(`/v2/projects/${encodeURIComponent(projectId)}/canvases/${encodeURIComponent(canvasId)}`, { signal });
}
const openingCanvasListId = ref("");
let canvasPreview: { project: string; id: string; at: number; controller: AbortController; graph: Promise<WorkbenchCanvas | undefined> } | undefined;
function prefetchCanvas(id: string) {
  const project = projectId.value;
  if (!project || projectHome.value || canvasOpen.value || openingCanvasListId.value) return;
  if (canvasPreview?.project === project && canvasPreview.id === id && performance.now() - canvasPreview.at < 2500) return;
  canvasPreview?.controller.abort();
  const controller = new AbortController();
  const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(5000)]);
  canvasPreview = { project, id, at: performance.now(), controller,
    graph: readCanvasGraph(project, id, signal).catch(() => undefined) };
}
async function openProject(id: string, route?: CanvasRoute) {
  await nodeInspector.value?.flushNodeEdits();
  await flushCanvasSaves();
  const url = new URL(location.href);
  if (!route && url.searchParams.get("project") === id && url.searchParams.get("view") !== "canvases") {
    route = {
      canvasId: url.searchParams.get("canvas") || undefined,
      nodeId: url.searchParams.get("node") || undefined,
      runId: url.searchParams.get("run") || undefined,
      settings: url.searchParams.get("view") === "flow",
    };
  }
  type ProjectIdentity = { defaultCanvasId: string; title: string };
  const needsDefault = !route?.canvasId && Boolean(route?.runId || route?.nodeId || route?.settings);
  const targetCanvas = route?.canvasId;
  const signal = AbortSignal.timeout(15000);
  const preview = canvasPreview;
  let target = targetCanvas
    ? preview && preview.project === id && preview.id === targetCanvas && performance.now() - preview.at < 2500
      ? preview.graph.then(graph => graph && graph.revision >= (route?.revision ?? 0) ? graph : readCanvasGraph(id, targetCanvas, signal))
      : readCanvasGraph(id, targetCanvas, signal)
    : undefined;
  void target?.catch(() => {});
  if ((targetCanvas || needsDefault) && !workspaceDefinition.value) {
    void loadWorkbenchDefinition().then(value => {
      if (!disposed) workspaceDefinition.value = value;
    }).catch(() => { /* Node definitions can be retried from canvas settings. */ });
  }
  let modern: ProjectIdentity;
  if (id === projectId.value && workbenchProjectTitle.value && !needsDefault) {
    modern = { title: workbenchProjectTitle.value, defaultCanvasId: "" };
  } else {
    const base = `/v2/projects/${encodeURIComponent(id)}`;
    const projectResponse = await fetch(`/api/workbench${base}`, { signal: AbortSignal.timeout(15000) });
    if (!projectResponse.ok && projectResponse.status !== 409) {
      if (previewAccessDenied(projectResponse.status)) {
        if (projectId.value === id) catalogPreviewTitle.value = undefined;
        writeWorkbenchPreview(projectTitleKey(id), undefined);
        writeWorkbenchPreview(workbenchCanvasListKey(id), undefined);
        projects.value = projects.value.filter(project => project.id !== id);
        writeWorkbenchPreview(projectPreviewKey, projects.value);
      }
      const body = await projectResponse.json().catch(() => null);
      throw new Error(body?.message || "项目读取失败。");
    }
    if (projectResponse.status === 409) target = undefined;
    modern = projectResponse.ok ? await projectResponse.json() : await request<ProjectIdentity>(`${base}/migrate`, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ automatic: true })
    });
  }
  const canvasId = route?.canvasId || (needsDefault ? modern.defaultCanvasId : "");
  let savedCanvas = canvasId ? await (target ?? readCanvasGraph(id, canvasId, signal)) : undefined;
  await flushCanvasSaves();
  if (savedCanvas && id === projectId.value && canvasId === mediaCanvasId.value &&
    savedCanvas.revision < Math.max(draftRevision, workspaceGraph.value?.revision ?? 0)) {
    savedCanvas = await readCanvasGraph(id, canvasId, signal);
    if (savedCanvas.revision < Math.max(draftRevision, workspaceGraph.value?.revision ?? 0)) throw new Error("画布仍在同步，请重试。");
  }
  if (disposed) return;
  mediaLoad?.abort();
  mediaLoad = undefined;
  mediaLoadError.value = "";
  if (projectId.value !== id) lastOpenedCanvasId.value = "";
  if (!canvasId) {
    catalogProjectId.value = id;
    writeWorkbenchPreview(projectTitleKey(id), modern.title);
  }
  else lastOpenedCanvasId.value = canvasId;
  projectId.value = id;
  workbenchProjectTitle.value = modern.title;
  catalogPreviewTitle.value = undefined;
  projectTitle.value = savedCanvas?.name || "未命名画布";
  projectHome.value = false;
  workflowPanel.value = undefined;
  selectedEdgeId.value = "";
  cancelPort();
  pendingInput.value = undefined;
  workspaceGraph.value = savedCanvas;
  if (savedCanvas?.graph.nodes.some(node => node.kind === "agent")) void loadWorkbenchAgentCatalog();
  mediaCanvasId.value = canvasId;
  focusedRunId.value = route?.runId || "";
  initialRunNodeIds.value = undefined;
  canvasActivity.value = undefined;
  url.searchParams.set("project", id);
  for (const key of ["canvas", "view", "run", "node"]) url.searchParams.delete(key);
  if (canvasId) url.searchParams.set("canvas", canvasId);
  if (route?.runId) url.searchParams.set("run", route.runId);
  history.replaceState(null, "", url);
  draftLoaded.value = !savedCanvas;
  if (!savedCanvas) return;
  void loadSuggestedTextModel();
  draftRevision = 0;
  mediaDraftBase = undefined;
  if (savedCanvas.mediaEditor) {
    canvasItems.value = [];
    drafts.clear();
    activeVideoId.value = "";
    selectedCanvasId.value = "";
    selectedIds.value = [];
    canvas.positions.value = { ...flowPositions.value, ...Object.fromEntries(unloadedMediaCards.value.map(card => [card.id, card.layout])) };
    await nextTick();
    // The editor arrives in the background and must not move a viewport the user
    // has already touched. Restore the saved centre now, before the first autosave.
    savedCanvasView = "";
    if (!applyArchivedCanvasView()) {
      if (flowNodes.value.length > 6) { canvas.zoom(1); canvas.center(flowNodes.value[0]!.id); }
      else if (flowNodes.value.length) canvas.fit();
      else if (unloadedMediaCards.value.length) canvas.center(unloadedMediaCards.value[0]!.id);
    }
  } else {
    await restoreCanvasDraft({ revision: savedCanvas.revision, title: savedCanvas.name, value: null });
  }
  if (route?.nodeId && flowNodes.value.some(node => node.id === route.nodeId)) {
    selectNodeForPanel(route.nodeId);
    canvas.center(route.nodeId);
  } else if (route?.runId) workflowPanel.value = "run";
  else if (route?.settings) workflowPanel.value = "settings";
  if (!draftLoaded.value) void loadCanvasMedia();
  else queueCanvasRefresh();
}
async function loadCanvasMedia() {
  const project = projectId.value, canvasId = mediaCanvasId.value;
  let graph = workspaceGraph.value;
  if (!graph || draftLoaded.value || mediaLoad) return;
  const controller = new AbortController();
  mediaLoad = controller;
  mediaLoadError.value = "";
  const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(15000)]);
  const isCurrent = () => !disposed && mediaLoad === controller && projectId.value === project && mediaCanvasId.value === canvasId;
  try {
    for (let attempt = 0; attempt < 3; attempt++) {
      const cached = recentDraft?.projectId === project && recentDraft.canvasId === canvasId
        && recentDraft.record.revision === graph.revision ? recentDraft.record : undefined;
      const record: DraftRecord<SavedCanvas> = !graph.mediaEditor ? { revision: graph.revision, title: graph.name, value: null }
        : cached ?? await readDraft<SavedCanvas>(project, canvasId, signal);
      signal.throwIfAborted();
      if (!isCurrent()) return;
      const current = workspaceGraph.value!;
      if (record.revision === current.revision) {
        if (record.value && !isSavedCanvas(record.value)) throw new Error("草稿格式无法识别，原草稿已保留。");
        recentDraft = { projectId: project, canvasId, record };
        await restoreCanvasDraft(record, true);
        if (isCurrent()) queueCanvasRefresh();
        return;
      }
      graph = record.revision < current.revision ? current : await readCanvasGraph(project, canvasId, signal);
      if (!isCurrent()) return;
      if (graph.revision > workspaceGraph.value!.revision) {
        const title = workspaceGraph.value!.name;
        applyWorkflowRecord(graph, new Map(Object.entries(canvas.positions.value)));
        if (projectTitle.value === title) projectTitle.value = graph.name;
      }
    }
    throw new Error("画布仍在同步，请重试。");
  } catch (failure) {
    if (isCurrent()) mediaLoadError.value = signal.aborted ? "媒体加载超时。"
      : failure instanceof Error ? failure.message : "媒体加载失败。";
  } finally {
    if (mediaLoad === controller) mediaLoad = undefined;
  }
}
function queueCanvasRefresh(revision = 0) {
  if (!mediaCanvasId.value || (revision && revision <= Math.min(draftRevision, workspaceGraph.value?.revision ?? 0))) return;
  requestedCanvasRevision = Math.max(requestedCanvasRevision ?? 0, revision);
  canvasRefreshEpoch++;
  refreshOpenCanvas();
}
function refreshOpenCanvas() {
  const canvasId = mediaCanvasId.value, project = projectId.value;
  const revision = requestedCanvasRevision;
  const mediaBusy = () => {
    const active = new Set(activeWorkflowLayouts());
    return deletingIds.value.size > 0 || !!draftSaveFlight || (pendingDraft && !draftFailure.value) || canvasItems.value.some(item => active.has(item.id));
  };
  if (disposed || !draftLoaded.value || !canvasId || revision === undefined || canvasRefresh) return;
  const controller = new AbortController(), epoch = canvasRefreshEpoch;
  canvasRefresh = controller;
  const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(15000)]);
  const stillOpen = () => !signal.aborted && !disposed && canvasRefresh === controller && mediaCanvasId.value === canvasId && projectId.value === project;
  void (async () => {
    const route = `/v2/projects/${encodeURIComponent(project)}/canvases/${encodeURIComponent(canvasId)}`;
    const saved = await request<WorkbenchCanvas>(route, { signal });
    const previous = workspaceGraph.value;
    if (!stillOpen()) return;
    if (saved.revision < Math.max(revision, previous?.revision ?? 0)) return;
    if (saved.revision > (previous?.revision ?? -1)) {
      applyWorkflowRecord(saved, new Map(Object.entries(canvas.positions.value)));
      if (selectedGroupId.value && !saved.graph.groups.some(group => group.id === selectedGroupId.value)) selectedGroupId.value = undefined;
      if (projectTitle.value === previous?.name || !previous) projectTitle.value = saved.name;
    }
    // Workflow feedback does not wait for a media draft or an active gesture.
    // Retry only the media refresh once the affected local editor is safe to update.
    if (mediaBusy() && saved.revision > draftRevision) return;
    const draft = saved.revision > draftRevision && !draftFailure.value
      ? saved.mediaEditor ? await readDraft<SavedCanvas>(project, canvasId, signal)
        : { revision: saved.revision, title: saved.name, value: null }
      : undefined;
    if (draft && draft.revision !== saved.revision) {
      if (!signal.aborted && draft.revision > saved.revision) queueCanvasRefresh(draft.revision);
      return;
    }
    const mediaChanged = draft && !await sameDraftValue(mediaDraftBase?.value ?? null, draft.value);
    const removePlaceholder = !mediaDraftBase?.value && canvasItems.value.length === 1 && canvasItems.value[0]?.id === "draft-1" &&
      saved.graph.nodes.some(node => !node.config.legacyCardId);
    if (!stillOpen() || (draft && mediaBusy())) return;
    if (draft && (draft.revision < draftRevision || draft.revision < (workspaceGraph.value?.revision ?? 0))) return;
    if (draft) {
      recentDraft = { projectId: project, canvasId, record: draft };
      if (mediaChanged || removePlaceholder) {
        if (draft.value && !isSavedCanvas(draft.value)) throw new Error("新版本的媒体草稿格式无法识别。");
        draftLoaded.value = false;
        await restoreCanvasDraft(draft, true);
      } else {
        draftRevision = draft.revision;
        mediaDraftBase = draft;
      }
    }
    if (canvasRefreshEpoch === epoch) requestedCanvasRevision = undefined;
  })().catch(failure => {
    if (!controller.signal.aborted && !disposed) notice.value = failure instanceof Error ? failure.message : "画布同步失败。";
  }).finally(() => {
    if (canvasRefresh !== controller) return;
    canvasRefresh = undefined;
    if (canvasRefreshEpoch !== epoch) refreshOpenCanvas();
  });
}
function commitWorkflow(editCanvas: (current: WorkbenchCanvas) => WorkbenchCanvas, editBase?: WorkbenchCanvas, needsMediaDraft = true, afterSave?: () => void) {
  const id = workspaceGraph.value?.id;
  const originProjectId = projectId.value;
  if (!id) return Promise.reject(new Error("画布尚未打开。"));
  const endpoint = `/v2/projects/${encodeURIComponent(originProjectId)}/canvases/${id}`;
  const isCurrent = () => !disposed && originProjectId === projectId.value && id === workspaceGraph.value?.id;
  const operation = Promise.resolve(graphSaveTail).then(async () => {
    await nextTick();
    if (!isCurrent()) throw new Error("当前画布已切换。");
    if (needsMediaDraft) {
      await flushMediaDraft();
      if (draftFailure.value) throw new Error(draftFailure.value);
    } else if (afterSave) {
      // A deletion can proceed after the in-flight media write settles, even when the draft needs repair.
      await draftSaveFlight;
    }
    if (!isCurrent()) throw new Error("当前画布已切换。");
    const readCurrent = () => request<WorkbenchCanvas>(endpoint, { signal: AbortSignal.timeout(15000) });
    const positionsAtSubmission = new Map(Object.entries(canvas.positions.value));
    const current = (editBase || !needsMediaDraft) && !afterSave ? workspaceGraph.value! : await readCurrent();
    if (!isCurrent()) throw new Error("当前画布已切换。");
    const base = editBase ?? current;
    const edited = editBase || !needsMediaDraft ? editCanvas(base) : undefined;
    if (edited === base && !afterSave) return current;
    const saved = edited === base ? current : editBase || !needsMediaDraft ? await request<WorkbenchCanvas>(endpoint, {
      method: "PATCH", headers: { "content-type": "application/json" },
      body: JSON.stringify({ base, edited }),
      signal: AbortSignal.timeout(15000),
    }).catch(async failure => {
      const status = (failure as { status?: number } | null)?.status;
      if (!afterSave || (status && status < 500)) throw failure;
      const latest = await readCurrent().catch(() => undefined);
      if (latest && editCanvas(latest) === latest) return latest;
      throw failure;
    }) : await retryCanvasRevision(current, readCurrent, async current => {
      const edited = editCanvas(current);
      return request<WorkbenchCanvas>(endpoint, {
        method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify(edited),
        signal: AbortSignal.timeout(15000),
      });
    });
    if (!isCurrent()) return saved;
    const knownRevision = workspaceGraph.value?.revision ?? 0;
    applyWorkflowRecord(saved, positionsAtSubmission);
    afterSave?.();
    if (saved.revision >= knownRevision && (projectTitle.value === current.name || projectTitle.value === mediaDraftBase?.title)) projectTitle.value = saved.name;
    // Graph saves preserve the media baseline only if the material and its card projection are unchanged.
    const mediaCards = (record: WorkbenchCanvas) => record.graph.nodes.filter(node => node.config.legacyCardId);
    if (draftRevision === current.revision && saved.revision <= current.revision + 1 && sameCanvasValue(current.mediaEditor, saved.mediaEditor) &&
      sameCanvasValue(mediaCards(current), mediaCards(saved))) {
      draftRevision = saved.revision;
      if (mediaDraftBase) mediaDraftBase = { ...mediaDraftBase, revision: saved.revision, title: saved.name };
    }
    queueCanvasRefresh(saved.revision);
    catalogRevision.value++;
    return saved;
  });
  const tail = operation.catch(() => {}).finally(() => {
    if (graphSaveTail !== tail) return;
    graphSaveTail = undefined;
    if (pendingDraft) void saveCanvasDraft();
    refreshOpenCanvas();
  });
  graphSaveTail = tail;
  return operation;
}
function applyWorkflowRecord(saved: WorkbenchCanvas, previousPositions: ReadonlyMap<string, NodeLayout>) {
  if (saved.revision < (workspaceGraph.value?.revision ?? 0)) return;
  const previousWorkflowIds = flowNodes.value.map(node => node.id);
  const activeLayouts = new Set(activeWorkflowLayouts());
  workspaceGraph.value = saved;
  const workflowIds = new Set(flowNodes.value.map(node => node.id));
  for (const id of previousWorkflowIds) {
    if (workflowIds.has(id)) continue;
    if (activeLayouts.has(id)) deferredWorkflowLayouts.add(id);
    else delete canvas.positions.value[id];
  }
  for (const node of flowNodes.value) {
    if (activeLayouts.has(node.id)) deferredWorkflowLayouts.add(node.id);
    else if (!unsavedWorkflowLayouts.has(node.id) && canvas.positions.value[node.id] === previousPositions.get(node.id)) {
      canvas.positions.value[node.id] = node.layout ?? { x: 0, y: 0 };
    }
  }
  // Keep the original selection on a save echo. Replacing an unchanged array used to
  // retrigger media autosave and, in turn, another canvas-saved event.
  const kept = selectedIds.value.filter(id => workflowIds.has(id) || canvasItems.value.some(item => item.id === id));
  if (kept.length !== selectedIds.value.length) selectedIds.value = kept;
}
function activeWorkflowLayouts() {
  const group = groupGesture.value;
  return [...canvas.layoutGestureIds(), ...Object.keys(group?.mode === "move" ? group.members : {})];
}
function applyDeferredWorkflowLayouts() {
  const active = new Set(activeWorkflowLayouts());
  for (const id of deferredWorkflowLayouts) {
    if (active.has(id) || unsavedWorkflowLayouts.has(id)) continue;
    const node = flowNodesById.value.get(id);
    if (node) canvas.positions.value[id] = node.layout ?? { x: 0, y: 0 };
    else delete canvas.positions.value[id];
    deferredWorkflowLayouts.delete(id);
  }
}
function saveWorkflowNodes(editNodes: (nodes: FlowNode[]) => FlowNode[]) {
  return commitWorkflow(current => ({ ...current, graph: { ...current.graph, nodes: editNodes(current.graph.nodes) } }));
}
let nodeSaveTail: Promise<unknown> | undefined;
async function waitForNodeSave() { return nodeSaveTail; }
function saveInspectorDraft(edited: WorkbenchCanvas, nodeId: string | undefined, originProjectId: string, base: WorkbenchCanvas) {
  const save = () => commitWorkflow(current => {
    if (originProjectId !== projectId.value || edited.id !== current.id) throw new Error("当前画布已切换。");
    return edited;
  }, base, !sameCanvasValue(base.mediaLinks, edited.mediaLinks));
  if (!nodeId) return save();
  const operation = Promise.resolve(nodeSaveTail).then(save);
  const tail = operation.catch(() => {}).finally(() => { if (nodeSaveTail === tail) nodeSaveTail = undefined; });
  nodeSaveTail = tail;
  return operation;
}
async function flushCanvasSaves() {
  await nextTick();
  await canvasParameters.value?.flushNodeEdits();
  await waitForNodeSave();
  await saveCanvasView();
  do {
    await workflowLayoutFlight;
    await graphSaveTail;
    await saveCanvasDraft();
    if (draftFailure.value) throw new Error(draftFailure.value);
    if (layoutSaveFailure.value) throw new Error(layoutSaveFailure.value);
    await saveCanvasView();
  } while (workflowLayoutFlight || graphSaveTail);
}
async function prepareNodeRun() {
  await nodeInspector.value?.flushNodeEdits();
  await flushCanvasSaves();
  if (!workspaceGraph.value) throw new Error("画布尚未打开。");
  return Math.max(draftRevision, workspaceGraph.value.revision);
}
async function saveNodeResult(nodeId: string, textPreview: TextPreview, startedFrom: { text?: string } | undefined) {
  return commitWorkflow(current => {
    const node = current.graph.nodes.find(node => node.id === nodeId);
    if (!node || node.textPreview?.attemptId === textPreview.attemptId ||
      (node.config.textOutput === true && (!startedFrom || node.config.text !== startedFrom.text))) return current;
    const updated = { ...node, config: node.config.textOutput === true ? { ...node.config, text: textPreview.text } : node.config, textPreview };
    return { ...current, graph: { ...current.graph, nodes: current.graph.nodes.map(row => row.id === nodeId ? updated : row) } };
  }, undefined, false);
}
function nodeText(node: FlowNode) {
  const generated = node.textPreview?.manual ? undefined : textPreviews.value[node.id];
  if (generated !== undefined) return generated;
  return typeof node.config.text === "string" ? node.config.text : (node.textPreview?.text || "");
}
/** §5.2: the toolbar is its own canvas layer above the card, never a second in-card path. */
const TOOLBAR_TEXT_STEPS = [12, 14, 16, 20, 24, 30] as const;
const toolbarTextSize = ref<Record<string, number>>({});
function textSize(nodeId: string) { return toolbarTextSize.value[nodeId] ?? 16; }
function stepTextSize(node: FlowNode, direction: -1 | 1) {
  const current = textSize(node.id);
  const index = TOOLBAR_TEXT_STEPS.findIndex(size => size >= current);
  const from = index < 0 ? TOOLBAR_TEXT_STEPS.length - 1 : index;
  const next = TOOLBAR_TEXT_STEPS[Math.max(0, Math.min(TOOLBAR_TEXT_STEPS.length - 1, from + direction))];
  toolbarTextSize.value = { ...toolbarTextSize.value, [node.id]: next ?? 16 };
}
function nodeResultFileHref(runId: string, nodeId: string, cli = false) {
  const endpoint = cli ? "cli-result-file" : "node-result-file";
  return managerResourceUrl(`/api/workbench/v2/runs/${encodeURIComponent(runId)}/${endpoint}?node=${encodeURIComponent(nodeId)}`);
}
/** Prefer the selected verified file, then the result kept with the original run. */
async function downloadNodeContent(node: FlowNode) {
  const choice = selectedOutputByNode.value.get(node.id);
  if (choice?.artifact) {
    const anchor = document.createElement("a");
    anchor.href = managerResourceUrl(choice.artifact.href);
    anchor.download = choice.artifact.name;
    anchor.click();
    return;
  }
  const textResult = node.textPreview?.manual ? undefined : canvasTextResultRefs.value[node.id];
  const cliResult = node.textPreview?.manual ? undefined : cliResultFor(node.id);
  const file = textResult ? nodeResultFileHref(textResult.runId, node.id) :
    cliResult?.result?.fileAvailable ? nodeResultFileHref(cliResult.runId, node.id, true) : undefined;
  if (file) {
    const anchor = document.createElement("a");
    anchor.href = file;
    anchor.download = `${(node.title || node.id).replace(/[\\/:*?"<>|]/g, "_")}.txt`;
    anchor.click();
    return;
  }
  if (choice) {
    notice.value = "产物尚未生成。";
    return;
  }
  const text = nodeText(node);
  if (text.trim()) {
    try {
      const blob = new Blob([text], { type: "text/plain;charset=utf-8" });
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = `${(node.title || node.id).replace(/[\\/:*?"<>|]/g, "_")}.txt`;
      anchor.click();
      URL.revokeObjectURL(url);
      return;
    } catch { /* fall through to the notice below */ }
  }
  notice.value = "这个节点还没有可下载的内容。";
}
function projectResourceHref(path: string) {
  return `/api/workbench/v2/projects/${encodeURIComponent(projectId.value)}/resources/content?${new URLSearchParams({ path })}`;
}
function nodePreviewTabs(node: FlowNode): NodeEditorTab[] {
  const artifacts = node.kind === "resource"
    ? projectResourceRefs(node).map(({ path }): PreviewArtifact => ({
        id: `resource:${path}`, path, name: path.split("/").at(-1) || path, href: projectResourceHref(path),
      }))
    : nodeArtifactsFor(node.id);
  const tabs: NodeEditorTab[] = artifactPreviewChoices(artifacts, (node.requirements ?? []).filter(row => !row.auxiliary))
    .map(choice => ({ ...choice, kind: "file" }));
  const cli = isCliNode(node);
  if (!tabs.some(tab => tab.artifact) && (!cli || (node.config.textOutput === true && nodeText(node))) && node.kind !== "resource") {
    tabs.unshift({ id: "node-text", kind: "text", name: node.title || node.id, path: "", icon: "" });
  }
  if (cli) tabs.push({ id: "cli-result", kind: "cli", name: "执行结果", path: "", icon: "" });
  if (!tabs.length) tabs.push({ id: "empty", kind: "empty", name: node.title || node.id, path: "", icon: "" });
  return tabs;
}
async function selectNodePreview(tabId: unknown) {
  const node = nodeEditorNode.value;
  const tab = nodeEditorTabs.value.find(row => row.id === tabId);
  if (!node || !tab || (busy.value && nodeEditorTabId.value) || nodeHistoryPending.value) return;
  if (nodeEditorTabId.value === tab.id && !nodeEditorError.value) {
    nodeHistoryPreview.value = undefined;
    return;
  }
  if (nodeEditorDraft.value !== nodeEditorSavedText.value) {
    nodeEditorError.value = "正文有未保存的修改。请先保存，再切换产物。";
    return;
  }
  nodeEditorRead?.abort();
  const controller = new AbortController();
  nodeEditorRead = controller;
  nodeEditorTabId.value = tab.id;
  nodeHistoryPreview.value = undefined;
  nodeEditorArtifact.value = undefined;
  nodeEditorVersionId.value = undefined;
  nodeEditorDraft.value = nodeEditorSavedText.value = "";
  nodeEditorTextLoaded.value = nodeEditorLoading.value = nodeEditorFileFailed.value = false;
  nodeEditorError.value = "";
  const artifact = tab.artifact;
  if (artifact && nodeArtifactsFor(node.id).some(row => row.id === artifact.id)) {
    const output = outputChoicesByNode.value.get(node.id)?.find(row => row.id === tab.id);
    if (output) selectOutput(node.id, output);
  }
  const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(15000)]);
  try {
    let draft: string;
    if (tab.kind === "text") {
      const runText = node.textPreview?.manual ? undefined : canvasTextResultRefs.value[node.id];
      nodeEditorVersionId.value = runText?.versionId ?? node.textPreview?.attemptId;
      nodeEditorLoading.value = !!runText;
      draft = runText ? await readFullArtifactText(nodeResultFileHref(runText.runId, node.id), signal) : nodeText(node);
    } else if (artifact && nodeEditorFile.value?.mode === "text") {
      nodeEditorLoading.value = true;
      const { textRoute, key } = artifact;
      const loaded = textRoute && key
        ? await request<EditableArtifactText>(textRoute, { signal }).catch(() => undefined)
        : undefined;
      if (loaded && textRoute && key) {
        if (controller.signal.aborted) return;
        draft = loaded.text;
        nodeEditorArtifact.value = { id: artifact.id, name: artifact.name, key, route: textRoute, revision: loaded.revision };
      } else {
        draft = await readFullArtifactText(nodeEditorFile.value.url, signal);
      }
    } else return;
    if (controller.signal.aborted) return;
    nodeEditorDraft.value = nodeEditorSavedText.value = draft;
    nodeEditorTextLoaded.value = true;
  } catch (error) {
    if (!controller.signal.aborted) nodeEditorError.value = error instanceof Error ? error.message : "无法读取正文。";
  } finally {
    if (nodeEditorRead === controller) {
      nodeEditorRead = undefined;
      nodeEditorLoading.value = false;
    }
  }
}
async function openNodeEditor(node: FlowNode) {
  if (nodeEditorId.value) return;
  if (node.kind === "web-search") { selectNodeForPanel(node.id); return; }
  const base = workspaceGraph.value;
  if (!base) return;
  closeNodeEditor();
  nodeEditorBase = cloneJson(base);
  nodeEditorDraft.value = nodeEditorSavedText.value = "";
  const tabs = nodePreviewTabs(node);
  const selected = selectedOutputByNode.value.get(node.id);
  const preferred = tabs.find(tab => tab.id === selected?.id ||
    (node.kind === "resource" && tab.path === selected?.path));
  nodeEditorTabs.value = tabs;
  selectNodeForPanel(node.id);
  nodeEditorId.value = node.id;
  const load = selectNodePreview((preferred ?? tabs.find(tab => tab.kind !== "file" || tab.artifact) ?? tabs[0])?.id);
  void loadNodeHistory();
  await nextTick();
  viewport.value?.querySelector<HTMLElement>('.canvas-editor [role="tab"][aria-selected="true"]')?.focus();
  await load;
}
/**
 * The toolbar sits in the workspace layer (outside the zoomed world), so it has to
 * project world coordinates the same way `.canvas-world` does: world * scale + offset.
 */
const toolbarNode = computed(() => {
  const node = selectedWorkflowNode.value;
  if (!node) return;
  if (node.id === openPanelId.value || hasExplicitOutputSelection(node.id)) return node;
});
const toolbarStyle = computed(() => {
  const node = toolbarNode.value, point = node ? canvas.positions.value[node.id] : undefined;
  if (!node || !point) return { left: "0px", top: "0px", display: "none" };
  const scale = canvas.scale.value, offset = canvas.offset.value;
  const card = canvas.cardRect(node.id)!;
  return { left: `${offset.x + (card.x + card.width / 2) * scale}px`, top: `${offset.y + point.y * scale - 44}px` };
});
async function importProjectResources(paths: string[]) {
  if (!paths.length || importingResources.value) return;
  const panel = projectResourcesPanel.value;
  importingResources.value = true;
  try {
    await addWorkflowCard("resource", paths);
    panel?.clearSelection();
  } finally {
    importingResources.value = false;
  }
}
async function addWorkflowCard(entry: string, resourcePaths?: string[]) {
  const preset = workflowCardKinds.find(row => row.kind === entry);
  const position = contextMenu.value?.world;
  contextMenu.value = undefined;
  if (!preset) throw new Error("无法读取节点类型。");
  const current = workspaceGraph.value;
  if (!current) throw new Error("无法读取节点类型。");
  const baseConfig = preset.config ? preset.config() : initialFlowNodeConfig(preset.nodeKind);
  const config = preset.kind === "text" ? await newTextNodeConfig(baseConfig)
    : preset.kind === "agent" ? agentNodeConfig(baseConfig, agentDefault("agent"))
    : resourcePaths ? { ...baseConfig, paths: resourcePaths } : baseConfig;
  if (disposed || workspaceGraph.value?.id !== current.id) return;
  const id = browserUuid();
  canvas.add(id);
  try {
    const layout = position ?? canvas.positions.value[id];
    const count = flowNodes.value.filter(node => (node.title || "").replace(/\s+\d+$/, "") === preset.label).length + 1;
    const node = { id, kind: preset.nodeKind, title: `${preset.label} ${count}`, config, layout, enabled: true };
    await commitWorkflow(current => ({
      ...current, graph: { ...current.graph, nodes: [...current.graph.nodes, node] },
    }), undefined, false);
    if (layout) canvas.positions.value[id] = layout;
    selectedIds.value = [id];
    canvas.center(id);
  } catch (failure) {
    delete canvas.positions.value[id];
    throw failure;
  }
}
function workflowPointerDown(event: PointerEvent, node: FlowNode) {
  if (busy.value || uploading.value) return;
  nodePointerDown(event, node.id, () => { selectedIds.value = [node.id]; });
}
function beginPort(event: PointerEvent, id: string) {
  if (event.isPrimary === false || event.button !== 0 || busy.value || uploading.value || canPan.value || !workspaceGraph.value) return;
  const point = portPosition(id, "out");
  if (!point) return;
  event.preventDefault();
  pendingInput.value = undefined;
  wireTargetKind.value = undefined;
  workflowWire.value = { from: id, point, pointer: event.pointerId };
  viewport.value?.setPointerCapture(event.pointerId);
}
function armPortFromKeyboard(event: MouseEvent, id: string) {
  if (event.detail || busy.value || uploading.value || canPan.value || !workspaceGraph.value) return;
  const point = portPosition(id, "out");
  if (!point) return;
  const previous = workflowWire.value;
  cancelPort();
  pendingInput.value = undefined;
  if (previous?.from !== id) workflowWire.value = { from: id, point };
}
function cancelPort() {
  const pointer = workflowWire.value?.pointer;
  workflowWire.value = undefined;
  wireTargetKind.value = undefined;
  if (pointer !== undefined && viewport.value?.hasPointerCapture(pointer)) viewport.value.releasePointerCapture(pointer);
}
/** The parameter panel is its own canvas layer, so selecting a card never changes its size. */
const parameterNodeId = computed(() => selectedWorkflowNode.value?.id ?? "");
const PANEL_WIDTH = 420;
const PANEL_MARGIN = 12;
const PANEL_MIN_HEIGHT = 180;
/**
 * The panel is a direct child of `.video-workspace`, so `left`/`top` are relative
 * to that box. `canvas.viewportSize` already tracks it, which beats probing the
 * DOM. Project the card through the pan/zoom transform, place the panel below it,
 * flip above when the bottom would overflow, and clamp on both axes.
 */
const parameterPanelStyle = computed(() => floatingPanelStyle(selectedWorkflowNode.value?.config.legacyCardId || parameterNodeId.value));
function floatingPanelStyle(id: string, preferredWidth = PANEL_WIDTH) {
  const point = id ? canvas.positions.value[id] : undefined;
  if (!id || !point) return { display: "none" };
  const { x: viewportWidth, y: viewportHeight } = canvas.viewportSize.value;
  const width = Math.min(preferredWidth, viewportWidth - PANEL_MARGIN * 2);
  const availableHeight = viewportHeight - PANEL_MARGIN * 2;
  if (width <= 0 || availableHeight <= 0) return { display: "none" };

  const scale = canvas.scale.value, offset = canvas.offset.value;
  const card = canvas.cardRect(id)!;
  const centerX = offset.x + (card.x + card.width / 2) * scale;
  const below = offset.y + (card.y + card.height) * scale + 10;
  const above = offset.y + point.y * scale - (toolbarNode.value?.id === id ? 54 : 10);
  const bottomSpace = viewportHeight - PANEL_MARGIN - below;
  const topSpace = above - PANEL_MARGIN;
  const left = Math.max(PANEL_MARGIN, Math.min(centerX - width / 2, viewportWidth - PANEL_MARGIN - width));
  if (Math.max(bottomSpace, topSpace) < PANEL_MIN_HEIGHT) {
    const cardLeft = offset.x + card.x * scale;
    const right = cardLeft + card.width * scale + 10;
    const side = right + width <= viewportWidth - PANEL_MARGIN ? right : cardLeft - width - 10;
    if (side >= PANEL_MARGIN && side + width <= viewportWidth - PANEL_MARGIN) {
      return { left: `${Math.round(side)}px`, top: `${PANEL_MARGIN}px`, width: `${width}px`, maxHeight: `${availableHeight}px` };
    }
  }
  const horizontal = { left: `${Math.round(left)}px`, width: `${width}px` };
  // A card can fill the entire viewport at high zoom. Keep its controls reachable at the edge.
  if (Math.max(bottomSpace, topSpace) <= 0) {
    return { ...horizontal, bottom: `${PANEL_MARGIN}px`, top: "auto", maxHeight: `${Math.min(PANEL_MIN_HEIGHT, availableHeight)}px` };
  }
  if (bottomSpace >= PANEL_MIN_HEIGHT || bottomSpace >= topSpace) {
    const top = Math.max(PANEL_MARGIN, below);
    return { ...horizontal, top: `${top}px`, maxHeight: `${Math.max(0, viewportHeight - PANEL_MARGIN - top)}px` };
  }
  const bottom = Math.max(PANEL_MARGIN, viewportHeight - above);
  return { ...horizontal, bottom: `${bottom}px`, top: "auto", maxHeight: `${Math.max(0, viewportHeight - PANEL_MARGIN - bottom)}px` };
}
function closeCanvasOverlays() {
  cancelPort();
  pendingInput.value = undefined;
  showLibrary.value = false;
  contextMenu.value = undefined;
  openPopover.value = "";
  selectedIds.value = [];
}
/** Input badges reveal the parameter panel with the node's input list. */
function selectNodeForPanel(id: string) {
  selectedIds.value = [id];
  openPanelId.value = id;
  contextMenu.value = undefined;
}
/** Preview which edge the current pointer position would create. */
function trackWireTarget(event: PointerEvent) {
  const wire = workflowWire.value;
  if (!wire) return;
  const hit = document.elementFromPoint(event.clientX, event.clientY)?.closest<HTMLElement>("[data-card-port]");
  const target = hit?.dataset.cardId;
  wireTargetKind.value = target && target !== wire.from
    ? (event.altKey ? "step" : resolveEdgeKind(wire.from, target))
    : undefined;
  if (target && wireTargetKind.value) return portPosition(target, "in");
}
function applyWorkspacePointer(event: PointerEvent) {
  if (!workflowWire.value) { canvas.move(event); return; }
  if (workflowWire.value.pointer !== undefined && workflowWire.value.pointer !== event.pointerId) return;
  const bounds = viewport.value?.getBoundingClientRect();
  const target = trackWireTarget(event);
  if (bounds) workflowWire.value.point = target ?? canvas.world({ x: event.clientX - bounds.left, y: event.clientY - bounds.top });
}
// 节点复制粘贴：Ctrl+C 记录选中节点快照，Ctrl+V 以新 id 复原；媒体卡片留在本页，工作流节点随画布保存。
let canvasClipboard: CanvasClipboard | undefined;
let canvasPasteRound = 0;
let pointerWorldPoint: Point | undefined;
let pointerFrame: number | undefined;
let pendingPointer: PointerEvent | undefined;
function finishPointerFrame(pointerId?: number, apply = false) {
  if (pointerId !== undefined && pendingPointer?.pointerId !== pointerId) return;
  if (pointerFrame !== undefined) cancelAnimationFrame(pointerFrame);
  const event = pendingPointer;
  pointerFrame = undefined;
  pendingPointer = undefined;
  if (apply && event) applyWorkspacePointer(event);
}
function moveWorkspacePointer(event: PointerEvent) {
  const bounds = viewport.value?.getBoundingClientRect();
  if (bounds) pointerWorldPoint = canvas.world({ x: event.clientX - bounds.left, y: event.clientY - bounds.top });
  const wire = workflowWire.value;
  if (!wire && !canvas.moving(event.pointerId)) {
    // Capture the pointer as soon as it crosses the drag threshold, before the next frame.
    canvas.move(event);
    return;
  }
  if (wire?.pointer !== undefined && wire.pointer !== event.pointerId) return;
  pendingPointer = event;
  pointerFrame ??= requestAnimationFrame(() => finishPointerFrame(undefined, true));
}
async function connectPort(target: string, forced?: PortKind) {
  const wire = workflowWire.value;
  if (!wire || wire.from === target) return;
  const kind = forced ?? resolveEdgeKind(wire.from, target);
  cancelPort();
  if (!kind) return;
  const source = workflowNodeForCard(wire.from), destination = workflowNodeForCard(target);
  const speech = isSpeechStep(destination);
  if (speech && kind !== "step" && (destination?.inputs?.length || contentRefs.value.get(target)?.length)) {
    throw new Error("音频工作流只接受一路配音稿，请先移除已有附件。");
  }
  if (kind === "input" || speech && kind === "content") {
    const from = source?.id ?? wire.from;
    const artifacts = nodeArtifactsFor(from);
    const keys = workflowArtifactKeys(source, artifacts).filter(key => {
      if (!speech) return true;
      const path = workflowArtifactPath(source, key) ?? artifacts.find(row => row.key === key)?.path;
      return path && /\.(?:json|txt)$/i.test(path);
    });
    if (keys.length) {
      selectNodeForPanel(target);
      const input = { from, to: destination?.id ?? target, keys, allowText: kind === "content" };
      if (keys.length === 1 && !input.allowText) await linkWorkflowInput(input, keys[0]!);
      else pendingInput.value = input;
      return;
    }
    if (kind === "input") {
      if (speech) throw new Error("请连接配音稿的 TXT 或 JSON 文件。");
      return;
    }
  }
  if (kind === "content") return linkContent(wire.from, target);
  const definition = workspaceDefinition.value;
  if (!definition) return;
  await commitWorkflow(current => {
    const edge = connectGraph(current.graph, definition, { id: browserUuid(), from: workflowNodeForCard(wire.from)?.id ?? wire.from, to: workflowNodeForCard(target)?.id ?? target, fromPort: "control", toPort: "control", condition: "success" });
    return { ...current, graph: { ...current.graph, edges: [...current.graph.edges, edge] } };
  });
}
async function linkContent(from: string, to: string) {
  if (canvasItems.value.length) pendingDraft = true;
  await commitWorkflow(current => ({ ...current, mediaLinks: [...(current.mediaLinks ?? []), { from, to }] }));
  pendingInput.value = undefined;
}
async function confirmPendingInput(key?: string) {
  const input = pendingInput.value;
  if (!input) return;
  if (key !== undefined) await linkWorkflowInput(input, key);
  else if (input.allowText) await linkContent(input.from, displayIdByNode.value.get(input.to) ?? input.to);
}
async function linkWorkflowInput(input: { from: string; to: string }, artifactKey: string) {
  const definition = workspaceDefinition.value;
  if (!definition) return;
  const artifacts = nodeArtifactsFor(input.from);
  const speech = speechStepsById.value.get(input.to);
  if (speech && canvasItems.value.find(item => item.id === speech.config.legacyCardId)?.text.trim()) {
    throw new Error("使用上游配音稿文件时，请先清空音频卡中的合成文字。");
  }
  await commitWorkflow(current => ({ ...current, graph: connectWorkflowInput(current.graph, definition, input.from, input.to, artifactKey, artifacts) }));
  pendingInput.value = undefined;
}
async function removeWorkflowInput(from: string, to: string, artifactKey?: string) {
  await saveWorkflowNodes(nodes => nodes.map(node => node.id === to ? {
    ...node, inputs: node.inputs?.filter(input => input.producerNodeId !== from ||
      (artifactKey !== undefined && input.artifactKey !== artifactKey))
  } : node));
}
async function removeContentLink(from: string, to: string) {
  await commitWorkflow(current => ({ ...current, mediaLinks: current.mediaLinks?.filter(link => link.from !== from || link.to !== to) }));
}
/** One merged row can carry both a material link and a text link to the same source. */
async function removeMergedInput(row: MergedInput, target: string) {
  if (row.kind === "material" || row.artifactKeys.length) await removeWorkflowInput(row.from, target);
  if (row.kind === "text") await removeContentLink(row.from, target);
}
function selectWire(wire: { id: string; kind: PortKind; from: string; to: string }) {
  if (wire.kind === "step" && !busy.value) openWorkflowPanel("settings", wire.id);
  else selectNodeForPanel(wire.to);
}
/** Reveal the selected card instead of centering it behind the modal. The run URL is retained. */
async function focusRunNode(nodeId: string) {
  const displayId = displayIdByNode.value.get(nodeId);
  if (!displayId) return;
  if (workflowPanel.value === 'run') closeWorkflowPanel();
  selectedIds.value = [displayId];
  canvas.center(displayId);
}
/** §2.2: preview the chosen output inside the card; text is fetched from the run endpoint. */
const previewTexts = shallowRef<Record<string, ReturnType<typeof previewText> | null>>({});
const failedArtifactPreviews = shallowRef<Set<string>>(new Set());
const outputSelection = shallowRef<Record<string, string>>({});
const outputChoicesByNode = computed(() => new Map(visibleFlowNodes.value.map(node => [
  node.id, artifactPreviewChoices(nodeArtifactsFor(node.id), node.requirements ?? []),
])));
const selectedOutputByNode = computed(() => new Map([...outputChoicesByNode.value].flatMap(([nodeId, choices]) => {
  const selected = choices.find(choice => choice.id === outputSelection.value[nodeId]);
  const source = isCliNode(flowNodesById.value.get(nodeId)) ? cliSourceFor(nodeId) : undefined;
  const choice = selected ?? (source
    ? choices.find(choice => choice.artifact?.sourceRunId === source.runId && artifactCanPreview(choice.artifact))
      ?? choices.find(choice => choice.artifact?.existing && artifactCanPreview(choice.artifact))
    : selectedArtifactPreview(choices));
  return choice ? [[nodeId, choice] as const] : [];
})));
function artifactCanPreview(artifact: PreviewArtifact) {
  return artifactKind(artifact.path) !== "other" && !failedArtifactPreviews.value.has(artifact.id) &&
    previewTexts.value[artifact.id] !== null;
}
function markArtifactPreviewFailed(nodeId: string) {
  const artifact = selectedOutputByNode.value.get(nodeId)?.artifact;
  if (artifact && !failedArtifactPreviews.value.has(artifact.id)) {
    failedArtifactPreviews.value = new Set([...failedArtifactPreviews.value, artifact.id]);
  }
}
function selectOutput(nodeId: string, choice: ArtifactPreviewChoice) {
  outputSelection.value = { ...outputSelection.value, [nodeId]: choice.id };
  const artifact = choice.artifact;
  if (artifact && failedArtifactPreviews.value.has(artifact.id)) {
    const failed = new Set(failedArtifactPreviews.value);
    failed.delete(artifact.id);
    failedArtifactPreviews.value = failed;
  }
  if (artifact && previewTexts.value[artifact.id] === null) {
    const texts = { ...previewTexts.value };
    delete texts[artifact.id];
    previewTexts.value = texts;
  }
  if (selectedWorkflowNodeId.value !== nodeId) selectedIds.value = [nodeId];
  contextMenu.value = undefined;
}
function hasExplicitOutputSelection(nodeId: string) {
  const selectedId = outputSelection.value[nodeId];
  return !!selectedId && selectedOutputByNode.value.get(nodeId)?.id === selectedId;
}
const cardPrimaryArtifacts = computed(() => [...selectedOutputByNode.value].flatMap(([nodeId, { artifact }]) =>
  artifact ? [{ nodeId, first: artifact }] : []));
function cliSourceFor(nodeId: string) {
  const focused = focusedCliResultRef.value;
  if (focused && focused.nodeId === nodeId && focused.runId === focusedRunId.value) return focused.source;
  return canvasCliResultRefs.value[nodeId];
}
function cliResultFor(nodeId: string) {
  const source = cliSourceFor(nodeId);
  if (!source) return undefined;
  const run = cliResultsByRun.value[source.runId];
  const result = run?.[nodeId];
  return { runId: source.runId, result: result?.attemptId === source.attemptId ? result : undefined, loading: run === undefined };
}
const selectedCliResult = computed(() => cliResultFor(parameterNodeId.value));
const previewCliResult = computed(() => nodeEditorTab.value?.kind === "cli" ? cliResultFor(nodeEditorId.value) : undefined);
const visibleCliSources = computed(() => {
  const known = new Map(cardPrimaryArtifacts.value.map(row => [row.nodeId, row.first]));
  return visibleFlowNodes.value.filter(isCliNode).flatMap(node => {
    const source = cliSourceFor(node.id);
    if (!source) return [];
    const artifact = known.get(node.id);
    if (node.id !== selectedWorkflowNodeId.value && node.id !== nodeEditorId.value && artifact && artifactCanPreview(artifact)) return [];
    return [{ nodeId: node.id, ...source }];
  });
});
watch(() => JSON.stringify(visibleCliSources.value), async (_value, _previous, onCleanup) => {
  const controller = new AbortController();
  onCleanup(() => controller.abort());
  const runIds = [...new Set(visibleCliSources.value.filter(source => {
    const cached = cliResultsByRun.value[source.runId];
    return cached === undefined || (cached !== null && cached[source.nodeId]?.attemptId !== source.attemptId);
  }).map(source => source.runId))];
  for (let offset = 0; offset < runIds.length && !controller.signal.aborted; offset += 4) {
    await Promise.all(runIds.slice(offset, offset + 4).map(async runId => {
      let result: Record<string, CliResult> | null = null;
      try {
        const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(10000)]);
        result = (await request<{ results: Record<string, CliResult> }>(`/v2/runs/${encodeURIComponent(runId)}/cli-results`, { signal })).results;
      } catch { /* Keep a missing read distinct from a command with no stdout or stderr. */ }
      if (!controller.signal.aborted) cliResultsByRun.value = { ...cliResultsByRun.value, [runId]: result };
    }));
  }
}, { immediate: true });
function cliResultHeading(result: CliResult) {
  const state = workspaceDefinition.value?.nodeStates[result.state]?.label || result.state;
  return `执行结果 · ${state}${result.exitCode === undefined ? "" : ` · 退出码 ${result.exitCode}`}`;
}
function cliResultBody(result: CliResult) {
  return [result.error, ...result.lines.map(line =>
    line.stream === "stderr" ? `[stderr] ${line.text}` : line.text), result.output].filter(Boolean).join("\n") ||
    (result.logAvailable ? "未输出内容。" : "原执行未保留可读取的输出。");
}
const cardPreviews = computed(() => {
  const rows = new Map<string, { mode: string; url?: string; reason?: string; text?: string; truncated?: boolean }>();
  for (const [nodeId, choice] of selectedOutputByNode.value) {
    if (!choice.artifact) rows.set(nodeId, { mode:"waiting", reason:`${choice.name} 尚未生成。` });
  }
  for (const { nodeId, first } of cardPrimaryArtifacts.value) {
    if (failedArtifactPreviews.value.has(first.id)) {
      rows.set(nodeId, { mode:"none", reason:"产物无法预览，可查看原运行记录。" });
      continue;
    }
    const preview = previewFor(first, managerResourceUrl);
    if (preview.mode === "text") {
      const body = previewTexts.value[first.id];
      if (body === undefined) rows.set(nodeId, { mode:"loading", reason:"正在读取产物…" });
      else if (body === null) rows.set(nodeId, { mode:"none", reason:"产物无法预览，可查看原运行记录。" });
      else rows.set(nodeId, { mode:"text", ...body });
    } else rows.set(nodeId, preview);
  }
  for (const node of visibleFlowNodes.value.filter(isCliNode)) {
    const artifact = rows.get(node.id);
    if (artifact && artifact.mode !== "none") continue;
    if (node.config.textOutput === true && nodeText(node) && !artifact) continue;
    const cli = cliResultFor(node.id);
    const state = nodeRunStates.value?.[node.id];
    // An earlier run's success must not sit under this run's failed badge.
    const stale = !!cli && !!state && state !== "succeeded" && currentNodeActivity.value?.runId !== cli.runId;
    if (stale && nodeRunReasons.value[node.id]) {
      rows.set(node.id, { mode:"text", ...previewText(`最近一次运行 · ${workspaceDefinition.value?.nodeStates[state!]?.label || state}`) });
    } else if (cli?.result) {
      const recent = cli.result.error || cli.result.output || cli.result.lines.at(-1)?.text || cliResultBody(cli.result);
      rows.set(node.id, { mode:"text", ...previewText(`${cliResultHeading(cli.result)}\n${recent}`) });
    } else if (cli) {
      rows.set(node.id, { mode:"none", reason:cli.loading ? "正在读取执行结果…" : "执行结果暂不可读，可查看原运行记录。" });
    } else if (!artifact) {
      rows.set(node.id, { mode:"none", reason:node.enabled === false ? "已停用" :
        nodeProcessing(node.id) ? "等待命令输出…" : "尚未执行" });
    }
  }
  return rows;
});
watch(cardPrimaryArtifacts, async (rows, _previous, onCleanup) => {
  const controller = new AbortController();
  onCleanup(() => controller.abort());
  const pending = rows.map(row => row.first).filter(item =>
    artifactKind(item.path) === "text" && previewTexts.value[item.id] === undefined);
  for (let offset = 0; offset < pending.length && !controller.signal.aborted; offset += 4) {
    await Promise.all(pending.slice(offset, offset + 4).map(async item => {
      const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(10000)]);
      let body: ReturnType<typeof previewText> | null;
      try {
        const response = await fetch(managerResourceUrl(item.href), { signal, cache:"no-store", headers:{ Range:"bytes=0-16383" } });
        if (!response.ok) throw new Error("无法读取产物");
        body = previewText((await response.text()).slice(0, 16384));
        if (response.status === 206) body.truncated = true;
      } catch { body = null; }
      if (!controller.signal.aborted) previewTexts.value = { ...previewTexts.value, [item.id]:body };
    }));
  }
}, { immediate: true });
/** §2.1: hovering a card explains what it does without opening the panel. */
const nodeTip = ref<{ title: string; head: string; meta: string; x: number; y: number }>();
function nodeNote(node: FlowNode): string {
  for (const value of [node.config?.note, node.config?.description, node.config?.instructions]) {
    if (typeof value === "string" && value.trim()) return value.trim();
  }
  return "";
}
/**
 * 2026-12-06：节点注释编辑。鼠标悬浮的提示读 node.config.note，
 * 但此前没有任何入口能写它——右键菜单里补一个。
 */
const noteEditingNodeId = ref("");
const noteDraft = ref("");
const noteDialog = ref(false);
function openNoteEditor() {
  const id = selectedIds.value[0];
  const node = flowNodes.value.find(row => row.id === id);
  if (!node) return;
  noteEditingNodeId.value = id;
  noteDraft.value = nodeNote(node);
  noteDialog.value = true;
  contextMenu.value = undefined;
}
async function saveNote() {
  const id = noteEditingNodeId.value;
  if (!id) return;
  const text = noteDraft.value.trim();
  try {
    await commitWorkflow(current => ({ ...current, graph: { ...current.graph, nodes: current.graph.nodes.map(row => {
      if (row.id !== id) return row;
      const config = { ...row.config };
      if (text) config.note = text; else delete config.note;
      return { ...row, config };
    }) } }));
    noteDialog.value = false;
  } catch (failure) {
    notice.value = failure instanceof Error ? failure.message : "节点注释保存失败。";
  }
}
function showNodeTip(node: FlowNode, event: MouseEvent) {
  const head = nodeNote(node).split("\n")[0] || "";
  const gateLabel = node.gate ? " · 门禁" : "";
  const kindLabel = workspaceDefinition.value?.capabilities[node.kind]?.label || node.kind;
  nodeTip.value = { title: node.title || node.id, head: head.slice(0, 90), meta: `${kindLabel}${gateLabel} · 双击看全文`, x: event.clientX + 14, y: event.clientY + 14 };
}
function moveNodeTip(event: MouseEvent) { if (nodeTip.value) nodeTip.value = { ...nodeTip.value, x: event.clientX + 14, y: event.clientY + 14 }; }
function hideNodeTip() { nodeTip.value = undefined; }
/** F4: double-clicking the title renames in place; the body keeps the content-window entry. */
const renamingNodeId = ref("");
const renameDraft = ref("");
let renameBase: WorkbenchCanvas | undefined;
const renameInput = ref<HTMLInputElement>();
// The rename input lives inside `v-for="node in visibleFlowNodes"`, so a plain `ref`
// turns into an array of every rendered card. Bind through a function instead: only the
// card being renamed sets it, and clearing on unmount keeps a stale element out.
function setRenameInput(el: unknown) {
  renameInput.value = (el instanceof HTMLInputElement ? el : undefined);
}
async function beginRename(node: FlowNode) {
  renameBase = workspaceGraph.value && cloneJson(workspaceGraph.value);
  selectedIds.value = [node.id];
  renamingNodeId.value = node.id;
  renameDraft.value = node.title || "";
  await nextTick();
  renameInput.value?.focus();
  renameInput.value?.select();
}
function cancelRename() {
  renameBase = undefined;
  renamingNodeId.value = "";
  renameDraft.value = "";
}
async function commitRename(node: FlowNode) {
  const title = renameDraft.value.trim();
  const base = renameBase;
  if (!base) return;
  if (!title || title === (base.graph.nodes.find(row => row.id === node.id)?.title || "")) { cancelRename(); return; }
  try {
    await commitWorkflow(current => ({ ...current, graph: { ...current.graph, nodes: current.graph.nodes.map(row =>
      row.id === node.id ? { ...row, title } : row) } }), base);
    cancelRename();
  } catch (failure) {
    notice.value = failure instanceof Error ? failure.message : "节点名称保存失败。";
  }
}
function renameKeydown(event: KeyboardEvent, node: FlowNode) {
  if (event.key === "Enter") { event.preventDefault(); event.stopPropagation(); void commitRename(node); }
  else if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); cancelRename(); }
  else event.stopPropagation();
}
function focusInputSource(id: string) {
  selectedIds.value = [id];
  canvas.center(id);
}
/** `@click` feeds the action wrapper, which expects a promise. */
async function focusInputSourceAction(id: string) { focusInputSource(id); }
function nodeProcessing(id: string) {
  const state = nodeRunStates.value?.[id];
  return state === "running" || state === "waiting_agent";
}
function backgroundPointerDown(event: PointerEvent) {
  if (event.isPrimary === false) return;
  cancelPort();
  canvas.backgroundDown(event);
  contextMenu.value = undefined;
}
/** The menu's 上传 entry routes each file to the media card kind its extension implies. */
const menuFileInput = ref<HTMLInputElement>();
async function uploadFromMenu(event: Event) {
  const input = event.target as HTMLInputElement;
  const files = [...(input.files ?? [])];
  input.value = "";
  if (!files.length) return;
  try {
    for (const file of files) {
      const kind = /\.(png|jpe?g|webp|gif)$/i.test(file.name) ? "image"
        : /\.(mp4|mov|webm)$/i.test(file.name) ? "video"
        : /\.(wav|mp3|m4a|flac|ogg)$/i.test(file.name) ? "audio" : undefined;
      if (!kind && (/\.(txt|md|srt|vtt)$/i.test(file.name) || file.type.startsWith("text/"))) {
        const canvasId=mediaCanvasId.value, project=projectId.value;
        if (file.size>2000000) throw new Error("文本文件超过节点容量。");
        const text=await file.text();
        // 2026-12-05：上限从 24,000 提到 500,000，与 workbenchGraph.TEXT_LIMIT_CHARS 对齐。
        if (text.length>500000) throw new Error("文本文件超过 500,000 字符。");
        if (canvasId!==mediaCanvasId.value || project!==projectId.value) throw new Error("画布已切换。");
        const id=browserUuid(),layout=contextMenu.value?.world ?? {x:0,y:0};
        const config = await newTextNodeConfig({ textOutput: true, textPrompt: "", text });
        if (canvasId !== mediaCanvasId.value || project !== projectId.value) throw new Error("画布已切换。");
        await saveWorkflowNodes(nodes=>[...nodes,{id,kind:"agent",title:file.name,config,layout}]);
        selectedIds.value=[id];continue;
      }
      if (!kind) { notice.value = `无法判断 ${file.name} 的类型，支持文本、图片、视频和音频。`; continue; }
      addCanvasItem(kind as CanvasKind);
      const created = canvasItems.value[canvasItems.value.length - 1];
      if (created) await uploadCanvasAsset({ target: { files: [file], value: "" } } as unknown as Event, created);
    }
  } catch (failure) {
    error.value = failure instanceof Error ? failure.message : "上传失败。";
  } finally {
    contextMenu.value = undefined;
  }
}
/** §6.1: double-clicking empty canvas opens the add-node menu at the pointer. */
function backgroundDoubleClick(event: MouseEvent) {
  if (busy.value || uploading.value || canPan.value) return;
  const target = event.target as HTMLElement;
  if (target.closest(".canvas-object,.canvas-group,.canvas-tools,.workspace-tools,.canvas-minimap,.canvas-menu,.output-library,.v-overlay,.canvas-toolbar,.canvas-editor-backdrop")) return;
  event.preventDefault();
  openCanvasMenu(event);
}
function cancelWorkspaceGesture(event: PointerEvent) {
  finishPointerFrame(event.pointerId);
  if (workflowWire.value?.pointer === event.pointerId) cancelPort();
  canvas.cancel(event);
  if (pointerLayoutBase?.pointerId === event.pointerId) pointerLayoutBase = undefined;
  applyDeferredWorkflowLayouts();
}
function leaveWorkspaceGesture(event: PointerEvent) {
  canvas.leave(event);
  if (pointerLayoutBase?.pointerId === event.pointerId && !canvas.layoutGestureIds(event.pointerId).length) {
    pointerLayoutBase = undefined;
    applyDeferredWorkflowLayouts();
  }
}
function endWorkspaceGesture(event: PointerEvent) {
  finishPointerFrame(event.pointerId, true);
  const wire = workflowWire.value;
  if (wire?.pointer === event.pointerId) {
    const hit = document.elementFromPoint(event.clientX, event.clientY)?.closest<HTMLElement>("[data-card-port],[data-card-output]");
    const target = hit?.dataset.cardId;
    if (target && target !== wire.from && hit?.dataset.cardPort) void action(() => connectPort(target, event.altKey ? "step" : undefined));
    else {
      cancelPort();
      if (hit && target === wire.from) workflowWire.value = { ...wire, pointer: undefined };
    }
    return;
  }
  const ids = canvas.layoutGestureIds(event.pointerId);
  const base = pointerLayoutBase?.pointerId === event.pointerId ? pointerLayoutBase.canvas : undefined;
  if (base) pointerLayoutBase = undefined;
  if (canvas.end(event)) persistWorkflowLayout(base, ids);
  applyDeferredWorkflowLayouts();
  scheduleCanvasViewSave();
}
function capturePointerLayout(pointerId: number) {
  if (!pointerLayoutBase && workspaceGraph.value && canvas.layoutGestureIds(pointerId).length) {
    pointerLayoutBase = { pointerId, canvas: workspaceGraph.value };
  }
}
function beginResizeCard(event: PointerEvent, id: string) {
  canvas.beginResize(event, id);
  capturePointerLayout(event.pointerId);
}
function resizeCardWithKeyboard(event: KeyboardEvent, id: string) {
  if (canvas.resizeWithKeyboard(event, id)) persistWorkflowLayout();
}
function cloneJson<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}
function writeClipboardText(text: string) {
  try { void navigator.clipboard?.writeText(text).catch(() => {}); } catch { /* 系统剪贴板不可用时，本页仍可粘贴本次复制 */ }
}
async function readClipboardText() {
  try { return await navigator.clipboard?.readText(); } catch { return undefined; }
}
function selectionEntries() {
  const entries: CanvasClipboardEntry[] = [];
  for (const id of selectedIds.value) {
    const item = canvasItems.value.find(row => row.id === id);
    if (item) {
      const { id: _id, ...data } = item;
      const draft = id === activeVideoId.value ? captureDraft() : drafts.get(id);
      const layout = canvas.positions.value[id];
      entries.push({ type: "media", data: cloneJson(data) as unknown as Record<string, unknown>,
        ...(draft ? { draft: cloneJson(draft) as unknown as Record<string, unknown> } : {}),
        ...(layout ? { layout: { ...layout } } : {}) });
      continue;
    }
    const node = flowNodesById.value.get(id);
    if (!node) continue;
    const { id: _nodeId, textPreview: _preview, inputs: _inputs, requirements: _requirements, layout: _layout, ...data } = node;
    const layout = canvas.positions.value[id] ?? node.layout;
    entries.push({ type: "workflow", data: cloneJson(data) as unknown as Record<string, unknown>, ...(layout ? { layout: { ...layout } } : {}) });
  }
  return entries;
}
function copySelectedNodes() {
  const entries = selectionEntries();
  if (!entries.length) { notice.value = "先在画布上选中节点，再按 Ctrl+C 复制。"; return; }
  canvasClipboard = createCanvasClipboard(entries);
  canvasPasteRound = 0;
  writeClipboardText(JSON.stringify(canvasClipboard));
  notice.value = `已复制 ${entries.length} 个节点，按 Ctrl+V 粘贴。`;
}
async function pasteNodes() {
  const clipboard = canvasClipboard ?? parseCanvasClipboard(await readClipboardText());
  if (!clipboard?.entries.length) { notice.value = "剪贴板里没有画布节点，先选中节点按 Ctrl+C 复制。"; return; }
  await insertEntries(clipboard.entries, pointerWorldPoint ? {anchor:pointerWorldPoint} : {offset:40 + canvasPasteRound * 40});
  canvasPasteRound += 1;
}
async function insertEntries(entries: CanvasClipboardEntry[], placement: Parameters<typeof pasteLayouts>[1]) {
  if (!draftLoaded.value && entries.some(entry => entry.type === "media")) throw new Error(mediaLoadError.value || "媒体正在加载。");
  const layouts = pasteLayouts(entries, placement);
  const nodes = entries.flatMap((entry, index) => entry.type !== "workflow" ? [] : [{
    ...cloneJson(entry.data), id: browserUuid(),
    title: copiedNodeTitle(String(entry.data.title ?? ""), workspaceDefinition.value?.capabilities[String(entry.data.kind)]?.label || "节点"),
    enabled: entry.data.enabled !== false, layout: layouts[index]!
  } as unknown as FlowNode]);
  // 先保存流程节点再放媒体卡片，保存失败时画布不会只贴一半。
  if (nodes.length) await saveWorkflowNodes(current => [...current, ...nodes]);
  const media: CanvasItem[] = [];
  for (const [index, entry] of entries.entries()) {
    if (entry.type !== "media") continue;
    const item = { ...cloneJson(entry.data), id: browserUuid(), title: copiedNodeTitle(String(entry.data.title ?? ""), "节点") } as unknown as CanvasItem;
    canvasItems.value.push(item); canvas.add(item.id);
    canvas.positions.value[item.id] = layouts[index]!;
    if (entry.draft) drafts.set(item.id, cloneJson(entry.draft) as unknown as ReturnType<typeof captureDraft>);
    media.push(item);
  }
  const pasted = [...media.map(item => item.id), ...nodes.map(node => node.id)];
  if (!pasted.length) return;
  selectedIds.value = pasted;
  const video = media.find(item => item.kind === "video");
  if (video) selectCanvasVideo(video);
  notice.value = `已粘贴 ${pasted.length} 个节点。`;
}
// 画布快捷键保留输入框、编辑器和浮层中的默认行为。
let canvasShortcutsActive = true;
function canvasKeyboardShortcut(event: KeyboardEvent) {
  if (!canvasShortcutsActive || event.defaultPrevented || event.isComposing) return;
  const key = event.key.toLowerCase();
  const target = event.target instanceof Element ? event.target : null;
  if (target?.closest("input,textarea,select,[contenteditable],.composer,.v-overlay")) return;
  if (document.activeElement instanceof Element && document.activeElement.closest("input,textarea,select,[contenteditable]")) return;
  if (key === "delete") {
    if (event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
    if (!canvasOpen.value || !viewport.value || !selectedIds.value.length || busy.value || uploading.value) return;
    if (workflowPanel.value || noteDialog.value || nodeEditorNode.value) return;
    if (target !== document.body && target !== document.documentElement && !viewport.value.contains(target)) return;
    event.preventDefault();
    if (!event.repeat) void deleteSelection();
    return;
  }
  if (!(event.ctrlKey || event.metaKey) || event.altKey || event.shiftKey) return;
  if (key !== "c" && key !== "v") return;
  if (key === "c") {
    // 选中节点内文字时保留浏览器复制文本的行为，没有选中节点时也不接管。
    if (!selectedIds.value.length || (window.getSelection?.()?.toString() ?? "").trim()) return;
    event.preventDefault();
    copySelectedNodes();
    return;
  }
  event.preventDefault();
  void pasteNodes().catch(failure => { notice.value = failure instanceof Error ? failure.message : "粘贴失败。"; });
}
onActivated(() => { canvasShortcutsActive = true; });
onDeactivated(() => { canvasShortcutsActive = false; });
function nudgeCard(event: KeyboardEvent, id?: string) {
  if (canvas.nudge(event, id)) persistWorkflowLayout();
}
function restoreCanvasLayout(reverse: boolean) {
  if (canvas.restoreLayout(reverse)) persistWorkflowLayout();
}
function releaseCanvasSpace(event?: KeyboardEvent) {
  if (!event || event.code === "Space") canvas.spacePan.value = false;
}
function keepCanvasFocus(event: FocusEvent) {
  if (!viewport.value?.contains(event.relatedTarget as Node | null)) releaseCanvasSpace();
}
function canvasKeyDown(event: KeyboardEvent) {
  if (event.defaultPrevented || (event.target as Element).closest("input,textarea,select,[contenteditable],.composer,.v-overlay")) return;
  if (event.code === "Space" && !(event.target as Element).closest("button,a,summary")) {
    event.preventDefault();
    canvas.spacePan.value = true;
  } else if ((event.ctrlKey || event.metaKey) && !event.altKey && event.key.toLowerCase() === "g") {
    event.preventDefault();
    void action(createGroup);
  } else if ((event.ctrlKey || event.metaKey) && !event.altKey && ["z", "y"].includes(event.key.toLowerCase())) {
    event.preventDefault();
    restoreCanvasLayout(event.key.toLowerCase() === "z" && !event.shiftKey);
  } else if (!(event.target as Element).closest("button,a,summary")) {
    nudgeCard(event);
  }
}
function persistWorkflowLayout(base = workspaceGraph.value, changedIds?: readonly string[]) {
  if (!base) return;
  const changed = changedIds && new Set(changedIds);
  const edits = new Map<string, NodeLayout>();
  const submittedBase = new Map<string, NodeLayout>();
  for (const node of base.graph.nodes) {
    if (node.config.legacyCardId || (changed && !changed.has(node.id))) continue;
    const position = canvas.positions.value[node.id];
    const pending = unsavedWorkflowLayouts.get(node.id);
    if (position && !sameCanvasValue(position, pending ?? node.layout ?? { x: 0, y: 0 })) {
      edits.set(node.id, { ...position });
      if (pending && !layoutSaveFailure.value) submittedBase.set(node.id, pending);
    }
  }
  if (!edits.size) return;
  for (const [id, layout] of edits) unsavedWorkflowLayouts.set(id, layout);
  const withLayouts = (current: WorkbenchCanvas, layouts: ReadonlyMap<string, NodeLayout>) => ({
    ...current, graph: { ...current.graph, nodes: current.graph.nodes.map(node =>
      layouts.has(node.id) ? { ...node, layout: layouts.get(node.id) } : node) },
  });
  const flight = commitWorkflow(current => withLayouts(current, edits), withLayouts(base, submittedBase), false).then(() => {
    for (const [id, layout] of edits) {
      if (unsavedWorkflowLayouts.get(id) !== layout) continue;
      unsavedWorkflowLayouts.delete(id);
      deferredWorkflowLayouts.add(id);
    }
    applyDeferredWorkflowLayouts();
    if (!unsavedWorkflowLayouts.size && !Object.keys(unsavedGroupLayouts.value).length) layoutSaveFailure.value = "";
  }).catch(failure => {
    layoutSaveFailure.value = failure instanceof Error ? failure.message : "节点位置与尺寸保存失败。";
  }).finally(() => {
    if (workflowLayoutFlight === flight) workflowLayoutFlight = undefined;
    refreshOpenCanvas();
  });
  workflowLayoutFlight = flight;
}
function discardLocalLayout() {
  for (const id of unsavedWorkflowLayouts.keys()) {
    const node = flowNodesById.value.get(id);
    if (node) canvas.positions.value[id] = node.layout ?? { x: 0, y: 0 };
  }
  unsavedWorkflowLayouts.clear();
  unsavedGroupLayouts.value = {};
  layoutSaveFailure.value = "";
  applyDeferredWorkflowLayouts();
  queueCanvasRefresh();
}
// 画布视图存档：记住用户最后停留的位置与缩放，退出画布、切换画布和刷新后回到原处。
let archivedViewTimer: ReturnType<typeof setTimeout> | undefined;
let savedCanvasView = "";
function canvasViewKey(view: { scale: number; x: number; y: number } | undefined) {
  return view ? `${view.scale.toFixed(4)}:${view.x.toFixed(2)}:${view.y.toFixed(2)}` : "";
}
/** 有存档时回到上次的视图；没有存档才沿用原来的落点逻辑。 */
function applyArchivedCanvasView() {
  const view = workspaceGraph.value?.view;
  if (!view || !canvas.applyView(view)) return false;
  savedCanvasView = canvasViewKey(canvas.viewState());
  return true;
}
function cancelCanvasViewSave() {
  clearTimeout(archivedViewTimer);
  archivedViewTimer = undefined;
}
function scheduleCanvasViewSave() {
  cancelCanvasViewSave();
  if (disposed || !draftLoaded.value || projectHome.value || !mediaCanvasId.value || !workspaceGraph.value || canvas.dragging.value) return;
  archivedViewTimer = setTimeout(() => void saveCanvasView(), 600);
}
async function saveCanvasView() {
  cancelCanvasViewSave();
  if (disposed || !draftLoaded.value || projectHome.value || !workspaceGraph.value) return;
  const view = canvas.viewState(), key = canvasViewKey(view);
  if (!view || key === savedCanvasView) return;
  savedCanvasView = key;
  try {
    // Keep concurrent graph changes and resolve the edit against the view we read.
    await commitWorkflow(current => ({ ...current, view }), workspaceGraph.value);
  } catch (failure) {
    if (disposed || savedCanvasView !== key) return;
    savedCanvasView = "";
    notice.value = failure instanceof Error ? failure.message : "画布视图位置保存失败。";
  }
}
// Resume one deferred archive as soon as the draft is ready, even after a background load.
watch([draftLoaded, scale, () => canvas.offset.value.x, () => canvas.offset.value.y], scheduleCanvasViewSave, { flush: "post" });
watch([projectId, mediaCanvasId], cancelCanvasViewSave, { flush: "sync" });
onBeforeUnmount(cancelCanvasViewSave);
// 画布分组：组框渲染、Ctrl+G 成组、整组拖动、右下角缩放、取消分组
type GroupRect = { x: number; y: number; width: number; height: number };
const GROUP_HEAD = 26;
const groupDraft = ref<{ id: string; rect: GroupRect }>();
const unsavedGroupLayouts = ref<Record<string, GroupRect>>({});
function groupRectOf(group: { layout?: GroupRect }): GroupRect | undefined {
  const layout = group.layout;
  return layout && Number.isFinite(layout.x) && Number.isFinite(layout.y)
    && Number.isFinite(layout.width) && Number.isFinite(layout.height) && layout.width > 0 && layout.height > 0 ? layout : undefined;
}
/**
 * A group imported from a linear workflow carries only `nodeIds`, so it has no
 * stored rectangle and used to be dropped from the canvas entirely. Derive the
 * box from the members' current positions instead: it survives node drags and
 * needs no back-fill on every imported canvas.
 */
const displayIdByNode = computed(() => new Map(workspaceGraph.value?.graph.nodes.map(node => [node.id, String(node.config.legacyCardId || node.id)])));
const layoutGroups = computed(() => (workspaceGraph.value?.graph.groups ?? [])
  .map(group => ({ ...group, layout: group.layout, nodeIds: group.nodeIds.map(id => displayIdByNode.value.get(id) ?? id) }))
  .map(group => ({ ...group, layout: groupDraft.value?.id === group.id ? groupDraft.value.rect : unsavedGroupLayouts.value[group.id] ?? group.layout }))
  .flatMap(group => {
    const stored = groupRectOf(group as { layout?: GroupRect });
    if (stored) return [{ ...group, layout: stored }];
    const derived = group.layout ? undefined : selectionBounds((group as { nodeIds?: string[] }).nodeIds ?? []);
    return derived ? [{ ...group, layout: derived }] : [];
  }));
function selectionBounds(ids: readonly string[]): GroupRect | undefined {
  const rows = ids.flatMap(id => {
    const rect = canvas.cardRect(id);
    return rect ? [{ x: rect.x, y: rect.y, width: rect.width, height: rect.height }] : [];
  });
  if (!rows.length) return undefined;
  const left = Math.min(...rows.map(row => row.x)) - 24;
  const top = Math.min(...rows.map(row => row.y)) - GROUP_HEAD - 24;
  return { x: left, y: top, width: Math.max(...rows.map(row => row.x + row.width)) - left + 24,
    height: Math.max(...rows.map(row => row.y + row.height)) - top + 24 };
}
function groupStyle(group: any) {
  const rect = groupRectOf(group);
  return rect ? { left: `${rect.x}px`, top: `${rect.y}px`, width: `${rect.width}px`, height: `${rect.height}px` } : {};
}
async function saveGroups(edit: (groups: any[]) => any[]) {
  const base = workspaceGraph.value;
  return commitWorkflow(current => ({ ...current, graph: { ...current.graph, groups: edit(current.graph.groups as any[]) } }), base);
}
async function saveGroupLayout(groupId: string, rect: GroupRect, memberIds: readonly string[], base = workspaceGraph.value) {
  if (!base) return;
  const edits = new Map<string, NodeLayout>();
  for (const id of memberIds) {
    const position = canvas.positions.value[id];
    if (position && flowNodesById.value.has(id)) edits.set(id, { ...position });
  }
  unsavedGroupLayouts.value[groupId] = rect;
  for (const [id, layout] of edits) unsavedWorkflowLayouts.set(id, layout);
  try {
    const saved = await commitWorkflow(current => ({ ...current, graph: { ...current.graph,
      nodes: current.graph.nodes.map(node => edits.has(node.id) ? { ...node, layout: edits.get(node.id) } : node),
      groups: current.graph.groups.map(group => group.id === groupId ? { ...group, layout: rect } : group),
    } }), base);
    if (sameCanvasValue(unsavedGroupLayouts.value[groupId], rect)) delete unsavedGroupLayouts.value[groupId];
    for (const node of saved.graph.nodes) {
      if (!edits.has(node.id) || unsavedWorkflowLayouts.get(node.id) !== edits.get(node.id)) continue;
      unsavedWorkflowLayouts.delete(node.id);
      deferredWorkflowLayouts.add(node.id);
    }
    applyDeferredWorkflowLayouts();
    if (!unsavedWorkflowLayouts.size && !Object.keys(unsavedGroupLayouts.value).length) layoutSaveFailure.value = "";
  } catch (failure) {
    layoutSaveFailure.value = failure instanceof Error ? failure.message : "分组布局保存失败。";
  }
}
async function createGroup() {
  contextMenu.value = undefined;
  const ids = [...selectedIds.value].filter(id => !!canvas.positions.value[id]);
  if (!ids.length) { notice.value = "先选中要成组的节点。"; return; }
  const rect = selectionBounds(ids);
  if (!rect) return;
  const name = `分组${(workspaceGraph.value?.graph.groups.length ?? 0) + 1}`;
  await commitWorkflow(current => {
    const membership = current.graph.nodes.filter(node => ids.includes(node.config.legacyCardId || node.id)).map(node => node.id);
    if (membership.length !== ids.length) throw new Error("部分节点尚未保存，请稍后重试。");
    const group = {id:browserUuid(), name, nodeIds:membership, layout:rect};
    return {...current, graph:{...current.graph,groups:[...current.graph.groups,group]}};
  });
  notice.value = `已成组：${name}（${ids.length} 个节点）`;

}
const selectedGroupId = ref<string>();
function removeGroup(group: { id: string }) {
  selectedGroupId.value = undefined;
  void action(() => saveGroups(groups => groups.filter(row => row.id !== group.id)));
}
function selectGroup(group: { id: string }) {
  selectedGroupId.value = selectedGroupId.value === group.id ? undefined : group.id;
}
type ArrangeMode = "grid" | "row" | "col";
const ARRANGE_LABELS: Record<ArrangeMode, string> = { grid: "网格排列", row: "横向排列", col: "纵向排列" };
const ARRANGE_MODES: ArrangeMode[] = ["grid", "row", "col"];
function arrangeGroup(group: any, mode: ArrangeMode) {
  const ids = (group.nodeIds as string[]).filter(id => !!canvas.positions.value[id]);
  if (ids.length < 2) { notice.value = "分组里至少要有两个节点才能整理。"; return; }
  const rect = groupRectOf(group) ?? selectionBounds(ids);
  if (!rect) return;
  const sizes = ids.map(id => canvas.cardSize(id));
  const cellW = Math.max(...sizes.map(size => size.width));
  const cellH = Math.max(...sizes.map(size => size.height));
  const gap = 24;
  let columns: number;
  if (mode === "row") columns = ids.length;
  else if (mode === "col") columns = 1;
  else columns = Math.max(1, Math.floor((Math.max(cellW, rect.width - 48) + gap) / (cellW + gap)));
  const rows = Math.ceil(ids.length / columns);
  const contentW = columns * cellW + (columns - 1) * gap;
  const contentH = rows * cellH + (rows - 1) * gap;
  const originX = rect.x + Math.max(24, (rect.width - contentW) / 2);
  const originY = rect.y + GROUP_HEAD + 24;
  const after: Record<string, { x: number; y: number }> = {};
  ids.forEach((id, index) => {
    after[id] = { x: originX + (index % columns) * (cellW + gap), y: originY + Math.floor(index / columns) * (cellH + gap) };
  });
  const nextRect: GroupRect = { ...rect, width: Math.max(rect.width, contentW + 48), height: Math.max(rect.height, contentH + GROUP_HEAD + 48) };
  canvas.applyLayout(after);
  void saveGroupLayout(group.id, nextRect, ids);
  notice.value = `已按${ARRANGE_LABELS[mode]}整理 ${ids.length} 个节点。`;
}
type GroupCorner = "nw" | "ne" | "sw" | "se";
const GROUP_CORNERS: GroupCorner[] = ["nw", "ne", "sw", "se"];
const groupGesture = ref<{ id: string; mode: "move" | "resize"; corner?: GroupCorner; startX: number; startY: number;
  rect: GroupRect; members: Record<string, { x: number; y: number }>; moved: boolean; base?: WorkbenchCanvas }>();
function beginGroupGesture(event: PointerEvent, group: any, mode: "move" | "resize", corner?: GroupCorner) {
  const rect = groupRectOf(group);
  if (event.button !== 0 || !rect) return;
  event.preventDefault(); event.stopPropagation();
  const members: Record<string, { x: number; y: number }> = {};
  for (const id of group.nodeIds) { const point = canvas.positions.value[id]; if (point) members[id] = { x: point.x, y: point.y }; }
  groupGesture.value = { id: group.id, mode, corner, startX: event.clientX, startY: event.clientY, rect: { ...rect }, members, moved: false, base: workspaceGraph.value };
  (event.currentTarget as HTMLElement).setPointerCapture?.(event.pointerId);
}
function moveGroupGesture(event: PointerEvent) {
  const gesture = groupGesture.value;
  if (!gesture) return;
  const dx = (event.clientX - gesture.startX) / canvas.scale.value;
  const dy = (event.clientY - gesture.startY) / canvas.scale.value;
  if (gesture.mode === "move") {
    groupDraft.value = { id: gesture.id, rect: { ...gesture.rect, x: gesture.rect.x + dx, y: gesture.rect.y + dy } };
    for (const [id, point] of Object.entries(gesture.members)) {
      canvas.positions.value[id] = { ...(canvas.positions.value[id] ?? {}), x: point.x + dx, y: point.y + dy };
    }
  } else {
    const signX = gesture.corner === "sw" || gesture.corner === "nw" ? -1 : 1;
    const signY = gesture.corner === "ne" || gesture.corner === "nw" ? -1 : 1;
    const width = Math.max(160, gesture.rect.width + dx * signX);
    const height = Math.max(100, gesture.rect.height + dy * signY);
    groupDraft.value = { id: gesture.id, rect: {
      x: signX < 0 ? gesture.rect.x + gesture.rect.width - width : gesture.rect.x,
      y: signY < 0 ? gesture.rect.y + gesture.rect.height - height : gesture.rect.y,
      width, height } };
  }
  gesture.moved = true;
}
function endGroupGesture() {
  const gesture = groupGesture.value;
  if (!gesture) return;
  groupGesture.value = undefined;
  const rect = groupDraft.value?.id === gesture.id ? groupDraft.value.rect : undefined;
  groupDraft.value = undefined;
  if (!gesture.moved) { selectGroup({ id: gesture.id }); applyDeferredWorkflowLayouts(); return; }
  if (!rect) return;
  void saveGroupLayout(gesture.id, rect, gesture.mode === "move" ? Object.keys(gesture.members) : [], gesture.base);
  applyDeferredWorkflowLayouts();
}
async function createProject(input: NewProject) {
  const project = await request<{ id: string }>("/v2/projects", {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(input)
  });
  await openProject(project.id);
}
async function openMediaCanvas(id: string, runId?: string, revision?: number) {
  openingCanvasListId.value = id;
  try { await openProject(projectId.value, { canvasId: id, runId, revision }); }
  finally { openingCanvasListId.value = ""; }
}
function showProjectCanvases() {
  return openProject(projectId.value, {});
}
function runCanvasSelection(groupId?: string) {
  const group = groupId ? workspaceGraph.value?.graph.groups.find(row => row.id === groupId) : undefined;
  const ids = [...(groupId ? group?.nodeIds ?? [] : selectedIds.value)];
  contextMenu.value = undefined;
  const nodes = workspaceGraph.value?.graph.nodes ?? [];
  const nodeIds = scopedRunNodeIds(nodes, ids);
  if (!nodeIds.length) {
    showCanvasRunError("所选范围没有可运行节点。图片、视频或音频生成卡可先加入工作流。");
    return;
  }
  initialRunNodeIds.value = nodeIds;
  runSingleSelection.value = !groupId && nodeIds.length === 1;
  selectedEdgeId.value = "";
  workflowPanel.value = "run";
}
const upstreamResetTarget = computed(() => {
  if (!contextMenu.value?.selection || selectedIds.value.length !== 1) return undefined;
  const node = workflowNodeForCard(selectedIds.value[0]!);
  const graph = workspaceGraph.value?.graph;
  if (!node || node.enabled === false || !graph) return undefined;
  const hasContentInput = workspaceGraph.value?.mediaLinks?.some(link => link.to === (node.config.legacyCardId || node.id));
  if (!node.inputs?.some(input => input.producerNodeId) && !hasContentInput && !graph.edges.some(edge => edge.to === node.id)) return undefined;
  return node;
});
function toggleUpstreamReset(nodeId: string) {
  const reset = upstreamMode(nodeId) !== "rerun";
  rememberUpstreamReset(nodeId, reset);
  contextMenu.value = undefined;
  notice.value = reset ? "下次单独运行此节点时会重跑所有前置节点。" : "下次运行将复用有效的前置结果。";
}
function openWorkflowPanel(mode: "settings" | "run", edgeId = "") {
  initialRunNodeIds.value = undefined;
  runSingleSelection.value = false;
  selectedEdgeId.value = edgeId;
  workflowPanel.value = mode;
}
const saveWorkflowDialogDraft: typeof saveInspectorDraft = async (edited, nodeId, originProjectId, base) => {
  await nodeInspector.value?.flushNodeEdits();
  await flushCanvasSaves();
  return saveInspectorDraft(edited, nodeId, originProjectId, base);
};
function closeWorkflowPanel() {
  initialRunNodeIds.value = undefined;
  runSingleSelection.value = false;
  workflowPanel.value = undefined;
  selectedEdgeId.value = "";
}
async function workbenchHome() {
  canvasPreview?.controller.abort();
  canvasPreview = undefined;
  mediaLoad?.abort();
  mediaLoad = undefined;
  mediaLoadError.value = "";
  draftLoaded.value = true;
  projectHome.value = true;
  catalogProjectId.value = "";
  closeWorkflowPanel();
  projectId.value = "";
  workbenchProjectTitle.value = "";
  catalogPreviewTitle.value = undefined;
  mediaCanvasId.value = "";
  workspaceGraph.value = undefined;
  const url = new URL(location.href);
  for (const key of ["project", "canvas", "view", "run", "node"]) url.searchParams.delete(key);
  history.replaceState(null, "", url);
  void loadProjects();
}
async function showProjects() {
  await nodeInspector.value?.flushNodeEdits();
  await flushCanvasSaves();
  await workbenchHome();
}
function canvasRecord(): SavedCanvas {
  const allDrafts = new Map(drafts);
  if (activeVideoId.value) allDrafts.set(activeVideoId.value, captureDraft());
  const items = JSON.parse(JSON.stringify(canvasItems.value)) as CanvasItem[];
  const audio: [string, Blob][] = [];
  for (const item of items) {
    item.audioBusy = false;
    if (item.audioUrl?.startsWith("blob:")) {
      const blob = generatedAudio.get(item.audioUrl);
      if (blob) audio.push([item.id, blob]);
      delete item.audioUrl;
    }
  }
  const ids = new Set(items.map(item => item.id));
  const positions = Object.fromEntries(items.map(({ id }) => [id, { ...(canvas.positions.value[id] ?? { x: 0, y: 0 }) }]));
  return { version: 1, modelComputeDeviceId: serviceDeviceId.value, items, active: activeVideoId.value, selected: storedMediaSelection.value.filter(id => ids.has(id)), positions, drafts: JSON.parse(JSON.stringify([...allDrafts])), audio };
}
async function saveCanvasDraft() {
  if (graphSaveTail) return;
  await flushMediaDraft();
}
async function flushMediaDraft() {
  clearTimeout(draftSaveTimer);
  draftSaveTimer = undefined;
  if (draftSaveFlight) return draftSaveFlight;
  if (draftFailure.value || !pendingDraft) return;
  const flight = (async () => {
    try {
      while (pendingDraft) {
        const project = projectId.value, canvasId = mediaCanvasId.value;
        const value = canvasRecord(), title = projectTitle.value;
        const base: DraftRecord<SavedCanvas> = { revision: draftRevision, value: mediaDraftBase?.value ?? null, title: mediaDraftBase?.title ?? title };
        pendingDraft = false;
        const positionsAtSubmission = new Map(Object.entries(canvas.positions.value));
        const { record, recovered } = await saveCanvasMediaDraft(project, canvasId, base, value, title);
        draftRevision = record.revision;
        mediaDraftBase = record;
        recentDraft = { projectId: project, canvasId, record };
        catalogRevision.value++;
        if (recovered && !disposed) {
          const recoveredGraph = await request<WorkbenchCanvas>(`/v2/projects/${encodeURIComponent(project)}/canvases/${encodeURIComponent(canvasId)}`, { signal: AbortSignal.timeout(15000) }).catch(() => undefined);
          if (!disposed && recoveredGraph && recoveredGraph.revision >= (workspaceGraph.value?.revision ?? 0) && recoveredGraph.revision <= draftRevision) {
            applyWorkflowRecord(recoveredGraph, positionsAtSubmission);
          }
        }
      }
    } catch (failure) {
      pendingDraft = true;
      draftWriteFailed.value = true;
      draftFailure.value = failure instanceof Error ? failure.message : "草稿保存失败。";
    }
  })();
  draftSaveFlight = flight;
  try { await flight; }
  finally { draftSaveFlight = undefined; refreshOpenCanvas(); }
}
async function retryMediaDraft() {
  draftFailure.value = "";
  draftWriteFailed.value = false;
  await flushCanvasSaves();
}
function scheduleMediaDraft() {
  if (!draftLoaded.value || projectHome.value || !mediaCanvasId.value || !canvasItems.value.length || draftFailure.value || canvas.changingLayout.value) return;
  pendingDraft = true;
  clearTimeout(draftSaveTimer);
  draftSaveTimer = setTimeout(saveCanvasDraft, 350);
}
watch(() => [activeVideoId.value ? captureDraft() : null, canvasItems.value, canvasItems.value.map(item => canvas.positions.value[item.id]), activeVideoId.value, storedMediaSelection.value, serviceDeviceId.value, canvas.changingLayout.value], scheduleMediaDraft, { deep: true, flush: "post" });
watch(projectTitle, title => {
  if (title !== workspaceGraph.value?.name) scheduleMediaDraft();
}, { flush: "post" });
function isSavedCanvas(value: SavedCanvas) {
  if (value.version !== 1 || !Array.isArray(value.items)) return false;
  return value.active
    ? value.items.some(item => item.id === value.active && item.kind === "video")
    : !value.items.some(item => item.kind === "video");
}
async function restoreCanvasDraft(record: DraftRecord<SavedCanvas>, background = false) {
  try {
    draftFailure.value = "";
    draftWriteFailed.value = false;
    // 视口尺寸要等这一帧渲染完才可测，视图存档的恢复依赖它。
    await nextTick();
    if (!background) savedCanvasView = "";
    for (const url of generatedAudio.keys()) URL.revokeObjectURL(url);
    generatedAudio.clear();
    draftRevision = record.revision;
    mediaDraftBase = record;
    const workflowPositions = { ...flowPositions.value };
    if (background) {
      const protectedLayouts = new Set([...activeWorkflowLayouts(), ...unsavedWorkflowLayouts.keys()]);
      for (const id of protectedLayouts) {
        const position = canvas.positions.value[id];
        if (position && Object.hasOwn(workflowPositions, id)) workflowPositions[id] = position;
      }
    }
    if (!workspaceGraph.value || record.value || !flowNodes.value.length) projectTitle.value = record.title;
    if (record.value) {
      const value = structuredClone(record.value);
      const compute = restoreMediaComputeSelection(value);
      serviceDeviceId.value = compute.deviceId;
      draftRevision = record.revision;
      canvasItems.value = value.items;
      for (const item of canvasItems.value) {
        if (item.imageKey && item.imageComputeDeviceId === undefined) item.imageComputeDeviceId = compute.pendingImageDeviceId;
      }
      canvas.positions.value = { ...workflowPositions, ...value.positions };
      drafts.clear(); for (const [id, draft] of value.drafts) drafts.set(id, draft);
      for (const [id, blob] of value.audio || []) {
        const item = canvasItems.value.find(row => row.id === id);
        if (item) { const url = URL.createObjectURL(blob); generatedAudio.set(url, blob); item.audioUrl = url; }
      }
      // Restore through the existing parameter owner without overwriting the saved active draft.
      activeVideoId.value = "";
      const wasBusy = busy.value; busy.value = false;
      const video = canvasItems.value.find(item => item.id === value.active);
      if (video) selectCanvasVideo(video);
      busy.value = wasBusy;
      drafts.delete("");
      selectedIds.value = (background ? selectedIds.value : value.selected).filter(id =>
        value.items.some(item => item.id === id) || (background && flowNodesById.value.has(id)));
      selectedCanvasId.value = selectedIds.value[0] || value.active;
      const focus = value.active || selectedCanvasId.value || value.items[0]?.id;
      if (!background && !applyArchivedCanvasView() && focus) canvas.center(focus);
    }
    if (!record.value && flowNodes.value.length) {
      serviceDeviceId.value = "";
      drafts.clear();
      canvasItems.value = [];
      activeVideoId.value = "";
      selectedCanvasId.value = "";
      selectedIds.value = background ? selectedIds.value.filter(id => flowNodesById.value.has(id)) : [];
      canvas.positions.value = workflowPositions;
      await nextTick();
      // 步骤多的画布不再一进来就缩成全图：先给一个可读的落点，全貌交给「适应画布」。
      const anchor = flowNodes.value[0]?.id;
      if (!background) {
        if (!applyArchivedCanvasView()) {
          if (flowNodes.value.length > 6 && anchor) { canvas.zoom(1); canvas.center(anchor); }
          else canvas.fit();
        }
      }
    } else if (!record.value) {
      if (mediaCanvasId.value && record.title === "新画布") projectTitle.value = "未命名画布";
      serviceDeviceId.value = "";
      drafts.clear(); canvasItems.value = [{id:"draft-1",kind:"video",title:"视频 1",text:""}];
      canvas.positions.value={};canvas.add("draft-1");
      activeVideoId.value=""; const wasBusy=busy.value;busy.value=false;
      selectCanvasVideo(canvasItems.value[0]!, mediaDefault("video", serviceDeviceId.value));
      busy.value=wasBusy;drafts.delete("");
      selectedIds.value = ["draft-1"];
      selectedCanvasId.value = "draft-1";
      if (!background && !applyArchivedCanvasView()) canvas.center("draft-1");
    }
  } catch (failure) {
    draftFailure.value = failure instanceof Error ? failure.message : "草稿恢复失败，原内容未覆盖。";
  } finally {
    await nextTick();
    draftLoaded.value = true;
  }
  connectModelService();
}
function protectUnsavedDraft(event: BeforeUnloadEvent) {
  if (graphSaveTail || draftSaveFlight || pendingDraft || draftFailure.value || layoutSaveFailure.value || nodeEditorId.value) { event.preventDefault(); event.returnValue = ""; }
}
const serviceBusy = computed(() => busy.value || uploading.value || !draftLoaded.value || canvasItems.value.some(item => item.audioBusy));
async function selectModelService(deviceId: string): Promise<boolean> {
  if (serviceBusy.value) return false;
  if (deviceId === serviceDeviceId.value) return true;
  serviceDeviceId.value = deviceId;
  connectModelService();
  return serviceDeviceId.value === deviceId;
}
let connectedDeviceId: string | undefined;
function connectModelService() {
  if (connectedDeviceId === serviceDeviceId.value) {
    if (statusError.value) void refresh();
    const selectedAudio = canvasItems.value.find(item => item.kind === "audio" && item.id === selectedCanvasId.value);
    if (selectedAudio) void loadAudioModels(selectedAudio);
    return;
  }
  connectedDeviceId = serviceDeviceId.value;
  mediaService.invalidate();
  cloudModels.value = [];
  void loadCloudModels();
  cliImageModels.value = serviceDeviceId.value ? [] : localCliImageOptions(cachedLocalCliProviders() ?? []);
  if (canvasItems.value.some(item => item.kind === "image" && hasCliImageModel(item))) void loadCliImageModels();
  statusController?.abort();
  refreshFlight = undefined;
  statusInvalidated = false;
  snapshotAt = 0;
  statusError.value = "";
  computeEvents?.close(); computeEvents = undefined;
  if (snapshot.value) snapshot.value = {...snapshot.value, computeError:undefined, online:false, models:[], availableModels:[], availableWorkflows:[]};
  const revision = mediaService.selectionRevision();
  if (serviceDeviceId.value) {
    computeEvents = managerEventSource(peerManagerPath(serviceDeviceId.value, "/api/video/compute/events"));
    computeEvents.addEventListener("compute", event => {
      if (disposed || revision !== mediaService.selectionRevision()) return;
      const name = JSON.parse((event as MessageEvent).data).name;
      if (name === "video.changed" || name === "video.models") void refresh(true);
    });
    computeEvents.onopen = () => {if (revision === mediaService.selectionRevision()) void refresh();};
    computeEvents.onerror = () => {if (revision === mediaService.selectionRevision() && snapshot.value) snapshot.value={...snapshot.value,online:false};};
  }
  audioCatalogFlight = undefined;
  audioCatalogAt = 0;
  audioModels.value = []; audioCatalogError.value = "";
  void refresh();
  const selectedAudio = canvasItems.value.find(item => item.kind === "audio" && item.id === selectedCanvasId.value);
  if (selectedAudio) void loadAudioModels(selectedAudio);
}
watch(() => canvasItems.value.some(item => item.kind === "image" && hasCliImageModel(item)), hasSelection => {
  if (hasSelection) void loadCliImageModels();
}, { immediate: true });
watch(() => flowNodesById.value.get(parameterNodeId.value)?.kind, kind => {
  if (kind === "generate") void loadCliImageModels();
});
onMounted(() => {
  if (projectId.value) {
    draftLoaded.value = false;
    void action(async () => {
      try { await openProject(projectId.value); }
      finally { if (!mediaCanvasId.value) draftLoaded.value = true; }
    });
  } else void loadProjects();
  window.addEventListener("focus", refreshCliCatalogAfterReturn);
  window.addEventListener("focus", refreshCanvasOnFocus);
  window.addEventListener("beforeunload", protectUnsavedDraft);
  window.addEventListener("keyup", releaseCanvasSpace);
  document.addEventListener("keydown", canvasKeyboardShortcut);
});
onBeforeUnmount(() => {
  finishPointerFrame();
  canvasPreview?.controller.abort();
  void saveCanvasDraft();
  mediaLoad?.abort();
  mediaLoad = undefined;
  projectsRequest?.abort();
  previewRequest?.abort();
  window.removeEventListener("focus", refreshCliCatalogAfterReturn);
  window.removeEventListener("focus", refreshCanvasOnFocus);
  window.removeEventListener("beforeunload", protectUnsavedDraft);
  window.removeEventListener("keyup", releaseCanvasSpace);
  document.removeEventListener("keydown", canvasKeyboardShortcut);
});
watch([projectId, mediaCanvasId], () => {
  deletingIds.value = new Set();
  canvasRefresh?.abort();
  canvasRefresh = undefined;
  requestedCanvasRevision = undefined;
  pointerLayoutBase = undefined;
  deferredWorkflowLayouts.clear();
  unsavedWorkflowLayouts.clear();
  unsavedGroupLayouts.value = {};
  layoutSaveFailure.value = "";
  closeNodeEditor();
  cancelRename();
  openPanelId.value = "";
  outputSelection.value = {};
  canvas.clearHistory();
  releaseCanvasSpace();
  previewRequest?.abort();
  previewRequest = undefined;
  previewChanged = false;
  textPreviews.value = {};
  refreshTextPreviews();
});
function refreshCanvasOnFocus() { queueCanvasRefresh(); }
watch([canvas.changingLayout, groupGesture, draftLoaded], refreshOpenCanvas, { flush: "post" });
watch([projectId, mediaCanvasId], () => {
  activityRead?.abort();
  activityRead = undefined;
  activityQueued = false;
  speechActivity.value = undefined;
  canvasArtifacts.value = {};
  failedArtifactPreviews.value = new Set();
  canvasCliResultRefs.value = {};
  canvasTextResultRefs.value = {};
  cliResultsByRun.value = {};
  previewTexts.value = {};
  refreshCanvasActivity();
});
onMounted(() => {
  if (!projectId.value) void connectModelService();
  events = managerEventSource("/api/events");
  events.addEventListener("plugin_event", event => {
    try {
      const payload = JSON.parse((event as MessageEvent).data);
      const value = payload.data?.instanceId ? payload.data : payload;
      if (value.instanceId !== "manager:video") return;
      if (value.name === "workbench.canvas-saved") {
        if (value.data?.projectId === projectId.value) {
          catalogRevision.value++;
          if (value.data.canvasId === mediaCanvasId.value && Number.isSafeInteger(value.data.revision)) queueCanvasRefresh(value.data.revision);
        }
        return;
      }
      if (value.name === "workbench.text-preview-changed") {
        if (value.data?.projectId === projectId.value && value.data?.canvasId === mediaCanvasId.value) refreshTextPreviews();
        return;
      }
      if (value.name === "workbench.artifact-changed") {
        if (value.data?.projectId === projectId.value && value.data?.canvasId === mediaCanvasId.value) {
          const updated = { ...previewTexts.value };
          delete updated[value.data.artifactId];
          previewTexts.value = updated;
          refreshCanvasActivity();
          if (nodeEditorTabs.value.some(tab => tab.artifact?.id === value.data.artifactId)) refreshOpenNodeHistory();
        }
        return;
      }
      if (value.name === "workbench.changed") {
        if (value.data?.projectId === projectId.value && value.data?.canvasId === mediaCanvasId.value && typeof value.data.runId === "string" && value.data.attemptStates) {
          applyRunActivity(value.data);
          const node = nodeEditorId.value;
          const state = value.data.attemptStates[node];
          const finishedAt = value.data.attemptTimes?.[node]?.finishedAt;
          if (typeof finishedAt === "string" && finishedAt && ["succeeded", "failed", "cancelled", "skipped"].includes(state)) {
            refreshOpenNodeHistory(JSON.stringify([value.data.runId, node, state, finishedAt]));
          }
        }
        return;
      }
      if (value.name === "video.progress") {
        const job = snapshot.value?.jobs.find(item => item.id === value.data.jobId);
        if (job && ['queued', 'running'].includes(job.status)) {
          const { progress, progressStage, progressValue, progressMax, progressUnit, startedAt } = value.data;
          if (value.data.independentDate) return;
          if (value.data.queuedAt) {
            refreshCanvasActivity();
            if (value.data.state === "queued" || value.data.state === "cancelled") return;
            focusedRunId.value = "";
          }
          Object.assign(job, { status: 'running', progress, progressStage, progressValue, progressMax, progressUnit, startedAt: startedAt || job.startedAt });
        }
      } else if (value.name === "video.changed" || (value.name === "video.models" && !serviceDeviceId.value)) void refresh(true);
    } catch { statusError.value = "任务事件读取失败。"; }
  });
  events.onopen = () => {
    if (connectedDeviceId !== undefined) void refresh();
    refreshTextPreviews();
    refreshCanvasActivity();
    queueCanvasRefresh();
  };
});
onBeforeUnmount(() => { disposed = true; nodeHistoryRead?.abort(); mediaService.invalidate(); statusController?.abort(); canvasRefresh?.abort(); activityRead?.abort(); events?.close(); computeEvents?.close(); for (const url of generatedAudio.keys()) URL.revokeObjectURL(url); generatedAudio.clear(); });
</script>

<template>
  <v-theme-provider with-background class="video-page" :class="{ 'video-page--canvas': canvasOpen }">
    <p v-if="!draftLoaded && !mediaCanvasId" class="video-hint ma-4" role="status">正在打开工作台…</p>
    <section v-if="projectHome" class="page-shell project-home">
      <div class="workbench-project-heading">
        <v-tabs v-model="homeTab" color="primary" show-arrows :aria-label="t('工作台')">
          <v-tab id="workbench-projects-tab" value="projects" aria-controls="workbench-projects-panel">{{ t("项目") }}</v-tab>
          <v-tab id="workbench-settings-tab" value="settings" aria-controls="workbench-settings-panel">{{ t("工作台设置") }}</v-tab>
        </v-tabs>
        <div v-if="homeTab === 'projects'" class="project-heading-actions">
          <v-btn variant="text" size="small" prepend-icon="mdi-refresh" :loading="projectsLoading" :aria-label="t('刷新项目列表')" @click="loadProjects">{{ t("刷新") }}</v-btn>
          <v-btn variant="text" size="small" prepend-icon="mdi-cube-outline" @click="openCliCatalog">{{ t("模型服务") }}</v-btn>
        </div>
      </div>
      <div v-if="homeTab === 'projects'" id="workbench-projects-panel" role="tabpanel" aria-labelledby="workbench-projects-tab">
        <v-alert v-if="error" type="error" variant="tonal">{{ error }}</v-alert>
        <p v-if="projectsLoading && !projectsLoaded" role="status" class="video-hint">{{ t("正在加载项目…") }}</p>
        <v-alert v-if="projectsError" type="error" variant="tonal">
          {{ projectsError }} <v-btn variant="text" @click="loadProjects">{{ t("重试") }}</v-btn>
        </v-alert>
        <WorkbenchProjectLibrary v-model:query="projectQuery" v-model:filter="projectFilter"
          :projects="projects" :covers="projectPreviews" :loaded="projectsLoaded && !projectsError"
          :busy="busy" :error="error" @preview-error="failProjectPreview"
          @open="(id: string) => action(() => openProject(id))"
          @create="(input: NewProject) => action(() => createProject(input))" />
      </div>
      <div v-else id="workbench-settings-panel" class="workbench-defaults" role="tabpanel" aria-labelledby="workbench-settings-tab">
        <h2>节点默认模型</h2>
        <p class="video-hint">默认模型用于新建节点，设置自动保存在当前浏览器。</p>
        <v-alert v-if="defaultsError" type="error" variant="tonal">{{ defaultsError }}</v-alert>
        <div v-for="kind in (['text', 'agent'] as const)" :key="kind" class="workbench-default-row">
          <div>
            <strong>{{ kind === 'text' ? '文本' : 'Agent' }}</strong>
            <p v-if="kind === 'text' && nodeDefaults.text === undefined && !suggestedTextModel" class="video-hint">
              OpenCode API 提供 {{ requestedTextModelLabel }} 时自动选用。
            </p>
          </div>
          <div class="workbench-default-controls">
            <WorkbenchTextModelPicker :label="kind === 'text' ? '文本默认模型' : 'Agent 默认模型'"
              :agent-only="kind === 'agent'" :model-value="agentDefault(kind)" @update:model-value="selection => setAgentDefault(kind, selection)" />
            <v-btn v-if="agentDefault(kind)" variant="text" size="small" :aria-label="kind === 'text' ? '清除文本默认模型' : '清除 Agent 默认模型'"
              @click="setAgentDefault(kind, null)">清除</v-btn>
          </div>
        </div>
        <PeerServerSelect :model-value="defaultsDeviceId" @changed="defaultsDeviceId = $event" v-slot="computers">
          <p class="video-hint">图片、视频和音频按画布使用的模型服务电脑套用默认值。</p>
          <v-autocomplete v-model="defaultsDeviceId" :items="computers.options" :loading="computers.loading"
            label="模型服务电脑" variant="outlined" density="compact" hide-details @update:menu="computers.menuChanged" />
          <div v-for="entry in mediaCanvasKinds" :key="entry.kind" class="workbench-default-row">
            <strong>{{ entry.label }}</strong>
            <div class="workbench-default-controls">
              <WorkbenchDefaultMediaPicker :label="`${entry.label}默认模型`" :device-id="defaultsDeviceId" :computers="computers"
                :model-id="mediaDefault(entry.kind, defaultsDeviceId)"
                :load-models="(device, signal) => loadModelOptions(entry.kind, device, signal, true)"
                :choose="(device, id) => setMediaDefault(entry.kind, device, id)" />
              <v-btn v-if="mediaDefault(entry.kind, defaultsDeviceId)" variant="text" size="small"
                :aria-label="`清除${entry.label}默认模型`" @click="setMediaDefault(entry.kind, defaultsDeviceId, '')">清除</v-btn>
            </div>
          </div>
        </PeerServerSelect>
      </div>
    </section>
    <section v-else-if="(catalogProjectId === projectId && workbenchProjectTitle) || catalogPreviewTitle" v-show="!canvasOpen" class="page-shell project-home">
      <v-alert v-if="error" type="error" variant="tonal">{{ error }}</v-alert>
      <WorkbenchPanel :key="projectId" :project-id="projectId" :project-title="workbenchProjectTitle || catalogPreviewTitle" :resolve-cover="resolvePreview" :list-hidden="!!mediaCanvasId" :list-revision="catalogRevision" :last-opened-canvas-id="lastOpenedCanvasId" :opening-canvas-id="openingCanvasListId" mode="list" @back="action(showProjects)"
        @media="(id,runId,revision) => action(() => openMediaCanvas(id,runId,revision))" @canvas-preview="prefetchCanvas" @cli-settings="openCliCatalog"/>
    </section>
    <section v-else-if="!mediaCanvasId && error" class="page-shell project-home">
      <v-btn prepend-icon="mdi-arrow-left" variant="text" @click="action(showProjects)">我的项目</v-btn>
      <v-alert type="error" variant="tonal">{{ error }}</v-alert>
    </section>
    <v-dialog v-if="workflowPanel && mediaCanvasId && !projectHome" :model-value="true" :persistent="workflowPanel === 'settings'"
      max-width="760" scrollable no-click-animation @click:outside="workflowPanel === 'settings' && workflowDialog?.requestClose()"
      @update:model-value="open => { if (!open) closeWorkflowPanel(); }">
      <v-card><v-card-text class="workflow-dialog-content">
        <WorkbenchPanel ref="workflowDialog" :key="workflowPanel + mediaCanvasId" :project-id="projectId" :canvas-id="mediaCanvasId" :live-canvas="workspaceGraph" :live-definition="workspaceDefinition"
          :new-text-node-config="newTextNodeConfig" :mode="workflowPanel" :initial-node-ids="initialRunNodeIds" :upstream-mode="runSingleSelection ? upstreamMode(initialRunNodeIds?.[0]) : undefined" :edge-id="selectedEdgeId" :commit="saveWorkflowDialogDraft" :prepare-run="prepareNodeRun" @back="closeWorkflowPanel" @media="(id,runId)=>action(()=>openMediaCanvas(id,runId))" @run-selected="focusedRunId = $event" @run-activity="applyPanelRunActivity" @prerequisites-rerun="nodeId => rememberUpstreamReset(nodeId, false)" @focus-node="focusRunNode"/>
      </v-card-text></v-card>
    </v-dialog>
    <v-dialog v-model="noteDialog" max-width="620" @update:model-value="open => { if (!open) noteDialog = false; }">
      <v-card>
        <v-card-title class="text-body-1">编辑节点注释</v-card-title>
        <v-card-text>
          <p class="note-hint">鼠标悬浮到节点上时会显示这段说明。留空则清除。</p>
          <textarea v-model="noteDraft" class="note-input" rows="8"
            placeholder="这个节点做什么、什么时候该看它、出错时先查什么…" aria-label="节点注释" />
        </v-card-text>
        <v-card-actions>
          <v-spacer />
          <v-btn variant="text" @click="noteDialog = false">取消</v-btn>
          <v-btn color="primary" variant="flat" :disabled="busy" @click="saveNote">保存</v-btn>
        </v-card-actions>
      </v-card>
    </v-dialog>
    <WorkbenchCanvasOutputs v-if="outputsBase && workspaceGraph" :outputs="outputsBase.outputs ?? []"
      :nodes="workspaceGraph.graph.nodes" :save="saveOutputs" @close="outputsBase = undefined" />
    <PeerServerSelect :model-value="serviceDeviceId" v-slot="computers">
    <div v-show="canvasOpen" class="workbench-canvas-shell">
    <header class="workspace-heading" aria-label="画布工具栏">
      <div class="workspace-identity">
        <v-btn class="exit-canvas" prepend-icon="mdi-arrow-left" variant="tonal" :disabled="busy" @click="action(showProjectCanvases)">退出画布</v-btn>
        <strong v-if="!draftLoaded || (flowNodes.length && !canvasItems.length)" :title="projectTitle">{{ projectTitle }}</strong>
        <input v-else v-model="projectTitle" class="project-title" aria-label="画布名称" maxlength="100" />
      </div>
      <div class="workspace-actions">
        <span class="canvas-status">{{ statusError || (snapshot ? (snapshot.computeError ? '服务暂不可用' : snapshot.online ? '服务已就绪' : '按需启动') : '正在连接') }}</span>
        <v-btn v-if="statusError" variant="text" size="small" @click="refresh()">重试连接</v-btn>
        <v-btn prepend-icon="mdi-tune-variant" variant="text" size="small" :disabled="busy" @click="openWorkflowPanel('settings')">画布设置</v-btn>
        <v-btn v-if="workspaceGraph" variant="text" size="small" :disabled="busy" @click="openOutputs">对外产物</v-btn>
        <v-btn v-if="selectedIds.length" variant="tonal" size="small" :disabled="busy" @click="runCanvasSelection()">{{ selectedIds.length === 1 ? '运行此节点' : '运行所选节点' }}</v-btn>
        <button v-if="runOverview" type="button" class="canvas-run-overview" :class="{ live: runOverview.live, bad: runOverview.failed || runOverview.stalled }"
          :aria-label="`最近一次运行：${runOverview.label}，已完成 ${runOverview.finished}/${runOverview.total}`" @click="openWorkflowPanel('run')">
          <span class="canvas-run-overview-state">{{ runOverview.label }}</span>
          <span>{{ runOverview.finished }}/{{ runOverview.total }}</span>
          <span v-if="runOverview.failed">失败 {{ runOverview.failed }}</span>
          <span v-if="runOverview.waiting">等待 {{ runOverview.waiting }}</span>
          <span v-if="runOverview.stalled">疑似卡住 {{ runOverview.stalled }}</span>
          <span v-if="runElapsed">{{ runElapsed }}</span>
          <span class="canvas-run-overview-track" aria-hidden="true"><span :style="{ width: `${runOverview.total ? Math.round(runOverview.finished / runOverview.total * 100) : 0}%` }" /></span>
        </button>
        <v-btn v-if="flowNodes.length || workspaceGraph?.graph.nodes.some(node => node.kind === 'generate')" class="canvas-run-button" prepend-icon="mdi-play" variant="flat" size="small" :disabled="busy" @click="openWorkflowPanel('run')">运行<span v-if="queuedCanvasRuns"> · {{ queuedCanvasRuns }} 项排队</span></v-btn>
        <v-btn variant="text" size="small" prepend-icon="mdi-cube-outline" @click="openCliCatalog">模型服务</v-btn>
      </div>
    </header>
    <div ref="viewport" class="video-workspace" tabindex="0" aria-label="画布编辑区" :class="{'canvas-dragging':dragging,'canvas-hand':canPan,'linking-port':!!workflowWire}" :style="canvasGrid" @contextmenu="openCanvasMenu" @pointerdown.capture="workspacePointerDownCapture" @pointerdown="backgroundPointerDown" @auxclick.capture.middle.prevent @dblclick="backgroundDoubleClick" @pointermove="moveWorkspacePointer" @pointerup="endWorkspaceGesture" @pointercancel="cancelWorkspaceGesture" @lostpointercapture.self="cancelWorkspaceGesture" @pointerleave="leaveWorkspaceGesture" @click.capture="canvas.preventDragClick" @wheel="canvas.wheel" @focusout="keepCanvasFocus" @keydown="canvasKeyDown" @keydown.esc="closeCanvasOverlays">
      <aside v-if="canvasOpen && workspaceGraph" class="canvas-parameters" aria-label="画布参数"
        @pointerdown.stop @contextmenu.stop @dblclick.stop @wheel.stop @keydown.stop>
        <WorkbenchPanel ref="canvasParameters" :key="projectId + ':' + workspaceGraph.id" mode="parameters"
          :project-id="projectId" :canvas-id="workspaceGraph.id" :live-canvas="workspaceGraph" :commit="saveInspectorDraft" />
      </aside>
      <aside v-if="canvasOpen && workspaceGraph" class="canvas-resources" aria-label="项目资源"
        @pointerdown.stop @contextmenu.stop @dblclick.stop @wheel.stop @keydown.stop>
        <WorkbenchProjectResources ref="projectResourcesPanel" :key="projectId + ':' + workspaceGraph.id" :project-id="projectId"
          :importing="importingResources" @import="paths => action(() => importProjectResources(paths))" />
      </aside>
      <nav class="workspace-tools" aria-label="创作工具"><button aria-label="添加画布卡片" @click="openCanvasMenu"><v-icon icon="mdi-plus" size="23" /></button><button :class="{active:showLibrary}" :aria-expanded="showLibrary" aria-controls="video-history-panel" aria-label="作品历史" @click="showLibrary=!showLibrary"><v-icon icon="mdi-history" size="23" /></button></nav>
      <div v-if="marquee" class="canvas-selection-box" :style="{left:marquee.x+'px',top:marquee.y+'px',width:marquee.width+'px',height:marquee.height+'px'}" />
      <div class="canvas-world" :style="canvasTransform">
      <section v-for="group in layoutGroups" :key="group.id" class="canvas-group" :class="{ selected: selectedGroupId === group.id }" :style="groupStyle(group)"
        @contextmenu.stop="openCanvasMenu($event, group.id)" @pointerdown.stop="beginGroupGesture($event, group, 'move')" @pointermove="moveGroupGesture"
        @pointerup="endGroupGesture" @pointercancel="endGroupGesture">
        <header class="canvas-group-head" :aria-pressed="selectedGroupId === group.id">
          <v-icon icon="mdi-group" size="14" />
          <span>{{ group.name || '分组' }}</span>
          <small>{{ group.nodeIds.length }}</small>
        </header>
        <div v-if="selectedGroupId === group.id" class="canvas-group-toolbar" role="toolbar" :aria-label="`${group.name || '分组'}操作`" @pointerdown.stop @click.stop>
          <details class="group-arrange">
            <summary><v-icon icon="mdi-view-grid-outline" size="14" />整理<v-icon icon="mdi-chevron-down" size="13" /></summary>
            <div class="group-arrange-menu" role="menu">
              <button v-for="mode in ARRANGE_MODES" :key="mode" type="button" role="menuitem" @click="arrangeGroup(group, mode)">{{ ARRANGE_LABELS[mode] }}</button>
            </div>
          </details>
          <span class="group-tool-divider" />
          <button type="button" class="group-tool-danger" @click="removeGroup(group)">取消分组</button>
        </div>
        <button v-for="corner in GROUP_CORNERS" :key="corner" type="button"
          :class="`canvas-group-resize corner-${corner}`" :aria-label="`调整分组大小 ${corner}`"
          @pointerdown.stop="beginGroupGesture($event, group, 'resize', corner)" @pointermove="moveGroupGesture"
          @pointerup="endGroupGesture" @pointercancel="endGroupGesture" />
      </section>
      <svg v-if="flowWires.length || wirePreview" class="workspace-flow-wires" aria-hidden="true">
        <defs>
          <marker :id="wireArrowId" viewBox="0 0 8 8" refX="8" refY="4" markerWidth="8" markerHeight="8" markerUnits="userSpaceOnUse" orient="auto">
            <polygon points="0 0 8 4 0 8" fill="context-stroke" />
          </marker>
        </defs>
        <g v-for="wire in flowWires" :key="wire.id" class="flow-connection" :data-canvas-edge="wire.id"
          :class="{ 'dimmed-connection': hasVisibleSelectedWires && !selectedIds.includes(wire.from) && !selectedIds.includes(wire.to) }"
          @pointerenter="hoveredEdgeId = wire.id" @pointerleave="leaveEdge($event, wire.id)"
          @pointerdown="$event.button === 0 && !canPan && $event.stopPropagation()" @click.stop="selectWire(wire)">
          <title>{{ wireTitle(wire) }}</title>
          <path :d="wire.path" class="connection-hit" vector-effect="non-scaling-stroke" aria-hidden="true" />
          <path :d="wire.path" :class="{ 'control-connection': wire.kind === 'step', 'failure-connection': wire.condition === 'failure', 'material-connection': wire.kind !== 'step', 'content-connection': wire.kind === 'content', 'related-connection': selectedIds.includes(wire.from) || selectedIds.includes(wire.to) || hoveredEdgeId === wire.id, 'processing-connection': wire.kind !== 'step' && nodeProcessing(wire.to) }" class="connection-line" :marker-end="`url(#${wireArrowId})`" vector-effect="non-scaling-stroke" />
        </g>
        <path v-if="wirePreview" :d="wirePreview" class="preview-connection"/>
      </svg>
      <div v-if="wireHint" class="canvas-wire-hint" :class="`kind-${wireHint.kind}`" :style="{ left: `${wireHint.x}px`, top: `${wireHint.y}px` }">{{ wireHint.label }}</div>
      <button v-for="badge in edgeBadges" :key="badge.id" type="button" class="canvas-edge-badge" :data-canvas-edge="badge.id"
        :class="{ 'canvas-edge-badge-highlighted': hoveredEdgeId === badge.id }"
        :aria-label="`连接条件 ${badge.label}，点击切换`" :title="`连接条件 ${badge.label}，点击切换`"
        :style="{ left: `${badge.x}px`, top: `${badge.y}px` }"
        @pointerenter="hoveredEdgeId = badge.id" @pointerleave="leaveEdge($event, badge.id)" @pointerdown.stop @click.stop="action(() => toggleEdgeCondition(badge.edgeId))">{{ badge.label }}</button>
      <input ref="assetPicker" hidden type="file" aria-label="上传节点素材" @change="assetTarget && uploadCanvasAsset($event,assetTarget)" />
      <article v-for="card in unloadedMediaCards" :key="card.id" :data-canvas-media-preview="card.id"
        class="canvas-object canvas-card canvas-media-preview" :style="canvas.position(card.id)">
        {{ card.title }}
      </article>
      <article v-for="item in visibleMediaItems" :key="item.id" :data-canvas-node="item.id" class="canvas-object canvas-card" :class="{'canvas-selected':selectedIds.includes(item.id)}" :style="canvas.position(item.id)" @pointerdown="cardPointerDown($event,item)" @contextmenu="openCardMenu($event,item)">
        <template v-if="workspaceGraph">
        <button class="workspace-port port-in" :data-card-port="'in'" :data-card-id="item.id" aria-label="输入：控制与材料" title="输入：控制与材料" @pointerdown.stop @click.stop="action(() => connectPort(item.id))"><v-icon icon="mdi-link-variant" size="13"/></button>
        <button class="workspace-port port-out" :data-card-output="'out'" :data-card-id="item.id" aria-label="输出：控制与材料" title="输出：控制与材料" @pointerdown.stop="beginPort($event, item.id)" @click.stop="armPortFromKeyboard($event, item.id)"><v-icon icon="mdi-link-variant" size="13"/></button>
        </template>
        <button class="canvas-drag-handle" :aria-label="`移动${item.title}`" @click="!$event.detail && openMediaPanel(item)" @keydown="nudgeCard($event,item.id)"><v-icon :icon="canvasKinds.find(row=>row.kind===item.kind)?.icon" size="16" />{{ item.title }}<span v-if="currentNodeActivity?.itemLists?.[mediaStep(item)?.id ?? '']?.expanded" class="workflow-title-badge">{{ instanceRows.get(mediaStep(item)?.id ?? '')?.length ?? 0 }} 项</span></button>
        <div class="canvas-card-frame" data-canvas-card-body>
          <span v-if="workflowWire?.pointer !== undefined && workflowWire.from !== item.id" class="canvas-input-hit-area" data-card-port="in" :data-card-id="item.id" aria-hidden="true" />
          <WorkbenchInstanceRows v-if="currentNodeActivity?.itemLists?.[mediaStep(item)?.id ?? '']" :rows="instanceRows.get(mediaStep(item)?.id ?? '') ?? []"
            :run-id="currentNodeActivity.runId" list :expanded="currentNodeActivity.itemLists[mediaStep(item)!.id]?.expanded"
            :reason="currentNodeActivity.itemLists[mediaStep(item)!.id]?.reason" :waits="itemWaits.get(mediaStep(item)!.id)"
            :retryable="canRetryInstance" :busy="retryingInstance" :labels="workspaceDefinition?.nodeStates" @retry="row => action(() => retryItem(row))"/>
          <div v-else-if="item.kind==='text'" class="canvas-text-card" tabindex="0" @dblclick.stop="editMediaText(item)" @keydown.enter.self.prevent="editMediaText(item)"><p class="node-text-preview">{{ mediaPrompt(item.id, item.text) || '双击编辑文本' }}</p></div>
          <div v-else class="canvas-media-card" tabindex="0" @dblclick.stop="pickCanvasAsset(item)" @keydown.enter.self.prevent="pickCanvasAsset(item)">
            <img v-if="item.kind==='image' && imageSource(item)" draggable="false" :src="imageSource(item)" :alt="item.title" />
            <div v-else-if="item.kind==='audio' && mediaStep(item)" class="canvas-card-empty" @dblclick.stop="openMediaPanel(item)">
              <WorkbenchRunningWater v-if="nodeProcessing(mediaStep(item)!.id)" />
              <span role="status">本机配音 · {{ nodeRunBadges[mediaStep(item)!.id]?.description || '已加入工作流' }}</span>
              <audio v-if="audioSource(item)" :key="audioSource(item)" :src="audioSource(item)" controls preload="metadata" :aria-label="`试听${item.title}`" @pointerdown.stop @dblclick.stop @error="showCanvasRunError('无法读取这次运行的音频，请查看运行记录。')" />
            </div>
            <div v-else-if="item.kind==='audio' && audioSource(item)" class="canvas-card-empty"><v-icon icon="mdi-music-note-outline" size="32" /><audio :src="audioSource(item)" controls preload="metadata" :aria-label="`播放${item.title}`" @pointerdown.stop /></div>
            <div v-else class="canvas-card-empty"><v-icon :icon="item.kind==='image' ? 'mdi-image-outline' : 'mdi-music-note-outline'" size="32" /><span>双击上传{{ item.kind==='audio' ? '音频' : '图片' }}</span></div>
          </div>
          <button type="button" class="canvas-resize-handle" :aria-label="`调整 ${item.title} 的大小`" @pointerdown.stop="beginResizeCard($event, item.id)" @keydown="resizeCardWithKeyboard($event, item.id)" />
        </div>
        <Teleport v-if="viewport" :to="viewport">
        <section v-if="openPanelId===item.id" class="composer node-editor media-floating-panel" :style="floatingPanelStyle(item.id, item.kind === 'audio' ? 520 : 460)" @wheel.stop :class="{'audio-node-editor':item.kind==='audio'}" :aria-label="`${item.title}编辑`" @pointerdown.stop @contextmenu.stop>
          <CanvasAttachments :items="linkedTextTiles(item.id)" @remove="source => action(() => removeContentLink(source, item.id))"/>
          <template v-if="item.kind==='text'">
            <textarea v-model="item.text" :readonly="editingMediaTextId!==item.id" @dblclick="editMediaText(item)" @keydown.enter="editingMediaTextId!==item.id && ($event.preventDefault(), editMediaText(item))" :aria-label="`${item.title}内容`" placeholder="写下镜头、台词或创作笔记…" />
            <button class="canvas-card-action" :disabled="!activeVideo || !item.text.trim()" @click="appendCardText(item)">加入视频提示词</button>
          </template>
          <template v-else>
            <template v-if="item.kind==='image'">
              <button v-if="mediaStep(item) && workspaceDefinition?.edgeConditions.includes('failure')" class="workflow-action" type="button" @click="mediaListSettings = mediaStep(item)!.id; selectNodeForPanel(mediaListSettings)">清单执行设置</button>
              <textarea v-model="item.text" :aria-label="`${item.title}生成提示词`" placeholder="描述画面的主体、构图和风格。" />
              <div class="image-generation-controls panel-toolbar">

                <ComputerModelPicker compact label="选择图片模型" :open="openPopover===`image-model-${item.id}`"
                  @update:open="updatePopover(`image-model-${item.id}`,$event)" :device-id="serviceDeviceId" :computers="computers"
                  :model-id="item.imageModel || defaultImageModel"
                  :model-label="imageModels.find(row => row.id === (item.imageModel || defaultImageModel))?.label"
                  :disabled="serviceBusy" :load-models="(device, signal) => loadModelOptions('image', device, signal)"
                  :choose="(device, id) => chooseMediaModel(item, device, id)">
                  <template #footer><RouterLink class="model-manage-link" :to="{ path: '/model-services', query: { tab: 'image', deviceId: serviceDeviceId || undefined } }">管理模型与下载<v-icon icon="mdi-arrow-top-right" size="15" /></RouterLink></template>
                </ComputerModelPicker>
                <v-menu :model-value="openPopover===`image-format-${item.id}`" @update:model-value="updatePopover(`image-format-${item.id}`,$event)" location="top" offset="8" :close-on-content-click="false"><template #activator="{props}"><button v-bind="props" class="media-picker" :aria-label="hasCliImageModel(item) ? '图片比例' : '图片比例与清晰度'"><v-icon icon="mdi-rectangle-outline" size="16" />{{ imageRatio(item).label }}<template v-if="!hasCliImageModel(item)"> / {{ imageQuality(item) }}</template><v-icon icon="mdi-chevron-down" size="16" /></button></template>
                  <div class="image-format-menu"><div class="format-label">比例</div><div class="image-ratio-segments"><button v-for="ratio in imageRatios" :key="ratio.label" :class="{active:imageRatio(item).label===ratio.label}" :aria-label="`图片比例 ${ratio.label}`" :aria-pressed="imageRatio(item).label===ratio.label" @click="setImageFormat(item,ratio)"><span :style="{width:(ratio.w>=ratio.h ? 17 : 17*ratio.w/ratio.h)+'px',height:(ratio.h>=ratio.w ? 17 : 17*ratio.h/ratio.w)+'px'}" />{{ ratio.label }}</button></div><template v-if="!hasCliImageModel(item)"><div class="format-label">清晰度 <small>{{ (item.imageSize || '1024x1024').replace('x',' × ') }}</small></div><div class="image-quality-segments"><button v-for="quality in ['480P','720P','1K','2K']" :key="quality" :class="{active:imageQuality(item)===quality}" :aria-pressed="imageQuality(item)===quality" @click="setImageFormat(item,imageRatio(item),quality)">{{ quality }}</button></div></template></div>
                </v-menu>

                <button v-if="imageSource(item)" type="button" class="media-picker" @click="action(()=>useGeneratedImage(item))">用作视频参考</button>
                <button type="button" class="workflow-action" :aria-label="mediaStep(item) ? '更新流程参数' : '加入工作流'" :title="mediaStep(item) ? '更新流程参数' : '加入工作流'" @click="action(()=>configureMediaStep(item))"><v-icon icon="mdi-source-branch" size="16" /><span>{{mediaStep(item) ? "更新流程参数" : "加入工作流"}}</span></button>
                <v-btn class="panel-send" icon="mdi-send-variant-outline" size="small" variant="flat" aria-label="生成图片" :disabled="busy || uploading || (!!snapshot?.computeError && !hasCliImageModel(item)) || !mediaPrompt(item.id, item.text).trim() || !imageModels.some(row => row.id === (item.imageModel || defaultImageModel)) || (imageJob(item) && !snapshot?.states[imageJob(item)!.status]?.terminal)" @click="action(()=>generateImage(item))" />
              </div>
              <p v-if="imageJob(item) && !imageJob(item)?.imageUrl" class="panel-feedback" role="status">{{ imageJob(item)?.error || snapshot?.states[imageJob(item)!.status]?.label }}</p>
            </template>
            <template v-if="item.kind==='audio'">

              <div v-if="openSpeechStep && pendingInput?.to === openSpeechStep.id" class="canvas-reference-chips" role="group" aria-label="选择配音稿">
                <button v-if="pendingInput.allowText" type="button" @click="action(() => confirmPendingInput())">使用文本正文</button>
                <button v-for="key in pendingInput.keys" :key="key" type="button" @click="action(() => confirmPendingInput(key))">{{ key }}</button>
                <button type="button" @click="pendingInput = undefined">取消</button>
              </div>
              <template v-if="openSpeechStep && speechInputs.length">
                <CanvasAttachments :items="speechInputs" :disabled="busy" @remove="key => action(() => removeSpeechInput(key))" />
                <p class="panel-feedback">配音稿来自 {{ speechInputs[0]?.name }}。移除附件后可直接输入台词。</p>
              </template>
              <template v-else-if="item.audioMode !== 'reference'">
              <div class="audio-text-tools"><v-menu v-for="group in audioInsertGroups" :key="group.id" :model-value="openPopover===`audio-${group.id}-${item.id}`" @update:model-value="updatePopover(`audio-${group.id}-${item.id}`,$event)" location="bottom start" offset="6"><template #activator="{props}"><button v-bind="props" class="media-picker audio-text-picker" :aria-label="group.label" :disabled="item.audioBusy">{{ group.label }}<v-icon icon="mdi-chevron-down" size="14" /></button></template><div class="media-model-menu audio-insert-menu" role="menu" :aria-label="`${group.label}选项`"><button v-for="option in group.items" :key="option.label" role="menuitem" @click="insertAudioText(item,option.text)"><span><strong>{{ option.label }}</strong><small>{{ option.detail }}</small></span></button></div></v-menu></div>
              <AudioPromptEditor :ref="el=>{if(el)audioEditors.set(item.id,el as InstanceType<typeof AudioPromptEditor>);else audioEditors.delete(item.id);}" v-model="item.text" :label="`${item.title}合成文字`" :disabled="item.audioBusy" />
              </template>
              <div class="image-generation-controls audio-toolbar panel-toolbar"><v-menu v-if="!openSpeechStep" :model-value="openPopover===`audio-mode-${item.id}`" @update:model-value="updatePopover(`audio-mode-${item.id}`,$event)" location="top start" offset="8"><template #activator="{props}"><button v-bind="props" class="media-picker" aria-label="音频功能" :disabled="item.audioBusy"><v-icon icon="mdi-music-note-outline" size="15" />{{ item.audioMode==='reference' ? '音频参考' : '音频生成' }}<v-icon icon="mdi-chevron-down" size="16" /></button></template><div class="media-model-menu" role="menu" aria-label="音频功能选项"><button role="menuitemradio" :aria-checked="item.audioMode!=='reference'" @click="item.audioMode='generate'"><span><strong>音频生成</strong><small>将文字合成为语音</small></span></button><button role="menuitemradio" :aria-checked="item.audioMode==='reference'" @click="item.audioMode='reference'"><span><strong>音频参考</strong><small>上传、试听并用于视频生成</small></span></button></div></v-menu>
                <ComputerModelPicker v-if="item.audioMode !== 'reference'" compact label="选择音频模型"
                  :open="openPopover===`audio-model-${item.id}`" @update:open="updatePopover(`audio-model-${item.id}`,$event)"
                  :device-id="audioDevice(item)" :computers="openSpeechStep ? localSpeechComputer : computers" :model-id="selectedAudioModel(item)?.id"
                  :model-label="selectedAudioModel(item)?.name || item.audioModel" :disabled="serviceBusy"
                  :load-models="(device, signal) => loadModelOptions('audio', device, signal)"
                  :choose="(device, id) => chooseMediaModel(item, device, id)" />
                <button v-if="item.audioMode!=='reference' && !selectedAudioModel(item)?.apiServiceId" class="media-picker" :class="{active:item.audioSettingsOpen}" aria-label="音频参数设置" :aria-expanded="!!item.audioSettingsOpen" :aria-controls="`audio-settings-${item.id}`" @click="item.audioSettingsOpen=!item.audioSettingsOpen;openPopover='';if(item.audioSettingsOpen)loadAudioModels(item)">参数设置<v-icon :icon="item.audioSettingsOpen ? 'mdi-chevron-up' : 'mdi-chevron-down'" size="16" /></button>
                <a v-if="audioSource(item)" class="media-picker" :href="audioSource(item)" :download="`${item.title}.wav`" aria-label="下载音频"><v-icon icon="mdi-download" size="16" /></a>
                <template v-if="openSpeechStep && workspaceGraph">
                  <button type="button" class="workflow-action" aria-label="解除工作流" title="解除工作流" :disabled="busy || nodeProcessing(openSpeechStep.id)" @click="action(() => commitWorkflow(current => detachSpeechStep(current, item.id)))">
                    <v-icon icon="mdi-link-variant-off" size="16" /><span>解除工作流</span>
                  </button>
                  <WorkbenchRunPanel :key="`${projectId}:${mediaCanvasId}:${openSpeechStep.id}`" run-label="运行节点"
                    :project-id="projectId" :canvas-id="mediaCanvasId" :node-id="openSpeechStep.id" :upstream-mode="upstreamMode(openSpeechStep.id)"
                    :revision="workspaceGraph.revision" :dirty="busy" :save-before-run="prepareNodeRun" :can-run="!busy && speechSupported && openSpeechStep.enabled !== false && !nodeProcessing(openSpeechStep.id)"
                    :states="workspaceDefinition?.nodeStates" :run-states="workspaceDefinition?.runStates"
                    @run-selected="focusedRunId = $event" @run-activity="applyPanelRunActivity" @run-error="showCanvasRunError" @prerequisites-rerun="id => rememberUpstreamReset(id, false)" />
                </template>
                <template v-else>
                  <button v-if="audioSource(item)" type="button" class="media-picker" :disabled="!activeVideo || busy || uploading || item.audioBusy" @click="action(()=>useAudioReference(item))">用作视频参考</button>
                  <button v-if="item.audioMode !== 'reference' && !item.asset && speechSupported" type="button" class="workflow-action" aria-label="加入工作流" title="加入工作流" :disabled="busy || uploading || item.audioBusy" @click="action(() => configureMediaStep(item))">
                    <v-icon icon="mdi-source-branch" size="16" /><span>加入工作流</span>
                  </button>
                  <v-btn v-if="item.audioMode!=='reference'" class="generate-button panel-send" variant="flat" size="small" icon="mdi-send-variant-outline" aria-label="生成音频" :loading="item.audioBusy" :disabled="busy || item.audioBusy || !mediaPrompt(item.id, item.text).trim() || !selectedAudioModel(item)?.available" @click="generateAudioCard(item)" />
                </template>
              </div>
              <template v-if="item.audioSettingsOpen && item.audioMode!=='reference' && !selectedAudioModel(item)?.apiServiceId">
                <p v-if="openSpeechStep && !selectedAudioModel(item)" class="panel-feedback" role="status">{{ audioCatalogError ? '未能读取已绑定的本机模型。' : '正在读取本机模型…' }}</p>
                <template v-else>
                  <p v-if="openSpeechStep && item.audioParameters?.voice && item.audioParameters.voice !== 'default'" class="panel-feedback">绑定声线：{{ item.audioParameters.voice }} · 角色预设优先于卡片参数</p>
                  <TtsModelParameters :id="`audio-settings-${item.id}`" class="audio-settings-panel" :model="selectedAudioModel(item)" :model-value="audioParameterValues(item)" @update:model-value="updateAudioParameters(item, $event)" :disabled="item.audioBusy" />
                </template>
              </template>
              <div class="panel-feedback" role="status">
                <p v-if="item.audioError || (item.audioMode !== 'reference' && audioCatalogError)">{{ item.audioError || audioCatalogError }}</p>
                <p v-else-if="item.audioMode !== 'reference' && selectedAudioModel(item) && !selectedAudioModel(item)?.available">所选模型尚未就绪，可先配置参数。</p>
              </div>
            </template>
          </template>
        </section>
        </Teleport>
      </article>
      <article v-for="node in visibleFlowNodes" :key="node.id" :data-canvas-node="node.id" class="canvas-object canvas-card workflow-card"
        :class="{ 'canvas-selected': selectedIds.includes(node.id), 'workflow-card-disabled': node.enabled === false, 'creative-card': node.kind === 'agent' && node.config.textOutput === true, 'workflow-card-processing': nodeProcessing(node.id) }" :style="canvas.position(node.id)" @pointerdown="workflowPointerDown($event,node)">
        <button v-if="node.kind !== 'resource'" class="workspace-port port-in" data-card-port="in" :data-card-id="node.id"
          aria-label="输入：控制与材料" title="输入：控制与材料" @pointerdown.stop @click.stop="action(() => connectPort(node.id))"><v-icon icon="mdi-link-variant" size="13"/></button>
        <button class="workspace-port port-out" data-card-output="out" :data-card-id="node.id"
          aria-label="输出：控制与材料" title="输出：控制与材料" @pointerdown.stop="beginPort($event, node.id)" @click.stop="armPortFromKeyboard($event, node.id)"><v-icon icon="mdi-link-variant" size="13"/></button>
        <button v-if="renamingNodeId !== node.id" class="canvas-drag-handle" :aria-label="node.title || '流程节点'" @click="!$event.detail && selectNodeForPanel(node.id)" @dblclick.stop="action(() => beginRename(node))" @keydown="nudgeCard($event,node.id)">
          <v-icon :icon="nodeIcon(node)" size="16"/><span class="workflow-node-name" :title="node.title">{{ node.title || workspaceDefinition?.capabilities[node.kind]?.label || node.kind }}</span>
          <!-- §2.1: 硬闸 / 需确认 / 已禁用 are states on the title row, not new node types. -->
          <span v-if="node.gate === true || node.config?.gate === true" class="workflow-title-badge gate">硬闸</span>
          <span v-if="node.approval === true || node.config?.approval === true" class="workflow-title-badge approval">需确认</span>
          <span v-if="node.enabled === false" class="workflow-title-badge disabled">已禁用</span>
          <span v-if="currentNodeActivity?.itemLists?.[node.id]?.expanded" class="workflow-title-badge">{{ instanceRows.get(node.id)?.length ?? 0 }} 项</span>
        </button>
        <div v-else class="canvas-drag-handle canvas-rename-row">
          <v-icon :icon="nodeIcon(node)" size="16"/>
          <input :ref="setRenameInput" v-model="renameDraft" class="canvas-rename-input" :aria-label="`改名 ${node.title || '节点'}`"
            @pointerdown.stop @click.stop @dblclick.stop @keydown="renameKeydown($event, node)" @blur="commitRename(node)" />
        </div>
        <div class="canvas-card-frame" data-canvas-card-body>
          <span v-if="node.kind !== 'resource' && workflowWire?.pointer !== undefined && workflowWire.from !== node.id" class="canvas-input-hit-area" data-card-port="in" :data-card-id="node.id" aria-hidden="true" />
          <div class="workflow-card-body canvas-text-card" :data-audio-preview="cardPreviews.get(node.id)?.mode === 'audio' || undefined"
            :data-run-state="nodeRunStates?.[node.id]"
            :class="{ 'workflow-card-succeeded': nodeRunStates?.[node.id] === 'succeeded', 'workflow-card-failed': nodeRunStates?.[node.id] === 'failed' }"
            tabindex="0" @keydown.enter.self.prevent="!busy && openNodeEditor(node)" @dblclick.stop="!busy && openNodeEditor(node)"
            @mouseenter="showNodeTip(node, $event)" @mousemove="moveNodeTip($event)" @mouseleave="hideNodeTip">
            <Transition name="node-water" appear>
              <WorkbenchRunningWater v-if="nodeRunStates?.[node.id] === 'running'" />
            </Transition>
            <span v-if="nodeRunBadges[node.id]" class="node-run-badge" :class="{ 'node-run-badge-dot': !nodeRunBadges[node.id]?.text }"
              :data-run-state="nodeRunStates?.[node.id]" role="status" :aria-live="nodeRunBadges[node.id]?.live ? 'off' : 'polite'"
              :aria-label="nodeRunBadges[node.id]?.description">
              {{ nodeRunBadges[node.id]?.text }}
            </span>
            <div v-if="nodeRunDetail(node.id)" class="node-run-detail">
              <div v-if="nodeRunProgress(node.id)" class="node-run-progress" role="progressbar"
                :aria-label="`${node.title || '节点'} 进度`" :aria-valuenow="nodeRunProgress(node.id)!.current" :aria-valuemin="0" :aria-valuemax="nodeRunProgress(node.id)!.total ?? 100">
                <span class="node-run-progress-bar" :style="{ width: `${nodeRunProgress(node.id)!.percent ?? 0}%` }" />
                <span class="node-run-progress-text">{{ nodeRunProgress(node.id)!.text }}</span>
              </div>
              <p v-if="nodeRunOutputs[node.id]" class="node-run-line" :title="nodeRunOutputs[node.id]">{{ nodeRunOutputs[node.id] }}</p>
              <p v-if="showRunReason(node.id)" class="node-run-reason" :title="nodeRunReasons[node.id]">{{ nodeRunReasons[node.id] }}</p>
              <p v-if="stalledNodes[node.id]" class="node-run-stall">已 {{ stalledNodes[node.id] }} 分钟无新输出</p>
            </div>
            <WorkbenchInstanceRows v-if="currentNodeActivity && (currentNodeActivity.itemLists?.[node.id] || instanceRows.get(node.id)?.some(row => row.maxRounds))"
              :rows="instanceRows.get(node.id) ?? []" :run-id="currentNodeActivity.runId" :list="!!currentNodeActivity.itemLists?.[node.id]"
              :expanded="currentNodeActivity.itemLists?.[node.id]?.expanded" :reason="currentNodeActivity.itemLists?.[node.id]?.reason"
              :waits="itemWaits.get(node.id)" :retryable="canRetryInstance" :busy="retryingInstance" :labels="workspaceDefinition?.nodeStates"
              @retry="row => action(() => retryItem(row))" @recheck="action(() => editRepairDraft(node.id))"/>
            <button v-if="recheckNode === node.id" type="button" class="canvas-card-action" @pointerdown.stop @click.stop="action(() => recheckRepairDraft(node.id))">重验草案</button>
          <p v-else-if="producesWorkbenchText(node) && ((textPreviews[node.id] && !hasExplicitOutputSelection(node.id)) || !cardPreviews.has(node.id))" class="node-text-preview" :class="{muted:!nodeText(node).trim()}" :style="{ fontSize: `${textSize(node.id)}px` }">{{ nodeText(node) || emptyTextCard(node) }}</p>
            <p v-else-if="node.kind === 'resource' && !cardPreviews.has(node.id)" class="node-text-preview" :class="{muted:!node.config.paths?.length}">{{ node.config.paths?.join('\n') || '双击填写项目资源路径' }}</p>
            <template v-else>
              <template v-if="cardPreviews.get(node.id)">
                <img v-if="cardPreviews.get(node.id)!.mode === 'image'" :key="cardPreviews.get(node.id)?.url" class="card-inline-preview" :src="cardPreviews.get(node.id)?.url" :alt="node.title" draggable="false" @error="markArtifactPreviewFailed(node.id)" />
                <video v-else-if="cardPreviews.get(node.id)!.mode === 'video'" :key="cardPreviews.get(node.id)?.url" class="card-inline-preview" :src="cardPreviews.get(node.id)?.url" preload="metadata" muted playsinline @error="markArtifactPreviewFailed(node.id)" />
                <WorkbenchAudioPreview v-else-if="cardPreviews.get(node.id)!.mode === 'audio'" :key="cardPreviews.get(node.id)?.url"
                  :src="cardPreviews.get(node.id)?.url ?? ''" :label="`试听 ${node.title || '音频产物'}`"
                  @unavailable="markArtifactPreviewFailed(node.id)" />
                <pre v-else-if="cardPreviews.get(node.id)!.mode === 'text'" class="card-inline-text" :class="{ truncated: (cardPreviews.get(node.id) as any).truncated }">{{ (cardPreviews.get(node.id) as any).text }}</pre>
                <span v-else class="card-inline-empty">{{ (cardPreviews.get(node.id) as any).reason }}</span>
              </template>
              <span v-else>{{ workspaceDefinition?.capabilities[node.kind]?.label || node.kind }}<template v-if="node.enabled === false"> · 已停用</template></span>
            </template>
          </div>
          <button type="button" class="canvas-resize-handle" :aria-label="`调整 ${node.title || '流程节点'} 的大小`" @pointerdown.stop="beginResizeCard($event, node.id)" @keydown="resizeCardWithKeyboard($event, node.id)" />
        </div>
        <div class="canvas-badges">
          <div v-if="nodeBadge(node).inputCount" class="canvas-badge-group canvas-badge-in"
            role="group" :aria-label="`输入材料 ${nodeBadge(node).inputCount} 份`">
            <button v-for="(icon, index) in nodeBadge(node).inputIcons" :key="index" type="button" class="canvas-badge"
              :aria-label="`第 ${index + 1} 份输入材料`" :title="`第 ${index + 1} 份输入材料`"
              @pointerdown.stop @click.stop="selectNodeForPanel(node.id)">
              <v-icon :icon="icon" size="14" aria-hidden="true" />
            </button>
          </div>
          <div v-if="outputChoicesByNode.get(node.id)?.length" class="canvas-badge-group canvas-badge-out"
            role="group" :aria-label="`产物 ${outputChoicesByNode.get(node.id)?.length} 份`">
            <button v-for="choice in outputChoicesByNode.get(node.id)" :key="choice.id" type="button" class="canvas-badge"
              :aria-label="choice.artifact ? `预览 ${choice.name}` : `${choice.name} 尚未生成`" :title="choice.path || choice.name"
              :aria-pressed="selectedOutputByNode.get(node.id)?.id === choice.id"
              @pointerdown.stop @click.stop="selectOutput(node.id, choice)">
              <v-icon :icon="choice.icon" size="14" aria-hidden="true" />
            </button>
          </div>
        </div>
      </article>
      <div v-for="item in visibleVideoItems" :key="item.id" class="canvas-object" :data-canvas-node="item.id" :class="{'creation-stage':item.id===activeVideoId,'canvas-card':item.id!==activeVideoId,'canvas-selected':selectedIds.includes(item.id)}" :style="canvas.position(item.id)" @pointerdown="cardPointerDown($event,item)" @contextmenu="openCardMenu($event,item)">
        <template v-if="workspaceGraph">
        <button class="workspace-port port-in" :data-card-port="'in'" :data-card-id="item.id" aria-label="输入：控制与材料" title="输入：控制与材料" @pointerdown.stop @click.stop="action(() => connectPort(item.id))"><v-icon icon="mdi-link-variant" size="13"/></button>
        <button v-if="item.id!==activeVideoId" class="workspace-port port-out" data-card-output="out" :data-card-id="item.id" aria-label="输出：控制与材料" title="输出：控制与材料" @pointerdown.stop="beginPort($event,item.id)" @click.stop="armPortFromKeyboard($event,item.id)"><v-icon icon="mdi-link-variant" size="13"/></button>
        </template>
        <button class="canvas-drag-handle" :aria-label="`移动${item.title}`" @click="!$event.detail && openMediaPanel(item)" @keydown="nudgeCard($event,item.id)"><v-icon icon="mdi-video-outline" size="16" />{{ item.title }}</button>
        <div class="canvas-card-frame" data-canvas-card-body>
          <span v-if="workflowWire?.pointer !== undefined && workflowWire.from !== item.id" class="canvas-input-hit-area" data-card-port="in" :data-card-id="item.id" aria-hidden="true" />
          <div class="preview-stage" tabindex="0" @dblclick.stop="!canvasVideoUrl(item) && !item.jobId && pickCanvasAsset(item)" @keydown.enter.self.prevent="!canvasVideoUrl(item) && !item.jobId && pickCanvasAsset(item)">
            <MediaVideoPlayer v-if="item.id===activeVideoId && canvasVideoUrl(item)" :key="item.id" :src="canvasVideoUrl(item)!" />
            <video v-else-if="canvasVideoUrl(item)" class="passive-video" draggable="false" :src="canvasVideoUrl(item)" preload="metadata" />
            <div v-else class="preview-empty">
              <v-icon :icon="item.id === activeVideoId && selected ? 'mdi-movie-open-outline' : 'mdi-play-box-outline'" size="32" />
              <template v-if="item.id === activeVideoId && selected">
                <VideoGenerationProgress v-if="['running', 'queued'].includes(selected.status)" :job="selected" />
                <h2 v-else>{{ snapshot?.states[selected.status]?.label || selected.status }}</h2>
                <p v-if="selected.error">{{ selected.error }}</p>
              </template>
              <p v-else-if="!item.jobId">双击上传视频</p>
            </div>
          </div>
          <button type="button" class="canvas-resize-handle" :aria-label="`调整 ${item.title} 的大小`" @pointerdown.stop="beginResizeCard($event, item.id)" @keydown="resizeCardWithKeyboard($event, item.id)" />
        </div>
        <div v-if="item.id===activeVideoId && selected" class="result-details"><div class="result-actions"><v-chip v-if="canvasVideoUrl(item)" size="small" variant="tonal">{{ snapshot?.states[selected.status]?.label || selected.status }}</v-chip><span class="video-hint">{{ selected.width }} × {{ selected.height }} · {{ ((selected.frames || 0)/24).toFixed(2) }} 秒</span><v-spacer /><v-btn v-if="selected.videoUrl" :href="managerResourceUrl(selected.videoUrl)" :download="`${selected.id}.mp4`" variant="outlined" size="small" prepend-icon="mdi-download">下载</v-btn><v-btn variant="text" size="small" @click="copyPrompt(selected)">复制提示词</v-btn><v-btn variant="tonal" size="small" @click="reuse(selected)">复用参数</v-btn><v-btn v-if="selected.status==='queued'" variant="text" size="small" :disabled="busy" @click="cancelSelected">取消排队</v-btn></div><details class="result-prompt"><summary>生成提示词</summary><p class="video-prompt">{{ selected.prompt }}</p></details></div>
      <Teleport v-if="viewport" :to="viewport">
      <section v-if="item.id===activeVideoId && activeVideo" v-show="openPanelId===item.id" class="composer media-floating-panel" :style="floatingPanelStyle(item.id, 630)" @pointerdown.stop @wheel.stop @contextmenu.stop aria-label="视频创作">

        <div class="mode-tabs" role="group" aria-label="生成模式">
          <button v-for="tab in [{id:'text',label:'文生视频'},{id:'image',label:'首尾帧'},{id:'reference',label:'多模态参考'}]" :key="tab.id" :class="{active:mode===tab.id}" :aria-pressed="mode===tab.id" @click="setMode(tab.id)">{{ tab.label }}</button>
        </div>
        <div class="composer-body">
          <CanvasAttachments :items="linkedTextTiles(activeVideo.id)" @remove="source => action(() => removeContentLink(source, activeVideoId))"/>
          <v-textarea v-if="!cloudVideo" v-model="prompt"
            :label="mode === 'text' ? '描述画面中的主体、动作和镜头。' : '描述画面和参考素材的用法。'"
            rows="3" max-rows="5" auto-grow variant="plain" :maxlength="12000" hide-details />
          <div v-if="mode === 'image'" class="frame-pair">
            <div v-for="first in [true,false]" :key="String(first)" class="frame-slot">
              <CanvasAttachments v-if="first ? firstFrame : lastFrame" :items="[{key:first?'first':'last',name:(first?firstName:lastName) || (first?'首帧':'尾帧'),role:first?'首帧':'尾帧',kind:'image',url:'data:image/png;base64,'+(first?firstFrame:lastFrame)}]" @remove="clearImage(first)"/>
              <label v-else class="reference-upload frame-add">
                {{ first ? '＋ 首帧' : '＋ 尾帧' }}
                <input type="file" accept="image/png,image/jpeg,image/webp,image/gif" :aria-label="first ? '上传首帧' : '上传尾帧'" @change="event => loadImage(event, first)" />
              </label>
            </div>
          </div>
          <v-btn v-if="mode==='image' && firstFrame && lastFrame" variant="text" size="small" prepend-icon="mdi-swap-horizontal" @click="swapFrames">交换首尾帧</v-btn>
          <section v-if="mode==='reference'" class="reference-section" aria-label="参考素材">
            <div class="reference-add">
              <label v-for="kind in referenceKinds" :key="kind.id" class="reference-upload"><v-icon :icon="kind.icon" size="20" />{{ kind.label }}<input type="file" :accept="kind.accept" multiple :disabled="uploading" :aria-label="`添加${kind.label}`" @change="event => uploadReferences(event, kind.id)" /></label>
            </div>
            <details class="asset-help"><summary>素材要求</summary><p class="video-hint">图片最多 9 张 PNG，每张 9 MB；视频最多 3 段 24 FPS、2–15 秒 MP4，每段 64 MB；音频最多 3 段不超过 15 秒的 WAV，每段 16 MB。</p></details>
            <v-progress-linear v-if="uploading" indeterminate color="primary" />
            <CanvasAttachments :items="referenceTiles" :disabled="uploading" @remove="removeReferenceById"/>
            <details v-if="references.length" class="asset-help">
              <summary>插入素材标记</summary>
              <button v-for="tag in referenceTags().keys()" :key="tag" type="button" class="text-action" @click="prompt += ' '+tag+' '">{{ tag }}</button>
            </details>
            <v-checkbox v-if="references.some(a=>a.kind==='video' && a.hasAudio)" :model-value="referenceVideoSound" label="使用参考视频的原声" hide-details density="compact" @update:model-value="setVideoSound" />
          </section>

        </div>
        <AutoDlFields v-if="cloudOption" :key="cloudOption.id" v-model="cloudValues" :rules="cloudOption.workflow.input_rules" :upload-media="uploadCloudMedia" />
        <div class="panel-feedback" role="status">
          <p v-if="inputProblem" class="input-warning">{{ inputProblem }}</p>
          <p v-else-if="!cloudVideo && snapshot && !snapshot.online && videoInputPrompt.trim()">提交时会启动所选电脑的生成服务。</p>
        </div>
        <div class="composer-toolbar panel-toolbar">
          <ComputerModelPicker compact label="选择视频模型" :open="openPopover==='video-model'"
            @update:open="updatePopover('video-model',$event)" :device-id="serviceDeviceId" :computers="computers"
            :model-id="model" :model-label="cloudOption?.label || availableModels.find(row => row.id === model)?.label" :disabled="serviceBusy"
            :load-models="(device, signal) => loadModelOptions('video', device, signal)"
            :choose="(device, id) => chooseMediaModel(undefined, device, id)" />
          <v-menu v-if="!cloudOption" :model-value="openPopover==='video-format'" @update:model-value="updatePopover('video-format',$event)" :close-on-content-click="false" location="top" offset="8" max-width="400">
            <template #activator="{ props }"><button v-bind="props" class="media-picker" aria-label="视频参数"><v-icon icon="mdi-rectangle-outline" size="16" />{{ selectedRatio?.label || `${width}×${height}` }} / {{ duration }}s / {{ selectedResolution?.label || '自定义' }}<v-icon icon="mdi-chevron-down" size="16" /></button></template>
            <v-card class="parameter-popover"><v-card-text>
          <div class="duration-control">
            <div class="field-label"><span>时长</span><output>{{ duration }} 秒</output></div>
            <v-slider v-model="frames" :min="22" :max="260" :step="17" aria-label="视频时长" :aria-valuetext="`${duration} 秒`" color="accent" track-color="primary" thumb-size="14" hide-details thumb-label><template #thumb-label="{ modelValue }">{{ (modelValue / 24).toFixed(2) }} 秒</template></v-slider>
            <div class="duration-bounds"><span>0.92 秒</span><span>10.83 秒</span></div>
          </div>
          <div><div class="field-label">比例 <span>{{ width }} × {{ height }}</span></div><div class="ratio-options"><button v-for="ratio in ratios" :key="ratio.label" :class="{active:selectedRatio?.label===ratio.label}" :aria-pressed="selectedRatio?.label===ratio.label" @click="applyRatio(ratio)"><span class="ratio-shape" :style="{aspectRatio:`${ratio.width}/${ratio.height}`}" />{{ ratio.label }}</button></div></div>
          <div class="resolution-control">
            <div class="field-label"><span>清晰度</span><span>{{ selectedResolution?.label || '自定义' }}</span></div>
            <div class="resolution-options"><button v-for="item in resolutions" :key="item.edge" :class="{active:selectedResolution?.edge===item.edge}" :aria-pressed="selectedResolution?.edge===item.edge" :disabled="!resolutionAllowed(item.edge)" @click="applyResolution(item.edge)">{{ item.label }}</button></div>

            <p v-if="mode === 'image'" class="resolution-hint">首尾帧会等比缩放至 {{ width }} × {{ height }}，空白处补黑边。</p>
          </div>

            </v-card-text></v-card>
          </v-menu>
          <v-btn v-if="!cloudVideo" size="small" variant="text" :prepend-icon="generateAudio ? 'mdi-volume-high' : 'mdi-volume-off'" :aria-pressed="generateAudio" @click="generateAudio=!generateAudio">{{ generateAudio ? '生成声音' : '无声' }}</v-btn>
          <v-btn v-if="!cloudVideo" size="small" variant="text" :aria-pressed="quickGeneration" :disabled="!selectedWorkflow" prepend-icon="mdi-lightning-bolt" @click="quickGeneration=!quickGeneration">{{ quickGeneration ? '快速' : '标准' }}</v-btn>
          <button type="button" class="workflow-action" :aria-label="mediaStep(item) ? '更新流程参数' : '加入工作流'" :title="mediaStep(item) ? '更新流程参数' : '加入工作流'" @click="action(()=>configureMediaStep(item))"><v-icon icon="mdi-source-branch" size="16" /><span>{{mediaStep(item) ? "更新流程参数" : "加入工作流"}}</span></button>
          <v-btn class="generate-button panel-send" size="small" variant="flat" icon="mdi-send-variant-outline" aria-label="生成视频" :disabled="busy || uploading || (!cloudVideo && !videoInputPrompt.trim()) || !!inputProblem" :loading="busy" @click="action(submit)" />
        </div>
      </section>
      </Teleport>
      </div>
      </div>
      <div v-if="toolbarNode" class="canvas-toolbar" role="toolbar" :aria-label="`${toolbarNode.title || '节点'}工具`" :style="toolbarStyle" @pointerdown.stop @click.stop>
        <template v-if="toolbarNode.config.textOutput === true">
          <button type="button" aria-label="缩小字号" title="缩小字号" @click="action(async () => stepTextSize(toolbarNode!, -1))">A-</button>
          <button type="button" aria-label="放大字号" title="放大字号" @click="action(async () => stepTextSize(toolbarNode!, 1))">A+</button>
        </template>
        <button type="button" :aria-label="isCliNode(toolbarNode) || toolbarNode.kind === 'resource' ? '预览内容' : '编辑内容'"
          :disabled="busy" @click="openNodeEditor(toolbarNode)">{{ isCliNode(toolbarNode) || toolbarNode.kind === 'resource' ? '预览' : '编辑' }}</button>
        <button type="button" aria-label="下载内容" title="下载内容" @click="action(() => downloadNodeContent(toolbarNode!))">下载</button>
      </div>
      <div v-if="nodeTip" class="canvas-node-tip" role="tooltip" :style="{ left: `${nodeTip.x}px`, top: `${nodeTip.y}px` }">
        <strong>{{ nodeTip.title }}</strong>
        <span v-if="nodeTip.head">{{ nodeTip.head }}</span>
        <small>{{ nodeTip.meta }}</small>
      </div>
      <!-- 参数浮层是 video-workspace 的直接子层：不在 canvas-world 内，所以既不受画布
           transform 影响，也不会继承 canvas-world 的 pointer-events:none。 -->
      <div v-if="selectedWorkflowNode && openPanelId === selectedWorkflowNode.id" class="composer workflow-node-parameters" role="dialog"
        :aria-label="`${selectedWorkflowNode.title || '节点'}参数`" :style="parameterPanelStyle" @pointerdown.stop @contextmenu.stop @wheel.stop>
<div class="workflow-parameters-scroll">
          <WorkbenchPanel ref="nodeInspector" :key="projectId + ':' + mediaCanvasId + ':' + parameterNodeId" mode="node" @cli-settings="openCliCatalog" @run-selected="focusedRunId = $event" @run-activity="applyPanelRunActivity" @prerequisites-rerun="nodeId => rememberUpstreamReset(nodeId, false)" :project-id="projectId" :canvas-id="mediaCanvasId" :upstream-mode="upstreamMode(parameterNodeId)"
            :generation-models="workflowGenerationModels" :live-canvas="workspaceGraph" :live-definition="workspaceDefinition"
            :node-id="parameterNodeId" :material-inputs="selectedWorkflowNode.inputs" :prompt-attachments="promptAttachments"
            @preview-attachment="previewPromptAttachment"
            :commit="saveInspectorDraft" :prepare-run="prepareNodeRun" :wait-for-node-save="waitForNodeSave" :save-result="saveNodeResult" :content-count="contentRefs.get(parameterNodeId)?.length"
            :notify-node-save-failure="message => { notice = message }" @run-error="showCanvasRunError">
            <template #references>
              <div v-if="pendingInput && pendingInput.to === parameterNodeId" class="canvas-reference-chips" role="group" aria-label="选择上游材料">
                <button v-for="key in pendingInput.keys" :key="key" @click="action(() => confirmPendingInput(key))">{{ key.startsWith('auto-file/') ? key.slice('auto-file/'.length) : key }}</button>
                <button @click="pendingInput=undefined">取消</button>
              </div>
              <CanvasAttachments ref="panelAttachmentPreview" :items="workflowAttachments" :addable="selectedWorkflowNode.config.textOutput === true" :disabled="busy" @add="openAttachmentPicker" @remove="removePanelAttachment"/>
            </template>
            <template #artifacts>
              <details v-for="group in nodeArtifactGroups" :key="group.label" class="canvas-node-artifacts" :open="group.open">
                <summary>{{ group.label }}（{{ group.files.length }}）</summary>
                <a v-for="artifact in group.files" :key="artifact.id" :href="managerResourceUrl(artifact.href)" :title="artifact.path" target="_blank" rel="noopener noreferrer">
                  <v-icon :icon="artifactKindIcons[artifactKind(artifact.path)]" size="16" aria-hidden="true"/>
                  <span>{{ artifact.name }}<small v-if="artifact.existing">现有文件</small></span>
                  <v-icon icon="mdi-open-in-new" size="14" aria-hidden="true"/>
                </a>
              </details>
              <details v-if="isCliNode(selectedWorkflowNode) && (!nodeArtifacts.length || selectedCliResult)"
                class="canvas-node-artifacts" :open="!nodeArtifacts.length">
                <summary>执行结果</summary>
                <template v-if="selectedCliResult?.result">
                  <p>{{ cliResultHeading(selectedCliResult.result) }}</p>
                  <pre class="text-wrap pa-2">{{ cliResultBody(selectedCliResult.result) }}</pre>
                  <small v-if="selectedCliResult.result.truncated">仅显示部分输出，可查看原运行记录。</small>
                  <a v-if="selectedCliResult.result.fileAvailable" :href="nodeResultFileHref(selectedCliResult.runId, parameterNodeId, true)" download="执行结果.txt">
                    <v-icon icon="mdi-format-text" size="16" aria-hidden="true"/>
                    <span>执行结果.txt</span><v-icon icon="mdi-download" size="16" aria-hidden="true"/>
                  </a>
                </template>
                <p v-else>{{ selectedCliResult?.loading ? '正在读取执行结果…' :
                  selectedCliResult ? '执行结果暂不可读，可查看原运行记录。' :
                  nodeProcessing(parameterNodeId) ? '等待命令输出…' : '尚未执行' }}</p>
                <button v-if="selectedCliResult" type="button" class="text-primary pa-2" :disabled="busy"
                  @click="action(() => openMediaCanvas(mediaCanvasId, selectedCliResult!.runId))">查看原运行日志</button>
              </details>
            </template>
          </WorkbenchPanel>
        </div>
      </div>
      <v-dialog :model-value="!!attachmentPicker" max-width="560" :persistent="addingProjectAttachments"
        @update:model-value="open => { if (!open) attachmentPicker = undefined; }">
        <v-card v-if="attachmentPicker" aria-label="添加附件">
          <v-card-title class="d-flex align-center justify-space-between">
            <span>添加附件</span>
            <v-btn icon="mdi-close" variant="text" size="small" aria-label="关闭附件选择" :disabled="addingProjectAttachments" @click="attachmentPicker = undefined" />
          </v-card-title>
          <v-tabs v-model="attachmentPickerTab" density="compact" color="primary" :disabled="addingProjectAttachments" aria-label="附件来源">
            <v-tab value="files" prepend-icon="mdi-folder-outline">项目文件</v-tab>
            <v-tab value="parameters" prepend-icon="mdi-variable">画布参数</v-tab>
          </v-tabs>
          <WorkbenchProjectResources v-show="attachmentPickerTab === 'files'" :key="attachmentPicker.project + ':' + attachmentPicker.node" picker
            :project-id="attachmentPicker.project" :importing="addingProjectAttachments"
            @changed="projectResourcesPanel?.refresh()" @import="attachProjectResources" />
          <section v-if="attachmentPickerTab === 'parameters'" class="parameter-attachment-picker" aria-label="选择画布参数">
            <v-text-field v-if="attachmentParameters.size" v-model="parameterSearch" label="搜索画布参数"
              prepend-inner-icon="mdi-magnify" variant="outlined" density="compact" hide-details />
            <div class="parameter-attachment-list">
              <label v-for="row in filteredParameters" :key="row.name" class="parameter-attachment-row">
                <input type="checkbox"
                  :checked="attachedParameterNames.has(row.name) || selectedParameters.includes(row.name)"
                  :disabled="attachedParameterNames.has(row.name) || addingProjectAttachments"
                  @change="toggleAttachmentParameter(row.name, ($event.target as HTMLInputElement).checked)" />
                <span><strong>{{ row.name }}</strong><small>{{ parameterTypeLabels[row.type] }} · {{ row.value === '' ? '无默认值' : row.value }}</small></span>
                <small v-if="attachedParameterNames.has(row.name)">已添加</small>
              </label>
              <p v-if="!filteredParameters.length" class="parameter-attachment-empty">{{ attachmentParameters.size
                ? '没有匹配的画布参数' : '请先在画布左上角添加参数。' }}</p>
            </div>
            <div class="parameter-attachment-actions">
              <v-btn size="small" variant="tonal" color="primary" :loading="addingProjectAttachments"
                :disabled="!selectedParameters.length" @click="addPanelAttachments([], selectedParameters)">添加附件（{{ selectedParameters.length }}）</v-btn>
            </div>
          </section>
          <v-alert v-if="attachmentPickerError" type="error" density="compact" class="ma-3">{{ attachmentPickerError }}</v-alert>
        </v-card>
      </v-dialog>
      <div v-if="nodeEditorNode" class="canvas-editor-backdrop" @pointerdown.self="!busy && closeNodeEditor()">
        <section class="canvas-editor" role="dialog" aria-modal="true" :aria-label="`${nodeEditorNode.title || '节点'}内容`"
          @pointerdown.stop @wheel.stop @keydown.stop @keydown.esc="!busy && closeNodeEditor()">
          <header>
            <v-tabs :model-value="nodeEditorTabId" class="canvas-editor-tabs" aria-label="节点产物" color="primary"
              height="36" show-arrows :disabled="busy || !!nodeHistoryPending" @update:model-value="selectNodePreview">
              <v-tab v-for="tab in nodeEditorTabs" :key="tab.id" :value="tab.id" :title="tab.path || tab.name">
                <span>{{ tab.name }}</span>
              </v-tab>
            </v-tabs>
            <template v-if="nodeEditorTextLoaded || nodeHistoryPreview || previewCliResult?.result">
              <span class="canvas-editor-size">{{ nodeEditorSize }}px</span>
              <button type="button" aria-label="缩小字号" @click="nodeEditorSize = Math.max(11, nodeEditorSize - 1)">A-</button>
              <button type="button" aria-label="放大字号" @click="nodeEditorSize = Math.min(34, nodeEditorSize + 1)">A+</button>
            </template>
            <button v-if="nodeHistoryPreview" type="button" :disabled="busy" @click="nodeHistoryPreview=undefined">返回当前产物</button>
            <button v-else-if="nodeEditorWritable" type="button" aria-label="保存内容" :disabled="busy" @click="action(() => saveNodeEditor())">{{ busy ? '保存中…' : '保存' }}</button>
            <a v-else-if="nodeEditorTab?.artifact" :href="managerResourceUrl(nodeEditorTab.artifact.href)" :download="nodeEditorTab.name">下载</a>
            <button type="button" aria-label="关闭内容窗口" :disabled="busy" @click="closeNodeEditor">关闭</button>
          </header>
          <p v-if="nodeHistoryPreview" class="canvas-editor-history-note">历史版本 · {{ nodeHistoryPreview.name }}</p>
          <div class="canvas-editor-content">
            <textarea v-if="nodeHistoryPreview" :value="nodeHistoryPreview.text" readonly :style="{ fontSize: `${nodeEditorSize}px` }" :aria-label="`${nodeHistoryPreview.name}全文`" />
            <textarea v-else-if="nodeEditorTextLoaded" :key="nodeEditorTabId" v-model="nodeEditorDraft" :readonly="busy || !nodeEditorWritable"
              :style="{ fontSize: `${nodeEditorSize}px` }" :aria-label="`${nodeEditorTab?.name || '节点'}全文`" />
            <textarea v-else-if="previewCliResult?.result" :value="`${cliResultHeading(previewCliResult.result)}\n\n${cliResultBody(previewCliResult.result)}`"
              readonly :style="{ fontSize: `${nodeEditorSize}px` }" aria-label="执行结果全文" />
            <div v-else :key="nodeEditorTabId" class="canvas-editor-preview">
              <p v-if="nodeEditorLoading || previewCliResult?.loading" role="status">正在读取内容…</p>
              <p v-else-if="nodeEditorFileFailed" role="alert">无法预览此文件，可下载查看。</p>
              <img v-else-if="nodeEditorFile?.mode === 'image'" :src="nodeEditorFile.url" :alt="nodeEditorTab?.name" @error="nodeEditorFileFailed = true" />
              <video v-else-if="nodeEditorFile?.mode === 'video'" :src="nodeEditorFile.url" controls playsinline @error="nodeEditorFileFailed = true" />
              <audio v-else-if="nodeEditorFile?.mode === 'audio'" :src="nodeEditorFile.url" controls @error="nodeEditorFileFailed = true" />
              <p v-else-if="nodeEditorFile?.mode === 'none'">{{ nodeEditorFile.reason }}</p>
              <p v-else-if="nodeEditorError"><button type="button" @click="selectNodePreview(nodeEditorTabId)">重试读取</button></p>
              <p v-else-if="nodeEditorTab?.kind === 'cli'">{{ previewCliResult ? '执行结果暂不可读，可查看原运行记录。' : '暂无执行结果。' }}</p>
              <p v-else>{{ nodeEditorTab?.kind === 'file' ? '产物尚未生成。' : '请先在节点参数中填写项目资源路径。' }}</p>
            </div>
            <WorkbenchNodeHistory :versions="nodeHistoryRows" :selected-id="nodeHistoryPreview?.id ?? nodeHistoryCurrent" :current-id="nodeHistoryCurrent"
              :pending-id="nodeHistoryPending" :loading="nodeHistoryLoading" :loading-more="nodeHistoryLoadingMore"
              :has-more="!!nodeHistoryCursor" :error="nodeHistoryError"
              @select="id => action(() => selectNodeTextVersion(id))" @load-more="loadNodeHistory(true)" @retry="loadNodeHistory()"/>
          </div>
          <p v-if="nodeEditorError" class="canvas-editor-error" role="alert">{{ nodeEditorError }}</p>
        </section>
      </div>
      <aside v-if="showLibrary" id="video-history-panel" class="output-library" aria-label="我的作品">
        <div class="library-toolbar"><h2>我的作品 <span>{{ snapshot?.jobs.length || 0 }}</span></h2><v-btn icon="mdi-close" variant="text" size="small" aria-label="关闭作品历史" @click="showLibrary=false" /><v-btn variant="text" size="small" prepend-icon="mdi-refresh" :disabled="busy" @click="refresh(true)">刷新</v-btn></div>
        <div class="library-filters"><v-select v-model="filter" :items="[{title:'全部',value:'all'},{title:'进行中',value:'pending'},{title:'已完成',value:'succeeded'},{title:'失败',value:'failed'}]" label="状态" hide-details density="compact" variant="outlined" /><v-text-field v-model="search" label="搜索提示词" prepend-inner-icon="mdi-magnify" hide-details density="compact" variant="outlined" clearable /></div>
        <p v-if="!filteredJobs.length" class="library-empty">{{ snapshot?.jobs.length ? '没有匹配的作品' : '生成的视频将保存在这里' }}</p>
        <div class="video-library"><button v-for="job in filteredJobs" :key="job.id" class="work-card" :class="{selected: selected?.id===job.id}" :aria-pressed="selected?.id===job.id" @click="addJobToCanvas(job)"><div class="work-thumbnail"><img v-if="job.imageUrl" :src="managerResourceUrl(job.imageUrl)" alt="生成图片" /><video v-else-if="job.videoUrl" :src="managerResourceUrl(job.videoUrl)" muted preload="metadata" tabindex="-1" /><v-icon v-else icon="mdi-movie-open-outline" size="30" /><span class="work-status">{{ snapshot?.states[job.status]?.label || job.status }}</span></div><p>{{ job.prompt }}</p><time>{{ new Date(job.createdAt).toLocaleString() }}</time></button></div>
      </aside>
      <div v-if="contextMenu" class="canvas-menu" role="menu" aria-label="画布右键菜单" :style="{left:contextMenu.x+'px',top:contextMenu.y+'px'}" @pointerdown.stop>
        <button v-if="contextMenu.groupId || contextMenu.selection" role="menuitem" :disabled="busy" @click="runCanvasSelection(contextMenu?.groupId)"><v-icon icon="mdi-play" size="17" />{{ contextMenu.groupId ? '运行此组' : selectedIds.length === 1 ? '运行此节点' : '运行所选节点' }}</button>
        <template v-if="contextMenu.selection">
          <button v-if="upstreamResetTarget" role="menuitem" :disabled="busy" @click="toggleUpstreamReset(upstreamResetTarget.id)"><v-icon icon="mdi-backup-restore" size="17" />{{ upstreamMode(upstreamResetTarget.id) === 'rerun' ? '取消重跑前置节点' : '清除所有前置运行状态' }}</button>
          <button v-if="selectedIds.length > 1" role="menuitem" :disabled="busy" @click="action(createGroup)"><v-icon icon="mdi-group" size="17" />打组</button>
          <button role="menuitem" :disabled="busy || uploading" @click="action(() => duplicateSelection(false))"><v-icon icon="mdi-content-copy" size="17" />复制节点</button>
          <button role="menuitem" :disabled="busy || uploading" @click="action(() => duplicateSelection(true))"><v-icon icon="mdi-content-duplicate" size="17" />克隆空节点</button>
          <button role="menuitem" @click="exportCard"><v-icon icon="mdi-export-variant" size="17" />导出节点参数</button>
          <button role="menuitem" :disabled="busy || selectedIds.length !== 1" @click="openNoteEditor"><v-icon icon="mdi-comment-text-outline" size="17" />编辑节点注释</button>
          <hr /><button role="menuitem" class="delete-node" :disabled="busy || uploading" @click="deleteSelection"><v-icon icon="mdi-trash-can-outline" size="17" />删除节点</button>
        </template>
        <template v-if="!contextMenu.itemId">
        <button role="menuitem" :disabled="busy || uploading" @click="action(() => addWorkflowCard('text'))"><v-icon icon="mdi-format-text" size="17" />文本</button>
        <button v-if="workspaceDefinition?.capabilities['web-search']" role="menuitem" :disabled="busy || uploading" @click="action(() => addWorkflowCard('web-search'))"><v-icon icon="mdi-web" size="17" />联网搜索</button>
        <button v-for="entry in mediaCanvasKinds" :key="entry.kind" role="menuitem" :disabled="busy || uploading || !draftLoaded" @click="addCanvasItem(entry.kind)"><v-icon :icon="entry.icon" size="17" />{{ entry.label }}</button>
        <button role="menuitem" :disabled="busy || uploading" @click="action(() => addWorkflowCard('agent'))"><v-icon icon="mdi-robot-outline" size="17" />Agent</button>
        <button v-if="workspaceDefinition?.capabilities.resource" role="menuitem" :disabled="busy || uploading" @click="action(() => addWorkflowCard('resource'))"><v-icon icon="mdi-folder-multiple-outline" size="17" />资源</button>
        <hr />
        <button role="menuitem" class="menu-group-toggle" :aria-expanded="showPipelineNodes" @click.stop="showPipelineNodes = !showPipelineNodes">
          <v-icon icon="mdi-tune-variant" size="17" />自动化节点<v-icon :icon="showPipelineNodes ? 'mdi-chevron-up' : 'mdi-chevron-down'" size="15" class="menu-caret" />
        </button>
        <template v-if="showPipelineNodes">
          <button v-for="entry in pipelineNodeKinds" :key="entry.kind" role="menuitem" :disabled="busy || uploading" @click="action(() => addWorkflowCard(entry.kind))"><v-icon :icon="entry.icon" size="16" />{{ entry.label }}</button>
        </template>
        <hr />
        <button role="menuitem" @click="canvas.fit(); contextMenu=undefined"><v-icon icon="mdi-fit-to-screen-outline" size="17" />适应屏幕</button>
        <button role="menuitem" :disabled="busy || uploading" @click="action(pasteNodes)"><v-icon icon="mdi-content-paste" size="17" />粘贴</button>
        <button role="menuitem" :disabled="busy || uploading" @click="menuFileInput?.click()"><v-icon icon="mdi-tray-arrow-up" size="17" />上传材料</button>
        </template>
      </div>
      <input ref="menuFileInput" hidden type="file" multiple aria-label="上传材料" @cancel="contextMenu=undefined" @change="uploadFromMenu($event)" />
      <aside class="canvas-minimap" aria-label="画布小地图" @pointerdown.stop @contextmenu.stop @wheel.stop>
        <button class="minimap-toggle" :aria-expanded="minimapOpen" aria-controls="canvas-minimap-map" @click="minimapOpen=!minimapOpen"><span>小地图</span><span>{{ minimapOpen ? '−' : '+' }}</span></button>
        <svg v-if="minimapOpen" id="canvas-minimap-map" viewBox="0 0 180 110" role="img" aria-label="点击或拖动小地图移动视野" @pointerdown="beginMinimap" @pointermove="moveMinimap" @pointerup="endMinimap" @pointercancel="endMinimap" @lostpointercapture="endMinimap">
          <rect v-bind="minimap.view" class="minimap-viewport" />
          <path :d="minimapShapes.unselected" class="minimap-card" />
          <path :d="minimapShapes.selected" class="minimap-selected" />
        </svg>
      </aside>
      <div v-if="canvasRunError" class="canvas-run-error" role="alert">{{ canvasRunError }}</div>
      <nav class="canvas-tools" aria-label="画布视图">
        <button :class="{active:!canPan}" :aria-pressed="!canPan" aria-label="选择模式" @click="handMode=false"><v-icon icon="mdi-cursor-default-outline" size="20" /></button>
        <button :class="{active:canPan}" :aria-pressed="canPan" aria-label="拖动画布模式" title="按住空格临时平移" @click="handMode=true"><v-icon icon="mdi-hand-back-right-outline" size="20" /></button>
        <span class="tool-divider" /><button aria-label="缩小画布" @click="canvas.zoom(scale/1.2)">−</button>
        <button class="zoom-label" aria-label="复位画布视图" @click="resetCanvasView">{{ Math.round(scale*100) }}%</button>
        <button aria-label="放大画布" @click="canvas.zoom(scale*1.2)">+</button>
        <button aria-label="适应画布" @click="canvas.fit"><v-icon icon="mdi-fit-to-screen-outline" size="20" /></button>
        <span class="tool-divider" />
        <button :disabled="!canUndo" aria-label="撤销布局调整" title="撤销布局调整 (Ctrl+Z)" @click="restoreCanvasLayout(true)"><v-icon icon="mdi-undo" size="20" /></button>
        <button :disabled="!canRedo" aria-label="重做布局调整" title="重做布局调整 (Ctrl+Shift+Z)" @click="restoreCanvasLayout(false)"><v-icon icon="mdi-redo" size="20" /></button>
      </nav>
    </div>
    <div class="canvas-messages">
      <div v-if="draftFailure || layoutSaveFailure || error || snapshot?.computeError" class="canvas-message canvas-message--warning">
        <span role="status">{{ draftFailure || layoutSaveFailure || error || snapshot?.computeError }}</span>
        <v-btn v-if="draftFailure && draftWriteFailed" size="small" variant="text" :disabled="busy" @click="action(retryMediaDraft)">重试保存</v-btn>
        <v-btn v-else-if="layoutSaveFailure" size="small" variant="text" @click="discardLocalLayout">采用已保存布局</v-btn>
        <v-btn v-else-if="error && !draftFailure" size="small" variant="text" icon="mdi-close" aria-label="关闭提示" @click="error = ''" />
      </div>
      <div v-if="!draftLoaded" class="canvas-message" :class="{ 'canvas-message--warning': mediaLoadError }">
        <span role="status">{{ mediaLoadError || '正在加载媒体…' }}</span>
        <v-btn v-if="mediaLoadError" size="small" variant="text" @click="loadCanvasMedia">重试加载媒体</v-btn>
      </div>
    </div>
    <v-snackbar v-model="noticeVisible" timeout="4000">{{ notice }}</v-snackbar>
  </div>
    </PeerServerSelect>
  </v-theme-provider>
</template>

<style scoped>
.video-page { --rr-primary:var(--rr-accent); --rr-panel:var(--rr-surface); position:relative; width:100%; height:var(--rr-content-height, calc(100dvh - var(--v-layout-top, 0px))); min-height:540px; margin:0; padding:0; color:var(--rr-text); background:var(--rr-canvas) !important; overflow:hidden; color-scheme:inherit; }
.video-page--canvas { height:100dvh; min-height:0; }
:global(.shell-main:has(.video-page--canvas)) { padding:0 !important; transition:none; }
:global(.shell-main:has(.video-page--canvas) > :is(.page-bar, :has(> .page-bar), .v-alert, .v-btn)) { display:none !important; }
:global(.v-application__wrap:has(> .shell-main .video-page--canvas) > :is(.app-sidebar, .v-navigation-drawer__scrim)) { display:none !important; }
.workbench-canvas-shell { position:relative; display:flex; flex-direction:column; height:100%; }
.canvas-messages {
  position:absolute;
  right:max(16px, env(safe-area-inset-right));
  bottom:max(18px, env(safe-area-inset-bottom));
  z-index:11;
  display:flex;
  flex-direction:column;
  align-items:flex-end;
  gap:8px;
  max-width:min(360px, calc(100% - 32px));
  pointer-events:none;
}
.canvas-message {
  display:flex;
  align-items:center;
  gap:8px;
  max-width:100%;
  padding:8px 12px;
  border:1px solid var(--rr-border-strong);
  border-radius:10px;
  color:var(--rr-text);
  background:var(--rr-surface);
  box-shadow:var(--rr-shadow-menu);
  font-size:12px;
  pointer-events:auto;
}
.canvas-message--warning { color:var(--rr-warning-text); }
.canvas-message > span { min-width:0; max-height:4.5em; overflow:auto; overflow-wrap:anywhere; }
.canvas-message > .v-btn { flex-shrink:0; }
@media(max-width:1120px) {
  .canvas-messages { bottom:calc(76px + env(safe-area-inset-bottom)); }
}
.canvas-media-preview { padding:12px; pointer-events:none; }
.video-hint,small,time { color:var(--rr-muted); }
.workflow-dialog-content { padding:0 !important; }
/* P0-2：参数面板是画布内独立浮层，只由内容和拖拽决定卡片尺寸。 */
/* Later `.composer { width:100% }` has the same specificity, so the panel rule
   must outrank it by class count rather than by source order. */
/* The panel is a direct child of .video-workspace: screen-space left/top come from
   parameterPanelStyle, so it must not inherit the canvas transform or its
   pointer-events:none. Width is fixed at 330px and never scales. */
.composer.workflow-node-parameters { position:absolute; z-index:8; width:330px; max-height:none; margin-top:0; display:flex; flex-direction:column; pointer-events:auto; box-sizing:border-box; }
.workflow-parameters-head { display:flex; align-items:center; gap:8px; padding:9px 10px 2px 12px; }
.workflow-parameters-head strong { min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; font-size:13px; }
.workspace-flow-wires .connection-line.failure-connection { stroke:rgb(var(--v-theme-error)); stroke-dasharray:6 4; }
.workflow-parameters-flag { flex-shrink:0; padding:1px 7px; border-radius:10px; background:var(--rr-accent-surface); color:var(--rr-heading); font-size:11px; }
.workflow-parameters-flag.muted { background:var(--rr-subtle); color:var(--rr-muted); }
.workflow-parameters-close { margin-left:auto; flex-shrink:0; padding:4px 8px; border-radius:8px; color:var(--rr-muted); font-size:12px; }
.workflow-parameters-close:is(:hover,:focus-visible) { color:var(--rr-text); background:var(--rr-subtle); }
.workflow-parameters-scroll { flex:1; min-height:0; overflow-y:auto; overscroll-behavior:contain; padding:6px 12px 12px; pointer-events:auto; }
.canvas-wire-hint { position:absolute; z-index:5; transform:translate(-50%,-50%); padding:2px 8px; border-radius:10px; border:1px solid var(--rr-border-strong); background:var(--rr-surface); color:var(--rr-heading); font-size:11px; white-space:nowrap; pointer-events:none; }
.canvas-wire-hint.kind-input { border-color:var(--rr-success-border); color:var(--rr-success-text); }
/* §7.3：连线中点显示条件徽章，点击切换 完成/成功。 */
.canvas-edge-badge { position:absolute; z-index:5; transform:translate(-50%,-50%); padding:1px 7px; border-radius:9px; border:1px solid var(--rr-border-strong); background:var(--rr-surface); color:var(--rr-text); font-size:10px; line-height:1.6; white-space:nowrap; pointer-events:auto; }
.canvas-edge-badge:is(.canvas-edge-badge-highlighted,:hover,:focus-visible) { color:var(--rr-heading); border-color:var(--rr-accent); }
/* §2.3：每份材料和产物各占一个角标，空间不足时换行并避开尺寸把手。 */
.canvas-badges { position:absolute; inset:auto 26px 6px 8px; z-index:4; display:flex; align-items:flex-end; justify-content:space-between; gap:8px; pointer-events:none; }
.canvas-badge-group { display:flex; flex-wrap:wrap; gap:5px; min-width:20px; }
.canvas-badge-out { margin-inline-start:auto; justify-content:flex-end; }
.canvas-badge { display:grid; place-items:center; flex:none; width:20px; height:20px; border-radius:50%; border:1px solid var(--rr-border); background:var(--rr-surface-glass); color:var(--rr-muted); font-size:11px; line-height:1; pointer-events:auto; }
.canvas-badge-in .canvas-badge { border-color:var(--rr-success-border); color:var(--rr-success-text); }
.canvas-badge-out .canvas-badge[aria-pressed="true"] { border-color:var(--rr-accent); background:var(--rr-accent-surface); color:var(--rr-heading); }
.canvas-badge:is(:hover,:focus-visible) { color:var(--rr-heading); border-color:var(--rr-accent); }
/* §2.2：卡片主体直接显示产物——文本前几行带底部渐隐，图片/视频首帧，音频波形条。 */
.card-inline-preview { width:100%; height:100%; object-fit:cover; pointer-events:none; }
.card-inline-text { position:relative; margin:0; max-height:100%; overflow:hidden; white-space:pre-wrap; overflow-wrap:anywhere; font:inherit; font-size:12px; line-height:1.6; color:var(--rr-text); -webkit-mask-image:linear-gradient(180deg,#000 70%,transparent); mask-image:linear-gradient(180deg,#000 70%,transparent); }
.card-inline-text.truncated { --fade:1; }
.card-inline-empty { color:var(--rr-muted); }
/* §2.1：标题行的状态徽章（硬闸黄 / 需确认紫 / 已禁用灰）。 */
.workflow-title-badge { margin-left:6px; padding:0 6px; border-radius:8px; font-size:10px; line-height:1.6; }
.workflow-title-badge.gate { background:var(--rr-warning-surface); border:1px solid var(--rr-warning-border); color:var(--rr-warning-text); }
.workflow-title-badge.approval { background:var(--rr-accent-surface); border:1px solid var(--rr-accent-border); color:var(--rr-accent-text); }
.workflow-title-badge.disabled { background:var(--rr-subtle); border:1px solid var(--rr-border); color:var(--rr-muted); }
/* §2.1：悬停说明，跟随指针并自动避让窗口边界。 */
.canvas-node-tip { position:fixed; z-index:60; max-width:320px; display:flex; flex-direction:column; gap:3px; padding:8px 10px; border:1px solid var(--rr-border-strong); border-radius:9px; background:var(--rr-surface-glass); box-shadow:var(--rr-shadow-menu); color:var(--rr-text); font-size:12px; pointer-events:none; }
.canvas-node-tip strong { font-size:12px; color:var(--rr-heading); }
.canvas-node-tip span { color:var(--rr-muted); line-height:1.5; }
.canvas-node-tip small { color:var(--rr-muted-faint); font-size:11px; }
/* §5.3：一套「输入材料」列表，每行 源节点名 + 产物图标 + ↗ 定位 + × 移除。 */
.canvas-input-list { display:flex; flex-direction:column; gap:2px; margin:0 0 10px; padding:0; list-style:none; }
.canvas-input-list > li { display:flex; align-items:center; gap:8px; padding:4px 6px; border-radius:8px; background:var(--rr-subtle); font-size:12px; }
.canvas-input-list > li:hover { background:var(--rr-surface-raised,var(--rr-subtle)); }
.canvas-input-glyph { flex-shrink:0; color:var(--rr-success-text); letter-spacing:2px; }
.canvas-input-name { flex:1; min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; color:var(--rr-text); }
.canvas-input-action { flex-shrink:0; width:20px; height:20px; border-radius:6px; color:var(--rr-muted); }
.canvas-input-action:is(:hover,:focus-visible) { color:var(--rr-accent); background:var(--rr-surface); }
/* §5.2：工具条是画布浮层，浮在卡片上方 8px，不进卡片内部。 */
.canvas-toolbar { transform:translateX(-50%); position:absolute; z-index:7; display:flex; gap:2px; padding:3px; border:1px solid var(--rr-border); border-radius:999px; background:var(--rr-surface-glass); box-shadow:var(--rr-shadow-menu); }
.canvas-toolbar button { padding:3px 9px; border-radius:999px; color:var(--rr-muted); font-size:12px; line-height:1.4; }
.canvas-toolbar button:is(:hover,:focus-visible) { color:var(--rr-heading); background:var(--rr-subtle); }
/* §1.1：内容窗口是画布级覆盖层，编辑全文后写回节点自身。 */
.canvas-editor-backdrop { position:absolute; inset:0; z-index:20; display:grid; place-items:center; background:rgba(0,0,0,.42); }
.canvas-editor { display:flex; flex-direction:column; width:min(1260px,calc(100% - 40px)); height:min(680px,calc(100% - 40px)); border:1px solid var(--rr-border-strong); border-radius:14px; background:var(--rr-surface); box-shadow:var(--rr-shadow-menu); overflow:hidden; }
.canvas-editor > header { display:flex; align-items:center; gap:4px; padding:5px 8px 0; border-bottom:1px solid var(--rr-border); }
.canvas-editor-tabs { flex:1; min-width:0; }
.canvas-editor-tabs :deep(.v-tab) { min-width:0; max-width:min(250px,45vw); padding-inline:12px; border-radius:8px 8px 0 0; text-transform:none; letter-spacing:normal; }
.canvas-editor-tabs :deep(.v-tab--selected) { background:var(--rr-subtle); }
.canvas-editor-tabs :deep(.v-tab span) { overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
.canvas-editor-size { color:var(--rr-muted); font-size:11px; }
.canvas-editor > header > :is(button,a) { flex:none; padding:4px 6px; border-radius:8px; color:var(--rr-muted); font-size:12px; }
.canvas-editor > header > :is(button,a):is(:hover,:focus-visible) { color:var(--rr-heading); background:var(--rr-subtle); }
.canvas-editor-content { flex:1; min-height:0; display:grid; grid-template-columns:minmax(0,1fr) clamp(146px,24%,245px); }
.canvas-editor-preview { min-height:0; display:grid; place-items:center; overflow:auto; padding:12px; color:var(--rr-muted); }
.canvas-editor-preview :is(img,video) { max-width:100%; max-height:100%; object-fit:contain; }
.canvas-editor-preview audio { width:min(100%,460px); }
.canvas-editor-preview button { color:var(--rr-accent); }
@media (max-width:600px) {
  .canvas-editor { width:calc(100% - 16px); height:calc(100% - 16px); }
  .canvas-editor-tabs :deep(.v-slide-group__next), .canvas-editor-tabs :deep(.v-slide-group__prev) { min-width:22px; }
  .canvas-editor-content { grid-template-columns:minmax(0,1fr) minmax(110px,30%); }
}
.canvas-editor textarea { min-width:0; min-height:0; padding:16px 20px; border:0; outline:none; resize:none; background:transparent; color:var(--rr-text); font-family:inherit; line-height:1.7; }
.canvas-editor-error { padding:8px 16px; color:var(--rr-error-text); }
.canvas-editor-history-note { padding:8px 16px; color:var(--rr-muted); font-size:12px; }
.workspace-flow-wires { position:absolute; width:1px; height:1px; overflow:visible; pointer-events:none; }
.workspace-flow-wires path { fill:none; stroke:var(--rr-accent); stroke-width:1.5; opacity:.72; pointer-events:none; }
.workspace-flow-wires .connection-hit { stroke:transparent; stroke-width:12; pointer-events:stroke; cursor:pointer; }
/* P0-3：控制边灰实线，材料边绿虚线，选中时按类型分别高亮。 */
.workspace-flow-wires .control-connection { stroke:var(--rr-muted); stroke-width:1.5; opacity:.78; }
.workspace-flow-wires .material-connection { stroke:var(--rr-success-text); stroke-width:2; stroke-dasharray:6 4; opacity:.85; }
.workspace-flow-wires .content-connection { stroke:var(--rr-accent); stroke-dasharray:2 4; }
.workspace-flow-wires .dimmed-connection:not(:hover) > .connection-line { opacity:.36; }
.workspace-flow-wires path.related-connection,.flow-connection:hover > .connection-line { opacity:1; }
.workspace-flow-wires .related-connection.control-connection { stroke:var(--rr-heading); stroke-width:2; }
.workspace-flow-wires .related-connection.material-connection { stroke-width:2.75; }
.workspace-flow-wires .processing-connection { stroke:var(--rr-accent); opacity:1; stroke-dasharray:16 8; animation:input-flow 900ms linear infinite; }
@keyframes input-flow { to { stroke-dashoffset:-24; } }
@media (prefers-reduced-motion: reduce) { .workspace-flow-wires .processing-connection { animation:none; } }
/* A completed condition must not turn a control edge dashed: dashing is the
   material signal. Control edges stay solid and only shift weight. */
.workspace-flow-wires .preview-connection { opacity:1; pointer-events:none; }
/* P0-1：每张卡只有一个输入口和一个输出口，位置不随节点类型变化。 */
.workspace-port { position:absolute; top:var(--canvas-port,72px); z-index:3; display:grid; place-items:center; width:12px; height:12px; transform:translateY(-50%); border:1.5px solid var(--rr-muted); border-radius:50%; background:var(--rr-surface); color:var(--rr-text); line-height:1; cursor:crosshair; }
.workspace-port { opacity:.65; transition:opacity 120ms ease, border-color 120ms ease, color 120ms ease, box-shadow 120ms ease; }
.canvas-object:hover > .workspace-port,.canvas-selected > .workspace-port,.workspace-port:focus-visible,
.linking-port .workspace-port.port-in { opacity:1; }
.linking-port .workspace-port.port-in { border-color:var(--rr-success-border); color:var(--rr-success-text); box-shadow:0 0 0 3px var(--rr-success-surface); }
.creative-card .workflow-card-body { display:block; height:var(--canvas-card-height,214px); --canvas-text-inset:14px 16px 30px; padding:var(--canvas-text-inset); }
.canvas-object :is(.canvas-video-card,.canvas-media-card,.canvas-text-card,.preview-stage) { cursor:grab; }
.canvas-dragging .canvas-object :is(.canvas-video-card,.canvas-media-card,.canvas-text-card,.preview-stage) { cursor:grabbing; }
.preview-stage :deep(.media-video-player video) { cursor:grab; }
.canvas-dragging .preview-stage :deep(.media-video-player video) { cursor:grabbing; }
.creative-card .node-text-preview.muted { color:var(--rr-muted); }
.workspace-port.port-in { left:-6px; }
.workspace-port.port-out { right:-6px; }
.creation-stage .workspace-port.port-in { left:119px; }

.preview-stage > .passive-video { width:100%; height:100%; object-fit:contain; }
.workspace-port:hover,.workspace-port:focus-visible { border-color:var(--rr-accent); color:var(--rr-accent); }
.canvas-reference-chips { display:flex; flex-wrap:wrap; gap:6px; margin:0 0 10px; }
.canvas-reference-chips button { border:1px solid var(--rr-border); border-radius:20px; padding:3px 9px; color:var(--rr-muted); font-size:12px; }
.canvas-reference-chips button:is(:hover,:focus-visible) { color:var(--rr-text); border-color:var(--rr-accent); }
.canvas-source-chip { display:inline-flex; border:1px solid var(--rr-border); border-radius:20px; }
.canvas-source-chip > button { border:0; }
.canvas-source-chip > button + button { padding-left:0; }
.canvas-card-frame { position:relative; }
.canvas-input-hit-area { position:absolute; inset-block:0; left:-10px; width:26px; z-index:2; cursor:crosshair; }
.canvas-resize-handle { position:absolute; right:-5px; bottom:-5px; z-index:4; width:30px; height:30px; color:var(--rr-muted); cursor:nwse-resize; touch-action:none; opacity:0; }
.canvas-resize-handle::after { content:""; position:absolute; bottom:11px; right:11px; width:8px; height:8px; border-right:1px solid currentColor; border-bottom:1px solid currentColor; }
.canvas-object:is(:hover,.canvas-selected) > .canvas-card-frame > .canvas-resize-handle,.canvas-resize-handle:focus-visible { opacity:1; }
.canvas-resize-handle:is(:hover,:focus-visible) { color:var(--rr-accent); }
.workflow-card { width:206px; min-height:128px; }
.workflow-card-body { position:relative; display:flex; align-items:flex-start; min-height:76px; height:var(--canvas-card-height,auto); padding:16px; font-size:13px; color:var(--rr-muted); cursor:grab; }
.workflow-card-body[data-audio-preview] { display:flex; align-items:stretch; padding:10px 10px 30px; }
.workflow-card-processing .workflow-card-body { border-color:var(--rr-accent); }
.workflow-card-body { isolation:isolate; }
.node-water-enter-active { transition:opacity 360ms ease-out; }
.node-water-enter-from { opacity:0; --water-offset:42%; }
.workflow-card-succeeded .node-water-leave-active {
  --water-color:var(--rr-success-text);
  --water-offset:-85%;
  animation:node-water-complete 950ms ease-out both;
}
@keyframes node-water-complete {
  0%, 72% { opacity:1; }
  100% { opacity:0; }
}
@media (prefers-reduced-motion: reduce) {
  .node-water-enter-active,
  .workflow-card-succeeded .node-water-leave-active { animation:none; transition:none; }
}
.canvas-node-artifacts { margin:0 0 12px; }
.canvas-node-artifacts summary { color:var(--rr-muted); cursor:pointer; font-size:12px; }
.canvas-node-artifacts a { display:flex; align-items:center; gap:8px; padding:7px 8px; border-radius:6px; color:var(--rr-text); text-decoration:none; }
.canvas-node-artifacts a:hover,.canvas-node-artifacts a:focus-visible { background:var(--rr-surface-raised,var(--rr-surface)); color:var(--rr-accent); }
.canvas-node-artifacts a span { flex:1; overflow-wrap:anywhere; }
.canvas-node-artifacts a small { margin-inline-start:8px; color:var(--rr-muted); }
.node-run-badge { position:absolute; z-index:1; right:10px; top:8px; padding:2px 7px; border-radius:10px; background:var(--rr-surface); color:var(--rr-heading); font-size:10px; font-variant-numeric:tabular-nums; pointer-events:none; }
.node-run-badge:is([data-run-state="pending"],[data-run-state="ready"]) { background:var(--rr-warning-surface); color:var(--rr-warning-text); }
.node-run-badge[data-run-state="running"] { background:var(--rr-info-surface); color:var(--rr-info-text); }
.workflow-card-succeeded .node-run-badge { background:var(--rr-success-surface); color:var(--rr-success-text); }
.workflow-card-failed .node-run-badge { background:var(--rr-error-surface); color:var(--rr-error-text); }
.node-run-badge.node-run-badge-dot { width:7px; height:7px; top:12px; right:13px; padding:0; background:currentColor; }
.node-run-badge:is([data-run-state="waiting_human"],[data-run-state="waiting_approval"],[data-run-state="waiting_agent"]) { background:var(--rr-warning-surface); color:var(--rr-warning-text); }
.node-run-badge:is([data-run-state="blocked"],[data-run-state="interrupted"]) { background:var(--rr-error-surface); color:var(--rr-error-text); }
.node-run-badge:is([data-run-state="cancelling"],[data-run-state="cancelled"],[data-run-state="skipped"]) { background:var(--rr-surface); color:var(--rr-muted); }
.workflow-card-body[data-run-state^="waiting_"] { outline:1px dashed var(--rr-warning-text); outline-offset:-1px; }
.workflow-card-body:is([data-run-state="blocked"],[data-run-state="interrupted"]) { outline:1px solid var(--rr-error-text); outline-offset:-1px; }
.node-run-detail { position:absolute; left:10px; right:10px; bottom:8px; z-index:1; display:grid; gap:3px; pointer-events:none; }
.node-run-detail p { margin:0; padding:2px 6px; border-radius:6px; background:color-mix(in srgb, var(--rr-surface) 90%, transparent); font-size:11px; line-height:1.4; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
.node-run-detail .node-run-reason { color:var(--rr-error-text); white-space:normal; display:-webkit-box; -webkit-line-clamp:3; -webkit-box-orient:vertical; }
.node-run-detail .node-run-stall { color:var(--rr-warning-text); font-weight:600; }
.node-run-progress { position:relative; height:16px; border-radius:8px; background:color-mix(in srgb, var(--rr-surface) 90%, transparent); overflow:hidden; }
.node-run-progress-bar { position:absolute; inset-block:0; left:0; background:var(--rr-info-surface); }
.node-run-progress-text { position:relative; display:block; padding-inline:6px; font-size:10px; line-height:16px; color:var(--rr-info-text); font-variant-numeric:tabular-nums; }
.canvas-run-overview { position:relative; display:inline-flex; align-items:center; gap:8px; height:30px; padding:0 12px; border:1px solid var(--rr-border-strong); border-radius:15px; background:var(--rr-surface); color:var(--rr-text); font-size:12px; font-variant-numeric:tabular-nums; cursor:pointer; overflow:hidden; }
.canvas-run-overview.live { border-color:var(--rr-info-text); }
.canvas-run-overview.bad { border-color:var(--rr-error-text); }
.canvas-run-overview-state { font-weight:600; color:var(--rr-heading); }
.canvas-run-overview-track { position:absolute; left:0; right:0; bottom:0; height:2px; }
.canvas-run-overview-track span { display:block; height:100%; background:var(--rr-accent); }
/* P0-4：停用是状态，不是类型。虚线边框 + 降透明度 + 标题划线，运行时由 run 跳过。 */
.workflow-card-disabled { opacity:.62; outline:1px dashed var(--rr-border-strong); outline-offset:-1px; }
.workflow-card-disabled .canvas-drag-handle { text-decoration:line-through; }
.video-workspace { position:relative; flex:1; min-height:0; overflow:clip; touch-action:none;
  background-image:radial-gradient(circle,
    color-mix(in srgb, var(--rr-border-strong) 22%, transparent) 0 0.8px, transparent 1.2px);
  background-size:26px 26px; background-repeat:repeat; }
.video-workspace:focus { outline:none; }
.creation-stage { position:absolute; width:calc(var(--canvas-card-width,206px) + 260px); display:flex; flex-direction:column; align-items:center; }
.preview-stage { flex-shrink:0; width:var(--canvas-card-width,206px); height:var(--canvas-card-height,214px); background:var(--rr-surface); border:1px solid var(--rr-border-strong); border-radius:10px; overflow:hidden; display:flex; align-items:center; justify-content:center; color:var(--rr-text); box-shadow:var(--rr-shadow-card); }
.preview-empty { text-align:center; max-width:80%; color:var(--rr-muted); }
.preview-empty h2 { font-size:14px; margin:12px 0 8px; color:var(--rr-heading); font-weight:500; }
.preview-empty p { font-size:12px; margin:8px 0 0; overflow-wrap:anywhere; }
.result-details { width:100%; padding:10px 6px 0; }
.result-actions { display:flex; flex-wrap:wrap; align-items:center; justify-content:center; gap:2px; opacity:.8; }
.result-prompt { margin-top:8px; font-size:12px; }
summary { cursor:pointer; }
.video-prompt { white-space:pre-wrap; overflow-wrap:anywhere; font-size:14px; line-height:1.7; margin-top:8px; max-height:140px; overflow:auto; }
.composer { width:100%; margin-top:14px; border:1px solid var(--rr-border); border-radius:18px; background:var(--rr-surface); box-shadow:var(--rr-shadow-menu); }
.mode-tabs { display:flex; padding:10px 12px 0; gap:6px; }
.mode-tabs button { padding:8px 12px; border:1px solid var(--rr-accent-surface); border-radius:9px; font-size:12px; color:var(--rr-muted); }
.active { background:var(--rr-accent-surface); color:var(--rr-heading) !important; box-shadow:inset 0 0 0 1px var(--rr-accent-border); }
.composer-body { padding:10px 14px 4px; display:grid; grid-template-columns:minmax(0,1fr); gap:8px; }
.composer-toolbar { display:flex; align-items:center; gap:2px; flex-wrap:wrap; padding:8px 10px 10px; }
.model-picker { min-width:0; max-width:100%; }
.generate-button { margin-left:auto; flex-shrink:0; }
.panel-feedback { padding-inline:14px; color:var(--rr-muted); font-size:12px; line-height:1.5; overflow-wrap:anywhere; }
.panel-feedback p { margin:0; }
.video-hint { font-size:12px; line-height:1.6; margin:0 0 12px; }
.input-warning { color:var(--rr-text); }
.parameter-popover { width:min(330px,calc(100vw - 24px)); border:1px solid var(--rr-border); border-radius:24px !important; background:var(--rr-surface) !important; box-shadow:var(--rr-shadow-menu); }
.parameter-popover :deep(.v-card-title) { font-size:14px; padding:14px 16px 4px; }
.parameter-popover :deep(.v-card-text) { display:grid; gap:14px; padding:14px 9px 9px; }
.field-label { display:flex; justify-content:space-between; font-size:13px; margin-bottom:10px; }
.field-label span { color:var(--rr-muted); }
.duration-bounds { display:flex; justify-content:space-between; color:var(--rr-muted); font-size:11px; }
.resolution-options { display:flex; gap:2px; padding:4px; background:var(--rr-subtle); border-radius:12px; }
.resolution-options button { flex:1; min-height:30px; border:0; border-radius:8px; color:var(--rr-muted); font-size:12px; }
.resolution-options button:disabled { opacity:.35; cursor:not-allowed; }
.resolution-hint { color:var(--rr-muted); font-size:11px; line-height:1.6; margin:8px 0 0; }
.ratio-options { display:grid; grid-template-columns:repeat(6,minmax(0,1fr)); gap:2px; padding:4px; background:var(--rr-subtle); border-radius:14px; }
.ratio-options button { display:flex; flex-direction:column; align-items:center; justify-content:center; gap:8px; border:0; border-radius:8px; min-height:54px; font-size:10px; color:var(--rr-muted); }
.ratio-shape { display:inline-block; height:12px; border:1px solid currentColor; border-radius:2px; }
.advanced summary { font-size:14px; padding:8px 0; }
.video-parameters { display:grid; grid-template-columns:1fr 1fr; gap:12px; padding-top:16px; }
.frame-pair { display:grid; grid-template-columns:repeat(2,minmax(0,128px)); gap:8px; }
.upload-tile { position:relative; display:flex; flex-direction:column; align-items:center; justify-content:center; gap:4px; min-height:80px; border:1px dashed var(--rr-border-strong); border-radius:9px; overflow:hidden; cursor:pointer; }
.upload-tile img { width:100%; height:72px; object-fit:contain; }
.upload-tile strong { font-size:13px; }
.upload-tile small { font-size:12px; padding-bottom:8px; }
.upload-tile input,.reference-upload input { position:absolute; inset:0; width:100%; height:100%; opacity:0; cursor:pointer; }
.upload-tile:focus-within,.reference-upload:focus-within,button:focus-visible,summary:focus-visible { outline:2px solid var(--rr-primary); outline-offset:3px; }
.text-action { font-size:12px; padding:8px 2px; min-height:36px; text-decoration:underline; }
.reference-add { display:flex; gap:8px; }
.reference-upload { position:relative; display:flex; align-items:center; justify-content:center; gap:6px; border:1px dashed var(--rr-border-strong); border-radius:8px; min-width:72px; min-height:42px; font-size:12px; }
.asset-help { font-size:12px; color:var(--rr-muted); margin:8px 0; }
.asset-help p { margin-top:8px; }
.reference-upload.frame-add { width:53px; min-width:53px; height:53px; }
.output-library { position:absolute; top:14px; left:72px; bottom:16px; z-index:5; width:min(310px,calc(100% - 88px)); padding:18px; background:var(--rr-surface); border:1px solid var(--rr-border); border-radius:18px; box-shadow:var(--rr-shadow-menu); display:flex; flex-direction:column; min-height:0; }
.library-toolbar { display:flex; align-items:center; justify-content:space-between; margin-bottom:16px; }
.library-toolbar h2 { font-size:17px; }
.library-toolbar h2 span { font-size:12px; color:var(--rr-muted); margin-left:8px; }
.library-filters { display:grid; gap:12px; margin-bottom:16px; }
.video-library { display:grid; gap:12px; overflow-y:auto; padding:2px; min-height:0; }
.work-card { min-width:0; text-align:left; border:1px solid var(--rr-border); border-radius:12px; overflow:hidden; padding-bottom:12px; }
.work-card.selected { border-color:var(--rr-primary); box-shadow:0 0 0 1px var(--rr-primary); }
.work-thumbnail { aspect-ratio:16/9; background:var(--rr-subtle); position:relative; display:flex; align-items:center; justify-content:center; color:var(--rr-muted); }
.work-thumbnail video { width:100%; height:100%; object-fit:cover; pointer-events:none; }
.work-status { position:absolute; bottom:8px; left:8px; padding:3px 7px; background:var(--rr-surface); color:var(--rr-text); border-radius:5px; font-size:11px; }
.work-card p { overflow:hidden; white-space:nowrap; text-overflow:ellipsis; padding:10px 12px 4px; font-size:13px; }
.work-card time { padding:0 12px; font-size:11px; }
.library-empty { padding:24px 8px; text-align:center; color:var(--rr-muted); font-size:14px; }
.workbench-project-heading { display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:12px; }
.workspace-heading { display:flex; align-items:center; justify-content:space-between; flex-wrap:wrap; gap:8px 16px; padding:12px 16px; border-bottom:1px solid var(--rr-border-soft); }
.workspace-identity,.workspace-actions { display:flex; align-items:center; gap:8px; min-width:0; }
.workspace-identity { flex:1 1 250px; }
.workspace-actions { flex-wrap:wrap; margin-inline-start:auto; }
.workspace-identity > strong { overflow:hidden; max-width:300px; font-size:14px; font-weight:600; text-overflow:ellipsis; white-space:nowrap; }
.exit-canvas { flex:none; }
.workspace-heading .canvas-status { overflow:hidden; color:var(--rr-muted); font-size:11px; text-overflow:ellipsis; white-space:nowrap; }
.workspace-heading .project-title { width:100%; min-width:0; max-width:300px; padding:6px 8px; border:1px solid transparent; border-radius:6px; background:transparent; color:var(--rr-text); font-size:14px; text-overflow:ellipsis; }
.workspace-heading .project-title:is(:hover,:focus-within) { border-color:var(--rr-border); background:var(--rr-surface); }
.workspace-heading :deep(.v-btn) { font-size:12px; letter-spacing:0; }
.workspace-heading .canvas-run-button { color:var(--rr-on-accent-strong); background:var(--rr-accent-strong); }
.workflow-node-name { min-width:0; overflow:hidden; text-overflow:ellipsis; }
.canvas-object:not(:hover,.canvas-selected) > .workspace-port:not(:focus-visible) :deep(.v-icon) { opacity:0; }
.canvas-parameters,.canvas-resources { position:absolute; z-index:9; top:14px; display:flex; flex-direction:column; width:392px; max-width:calc(50% - 20px); cursor:default; overflow:auto; overscroll-behavior:contain; }
.canvas-parameters { left:16px; max-height:min(480px, max(110px, calc(50% - 68px))); }
.canvas-parameters:has(.date-time-field) { max-height:min(480px, max(160px, 57%)); }
@media (max-width: 720px) {
  .canvas-parameters:has(.date-time-field) { max-width:calc(100% - 20px); z-index:10; }
  .canvas-resources:focus-within { z-index:11; }
}
.canvas-resources { right:16px; max-height:min(60%, 480px); }
.canvas-parameters:not(:has(.variable-toggle[aria-expanded="true"])),.canvas-resources:not(:has(.project-resources[open])) { width:148px; }
.parameter-attachment-picker { display:grid; gap:10px; padding:12px 16px 14px; min-width:0; }
.parameter-attachment-list { display:grid; max-height:min(40vh,320px); overflow:auto; }
.parameter-attachment-row { display:flex; align-items:center; gap:10px; min-width:0; padding:8px; border-radius:var(--rr-radius-s); cursor:pointer; }
.parameter-attachment-row:hover,.parameter-attachment-row:has(input:checked) { background:var(--rr-subtle); }
.parameter-attachment-row input { appearance:auto; accent-color:rgb(var(--v-theme-primary)); flex:none; }
.parameter-attachment-row span { flex:1; min-width:0; display:grid; }
.parameter-attachment-row strong,.parameter-attachment-row span small { overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
.parameter-attachment-row small,.parameter-attachment-empty { color:var(--rr-muted); }
.parameter-attachment-empty { padding:8px; margin:0; }
.parameter-attachment-actions { display:flex; justify-content:flex-end; }
.workspace-tools { position:absolute; z-index:6; left:16px; top:50%; transform:translateY(-50%); display:grid; gap:4px; padding:6px; border:1px solid var(--rr-border); border-radius:24px; background:var(--rr-surface); }
.workspace-tools button { width:36px; height:40px; border-radius:18px; color:var(--rr-text); }
.composer :deep(.v-field__input) { font-size:13px; line-height:1.7; }
.composer :deep(.v-field__field) { --v-field-padding-top:0px; }
.composer-toolbar :deep(.v-btn) { font-size:11px; letter-spacing:0; }
.composer-toolbar :deep(.v-btn:not(.v-btn--icon)) { padding-inline:8px; }
.result-actions :deep(.v-btn) { font-size:10px; letter-spacing:0; padding-inline:7px; min-width:0; }
.result-actions :deep(.v-chip) { font-size:10px; height:22px; }
.result-actions .video-hint { margin:0; font-size:10px; }
.result-prompt { font-size:10px; color:var(--rr-muted); text-align:center; }
.result-prompt p { text-align:left; }
.video-page>.v-alert { position:absolute; top:10px; left:72px; right:16px; z-index:8; }
.asset-help { font-size:10px; }
@media(max-width:600px) {
  .workspace-heading { gap:4px; padding:8px 10px; }
  .workspace-actions { margin-inline-start:0; }
  .workspace-heading .canvas-status { display:none; }


  .canvas-parameters,.canvas-resources { top:10px; max-width:calc(50% - 14px); }
  .canvas-parameters { left:10px; }
  .canvas-resources { right:10px; }
  .workspace-tools { left:10px; }
  .mode-tabs { padding:8px 8px 0; gap:3px; }
  .mode-tabs button { flex:1; padding:8px 4px; font-size:11px; }
  .composer-body { padding:8px; }
  .composer-toolbar { padding:6px; }
  .reference-upload { min-width:0; flex:1; }
  .result-actions .video-hint { display:none; }
  .output-library { left:60px; width:calc(100% - 72px); }
}

.canvas-world { position:absolute; inset:0; transform-origin:0 0; pointer-events:none; }
.canvas-object { pointer-events:auto; }
.canvas-selection-box { position:absolute; box-sizing:border-box; border:1px solid var(--rr-accent); background:color-mix(in srgb, var(--rr-accent) 9%, transparent); pointer-events:none; z-index:10; }
.canvas-card,.preview-stage { cursor:pointer; }
.passive-video { pointer-events:none; }
.canvas-selected > .canvas-card-frame > :is(.canvas-media-card,.canvas-text-card,.preview-stage) { outline:1px solid var(--rr-accent); box-shadow:0 0 0 3px var(--rr-accent-surface); }
.canvas-card { position:absolute; width:var(--canvas-card-width,206px); margin-left:130px; }
.canvas-drag-handle { display:flex; align-items:center; gap:8px; height:34px; width:var(--canvas-card-width,206px); max-width:100%; color:var(--rr-heading); font-size:13px; cursor:grab; text-align:left; touch-action:none; overflow:hidden; white-space:nowrap; }
.workflow-card > .canvas-drag-handle {
  padding-inline:14px; border:1px solid var(--rr-border-strong); border-bottom:0;
  border-radius:var(--rr-radius-l) var(--rr-radius-l) 0 0; background:var(--rr-surface); font-weight:var(--rr-weight-strong);
}
.workflow-card > .canvas-drag-handle :deep(.v-icon) { color:var(--rr-accent-text); }
.workflow-card > .canvas-drag-handle:hover { background:var(--rr-accent-surface); }
.workflow-card > .canvas-drag-handle:focus-visible { outline:2px solid var(--rr-accent); outline-offset:2px; }
.workflow-card .workflow-card-body { border-radius:0 0 var(--rr-radius-l) var(--rr-radius-l); }
.workflow-card.canvas-selected > .canvas-drag-handle { border-color:var(--rr-accent); background:var(--rr-accent-surface); }
/* F4：改名输入框占满标题行，保持与标题相同的排版。 */
.canvas-rename-row { cursor:text; }
.canvas-rename-input { flex:1; min-width:0; padding:1px 4px; border:1px solid var(--rr-accent-border); border-radius:5px; background:var(--rr-input); color:var(--rr-heading); font:inherit; outline:none; }
.canvas-video-card,.canvas-media-card,.canvas-text-card { border:1px solid var(--rr-border-strong); border-radius:10px; background:var(--rr-surface); overflow:hidden; }
.canvas-video-card>video,.canvas-media-card>img { display:block; width:100%; height:var(--canvas-card-height,214px); object-fit:contain; }
.canvas-media-card>audio { width:100%; margin-top:24px; }
.canvas-card-empty { position:relative; display:flex; flex-direction:column; align-items:center; justify-content:center; gap:16px; height:var(--canvas-card-height,214px); color:var(--rr-muted); font-size:13px; }
.canvas-card-empty input,.canvas-upload-video input { position:absolute; inset:0; opacity:0; width:100%; height:100%; cursor:pointer; }
.canvas-card-action { display:block; width:100%; padding:12px; font-size:12px; border-top:1px solid var(--rr-border-soft); background:var(--rr-subtle); }
.canvas-text-card textarea { width:100%; height:200px; resize:vertical; padding:16px; outline:none; color:var(--rr-text); font-size:14px; background:transparent; }
.canvas-upload-video { position:relative; display:inline-block; padding:7px 14px; border-radius:20px; background:var(--rr-text); color:var(--rr-canvas); font-size:12px; margin-bottom:10px; }
.canvas-menu { overflow-y:auto; max-height:calc(100% - 16px); position:absolute; z-index:10; width:200px; padding:8px; border:1px solid var(--rr-border); border-radius:16px; background:var(--rr-surface); box-shadow:var(--rr-shadow-menu); }
.canvas-menu button { display:flex; gap:10px; align-items:center; width:100%; min-height:34px; padding:6px 10px; text-align:left; font-size:13px; border-radius:8px; }
.canvas-menu button:is(:hover,:focus-visible) { background:var(--rr-accent-surface); }
.canvas-menu hr { border:0; border-top:1px solid var(--rr-border-soft); margin:5px; }
.canvas-menu .menu-group-toggle { color:var(--rr-muted); font-size:12px; }
.canvas-menu .menu-group-toggle .menu-caret { margin-left:auto; }
.canvas-tools { position:absolute; z-index:7; bottom:18px; left:50%; transform:translateX(-50%); display:flex; align-items:center; gap:4px; padding:6px; border:1px solid var(--rr-border); border-radius:26px; background:var(--rr-surface); box-shadow:var(--rr-shadow-menu); }
.canvas-run-error { position:absolute; z-index:11; bottom:72px; left:50%; transform:translateX(-50%); width:max-content; max-width:min(560px, calc(100% - 32px)); padding:10px 14px; border:1px solid var(--rr-border-strong); border-radius:10px; color:var(--rr-error-text); background:var(--rr-surface); box-shadow:var(--rr-shadow-menu); font-size:13px; line-height:1.5; overflow-wrap:anywhere; pointer-events:none; }
.canvas-tools button { min-width:34px; height:34px; border-radius:18px; font-size:20px; }
.canvas-tools .zoom-label { min-width:58px; font-size:12px; }
.tool-divider { height:18px; border-left:1px solid var(--rr-border); margin:0 4px; }
.canvas-hand { cursor:grab; }
.canvas-dragging,.canvas-dragging .canvas-card,.canvas-dragging .workflow-card-body,.canvas-dragging .preview-stage,.canvas-dragging .canvas-drag-handle { cursor:grabbing; user-select:none; }
</style>

<style scoped>
.canvas-menu .delete-node { color:var(--rr-error-text); }
.canvas-minimap { position:absolute; left:16px; bottom:18px; width:156px; z-index:7; border:1px solid var(--rr-border); border-radius:var(--rr-radius-l); overflow:hidden; background:var(--rr-surface); }
.minimap-toggle { display:flex; width:100%; justify-content:space-between; align-items:center; padding:5px 9px; color:var(--rr-muted); font-size:11px; cursor:pointer; }
.canvas-minimap svg { display:block; width:100%; height:auto; aspect-ratio:180/110; cursor:grab; touch-action:none; background:var(--rr-subtle); }
.canvas-minimap svg:active { cursor:grabbing; }
.canvas-tools button:disabled { opacity:.4; cursor:default; }
.minimap-card { fill:var(--rr-muted-faint); }
.minimap-selected { fill:var(--rr-accent); }
.minimap-viewport { fill:var(--rr-accent-surface); stroke:var(--rr-accent-strong); stroke-width:1; pointer-events:none; }
@media(max-width:640px) { .canvas-minimap { width:125px; bottom:76px; left:10px; } .canvas-minimap svg { height:auto; } }
</style>

<style scoped>
.canvas-text-card:has(> .node-text-preview) { container-type:size; height:var(--canvas-card-height,214px); padding:var(--canvas-text-inset,16px); }
.node-text-preview {
  display:-webkit-box;
  -webkit-box-orient:vertical;
  -webkit-line-clamp:max(1, round(down, 100cqh / 1lh, 1));
  max-height:100%;
  margin:0;
  overflow:hidden;
  overflow-wrap:anywhere;
  white-space:pre-wrap;
  color:var(--rr-heading);
  font-size:14px;
  user-select:none;
}
.node-editor { width:640px; margin:14px 0 0 -130px; padding:16px; cursor:default; }
.node-editor textarea { border:none;field-sizing:content;display:block; width:100%; min-height:64px;max-height:30vh;resize:none; padding:8px; background:transparent; color:var(--rr-text); outline:none; cursor:text; }
.node-editor audio { display:block; width:100%; margin:0; color-scheme:inherit; }
.audio-node-editor {width:560px;margin-left:-90px;padding:12px;border-radius:var(--rr-radius-l);background:var(--rr-surface);}
.audio-node-editor .audio-prompt-editor {min-height:90px;}
.audio-node-editor .media-picker {padding:5px 7px;}
.audio-node-editor .audio-text-tools {margin:0 0 8px;}
.audio-settings-panel {margin-top:24px;padding:0 0 8px;cursor:default;}
.audio-settings-heading {display:flex;align-items:center;justify-content:space-between;margin-bottom:10px;}
.audio-settings-panel h3 {font-size:12px;font-weight:600;color:var(--rr-heading);margin:0;}
.audio-reset {display:flex;align-items:center;gap:4px;color:var(--rr-muted);font-size:12px;cursor:pointer;}
.audio-reset:hover {color:var(--rr-text);}
.audio-voice-tabs {display:flex;gap:4px;margin-bottom:8px;}
.audio-voice-tabs button {border-radius:5px;background:var(--rr-subtle);color:var(--rr-muted);font-size:12px;padding:3px 10px;cursor:pointer;}
.audio-voice-tabs button.active {background:var(--rr-accent-surface);color:var(--rr-heading);}
.audio-voice-selected {display:flex;align-items:center;gap:8px;background:var(--rr-subtle);border-radius:8px;padding:9px 12px;font-size:13px;color:var(--rr-heading);}
.audio-settings-panel .audio-section-title {margin:18px 0 8px;}
.audio-slider-row {display:flex;align-items:center;gap:10px;min-height:28px;font-size:12px;color:var(--rr-muted);}
.audio-slider-row .v-slider {flex:1;margin:0;}
.audio-slider-row output {min-width:35px;text-align:right;font-variant-numeric:tabular-nums;}
.audio-parameter-note {font-size:11px;color:var(--rr-muted);margin:10px 0 0;}
.audio-text-tools {display:flex;gap:6px;margin:10px 0;}
.audio-text-picker {border:1px solid var(--rr-border);border-radius:16px;padding:4px 10px;color:var(--rr-muted);}
.audio-insert-menu {width:220px;}
.media-model-menu button:disabled {opacity:.4;cursor:not-allowed;}
.audio-duration {font-size:12px;color:var(--rr-muted);}
.audio-upload-description strong,.audio-upload-description small {display:block;}
.audio-upload-description strong {font-size:12px;font-weight:500;color:var(--rr-heading);}
.audio-upload-description small {font-size:11px;color:var(--rr-muted);margin-top:5px;}
.audio-listening-area {min-height:110px;display:flex;align-items:center;padding:14px 4px;}
.audio-listening-area p {font-size:13px;color:var(--rr-muted);margin:0;}
.audio-reference-button {display:flex;align-items:center;gap:6px;margin-left:auto;background:var(--rr-accent-surface);color:var(--rr-heading);padding:8px 12px;border-radius:18px;font-size:12px;cursor:pointer;}
.audio-reference-button:disabled {opacity:.35;cursor:not-allowed;}
.audio-info-menu dl {margin:0;padding:4px;background:var(--rr-subtle);border-radius:14px;}
.audio-info-menu dl>div {display:flex;justify-content:space-between;gap:16px;padding:10px;font-size:12px;}
.audio-info-menu dt {color:var(--rr-muted);}
.audio-info-menu dd {margin:0;color:var(--rr-text);}
.node-upload { position:relative; display:inline-flex; padding:8px 14px; border:1px solid var(--rr-border-strong); border-radius:18px; font-size:12px; cursor:pointer; overflow:hidden; }
.node-upload input { position:absolute; inset:0; opacity:0; width:100%; height:100%; cursor:pointer; }
.node-video-controls { padding:10px 14px 0; }
.node-video-controls video { display:block; width:100%; max-height:180px; margin-bottom:8px; }
.canvas-media-card img { pointer-events:none; }
</style>

<style scoped>
.image-generation-controls { display:flex; align-items:center; gap:8px; margin-bottom:12px; }
.work-thumbnail>img {width:100%;height:100%;object-fit:cover;}
</style>

<style scoped>
.image-generation-controls { gap:4px; margin:12px 0 0; flex-wrap:wrap; }
.image-mode-label {display:flex;align-items:center;gap:6px;font-size:12px;color:var(--rr-text);margin-right:6px;}
.media-picker {display:inline-flex;align-items:center;gap:7px;padding:7px 9px;border-radius:8px;color:var(--rr-text);font-size:12px;cursor:pointer;white-space:nowrap;}
.media-picker:hover,.media-picker[aria-expanded="true"] {background:var(--rr-accent-surface);}
.image-single-count {margin-left:auto;color:var(--rr-muted);font-size:12px;padding:0 8px;}
.media-model-menu,.image-format-menu {background:var(--rr-surface);color:var(--rr-text);border:1px solid var(--rr-border);border-radius:24px;box-shadow:var(--rr-shadow-menu);padding:9px;width:360px;max-width:calc(100vw - 24px);}
.media-model-menu>button {display:flex;align-items:center;justify-content:space-between;gap:16px;width:100%;padding:12px 10px;border-radius:9px;text-align:left;cursor:pointer;}
.media-model-menu>button:hover {background:var(--rr-subtle);}
.media-model-menu strong {display:block;font-size:13px;font-weight:500;}
.media-model-menu small {display:block;font-size:11px;line-height:1.5;color:var(--rr-muted);margin-top:5px;}
.media-model-menu .model-manage-link {font-size:11px;color:var(--rr-muted);border-top:1px solid var(--rr-border-faint);border-radius:0;margin-top:5px;}
.image-format-menu {width:330px;padding:12px 9px 9px;background:var(--rr-surface);border-color:var(--rr-border);overflow:hidden;}
.format-label {display:flex;justify-content:space-between;font-size:12px;padding:0 4px;margin-bottom:9px;}
.format-label small {color:var(--rr-muted);font-size:10px;}
.image-ratio-segments {display:flex;gap:2px;background:var(--rr-subtle);padding:4px;border-radius:14px;margin-bottom:14px;}
.image-ratio-segments button {display:flex;flex:1;align-items:center;justify-content:center;flex-direction:column;gap:8px;height:54px;border-radius:8px;color:var(--rr-muted);font-size:10px;cursor:pointer;}
.image-ratio-segments button>span {display:block;border:1px solid currentColor;border-radius:2px;}
.image-ratio-segments button.active,.image-quality-segments button.active {background:var(--rr-accent-surface);color:var(--rr-heading);}
.image-quality-segments {display:flex;background:var(--rr-subtle);padding:4px;border-radius:12px;}
.node-reference-row {display:flex;align-items:center;gap:10px;margin-bottom:8px;}
.image-upload-tile {width:48px;height:48px;align-items:center;justify-content:center;padding:0;border-style:dashed;border-radius:10px;color:var(--rr-muted);}
.ratio-options button.active,.resolution-options button.active {background:var(--rr-accent-surface);color:var(--rr-heading);}
.media-picker:focus-visible,.media-model-menu button:focus-visible,.image-format-menu button:focus-visible,.parameter-popover button:focus-visible {outline:2px solid var(--rr-muted);outline-offset:2px;}
.image-quality-segments button {flex:1;padding:7px;border-radius:8px;color:var(--rr-muted);font-size:12px;cursor:pointer;}
</style>

<style scoped>
/* Share the page shell's width and align the inner edges with the top bar. */
.project-home { display:block; box-sizing:border-box; height:100%; overflow-y:auto; overscroll-behavior:contain; padding-inline:32px; }
@media(max-width:720px) { .project-home { padding-inline:16px; } }
.workbench-project-heading { margin-bottom:16px; }
.workbench-defaults { max-width: 760px; margin: 0 auto; }
.workbench-defaults h2 { margin: 0 0 4px; font-size: 20px; }
.workbench-defaults > .video-hint { margin-bottom: 14px; }
.workbench-default-row { display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 8px 16px; padding: 12px 0; border-bottom: 1px solid var(--rr-border); }
.workbench-default-controls { display: flex; align-items: center; gap: 8px; min-width: 0; max-width: 100%; }
.workbench-default-controls :deep(.text-model-trigger) { display: flex; align-items: center; gap: 8px; background: var(--rr-surface); border: 1px solid var(--rr-border); border-radius: 8px; padding: 6px 10px; }
.project-heading-actions { display:flex; align-items:center; flex-wrap:wrap; gap:4px; }
.workbench-project-heading :deep(.v-tabs) { min-width: 0; max-width: 100%; }
.project-title { color:inherit; max-width:210px; padding:8px; outline:none; }
</style>

<style scoped>
.canvas-media-card,.preview-stage { position:relative; }
.canvas-card-empty audio { width:88%; }
</style>

<style scoped>
.canvas-group { position:absolute; border:1px solid color-mix(in srgb, var(--rr-border-strong) 80%, var(--rr-accent)); border-radius:16px; background:color-mix(in srgb, var(--rr-surface) 95%, var(--rr-accent)); pointer-events:auto; touch-action:none; }
.canvas-group.selected { border-color:var(--rr-accent); box-shadow:0 0 0 3px var(--rr-accent-surface); }
.canvas-group-head { display:flex; align-items:center; gap:7px; height:32px; box-sizing:border-box; padding:0 12px; border-bottom:1px solid var(--rr-border); border-radius:15px 15px 0 0; background:var(--rr-subtle); font-size:13px; font-weight:600; color:var(--rr-heading); cursor:move; user-select:none; }
.canvas-group-head :deep(.v-icon) { color:var(--rr-accent); }
.canvas-group-head small { color:var(--rr-muted); font-size:11px; font-weight:400; }
.canvas-group-toolbar { position:absolute; top:-46px; left:0; z-index:6; display:flex; align-items:center; gap:2px; padding:5px 6px; border:1px solid var(--rr-border); border-radius:22px; background:var(--rr-surface); box-shadow:var(--rr-shadow-menu); white-space:nowrap; }
.canvas-group-toolbar > button { padding:5px 10px; border-radius:14px; font-size:11px; color:var(--rr-muted); }
.canvas-group-toolbar > button:is(:hover,:focus-visible) { background:var(--rr-accent-surface); color:var(--rr-heading); }
.group-arrange { position:relative; }
.group-arrange summary { display:flex; align-items:center; gap:5px; padding:5px 10px; border-radius:14px; font-size:11px; color:var(--rr-muted); cursor:pointer; list-style:none; }
.group-arrange summary::-webkit-details-marker { display:none; }
.group-arrange[open] summary { background:var(--rr-accent-surface); color:var(--rr-heading); }
.group-arrange-menu { position:absolute; top:calc(100% + 6px); left:0; display:grid; gap:2px; min-width:132px; padding:5px; border:1px solid var(--rr-border); border-radius:10px; background:var(--rr-surface); box-shadow:var(--rr-shadow-menu); }
.group-arrange-menu button { padding:7px 9px; border-radius:6px; text-align:left; font-size:11px; color:var(--rr-text); }
.group-arrange-menu button:is(:hover,:focus-visible) { background:var(--rr-accent-surface); color:var(--rr-heading); }
.group-tool-divider { width:1px; height:16px; background:var(--rr-border); margin:0 4px; }
.group-tool-danger { color:var(--rr-error-text,var(--rr-muted)) !important; }
.canvas-group-resize { position:absolute; width:12px; height:12px; padding:0; border:1px solid var(--rr-border-strong); border-radius:3px; background:var(--rr-surface); opacity:0; pointer-events:none; transition:opacity .12s; }
.canvas-group.selected > .canvas-group-resize,.canvas-group-resize:focus-visible { z-index:6; opacity:1; pointer-events:auto; }
.canvas-group-resize.corner-nw { left:-6px; top:-6px; cursor:nwse-resize; }
.canvas-group-resize.corner-ne { right:-6px; top:-6px; cursor:nesw-resize; }
.canvas-group-resize.corner-sw { left:-6px; bottom:-6px; cursor:nesw-resize; }
.canvas-group-resize.corner-se { right:-6px; bottom:-6px; cursor:nwse-resize; }

.video-workspace .composer.media-floating-panel{position:absolute;z-index:8;margin:0;min-width:0;overflow:auto;overscroll-behavior:contain;box-sizing:border-box;background:var(--rr-surface);border:1px solid var(--rr-border);border-radius:14px;color:var(--rr-text)}
.video-workspace .composer.media-floating-panel textarea{background:transparent;border:0;resize:none;field-sizing:content}

</style>

<style src="./canvas-parameter-panels.css"></style>
<style scoped>
.note-hint { margin: 0 0 8px; font-size: 12px; color: var(--rr-muted); }
.note-input {
  width: 100%; box-sizing: border-box; resize: vertical; padding: 10px 12px; border-radius: var(--rr-radius-m);
  border: 1px solid var(--rr-border-strong); background: var(--rr-input);
  color: var(--rr-text); font: inherit; font-size: 13px; line-height: 1.6;
}
.note-input::placeholder { color: var(--rr-muted); opacity: 1; }
.note-input:focus-visible { outline: 2px solid var(--rr-accent-text); outline-offset: 2px; }
</style>
