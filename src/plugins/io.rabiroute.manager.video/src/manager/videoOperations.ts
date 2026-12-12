import { once } from "node:events";
import type { IncomingMessage } from "node:http";
import type { createVideoRuntime, VideoRequestAccess } from "./videoRuntime.js";
import { ApiContractError } from "@rabiroute/host-api/manager/apiOperationContract";
import type { ApiHttpProxyDefinition, ApiOperationContract, ApiOperationDefinition, ApiOperationInput, ApiOperationResult, ApiOperationStream, ApiSchema, ApiMethod } from "@rabiroute/host-api/manager/apiOperationContract";
// @ts-ignore Native plugin discovery copy is shared with the external model API.
import { videoSubmissionInputGuide, videoSubmissionSearchTerms } from "../../contracts.mjs";

type Admission = Readonly<{ access: VideoRequestAccess; deviceId: string; modelAllowed(id: string): boolean }>;
export type VideoNativeJob = { id: string; model: string; status: string; computeOnly?: boolean; [field: string]: unknown };
export type VideoNativeService = {
  jobs: Map<string, VideoNativeJob>;
  reapCompute(access: VideoRequestAccess): Promise<void>;
  snapshot(): { jobs: unknown[]; [field: string]: unknown };
  snapshotFor(deviceId: string, access: VideoRequestAccess): Promise<unknown>;
  startRemote(deviceId: string, access: VideoRequestAccess): Promise<unknown>;
  stop(access: VideoRequestAccess): Promise<unknown>;
  submit(body: unknown, key: unknown, access: VideoRequestAccess, options: { deviceId?: string; computeOnly?: boolean }): Promise<unknown>;
  view(job: VideoNativeJob): unknown;
  removeCompute(id: string, access: VideoRequestAccess): Promise<unknown>;
  cancel(id: string, access: VideoRequestAccess): Promise<unknown>;
  exclusive<T>(operation: () => T | Promise<T>, access: VideoRequestAccess): Promise<T>;
  remote: {
    json(deviceId: string, path: string, init: RequestInit, access: VideoRequestAccess): Promise<unknown>;
    inspect(deviceId: string, kind: string, file: string, access: VideoRequestAccess): Promise<unknown>;
  };
};
type VideoNativeAssets = { upload(request: IncomingMessage, kind: string | null, access: VideoRequestAccess, inspect?: (kind: string, file: string, access: VideoRequestAccess) => Promise<unknown>): Promise<unknown> };
export type VideoMediaContent = Readonly<{ status: number; headers: Readonly<Record<string, string>>; frames: AsyncIterable<Uint8Array>; cancel(): Promise<void> }>;
export type VideoOperationsOwner = {
  prepare(request: IncomingMessage, url: URL, model?: boolean): Admission;
  result(saved: Admission, method: string, operation: () => unknown | Promise<unknown>, status?: number, headers?: Readonly<Record<string, string>>): Promise<ApiOperationResult>;
  error(cause: unknown, access?: VideoRequestAccess, method?: string): ApiOperationResult;
  readModelBody(request: IncomingMessage, access: VideoRequestAccess): Promise<unknown>;
  computeStatus(allowed: Admission["modelAllowed"]): unknown;
  filterModels(snapshot: unknown, allowed: Admission["modelAllowed"]): unknown;
  startLocal(access: VideoRequestAccess): Promise<unknown>;
  submit(input: unknown, key: string | string[] | undefined, access: VideoRequestAccess, options: { deviceId?: string; computeOnly?: boolean; modelAllowed?: Admission["modelAllowed"] }): Promise<unknown>;
  installRuntime(access: VideoRequestAccess): Promise<unknown>;
  remoteModel(saved: Admission, path: string, method: string, body: unknown, signal?: AbortSignal): Promise<unknown>;
  unmatchedModel(): never;
  job(id: string, compute?: boolean): VideoNativeJob;
  removeComputeAsset(id: string, access: VideoRequestAccess): Promise<unknown>;
  assetContent(id: string, request: IncomingMessage, access: VideoRequestAccess, signal?: AbortSignal, metadata?: boolean): Promise<VideoMediaContent | { metadata: unknown }>;
  jobContent(id: string, kind: string, compute: boolean, request: IncomingMessage, access: VideoRequestAccess, signal?: AbortSignal): Promise<VideoMediaContent>;
};
export type VideoOperationsContext = {
  contracts: Readonly<{ requests: Readonly<Record<string, ApiSchema>>; responses: Readonly<Record<string, ApiSchema>>; validators: ApiOperationContract["validators"] }>;
  owner: VideoOperationsOwner;
  runtime: ReturnType<typeof createVideoRuntime>;
  catalog: { models: readonly { id: string; mode?: string; [field: string]: unknown }[]; states: Record<string, { terminal: boolean; [field: string]: unknown }> };
  service: VideoNativeService;
  models: {
    snapshot(access: VideoRequestAccess): Promise<unknown>;
    downloadPlan(ids: undefined, access: VideoRequestAccess): Promise<unknown>;
    initializeModels(body: unknown, access: VideoRequestAccess): Promise<unknown>;
    directories(): unknown;
    configure(body: unknown, access: VideoRequestAccess): Promise<unknown>;
    download(modelId: string, access: VideoRequestAccess): unknown | Promise<unknown>;
  };
  assets: VideoNativeAssets; computeAssets: VideoNativeAssets;
  projects: { recordIssues?: readonly unknown[]; definition?: unknown; list(access: VideoRequestAccess, timing?: ReadTiming): Promise<unknown[]>; create(body: unknown, access: VideoRequestAccess): Promise<unknown>; read(id: string, access: VideoRequestAccess): Promise<unknown>; save(id: string, body: unknown, access: VideoRequestAccess): Promise<{ revision: number }>;
    readProject(id: string, access: VideoRequestAccess): Promise<unknown>; createProjectV2(body: unknown, access: VideoRequestAccess): Promise<unknown>; saveProject(id: string, body: unknown, access: VideoRequestAccess): Promise<unknown>;
    listProjectResources(id: string, relative: string, access: VideoRequestAccess, checkEmpty?: boolean): Promise<unknown>;
    projectResourceContent(id: string, relative: string, request: IncomingMessage, access: VideoRequestAccess, signal: AbortSignal): Promise<VideoMediaContent>;
    uploadProjectResource(id: string, name: string | null, relative: string, request: IncomingMessage, access: VideoRequestAccess, signal: AbortSignal): Promise<unknown>;
    readCanvas(project: string, canvas: string, access: VideoRequestAccess): Promise<unknown>; saveCanvas(project: string, canvas: string, body: unknown, access: VideoRequestAccess, collaborative?: boolean): Promise<unknown>;
    readCanvasThumbnail(project: string, canvas: string, revision: string, access: VideoRequestAccess): Promise<unknown>;
    listCanvases(project: string, query: unknown, access: VideoRequestAccess, timing?: ReadTiming): Promise<unknown>; createCanvas(project: string, body: unknown, access: VideoRequestAccess): Promise<unknown>;
    copyCanvas(project: string, body: unknown, access: VideoRequestAccess): Promise<unknown>; migrateProject(project: string, body: unknown, access: VideoRequestAccess): Promise<unknown>;
    importCanvas(project: string, body: unknown, access: VideoRequestAccess): Promise<unknown>;
    exportCanvas(project:string,canvas:string,format:string|null,access:VideoRequestAccess):Promise<unknown>;
    rebuildCanvasIndex(project: string, access: VideoRequestAccess): Promise<unknown>;
    readMediaEditor(project: string, canvas: string, access: VideoRequestAccess): Promise<unknown>; saveMediaEditor(project: string, canvas: string, body: unknown, access: VideoRequestAccess): Promise<unknown>;
  };
  events: { compute(access: VideoRequestAccess): ApiOperationStream; job(service: VideoNativeService, job: VideoNativeJob, access: VideoRequestAccess): ApiOperationStream };
  runs: {readTextPreviews(project:string,canvas:string):{texts:Record<string,string>};listCli(refresh?:boolean, sharing?: VideoRequestAccess["modelSharing"], signal?: AbortSignal):Promise<unknown>;listSearchServices(access: VideoRequestAccess):Promise<unknown>;generateCliText(body: unknown, access: VideoRequestAccess, signal?: AbortSignal): Promise<unknown>;readTrigger(project:string,canvas:string,id:string):Promise<unknown>; trigger(project:string,canvas:string,body:unknown,access:VideoRequestAccess):Promise<unknown>; start(project:string,canvas:string,body:unknown,access:VideoRequestAccess):Promise<unknown>; list(project:string,canvas:string,query:unknown):Promise<unknown>; read(id:string):Promise<unknown>; refresh(id:string,access:VideoRequestAccess):Promise<unknown>; logs(id:string,after:number,limit:number):Promise<unknown>; cancel(id:string,access:VideoRequestAccess):Promise<unknown>; completeHuman(id:string,body:unknown,access:VideoRequestAccess):Promise<unknown>;artifactContent(id:string,artifactId:string,request:IncomingMessage,access:VideoRequestAccess,signal?:AbortSignal):Promise<VideoMediaContent>
    progress(id: string): Promise<unknown>;
    listArtifacts(runId: string, access: VideoRequestAccess, signal?: AbortSignal): Promise<unknown>;
    outputArtifactContent(runId: string, artifactId: string, request: IncomingMessage, access: VideoRequestAccess, signal?: AbortSignal): Promise<VideoMediaContent>;
    listArtifacts(runId: string, access: VideoRequestAccess, signal?: AbortSignal): Promise<unknown>;
    canvasActivity(project:string,canvas:string,access:VideoRequestAccess):Promise<unknown>;
    readArtifactText(id:string,artifactId:string,access: VideoRequestAccess):Promise<unknown>;
    saveArtifactText(id:string,artifactId:string,body:unknown,access: VideoRequestAccess):Promise<unknown>;
    nodeTextVersions(project:string,canvas:string,query:Record<string,string>,access:VideoRequestAccess,signal?:AbortSignal):Promise<unknown>;
    existingAudioContent(id:string,nodeId:string,key:string,request:IncomingMessage,access:VideoRequestAccess,signal?:AbortSignal):Promise<VideoMediaContent>;
    cliRunResults(id:string,access:VideoRequestAccess,signal?:AbortSignal):Promise<unknown>;
    cliResultContent(id:string,nodeId:string,request:IncomingMessage,access:VideoRequestAccess,signal?:AbortSignal):Promise<VideoMediaContent>;
    nodeResultContent(id:string,nodeId:string,request:IncomingMessage,access:VideoRequestAccess,signal?:AbortSignal):Promise<VideoMediaContent>;
  };
};
type ReadTiming = (stage: string, durationMs: number) => void;
type Options = { body?: ApiOperationContract["request"]["body"]; query?: ApiSchema; status?: number; deadlineMs?: number; model?: boolean; compute?: boolean; noStore?: boolean; media?: boolean; assetMetadata?: boolean; rawRemainder?: string; listTiming?: boolean; workbenchPath?: string; workbenchOnly?: boolean };
const root = "/api/video", workbenchRoot = "/api/workbench", empty = { type: "object", additionalProperties: false }, ignored = { type: "object", additionalProperties: true };
const json = (maxBytes: number, schema: ApiSchema) => ({ kind: "json" as const, maxBytes, schema, emptyValue: {}, allowAnyContentType: true });
const nativeResult = { description: "Original native VideoService/Models/Projects result; provider/model/job fields remain owned and validated by the native services." };
const workbenchName = (name: string) => name === "projects.list" ? "workbench.projects-list" : name;
const isWorkbench = (name: string) => name === "projects.list" || name.startsWith("workbench.");
const runId = (input: Pick<ApiOperationInput, "path">) => input.path.runId ?? input.path.mediaId;
const triggerId = (input: Pick<ApiOperationInput, "path">) => input.path.triggerId ?? input.path.mediaId;
function workbenchRoutePath(name: string, suffix: string, options: Options): string {
  if (options.workbenchPath) return options.workbenchPath;
  if (name === "workbench.trigger-read") return suffix.replace(":mediaId", ":triggerId");
  return suffix.replace(":mediaId", ":runId");
}
function pathSchema(suffix: string, rawRemainder?: string): ApiSchema {
  if (rawRemainder) return { ...empty, required: [rawRemainder], properties: { [rawRemainder]: { type: "string" } } };
  const names = [...suffix.matchAll(/:([A-Za-z]\w*)/g)].map(match => match[1]!);
  if (!names.length) return empty;
  return { ...empty, required: names, properties: Object.fromEntries(names.map(name =>
    [name, { type: "string", pattern: name === "modelId" ? "^[a-z0-9-]+$" : "^[a-f0-9-]{36}$" }])) };
}
function isMediaContent(value: unknown): value is VideoMediaContent {
  if (!value || typeof value !== "object") return false;
  const source = value as Partial<VideoMediaContent>;
  return Number.isInteger(source.status) && Boolean(source.headers && typeof source.headers === "object")
    && typeof source.frames?.[Symbol.asyncIterator] === "function" && typeof source.cancel === "function";
}
function assetMetadata(value: unknown): unknown {
  if (value && typeof value === "object" && "metadata" in value) return value.metadata;
  throw new Error("Native asset owner returned invalid metadata.");
}


const videoPurposes: Record<string, string> = {
  "projects.list": "查询视频项目列表",
  "projects.create": "创建视频项目",
  "project.read": "读取视频项目",
  "project.save": "保存视频项目",
  "workbench.definition": "查询工作台画布节点类型与执行方式",
  "workbench.search-services": "查询可用的联网搜索服务",
  "workbench.cli-list": "检查本机 CLI 安装及模型列表",
  "workbench.cli-text": "使用所选 CLI 模型生成文字",
  "workbench.projects-create": "创建工作台项目",
  "workbench.project-read": "读取工作台项目",
  "workbench.project-resources": "浏览工作台项目资源",
  "workbench.project-resource-content": "读取工作台项目资源",
  "workbench.project-resource-upload": "上传工作台项目资源",
  "workbench.project-save": "保存工作台项目",
  "workbench.project-migrate": "迁移工作台项目格式",
  "workbench.canvases-list": "查询项目画布列表",
  "workbench.canvas-create": "创建项目画布",
  "workbench.canvas-copy": "复制项目画布",
  "workbench.canvas-import": "导入项目画布",
  "workbench.canvas-read": "读取项目画布",
  "workbench.canvas-thumbnail": "读取画布缩略图",
  "workbench.canvas-export": "导出项目画布",
  "workbench.canvas-save": "保存项目画布",
  "workbench.canvas-edit": "协同编辑项目画布，合并独立修改",
  "workbench.media-read": "读取画布媒体编辑信息",
  "workbench.media-save": "保存画布媒体编辑信息",
  "workbench.index-rebuild": "重建项目画布索引",
  "workbench.run-create": "开始执行画布",
  "workbench.trigger": "按期次触发工作台模板",
  "workbench.trigger-read": "查询原工作台触发回执",
  "workbench.runs-list": "查询画布执行记录",
  "workbench.run-read": "读取画布执行状态",
  "workbench.run-progress": "按执行 ID 查询画布进度、剩余节点和运行中分组",
  "workbench.canvas-activity": "读取画布节点状态与产物",
  "workbench.text-previews": "读取画布生成中的文字预览",
  "workbench.run-refresh": "刷新画布任务状态",
  "workbench.run-logs": "查询画布任务日志",
  "workbench.cli-results": "查询本次运行的命令及 CLI 执行结果摘要",
  "workbench.cli-result-file": "读取命令执行结果的本地文本文件",
  "workbench.node-result-file": "读取运行归档的节点本地文本文件",
  "workbench.run-cancel": "取消画布任务",
  "workbench.run-human": "提交画布人工步骤结果",
  "workbench.artifacts-list": "列出画布本次执行的对外产物",
  "workbench.artifact-content": "下载画布本次执行的文件产物",
  "workbench.artifact-text-read": "读取画布产物正文和版本",
  "workbench.artifact-text-save": "保存画布产物正文",
  "workbench.text-versions": "读取节点正文历史版本",
  "workbench.existing-audio": "试听画布声明的现有音频",
  "compute.status": "查询视频计算节点状态",
  "compute.runtime-start": "启动视频计算环境",
  "compute.runtime-stop": "停止视频计算环境",
  "compute.assets-upload": "上传视频计算素材",
  "compute.asset-remove": "删除视频计算素材",
  "compute.job-submit": "提交视频计算任务",
  "compute.job-read": "查询视频计算任务",
  "compute.job-remove": "删除视频计算任务",
  "compute.events": "订阅视频计算节点事件",
  "compute.job-events": "订阅视频计算任务事件",
  "compute.job-image": "读取视频计算任务图片",
  "compute.job-video": "读取视频计算任务视频",
  "models.read": "查询可用视频模型",
  "models.initialization": "查询视频模型安装计划",
  "models.initialize": "安装视频模型与依赖",
  "models.settings-read": "查询视频模型存储目录",
  "models.settings-save": "配置视频模型存储目录",
  "models.runtime-install": "安装视频生成运行环境",
  "model.download": "下载指定视频模型",
  "models.remote-exchange": "访问选定视频计算节点的模型服务",
  "status": "查询视频工作站状态",
  "runtime.start": "启动视频生成服务",
  "runtime.stop": "停止视频生成服务",
  "jobs.submit": "提交视频生成任务",
  "jobs.list": "查询视频生成任务列表",
  "job.read": "查询视频生成任务状态",
  "job.cancel": "取消视频生成任务",
  "job-image": "读取生成任务图片",
  "job-video": "读取生成任务视频",
  "assets.upload": "上传图片视频音频素材",
  "asset.content": "读取已上传媒体素材"
};
function videoDiscovery(name: string, canonical = false): ApiOperationDefinition["discovery"] {
  if (canonical && name === "projects.list") return { title: "查询工作台项目列表", summary: "查询可以在工作台继续编辑和运行的项目。",
    category: { id: "workbench", title: "工作台", parentId: "runtime" }, keywords: ["工作台", "项目", "画布", "workbench projects"],
    relatedOperations: ["manager.workbench.canvases-list", "manager.workbench.projects-create"] };
  if (isWorkbench(name)) {
    if (!canonical) return { title: "旧版兼容 · " + (videoPurposes[name] ?? name), summary: "供已有调用迁移期间使用。",
      category: { id: "workbench-compatibility", title: "旧版工作台接口", parentId: "runtime" }, keywords: ["旧版兼容"],
      relatedOperations: ["manager." + workbenchName(name)] };
    if (name === "workbench.definition") return {
      title: videoPurposes[name],
      summary: "创建或编辑工作台模板画布前查看。capabilities.agent.executionModes 提供 Agent 会话、Agent CLI、API 模型直连的用途和配置示例。命令节点用于运行已绑定的工具或脚本。",
      category: { id: "workbench", title: "工作台", parentId: "runtime" },
      keywords: ["模板画布", "工作流节点", "Agent 节点", "CLI 节点", "命令节点", "文本节点", "联网搜索节点", "API 模型直连", "调研节点", "workbench definition", "canvas node types", "web search node", "agent execution modes", "cli", "api model"],
      relatedOperations: ["manager.workbench.canvas-edit", "manager.workbench.cli-list", "manager.workbench.projects-list"],
    };
    const fromRun = { field: "path.runId", operationId: "manager.workbench.run-create", resultPath: "/id" };
    const fromProject = { field: "path.projectId", operationId: "manager.workbench.projects-list", resultPath: "/projects", valuePath: "/id" };
    const inputs = name === "workbench.cli-text"
      ? [{ field: "body.provider", operationId: "manager.workbench.cli-list", resultPath: "/providers", valuePath: "/id" }]
      : name === "workbench.canvas-edit" ? [{ field: "body.base", operationId: "manager.workbench.canvas-read", resultPath: "" }]
        : name === "workbench.run-create" ? [{ field: "body.revision", operationId: "manager.workbench.canvas-read", resultPath: "/revision" }]
          : name === "workbench.run-progress" || name === "workbench.artifacts-list" ? [fromRun]
            : name === "workbench.artifact-content" ? [fromRun]
              : ["workbench.canvases-list", "workbench.project-resources"].includes(name) ? [fromProject] : [];
    const relatedOperations = name === "workbench.run-create" ? ["manager.workbench.run-progress", "manager.workbench.artifacts-list"]
      : name === "workbench.artifacts-list" ? ["manager.workbench.artifact-content", "manager.workbench.run-progress"]
        : name === "workbench.artifact-content" ? ["manager.workbench.artifacts-list"]
          : ["manager.workbench.definition", "manager.workbench.projects-list"].filter(operationId => operationId !== "manager." + name);
    const summary = name === "workbench.canvas-edit"
      ? "读取原画布后提交 base 与 edited。添加或修改节点前，调用 manager.workbench.definition 核对节点类型和执行方式。"
      : name === "workbench.cli-text"
        ? "在隔离目录中直接生成一次文字。配置画布内的 Agent CLI 时，先调用 manager.workbench.definition，再编辑画布。"
        : videoPurposes[name] + "。";
    return { title: videoPurposes[name], summary, category: { id: "workbench", title: "工作台", parentId: "runtime" },
      keywords: ["工作台", name.replace(/[.-]/g, " "), videoPurposes[name]], relatedOperations, ...(inputs.length ? { inputSources: inputs } : {}) };
  }
  const title = videoPurposes[name];
  if (!title) return undefined;
  if (name === "jobs.submit") return {
    title: "提交视频生成任务（图生视频、文生视频）",
    summary: `${videoSubmissionInputGuide} 通过 Rabi 已配置的模型提交，保留原 Idempotency-Key 和返回的任务 ID。`,
    category: { id: "video", title: "视频生成", parentId: "runtime" },
    keywords: [title, "jobs submit", "video", ...videoSubmissionSearchTerms],
    inputSources: [{ field: "body.model", operationId: "manager.video.models.read", resultPath: "/models", valuePath: "/id" }],
    relatedOperations: ["manager.video.models.read", "manager.model-services.shared.read", "manager.video.job.read", "manager.video.job-video"],
  };
  return { title, summary: title + (name === "compute.job-submit" ? "。先读取模型与素材目录，提交后保留任务 ID 和原 Idempotency-Key，通过任务状态确认结果。" : "。"),
    category: { id: "video", title: "视频生成", parentId: "runtime" }, keywords: [title, name.replace(/[.-]/g, " "), "video"],
    ...(name === "compute.job-submit" ? { inputSources: [{ field: "body.model", operationId: "manager.video.models.read", resultPath: "/models", valuePath: "/id" }], relatedOperations: ["manager.video.models.read", "manager.video.assets.upload", "manager.video.jobs.list"] }
      : name === "job.read" || name === "job.cancel" || name === "job-image" || name === "job-video" ? { inputSources: [{ field: "path.mediaId", operationId: "manager.video.jobs.list", resultPath: "/jobs", valuePath: "/id" }] }
      : name.startsWith("models.") && name !== "models.read" ? { relatedOperations: ["manager.video.models.read", "manager.video.models.initialization"] } : {}) };
}

/** Fixed Video APIs, derived once for execution and discovery. No boolean HTTP dispatcher. */
export function createVideoOperations(context: VideoOperationsContext) {
  const { owner, service, models, assets, computeAssets, projects, runs, events, contracts } = context, presentVideoError = owner.error;
  const operations: ApiOperationDefinition[] = [], proxies: ApiHttpProxyDefinition[] = [];
  const contract = (name: string, method: ApiMethod, suffix: string, options: Options = {}, canonical = false): ApiOperationContract => ({
    operationId: canonical ? "manager." + workbenchName(name) : "manager.video." + name,
    ...(!canonical && method !== "*" ? { aliases: [`video:${method}:${root}${suffix}`] } : {}),
    contractVersion: "1.0.0", method, pathTemplate: (canonical ? workbenchRoot : root) + suffix,
    exposure: "public", transport: "http", description: name === "workbench.cli-text"
      ? "Generate text using the selected installed CLI model in an isolated directory."
      : name === "workbench.canvas-edit"
        ? "Read the canvas first. For node kinds and execution modes, call manager.workbench.definition. Submit the original base and your edited copy. Independent changes merge; overlapping changes return 409 without writing."
        : name === "workbench.run-create"
          ? "Start a saved canvas revision. Select direct (independent=false) to queue behind active runs, or independent=true to run a private copy in parallel. Keep the same run UUID and body for readback and retry."
          : name === "workbench.run-progress"
            ? "Read a compact snapshot for one run ID, including unfinished node counts and the canvas groups containing running nodes."
            : name === "workbench.artifacts-list"
              ? "List the files published by the saved run snapshot. Local execution paths are only returned to verified same-machine callers."
              : canonical && name === "workbench.artifact-content"
                ? "Download the verified file identified by an artifactId returned from manager.workbench.artifacts-list."
                : canonical ? "Use the Workbench " + workbenchName(name) + " owner." : "Use the original video " + name + " owner.",
    request: { path: pathSchema(suffix, options.rawRemainder),
      ...(options.rawRemainder ? { pathRemainder: options.rawRemainder } : {}),
      query: options.query ?? { ...ignored, properties: { computeDeviceId: { type: "string", description: "Original selected peer; first query value is used, maximum 200 characters. Projects and saved outputs remain local." }, ...(name.endsWith("upload") ? { kind: { description: "Native image/video/audio selection; omitted value defaults to image. Original MIME, limits and inspection remain native." } } : {}), ...(options.assetMetadata ? { metadata: { description: "Only the first query value exactly equal to 1 selects JSON metadata; every other value keeps original media." } } : {}) } }, headers: { ...ignored, ...(name === "jobs.submit" || name === "compute.job-submit" ? { properties: { "idempotency-key": { description: "Required original 8–128 ASCII [A-Za-z0-9._:-] key. Native 400 for invalid key, 409 for same key with different normalized intent; workspace and compute scopes stay separate." } } } : {}) },
      body: options.body ?? { kind: "none", allowIgnoredBody: true }, ...(options.deadlineMs ? { deadlineMs: options.deadlineMs } : {}) },
    responses: { [String(options.status ?? 200)]: { mediaType: "application/json", schema: contracts.responses[name] ?? { description: "Native exchange metadata; raw media and selected-peer extensions retain their own wire contract." } }, default: { mediaType: "application/json", schema: { type: "object", properties: { message: { type: "string" }, error: { type: "string" }, mutation: { enum: ["not_started", "unknown"] } }, additionalProperties: true } } },
    effects: name === "workbench.cli-text" ? { mode: "model-inference", description: "Runs one text inference with the selected model. Uses a temporary isolated directory and the host process lease." }
      : { mode: method === "GET" ? options.compute ? "native-read-and-compute-retention" : "native-read" : "native-video-action", description: "Original service retains project revisions, job keys, resource ownership, read-only checks, process leases, model roots and background lifecycle." },
    recovery: name === "workbench.cli-text" ? { strategy: "no-automatic-replay", description: "Keep the original request ID. Cancellation terminates the original CLI process; its upstream inference may already have been accepted." }
      : { strategy: "inspect-original-project-job-or-model-operation", description: "Keep the original project revision, Idempotency-Key, workspace job, selected compute peer and remote receipt. Uncertain work is never automatically replayed or moved to local compute.", ...(name === "jobs.submit" || name === "compute.job-submit" ? { idempotencyHeader: "Idempotency-Key" } : {}) },
    validators: [...contracts.validators, { id: "video-native-owner", description: "Capture original request authority before body consumption; recheck in native queue/fs/process/network boundaries and before disclosure. Existing body caps and native DTO validators remain authoritative." }]
  });
  const add = (name: string, method: ApiMethod, suffix: string, invoke: (input: ApiOperationInput, saved: Admission, timing?: ReadTiming) => unknown, options: Options = {}) => {
    const run = (input: ApiOperationInput, saved: Admission) => {
      const headers: Record<string, string> | undefined = options.noStore || options.model ? { "cache-control": "no-store" } : undefined;
      return owner.result(saved, method, async () => {
        if (options.compute) await service.reapCompute(saved.access);
        if (!options.listTiming || !headers) return invoke(input, saved);
        const started = performance.now(), stages: Record<string, number> = {};
        let failed = true;
        try {
          const body = await invoke(input, saved, (stage, ms) => { stages[stage] = Math.round(ms); });
          failed = false;
          return body;
        } finally {
          stages.total = Math.round(performance.now() - started);
          headers["server-timing"] = Object.entries(stages).map(([stage, ms]) => `${stage};dur=${ms}`).join(", ");
          if (failed || stages.total >= 1000) context.runtime.reportWorkbenchRead?.(name, input.path.projectId ?? "projects", stages, failed);
        }
      }, options.status ?? 200, headers);
    };
    const register = (path: string, canonical: boolean): void => {
      operations.push({ contract: contract(name, method, path, options, canonical), discovery: videoDiscovery(name, canonical),
        prepare(input) { try { const saved = owner.prepare(input.request, input.url, options.model); return full => run(full, saved); } catch (cause) { return presentVideoError(cause, undefined, method); } },
        handler(input) { try { return run(input, owner.prepare(input.request, input.url, options.model)); } catch (cause) { return presentVideoError(cause, undefined, method); } }
      });
    };
    if (isWorkbench(name)) register(workbenchRoutePath(name, suffix, options), true);
    if (!options.workbenchOnly) register(suffix, false);
  };
  add("projects.list", "GET", "/projects", (_, saved, timing) => projects.list(saved.access, timing).then((value: unknown) => ({ projects: value, recordIssues: projects.recordIssues ?? [] })), { noStore: true, listTiming: true, workbenchPath: "/v2/projects" });
  add("projects.create", "POST", "/projects", (input, saved) => projects.create(input.body, saved.access), { body: json(4096, contracts.requests.projectCreate), noStore: true });
  add("project.read", "GET", "/projects/:mediaId", (input, saved) => projects.read(input.path.mediaId, saved.access), { noStore: true });
  add("project.save", "PUT", "/projects/:mediaId", async (input, saved) => ({ revision: (await projects.save(input.path.mediaId, input.body, saved.access)).revision }), { body: json(64 * 1024 ** 2, contracts.requests.projectSave), noStore: true });
  const workbenchBody = { body: json(64 * 1024 ** 2, ignored), noStore:true };
  add("workbench.definition", "GET", "/v2/definition", () => projects.definition, { noStore:true });
  add("workbench.search-services", "GET", "/v2/search-services", (_, saved) => runs.listSearchServices(saved.access),
    { noStore:true, workbenchOnly:true, deadlineMs:25_000 });
  add("workbench.cli-list", "GET", "/v2/cli", (input, saved) => {
    if (!context.runtime.localSettingsAllowed(input.request)) {
      throw Object.assign(new Error("Workbench CLI discovery forbidden"), { code: "VIDEO_REQUEST_FORBIDDEN" });
    }
    return runs.listCli(input.url.searchParams.get("refresh") === "1", saved.access.modelSharing, input.signal);
  }, { noStore: true, deadlineMs: 42_000 });
  add("workbench.cli-text", "POST", "/v2/cli/text", (input, saved) => runs.generateCliText(input.body, saved.access, input.signal), {
    noStore: true, deadlineMs: 125_000,
    body: { kind: "json", maxBytes: 64 * 1024, schema: { type: "object", additionalProperties: false, required: ["provider", "model", "input"],
      properties: { provider: { type: "string", pattern: "^[A-Za-z][A-Za-z0-9_.-]{0,63}$" }, model: { type: "string", minLength: 1, maxLength: 256 },
        input: { type: "string", minLength: 1, maxLength: 12_000 } } } },
  });
  add("workbench.projects-create", "POST", "/v2/projects", (input,saved) => projects.createProjectV2(input.body,saved.access), workbenchBody);
  add("workbench.project-read", "GET", "/v2/projects/:projectId", (input,saved) => projects.readProject(input.path.projectId,saved.access), {noStore:true});
  add("workbench.project-resources", "GET", "/v2/projects/:projectId/resources", (input, saved) =>
    projects.listProjectResources(input.path.projectId, input.url.searchParams.get("path") ?? "", saved.access, input.url.searchParams.get("checkEmpty") === "1"),
  { noStore: true, workbenchOnly: true, query: { type: "object", properties: {
    path: { type: "string", description: "Project-relative directory. Omit for the project root." },
    checkEmpty: { type: "string", enum: ["1"], description: "Return whether the directory has any visible entries." },
  } } });
  add("workbench.project-save", "PUT", "/v2/projects/:projectId", (input,saved) => projects.saveProject(input.path.projectId,input.body,saved.access), workbenchBody);
  add("workbench.project-migrate", "POST", "/v2/projects/:projectId/migrate", (input,saved) => projects.migrateProject(input.path.projectId,input.body,saved.access), workbenchBody);
  add("workbench.canvases-list", "GET", "/v2/projects/:projectId/canvases", (input, saved, timing) => projects.listCanvases(input.path.projectId, Object.fromEntries(input.url.searchParams), saved.access, timing), { noStore: true, listTiming: true });
  add("workbench.canvas-create", "POST", "/v2/projects/:projectId/canvases", (input,saved) => projects.createCanvas(input.path.projectId,input.body,saved.access), workbenchBody);
  add("workbench.canvas-copy", "POST", "/v2/projects/:projectId/canvases/copy", (input,saved) => projects.copyCanvas(input.path.projectId,input.body,saved.access), workbenchBody);
  add("workbench.canvas-import", "POST", "/v2/projects/:projectId/canvases/import", (input,saved) => projects.importCanvas(input.path.projectId,input.body,saved.access), workbenchBody);
  add("workbench.canvas-read", "GET", "/v2/projects/:projectId/canvases/:canvasId", (input, saved) => projects.readCanvas(input.path.projectId, input.path.canvasId, saved.access), { noStore: true });
  add("workbench.canvas-thumbnail", "GET", "/v2/projects/:projectId/canvases/:canvasId/thumbnail", (input, saved) =>
    projects.readCanvasThumbnail(input.path.projectId, input.path.canvasId, input.url.searchParams.get("revision") ?? "", saved.access), { noStore: true });
  add("workbench.canvas-export", "GET", "/v2/projects/:projectId/canvases/:canvasId/export", (input,saved) => projects.exportCanvas(input.path.projectId,input.path.canvasId,input.url.searchParams.get("format"),saved.access), {noStore:true});
  add("workbench.canvas-save", "PUT", "/v2/projects/:projectId/canvases/:canvasId", (input,saved) => projects.saveCanvas(input.path.projectId,input.path.canvasId,input.body,saved.access), workbenchBody);
  add("workbench.canvas-edit", "PATCH", "/v2/projects/:projectId/canvases/:canvasId", (input,saved) =>
    projects.saveCanvas(input.path.projectId,input.path.canvasId,input.body,saved.access,true), {
    noStore: true, body: { kind: "json", maxBytes: 64 * 1024 ** 2, schema: {
      type: "object", required: ["base", "edited"], additionalProperties: false,
      properties: { base: { type: "object", description: "Unmodified canvas-read result." }, edited: { type: "object", description: "Copy of base with only intended edits; preserve id and revision." } },
    } },
  });
  add("workbench.media-read", "GET", "/v2/projects/:projectId/canvases/:canvasId/editor", (input,saved) => projects.readMediaEditor(input.path.projectId,input.path.canvasId,saved.access), {noStore:true});
  add("workbench.media-save", "PUT", "/v2/projects/:projectId/canvases/:canvasId/editor", (input,saved) => projects.saveMediaEditor(input.path.projectId,input.path.canvasId,input.body,saved.access), workbenchBody);
  add("workbench.index-rebuild", "POST", "/v2/projects/:projectId/index/rebuild", (input,saved) => projects.rebuildCanvasIndex(input.path.projectId,saved.access), {noStore:true});
  add("workbench.trigger-read", "GET", "/v2/projects/:projectId/canvases/:canvasId/triggers/:mediaId", input => runs.readTrigger(input.path.projectId,input.path.canvasId,triggerId(input)), {noStore:true});
  add("workbench.trigger", "POST", "/v2/projects/:projectId/canvases/:canvasId/trigger", (input,saved) => runs.trigger(input.path.projectId,input.path.canvasId,input.body,saved.access), {...workbenchBody,status:202});
  add("workbench.run-create", "POST", "/v2/projects/:projectId/canvases/:canvasId/runs", (input,saved) => runs.start(input.path.projectId,input.path.canvasId,input.body,saved.access), {
    ...workbenchBody, status: 202, body: json(64 * 1024 ** 2, { ...ignored, properties: {
      id: { description: "Required caller-generated run UUID. The response returns it as id. Reuse the same ID and body when retrying." },
      revision: { description: "Required integer revision of the saved canvas." },
      independent: { type: "boolean", description: "false runs on the current canvas and queues if busy. true runs a private, date-stamped copy in the background without adding it to project canvases. Omit for legacy callers that expect a busy response." },
      variables: { type: "object", additionalProperties: { anyOf: [{ type: "string" }, { type: "number" }, { type: "boolean" }] }, description: "Optional per-run values keyed by declared canvas parameter name. Omitted keys use saved defaults." },
      nodeIds: { description: "Optional nonempty array of node IDs to run. Omit all scope fields to run the full canvas." },
      nodeId: { description: "Optional single target node ID. Use instead of nodeIds." },
      resumeRunId: { description: "Existing run to resume. With instanceKey, retry in this parent run and use id as the retry request UUID." },
      instanceKey: { description: "Retry this failed list item in resumeRunId. Requires nodeId and the current attemptId. Reuse the same request ID on transport retries." },
      attemptId: { description: "Current failed or stopped item attempt UUID. Detects a stale retry request." },
      upstreamMode: { description: "Optional for a single target. Use auto to reuse verified inputs and run missing prerequisites, reuse to check existing inputs only, or rerun to run all prerequisites." },
    } }),
  });
  add("workbench.runs-list", "GET", "/v2/projects/:projectId/canvases/:canvasId/runs", input => runs.list(input.path.projectId,input.path.canvasId,Object.fromEntries(input.url.searchParams)), {noStore:true});
  add("workbench.run-read", "GET", "/v2/runs/:mediaId", input => runs.read(runId(input)), {noStore:true});
  add("workbench.run-progress", "GET", "/v2/runs/:mediaId/progress", input => runs.progress(runId(input)), {noStore:true});
  add("workbench.artifacts-list", "GET", "/v2/runs/:runId/artifacts", (input, saved) =>
    runs.listArtifacts(runId(input), saved.access, input.signal), { noStore: true, workbenchOnly: true });
  add("workbench.canvas-activity", "GET", "/v2/projects/:projectId/canvases/:canvasId/activity", (input, saved) =>
    runs.canvasActivity(input.path.projectId, input.path.canvasId, saved.access), {noStore:true});
  add("workbench.text-previews", "GET", "/v2/projects/:projectId/canvases/:canvasId/text-previews", input => runs.readTextPreviews(input.path.projectId,input.path.canvasId), {noStore:true});
  add("workbench.text-versions", "GET", "/v2/projects/:projectId/canvases/:canvasId/text-versions", (input, saved) =>
    runs.nodeTextVersions(input.path.projectId, input.path.canvasId, Object.fromEntries(input.url.searchParams), saved.access, input.signal), {
      noStore: true, query: { type: "object", additionalProperties: false, required: ["node"], properties: {
        node: { type: "string", minLength: 1, maxLength: 200 },
        version: { type: "string", pattern: "^[a-f0-9]{64}$" },
        preview: { type: "string", enum: ["1"] },
        cursor: { type: "string", maxLength: 90, pattern: "^(?:\\d{17}-[a-f0-9]{64}\\.json|legacy-(?:start|[a-f0-9-]{36})(?:\\.\\d+)?)$" },
      } },
    });
  add("workbench.run-refresh", "POST", "/v2/runs/:mediaId/refresh", (input,saved) => runs.refresh(runId(input),saved.access), {noStore:true});
  add("workbench.run-logs", "GET", "/v2/runs/:mediaId/logs", input => runs.logs(runId(input),Number(input.url.searchParams.get("after")||0),Number(input.url.searchParams.get("limit")||100)), {noStore:true});
  add("workbench.cli-results", "GET", "/v2/runs/:mediaId/cli-results", (input, saved) =>
    runs.cliRunResults(runId(input), saved.access, input.signal), { noStore: true });
  add("workbench.run-cancel", "POST", "/v2/runs/:mediaId/cancel", (input,saved) => runs.cancel(runId(input),saved.access), {noStore:true});
  add("workbench.run-human", "POST", "/v2/runs/:mediaId/complete", (input,saved) => runs.completeHuman(runId(input),input.body,saved.access), workbenchBody);
  const artifactTextRoute = "/v2/runs/:mediaId/artifact-text";
  const artifactTextOptions = { noStore: true, query: pathSchema(":artifact") };
  add("workbench.artifact-text-read", "GET", artifactTextRoute, (input,saved) =>
    runs.readArtifactText(runId(input), input.url.searchParams.get("artifact") || "", saved.access), artifactTextOptions);
  add("workbench.artifact-text-save", "PUT", artifactTextRoute, (input,saved) =>
    runs.saveArtifactText(runId(input), input.url.searchParams.get("artifact") || "", input.body, saved.access), {
      ...artifactTextOptions,
      body: { kind: "json", maxBytes: 4 * 1024 ** 2, schema: {
        type: "object", required: ["text", "revision"], additionalProperties: false,
        properties: {
          text: { type: "string", maxLength: 500000 }, revision: { type: "string", pattern: "^[a-f0-9]{64}$" },
          version: { type: "string", pattern: "^[a-f0-9]{64}$" },
        },
      } },
    });
  add("compute.status", "GET", "/compute/status", (_, saved) => owner.computeStatus(saved.modelAllowed), { compute: true });
  add("compute.runtime-start", "POST", "/compute/runtime/start", async (_, saved) => { await owner.startLocal(saved.access); return owner.computeStatus(saved.modelAllowed); }, { compute: true });
  add("compute.runtime-stop", "POST", "/compute/runtime/stop", async (_, saved) => { await service.stop(saved.access); return owner.computeStatus(saved.modelAllowed); }, { compute: true });
  add("compute.asset-remove", "DELETE", "/compute/assets/:mediaId", (input, saved) => owner.removeComputeAsset(input.path.mediaId, saved.access), { compute: true });
  add("compute.job-submit", "POST", "/compute/jobs", (input, saved) => owner.submit(input.body, input.request.headers["idempotency-key"], saved.access, { computeOnly: true, modelAllowed: saved.modelAllowed }), { body: json(25 * 1024 ** 2, contracts.requests.command), status: 202, compute: true });
  add("compute.job-read", "GET", "/compute/jobs/:mediaId", (input) => service.view(owner.job(input.path.mediaId, true)), { compute: true });
  add("compute.job-remove", "DELETE", "/compute/jobs/:mediaId", (input, saved) => { owner.job(input.path.mediaId, true); return service.removeCompute(input.path.mediaId, saved.access); }, { compute: true });
  const model = (name: string, method: ApiMethod, suffix: string, local: (input: ApiOperationInput, saved: Admission) => unknown, body?: Options["body"]) => add(name, method, suffix, (input, saved) => saved.deviceId ? owner.remoteModel(saved, input.url.pathname.slice(root.length), method, ["POST", "PATCH"].includes(method) ? input.body : undefined, input.signal) : local(input, saved), { model: true, ...(body ? { body } : {}) });
  model("models.read", "GET", "/models", async (_, saved) => owner.filterModels(await models.snapshot(saved.access), saved.modelAllowed));
  model("models.initialization", "GET", "/models/initialization", (_, saved) => models.downloadPlan(undefined, saved.access));
  model("models.initialize", "POST", "/models/initialize", (input, saved) => service.exclusive(() => models.initializeModels(input.body, saved.access), saved.access), json(4096, contracts.requests.initialization));
  model("models.settings-read", "GET", "/models/settings", () => models.directories());
  model("models.settings-save", "PATCH", "/models/settings", (input, saved) => service.exclusive(() => models.configure(input.body, saved.access), saved.access), json(4096, contracts.requests.settings));
  add("status", "GET", "/status", (_, saved) => service.snapshotFor(saved.deviceId, saved.access));
  add("runtime.start", "POST", "/runtime/start", (_, saved) => saved.deviceId ? service.startRemote(saved.deviceId, saved.access) : owner.startLocal(saved.access));
  add("runtime.stop", "POST", "/runtime/stop", async (_, saved) => { if (!saved.deviceId) return service.stop(saved.access); await service.remote.json(saved.deviceId, "/compute/runtime/stop", { method: "POST" }, saved.access); return service.snapshotFor(saved.deviceId, saved.access); });
  add("jobs.submit", "POST", "/jobs", (input, saved) => owner.submit(input.body, input.request.headers["idempotency-key"], saved.access, { deviceId: saved.deviceId, ...(saved.deviceId ? {} : { modelAllowed: saved.modelAllowed }) }), { status: 202, body: json(25 * 1024 ** 2, contracts.requests.command) });
  add("jobs.list", "GET", "/jobs", () => ({ jobs: service.snapshot().jobs }));
  add("job.read", "GET", "/jobs/:mediaId", input => service.view(owner.job(input.path.mediaId)));
  add("job.cancel", "POST", "/jobs/:mediaId/cancel", (input, saved) => { owner.job(input.path.mediaId); return service.cancel(input.path.mediaId, saved.access); });
  const sse = (name: string, suffix: string, computeJob: boolean) => {
    const nativeContract = contract(name, "GET", suffix, { compute: computeJob });
    const streamContract: ApiOperationContract = { ...nativeContract, transport: "sse", responses: { "200": { mediaType: "text/event-stream", stream: { framing: "bytes", maxFrameBytes: 1024 * 1024, completion: "Native compute notifications; job stream completes at its terminal receipt.", cancellation: "Detach native publish subscriptions and heartbeat timers, unblock iterator and join cleanup." } }, default: nativeContract.responses.default! } };
    const run = async (input: ApiOperationInput, saved: Admission) => {
      let stream: ApiOperationStream | undefined;
      try {
        saved.access.assert(); if (computeJob) await service.reapCompute(saved.access);
        stream = computeJob ? events.job(service, owner.job(input.path.mediaId, true), saved.access) : events.compute(saved.access);
        saved.access.assert(); return { status: 200, headers: { "cache-control": "no-store" }, stream };
      } catch (cause) { await stream?.cancel(cause); return presentVideoError(cause, saved.access, "GET"); }
    };
    operations.push({ contract: streamContract, discovery: videoDiscovery(name),
      prepare(input) { try { const saved: Admission = owner.prepare(input.request, input.url); return full => run(full, saved); } catch (cause) { return presentVideoError(cause, undefined, "GET"); } },
      handler(input) { try { return run(input, owner.prepare(input.request, input.url)); } catch (cause) { return presentVideoError(cause, undefined, "GET"); } }
    });
  };
  sse("compute.events", "/compute/events", false); sse("compute.job-events", "/compute/jobs/:mediaId/events", true);
  const registerProxy = (name: string, method: ApiMethod, suffix: string, action: (input: Parameters<ApiHttpProxyDefinition["handler"]>[0], saved: Admission) => Promise<unknown>, options: Options, canonical: boolean) => {
    const base = contract(name, method, suffix, options, canonical);
    proxies.push({ discovery: videoDiscovery(name, canonical), contract: { ...base, request: { ...base.request, body: { kind: "passthrough" } }, responses: { default: { mediaType: "*/*", passthrough: true } }, httpProxy: { wire: { dataFrameBytes: 65536, streamWindowBytes: 1048576, maxConcurrentStreams: 8 }, completion: "Native binary upload publication, file EOF or original selected-peer JSON result.", cancellation: "Abort the original request reader/native file and join service cleanup; no replay or alternate compute target." } }, async handler(input) {
      let saved: Admission | undefined, content: VideoMediaContent | undefined;
      const aborted = () => { if (content) void content.cancel().catch(() => undefined); if (!input.request.complete) input.request.destroy(); };
      input.signal.addEventListener("abort", aborted, { once: true });
      try {
        const admission: Admission = owner.prepare(input.request, input.url, options.model); saved = admission;
        if (options.compute) await service.reapCompute(admission.access);
        const value = await action(input, admission);
        const metadata = options.assetMetadata && input.url.searchParams.get("metadata") === "1";
        if (options.media && !metadata) { if (!isMediaContent(value)) throw new Error("Native media owner returned an invalid stream."); content = value; }
        admission.access.assert(); input.assertCurrent();
        if (content) {
          input.prepareResponse(content.status, content.headers); input.response.writeHead(content.status, content.headers); for await (const chunk of content.frames) { admission.access.assert(); input.assertCurrent(); if (!input.response.write(chunk)) await once(input.response, "drain", { signal: input.signal }); } admission.access.assert(); input.assertCurrent(); input.response.end();
        } else {
          const headers = { "content-type": "application/json; charset=utf-8", ...(options.model ? { "cache-control": "no-store" } : {}) };
          input.prepareResponse(options.status ?? 200, headers); input.response.writeHead(options.status ?? 200, headers);
          input.response.end(JSON.stringify(metadata ? assetMetadata(value) : value));
        }
      } catch (cause) {
        if (input.response.headersSent) { input.response.destroy(); throw cause; }
        const error = presentVideoError(cause, saved?.access, input.request.method ?? method), outcome = error.mutationOutcome;
        // Only the original access owner classifies dispatch. Preserve that trusted evidence
        // through the common authority fence without disclosing any native business result.
        if (outcome === "not_started" || outcome === "unknown") throw new ApiContractError(403, "API_REQUEST_AUTHORITY_REVOKED", "authorization", base.operationId, outcome === "unknown", outcome);
        const headers = { "content-type": "application/json; charset=utf-8", ...(error.headers ?? {}) }; input.prepareResponse(error.status, headers); input.response.writeHead(error.status, headers); input.response.end(JSON.stringify(error.body));
      }
      finally { input.signal.removeEventListener("abort", aborted); await content?.cancel?.(); }
    } });
  };
  const proxy = (name: string, method: ApiMethod, suffix: string, action: Parameters<typeof registerProxy>[3], options: Options = {}) => {
    if (isWorkbench(name)) registerProxy(name, method, workbenchRoutePath(name, suffix, options), action, options, true);
    if (!options.workbenchOnly) registerProxy(name, method, suffix, action, options, false);
  };
  proxy("workbench.project-resource-content", "GET", "/v2/projects/:projectId/resources/content", (input, saved) =>
    projects.projectResourceContent(input.path.projectId, input.url.searchParams.get("path") ?? "", input.request, saved.access, input.signal),
  { media: true, workbenchOnly: true, query: { type: "object", required: ["path"], properties: { path: { type: "string" } } } });
  proxy("workbench.project-resource-upload", "POST", "/v2/projects/:projectId/resources/upload", (input, saved) =>
    projects.uploadProjectResource(input.path.projectId, input.url.searchParams.get("name"), input.url.searchParams.get("path") ?? "", input.request, saved.access, input.signal),
  { status: 201, workbenchOnly: true, query: { type: "object", required: ["name"], properties: {
    name: { type: "string" }, path: { type: "string", description: "Project-relative destination directory. Defaults to resources." },
  } } });
  proxy("assets.upload", "POST", "/assets", (input, saved) => assets.upload(input.request, input.url.searchParams.get("kind"), saved.access, saved.deviceId ? (kind: string, file: string, access: VideoRequestAccess) => service.remote.inspect(saved.deviceId, kind, file, access) : undefined), { status: 201 });
  proxy("asset.content", "GET", "/assets/:mediaId", (input, saved) => owner.assetContent(input.path.mediaId, input.request, saved.access, input.signal, input.url.searchParams.get("metadata") === "1"), { media: true, assetMetadata: true });
  proxy("compute.assets-upload", "POST", "/compute/assets", (input, saved) => computeAssets.upload(input.request, input.url.searchParams.get("kind"), saved.access), { compute: true, status: 201 });
  for (const compute of [false, true]) for (const kind of ["image", "video"]) proxy((compute ? "compute." : "") + "job-" + kind, "GET", (compute ? "/compute" : "") + "/jobs/:mediaId/" + kind, (input, saved) => owner.jobContent(input.path.mediaId, kind, compute, input.request, saved.access, input.signal), { compute, media: true });
  const modelProxy = (name: string, suffix: string, local: (saved: Admission, input: Parameters<ApiHttpProxyDefinition["handler"]>[0]) => Promise<unknown>) => proxy(name, "POST", suffix, async (input, saved) => {
    if (!saved.deviceId) { input.request.resume(); return local(saved, input); }
    return owner.remoteModel(saved, input.url.pathname.slice(root.length), "POST", await owner.readModelBody(input.request, saved.access), input.signal);
  }, { model: true });
  modelProxy("models.runtime-install", "/models/runtime", saved => owner.installRuntime(saved.access));
  proxy("workbench.artifact-content", "GET", "/v2/runs/:mediaId/artifacts", async (input, saved) => {
    const artifactId = input.path.artifactId;
    if (!artifactId) return runs.artifactContent(runId(input), input.url.searchParams.get("artifact") || "", input.request, saved.access, input.signal);
    const content = await runs.outputArtifactContent(runId(input), artifactId, input.request, saved.access, input.signal);
    const disposition = content.headers["content-disposition"];
    return { ...content, headers: { ...content.headers, "content-disposition": disposition?.replace(/^inline\b/i, "attachment") ?? "attachment" } };
  }, { media: true, workbenchPath: "/v2/runs/:runId/artifacts/:artifactId" });
  proxy("workbench.cli-result-file","GET","/v2/runs/:mediaId/cli-result-file",(input,saved)=>
    runs.cliResultContent(runId(input),input.url.searchParams.get("node")||"",input.request,saved.access,input.signal),{media:true});
  proxy("workbench.node-result-file","GET","/v2/runs/:mediaId/node-result-file",(input,saved)=>
    runs.nodeResultContent(runId(input),input.url.searchParams.get("node")||"",input.request,saved.access,input.signal),{media:true});
  proxy("workbench.existing-audio", "GET", "/v2/runs/:mediaId/existing-audio", (input, saved) =>
    runs.existingAudioContent(runId(input), input.url.searchParams.get("node") || "",
      input.url.searchParams.get("output") || "", input.request, saved.access, input.signal), { media: true });
  modelProxy("model.download", "/models/:modelId/download", (saved, input) => service.exclusive(() => models.download(input.path.modelId, saved.access), saved.access));
  proxy("models.remote-exchange", "*", "/models:suffix", async (input, saved) => {
    if (!saved.deviceId) { input.request.resume(); return owner.unmatchedModel(); }
    const method = input.request.method ?? "GET";
    const body = ["POST", "PATCH"].includes(method) ? await owner.readModelBody(input.request, saved.access) : undefined;
    if (body === undefined) input.request.resume();
    return owner.remoteModel(saved, input.url.pathname.slice(root.length), method, body, input.signal);
  }, { model: true, rawRemainder: "suffix" });
  return Object.freeze({ operations, proxies, owner });
}
