import fs from "node:fs";
import path from "node:path";
import { spawn, type ChildProcess } from "node:child_process";
import { getTimeoutMs } from "@rabiroute/host-api/shared/timeoutSettings";
import { config } from "@rabiroute/host-api/config";
import { reportAgentState } from "@rabiroute/host-api/agentAdapters/stateReporter";
import { recordDataMutationAudit } from "@rabiroute/host-api/observability/dataMutationAudit";
import { stopChildProcessTree } from "@rabiroute/host-api/runtime/windowsProcessTree";
import {
  ampFailureError,
  assertAmpWorkspace,
  buildAmpExecuteArgs,
  buildAmpInvocation,
  buildAmpThreadNewArgs,
  classifyAmpFailure,
  normalizeAmpThreadId,
  parseAmpStreamJson,
  resolveAmpLaunch,
  type AmpStreamReading
} from "./ampContract.js";
import { ampThreadEntries, readAmpThreadLedger, recordAmpThreadDelivery, writeAmpThreadLedger } from "./ampThreads.js";
import { deliverAmpMessage } from "./ampDelivery.js";

/**
 * The gateway-side process owner for Amp.
 *
 * One child process per message. The prompt always travels on stdin (never
 * argv), so Windows command-line limits and quoting cannot corrupt a message.
 * RabiRoute never writes Amp settings, never runs `amp login` and never passes
 * `--orb-execute`: the turn runs in the local CLI process that this Route owns
 * for the duration of the request.
 */
export type AmpDeliveryState = {
  agentAdapterType: "amp";
  deliveryMode: "amp-cli-execute-thread";
  monitorThreadId?: string;
  monitorThreadName: string;
  monitorThreadSource: string;
  monitorProjectPath: string;
  monitorThreadUrl?: string;
  bound: boolean;
  threadReason?: string;
  reportedThreadId?: string;
  threadIdMismatch?: boolean;
  toolCount?: number;
  permissionDenials?: string[];
  notificationCount?: number;
  lastNotificationAt?: string;
  lastNotificationError?: string;
  lastNotificationErrorAt?: string;
  lastPromptPath?: string;
  lastReceiptPath?: string;
  lastExitCode?: number | null;
  lastSignal?: NodeJS.Signals | null;
  lastTimedOut?: boolean;
  lastStdoutPreview?: string;
  lastStderrPreview?: string;
  lastResponsePreview?: string;
  statePath?: string;
};

type AmpRouteConfig = {
  ampCwd?: string;
  ampThreadId?: string;
  ampThreadName?: string;
  ampCliBin?: string;
  ampMode?: string;
  ampModel?: string;
  ampVisibility?: string;
  ampAllowAllTools?: string | boolean;
  ampTimeoutMs?: number;
};

const PREVIEW_LIMIT = 1200;
const RECEIPT_LIMIT = 200_000;
let notificationQueue: Promise<void> = Promise.resolve();
let memoryState: AmpDeliveryState | undefined;

function runtimeConfig(): AmpRouteConfig {
  return config as unknown as AmpRouteConfig;
}

export function ampBinary(env: Readonly<Record<string, string | undefined>> = process.env): string {
  return env.AMP_CLI_BIN?.trim() || runtimeConfig().ampCliBin?.trim() || resolveAmpLaunch().command;
}

export function ampThreadId(env: Readonly<Record<string, string | undefined>> = process.env): string {
  return env.AMP_THREAD_ID?.trim() || runtimeConfig().ampThreadId?.trim() || "";
}

export function ampThreadName(env: Readonly<Record<string, string | undefined>> = process.env): string {
  return env.AMP_THREAD_NAME?.trim() || runtimeConfig().ampThreadName?.trim() || "";
}

export function ampCwd(env: Readonly<Record<string, string | undefined>> = process.env): string {
  return env.AMP_CWD?.trim() || runtimeConfig().ampCwd?.trim() || config.codexCwd;
}

export function ampGatewayId(env: Readonly<Record<string, string | undefined>> = process.env): string {
  return env.GATEWAY_ID?.trim() || "";
}

export function ampMode(env: Readonly<Record<string, string | undefined>> = process.env): string {
  return env.AMP_MODE?.trim() || runtimeConfig().ampMode?.trim() || "";
}

export function ampModel(env: Readonly<Record<string, string | undefined>> = process.env): string {
  return env.AMP_MODEL?.trim() || runtimeConfig().ampModel?.trim() || "";
}

export function ampVisibility(env: Readonly<Record<string, string | undefined>> = process.env): string {
  return env.AMP_VISIBILITY?.trim() || runtimeConfig().ampVisibility?.trim() || "";
}

/** Explicit opt-in only: `--dangerously-allow-all` widens the agent's own permissions. */
export function ampAllowAllTools(env: Readonly<Record<string, string | undefined>> = process.env): boolean {
  const normalized = (env.AMP_ALLOW_ALL_TOOLS ?? String(runtimeConfig().ampAllowAllTools ?? "")).trim().toLowerCase();
  return normalized === "1" || normalized === "true" || normalized === "yes";
}

export function ampTimeoutMs(env: Readonly<Record<string, string | undefined>> = process.env): number {
  const configured = Number(env.AMP_TIMEOUT_MS ?? runtimeConfig().ampTimeoutMs);
  return getTimeoutMs("agent.amp.command", Number.isFinite(configured) && configured > 0 ? configured : 15 * 60 * 1000);
}

function truncate(value: string, maxLength = PREVIEW_LIMIT): string {
  return value.length <= maxLength ? value : `${value.slice(0, maxLength)}...`;
}

function baseState(): AmpDeliveryState {
  const binary = ampBinary();
  return {
    agentAdapterType: "amp",
    deliveryMode: "amp-cli-execute-thread",
    monitorThreadName: ampThreadName() || "Amp",
    monitorThreadSource: binary,
    monitorProjectPath: ampCwd(),
    bound: false,
    statePath: path.join(config.dataDir, "amp-state.json")
  };
}

function readState(): AmpDeliveryState {
  memoryState ??= baseState();
  return memoryState;
}

function writeState(state: AmpDeliveryState): void {
  memoryState = state;
  reportAgentState("amp", state);
}

function auditWrite(event: string, kind: string, id: string, outcome: "committed" | "failed", error?: unknown): void {
  recordDataMutationAudit({
    level: outcome === "failed" ? "error" : "info",
    group: "agent-session",
    event,
    owner: "amp",
    action: "write-delivery-record",
    target: { type: `amp-${kind}`, id },
    dataSource: { kind: "ledger", id },
    outcome,
    ...(error === undefined ? {} : { error })
  });
}

function writeFileAudited(filePath: string, text: string, kind: string): void {
  const id = path.basename(filePath);
  try {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(filePath, text, "utf8");
    auditWrite(`amp_${kind}_written`, kind, id, "committed");
  } catch (error) {
    auditWrite(`amp_${kind}_write_failed`, kind, id, "failed", error);
    throw error;
  }
}

function appendReceiptAudited(filePath: string, item: unknown): void {
  const id = path.basename(filePath);
  try {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.appendFileSync(filePath, `${JSON.stringify(item)}\n`, "utf8");
    auditWrite("amp_receipt_appended", "receipt", id, "committed");
  } catch (error) {
    auditWrite("amp_receipt_append_failed", "receipt", id, "failed", error);
    throw error;
  }
}

/** The admitted request owns the child until its process and stdio both close. */
export function waitForAmpProcess(child: ChildProcess, timeoutMs: number, stopProcessTree = stopChildProcessTree): Promise<{
  stdout: string;
  stderr: string;
  code: number | null;
  signal: NodeJS.Signals | null;
  timedOut: boolean;
}> {
  return new Promise((resolve, reject) => {
    let stdout = "";
    let stderr = "";
    let processError: Error | undefined;
    let termination: Promise<void> | undefined;
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      termination = Promise.resolve().then(() => stopProcessTree(child));
      void termination.catch(() => undefined);
    }, timeoutMs);

    child.stdout?.on("data", data => { stdout += data.toString(); });
    child.stderr?.on("data", data => { stderr += data.toString(); });
    child.once("error", error => { processError = error; });
    child.once("close", async (code, signal) => {
      clearTimeout(timer);
      if (termination) {
        try { await termination; }
        catch (cause) { reject(new Error(`Amp CLI timed out after ${timeoutMs}ms. Process tree termination failed.`, { cause })); return; }
      }
      if (processError) {
        reject(ampFailureError({
          kind: "not-installed",
          message: `无法启动 Amp CLI：${processError.message}`,
          repair: "在设置里填写「CLI 可执行路径」，或先用官方安装脚本安装 Amp CLI 后重启 Manager。"
        }));
        return;
      }
      if (signal && !timedOut) { reject(new Error(`Amp CLI terminated by ${signal}.`)); return; }
      resolve({ stdout, stderr, code, signal, timedOut });
    });
  });
}

export type AmpRunPlan = Readonly<{ args: string[]; cwd: string; stdinText?: string }>;

// Configuration argv may cross a cmd.exe launch and the command script's forwarding
// pass; `buildAmpInvocation` owns that codec. Message content never enters it: the
// prompt always travels on stdin.
function spawnAmp(plan: AmpRunPlan, timeoutMs: number): Promise<{
  stdout: string;
  stderr: string;
  code: number | null;
  signal: NodeJS.Signals | null;
  timedOut: boolean;
}> {
  const invocation = buildAmpInvocation(ampBinary(), plan.args);
  const child = spawn(invocation.command, invocation.args, {
    cwd: plan.cwd,
    env: process.env,
    shell: false,
    windowsHide: true,
    ...(invocation.verbatim ? { windowsVerbatimArguments: true } : {})
  });
  const outcome = waitForAmpProcess(child, timeoutMs);
  child.stdin?.end(plan.stdinText ?? "", "utf8");
  return outcome;
}

function ampBaseCwd(): string {
  const cwd = ampCwd();
  return cwd && fs.existsSync(cwd) ? cwd : process.cwd();
}

/**
 * `amp threads new [--visibility v]` mints a thread without running a turn.
 * Only the thread ID is read back; nothing else from stdout is trusted.
 */
export async function createAmpThread(): Promise<string> {
  const plan = buildAmpThreadNewArgs({ visibility: ampVisibility() });
  const cwd = ampBaseCwd();
  const result = await spawnAmp({ args: plan.args, cwd }, getTimeoutMs("agent.amp.threadNew", 60_000));
  const stream = parseAmpStreamJson(result.stdout);
  const failure = classifyAmpFailure({
    exitCode: result.code,
    stderr: result.stderr,
    stdout: result.stdout,
    timedOut: result.timedOut
  });
  if (failure) throw ampFailureError(failure);
  const fromLine = result.stdout
    .split(/\r?\n/)
    .map(line => normalizeAmpThreadId(line))
    .find(Boolean);
  const threadId = normalizeAmpThreadId(stream.threadId) || fromLine || "";
  if (!threadId) {
    throw ampFailureError({
      kind: "cli-error",
      message: "amp threads new 没有返回可识别的线程 ID。",
      repair: "请在设置里直接粘贴 ampcode.com/threads/… 链接作为线程 ID；若持续失败，检查 amp 版本是否支持 `threads new`。",
      detail: truncate(result.stdout || result.stderr, 400)
    });
  }
  return threadId;
}

export type AmpDeliveryReceipt = Readonly<{
  id: string;
  time: string;
  threadId: string;
  cwd: string;
  args: string[];
  promptPath: string;
  exitCode: number | null;
  signal: NodeJS.Signals | null;
  timedOut: boolean;
  stream: AmpStreamReading;
  stderr: string;
  stdout: string;
}>;

/**
 * Runs one real turn inside an existing thread.
 *
 * `--stream-json` is read for the final `result` message, the reported
 * `session_id` and tool inventory. A reported ID that differs from the requested
 * one is recorded as a warning, not a failure: Amp's local `session_id` format is
 * not documented as identical to the thread ID, so the requested ID stays the
 * identity.
 */
export async function executeAmpThread(message: string, options: Readonly<{ threadId: string }>): Promise<void> {
  assertAmpWorkspace(ampCwd());
  const plan = buildAmpExecuteArgs({
    threadId: options.threadId,
    mode: ampMode(),
    model: ampModel(),
    allowAllTools: ampAllowAllTools()
  });
  const cwd = ampBaseCwd();
  const now = new Date();
  const id = `${now.getTime()}-${Math.random().toString(36).slice(2)}`;
  const promptPath = path.join(config.dataDir, "amp-prompts", `${id}.txt`);
  const receiptPath = path.join(config.dataDir, "amp-receipts.jsonl");
  writeFileAudited(promptPath, message, "prompt");

  const result = await spawnAmp({ args: plan.args, cwd, stdinText: message }, ampTimeoutMs());
  const stream = parseAmpStreamJson(result.stdout);
  const failure = classifyAmpFailure({
    exitCode: result.code,
    stderr: result.stderr,
    stdout: result.stdout,
    timedOut: result.timedOut,
    stream
  });
  const reportedThreadId = normalizeAmpThreadId(stream.threadId);

  const receipt: AmpDeliveryReceipt = {
    id,
    time: now.toISOString(),
    threadId: plan.threadId,
    cwd,
    args: plan.args,
    promptPath,
    exitCode: result.code,
    signal: result.signal,
    timedOut: result.timedOut,
    stream,
    stderr: truncate(result.stderr, RECEIPT_LIMIT),
    stdout: truncate(result.stdout, RECEIPT_LIMIT)
  };
  appendReceiptAudited(receiptPath, receipt);

  const state = readState();
  const summary = stream.finalResult ?? stream.assistantTexts.at(-1) ?? stream.unparsedText ?? result.stdout;
  const base: AmpDeliveryState = {
    ...state,
    monitorThreadId: plan.threadId,
    monitorThreadName: ampThreadName() || state.monitorThreadName,
    monitorThreadSource: ampBinary(),
    monitorProjectPath: cwd,
    monitorThreadUrl: `https://ampcode.com/threads/${plan.threadId}`,
    bound: true,
    ...(reportedThreadId ? { reportedThreadId } : {}),
    ...(reportedThreadId && reportedThreadId !== plan.threadId ? { threadIdMismatch: true } : {}),
    toolCount: stream.tools.length,
    permissionDenials: stream.permissionDenials,
    lastPromptPath: promptPath,
    lastReceiptPath: receiptPath,
    lastExitCode: result.code,
    lastSignal: result.signal,
    lastTimedOut: result.timedOut,
    lastStdoutPreview: truncate(result.stdout),
    lastStderrPreview: truncate(result.stderr),
    lastResponsePreview: truncate(summary || "")
  };

  if (failure) {
    writeState({
      ...base,
      lastNotificationError: failure.detail ? `${failure.message} ${failure.detail}` : failure.message,
      lastNotificationErrorAt: new Date().toISOString()
    });
    throw ampFailureError(failure);
  }

  writeState({
    ...base,
    notificationCount: (state.notificationCount ?? 0) + 1,
    lastNotificationAt: new Date().toISOString(),
    lastNotificationError: undefined,
    lastNotificationErrorAt: undefined
  });
}

async function readEntries() {
  return ampThreadEntries(await readAmpThreadLedger(config.dataDir));
}

async function recordDelivery(record: Readonly<{
  threadId: string;
  name?: string;
  workspace?: string;
  gatewayId?: string;
  deliveredAt: string;
}>): Promise<void> {
  const ledger = await readAmpThreadLedger(config.dataDir);
  await writeAmpThreadLedger(config.dataDir, recordAmpThreadDelivery(ledger, record));
}

/**
 * The only entry point a gateway Route calls.
 *
 * Reading Route values here (rather than in `ampDelivery`) keeps the resolver
 * pure and testable; the values are exactly the bound ones, so no second
 * fallback path exists.
 */
export async function notifyAmpThread(message: string): Promise<void> {
  notificationQueue = notificationQueue.catch(() => undefined).then(() => notifyAmpThreadInternal(message));
  return notificationQueue;
}

async function notifyAmpThreadInternal(message: string): Promise<void> {
  const state = readState();
  try {
    // A missing working directory is a configuration error: fail before minting a
    // thread so a bad `ampCwd` never leaves an empty thread behind.
    assertAmpWorkspace(ampCwd());
    const outcome = await deliverAmpMessage(message, {
      env: {
        threadId: ampThreadId(),
        threadName: ampThreadName(),
        workspace: ampCwd(),
        gatewayId: ampGatewayId()
      },
      dataDir: config.dataDir,
      deps: {
        createThread: () => createAmpThread(),
        execute: (text, options) => executeAmpThread(text, options),
        readEntries,
        recordDelivery
      }
    });
    const after = readState();
    writeState({
      ...after,
      monitorThreadId: outcome.threadId,
      monitorThreadUrl: `https://ampcode.com/threads/${outcome.threadId}`,
      monitorThreadName: ampThreadName() || after.monitorThreadName,
      monitorThreadSource: ampBinary(),
      monitorProjectPath: ampCwd(),
      bound: true,
      threadReason: outcome.reason
    });
  } catch (error) {
    const text = error instanceof Error ? error.message : String(error);
    if (readState().lastNotificationError !== text) {
      writeState({
        ...state,
        monitorThreadSource: ampBinary(),
        monitorProjectPath: ampCwd(),
        lastNotificationError: text,
        lastNotificationErrorAt: new Date().toISOString()
      });
    }
    throw error;
  }
}
