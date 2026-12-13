<script setup lang="ts">
import { previewAccessDenied } from "../../../../../ribiwebgui/src/readPreviewCache";
import { readWorkbenchPreview, workbenchCanvasListKey, writeWorkbenchPreview } from "./workbenchReadPreviews";
import { loadWorkbenchDefinition } from "./workbenchDefinition";
import WorkbenchAgentPicker from "./WorkbenchAgentPicker.vue";
import WorkbenchAgentChat from "./WorkbenchAgentChat.vue";
import WorkbenchPromptInput, { type PromptAttachment } from "./WorkbenchPromptInput.vue";
import WorkbenchTextModelPicker from "./WorkbenchTextModelPicker.vue";
import { agentSelectionFromConfig, applyAgentSelection, type WorkbenchAgentSelection } from "./workbenchAgentCatalog";
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { browserUuid } from "../../../../../ribiwebgui/src/browserUuid";
import WorkbenchItemListSettings from "./WorkbenchItemListSettings.vue";
import WorkbenchRunPanel from "./WorkbenchRunPanel.vue";
import SettingsHelp from "../../../../../ribiwebgui/src/components/SettingsHelp.vue";
import { collectsCommandArtifacts, splitDateTime } from "../../workbenchGraph.mjs";
import WorkbenchDateTime from "./WorkbenchDateTime.vue";
import WorkbenchMediaBindings from './WorkbenchMediaBindings.vue';
import WorkbenchNodeFields from "./WorkbenchNodeFields.vue";
import WorkbenchCanvasList from "./WorkbenchCanvasList.vue";
import { connectGraph, stageLayout, initialFlowNodeConfig, mergePage, rebaseWorkflowInputs, type CanvasCover, type CanvasPreview, type CanvasSummary, type CanvasVariable, type FlowNode, type TextPreview, type Point, type WorkbenchCanvas, type WorkbenchDefinition, type WorkbenchRunActivity } from "./workbenchEditor";
import { sameCanvasValue } from "../../workbenchCanvasMerge.mjs";
const props = defineProps<{
  projectId: string;
  projectTitle?: string;
  listHidden?: boolean;
  listRevision?: number;
  lastOpenedCanvasId?: string;
  openingCanvasId?: string;
  resolveCover?: (preview?: CanvasPreview) => CanvasCover | undefined;
  canvasId?: string;
  liveCanvas?: WorkbenchCanvas;
  liveDefinition?: WorkbenchDefinition;
  newTextNodeConfig?: (config: Record<string, unknown>) => Promise<Record<string, unknown>>;
  nodeId?: string;
  materialInputs?: FlowNode["inputs"];
  promptAttachments?: PromptAttachment[];
  edgeId?: string;
  mode?: "node" | "settings" | "list" | "run" | "parameters";
  contentCount?: number;
  initialNodeIds?: string[];
  upstreamMode?: "reuse" | "auto" | "rerun";
  generationModels?: { id: string; label: string; provider?: string }[];
  prepareRun?: () => Promise<number>;
  waitForNodeSave?: () => Promise<unknown>;
  commit?: (draft: WorkbenchCanvas, nodeId: string | undefined, projectId: string, base: WorkbenchCanvas) => Promise<WorkbenchCanvas>;
  notifyNodeSaveFailure?: (message: string) => void;
  saveResult?: (nodeId: string, result: TextPreview, startedFrom: { text?: string } | undefined) => Promise<WorkbenchCanvas>;

}>();
const emit = defineEmits<{back:[];media:[canvasId:string,runId?:string,revision?:number];canvasPreview:[canvasId:string];runSelected:[runId:string];cliSettings:[];focusNode:[nodeId:string];runActivity:[activity:WorkbenchRunActivity];runError:[message:string];prerequisitesRerun:[nodeId:string];previewAttachment:[item:PromptAttachment]}>();
const project=ref<{title:string;revision:number;defaultCanvasId:string}>();
const loadedDefinition=ref<WorkbenchDefinition>();
const definition=computed(() => props.liveDefinition ?? loadedDefinition.value);
const listPreview = props.mode === "list" ? readWorkbenchPreview<CanvasSummary[]>(workbenchCanvasListKey(props.projectId)) : undefined;
const rows=ref<CanvasSummary[]>(listPreview ?? []),cursor=ref<string|null>(null),search=ref(""),trimmed=ref(0),listLoading=ref(false);
const value=ref<WorkbenchCanvas>(),error=ref(""),busy=ref(false),dirty=ref(false),selected=ref(""),selectedEdge=ref("");
let savedBase: WorkbenchCanvas | undefined;
const editor=ref(""),variables=ref("[]"),edgeFrom=ref(""),edgeTo=ref(""),edgeCondition=ref("success"),pastedFolder=ref("");
const conflict=ref(false),recovery=ref<string>(),showAdvanced=ref(false),discarding=ref(false),showDraftDiff=ref(false);
type VariableType = CanvasVariable["type"];
const variableTypes = [
  { title: "文本", value: "string", props: { prependIcon: "mdi-format-text" }, initial: () => "" },
  { title: "数字", value: "number", props: { prependIcon: "mdi-pound" }, initial: () => 0 },
  { title: "开关", value: "boolean", props: { prependIcon: "mdi-toggle-switch-outline" }, initial: () => false },
  { title: "日期", value: "date", props: { prependIcon: "mdi-calendar-outline" }, initial: () => new Date().toLocaleDateString("sv-SE") },
  { title: "日期时间", value: "datetime", props: { prependIcon: "mdi-calendar-clock-outline" }, initial: () => "" },
] as const;
const variableError=ref("");
const variableList=computed<CanvasVariable[]>(()=>{
  try{const parsed=JSON.parse(variables.value);return Array.isArray(parsed)?parsed:[];}catch{return[];}
});
const parametersExpanded = ref<boolean>();
const showParameters = computed(() => parametersExpanded.value ?? (variableList.value.length > 0 || !!recovery.value));
function writeVariables(rows: CanvasVariable[]) {
  variableError.value = "";
  const next = JSON.stringify(rows, null, 2);
  if (next === variables.value) return;
  variables.value = next;
  dirty.value = true;
}
function addVariable() {
  const taken = new Set(variableList.value.map(row => row.name));
  let index = 1;
  while (taken.has(`param${index}`)) index++;
  parametersExpanded.value = true;
  writeVariables([...variableList.value, { name: `param${index}`, type: "string", value: "" }]);
}
function renameVariable(row: CanvasVariable, event: Event) {
  const input = event.target as HTMLInputElement;
  const name = input.value.trim();
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) {
    variableError.value = "参数名只能用字母、数字、下划线，且不能以数字开头。";
  } else if (name !== row.name && variableList.value.some(variable => variable.name === name)) {
    variableError.value = "参数名不能重复。";
  } else {
    input.value = name;
    writeVariables(variableList.value.map(variable => variable === row ? { ...row, name } : variable));
    return;
  }
  input.value = row.name;
}
function changeVariableType(row: CanvasVariable, type: VariableType) {
  const option = variableTypes.find(entry => entry.value === type);
  if (!option || type === row.type) return;
  const next: CanvasVariable = { ...row, type, value: option.initial() };
  if (type === 'datetime') {
    const parts = splitDateTime(row.value);
    if (row.type === 'string' && row.value && !parts) {
      variableError.value = `${row.name} 不是带时区的日期时间。请先清空或填入带时区的日期时间。`;
      return;
    }
    next.utcOffset = parts?.offset ?? 'Z';
    if (parts) next.value = row.value;
    else if (row.type === 'date') next.value = `${row.value}T00:00:00Z`;
  } else if (row.type === 'datetime') {
    delete next.utcOffset;
    if (type === 'string') next.value = row.value;
    if (type === 'date' && row.value) next.value = String(row.value).slice(0, 10);
  }
  writeVariables(variableList.value.map(variable => variable === row ? next : variable));
}
function setVariableValue(row: CanvasVariable, value: CanvasVariable['value']) {
  writeVariables(variableList.value.map(variable => variable === row ? { ...row, value } : variable));
}
function changeVariableValue(row: CanvasVariable, event: Event) {
  const input = event.target as HTMLInputElement;
  const value = row.type === "boolean" ? input.checked : row.type === "number" ? input.valueAsNumber : input.value;
  if ((typeof value === "number" && !Number.isFinite(value)) || (row.type === "date" && !value)) return;
  setVariableValue(row, value);
}
const positions = ref<Record<string, Point>>({});
const base=computed(()=>`/api/workbench/v2/projects/${encodeURIComponent(props.projectId)}`);
const nodeIndex=computed(()=>new Map(value.value?.graph.nodes.map(node=>[node.id,node])||[]));
const activeNode=computed(()=>nodeIndex.value.get(selected.value));
const settingsExpanded = ref(false);
const nodeSettingsName = computed(() => ({command:"执行设置",canvas:"调用设置",human:"检查设置",generate:"输出设置",agent:"任务设置",asset:"材料信息"})[activeNode.value?.kind as "command"|"canvas"|"human"|"generate"|"agent"|"asset"] ?? "节点设置");
const creativeNode=computed(()=>activeNode.value?.kind==="agent" && typeof activeNode.value.config.textPrompt==="string");
const edgeMaxRounds=ref(3);
const edgeConditionChoices=computed(()=>[{value:"success",title:"成功后"},{value:"completed",title:"结束后"},{value:"failure",title:"未通过，返修"}].filter(choice=>definition.value?.edgeConditions.includes(choice.value)));
const activeEdge=computed(()=>value.value?.graph.edges.find(edge=>edge.id===selectedEdge.value));
/**
 * The panel's main area already owns these fields, so the 参数 fold shows the rest.
 * Binding fields that the agent picker writes stay out of the fold entirely; they
 * surface as a one-line read-only summary under 高级 instead of eight empty inputs.
 *
 * 2026-12-12：独立核验的两个字段（单数 / 复数）不再被这条规则藏掉。它们原来在面板里
 * 完全不可见——只能去「自由参数（JSON）」里手写，而运行时只把复数形式当作独立核验人
 * （启动前校验 + 多作者），单数只有执行期一道「不能同会话」的弱检查。
 * 现在两个字段都进 高级 折叠，由 WorkbenchNodeFields 按互斥规则只显示其中一个。
 */
const BINDING_FIELD = /^(agentBindingKey|target\.|source\.|independentFromNodeId|briefRef\.)/;
const selectableCapabilities = computed(() => Object.fromEntries(Object.entries(definition.value?.capabilities ?? {}).filter(([kind]) => kind !== "asset" && kind !== "generate")));
const mainFieldPaths = computed(() => {
  switch (activeNode.value?.kind) {
    case "agent": return ["agentBindingKey", "briefRef.root", "briefRef.path"];
    case "web-search": return ["query", "searchServiceId"];
    case "resource": return ["paths"];
    case "command": return ["toolKey", "argv"];
    case "human": return ["instructions"];
    case "canvas": return ["canvasId","inputs"];
    case "generate": return ["command.prompt","command.model"];
    case "asset": return ["mediaKind", "ref.root", "ref.path"];
    default: return [];
  }
});
const parameterFieldCount = computed(() => {
  const kind = activeNode.value?.kind;
  if (!kind) return 0;
  const fields = definition.value?.capabilities[kind]?.fields ?? [];
  return fields.filter(field => !BINDING_FIELD.test(field.path) && !mainFieldPaths.value.includes(field.path)).length;
});
const parameterCount = computed(() => {
  const schema = activeNode.value?.config?.parameterSchema;
  return (parameterFieldCount.value) + (Array.isArray(schema) ? schema.length : 0);
});
const mainAreaLabel = computed(() => {
  switch (activeNode.value?.kind) {
    case "agent": return "Agent 绑定与任务书";
    case "web-search": return "联网搜索";
    case "resource": return "项目资源";
    case "command": return "命令";
    case "human": return "人工确认";
    case "asset": return "材料";
    default: return "生成";
  }
});
/** 高级折叠里只保留可编辑的绑定字段，其余以摘要呈现。 */
const advancedFields = computed(() => {
  const kind = activeNode.value?.kind;
  if (!kind) return [];
  return (definition.value?.capabilities[kind]?.fields ?? []).filter(field =>
    BINDING_FIELD.test(field.path) && !mainFieldPaths.value.includes(field.path)
    && !/^(target\.|source\.)/.test(field.path));
});
const bindingSummary = computed(() => {
  const config = activeNode.value?.config;
  if (!config) return "";
  const parts: string[] = [];
  if (typeof config.agentBindingKey === "string" && config.agentBindingKey) parts.push(config.agentBindingKey);
  const threadId = config.target?.threadId;
  parts.push(threadId ? `已绑定会话 ${String(threadId).slice(0, 12)}` : "未绑定会话");
  const adapter = config.target?.agentAdapter;
  if (adapter) parts.push(`适配器 ${adapter}`);
  return parts.join(" → ");
});
const advancedSummary = computed(() => {
  const config = activeNode.value?.config;
  if (!config) return "";
  const count = [config.timeoutMs, config.validationOnly, config.approval].filter(entry => entry !== undefined && entry !== false).length;
  return count ? `${count} 项` : "";
});
const argvText = computed(() => {
  const argv = activeNode.value?.config?.argv;
  return Array.isArray(argv) ? argv.join("\n") : "";
});
const parsedNode=computed(()=>{try{const parsed=JSON.parse(editor.value);return parsed&&parsed.config&&typeof parsed.config==="object"&&!Array.isArray(parsed.config)?parsed:undefined;}catch{return undefined;}});
const nodeRunner = ref<InstanceType<typeof WorkbenchRunPanel>>();
const editingAgentTask = ref(false);
const finalReplyArtifactOptions = [
  { title: "自动", value: "auto" },
  { title: "不包含", value: "exclude" },
  { title: "包含", value: "include" },
];
const commandArtifactModes = [
  { title: "自动", value: "auto" },
  { title: "仅自定义", value: "manual" },
  { title: "包括自动收集和自定义", value: "combined" },
];
const commandArtifactHelp = "自动：有自定义项就沿用自定义，空着才自动收集。仅自定义：按填写的产物检查收录。包括自动收集和自定义：两种方式一起执行，同一文件保留自定义的产物名称。";
const commandArtifactRoots = [
  { title: "输出目录", value: "output" },
  { title: "项目目录", value: "project" },
];
const commandCollectsFiles = computed(() => parsedNode.value && collectsCommandArtifacts({
  kind: activeNode.value?.kind, config: parsedNode.value.config, requirements: parsedNode.value.requirements,
}));
const agentRun = computed(() => nodeRunner.value?.conversationRun);
const agentConfig = computed(() => agentRun.value?.config ?? parsedNode.value?.config);
const agentSelection = computed(() => agentSelectionFromConfig(agentConfig.value));
const showAgentConversation = computed(() => {
  if (activeNode.value?.kind !== "agent" || !agentRun.value || editingAgentTask.value) return false;
  if (agentSelection.value?.kind === "session" || agentConfig.value?.agentBindingKey) return true;
  return agentSelection.value?.kind === "cli" && agentConfig.value?.textOutput !== true;
});
watch(() => agentRun.value?.id, id => { if (id) editingAgentTask.value = false; });
type AgentTurn = { role: "user" | "assistant"; text: string };
const agentTurns = computed<AgentTurn[]>(() => {
  const config = agentConfig.value;
  const turns = Array.isArray(config?.conversation)
    ? config.conversation.filter((row: AgentTurn) => (row?.role === "user" || row?.role === "assistant") && typeof row.text === "string")
    : [];
  const prompt = typeof config?.textPrompt === "string" ? config.textPrompt.trim() : "";
  const reply = agentRun.value?.attempt?.receipt?.agentReply ?? agentRun.value?.attempt?.outputText;
  return [...turns, ...(prompt ? [{ role: "user" as const, text: prompt }] : []),
    ...(reply ? [{ role: "assistant" as const, text: reply }] : [])];
});
function sessionIdentity(selection: Extract<WorkbenchAgentSelection, { kind: "session" }>) {
  const binding = selection.instanceBinding;
  return JSON.stringify([selection.provider, selection.threadId, binding?.ownerDeviceId, binding?.instanceId, binding?.agentId]);
}
const canContinueAgent = computed(() => {
  if (!agentRun.value?.attempt || agentRun.value.busy || activeNode.value?.enabled === false) return false;
  const selected = agentSelection.value;
  const config = parsedNode.value?.config;
  const edited = agentSelectionFromConfig(config);
  if (selected?.kind === "session") {
    if (edited?.kind === "session") return sessionIdentity(selected) === sessionIdentity(edited);
    return !edited && !!config?.agentBindingKey && config.agentBindingKey === agentRun.value.config?.agentBindingKey;
  }
  return selected?.kind === "cli" && edited?.kind === "cli" && selected.provider === edited.provider &&
    selected.model === edited.model;
});
function continueAgent(text: string) {
  const selected = agentSelection.value, config = parsedNode.value?.config;
  if (!canContinueAgent.value || !config || !selected) return;
  if (selected.kind === "cli") {
    updateConfig({ ...config, textPrompt: text, multiTurn: true,
      conversation: agentTurns.value.slice(-20) });
  } else if (selected.kind === "session") {
    // A named binding can change after the run. Continue the exact thread that
    // replied, with the workspace's original source binding still available.
    updateConfig({ ...applyAgentSelection(config, selected), textPrompt: text });
  }
  void nodeRunner.value?.submit();
}

watch([() => props.materialInputs, () => !!parsedNode.value && (parsedNode.value.inputs === undefined || Array.isArray(parsedNode.value.inputs))], () => {
  const node = activeNode.value, parsed = parsedNode.value;
  if (props.mode !== "node" || !node || !parsed || parsed.inputs !== undefined && !Array.isArray(parsed.inputs)) return;
  const before = node.inputs ?? [], after = props.materialInputs ?? [];
  if (JSON.stringify(before) === JSON.stringify(after)) return;
  const inputs = rebaseWorkflowInputs(parsed.inputs ?? [], before, after);
  node.inputs = JSON.parse(JSON.stringify(after));
  editor.value = JSON.stringify({ ...parsed, inputs }, null, 2);
});
let disposed=false,actionId=0,openId=0,listId=0,initId=0;
let openController:AbortController|undefined,listController:AbortController|undefined;
let listFlight:{key:string;promise:Promise<void>}|undefined,saveFlight:Promise<void>|undefined;
const draftKey=(projectId:string,id:string)=>`workbench-draft:${projectId}:${id}`;
const nodeDraftKey = (projectId: string, id: string) => `${draftKey(projectId, id)}:node:${props.nodeId}`;
const editorDraftKey = (projectId: string, id: string) => {
  if (props.mode === "node") return nodeDraftKey(projectId, id);
  if (props.mode === "parameters") return `${draftKey(projectId, id)}:parameters`;
  return draftKey(projectId, id);
};
const listError = ref("");
const listLoaded = ref(!!listPreview);
let lastListReadAt = 0;
let loadedTerm = "";

class RequestError extends Error{constructor(message:string,readonly status:number){super(message);}}
async function api<T>(suffix:string,method="GET",body?:unknown,options:{root?:string;signal?:AbortSignal}={}):Promise<T>{
  const response=await fetch((options.root||base.value)+suffix,{method,headers:{"content-type":"application/json"},signal:options.signal,...(body===undefined?{}:{body:JSON.stringify(body)})});
  if (!response.ok) {
    const failure = await response.json().catch(() => null);
    throw new RequestError(failure?.message || "工作台请求失败。", response.status);
  }
  return response.json();
}
type SearchService = { id: string; name: string; provider: string; model?: string; aliases?: string[] };
const searchServices = ref<SearchService[]>([]);
const searchServicesLoading = ref(false);
const searchServicesMessage = ref("");
const searchServiceValue = computed(() => {
  const id = String(parsedNode.value?.config.searchServiceId ?? "");
  return searchServices.value.find(service => service.aliases?.includes(id))?.id ?? id;
});
const searchServiceOptions = computed(() => {
  const totals = new Map<string, number>();
  for (const { name } of searchServices.value) totals.set(name, (totals.get(name) ?? 0) + 1);
  const counts = new Map<string, number>();
  const options = searchServices.value.map(({id, name}) => {
    const index = (counts.get(name) ?? 0) + 1;
    counts.set(name, index);
    return { value:id, title:totals.get(name)! > 1 ? `${name} · 连接 ${index}` : name };
  });
  if (searchServiceValue.value && !options.some(option => option.value === searchServiceValue.value))
    options.unshift({ value:searchServiceValue.value, title:searchServicesLoading.value ? "当前搜索服务" : "当前服务暂不可用" });
  return [{ value:"", title:"自动选择" }, ...options];
});
watch(() => activeNode.value?.kind === "web-search", async (search, _, onCleanup) => {
  if (!search) return;
  const controller = new AbortController();
  onCleanup(() => controller.abort());
  searchServicesLoading.value = true;
  searchServicesMessage.value = "";
  try {
    const {services} = await api<{ services: SearchService[] }>("/v2/search-services", "GET", undefined,
      { root:"/api/workbench", signal:controller.signal });
    if (controller.signal.aborted) return;
    searchServices.value = services;
    if (!services.length) searchServicesMessage.value = "暂无可用服务，可在 API 管理中连接搜索服务。";
  } catch (cause) {
    if (!controller.signal.aborted) searchServicesMessage.value = cause instanceof RequestError && cause.status === 403
      ? "当前没有使用联网搜索的权限。" : "搜索服务列表加载失败，重新打开节点可重试。";
  } finally {
    if (!controller.signal.aborted) searchServicesLoading.value = false;
  }
}, { immediate:true });
async function action(fn:()=>Promise<unknown>){if(busy.value||disposed)return;const token=++actionId;busy.value=true;error.value="";try{await fn();}catch(cause){if(token===actionId&&!disposed&&!(cause instanceof Error&&cause.name==="AbortError"))error.value=cause instanceof Error?cause.message:String(cause);}finally{if(token===actionId&&!disposed)busy.value=false;}}
/** §8.1: typing filters the page already in memory; Enter still asks the server. */
const visibleRows=computed(() => {
  const term = search.value.trim().toLowerCase();
  return term ? rows.value.filter(row => String(row.name ?? "").toLowerCase().includes(term)) : rows.value;
});
watch(() => props.mode === "list" && !props.listHidden ? rows.value[0]?.id : undefined, id => {
  if (id) emit("canvasPreview", id);
}, { immediate: true });
async function list(append = false) {
  const root = base.value;
  const term = search.value;
  const after = append ? cursor.value : null;
  if (append && !after) return;
  const key = JSON.stringify([root, term, after]);
  if (listFlight?.key === key) return listFlight.promise;
  const token = ++listId;
  listController?.abort();
  const controller = new AbortController();
  listController = controller;
  listLoading.value = true;
  listError.value = "";
  const query = new URLSearchParams({ limit: "50", search: term });
  if (after) query.set("cursor", after);
  const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(10000)]);
  const operation = (async () => {
    try {
      const page = await api<{ canvases: CanvasSummary[]; nextCursor: string | null }>(`/canvases?${query}`, "GET", undefined, { root, signal });
      if (disposed || token !== listId || root !== base.value || term !== search.value) return;
      signal.throwIfAborted();
      if (append) {
        const merged = mergePage(rows.value, page.canvases);
        rows.value = merged.rows;
        trimmed.value += merged.removed;
      } else {
        rows.value = page.canvases;
        trimmed.value = 0;
        loadedTerm = term;
        lastListReadAt = Date.now();
        if (!term) writeWorkbenchPreview(workbenchCanvasListKey(props.projectId), page.canvases);
      }
      cursor.value = page.nextCursor;
      listLoaded.value = true;
    } catch (failure) {
      if (disposed || token !== listId || controller.signal.aborted) return;
      if (failure instanceof RequestError && previewAccessDenied(failure.status)) {
        rows.value = [];
        cursor.value = null;
        listLoaded.value = false;
        writeWorkbenchPreview(workbenchCanvasListKey(props.projectId), undefined);
      }
      const detail = failure instanceof Error ? failure.message : String(failure);
      listError.value = signal.aborted ? "画布列表加载超时。" : detail;
    } finally {
      if (token === listId) {
        listLoading.value = false;
        listFlight = undefined;
      }
    }
  })();
  listFlight = { key, promise: operation };
  return operation;
}
function rememberDraft(projectId=props.projectId){if(!value.value||!dirty.value)return;try{const key=editorDraftKey(projectId,value.value.id),keys=JSON.parse(sessionStorage.getItem("workbench-draft-keys")||"[]").filter((entry:string)=>entry!==key);keys.push(key);while(keys.length>8)sessionStorage.removeItem(keys.shift());sessionStorage.setItem(key,draftSnapshot(true));sessionStorage.setItem("workbench-draft-keys",JSON.stringify(keys));}catch{}}
function forgetDraft(projectId=props.projectId,id=value.value?.id){if(id)try{sessionStorage.removeItem(editorDraftKey(projectId,id));}catch{}}
type DraftRecord={savedAt?:number;canvas:WorkbenchCanvas;base?:WorkbenchCanvas;editor?:string;variables?:string;positions?:Record<string,Point>;nodeId?:string};
function readDraftRecord(raw:string|undefined):DraftRecord|undefined{
  if(!raw)return undefined;
  try{const parsed=JSON.parse(raw);if(Array.isArray(parsed)){const [canvas,editor,variables,positions,nodeId]=parsed;return canvas?{canvas,editor,variables,positions,nodeId}:undefined;}return parsed&&parsed.canvas?parsed as DraftRecord:undefined;}catch{return undefined;}
}
const draft=computed(()=>readDraftRecord(recovery.value));
function draftAge(at?:number){if(!at)return"";const seconds=Math.round((Date.now()-at)/1000);if(!Number.isFinite(seconds)||seconds<45)return"刚刚";const minutes=Math.round(seconds/60);if(minutes<60)return`${minutes} 分钟前`;const hours=Math.round(minutes/60);if(hours<24)return`${hours} 小时前`;const days=Math.round(hours/24);return days<7?`${days} 天前`:new Date(at).toLocaleDateString();}
const draftSummary=computed(()=>{
  const record=draft.value,current=value.value,nodeId=record?.nodeId,changedNode=nodeId?nodeIndex.value.get(nodeId):undefined;
  const title=changedNode?`「${changedNode.title||changedNode.kind}」有未保存的输入`:"画布有未保存的修改";
  if(!record||!current)return{title,detail:draftAge(record?.savedAt),changes:[] as string[]};
  const before=new Map(current.graph.nodes.map(node=>[node.id,node])),after=new Map(record.canvas.graph.nodes.map(node=>[node.id,node])),changes:string[]=[];
  for(const [id,node] of after){const previous=before.get(id);if(!previous)changes.push(`新增节点「${node.title||node.kind}」`);else if(JSON.stringify(previous.config)!==JSON.stringify(node.config)||previous.title!==node.title)changes.push(`修改节点「${node.title||node.kind}」`);}
  for(const [id,node] of before)if(!after.has(id))changes.push(`删除节点「${node.title||node.kind}」`);
  if(typeof record.variables==="string"&&record.variables!==JSON.stringify(current.variables,null,2))changes.push("画布变量有改动");
  if(Object.entries(record.positions||{}).some(([id,point])=>{const layout=current.graph.nodes.find(node=>node.id===id)?.layout;return !layout||layout.x!==point.x||layout.y!==point.y;}))changes.push("节点位置有改动");
  if(record.editor&&nodeId){try{const applied=JSON.parse(record.editor),node=after.get(nodeId);if(node&&JSON.stringify(applied.config)!==JSON.stringify(node.config))changes.push(`「${node.title||node.kind}」的参数还没应用`);}catch{}}
  return{title,detail:[draftAge(record.savedAt),changes.length?`${changes.length} 处改动`:""].filter(Boolean).join(" · "),changes};
});
function restoreDraft(){
  if(!recovery.value)return;
  const record=draft.value;if(!record)return;
  savedBase = record.base ?? savedBase;
  if (props.mode !== "parameters") {
    const revision=savedBase?.revision,canvas=JSON.parse(JSON.stringify(record.canvas)) as WorkbenchCanvas;
    if(revision!==undefined)canvas.revision=revision;
    value.value=canvas;editor.value=record.editor??"";
    positions.value=record.positions||{};selected.value=record.nodeId||"";
  }
  if(typeof record.variables==="string")variables.value=record.variables;
  dirty.value=true;discarding.value=false;showDraftDiff.value=false;recovery.value=undefined;
}
function discardDraft(){if(!discarding.value){discarding.value=true;return;}forgetDraft();recovery.value=undefined;discarding.value=false;showDraftDiff.value=false;}
function settleNodeDraft(){
  if(props.mode!=="node"||!recovery.value)return;
  const record=draft.value;recovery.value=undefined;discarding.value=false;showDraftDiff.value=false;
  if(record?.editor&&record.nodeId===props.nodeId&&value.value){
    if (record.base) {
      savedBase = record.base;
      value.value = record.canvas;
      positions.value = record.positions ?? positions.value;
    }
    editor.value=record.editor;
    const belongs = (link: { to: string }) => link.to === record.nodeId;
    value.value.mediaLinks = [ ...(value.value.mediaLinks ?? []).filter(link => !belongs(link)), ...(record.canvas.mediaLinks ?? []).filter(belongs) ];
    dirty.value=true;
  }
}
async function open(id:string, useLiveCanvas = false){
  if(dirty.value)throw new Error("当前画布尚未保存。请保存或导出草稿后再切换。");
  const root=base.value,token=++openId;openController?.abort();const controller=new AbortController();openController=controller;
  if (props.mode === "node") await props.waitForNodeSave?.();
  if(disposed||token!==openId||root!==base.value)return;
  const live = useLiveCanvas ? props.liveCanvas : undefined;
  const record = live?.id === id ? live
    : await api<WorkbenchCanvas>(`/canvases/${encodeURIComponent(id)}`,"GET",undefined,{root,signal:AbortSignal.any([controller.signal, AbortSignal.timeout(10000)])});
  if(disposed||token!==openId||root!==base.value)return;
  if(dirty.value)throw new Error("打开期间产生了新编辑，已保留当前画布。");
  loadRecord(record);
  selected.value="";selectedEdge.value="";editor.value="";conflict.value=false;
  try{
    recovery.value=sessionStorage.getItem(editorDraftKey(props.projectId,id))||undefined;
    if (props.mode === "node" && !recovery.value) {
      const legacyKey = draftKey(props.projectId,id);
      const legacy = sessionStorage.getItem(legacyKey);
      if (legacy && readDraftRecord(legacy)?.nodeId === props.nodeId) {
        sessionStorage.setItem(nodeDraftKey(props.projectId,id),legacy);
        sessionStorage.removeItem(legacyKey);
        recovery.value=legacy;
      }
    }
  }catch{recovery.value=undefined;}

}
function loadRecord(record: WorkbenchCanvas) {
  if (props.mode === "parameters") {
    savedBase = record;
    value.value = record;
    variables.value = JSON.stringify(record.variables, null, 2);
    return;
  }
  savedBase = JSON.parse(JSON.stringify(record)) as WorkbenchCanvas;
  value.value = JSON.parse(JSON.stringify(record)) as WorkbenchCanvas;
  variables.value = JSON.stringify(record.variables, null, 2);
  positions.value = Object.fromEntries(record.graph.nodes.flatMap(node => node.layout ? [[node.id, { ...node.layout }]] : []));
  const node = record.graph.nodes.find(row => row.id === selected.value);
  editor.value = node ? JSON.stringify({config:node.config,inputs:node.inputs||[],requirements:node.requirements||[]},null,2) : "";
}
async function chooseCanvas(id: string, runId?: string) {
  if (dirty.value) await save();
  if (!dirty.value) {
    const row = rows.value.find(row => row.id === id);
    if (!row) lastListReadAt = 0;
    emit("media", id, runId, row?.revision);
  }
}
async function create(){const root=base.value,record=await api<WorkbenchCanvas>("/canvases","POST",{id:browserUuid()},{root});if(root===base.value&&!disposed)await chooseCanvas(record.id);}
async function importFile(event:Event){const input=event.target as HTMLInputElement,file=input.files?.[0];input.value="";if(!file)return;if(file.size>64*1024*1024-4096)throw new Error("导入定义或材料包最大 64 MB。");const root=base.value,parsed=JSON.parse(await file.text()),packet=parsed&&typeof parsed==="object"&&Object.hasOwn(parsed,"source")&&!parsed.graph&&!parsed.nodes,body={id:browserUuid(),source:packet?parsed.source:parsed,...(packet&&parsed.materials!==undefined?{materials:parsed.materials}:{})};if(root!==base.value)return;const record=await api<WorkbenchCanvas>("/canvases/import","POST",body,{root});if(root===base.value&&!disposed)await chooseCanvas(record.id);}
function parseDraft(text:string,label:string){try{return JSON.parse(text);}catch{throw new Error(`${label} JSON 无效，请修正后重试。当前草稿已保留。`);}}
function applyNode() {
  const node = activeNode.value;
  if (!node) return;
  const parsed = parseDraft(editor.value, "节点参数");
  if (!parsed?.config || typeof parsed.config !== "object" || Array.isArray(parsed.config)) throw new Error("节点参数需要 config 对象。当前草稿已保留。");
  if ((parsed.inputs !== undefined && !Array.isArray(parsed.inputs)) || (parsed.requirements !== undefined && !Array.isArray(parsed.requirements))) {
    throw new Error("输入与产物要求需要数组。当前草稿已保留。");
  }
  if (JSON.stringify(parsed) === JSON.stringify({ config: node.config, inputs: node.inputs || [], requirements: node.requirements || [] })) return;
  const record = value.value;
  if (record?.outputs?.length) {
    const fileKeys = new Set((parsed.requirements ?? []).filter((item: { type?: string }) => item && (item.type === undefined || item.type === "file")).map((item: { key?: string }) => item.key));
    const remaining = record.outputs.filter(output => output.nodeId !== node.id || fileKeys.has(output.artifactKey));
    if (remaining.length !== record.outputs.length) record.outputs = remaining;
  }
  node.config = parsed.config;
  node.inputs = parsed.inputs;
  node.requirements = parsed.requirements;
  dirty.value = true;
}
function select(node:FlowNode){if(selected.value===node.id)return;applyNode();selected.value=node.id;selectedEdge.value="";editor.value=JSON.stringify({config:node.config,inputs:node.inputs||[],requirements:node.requirements||[]},null,2);}
function updateConfig(config:Record<string,unknown>){if(!parsedNode.value)return;editor.value=JSON.stringify({...parsedNode.value,config},null,2);dirty.value=true;}
function insertPromptAttachment(textPrompt: string, item: PromptAttachment) {
  const config = parsedNode.value?.config;
  if (!config) return;
  const attachments = config.attachments ?? [];
  const name = item.parameterName;
  if (!name || attachments.some((file: { parameterName?: string }) => file.parameterName === name)) {
    updateConfig({ ...config, textPrompt });
    return;
  }
  if (attachments.length >= 24) {
    error.value = "每个节点最多添加 24 个附件。请先移除一个附件。";
    return;
  }
  updateConfig({ ...config, textPrompt, attachments: [
    ...attachments, { key: browserUuid(), name, kind: "text", parameterName: name },
  ] });
}
const inlinePromptAttachments = computed(() => {
  const attached = new Set((parsedNode.value?.config.attachments ?? []).map((file: { parameterName?: string }) => file.parameterName));
  return props.promptAttachments?.map(item => item.parameterName ? { ...item, attached: attached.has(item.parameterName) } : item);
});
function updateRows(kind:"inputs"|"requirements",index:number,key:string,next:unknown){if(!parsedNode.value)return;const parsed=JSON.parse(editor.value),rows=parsed[kind]||[];rows[index]={...rows[index],[key]:next};editor.value=JSON.stringify({...parsed,[kind]:rows},null,2);dirty.value=true;}
function updateRef(index:number,key:string,next:string){const current=parsedNode.value?.inputs?.[index]?.ref||{};updateRows("inputs",index,"ref",{...current,[key]:next});}
function addRow(kind:"inputs"|"requirements"){if(!parsedNode.value)return;const parsed=JSON.parse(editor.value),rows=parsed[kind]||[];rows.push(kind==="inputs"?{ref:{root:"canvas",path:""}}:{key:`output-${rows.length+1}`,root:"output",path:"",type:"file",required:true,freshness:"produced"});editor.value=JSON.stringify({...parsed,[kind]:rows},null,2);dirty.value=true;}
function removeRow(kind:"inputs"|"requirements",index:number){if(!parsedNode.value)return;const parsed=JSON.parse(editor.value);parsed[kind].splice(index,1);editor.value=JSON.stringify(parsed,null,2);dirty.value=true;}
async function add(kind: string) {
  if (!value.value) return;
  const original = value.value;
  const initialConfig = initialFlowNodeConfig(kind);
  const config = kind === "agent" ? await props.newTextNodeConfig?.(initialConfig) ?? initialConfig : initialConfig;
  if (disposed || value.value !== original) return;
  applyNode();
  const id = browserUuid();
  const layout = { x: Math.max(-420, ...Object.values(positions.value).map(point => point.x)) + 420, y: 0 };
  positions.value[id] = layout;
  const node = { id, kind, title: definition.value?.capabilities[kind]?.label || kind, enabled: true, config, layout };
  value.value.graph.nodes.push(node);
  select(node);
  dirty.value = true;
}
function connect(from=edgeFrom.value,to=edgeTo.value,fromPort="control",toPort="control"){if(!value.value||!definition.value)return;applyNode();const edge=connectGraph(value.value.graph,definition.value,{id:browserUuid(),from,to,fromPort,toPort,condition:edgeCondition.value,...(edgeCondition.value==="failure" ? {maxRounds:edgeMaxRounds.value} : {})});value.value.graph.edges.push(edge);selectedEdge.value=edge.id;dirty.value=true;}
function remove(){if(!value.value)return;const id=selected.value,graph=value.value.graph;graph.nodes=graph.nodes.filter(node=>node.id!==id);graph.edges=graph.edges.filter(edge=>edge.from!==id&&edge.to!==id);for(const group of graph.groups)group.nodeIds=group.nodeIds.filter(nodeId=>nodeId!==id);if(value.value.outputs?.some(output=>output.nodeId===id))value.value.outputs=value.value.outputs.filter(output=>output.nodeId!==id);delete positions.value[id];selected.value="";editor.value="";dirty.value=true;}
function setEdgeCondition() {
  const edge = activeEdge.value;
  if (!edge) return;
  if (edge.condition !== "completed") delete edge.allowSkip;
  if (edge.condition !== "success") delete edge.waitForItems;
  if (edge.condition === "failure") edge.maxRounds ??= 3;
  else delete edge.maxRounds;
  dirty.value = true;
}
function setWaitItems(event: Event) {
  const input = event.target as HTMLInputElement;
  const edge = activeEdge.value;
  if (!edge) return;
  if (input.value) edge.waitForItems = input.valueAsNumber;
  else delete edge.waitForItems;
  dirty.value = true;
}
function removeEdge(id:string){if(!value.value)return;value.value.graph.edges=value.value.graph.edges.filter(edge=>edge.id!==id);selectedEdge.value="";dirty.value=true;}
function autoLayout() {
  if (!value.value || !definition.value) return;
  applyNode();
  const layout = stageLayout(value.value.graph, definition.value);
  for (const node of value.value.graph.nodes) if (!node.config.legacyCardId && layout[node.id]) positions.value[node.id] = { ...node.layout, ...layout[node.id]! };
  dirty.value = true;
}
function draftPayload() {
  if (props.mode === "parameters" && savedBase) return { ...savedBase, variables: variableList.value };
  applyNode();
  const payload = JSON.parse(JSON.stringify(value.value)) as WorkbenchCanvas;
  payload.variables = parseDraft(variables.value, "变量");
  for (const node of payload.graph.nodes) node.layout = positions.value[node.id] || node.layout;
  return payload;
}
function draftSnapshot(stamped=false){return JSON.stringify({...(stamped?{savedAt:Date.now(),base:savedBase}:{}),canvas:value.value,editor:editor.value,variables:variables.value,positions:positions.value,nodeId:selected.value});}
async function save() {
  if (saveFlight) return saveFlight;
  if (!value.value || !savedBase) return;
  const current = value.value, root = base.value, projectId = props.projectId;
  const nodeId = props.mode === "node" ? props.nodeId : undefined;
  const snapshot = () => props.mode === "parameters" ? variables.value : draftSnapshot();
  const payload = draftPayload(), before = savedBase, submitted = snapshot();
  payload.revision = before.revision;
  const operation = (async () => {
    try {
      const saved = props.commit ? await props.commit(payload, nodeId, projectId, before)
        : await api<WorkbenchCanvas>(`/canvases/${payload.id}`, "PATCH", { base: before, edited: payload }, { root });
      if ((disposed && !nodeId) || root !== base.value || value.value !== current) return;
      if (snapshot() === submitted) {
        loadRecord(props.liveCanvas?.id === saved.id && props.liveCanvas.revision > saved.revision ? props.liveCanvas : saved);
        dirty.value = false;
        forgetDraft(projectId, payload.id);
      } else {
        // Use the submitted values as the comparison point for any keystrokes made during the request.
        // Do not attribute fields accepted from another editor to the still-unsubmitted local draft.
        savedBase = { ...payload, revision: saved.revision };
        current.revision = saved.revision;
      }
      conflict.value = false;
    } catch (cause) {
      if (root === base.value && value.value === current && (cause as { status?: number } | undefined)?.status === 409) {
        conflict.value = true;
        rememberDraft();
      }
      throw cause;
    }
  })();
  saveFlight = operation;
  try { await operation; }
  finally { if (saveFlight === operation) saveFlight = undefined; }
}
let autoSaveTimer: ReturnType<typeof setTimeout> | undefined;
async function flushNodeEdits() {
  clearTimeout(autoSaveTimer);
  try {
    while (dirty.value && value.value) await save();
  } catch (cause) {
    if (props.mode === "parameters") {
      rememberDraft();
      error.value = cause instanceof Error ? cause.message : String(cause);
      parametersExpanded.value = true;
    }
    throw cause;
  }
}
defineExpose({ flushNodeEdits, requestClose: () => action(backToProjects) });
async function autoSaveEdits() {
  error.value = "";
  try { await flushNodeEdits(); }
  catch (cause) {
    rememberDraft();
    error.value = cause instanceof Error ? cause.message : String(cause);
    if (disposed) props.notifyNodeSaveFailure?.(`节点修改未保存，草稿已保留。${error.value}`);
  }
}
watch([dirty, editor, variables, positions, () => value.value?.mediaLinks, () => value.value?.name, () => value.value?.workspaceBindingKey], () => {
  clearTimeout(autoSaveTimer);
  if (!dirty.value || (props.mode !== "node" && props.mode !== "settings" && props.mode !== "parameters")) return;
  autoSaveTimer = setTimeout(autoSaveEdits, 350);
}, { deep: true });
async function saveBeforeRun(){
  if (!value.value || (props.mode === "node" && !activeNode.value)) throw new Error("画布或节点尚未打开。");
  const config = parsedNode.value?.config;
  if (props.mode === "node" && activeNode.value?.kind === "agent" && config?.cli && config.textOutput !== true && config.multiTurn !== true) {
    updateConfig({ ...config, multiTurn: true });
  }
  await flushNodeEdits();
  return props.prepareRun ? await props.prepareRun() : value.value.revision;
}
async function storeResult(result:TextPreview, startedFrom:{text?:string}|undefined){
  if(!props.nodeId||!props.saveResult)return;
  await props.saveResult(props.nodeId,result,startedFrom);
}
async function reloadServer(){if(!value.value)return;const id=value.value.id,wasDirty=dirty.value;dirty.value=false;try{await open(id);forgetDraft();recovery.value=undefined;}catch(cause){dirty.value=wasDirty;throw cause;}}
async function backToProjects() {
  // Keep the editor and its unsaved changes visible if the save fails.
  await flushNodeEdits();
  if (!dirty.value) emit("back");
}
async function copy(row:{id:string;name:string}){const root=base.value,copied=await api<WorkbenchCanvas>("/canvases/copy","POST",{id:browserUuid(),requestId:browserUuid(),sourceCanvasId:row.id,name:`${row.name} 副本`},{root});if(root===base.value&&!disposed)await chooseCanvas(copied.id);}
async function registerFolder(){const root=base.value,record=await api<WorkbenchCanvas>("/canvases/copy","POST",{id:browserUuid(),requestId:browserUuid(),folderName:pastedFolder.value},{root});if(root===base.value&&!disposed)await chooseCanvas(record.id);}
async function setDefault(){if(!value.value||!project.value)return;const root=base.value,record=await api<typeof project.value>("","PUT",{revision:project.value.revision,defaultCanvasId:value.value.id},{root});if(root===base.value&&!disposed)project.value=record;}
async function exportDraft(){if(!value.value)return;const blob=new Blob([JSON.stringify(draftPayload(),null,2)],{type:"application/json"}),url=URL.createObjectURL(blob),link=document.createElement("a");link.href=url;link.download=`${value.value.id}.json`;link.click();URL.revokeObjectURL(url);}
function ports(node:FlowNode,direction:"in"|"out"){return definition.value?.capabilities[node.kind]?.ports?.[direction]||[];}
function protect(event:BeforeUnloadEvent){if(dirty.value){rememberDraft();event.preventDefault();event.returnValue="";}}
async function initialize(){
  if (props.mode === "list") { await list(); return; }
  if (props.mode === "parameters" && props.liveCanvas) {
    loadRecord(props.liveCanvas);
    try { recovery.value = sessionStorage.getItem(editorDraftKey(props.projectId, props.liveCanvas.id)) || undefined; }
    catch { recovery.value = undefined; }
    return;
  }
  const token = ++initId, root = base.value;
  const params = new URL(location.href).searchParams;
  const canvasId = props.canvasId || params.get("canvas");
  if (canvasId && props.liveCanvas?.id === canvasId) {
    // The canvas already owns the current revision and keeps it synchronized.
    await open(canvasId, true);
    if (props.mode === "settings") {
      void api<typeof project.value>("", "GET", undefined, { root, signal: AbortSignal.timeout(10000) }).then(record => {
        if (!disposed && token === initId && root === base.value) project.value = record;
      }).catch(cause => {
        if (!disposed && token === initId && root === base.value) {
          error.value = cause instanceof Error ? cause.message : String(cause);
        }
      });
    }
    if (!definition.value) {
      void loadWorkbenchDefinition(fetch).then(entry => {
        if (!disposed && token === initId && root === base.value) loadedDefinition.value = entry;
      }).catch(cause => {
        if (!disposed && token === initId && root === base.value && !definition.value) {
          error.value = cause instanceof Error ? cause.message : String(cause);
        }
      });
    }
  } else {
    const [record, entry] = await Promise.all([
      api<typeof project.value>("", "GET", undefined, { root, signal: AbortSignal.timeout(10000) }),
      loadWorkbenchDefinition(fetch),
      canvasId ? open(canvasId) : undefined,
    ]);
    if (disposed || token !== initId || root !== base.value) return;
    loadedDefinition.value = entry;
    project.value = record;
    if (!canvasId && record) await open(record.defaultCanvasId);
  }
  if (disposed || token !== initId || root !== base.value) return;
  const node = props.nodeId && nodeIndex.value.get(props.nodeId);
  if (node && !node.config.legacyCardId) select(node);
  selectedEdge.value = props.edgeId || "";
  settleNodeDraft();
}
watch(() => props.projectId, (next, previous) => {
  rememberDraft(previous);
  ++actionId; ++openId; ++listId; ++initId;
  openController?.abort(); listController?.abort();
  busy.value = false; saveFlight = undefined; listFlight = undefined;
  value.value = undefined; project.value = undefined; dirty.value = false;
  selected.value = ""; editor.value = ""; recovery.value = undefined;
  const preview = props.mode === "list" ? readWorkbenchPreview<CanvasSummary[]>(workbenchCanvasListKey(next)) : undefined;
  rows.value = preview ?? [];
  cursor.value = null; listLoading.value = false; listLoaded.value = !!preview; listError.value = "";
  trimmed.value = 0; lastListReadAt = 0;
  void action(initialize);
});
watch(() => props.listRevision, () => { lastListReadAt = 0; });
watch(() => props.liveCanvas, record => {
  if (!record || record.id !== value.value?.id || record.revision <= value.value.revision || dirty.value || saveFlight ||
    (props.mode !== "parameters" && sameCanvasValue(record, savedBase))) return;
  loadRecord(record);
});
watch(() => props.listHidden, hidden => {
  if (props.mode === "list" && !hidden && loadedTerm === search.value &&
      rows.value.length <= 50 && !trimmed.value && Date.now() - lastListReadAt > 15_000) void list();
});
onMounted(()=>{void (props.mode === "list" ? initialize() : action(initialize));window.addEventListener("beforeunload",protect);});
onBeforeUnmount(()=>{
  clearTimeout(autoSaveTimer);
  rememberDraft();
  disposed=true;++openId;++listId;++initId;++actionId;openController?.abort();listController?.abort();window.removeEventListener("beforeunload",protect);
  if (props.mode === "node" && dirty.value) void autoSaveEdits();
});
</script>
<template>
  <section class="workbench" :class="{'workbench-inline':mode==='node','workbench-catalog':mode==='list','workbench-parameters':mode==='parameters'}">
    <header v-if="mode === 'parameters'" class="variable-header">
      <button type="button" class="variable-toggle" :aria-expanded="showParameters" aria-controls="workbench-canvas-parameters"
        @click="parametersExpanded = !showParameters">
        <v-icon :icon="showParameters ? 'mdi-chevron-down' : 'mdi-chevron-right'" size="16" />
        <span>画布参数</span>
        <span v-if="!showParameters && variableList.length" class="variable-count" aria-hidden="true">{{ variableList.length }}</span>
      </button>
      <v-btn v-if="showParameters && value" size="x-small" variant="text" icon="mdi-plus" aria-label="添加参数" title="添加参数" @click="addVariable" />
    </header>
    <div v-show="mode !== 'parameters' || showParameters" :id="mode === 'parameters' ? 'workbench-canvas-parameters' : undefined"
      :class="mode === 'parameters' ? 'variable-content' : 'workbench-content'">
    <header v-if="mode !== 'node' && mode !== 'parameters'" class="workbench-header">
      <v-btn v-if="mode === 'list'" :disabled="busy" prepend-icon="mdi-arrow-left" variant="text" @click="action(backToProjects)">我的项目</v-btn>
      <strong>{{mode === 'run' ? '运行与记录' : mode === 'list' ? projectTitle || '画布列表' : '画布设置'}}</strong>
      <v-spacer/>
      <template v-if="value && mode === 'settings'">
        <v-btn :disabled="busy" variant="text" @click="action(exportDraft)">导出定义</v-btn>
        <v-btn :disabled="busy || !project || project.defaultCanvasId === value.id" variant="text" @click="action(setDefault)">设为默认</v-btn>
      </template>
      <v-btn v-if="mode === 'list'" variant="text" prepend-icon="mdi-cube-outline" @click="emit('cliSettings')">模型服务</v-btn>
      <v-btn v-if="mode === 'list'" :disabled="busy" variant="tonal" color="secondary" prepend-icon="mdi-plus" @click="action(create)">新建画布</v-btn>
      <v-btn v-if="mode !== 'list'" :disabled="busy" variant="text" @click="action(backToProjects)">关闭</v-btn>
    </header>
    <v-alert v-if="error&&!conflict" type="error" variant="tonal">{{error}}<v-btn v-if="dirty" variant="text" @click="autoSaveEdits">重试保存</v-btn></v-alert>
    <v-alert v-if="conflict" type="warning" variant="tonal">服务器版本已更新，本地编辑已保留。<div class="notice-actions"><v-btn @click="action(exportDraft)">导出本地草稿</v-btn><v-btn variant="text" @click="action(reloadServer)">放弃本地编辑，重载服务器版本</v-btn></div></v-alert>
    <div v-if="recovery && mode !== 'node'" class="draft-notice" role="status">
      <div class="draft-notice-head">
        <v-icon icon="mdi-history" size="16" aria-hidden="true"/>
        <strong>{{draftSummary.title}}</strong>
        <small v-if="draftSummary.detail">{{draftSummary.detail}}</small>
        <span class="draft-notice-actions">
          <v-btn size="small" variant="tonal" :disabled="busy" @click="restoreDraft">恢复</v-btn>
          <v-btn v-if="draftSummary.changes.length" size="small" variant="text" @click="showDraftDiff=!showDraftDiff">{{showDraftDiff?'收起改动':'查看改动'}}</v-btn>
          <template v-if="discarding">
            <v-btn size="small" variant="text" color="error" @click="discardDraft">确认丢弃</v-btn>
            <v-btn size="small" variant="text" @click="discarding=false">取消</v-btn>
          </template>
          <v-btn v-else size="small" variant="text" @click="discardDraft">丢弃</v-btn>
        </span>
      </div>
      <ul v-if="showDraftDiff && draftSummary.changes.length" class="draft-changes">
        <li v-for="line in draftSummary.changes" :key="line">{{line}}</li>
      </ul>
    </div>
    <template v-if="mode === 'parameters' && value">
      <p v-if="variableError" class="variable-error" role="alert">{{ variableError }}</p>
      <ul v-if="variableList.length" class="variable-rows">
        <li v-for="row in variableList" :key="row.name">
          <input class="variable-name" :value="row.name" aria-label="参数名" spellcheck="false"
            @change="renameVariable(row, $event)" @keydown.enter="($event.target as HTMLInputElement).blur()" />
          <v-autocomplete class="variable-type" :items="variableTypes" :model-value="row.type" aria-label="参数类型"
            :menu-props="{ minWidth: 136 }" density="compact" variant="outlined" hide-details
            @update:model-value="changeVariableType(row, $event)">
            <template #prepend-inner>
              <v-icon :icon="variableTypes.find(option => option.value === row.type)?.props.prependIcon" size="14" aria-hidden="true" />
            </template>
          </v-autocomplete>
          <input v-if="row.type === 'boolean'" class="variable-value" type="checkbox" :checked="row.value === true" :aria-label="`${row.name} 参数值`"
            @change="changeVariableValue(row, $event)" />
          <WorkbenchDateTime v-else-if="row.type === 'datetime'" class="variable-value" :name="row.name"
            :value="String(row.value)" :utc-offset="row.utcOffset" @change="setVariableValue(row, $event)" />
          <input v-else class="variable-value" :type="row.type === 'number' ? 'number' : row.type === 'date' ? 'date' : 'text'" :value="row.value"
            :step="row.type === 'number' ? 'any' : undefined" :aria-label="`${row.name} 参数值`" @input="changeVariableValue(row, $event)"
            @blur="($event.target as HTMLInputElement).value ||= String(row.value)" />
          <v-btn class="drop-variable" icon="mdi-close" size="x-small" variant="text" :aria-label="`删除参数 ${row.name}`"
            @click="writeVariables(variableList.filter(variable => variable !== row))" />
        </li>
      </ul>
      <p v-else class="variable-empty">还没有参数。</p>
    </template>
    <template v-if="mode === 'settings' && (value?.importReport || value?.externalDependencies)">
      <details class="report"><summary>导入来源</summary>
        <p class="report-hint">只读：这张画布是从哪份流程导入的，以及它引用了哪些外部文件。日常编辑用不到。</p>
        <pre v-if="value?.importReport">{{JSON.stringify(value.importReport,null,2)}}</pre>
        <pre v-if="value?.externalDependencies">{{JSON.stringify(value.externalDependencies,null,2)}}</pre>
      </details>
    </template>
    <template v-if="mode === 'list'">
      <div class="list-tools">
        <h2>画布</h2><v-spacer/>
        <input v-model="search" type="search" aria-label="搜索画布" placeholder="搜索画布" @keyup.enter="list()"/>
        <v-btn :disabled="listLoading" @click="list()">搜索</v-btn>
        <v-btn v-if="listLoaded" variant="text" prepend-icon="mdi-refresh" :disabled="listLoading" @click="list()">刷新</v-btn>
      </div>
      <p v-if="listLoading && !listLoaded" class="list-message" role="status">正在加载画布…</p>
      <p v-if="openingCanvasId" class="list-message" role="status">正在打开画布…</p>
      <v-alert v-if="listError" type="error" variant="tonal" class="list-message">
        {{ listError }} <v-btn variant="text" @click="list()">重试</v-btn>
      </v-alert>
      <p v-if="listLoaded && !listError && !rows.length" class="list-message">
        {{ search.trim() ? '没有匹配的画布。' : '还没有画布。' }}
      </p>
      <p v-else-if="search.trim() && !visibleRows.length" class="list-message">
        本页没有匹配「{{ search.trim() }}」的画布。按 Enter 到服务端继续搜索。
      </p>
      <WorkbenchCanvasList v-if="visibleRows.length" :rows="visibleRows" :disabled="busy" :project-id="projectId"
        :resolve-cover="resolveCover" :hidden="listHidden" :focused-id="lastOpenedCanvasId"
        @open="id => action(() => chooseCanvas(id))" @preview="id => emit('canvasPreview', id)" @copy="row => action(() => copy(row))"/>
      <div class="list-footer">
        <small v-if="rows.length">{{ trimmed ? `当前保留第 ${trimmed + 1}–${trimmed + rows.length} 项` : `已加载 ${rows.length} 张画布` }}</small>
        <v-btn v-if="trimmed" variant="text" :disabled="listLoading" @click="list()">返回首页</v-btn>
        <v-btn v-if="cursor" :disabled="listLoading || busy" @click="list(true)">{{ listLoading ? '加载中…' : '加载下一页' }}</v-btn>
      </div>
      <details class="import-tools"><summary>导入与文件夹副本</summary><label>导入定义或材料包<input type="file" accept="application/json,.json" :disabled="busy" @change="event=>action(()=>importFile(event))"/></label><div class="list-tools"><input v-model="pastedFolder" aria-label="已粘贴的文件夹名" placeholder="已粘贴到 canvases/ 的文件夹名"/><v-btn :disabled="!pastedFolder||busy" @click="action(registerFolder)">登记副本</v-btn></div></details>
    </template>
    <template v-else-if="value && mode !== 'parameters'">
      <div class="editor-layout">
        <aside v-if="mode === 'settings'" class="tool-rail"><label>画布名称<input v-model="value.name" @input="dirty=true"/></label><v-btn variant="text" size="small" @click="action(async()=>autoLayout())">排列流程节点</v-btn><label>执行目录绑定<input v-model="value.workspaceBindingKey" @input="dirty=true"/></label><h3>添加节点</h3><div class="node-palette"><button v-for="(entry,kind) in selectableCapabilities" :key="kind" @click="action(async()=>add(String(kind)))"><span aria-hidden="true">＋</span>{{entry.label}}</button></div><details class="connection-tools"><summary>键盘连接</summary><select v-model="edgeFrom" aria-label="前置节点"><option value="">选择前置</option><option v-for="node in value.graph.nodes.filter(n=>ports(n,'out').length)" :key="node.id" :value="node.id">{{node.title}}</option></select><select v-model="edgeTo" aria-label="后继节点"><option value="">选择后继</option><option v-for="node in value.graph.nodes.filter(n=>ports(n,'in').length)" :key="node.id" :value="node.id">{{node.title}}</option></select><v-autocomplete v-model="edgeCondition" label="连接条件" :items="edgeConditionChoices" hide-details/><label v-if="edgeCondition==='failure'">最多轮数<input v-model.number="edgeMaxRounds" type="number" min="1"/></label><v-btn :disabled="!edgeFrom||!edgeTo" @click="action(async()=>connect())">连接</v-btn></details></aside>
        <aside v-if="mode === 'node' && activeNode" class="inspector node-panel" :class="{'creative-inspector':creativeNode}" :aria-label="showAgentConversation ? 'Agent 对话' : '节点参数'">
          <!-- 主操作区：每个类型只放它最常用的动作，首屏就这一块。 -->
          <WorkbenchAgentChat v-if="showAgentConversation" class="node-conversation"
            :selection="agentSelection" :title="activeNode.title" :conversation="agentTurns"
            :multi-turn="agentSelection?.kind === 'cli'" :locked="!canContinueAgent" submit-as-run
            :refresh-key="agentRun && agentRun.id + ':' + agentRun.status" @append="continueAgent"/>
          <section v-if="showAgentConversation && !agentRun?.busy" class="node-conversation-products" aria-label="本轮产物">
            <slot name="artifacts"/>
          </section>
          <section v-show="!showAgentConversation" class="node-panel-main" :aria-label="mainAreaLabel">
            <slot name="references"/>
            <template v-if="activeNode.kind==='agent' && parsedNode">
              <small v-if="typeof parsedNode.config.textPrompt !== 'string' && parsedNode.config.briefRef?.path">已有任务书：{{ parsedNode.config.briefRef.path }}</small>
              <WorkbenchPromptInput :model-value="parsedNode.config.textPrompt" :attachments="inlinePromptAttachments"
                :placeholder="parsedNode.config.textOutput ? '描述要生成的文本… 输入 @ 引用附件' : '写下交给 Agent 的任务…'"
                @preview="item => emit('previewAttachment', item)"
                @reference="insertPromptAttachment"
                @update:model-value="textPrompt => updateConfig({...parsedNode!.config,textPrompt})"/>

            </template>
            <template v-else-if="activeNode.kind==='command'">
              <label class="node-panel-row">命令工具
                <input :value="activeNode.config.toolKey ?? ''" @input="updateConfig({...activeNode.config,toolKey:($event.target as HTMLInputElement).value})"/>
              </label>
              <label class="node-panel-row">命令参数<textarea class="node-panel-argv" :value="argvText" rows="1" @input="updateConfig({...parsedNode?.config,argv:($event.target as HTMLTextAreaElement).value.split('\n').map(line=>line.trim()).filter(Boolean)})"/></label>
            </template>

            <template v-else-if="activeNode.kind==='human'">
              <label class="node-panel-row">检查内容<textarea :value="activeNode.config.instructions ?? ''" rows="3" @input="updateConfig({...activeNode.config,instructions:($event.target as HTMLTextAreaElement).value})"/></label>

            </template>

            <template v-else-if="activeNode.kind==='asset'">
              <label class="node-panel-row">材料类型
                <select :value="activeNode.config.mediaKind ?? ''" @change="updateConfig({...activeNode.config,mediaKind:($event.target as HTMLSelectElement).value})">
                  <option value="">选择材料类型</option><option value="text">文本</option><option value="image">图片</option><option value="video">视频</option><option value="audio">音频</option>
                </select>
              </label>
              <label class="node-panel-row">材料相对路径
                <input :value="activeNode.config.ref?.path ?? ''" placeholder="materials/…" @input="updateConfig({...activeNode.config,ref:{...(activeNode.config.ref||{root:'materials'}),path:($event.target as HTMLInputElement).value}})"/>
              </label>
            </template>

            <label v-else-if="activeNode.kind === 'resource' && parsedNode" class="node-panel-row">项目资源路径（每行一项）
              <textarea :value="(parsedNode.config.paths ?? []).join('\n')" placeholder="materials/参考图.png" rows="5"
                @change="updateConfig({...parsedNode.config, paths: [...new Set(($event.target as HTMLTextAreaElement).value.split(/\r?\n/).map(line => line.trim().replaceAll('\\', '/')).filter(Boolean))]})" />
            </label>

            <template v-else-if="parsedNode">
              <WorkbenchNodeFields :kind="activeNode.kind" :fields="definition?.capabilities[activeNode.kind]?.fields?.filter(field=>mainFieldPaths.includes(field.path) && field.path !== 'searchServiceId')" :model-value="parsedNode.config"
                :generation-models="generationModels" @update:model-value="updateConfig"/>
            </template>
            <WorkbenchItemListSettings v-if="parsedNode && activeNode.kind==='generate' && definition?.edgeConditions.includes('failure')" :node-id="activeNode.id" :nodes="value.graph.nodes" :model-value="parsedNode.config.itemList" @update:model-value="itemList => updateConfig({...parsedNode!.config,itemList})"/>
            <WorkbenchMediaBindings v-if="parsedNode" :node="{...activeNode,config:parsedNode.config}" :nodes="value.graph.nodes" :links="value.mediaLinks ?? []" @config="updateConfig" @links="links=>{if(value){value.mediaLinks=links;dirty=true}}"/>
            <label v-if="activeNode.kind === 'agent' && parsedNode?.config.target?.threadId" class="node-panel-row">工作目录
              <input :value="parsedNode.config.target.cwd ?? ''" placeholder="默认使用工作台项目目录"
                @change="updateConfig({...parsedNode.config, target: {...parsedNode.config.target, cwd: ($event.target as HTMLInputElement).value.trim() || undefined}})" />
            </label>

            <p v-if="!parsedNode" class="muted">高级 JSON 无效，修正后可使用表单。</p>
            <v-autocomplete v-if="parsedNode && activeNode.kind === 'web-search'" label="搜索服务"
              :items="searchServiceOptions" :model-value="searchServiceValue" :loading="searchServicesLoading"
              :messages="searchServicesMessage" density="compact" variant="outlined" hide-details="auto"
              @update:model-value="id => updateConfig({...parsedNode!.config, searchServiceId:id || undefined})" />
          </section>

          <div class="node-parameter-toolbar">
            <template v-if="!showAgentConversation && parsedNode && activeNode.kind === 'agent'">
                <WorkbenchTextModelPicker v-if="parsedNode.config.textOutput === true" :model-value="agentSelectionFromConfig(parsedNode.config)"
                  @update:model-value="selection => updateConfig(applyAgentSelection(parsedNode.config, selection))"/>
                <WorkbenchAgentPicker v-else :key="activeNode.id" :config="parsedNode.config" :model-value="agentSelectionFromConfig(parsedNode.config)"
                  @update:model-value="selection => updateConfig(applyAgentSelection(parsedNode!.config, selection))" @settings="emit('cliSettings')"/>
            </template>
            <button v-if="showAgentConversation" type="button" class="settings-trigger" @click="editingAgentTask = true; settingsExpanded = true">
              <v-icon icon="mdi-tune-variant" size="16" />任务设置
            </button>
            <button v-else-if="editingAgentTask && agentRun" type="button" class="settings-trigger" @click="editingAgentTask = false">
              <v-icon icon="mdi-message-text-outline" size="16" />返回对话
            </button>
            <button v-else type="button" class="settings-trigger" :aria-expanded="settingsExpanded" :aria-controls="`settings-${activeNode.id}`" @click="settingsExpanded = !settingsExpanded">
              <v-icon icon="mdi-tune-variant" size="16" />{{ nodeSettingsName }}
            </button>
            <WorkbenchRunPanel v-if="definition?.capabilities[activeNode.kind]?.executable" ref="nodeRunner"
              :key="activeNode.id" :run-label="activeNode.kind === 'web-search' ? '开始搜索' : activeNode.kind === 'agent' ? (parsedNode.config.textOutput ? '生成文本' : '运行 Agent') : activeNode.kind === 'human' ? '开始检查' : '运行节点'"
              :project-id="projectId" :canvas-id="value.id" :node-id="activeNode.id" :upstream-mode="upstreamMode" :revision="value.revision" :dirty="dirty||busy"
              :can-run="!!parsedNode && activeNode.enabled!==false" :hide-run-button="showAgentConversation" :save-before-run="saveBeforeRun" :save-result="storeResult" :states="definition?.nodeStates" :run-states="definition?.runStates"
              @run-selected="runId => emit('runSelected', runId)" @run-activity="emit('runActivity', $event)" @run-error="emit('runError', $event)" @prerequisites-rerun="emit('prerequisitesRerun', $event)"/>
          </div>
          <section v-show="settingsExpanded && !showAgentConversation" :id="`settings-${activeNode.id}`" class="node-settings">
          <!-- 三个折叠项：参数、输入材料与产物、高级。默认全部收起。 -->
          <details class="node-panel-fold">
            <summary>参数<span class="node-panel-count">{{ parameterCount }}</span></summary>
            <WorkbenchNodeFields v-if="parsedNode && parameterFieldCount" :kind="activeNode.kind" :fields="definition?.capabilities[activeNode.kind]?.fields"
              :model-value="parsedNode.config" :exclude="mainFieldPaths" @update:model-value="updateConfig"/>
            <p v-if="parsedNode && !parameterFieldCount" class="node-panel-empty">该节点没有额外参数。</p>
          </details>

          <details class="node-panel-fold">
            <summary>输入材料 · 产物<span class="node-panel-count">{{ (parsedNode?.inputs?.length||0) }} · {{ (parsedNode?.requirements?.length||0) }}</span></summary>
            <div v-if="parsedNode" class="node-panel-material">
              <v-autocomplete v-if="activeNode.kind === 'agent' && parsedNode.config.textOutput !== true && !parsedNode.config.manualContent"
                label="产物包含最终回复" :items="finalReplyArtifactOptions" :model-value="parsedNode.config.finalReplyArtifact ?? 'auto'"
                density="compact" variant="outlined" hide-details
                @update:model-value="mode => updateConfig({...parsedNode.config, finalReplyArtifact: mode ?? 'auto'})"/>
              <div class="node-panel-sub">输入材料</div>
              <div v-for="(input,index) in parsedNode.inputs||[]" :key="'in'+index" class="requirement-row">
                <template v-if="input.producerNodeId"><label>前置节点<select :value="input.producerNodeId" @change="updateRows('inputs',index,'producerNodeId',($event.target as HTMLSelectElement).value)"><option v-for="node in value.graph.nodes.filter(node=>node.id!==selected)" :key="node.id" :value="node.id">{{node.title}}</option></select></label><label>产物名称<input :value="input.artifactKey" @input="updateRows('inputs',index,'artifactKey',($event.target as HTMLInputElement).value)"/></label></template>
                <template v-else><label>位置<select :value="input.ref?.root" @change="updateRef(index,'root',($event.target as HTMLSelectElement).value)"><option v-for="root in ['canvas','materials','output','runtime']" :key="root">{{root}}</option></select></label><label>相对路径<input :value="input.ref?.path" @input="updateRef(index,'path',($event.target as HTMLInputElement).value)"/></label></template>
                <template v-if="activeNode.kind === 'command'">
                  <label>路径参数名<input :value="input.parameter ?? ''" placeholder="例如 report" maxlength="64"
                    @change="updateRows('inputs', index, 'parameter', ($event.target as HTMLInputElement).value.trim() || undefined)"/></label>
                  <p v-if="input.parameter" class="node-panel-empty">在命令参数中单独填写 <code>{{ '{input:' + input.parameter + '}' }}</code>。</p>
                </template>
                <button class="text-danger" @click="removeRow('inputs',index)">移除输入</button>
              </div>
              <button class="add-row" @click="addRow('inputs')">＋ 添加材料输入</button>
              <div class="node-panel-sub">产物检查</div>
              <template v-if="activeNode.kind === 'command'">
                <v-autocomplete label="产物收集方式" :items="commandArtifactModes" :model-value="parsedNode.config.commandArtifactMode ?? 'manual'"
                  density="compact" variant="outlined" hide-details
                  @update:model-value="mode => updateConfig({...parsedNode.config, commandArtifactMode: mode ?? 'manual'})">
                  <template #append-inner><SettingsHelp :text="commandArtifactHelp" /></template>
                </v-autocomplete>
                <template v-if="commandCollectsFiles">
                  <v-autocomplete label="收集位置" :items="commandArtifactRoots" :model-value="parsedNode.config.commandArtifactRoot ?? 'output'"
                    density="compact" variant="outlined" hide-details
                    @update:model-value="root => updateConfig({...parsedNode.config, commandArtifactRoot: root ?? 'output'})" />
                  <label>收集子目录<input :value="parsedNode.config.commandArtifactDirectory ?? ''" placeholder="例如 studio/out"
                    @change="updateConfig({...parsedNode.config, commandArtifactDirectory: ($event.target as HTMLInputElement).value.trim()})" /></label>
                  <p class="node-panel-empty">收集命令成功后新增或修改的文件。选择项目目录时，请填写子目录。</p>
                </template>
              </template>
              <div v-for="(item,index) in parsedNode.requirements||[]" :key="'out'+index" class="requirement-row">
                <label>产物名称<input :value="item.key" @input="updateRows('requirements',index,'key',($event.target as HTMLInputElement).value)"/></label><label>位置<select :value="item.root" @change="updateRows('requirements',index,'root',($event.target as HTMLSelectElement).value)"><option v-for="root in ['output','canvas','materials','runtime']" :key="root">{{root}}</option></select></label><label>相对路径<input :value="item.path" @input="updateRows('requirements',index,'path',($event.target as HTMLInputElement).value)"/></label><label>检查方式<select :value="item.freshness" @change="updateRows('requirements',index,'freshness',($event.target as HTMLSelectElement).value)"><option value="produced">本次生成</option><option value="validated">本次核验</option><option value="reused">复用原产物</option></select></label>
                <button class="text-danger" @click="removeRow('requirements',index)">移除检查</button>
              </div>
              <button class="add-row" @click="addRow('requirements')">＋ 添加产物检查</button>
            </div>
            <slot v-if="!showAgentConversation" name="artifacts"/>
          </details>

          <details class="node-panel-fold">
            <summary>高级<span class="node-panel-count">{{ advancedSummary }}</span></summary>
            <div v-if="parsedNode" class="node-panel-advanced">
              <p v-if="bindingSummary" class="node-panel-binding">{{ bindingSummary }}</p>
              <WorkbenchAgentPicker v-if="activeNode.kind === 'agent' && parsedNode.config.textOutput && (parsedNode.config.cli || parsedNode.config.target)" :key="activeNode.id" :config="parsedNode.config"
                :text-only-cli="parsedNode.config.textOutput === true && !parsedNode.requirements?.length"
                :model-value="agentSelectionFromConfig(parsedNode.config)"
                @update:model-value="selection=>updateConfig(applyAgentSelection(parsedNode!.config, selection))" @settings="emit('cliSettings')"/>
              <WorkbenchNodeFields :kind="activeNode.kind" :fields="advancedFields" :model-value="parsedNode.config" @update:model-value="updateConfig"/>
              <label class="node-flags"><input :checked="activeNode.enabled!==false" type="checkbox" @change="activeNode.enabled=($event.target as HTMLInputElement).checked;dirty=true"/>启用</label>
              <details class="advanced-editor"><summary>自由参数（JSON）</summary><label>自由参数、输入与产物要求<textarea v-model="editor" rows="12" spellcheck="false" @input="dirty=true"/></label></details>
            </div>
          </details>

          <!-- 底栏固定：移除弱化在左，保存为主在右。 -->
          <footer class="node-panel-foot">
            <button type="button" class="node-panel-remove" :disabled="busy" @click="action(async()=>{remove(); await save();})">移除节点</button>

          </footer>
          </section>
        </aside>
      </div><div v-if="mode === 'settings' && activeEdge" class="edge-inspector"><strong>{{nodeIndex.get(activeEdge.from)?.title}} → {{nodeIndex.get(activeEdge.to)?.title}}</strong><v-autocomplete v-model="activeEdge.condition" label="触发条件" :items="edgeConditionChoices" hide-details @update:model-value="setEdgeCondition"/><label v-if="activeEdge.condition==='failure'">最多轮数<input v-model.number="activeEdge.maxRounds" type="number" min="1" @input="dirty=true"/></label><label v-if="activeEdge.condition==='success' && nodeIndex.get(activeEdge.from)?.config.itemList">等待前几项（留空等全部）<input :value="activeEdge.waitForItems" type="number" min="1" @input="setWaitItems"/></label><label v-if="activeEdge.condition==='completed'&&nodeIndex.get(activeEdge.from)?.optional"><input v-model="activeEdge.allowSkip" type="checkbox" @change="dirty=true"/>允许前置跳过</label><button class="text-danger" @click="removeEdge(activeEdge.id)">移除连接</button></div>
      <section v-if="mode === 'run'" aria-label="画布运行">
        <WorkbenchRunPanel v-if="!initialNodeIds || !busy" :key="projectId+':'+value.id" :project-id="projectId" :canvas-id="value.id" :revision="value.revision" :variables="variableList" :canvas-nodes="nodeIndex" :dirty="dirty||busy" :save-before-run="saveBeforeRun" :initial-node-ids="initialNodeIds" :upstream-mode="upstreamMode" :states="definition?.nodeStates" :run-states="definition?.runStates" @edition="(canvasId,runId)=>action(()=>chooseCanvas(canvasId,runId))" @run-activity="emit('runActivity', $event)" @prerequisites-rerun="emit('prerequisitesRerun', $event)" @focus-node="nodeId => emit('focusNode', nodeId)"/>
      </section>
    </template>
    </div>
  </section>
</template>
<style scoped>
.workbench{--wb-bg:var(--rr-canvas);--wb-input:var(--rr-input);--wb-text:var(--rr-text);--wb-muted:var(--rr-muted);--wb-border:var(--rr-border);--wb-accent:var(--rr-accent);background:var(--wb-bg);color:var(--wb-text);font-family:inherit;font-size:14px}.workbench-catalog{--wb-bg:transparent;--wb-input:var(--rr-surface);--wb-text:var(--rr-text);--wb-muted:var(--rr-muted);--wb-border:var(--rr-border);--wb-accent:var(--rr-accent)}.workbench-inline{background:var(--rr-surface);border:1px solid var(--rr-border);border-radius:12px}.workbench-inline .editor-layout .inspector{width:100%;border:0;overflow:visible}.workbench:not(.workbench-inline) .editor-layout .tool-rail{width:100%;border:0}.workbench-header{display:flex;align-items:center;flex-wrap:wrap;gap:12px;padding:12px 18px;border-bottom:1px solid var(--wb-border)}.workbench input,.workbench select,.workbench textarea{color:inherit;background:var(--wb-input);border:1px solid var(--wb-border);border-radius:6px;padding:8px 10px;width:100%;font:inherit}.workbench input:focus,.workbench textarea:focus,.workbench select:focus{outline:1px solid var(--wb-accent);outline-offset:1px}.workbench input[type=checkbox]{width:auto;margin-right:6px;accent-color:var(--wb-accent)}.run-area{scroll-margin-top:16px}.workbench-header>input{max-width:220px;font-weight:550}.save-state{color:var(--rr-warning-text);font-size:12px}.report{padding:10px 24px;border-bottom:1px solid var(--wb-border);color:var(--wb-muted)}.report pre{max-height:200px;overflow:auto;white-space:pre-wrap;font-size:12px;margin-top:10px}.list-tools{display:flex;align-items:center;gap:12px;padding:22px 24px}.list-tools h2{font-size:23px;font-weight:500;letter-spacing:1px}.list-tools p{font-size:12px;color:var(--wb-muted);margin-top:4px}.list-tools input[type=search]{max-width:320px}.list-message{margin:0 24px;padding:16px 0}.list-footer{display:flex;align-items:center;justify-content:flex-end;gap:12px;padding:14px 24px}.list-footer small{margin-right:auto;color:var(--wb-muted)}.import-tools{margin:20px 24px;color:var(--wb-muted)}.import-tools>label{display:block;margin:18px 0}.import-tools .list-tools{padding:0}.editor-layout{display:flex;height:auto;min-height:0}.editor-layout aside{width:220px;flex-shrink:0;overflow:auto;padding:16px;border-right:1px solid var(--wb-border)}.editor-layout aside.inspector{width:300px;border-right:0;border-left:1px solid var(--wb-border)}.editor-layout label{display:block;font-size:12px;color:var(--wb-muted);margin:14px 0}.editor-layout label input,.editor-layout label select{margin-top:6px;color:var(--wb-text)}.editor-layout h3{margin:0 0 16px;font-size:11px;font-weight:650;letter-spacing:1.5px;color:var(--wb-muted)}.editor-layout h3:not(:first-child){margin-top:26px}.editor-layout summary{font-size:12px;color:var(--wb-muted);cursor:pointer}.editor-layout details{margin:18px 0}.editor-layout textarea{font-family:ui-monospace,monospace;font-size:12px;resize:vertical;margin-top:8px}.node-palette{display:grid;grid-template-columns:1fr 1fr;gap:7px}.node-palette button{padding:10px 6px;border:1px solid var(--wb-border);border-radius:7px;text-align:left;font-size:12px}.node-palette span{color:var(--wb-accent);margin-right:6px}.node-palette button:hover{background:var(--wb-input);border-color:var(--rr-accent-border)}.connection-tools select{margin-top:8px}.node-flags{display:flex;gap:12px;border-bottom:1px solid var(--wb-border);margin-bottom:12px}.node-flags label{white-space:nowrap}.requirement-row{border-left:2px solid var(--rr-accent-border);padding:0 0 8px 12px;margin:12px 0}.add-row{font-size:12px;color:var(--wb-accent);padding:8px 0}.text-danger{font-size:12px;color:var(--rr-error-text);padding:8px}.edge-inspector{display:flex;align-items:center;flex-wrap:wrap;gap:20px;padding:12px 24px;border-top:1px solid var(--wb-border);background:var(--rr-subtle);font-size:12px}.edge-inspector select{width:auto;margin-left:10px}.notice-actions{display:flex;flex-wrap:wrap;gap:10px;margin-top:8px}.muted{color:var(--wb-muted);font-size:12px;margin:12px 0}button:focus-visible{outline:2px solid var(--wb-accent);outline-offset:3px}button:disabled{opacity:.5;cursor:default}@media(max-width:950px){.editor-layout aside.tool-rail{width:180px}.editor-layout aside.inspector{width:250px}}@media(prefers-reduced-motion:no-preference){}
.workbench-inline {
  --wb-text: var(--rr-text);
  --wb-muted: var(--rr-muted);
  --wb-border: var(--rr-border);
  --wb-input: var(--rr-surface);
  color: var(--rr-text);
}

</style>

<style scoped>
.workbench-parameters {
  --wb-bg: var(--rr-surface);
  --wb-input: var(--rr-input);
  --wb-text: var(--rr-text);
  --wb-muted: var(--rr-muted);
  --wb-border: var(--rr-border);
  --wb-accent: var(--rr-accent);
  display: flex;
  flex-direction: column;
  width: 100%;
  min-height: 0;
  border: 1px solid var(--wb-border);
  border-radius: var(--rr-radius-m);
  box-shadow: var(--rr-shadow-card);
  container-type: inline-size;
}
.variable-header { display: flex; align-items: center; justify-content: space-between; padding-inline: 6px; }
.variable-toggle { display: flex; align-items: center; gap: 6px; flex: 1; min-height: 34px; padding-inline: 6px; font-size: 13px; font-weight: 600; text-align: start; white-space: nowrap; }
.variable-toggle:hover { color: var(--rr-accent-text); }
.variable-toggle:focus-visible { outline-offset: -2px; border-radius: var(--rr-radius-s); }
.variable-count { color: var(--wb-muted); font-size: 11px; font-weight: 400; }
.variable-content { min-height: 0; padding: 10px; border-top: 1px solid var(--wb-border); overflow: auto; overscroll-behavior: contain; touch-action: pan-y; }
.variable-content .draft-notice { margin: 0 0 8px; }
.variable-empty { color: var(--wb-muted); font-size: 12px; }
.variable-error { margin-top: 6px; color: var(--rr-error-text); font-size: 12px; }
.variable-empty { margin-top: 8px; }
.variable-rows { list-style: none; margin: 8px 0 0; padding: 0; display: grid; gap: 6px; }
.variable-rows { --variable-type-width: 98px; grid-template-columns: minmax(0, 1fr); }
.variable-rows .variable-type :deep(.v-field__append-inner) { padding-inline-start: 0; }
.variable-rows .variable-type :deep(.v-autocomplete__selection) { margin-inline-end: 0; }
.variable-rows .variable-type :deep(.v-field__prepend-inner) { padding-inline-end: 3px; }
.variable-rows li:has(.date-time-field) { grid-template-columns: minmax(0, 1fr) minmax(124px, .85fr) auto; row-gap: 4px; }
.variable-rows .date-time-field { grid-column: 1 / -1; grid-row: 2; }
.variable-rows li:has(.date-time-field) .drop-variable { grid-column: 3; grid-row: 1; }
.variable-rows li { display: grid; grid-template-columns: minmax(0, 1fr) var(--variable-type-width) minmax(0, 1.15fr) auto; align-items: center; gap: 6px; }
.variable-rows input { min-width: 0; padding: 5px 7px; font-size: 12px; }
.variable-rows input[type=checkbox] { justify-self: start; margin-inline-start: 6px; }
.variable-type :deep(.v-field) { --v-input-control-height: 30px; --v-field-padding-start: 6px; --v-field-padding-end: 4px; font-size: 12px; }
.variable-type :deep(.v-field__input) { padding-block: 3px; }
.drop-variable { color: var(--wb-muted); }
.drop-variable:hover { color: var(--rr-error-text); }
@container (max-width: 350px) {
  .variable-rows li { grid-template-columns: minmax(0, 1fr) var(--variable-type-width) auto; }
  .variable-value { grid-row: 2; grid-column: 1 / 3; }
  .drop-variable { grid-row: 1; grid-column: 3; }
}
.workbench-inline {
  --wb-text: var(--rr-text);
  --wb-muted: var(--rr-muted);
  --wb-border: var(--rr-border);
  --wb-input: var(--rr-surface);
  color: var(--rr-text);
}

</style>

<style scoped>
.workbench-catalog .workbench-header { padding:0 0 12px; gap:8px; }.workbench-catalog .workbench-header > strong { min-width:0; overflow-wrap:anywhere; font-size:16px; }
.workbench-catalog .workbench-content > .list-tools { flex-wrap:wrap; gap:8px; padding:16px 0 12px; }
.workbench-catalog .workbench-content > .list-tools > h2 { font-size:20px; font-weight:600; letter-spacing:0; }
.workbench-catalog .workbench-content > .list-tools > input { width:min(100%, 280px); }
.workbench-catalog .list-message,.workbench-catalog .draft-notice,.workbench-catalog .import-tools { margin-inline:0; }
.workbench-catalog .list-footer { flex-wrap:wrap; padding-inline:0; }
@media(max-width:600px) {
  .workbench-catalog .workbench-content > .list-tools > input { flex:1 1 100%; max-width:none; }
}
.creative-inspector { gap:8px; }
.creative-footer { display:flex; justify-content:space-between; align-items:flex-start; gap:8px; }
.creative-footer > span { color:var(--rr-muted); font-size:12px; padding:7px 0; overflow-wrap:anywhere; }
.node-details { display:grid; gap:10px; }
.node-details:not([open]) > summary { margin:0; }
.node-details[open] > :not(summary) { margin-top:8px; }
.node-details > summary { color:var(--rr-muted); font-size:12px; cursor:pointer; }
.draft-notice { display:grid; gap:8px; margin:10px 14px; padding:10px 12px; border:1px solid var(--rr-border, var(--wb-border)); border-left:3px solid var(--rr-accent, var(--wb-accent)); border-radius:8px; background:var(--rr-surface); color:var(--rr-text, var(--wb-text)); }
.draft-notice-head { display:flex; align-items:center; flex-wrap:wrap; gap:8px; }
.draft-notice-head strong { font-size:13px; font-weight:600; }
.draft-notice-head small { color:var(--rr-muted, var(--wb-muted)); font-size:12px; }
.draft-notice-actions { display:flex; align-items:center; gap:4px; margin-left:auto; }
.draft-changes { margin:0; padding-left:18px; color:var(--rr-muted, var(--wb-muted)); font-size:12px; display:grid; gap:2px; }

/* ===== 节点参数面板：标题行 → 主操作区 → 折叠项 → 固定底栏 ===== */
.node-panel { display:flex; flex-direction:column; gap:0; padding:0; height:auto; max-height:100%; }
.node-panel-main { display:grid; gap:5px; padding:8px 14px 9px; flex:0 0 auto; }
.node-conversation { padding: 12px 14px; }
.node-conversation-products { margin: 0 14px; }
.node-panel-row { display:block; font-size:11px; color:var(--rr-muted, var(--wb-muted)); line-height:1.35; }
.node-panel-row > input, .node-panel-row > select, .node-panel-row > textarea { display:block; width:100%; margin-top:3px; padding:5px 8px; font-size:12.5px; border-radius:7px; }
.node-panel-argv { font-family:Consolas,monospace; font-size:12px; line-height:1.5; resize:vertical; }
.node-panel-actions { display:flex; justify-content:flex-end; gap:8px; }
.node-panel-fold { border-top:1px solid var(--rr-border, var(--wb-border)); flex:0 0 auto; }
.node-panel-fold > summary { display:flex; align-items:center; gap:8px; padding:7px 14px; font-size:11px; font-weight:600; color:var(--rr-muted, var(--wb-muted)); cursor:pointer; list-style:none; }
.node-panel-fold > summary::-webkit-details-marker { display:none; }
.node-panel-fold > summary::before { content:"▸"; font-size:9px; color:var(--rr-muted-faint, var(--wb-muted)); transition:transform var(--rr-duration-fast) var(--rr-ease-out); }
.node-panel-fold[open] > summary::before { transform:rotate(90deg); }
.node-panel-fold > summary:hover { color:var(--rr-text, var(--wb-text)); }
.node-panel-count { margin-left:auto; font-weight:400; color:var(--rr-muted-faint, var(--wb-muted)); font-variant-numeric:tabular-nums; }
.node-panel-fold > :not(summary) { padding:0 14px 12px; }
.node-panel-sub { font-size:10.5px; font-weight:600; color:var(--rr-muted, var(--wb-muted)); margin:10px 0 6px; letter-spacing:.03em; }
.node-panel-sub:first-child { margin-top:0; }
.node-panel-material { display:block; }
.node-panel-empty { margin:0; padding:0 14px 12px; font-size:12px; color:var(--rr-muted-faint, var(--wb-muted)); }
.node-panel-binding { margin:0 0 10px; padding:7px 9px; border-radius:7px; background:var(--rr-subtle); font-size:11.5px; color:var(--rr-muted, var(--wb-muted)); font-family:Consolas,monospace; overflow-wrap:anywhere; }
.node-panel-advanced { display:grid; gap:8px; }
.node-panel-foot { position:sticky; bottom:0; display:flex; align-items:center; gap:8px; margin-top:auto; padding:8px 14px; border-top:1px solid var(--rr-border, var(--wb-border)); background:var(--rr-surface, var(--wb-bg)); z-index:2; }
.node-panel-remove { margin-right:auto; border:0; background:none; padding:5px 2px; font:inherit; font-size:12px; color:var(--rr-muted, var(--wb-muted)); cursor:pointer; }
.node-panel-remove:hover { color:var(--rr-error-text); text-decoration:underline; }
.node-panel-remove:disabled { opacity:.5; cursor:default; }
/* 折叠区里的字段沿用 WorkbenchNodeFields 的排版，但收窄间距避免又长回去。 */
.node-panel .node-fields label { margin:9px 0; }
.node-panel .node-fields input, .node-panel .node-fields textarea, .node-panel .node-fields select { padding:7px 9px; font-size:12.5px; }

.workbench .node-panel textarea.node-panel-argv {width:100%;background:transparent;border:0;border-radius:0;padding:6px 0;resize:none;field-sizing:content;min-height:50px;max-height:28vh;color:var(--rr-text)}
.node-settings{font-size:12px;color:var(--rr-muted);padding:0 12px}.workbench .editor-layout .node-settings{margin:4px 0}
.workbench-inline {
  --wb-text: var(--rr-text);
  --wb-muted: var(--rr-muted);
  --wb-border: var(--rr-border);
  --wb-input: var(--rr-surface);
  color: var(--rr-text);
}

</style>
