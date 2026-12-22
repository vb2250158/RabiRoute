import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn, type ChildProcess } from "node:child_process";
import { config } from "@rabiroute/host-api/config";
import { getTimeoutMs } from "@rabiroute/host-api/shared/timeoutSettings";
import { reportAgentState } from "@rabiroute/host-api/agentAdapters/stateReporter";
import { recordDataMutationAudit } from "@rabiroute/host-api/observability/dataMutationAudit";
import { stopChildProcessTree } from "@rabiroute/host-api/runtime/windowsProcessTree";
import {
  codebuddyHomeDir,
  codebuddyCommandFor,
  discoverCodebuddyCliCandidates,
  type CodebuddyCliEntry
} from "./codebuddyHome.js";
import {
  codebuddySessionIdFor,
  markCodebuddyTranscript,
  findCodebuddySession,
  findCodebuddySessionByName,
  isCodebuddySessionId,
  listCodebuddySessions,
  normalizeWorkspacePath,
  observeCodebuddyDelivery,
  sameWorkspace,
  type CodebuddyDeliveryObservation,
  type CodebuddySessionSummary
} from "./codebuddySessions.js";

/**
 * The single real message path for this adapter.
 *
 * RabiRoute spawns the native CodeBuddy CLI in print mode, writes the rendered
 * Rabi message to the child's stdin, and asks the CLI to resume the bound
 * conversation by its exact native session ID. The prompt never travels through
 * argv, so Windows command-line limits do not truncate a delivered message.
 *
 * A delivery is accepted only when the owner's own transcript records the user
 * message. Exit code 0 is not acceptance: the CLI exits 0 for an in-band
 * authentication failure, so the recorded turn decides.
 */

const adapterType = "codebuddy";
const DEFAULT_PROMPT_TIMEOUT_MS = 10 * 60 * 1000;

export type CodebuddyCliState = {
  agentAdapterType: typeof adapterType;
  monitorSessionId?: string;
  monitorSessionName?: string;
  monitorSessionSource?: string;
  monitorProjectPath?: string;
  notificationCount?: number;
  lastNotificationAt?: string;
  lastNotificationError?: string;
  lastNotificationErrorAt?: string;
  lastDeliverySessionId?: string;
  lastDeliveryCreated?: boolean;
  lastDeliveryObserved?: boolean;
  lastDeliveryErrorCategory?: string;
  lastReplyPreview?: string;
  lastOutputPath?: string;
  statePath?: string;
};

export type CodebuddyDeliveryFailureCategory =
  | "not-installed"
  | "not-logged-in"
  | "workspace-missing"
  | "session-invalid"
  | "session-workspace-mismatch"
  | "cli-error"
  | "timeout"
  | "delivery-unconfirmed";

/** Failure text is actionable and keeps the native CLI wording verbatim. */
export class CodebuddyDeliveryError extends Error {
  readonly category: CodebuddyDeliveryFailureCategory;
  readonly nativeDetail?: string;
  constructor(category: CodebuddyDeliveryFailureCategory, message: string, nativeDetail?: string) {
    super(message);
    this.name = "CodebuddyDeliveryError";
    this.category = category;
    if (nativeDetail) this.nativeDetail = nativeDetail;
  }
}

let memoryState: CodebuddyCliState = { agentAdapterType: adapterType };
let deliveryQueue: Promise<unknown> = Promise.resolve();

function stateFilePath(): string {
  return path.join(config.dataDir, "codebuddy-state.json");
}

function readState(): CodebuddyCliState {
  if (memoryState.notificationCount !== undefined || memoryState.monitorSessionId) return memoryState;
  try {
    const parsed = JSON.parse(fs.readFileSync(stateFilePath(), "utf8")) as CodebuddyCliState;
    memoryState = { ...parsed, agentAdapterType: adapterType };
  } catch {
    // A missing or unreadable state file only means this is the first delivery.
  }
  return memoryState;
}

function writeState(state: CodebuddyCliState): void {
  memoryState = { ...state, agentAdapterType: adapterType, statePath: stateFilePath() };
  try {
    fs.mkdirSync(path.dirname(stateFilePath()), { recursive: true });
    fs.writeFileSync(stateFilePath(), `${JSON.stringify(memoryState, null, 2)}\n`, "utf8");
  } catch {
    // Diagnostics must not change the delivery result.
  }
  reportAgentState(adapterType, memoryState);
}

export function readCodebuddyAdapterState(): CodebuddyCliState {
  return { ...readState(), statePath: stateFilePath() };
}

export type CodebuddyDeliveryOptions = Readonly<{
  /** Interactive session sends can only resume the selected original task. */
  exact?: { authorize(): Promise<void>; onStart(): void };
  /** Exact native session ID from the Route binding. */
  threadId?: string;
  /** Workspace for this delivery; the bound session's own cwd applies when empty. */
  workspace?: string;
  sessionName?: string;
  cliBin?: string;
  permissionMode?: string;
  model?: string;
}>;

export type CodebuddyDeliveryResult = Readonly<{
  sessionId: string;
  nativeReceiptId?: string;
  created: boolean;
  resumed: boolean;
  observed: boolean;
  recordCount: number;
  transcriptPath?: string;
  replyText?: string;
  errorText?: string;
  exitCode: number | null;
  durationMs: number;
  model?: string;
  warnings: string[];
}>;

function resolveCli(configured: string | undefined, home: string): CodebuddyCliEntry {
  const explicit = configured?.trim();
  if (explicit) {
    const resolved = path.resolve(explicit);
    if (!fs.existsSync(resolved)) {
      throw new CodebuddyDeliveryError("not-installed",
        `指定的 CodeBuddy CLI 路径不存在：${resolved}。请更正“CLI 路径”，或留空以自动发现。`);
    }
    const node = path.extname(resolved) === "" || path.extname(resolved) === ".js" || path.extname(resolved) === ".mjs";
    return { path: resolved, version: "configured", source: "Route 指定的 CLI", node };
  }
  const discovered = discoverCodebuddyCliCandidates(home);
  const first = discovered[0];
  if (!first) {
    throw new CodebuddyDeliveryError("not-installed",
      `未找到 CodeBuddy CLI（npm 包 @tencent-ai/codebuddy-code）。已检查 PATH、"${path.join(process.env.APPDATA ?? "%APPDATA%", "npm")}"、RabiRoute 配套安装目录与 ${home}。`
      + "请先安装 CodeBuddy CLI，或在路由里填写“CLI 路径”。");
  }
  return first;
}

function resolveWorkspace(requested: string | undefined, bound: CodebuddySessionSummary | undefined): string {
  const explicit = requested?.trim();
  if (explicit) return path.resolve(explicit);
  if (bound?.projectPath) return path.resolve(bound.projectPath);
  const legacy = (config as { codexCwd?: string }).codexCwd?.trim();
  return path.resolve(legacy || process.cwd());
}

export type CodebuddyDeliveryPlan = Readonly<{
  sessionId: string;
  created: boolean;
  resumed: boolean;
  workspace: string;
  transcriptPath?: string;
  warnings: string[];
}>;

/**
 * Binding resolution shared by configuration and delivery.
 *
 * 1. A valid saved session ID that exists natively resumes that exact session.
 * 2. A missing/invalid ID falls back to saved name + workspace, newest match.
 * 3. Only zero matches creates a conversation, with a deterministic ID so a
 *    retry after an index delay lands on the same one.
 */
export function planCodebuddyDelivery(home: string, options: CodebuddyDeliveryOptions): CodebuddyDeliveryPlan {
  const warnings: string[] = [];
  const savedId = options.threadId?.trim() || process.env.CODEBUDDY_SESSION_ID?.trim();
  const savedName = options.sessionName?.trim() || process.env.CODEBUDDY_SESSION_NAME?.trim() || "";
  let bound: CodebuddySessionSummary | undefined;
  if (savedId && isCodebuddySessionId(savedId)) {
    bound = findCodebuddySession(home, savedId);
    if (!bound) warnings.push(`保存的会话 ${savedId} 在本机 CodeBuddy 会话目录中不存在。`);
  } else if (savedId) {
    warnings.push(`保存的会话 ID 不是合法的 CodeBuddy 会话 ID（${savedId}）；已改为按名称查找。`);
  }
  if (options.exact && (!bound?.projectPath || !path.isAbsolute(bound.projectPath) || bound.id !== options.threadId)) {
    throw new CodebuddyDeliveryError("session-invalid", "找不到指定的 CodeBuddy 会话或原工作目录。");
  }
  const workspace = resolveWorkspace(options.workspace, bound);
  if (bound && bound.projectPath && !sameWorkspace(bound.projectPath, workspace)) {
    throw new CodebuddyDeliveryError("session-workspace-mismatch",
      `会话 ${bound.id} 属于项目目录 ${bound.projectPath}，与本次工作目录 ${workspace} 不一致。`
      + "CodeBuddy 只能在同一项目目录内续接会话；请把“工作目录”改成该会话所属目录，或改选属于当前目录的会话。");
  }
  if (bound) {
    return { sessionId: bound.id, created: false, resumed: true, workspace, ...(bound.transcriptPath ? { transcriptPath: bound.transcriptPath } : {}), warnings };
  }
  if (savedName) {
    const listing = listCodebuddySessions(home, { maxFiles: 2000 });
    const match = findCodebuddySessionByName(listing.sessions, savedName, workspace);
    if (match) {
      return {
        sessionId: match.id, created: false, resumed: true, workspace,
        ...(match.transcriptPath ? { transcriptPath: match.transcriptPath } : {}), warnings
      };
    }
  }
  const sessionId = savedName
    ? codebuddySessionIdFor(savedName, workspace)
    : `rabi-${Date.now().toString(36)}`;
  // The deterministic ID is the create key, so a retry after an index delay lands
  // on the same conversation instead of producing a duplicate.
  const alreadyCreated = findCodebuddySession(home, sessionId);
  if (alreadyCreated) {
    // CodeBuddy titles are model-generated, so the configured name is only the
    // create key after the first turn; the deterministic ID keeps the binding.
    warnings.push(`已按确定性会话键 ${sessionId} 复用该会话（CodeBuddy 的可见标题由模型生成，不必等于配置名称）。`);
    return {
      sessionId: alreadyCreated.id, created: false, resumed: true, workspace,
      ...(alreadyCreated.transcriptPath ? { transcriptPath: alreadyCreated.transcriptPath } : {}),
      warnings
    };
  }
  if (savedName) warnings.push(`未找到名为“${savedName}”的同项目会话；将新建会话 ${sessionId} 并沿用该名称。`);
  return { sessionId, created: true, resumed: false, workspace, warnings };
}

type StreamEvent = Record<string, unknown>;

/** `--output-format stream-json` writes NDJSON; unrelated banner lines are ignored. */
export function parseCodebuddyStreamEvents(stdout: string): StreamEvent[] {
  const events: StreamEvent[] = [];
  for (const line of stdout.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed.startsWith("{")) continue;
    try {
      const value = JSON.parse(trimmed) as unknown;
      if (value && typeof value === "object" && !Array.isArray(value)) events.push(value as StreamEvent);
    } catch {
      // A truncated final line is not an event.
    }
  }
  return events;
}

export type CodebuddyStreamSummary = Readonly<{
  sessionId?: string;
  model?: string;
  resultText?: string;
  isError: boolean;
  errors: string[];
  errorCategory?: string;
  authRequired: boolean;
}>;

export function summarizeCodebuddyStream(events: readonly StreamEvent[]): CodebuddyStreamSummary {
  let sessionId: string | undefined;
  let model: string | undefined;
  let resultText: string | undefined;
  let isError = false;
  let errorCategory: string | undefined;
  const errors: string[] = [];
  for (const event of events) {
    if (event.type === "system" && event.subtype === "init") {
      if (typeof event.session_id === "string") sessionId = event.session_id;
      if (typeof event.model === "string") model = event.model;
    }
    if (event.type === "assistant") {
      const message = event.message;
      const content = message && typeof message === "object" ? (message as { content?: unknown }).content : undefined;
      if (Array.isArray(content)) {
        const text = content
          .filter((block): block is { type?: unknown; text?: unknown } => Boolean(block) && typeof block === "object")
          .filter(block => block.type === "text" && typeof block.text === "string")
          .map(block => block.text as string)
          .join("\n")
          .trim();
        if (text) resultText = text;
      }
    }
    if (event.type === "result") {
      if (typeof event.session_id === "string") sessionId = event.session_id;
      if (event.is_error === true) isError = true;
      if (typeof event.result === "string" && event.result.trim()) resultText = event.result.trim();
      const rawErrors = Array.isArray(event.errors) ? event.errors : [];
      for (const item of rawErrors) if (typeof item === "string" && item.trim()) errors.push(item.trim());
      const info = Array.isArray(event.errors_info) ? event.errors_info : [];
      for (const item of info) {
        if (!item || typeof item !== "object") continue;
        const detail = item as { category?: unknown; message?: unknown; details?: unknown };
        if (typeof detail.category === "string" && !errorCategory) errorCategory = detail.category;
        if (typeof detail.details === "string" && detail.details.trim()) errors.push(detail.details.trim());
        else if (typeof detail.message === "string" && detail.message.trim()) errors.push(detail.message.trim());
      }
    }
  }
  const authRequired = errorCategory === "auth"
    || errors.some(text => /\b401\b/.test(text) || /Authentication required/i.test(text) || /Please use \/login/i.test(text));
  return {
    ...(sessionId ? { sessionId } : {}),
    ...(model ? { model } : {}),
    ...(resultText ? { resultText } : {}),
    isError, errors, ...(errorCategory ? { errorCategory } : {}), authRequired
  };
}

export function promptTimeoutMs(): number {
  const raw = Number(process.env.CODEBUDDY_CLI_TIMEOUT_MS);
  return getTimeoutMs("agent.codebuddy.command", Number.isFinite(raw) && raw > 0 ? raw : DEFAULT_PROMPT_TIMEOUT_MS);
}

/** The exact argv this adapter uses; exported so tests and diagnostics agree. */
export function codebuddyPromptArgs(plan: Pick<CodebuddyDeliveryPlan, "sessionId" | "resumed">, options: CodebuddyDeliveryOptions = {}): string[] {
  const args = ["-p", "--output-format", "stream-json"];
  args.push(plan.resumed ? "--resume" : "--session-id", plan.sessionId);
  const permissionMode = options.permissionMode?.trim();
  if (permissionMode) args.push("--permission-mode", permissionMode);
  const model = options.model?.trim();
  if (model) args.push("--model", model);
  return args;
}

type PromptRun = { stdout: string; stderr: string; code: number | null; signal: NodeJS.Signals | null; timedOut: boolean };

/** The admitted delivery owns the child until both the process and stdio close. */
function runCodebuddyPrompt(
  entry: CodebuddyCliEntry,
  plan: CodebuddyDeliveryPlan,
  message: string,
  options: CodebuddyDeliveryOptions,
  timeoutMs: number
): Promise<PromptRun> {
  const { command, argsPrefix } = codebuddyCommandFor(entry);
  const args = [...argsPrefix, ...codebuddyPromptArgs(plan, options)];
  const child: ChildProcess = spawn(command, args, {
    cwd: plan.workspace,
    env: process.env,
    shell: false,
    windowsHide: true,
    stdio: ["pipe", "pipe", "pipe"]
  });
  options.exact?.onStart();
  return new Promise<PromptRun>((resolve, reject) => {
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    let processError: Error | undefined;
    let termination: Promise<void> | undefined;
    const timer = setTimeout(() => {
      timedOut = true;
      termination = Promise.resolve()
        .then(() => stopChildProcessTree(child))
        .catch(() => {});
    }, timeoutMs);
    child.stdout?.on("data", data => { stdout += data.toString(); });
    child.stderr?.on("data", data => { stderr += data.toString(); });
    child.once("error", error => { processError = error; });
    child.stdin?.on("error", () => { /* the child may exit before reading stdin */ });
    child.once("close", async (code, signal) => {
      clearTimeout(timer);
      if (termination) {
        try { await termination; } catch { /* the timeout report stands */ }
      }
      if (processError) {
        const missingCwd = plan.workspace && !fs.existsSync(plan.workspace);
        reject(new CodebuddyDeliveryError(
          missingCwd ? "workspace-missing" : "not-installed",
          missingCwd
            ? `项目目录不存在：${plan.workspace}。请重新选择存在的目录后再投递。`
            : `CodeBuddy CLI 无法启动：${processError.message}。请检查“CLI 路径”或重新安装 CodeBuddy CLI。`,
          stderr || processError.message
        ));
        return;
      }
      resolve({ stdout, stderr, code: code ?? null, signal, timedOut });
    });
    // The message travels on stdin so long Rabi deliveries are never truncated
    // by the platform command-line limit.
    child.stdin?.end(message);
  });
}

function truncate(value: string, maxLength = 1200): string {
  const text = value.trim();
  return text.length <= maxLength ? text : `${text.slice(0, maxLength)}...`;
}

function appendDeliveryRecord(record: Record<string, unknown>): string | undefined {
  const file = path.join(config.dataDir, "codebuddy-deliveries.jsonl");
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.appendFileSync(file, `${JSON.stringify(record)}\n`, "utf8");
    recordDataMutationAudit({
      group: "agent-session",
      event: "codebuddy_delivery_recorded",
      owner: "codebuddy",
      action: "append-record",
      target: { type: "codebuddy-delivery", id: String(record.sessionId ?? "unknown") },
      dataSource: { kind: "ledger", id: path.basename(file) },
      outcome: "committed"
    });
    return file;
  } catch (error) {
    recordDataMutationAudit({
      level: "error",
      group: "agent-session",
      event: "codebuddy_delivery_record_failed",
      owner: "codebuddy",
      action: "append-record",
      target: { type: "codebuddy-delivery", id: String(record.sessionId ?? "unknown") },
      dataSource: { kind: "ledger", id: path.basename(file) },
      outcome: "failed",
      error
    });
    return undefined;
  }
}

function classifyFailure(input: {
  run: PromptRun;
  stream: CodebuddyStreamSummary;
  observation?: CodebuddyDeliveryObservation;
}): CodebuddyDeliveryError | undefined {
  const { run, stream, observation } = input;
  const stderrText = run.stderr.trim();
  const native = stream.errors.join("\n") || stderrText;
  const noConversation = /No conversation found with session ID:\s*(\S+)/i.exec(`${stderrText}\n${native}`);
  if (noConversation) {
    return new CodebuddyDeliveryError("session-invalid",
      `CodeBuddy 中不存在会话 ${noConversation[1]}。请重新扫描并选择会话，或清空会话名后由 RabiRoute 新建。`,
      truncate(native));
  }
  if (stream.authRequired) {
    return new CodebuddyDeliveryError("not-logged-in",
      "CodeBuddy 未登录或登录已过期（原生返回 401）。请在本机终端运行 codebuddy 并执行 /login 完成登录后重试。",
      truncate(native || stderrText));
  }
  if (run.timedOut) {
    return new CodebuddyDeliveryError("timeout",
      `CodeBuddy 在 ${Math.round(promptTimeoutMs() / 1000)} 秒内没有结束，已终止本次投递。消息已写入会话，可在 CodeBuddy 中查看该轮是否继续执行。`,
      truncate(native || stderrText));
  }
  if (observation?.errorText) {
    return new CodebuddyDeliveryError(observation.errorCode === 401 ? "not-logged-in" : "cli-error",
      observation.errorCode === 401
        ? "CodeBuddy 未登录或登录已过期（原生返回 401）。请在本机终端运行 codebuddy 并执行 /login 完成登录后重试。"
        : `CodeBuddy 返回错误：${truncate(observation.errorText, 400)}`,
      observation.errorText);
  }
  if (stream.isError) {
    return new CodebuddyDeliveryError("cli-error", native ? `CodeBuddy 执行失败：${truncate(native, 400)}` : "CodeBuddy 返回了错误回执。", truncate(native));
  }
  if ((run.code !== null && run.code !== 0) && !observation?.observed) {
    return new CodebuddyDeliveryError("cli-error",
      `CodeBuddy CLI 退出码 ${run.code}：${truncate(native || stderrText, 400)}`, truncate(native || stderrText));
  }
  if (!observation?.observed) {
    return new CodebuddyDeliveryError("delivery-unconfirmed",
      "CodeBuddy 进程已结束，但未在原生会话记录中找到这条消息，投递结果未知。请先在 CodeBuddy 中确认，再决定是否重发。",
      truncate(native || stderrText));
  }
  return undefined;
}

async function deliverOnce(message: string, options: CodebuddyDeliveryOptions): Promise<CodebuddyDeliveryResult> {
  await options.exact?.authorize();
  const home = codebuddyHomeDir();
  const startedAt = Date.now();
  const state = readState();
  const plan = planCodebuddyDelivery(home, options);
  if (!fs.existsSync(plan.workspace)) {
    throw new CodebuddyDeliveryError("workspace-missing",
      `项目目录不存在：${plan.workspace}。请重新选择存在的目录后再投递。`);
  }
  const entry = resolveCli(options.cliBin ?? process.env.CODEBUDDY_CLI_BIN, home);
  const before = plan.transcriptPath ? markCodebuddyTranscript(plan.transcriptPath) : undefined;
  const timeoutMs = promptTimeoutMs();
  let run: PromptRun;
  try {
    run = await runCodebuddyPrompt(entry, plan, message, options, timeoutMs);
  } catch (error) {
    const failure = error instanceof CodebuddyDeliveryError ? error : new CodebuddyDeliveryError("cli-error", String(error));
    writeState({
      ...state,
      monitorSessionId: plan.sessionId,
      monitorSessionName: options.sessionName || state.monitorSessionName,
      monitorSessionSource: entry.path,
      monitorProjectPath: plan.workspace,
      lastDeliverySessionId: plan.sessionId,
      lastDeliveryCreated: plan.created,
      lastDeliveryObserved: false,
      lastDeliveryErrorCategory: failure.category,
      lastNotificationError: failure.message,
      lastNotificationErrorAt: new Date().toISOString()
    });
    throw failure;
  }
  const events = parseCodebuddyStreamEvents(run.stdout);
  const stream = summarizeCodebuddyStream(events);
  const sessionId = plan.sessionId;
  const conflicting = events.some(event => typeof event.session_id === "string" && event.session_id !== sessionId);
  const claimed = findCodebuddySession(home, sessionId);
  const transcriptPath = claimed?.transcriptPath ?? plan.transcriptPath;
  const observation = transcriptPath
    ? await observeCodebuddyDelivery(transcriptPath, message, before)
    : { observed: false, recordCount: 0 };
  const failure = conflicting
    ? new CodebuddyDeliveryError("delivery-unconfirmed", "CodeBuddy 回执含其他会话 ID，请先核对原会话。")
    : classifyFailure({ run, stream, observation });
  const durationMs = Date.now() - startedAt;
  const outputPath = appendDeliveryRecord({
    time: new Date().toISOString(),
    sessionId,
    created: plan.created,
    resumed: plan.resumed,
    workspace: plan.workspace,
    cli: entry.path,
    cliVersion: entry.version,
    exitCode: run.code,
    timedOut: run.timedOut,
    observed: observation.observed,
    recordCount: observation.recordCount,
    reply: truncate(observation.replyText ?? stream.resultText ?? "", 2000),
    error: truncate(observation.errorText ?? stream.errors.join("\n"), 2000),
    durationMs
  });
  if (failure) {
    writeState({
      ...state,
      monitorSessionId: sessionId,
      monitorSessionName: options.sessionName || claimed?.name || state.monitorSessionName,
      monitorSessionSource: entry.path,
      monitorProjectPath: plan.workspace,
      lastDeliverySessionId: sessionId,
      lastDeliveryCreated: plan.created,
      lastDeliveryObserved: observation.observed,
      lastDeliveryErrorCategory: failure.category,
      lastNotificationError: failure.message,
      lastNotificationErrorAt: new Date().toISOString(),
      ...(outputPath ? { lastOutputPath: outputPath } : {})
    });
    throw failure;
  }
  const replyPreview = truncate(observation.replyText ?? stream.resultText ?? "", 1200);
  writeState({
    agentAdapterType: adapterType,
    monitorSessionId: sessionId,
    monitorSessionName: options.sessionName || claimed?.name || state.monitorSessionName,
    monitorSessionSource: entry.path,
    monitorProjectPath: plan.workspace,
    notificationCount: (state.notificationCount ?? 0) + 1,
    lastNotificationAt: new Date().toISOString(),
    lastNotificationError: undefined,
    lastNotificationErrorAt: undefined,
    lastDeliverySessionId: sessionId,
    lastDeliveryCreated: plan.created,
    lastDeliveryObserved: observation.observed,
    lastDeliveryErrorCategory: undefined,
    lastReplyPreview: replyPreview || undefined,
    ...(outputPath ? { lastOutputPath: outputPath } : {})
  });
  return {
    sessionId,
    created: plan.created,
    resumed: plan.resumed,
    observed: observation.observed,
    ...(observation.nativeReceiptId ? { nativeReceiptId: observation.nativeReceiptId } : {}),
    recordCount: observation.recordCount,
    ...(transcriptPath ? { transcriptPath } : {}),
    ...(replyPreview ? { replyText: replyPreview } : {}),
    ...(observation.errorText ? { errorText: observation.errorText } : {}),
    exitCode: run.code,
    durationMs,
    ...(stream.model ? { model: stream.model } : {}),
    warnings: [...plan.warnings, ...(observation.observed ? [] : ["未在原生会话记录中确认这条消息。"])]
  };
}

/** Deliveries are serialized so two Route events cannot start competing turns. */
export function deliverCodebuddyMessage(message: string, options: CodebuddyDeliveryOptions = {}): Promise<CodebuddyDeliveryResult> {
  const accepted = deliveryQueue.catch(() => undefined).then(() => deliverOnce(message, options));
  deliveryQueue = accepted.catch(() => undefined);
  return accepted;
}

export type CodebuddyAuthProbe = Readonly<{
  loggedIn: boolean;
  detail: string;
  category?: CodebuddyDeliveryFailureCategory;
  version?: string;
  cliPath?: string;
}>;

/**
 * Explicit authenticated probe. It runs one real prompt with session persistence
 * disabled, so a check never creates a conversation and never writes a transcript.
 * On a signed-in machine this consumes one model request; only an explicit user
 * action may call it.
 */
export async function probeCodebuddyAuth(options: { cliBin?: string; timeoutMs?: number } = {}): Promise<CodebuddyAuthProbe> {
  const home = codebuddyHomeDir();
  let entry: CodebuddyCliEntry;
  try {
    entry = resolveCli(options.cliBin, home);
  } catch (error) {
    const failure = error as CodebuddyDeliveryError;
    return { loggedIn: false, detail: failure.message, category: failure.category, ...(process.env.CODEBUDDY_CLI_BIN ? { cliPath: process.env.CODEBUDDY_CLI_BIN } : {}) };
  }
  const workspace = path.join(os.tmpdir(), "rabiroute-codebuddy-auth-probe");
  try { fs.mkdirSync(workspace, { recursive: true }); } catch { /* an existing probe directory is reused */ }
  const { command, argsPrefix } = codebuddyCommandFor(entry);
  const args = [...argsPrefix, "-p", "--output-format", "stream-json", "--no-session-persistence"];
  const child = spawn(command, args, { cwd: workspace, env: process.env, shell: false, windowsHide: true, stdio: ["pipe", "pipe", "pipe"] });
  const run = await new Promise<PromptRun>((resolve) => {
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    let termination: Promise<void> | undefined;
    const timer = setTimeout(() => {
      timedOut = true;
      termination = Promise.resolve().then(() => stopChildProcessTree(child)).catch(() => {});
    }, options.timeoutMs ?? 60_000);
    child.stdout?.on("data", data => { stdout += data.toString(); });
    child.stderr?.on("data", data => { stderr += data.toString(); });
    child.stdin?.on("error", () => {});
    child.once("error", error => {
      clearTimeout(timer);
      resolve({ stdout, stderr: `${stderr}\n${error.message}`, code: null, signal: null, timedOut });
    });
    child.once("close", async (code, signal) => {
      clearTimeout(timer);
      if (termination) { try { await termination; } catch { /* the timeout report stands */ } }
      resolve({ stdout, stderr, code: code ?? null, signal, timedOut });
    });
    child.stdin?.write("RabiRoute 登录状态探测：请只回复 OK。");
    child.stdin?.end();
  });
  const stream = summarizeCodebuddyStream(parseCodebuddyStreamEvents(run.stdout));
  const native = stream.errors.join("\n") || run.stderr.trim();
  if (stream.authRequired) {
    return {
      loggedIn: false, category: "not-logged-in", cliPath: entry.path, version: entry.version,
      detail: "CodeBuddy 未登录或登录已过期（原生返回 401）。请在本机终端运行 codebuddy 并执行 /login 完成登录。"
    };
  }
  if (run.timedOut) {
    return {
      loggedIn: false, category: "timeout", cliPath: entry.path, version: entry.version,
      detail: `登录探测超时（${Math.round((options.timeoutMs ?? 60_000) / 1000)} 秒）。`
    };
  }
  if (stream.isError) {
    return {
      loggedIn: false, category: "cli-error", cliPath: entry.path, version: entry.version,
      detail: `CodeBuddy 登录探测失败：${truncate(native, 500)}`
    };
  }
  return {
    loggedIn: true, cliPath: entry.path, version: entry.version,
    detail: stream.resultText ? `已登录，探测回复：${truncate(stream.resultText, 80)}` : "已登录。"
  };
}

/** Read-only login evidence: no prompt is executed and no session is created. */
export function codebuddyAuthHint(): { loggedIn?: boolean; message: string } {
  const state = readState();
  if (state.lastDeliveryErrorCategory === "not-logged-in") {
    return { loggedIn: false, message: lastKnownAuthMessage(state) };
  }
  if (state.lastNotificationAt && state.lastDeliveryObserved) {
    return { loggedIn: true, message: `最近一次真实投递已被 CodeBuddy 接受（${state.lastNotificationAt}）。` };
  }
  return {
    message: "CodeBuddy 的登录态没有可读的本地凭据文件：它只能由一次真实请求确认。"
      + "点击“检查登录”会真实调用一次模型（已登录时消耗一次请求），用于确认当前账号是否有效。"
  };
}

function lastKnownAuthMessage(state: CodebuddyCliState): string {
  return state.lastNotificationError
    || "最近一次投递返回未登录；请在本机终端运行 codebuddy 并执行 /login。";
}

export function normalizeWorkspaceForState(value: string | undefined): string {
  return normalizeWorkspacePath(value);
}
