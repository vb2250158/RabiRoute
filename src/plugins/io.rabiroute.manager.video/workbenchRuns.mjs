import { prepareScopedInputs, resolveScopedContent } from "./workbenchScopedInputs.mjs";
import { executeSpeechStep } from "./workbenchNativeSpeech.mjs";
import { resolveAttachmentMentions } from "./workbenchAttachmentReferences.mjs";
import fs from "node:fs/promises";
import { prepareLinearRunEvidence } from "./workbenchRunEvidence.mjs";
import { scopedDependencies, advanceReadyNodes } from "./workbenchScheduler.mjs";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { createReadStream } from "node:fs";
import { createInterface } from "node:readline";
import { AUTODL_WORKFLOWS } from './src/autodlWorkflow.mjs';
const hostedRules = new Map(AUTODL_WORKFLOWS.map(row => [row.id,row.input_rules]));
import { isHostedVideo, hostedCommand } from "./hostedVideo.mjs";
import { VideoError, isCliImageModel } from "./service.mjs";
import { validateCanvas, validateHostedVideoNodes, relativeMaterialPath, projectResourceRefs, projectAttachmentType, expandVariables,resolveTemplates,resolveLinkedText, TEXT_LIMIT_CHARS, isCliNode, producesWorkbenchText,
  AGENT_REPLY_ARTIFACT_KEY, AGENT_REPLY_FILENAME, includesAgentReplyArtifact, supportsAgentReplyArtifact,
  collectsCommandArtifacts, matchesCollectedArtifact, workbenchPreviewMime, isSpeechStep, validateSpeechStep } from "./workbenchGraph.mjs";
import { collectCommandFiles, fingerprint, fingerprintHandle, inspectRequirements, mergeCommandArtifacts, snapshotCommandFiles, validateArtifacts, ownedFile } from "./workbenchArtifacts.mjs";
import definition from "./workbench-definition.json" with {type:"json"};
import {openMedia} from "./media.mjs";
import {triggerWorkbench} from "./workbenchTriggers.mjs";
import { runResources, WorkbenchRunAdmission } from "./workbenchRunAdmission.mjs";
import {resolveWorkbenchBinding, expandRootReferences, resolveCommandInputArgs, resolveNodeParameters} from "./workbenchBindings.mjs";
import {cliImageModelId, createWorkbenchCliCatalog, readCliEvent} from "./workbenchCli.mjs";
import { sameCanvasValue } from "./workbenchCanvasMerge.mjs";
import { instanceRecords, instanceSummary, isItemVariable, itemExecutionNode, itemWaitSatisfied, liveAttempts, readItemList, repairBarriers } from "./workbenchInstances.mjs";
import { archiveGeneratedTextVersions, editableArtifactExtensions, generatedVersionId, legacyEditVersionId, queryNodeTextVersions,
  readNodeTextVersion, WorkbenchTextVersions } from "./workbenchTextVersions.mjs";

const hash = value => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const artifactEditByteLimit = TEXT_LIMIT_CHARS * 4 + 3;
const lastOutputChars = 160;
const progressMarker = /^\s*RABI-PROGRESS\s+(\{.*\})\s*$/;
/** A node reports real progress by printing one RABI-PROGRESS JSON line; everything else stays ordinary output. */
export function parseProgressMarker(line) {
  const match = progressMarker.exec(line);
  if (!match) return undefined;
  let data;
  try { data = JSON.parse(match[1]); } catch { return undefined; }
  if (!data || typeof data !== "object" || Array.isArray(data)) return undefined;
  const { current, total, unit, label } = data;
  if (typeof current !== "number" || !Number.isFinite(current) || current < 0) return undefined;
  const progress = { current };
  if (typeof total === "number" && Number.isFinite(total) && total > 0) progress.total = total;
  if (typeof unit === "string" && unit.trim()) progress.unit = unit.trim().slice(0, 12);
  if (typeof label === "string" && label.trim()) progress.label = label.trim().slice(0, 24);
  return progress;
}
const terminalRuns = new Set(Object.entries(definition.runStates).filter(([,row])=>row.terminal).map(([state])=>state));
const cliResultLineLimit = 18;
const cliResultLineChars = 360;
const cliResultTextChars = 6000;
const hasCliResult = attempt => Boolean(attempt?.startedAt && definition.nodeStates[attempt.state]?.terminal);
const hasGeneratedText = (node, attempt) => Boolean(producesWorkbenchText(node) &&
  !node.config.manualContent && attempt?.state === "succeeded" && typeof attempt.outputText === "string" && attempt.outputText.trim());
function verifiedOutputArtifacts(attempt, artifactKey) {
  if (attempt?.state !== "succeeded" || !attempt.validation?.some(row => row.key === artifactKey && row.passed)) return [];
  return (attempt.artifacts ?? []).filter(artifact => artifact.key === artifactKey);
}
function runAttemptActivity(run) {
  const attempts = Object.entries(run.attempts);
  const live = attempts.filter(([, attempt]) => !definition.nodeStates[attempt.state]?.terminal);
  return {
    runId: run.id,
    state: run.state,
    canvasRevision: run.canvasRevision,
    ...(typeof run.createdAt === "string" ? { createdAt: run.createdAt } : {}),
    ...(typeof run.updatedAt === "string" ? { updatedAt: run.updatedAt } : {}),
    ...(run.itemAttempts || run.roundHistory ? {
      instances: instanceRecords(run).filter(row => row.instanceKey !== undefined).map(instanceSummary),
      itemLists: Object.fromEntries(run.snapshot.graph.nodes.filter(node => node.config.itemList && Object.hasOwn(run.attempts, node.id)).map(node =>
        [node.id, { expanded: Object.hasOwn(run.itemAttempts ?? {}, node.id), reason: run.attempts[node.id].reason }])),
    } : {}),
    attemptStates: Object.fromEntries(attempts.map(([nodeId, attempt]) => [nodeId, attempt.state])),
    attemptTimes: Object.fromEntries(attempts.flatMap(([nodeId, attempt]) => typeof attempt.startedAt === "string"
      ? [[nodeId, { startedAt: attempt.startedAt, ...(typeof attempt.finishedAt === "string" ? { finishedAt: attempt.finishedAt } : {}),
        ...(typeof attempt.lastActivityAt === "string" ? { lastActivityAt: attempt.lastActivityAt } : {}) }]]
      : [])),
    // Only unfinished nodes need live detail; finished ones keep their persisted record.
    attemptOutputs: Object.fromEntries(live.filter(([, attempt]) => attempt.lastOutput).map(([nodeId, attempt]) => [nodeId, attempt.lastOutput])),
    attemptProgress: Object.fromEntries(attempts.filter(([, attempt]) => attempt.progress).map(([nodeId, attempt]) => [nodeId, attempt.progress])),
    attemptReasons: Object.fromEntries(attempts.filter(([, attempt]) => attempt.state !== "succeeded" && typeof attempt.reason === "string" && attempt.reason)
      .map(([nodeId, attempt]) => [nodeId, attempt.reason.slice(0, 240)])),
    attemptReused: Object.fromEntries(attempts.filter(([, attempt]) => attempt.reusedFromAttemptId).map(([nodeId]) => [nodeId, true])),
  };
}
const timestamp = () => new Date().toISOString();
const workbenchDate = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Hong_Kong", year: "numeric", month: "2-digit", day: "2-digit" });
const insideAdmission = Symbol("workbench run admission");
const missing = error => { if (error.code === "ENOENT") return undefined; throw error; };
const executionNode = ({ layout, textPreview, ...node }) => node;
function sameExecutionNode(previous, current, outputText) {
  if (current.kind === "agent" && !current.config.manualContent && typeof outputText === "string" && current.config.text === outputText) {
    const { text, ...config } = current.config;
    if (previous.config.text !== undefined) config.text = previous.config.text;
    current = { ...current, config };
  }
  return sameCanvasValue(executionNode(previous), executionNode(current));
}
const executionInput = ({ artifactId, attemptId, ...row }) => row;
const agentFileRefs = node => node.kind === "agent" ? [node.config.briefRef, node.config.contextProjection?.ref,
  ...(node.config.attachments ?? []).filter(file => file.projectPath).map(file => ({ root: "workbenchProject", path: file.projectPath }))
].filter(Boolean) : [];
const originalAttemptId = attempt => attempt?.reusedFromAttemptId ?? attempt?.id;
const incomingConditions = (run, id) => run.snapshot.graph.edges.filter(edge => edge.to === id)
  .map(edge => JSON.stringify([edge.from, edge.fromPort, edge.toPort, edge.condition, edge.allowSkip === true])).sort();
/** Plain-object test shared by the run contract; arrays and null are not variable maps. */
const object = value => Boolean(value) && typeof value === "object" && !Array.isArray(value);
// Old records always read both names; only the declared one is ever written.
const waitingHumanStates = new Set(["waiting_human", "waiting_approval"]);
const isWaitingHuman = state => waitingHumanStates.has(state);
/** Approvals may be declared on the node or, through the field form, on its config. */
const needsApproval = node => node?.approval === true || node?.config?.approval === true;
/** Sub-canvas parameters arrive as text; the target variable's declared type decides the shape. */
const coerceVariable = (row, text) => {
  if (row.type === "number") { const value = Number(text); if (!Number.isFinite(value)) throw new Error(`变量 ${row.name} 需要数字：${text}`); return value; }
  if (row.type === "boolean") { if (text !== "true" && text !== "false") throw new Error(`变量 ${row.name} 需要 true 或 false：${text}`); return text === "true"; }
  return text;
};
/** Per-run variable overrides stay in the run; the canvas keeps its own declared defaults. */
const applyVariableOverrides = (variables, overrides) => {
  if (overrides === undefined) return variables;
  if (!object(overrides)) throw new VideoError("运行变量必须是以变量名为键的对象。", 400);
  const known = new Map(variables.map(row => [row.name, row]));
  for (const name of Object.keys(overrides)) if (!known.has(name)) throw new VideoError(`画布没有变量：${name}`, 400);
  return variables.map(row => Object.hasOwn(overrides, row.name) ? { ...row, value: coerceVariable(row, String(overrides[row.name])) } : row);
};

function agentEndpoint(node, binding, key, requiredField) {
  const configured = node?.config[key];
  return configured?.[requiredField] ? configured : binding.agents?.[node?.config.agentBindingKey]?.[key];
}
const agentTarget = (node, binding) => agentEndpoint(node, binding, "target", "threadId");
const agentSource = (node, binding) => agentEndpoint(node, binding, "source", "sourceThreadId");

const exactEndpointText = value => typeof value === "string" && value.length > 0 && value.length <= 4096 &&
  value === value.trim() && !/[\0\r\n\u2028\u2029]/.test(value);

function nativeAgentIdentity(node, binding) {
  if (node?.kind !== "agent" || node.enabled === false || node.config.manualContent || node.config.cli || node.config.apiModelId) return;
  const target = agentTarget(node, binding), source = agentSource(node, binding);
  if (!exactEndpointText(target?.threadId) || !exactEndpointText(target?.agentAdapter) ||
      !exactEndpointText(source?.sourceThreadId) || !exactEndpointText(source?.sourceAgentType)) return;
  // No read-only resolver for canonical remote owners exists in the Workbench host port.
  // Compare the conservative route namespace, not a binding name, cwd or claimed instance.
  return JSON.stringify([target.agentAdapter, target.threadId]);
}

function assertIndependentReviewers(reviewers, nodes, binding) {
  for (const reviewer of reviewers) {
    const identity = nativeAgentIdentity(reviewer, binding);
    if (!identity) throw new VideoError(`${reviewer.title || reviewer.id}：独立核验需要启用并绑定精确原生 Agent 会话。`, 409);
    for (const id of reviewer.config.independentFromNodeIds) {
      const peer = nodes.get(id);
      const peerIdentity = nativeAgentIdentity(peer, binding);
      if (!peerIdentity) throw new VideoError(`${reviewer.title || reviewer.id}：独立核验引用的 ${peer?.title || id} 未绑定可核对的原生 Agent 会话。`, 409);
      if (peerIdentity === identity) throw new VideoError(`${reviewer.title || reviewer.id}：独立核验与 ${peer.title || id} 不能使用同一 Agent 会话。`, 409);
    }
  }
}

function provenUnsentAgentReceipt(attempt, receipt, state) {
  const result = attempt.acceptance;
  const { delivery, error, communication } = result?.data ?? {};
  return result?.statusCode === 503 && error?.stage === "target_verification" &&
    delivery?.status === "prepared" && delivery.retryable === true &&
    receipt?.state === state && receipt.request?.status === "pending_delivery" &&
    Boolean(receipt.deliveryId && receipt.request.id) &&
    receipt.deliveryId === delivery.deliveryId && receipt.request.id === communication?.requestId;
}

function preparedAgentCanRetry(attempt, receipt) {
  return provenUnsentAgentReceipt(attempt, receipt, "prepared");
}

/** Only the node's own earlier turns are context; the caller never decides what reaches an Agent. */
export function multiTurnContext(conversation) {
  if (!Array.isArray(conversation)) return "";
  const turns = conversation.filter(row => row && (row.role === "user" || row.role === "assistant") && typeof row.text === "string" && row.text.trim())
    .slice(-20).map(row => `${row.role === "assistant" ? "Agent" : "我"}：${row.text.trim()}`);
  if (!turns.length) return "";
  return "\n\n此前的对话（按时间顺序，可作为本轮上下文）：\n" + turns.join("\n\n");
}

/** One published plugin activation owns graph execution. Process/Agent/media owners retain their receipts. */
export class WorkbenchRuns {
  constructor(runtime, projects, media, publish, modelServices) {
    this.runtime = runtime; this.projects = projects; this.media = media; this.publish = publish; this.modelServices = modelServices;
    this.root = runtime.workbenchRuntimeRoot; this.runs = new Map(); this.flights = new Map(); this.repump = new Set(); this.writes=new Map(); this.logWrites=new Map(); this.mediaWaiters=new Map(); this.processes = new Map(); this.releases = new Map(); this.serial = Promise.resolve(); this.closing = false;
    this.schedulerWake = new Map();
    this.attemptStates = new WeakMap(); this.liveActivity = new Map();
    this.textVersions = this.root ? new WorkbenchTextVersions(this.root) : undefined;
    this.recordIssues=[]; this.agentEventStream=undefined; this.agentEventFlight=undefined;
    this.directStarts = new Map();
    this.recoveryPending = false;
    this.admission = this.root && new WorkbenchRunAdmission(this.root, runtime, (id, code) => this.noteRecordIssue(id, code, "runs"));
    this.agentRetryRequests = new Set();
    this.reconciliations = new Map();
    this.modelRequests = new Map();
    this.mediaCancellations = new WeakMap();
    this.modelPreviews = new Map();
    this.modelPreviewNotices = new Map();
    this.cli = runtime.workbenchCli ?? createWorkbenchCliCatalog({
      validateExecutable: file => runtime.validateWorkbenchExecutable?.(file),
      readWorkBuddyCatalog: runtime.readWorkBuddyCatalog,
      workBuddyDesktopAuth: runtime.workBuddyDesktopAuth,
      cacheFile: this.root && path.join(this.root, "cli-catalog-v1.json"),
      cacheScope: runtime.machineId,
      watchChanges: !runtime.readOnly,
      onChanged: () => this.publish?.("workbench.cli_catalog_changed", {}),
      writeCache: async (file, value) => {
        if (file && !runtime.readOnly && !this.closing) await this.atomic(file, value);
      },
    });
  }
  async listCli(refresh = false, sharing, signal = AbortSignal.timeout(40_000)) {
    const [legacy, registered] = await Promise.all([
      this.cli.list(refresh),
      this.runtime.workbenchTextAdapters?.list(refresh, signal) ?? [],
    ]);
    const catalog = { ...legacy, providers: [...legacy.providers, ...registered] };
    if (!sharing) return catalog;
    return { ...catalog, providers: catalog.providers.flatMap(({ defaultModel, ...provider }) => {
      const models = provider.models.filter(model => sharing("llm", cliImageModelId(provider.id, model.id)));
      const imageModels = (provider.imageModels ?? []).filter(model => sharing("image", cliImageModelId(provider.id, model.id)));
      return models.length || imageModels.length ? [{ ...provider, models, imageModels,
        ...(models.some(model => model.id === defaultModel) ? { defaultModel } : {}),
      }] : [];
    }) };
  }
  async generateCliText({ provider, model, input }, access, signal = AbortSignal.timeout(125_000)) {
    if (!this.runtime.modelSharingAvailable) throw new VideoError("请更新 RabiRoute 以使用独立 CLI 文字推理。", 503);
    if (!access.modelServicesAllowed || access.modelSharing?.("llm", cliImageModelId(provider, model)) === false)
      throw new VideoError("此电脑未提供所选 CLI 文字模型。", 403);
    if (this.closing || this.runtime.readOnly) throw new VideoError("模型服务不可用或只读。", 423);
    if (!input.trim()) throw new VideoError("请输入需要模型处理的文字。", 400);
    if (this.runtime.workbenchTextAdapters?.has(provider)) {
      const text = await this.runRegisteredCliText({ provider, model }, input, randomUUID(), signal, () => {
        access.beforeMutation();
        if (access.modelSharing?.("llm", cliImageModelId(provider, model)) === false)
          throw new VideoError("此电脑未提供所选 CLI 文字模型。", 403);
      }, 24_000);
      return { text };
    }
    signal.throwIfAborted();
    access.beforeMutation();
    await fs.mkdir(this.root, { recursive: true });
    const cwd = await fs.mkdtemp(path.join(this.root, ".cli-inference-"));
    try {
      await this.runtime.validateWorkbenchRuntimeRoot?.(cwd);
      const { executable, argv, env, textOnly } = await this.cli.resolve({ provider, model }, cwd, undefined, { textOnly: true, isolated: true });
      if (!textOnly) throw new VideoError("所选 CLI 不支持独立文字推理。", 409);
      let pending = "", text = "", completed = false;
      const consume = line => {
        const event = readCliEvent(provider, line);
        if (typeof event?.text === "string") text = event.text;
        if (typeof event?.completed === "boolean") completed = event.completed;
      };
      const output = (stream, chunk) => {
        if (stream !== "stdout") return;
        const lines = (pending + chunk).split("\n");
        pending = lines.pop();
        if (pending.length > 1024 * 1024) throw new Error("CLI 输出行过长。");
        for (const line of lines) consume(line);
      };
      signal.throwIfAborted();
      access.beforeMutation();
      if (access.modelSharing?.("llm", cliImageModelId(provider, model)) === false)
        throw new VideoError("此电脑未提供所选 CLI 文字模型。", 403);
      const handle = this.runtime.launchWorkbenchProcess({ attemptId: randomUUID(), executable, argv, cwd, env, timeoutMs: 120_000, stdin: input }, output);
      const cancel = () => void handle.cancel().catch(() => {});
      signal.addEventListener("abort", cancel, { once: true });
      if (signal.aborted) cancel();
      try {
        const receipt = await handle.settled;
        signal.throwIfAborted();
        if (pending) consume(pending);
        if (receipt.timedOut) throw new VideoError("CLI 文字推理超时。", 504);
        if (receipt.inputError || receipt.outputError || !completed || !text.trim() || text.length > 24_000)
          throw new VideoError("CLI 未返回完整的文字结果。", 502);
        return { text };
      } finally { signal.removeEventListener("abort", cancel); }
    } finally { await fs.rmdir(cwd).catch(error => { if (error.code !== "ENOENT") this.runtime.auditWorkbench?.("workbench_run_evidence_cleanup_failed", path.basename(cwd), "failed"); }); }
  }
  async listSearchServices(access) {
    if (!access.modelServicesAllowed) throw new VideoError("当前请求没有调用联网搜索服务的权限。", 403);
    const services = await this.modelServices?.listSearch?.(access.modelSharing, { pooled: true }) ?? [];
    return { services: services.map(({id, name, provider, model, aliases}) => ({
      id, name, provider, ...(model ? {model} : {}), ...(aliases ? {aliases} : {}),
    })) };
  }
  /** A new state is written only once the published definition declares it; readers accept both. */
  approvalState() { return Object.hasOwn(this.projects.definition?.nodeStates ?? {}, "waiting_approval") ? "waiting_approval" : "waiting_human"; }
  async resolveCli(node, binding) {
    const selection = node.config.cli;
    if (this.runtime.workbenchTextAdapters?.has(selection.provider)) {
      if (node.config.textOutput !== true || node.requirements?.length || node.config.attachments?.some(file => file.kind !== "text") ||
        node.config.linkedMediaContext) throw new Error("所选 CLI 仅支持文字输入和输出。");
      const provider = await this.runtime.workbenchTextAdapters.read(selection.provider, AbortSignal.timeout(40_000));
      if (!provider?.models.some(model => model.id === selection.model))
        throw new Error(provider?.refreshError || "请从该 CLI 当前清单中选择一个模型。");
      return { registeredText: true };
    }
    const profile = binding.workbuddyCli;
    return this.cli.resolve(node.config.cli,this.cliDirectory(binding),binding.roots.output,{
      legacyPanelAuth: profile?.useLegacyPanelAuth === true,
      legacyTools: binding.roots.legacyTools,
      allowShell: Array.isArray(profile?.shellNodeIds) && profile.shellNodeIds.includes(node.id),
      textOnly: node.config.textOutput === true && !node.requirements?.length,
    });
  }
  cliDirectory(binding) {
    return binding.roots.project || binding.roots.workbenchProject || binding.roots.runtime || path.join(this.root, "text-cli");
  }
  async runRegisteredCliText(selection, input, attemptId, signal, beforeLaunch, maxChars, directory) {
    signal.throwIfAborted();
    if (!directory) await fs.mkdir(this.root, { recursive: true });
    const cwd = directory ?? await fs.mkdtemp(path.join(this.root, ".cli-inference-"));
    try {
      if (!directory) await this.runtime.validateWorkbenchRuntimeRoot?.(cwd);
      let launched = false;
      const result = await this.runtime.workbenchTextAdapters.run(selection.provider, selection.model, input, {
        signal, assertCurrent: () => signal.throwIfAborted(),
        execute: async ({ executable, argv, env, stdin }, readLine) => {
          if (launched) throw new Error("CLI 文字请求已有进程租约。");
          launched = true;
          if (!path.isAbsolute(executable)) throw new Error("CLI 必须由模型插件提供本机可执行文件。");
          await this.runtime.validateWorkbenchExecutable?.(executable);
          signal.throwIfAborted();
          beforeLaunch();
          let pending = "", parseError;
          const handle = this.runtime.launchWorkbenchProcess({ attemptId, executable, argv, env, cwd, stdin, timeoutMs: 120_000 }, (stream, chunk) => {
            if (stream !== "stdout") return;
            try {
              const lines = (pending + chunk).split("\n");
              pending = lines.pop();
              if (pending.length > 4 * 1024 ** 2) throw new Error("CLI 输出行过长。");
              for (const line of lines) readLine(line);
            } catch (error) {
              parseError = error instanceof SyntaxError ? new Error("CLI 返回了无效的文字协议消息。") : error;
              throw parseError;
            }
          });
          const cancel = () => void handle.cancel().catch(() => {});
          signal.addEventListener("abort", cancel, { once: true });
          if (signal.aborted) cancel();
          try {
            const receipt = await handle.settled;
            signal.throwIfAborted();
            if (receipt.timedOut) throw new VideoError("CLI 文字推理超时。", 504);
            if (parseError) throw parseError;
            if (receipt.inputError || receipt.outputError) throw new VideoError("CLI 文字输入或输出失败。", 502);
            if (pending) readLine(pending);
            return { exitCode: receipt.exitCode };
          } finally { signal.removeEventListener("abort", cancel); }
        },
      });
      if (!launched || typeof result?.text !== "string" || !result.text.trim() || result.text.length > maxChars)
        throw new VideoError("CLI 未返回有效的文字结果。", 502);
      return result.text;
    } finally {
      if (!directory) await fs.rmdir(cwd).catch(error => { if (error.code !== "ENOENT") this.runtime.auditWorkbench?.("workbench_run_evidence_cleanup_failed", path.basename(cwd), "failed"); });
    }
  }
  async atomic(file, value) {
    await this.atomicContent(file, JSON.stringify(value));
  }
  async atomicContent(file, content) {
    const temp = `${file}.${randomUUID()}.tmp`;
    await fs.mkdir(path.dirname(file), { recursive: true });
    const handle = await fs.open(temp, "wx");
    try {
      try { await handle.writeFile(content); }
      finally { await handle.close(); }
      for (let attempt = 0; ; attempt++) {
        try { await fs.rename(temp, file); return; }
        catch (error) {
          // A concurrent reader can briefly prevent Windows from replacing the record.
          if (attempt >= 4 || !["EPERM", "EACCES", "EBUSY"].includes(error.code)) throw error;
          await new Promise(resolve => setTimeout(resolve, 25 * (attempt + 1)));
        }
      }
    } catch (error) {
      // Only remove a file we created. A successful rename already consumed that path.
      await fs.unlink(temp).catch(() => {});
      throw error;
    }
  }
  file(id) { this.projects.id(id); return path.join(this.root, "runs", `${id}.json`); }
  persist(run) {
    const previous = this.writes.get(run.id) ?? Promise.resolve();
    const operation = previous.catch(() => {}).then(async () => {
      await this.admission.load();
      // A state change is activity even when the node prints nothing.
      const now = timestamp();
      run.updatedAt = now;
      for (const attempt of Object.values(run.attempts)) {
        if (this.attemptStates.get(attempt) === attempt.state) continue;
        this.attemptStates.set(attempt, attempt.state);
        attempt.lastActivityAt = now;
      }
      // Index the exact snapshot that committed, not the live run other nodes can change during I/O.
      const record = structuredClone(run);
      await this.atomic(this.file(run.id), record);
      this.admission.track(record.id, record);
      await this.atomic(path.join(this.root, "history", `${record.id}.json`), {
        id: record.id, projectId: record.projectId, canvasId: record.canvasId, state: record.state,
        createdAt: record.createdAt, canvasRevision: record.canvasRevision,
        ...(record.textVersionsTracked ? { textVersionsTracked: record.textVersionsTracked } : {}),
        ...(record.independentDate ? { independentDate: record.independentDate } : {}),
        ...(record.queueCancelled ? { queueCancelled: true } : {}),
      }).catch(() => this.noteRecordIssue(record.id, "history_projection_write_failed", "history"));
      this.runtime.auditWorkbench?.("workbench_run_saved", record.id, "committed");
      this.publish("workbench.changed", { state: record.state, projectId: record.projectId, canvasId: record.canvasId,
        ...(record.independentDate ? { independentDate: record.independentDate } : {}),
        ...(record.queuedAt ? { queuedAt: record.queuedAt } : {}), ...runAttemptActivity(record) });
    });
    this.writes.set(run.id, operation);
    return operation.finally(() => { if (this.writes.get(run.id) === operation) this.writes.delete(run.id); });
  }
  async initialize({ signal } = {}) {
    signal?.throwIfAborted();
    if (!this.root) return;
    // Loading an old run for inspection does not give this activation ownership.
    // Leave this set on failure so retirement never cancels the previous work.
    this.recoveryPending = true;
    // Only this initialization can reuse the previous owner's final snapshot.
    // A preloaded admission cache never supplies stale records to another pass.
    const recovery = new Map();
    await this.admission.load(signal, recovery);
    signal?.throwIfAborted();
    const names = await fs.readdir(path.join(this.root, "locks")).catch(error => { if (error.code === "ENOENT") return []; throw error; });
    const activeIds = new Set(this.admission.pendingRecovery());
    for(const name of names.filter(name=>/^[a-f0-9]{64}$/.test(name))) {
      signal?.throwIfAborted();
      const directory = path.join(this.root, "locks", name);
      try {
        const ownerFile = path.join(directory, "owner.json");
        const raw = await fs.readFile(ownerFile, { encoding: "utf8", signal });
        signal?.throwIfAborted();
        const owner = JSON.parse(raw);
        const id = this.projects.id(owner.runId);
        if (typeof owner.resource !== "string" || hash(owner.resource) !== name) throw new Error("Invalid resource owner");
        if (activeIds.has(id) || recovery.has(id)) { activeIds.add(id); continue; }
        const exists = await fs.stat(this.file(id)).then(() => true, error => { if (error.code !== "ENOENT") throw error; return false; });
        signal?.throwIfAborted();
        if (exists) activeIds.add(id);
        else if (!this.runtime.readOnly && owner.machineId === this.runtime.machineId) {
          // The reservation may have been replaced while probing the missing run.
          if (await fs.readFile(ownerFile, { encoding: "utf8", signal }) !== raw) continue;
          signal?.throwIfAborted();
          await this.removeAcquiredResources([directory]);
        } else throw new Error("Original run is unavailable");
      } catch (error) {
        signal?.throwIfAborted();
        if (error.code === "ENOENT" && !this.runtime.readOnly) {
          try {
            const folder = await fs.lstat(directory);
            const entries = folder.isDirectory() && await fs.readdir(directory, { withFileTypes: true });
            if (!entries || !entries.every(entry => entry.isFile() && /^owner\.json\.[a-f0-9-]{36}\.tmp$/.test(entry.name))) {
              throw new Error("Resource reservation contains unrecognized data");
            }
            for (const entry of entries) {
              signal?.throwIfAborted();
              await fs.unlink(path.join(directory, entry.name));
            }
            signal?.throwIfAborted();
            await fs.rmdir(directory);
            continue;
          } catch (cleanup) { signal?.throwIfAborted(); if (cleanup.code === "ENOENT") continue; }
        }
        this.noteRecordIssue(name, "unreadable_record", "run-locks");
      }
    }
    for (const id of activeIds) {
      signal?.throwIfAborted();
      try{
        if (!this.runtime.readOnly && this.admission.queued.has(id)) continue;
        const run = await this.cacheRun(id, recovery.get(id));
        recovery.delete(id);
        signal?.throwIfAborted();
        if (this.runtime.readOnly) continue;
        if (run.state === "queued") continue;
        if (terminalRuns.has(run.state) && !this.admission.hasUnsettled(run.id)) { await this.release(run, false, signal); continue; }
        const originalAttempts = liveAttempts(run);
        const unstarted = row => !row.startedAt && !row.jobId && !row.dispatchStarted && ["pending", "ready"].includes(row.state);
        if (!this.admission.hasUnsettled(run.id) && originalAttempts.length
            && originalAttempts.every(row => this.projects.definition.nodeStates[row.state]?.terminal || unstarted(row))) {
          const stopped = structuredClone(run);
          const notDispatched = liveAttempts(stopped).filter(unstarted);
          if (notDispatched.length) stopped.reason = "original_dispatch_not_started";
          for (const attempt of notDispatched) {
            attempt.state = stopped.cancelRequested ? "cancelled" : "interrupted";
            attempt.reason = stopped.reason;
            attempt.finishedAt = timestamp();
          }
          this.summarize(stopped);
          if (stopped.state === "interrupted") stopped.state = "completed_with_errors";
          await this.persist(stopped);
          Object.assign(run, stopped);
          signal?.throwIfAborted();
          if (terminalRuns.has(run.state)) await this.release(run, false, signal);
          continue;
        }
        if (!this.admission.hasUnsettled(run.id) && isWaitingHuman(run.state)) continue;
        const initial = structuredClone(run);
        // The new registry cannot prove the original execution has stopped.
        let changed = false;
        let confirmedUnstarted = false;
        for (const attempt of liveAttempts(run)) {
          if (attempt.state !== "running" && attempt.state !== "cancelling") continue;
          const node = run.snapshot.graph.nodes.find(node => node.id === attempt.nodeId);
          if (run.machineId === this.runtime.machineId &&
              attempt.localProcessDispatch === "preparing" && !attempt.leaseId && !attempt.dispatchStarted && !attempt.uncertain &&
              (node?.kind === "command" || node?.kind === "agent" && node.config.cli)) {
            attempt.state = run.cancelRequested ? "cancelled" : "interrupted";
            attempt.reason = "original_local_process_not_dispatched";
            attempt.recoveryEvidence = { kind: "local_dispatch_not_requested" };
            attempt.finishedAt = timestamp();
            confirmedUnstarted = true;
            changed = true;
            continue;
          }
          attempt.state = node?.kind === "agent" && attempt.dispatchStarted ? "waiting_agent" : "interrupted";
          attempt.reason = "original_execution_liveness_unknown";
          if (!run.itemAttempts?.[attempt.nodeId] || attempt.instanceKey !== undefined) attempt.uncertain = true;
          changed = true;
        }
        if (changed || !run.cancelRequested && !terminalRuns.has(run.state) && run.state !== "interrupted") {
          run.state = run.cancelRequested ? "cancelling" : "interrupted";
          if (!run.cancelRequested) run.reason = "original_owner_reconciliation_required";
          try { await this.persist(run); }
          catch (error) {
            for (const key of Object.keys(run)) if (!Object.hasOwn(initial, key)) delete run[key];
            Object.assign(run, initial);
            throw error;
          }
        }
        signal?.throwIfAborted();
        await this.reconcileRun(run, undefined, confirmedUnstarted, true, signal);
      }catch{signal?.throwIfAborted();this.recordIssues.push({id,scope:"runs",code:"unreadable_record"});}
    }
    signal?.throwIfAborted();
    if (!this.runtime.readOnly) {
      for (const id of this.admission.queued) {
        signal?.throwIfAborted();
        try {
          const run = await this.readRecord(id, recovery.get(id));
          recovery.delete(id);
          signal?.throwIfAborted();
          // A crash can occur after acquisition and before the queued state is replaced.
          await this.release(run, false, signal);
          signal?.throwIfAborted();
          this.runs.set(id, run);
        } catch {
          signal?.throwIfAborted();
          this.noteRecordIssue(id, "queued_run_recovery_failed", "runs");
        }
      }
    }
    signal?.throwIfAborted();
    this.observeAgentEvents();
    signal?.throwIfAborted();
    this.recoveryPending = false;
    if (!this.runtime.readOnly) this.wakeQueuedRuns();
    for (const run of this.runs.values()) {
      if (!run.cancelRequested && Object.values(run.attempts).some(attempt => attempt.dispatchStarted && !attempt.completionConfirmed)) this.pump(run);
    }
  }
  noteRecordIssue(id, code, scope) {
    if (!this.recordIssues.some(row => row.id === id && row.code === code && row.scope === scope)) this.recordIssues.push({ id, code, scope });
  }
  async readRecord(id, recovered) {
    this.projects.id(id);
    let run = this.runs.get(id) ?? recovered;
    if(!run){const raw=await fs.readFile(this.file(id),"utf8").catch(missing);if(!raw)throw new VideoError("运行记录不存在。",404);try{run=JSON.parse(raw);}catch{throw new VideoError("原运行记录损坏；已保留文件和执行锁，请恢复原证据。",409);}}
    if(!run || run.id!==id || !Array.isArray(run.snapshot?.graph?.nodes) || !run.binding?.roots || !run.attempts || typeof run.attempts!=="object")throw new VideoError("原运行记录损坏；已保留文件和执行锁，请恢复原证据。",409);
    for (const attempt of Object.values(run.attempts)) if (!this.attemptStates.has(attempt)) this.attemptStates.set(attempt, attempt.state);
    return run;
  }
  async cacheRun(id, recovered) {
    const run = await this.readRecord(id, recovered);
    this.runs.set(id,run);
    const completed=[...this.runs.values()].filter(row=>terminalRuns.has(row.state));
    for(const row of completed.slice(0,Math.max(0,completed.length-32)))if(row.id!==id)this.runs.delete(row.id);
    return run;
  }
  async read(id) {
    const run = await this.cacheRun(id);
    const view=structuredClone(run),titles=new Map(run.snapshot.graph.nodes.map(node=>[node.id,node.title||node.id]));
    view.hasUnsettled = this.admission.hasUnsettled(id);
    for(const attempt of Object.values(view.attempts))attempt.title=titles.get(attempt.nodeId)||attempt.nodeId;
    if (run.itemAttempts || run.roundHistory) view.instances = instanceRecords(view);
    return view;
  }
  async progress(id) {
    const run = await this.readRecord(id);
    const graph = run.snapshot.graph;
    const titles = new Map(graph.nodes.map(node => [node.id, node.title || node.id]));
    const attempts = Object.values(run.attempts);
    const counts = new Map();
    const runningNodes = [];
    const waitingNodes = [];
    let remainingNodes = 0;
    for (const attempt of attempts) {
      const { nodeId, state, startedAt } = attempt;
      counts.set(state, (counts.get(state) ?? 0) + 1);
      if (!this.projects.definition.nodeStates[state]?.terminal) remainingNodes++;
      const title = titles.get(nodeId) || nodeId;
      if (state === "running") runningNodes.push({ nodeId, title, startedAt });
      if (isWaitingHuman(state) || state === "waiting_agent") waitingNodes.push({ nodeId, title, state });
    }
    const runningIds = new Set(runningNodes.map(node => node.nodeId));
    const runningGroups = [];
    for (const group of graph.groups ?? []) {
      const runningNodeIds = (group.nodeIds ?? []).filter(nodeId => runningIds.has(nodeId));
      if (runningNodeIds.length) runningGroups.push({ groupId: group.id, name: group.name || group.id, runningNodeIds });
    }
    return {
      runId: run.id, projectId: run.projectId, canvasId: run.canvasId, canvasRevision: run.canvasRevision,
      state: run.state, terminal: terminalRuns.has(run.state), updatedAt: run.updatedAt,
      totalNodes: attempts.length, finishedNodes: attempts.length - remainingNodes, remainingNodes,
      nodeStateCounts: Object.fromEntries(counts), runningNodes, runningGroups, waitingNodes,
      ...this.instanceProgress(run),
    };
  }
  instanceProgress(run) {
    const rows = instanceRecords(run);
    const finishedInstances = rows.filter(row => this.projects.definition.nodeStates[row.state]?.terminal).length;
    return { totalInstances: rows.length, finishedInstances, remainingInstances: rows.length - finishedInstances, instances: rows.map(instanceSummary) };
  }
  async list(projectId,canvasId,query={},include) {
    const limit=Number(query.limit||20);if(!Number.isSafeInteger(limit)||limit<1||limit>100)throw new VideoError("历史分页数量无效。");
    const after=String(query.cursor||"");if(after)this.projects.id(after);
    const names=await fs.readdir(path.join(this.root,"history")).catch(error=>{if(error.code==="ENOENT")return[];throw error;});
    const rows=[];
    for(const name of names.sort().filter(name=>/^[a-f0-9-]{36}\.json$/.test(name)&&name.slice(0,-5)>after)) {
      let row;
      const id = name.slice(0, -5);
      try {
        row = JSON.parse(await fs.readFile(path.join(this.root, "history", name), "utf8"));
        if (!row || row.id !== id || typeof row.projectId !== "string" || typeof row.canvasId !== "string" ||
            (row.state !== undefined && !Object.hasOwn(definition.runStates, row.state)) ||
            typeof row.createdAt !== "string") throw new Error("Invalid history projection");
      } catch (error) {
        if (error.code !== "ENOENT") this.noteRecordIssue(id, "unreadable_record", "history");
        continue;
      }
      if(row.projectId===projectId&&row.canvasId===canvasId&&(!include||include(row)))rows.push(row);if(rows.length>limit)break;
    }
    return{runs:rows.slice(0,limit),nextCursor:rows.length>limit?rows[limit-1].id:null,recordIssues:this.recordIssues};
  }
  async listTextVersionRuns(projectId, canvasId, cursor, includeReadOnly = false) {
    return this.list(projectId, canvasId, { cursor, limit: 12 },
      row => !row.independentDate && (!row.textVersionsTracked || (includeReadOnly && row.textVersionsTracked === true)));
  }
  async canvasActivity(projectId, canvasId, access) {
    const canvas = await this.projects.readCanvas(projectId, canvasId, access);
    const cliNodes = new Set(canvas.graph.nodes.filter(isCliNode).map(node => node.id));
    const textNodes = new Set(canvas.graph.nodes.filter(producesWorkbenchText).map(node => node.id));
    const outputs = new Map(canvas.graph.nodes.map(node => [node.id, {
      node, requirements: node.kind === "asset" ? [{ key: node.config.artifactKey || "asset" }] : node.kind === "resource" ? projectResourceRefs(node) :
        [...(node.requirements ?? []), ...(includesAgentReplyArtifact(node) ? [{ key: AGENT_REPLY_ARTIFACT_KEY }] : [])],
    }]).filter(([, entry]) => entry.requirements.length || collectsCommandArtifacts(entry.node)));
    const history = [];
    let queuedRuns = 0;
    let cursor;
    do {
      const page = await this.list(projectId, canvasId, { limit:100, cursor }, row => !row.independentDate);
      for (const row of page.runs) {
        if (row.state === "queued") queuedRuns++;
        else if (!row.queueCancelled) history.push(row);
      }
      cursor = page.nextCursor;
    } while (cursor);
    history.sort((left, right) => right.createdAt.localeCompare(left.createdAt) || right.id.localeCompare(left.id));
    const current = history.find(row => !terminalRuns.has(row.state) && row.state !== "interrupted") ?? history[0];
    const artifacts = Object.create(null);
    const cliResults = Object.create(null);
    const textResults = Object.create(null);
    const readHistory = row => this.readRecord(row.id).catch(error => {
      if (error instanceof VideoError && [404, 409].includes(error.status)) return undefined;
      throw error;
    });
    const currentRun = current && await readHistory(current);
    const activity = currentRun ? runAttemptActivity(currentRun) : null;
    const missingStates = new Set(currentRun?.scoped
      ? canvas.graph.nodes.map(node => node.id).filter(id => !Object.hasOwn(activity.attemptStates, id))
      : []);
    for (const row of history) {
      if (!missingStates.size && !outputs.size && !cliNodes.size && !textNodes.size) break;
      const run = row.id === current?.id ? currentRun : await readHistory(row);
      if (!run) continue;
      const sameScope = missingStates.size > 0 && run.id !== currentRun.id &&
        sameCanvasValue(run.snapshot.variables, currentRun.snapshot.variables);
      const executedCliNodes = cliNodes.size ? new Set(run.snapshot.graph.nodes.filter(isCliNode).map(node => node.id)) : undefined;
      for (const [nodeId, attempt] of Object.entries(run.attempts)) {
        if (sameScope && missingStates.has(nodeId) && this.projects.definition.nodeStates[attempt.state]?.terminal) {
          activity.attemptStates[nodeId] = attempt.state;
          if (attempt.startedAt) activity.attemptTimes[nodeId] = {
            startedAt: attempt.startedAt, ...(attempt.finishedAt ? { finishedAt: attempt.finishedAt } : {}),
          };
          missingStates.delete(nodeId);
        }
        if (textNodes.has(nodeId) && attempt.textResultFile && attempt.state === "succeeded") {
          textResults[nodeId] = { runId: run.id, attemptId: attempt.id, versionId: generatedVersionId(run, attempt) };
          textNodes.delete(nodeId);
        }
        if (cliNodes.has(nodeId) && executedCliNodes?.has(nodeId) && hasCliResult(attempt)) {
          cliResults[nodeId] = { runId: run.id, attemptId: attempt.id };
          cliNodes.delete(nodeId);
        }
        const entry = outputs.get(nodeId);
        if (!entry || attempt.state !== "succeeded") continue;
        const matched = [];
        for (const requirement of entry.requirements) {
          const verified = attempt.validation?.some(result => result.key === requirement.key && result.passed === false)
            ? [] : (attempt.artifacts ?? []).filter(item => item.key === requirement.key);
          for (const { artifactId, key, path } of verified) matched.push({ runId: run.id, artifactId, key, path });
          if (verified.length || requirement.previewExistingAudio !== true) continue;
          const existing = await this.existingAudioFile(run, canvas, entry.node, requirement).catch(() => undefined);
          if (existing) matched.push({ runId: run.id, existingNodeId: nodeId, key: requirement.key, path: existing.relative });
        }
        if (collectsCommandArtifacts(entry.node)) {
          const original = run.snapshot.graph.nodes.find(node => node.id === nodeId);
          for (const artifact of attempt.artifacts ?? []) {
            if (matchesCollectedArtifact(entry.node, original, artifact)) {
              const { artifactId, key, path } = artifact;
              matched.push({ runId: run.id, artifactId, key, path });
            }
          }
        }
        if (!matched.length) {
          if (supportsAgentReplyArtifact(entry.node)) outputs.delete(nodeId);
          continue;
        }
        artifacts[nodeId] = matched;
        outputs.delete(nodeId);
      }
    }
    access?.assert();
    return { activity, artifacts, cliResults, textResults, queuedRuns };
  }
  async bindings(canvas) {
    const bindings = await this.runtime.workbenchBindings();
    const rawBinding = bindings.workspaces?.[canvas.workspaceBindingKey];
    const binding = rawBinding && resolveWorkbenchBinding(rawBinding,canvas.variables);
    if (!binding) throw new VideoError("执行电脑未配置此工作目录绑定。", 409);
    for (const key of ["runtime", "output", "materials"]) if (typeof binding.roots?.[key] !== "string" || !path.isAbsolute(binding.roots[key])) throw new VideoError(`缺少绝对路径绑定：${key}`, 409);
    const runtimePath = await fs.realpath(binding.roots.runtime);
    if (runtimePath.startsWith("\\\\")) throw new VideoError("执行目录必须位于本机磁盘。", 409);
    await this.runtime.validateWorkbenchRuntimeRoot?.(binding.roots.runtime);
    return structuredClone(binding);
  }
  async readTrigger(projectId,canvasId,id) {
    this.projects.id(projectId);this.projects.id(canvasId);this.projects.id(id);
    const record=JSON.parse(await fs.readFile(path.join(this.root,'triggers',id+'.json'),'utf8').catch(error=>{if(error.code==='ENOENT')throw new VideoError('触发记录不存在。',404);throw error;}));
    if(record.projectId!==projectId||record.templateId!==canvasId)throw new VideoError('触发记录不属于此模板。',404);
    return {trigger:record,...(record.runId?{run:await this.read(record.runId)}:{})};
  }
  trigger(projectId,canvasId,body,access) {
    return triggerWorkbench(this, projectId, canvasId, body, access, operation => this.serializeStart(() => operation({
      preflight: (editionId, request, canvas) => this.start(projectId, editionId, request, access, false, { key: insideAdmission, canvas }),
      start: (editionId, request) => this.start(projectId, editionId, request, access, false, { key: insideAdmission }),
    })));
  }
  serializeStart(operation) {
    const next = this.serial.then(operation);
    this.serial = next.catch(() => {});
    return next;
  }
  start(projectId, canvasId, body, access, inheritedModelAccess = false, internal) {
    const execute = () => this.prepareStart(projectId, canvasId, body, access, inheritedModelAccess, internal);
    if (body?.independent !== false || body.instanceKey !== undefined || internal) return execute();
    const key = `${projectId}/${canvasId}`;
    const previous = this.directStarts.get(key) ?? Promise.resolve();
    const next = previous.catch(() => {}).then(execute);
    this.directStarts.set(key, next);
    return next.finally(() => { if (this.directStarts.get(key) === next) this.directStarts.delete(key); });
  }
  async prepareStart(projectId, canvasId, body, access, inheritedModelAccess, internal) {
    access?.beforeMutation();
    if (this.closing || this.runtime.readOnly || !this.root) throw new VideoError("运行拥有者不可用或只读。", 423);
    this.projects.id(body?.id);
    if (body.independent !== undefined && typeof body.independent !== "boolean")
      throw new VideoError("independent 必须是布尔值。", 400);
    const independent = body.independent === true;
    const queueDirect = body.independent === false;
    if (body.instanceKey !== undefined) return this.serializeStart(() => this.retryItem(projectId, canvasId, body, access));
    const intent = hash({ projectId, canvasId, ...body });
    const existingRun = async () => {
      const existing = await this.read(body.id).catch(error => {
        if (error.status !== 404) throw error;
      });
      if (existing && existing.intent !== intent) throw new VideoError("运行请求身份已用于不同参数。", 409);
      return existing;
    };
    const resource = `canvas:${projectId}:${canvasId}`;
    const ownerFile = path.join(this.root, "locks", hash(resource), "owner.json");
    // The atomic acquisition below still arbitrates races. A known conflicting owner
    // can answer immediately without entering the queue for model and input preflight.
    const preview = internal?.key === insideAdmission ? internal.canvas : undefined;
    const ownerText = !preview && !independent && !queueDirect && await fs.readFile(ownerFile, "utf8").catch(missing);
    if (ownerText) {
      let owner;
      try { owner = JSON.parse(ownerText); } catch { /* Leave unknown owners to atomic acquisition. */ }
      if (owner?.resource === resource && typeof owner.runId === "string" && owner.runId !== body.id) {
        access?.assert();
        const existing = await existingRun();
        if (existing) return existing;
        throw new VideoError("画布仍被原运行占用，请在运行记录中核对原执行。", 409);
      }
    }
    let runtimeCanvas;
    const prepare = async () => {
      access?.beforeMutation();
      const existing = preview ? undefined : await existingRun();
      if (existing) return { existing };
      const project = await this.projects.readProject(projectId, access), canvas = preview ?? await this.projects.readCanvas(projectId, canvasId, access);
      if (body.revision !== canvas.revision) throw new VideoError("画布已更新，请重读后运行。", 409);
      const canvasAncestors = internal?.canvasAncestors ?? [];
      // A caller may override declared variables for this one run. Rewriting the canvas
      // would make two concurrent callers fight over the same file and would leave the
      // last parameter value behind as the canvas default.
      const independentDate = independent ? workbenchDate.format() : undefined;
      const runVariables = applyVariableOverrides(canvas.variables, body.variables);
      const graph = validateCanvas({ ...canvas, variables: runVariables }, this.projects.definition);
      const resolved=resolveTemplates(canvas,this.projects.definition);
      const literalContent = new Map();
      resolved.graph.nodes = resolved.graph.nodes.map(resolveNodeParameters).map(node => {
        const { textPreview, ...structure } = node;
        if (node.kind !== "agent") return structure;
        const { textPrompt, text, attachments, linkedMediaContext, ...config } = node.config;
        literalContent.set(node.id, Object.fromEntries(Object.entries({ textPrompt, text, attachments }).filter(([, value]) => value !== undefined)));
        return { ...structure, config };
      });
      const { outputs, ...runCanvas } = resolved;
      const listNodes = new Map(runCanvas.graph.nodes.filter(node => node.config.itemList).map(node => [node.id, node]));
      runCanvas.graph.nodes = runCanvas.graph.nodes.map(node => {
        if (!listNodes.has(node.id)) return node;
        const { command, ...config } = node.config;
        const { requirements, ...structure } = node;
        return { ...structure, config };
      });
      const snapshot = expandVariables({ ...runCanvas, ...(independent ? { id: body.id } : {}), variables: runVariables }, runVariables);
      for (const node of snapshot.graph.nodes) if (listNodes.has(node.id)) {
        const original = listNodes.get(node.id);
        const { model, ...command } = original.config.command;
        node.config.command = { ...expandVariables(command, runVariables, isItemVariable), model: expandVariables(model, runVariables) };
        if (original.requirements) node.requirements = expandVariables(original.requirements, runVariables, isItemVariable);
      }
      if (outputs) snapshot.outputs = outputs.map(output => ({ ...output,
        nodeId: expandVariables(output.nodeId, runVariables), artifactKey: expandVariables(output.artifactKey, runVariables) }));
      for (const node of snapshot.graph.nodes) if (literalContent.has(node.id)) Object.assign(node.config, literalContent.get(node.id));
      const selected = new Set(snapshot.graph.nodes.filter(node => !node.config.legacyCardId || node.kind === "generate").map(node => node.id));
      const previous = body.resumeRunId ? await this.read(body.resumeRunId) : undefined;
      if (body.resumeRunId && (!previous || previous.projectId !== projectId || previous.canvasId !== canvasId || !terminalRuns.has(previous.state))) throw new VideoError("原运行仍未结束或不属于此画布。", 409);
      // Older receipts for 'until' and single-target reruns have scoped=false. A
      // plain resume must not pick up later side effects or newly added nodes.
      const inheritSelection = previous && body.nodeIds === undefined && !body.nodeId && !body.untilNodeId;
      const nodeIds = inheritSelection ? previous.selected : body.nodeIds;
      const singleTarget = !body.mode && !body.untilNodeId && !previous
        ? body.nodeId ?? (body.upstreamMode !== undefined && Array.isArray(nodeIds) && nodeIds.length === 1 ? nodeIds[0] : undefined)
        : undefined;
      if (body.upstreamMode !== undefined && (!singleTarget || !["reuse", "auto", "rerun"].includes(body.upstreamMode)))
        throw new VideoError("前置复用方式仅适用于新建的单节点运行。", 400);
      const autoPrerequisites = singleTarget && body.upstreamMode === "auto";
      const targetOnly = Boolean(singleTarget && body.upstreamMode !== "rerun");
      // Inheriting an execution boundary is not a new multi-selection. Preserve
      // the original gate policy, including mandatory gates on completed edges.
      const scoped = inheritSelection ? previous.scoped === true : nodeIds !== undefined || targetOnly;
      if (inheritSelection || nodeIds !== undefined) {
        if (!Array.isArray(nodeIds) || !nodeIds.length || body.nodeId || body.untilNodeId || body.mode)
          throw new VideoError("请选择本次要运行的节点。", 400);
        for (const id of nodeIds) if (!selected.has(id)) throw new VideoError("选区含有无效的执行节点。", 400);
        selected.clear();
        for (const id of nodeIds) selected.add(id);
      }
      if (body.updatedFromNodeId !== undefined) {
        const producer = graph.nodes.get(body.updatedFromNodeId);
        if (!scoped || previous || body.upstreamMode !== undefined || !producer || producer.enabled === false)
          throw new VideoError("请指定一次独立运行和已启用的上游产物节点。", 400);
        const sourceCard = producer.config.legacyCardId || producer.id;
        const linkedCards = new Set((canvas.mediaLinks ?? []).filter(link => link.from === sourceCard && link.parameter === undefined).map(link => link.to));
        for (const id of selected) {
          const target = graph.nodes.get(id);
          const directlyLinked = target.inputs?.some(input => input.producerNodeId === producer.id) ||
            linkedCards.has(target.config.legacyCardId || target.id);
          if (target.id === producer.id || target.enabled === false || !directlyLinked)
            throw new VideoError("只能运行直接使用该产物且已启用的下游节点。", 400);
        }
      }
      const expandTarget = body.nodeId ?? singleTarget;
      if (expandTarget) {
        if (!selected.has(expandTarget)) throw new VideoError("所选节点不存在。", 404);
        selected.clear(); selected.add(expandTarget);
      }
      if (expandTarget && !targetOnly) {
        const contentParents = new Map();
        if (scoped || body.upstreamMode === "rerun") {
          const byCard = new Map(canvas.graph.nodes.map(node => [node.config.legacyCardId || node.id, node]));
          for (const link of canvas.mediaLinks ?? []) {
            if (link.parameter !== undefined) continue;
            const producer = byCard.get(link.from), consumer = byCard.get(link.to);
            if (!producer || !consumer || (producer.config.legacyCardId && producer.kind === "asset") ||
                (producer.textPreview?.manual === true && (body.upstreamMode !== "rerun" ||
                  !(producer.config.cli || producer.config.apiModelId || producer.config.agentBindingKey || producer.config.target)))) continue;
            const parents = contentParents.get(consumer.id) ?? [];
            parents.push(producer.id);
            contentParents.set(consumer.id, parents);
          }
        }
        // Expand the prerequisite closure only for an explicitly requested rerun or range.
        const pending = [expandTarget];
        while (pending.length) {
          const id = pending.pop();
          for (const edge of graph.incoming.get(id) ?? []) {
            if (selected.has(edge.from)) continue;
            selected.add(edge.from); pending.push(edge.from);
          }
          for (const input of graph.nodes.get(id)?.inputs ?? []) {
            const producer = input.producerNodeId;
            if (!producer || selected.has(producer)) continue;
            selected.add(producer); pending.push(producer);
          }
          const listSource = graph.nodes.get(id)?.config.itemList?.source.producerNodeId;
          if (listSource && !selected.has(listSource)) { selected.add(listSource); pending.push(listSource); }
          for (const producer of contentParents.get(id) ?? []) {
            if (selected.has(producer)) continue;
            selected.add(producer); pending.push(producer);
          }
        }
        if (body.mode === "from") for (const id of [...selected]) for (const edge of graph.outgoing.get(id)) selected.add(edge.to);
      }
      if(body.untilNodeId) {
        if(body.nodeId||!selected.has(body.untilNodeId))throw new VideoError('运行边界节点无效。',400);
        selected.clear();selected.add(body.untilNodeId);
        for(const id of selected){for(const edge of graph.incoming.get(id))selected.add(edge.from);for(const input of graph.nodes.get(id).inputs||[])if(input.producerNodeId)selected.add(input.producerNodeId);}
      }
      scopedDependencies(snapshot, selected, graph.incoming, canvas.mediaLinks ?? [], parents => repairBarriers(parents, graph.repairs));
      let resources = runResources(projectId, canvasId, snapshot, selected, independent ? body.id : undefined);
      if (!queueDirect) await this.assertAvailable(resources);
      let selectedNodes = snapshot.graph.nodes.filter(node => selected.has(node.id));
      let independentReviewers = selectedNodes.filter(node => node.enabled !== false && node.config.independentFromNodeIds !== undefined);
      if (preview && !independentReviewers.length) return;
      // Self-contained selections use the canvas itself; executable tools and external
      // file roots still come exclusively from a configured workspace binding.
      const canvasOnly = (scoped || selectedNodes.some(node => node.config.itemList) || selectedNodes.every(node => node.kind === "resource" || producesWorkbenchText(node))) && !canvas.workspaceBindingKey && selectedNodes.every(node =>
        ["resource","human","agent","generate","web-search"].includes(node.kind) && (!node.config.itemList?.source.ref || node.config.itemList.source.ref.root === "canvas") && (!node.config.cli || node.config.textOutput === true) && !node.config.contextProjection && !node.config.agentBindingKey &&
        !node.config.briefRef && !node.config.checkParameterSink && !node.requirements?.length &&
        (node.inputs ?? []).every(input => graph.nodes.get(input.producerNodeId)?.kind === "resource"));
      if (canvasOnly && selectedNodes.some(node => node.config.cli) && !(access?.modelServicesAllowed || inheritedModelAccess))
        throw new VideoError("当前请求没有调用本机 CLI 生成文本的权限。",403);
      const binding = canvasOnly ? {roots:{}} : await this.bindings({ ...canvas, variables: runVariables });
      binding.roots = { ...binding.roots, canvas: this.projects.canvasDirectory(projectId, canvasId),
        workbenchProject: await this.projects.projectResourceDirectory(projectId, access) };
      if (independent) {
        access?.beforeMutation();
        const datedDirectory = path.join(this.root, "runtime-canvases", independentDate);
        await fs.mkdir(datedDirectory, { recursive: true });
        runtimeCanvas = await fs.mkdtemp(path.join(datedDirectory, body.id + "-"));
        await this.projects.copyMaterials(path.join(binding.roots.canvas, "materials"),
          path.join(runtimeCanvas, "materials"), access, () => access?.assert());
        binding.roots.canvas = runtimeCanvas;
        for (const root of ["runtime", "output"]) {
          if (!binding.roots[root]) continue;
          binding.roots[root] = path.join(runtimeCanvas, root);
          await fs.mkdir(binding.roots[root], { recursive: true });
        }
      }
      const inputErrors = Object.create(null);
      let scopedInputs;
      let outputBaselines;
      if (autoPrerequisites) {
        const scope = { projectId, canvasId, snapshot, binding, machineId: this.runtime.machineId };
        const plan = await this.selectMissingPrerequisites(scope, selected, canvas, graph, access);
        scopedInputs = plan.inputs;
        outputBaselines = plan.outputBaselines;
        Object.assign(inputErrors, plan.errors);
        scopedDependencies(snapshot, selected, graph.incoming, canvas.mediaLinks ?? [], parents => repairBarriers(parents, graph.repairs));
        resources = runResources(projectId, canvasId, snapshot, selected, independent ? body.id : undefined);
        if (!queueDirect) await this.assertAvailable(resources);
        selectedNodes = snapshot.graph.nodes.filter(node => selected.has(node.id));
        independentReviewers = selectedNodes.filter(node => node.enabled !== false && node.config.independentFromNodeIds !== undefined);
        if (canvasOnly && selectedNodes.some(node => node.config.cli) && !(access?.modelServicesAllowed || inheritedModelAccess))
          throw new VideoError("当前请求没有调用本机 CLI 生成文本的权限。",403);
      }
      if (independentReviewers.length) {
        if (!this.runtime.agentTasks) throw new VideoError("独立核验需要可用的原生 Agent 投递服务。", 409);
        assertIndependentReviewers(independentReviewers, new Map(snapshot.graph.nodes.map(node => [node.id, node])), binding);
      }
      if (preview) return;

      if (snapshot.graph.nodes.some(node => selected.has(node.id) && node.config.unresolved)) throw new VideoError("导入流程仍有未解析的命令、目标或检查项，请先补齐转换报告中的缺项。",409);
      const requiresCliImage = snapshot.graph.nodes.some(node =>
        selected.has(node.id) && node.enabled !== false && node.kind === "generate" && isCliImageModel(node.config.command?.model));
      if (requiresCliImage && !access?.cliImageAllowed) throw new VideoError("当前请求没有调用本机 CLI 生图的权限。", 403);
      const agents = snapshot.graph.nodes.filter(node => selected.has(node.id) && node.enabled !== false && node.kind === "agent");
      if (access?.modelSharing) {
        for (const node of selectedNodes.filter(node => node.enabled !== false)) {
          const { cli, command, apiModelId, textOutput } = node.config;
          if (node.kind === "agent" && cli && textOutput && (!cli.model || !access.modelSharing("llm", cliImageModelId(cli.provider, cli.model))))
            throw new VideoError("此电脑未提供所选 CLI 文字模型。", 403);
          if (node.kind === "agent" && apiModelId && !access.modelSharing("llm", `api:${apiModelId}`))
            throw new VideoError("此电脑未提供所选 API 文字模型。", 403);
          if (node.kind === "generate" && isCliImageModel(command?.model) && !node.config.deviceId && !access.modelSharing("image", command.model))
            throw new VideoError("此电脑未提供所选 CLI 生图模型。", 403);
          if (node.kind === "generate" && isHostedVideo(command?.model) && !node.config.deviceId && !access.modelSharing("video", command.model))
            throw new VideoError("此电脑未提供所选 API 视频模型。", 403);
        }
      }
      for (const node of agents) {
        delete node.config.manualContent;
        if (body.nodeId !== node.id && node.config.textOutput && typeof node.config.text === "string" && !node.config.textPrompt?.trim() && !node.config.cli && !node.config.apiModelId && !node.config.agentBindingKey && !node.config.target)
          node.config.manualContent = true;
      }
      const modelServicesAllowed = access?.modelServicesAllowed === true || inheritedModelAccess;
      const speechNodes = selectedNodes.filter(node => node.enabled !== false && isSpeechStep(node));
      if (speechNodes.length) {
        if (!modelServicesAllowed || access?.modelSharing || internal?.searchServiceIds)
          throw new VideoError('工作流音频生成只对本机模型调用开放。', 403);
        if (!binding.roots.output) throw new VideoError('音频步骤需要工作区输出目录。', 409);
        if (!this.runtime.workbenchSpeech) throw new VideoError('工作台未连接本机语音服务。', 503);
        for (const node of speechNodes) validateSpeechStep(node);
      }
      const hostedNodes = snapshot.graph.nodes.filter(node => selected.has(node.id) && node.enabled !== false && node.kind === "generate" && isHostedVideo(node.config.command?.model));
      for (const node of selectedNodes.filter(node => node.enabled !== false && node.config.itemList)) {
        const model = node.config.command.model;
        if (isHostedVideo(model) || this.media.catalog?.models?.find(row => row.id === model)?.mode === "video")
          throw new VideoError("按清单执行请选择图像模型。", 400);
      }
      if (hostedNodes.length) {
        if (!modelServicesAllowed) throw new VideoError("当前请求没有调用云端视频模型的权限。", 403);
        const models = await this.media.videoModels?.listModels();
        if (!models) throw new VideoError("视频模型服务暂不可用。", 503);
        for (const node of hostedNodes) {
          try {
            const copy = structuredClone(node);
            validateHostedVideoNodes([copy], models, hostedCommand, snapshot, hostedRules);
            node.config.command = copy.config.command;
            const target = node.config.legacyCardId || node.id;
            if (snapshot.mediaLinks) snapshot.mediaLinks = snapshot.mediaLinks.filter(link => link.parameter === undefined || link.to !== target);
          } catch (error) {
            if (!scoped) throw new VideoError(error.message, 400);
            inputErrors[node.id] = error.message;
          }
        }
      }
      const modelNodes = agents.filter(node => node.config.apiModelId);
      if (modelNodes.length && !modelServicesAllowed) throw new VideoError("当前请求没有调用本机 API 模型的权限。", 403);
      if (modelNodes.length && !this.modelServices) throw new VideoError("模型服务暂不可用。", 503);
      const contentLinks = canvas.mediaLinks ?? [];
      const receivesContent = new Set(contentLinks.map(link => link.to));
      const searchNodes = selectedNodes.filter(node => node.kind === "web-search" && node.enabled !== false);
      const searchSelections = Object.create(null);
      const searchIds = new Set(searchNodes.map(node => node.config.searchServiceId).filter(Boolean));
      const searchAllowed = access?.modelSharing ?? (internal?.searchServiceIds
        ? (_kind, id) => internal.searchServiceIds.includes(id.slice(4)) : undefined);
      const hasChildCanvas = selectedNodes.some(node => node.kind === "canvas" && node.enabled !== false);
      let searchServices;
      if (modelServicesAllowed && (searchIds.size || hasChildCanvas && searchAllowed))
        searchServices = await this.modelServices?.listSearch?.(searchAllowed, { pooled: true }) ?? [];
      if (searchNodes.length) {
        if (!modelServicesAllowed) throw new VideoError("当前请求没有调用联网搜索服务的权限。", 403);
        if (!this.modelServices?.selectSearch || !this.modelServices.search) throw new VideoError("当前模型服务尚未提供工作台联网搜索。", 503);
        for (const node of searchNodes) {
          if (!node.config.query.trim() && !receivesContent.has(node.id)) throw new VideoError(`${node.title || "联网搜索"}：请填写搜索词或连接上游文本。`, 400);
        }
        const automatic = searchNodes.some(node => !node.config.searchServiceId)
          ? await this.modelServices.selectSearch(searchAllowed, { pooled: true }) : undefined;
        const services = new Map(searchServices?.flatMap(service =>
          [service.id, ...(service.aliases ?? [])].map(id => [id, service])));
        for (const node of searchNodes) {
          const id = node.config.searchServiceId;
          const selection = id ? services.get(id) : automatic;
          if (!selection) throw new VideoError(id
            ? `${node.title || "联网搜索"}：所选搜索服务不可用，请重新选择。`
            : "没有已授权的搜索服务。请在 API 管理中配置搜索服务，或连接支持搜索的 Codex 订阅。", 409);
          const {id:serviceId, provider, kind, model, aliases} = selection;
          searchSelections[node.id] = {
            id:serviceId, kind, ...(provider ? {provider} : {}), ...(model ? {model} : {}), ...(aliases ? {aliases} : {}),
          };
        }
      }
      const useLiveContent = scoped || searchNodes.length > 0 || speechNodes.length > 0;
      if (!useLiveContent && agents.some(node => receivesContent.has(node.id))) {
        const { value } = await this.projects.readMediaEditor(projectId, canvasId, access, canvas.revision);
        const results = canvas.graph.nodes.filter(producesWorkbenchText)
          .map(node => ({ id: node.id, kind: "text", text: typeof node.config.text === "string" ? node.config.text : node.textPreview?.text, generated: true }));
        const sources = [...(value?.items ?? []), ...results];
        for (const node of agents) {
          const linkedFiles = [];
          for (const link of contentLinks.filter(link=>link.to===node.id)) {
            const media = value?.items.find(item=>item.id===link.from);
            if (!media || media.kind === "text") continue;
            if (!node.config.apiModelId && !(node.config.textOutput && node.config.cli && media.kind === "image")) throw new VideoError("所选执行端不支持此媒体附件。",409);
            if (media.kind === "audio" && !media.asset?.id) {
              const draft = value?.audio?.find(row => Array.isArray(row) && row[0] === media.id)?.[1]?.__rabiAudio;
              const prefix = typeof draft === "string" && /^data:audio\/(?:x-)?wav(?:e)?;base64,/i.exec(draft);
              if (prefix && draft.length <= 24 * 1024 ** 2) {
                linkedFiles.push({ key:link.from, name:media.title || "音频", kind:"audio", draftAudio:draft.slice(prefix[0].length) });
                continue;
              }
            }
            if (!media.asset?.id && !media.jobId) throw new VideoError("上游媒体尚无可用结果。",409);
            linkedFiles.push({key:link.from,name:media.title || media.kind,kind:media.kind,assetId:media.asset?.id,jobId:media.jobId});
          }
          if (linkedFiles.length) node.config.attachments = [...(node.config.attachments ?? []),...linkedFiles];
          const context = resolveLinkedText(sources, contentLinks, node.id);
          if (context.length > TEXT_LIMIT_CHARS) throw new VideoError(`连入的文本超过 ${TEXT_LIMIT_CHARS.toLocaleString("en-US")} 字符，请缩短后运行。`, 400);
          if (context) node.config.linkedMediaContext = context;
        }
      }
      for (const node of agents.filter(node => !node.config.manualContent && typeof node.config.textPrompt === "string")) {
        try {
          const target = agentTarget(node, binding), source = agentSource(node, binding);
          if (!node.config.cli && !node.config.apiModelId && (!this.runtime.agentTasks || !target?.threadId || !target.agentAdapter || !source?.sourceThreadId || !source.sourceAgentType)) throw new VideoError("请先为此节点选择模型或 Agent 会话。", 409);
          // 2026-12-06：有 briefRef 时正文由 Manager 从上下文包读入，不再要求 textPrompt 非空。
          if (!(useLiveContent && receivesContent.has(node.id)) && !node.config.textPrompt.trim() && !node.config.briefRef && !node.config.linkedMediaContext && !node.config.attachments?.length && !node.config.text?.trim()) throw new VideoError("请输入提示词、指定任务书或连接有内容的文本。", 400);
        } catch (error) {
          if (!scoped) throw error;
          inputErrors[node.id] = error.message;
        }
      }
      for (const node of agents.filter(node => node.config.cli)) {
        try { await this.resolveCli(node,binding); }
        catch (error) {
          if (!scoped) throw new VideoError(`${node.title || "Agent"}：${error.message}`, 409);
          inputErrors[node.id] = error.message;
        }
      }
      if (agents.some(node => !node.config.apiModelId && node.config.attachments?.some(file => file.kind !== "text" && !(node.config.textOutput && node.config.cli && file.kind === "image")))) {
        throw new VideoError("请为媒体附件选择支持该类型的语言模型服务。", 409);
      }
      const apiModelRevisions = Object.create(null);
      for (const id of new Set(modelNodes.map(node => node.config.apiModelId))) {
        try { apiModelRevisions[id] = await this.modelServices.revision(id); }
        catch { throw new VideoError("所选 API 模型不可用，请在模型服务检查连接。", 409); }
      }
      // A sub-canvas node names another canvas and the parameters to hand it. Validate the
      // reference now, so a typo fails before the run starts instead of at that node.
      for (const node of snapshot.graph.nodes.filter(node => selected.has(node.id) && node.kind === "canvas")) {
        const target = node.config.canvasId;
        if (typeof target !== "string" || !target.trim()) throw new VideoError(`${node.title || "子画布"}：请选择要运行的画布。`, 409);
        if (target === canvasId) throw new VideoError(`${node.title || "子画布"}：不能调用自己。`, 409);
        if (canvasAncestors.includes(target)) throw new VideoError(`${node.title || "子画布"}：不能循环调用上级画布。`, 409);
        await this.projects.readCanvas(projectId, target, access).catch(() => { throw new VideoError(`${node.title || "子画布"}：被调用的画布不存在。`, 409); });
      }
      const run = { id: body.id, intent, projectId, canvasId, projectRevision: project.revision, canvasRevision: canvas.revision,
        generation: this.runtime.generation, machineId: this.runtime.machineId, createdAt: timestamp(), state: "running", snapshot,
        binding: structuredClone(binding), selected: [...selected], scoped, dependencyLinks: canvas.mediaLinks ?? [], attempts: {}, sequence: 0,
        ...(independentDate ? { independentDate } : {}),
        ...(canvasAncestors.length ? { canvasAncestors } : {}),
        // Older receipts used true and did not archive read-only text.
        textVersionsTracked: !independent && this.textVersions ? 2 : false,
        ...(requiresCliImage ? { cliImageAllowed: true } : {}), ...(modelServicesAllowed ? { modelServicesAllowed: true } : {}),
        ...(modelNodes.length ? { apiModelRevisions } : {}),
        ...(searchNodes.length ? { searchSelections } : {}),
        ...(hasChildCanvas && searchAllowed && searchServices ? {
          childSearchServiceIds: searchServices.flatMap(service => service.aliases ?? [service.id]),
        } : {}),
        ...(previous ? { resumedFromRunId: previous.id } : {}) };
      if (autoPrerequisites) {
        run.scopedInputs = scopedInputs;
        if (outputBaselines) run.outputBaselines = outputBaselines;
      } else if (useLiveContent || (singleTarget && body.upstreamMode === "rerun")) {
        run.scopedInputs = await prepareScopedInputs(this, run, canvas, access);
      }
      if ((targetOnly && !autoPrerequisites) || body.updatedFromNodeId !== undefined) {
        Object.assign(inputErrors, await this.checkExternalControl(run, graph.incoming, access));
      }
      run.frozenInputs={};
      for(const node of snapshot.graph.nodes.filter(node=>selected.has(node.id))) {
        const refs=[...(node.inputs||[]).filter(input=>input.ref).map(input=>input.ref),...agentFileRefs(node),node.config.itemList?.source.ref].filter(Boolean);
        try {
          run.frozenInputs[node.id]=await Promise.all(refs.map(async ref=>({ref,...await fingerprint(binding.roots[ref.root],ref.path)})));
        } catch (error) {
          if (!scoped) throw error;
          inputErrors[node.id] = error.message;
        }
      }
      for (const id of graph.order.filter(id => selected.has(id))) run.attempts[id] = { id: randomUUID(), nodeId: id, state: "pending" };
      if (selectedNodes.some(node => node.config.itemList)) run.itemAttempts = {};
      for (const [validator, { edge, region }] of graph.repairs) if (region.every(id => selected.has(id))) {
        run.roundHistory ??= {};
        for (const id of region) Object.assign(run.attempts[id], { instanceKey: "1", index: 0 });
        run.attempts[validator].maxRounds = edge.maxRounds;
      }
      for (const [id, reason] of Object.entries(inputErrors)) Object.assign(run.attempts[id], {state:"blocked",reason});
      run.resources = resources;
      return { run, previous };
    };
    let timer;
    const preparationTimeout = this.runtime.getTimeoutMs?.("backend.manager.workbench.runPrepare", 20000) ?? 20000;
    let keepRuntimeCanvas = false;
    const preparation = prepare();
    try {
      const prepared = await Promise.race([
        preparation,
        new Promise((_, reject) => {
          timer = setTimeout(() => {
            this.runtime.auditWorkbench?.("workbench_run_prepare_timeout", body.id, "failed");
            reject(new VideoError("准备运行超时，尚未启动节点。请重试。", 408));
          }, preparationTimeout);
        }),
      ]).finally(() => clearTimeout(timer));
      if (!prepared || prepared.existing) return prepared?.existing;
      const { run, previous } = prepared;
      const commit = async () => {
        access?.beforeMutation();
        if (this.closing || this.runtime.readOnly) throw new VideoError("运行拥有者不可用或只读。", 423);
        const existing = await existingRun();
        if (existing) return existing;
        const current = await this.projects.readCanvas(projectId, canvasId, access);
        if (run.canvasRevision !== current.revision) throw new VideoError("画布已更新，请重读后运行。", 409);
        const earlier = this.queuedRuns().find(row => row.projectId === projectId && row.canvasId === canvasId);
        if (earlier && !independent && !queueDirect)
          throw new VideoError("画布已有排队运行，请使用直接运行加入队列。", 409);
        let acquired;
        if (!earlier || independent) acquired = await this.reserveRun(run, queueDirect);
        if (!acquired) {
          run.state = "queued";
          run.queuedAt = Math.max(Date.now(), (this.queuedRuns().at(-1)?.queuedAt ?? 0) + 1);
        }
        try {
          access?.beforeMutation();
          if (this.closing || this.runtime.readOnly) throw new VideoError("运行拥有者不可用或只读。", 423);
          // Reservation can settle the original execution, but an unresolved source
          // is not ordinary contention: a resume must never wait in the queue for it.
          if (previous && this.admission.hasUnsettled(previous.id))
            throw new VideoError("原执行尚未确认结束，请在原运行中核对执行证据后再续跑。", 409);
          await this.persist(run);
          keepRuntimeCanvas = Boolean(runtimeCanvas);
          this.runs.set(run.id, run);
        } catch (error) { if (acquired) await this.removeAcquiredResources(acquired); throw error; }
        if (acquired) await this.launchRun(run, previous);
        else this.wakeQueuedRuns();
        return structuredClone(run);
      };
      return await (internal?.key === insideAdmission ? commit() : this.serializeStart(commit));
    } finally {
      if (independent && !keepRuntimeCanvas) void preparation.catch(() => {}).then(async () => {
        if (!runtimeCanvas) return;
        const parent = path.dirname(runtimeCanvas);
        if (parent === path.join(this.root, "runtime-canvases", path.basename(parent)))
          await fs.rm(runtimeCanvas, { recursive: true, force: true });
      }).catch(() => this.noteRecordIssue(body.id, "runtime_canvas_cleanup_failed", "runs"));
    }
  }
  queuedRuns() {
    return [...this.admission.queued].map(id => this.runs.get(id)).filter(Boolean)
      .sort((a, b) => a.queuedAt - b.queuedAt);
  }
  async reserveRun(run, allowQueue) {
    try {
      await this.assertAvailable(run.resources);
      return await this.acquireResources(run);
    } catch (error) {
      if (!allowQueue || error.status !== 409) throw error;
    }
  }
  async launchRun(run, previous) {
    await this.log(run, { stream: "status", kind: "scope", text: this.scopeLine(run) }).catch(() => {});
    this.pump(run, previous);
  }
  wakeQueuedRuns() {
    if (this.closing || this.runtime.readOnly || !this.admission.queued.size) return;
    void this.serializeStart(async () => {
      const canvases = new Set();
      for (const run of this.queuedRuns()) {
        if (this.closing) return;
        const key = `${run.projectId}/${run.canvasId}`;
        if (canvases.has(key)) continue;
        canvases.add(key);
        try {
          const previous = run.resumedFromRunId ? await this.readRecord(run.resumedFromRunId) : undefined;
          const acquired = await this.reserveRun(run, true);
          if (!acquired) continue;
          if (this.closing) {
            await this.removeAcquiredResources(acquired);
            return;
          }
          const next = { ...run, state: "running", generation: this.runtime.generation, machineId: this.runtime.machineId };
          try { await this.persist(next); }
          catch (error) { await this.removeAcquiredResources(acquired); throw error; }
          this.runs.set(run.id, next);
          await this.launchRun(next, previous);
        } catch {
          this.noteRecordIssue(run.id, "queued_run_start_failed", "runs");
        }
      }
    }).catch(() => this.noteRecordIssue("queue", "queued_run_start_failed", "runs"));
  }
  async acquireResources(run) {
    const acquired = [];
    try {
      for (const resource of run.resources) {
        const directory = path.join(this.root, "locks", hash(resource));
        await fs.mkdir(path.dirname(directory), { recursive: true });
        try { await fs.mkdir(directory); }
        catch (error) { if (error.code === "EEXIST") throw new VideoError("画布或业务期次仍被原运行持有。", 409); throw error; }
        acquired.push(directory);
        await this.atomic(path.join(directory, "owner.json"), { runId: run.id, resource, machineId: run.machineId });
      }
      return acquired;
    } catch (error) { await this.removeAcquiredResources(acquired); throw error; }
  }
  async removeAcquiredResources(directories) {
    for (const directory of directories) {
      await fs.unlink(path.join(directory, "owner.json")).catch(missing);
      await fs.rmdir(directory);
    }
  }
  async retryItem(projectId, canvasId, body, access) {
    const { resumeRunId, nodeId, instanceKey, attemptId } = body;
    this.projects.id(resumeRunId);
    this.projects.id(attemptId);
    const current = await this.readRecord(resumeRunId);
    if (current.projectId !== projectId || current.canvasId !== canvasId) throw new VideoError("原运行不属于此画布。", 404);
    const previousRequest = current.itemRetries?.[body.id];
    const intent = hash({ projectId, canvasId, resumeRunId, nodeId, instanceKey, attemptId, revision: body.revision });
    if (previousRequest) {
      if (previousRequest !== intent) throw new VideoError("重跑请求身份已用于不同参数。", 409);
      return this.read(current.id);
    }
    const items = Object.hasOwn(current.itemAttempts ?? {}, nodeId) && current.itemAttempts[nodeId];
    const index = items ? items.findIndex(row => row.instanceKey === instanceKey) : -1;
    const old = items?.[index];
    const node = current.snapshot.graph.nodes.find(row => row.id === nodeId);
    if (!old || old.id !== attemptId || !["failed", "blocked"].includes(old.state)) throw new VideoError("清单项已更新，或当前状态不能重跑。", 409);
    if (current.cancelRequested || !terminalRuns.has(current.state) || this.admission.hasUnsettled(current.id))
      throw new VideoError("请先等原运行和媒体请求结束。", 409);
    await this.flights.get(current.id);
    if (current.canvasRevision !== body.revision) throw new VideoError("重跑须使用父运行的画布修订。", 409);
    const { model } = node.config.command;
    if (isCliImageModel(model) && (!access?.cliImageAllowed || !node.config.deviceId && access.modelSharing && !access.modelSharing("image", model)))
      throw new VideoError("当前请求无权调用该图像模型。", 403);
    const next = structuredClone(current);
    const { item, inputEvidence } = old;
    next.itemAttempts[nodeId][index] = { id: randomUUID(), nodeId, instanceKey, index, item, inputEvidence, state: "pending", previousAttemptId: old.id };
    next.itemRetries = { ...next.itemRetries, [body.id]: intent };
    next.attempts[nodeId].state = "pending";
    delete next.attempts[nodeId].finishedAt;
    delete next.attempts[nodeId].reason;
    const { incoming, repairs } = validateCanvas(next.snapshot, this.projects.definition);
    const dependencies = scopedDependencies(next.snapshot, next.selected, incoming, next.dependencyLinks, parents => repairBarriers(parents, repairs));
    const changed = new Set([nodeId]);
    for (let grew = true; grew;) {
      grew = false;
      for (const [id, parents] of dependencies) {
        if (changed.has(id) || ![...parents].some(parent => changed.has(parent))) continue;
        const attempt = next.attempts[id];
        if (attempt.state !== "blocked" || attempt.startedAt) continue;
        attempt.state = "pending";
        delete attempt.reason;
        changed.add(id);
        grew = true;
      }
    }
    next.state = "running";
    await this.assertAvailable(next.resources);
    const acquired = await this.acquireResources(next);
    try {
      access?.beforeMutation();
      if (this.closing) throw new VideoError("运行拥有者正在停止。", 423);
      await this.persist(next);
    } catch (error) { await this.removeAcquiredResources(acquired); throw error; }
    this.releases.delete(next.id);
    this.runs.set(next.id, next);
    this.pump(next);
    return this.read(next.id);
  }
  async *comparableRunRecords(run, access) {
    const history = [];
    let cursor;
    do {
      const page = await this.list(run.projectId, run.canvasId, { limit:100, cursor });
      history.push(...page.runs);
      cursor = page.nextCursor;
    } while (cursor);
    history.sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id));
    for (const row of history) {
      access?.assert();
      if (!terminalRuns.has(row.state)) continue;
      const source = await this.readRecord(row.id).catch(error => {
        if (![404, 409].includes(error.status)) throw error;
      });
      if (!source || source.independentDate || source.machineId !== run.machineId ||
          source.snapshot.workspaceBindingKey !== run.snapshot.workspaceBindingKey ||
          !sameCanvasValue(source.binding, run.binding) || !sameCanvasValue(source.snapshot.variables, run.snapshot.variables)) continue;
      yield source;
    }
  }
  async selectMissingPrerequisites(run, selected, canvas, graph, access) {
    const history = new Map();
    for (;;) {
      run.selected = [...selected];
      run.scopedInputs = await prepareScopedInputs(this, run, canvas, access, history);
      const add = new Set();
      const include = producerId => {
        const producer = graph.nodes.get(producerId);
        if (!producer || producer.enabled === false || (producer.kind === "asset" && producer.config.legacyCardId) || selected.has(producerId)) return false;
        add.add(producerId);
        return true;
      };
      for (const targetId of selected) {
        const target = graph.nodes.get(targetId);
        if (target.enabled === false) continue;
        const entry = run.scopedInputs[targetId];
        const hasArtifact = (from, key) => entry?.artifacts?.[from]?.artifacts.some(row => row.key === key);
        for (const input of target.inputs ?? []) {
          if (input.producerNodeId && !hasArtifact(input.producerNodeId, input.artifactKey)) include(input.producerNodeId);
        }
        const list = target.config.itemList?.source;
        if (list?.producerNodeId && (list.artifactKey ? !hasArtifact(list.producerNodeId, list.artifactKey) : !entry?.listSource?.outputText?.trim())) include(list.producerNodeId);
        for (const source of entry?.sources ?? []) {
          const producer = graph.nodes.get(source.id);
          if (source.current || source.manual) continue;
          if (source.kind === "text" ? producesWorkbenchText(producer) && !source.text?.trim() :
              producer?.kind === "generate" && !source.assetId && !source.jobId && !source.draftAudio) include(source.id);
        }
      }
      const errors = await this.checkExternalControl(run, graph.incoming, access, edge => {
        const artifactSource = run.scopedInputs[edge.to]?.artifacts?.[edge.from];
        if (!edge.waitForItems && artifactSource?.artifacts.length) return true;
        return graph.nodes.get(edge.to)?.enabled !== false && include(edge.from);
      });
      if (!add.size) return { inputs: run.scopedInputs, errors, outputBaselines: run.outputBaselines };
      for (const producer of add) selected.add(producer);
    }
  }
  async checkExternalControl(run, incoming, access, recover) {
    const selected = new Set(run.selected);
    const external = run.selected.flatMap(id => incoming.get(id).filter(edge => !selected.has(edge.from)));
    const needed = new Set(external.map(edge => edge.from));
    const nodes = new Map(run.snapshot.graph.nodes.map(node => [node.id, node]));
    const states = new Map();
    if (!needed.size) return {};
    for await (const source of this.comparableRunRecords(run, access)) {
      for (const id of needed) {
        const attempt = source.attempts[id];
        if (!attempt || !this.projects.definition.nodeStates[attempt.state]?.terminal) continue;
        if (!["succeeded", "skipped"].includes(attempt.state) && !attempt.startedAt && !attempt.dispatchStarted) continue;
        if (!recover) needed.delete(id);
        const before = source.snapshot.graph.nodes.find(node => node.id === id);
        if (!before || !sameExecutionNode(before, nodes.get(id), attempt.outputText) ||
            !sameCanvasValue(incomingConditions(run, id), incomingConditions(source, id))) continue;
        try {
          for (const row of attempt.inputEvidence ?? []) {
            const ref = row.ref ?? row;
            const location = this.artifactLocation(run, ref);
            const current = await fingerprint(location.root, location.path);
            if (current.sha256 !== row.sha256 || current.bytes !== row.bytes) throw new Error("前置材料已变化。");
          }
          if (!states.has(id) || attempt.state === "succeeded") states.set(id, attempt.state);
          if (attempt.state === "succeeded") needed.delete(id);
        } catch { /* The external prerequisite has no current compatible receipt. */ }
      }
      if (!needed.size) break;
    }
    const errors = Object.create(null);
    for (const { from, to, condition, allowSkip, waitForItems } of external) {
      const state = states.get(from);
      if (waitForItems) {
        if (!recover?.({ from, to, waitForItems })) errors[to] = "前 N 项等待需要在同一运行中选择清单与后继节点。";
        continue;
      }
      const accepted = state === "skipped" ? condition === "completed" && allowSkip : state && (condition === "completed" || state === "succeeded");
      if (!accepted && !recover?.({ from, to })) errors[to] ??= `前置节点「${nodes.get(from)?.title || from}」缺少有效运行结果。`;
    }
    return errors;
  }
  async reusableUpstreamAttempt(run, node, inputEvidence, parentIds, source) {
    const pin = run.upstreamReuse?.[node.id], old = source?.attempts[node.id];
    if (!pin || old?.id !== pin.attemptId || old.state !== "succeeded") return;
    const original = source.snapshot.graph.nodes.find(candidate => candidate.id === node.id);
    if (!original || !sameCanvasValue(incomingConditions(run, node.id), incomingConditions(source, node.id))) return;
    if ([...parentIds].some(parentId => {
      const parent = run.attempts[parentId], previousParent = source.attempts[parentId];
      return !parent?.reusedFromAttemptId || parent.reusedFromAttemptId !== originalAttemptId(previousParent);
    })) return;
    let originalNode;
    try { originalNode = resolveScopedContent(original, source.scopedInputs?.[node.id], source.attempts); }
    catch { return; }
    if (!sameExecutionNode(originalNode, node, old.outputText) ||
        !sameCanvasValue((old.inputEvidence ?? []).map(executionInput), inputEvidence.map(executionInput)) ||
        (node.config.apiModelId && source.apiModelRevisions?.[node.config.apiModelId] !== run.apiModelRevisions?.[node.config.apiModelId])) return;
    if (old.jobId && this.media.jobs.get(old.jobId)?.status !== "succeeded") return;
    const products = (old.artifacts ?? []).filter(artifact => !old.validation?.some(row => row.key === artifact.key && row.passed === false));
    try {
      if (old.parameterDocument) {
        const { ref, sha256, bytes } = old.parameterDocument;
        const settings = await fingerprint(run.binding.roots[ref.root], ref.path);
        if (settings.sha256 !== sha256 || settings.bytes !== bytes) return;
      }
      const artifacts = await Promise.all(products.map(row => this.currentArtifactEvidence(run.binding.roots[row.root], row)));
      return { old, artifacts };
    } catch { return; }
  }
  pump(run, previous, retryPreparedAgent = false) {
    if (this.runtime.readOnly || run.state === "queued") return;
    if (retryPreparedAgent) this.agentRetryRequests.add(run.id);
    if (this.flights.has(run.id)) {
      const wake = this.schedulerWake.get(run.id);
      if (wake) wake(); else this.repump.add(run.id);
      return this.flights.get(run.id);
    }
    const retryAgent = this.agentRetryRequests.delete(run.id);
    const flight = this.advance(run, previous, retryAgent).catch(async error => { run.state = "interrupted"; run.reason = error.message; await this.persist(run); }).finally(() => {this.flights.delete(run.id);if(this.repump.delete(run.id)&&!terminalRuns.has(run.state)&&!run.cancelRequested&&!this.closing)this.pump(run);else this.agentRetryRequests.delete(run.id);});
    void flight.catch(error=>{run.state="interrupted";run.reason=error.message;try{this.runtime.auditWorkbench?.("workbench_run_persistence_failed",run.id,"failed");}catch{/* Original failure remains queryable in memory; retirement still joins the rejected flight. */}});
    this.flights.set(run.id, flight); return flight;
  }
  observeAgentEvents() {
    if (this.runtime.readOnly || this.agentEventFlight || this.closing || !this.runtime.agentTasks?.events) return;
    const stream=this.runtime.agentTasks.events();if(!stream)return;
    this.agentEventStream=stream;
    this.agentEventFlight=(async()=>{for await(const frame of stream.frames){
      if(this.closing)break;
      if(frame.event!=='agent_requests_changed'&&frame.event!=='ready')continue;
      for (const run of this.runs.values()) {
        if (!liveAttempts(run).some(attempt => attempt.dispatchStarted && !attempt.completionConfirmed)) continue;
        if (run.cancelRequested) this.reconcileInBackground(run);
        else if (!terminalRuns.has(run.state)) this.pump(run);
      }
    }})().catch(error=>{if(!this.closing)this.recordIssues.push({scope:'agent-events',code:'subscription_interrupted'});}).finally(()=>{this.agentEventStream=undefined;this.agentEventFlight=undefined;});
  }
  async advance(run, previous, retryPreparedAgent) {
    const { nodes, incoming, repairs } = validateCanvas(run.snapshot, this.projects.definition);
    let barriers;
    const dependencies = scopedDependencies(run.snapshot, run.selected, incoming, run.dependencyLinks, parents => {
      barriers = repairBarriers(parents, repairs);
    });
    const prefix = new Map([...incoming].map(([id, edges]) => {
      const candidates = new Map();
      const fullWait = new Set();
      for (const edge of edges) {
        if (!edge.waitForItems) fullWait.add(edge.from);
        else if ((candidates.get(edge.from)?.waitForItems ?? 0) < edge.waitForItems) candidates.set(edge.from, edge);
      }
      for (const parent of fullWait) candidates.delete(parent);
      return [id, candidates];
    }));
    const earlyReady = (id, parent) => {
      const edge = prefix.get(id)?.get(parent);
      return edge && !barriers.get(id)?.includes(parent) && itemWaitSatisfied(run, edge);
    };
    const upstreamSources = new Map();
    const retryIds = new Set(retryPreparedAgent ? run.selected : []);
    const execute=async nodeId=>{for (const id of [nodeId]) {
      if (run.cancelRequested || this.closing) break;
      let node = nodes.get(id);
      const attempt = run.attempts[id];
      if (this.projects.definition.nodeStates[attempt.state]?.terminal) continue;
      if(node.kind==="agent"&&attempt.dispatchStarted){await this.agent(run,node,attempt,retryIds.delete(id));await this.persist(run);continue;}
      if (!run.scoped && Object.values(run.attempts).some(row => row.state === "failed" && nodes.get(row.nodeId).gate &&
          (!row.maxRounds || Number(row.instanceKey) >= row.maxRounds))) { attempt.state = "blocked"; attempt.reason = "gate_failed"; continue; }
      if (barriers.get(id)?.some(gate => run.attempts[gate].state !== "succeeded")) { attempt.state = "blocked"; attempt.reason = "repair_not_passed"; continue; }
      const edges = incoming.get(id).filter(edge => !run.scoped || Object.hasOwn(run.attempts, edge.from));
      if (edges.some(edge => {
        const parent = run.attempts[edge.from];
        if (!parent) return true;
        if (edge.waitForItems) return !itemWaitSatisfied(run, edge);
        if (parent.state === "skipped") return !(edge.condition === "completed" && edge.allowSkip);
        return (edge.condition === "success" || nodes.get(edge.from)?.config.itemList) && parent.state !== "succeeded";
      })) { attempt.state = "blocked"; attempt.reason = "dependency_not_satisfied"; continue; }
      if (node.enabled === false) { attempt.state = "skipped"; continue; }
      const inputEvidence = [];
      try {
      node = resolveScopedContent(node, run.scopedInputs?.[id], run.attempts);
      const listInputs = Object.fromEntries([...dependencies.get(id)].flatMap(parent => {
        if (!Object.hasOwn(run.itemAttempts ?? {}, parent)) return [];
        if (!earlyReady(id, parent) && run.attempts[parent].state !== "succeeded") throw new Error("上游清单尚未满足等待条件。");
        const count = prefix.get(id)?.get(parent)?.waitForItems ?? run.itemAttempts[parent].length;
        return [[parent, run.itemAttempts[parent].slice(0, count).map(instanceSummary)]];
      }));
      if (Object.keys(listInputs).length) attempt.instanceInputs = listInputs;
      for (const input of node.inputs || []) {
        if (input.producerNodeId) {
          const parent = run.attempts[input.producerNodeId] ?? run.scopedInputs?.[id]?.artifacts?.[input.producerNodeId], artifact = parent?.artifacts?.filter(row => row.key === input.artifactKey);
          const listRows = Object.hasOwn(listInputs, input.producerNodeId) ? listInputs[input.producerNodeId] : undefined;
          const files = listRows ? run.itemAttempts[input.producerNodeId].slice(0, listRows.length).flatMap(row =>
            (row.artifacts ?? []).filter(file => file.key === input.artifactKey)) : artifact;
          if ((!listRows && parent?.state !== "succeeded") || !files?.length) throw new Error(`输入未就绪：${input.producerNodeId}/${input.artifactKey}`);
          for (const row of files) {
            const location = this.artifactLocation(run, row);
            const current=await fingerprint(location.root,location.path);
            if(current.sha256!==row.sha256||current.bytes!==row.bytes)throw new Error("上游产物在完成后发生变化。");
            inputEvidence.push({...row,...current});
          }
        } else {
          if (!input.ref || !run.binding.roots[input.ref.root]) throw new Error("输入绑定未配置。");
          inputEvidence.push({ ref: input.ref, ...await fingerprint(run.binding.roots[input.ref.root], input.ref.path) });
        }
      }
      for (const ref of agentFileRefs(node)) {
        inputEvidence.push({ref,...await fingerprint(run.binding.roots[ref.root],ref.path)});
      }
      for(const frozen of run.frozenInputs[id]||[]) {
        const listFile = node.config.itemList?.source.ref;
        if (listFile?.root === frozen.ref.root && listFile.path === frozen.ref.path) continue;
        const current=inputEvidence.find(row=>row.ref?.root===frozen.ref.root&&row.ref?.path===frozen.ref.path);
        if(!current || current.sha256!==frozen.sha256 || current.bytes!==frozen.bytes)throw new Error("输入在运行受理后发生变化。");
      }
      }catch(error){attempt.state="blocked";attempt.reason=error.message;continue;}
      attempt.signature = hash({ node, variables: run.snapshot.variables, binding: run.binding, inputs: inputEvidence,
        ...(node.config.apiModelId ? { modelServiceRevision: run.apiModelRevisions[node.config.apiModelId] } : {}) });
      const pin = run.upstreamReuse?.[id];
      if (pin) {
        if (!upstreamSources.has(pin.runId)) upstreamSources.set(pin.runId, this.readRecord(pin.runId).catch(() => undefined));
        const reusable = await this.reusableUpstreamAttempt(run, node, inputEvidence, dependencies.get(id), await upstreamSources.get(pin.runId));
        if (reusable && !run.cancelRequested && !this.closing) {
          const { old, artifacts } = reusable;
          Object.assign(attempt, { state: "succeeded", reusedFromAttemptId: old.id, reusedFromRunId: pin.runId, artifacts, inputEvidence,
            ...(old.validation ? { validation: old.validation } : {}),
            ...(old.jobId ? { jobId: old.jobId } : {}),
            ...(old.outputText !== undefined ? { outputText: old.outputText } : {}) });
          await this.log(run, { attemptId: attempt.id, nodeId: id, stream: "status", kind: "reuse",
            text: `✓ ${node.title || id} 复用有效前置结果` });
          await this.persist(run);
          continue;
        }
      }
      const old = previous?.attempts[id];
      const parentsReused = [...edges.map(edge => edge.from), ...(node.inputs || []).map(input => input.producerNodeId).filter(Boolean)].every(parentId => run.attempts[parentId]?.reusedFromAttemptId);
      if (!node.config.itemList && attempt.instanceKey === undefined && old?.state === "succeeded" && old.signature === attempt.signature && parentsReused) {
        const fingerprints = await Promise.all((old.artifacts || []).map(async row => ({ row, current: await fingerprint(run.binding.roots[row.root], row.path).catch(() => null) })));
        if (fingerprints.every(({ row, current }) => current?.sha256 === row.sha256 && current.bytes === row.bytes)) {
          attempt.state = "succeeded"; attempt.reusedFromAttemptId = old.id; attempt.artifacts = old.artifacts; attempt.validation = old.validation;
          if (old.jobId) attempt.jobId = old.jobId;
          if (old.outputText !== undefined) attempt.outputText = old.outputText;
          await this.persist(run); continue;
        }
      }
      attempt.inputEvidence = inputEvidence;
      if (!node.config.itemList) attempt.baseline ??= await inspectRequirements(node.requirements, run.binding.roots);
      if (run.cancelRequested || this.closing) { attempt.state = "cancelled"; continue; }
      if (node.kind === "human") { attempt.state = "waiting_human"; await this.persist(run); continue; }
      if (needsApproval(node) && !attempt.confirmation) {
        const state = this.approvalState();
        if (attempt.state !== state || attempt.approval?.required !== true) {
          attempt.state = state;
          attempt.approval = { required: true, requestedAt: attempt.approval?.requestedAt ?? timestamp() };
          attempt.reason = "approval_required";
          await this.persist(run);
        }
        continue;
      }
      if (node.config.itemList) {
        await this.executeItemList(run, node, attempt);
        continue;
      }
      if (node.kind === "agent" && !node.config.manualContent && !node.config.cli && !node.config.apiModelId) {
        await this.agent(run,node,attempt); await this.persist(run); continue;
      }
      attempt.state = "running"; attempt.startedAt = timestamp();
      if (node.kind === "command" || node.kind === "agent" && node.config.cli && !node.config.manualContent &&
          !this.runtime.workbenchTextAdapters?.has(node.config.cli.provider)) attempt.localProcessDispatch = "preparing";
      await this.persist(run);
      if (run.cancelRequested || this.closing) { attempt.state = "cancelled"; continue; }
      await this.log(run, { attemptId: attempt.id, nodeId: node.id, stream: "status", kind: "start", text: this.startLine(node, run) });
      try {
        let receipt;
        if (node.kind === "asset") {
          const ref=node.config.ref;
          if(!ref?.root || !ref.path) throw new Error("资产节点缺少可核验的文件引用。");
          receipt={completed:true,asset:await fingerprint(run.binding.roots[ref.root],ref.path)};
        }
        else if (node.kind === "resource") {
          const refs = projectResourceRefs(node);
          if (!refs.length) throw new Error("请先填写至少一个项目资源路径。");
          const artifacts = [];
          for (const ref of refs) {
            try { artifacts.push({ ...ref, ...await fingerprint(run.binding.roots[ref.root], ref.path) }); }
            catch (error) { throw new Error(`无法读取项目资源 ${ref.path}：${error.code === "ENOENT" ? "文件不存在" : error.code || error.message}`); }
          }
          receipt = { completed: true, artifacts };
        }
        else if (node.kind === "agent" && node.config.manualContent) receipt = {completed:true,outputText:node.config.text};
        else if (node.kind === "command") receipt = await this.command(run, node, attempt);
        else if (node.kind === "canvas") receipt = await this.subCanvas(run, node, attempt);
        else if (node.kind === "web-search") receipt = await this.webSearch(run, node, attempt);
        else if (node.kind === "agent" && node.config.cli) receipt = await this.cliAgent(run, node, attempt);
        else if (node.kind === "agent" && node.config.apiModelId) receipt = await this.apiModelText(run, node, attempt);
        else if (isSpeechStep(node)) {
          const controller = new AbortController();
          this.modelRequests.set(attempt.id, controller);
          try {
            if (run.cancelRequested || this.closing) controller.abort();
            receipt = await executeSpeechStep(this.runtime, run, node, attempt, controller.signal,
              artifact => this.artifactLocation(run, artifact),
              progress => { attempt.progress = { ...progress, at: timestamp() }; this.noteActivity(run, attempt); });
          } finally { this.modelRequests.delete(attempt.id); }
        }
        else if (node.kind === "generate") {
          receipt = await this.executeGeneration(run, node, attempt);
          if (!receipt) continue;
        } else throw new Error("节点能力不可执行。");
        if (run.cancelRequested || this.closing) { attempt.state = "cancelled"; delete attempt.uncertain; continue; }
        if (!receipt.completed) throw new Error("执行未取得完成证据。");
        Object.assign(attempt, await validateArtifacts(node, run.binding.roots, attempt.baseline, receipt, attempt.id, run.machineId));
        if (receipt.collectedArtifacts) {
          const verifiedKeys = new Set(attempt.validation.filter(row => row.passed).map(row => row.key));
          const declared = attempt.artifacts.filter(file => verifiedKeys.has(file.key));
          attempt.artifacts.push(...await mergeCommandArtifacts(run.binding.roots, declared, receipt.collectedArtifacts));
          delete receipt.collectedArtifacts;
        }
        if (receipt.outputText !== undefined) attempt.outputText = receipt.outputText;
        await this.archiveAgentReply(run, node, attempt, receipt.agentReply ?? receipt.outputText);
        if(node.kind==="asset")attempt.artifacts.push({artifactId:randomUUID(),attemptId:attempt.id,machineId:run.machineId,key:node.config.artifactKey||"asset",root:node.config.ref.root,path:node.config.ref.path,...receipt.asset});
        if (node.kind === "resource") attempt.artifacts.push(...receipt.artifacts.map(file => ({ ...file, artifactId: randomUUID(), attemptId: attempt.id, machineId: run.machineId })));
        attempt.receipt = receipt; attempt.state = "succeeded";
      } catch (error) { attempt.state = error.uncertain?"interrupted":run.cancelRequested ? "cancelled" : "failed";if(error.uncertain)attempt.uncertain=true;attempt.reason = error.message; }
      attempt.finishedAt = timestamp();
      await this.log(run, { attemptId: attempt.id, nodeId: node.id, stream: "status", kind: attempt.state === "succeeded" ? "finish" : "error", text: this.finishLine(node, attempt) });
      await this.archiveNodeResult(run, node, attempt).catch(() => this.runtime.auditWorkbench?.("workbench_node_result_archive_failed", attempt.id, "failed"));
      await this.archiveTextVersions(run, node, attempt);
      await this.persist(run);
    }};
    await advanceReadyNodes({
      parents: dependencies,
      nodes, attempts: run.attempts,
      isTerminal: attempt => this.projects.definition.nodeStates[attempt.state]?.terminal,
      exclusive: collectsCommandArtifacts,
      earlyReady,
      stopping: () => run.cancelRequested || this.closing,
      execute: async id => {
        await execute(id);
        const validator = run.attempts[id], repair = repairs.get(id);
        if (!validator.maxRounds || validator.state !== "failed" || !repair || run.cancelRequested || this.closing) return;
        const round = Number(validator.instanceKey);
        if (round >= validator.maxRounds) return;
        const feedback = { validatorNodeId: id, attemptId: validator.id, round, error: validator.reason };
        const staged = await Promise.all(repair.region.map(member => this.archiveRoundArtifacts(run, run.attempts[member])));
        if (run.cancelRequested || this.closing) return;
        for (const [index, member] of repair.region.entries()) {
          const old = run.attempts[member];
          if (staged[index]?.length) old.artifacts = staged[index];
          (run.roundHistory[member] ??= []).push(old);
          run.attempts[member] = { id: randomUUID(), nodeId: member, instanceKey: String(round + 1), index: round, state: "pending",
            ...(member === id ? { maxRounds: validator.maxRounds, repairFeedback: feedback } : {}),
            ...(member === repair.edge.to ? { repairFeedback: feedback } : {}) };
        }
        await this.persist(run);
        this.schedulerWake.get(run.id)?.();
      }, subscribe: notify => {
        this.schedulerWake.set(run.id, () => {
          if (this.agentRetryRequests.delete(run.id)) for (const id of run.selected) retryIds.add(id);
          notify();
        });
        return () => this.schedulerWake.delete(run.id);
      },
    });
    this.summarize(run); await this.persist(run);
    if (terminalRuns.has(run.state) && !this.admission.hasUnsettled(run.id)) await this.release(run);
  }
  async archiveAgentReply(run, node, attempt, reply) {
    if (typeof reply !== "string" || !reply.trim() || !includesAgentReplyArtifact(node)) return;
    const verifiedKeys = new Set(attempt.validation.filter(row => row.passed).map(row => row.key));
    const hasOtherProducts = attempt.artifacts.some(row => verifiedKeys.has(row.key));
    if (!includesAgentReplyArtifact(node, hasOtherProducts)) return;
    const root = run.binding.roots.canvas;
    const relative = `run-artifacts/${run.id}/${attempt.id}/${AGENT_REPLY_FILENAME}`;
    const file = path.join(root, relative);
    await this.projects.safeParent(file);
    await this.atomicContent(file, reply);
    const evidence = await fingerprint(root, relative);
    attempt.artifacts.push({ ...evidence, artifactId: randomUUID(), attemptId: attempt.id, machineId: run.machineId,
      key: AGENT_REPLY_ARTIFACT_KEY, root: "canvas", path: relative });
    attempt.validation.push({ key: AGENT_REPLY_ARTIFACT_KEY, passed: true, required: false });
  }
  async archiveRoundArtifacts(run, attempt) {
    const archived = [];
    for (const artifact of attempt.artifacts ?? []) {
      const source = await ownedFile(run.binding.roots[artifact.root], artifact.path);
      const relative = `round-artifacts/${run.id}/${artifact.artifactId}${path.extname(source)}`;
      const target = path.join(this.root, relative);
      await fs.mkdir(path.dirname(target), { recursive: true });
      await fs.copyFile(source, target);
      const copied = await fingerprint(this.root, relative);
      if (copied.sha256 !== artifact.sha256 || copied.bytes !== artifact.bytes) throw new Error("返修产物在保存前发生变化。");
      archived.push({ ...artifact, sourcePath: artifact.path, root: "workbenchRunEvidence", path: relative });
    }
    return archived;
  }
  async executeGeneration(run, node, attempt) {
    if (!attempt.jobId) {
      attempt.jobId = node.config.jobId;
      if (!attempt.jobId && node.config.command) {
        attempt.mediaRequestStarted = true;
        await this.persist(run);
        if (run.cancelRequested || this.closing) {
          attempt.state = "cancelled";
          delete attempt.mediaRequestStarted;
          delete attempt.uncertain;
          delete attempt.reason;
          return;
        }
        try {
          const submitted = await this.media.submit(node.config.command, attempt.id, undefined, {
            deviceId: node.config.deviceId || "",
            modelCall: { source: "workbench", caller: node.title || node.id, reference: run.id },
            ...(run.cliImageAllowed ? { cliImageAllowed: true } : {}),
            ...(isHostedVideo(node.config.command.model) && run.modelServicesAllowed === true ? { modelServicesAllowed: true } : {}),
          });
          attempt.jobId = submitted.id;
        } catch (error) {
          const original = this.media.submissionReceipt?.(attempt.id);
          if (original) attempt.jobId = original.id;
          else {
            if (!error.status) error.uncertain = true;
            else { delete attempt.mediaRequestStarted; delete attempt.uncertain; }
            throw error;
          }
        }
      }
      if (!attempt.jobId) throw new Error("生成节点缺少生成参数或原媒体 jobId。");
      await this.persist(run);
    }
    if (run.cancelRequested || this.closing) { await this.cancelMedia(attempt); return; }
    const job = await this.waitForMedia(attempt.jobId, attempt.id);
    if (run.cancelRequested || this.closing) return;
    if (job.status !== "succeeded") {
      const failure = new Error(attempt.instanceKey !== undefined && job.error ? job.error : "原媒体任务未成功。");
      if (attempt.instanceKey !== undefined && job.status === "interrupted") failure.uncertain = true;
      throw failure;
    }
    if (attempt.instanceKey !== undefined) attempt.mediaPath = this.media.view?.(job)?.imageUrl;
    return { jobId: job.id, completed: true };
  }
  async executeItemList(run, node, aggregate) {
    let items = Object.hasOwn(run.itemAttempts, node.id) ? run.itemAttempts[node.id] : undefined;
    if (!items) {
      try { items = await readItemList(run, node, artifact => this.artifactLocation(run, artifact)); }
      catch (error) { aggregate.state = "failed"; aggregate.reason = error.message; return; }
      if (run.cancelRequested || this.closing) return;
      Object.defineProperty(run.itemAttempts, node.id, { value: items, enumerable: true, writable: true, configurable: true });
    }
    aggregate.state = "running";
    aggregate.startedAt ??= timestamp();
    await this.persist(run);
    const { concurrency = 1, onFailure = "continue" } = node.config.itemList;
    const queue = items.filter(row => row.state === "pending");
    let next = 0, stopped = onFailure === "stop" && items.some(row => row.state === "failed");
    // An explicit retry is a single-item queue, even after a prior stop.
    if (queue.length === 1 && queue[0].previousAttemptId) stopped = false;
    const worker = async () => {
      while (next < queue.length && !stopped && !run.cancelRequested && !this.closing) {
        const attempt = queue[next++];
        await this.executeItem(run, node, attempt);
        if (onFailure === "stop" && attempt.state !== "succeeded") stopped = true;
        this.schedulerWake.get(run.id)?.();
      }
    };
    const workers = await Promise.allSettled(Array.from({ length: Math.min(concurrency, queue.length) }, worker));
    const failure = workers.find(worker => worker.status === "rejected");
    if (failure) throw failure.reason;
    for (const attempt of queue.slice(next)) if (attempt.state === "pending") {
      attempt.state = run.cancelRequested || this.closing ? "cancelled" : "blocked";
      attempt.reason = "item_list_stopped";
    }
    const successful = items.filter(row => row.state === "succeeded");
    aggregate.artifacts = successful.flatMap(row => row.artifacts ?? []);
    aggregate.validation = successful.flatMap(row => row.validation ?? []);
    aggregate.finishedAt = timestamp();
    aggregate.state = run.cancelRequested || this.closing ? "cancelled" : items.some(row => row.uncertain) ? "interrupted"
      : successful.length === items.length ? "succeeded" : "failed";
    if (!items.length) aggregate.reason = "item_list_empty";
    await this.persist(run);
  }
  async executeItem(run, node, attempt) {
    attempt.state = "running";
    attempt.startedAt = timestamp();
    await this.persist(run);
    await this.log(run, { attemptId: attempt.id, nodeId: node.id, stream: "status", kind: "start", text: `${node.title || node.id} · ${attempt.instanceKey}` });
    try {
      const execution = itemExecutionNode(node, attempt);
      attempt.input = execution.config.command;
      for (const requirement of execution.requirements ?? []) relativeMaterialPath(requirement.path);
      attempt.baseline = await inspectRequirements(execution.requirements, run.binding.roots);
      if (run.cancelRequested || this.closing) { attempt.state = "cancelled"; return; }
      const receipt = await this.executeGeneration(run, execution, attempt);
      if (!receipt) return;
      if (run.cancelRequested || this.closing) { attempt.state = "cancelled"; return; }
      Object.assign(attempt, await validateArtifacts(execution, run.binding.roots, attempt.baseline, receipt, attempt.id, run.machineId));
      attempt.receipt = receipt;
      attempt.state = "succeeded";
    } catch (error) {
      attempt.reason = error.message;
      attempt.state = error.uncertain ? "interrupted" : run.cancelRequested ? "cancelled" : "failed";
      if (error.uncertain) attempt.uncertain = true;
    } finally {
      attempt.finishedAt = timestamp();
      await this.log(run, { attemptId: attempt.id, nodeId: node.id, stream: "status", kind: attempt.state, text: this.finishLine(node, attempt) });
      await this.persist(run);
    }
  }
  summarize(run) {
    const attempts = Object.values(run.attempts), nodes = new Map(run.snapshot.graph.nodes.map(node => [node.id, node]));
    run.failures = attempts.filter(row => ["failed", "blocked", "interrupted"].includes(row.state)).map(row => row.nodeId);
    run.waiting = attempts.filter(row => isWaitingHuman(row.state) || row.state === "waiting_agent").map(row => ({ nodeId: row.nodeId, state: row.state }));
    const failedGate = attempts.some(row => row.state === "failed" && nodes.get(row.nodeId).gate);
    const live = liveAttempts(run);
    const active = live.some(row => ["running", "cancelling"].includes(row.state)||row.state==="waiting_agent"&&row.dispatchStarted&&!row.completionConfirmed&&!preparedAgentCanRetry(row, row.originalReceipt));
    run.state = run.cancelRequested ? active || live.some(row => row.uncertain) ? "cancelling" : "cancelled"
      : active ? "running" : failedGate && (!run.scoped || !run.waiting.length) ? "failed"
      : attempts.some(row => row.state === "interrupted") ? "interrupted"
      : run.waiting.some(row => isWaitingHuman(row.state)) ? "waiting_human"
      : run.waiting.length ? "waiting_agent"
      : run.failures.length ? "completed_with_errors"
      : attempts.every(row => this.projects.definition.nodeStates[row.state]?.terminal) ? "succeeded" : "interrupted";
  }
  async applyCheckParameters(run,node,attempt) {
    const changes=node.config.checkOverrides;if(!changes||!Object.keys(changes).length)return;
    const sink=run.binding.parameterDocuments?.[node.config.checkParameterSink];
    if(!sink||!sink.group||!sink.ref)throw new Error('阈值配置未在执行电脑绑定。');
    const file=await ownedFile(run.binding.roots[sink.ref.root],sink.ref.path),before=await fingerprint(run.binding.roots[sink.ref.root],sink.ref.path);
    const data=JSON.parse(await fs.readFile(file,'utf8')),group=data[sink.group];
    if(!Array.isArray(group?.items))throw new Error('阈值配置分组不存在。');
    for(const [key,value] of Object.entries(changes)){const row=group.items.find(row=>row.key===key);if(!row)throw new Error('阈值配置没有此字段：'+key);row.limit=value;}
    const current=await fingerprint(run.binding.roots[sink.ref.root],sink.ref.path);if(current.sha256!==before.sha256)throw new Error('阈值配置已被其它执行者修改。');
    await this.atomic(file,data);attempt.parameterDocument={ref:sink.ref,...await fingerprint(run.binding.roots[sink.ref.root],sink.ref.path)};
    this.runtime.auditWorkbench?.('workbench_parameters_saved',attempt.id,'committed');
  }
  async prepareCommandEvidence(run, nodeId) {
    const earlierRuns = await this.reusedEvidenceRuns(run);
    return prepareLinearRunEvidence(run, path.join(this.root, "runs", run.id + ".jsonl"), nodeId, run.binding.roots.runtime, earlierRuns);
  }
  async reusedEvidenceRuns(run) {
    const visited = new Set([run.id]);
    const previousRuns = [], queue = [run];
    for (const current of queue) {
      const sourceIds = new Set(Object.values(current.attempts).filter(attempt => attempt.reusedFromAttemptId)
        .map(attempt => attempt.reusedFromRunId ?? current.resumedFromRunId).filter(Boolean));
      for (const sourceId of sourceIds) {
        if (visited.has(sourceId)) continue;
        visited.add(sourceId);
        const previous = await this.readRecord(sourceId).catch(error => {
          if (error.status !== 404) throw error;
        });
        if (!previous || previous.projectId !== run.projectId || previous.canvasId !== run.canvasId) continue;
        previousRuns.push(previous);
        queue.push(previous);
      }
    }
    return previousRuns;
  }
  async command(run, node, attempt, cli) {
    if (!cli) await this.applyCheckParameters(run,node,attempt);
    const tool = cli ?? run.binding.tools?.[node.config.toolKey];
    if (!tool || typeof tool.executable !== "string" || !path.isAbsolute(tool.executable)) throw new Error("命令工具未在执行电脑绑定。");
    const cwd = cli?.cwd ?? (tool.cwd || run.binding.roots.project || run.binding.roots.workbenchProject || run.binding.roots.runtime);
    if (!cli && cwd !== run.binding.roots.workbenchProject && cwd !== run.binding.roots.runtime)
      await this.runtime.validateWorkbenchRuntimeRoot?.(cwd);
    await this.runtime.validateWorkbenchExecutable?.(tool.executable);
    const args = cli?.argv ?? node.config.argv;
    if (!Array.isArray(args) || args.some(arg => typeof arg !== "string" || arg.includes("\0"))) throw new Error("命令参数必须为字符串数组。");
    // A CLI driver brings its own environment contract (provider credentials, proxy,
    // CODEX_HOME and friends). Keeping only the shell basics and adding the tool's
    // roots — the native-command rule — leaves the driver without those variables, so
    // it starts, fails its own startup checks and exits before producing a turn.
    const env = cli
      ? { ...cli.env }
      // A tool runs with the shell basics only, which is enough for tools that ship
      // their own dependencies. Interpreters do not: Python resolves its per-user
      // site-packages through USERPROFILE/APPDATA, and without them a plainly
      // installed module (playwright, for one) reports ModuleNotFoundError.
      : Object.fromEntries(Object.entries(process.env).filter(([key, val]) => val && ["path", "systemroot", "windir", "temp", "tmp", "pathext", "userprofile", "appdata", "localappdata", "homedrive", "homepath"].includes(key.toLowerCase())));
    if (!cli) for(const [key,value] of Object.entries(tool.env||{})){if(typeof value!=="string"||value.includes("\0"))throw new Error("工具环境配置无效。");env[key]=expandRootReferences(expandVariables(value,run.snapshot.variables),run.binding.roots);}
    const secrets = cli ? Object.entries(cli.env).filter(([key])=>/(_KEY|_PROXY|_TOKEN)$/i.test(key)).map(([,value])=>value) : [];
    for (const [key, reference] of Object.entries(tool.envRefs || {})) { if (!process.env[reference]) throw new Error("命令环境变量引用不可用。"); env[key] = process.env[reference]; secrets.push(env[key]); }
    const redactions = [...new Set(secrets.flatMap(secret => [secret, ...secret.split(/[\r\n]+/) ]).filter(Boolean))].sort((a, b) => b.length - a.length);
    const redact = text => redactions.reduce((result, secret) => result.split(secret).join("[redacted]"), text);
    if (attempt.repairFeedback) env.RABI_WORKBENCH_REPAIR_ERROR = attempt.repairFeedback.error;
    if (attempt.instanceInputs) {
      const serialized = JSON.stringify(attempt.instanceInputs);
      const file = path.join(this.root, "instance-inputs", run.id, attempt.id + ".json");
      await this.atomicContent(file, serialized);
      env.RABI_WORKBENCH_INSTANCE_INPUTS_FILE = file;
      if (serialized.length <= 12000) env.RABI_WORKBENCH_INSTANCE_INPUTS = serialized;
    }
    const diagnostics = new Map();
    const buffers = new Map(),withheld=new Set(); let logQueue = Promise.resolve();
    const logLineLimit = 65536;
    // CLI adapters use JSON Lines. A protocol event can contain the entire reply,
    // so it has a transport frame budget independent from the diagnostic log.
    const cliEventBytes = 64 * 1024 ** 2;
    let cliEventTooLarge = false;
    const isCliEvent = (stream, line) => cli && stream === "stdout" && /^\s*\{/.test(line);
    function logLineTooLarge(stream, line) {
      if (!isCliEvent(stream, line)) return line.length > logLineLimit;
      const tooLarge = line.length > cliEventBytes || (line.length > cliEventBytes / 3 && Buffer.byteLength(line) > cliEventBytes);
      cliEventTooLarge ||= tooLarge;
      return tooLarge;
    }
    const output = (stream, text) => {
      if(withheld.has(stream)){const end=text.indexOf("\n");if(end<0)return;withheld.delete(stream);text=text.slice(end+1);}
      const lines = ((buffers.get(stream) || "") + text).split(/\r?\n/);
      let pending = lines.pop();
      if (logLineTooLarge(stream, pending)) {
        pending = "";
        withheld.add(stream);
        lines.push("[oversized output line withheld]");
      }
      buffers.set(stream, pending);
      for (const line of lines) {
        const progress = parseProgressMarker(line);
        if (progress) {
          if (progress.label) progress.label = redact(progress.label);
          if (progress.unit) progress.unit = redact(progress.unit);
          attempt.progress = { ...progress, at: timestamp() };
          this.noteActivity(run, attempt);
          continue;
        }
        // CLI drivers emit one JSON event per line. Those are parsed into the task
        // result, but an unparsed line still belongs in the run log: when a driver
        // exits early the log is the only place that shows why.
        const safeLine = logLineTooLarge(stream, line) ? "[oversized output line withheld]" : redact(line);
        if (cli && cli.onLine(stream, safeLine)) continue;
        const logText = safeLine.length > logLineLimit ? "[oversized output line withheld]" : safeLine;
        if (attempt.maxRounds && line.trim()) diagnostics.set(stream, `${diagnostics.get(stream) ?? ""}\n${logText}`.slice(-4000));
        logQueue = logQueue.then(() => this.log(run, { attemptId: attempt.id, stream, text: logText }));
      }
      return logQueue;
    };
    const timeoutMs = node.config.timeoutMs ?? 600000;
    if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 86400000) throw new Error("命令超时参数无效。");
    const evidenceMode = node.config.runEvidence;
    if (evidenceMode !== undefined && evidenceMode !== "linear") throw new Error("命令运行证据格式无效。");
    const evidence = evidenceMode === "linear"
      ? await this.prepareCommandEvidence(run, node.id)
      : undefined;
    try {
      if (run.cancelRequested || this.closing) return;
      if (evidence) {
        env.RABI_WORKBENCH_RUN_EVIDENCE = evidence.file;
        this.runtime.auditWorkbench?.("workbench_run_evidence_prepared", attempt.id, "committed");
      }
      const argv = cli ? args : [
        ...(tool.argvPrefix || []).map(arg => expandRootReferences(arg, run.binding.roots)),
        ...await resolveCommandInputArgs(args, node, run, attempt, artifact => this.artifactLocation(run, artifact)),
      ];
      let collectionRoot;
      if (collectsCommandArtifacts(node)) {
        const root = node.config.commandArtifactRoot ?? "output";
        collectionRoot = root === "project" && !run.binding.roots.project ? "workbenchProject" : root;
      }
      const collectionDirectory = node.config.commandArtifactDirectory;
      const before = collectionRoot && await snapshotCommandFiles(run.binding.roots[collectionRoot], collectionDirectory);
      if (run.cancelRequested || this.closing) return;
      if (attempt.localProcessDispatch === "preparing") {
        // Only a committed preparation record proves that dispatch did not start.
        attempt.hostProcessScope = this.runtime.workbenchHostProcessScope;
        attempt.localProcessDispatch = "requested";
        await this.persist(run);
        if (run.cancelRequested || this.closing) return;
      }
      const handle = this.runtime.launchWorkbenchProcess({ attemptId: attempt.id, executable: tool.executable, argv, cwd, env, timeoutMs, ...(cli && { stdin: cli.prompt }) }, output);
      this.processes.set(attempt.id, handle);
      attempt.leaseId = handle.id;
      try {
        await this.persist(run);
      } catch (error) {
        // The process has already started. Keep the resource owned until the
        // original handle proves exit, even if saving its lease failed.
        void Promise.resolve().then(() => handle.cancel()).catch(() => {});
        try { await handle.settled; }
        catch (cause) { throw Object.assign(new Error("命令租约保存失败，原进程停止未确认。", { cause }), { uncertain: true }); }
        throw error;
      }
      const receipt = await handle.settled;delete attempt.uncertain;for (const [stream, text] of buffers) if (text) output(stream, "\n"); await logQueue;
      if(receipt.outputError)throw new Error("命令输出未能持久化。");
      if (cliEventTooLarge) throw new Error("CLI 单个输出事件超过 64 MiB，无法接收完整回复。");
      if(receipt.inputError)throw new Error("CLI 任务书未完整送入进程。");
      // A CLI agent driver (codex, workbuddy) exits non-zero when any command it ran
      // failed, even after the model finished and reported a JSON result. The task's
      // own status field is the contract there, and it is checked right after this
      // call, so a non-zero exit must not discard a completed answer and its artifacts.
      // Native tool commands keep the strict exit-code rule.
      if (receipt.timedOut) throw new Error("命令超时。");
      // Some tools use a non-zero code for "nothing more to do" (review-loop exits 2 when it
      // has scheduled the next revision round). A node may declare those codes as accepted;
      // the default stays strict so an unexpected failure still fails the node.
      const accepted = Array.isArray(node.config.acceptExitCodes) ? node.config.acceptExitCodes : [];
      if (!cli && receipt.exitCode !== 0 && (attempt.maxRounds || !accepted.includes(receipt.exitCode))) {
        const detail = diagnostics.get("stderr")?.trim() || diagnostics.get("stdout")?.trim();
        throw new Error(`命令退出码：${receipt.exitCode}${detail ? "\n" + detail : ""}`);
      }
      const collectedArtifacts = collectionRoot && !run.cancelRequested && !this.closing ?
        await collectCommandFiles(run.binding.roots, collectionRoot, collectionDirectory, before, attempt.id, run.machineId) : undefined;
      return { ...receipt, completed: true, ...(collectedArtifacts && { collectedArtifacts }),
        ...(node.config.validationOnly ? { validated: attempt.inputEvidence.filter(row => row.ref).map(row => ({ path: row.ref.path, sha256: row.sha256 })) } : {}) };
    } finally {
      this.processes.delete(attempt.id);
      if (evidence) await evidence.dispose().catch(() => this.runtime.auditWorkbench?.("workbench_run_evidence_cleanup_failed", attempt.id, "failed"));
    }
  }
  /**
   * 把节点 inputs 里声明的上游产物读成文字，作为 API 文字节点的附件内容。
   *
   * 2026-12-06 修正：这里原来自己发明了 upstreamPick / upstreamOmit / upstreamDepth
   * 三套配置去扫整条控制链，绕开了画布本来就有的 inputs 机制。正确做法是：
   * **上游节点声明了产物（requirements），下游在 inputs 里用
   * {producerNodeId, artifactKey} 把它引进来，运行时把该文件读成文本附件。**
   *
   * 这样带来的好处是既有语义都保留：上游没跑完 / 没产物 → inputs 校验先拦；
   * 上游产物在本次运行中被改动 → 指纹校验也会拦。不再有「扫到哪算哪」的含糊。
   */
  async inputAttachments(run, node) {
    const MAX_FILE = 400_000;
    const MAX_TOTAL = 900_000;
    const rows = [];
    const blocks = [];
    let total = 0;

    // 2026-12-06：上游产物一律走画布自己的 inputs 声明，不再自己扫控制链。
    // inputs 项形如 { producerNodeId, artifactKey }，artifactKey 对应上游
    // requirements 里声明的 key。运行时把该产物读成文本，拼进 prompt。
    for (const input of node.inputs ?? []) {
      if (!input.producerNodeId) continue;
      const parent = run.attempts[input.producerNodeId] ?? run.scopedInputs?.[node.id]?.artifacts?.[input.producerNodeId];
      if (!parent || parent.state !== "succeeded") continue;
      const parentNode = run.snapshot.graph.nodes.find(row => row.id === input.producerNodeId);
      const label = (parentNode && parentNode.title) || input.producerNodeId;
      const picked = (parent.artifacts ?? []).filter(row => !input.artifactKey || row.key === input.artifactKey);
      for (const artifact of picked) {
        const { root, path: relative } = this.artifactLocation(run, artifact);
        if (!root) continue;
        const ext = path.extname(artifact.path).toLowerCase();
        const textExt = [".json", ".jsonl", ".md", ".txt", ".csv", ".yaml", ".yml", ".log"];
        if (!textExt.includes(ext)) {
          rows.push({ node: label, path: artifact.path, bytes: artifact.bytes ?? 0, kind: "binary" });
          blocks.push("## 附件：" + label + " → " + artifact.path + "\n（二进制产物未内联）");
          continue;
        }
        if (total >= MAX_TOTAL) {
          rows.push({ node: label, path: artifact.path, skipped: "超出总预算" });
          continue;
        }
        const absolute = await ownedFile(root, relative);
        const bytes = await fs.readFile(absolute);
        if (bytes.length !== artifact.bytes || createHash("sha256").update(bytes).digest("hex") !== artifact.sha256)
          throw new Error("上游产物在完成后发生变化。");
        let text = bytes.toString("utf8");
        let truncated = false;
        if (text.length > MAX_FILE) { text = text.slice(0, MAX_FILE); truncated = true; }
        if (total + text.length > MAX_TOTAL) {
          text = text.slice(0, Math.max(0, MAX_TOTAL - total));
          truncated = true;
        }
        total += text.length;
        rows.push({ node: label, path: artifact.path, bytes: artifact.bytes ?? text.length, ...(truncated ? { truncated: true } : {}) });
        blocks.push("## 附件：" + label + " → " + artifact.path + (truncated ? "（已截断）" : "")
          + "\n\n~~FENCE~~\n" + text + "\n~~FENCE~~");
      }
    }
    if (!blocks.length) return { rows: [], text: "" };
    const joined = blocks.join("\n\n").split("~~FENCE~~").join("```");
    return { rows, text: "# 上游产物（inputs 声明的附件）\n\n" + joined };
  }
  async agentBrief(run, node, attempt, { includeExecutionEvidence = true } = {}) {
    // 2026-12-06：textPrompt 与 briefRef 不再是二选一。
    //   briefRef  = 上下文包（任务书 + 上游原料），由 Manager 自己读文件拼进来；
    //   textPrompt = 本次要它做什么的短指令，拼在上下文包之后。
    // 这样 API 文字节点也能「看全量原料 + 按一句指令产出」，
    // 模型的 Read 工具在非交互环境会被权限拒绝，这条路才走得通。
    const files = node.config.attachments ?? [];
    const { text: prompt, namedFiles } = resolveAttachmentMentions(
      typeof node.config.textPrompt === "string" ? node.config.textPrompt.trim() : "", files, run.snapshot.variables ?? []);
    let brief = "";
    const ref = node.config.briefRef;
    if (ref) {
      const file = await ownedFile(run.binding.roots[ref.root],ref.path);
      brief = expandRootReferences(expandVariables(await fs.readFile(file,"utf8"),run.snapshot.variables),run.binding.roots);
    }
    if (prompt) brief = brief ? brief + "\n\n## 本次要求\n\n" + prompt : prompt;
    let attachedChars = 0;
    for (const file of files) {
      if (file.kind !== "text" || file.parameterName) continue;
      let text = file.text;
      if (file.projectPath) {
        const { location, record } = await this.attachmentFile(file, run);
        if (record.size > 4 * TEXT_LIMIT_CHARS + 3) throw new Error("项目文本附件过大。");
        text = await fs.readFile(location, "utf8");
      }
      attachedChars += text.length;
      if (attachedChars > TEXT_LIMIT_CHARS) throw new Error("文本附件总长超过 500,000 字符。");
      brief += "\n\n" + (namedFiles.has(file.key) ? file.projectPath ?? file.name : file.name) + "\n" + text;
    }
    if (!brief && includeExecutionEvidence) throw new Error("Agent 节点缺少任务书、提示词或文本附件。");
    if (node.config.linkedMediaContext) brief += "\n\n引用的画布文本：\n" + node.config.linkedMediaContext;
    if (attempt.repairFeedback) brief += "\n\n上一轮校验未通过，校验输出如下：\n" + attempt.repairFeedback.error;
    if (attempt.instanceInputs) brief += "\n\n上游清单结果：\n" + JSON.stringify(attempt.instanceInputs);
    if (node.config.multiTurn === true) brief += multiTurnContext(node.config.conversation);
    const projection = node.config.contextProjection;
    if (projection) {
      const root = run.binding.roots[projection.ref?.root];
      if (!root) throw new Error("结构化上下文缺少绑定根。");
      const file = await ownedFile(root,projection.ref.path);
      if ((await fs.stat(file)).size > 2*1024*1024) throw new Error("结构化上下文超过大小上限。");
      let rows = JSON.parse(await fs.readFile(file,"utf8"));
      for (const key of String(projection.list || "").split(".").filter(Boolean)) rows = rows?.[key];
      if (!Array.isArray(rows)) throw new Error("结构化上下文列表不存在。");
      if (!Array.isArray(projection.fields) || projection.fields.some(key=>typeof key!=="string")) throw new Error("结构化上下文字段无效。");
      brief += "\n本期结构化输入（沿用上游结果）：\n" + JSON.stringify(rows.map(row=>Object.fromEntries(projection.fields.map(key=>[key,row?.[key]??null]))));
    }
    // 上游产物按 inputs 声明读成附件（见 inputAttachments 的注释）。
    const attached = await this.inputAttachments(run, node);
    if (attached.text) brief += "\n\n" + attached.text;
    if (!includeExecutionEvidence) return brief.trim();
    const variables = files.some(file => file.parameterName) ? [] : run.snapshot.variables;
    return brief + "\n\n" + JSON.stringify({attemptId:attempt.id,variables,context:node.config.context||{},parameters:node.config.parameterValues||{},requirements:node.requirements||[],roots:run.binding.roots,inputAttachments:attached.rows});
  }
  /**
   * A sub-canvas node starts another canvas as its own run and optionally waits for it.
   * The child gets its own canvas clone and lock, so it is a normal run that can be
   * inspected and resumed on its own; this node only reports whether it landed.
   */
  async subCanvas(run, node, attempt) {
    const targetId = node.config.canvasId;
    const target = await this.projects.readCanvas(run.projectId, targetId);
    // Parameters arrive as "name=value" lines; ${variables} are already expanded by the
    // snapshot, so what lands here is the caller's literal intent for this invocation.
    const overrides = new Map();
    for (const line of Array.isArray(node.config.inputs) ? node.config.inputs : String(node.config.inputs || "").split(/\r?\n/)) {
      const text = String(line ?? "").trim();
      if (!text) continue;
      const separator = text.indexOf("=");
      if (separator <= 0) throw new Error(`子画布参数格式无效：${text}`);
      overrides.set(text.slice(0, separator).trim(), text.slice(separator + 1).trim());
    }
    for (const name of overrides.keys()) if (!target.variables.some(row => row.name === name)) throw new Error(`子画布没有变量：${name}`);
    // The child gets these values for its own run only; the target canvas is untouched,
    // so two dates can run the same master canvas at the same time.
    const child = await this.start(run.projectId, targetId, {
      id: randomUUID(),
      revision: target.revision,
      variables: Object.fromEntries(overrides),
      independent: true,
    }, undefined, run.modelServicesAllowed === true, {
      searchServiceIds: run.childSearchServiceIds,
      canvasAncestors: [...(run.canvasAncestors ?? []), run.canvasId],
    });
    attempt.subRunId = child.id;
    if (node.config.waitForCompletion !== false) {
      await this.persist(run);
      const settled = await this.waitForRun(child.id, run);
      attempt.subRunState = settled;
      if (settled !== "succeeded") throw new Error(`子画布未成功：${settled}`);
      return { completed: true, subRunId: child.id };
    }
    // Not waiting means the child may still be waiting for a person. The parent must not
    // report success for work that has not happened, so a non-terminal child holds it.
    const current = await this.read(child.id);
    if (isWaitingHuman(current.state)) {
      attempt.subRunState = current.state;
      attempt.reason = "sub_canvas_waiting_human";
      throw new Error(`子画布在等待人工确认：${current.attempts ? Object.values(current.attempts).find(row => isWaitingHuman(row.state))?.title ?? current.state : current.state}`);
    }
    return { completed: true, subRunId: child.id };
  }
  /** Sub-canvas nodes hold their slot until the child run is terminal, so ordering stays honest. */
  /**
   * Wait for a child run to settle. A child stuck on a human gate would otherwise hold
   * this loop forever, so the parent reports that state instead of spinning in silence.
   */
  async waitForRun(id, parent) {
    while (!parent.cancelRequested && !this.closing) {
      const current = await this.read(id);
      if (terminalRuns.has(current.state)) return current.state;
      const waiting = Object.values(current.attempts ?? {}).find(row => isWaitingHuman(row.state));
      if (waiting) return `${current.state}:${waiting.nodeId}`;
      await new Promise(resolve => setTimeout(resolve, 2000));
    }
    return "parent_stopped";
  }
  async attachmentFile(file, run) {
    if (file.projectPath) {
      const type = projectAttachmentType(file.projectPath);
      if (type?.kind !== file.kind) throw new Error("项目附件类型无效。");
      const location = await ownedFile(run.binding.roots.workbenchProject, file.projectPath);
      const stat = await fs.stat(location);
      if (!stat.isFile()) throw new Error("项目附件必须是文件。");
      return { location, record: { ...type, size: stat.size } };
    }
    let location, record;
    if (file.jobId && !file.assetId) {
      const job = this.media.jobs.get(file.jobId);
      if (!job || job.status !== "succeeded" || this.media.view(job).mediaKind !== file.kind) throw new Error("上游媒体任务没有可用结果。");
      location = await this.media.outputPath(job);
      record = {kind:file.kind, size:(await fs.stat(location)).size};
    } else {
      const asset = await this.media.assets.file(file.assetId);
      record = asset.record; location = asset.file;
    }
    if (record.kind !== file.kind) throw new Error("附件类型与已保存素材不一致。");
    return { location, record };
  }
  readTextPreviews(projectId, canvasId) {
    this.projects.id(projectId); this.projects.id(canvasId);
    const previews = this.modelPreviews.get(`${projectId}/${canvasId}`);
    return { texts: Object.fromEntries([...(previews?.values() ?? [])].map(row => [row.nodeId, row.text])) };
  }
  notifyTextPreview(run, key) {
    if (this.closing || run.independentDate || this.modelPreviewNotices.has(key)) return;
    const notice = setTimeout(() => {
      this.modelPreviewNotices.delete(key);
      this.publish("workbench.text-preview-changed", { projectId: run.projectId, canvasId: run.canvasId });
    }, 100);
    this.modelPreviewNotices.set(key, notice);
  }
  async apiModelText(run, node, attempt) {
    if (!run.modelServicesAllowed || !this.modelServices) throw new Error("模型服务暂不可用。");
    if (run.cancelRequested || this.closing) return;
    const id = node.config.apiModelId;
    // 2026-12-06：API 文字节点现在也走 briefRef。任务书 + 上游原料由 Manager
    // 用 fs.readFile 直接读进 prompt，不经过模型的读工具——非交互环境里
    // Read/Glob/Grep 全部会被权限拒绝，只有这条路径稳。
    const input = await this.agentBrief(run, node, attempt, { includeExecutionEvidence: false });
    const files = node.config.attachments ?? [];
    const parts = [];
    let bytes = 0;
    for (const file of files) {
      if (file.kind === "text") continue;
      if (!this.modelServices.generateWithAttachments) throw new Error("当前模型服务尚未支持媒体附件。");
      if (file.draftAudio && file.kind === "audio") {
        bytes += Buffer.byteLength(file.draftAudio, "base64");
        if (bytes > 64 * 1024 ** 2) throw new Error("媒体附件总大小超过 64 MB。");
        parts.push({type:"input_audio",input_audio:{data:file.draftAudio,format:"wav"}});
        continue;
      }
      const {location,record} = await this.attachmentFile(file, run);
      bytes += record.size;
      if (bytes > 64 * 1024 ** 2) throw new Error("媒体附件总大小超过 64 MB。");
      const data = (await fs.readFile(location)).toString("base64");
      if (file.kind === "image") parts.push({type:"image_url",image_url:{url:`data:${record.mime || "image/png"};base64,`+data}});
      if (file.kind === "audio") parts.push({type:"input_audio",input_audio:{data,format:"wav"}});
      if (file.kind === "video") parts.push({type:"video_url",video_url:{url:"data:video/mp4;base64,"+data}});
    }
    if (!input && !parts.length) throw new Error("请输入提示词、指定任务书或连接有内容的文本。");
    const controller = new AbortController();
    this.modelRequests.set(attempt.id, controller);
    const key = `${run.projectId}/${run.canvasId}`;
    const onPreview = text => {
      if (run.independentDate || this.modelRequests.get(attempt.id) !== controller || controller.signal.aborted || run.cancelRequested || this.closing || !text) return;
      let previews = this.modelPreviews.get(key);
      if (!previews) this.modelPreviews.set(key, previews = new Map());
      previews.set(attempt.id, { nodeId: node.id, text });
      this.notifyTextPreview(run, key);
    };
    const clearPreview = () => {
      const previews = this.modelPreviews.get(key);
      if (!previews?.delete(attempt.id)) return;
      if (!previews.size) this.modelPreviews.delete(key);
      this.notifyTextPreview(run, key);
    };
    controller.signal.addEventListener("abort", clearPreview, { once: true });
    try {
      const request = {id, revision:run.apiModelRevisions[id], input, callContext:{caller:node.title || node.id,reference:run.id}, ...(node.config.textOutput === true && {onPreview})};
      const outputText = parts.length
        ? await this.modelServices.generateWithAttachments({...request,parts},controller.signal)
        : await this.modelServices.generate(request, controller.signal);
      controller.signal.throwIfAborted();
      // 2026-12-06：API 文字节点也能落盘。requirements 里声明了路径的，把
      // outputText 原样写进去，并把 sha256 作为 writes 回报给产物校验。
      // 这样「采编用 API 出字 + 产出 选题-{date}.json」可以同时成立。
      const writes = [];
      const roots = run.binding.roots;
      const vars = run.snapshot.variables ?? [];
      const expand = value => String(value).replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g,
        (_, name) => { const row = vars.find(v => v.name === name); return row ? String(row.value) : `\${${name}}`; });
      // 模型爱在正文前写「[进度] …」。JSON 产物直接落盘会变成非法 JSON
      // （2026-12-06 采编/核验都踩到）。这里只对 .json/.jsonl 做一次净化：
      // 从第一个 { 或 [ 开始截取，并剥掉 ``` 围栏。md/txt 保持原文不动。
      const sanitize = (relative, text) => {
        if (!/\.jsonl?$/i.test(relative)) return text;
        let body = String(text).trim();
        const fence = body.match(/^```[a-zA-Z]*\s*\n([\s\S]*?)\n?```$/);
        if (fence) body = fence[1].trim();
        // 「[进度] …」本身以 [ 开头，不能只取第一个 [ 或 {。
        // 逐个候选起点试 JSON.parse，取第一个真能解析的位置。
        if (body.startsWith("{") || body.startsWith("[")) {
          try { JSON.parse(body); return body + "\n"; } catch {}
        }
        // 模型有时在 JSON 前后塞进度行，有时在结尾又补一段伪工具标签
        // （`</｜｜DSML｜｜ invoke>` 之类）。起点和终点都要试：
        // 从后往前找最近的 } 或 ]，逐个当终点试 parse，取第一个成功的。
        // 起点只在开头 500 字内找；终点只在结尾 4000 字内找，
        // 否则 O(n²) 在大文件上会卡住。
        const head = Math.min(body.length, 500);
        const tailWindow = Math.max(0, body.length - 4000);
        for (let i = 0; i < head; i += 1) {
          const ch = body[i];
          if (ch !== "{" && ch !== "[") continue;
          try { JSON.parse(body.slice(i)); return body.slice(i) + "\n"; } catch {}
          for (let end = body.length; end > tailWindow; end -= 1) {
            const tail = body[end - 1];
            if (tail !== "}" && tail !== "]") continue;
            try { JSON.parse(body.slice(i, end)); return body.slice(i, end) + "\n"; } catch {}
          }
        }
        return body + "\n";
      };
      for (const requirement of node.requirements ?? []) {
        controller.signal.throwIfAborted();
        if (typeof outputText !== "string" || !outputText.length) break;
        const rootKey = requirement.root || "output";
        const root = roots[rootKey];
        if (!root) throw new Error(`未配置产物绑定根：${rootKey}`);
        const relative = expand(requirement.path);
        const target = path.join(root, relative);
        await fs.mkdir(path.dirname(target), { recursive: true });
        await fs.writeFile(target, sanitize(relative, outputText), "utf8");
        const digest = createHash("sha256").update(await fs.readFile(target)).digest("hex");
        writes.push({ root: rootKey, path: relative, sha256: digest, attemptId: attempt.id });
      }
      return { completed: true, provider: "model-service", modelServiceId: id, outputText, ...(writes.length ? { writes } : {}) };
    } catch (error) {
      if (error?.message === 'MODEL_SERVICE_WORKBUDDY_SIGNIN_REQUIRED') throw new Error('WorkBuddy 本机生成服务要求登录。请在 WorkBuddy 完成登录后重试。');
      if (error?.message === 'MODEL_SERVICE_GROK_RATE_LIMITED') throw new Error('Grok 订阅接口已限流，请等额度恢复后重试。');
      if (error?.message === 'MODEL_SERVICE_GROK_SIGNIN_REQUIRED') throw new Error('Grok 订阅授权已失效。请更新已接入的授权。');
      const code = /^(?:MODEL_SERVICE|ASSISTANT_MODEL)_[A-Z0-9_]{1,100}$/.test(error?.message) ? error.message : "MODEL_SERVICE_LLM_REQUEST_FAILED";
      throw new Error(`模型请求失败（${code}）。`);
    } finally {
      controller.signal.removeEventListener("abort", clearPreview);
      clearPreview();
      this.modelRequests.delete(attempt.id);
    }
  }
  async webSearch(run, node, attempt) {
    const query = node.config.query.trim() || node.config.linkedMediaContext?.trim();
    if (!query || query.length > 2000) throw new Error("搜索词须为 1 至 2,000 字符。请缩短输入。");
    const selection = run.searchSelections?.[node.id] ?? run.searchSelection;
    if (!run.modelServicesAllowed || !selection || !this.modelServices?.search) throw new Error("联网搜索服务不可用。");
    const controller = new AbortController();
    this.modelRequests.set(attempt.id, controller);
    try {
      const result = await this.modelServices.search({selection, query,
        attribution:{source:"workbench", caller:node.title || node.id, reference:run.id}},controller.signal);
      controller.signal.throwIfAborted();
      if (!result.sources?.length) throw new Error("搜索服务未返回可验证的来源。");
      const sources = result.sources.map((entry, index) =>
        [`${index + 1}. ${entry.title}`, entry.url, entry.snippet].filter(Boolean).join("\n")).join("\n\n");
      return {completed:true, provider:result.provider, model:result.model, sources:result.sources,
        outputText:[result.summary, sources].filter(Boolean).join("\n\n")};
    } finally {
      this.modelRequests.delete(attempt.id);
    }
  }
  async cliAgent(run,node,attempt) {
    await this.applyCheckParameters(run,node,attempt);
    const { roots } = run.binding, selection = node.config.cli;
    const cwd = this.cliDirectory(run.binding);
    if (!roots.runtime && !roots.workbenchProject) await fs.mkdir(cwd,{recursive:true});
    if (cwd !== roots.workbenchProject) await this.runtime.validateWorkbenchRuntimeRoot?.(cwd);
    let usage;
    const track = (operation, signal) => this.runtime.modelCallHistory?.track({source:"workbench",kind:"llm",
      model:selection.model,provider:selection.provider,channel:"CLI",caller:node.title || node.id,reference:run.id},
      operation, {id:attempt.id,signal,usage:()=>usage}) ?? operation();
    if (this.runtime.workbenchTextAdapters?.has(selection.provider)) {
      await this.resolveCli(node,run.binding);
      const brief = await this.agentBrief(run,node,attempt);
      if (run.cancelRequested || this.closing) return;
      const controller = new AbortController();
      this.modelRequests.set(attempt.id, controller);
      try {
        const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(125_000)]);
        const outputText = await track(() => this.runRegisteredCliText(selection, brief, attempt.id, signal, () => {
          if (run.cancelRequested || this.closing) throw new Error("运行已停止。");
        }, TEXT_LIMIT_CHARS, cwd), signal);
        return { completed: true, provider: selection.provider, outputText };
      } finally { this.modelRequests.delete(attempt.id); }
    }
    const execution = await this.resolveCli(node,run.binding);
    const brief = await this.agentBrief(run,node,attempt);
    if (run.cancelRequested || this.closing) return;
    if (roots.output) await fs.mkdir(roots.output,{recursive:true});
    let completed = false, response, authenticationRequired = false, configLoadFailed = false;
    // Record what the driver actually receives. A CLI that exits early leaves almost no
    // trace of why, and the argv/env are the only inputs the workflow itself controls.
    await this.log(run, { attemptId: attempt.id, stream: "status", kind: "cli",
      text: `CLI ${selection.provider}/${selection.model || "默认"} argv=${JSON.stringify(execution.argv.filter(a => !a.startsWith("-c")))} cwd=${execution.cwd} env=${Object.keys(execution.env).sort().join(",")}` }).catch(() => {});
    let prompt = brief + (execution.textOnly
      ? `\n\n按任务书生成文字。最终回答直接返回当前节点的正文，最多 ${TEXT_LIMIT_CHARS.toLocaleString("en-US")} 字符。`
      : '\n\n只执行本节点，在声明的目录保存产物。最终回答只返回 JSON 对象，含 status（succeeded 或 failed）、reason。把实际检查过的核验产物相对路径放入 reviewedPaths 数组，文件摘要由工作台读取。只有这次确实写出的同内容文件才能回报 writes:[{root,path,sha256,attemptId}]。' + (node.config.textOutput === true ? ` 将生成的文字放在 text 字段，最多 ${TEXT_LIMIT_CHARS.toLocaleString("en-US")} 字符。`
        : ' 把给用户的最终回复放在 text 字段。'));
    const argv = [...execution.argv];
    const images = (node.config.attachments ?? []).filter(file => file.kind === "image");
    if (images.length) {
      let bytes = 0;
      const content = [{type:"text",text:prompt}];
      for (const file of images) {
        const {location,record} = await this.attachmentFile(file, run);
        bytes += record.size;
        if (bytes > 64 * 1024 ** 2) throw new Error("媒体附件总大小超过 64 MB。");
        if (selection.provider === "codex") argv.splice(argv.length-1,0,"--image",location);
        else content.push({type:"image",source:{type:"base64",media_type:record.mime || "image/png",data:(await fs.readFile(location)).toString("base64")}});
      }
      if (selection.provider === "workbuddy") {
        argv.push("--input-format","stream-json");
        prompt = JSON.stringify({type:"user",message:{role:"user",content}}) + "\n";
      }
    }
    return track(async () => {
      const receipt = await this.command(run,node,attempt,{
        ...execution, argv, prompt,
        onLine(stream, line) {
          if (stream === "stderr") {
            configLoadFailed ||= selection.provider === "codex" && /^Error loading config\.toml\b/i.test(line.trim());
            return false;
          }
          if (stream !== "stdout") return false;
          const event = readCliEvent(selection.provider,line);
          if (typeof event?.text === "string") response = event.text;
          if (event?.completed !== undefined) completed = event.completed;
          if (event?.authenticationRequired) authenticationRequired = true;
          if (event?.usage) usage = event.usage;
          // Recognised events are consumed here; anything else falls through to the run
          // log so an early driver exit leaves a readable trace instead of silence.
          return event !== undefined;
        },
      });
      if (run.cancelRequested || this.closing) return;
      if (authenticationRequired) throw new Error("WorkBuddy CLI 需要登录或补齐当前工作区的授权。");
      if (!completed || !response) {
        throw new Error(configLoadFailed
          ? "Codex CLI 无法读取 config.toml。请查看本次运行日志中的配置错误。"
          : "CLI 没有返回完成回执。");
      }
      if (execution.textOnly) {
        if (!response.trim() || response.length > TEXT_LIMIT_CHARS) throw new Error("CLI 没有返回有效的生成文本。");
        return { ...receipt, provider: selection.provider, outputText: response };
      }
      const json = response.trim().replace(/^```(?:json)?\s*([\s\S]+?)\s*```$/i,"$1");
      let result;
      try { result = JSON.parse(json); } catch { throw new Error("CLI 没有返回结构化任务结果。"); }
      const redact = value => Object.entries(execution.env).filter(([key,value])=>value && /(_KEY|_PROXY|_TOKEN)$/i.test(key)).reduce((text,[,secret])=>text.split(secret).join("[redacted]"),value);
      if (result?.status !== "succeeded") throw new Error(redact(String(result?.reason || "CLI 任务失败。")).slice(0,500));
      const outputText = node.config.textOutput === true ? result.text : undefined;
      if (node.config.textOutput === true && (typeof outputText !== "string" || !outputText.trim() || outputText.length > TEXT_LIMIT_CHARS)) throw new Error("CLI 没有返回有效的生成文本。");
      const agentReply = node.config.textOutput !== true && typeof result.text === "string"
        ? redact(result.text.trim()) : undefined;
      const reviewed = new Set(Array.isArray(result.reviewedPaths) ? result.reviewedPaths : []);
      const files = await inspectRequirements(node.requirements?.filter(row=>row.freshness === "validated"), roots);
      const validated = files.filter(file=>reviewed.has(file.path)).map(({path,sha256})=>({path,sha256}));
      const evidence = value => Array.isArray(value) ? value.filter(row=>typeof row?.root === "string" && typeof row.path === "string" && /^[a-f0-9]{64}$/.test(row.sha256) && typeof row.attemptId === "string")
        .map(({root,path,sha256,attemptId})=>({root,path,sha256,attemptId})) : [];
      return { ...receipt, provider: selection.provider, ...(outputText !== undefined && {outputText:redact(outputText)}), ...(agentReply && {agentReply}),
        validated, writes:evidence(result.writes), reused:evidence(result.reused) };
    });
  }
  async agent(run,node,attempt,retryPreparedAgent = false) {
    attempt.state="waiting_agent";
    const target = agentTarget(node, run.binding);
    const source = agentSource(node, run.binding);
    if(!this.runtime.agentTasks || !target?.threadId || !target.agentAdapter || !source?.sourceThreadId || !source?.sourceAgentType) {attempt.reason="exact_agent_target_and_source_required";return;}
    if(node.config.independentFromNodeId) {
      const authorNode=run.snapshot.graph.nodes.find(row=>row.id===node.config.independentFromNodeId);
      const author=agentTarget(authorNode,run.binding);
      if(!author || author.threadId===target.threadId && author.agentAdapter===target.agentAdapter) {attempt.state="failed";attempt.reason="independent_reviewer_required";return;}
    }
    let original = attempt.dispatchStarted ? await this.runtime.agentTasks.inspect(attempt.id, target.threadId, target.agentAdapter) : undefined;
    const connectionReservation = attempt.originalReceipt?.request?.source?.connection ?? original?.request?.source?.connection;
    const retryPrepared = retryPreparedAgent && !connectionReservation && preparedAgentCanRetry(attempt, original);
    if(!attempt.dispatchStarted || retryPrepared) {
      if (!retryPrepared) await this.applyCheckParameters(run,node,attempt);
      if (typeof node.config.textPrompt !== "string" && !node.config.briefRef) { attempt.reason="agent_brief_reference_required"; return; }
      const brief = await this.agentBrief(run,node,attempt);
      if (run.cancelRequested || this.closing) { attempt.state = "cancelled"; return; }
      const briefHash = hash(brief);
      if (retryPrepared && attempt.briefHash !== briefHash) {
        attempt.originalReceipt = original;
        attempt.reason = "原任务书内容已变化，无法用原投递编号恢复。";
        return;
      }
      attempt.briefHash=briefHash;attempt.dispatchStarted=true;
      delete attempt.acceptance;
      await this.persist(run);
      if (run.cancelRequested || this.closing) {
        attempt.state = "cancelled"; delete attempt.dispatchStarted; delete attempt.uncertain; delete attempt.reason; return;
      }
      try {
        const {threadId,agentAdapter,instanceBinding,agentTargetId}=target,{sourceThreadId,sourceAgentType,messageSource}=source;
        const cwd = target.cwd || run.binding.roots.workbenchProject;
        attempt.acceptance=await this.runtime.agentTasks.send({threadId,agentAdapter,instanceBinding,agentTargetId,cwd,sourceThreadId,sourceAgentType,messageSource,action:"send",createIfMissing:false,deliveryId:attempt.id,responsePolicy:"required",
          model:node.config.parameterValues?.model || node.config.parameterSchema?.find(row=>row.name==="model")?.default,
          responseInstruction:'Use the original Agent reply contract to submit the result field for this request. A chat message does not complete the workflow node. Set result to a plain JSON string with status succeeded|failed and reason. For validated requirements include validated:[{path,sha256}]; for unchanged produced files provide writes:[{root,path,sha256,attemptId}] only when this attempt actually wrote them. All required artifacts are independently checked. Include the final user-facing reply in a string field named "text".'+
            (node.config.textOutput === true ? ` The text output can be up to ${TEXT_LIMIT_CHARS.toLocaleString("en-US")} characters.` : ""),prompt:brief});
      } catch {attempt.reason="delivery_outcome_unknown_query_original_request";}
      original = await this.runtime.agentTasks.inspect(attempt.id,target.threadId,target.agentAdapter);
    }
    if (connectionReservation && attempt.originalReceipt && (original?.deliveryId !== attempt.originalReceipt.deliveryId
      || original?.request?.id !== attempt.originalReceipt.request?.id)) {
      attempt.reason = "original_agent_connection_reservation_requires_owner";
      return;
    }
    if (!connectionReservation || !attempt.originalReceipt) attempt.originalReceipt=original;
    if(original?.request?.status!=="responded") {
      attempt.reason = preparedAgentCanRetry(attempt, original)
        ? (connectionReservation ? "original_agent_connection_reservation_requires_owner" : "Agent 任务尚未送达。连接恢复后，核对可继续原投递。")
        : "original_agent_completion_pending";
      if(original?.request?.status==="awaiting_response")attempt.state="running";
      return;
    }
    attempt.completionConfirmed=true;delete attempt.uncertain;
    const responder=original.request.response?.by;
    if(responder?.threadId!==target.threadId || responder.agentAdapter && responder.agentAdapter!==target.agentAdapter) {attempt.state="failed";attempt.reason="completion_target_mismatch";return;}
    let completion;
    try { completion = JSON.parse(original.request.response.result); }
    catch { /* The confirmed reply is immutable. Report an invalid result as a failure below. */ }
    if (completion?.status === "failed") { attempt.state = "failed"; attempt.reason = String(completion.reason || "Agent 执行失败。"); return; }
    if (completion?.status !== "succeeded") { attempt.state = "failed"; attempt.reason = "structured_completion_receipt_required"; return; }
    try {
      if (node.config.textOutput === true && (typeof completion.text !== "string" || !completion.text.trim() || completion.text.length > TEXT_LIMIT_CHARS)) throw new Error("Agent 没有返回有效的生成文本。");
      Object.assign(attempt,await validateArtifacts(node,run.binding.roots,attempt.baseline,completion,attempt.id,run.machineId));
      if (node.config.textOutput === true) attempt.outputText = completion.text;
      const agentReply = typeof completion.text === "string" ? completion.text.trim() : undefined;
      await this.archiveAgentReply(run, node, attempt, agentReply);
      delete attempt.reason;
      attempt.state="succeeded";attempt.receipt={requestId:original.request.id,deliveryId:original.deliveryId,response:original.request.response,
        ...(agentReply && {agentReply})};
      attempt.finishedAt ??= timestamp();
      await this.archiveNodeResult(run, node, attempt).catch(() => this.runtime.auditWorkbench?.("workbench_node_result_archive_failed", attempt.id, "failed"));
      await this.archiveTextVersions(run, node, attempt);
    }
    catch(error){attempt.state="failed";attempt.reason=error.message;}
  }
  async reconcileCancelledAgent(run, node, attempt, access, signal) {
    const tasks = this.runtime.agentTasks;
    const target = agentTarget(node, run.binding);
    const original = await tasks?.inspect(attempt.id, target?.threadId, target?.agentAdapter);
    if (original?.request?.status === "responded") {
      const recorded = attempt.originalReceipt;
      if (!recorded?.request?.source?.connection && !original.request.source?.connection) return true;
      return !!recorded?.deliveryId && recorded.deliveryId === original.deliveryId
        && recorded.request?.id === original.request.id;
    }
    if (!tasks?.freezeUnsent || !provenUnsentAgentReceipt(attempt, original,
      original?.state === "frozen" ? "frozen" : "prepared")) return false;
    if (!target?.threadId || !target.agentAdapter) return false;
    const source = original.request.source;
    let sourceThreadId;
    if (source?.connection) {
      // Older runs reserved under a local Manager connection, not the configured task.
      // Recover only the same connection from the original execution receipt. The ledger
      // still checks the original IDs, target and transport proof before it freezes.
      const recorded = attempt.originalReceipt?.request?.source;
      const fields = ["managerInstanceId", "id", "authorizationIncarnation"];
      if (source.threadId !== "" || recorded?.threadId !== "" || source.connection.kind !== "connection"
        || recorded.connection?.kind !== "connection" || source.connection.transport !== "local"
        || recorded.connection.transport !== "local" || !source.connection.managerInstanceId || !source.connection.id
        || fields.some(field => source.connection[field] !== recorded.connection[field])) return false;
      sourceThreadId = "";
    } else {
      sourceThreadId = agentSource(node, run.binding)?.sourceThreadId;
      if (!sourceThreadId) return false;
    }
    const binding = {
      callerDeliveryId: attempt.id,
      deliveryId: original.deliveryId,
      requestId: original.request.id,
      sourceThreadId,
      targetThreadId: target.threadId,
      targetProvider: target.agentAdapter,
    };
    access?.beforeMutation();
    signal?.throwIfAborted();
    const receipt = await tasks.freezeUnsent(binding);
    if (receipt?.callerDeliveryId !== binding.callerDeliveryId || receipt.deliveryId !== binding.deliveryId
      || receipt.requestId !== binding.requestId || !Number.isFinite(Date.parse(receipt.frozenAt))) return false;
    attempt.cancellationEvidence = { kind: "original_agent_delivery_frozen", ...receipt };
    return true;
  }

  async reconcileCancelledProcess(run, node, attempt, signal) {
    const observation = this.runtime.queryWorkbenchProcess?.(attempt.id);
    if (observation?.state === "exited" && run.generation === this.runtime.generation && run.machineId === this.runtime.machineId) {
      return Boolean(attempt.leaseId && observation.leaseId === attempt.leaseId);
    }
    const processState = observation?.state;
    const localProcess = node.kind === "command" || node.kind === "agent" && node.config.cli;
    if (processState === "running" || !localProcess || !attempt.startedAt
      || !run.generation || run.generation === this.runtime.generation || run.machineId !== this.runtime.machineId) return false;
    if (attempt.hostProcessScope && attempt.localProcessDispatch === "requested") {
      const identity = { generation: run.generation, machineId: run.machineId, attemptId: attempt.id,
        startedAt: attempt.startedAt, hostProcessScope: attempt.hostProcessScope };
      const proof = await this.runtime.queryWorkbenchHostProcessRetirement?.(identity);
      signal?.throwIfAborted();
      if (proof?.kind === "host_generation_job_absent" && proof.generation === identity.generation
        && proof.machineId === identity.machineId && proof.attemptId === identity.attemptId
        && proof.startedAt === identity.startedAt
        && Date.parse(proof.stoppedAt) >= Date.parse(identity.startedAt) && Date.parse(proof.stoppedAt) <= Date.now()) {
        attempt.cancellationEvidence = proof;
        return true;
      }
    }
    if (!attempt.leaseId) return false;
    const identity = { generation: run.generation, machineId: run.machineId, attemptId: attempt.id,
      leaseId: attempt.leaseId, startedAt: attempt.startedAt };
    const evidence = await this.runtime.queryWorkbenchProcessRetirement?.(identity);
    if (evidence?.kind !== "host_generation_job_empty" || !evidence.hostOperationId
      || Object.keys(identity).some(key => evidence[key] !== identity[key])
      || !(Date.parse(evidence.stoppedAt) >= Date.parse(identity.startedAt))
        || Date.parse(evidence.stoppedAt) > Date.now()) return false;
    attempt.cancellationEvidence = evidence;
    return true;
  }

  async assertAvailable(resources) {
    for (const id of this.admission.pendingRecovery(resources)) {
      try {
        await this.read(id);
        await this.reconcileRun(this.runs.get(id));
      } catch {
        this.noteRecordIssue(id, "execution_recovery_failed", "runs");
      }
    }
    await this.admission.assertAvailable(resources);
  }

  reconcileRun(run, access, changed = false, previousOwnerRetired = false, signal) {
    if (this.runtime.readOnly || run.state === "queued" || this.flights.has(run.id)) return;
    const current = this.reconciliations.get(run.id);
    if (current) return current;
    const operation = this.reconcileRunEvidence(run, access, changed, previousOwnerRetired, signal)
      .finally(() => this.reconciliations.delete(run.id));
    this.reconciliations.set(run.id, operation);
    return operation;
  }

  reconcileInBackground(run) {
    if (this.closing || this.recoveryPending || this.reconciliations.has(run.id)) return;
    void this.reconcileRun(run)?.catch(() => this.noteRecordIssue(run.id, "execution_recovery_failed", "runs"));
  }

  async reconcileRunEvidence(original, access, changed, previousOwnerRetired, signal) {
    const run = structuredClone(original);
    const nodes = new Map(run.snapshot.graph.nodes.map(node => [node.id, node]));
    for (const attempt of liveAttempts(run).filter(row => row.uncertain)) {
      signal?.throwIfAborted();
      const node = nodes.get(attempt.nodeId);
      if (!node) continue;
      let stopped = false;
      try {
        if (node.kind === "agent" && !node.config.cli && !node.config.apiModelId && !node.config.manualContent) {
          if (run.cancelRequested && await this.reconcileCancelledAgent(run, node, attempt, access, signal)) {
            stopped = true;
            attempt.completionConfirmed = true;
          }
        } else if (node.kind === "generate" && !isSpeechStep(node)) {
          const jobId = attempt.jobId ?? this.media.submissionReceipt?.(attempt.id)?.id;
          const job = this.media.jobs.get(jobId);
          stopped = Boolean(job && this.media.catalog?.states[job.status]?.terminal);
          if (stopped) {
            attempt.jobId = jobId;
            attempt.cancellationEvidence = { kind: "original_media_terminal", jobId, status: job.status };
          }
        } else if (node.kind === "command" || node.kind === "agent" && node.config.cli && !node.config.manualContent) {
          stopped = await this.reconcileCancelledProcess(run, node, attempt, signal);
        } else if (previousOwnerRetired && run.machineId === this.runtime.machineId
          && (["asset", "resource", "web-search", "canvas"].includes(node.kind) || node.kind === "agent" || isSpeechStep(node))) {
          // These nodes cannot publish a Workbench result after their owner retires. A child has its own run and fence.
          stopped = true;
          attempt.cancellationEvidence = { kind: "workbench_owner_retired" };
        }
      } catch {
        signal?.throwIfAborted();
        this.noteRecordIssue(run.id, "execution_evidence_unavailable", "runs");
        continue;
      }
      if (!stopped) continue;
      attempt.state = run.cancelRequested ? "cancelled" : "interrupted";
      attempt.finishedAt ??= timestamp();
      delete attempt.uncertain;
      changed = true;
    }
    signal?.throwIfAborted();
    if (changed) {
      this.summarize(run);
      if (!run.cancelRequested && run.state === "interrupted"
        && !liveAttempts(run).some(row => row.uncertain || row.dispatchStarted && !row.completionConfirmed)) {
        run.state = "completed_with_errors";
      }
      await this.persist(run);
      Object.assign(original, run);
    }
    signal?.throwIfAborted();
    if (terminalRuns.has(run.state) && !this.admission.hasUnsettled(run.id)) await this.release(run, !previousOwnerRetired, signal);
  }

  async refresh(id,access) {
    this.observeAgentEvents();
    access?.beforeMutation();await this.read(id);const run=this.runs.get(id);
    await this.reconcileRun(run, access);
    if(!run.cancelRequested && Object.values(run.attempts).some(attempt=>attempt.state==="waiting_agent"||attempt.state==="running"&&attempt.dispatchStarted))this.pump(run, undefined, true);
    return this.read(id);
  }
  /** Live output only changes what the canvas displays. It is published at most once a second;
   *  the next persist writes the same fields into the run record. */
  noteActivity(run, attempt, entry) {
    const at = timestamp();
    attempt.lastActivityAt = at;
    if (entry && typeof entry.text === "string") attempt.lastOutput = { at, stream: entry.stream, text: entry.text.slice(0, lastOutputChars) };
    const live = this.liveActivity.get(run.id) ?? { at: 0, timer: undefined };
    this.liveActivity.set(run.id, live);
    if (live.timer) return;
    live.timer = setTimeout(() => {
      live.timer = undefined; live.at = Date.now();
      if (this.closing || this.runs.get(run.id) !== run) return;
      this.publish("workbench.changed", { state: run.state, projectId: run.projectId, canvasId: run.canvasId,
        ...(run.independentDate ? { independentDate: run.independentDate } : {}), ...(run.queuedAt ? { queuedAt: run.queuedAt } : {}), ...runAttemptActivity(run) });
    }, Math.max(0, 1000 - (Date.now() - live.at)));
    live.timer.unref?.();
  }
  log(run, entry) {
    const attempt = entry.attemptId ? Object.values(run.attempts).find(row => row.id === entry.attemptId) : undefined;
    if (attempt) this.noteActivity(run, attempt, entry);
    const previous=this.logWrites.get(run.id)||Promise.resolve();
    const next=previous.then(async()=>{const row={sequence:++run.sequence,at:timestamp(),...entry};await fs.appendFile(path.join(this.root,"runs",`${run.id}.jsonl`),JSON.stringify(row)+"\n");});
    this.logWrites.set(run.id,next);return next.finally(()=>{if(this.logWrites.get(run.id)===next)this.logWrites.delete(run.id);});
  }
  /**
   * §7.1: a command node and a model node must not read the same in the log.
   * Only this helper decides the wording; the raw stream keeps the tool output.
   */
  startLine(node, run) {
    const title = node.title || node.id;
    if (node.kind === "command") {
      const argv = Array.isArray(node.config.argv) ? node.config.argv.filter(value => typeof value === "string") : [];
      const tool = typeof node.config.toolKey === "string" && node.config.toolKey ? node.config.toolKey : "命令";
      const line = argv.length ? `${tool} ${argv.join(" ")}` : tool;
      return `▶ ${title} 执行 ${line}`;
    }
    if (node.kind === "agent" || node.kind === "generate") {
      const sources = (node.inputs ?? []).map(input => {
        const producer = run.snapshot.graph.nodes.find(candidate => candidate.id === input.producerNodeId);
        return `${producer?.title || input.producerNodeId}(${input.artifactKey})`;
      });
      const what = node.kind === "generate" ? "调用媒体生成" : "调用模型生成";
      return sources.length ? `▶ ${title} 接收 ${sources.length} 份材料：${sources.join("、")} → ${what}` : `▶ ${title} ${what}`;
    }
    if (node.kind === "human") return `▶ ${title} 等待人工确认`;
    if (node.kind === "asset") return `▶ ${title} 读取材料 ${node.config.ref?.path || ""}`.trim();
    if (node.kind === "canvas") return `▶ ${title} 运行子画布 ${node.config.canvasId || "(未选择)"}`;
    return `▶ ${title} 开始`;
  }
  /** §7.1: a finished node names the artifacts it produced, so the log alone answers "what came out". */
  finishLine(node, attempt) {
    const title = node.title || node.id;
    if (attempt.state !== "succeeded") return `✗ ${title} ${attempt.state}${attempt.reason ? `：${attempt.reason}` : ""}`;
    const names = (attempt.artifacts ?? []).map(artifact => artifact.path?.split("/").at(-1) || artifact.key).filter(Boolean);
    if (isSpeechStep(node) && attempt.receipt?.segmentCount != null)
      return `✓ ${title} ${attempt.receipt.durationSeconds} 秒，复用 ${attempt.receipt.cacheHits}/${attempt.receipt.segmentCount} 段 → ${names.join('、')}`;
    return names.length ? `✓ ${title} 生成完成 → ${names.join("、")}` : `✓ ${title} 完成`;
  }
  /** §6.2: the first line states the scope, before any node runs. */
  scopeLine(run) {
    const selected = new Set(run.selected ?? run.snapshot.graph.nodes.map(node => node.id));
    const nodes = run.snapshot.graph.nodes.filter(node => selected.has(node.id));
    const disabled = nodes.filter(node => node.enabled === false).length;
    const approvals = nodes.filter(node => node.approval === true || node.config?.approval === true).map(node => node.title || node.id);
    const parts = [`拓扑序 ${nodes.length} 个节点（已禁用跳过 ${disabled} 个）`];
    if (approvals.length) parts.push(`会停下等确认：${approvals.join("、")}`);
    return parts.join("；");
  }
  onMediaChanged(jobId) {
    const job=this.media.jobs.get(jobId);if(!job||!this.media.catalog?.states[job.status]?.terminal)return;
    for(const resolve of this.mediaWaiters.get(jobId)?.values()||[])resolve(job);this.mediaWaiters.delete(jobId);
    for (const run of this.runs.values()) {
      if (liveAttempts(run).some(attempt => attempt.uncertain && attempt.jobId === jobId)) this.reconcileInBackground(run);
    }
  }
  waitForMedia(jobId,attemptId) {
    const job=this.media.jobs.get(jobId);if(!job)return Promise.reject(new Error("原媒体任务不存在。"));
    if(this.media.catalog?.states[job.status]?.terminal || job.status==="succeeded")return Promise.resolve(job);
    return new Promise(resolve=>{const listeners=this.mediaWaiters.get(jobId)||new Map();listeners.set(attemptId,resolve);this.mediaWaiters.set(jobId,listeners);this.onMediaChanged(jobId);});
  }
  async requestMediaCancellation(attempt, retry) {
    // Submission and retirement can see the same job ID on either side of its
    // durable write. Share the call per attempt, not per shared media job.
    const current = this.mediaCancellations.get(attempt);
    if (current?.pending) return current.pending;
    if (current && !retry) return;
    const cancellation = {};
    this.mediaCancellations.set(attempt, cancellation);
    try {
      cancellation.pending = this.media.cancel(attempt.jobId);
      await cancellation.pending;
    } finally {
      // Keep only the marker so a late automatic caller cannot repeat a 409.
      delete cancellation.pending;
    }
  }
  async cancelMedia(attempt, retry = false) {
    attempt.state = "cancelling"; attempt.uncertain = true;
    try {
      const job = this.media.jobs.get(attempt.jobId);
      if (!this.media.catalog?.states[job?.status]?.terminal) await this.requestMediaCancellation(attempt, retry);
    } catch { attempt.reason = "original_media_job_still_running"; }
    const job = this.media.jobs.get(attempt.jobId);
    if (this.media.catalog?.states[job?.status]?.terminal) {
      attempt.state = "cancelled"; delete attempt.uncertain; delete attempt.reason;
    }
    // The original media owner keeps running jobs. Retirement joins only this run's cancellation handling.
    this.onMediaChanged(attempt.jobId);
    const listeners = this.mediaWaiters.get(attempt.jobId);
    listeners?.get(attempt.id)?.(job); listeners?.delete(attempt.id);
    if (listeners?.size === 0) this.mediaWaiters.delete(attempt.jobId);
  }
  async logs(id, after = 0, limit = 100) {
    await this.read(id); if (!Number.isSafeInteger(after) || after < 0 || !Number.isSafeInteger(limit) || limit < 1 || limit > 500) throw new VideoError("日志游标无效。");
    const rows = [], file = path.join(this.root, "runs", `${id}.jsonl`);
    if (!await fs.stat(file).catch(missing)) return { entries: [], nextCursor: after };
    const stream = createReadStream(file), reader = createInterface({ input: stream, crlfDelay: Infinity });
    try { for await (const line of reader) { const row = JSON.parse(line); if (row.sequence > after) rows.push(row); if (rows.length >= limit) break; } }
    finally { reader.close(); stream.destroy(); }
    return { entries: rows, nextCursor: rows.at(-1)?.sequence ?? after };
  }
  async cliRunResults(id, access, signal) {
    const run = await this.readRecord(id);
    await this.projects.readCanvas(run.projectId, run.canvasId, access);
    const results = await this.collectCliResults(run, undefined, signal);
    access?.assert();
    return { results };
  }
  async collectCliResults(run, onlyNodeId, signal) {
    const results = Object.create(null), byAttemptId = new Map();
    for (const node of run.snapshot.graph.nodes.filter(isCliNode)) {
      if (onlyNodeId && node.id !== onlyNodeId) continue;
      const attempt = run.attempts[node.id];
      if (!hasCliResult(attempt)) continue;
      const output = typeof attempt.outputText === "string" ? attempt.outputText.trim() : "";
      const result = {
        attemptId: attempt.id, state: attempt.state, startedAt: attempt.startedAt,
        ...(attempt.finishedAt ? { finishedAt: attempt.finishedAt } : {}),
        ...(Number.isSafeInteger(attempt.receipt?.exitCode) ? { exitCode: attempt.receipt.exitCode } : {}),
        ...(attempt.reason && attempt.state === "failed" ? { error: attempt.reason } : {}),
        ...(output ? { output: output.slice(0, cliResultTextChars) } : {}),
        ...(attempt.cliResultFile ? { fileAvailable: true } : {}),
        logAvailable: false, lines: [], truncated: output.length > cliResultTextChars,
      };
      results[node.id] = result;
      byAttemptId.set(attempt.id, result);
    }
    const file = path.join(this.root, "runs", `${run.id}.jsonl`);
    if (byAttemptId.size && await fs.stat(file).catch(missing)) {
      const stream = createReadStream(file, { signal });
      const reader = createInterface({ input: stream, crlfDelay: Infinity });
      let incomplete = false;
      try {
        for await (const line of reader) {
          let row;
          try { row = JSON.parse(line); } catch { incomplete = true; continue; }
          const result = byAttemptId.get(row?.attemptId);
          if (!result || typeof row.text !== "string") continue;
          if (row.stream === "status" && row.kind === "error") {
            result.error ??= row.text.slice(0, cliResultLineChars);
          } else if ((row.stream === "stdout" || row.stream === "stderr") && row.text.trim()) {
            if (result.lines.length === cliResultLineLimit) {
              result.lines.shift();
              result.truncated = true;
            }
            if (row.text.length > cliResultLineChars) result.truncated = true;
            result.lines.push({ stream: row.stream, text: row.text.slice(0, cliResultLineChars) });
          }
        }
      } finally { reader.close(); stream.destroy(); }
      for (const result of byAttemptId.values()) {
        result.logAvailable = !incomplete;
        result.truncated ||= incomplete;
      }
    }
    signal?.throwIfAborted();
    return results;
  }
  nodeResultLocation(runId, attemptId) {
    this.projects.id(runId); this.projects.id(attemptId);
    return { root: path.join(this.root, "runs", runId), relative: `results/${attemptId}.txt` };
  }
  async archiveTextVersions(run, node, attempt) {
    if (run.independentDate) return;
    await archiveGeneratedTextVersions(this, run, node, attempt)
      .catch(() => {
        run.textVersionsTracked = false;
        this.runtime.auditWorkbench?.("workbench_text_version_archive_failed", attempt.id, "failed");
      });
  }
  async nodeTextVersions(projectId, canvasId, query, access, signal) {
    return queryNodeTextVersions(this, projectId, canvasId, query, access, signal);
  }
  async archiveNodeResult(run, node, attempt) {
    if (attempt.artifacts?.some(artifact => !attempt.validation?.some(row => row.key === artifact.key && row.passed === false))) return;
    const prose = hasGeneratedText(node, attempt);
    let content;
    if (prose) content = attempt.outputText;
    else if (isCliNode(node) && hasCliResult(attempt)) {
      const result = (await this.collectCliResults(run, node.id))[node.id];
      if (!result) return;
      const lines = [
        node.title || node.id, `状态：${definition.nodeStates[attempt.state]?.label || attempt.state}`,
        ...(result.exitCode !== undefined ? [`退出码：${result.exitCode}`] : []),
        `开始：${result.startedAt}`, ...(result.finishedAt ? [`结束：${result.finishedAt}`] : []), "",
        ...[result.error, ...result.lines.map(line => `[${line.stream}] ${line.text}`), result.output].filter(Boolean),
      ];
      if (!result.error && !result.lines.length && !result.output) lines.push(result.logAvailable ? "未输出内容。" : "原执行未保留可读取的输出。");
      if (result.truncated) lines.push("", "此文件含最近一段输出，完整日志见原运行记录。");
      content = lines.join("\n") + "\n";
    } else return;
    const { root, relative } = this.nodeResultLocation(run.id, attempt.id);
    await this.atomicContent(path.join(root, relative), content);
    attempt[prose ? "textResultFile" : "cliResultFile"] = {
      sha256: createHash("sha256").update(content).digest("hex"), bytes: Buffer.byteLength(content),
    };
  }
  async cliResultContent(id, nodeId, request, access, signal) {
    return this.nodeResultContent(id, nodeId, request, access, signal, true);
  }
  async nodeResultContent(id, nodeId, request, access, signal, cliOnly = false) {
    access?.assert();
    const run = await this.readRecord(id);
    await this.projects.readCanvas(run.projectId, run.canvasId, access);
    const node = run.snapshot.graph.nodes.find(row => row.id === nodeId);
    const attempt = node && run.attempts[node.id];
    const text = !cliOnly && attempt?.textResultFile;
    const record = text || (node && isCliNode(node) && attempt?.cliResultFile);
    if (!record) throw new VideoError("该节点没有归档的执行结果文件。", 404);
    const { root, relative } = this.nodeResultLocation(run.id, attempt.id);
    const file = await ownedFile(root, relative);
    const current = await fingerprint(root, relative);
    if (current.sha256 !== record.sha256 || current.bytes !== record.bytes)
      throw new VideoError("执行结果文件已变化，请核对原运行日志。", 409);
    access?.assert();
    return openMedia(request, file, "text/plain; charset=utf-8", `${node.title || node.id}${text ? "" : "-执行结果"}.txt`, access, { signal });
  }
  async existingAudioFile(run, canvas, node, requirement) {
    if (requirement?.previewExistingAudio !== true || (requirement.root || "output") !== "output" ||
        run.snapshot.workspaceBindingKey !== canvas.workspaceBindingKey) return;
    const producer = run.snapshot.graph.nodes.find(row => row.id === node.id);
    if (run.attempts[node.id]?.state !== "succeeded" || producer?.kind !== node.kind) return;
    const relative = expandVariables(requirement.path, run.snapshot.variables);
    const mime = workbenchPreviewMime(relative);
    if (!mime?.startsWith("audio/") || relative.includes("*")) return;
    const root = run.binding.roots.output;
    const bindings = await this.runtime.workbenchBindings();
    const current = bindings.workspaces?.[canvas.workspaceBindingKey];
    // Playback resolves the same trusted roots without probing the disk used to launch CLI tools.
    const binding = current && resolveWorkbenchBinding(current, run.snapshot.variables);
    if (!root || !path.isAbsolute(root) || binding?.roots.output !== root) return;
    const file = await ownedFile(root, relative);
    const info = await fs.stat(file);
    if (!info.isFile() || !info.size) return;
    return { file, mime, relative };
  }
  async existingAudioContent(id, nodeId, key, request, access, signal) {
    access?.assert();
    const run = await this.read(id);
    const canvas = await this.projects.readCanvas(run.projectId, run.canvasId, access);
    const node = canvas.graph.nodes.find(row => row.id === nodeId);
    const requirement = node?.requirements?.find(row => row.key === key);
    const audio = requirement && await this.existingAudioFile(run, canvas, node, requirement).catch(missing);
    if (!audio) throw new VideoError("该运行没有可试听的现有音频。", 404);
    access?.assert();
    return openMedia(request, audio.file, audio.mime, path.basename(audio.relative), access, { signal });
  }
  async runArtifact(id, artifactId, access) {
    access?.assert();
    this.projects.id(artifactId);
    const run = await this.read(id);
    const attempt = instanceRecords(run).find(row => row.artifacts?.some(item => item.artifactId === artifactId));
    const artifact = attempt?.artifacts.find(row => row.artifactId === artifactId);
    if(!artifact)throw new VideoError("产物不属于此运行。",404);
    return { run, attempt, artifact, root: artifact.root === "workbenchRunEvidence" ? this.root : run.binding.roots[artifact.root] };
  }
  async listArtifacts(id, access, signal) {
    access?.assert();
    signal?.throwIfAborted();
    const run = await this.readRecord(id);
    access?.assert();
    const withLocalPaths = access?.localArtifactPathsAllowed === true && run.machineId === this.runtime.machineId;
    const verified = new Map();
    const outputs = [];
    for (const declaration of run.snapshot.outputs ?? []) {
      const { key, label, nodeId, artifactKey } = declaration;
      const attempt = run.attempts[nodeId];
      const output = { key, ...(label !== undefined ? { label } : {}), nodeId, artifactKey,
        status: attempt && !this.projects.definition.nodeStates[attempt.state]?.terminal ? "pending" : "not-produced", files: [] };
      outputs.push(output);
      const items = Object.hasOwn(run.itemAttempts ?? {}, nodeId) ? run.itemAttempts[nodeId] : undefined;
      const artifacts = items ? items.flatMap(row => verifiedOutputArtifacts(row, artifactKey)) : verifiedOutputArtifacts(attempt, artifactKey);
      for (const artifact of artifacts) {
        signal?.throwIfAborted();
        access?.assert();
        let file = verified.get(artifact.artifactId);
        if (!file) {
          const { artifactId, bytes, sha256 } = artifact;
          file = { artifactId, fileName: path.basename(artifact.path), bytes, sha256, status: "available" };
          const root = run.binding.roots[artifact.root];
          try {
            const evidence = await this.currentArtifactEvidence(root, artifact, signal);
            const localPath = withLocalPaths ? await ownedFile(root, artifact.path) : undefined;
            Object.assign(file, { bytes: evidence.bytes, sha256: evidence.sha256,
              downloadPath: `/api/workbench/v2/runs/${encodeURIComponent(run.id)}/artifacts/${encodeURIComponent(artifactId)}`,
              ...(localPath ? { localPath } : {}) });
          } catch (error) {
            signal?.throwIfAborted();
            file.status = error.code === "ENOENT" ? "missing" : error.status === 409 ? "changed" : "unavailable";
          }
          access?.assert();
          verified.set(artifact.artifactId, file);
        }
        output.files.push(file);
      }
      const statuses = new Set(output.files.map(file => file.status));
      if (statuses.size) output.status = statuses.size === 1 ? statuses.values().next().value : "partial";
      if (output.files.length && items?.some(row => row.state !== "succeeded")) output.status = "partial";
    }
    access?.assert();
    signal?.throwIfAborted();
    return { runId: run.id, outputs };
  }
  artifactEditRecord(artifact, sha256) {
    return path.join(this.root, "artifact-edits", artifact.artifactId, sha256 + ".json");
  }
  async currentArtifactEvidence(root, artifact, signal) {
    return this.#checkArtifactEvidence(artifact, await fingerprint(root, artifact.path, signal));
  }
  artifactLocation(run, artifact) {
    if (!artifact.archiveNodeId) return { root: run.binding.roots[artifact.root], path: artifact.path };
    const scope = { projectId: run.projectId, canvasId: run.canvasId, nodeId: artifact.archiveNodeId };
    return { root: this.textVersions.root, path: this.textVersions.bodyPath(scope, artifact.sha256) };
  }
  async archivedTextArtifact(run, nodeId, artifact, access) {
    if (!this.textVersions || !editableArtifactExtensions.has(path.extname(artifact.path).toLowerCase())) return;
    const scope = { projectId: run.projectId, canvasId: run.canvasId, nodeId };
    if (await this.textVersions.readBody(scope, artifact.sha256, artifact.bytes, access)) {
      return { ...artifact, archiveNodeId: nodeId };
    }
  }
  async scopedArtifactEvidence(run, nodeId, artifact, access) {
    let live;
    try { live = await this.currentArtifactEvidence(run.binding.roots[artifact.root], artifact); }
    catch (error) {
      if (error.status !== 409 && !["ENOENT", "ENOTDIR"].includes(error.code)) throw error;
    }
    access?.assert();
    return live ?? await this.archivedTextArtifact(run, nodeId, artifact, access);
  }
  async #checkArtifactEvidence(artifact, current) {
    if (current.sha256 === artifact.sha256 && current.bytes === artifact.bytes) return artifact;
    const edit = await fs.readFile(this.artifactEditRecord(artifact, current.sha256), "utf8")
      .then(JSON.parse).catch(missing);
    if (!edit || edit.bytes !== current.bytes) throw new VideoError("产物已变化，请核对原验证记录。", 409);
    return { ...artifact, ...current };
  }
  async editableRunArtifact(id, artifactId, access) {
    const record = await this.runArtifact(id, artifactId, access);
    const { run, attempt, artifact, root } = record;
    const producer = run.snapshot.graph.nodes.find(node => node.id === attempt.nodeId);
    if (producer?.kind === "resource" || artifact.root === "workbenchRunEvidence" || attempt.state !== "succeeded" || !producer?.requirements?.some(row => row.key === artifact.key) ||
        !editableArtifactExtensions.has(path.extname(artifact.path).toLowerCase())) {
      throw new VideoError("此产物不支持正文编辑。", 415);
    }
    const revision = await this.currentArtifactEvidence(root, artifact);
    if (revision.bytes > artifactEditByteLimit) throw new VideoError("产物超过正文编辑上限。", 413);
    const file = await ownedFile(root, artifact.path);
    const handle = await fs.open(file, "r");
    const buffer = Buffer.alloc(revision.bytes + 1);
    let offset = 0;
    try {
      if (!(await handle.stat()).isFile()) throw new VideoError("产物不是普通文件。", 409);
      while (offset < buffer.length) {
        const { bytesRead } = await handle.read(buffer, offset, buffer.length - offset, null);
        if (!bytesRead) break;
        offset += bytesRead;
      }
    } finally { await handle.close(); }
    const bytes = buffer.subarray(0, offset);
    if (offset !== revision.bytes || createHash("sha256").update(bytes).digest("hex") !== revision.sha256) {
      throw new VideoError("产物已变化，请重新打开。", 409);
    }
    let text;
    try { text = new TextDecoder("utf-8", { fatal: true }).decode(bytes); }
    catch { throw new VideoError("只支持 UTF-8 文本产物。", 415); }
    if (text.includes("\u0000")) throw new VideoError("只支持 UTF-8 文本产物。", 415);
    if (text.length > TEXT_LIMIT_CHARS) throw new VideoError("产物超过正文编辑上限。", 413);
    return { ...record, file, text, bytes, revision: revision.sha256, bom: bytes.subarray(0, 3).equals(Buffer.from([0xef, 0xbb, 0xbf])) };
  }
  async readArtifactText(id, artifactId, access) {
    const { text, revision } = await this.editableRunArtifact(id, artifactId, access);
    access?.assert();
    return { text, revision };
  }
  saveArtifactText(id, artifactId, body, access) {
    const operation = async () => {
      access?.assert();
      if (this.closing || this.runtime.readOnly) throw new VideoError("运行拥有者不可用或只读。", 423);
      if (typeof body?.text !== "string" || body.text.length > TEXT_LIMIT_CHARS || body.text.includes("\u0000") ||
          typeof body.revision !== "string" || !/^[a-f0-9]{64}$/.test(body.revision)) {
        throw new VideoError("产物正文或版本无效。", 400);
      }
      const current = await this.editableRunArtifact(id, artifactId, access);
      const { run, artifact, attempt, root, file } = current;
      const canvas = await this.projects.readCanvas(run.projectId, run.canvasId, access);
      const node = resolveTemplates(canvas, this.projects.definition).graph.nodes.find(row => row.id === attempt.nodeId);
      const producer = run.snapshot.graph.nodes.find(row => row.id === attempt.nodeId);
      const binding = await this.bindings(canvas);
      const requirement = node?.requirements?.find(row => row.key === artifact.key);
      const original = producer.requirements.find(row => row.key === artifact.key);
      const runRoot = run.snapshot.workspaceBindingKey;
      if (!requirement || (requirement.root || "output") !== artifact.root ||
          runRoot !== canvas.workspaceBindingKey || binding.roots[artifact.root] !== root ||
          !original || expandVariables(requirement.path, run.snapshot.variables) !== original.path) {
        throw new VideoError("产物的画布绑定已变化，请刷新后重试。", 409);
      }
      const active = path.join(this.root, "locks", hash(`canvas:${run.projectId}:${run.canvasId}`));
      if (await fs.stat(active).catch(missing)) throw new VideoError("该画布正在运行，结束后可保存产物。", 409);
      const { artifacts } = await this.canvasActivity(run.projectId, run.canvasId, access);
      if (!artifacts[attempt.nodeId]?.some(row => row.artifactId === artifactId)) {
        throw new VideoError("此产物已有更新的运行结果，请打开最新产物。", 409);
      }
      const scope = { projectId: run.projectId, canvasId: run.canvasId, nodeId: attempt.nodeId };
      const spec = { ...scope, key: artifact.key, file: path.basename(artifact.path) };
      const restored = body.version !== undefined ? await readNodeTextVersion(this, scope, body.version, access) : undefined;
      if (restored && (restored.version.key !== spec.key || restored.version.file !== spec.file)) {
        throw new VideoError("该文字版本属于另一项产物。", 409);
      }
      const crlf = current.text.includes("\r\n") && !current.text.replace(/\r\n/g, "").includes("\n");
      const text = restored?.text ?? (crlf ? body.text.replace(/\r?\n/g, "\r\n") : body.text);
      const bytes = restored?.bytes ?? Buffer.from((current.bom ? "\ufeff" : "") + text);
      const revision = createHash("sha256").update(bytes).digest("hex");
      if (revision === current.revision) return { text, revision };
      if (body.revision !== current.revision) throw new VideoError("产物已被更新，当前修改已保留，请复制草稿后重新打开。", 409);
      const previousEdit = await fs.readFile(this.artifactEditRecord(artifact, current.revision), "utf8").then(JSON.parse).catch(missing);
      if (previousEdit?.textVersion?.revision === current.revision &&
          previousEdit.textVersion.projectId === scope.projectId && previousEdit.textVersion.canvasId === scope.canvasId &&
          previousEdit.textVersion.nodeId === scope.nodeId && previousEdit.textVersion.key === artifact.key) {
        await this.textVersions.commit(previousEdit.textVersion, access);
      } else if (current.revision === artifact.sha256) {
        const id = generatedVersionId(run, attempt, artifact);
        await this.textVersions.record({ ...spec, id, source: "generated", at: attempt.finishedAt ?? attempt.startedAt ?? run.createdAt }, current.bytes, access);
      } else if (previousEdit?.editedAt) {
        await this.textVersions.record({ ...spec, source: "edited", id: legacyEditVersionId(run, artifact, current.revision),
          at: previousEdit.editedAt }, current.bytes, access);
      }
      const editedAt = timestamp();
      const textVersion = await this.textVersions.prepare({ ...spec, source: "edited", event: randomUUID(), at: editedAt }, bytes, access);
      const temp = path.join(path.dirname(file), `.workbench-edit-${randomUUID()}.tmp`);
      access?.beforeMutation();
      try {
        await fs.writeFile(temp, bytes, { flag: "wx", mode: (await fs.stat(file)).mode & 0o777 });
        // A prepared receipt is only read when the live file matches its digest.
        const receiptFile = this.artifactEditRecord(artifact, revision);
        const prior = await fs.readFile(receiptFile, "utf8").then(JSON.parse).catch(missing);
        const legacyEdit = prior?.legacyEdit ?? (prior?.textVersion ? undefined : prior);
        await this.atomic(receiptFile, { bytes: bytes.length, previous: current.revision, editedAt, textVersion,
          ...(legacyEdit ? { legacyEdit } : {}) });
        const live = await fingerprint(root, artifact.path);
        if (live.sha256 !== current.revision || await ownedFile(root, artifact.path) !== file) {
          throw new VideoError("产物已被更新，当前修改已保留，请复制草稿后重新打开。", 409);
        }
        access?.beforeMutation();
        if (this.closing) throw new VideoError("工作台正在关闭，产物尚未保存。", 409);
        await fs.rename(temp, file);
      } finally { await fs.unlink(temp).catch(missing); }
      await this.textVersions.commit(textVersion, access)
        .catch(() => this.runtime.auditWorkbench?.("workbench_text_version_archive_failed", artifactId, "failed"));
      this.runtime.auditWorkbench?.("workbench_artifact_edited", artifactId, "committed");
      this.publish("workbench.artifact-changed", { projectId: run.projectId, canvasId: run.canvasId, artifactId });
      return { text, revision };
    };
    const next = this.serial.then(operation);
    this.serial = next.catch(() => {});
    return next;
  }
  async artifactContent(id, artifactId, request, access, signal) {
    const record = await this.runArtifact(id, artifactId, access);
    return this.#openArtifact(record, request, access, signal);
  }
  async outputArtifactContent(id, artifactId, request, access, signal) {
    const record = await this.runArtifact(id, artifactId, access);
    const { run, attempt } = record;
    const selected = (run.snapshot.outputs ?? []).some(({ nodeId, artifactKey }) =>
      nodeId === attempt.nodeId && verifiedOutputArtifacts(attempt, artifactKey).some(item => item.artifactId === artifactId));
    if (!selected) throw new VideoError("该文件不是本次执行的画布对外产物。", 404);
    return this.#openArtifact(record, request, access, signal, true);
  }
  async #openArtifact({ run, attempt, artifact, root }, request, access, signal, attachment = false) {
    const mime = workbenchPreviewMime(artifact.path) ?? "application/octet-stream";
    const filename = path.basename(artifact.path);
    if (!attachment) {
      try {
        await this.currentArtifactEvidence(root, artifact, signal);
        const file = await ownedFile(root, artifact.path);
        access?.assert();
        return openMedia(request, file, mime, filename, access, { signal });
      } catch (error) {
        if (error.status !== 409 && !["ENOENT", "ENOTDIR"].includes(error.code)) throw error;
        const archived = await this.archivedTextArtifact(run, attempt.nodeId, artifact, access);
        if (!archived) throw error;
        const location = this.artifactLocation(run, archived);
        root = location.root;
        artifact = { ...artifact, path: location.path };
      }
    }
    signal?.throwIfAborted();
    const file = await ownedFile(root, artifact.path);
    access?.assert();
    const fileHandle = await fs.open(file, "r");
    try {
      const { verifiedStat, ...current } = await fingerprintHandle(fileHandle, signal);
      await this.#checkArtifactEvidence(artifact, current);
      return await openMedia(request, file, mime, filename, access, { signal, attachment, fileHandle, verifiedStat });
    } catch (error) {
      await fileHandle.close().catch(() => {});
      throw error;
    }
  }
  /** What a confirmation relies on: frozen inputs, upstream products and the products it accounts for. */
  confirmationBasis(run, attempt, own = []) {
    const rows = [], seen = new Set();
    const add = (source, row) => {
      if (!row || typeof row.root !== "string" || typeof row.path !== "string") return;
      const identity = `${source}\u0000${row.root}\u0000${row.path}\u0000${row.sha256 ?? ""}`;
      if (seen.has(identity) || rows.length >= 200) return;
      seen.add(identity);
      rows.push({ source, ...(row.key === undefined ? {} : { key: row.key }), root: row.root, path: row.path,
        ...(row.sha256 === undefined ? {} : { sha256: row.sha256 }), ...(row.bytes === undefined ? {} : { bytes: row.bytes }) });
    };
    for (const row of attempt.inputEvidence ?? []) add("input", row.ref ? { ...row, root: row.ref.root, path: row.ref.path } : row);
    for (const other of Object.values(run.attempts)) if (other.nodeId !== attempt.nodeId) for (const row of other.artifacts ?? []) add("upstream", row);
    for (const row of own ?? []) add("confirmed", row);
    return rows;
  }
  /** Declared requirements are still checked without client evidence: an unchanged pre-existing file is not a produced one. */
  async confirmDeclaredArtifacts(run, node, attempt, identity, confirmedAt) {
    const observed = await inspectRequirements(node.requirements, run.binding.roots).catch(error => { throw new VideoError(error.message, 409); });
    const baseline = attempt.baseline ?? [];
    const changed = observed.filter(row => { const old = baseline.find(before => before.key === row.key && before.root === row.root && before.path === row.path); return !old || old.sha256 !== row.sha256; });
    const evidence = { confirmedBy: identity, confirmedAt, writes: changed.map(row => ({ ...row, attemptId: attempt.id })), validated: observed, reused: [] };
    await this.applyHumanArtifacts(run, node, attempt, evidence,
      "；免证据确认只核对当前已声明产物，如需提交产物证据请带 evidence 重新提交。");
  }
  async applyHumanArtifacts(run, node, attempt, evidence, hint = "") {
    try { Object.assign(attempt, await validateArtifacts(node, run.binding.roots, attempt.baseline ?? [], evidence ?? {}, attempt.id, run.machineId)); }
    catch (error) { throw new VideoError(error.message + hint, 409); }
  }
  /** Human results: the original evidence submission, or an explicit confirmation that only releases successors. */
  async completeHuman(id, body, access) {
    access?.beforeMutation(); const run = this.runs.get(this.projects.id(id)), attempt = run?.attempts?.[body?.nodeId];
    const identity = typeof body?.identity === "string" ? body.identity.trim() : "", confirmedAt = timestamp();
    if (!attempt || attempt.id !== body?.attemptId || run.cancelRequested || !isWaitingHuman(attempt.state) || !identity) throw new VideoError("人工提交需要等待中的原 attempt 与确认人身份。", 409);
    if (identity.length > 200) throw new VideoError("确认人身份最多 200 个字符。", 400);
    const node = run.snapshot.graph.nodes.find(node => node.id === body.nodeId);
    if (!node) throw new VideoError("人工提交的节点不存在。", 409);
    if (attempt.approval?.required === true) {
      // The node has not run yet: the confirmation releases its own dispatch, never marks it done.
      attempt.confirmation = { mode: "approval", identity, confirmedAt, basis: this.confirmationBasis(run, attempt),
        ...(body.evidence === undefined ? {} : { evidence: body.evidence }) };
      delete attempt.reason;
      await this.persist(run); this.pump(run); return this.read(id);
    }
    const evidence = body.evidence === undefined || body.evidence === null ? undefined : body.evidence;
    if (evidence === undefined && Array.isArray(node.requirements) && node.requirements.length) await this.confirmDeclaredArtifacts(run, node, attempt, identity, confirmedAt);
    else await this.applyHumanArtifacts(run, node, attempt, evidence);
    attempt.confirmation = { mode: evidence === undefined ? "confirm" : "evidence", identity, confirmedAt, basis: this.confirmationBasis(run, attempt, attempt.artifacts) };
    attempt.receipt = { identity, confirmedAt, ...(evidence === undefined ? {} : { evidence }) };
    attempt.state = "succeeded"; attempt.finishedAt = timestamp(); await this.persist(run); this.pump(run); return this.read(id);
  }
  async cancel(id, access) {
    access?.beforeMutation();
    await this.read(id);
    if (this.runs.get(id).state === "queued") {
      const cancelled = await this.serializeStart(async () => {
        const run = this.runs.get(id);
        if (run.state !== "queued") return false;
        access?.beforeMutation();
        const next = structuredClone(run);
        next.cancelRequested = true;
        next.state = "cancelled";
        next.queueCancelled = true;
        for (const attempt of liveAttempts(next)) attempt.state = "cancelled";
        await this.persist(next);
        this.runs.set(id, next);
        this.wakeQueuedRuns();
        return true;
      });
      if (cancelled) return this.read(id);
    }
    const reconciliation = this.reconciliations.get(id);
    if (reconciliation) await reconciliation.catch(() => {});
    access?.beforeMutation();
    const run = this.runs.get(id);
    if (terminalRuns.has(run.state) && !this.admission.hasUnsettled(run.id)) return this.read(id);
    const retryMedia = run.cancelRequested === true && !this.closing;
    run.cancelRequested = true; run.state = "cancelling";
    for (const attempt of liveAttempts(run)) {
      const process = this.processes.get(attempt.id);
      const modelRequest = this.modelRequests.get(attempt.id);
      if (modelRequest) {
        attempt.state = "cancelling";
        modelRequest.abort();
      }
      else if (process) {
        attempt.state = "cancelling";let timer;
        try {await Promise.race([Promise.all([process.cancel(), process.settled]),new Promise((_,reject)=>{timer=setTimeout(()=>reject(new Error("termination_unconfirmed")),3000);})]);attempt.state="cancelled";delete attempt.uncertain;}
        catch {attempt.uncertain=true;}finally{clearTimeout(timer);}
      }
      else if (["pending", "ready", "waiting_human", "waiting_approval"].includes(attempt.state)) attempt.state = "cancelled";
      else if(attempt.state==="running"&&attempt.dispatchStarted){attempt.state="cancelling";attempt.uncertain=true;attempt.reason="original_agent_claim_release_required";}
      else if (["running", "cancelling"].includes(attempt.state) && attempt.jobId) await this.cancelMedia(attempt, retryMedia);
      else if (["running", "cancelling"].includes(attempt.state) && attempt.mediaRequestStarted) {attempt.state="cancelling";attempt.uncertain=true;attempt.reason="original_media_submission_outcome_unknown";}
      else if (attempt.state === "waiting_agent") {if(!attempt.dispatchStarted)attempt.state="cancelled";else{attempt.uncertain = true; attempt.reason = "original_agent_claim_release_required";}}
      else if (this.admission.needsReconciliation(run, attempt, run.snapshot.graph.nodes.find(node => node.id === attempt.nodeId))) {
        attempt.state = "interrupted"; attempt.uncertain = true; attempt.reason = "original_execution_liveness_unknown";
      }
    }
    this.summarize(run); await this.persist(run);
    if (run.state === "cancelled") await this.release(run);
    else await this.reconcileRun(run, access);
    return this.read(id);
  }
  release(run, wakeQueue = true, signal) {
    if(this.releases.has(run.id)) return this.releases.get(run.id);
    const flight=(async()=>{for (const resource of run.resources) {
      signal?.throwIfAborted();
      const directory = path.join(this.root, "locks", hash(resource));
      const text = await fs.readFile(path.join(directory, "owner.json"), "utf8").catch(missing);
      signal?.throwIfAborted();
      if (!text) continue;
      const owner = JSON.parse(text);
      if (owner.runId !== run.id) continue;
      await fs.unlink(path.join(directory, "owner.json")).catch(missing);
      await fs.rmdir(directory).catch(missing);
    }})();this.releases.set(run.id,flight);
    return flight.finally(() => {
      this.releases.delete(run.id);
      if (wakeQueue) this.wakeQueuedRuns();
    });
  }
  async close(closeStage = (_stage, operation) => operation()) {
    this.closing = true;
    for (const notice of this.modelPreviewNotices.values()) clearTimeout(notice);
    this.modelPreviewNotices.clear();
    await Promise.all([
      closeStage("workbench-cli-catalog", () => this.cli.close?.()),
      closeStage("workbench-run-cancellations", async () => {
        if (this.runtime.readOnly || this.recoveryPending) return;
        await Promise.all([...this.runs.values()]
          .filter(run => run.state !== "queued" && !terminalRuns.has(run.state))
          .map(run => this.cancel(run.id)));
      }),
      closeStage("workbench-agent-events", async () => {
        await this.agentEventStream?.cancel();
        await this.agentEventFlight;
      }),
    ]);
    await closeStage("workbench-run-flights", () => Promise.all([...this.flights.values(), ...this.reconciliations.values(), this.serial]));
  }
}
