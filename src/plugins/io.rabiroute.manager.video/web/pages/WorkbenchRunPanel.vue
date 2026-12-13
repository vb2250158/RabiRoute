<script setup lang="ts">
import {computed,nextTick,onBeforeUnmount,onMounted,ref,watch} from "vue";
import {browserUuid} from "../../../../../ribiwebgui/src/browserUuid";
import {managerEventSource,managerResourceUrl} from "../../../../../ribiwebgui/src/managerApi";
import {previewAccessDenied} from "../../../../../ribiwebgui/src/readPreviewCache";
import {LIST_LIMIT, mergePage, type CanvasVariable, type TextPreview, type WorkbenchInstance, type WorkbenchRunActivity} from "./workbenchEditor";
import {readWorkbenchPreview, writeWorkbenchPreview} from "./workbenchReadPreviews";
import {compareRunParameters, describeRunReason, graphDiff, runThreadBindings, summarizeRun} from "./workbenchRunRecord";
import WorkbenchInstanceRows from "./WorkbenchInstanceRows.vue";
import WorkbenchRunOutputs from "./WorkbenchRunOutputs.vue";
import WorkbenchDateTime from "./WorkbenchDateTime.vue";
import { splitDateTime } from "../../workbenchGraph.mjs";
const props=defineProps<{projectId:string;canvasId:string;revision:number;dirty:boolean;variables?:CanvasVariable[];canvasNodes?:ReadonlyMap<string,{title?:string}>;initialNodeIds?:string[];nodeId?:string;upstreamMode?:"reuse"|"auto"|"rerun";runLabel?:string;canRun?:boolean;hideRunButton?:boolean;saveBeforeRun?:()=>Promise<number>;saveResult?:(result:TextPreview,startedFrom:{text?:string}|undefined)=>Promise<void>;states?:Record<string,{label:string;terminal?:boolean}>;runStates?:Record<string,{label:string}>}>();
const emit=defineEmits<{edition:[canvasId:string,runId:string];runSelected:[runId:string];focusNode:[nodeId:string];runActivity:[activity:WorkbenchRunActivity];runError:[message:string];prerequisitesRerun:[nodeId:string]}>();
type Attempt={id:string;nodeId:string;title?:string;state:string;startedAt?:string;finishedAt?:string;lastActivityAt?:string;lastOutput?:{at:string;stream:string;text:string};progress?:{current:number;total?:number;unit?:string;label?:string;at?:string};reason?:string;outputText?:string;receipt?:{agentReply?:string};reusedFromAttemptId?:string;approval?:{required:boolean;requestedAt?:string};confirmation?:{mode?:string;identity:string;confirmedAt:string;basis?:unknown[]};uncertain?:boolean;artifacts?:{artifactId:string;key:string;bytes:number;sha256?:string}[]};
type Run={id:string;canvasRevision?:number;instances?:WorkbenchInstance[];projectId:string;canvasId:string;state:string;createdAt?:string;updatedAt?:string;hasUnsettled?:boolean;independentDate?:string;scoped?:boolean;selected?:string[];reason?:string;attempts:Record<string,Attempt>;snapshot?:{variables?:CanvasVariable[];outputs?:unknown[];graph:{nodes:{id:string;title?:string;config:{text?:string;instructions?:string;target?:{agentAdapter?:string;threadId?:string;instanceBinding?:unknown}};enabled?:boolean;inputs?:unknown[];requirements?:unknown[];layout?:unknown;kind?:string;approval?:boolean}[];edges?:unknown[];groups?:unknown[]}};resumedFromRunId?:string};
type Request={id:string;revision:number;independent?:boolean;variables?:Record<string,CanvasVariable["value"]>;concurrency?:number;resumeRunId?:string;nodeIds?:string[];nodeId?:string;upstreamMode?:"reuse"|"auto"|"rerun"};
type EditionRequest={id:string;date:string;label?:string;concurrency?:number};
type EditionResult={trigger:{id:string;projectId:string;templateId:string;canvasId:string;date:string;runId:string;phase:string};run:Run};
const run=ref<Run>(),request=ref<Request>(),error=ref(""),busy=ref(false),identity=ref(""),evidence=ref("{}");
const submission=ref<"preparing"|"submitting"|"checking">();
const submissionLabel=computed(() => submission.value === "preparing" ? "正在保存并准备运行" :
  submission.value === "submitting" ? "正在提交运行" : submission.value === "checking" ? "正在核对原请求" : "");
const variableDraft = ref<Record<string, CanvasVariable["value"]>>({});
const variableValue = (row: CanvasVariable) => Object.hasOwn(variableDraft.value, row.name) ? variableDraft.value[row.name] : row.value;
const variableInputValue = (row: CanvasVariable): string | number => {
  const value = variableValue(row);
  return typeof value === "boolean" ? String(value) : value;
};
function setVariable(row: CanvasVariable, event: Event) {
  const input = event.target as HTMLInputElement | HTMLTextAreaElement;
  let value: CanvasVariable["value"] = input.value;
  if (input instanceof HTMLInputElement) {
    if (row.type === "boolean") value = input.checked;
    if (row.type === "number" && input.value) value = input.valueAsNumber;
  }
  variableDraft.value = { ...variableDraft.value, [row.name]: value };
}
watch(run, result => {
  if (!result || result.independentDate || result.state === "queued") return;
  const attempts = Object.entries(result.attempts);
  const attemptStates = Object.fromEntries(attempts.map(([id, attempt]) => [id, attempt.state]));
  const attemptTimes = Object.fromEntries(attempts.flatMap(([id, attempt]) => typeof attempt.startedAt === "string"
    ? [[id, { startedAt: attempt.startedAt, finishedAt: attempt.finishedAt, ...(attempt.lastActivityAt ? { lastActivityAt: attempt.lastActivityAt } : {}) }] as const] : []));
  const live = attempts.filter(([, attempt]) => !props.states?.[attempt.state]?.terminal);
  emit("runActivity", { runId:result.id, projectId:result.projectId, canvasId:result.canvasId, attemptStates, attemptTimes,
    ...(result.createdAt ? { createdAt: result.createdAt } : {}), ...(result.updatedAt ? { updatedAt: result.updatedAt } : {}),
    attemptOutputs: Object.fromEntries(live.filter(([, attempt]) => attempt.lastOutput).map(([id, attempt]) => [id, attempt.lastOutput!])),
    attemptProgress: Object.fromEntries(attempts.filter(([, attempt]) => attempt.progress).map(([id, attempt]) => [id, attempt.progress!])),
    attemptReasons: Object.fromEntries(attempts.filter(([, attempt]) => attempt.state !== "succeeded" && attempt.reason).map(([id, attempt]) => [id, attempt.reason!.slice(0, 240)])),
    attemptReused: Object.fromEntries(attempts.filter(([, attempt]) => attempt.reusedFromAttemptId).map(([id]) => [id, true as const])),
    ...(result.instances ? { instances: result.instances.filter(row => row.instanceKey !== undefined) } : {}), canvasRevision: result.canvasRevision, state: result.state });
});
const instanceGroups = computed(() => {
  const groups = new Map<string, WorkbenchInstance[]>();
  for (const row of run.value?.instances ?? []) {
    if (row.instanceKey === undefined) continue;
    if (!groups.has(row.nodeId)) groups.set(row.nodeId, []);
    groups.get(row.nodeId)!.push(row);
  }
  return [...groups];
});
const entries=ref<{sequence:number;stream:string;text:string;nodeId?:string;kind?:string}[]>([]);
/** §7.2: filter by status, jump to the node a line belongs to, and land on the first error. */
const logFilter=ref<"all"|"failed"|"warn"|"stderr">("all");
const logRows=computed(() => entries.value.filter(row => logFilter.value === "all"
  || (logFilter.value === "failed" ? /^✗/.test(row.text) || row.kind === "error"
    : logFilter.value === 'stderr' ? row.stream === 'stderr'
    : /^⏸/.test(row.text) || row.kind === "approval" || /warn/i.test(row.stream))));
const logScroll=ref<HTMLElement>();
/** Land on the first failure whenever the rows change, so a long run does not hide it. */
async function revealFirstError() {
  await nextTick();
  const box = logScroll.value;
  if (!box) return;
  const failed = [...box.querySelectorAll<HTMLElement>("[data-log-error]")].find(row => row.offsetParent !== null);
  if (failed) box.scrollTop = Math.max(0, failed.offsetTop - box.offsetTop - 12);
}
watch([() => entries.value.length, logFilter], revealFirstError, { flush: "post" });
type HistoryRun = { id: string; state: string; createdAt: string; canvasRevision: number; independentDate?: string };
const history = ref<HistoryRun[]>([]);
const historyCursor = ref<string | null>(null);
const historyOpen = ref(false), historyPreview = ref(false), historyLoading = ref(false), historyError = ref("");
const historyKey = () => ["workbench", "run-history", props.projectId, props.canvasId];
let historyExpanded = false, historyRefreshPending = false;
const logsLoading=ref(false),logsAtEnd=ref(false),runStateLabel=computed(()=>run.value?(props.runStates?.[run.value.state]?.label||run.value.state):"");
const nodeAttempt = computed(() => !request.value && props.nodeId ? run.value?.attempts[props.nodeId] : undefined);
const failedNodeStates = new Set(["failed","blocked","interrupted"]);
const nodeFailureReason = computed(() => {
  const attempt = nodeAttempt.value;
  return attempt && failedNodeStates.has(attempt.state) ? attempt.reason : undefined;
});
let submittedNodeRunId: string | undefined;
let notifiedAttemptId: string | undefined;
watch(nodeAttempt, attempt => {
  if (!attempt || !submittedNodeRunId || run.value?.id !== submittedNodeRunId ||
    !failedNodeStates.has(attempt.state) || attempt.id === notifiedAttemptId) return;
  notifiedAttemptId = attempt.id;
  emit("runError", attempt.reason || "节点运行失败，请查看原运行记录。");
});
const terminal = new Set(["succeeded","failed","cancelled","completed_with_errors"]);
const waitingStates = new Set(["waiting_human","waiting_approval"]);
const nodeRunStatus = computed(() => {
  if (submissionLabel.value) return submissionLabel.value;
  if (request.value) return "提交结果待确认";
  const attempt = nodeAttempt.value;
  if (!attempt) return "";
  if (attempt.state !== "pending" && attempt.state !== "ready") return attemptLabel(attempt);
  const upstream = Object.values(run.value?.attempts ?? {}).filter(row => row.nodeId !== attempt.nodeId);
  const running = upstream.filter(row => row.state === "running");
  if (running.length) {
    const names = running.slice(0, 2).map(row => row.title || "前置节点");
    return `前置执行中 · ${names.join("、")}${running.length > names.length ? `等 ${running.length} 项` : ""}`;
  }
  const waiting = upstream.find(row => row.state === "waiting_agent" || waitingStates.has(row.state));
  if (waiting) return `${attemptLabel(waiting)} · ${waiting.title || "前置节点"}`;
  return "等待执行";
});
const conversationRun = computed(() => {
  if (!props.nodeId) return;
  if (request.value || submission.value === "preparing") {
    return { id: request.value?.id, busy: true, status: nodeRunStatus.value };
  }
  const current = run.value;
  const node = current?.snapshot?.graph.nodes.find(row => row.id === props.nodeId);
  if (!current || node?.kind !== "agent" || !nodeAttempt.value) return;
  const config = node.config as Record<string, any>;
  const binding = (current as Run & { binding?: { agents?: Record<string, { target?: unknown }> } }).binding;
  const target = config.target?.threadId ? config.target : binding?.agents?.[config.agentBindingKey]?.target;
  return { id: current.id, config: { ...config, target, agentBindingKey: config.agentBindingKey }, attempt: nodeAttempt.value,
    busy: busy.value || !terminal.has(current.state), status: nodeRunStatus.value };
});
defineExpose({ conversationRun, submit: () => action(() => start()) });
const waitingApproval = (attempt:Attempt) => attempt.approval?.required === true && waitingStates.has(attempt.state) && !attempt.confirmation;
const waitingHuman = (attempt:Attempt) => attempt.approval?.required !== true && waitingStates.has(attempt.state);
const pendingHumans = computed(() => Object.values(run.value?.attempts ?? {}).filter(attempt => waitingHuman(attempt) || waitingApproval(attempt)));
const evidenceReady = computed(() => { try { const value = JSON.parse(evidence.value); return !!value && typeof value === "object" && !Array.isArray(value); } catch { return false; } });
function attemptLabel(attempt:Attempt) {
  if (attempt.approval?.required === true && waitingStates.has(attempt.state)) return attempt.confirmation ? "等待执行（已确认）" : "等待确认";
  return props.states?.[attempt.state]?.label || attempt.state;
}
function confirmationNote(attempt:Attempt) {
  const confirmation = attempt.confirmation;
  if (!confirmation) return "";
  const basis = Array.isArray(confirmation.basis) ? confirmation.basis.length : 0;
  return `确认人 ${confirmation.identity} · ${new Date(confirmation.confirmedAt).toLocaleString()} · 依据 ${basis} 项产物`;
}
const pendingKey='workbench-request:'+props.projectId+':'+props.canvasId+(props.nodeId?':'+props.nodeId:'');
const lastRunKey='workbench-last:'+pendingKey;
let published = "";
const outputPending = ref(false);
async function publishResult(){
  const attempt = nodeAttempt.value;
  if (attempt?.state !== "succeeded" || !attempt.outputText || !props.saveResult || published === attempt.id) return;
  published = attempt.id;
  const startedFrom = run.value?.snapshot?.graph.nodes.find(node => node.id === attempt.nodeId)?.config;
  try { await props.saveResult({attemptId:attempt.id,text:attempt.outputText}, startedFrom); outputPending.value=false; }
  catch (cause) { published=""; outputPending.value=true; throw cause; }
}
const editionKey='workbench-trigger:'+props.projectId+':'+props.canvasId;
const editionRequest=ref<EditionRequest>();
let after=0,events:EventSource|undefined,disposed=false,epoch=0,actionEpoch=0;
let refreshFlight:Promise<void>|undefined,refreshKey="",controller:AbortController|undefined;
let refreshAgain = false;
let pendingReceiptEventId: string | undefined;
let historyFlight: { controller: AbortController; promise: Promise<void> } | undefined;
const belongs=(result:Run)=>{if(result.projectId!==props.projectId||result.canvasId!==props.canvasId)throw new Error("运行不属于当前画布。");return result;};
class ApiError extends Error {
  constructor(message:string, readonly status:number, readonly uncertain:boolean) { super(message); }
}
async function api<T>(url:string, method="GET", body?:unknown, signal?:AbortSignal):Promise<T> {
  const response = await fetch(url, {method, headers:{"content-type":"application/json"},
    signal: signal ?? AbortSignal.timeout(method === "GET" ? 10000 : 30000),
    ...(body === undefined ? {} : {body:JSON.stringify(body)})});
  const result = await response.json();
  if (!response.ok) throw new ApiError(result.message || "运行请求失败。", response.status,
    result.uncertain === true || result.mutation === "unknown" || result.mutationOutcome === "unknown");
  return result;
}
async function action(fn:()=>Promise<unknown>, notify=true) {
  if(busy.value||disposed)return;
  const token=++actionEpoch;
  busy.value=true;
  error.value="";
  try { await fn(); }
  catch(cause) {
    if(!disposed&&token===actionEpoch&&!(cause instanceof Error&&cause.name==="AbortError")) {
      error.value=cause instanceof Error?cause.message:String(cause);
      if(props.nodeId && notify) emit("runError", error.value);
    }
  } finally {
    if (!disposed && token === actionEpoch) {
      busy.value = false;
      const receiptEventId = pendingReceiptEventId;
      pendingReceiptEventId = undefined;
      if (receiptEventId && request.value?.id === receiptEventId) refreshInBackground();
    }
  }
}
function invalidate(){epoch++;controller?.abort();refreshAgain=false;refreshFlight=undefined;refreshKey="";logsLoading.value=false;}
function clearLogs(){entries.value=[];after=0;logsAtEnd.value=false;}
function rememberRun(result: Run) {
  try { sessionStorage.setItem(lastRunKey, result.id); } catch {}
  if (props.nodeId || result.independentDate || result.state === "queued") return;
  const url = new URL(location.href);
  url.searchParams.set("run", result.id);
  window.history.replaceState(null, "", url);
}
function keepRequest(value:Request|undefined){request.value=value;try{if(value)sessionStorage.setItem(pendingKey,JSON.stringify(value));else sessionStorage.removeItem(pendingKey);}catch{}}
function acceptRequest(original: Request) {
  const target = original.nodeId ?? original.nodeIds?.[0];
  if (original.upstreamMode === "rerun" && target) emit("prerequisitesRerun", target);
  keepRequest(undefined);
}
function recordAccepted(result: Run, id: string) {
  if (result.id !== id) throw new Error("运行回执与原请求不符。");
  belongs(result);
  if (result.id !== run.value?.id) { clearLogs(); outputPending.value=false; }
  run.value=result;
  const original=request.value;
  if (original?.id !== id) return;
  error.value="";
  rememberRun(result);
  acceptRequest(original);
  if (props.nodeId) {
    submittedNodeRunId = id;
    emit("runSelected", id);
  }
}
function keepEdition(value:EditionRequest|undefined){editionRequest.value=value;try{if(value)sessionStorage.setItem(editionKey,JSON.stringify(value));else sessionStorage.removeItem(editionKey);}catch{}}
async function triggerEdition(){
  const original=editionRequest.value;
  if (!original) return;
  const result=await api<EditionResult>(`/api/workbench/v2/projects/${props.projectId}/canvases/${props.canvasId}/trigger`,"POST",original);
  if(disposed)return;if(result.trigger.phase!=="accepted"||result.trigger.id!==original.id||result.trigger.date!==original.date||result.trigger.projectId!==props.projectId||result.trigger.templateId!==props.canvasId||result.trigger.canvasId!==result.run.canvasId||result.trigger.runId!==result.run.id||result.run.projectId!==props.projectId)throw new Error("期次回执与原请求不一致，请保留原请求继续核对。");
  keepEdition(undefined);emit("edition",result.trigger.canvasId,result.run.id);
}
async function readLatest(token:number,id:string,signal:AbortSignal){
  const result=await api<Run>(`/api/workbench/v2/runs/${id}`,"GET",undefined,signal);
  if(disposed||token!==epoch)return;
  recordAccepted(result,id);
  if(props.nodeId){await publishResult();return;}
  const position=after,page=await api<{entries:typeof entries.value;nextCursor:number}>(`/api/workbench/v2/runs/${id}/logs?after=${position}&limit=100`,"GET",undefined,signal);
  if(disposed||token!==epoch||run.value?.id!==id)return;
  entries.value=[...new Map([...entries.value,...page.entries].map(row=>[row.sequence,row])).values()].slice(-500);
  after=page.nextCursor;logsAtEnd.value=page.entries.length<100;
}
function refresh(changed = false){
  if(disposed)return Promise.resolve();const id=request.value?.id||run.value?.id;if(!id)return Promise.resolve();
  const token=epoch,key=`${token}:${id}`;
  if (refreshFlight && refreshKey === key) {
    refreshAgain ||= changed;
    return refreshFlight;
  }
  const next=new AbortController();controller=next;logsLoading.value=true;refreshKey=key;
  const signal = AbortSignal.any([next.signal, AbortSignal.timeout(10000)]);
  const flight = readLatest(token,id,signal).finally(() => {
    if (refreshFlight !== flight) return;
    refreshFlight = undefined;
    logsLoading.value = false;
    if (refreshAgain) {
      refreshAgain = false;
      refreshInBackground();
    }
  });
  refreshFlight=flight;return flight;
}
function refreshInBackground(changed = false) {
  void refresh(changed).catch(cause => {
    if (!disposed && !request.value && !(cause instanceof Error && cause.name === "AbortError")) error.value = String(cause);
  });
}
watch([request, busy], ([original, active], _, onCleanup) => {
  if (!original || active) return;
  let cancelled = false;
  let checks = 0;
  let timer: ReturnType<typeof setTimeout>;
  const check = async () => {
    // The server can durably accept the original ID after the browser's request times out.
    await refresh().catch(() => undefined);
    if (!cancelled && !disposed && request.value?.id === original.id && ++checks < 10) {
      timer = setTimeout(check, 2000);
    }
  };
  timer = setTimeout(check, 1500);
  onCleanup(() => { cancelled = true; clearTimeout(timer); });
});
async function restartLogs(){invalidate();clearLogs();await refresh();}
function historySummaries(rows: readonly HistoryRun[]) {
  return rows.filter(row => row && typeof row.id === "string" && typeof row.state === "string" &&
    typeof row.createdAt === "string" && Number.isSafeInteger(row.canvasRevision))
    .map(({id, state, createdAt, canvasRevision, independentDate}) => ({id, state, createdAt, canvasRevision,
      ...(typeof independentDate === "string" ? {independentDate} : {})}));
}
function stopHistoryRead() {
  historyFlight?.controller.abort();
  historyFlight = undefined;
  historyRefreshPending = false;
  historyLoading.value = false;
}
function toggleHistory(event: Event) {
  historyOpen.value = (event.currentTarget as HTMLDetailsElement).open;
  if (!historyOpen.value) { stopHistoryRead(); return; }
  void loadHistory();
}
watch([() => props.projectId, () => props.canvasId, () => props.nodeId], ([,,node]) => {
  stopHistoryRead();
  history.value = [];
  historyCursor.value = null;
  historyPreview.value = historyExpanded = false;
  historyError.value = "";
  if (node) historyOpen.value = false;
  if (historyOpen.value) void loadHistory();
}, {flush: "sync"});
function refreshHistory() {
  if (!historyOpen.value || disposed) return;
  if (historyFlight) { historyRefreshPending = true; return; }
  void loadHistory();
}
function ownsHistoryRead(controller: AbortController) { return historyFlight?.controller === controller; }
async function loadHistory(next = false) {
  if (!historyOpen.value || disposed || (next && !historyCursor.value)) return;
  if (historyFlight) return historyFlight.promise;
  const key = historyKey();
  if (!next && !history.value.length) {
    const preview = readWorkbenchPreview<HistoryRun[]>(key);
    history.value = Array.isArray(preview) ? historySummaries(preview) : [];
    historyPreview.value = history.value.length > 0;
  }
  const query = new URLSearchParams({limit: "20"});
  if (next && historyCursor.value) query.set("cursor", historyCursor.value);
  const controller = new AbortController();
  const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(10000)]);
  historyLoading.value = true;
  historyError.value = "";
  const promise = (async () => {
    try {
      const result = await api<{runs:HistoryRun[];nextCursor:string|null}>(`/api/workbench/v2/projects/${encodeURIComponent(props.projectId)}/canvases/${encodeURIComponent(props.canvasId)}/runs?${query}`, "GET", undefined, signal);
      if (signal.aborted || !ownsHistoryRead(controller)) return;
      const previous = historyPreview.value ? [] : history.value;
      if (next) history.value = mergePage(previous, result.runs).rows;
      else if (historyExpanded) {
        const firstPage = new Set(result.runs.map(row => row.id));
        history.value = [...result.runs, ...previous.filter(row => !firstPage.has(row.id))].slice(0, LIST_LIMIT);
      } else history.value = result.runs;
      if (!historyExpanded || next) historyCursor.value = result.nextCursor;
      if (next) historyExpanded = true;
      historyPreview.value = false;
      if (!next) writeWorkbenchPreview(key, historySummaries(result.runs));
    } catch (cause) {
      if (controller.signal.aborted || !ownsHistoryRead(controller)) return;
      if (cause instanceof ApiError && previewAccessDenied(cause.status)) {
        history.value = [];
        historyCursor.value = null;
        historyPreview.value = historyExpanded = false;
        historyRefreshPending = false;
        writeWorkbenchPreview(key, undefined);
      }
      historyError.value = cause instanceof Error ? cause.message : "运行历史读取失败。";
    } finally {
      if (ownsHistoryRead(controller)) {
        historyFlight = undefined;
        historyLoading.value = false;
        const refresh = historyRefreshPending;
        historyRefreshPending = false;
        if (refresh) refreshHistory();
      }
    }
  })();
  historyFlight = {controller, promise};
  return promise;
}
async function openRun(id:string){if(request.value)throw new Error('请先核对未决运行请求。');invalidate();const token=epoch,result=await api<Run>(`/api/workbench/v2/runs/${id}`);if(disposed||token!==epoch)return;run.value=belongs(result);clearLogs();rememberRun(result);await refresh();}
const overview = computed(() => run.value && summarizeRun(run.value));
const parameters = computed(() => compareRunParameters(props.variables ?? [], run.value?.snapshot?.variables, variableValue));
const resumeProblem = computed(() => {
  const source = run.value;
  if (!source || source.independentDate || !terminal.has(source.state) || overview.value?.needsCheck) return '请先核对原执行。';
  if (!overview.value?.hasScope) return '原记录缺少执行范围，无法续跑。';
  if (props.canvasNodes && source.selected?.some(id => !props.canvasNodes!.has(id))) return '原范围内有节点已移除，请重新选择节点。';
  if (parameters.value.incompatible.length) return `参数已增删或类型已变，请检查后新建运行：${parameters.value.incompatible.join('、')}`;
  return '';
});
const problem = computed(() => overview.value?.problem);
const problemReason = computed(() => {
  const text = problem.value?.reason;
  if (text === 'original_execution_liveness_unknown') return overview.value?.needsCheck
    ? '尚未确认原执行是否结束。' : '原执行已结束，节点未完成。';
  return describeRunReason(text);
});
const newScope = computed(() => props.initialNodeIds?.map(id => props.canvasNodes?.get(id)?.title || id).join('、') || '整张画布');
const onlyIssues = ref(false);
watch(() => run.value?.id, () => { onlyIssues.value = false; });
const results = computed(() => onlyIssues.value && overview.value?.issues.length ? overview.value.issues : Object.values(run.value?.attempts ?? {}));
const canLocate = (id:string) => !props.canvasNodes || props.canvasNodes.has(id);
async function start(resume=false, independent=false){
  if(editionRequest.value)throw new Error("请先恢复原期次请求。");
  const sourceId = resume ? run.value?.id : undefined;
  if (resume && (resumeProblem.value || request.value || independent || props.nodeId)) throw new Error(resumeProblem.value || '请先核对原运行请求。');
  try {
    if(!request.value){
      submission.value="preparing";
      let timer: ReturnType<typeof setTimeout> | undefined;
      const saved=props.saveBeforeRun?.();
      const revision=saved ? await Promise.race([saved,new Promise<never>((_, reject) => {
        timer=setTimeout(() => reject(new Error("画布还在保存，运行尚未提交。请稍后重试。")), 15000);
      })]).finally(() => clearTimeout(timer)) : props.revision;
      if(disposed)return;
      if (resume && (sourceId !== run.value?.id || resumeProblem.value)) throw new Error(resumeProblem.value || '运行记录已切换，请核对后再续跑。');
      // A plain resume inherits both selection and gate policy on the server. Do not turn it into a new selection.
      const nodeIds = resume ? undefined : props.initialNodeIds;
      const upstreamMode = resume ? undefined : props.upstreamMode;
      const variables = resume ? parameters.value.overrides : Object.fromEntries((props.variables ?? []).filter(row => {
        const value = variableValue(row);
        if (row.type === "number" && typeof value !== "number" || typeof value === "number" && !Number.isFinite(value) || row.type === "date" && value === "")
          throw new Error(`请填写有效的参数值：${row.name}`);
        return value !== row.value;
      }).map(row => [row.name, variableValue(row)]));
      keepRequest({id:browserUuid(),revision,independent,...(Object.keys(variables).length ? { variables } : {}),...(nodeIds ? {nodeIds} : {}),...(props.nodeId?{nodeId:props.nodeId}:{}),...(upstreamMode ? {upstreamMode} : {}),...(resume&&run.value?{resumeRunId:run.value.id}:{})});
    }
    const original=request.value!;
    if (props.nodeId) submittedNodeRunId=original.id;
    // Leave the original result and its logs intact until the replacement is actually accepted.
    invalidate();const token=epoch;
    submission.value="submitting";
    try {
      const result=await api<Run>(`/api/workbench/v2/projects/${props.projectId}/canvases/${props.canvasId}/runs`,"POST",original,AbortSignal.timeout(30000));
      if(disposed||token!==epoch)return;
      recordAccepted(result,original.id);
    } catch(cause) {
      if(disposed||token!==epoch)return;
      if(cause instanceof ApiError && !cause.uncertain && [400,401,403,404,408,409,422,423].includes(cause.status)){
        keepRequest(undefined);
        throw cause;
      }
      submission.value="checking";
      const receipt=await api<Run>(`/api/workbench/v2/runs/${original.id}`,"GET",undefined,AbortSignal.timeout(5000)).catch(() => undefined);
      if(disposed||token!==epoch)return;
      if(!receipt) return;
      recordAccepted(receipt,original.id);
    }
  } finally {
    submission.value=undefined;
  }
  if(!disposed) refreshInBackground();
}
async function checkPending() {
  if(!request.value)return;
  submission.value="checking";
  try { await refresh(); }
  catch(cause) {
    if(cause instanceof ApiError && cause.status === 404) throw new Error("还未收到运行回执。可以重试原请求。");
    throw cause;
  } finally { submission.value=undefined; }
}
async function cancel(){if(!run.value)return;const id=run.value.id;invalidate();const token=epoch,result=await api<Run>(`/api/workbench/v2/runs/${id}/cancel`,"POST");if(!disposed&&token===epoch)run.value=belongs(result);}
async function reconcile(){if(!run.value)return;const id=run.value.id;invalidate();const token=epoch;await api(`/api/workbench/v2/runs/${id}/refresh`,"POST");if(!disposed&&token===epoch)await refresh(true);}
async function complete(attempt:Attempt,withEvidence=false){if(!run.value)return;const id=run.value.id,body:Record<string,unknown>={nodeId:attempt.nodeId,attemptId:attempt.id,identity:identity.value.trim()};if(withEvidence)body.evidence=JSON.parse(evidence.value);invalidate();const token=epoch;await api(`/api/workbench/v2/runs/${id}/complete`,"POST",body);if(!disposed&&token===epoch)await refresh(true);}
function instructions(id:string){return run.value?.snapshot?.graph.nodes.find(node=>node.id===id)?.config.instructions;}
/** §9-3: the sessions this run actually used, read from its frozen graph. */
const threadBindings=computed(() => runThreadBindings(run.value?.snapshot?.graph as any));
/** §9-4: what changed between this run's graph and the run it resumed from. */
const previousRun=ref<Run>();
watch(() => run.value?.resumedFromRunId, async (id, _, onCleanup) => {
  previousRun.value = undefined;
  if (!id) return;
  const read = new AbortController();
  onCleanup(() => read.abort());
  try {
    const source = await api<Run>(`/api/workbench/v2/runs/${encodeURIComponent(id)}`, 'GET', undefined,
      AbortSignal.any([read.signal, AbortSignal.timeout(10000)]));
    if (!read.signal.aborted && source.id === id) previousRun.value = belongs(source);
  } catch { /* A missing comparison does not invalidate the current run. */ }
}, { immediate: true });
const graphChanges=computed(() => previousRun.value ? graphDiff(previousRun.value.snapshot?.graph as any, run.value?.snapshot?.graph as any) : []);
async function refreshPrevious(id:string){
  const token=epoch,result=await api<Run>(`/api/workbench/v2/runs/${id}`);
  if(disposed||token!==epoch)return;
  recordAccepted(result,id);
  await refresh();
}
onMounted(()=>{
  try{const pending=sessionStorage.getItem(pendingKey);if(pending){const parsed=JSON.parse(pending);if(typeof parsed.id==="string"&&Number.isSafeInteger(parsed.revision))request.value=parsed;}const pendingEdition=sessionStorage.getItem(editionKey);if(pendingEdition){const parsed=JSON.parse(pendingEdition);if(typeof parsed.id==="string"&&typeof parsed.date==="string")editionRequest.value=parsed;}}catch{}
  void action(async()=>{
    if(disposed)return;
    const id=request.value?.id||(!props.nodeId && new URL(location.href).searchParams.get('run'))||sessionStorage.getItem(lastRunKey);
    if(!id)return;
    try{
      await refreshPrevious(id);
    }catch(cause){
      if(!(props.nodeId&&cause instanceof ApiError&&cause.status===404))throw cause;
    }
  }, false);
  events = managerEventSource("/api/events");
  events.addEventListener("plugin_event", event => {
    if (disposed) return;
    try {
      const payload = JSON.parse((event as MessageEvent).data);
      const value = payload.data?.instanceId ? payload.data : payload;
      const changed = value.data;
      if (value.name !== "workbench.changed" || changed?.projectId !== props.projectId || changed.canvasId !== props.canvasId) return;
      if (historyOpen.value && (!value.instanceId || value.instanceId === "manager:video") &&
          (historyPreview.value || !history.value.some(row => row.id === changed.runId && row.state === changed.state))) refreshHistory();
      const id = request.value?.id ?? run.value?.id;
      if (!id || changed.runId !== id) return;
      if (busy.value && request.value?.id === id) pendingReceiptEventId = id;
      else refreshInBackground(true);
    } catch { error.value = "运行事件读取失败，请查询原运行。"; }
  });
  events.onopen = () => {
    if ((request.value && !busy.value) || (run.value && !terminal.has(run.value.state))) refreshInBackground();
    refreshHistory();
  };
});
onBeforeUnmount(()=>{disposed=true;epoch++;stopHistoryRead();actionEpoch++;controller?.abort();events?.close();});
</script>
<template>
  <section v-if="nodeId" class="node-run-controls">
    <span v-if="upstreamMode === 'rerun'" class="node-run-status">下次重跑前置</span>
    <span v-if="nodeRunStatus" class="node-run-status" :class="{ 'node-run-status-succeeded': nodeAttempt?.state === 'succeeded', 'node-run-status-failed': nodeAttempt?.state === 'failed' }" role="status">{{nodeRunStatus}}</span>
    <button v-if="request && !busy" type="button" class="node-run-check" @click="action(checkPending)">查询原请求</button>
    <button v-if="run && !terminal.has(run.state)" type="button" class="node-run-check" :disabled="busy" @click="action(reconcile)">刷新状态</button>
    <button v-if="outputPending" type="button" class="node-run-check" :disabled="busy" @click="action(publishResult)">保存结果</button>
    <v-btn v-if="request || (!hideRunButton && (!run || terminal.has(run.state)))" class="panel-send" icon="mdi-send-variant-outline" size="small" variant="flat" :aria-label="request ? '恢复原请求' : (runLabel || '生成文本')" :title="request ? '恢复原请求' : (runLabel || '生成文本')" :loading="busy" :disabled="busy || (!request && !canRun)" @click="action(()=>start())"/>
    <progress v-if="submissionLabel" class="run-submit-progress" :aria-label="submissionLabel"/>
    <button v-if="error || nodeFailureReason" type="button" class="node-run-alert"
      aria-label="查看失败原因" title="查看失败原因" @click.stop="emit('runError', error || nodeFailureReason || '')">!</button>
  </section>
  <section v-else class="run-panel">
    <div v-if="submissionLabel" class="run-submit-banner">
      <span role="status">{{ submissionLabel }}</span>
      <progress class="run-submit-progress" :aria-label="submissionLabel"/>
    </div>
    <section v-if="run && overview && !request" class="run-overview pa-3 mb-4 rounded-lg border" aria-label="运行概览">
      <div class="run-toolbar" role="status">
        <strong class="text-body-2 font-weight-bold">{{ runStateLabel }}</strong>
        <span v-if="overview.total" class="text-body-2">成功 {{ overview.succeeded }} / {{ overview.total }}</span>
        <span v-if="overview.reused" class="text-caption">其中复用 {{ overview.reused }}</span>
        <span v-if="overview.skipped" class="text-caption">跳过 {{ overview.skipped }}</span>
        <span v-if="overview.stopped" class="text-caption">已停止 {{ overview.stopped }}</span>
        <span v-if="run.independentDate" class="text-caption">独立运行 · {{ run.independentDate }}</span>
        <v-btn v-if="overview.issues.length" size="small" variant="tonal" color="error" class="ms-auto" :aria-pressed="onlyIssues" @click="onlyIssues = !onlyIssues">{{ onlyIssues ? '显示全部节点' : `只看异常 · ${overview.issues.length}` }}</v-btn>
      </div>
      <progress v-if="overview.total" class="run-submit-progress my-2" :value="overview.succeeded" :max="overview.total" aria-label="成功节点数" />
      <div v-if="problem" class="run-problem run-toolbar my-2">
        <div class="flex-1-1-0 text-break">
          <strong class="text-error text-body-2 font-weight-bold">{{ problem.title || problem.nodeId }} · {{ attemptLabel(problem) }}</strong>
          <p v-if="problemReason" class="text-body-2 text-break">{{ problemReason }}</p>
        </div>
        <v-btn v-if="canLocate(problem.nodeId)" variant="tonal" size="small" @click="emit('focusNode', problem.nodeId)">定位节点</v-btn>
      </div>
      <p v-if="overview.active.length" class="text-body-2 text-break">{{ overview.active.slice(0,3).map(row => `${row.title || row.nodeId} · ${attemptLabel(row)}`).join('，') }}{{ overview.active.length > 3 ? ` 等 ${overview.active.length} 项` : '' }}</p>
      <div v-if="overview.hasScope" class="run-scope text-caption text-break">
        <span v-if="overview.scope.length <= 8">本次范围：{{ overview.scope.join('、') }}</span>
        <details v-else><summary>本次范围 · {{ overview.total }} 个节点</summary>{{ overview.scope.join('、') }}</details>
        <p v-if="overview.outside.length">未包含：{{ overview.outside.slice(0, 4).join('、') }}{{ overview.outside.length > 4 ? ` 等 ${overview.outside.length} 项` : '' }}</p>
      </div>
      <p v-if="overview.needsCheck" class="text-body-2 mt-2">原执行尚未确认结束，请先核对，不要重复提交。</p>
      <template v-else-if="terminal.has(run.state) && !run.independentDate">
        <p v-if="resumeProblem" class="text-body-2 mt-2">{{ resumeProblem }}</p>
        <template v-else>
          <p class="text-caption mt-1">续跑沿用原参数，重新检查结果后复用。{{ run.canvasRevision !== revision ? '画布已修改，将使用当前版本。' : '' }}</p>
          <p v-if="parameters.changed.length" class="text-caption text-break">与下方新运行参数不同：{{ parameters.changed.join('、') }}</p>
        </template>
      </template>
      <div class="run-toolbar mt-2">
        <v-btn v-if="overview.needsCheck" :disabled="busy" color="primary" @click="action(reconcile)">核对原执行</v-btn>
        <v-btn v-else-if="!resumeProblem" :disabled="busy || dirty || !!editionRequest" color="primary" :variant="problem ? 'flat' : 'tonal'" @click="action(()=>start(true))">按原范围续跑</v-btn>
        <v-btn :disabled="busy" variant="text" @click="action(refresh)">查询原运行</v-btn>
        <v-btn v-if="!terminal.has(run.state) && run.state !== 'cancelling'" :disabled="busy" color="error" variant="text" @click="action(cancel)">{{ run.state === 'queued' ? '取消排队' : '停止' }}</v-btn>
      </div>
    </section>
    <details v-show="!request && !editionRequest" :open="!run || !!initialNodeIds?.length" class="mb-3">
      <summary class="text-body-2 font-weight-medium text-break mb-2">新建运行 · {{ newScope }}</summary>
    <fieldset v-if="variables?.length" class="run-variables" :disabled="busy || !!request || !!editionRequest">
      <legend>本次运行参数</legend>
      <label v-for="row in variables" :key="row.name">
        <span>{{ row.name }}</span>
        <input v-if="row.type === 'boolean'" type="checkbox" :checked="variableValue(row) === true" @change="setVariable(row, $event)"/>
        <WorkbenchDateTime v-else-if="row.type === 'datetime'" :name="row.name" :value="String(variableValue(row))"
          :utc-offset="splitDateTime(row.value)?.offset ?? row.utcOffset" @change="variableDraft[row.name] = $event" />
        <textarea v-else-if="row.type === 'string'" rows="1" :value="variableInputValue(row)" @input="setVariable(row, $event)"/>
        <input v-else :type="row.type" :value="variableInputValue(row)"
          :step="row.type === 'number' ? 'any' : undefined" @input="setVariable(row, $event)"/>
      </label>
    </fieldset>
    <div class="run-toolbar">
      <v-btn :disabled="busy || dirty || !!editionRequest || !!request" color="primary" @click="action(()=>start())">直接运行</v-btn>
      <v-btn :disabled="busy || dirty || !!editionRequest || !!request" variant="tonal" @click="action(()=>start(false, true))">独立运行</v-btn>
    </div>
    </details>
    <div v-if="request || editionRequest" class="run-toolbar">
      <v-btn v-if="editionRequest && !request" :disabled="busy" variant="tonal" @click="action(triggerEdition)">恢复 {{ editionRequest.date }} 的原期次请求</v-btn>
      <template v-if="request">
        <v-btn :disabled="busy" variant="tonal" @click="action(checkPending)">查询原运行</v-btn>
        <v-btn :disabled="busy" variant="text" @click="action(()=>start())">恢复原运行请求</v-btn>
      </template>
    </div>
    <v-alert v-if="error" type="error" variant="tonal">{{error}}</v-alert><p v-if="request && !submissionLabel && !error" class="pending-request">提交结果待确认。</p><p v-if="!request && run?.reason && run.reason !== problem?.reason" class="run-reason">{{run.reason}}</p>
    <template v-if="!request">
    <WorkbenchRunOutputs v-if="run?.snapshot?.outputs?.length" :key="run.id" :run-id="run.id" />
    <div v-if="run" class="run-results"><article v-for="attempt in results" :key="attempt.id"><div class="attempt-main"><i class="status-dot" :class="attempt.state"/><button type="button" class="text-body-2 text-break text-start" :disabled="!canLocate(attempt.nodeId)" :title="canLocate(attempt.nodeId) ? '在画布定位此节点' : '此节点已移除'" @click="emit('focusNode',attempt.nodeId)">{{attempt.title||attempt.nodeId}}</button><strong :class="attempt.state">{{attemptLabel(attempt)}}</strong><small v-if="attempt.reusedFromAttemptId">复用已核验产物</small><small v-if="confirmationNote(attempt)" class="attempt-confirmation">{{confirmationNote(attempt)}}</small><a v-for="artifact in attempt.artifacts" :key="artifact.artifactId" :href="managerResourceUrl('/api/video/v2/runs/'+encodeURIComponent(run.id)+'/artifacts?artifact='+encodeURIComponent(artifact.artifactId))" target="_blank" rel="noopener">{{artifact.key}} · {{artifact.bytes}} B ↗</a><v-btn v-if="waitingApproval(attempt)" :disabled="!identity.trim()||busy" size="small" color="primary" @click="action(()=>complete(attempt))">确认并继续</v-btn><template v-else-if="waitingHuman(attempt)"><v-btn :disabled="!identity.trim()||busy" size="small" color="primary" @click="action(()=>complete(attempt))">标记完成并继续</v-btn><v-btn :disabled="!identity.trim()||!evidenceReady||busy" size="small" variant="tonal" @click="action(()=>complete(attempt,true))">提交检查</v-btn></template></div><details v-if="attempt.outputText"><summary>查看输出文本</summary><p class="run-reason">{{attempt.outputText}}</p></details><p v-if="instructions(attempt.nodeId)" class="run-reason">{{instructions(attempt.nodeId)}}</p><small v-if="attempt.reason" class="attempt-reason">{{attempt.approval?.required&&waitingStates.has(attempt.state)?'此节点需人工确认后才继续':attempt.reason}}</small></article></div>
    <div v-for="[nodeId, rows] in instanceGroups" :key="nodeId" class="record-block">
      <strong>{{ run?.attempts[nodeId]?.title || nodeId }}</strong>
      <WorkbenchInstanceRows :run-id="run!.id" :rows="rows" :list="run?.snapshot?.graph.nodes.find(node => node.id === nodeId)?.kind === 'generate'" :labels="states"/>
    </div>
    <div v-if="run&&pendingHumans.length" class="human-evidence"><v-text-field v-model="identity" label="确认人" hide-details/><v-textarea v-if="pendingHumans.some(attempt=>attempt.approval?.required!==true)" v-model="evidence" label="检查证据（JSON，选填）" rows="3" hide-details/></div>
    <div v-if="entries.length" class="log-filters flex-wrap" role="group" aria-label="日志筛选">
      <button v-for="option in [{id:'all',label:'全部'},{id:'failed',label:'失败'},{id:'warn',label:'警告'},{id:'stderr',label:'诊断'}]" :key="option.id"
        type="button" :class="{active:logFilter===option.id}" :aria-pressed="logFilter===option.id" @click="logFilter=option.id as any">{{ option.label }}</button>
      <small>{{ logRows.length }} / {{ entries.length }} 条</small>
    </div>
    <div v-if="entries.length" ref="logScroll" class="run-log" role="log" aria-label="运行日志">
      <div v-for="row in logRows" :key="row.sequence" :data-log-error="/^✗/.test(row.text) || row.kind === 'error' ? '' : undefined"
        :class="{ 'log-error': /^✗/.test(row.text) || row.kind === 'error', 'log-status': row.stream === 'status' }">
        <button v-if="row.nodeId" type="button" class="log-jump" :aria-label="`定位到节点 ${row.text}`" :title="row.nodeId" @click="emit('focusNode', row.nodeId)">{{ row.sequence }}</button>
        <span v-else class="log-seq">{{ row.sequence }}</span>
        <span class="log-text">{{ row.text }}</span>
      </div>
    </div>
    <div v-if="run" class="run-toolbar log-controls"><v-btn :disabled="busy||logsLoading||logsAtEnd" size="small" variant="text" @click="action(refresh)">{{logsAtEnd?'已读取到日志末尾':'继续读取日志'}}</v-btn><v-btn :disabled="busy||logsLoading" size="small" variant="text" @click="action(restartLogs)">从头读取日志</v-btn><small v-if="entries.length">第 {{entries[0].sequence}}–{{entries[entries.length-1].sequence}} 条 · 最多显示最近 500 条</small></div>
    <details v-if="run" class="run-record" open><summary>本次运行记录</summary>
      <div class="record-grid">
        <div><small>画布修订</small><strong>{{ run.snapshot ? (run as any).canvasRevision ?? "—" : "未冻结" }}</strong></div>
        <div><small>续跑自</small><strong>{{ run.resumedFromRunId || "—" }}</strong></div>
        <div v-if="overview"><small>原记录中的文件</small><strong>{{ overview.files }} 项 · {{ overview.digests }} 项有指纹</strong></div>
      </div>
      <div v-if="threadBindings.length" class="record-block">
        <small>使用的会话</small>
        <ul><li v-for="row in threadBindings" :key="row.nodeId + row.threadId"><span>{{ row.title }}</span><code>{{ row.agentAdapter }}</code><code>{{ row.threadId }}</code></li></ul>
      </div>
      <div v-else class="record-block"><small>使用的会话</small><p class="record-empty">这一版图没有绑定 Agent 会话。</p></div>
      <div v-if="graphChanges.length" class="record-block">
        <small>与上一版的差异（{{ graphChanges.length }} 处）</small>
        <ul><li v-for="row in graphChanges" :key="row.id"><b>{{ row.change === 'added' ? '新增' : row.change === 'removed' ? '删除' : '修改' }}</b><span>{{ row.title || row.id }}</span><em v-if="row.fields">（{{ row.fields.join('、') }}）</em></li></ul>
      </div>
      <div v-else-if="previousRun" class="record-block"><small>与上一版的差异</small><p class="record-empty">两张图没有节点级差异。</p></div>
    </details>
    </template>
    <details class="run-history" @toggle="toggleHistory">
      <summary>运行历史</summary>
      <div v-for="row in history" :key="row.id"><button :disabled="historyPreview || busy || !!request" @click="action(()=>openRun(row.id))"><span>{{new Date(row.createdAt).toLocaleString()}}</span><strong>{{row.independentDate ? '独立运行 · ' : ''}}{{runStates?.[row.state]?.label||row.state}}</strong><small>画布修订 {{row.canvasRevision}}</small></button></div>
      <p v-if="historyLoading && !history.length" role="status">正在读取运行历史…</p>
      <p v-if="historyError" role="status">{{ historyError }} <v-btn :disabled="historyLoading" size="small" @click="loadHistory()">重试</v-btn></p>
      <v-btn v-if="historyCursor" :disabled="historyLoading" size="small" @click="loadHistory(true)">下一页</v-btn>
    </details>
  </section>
</template>
<style scoped>
.run-variables { display:grid; grid-template-columns:repeat(auto-fit,minmax(min(100%,180px),1fr)); gap:12px; border:0; padding:0; margin:0 0 16px; min-inline-size:0; }
.run-variables:has(.date-time-field) { grid-template-columns:repeat(auto-fit,minmax(min(100%,300px),1fr)); }
.run-variables legend { color:var(--rr-text); font-size:14px; font-weight:600; margin-bottom:8px; }
.run-variables label { display:flex; flex-direction:column; gap:5px; font-size:12px; min-width:0; color:var(--rr-text); overflow-wrap:anywhere; }
.run-variables input:not([type="checkbox"]), .run-variables textarea { width:100%; min-width:0; padding:7px 10px; color:var(--rr-text); background:var(--rr-surface); border:1px solid var(--rr-border); border-radius:6px; font:inherit; }
.run-variables textarea { min-height:34px; resize:vertical; }
.run-variables input[type="checkbox"] { align-self:flex-start; accent-color:var(--rr-accent); }
.run-variables:disabled { opacity:.6; }
</style>
<style scoped>.run-panel{border-top:1px solid var(--rr-border);padding:16px 24px;background:var(--rr-canvas);color:var(--rr-text)}.run-toolbar{display:flex;gap:8px;align-items:center;flex-wrap:wrap}.run-heading{display:flex;flex-direction:column;min-width:100px;gap:4px}.run-heading>small{color:var(--rr-muted-soft);font-size:10px;letter-spacing:2px}.run-heading>strong{font-size:13px;font-weight:550}.run-toolbar>label{font-size:12px;color:var(--rr-muted);margin:0 8px}.run-toolbar input{width:52px;margin-left:8px;border:1px solid var(--rr-border);border-radius:5px;padding:6px;color:inherit;background:var(--rr-input)}.run-results{max-height:280px;overflow:auto;margin-top:14px}.run-results>article{padding:10px 0;border-bottom:1px solid var(--rr-border-soft)}.attempt-main{display:flex;gap:12px;align-items:center;flex-wrap:wrap}.attempt-main>span{max-width:260px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:13px}.attempt-main>strong{font-size:11px;font-weight:500;border:1px solid var(--rr-border);padding:2px 8px;border-radius:20px;color:var(--rr-muted)}.attempt-main a{font-size:12px;color:var(--rr-accent-text);text-decoration:none;border-bottom:1px solid var(--rr-accent-border)}.attempt-main small,.attempt-reason{color:var(--rr-muted);font-size:11px}.attempt-reason{display:block;margin:7px 24px}.status-dot{width:7px;height:7px;background:var(--rr-muted-faint);border-radius:50%;flex-shrink:0}.status-dot.succeeded{background:var(--rr-success-text)}.status-dot.failed{background:var(--rr-error-text)}.status-dot.waiting_human,.status-dot.waiting_approval,.status-dot.waiting_agent{background:var(--rr-warning-text)}.run-heading .succeeded{color:var(--rr-success-text)}.run-heading .failed{color:var(--rr-error-text)}.run-log{max-height:200px;overflow:auto;background:var(--rr-subtle);padding:14px;white-space:pre-wrap;font:11px/1.8 ui-monospace,monospace;margin-top:14px;border:1px solid var(--rr-border-soft);border-radius:6px}.human-evidence{display:flex;gap:12px;max-width:760px;margin-top:16px}.human-evidence>:first-child{max-width:220px}.run-history{margin-top:18px;font-size:12px;color:var(--rr-muted);}.run-history summary{cursor:pointer}.run-history>div{border-bottom:1px solid var(--rr-border-soft)}.run-history button{display:flex;gap:24px;align-items:center;width:100%;padding:12px 0;text-align:left}.run-history strong{font-weight:500}.run-history small{margin-left:auto;color:var(--rr-muted-faint)}.run-reason,.pending-request{font-size:12px;color:var(--rr-warning-text);margin:10px 0;white-space:pre-wrap}.log-controls{margin-top:6px}.log-controls small{color:var(--rr-muted-faint);font-size:11px}
.log-filters{display:flex;gap:6px;align-items:center;margin-top:12px;font-size:12px;color:var(--rr-muted)}
.log-filters button{padding:3px 10px;border:1px solid var(--rr-border);border-radius:999px;color:var(--rr-muted)}
.log-filters button.active{background:var(--rr-accent-surface);border-color:var(--rr-accent-border);color:var(--rr-text)}
.log-filters small{margin-left:auto;color:var(--rr-muted-faint)}
.run-log>div{display:flex;gap:8px;align-items:baseline}
.run-log>div.log-status .log-text{color:var(--rr-text)}
.run-log>div.log-error .log-text{color:var(--rr-error-text)}
.log-jump,.log-seq{flex-shrink:0;min-width:34px;font:inherit;color:var(--rr-muted-faint);text-align:right}
.log-jump{border:0;background:none;cursor:pointer;text-decoration:underline dotted}
.log-jump:is(:hover,:focus-visible){color:var(--rr-accent-text)}
.log-text{flex:1;min-width:0;overflow-wrap:anywhere}
.run-record{margin-top:16px;font-size:12px;color:var(--rr-muted)}
.run-record summary{cursor:pointer}
.record-grid{display:flex;flex-wrap:wrap;gap:18px;margin:10px 0}
.record-grid>div{display:flex;flex-direction:column;gap:2px}
.record-grid small{color:var(--rr-muted-faint);font-size:11px}
.record-grid strong{font-size:12px;color:var(--rr-text);font-weight:500}
.record-grid strong.ok{color:var(--rr-success-text)}
.record-grid strong.bad{color:var(--rr-error-text)}
.record-block{margin:10px 0}
.record-block>small{display:block;color:var(--rr-muted-faint);font-size:11px;margin-bottom:4px}
.record-block ul{list-style:none;margin:0;padding:0}
.record-block li{display:flex;gap:10px;align-items:baseline;padding:3px 0;border-bottom:1px solid var(--rr-border-faint)}
.record-block li span{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.record-block code{color:var(--rr-accent-text);font:11px ui-monospace,monospace}
.record-block em{color:var(--rr-muted-faint);font-style:normal}
.record-block b{flex-shrink:0;min-width:34px;font-weight:500;color:var(--rr-warning-text)}
.record-empty{margin:0;color:var(--rr-muted-faint)}button:focus-visible{outline:2px solid var(--rr-accent);outline-offset:3px}@media(max-width:800px){.human-evidence{flex-direction:column}.human-evidence>:first-child{max-width:none}}</style>

<style scoped>
.node-run-controls { display:flex; flex-wrap:wrap; align-items:center; justify-content:flex-end; gap:8px; color:var(--rr-muted); font-size:12px; }
.node-run-status { max-width:100%; overflow-wrap:anywhere; }
.node-run-status-succeeded { color:var(--rr-success-text); }
.node-run-status-failed { color:var(--rr-error-text); }
.run-submit-progress { flex:1 0 100%; display:block; width:100%; height:4px; accent-color:var(--rr-accent); }
.run-submit-banner { display:grid; gap:6px; padding-block:6px; font-size:12px; color:var(--rr-muted); }
.node-run-check { color:var(--rr-text); padding:4px 8px; border-radius:6px; background:var(--rr-surface); }
.node-run-alert { width:20px; height:20px; padding:0; border-radius:50%; cursor:pointer; border:1px solid var(--rr-error-border); background:var(--rr-error-surface); color:var(--rr-error-text); font:600 12px/1 ui-sans-serif,system-ui; }
.node-run-alert:hover, .node-run-alert:focus-visible { background:color-mix(in srgb, var(--rr-error-text) 30%, transparent); outline:none; }
</style>
