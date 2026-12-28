<script setup lang="ts">
import { useI18n } from "../../../../../ribiwebgui/src/i18n/index";
import { computed, onBeforeUnmount, reactive, ref, watch } from "vue";
import type { ComputerControlEvents } from "./computerControlEvents";
import type { ComputerControlClient } from "./computerControlClient";
import { useComputerWork } from "./useComputerWork";
import { createComputerControlState } from "./computerControlState";
import { type ComputerTarget, type ComputerFieldSchema, computerTargetKey, computerRecordingQuality, writeField } from "./computerControlPresentation";
import { deviceSystemIcon, deviceSystemName } from "./deviceSystem";
import { COMPUTER_ACTIONS, computerActionDefinition, isComputerReadOnlyAction } from "@shared/agentInteractiveProtocol";
import { browserUuid } from "../../../../../ribiwebgui/src/browserUuid";
import { confirmDialog } from "../../../../../ribiwebgui/src/components/ui/confirmDialog";
import { managerAccessToken } from "../../../../../ribiwebgui/src/managerApi";
import { userFacingError } from "../../../../../ribiwebgui/src/userFacingError";
import ComputerControlSchemaFields from "./ComputerControlSchemaFields.vue";
import ComputerRecordingPanel from "./ComputerRecordingPanel.vue";
import ComputerControlObservation from "./ComputerControlObservation.vue";
import ComputerControlInput from "./ComputerControlInput.vue";
import { launchRemote, readRemoteSettings } from "./remoteDesktopSettings";
import ComputerRemoteDesktop from "./ComputerRemoteDesktop.vue";
import ComputerControlCanvas from "./ComputerControlCanvas.vue";
import DeviceComputerDesktop from "./DeviceComputerDesktop.vue";
import ComputerControlActionForm from "./ComputerControlActionForm.vue";
import RemoteTerminalDialog from "../../../../../ribiwebgui/src/components/RemoteTerminalDialog.vue";
import DeviceSettingsDialog from "./DeviceSettingsDialog.vue";
import DeviceControlCard from "./DeviceControlCard.vue";
import DeviceComputerFiles from "./DeviceComputerFiles.vue";
import DeviceCardPreview from "./DeviceCardPreview.vue";
import { devicePreviewCacheKey } from "./deviceCardPreviewCache";
const { t } = useI18n();
const props = defineProps<{
  target: ComputerTarget; latestVersion?: string; settingsOpen: boolean; active: boolean; pageActive?: boolean;
  client: ComputerControlClient; events?: ComputerControlEvents; previewRevision?: number;
  previewManagerId?: string; pinned?: boolean; lastSeenAt?: string;
}>();
const emit = defineEmits<{ "update:settingsOpen": [open: boolean]; "toggle-pin": [] }>();
const detailsVisited = ref(false);
const observationOpen = ref(false);
const observationVisited = ref(false);
function toggleObservation(event: Event) {
  observationOpen.value = (event.currentTarget as HTMLDetailsElement).open;
  if (observationOpen.value) observationVisited.value = true;
}
const remoteDesktopOpen = ref(false);
const remoteDesktopRevision = ref(0);
const remoteDesktopClosing = ref(false);
const remoteDesktopIssue = ref("");
watch(() => props.active, active => { if (!active) remoteDesktopOpen.value = false; });
const editor = createComputerControlState(reactive);
const draft = computed(() => editor.state.drafts.get(props.target.id));
const workReadAt=ref<number>();const workIssue=ref("");
const settingsError=ref("");
const loading = ref(false); const busy = ref(""); const error = ref(""); const receipt = ref<Record<string, unknown>>();
const activity = computed(() => control.value?.activity as Record<string, unknown> | undefined);
type ComputerActivityRow = { id: string; mode: string; phase: string; label: string; windowTitle?: string; canStop: boolean };
const otherActivities = computed(() => (activity.value?.activities ?? []) as ComputerActivityRow[]);
const activitySummary = computed(() => {
  const labels: Record<string, string> = {
    capturing: "正在获取画面", prepared: "图像已准备，模型送达待确认", provided: "已提供给模型",
    operating: "正在操作", returning: "正在归还鼠标和前台", returned: "本批次操作已结束",
    tracking: "正在跟踪目标", stopped: "本次操作已停止", failed: "本次操作需要处理", ready: "控制已就绪"
  };
  const phase = String(activity.value?.phase || "");
  if (!phase) return "";
  if (activity.value?.observerLabel) {
    const text = phase === "failed" ? "截图未完成" : phase === "capturing" ? "正在查看屏幕" : labels[phase];
    return `${activity.value.observerLabel} ${t(text || "状态待确认")}`;
  }
  return t(labels[phase] || "状态待确认");
});
function activityText(row: ComputerActivityRow): string {
  if (row.mode === "observation") return t(row.phase === "failed" ? "截图未完成" : row.phase === "capturing" ? "正在查看屏幕" : "截图已生成");
  if (row.mode === "gamepad") return t("正在操作手柄");
  return t(row.phase === "completed" ? "已向后台窗口发送输入" : "正在操作后台窗口");
}
const returnResult = computed(() => {
  const value = activity.value ? activity.value.returnState : receipt.value?.returnState;
  return value && typeof value === "object" ? value as Record<string, unknown> : undefined;
});
function returnDescription(value: unknown): string {
  const state = value && typeof value === "object" ? (value as Record<string, unknown>).state : value;
  const labels: Record<string, string> = {
    restored: "已归还", returned: "已归还", released: "已释放", yielded: "已让出给用户",
    unchanged: "保持用户当前选择", skipped: "保持用户当前选择", partial: "部分完成",
    failed: "归还失败", unavailable: "无法归还", pending: "归还待确认", disabled: "归还已关闭"
  };
  return t(labels[String(state)] || "状态待确认");
}
const windows = ref<Record<string,unknown>[]>([]);
const displays = ref<Record<string, unknown>[]>([]);
const foregroundDisplayId = ref<string>();
const displayLayoutRevision = ref<string>();
const control = ref<Record<string, unknown>>(); const terminal = ref(false); const image = ref<Record<string, unknown>>();
const imageFeature = ref("observation");
const knownLayers = ref<Record<string, unknown>[]>([]); const knownTracking = ref<Record<string, unknown>[]>([]);
const layer = ref<Record<string, unknown>>(); const tracking = ref<Record<string, unknown>>();
const inputRequestId = ref("");
const lastRequest = ref<Record<string, unknown>>();
const laneVersions = new Map<string,number>(); const pending = new Map<string,{sequence:number;action:string}>();
const laneFor = (action:string) => action.startsWith("annotation.track.") ? "tracking" : action.split(".")[0]!;
let workLoaded = false;let workSequence=0;let workController:AbortController|undefined;let workUnsubscribe:(()=>void)|undefined;let workScheduled=false;
let disposed = false; let readRevision = 0; let readController: AbortController | undefined; let actionRevision = 0; let observationRevision = 0;
const located = computed(() => !!props.target.instanceId);
const systemHint = computed(() => ({ platform: props.target.platform, name: props.target.name, id: props.target.id }));
const systemIcon = computed(() => deviceSystemIcon(systemHint.value));
const systemLabel = computed(() => deviceSystemName(systemHint.value) || t("系统未提供"));
const connected = computed(() => props.target.status === "online");
const remoteControlVersion = computed(() => typeof props.target.version === "string" ? props.target.version.trim() : undefined);
const versionColor = computed(() => {
  if (!remoteControlVersion.value || typeof props.latestVersion !== "string" || !props.latestVersion.trim()) return undefined;
  return remoteControlVersion.value === props.latestVersion.trim() ? "success" : "warning";
});
const settings = computed(() => draft.value?.value ?? props.target.computerSettings ?? {});
const enabled = computed(() => typeof settings.value.enabled === "boolean" ? settings.value.enabled : props.target.enabled !== false);
const features = computed(() => (settings.value.features || {}) as Record<string, unknown>);
const sessionId = computed(() => typeof control.value?.controlSessionId === "string" ? control.value.controlSessionId : "");
const hasControlSession = computed(() => !!sessionId.value && !["ended", "idle", "closed", "absent"].includes(String(control.value?.state || control.value?.status)));
const controlling = computed(() => !!sessionId.value && (control.value?.state || control.value?.status) === "active");
const controlSummary=computed(()=>{const state=String(control.value?.state || control.value?.status);return state === "starting" ? t("正在进入控制") : ["ending","stopping"].includes(state) ? t("正在退出控制") : controlling.value ? t("正在控制") : hasControlSession.value ? t("控制状态待确认") : t("未在控制");});
const screenshotUrl = computed(() => image.value?.data && image.value?.mimeType ? `data:${image.value.mimeType};base64,${image.value.data}` : "");
const trackingRows = computed(() => {const rows=new Map(knownTracking.value.map(value=>[value.trackingId,value]));if(tracking.value)rows.set(tracking.value.trackingId,tracking.value);return [...rows.values()];});
function trackingReason(record:Record<string,unknown>) {
 const effective=record.effective as {reason?:string}|undefined;
 const reason=typeof record.reason==="string"?record.reason:effective?.reason;
 if(!reason)return "";
 if(record.state!=="paused"&&record.state!=="stopped"&&record.state!=="lost")return reason;
 const category=reason.split(":")[0].replace(/^computer-/,"");
 const labels:Record<string,string>={
  "compute-budget":"截图与分析超过计算预算","memory-budget":"跟踪进程超过内存预算","target-budget":"跟踪目标超过数量上限",
  "expired":"跟踪到期","source-unavailable":"跟踪来源不可用","source-changed":"跟踪来源已改变"
 };
 return labels[category]?t(labels[category]):reason;
}
const trackingActive=computed(()=>trackingRows.value.some(value=>["tracking","running"].includes(String(value.state))));
const hasTrackingWork=computed(()=>trackingRows.value.some(value=>typeof value.trackingId === "string" && !["stopped","expired","absent"].includes(String(value.state))));
const trackingSummary=computed(()=>{const labels:Record<string,string>={tracking:"跟踪中",running:"跟踪中",lost:"跟踪目标丢失",ambiguous:"跟踪目标不明确",paused:"跟踪已暂停",stopping:"正在停止跟踪",uncertain:"跟踪状态待确认",failed:"跟踪失败",stopped:"跟踪已停止",expired:"跟踪已到期",absent:"当前没有该工作"};return [...new Set(trackingRows.value.map(value=>t(labels[String(value.state)] || String(value.state))))].join(" / ");});
const workResult = computed(() => ({injected:"输入已注入；应用效果尚未验证",posted:"输入已发送给窗口，应用效果待确认",activated:"目标窗口已切到前台",denied:"Windows 未允许切到前台",running:"正在执行",cancelled:"剩余动作已取消",uncertain:"结果待确认",failed:"执行失败",visible:"标注已显示",cleared:"标注已清除",stopped:"跟踪已停止",active:"正在控制",ended:"控制已退出",absent:"当前没有该工作"}[String(receipt.value?.state)] || ""));
function available(feature: string) { if(!located.value)return false;if(feature === "terminal")return props.target.terminalShells?.length !== 0; if(!props.target.capabilities)return ["files","observation"].includes(feature);return Object.values(COMPUTER_ACTIONS).some(definition=>definition.feature === feature && props.target.capabilities!.includes(definition.capability)); }
const previewKey = computed(() => {
  if (!props.previewManagerId) return;
  const applied = draft.value?.saved.settings ?? props.target.computerSettings;
  const appliedFeatures = applied?.features as Record<string, unknown> | undefined;
  if (connected.value && available("observation") && enabled.value && features.value.observation !== false &&
      applied?.enabled !== false && appliedFeatures?.observation !== false) {
    return devicePreviewCacheKey(props.previewManagerId, computerTargetKey(props.target));
  }
});

const settingSchema = computed(() => draft.value?.saved.schema as ComputerFieldSchema | undefined);
const desktopQuality = computed(() => computerRecordingQuality(draft.value?.saved.settings.recording ?? props.target.computerSettings?.recording));
const rendererIssue = ref("");
const filesPanel = ref<InstanceType<typeof DeviceComputerFiles>>();
const transfer = ref<{ percent?: number }>();
const selectActive = ref(false);
const { terminals, transfers, observers, stale, controlStale } = useComputerWork(props, control, workReadAt);
const terminalCount = computed(() => terminals.value.length);
const terminalLabel = computed(() => {
  if (!terminals.value.length) return "";
  const first = terminals.value[0]!;
  if (terminals.value.length > 1) return `${t("终端")} · ${terminals.value.length} ${t("个运行中")}`;
  return `${first.label} ${t(first.kind === "command" ? "正在执行终端命令" : "正在使用终端")}`;
});
const canQuery = computed(() => props.pageActive !== false && connected.value && located.value);
const canUse = (feature: string) => canQuery.value && enabled.value && features.value[feature] !== false && available(feature);
const canView = computed(() => props.active && canUse("observation") && props.target.capabilities?.includes("screenshots") !== false);
const canOpenTerminal = computed(() => canQuery.value && available("terminal"));
const remoteTarget = computed(() => props.active && connected.value && enabled.value &&
  features.value.input !== false && features.value.observation !== false &&
  available("input") && available("observation") ? computerTargetKey(props.target) : "");
let launchRevision = 0;
let unconfirmedTarget: string | undefined;
watch(remoteTarget, () => { ++launchRevision; rendererIssue.value = ""; });

async function openRemoteDesktop() {
  const key = remoteTarget.value;
  if (!key || remoteDesktopClosing.value || remoteDesktopOpen.value) return;
  const revision = ++launchRevision;
  const current = () => !disposed && revision === launchRevision && key === remoteTarget.value;
  remoteDesktopIssue.value = "";
  rendererIssue.value = "";
  remoteDesktopClosing.value = true;
  try {
    if (unconfirmedTarget === key) {
      const retry = await confirmDialog({
        title: t("重新打开远控窗口？"),
        message: t("上次启动还没有收到确认。请先查看任务栏，确认没有远控窗口后再打开。"),
        confirmText: t("再次打开")
      });
      if (!retry || !current()) return;
      unconfirmedTarget = undefined;
    }
    const result = await launchRemote(props.target, readRemoteSettings(), desktopQuality.value.maxWidth,
      managerAccessToken() ?? "", current);
    if (result === "uncertain") unconfirmedTarget = key;
    if (!current()) return;
    if (result === "unconfirmed") rendererIssue.value = t("无法确认桌面渲染是否可用，请重试。");
    if (result === "denied") rendererIssue.value = t("当前页面无权使用桌面渲染。");
    if (result === "unavailable") rendererIssue.value = t("当前页面无法使用桌面渲染。请检查本机组件，或选择浏览器渲染。");
    if (result === "uncertain") rendererIssue.value = t("请检查桌面窗口，尚未确认远控是否打开。");
    if (result === "browser") remoteDesktopOpen.value = true;
  } finally {
    remoteDesktopClosing.value = false;
  }
}
function closeRemoteDesktop(completion: Promise<boolean>) {
  remoteDesktopOpen.value = false;
  remoteDesktopClosing.value = true;
  void completion.then(confirmed => {
    remoteDesktopClosing.value = false;
    if (!confirmed) remoteDesktopIssue.value = t("远端退出状态待确认");
  });
}
const groups = [
  { title: "桌面", features: [
    { id:"observation", title:"窗口、截图与录屏", icon:"mdi-monitor-screenshot" },
    { id:"input", title:"前台共享键鼠", icon:"mdi-mouse" },
    { id:"annotation", title:"屏幕标注", icon:"mdi-vector-square" }
  ] },
  { title: "指定窗口", features: [
    { id:"windowActivation", title:"切换前台窗口", icon:"mdi-dock-window" },
    { id:"backgroundCapture", title:"后台窗口截图", icon:"mdi-monitor-screenshot" },
    { id:"backgroundInput", title:"后台窗口输入", icon:"mdi-keyboard-outline" }
  ] },
  { title: "独立输入设备", features: [{ id:"gamepad", title:"独立玩家手柄", icon:"mdi-gamepad-variant-outline" }] },
  { title: "终端命令", features: [{ id:"terminal", title:"命令与终端会话", icon:"mdi-console" }] },
  { title: "文件传输", features: [{ id:"files", title:"上传与下载", icon:"mdi-folder-outline" }] },
  { title: "智能体任务", features: [{ id:"agentTasks", title:"任务与执行程序", icon:"mdi-robot-outline" }] }
];

const featureUnavailable = (id: string) => id !== "agentTasks" && !available(id);
function groupSummary(group: { features: { id: string }[] }) {
  const on = group.features.filter(feature => features.value[feature.id] !== false).length;
  return `${on}/${group.features.length}`;
}
const saveStatus = computed(() => {
  const current = draft.value;
  if (!current) return "";
  if (current.saving) return t("保存中…");
  if (current.readbackUnconfirmed) return t("修改已提交，回读待确认");
  if (current.error) return `${t("未保存：")}${current.error}`;
  if (current.changes.size) return t("有未保存的修改");
  return t("设置已回读");
});
const settingsDiagnostics = computed(() => {
  const values=draft.value?.saved.diagnostics;
  return Array.isArray(values)?values.map(value=>String(value?.field||"")+" · "+String(value?.message||"")).join("\n"):"";
});
const defaultPaths = computed(() => {
  const paths:string[]=[];
  const visit=(schema:ComputerFieldSchema,prefix:string)=>{
    if(schema.type==="object"&&schema.properties)for(const [key,value]of Object.entries(schema.properties))visit(value as ComputerFieldSchema,prefix?prefix+"."+key:key);
    else if(prefix)paths.push(prefix);
  };
  if(settingSchema.value)visit(settingSchema.value,"");
  return paths;
});
async function restoreDefaults() {
  const current=draft.value;
  if(!current||current.saving||!defaultPaths.value.length)return;
  await editor.save(props.target.id,{},(_body,etag)=>props.client.resetSettings(props.target,defaultPaths.value,etag));
  if(current.conflict)await loadSettings();
}

async function loadSettings() {
  if (!located.value) return;
  const revision = ++readRevision; readController?.abort(); readController = new AbortController(); loading.value = true; settingsError.value="";
  try { const result = await props.client.settings(props.target, readController.signal); if (!disposed && revision === readRevision) { editor.acceptSettings(props.target.id, result); } }
  catch (reason) { if (!disposed && revision === readRevision) settingsError.value = userFacingError(reason); }
  finally { if (!disposed && revision === readRevision) loading.value = false; }
}
function edit(path: string[], value: unknown) {
  const current = draft.value; if (!current) return;
  current.value = writeField(current.value, path, value); current.changes.set(path.join("."), value); current.revision++;
  void save();
  if (value === false && (path.join(".") === `features.${imageFeature.value}` || path.join(".") === "enabled")) { image.value = undefined; ++observationRevision; }
}
async function save(manual=false) {
  const current = draft.value; if (!current || current.saving || current.readbackUnconfirmed && !manual) return;
  let patch: Record<string, unknown> = {};
  for (const [path, value] of current.changes) patch = writeField(patch, path.split("."), value);
  await editor.save(props.target.id, patch, (body, etag) => props.client.saveSettings(props.target, body, etag));
  if (current.conflict) await loadSettings();
  else if (!current.error && !current.readbackUnconfirmed && current.changes.size && !disposed) void save();
}
async function run(body: Record<string, unknown>) {
  if (!located.value) return;
  const action = String(body.action); const lane=laneFor(action); const definition = computerActionDefinition(action);
  const recovery=definition?.recovery && !definition.readOnly;
  if (pending.has(lane) && !recovery) return;
  const sequence=(laneVersions.get(lane)||0)+1;laneVersions.set(lane,sequence);pending.set(lane,{sequence,action});
  const captureRevision = observationRevision; const request = { ...body }; ++actionRevision;
  if (definition?.receipt || action === "annotation.update") request.requestId ||= browserUuid();
  if (["control.end", "input.execute"].includes(action) && sessionId.value) request.controlSessionId = sessionId.value;
  if (["input.execute", "annotation.show", "annotation.track.start"].includes(action) && !request.source && image.value?.source) request.source = image.value.source;
  if (action === "input.execute") inputRequestId.value = String(request.requestId);
  busy.value = action; error.value = ""; lastRequest.value = request;
  try {
    const result = await props.client.action(props.target, request);
    if (disposed || sequence !== laneVersions.get(lane)) return;
    receipt.value = result;
    if(action === "windows.list" && Array.isArray(result.windows))windows.value=result.windows;
    if (action === "displays.list" && Array.isArray(result.displays)) {
      displays.value = result.displays as Record<string, unknown>[];
      foregroundDisplayId.value = typeof result.foregroundDisplayId === "string" ? result.foregroundDisplayId : undefined;
      displayLayoutRevision.value = typeof result.layoutRevision === "string" ? result.layoutRevision : undefined;
    }
    if (action.startsWith("control.")) {control.value = result;workReadAt.value=Date.now();}
    if (action.startsWith("annotation.track.")) tracking.value = result;
    else if (action.startsWith("annotation.")) layer.value = result;
    const captureFeature = action === "screen.capture.background" ? "backgroundCapture" : "observation";
    const capture = action === "screen.capture" || action === "screen.capture.background" ? result : result.capture;
    if (captureRevision === observationRevision && capture && typeof capture === "object" && features.value[captureFeature] !== false && enabled.value) {
      image.value = capture as Record<string, unknown>;
      imageFeature.value = captureFeature;
    }
  } catch (reason) { if (!disposed && sequence === laneVersions.get(lane)) error.value = isComputerReadOnlyAction(action) ? userFacingError(reason) : `${userFacingError(reason)}；可查询原操作状态，未自动重发。`; }
  finally { if (!disposed && sequence === laneVersions.get(lane)) {pending.delete(lane);busy.value=Array.from(pending.values()).at(-1)?.action || "";} }
}
async function stopTracking() { const ids = new Set(trackingRows.value.filter(value=>!["stopped","expired","absent"].includes(String(value.state))).map(value=>value.trackingId).filter(value=>typeof value==="string")); for (const trackingId of ids) await run({action:"annotation.track.stop",trackingId}); }
function clearAllLayers() { void run({action:"annotation.clear"}); }
function clearLayer() { if (layer.value?.layerId || tracking.value?.layerId) void run({ action:"annotation.clear", layerId:layer.value?.layerId || tracking.value?.layerId }); }
function invalidateObservation() { image.value=undefined;++observationRevision; }
function refreshWork() { workLoaded=false;void loadWork(); }
function invalidateWork() {
 workLoaded=false;++workSequence;workController?.abort();
 if(workScheduled)return;workScheduled=true;queueMicrotask(()=>{workScheduled=false;if(!disposed&&props.active&&props.settingsOpen)void loadWork();});
}
function openTerminal(select = false) {
  if (!canOpenTerminal.value) return;
  selectActive.value = select;
  terminal.value = true;
}
function endControl() { void run({ action:"control.end", controlSessionId:sessionId.value }); }
async function loadWork() {
 if (workLoaded || !connected.value || !located.value) return; workLoaded = true; const revision = actionRevision;const sequence=++workSequence;workController?.abort();const controller=new AbortController();workController=controller;workIssue.value="";
 const hasActivity = sessionId.value || ["input","observation","backgroundInput","backgroundCapture","gamepad"].some(available);
 const results = await Promise.allSettled([hasActivity ? props.client.action(props.target,{action:"control.status"},controller.signal) : Promise.resolve(undefined), available("annotation") || knownLayers.value.length || layer.value || tracking.value ? props.client.action(props.target,{action:"annotation.status"},controller.signal) : Promise.resolve(undefined)]);
 if (disposed || revision !== actionRevision || sequence !== workSequence || controller.signal.aborted) return;
 if(results.some(value=>value.status === "rejected"))workIssue.value=t("工作状态暂未更新；保留上次读取的状态。");
 if (results[0]?.status === "fulfilled" && results[0].value) {control.value = results[0].value;workReadAt.value=Date.now();}
 if (results[1]?.status === "fulfilled" && results[1].value) { const result=results[1].value; const layers=Array.isArray(result.layers)?result.layers as Record<string,unknown>[]:result.layerId?[result]:[];knownLayers.value=layers;if(layers[0])layer.value=layers[0];
   const retained=[...knownTracking.value,...(tracking.value?[tracking.value]:[])];const ids=[...new Set([...layers.map(value=>value.trackingId),...retained.filter(value=>!["stopped","expired","failed","absent"].includes(String(value.state))).map(value=>value.trackingId)].filter((value):value is string=>typeof value === "string"))];
   const statuses=await Promise.allSettled(ids.map(trackingId=>props.client.action(props.target,{action:"annotation.track.status",trackingId},controller.signal)));
   if(!disposed && revision === actionRevision && sequence === workSequence && !controller.signal.aborted){knownTracking.value=statuses.flatMap((value,index)=>value.status==="fulfilled"?[{trackingId:ids[index],...value.value}]:retained.filter(old=>old.trackingId===ids[index]));if(tracking.value?.trackingId){const current=knownTracking.value.find(value=>value.trackingId===tracking.value?.trackingId);if(current)tracking.value=current;}}
 }
}
watch([()=>props.settingsOpen,()=>props.active,()=>props.target.id,()=>props.target.ownerDeviceId,()=>props.target.instanceId],([open,active])=>{
 workUnsubscribe?.();workUnsubscribe=undefined;workLoaded=false;++workSequence;workController?.abort();
 if(open && active){
  detailsVisited.value=true;
  if(!located.value)return;
  if(!draft.value)void loadSettings();
  workUnsubscribe=props.events?.subscribe(props.target,invalidateWork);
  void loadWork();
 }
 else invalidateObservation();
},{immediate:true});
watch(() => computerTargetKey(props.target), () => {
  terminal.value = false;
  selectActive.value = false;
  transfer.value = undefined;
  remoteDesktopOpen.value = false;
  knownLayers.value = []; knownTracking.value = []; layer.value = tracking.value = undefined;
  workReadAt.value = undefined;
  windows.value = []; displays.value = [];
  lastRequest.value = undefined;
  ++actionRevision;++observationRevision;for(const [lane,version]of laneVersions)laneVersions.set(lane,version+1);pending.clear();busy.value="";image.value = undefined; control.value = undefined; receipt.value = undefined; readController?.abort(); });
onBeforeUnmount(() => { disposed = true; ++readRevision; ++actionRevision; readController?.abort(); ++workSequence;workController?.abort();workUnsubscribe?.();editor.dispose(); });
</script>
<template>
  <DeviceControlCard kind="computer" :data-computer-id="target.id" :name="target.name"
    :icon="systemIcon" :system="systemLabel" :status="target.status" :disabled="!enabled"
    :last-seen-at="lastSeenAt ?? target.lastSeenAt" :pinned="pinned" configurable
    @toggle-pin="emit('toggle-pin')" @open-settings="emit('update:settingsOpen', true)">
    <template #preview>
      <DeviceCardPreview :icon="systemIcon" :node="target.kind === 'node'" :preview-key="previewKey"
        :client="client" :revision="previewRevision"
        :target="active && !remoteDesktopOpen && target.capabilities?.includes('deviceCardPreview') ? target : undefined" />
    </template>
    <template #deviceInfo><slot name="deviceInfo" /></template>
    <template #label>
      <span v-if="target.local">{{ t('本机') }}</span>
      <span v-else>{{ target.kind === 'host' ? t('主机') : t('远端节点') }}</span>
      <span v-if="target.tags?.[0]" data-no-i18n :title="target.tags.join(' · ')">{{ target.tags[0] }}</span>
    </template>
    <template #version>
      <v-chip class="device-control-card__version" size="x-small" variant="tonal" :color="versionColor" :title="versionColor ? `${t('最新远控版本')} ${latestVersion}` : undefined">
        <span v-if="remoteControlVersion">{{ t(connected ? '远控版本' : '上次上报版本') }} <span data-no-i18n>{{ remoteControlVersion }}</span></span>
        <template v-else>{{ t('版本未上报') }}</template>
      </v-chip>
    </template>
    <template #actions>
      <DeviceComputerDesktop :target="target" :client="client" :can-view="canView" :can-control="!!remoteTarget"
        :closing="remoteDesktopClosing" @control="openRemoteDesktop" />
      <v-btn data-computer-terminal variant="outlined" prepend-icon="mdi-console" :disabled="!canOpenTerminal"
        :aria-label="t('终端命令') + ' · ' + target.name" @click="openTerminal()">{{ t('终端') }}</v-btn>
      <DeviceComputerFiles ref="filesPanel" :target="target" :client="client"
        :disabled="!canUse('files')" @transfer="transfer = $event" />
    </template>
    <template #settings>
      <DeviceSettingsDialog :open="settingsOpen && active" :eager="detailsVisited" :name="target.name"
      :icon="systemIcon" @update:open="emit('update:settingsOpen', $event)">
    <div v-if="detailsVisited" class="computer-details">
      <p v-if="!located" class="computer-note">{{ t('尚未取得此主机的执行实例。刷新连接目录后可读取设置；此条目没有猜测的执行目标。') }}</p>
      <p v-if="!target.platform || target.ownerName" class="computer-note"><template v-if="!target.platform">{{ t('系统未提供') }}</template><template v-if="target.ownerName">{{ t(' · 所属主机：') }}{{ target.ownerName }}</template></p>
      <v-alert v-if="target.issue" type="warning" variant="tonal">{{ target.issue }}{{ t(' · 最近信息保留，未将读取失败标记为离线。') }}</v-alert>
      <v-alert v-if="error" type="error" variant="tonal">{{ error }}</v-alert>
      <v-alert v-if="settingsError" type="warning" variant="tonal">{{ t('此电脑的设置暂不可用，已提供的操作仍可使用。') }} {{ settingsError }}</v-alert>
      <v-alert v-if="settingsDiagnostics" type="warning" variant="tonal">{{ t('部分设置需要修复；其他功能可继续使用。') }}<pre>{{ settingsDiagnostics }}</pre></v-alert>
      <p v-if="loading" role="status">{{ t('正在读取此电脑设置…') }}</p>
      <p v-if="hasControlSession && (!enabled || features.input === false)" role="status" class="computer-note">{{ t('关闭设置与执行停止分别确认；当前退出状态待回读，请刷新工作状态。') }}</p>
      <p v-if="workResult" class="computer-note" role="status">{{ workResult }}</p>
      <p v-if="workIssue" class="computer-note" role="status">{{ workIssue }}</p>
      <section v-if="activitySummary || otherActivities.length" aria-live="polite" class="computer-activity">
        <div v-if="activitySummary">{{ activitySummary }}<span v-if="activity?.sourceDisplay"> · {{ (activity.sourceDisplay as any).displayId }}</span></div>
        <div v-for="row in otherActivities" :key="row.id" class="computer-activity-row">
          <span>{{ row.label }} {{ activityText(row) }}<template v-if="row.windowTitle"> · {{ row.windowTitle }}</template></span>
          <v-btn v-if="row.canStop" :disabled="!connected" variant="text" size="small" :aria-label="`${t('停止本次操作')} · ${row.label}`" @click="run({action:'input.cancel', requestId:row.id})">{{ t('停止本次操作') }}</v-btn>
        </div>
      </section>

      <section class="computer-session" aria-label="computer session" role="group">
        <div class="computer-session-copy">
          <strong>{{ controlSummary }}</strong>
          <span v-if="control?.source && (control.source as Record<string,unknown>).label"> · {{ (control.source as Record<string,unknown>).label }}</span>
          <span v-if="control?.source && (control.source as Record<string,unknown>).taskId">{{ t(' · 关联任务（详情）') }}</span>
          <p v-if="trackingRows.length" class="computer-note">{{ trackingSummary }}</p>
          <p v-if="control?.remainingMs !== undefined" class="computer-note">{{ t('空闲退出剩余 ') }}{{ control.remainingMs === null ? t('已关闭') : Math.ceil(Number(control.remainingMs) / 1000) }}{{ t(' 秒 · ') }}{{ control.exitShortcut || t('快捷键状态未提供') }}</p>
          <p v-if="control?.presentation" class="computer-note">{{ t('Agent 指针：') }}{{ (control.presentation as any)?.pointer ? t('已开启') : t('已关闭') }}{{ t(' · 退出快捷键：') }}{{ (control.presentation as any)?.hotkey?.registered ? t('已注册') : (control.presentation as any)?.hotkey?.error || t('注册失败或冲突') }}</p>
          <p v-if="workReadAt" class="computer-note">{{ t('最近状态读取：') }} {{ new Date(workReadAt).toLocaleTimeString() }}</p>
        </div>
        <div class="work-buttons">
          <v-btn :disabled="!remoteTarget" :loading="remoteDesktopClosing" variant="tonal" @click="openRemoteDesktop">{{ t('远程控制') }}</v-btn>
          <v-btn v-if="hasControlSession" color="warning" variant="tonal" :loading="busy === 'control.end'" @click="endControl">{{ t('退出控制') }}</v-btn>
          <v-btn v-if="hasTrackingWork" variant="tonal" :disabled="!connected" :loading="busy === 'annotation.track.stop'" @click="stopTracking">{{ t('停止跟踪') }}</v-btn>
          <v-btn variant="text" :disabled="!connected" @click="refreshWork">{{ t('刷新工作状态') }}</v-btn>
        </div>
        <div v-if="layer?.layerId || tracking?.layerId || knownLayers.length" class="work-buttons computer-session-actions">
          <v-btn :disabled="!connected || !(layer?.layerId || tracking?.layerId)" :loading="busy === 'annotation.clear'" variant="text" @click="clearLayer">{{ t('清除标注') }}</v-btn>
          <v-btn :disabled="!connected || !(available('annotation') || knownLayers.length || layer?.layerId || tracking?.trackingId)" variant="text" @click="clearAllLayers">{{ t('清除全部标注') }}</v-btn>
        </div>
      </section>

      <template v-if="draft && settingSchema">
        <div class="computer-master">
          <div class="computer-master-copy">
            <v-switch :model-value="enabled" :label="t('启用此电脑')" :loading="draft.saving" hide-details color="primary" @update:model-value="edit(['enabled'],$event)" />
            <p class="computer-note">{{ enabled ? t('此电脑的设备能力与执行目标已启用。') : t('已停用：设置会保留，执行目标不接受新操作。') }}</p>
          </div>
          <span class="computer-save-state" role="status">{{ saveStatus }}</span>
        </div>
      </template>

      <section v-for="group in groups" :key="group.title" class="computer-capability-card">
        <header class="computer-capability-head">
          <h3>{{ t(group.title) }}</h3>
          <span class="computer-capability-count">{{ groupSummary(group) }}</span>
        </header>
        <div v-for="feature in group.features" :key="feature.id" class="computer-feature-row" :class="{ 'is-unavailable': featureUnavailable(feature.id) }">
          <details class="computer-feature" @toggle="feature.id === 'observation' && toggleObservation($event)">
            <summary>
              <v-icon :icon="feature.icon" size="18" />
              <h4>{{ t(feature.title) }}</h4>
              <v-chip v-if="featureUnavailable(feature.id)" size="x-small" color="warning" variant="tonal">{{ t('此执行端未声明') }}</v-chip>
              <v-chip v-else-if="features[feature.id] === false" size="x-small" variant="tonal">{{ t('已关闭') }}</v-chip>
            </summary>
            <p v-if="featureUnavailable(feature.id)" class="computer-note">{{ t('此执行端尚未声明支持此功能，保存的开关选择仍保留。更新对应客户端后可刷新能力。') }}</p>
            <template v-if="feature.id === 'terminal'">
              <v-btn variant="tonal" :disabled="!canOpenTerminal" @click="openTerminal()">{{ t('打开终端') }}</v-btn>
            </template>
            <template v-else-if="feature.id === 'files'">
              <v-btn variant="tonal" :disabled="!canQuery" @click="filesPanel?.showFiles()">{{ t('文件传输') }}</v-btn>
            </template>
            <template v-else-if="feature.id === 'agentTasks'"><p class="computer-note">{{ t('任务绑定和执行程序继续使用原智能体配置。') }}</p><v-btn variant="tonal" :disabled="!located" :to="{path:'/rabilink',query:{tab:'agents',deviceId:target.ownerDeviceId || undefined,instanceId:target.instanceId}}">{{ t('前往此电脑的智能体任务配置') }}</v-btn></template>
            <template v-else-if="feature.id === 'observation'"><ComputerControlObservation :windows="windows" :displays="displays" :foreground-display-id="foregroundDisplayId" :layout-revision="displayLayoutRevision" :capabilities="target.capabilities" :disabled="!connected || !enabled || features.observation === false" :busy="!!busy" @source-change="invalidateObservation" @submit="run" />
              <ComputerRecordingPanel v-if="observationVisited && target.capabilities?.includes('screenRecording')" :client="client" :target="target"
                :visible="active && settingsOpen && observationOpen" :enabled="connected && enabled && features.observation !== false" />
              <ComputerControlSchemaFields v-if="draft && settingSchema?.properties?.recording"
                :schema="{...settingSchema, properties:{recording:settingSchema.properties.recording}}" :model-value="draft.value" :disabled="!enabled" @change="edit" /></template>
            <template v-else-if="feature.id === 'input'"><ComputerControlInput :session-id="controlling ? sessionId : ''" :request-id="inputRequestId" :disabled="!connected || !enabled || features.input === false || !available('input') || !controlling" :busy="!!busy" @submit="run" /></template>
            <template v-else><ComputerControlActionForm :capabilities="target.capabilities" :group="feature.id" :windows="windows" :can-list-windows="connected && enabled && features.observation !== false && target.capabilities?.includes('windows')" :busy="!!busy" :disabled="!connected || !enabled || features[feature.id] === false || !available(feature.id)" @submit="run" /></template>
          </details>
          <v-switch v-if="draft && settingSchema" class="computer-feature-switch" :model-value="features[feature.id] !== false" :disabled="!enabled || featureUnavailable(feature.id)" hide-details density="compact" color="primary" :aria-label="t(feature.title)" @update:model-value="edit(['features',feature.id],$event)" />
        </div>
      </section>

      <p class="computer-note">{{ t('终端和智能体也可能通过各自工具操作文件或鼠标键盘。') }}</p>

      <template v-if="draft && settingSchema">
        <details class="computer-settings"><summary>{{ t('控制体验、标注与资源参数') }}</summary><ComputerControlSchemaFields :schema="{...settingSchema,properties:Object.fromEntries(Object.entries(settingSchema.properties || {}).filter(([key])=>!['enabled','features','recording'].includes(key)))}" :model-value="draft.value" :disabled="!enabled" :disabled-paths="(settings.annotation as Record<string,unknown>)?.dynamicEnabled === true ? [] : ['annotation.backend','annotation.rateHz','annotation.tracking']" @change="edit" /><p class="computer-note">{{ t('开始跟踪后会持续采集画面并增加处理开销。') }}</p></details>
        <v-alert v-if="draft.application?.state === 'unconfirmed'" type="warning" variant="tonal">{{ t('设置已保存；执行应用或停止仍待确认。') }} {{ draft.application.issue ? t(draft.application.issue) : '' }}</v-alert>
        <p v-else-if="draft.application?.state === 'offline'" class="computer-note">{{ t('设置已保存；目标离线，执行应用尚未确认。') }}</p>
        <p v-if="draft.application?.readbackIssue" class="computer-note">{{ t(draft.application.readbackIssue) }}</p>
        <div class="computer-save"><v-btn variant="tonal" :loading="draft.saving" :disabled="draft.saving || !defaultPaths.length" @click="restoreDefaults">{{ t('恢复默认设置') }}</v-btn><v-btn color="primary" :loading="draft.saving" :disabled="!draft.changes.size" @click="save(true)">{{ t(draft.readbackUnconfirmed ? '按最新版本重新应用编辑值' : '保存设置') }}</v-btn><span role="status">{{ saveStatus }}</span><v-btn v-if="draft.conflict" variant="text" @click="save(true)">{{ t('按新版本保存保留的修改') }}</v-btn></div>
      </template>
      <section v-if="trackingRows.length" class="computer-tracking"><h3>{{ t('当前跟踪') }}</h3><div v-for="record in trackingRows" :key="String(record.trackingId)"><p class="computer-note">{{ record.state }}{{ t(' · 实际频率 ') }}{{ (record.metrics as any)?.rateHz ?? t('未测量') }}{{ t(' 次/秒 · 分析宽度 ') }}{{ (record.effective as any)?.maxAnalysisWidth ?? t('未测量') }}{{ t(' · 处理 ') }}{{ (record.metrics as any)?.processingMs ?? t('未测量') }} ms</p><p v-if="trackingReason(record)" class="computer-note">{{ trackingReason(record) }}</p><ul><li v-for="target in (record.targets as any[] || [])" :key="target.id">{{ target.description || target.id }} · {{ target.state }}<span v-if="target.similarity !== undefined">{{ t(' · 模板相似值 ') }}{{ target.similarity }}</span></li></ul></div></section>
      <figure v-if="screenshotUrl && active && image" class="computer-preview"><ComputerControlCanvas :image="image" :window-points="activity?.windowPointers" :disabled="!enabled || features.annotation === false || !available('annotation')" :tracking-supported="target.capabilities?.includes('tracking') === true" :busy="!!busy" :dynamic-enabled="(settings.annotation as Record<string,unknown>)?.dynamicEnabled === true" :duration-ms="(settings.annotation as Record<string,unknown>)?.staticDurationMs" :backend="(settings.annotation as Record<string,unknown>)?.backend" :rate-hz="(settings.annotation as Record<string,unknown>)?.rateHz" @show="run" @track="run" /><div class="work-buttons"><v-btn :href="screenshotUrl" target="_blank" rel="noopener noreferrer" variant="text">{{ t('查看原图') }}</v-btn><v-btn :href="screenshotUrl" :download="`${target.name}-screen.png`" variant="text">{{ t('保存截图') }}</v-btn></div><figcaption>{{ image?.capturedAt || t('时间未提供') }}{{ t(' · 当前图像仅为观察；指针或预览不代表输入成功。') }}</figcaption></figure>
      <details v-if="active && (image || returnResult)" class="computer-information">
        <summary>{{ t('当前画面与操作结果') }}</summary>
        <dl>
          <template v-if="image">
          <dt>{{ t('画面范围') }}</dt><dd>{{ (image.source as any)?.displayId || (image.source as any)?.scope || (image.source as any)?.kind || t('来源未提供') }}</dd>
          <dt>{{ t('图像尺寸') }}</dt><dd>{{ image.width }} × {{ image.height }} {{ t('像素') }}</dd>
          <dt>{{ t('获取时间') }}</dt><dd>{{ image.capturedAt || t('时间未提供') }}</dd>
          <dt>{{ t('图像送达') }}</dt><dd>{{ image.deliveryState === 'provided' ? t('已提供给模型') : image.deliveryState === 'prepared' ? t('图像已准备，模型送达待确认') : t('截图已生成') }}</dd>
          </template>
          <template v-if="returnResult">
            <dt>{{ t('鼠标光标') }}</dt><dd>{{ returnDescription(returnResult.cursor) }}</dd>
            <dt>{{ t('前台焦点') }}</dt><dd>{{ returnDescription(returnResult.foreground) }}</dd>
            <dt>{{ t('按键释放') }}</dt><dd>{{ returnDescription(returnResult.keys) }}</dd>
          </template>
        </dl>
      </details>
      <details v-if="receipt || lastRequest || control || knownLayers.length" class="computer-diagnostics"><summary>{{ t('操作结果与详情') }}</summary><pre>{{ JSON.stringify({request:lastRequest,result:receipt,control,layers:knownLayers,tracking:knownTracking,application:draft?.application},null,2) }}</pre></details>
    </div>
      </DeviceSettingsDialog>
    </template>
    <template #feedback>
      <div v-for="(row, index) in observers" :key="'observer-' + index" class="computer-activity-row" role="status">
        <span><v-icon icon="mdi-eye-outline" size="16" /> {{ row.label }} {{ t(stale ? '状态待确认' : '正在查看屏幕') }}</span>
      </div>
      <div v-if="hasControlSession" class="computer-activity-row" role="status">
        <span><v-icon icon="mdi-mouse" size="16" /> {{ (control?.source as any)?.label }} {{ connected && !controlStale && !workIssue ? (controlling ? t('正在控制电脑') : controlSummary) : t('控制状态待确认') }}</span>
        <v-btn size="small" variant="text" color="warning" :disabled="!canQuery" :loading="busy === 'control.end'" @click="endControl">{{ t('退出控制') }}</v-btn>
      </div>
      <div v-if="terminalCount" class="computer-activity-row" role="status">
        <span><v-icon icon="mdi-console" size="16" /> {{ stale ? t('终端状态待确认') : terminalLabel }}</span>
        <v-btn size="small" variant="text" :disabled="!canOpenTerminal" @click="openTerminal(true)">{{ t('查看输出') }}</v-btn>
      </div>
      <div v-for="(row, index) in transfers" :key="'transfer-' + index" class="computer-activity-row" role="status">
        <span><v-icon icon="mdi-folder-outline" size="16" /> {{ row.label }} {{ t(stale ? '状态待确认' : '正在传输文件') }} · {{ row.percent }}%</span>
        <v-btn v-if="row.uploadId" size="small" variant="text" @click="filesPanel?.showFiles(row.uploadId)">{{ t('查看进度') }}</v-btn>
      </div>
      <div v-if="transfer && !transfers.some(row => row.uploadId)" class="computer-activity-row" role="status">
        <span v-if="!transfers.length"><v-icon icon="mdi-folder-outline" size="16" /> {{ t('正在传输文件') }}<template v-if="transfer.percent !== undefined"> · {{ transfer.percent }}%</template></span>
        <v-btn size="small" variant="text" @click="filesPanel?.showFiles()">{{ t('查看进度') }}</v-btn>
      </div>
      <span v-if="trackingRows.length" class="current-work">{{ t('最近状态：') }}{{ trackingSummary }}</span>
      <span v-if="remoteDesktopIssue" class="computer-note" role="status">{{ remoteDesktopIssue }}</span>
    </template>
    <v-snackbar :model-value="!!rendererIssue" :timeout="6500" @update:model-value="rendererIssue = ''">{{ rendererIssue }}</v-snackbar>
    <ComputerRemoteDesktop v-if="remoteDesktopOpen && active" :key="remoteDesktopRevision" :target="target" :client="client" :events="events"
      :quality="desktopQuality" :preview-key="previewKey" @close="closeRemoteDesktop" @reconnect="remoteDesktopRevision++" />
    <RemoteTerminalDialog v-if="terminal" :key="computerTargetKey(target)" :instance-id="target.instanceId"
      :owner-device-id="target.ownerDeviceId" :name="target.name" :token="managerAccessToken() ?? ''"
      :version="target.version" :disabled="!canUse('terminal')" :select-active="selectActive" @close="terminal=false" />
  </DeviceControlCard>
</template>
<style scoped>
.computer-activity { padding: 10px 14px; margin: 8px 0; border-inline-start: 3px solid rgb(var(--v-theme-primary)); background: rgba(var(--v-theme-primary), .08); border-radius: 8px; font-weight: 600; }
.computer-activity-row { display: flex; align-items: center; justify-content: space-between; gap: 8px; min-height: 32px; overflow-wrap: anywhere; }
.computer-information { border: 1px solid rgb(var(--v-theme-outline-variant)); border-radius: 10px; padding: 12px; }
.computer-information summary { cursor: pointer; font-weight: 600; }
.computer-information dl { display: grid; grid-template-columns: max-content minmax(0, 1fr); gap: 8px 14px; margin: 12px 0 0; }
.computer-information dt { color: rgb(var(--v-theme-on-surface-variant)); }
.computer-information dd { margin: 0; overflow-wrap: anywhere; }

.work-buttons { display: flex; gap: 8px; flex-wrap: wrap; }
.computer-details { min-width: 0; display: grid; gap: 14px; }
.computer-note { color: var(--rr-muted); font-size: .85rem; margin: 4px 0; line-height: 1.6; }
.current-work { color: var(--rr-accent-strong); font-size: .85rem; }

.computer-session { padding: 14px 16px; background: var(--rr-surface); border: 1px solid var(--rr-border-soft); border-radius: 12px; display: grid; gap: 10px; }
.computer-session-copy { display: grid; gap: 4px; min-width: 0; }
.computer-session-copy > strong { font-size: .95rem; }
.computer-session-actions { border-top: 1px solid var(--rr-border-soft); padding-top: 8px; }

.computer-master { display: flex; align-items: flex-start; justify-content: space-between; gap: 16px; flex-wrap: wrap; padding: 12px 16px; border: 1px solid var(--rr-border-soft); border-radius: 12px; background: var(--rr-subtle); }
.computer-master-copy { min-width: min(280px, 100%); flex: 1 1 280px; }
.computer-save-state { color: var(--rr-muted); font-size: .8rem; align-self: center; }

.computer-capability-card { border: 1px solid var(--rr-border-soft); border-radius: 12px; background: var(--rr-surface); padding: 4px 16px 8px; }
.computer-capability-head { display: flex; align-items: center; gap: 10px; padding: 12px 0 8px; border-bottom: 1px solid var(--rr-border-soft); }
.computer-capability-head h3 { margin: 0; font-size: .95rem; font-weight: 600; color: var(--rr-heading); }
.computer-capability-count { margin-inline-start: auto; font-size: .78rem; color: var(--rr-muted); font-variant-numeric: tabular-nums; }
.computer-feature-row { display: grid; grid-template-columns: minmax(0, 1fr) auto; align-items: start; gap: 8px 16px; padding: 2px 0; border-top: 1px solid var(--rr-border-faint); }
.computer-feature-row:first-of-type { border-top: 0; }
.computer-feature-row.is-unavailable { opacity: .62; }
.computer-feature { min-width: 0; }
.computer-feature > summary { cursor: pointer; list-style: none; display: flex; align-items: center; gap: 10px; padding: 12px 0; border-radius: 8px; }
.computer-feature > summary::-webkit-details-marker { display: none; }
.computer-feature > summary::after { content: ""; width: 7px; height: 7px; margin-inline-start: 2px; border-right: 1.5px solid var(--rr-muted); border-bottom: 1.5px solid var(--rr-muted); transform: rotate(45deg); transition: transform var(--rr-duration-fast) var(--rr-ease-out); flex: none; }
.computer-feature[open] > summary::after { transform: rotate(-135deg); }
.computer-feature > summary:focus-visible { outline: 2px solid var(--rr-accent-strong); outline-offset: 3px; }
.computer-feature h4 { font-size: .95rem; font-weight: 500; flex: 1; margin: 0; min-width: 0; }
.computer-feature-switch { margin-top: 4px; flex: none; }
.computer-feature > *:not(summary) { padding-bottom: 4px; }

.computer-settings > summary, .computer-diagnostics > summary { cursor: pointer; font-weight: 600; padding: 10px 0; }
.computer-save { display: flex; flex-wrap: wrap; align-items: center; gap: 12px; font-size: .85rem; }
.computer-preview { margin: 0; min-width: 0; }
.computer-preview img { display: block; max-width: 100%; height: auto; border-radius: 8px; }
.computer-preview figcaption { font-size: .8rem; color: var(--rr-muted); margin-top: 6px; }
.computer-diagnostics pre { max-height: 320px; overflow: auto; white-space: pre-wrap; overflow-wrap: anywhere; font-size: .75rem; }
@media (max-width: 650px) {
  .computer-feature-row { grid-template-columns: minmax(0, 1fr) auto; gap: 4px 10px; }
  .computer-capability-card { padding-inline: 12px; }
}
</style>
