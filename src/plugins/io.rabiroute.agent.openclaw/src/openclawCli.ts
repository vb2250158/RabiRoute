import fs from "node:fs";
import path from "node:path";
import { spawn, type ChildProcess } from "node:child_process";
import net from "node:net";
import { atomicWriteFileSync } from "@rabiroute/host-api/shared/filePersistence";
import { readSessionStore } from "./openclawSessionStore.js";
import {
  classifyOpenClawFailure,
  OpenClawFailureError,
  openClawFailureError,
  summarizeRaw,
  type OpenClawFailure
} from "./openclawErrors.js";
import {
  locateOpenClawRuntime,
  nodeOpenClawProbeFs,
  resolveGatewayUrl,
  type OpenClawRuntimeLayout
} from "./openclawRuntime.js";

export type OpenClawCliResult = Readonly<{
  stdout: string;
  stderr: string;
  code: number | null;
  timedOut: boolean;
}>;

export type OpenClawCliRunInput = Readonly<{
  args: readonly string[];
  timeoutMs: number;
  cwd?: string;
}>;

export type OpenClawCliRunner = (layout: OpenClawRuntimeLayout, input: OpenClawCliRunInput) => Promise<OpenClawCliResult>;

export type OpenClawSessionRecord = Readonly<{
  sessionId: string;
  agentId: string;
  key: string;
  name: string;
  updatedAt: string | undefined;
  model: string | undefined;
  kind: string | undefined;
}>;

const DEFAULT_AGENT_COMMAND_TIMEOUT_MS = 10 * 60 * 1000;
const DEFAULT_PROBE_TIMEOUT_MS = 12_000;
const HEALTH_TIMEOUT_MS = 12_000;
const DEVICES_TIMEOUT_MS = 6_000;
const MAX_INLINE_MESSAGE = 6_000;

function numericTimeout(value: unknown, fallback: number): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

/** Process watchdog runs slightly past the CLI-level `--timeout` budget. */
export function processTimeoutFor(commandTimeoutMs: number): number {
  return Math.max(commandTimeoutMs + 30_000, 45_000);
}

export function openClawCommandTimeout(env: NodeJS.ProcessEnv = process.env): number {
  return numericTimeout(env.RABIROUTE_OPENCLAW_TIMEOUT_MS, DEFAULT_AGENT_COMMAND_TIMEOUT_MS);
}

/**
 * A Node loader injected by the parent host (tsx, test runners) must never reach
 * the OpenClaw child: it would add startup cost and change module resolution.
 * Everything else, including user OPENCLAW_* tokens, is preserved.
 */
export function childEnvironment(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const child: NodeJS.ProcessEnv = { ...env };
  delete child.NODE_OPTIONS;
  delete child.NODE_REPL_HISTORY;
  return child;
}

/** Default CLI runner: the bundled Node binary executes the bundled entry. */
export const runNodeOpenClawCli: OpenClawCliRunner = (layout, input) => new Promise((resolve, reject) => {
  const command = layout.nodeBinary ?? process.execPath;
  const entry = layout.cliEntry;
  if (!entry) {
    reject(openClawFailureError("OPENCLAW_RUNTIME_NOT_UNPACKED"));
    return;
  }
  let child: ChildProcess;
  try {
    child = spawn(command, [entry, ...input.args], {
      cwd: input.cwd,
      env: childEnvironment(process.env),
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"]
    });
  } catch (error) {
    reject(openClawFailureError("OPENCLAW_NOT_INSTALLED", error instanceof Error ? error.message : String(error)));
    return;
  }
  let stdout = "";
  let stderr = "";
  let settled = false;
  const timer = setTimeout(() => {
    if (settled) return;
    try { child.kill("SIGKILL"); } catch { /* already gone */ }
  }, input.timeoutMs);
  child.stdout?.on("data", chunk => { stdout += String(chunk); });
  child.stderr?.on("data", chunk => { stderr += String(chunk); });
  child.once("error", error => {
    if (settled) return;
    settled = true;
    clearTimeout(timer);
    reject(openClawFailureError("OPENCLAW_NOT_INSTALLED", error.message));
  });
  child.once("close", (code, signal) => {
    if (settled) return;
    settled = true;
    clearTimeout(timer);
    resolve({ stdout, stderr, code: code ?? (signal ? null : 0), timedOut: code === null && Boolean(signal) });
  });
});

/** CLI wrapper used by `openclaw.cmd`: needs Electron-injected env, so it is a hint only. */
export function cliWrapperEnvironment(layout: OpenClawRuntimeLayout): Record<string, string> {
  const env: Record<string, string> = {};
  if (layout.nodeBinary) env.QCLAW_CLI_NODE_BINARY = layout.nodeBinary;
  if (layout.cliEntry) env.QCLAW_CLI_OPENCLAW_MJS = layout.cliEntry;
  return env;
}

export function gatewayUrlFromEnvironment(env: NodeJS.ProcessEnv = process.env, layout?: OpenClawRuntimeLayout): string {
  const configuredUrl = env.RABIROUTE_OPENCLAW_GATEWAY_URL?.trim() || undefined;
  const probeFs = nodeOpenClawProbeFs();
  const configFile = layout?.configFile ?? path.join(probeFs.homedir(), ".openclaw", "openclaw.json");
  let configPort: number | null = null;
  try {
    const raw = fs.readFileSync(configFile, "utf8");
    const parsed = JSON.parse(raw) as { gateway?: { port?: unknown } };
    if (typeof parsed.gateway?.port === "number") configPort = parsed.gateway.port;
  } catch { /* no config yet: keep the documented default */ }
  return resolveGatewayUrl({ configuredUrl, configPort });
}


export type OpenClawPortProbe = (url: string, timeoutMs: number) => Promise<boolean>;

/** Cheap gate before the expensive CLI probes: is anything listening at all? */
export const probeGatewayPort: OpenClawPortProbe = (url, timeoutMs) => new Promise(resolve => {
  let host = "127.0.0.1";
  let port = 18789;
  try {
    const parsed = new URL(url);
    if (parsed.hostname) host = parsed.hostname;
    if (parsed.port) port = Number(parsed.port);
    else port = parsed.protocol === "wss:" ? 443 : 80;
  } catch { /* keep defaults for an unparsable override */ }
  const socket = net.connect({ host, port });
  let settled = false;
  const finish = (open: boolean) => {
    if (settled) return;
    settled = true;
    socket.destroy();
    resolve(open);
  };
  socket.setTimeout(timeoutMs);
  socket.once("connect", () => finish(true));
  socket.once("timeout", () => finish(false));
  socket.once("error", () => finish(false));
});
export function parseSessionsJson(stdout: string): OpenClawSessionRecord[] {
  const text = stdout.trim();
  if (!text) return [];
  const start = text.indexOf("{");
  if (start < 0) return [];
  let parsed: unknown;
  try { parsed = JSON.parse(text.slice(start)); } catch { return []; }
  const sessions = (parsed as { sessions?: unknown }).sessions;
  if (!Array.isArray(sessions)) return [];
  const records: OpenClawSessionRecord[] = [];
  for (const entry of sessions) {
    if (!entry || typeof entry !== "object") continue;
    const row = entry as Record<string, unknown>;
    const sessionId = typeof row.sessionId === "string" ? row.sessionId.trim() : "";
    if (!sessionId) continue;
    const agentId = typeof row.agentId === "string" && row.agentId.trim() ? row.agentId.trim() : "main";
    const key = typeof row.key === "string" ? row.key : `agent:${agentId}:main`;
    const updated = typeof row.updatedAt === "number" && Number.isFinite(row.updatedAt) ? new Date(row.updatedAt).toISOString() : undefined;
    records.push({
      sessionId,
      agentId,
      key,
      // OpenClaw session keys are the only stable human label the store exposes.
      name: `${agentId} · ${key.replace(/^agent:/, "").replace(/:/g, " / ")}`,
      updatedAt: updated,
      model: typeof row.model === "string" ? row.model : undefined,
      kind: typeof row.kind === "string" ? row.kind : undefined
    });
  }
  return records.sort((left, right) => (right.updatedAt ?? "").localeCompare(left.updatedAt ?? ""));
}

export type OpenClawDeviceSummary = Readonly<{ pending: number; paired: number; requestIds: string[] }>;

/** `devices list` prints a table plus a Pending/Paired header and local fallback notice. */
export function parseDeviceList(stdout: string, stderr = ""): OpenClawDeviceSummary {
  const text = `${stdout}\n${stderr}`;
  const pending = Number(text.match(/Pending \((\d+)\)/)?.[1] ?? 0);
  const paired = Number(text.match(/Paired \((\d+)\)/)?.[1] ?? 0);
  const requestIds = [...text.matchAll(/\b([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\b/g)]
    .map(match => match[1]);
  return { pending, paired, requestIds: [...new Set(requestIds)] };
}

export function deviceListUsesLocalFallback(stdout: string, stderr: string): boolean {
  return /using local fallback/i.test(`${stdout}\n${stderr}`);
}

export type OpenClawProbe = Readonly<{
  layout: OpenClawRuntimeLayout;
  gatewayUrl: string;
  gatewayHealthy: boolean;
  gatewayDetail: string;
  pairing: OpenClawDeviceSummary | null;
  pairingFallback: boolean;
  sessions: OpenClawSessionRecord[];
  sessionsDetail: string;
  /** `store` is the local snapshot; `cli` means the CLI fallback ran. */
  sessionsSource: "store" | "cli" | "none";
}>;

/** A timed-out probe has no output; say so instead of returning an empty detail. */
function describeProbe(result: OpenClawCliResult, label: string, timeoutMs: number): string {
  if (result.timedOut) return `${label}在 ${timeoutMs}ms 内没有响应（命令已被终止）。`;
  return summarizeRaw(combine(result));
}

/** Drop the host proxy banner and stack frames; keep the actionable first lines. */
export function cleanCliText(value: string | undefined | null): string {
  return (value ?? "")
    .split("\n")
    .filter(line => !/^\[proxy-bootstrap\]/.test(line) && !/^\s+at\s/.test(line))
    .join("\n")
    .trim();
}

function combine(result: OpenClawCliResult): string {
  return cleanCliText([result.stdout, result.stderr].filter(Boolean).join("\n"));
}

/**
 * Read-only probe: `sessions` works without a gateway, `devices list` degrades to
 * the local table, and `health` is the only authoritative gateway check.
 */
export async function probeOpenClaw(options: {
  env?: NodeJS.ProcessEnv;
  runtimeRoot?: string;
  layout?: OpenClawRuntimeLayout;
  runner?: OpenClawCliRunner;
  probeTimeoutMs?: number;
  portProbe?: OpenClawPortProbe;
  sessionStore?: () => OpenClawSessionRecord[] | null;
} = {}): Promise<OpenClawProbe> {
  const env = options.env ?? process.env;
  const layout = options.layout ?? locateOpenClawRuntime({ env, runtimeRoot: options.runtimeRoot });
  const runner = options.runner ?? runNodeOpenClawCli;
  const timeoutMs = options.probeTimeoutMs ?? DEFAULT_PROBE_TIMEOUT_MS;
  const gatewayUrl = gatewayUrlFromEnvironment(env, layout);
  let gatewayHealthy = false;
  let gatewayDetail = "";
  let pairing: OpenClawDeviceSummary | null = null;
  let pairingFallback = false;
  let sessions: OpenClawSessionRecord[] = [];
  let sessionsDetail = "";
  let sessionsSource: "store" | "cli" | "none" = "none";
  if (!layout.unpacked) return { layout, gatewayUrl, gatewayHealthy, gatewayDetail, pairing, pairingFallback, sessions, sessionsDetail, sessionsSource };

  // Local store first: same records, milliseconds instead of a CLI cold start.
  const storeSessions = options.sessionStore ? options.sessionStore() : readSessionStore(layout.configDir);
  if (storeSessions) {
    sessions = storeSessions;
    sessionsSource = "store";
    sessionsDetail = `本地 session store（${layout.configDir ?? "未知目录"}）`;
  }

  const portProbe = options.portProbe ?? probeGatewayPort;
  const listening = await portProbe(gatewayUrl, Math.min(timeoutMs, 2_000));
  if (!listening) {
    // Nothing is listening, so the CLI probes would only burn their full budget.
    if (sessionsSource !== "store") {
      const sessionList = await runner(layout, { args: ["sessions", "--json", "--all-agents"], timeoutMs })
        .catch(error => ({ stdout: "", stderr: String(error), code: 1, timedOut: false }));
      sessions = parseSessionsJson(sessionList.stdout);
      sessionsSource = sessions.length ? "cli" : "none";
      sessionsDetail = describeProbe(sessionList, "会话列表读取", timeoutMs);
    }
    gatewayDetail = `网关 ${gatewayUrl} 未监听。`;
    return { layout, gatewayUrl, gatewayHealthy, gatewayDetail, pairing, pairingFallback, sessions, sessionsDetail, sessionsSource };
  }

  const healthTimeout = Math.min(timeoutMs, HEALTH_TIMEOUT_MS);
  const [health, devices, sessionList] = await Promise.all([
    runner(layout, { args: ["health"], timeoutMs: healthTimeout }).catch(error => ({ stdout: "", stderr: String(error), code: 1, timedOut: false })),
    runner(layout, { args: ["devices", "list"], timeoutMs: Math.min(timeoutMs, DEVICES_TIMEOUT_MS) }).catch(error => ({ stdout: "", stderr: String(error), code: 1, timedOut: false })),
    runner(layout, { args: ["sessions", "--json", "--all-agents"], timeoutMs }).catch(error => ({ stdout: "", stderr: String(error), code: 1, timedOut: false }))
  ]);

  gatewayHealthy = health.code === 0 && !health.timedOut && !/gateway closed|Failed to start CLI/i.test(combine(health));
  gatewayDetail = describeProbe(health, "网关健康检查", healthTimeout);
  pairing = parseDeviceList(devices.stdout, devices.stderr);
  pairingFallback = deviceListUsesLocalFallback(devices.stdout, devices.stderr);
  if (sessionsSource !== "store") {
    sessions = parseSessionsJson(sessionList.stdout);
    sessionsSource = sessions.length ? "cli" : "none";
    sessionsDetail = describeProbe(sessionList, "会话列表读取", timeoutMs);
  }
  return { layout, gatewayUrl, gatewayHealthy, gatewayDetail, pairing, pairingFallback, sessions, sessionsDetail, sessionsSource };
}

export function buildAgentArgs(input: {
  message: string;
  agentId?: string;
  sessionId?: string;
  timeoutSeconds?: number;
}): string[] {
  const args = ["agent"];
  const agentId = input.agentId?.trim();
  const sessionId = input.sessionId?.trim();
  if (agentId) args.push("--agent", agentId);
  if (sessionId) args.push("--session-id", sessionId);
  args.push("--message", input.message, "--json");
  const timeout = input.timeoutSeconds;
  if (timeout && Number.isFinite(timeout) && timeout > 0) args.push("--timeout", String(Math.round(timeout)));
  return args;
}

/** A CLI that prints this already ran somewhere else than the gateway owner. */
export function detectEmbeddedFallback(result: OpenClawCliResult): boolean {
  return /falling back to embedded|Gateway agent failed; falling back/i.test(combine(result));
}

export function parseAgentJson(stdout: string): Record<string, unknown> | null {
  const text = stdout.trim();
  const start = text.indexOf("{");
  if (start < 0) return null;
  try {
    const parsed = JSON.parse(text.slice(start));
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed as Record<string, unknown> : null;
  } catch { return null; }
}

export type OpenClawDeliveryReport = Readonly<{
  sessionId: string;
  agentId: string;
  messageLength: number;
  inlined: boolean;
  gatewayUrl: string;
  cliExitCode: number | null;
  result: Record<string, unknown> | null;
  stdoutPreview: string;
  stderrPreview: string;
}>;

export type OpenClawDeliveryOptions = Readonly<{
  message: string;
  sessionId?: string;
  agentId?: string;
  env?: NodeJS.ProcessEnv;
  runtimeRoot?: string;
  layout?: OpenClawRuntimeLayout;
  runner?: OpenClawCliRunner;
  promptDir?: string;
  timeoutMs?: number;
}>;

/**
 * Single delivery path: the official `openclaw agent` command, addressed by an
 * explicit session id and/or agent id. The gateway is the only owner this
 * adapter reports as success; an embedded fallback is reported as a failure even
 * when the CLI exits 0, so a second runtime can never masquerade as delivery.
 */
export async function deliverOpenClawAgent(options: OpenClawDeliveryOptions): Promise<OpenClawDeliveryReport> {
  const env = options.env ?? process.env;
  const layout = options.layout ?? locateOpenClawRuntime({ env, runtimeRoot: options.runtimeRoot });
  if (!layout.installed) throw openClawFailureError("OPENCLAW_NOT_INSTALLED");
  if (!layout.unpacked) throw openClawFailureError("OPENCLAW_RUNTIME_NOT_UNPACKED");
  const sessionId = options.sessionId?.trim() || "";
  const agentId = options.agentId?.trim() || "main";
  if (!sessionId && !agentId) throw openClawFailureError("OPENCLAW_SESSION_REQUIRED");
  const runner = options.runner ?? runNodeOpenClawCli;
  const commandTimeoutMs = numericTimeout(options.timeoutMs, openClawCommandTimeout(env));
  const gatewayUrl = gatewayUrlFromEnvironment(env, layout);

  let message = options.message;
  let inlined = true;
  if (message.length > MAX_INLINE_MESSAGE) {
    const promptDir = options.promptDir;
    if (promptDir) {
      try {
        const file = path.join(promptDir, `openclaw-${Date.now()}-${Math.random().toString(36).slice(2)}.txt`);
        // Host atomic write owns the directory creation, fsync, bounded rename
        // retry and the data-mutation audit record for this prompt file.
        atomicWriteFileSync(file, message);
        message = `RabiRoute 投递的完整消息已写入文件，请先读取该文件再执行其中的任务：\n${file}`;
        inlined = false;
      } catch { /* fall back to the inline argv form */ }
    }
  }

  const args = buildAgentArgs({
    message,
    ...(sessionId ? { sessionId } : {}),
    agentId,
    timeoutSeconds: Math.round(commandTimeoutMs / 1000)
  });
  const result = await runner(layout, { args, timeoutMs: processTimeoutFor(commandTimeoutMs) });
  const combined = combine(result);

  if (result.timedOut) throw openClawFailureError("OPENCLAW_DELIVERY_TIMEOUT", combined, { mayHaveCreatedSession: true });
  if (detectEmbeddedFallback(result)) throw openClawFailureError("OPENCLAW_EMBEDDED_FALLBACK_REFUSED", combined, { mayHaveCreatedSession: true });
  if (result.code !== 0) throw new OpenClawFailureError(classifyOpenClawFailure(combined));

  const parsed = parseAgentJson(result.stdout);
  if (!parsed) throw openClawFailureError("OPENCLAW_PROTOCOL_ERROR", combined);
  return {
    sessionId,
    agentId,
    messageLength: options.message.length,
    inlined,
    gatewayUrl,
    cliExitCode: result.code,
    result: parsed,
    stdoutPreview: summarizeRaw(result.stdout),
    stderrPreview: summarizeRaw(result.stderr)
  };
}

export type { OpenClawFailure };
