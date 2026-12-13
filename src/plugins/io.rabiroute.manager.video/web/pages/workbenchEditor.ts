// Presentation geometry and form metadata. Persistence and DAG rules stay with the original owner.
import { validateGraph, resolveLinkedText, isCliNode, producesWorkbenchText, includesAgentReplyArtifact, projectResourceRefs, collectsCommandArtifacts,
  AGENT_REPLY_ARTIFACT_KEY, AGENT_REPLY_FILENAME } from "../../workbenchGraph.mjs";
import type { NodeLayout } from "./useVideoCanvas";
import type { CanvasOutput } from "./workbenchCanvasOutputs";
export { canvasGraphThumbnail, wirePath } from "../../workbenchThumbnail.mjs";
export { isCliNode, producesWorkbenchText };
export type Point = { x:number; y:number };
export type TextPreview = { attemptId:string; text:string; manual?:boolean };
export type FlowNode = { id:string; kind:string; title?:string; enabled?:boolean; gate?:boolean; optional?:boolean; config:Record<string,any>; textPreview?:TextPreview; layout?:NodeLayout; inputs?:any[]; requirements?:any[]; [key:string]:unknown };
/** Canvas cards may keep a display ID distinct from the workflow node ID. */
export function scopedRunNodeIds(nodes: readonly FlowNode[], ids: readonly string[]) {
  const selected = new Set(ids);
  return nodes.filter(node => (!node.config.legacyCardId || node.kind === "generate")
    && (selected.has(node.id) || selected.has(node.config.legacyCardId))).map(node => node.id);
}
export type FlowEdge = { id:string; from:string; to:string; fromPort:string; toPort:string; condition:string; allowSkip?:boolean; maxRounds?:number; waitForItems?:number };
export type FlowGroup = { id:string; name?:string; nodeIds:string[]; kind?:string; [key:string]:unknown };
export type FlowGraph = { nodes:FlowNode[]; edges:FlowEdge[]; groups:FlowGroup[] };
export type MediaLink = { from: string; to: string; parameter?: string };
export type WorkflowInputLink = MediaLink & { sourceTitle: string; artifactKeys: string[] };
export type CanvasVariable = { name: string; type: "string" | "number" | "boolean" | "date" | "datetime"; value: string | number | boolean; utcOffset?: string };
export type WorkbenchCanvas = { mediaLinks?: MediaLink[]; outputs?: CanvasOutput[]; version:number; id:string; name:string; revision:number; workspaceBindingKey:string; variables:unknown[]; graph:FlowGraph; view?: { scale:number; x:number; y:number }; [key:string]:unknown };
export type WorkbenchDefinition = { capabilities:Record<string,WorkbenchCapability>; edgeConditions:string[]; nodeStates:Record<string,{label:string; terminal?:boolean}>; runStates?:Record<string,{label:string; terminal?:boolean}>; [key:string]:unknown };
export function nodeConfigFields(definition: WorkbenchDefinition | undefined, kind: string): ConfigField[] {
  const defined = definition?.capabilities?.[kind]?.fields;
  return Array.isArray(defined) && defined.length ? defined : (configFields[kind] ?? []);
}
export type WorkbenchRunReceipt = {
  id: string;
  projectId: string;
  canvasId: string;
  state?: string;
  canvasRevision?: number;
  instances?: WorkbenchInstance[];
  attempts: Record<string, { id?:string; nodeId:string; state?:string; reason?:string; startedAt?:string; finishedAt?:string;
    artifacts?: { artifactId: string; key: string; path: string }[];
    validation?: { key: string; passed: boolean }[];
  }>;
};
export type WorkbenchRunActivity = {
  runId: string;
  projectId: string;
  canvasId: string;
  attemptStates: Record<string, string>;
  attemptTimes?: Record<string, WorkbenchAttemptTime>;
  createdAt?: string;
  updatedAt?: string;
  /** Latest output line of each unfinished node. */
  attemptOutputs?: Record<string, { at: string; stream: string; text: string }>;
  attemptProgress?: Record<string, WorkbenchAttemptProgress>;
  attemptReasons?: Record<string, string>;
  attemptReused?: Record<string, true>;
  canvasRevision?: number;
  state?: string;
  instances?: WorkbenchInstance[];
  itemLists?: Record<string, { expanded: boolean; reason?: string }>;
};
export type WorkbenchInstance = {
  id: string;
  nodeId: string;
  instanceKey?: string;
  index?: number;
  state: string;
  reason?: string;
  outputText?: string;
  mediaPath?: string;
  artifacts?: {artifactId: string; path: string}[];
  maxRounds?: number;
  repairFeedback?: {round: number; error: string};
};
export type WorkbenchAttemptTime = { startedAt: string; finishedAt?: string; lastActivityAt?: string };
export type WorkbenchAttemptProgress = { current: number; total?: number; unit?: string; label?: string; at?: string };

export function workbenchRunDuration(time: WorkbenchAttemptTime | undefined, live: boolean, now: number) {
  if (!time) return;
  const start = Date.parse(time.startedAt);
  if (!Number.isFinite(start)) return;
  const elapsed = time.finishedAt ? Date.parse(time.finishedAt) - start : live ? Math.max(0, now - start) : NaN;
  if (!Number.isFinite(elapsed) || elapsed < 0) return;
  if (elapsed < 1000) return live ? "0秒" : `${elapsed}ms`;
  const seconds = Math.floor(elapsed / 1000);
  const minutes = Math.floor(seconds / 60);
  if (minutes >= 60) return `${Math.floor(minutes / 60)}时${String(minutes % 60).padStart(2, "0")}分`;
  return minutes ? `${minutes}分${String(seconds % 60).padStart(2, "0")}秒` : `${seconds}秒`;
}

export type WorkbenchArtifactReference = { key: string; path: string } &
  ({ artifactId: string; existingNodeId?: never } | { existingNodeId: string; artifactId?: never });

export function workflowArtifactLink(runId: string, artifact: WorkbenchArtifactReference) {
  const runRoute = `/v2/runs/${encodeURIComponent(runId)}`;
  const name = artifact.path.split("/").at(-1) || artifact.key;
  if (artifact.artifactId === undefined) return {
    id: `${runId}:${artifact.existingNodeId}:${artifact.key}`,
    name,
    path: artifact.path,
    key: artifact.key,
    sourceRunId: runId,
    href: `/api/workbench${runRoute}/existing-audio?${new URLSearchParams({ node: artifact.existingNodeId, output: artifact.key })}`,
    existing: true,
  };
  const query = `?artifact=${encodeURIComponent(artifact.artifactId)}`;
  return {
    id: artifact.artifactId,
    name,
    path: artifact.path,
    key: artifact.key,
    sourceRunId: runId,
    href: `/api/video${runRoute}/artifacts${query}`,
    ...(artifact.key === AGENT_REPLY_ARTIFACT_KEY && name === AGENT_REPLY_FILENAME ? {} : { textRoute: `${runRoute}/artifact-text${query}` }),
  };
}

export function workflowRunArtifacts(
  receipt: WorkbenchRunReceipt,
  scope: { runId: string; projectId: string; canvasId: string; nodeId: string }
) {
  if (receipt.id !== scope.runId || receipt.projectId !== scope.projectId || receipt.canvasId !== scope.canvasId) return [];
  const attempt = receipt.attempts[scope.nodeId];
  if (attempt?.nodeId !== scope.nodeId) return [];
  const unverified = new Set(attempt.validation?.filter(result => result.passed === false).map(result => result.key));
  return (attempt.artifacts ?? []).filter(artifact => !unverified.has(artifact.key)).map(artifact => workflowArtifactLink(receipt.id, artifact));
}

export function initialFlowNodeConfig(kind: string): Record<string, unknown> {
  switch (kind) {
    case "resource": return { paths: [] };
    case "command": return { toolKey: "", argv: [] };
    case "agent": return { textPrompt: "", textOutput: true };
    case "web-search": return { query: "" };
    case "generate": return { command: {} };
    case "asset": return { mediaKind: "text", ref: { root: "canvas", path: "" } };
    default: return {};
  }
}
export type CanvasPreview = { kind?: "image" | "video"; assetId?: string; jobId?: string };
export type CanvasCover = { kind: "image" | "video"; url: string };
export type CanvasSummary = { id: string; name: string; revision: number; nodeCount: number; preview?: CanvasPreview };

export const NODE_WIDTH=320, NODE_HEIGHT=144, LIST_LIMIT=300;
export const linkedText: (cards: readonly { id:string; kind:string; text:string; generated?:boolean }[], links: readonly MediaLink[], target:string) => string = resolveLinkedText;
export function workflowInputLinks(nodes: readonly FlowNode[]) {
  const nodesById = new Map(nodes.map(node => [node.id, node]));
  const linksByTarget = new Map<string, WorkflowInputLink[]>();
  for (const target of nodes) {
    const keysBySource = new Map<string, Set<string>>();
    for (const input of target.inputs ?? []) {
      const sourceId = input?.producerNodeId;
      if (sourceId === target.id || !nodesById.has(sourceId) || typeof input.artifactKey !== "string") continue;
      const keys = keysBySource.get(sourceId) ?? new Set<string>();
      keys.add(input.artifactKey);
      keysBySource.set(sourceId, keys);
    }
    if (!keysBySource.size) continue;
    linksByTarget.set(target.id, Array.from(keysBySource, ([from, keys]) => ({
      from,
      to: target.id,
      sourceTitle: nodesById.get(from)?.title || "上游节点",
      artifactKeys: [...keys]
    })));
  }
  return linksByTarget;
}
export function workflowArtifactKeys(node?: FlowNode, observed: readonly { key?: string }[] = []): string[] {
  if (node?.kind === "resource") return projectResourceRefs(node).map(ref => ref.key);
  if (node?.kind === "asset" && !node.config.legacyCardId && typeof node.config.ref?.path === "string" && node.config.ref.path) {
    const key = node.config.artifactKey ?? "asset";
    return [typeof key === "string" && key ? key : "asset"];
  }
  const declared = (node?.requirements ?? []).map(item => item?.key).filter((key): key is string => typeof key === "string" && key.length > 0);
  if (collectsCommandArtifacts(node)) for (const item of observed) {
    if (item.key?.startsWith("auto-file/")) declared.push(item.key);
  }
  return [...new Set(includesAgentReplyArtifact(node) ? [...declared, AGENT_REPLY_ARTIFACT_KEY] : declared)];
}
export function workflowArtifactPath(node: FlowNode | undefined, key: string): string | undefined {
  if (node?.kind === "resource") return projectResourceRefs(node).find(ref => ref.key === key)?.path;
  if (node?.kind === "asset" && !node.config.legacyCardId && workflowArtifactKeys(node).includes(key)) return node.config.ref?.path;
  if (key === AGENT_REPLY_ARTIFACT_KEY && includesAgentReplyArtifact(node)) return AGENT_REPLY_FILENAME;
  return node?.requirements?.find(item => item?.key === key)?.path;
}
/** Edge kinds stay three in storage; the canvas only offers one in port and one out port. */
export type EdgeKind = "step" | "input" | "content";
/**
 * What a drop onto a card should create, judged from the source's own results
 * rather than from the port the user picked. A source with declared artifacts
 * carries material; anything else is execution order.
 */
export function resolveEdgeKind(input: {
  from: string;
  to: string;
  sourceNode?: FlowNode;
  targetNode?: FlowNode;
  sourceArtifacts?: readonly { key?: string }[];
  textSourceIds?: readonly string[];
  mediaIds?: readonly string[];
}): EdgeKind | undefined {
  if (input.from === input.to) return undefined;
  const textSources = new Set(input.textSourceIds ?? []);
  const mediaTargets = new Set(input.mediaIds ?? []);
  if (input.targetNode?.kind === "web-search") {
    if (textSources.has(input.from) || producesWorkbenchText(input.sourceNode)) return "content";
    return input.sourceNode && !mediaTargets.has(input.from) ? "step" : undefined;
  }
  if (textSources.has(input.from) && mediaTargets.has(input.to)) return "content";
  if (input.sourceNode && input.targetNode && workflowArtifactKeys(input.sourceNode, input.sourceArtifacts).length) return "input";
  if (input.targetNode?.config.textOutput === true && (mediaTargets.has(input.from) || producesWorkbenchText(input.sourceNode))) return "content";
  if (!input.sourceNode || !input.targetNode) return undefined;
  return "step";
}
export function connectWorkflowInput(graph: FlowGraph, definition: WorkbenchDefinition, from: string, to: string, artifactKey: string, observed?: readonly { key?: string }[]) {
  const source = graph.nodes.find(node => node.id === from);
  const target = graph.nodes.find(node => node.id === to);
  if (!target || !workflowArtifactKeys(source, observed).includes(artifactKey)) throw new Error("找不到要连接的节点或产物。");
  if (target.inputs?.some(input => input.producerNodeId === from && input.artifactKey === artifactKey)) return graph;
  const changed = { ...target, inputs: [...(target.inputs ?? []), { producerNodeId: from, artifactKey }] };
  const connected = { ...graph, nodes: graph.nodes.map(node => node.id === to ? changed : node) };
  validateGraph(connected, definition);
  return connected;
}
export function rebaseWorkflowInputs<T>(draft: T[], before: T[], after: T[]) {
  const identity = (input: T) => JSON.stringify(input);
  const oldKeys = new Set(before.map(identity));
  const newKeys = new Set(after.map(identity));
  const retained = draft.filter(input => !oldKeys.has(identity(input)) || newKeys.has(identity(input)));
  const retainedKeys = new Set(retained.map(identity));
  return [...retained, ...after.filter(input => !oldKeys.has(identity(input)) && !retainedKeys.has(identity(input)))];
}
export function connectGraph(graph:FlowGraph,definition:WorkbenchDefinition,edge:FlowEdge) {
  if(graph.edges.some(row=>row.from===edge.from&&row.to===edge.to&&row.fromPort===edge.fromPort&&row.toPort===edge.toPort))throw new Error("这两个端口已经连接。");
  validateGraph({...graph,edges:[...graph.edges,edge]},definition);
  return edge;
}
export function stageLayout(graph:FlowGraph,definition:WorkbenchDefinition,columns=3) {
  const {order}=validateGraph(graph,definition),rank=new Map<string,number>(order.map((id:string,index:number)=>[id,index]));
  const assigned=new Set<string>(),positions:Record<string,Point>=Object.create(null);let top=80;
  const stages=[...graph.groups,{id:"ungrouped",nodeIds:graph.nodes.map(node=>node.id)}];
  for(const stage of stages){
    const ids=[...new Set(stage.nodeIds)].filter(id=>rank.has(id)&&!assigned.has(id)).sort((a,b)=>rank.get(a)!-rank.get(b)!);
    ids.forEach((id,index)=>{assigned.add(id);positions[id]={x:64+(index%columns)*(NODE_WIDTH+88),y:top+Math.floor(index/columns)*(NODE_HEIGHT+64)};});
    if(ids.length)top+=Math.ceil(ids.length/columns)*(NODE_HEIGHT+64)+100;
  }
  return positions;
}
export function groupBounds(group:FlowGroup,positions:Record<string,Point>) {
  const points=group.nodeIds.map(id=>positions[id]).filter((point):point is Point=>!!point);
  if(!points.length)return undefined;
  const x=Math.min(...points.map(p=>p.x))-28,y=Math.min(...points.map(p=>p.y))-56;
  return {x,y,width:Math.max(...points.map(p=>p.x))+NODE_WIDTH+28-x,height:Math.max(...points.map(p=>p.y))+NODE_HEIGHT+28-y};
}
export function mergePage<T extends {id:string}>(current:T[],incoming:T[],limit=LIST_LIMIT){const all=[...new Map([...current,...incoming].map(row=>[row.id,row])).values()];return {rows:all.slice(-limit),removed:Math.max(0,all.length-limit)};}
export function visibleList(length:number,scrollTop:number,height:number,rowHeight=80){const offset=Math.max(0,Math.min(scrollTop,Math.max(0,length*rowHeight-height))),start=Math.max(0,Math.floor(offset/rowHeight)-3),end=Math.min(length,Math.ceil((offset+height)/rowHeight)+3);return {start,end,top:start*rowHeight,bottom:Math.max(0,(length-end)*rowHeight)};}
export type ConfigField={path:string;label:string;type?:"number"|"boolean"|"lines"|"textarea"|"select";options?:string[]};
export type WorkbenchCapability = { label:string; ports:{in:string[];out:string[]}; icon?:string; group?:string; executable?:boolean; fields?:ConfigField[]; executionModes?: Record<string, { label: string }> };
const roots=["canvas","materials","output","runtime"];
// 兜底字段表：节点定义里声明了 fields 就以定义为准，新增参数不必再改前端。
export const configFields:Record<string,ConfigField[]>={
  command:[{path:"toolKey",label:"命令工具"},{path:"argv",label:"命令参数（每行一项）",type:"lines"},{path:"timeoutMs",label:"超时（毫秒）",type:"number"},{path:"validationOnly",label:"仅校验输入",type:"boolean"},{path:"approval",label:"需人工确认后才继续",type:"boolean"}],
  agent:[{path:"multiTurn",label:"多轮迭代（带上此前对话）",type:"boolean"},{path:"agentBindingKey",label:"Agent 绑定"},{path:"target.agentAdapter",label:"目标适配器"},{path:"target.threadId",label:"目标对话"},{path:"source.sourceAgentType",label:"发起适配器"},{path:"source.sourceThreadId",label:"发起对话"},{path:"briefRef.root",label:"任务书位置",type:"select",options:roots},{path:"briefRef.path",label:"任务书相对路径"},{path:"independentFromNodeId",label:"独立核验的原作者节点"},{path:"independentFromNodeIds",label:"独立核验的原作者节点（每行一个，可多个）",type:"lines"},{path:"contextProjection.ref.root",label:"结构化上下文位置",type:"select",options:roots},{path:"contextProjection.ref.path",label:"结构化上下文相对路径"},{path:"contextProjection.list",label:"上下文列表字段"},{path:"contextProjection.fields",label:"传递字段（每行一项）",type:"lines"}],
  asset:[{path:"mediaKind",label:"材料类型",type:"select",options:["text","image","video","audio"]},{path:"ref.root",label:"材料位置",type:"select",options:roots},{path:"ref.path",label:"材料相对路径"},{path:"artifactKey",label:"产物名称"}],
  human:[{path:"instructions",label:"检查内容",type:"textarea"}],
  generate:[{path:"command.model",label:"模型"},{path:"command.prompt",label:"生成提示词",type:"textarea"},{path:"command.width",label:"宽度",type:"number"},{path:"command.height",label:"高度",type:"number"},{path:"command.frames",label:"帧数",type:"number"},{path:"command.seed",label:"种子",type:"number"},{path:"deviceId",label:"生成设备"}]
};
export function configValue(config:Record<string,any>,path:string):any{return path.split(".").reduce((value,key)=>value&&typeof value==="object"?value[key]:undefined,config);}
export function changeConfig(config:Record<string,any>,field:ConfigField,value:string|boolean){
  const result=JSON.parse(JSON.stringify(config)),parts=field.path.split(".");let target=result;
  for(const key of parts.slice(0,-1)){if(!target[key]||typeof target[key]!=="object"||Array.isArray(target[key]))target[key]={};target=target[key];}
  const key=parts.at(-1)!;
  if(field.type==="number"){if(value==="")delete target[key];else {const number=Number(value);if(!Number.isFinite(number))throw new Error(`${field.label}需要数字。`);target[key]=number;}}
  else target[key]=field.type==="lines"?(value===""?[]:String(value).split("\n")):value;
  return result;
}
