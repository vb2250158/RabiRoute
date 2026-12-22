/**
 * Pure configuration, argument and result helpers for the Claude Code CLI owner.
 *
 * Contract source (verified 2026-12 against the published CLI reference):
 * - `claude -p "<prompt>"` runs one non-interactive turn and exits.
 * - `--session-id <uuid>` fixes the session identity of a run; `--resume <id>` continues one.
 * - `--output-format json` returns `{ type, subtype, result, session_id, is_error, ... }`.
 * - `--permission-mode` accepts default/acceptEdits/plan/auto/dontAsk/bypassPermissions/manual.
 *
 * Nothing here touches the filesystem or spawns a process.
 */

export type ClaudeCodeEnvironment = Readonly<Record<string, string | undefined>>;

export type ClaudeCodeRouteFields = Readonly<{
  claudeSessionId?: unknown;
  claudeSessionName?: unknown;
  claudeCwd?: unknown;
  claudeBin?: unknown;
  claudePermissionMode?: unknown;
  claudeModel?: unknown;
}>;

export type ClaudeCodeConfiguration = Readonly<{
  /** Bound opaque session ID; empty means the next delivery creates one. */
  sessionId: string;
  /** Visible session name, also used as `--name` when a session is created. */
  sessionName: string;
  /** Working directory of the CLI process (the project the session belongs to). */
  cwd: string;
  /** Configured executable, empty when the CLI must be discovered from PATH. */
  bin: string;
  /** Validated permission mode; empty keeps the CLI's own default. */
  permissionMode: string;
  /** Optional model alias or full model id. */
  model: string;
  /** Optional per-delivery timeout override in milliseconds. */
  timeoutMs?: number;
}>;

export const claudePermissionModes = Object.freeze([
  "default",
  "acceptEdits",
  "plan",
  "auto",
  "dontAsk",
  "bypassPermissions",
  "manual"
] as const);

export const claudeSessionIdPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** `--session-id` only accepts a UUID; a name or transcript path is a resume handle, not an ID. */
export function isClaudeSessionId(value: unknown): value is string {
  return typeof value === "string" && claudeSessionIdPattern.test(value.trim());
}

function text(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function first(...values: string[]): string {
  for (const value of values) if (value) return value;
  return "";
}

export function normalizeClaudePermissionMode(value: unknown): string {
  const raw = text(value);
  return (claudePermissionModes as readonly string[]).includes(raw) ? raw : "";
}

export function normalizeClaudeTimeoutMs(value: unknown): number | undefined {
  const raw = typeof value === "number" ? value : Number(text(value));
  return Number.isFinite(raw) && raw >= 1_000 ? Math.floor(raw) : undefined;
}

/**
 * Route configuration wins over the process environment only when the route field is
 * meant to be shared; an explicit environment value exists because the host scoped this
 * delivery, so it takes precedence (the same ordering the other CLI adapters use).
 */
export function resolveClaudeCodeConfiguration(
  env: ClaudeCodeEnvironment,
  configured: ClaudeCodeRouteFields = {}
): ClaudeCodeConfiguration {
  const routeSessionId = text(configured.claudeSessionId);
  const envSessionId = text(env.RABI_CLAUDE_SESSION_ID);
  const routeCwd = text(configured.claudeCwd);
  return {
    sessionId: first(envSessionId, routeSessionId),
    sessionName: first(text(env.RABI_CLAUDE_SESSION_NAME), text(configured.claudeSessionName), "Claude Code"),
    cwd: first(text(env.RABI_CLAUDE_CWD), routeCwd),
    bin: first(text(env.RABI_CLAUDE_BIN), text(configured.claudeBin)),
    permissionMode: normalizeClaudePermissionMode(first(text(env.RABI_CLAUDE_PERMISSION_MODE), text(configured.claudePermissionMode))),
    model: first(text(env.RABI_CLAUDE_MODEL), text(configured.claudeModel)),
    ...(() => {
      const timeoutMs = normalizeClaudeTimeoutMs(env.RABI_CLAUDE_TIMEOUT_MS);
      return timeoutMs === undefined ? {} : { timeoutMs };
    })()
  };
}

/** Messages above this size are handed over through a private UTF-8 prompt file. */
export const maxInlinePromptCharacters = 6_000;

export type ClaudeCodeArgumentInput = Readonly<{
  /** Session ID to resume; empty when this delivery creates the session. */
  sessionId: string;
  /** Session ID generated for a creating delivery; ignored when resuming. */
  createSessionId?: string;
  sessionName?: string;
  permissionMode?: string;
  model?: string;
  /** Full rendered prompt, used inline when it is short enough. */
  prompt: string;
  /** The session API already supplies the complete rendered message. */
  stdin?: boolean;
  /** Private prompt file path used for long prompts. */
  promptPath?: string;
  extraArgs?: readonly string[];
}>;

export function claudePromptFileInstruction(promptPath: string): string {
  return [
    "Read the complete UTF-8 task file at this absolute path, then carry out every instruction it contains:",
    promptPath,
    "Do not skip the read step; the file holds the whole request."
  ].join("\n");
}

/**
 * One delivery is exactly one `claude -p` turn. `--session-id` and `--resume` are
 * mutually exclusive: creating fixes a new identity, resuming continues the bound one.
 */
export function buildClaudeArguments(input: ClaudeCodeArgumentInput): string[] {
  const args: string[] = ["-p", "--output-format", "json"];
  const sessionId = text(input.sessionId);
  const createSessionId = text(input.createSessionId);
  if (sessionId) {
    args.push("--resume", sessionId);
  } else if (createSessionId) {
    args.push("--session-id", createSessionId);
    const name = text(input.sessionName);
    if (name) args.push("--name", name);
  }
  const permissionMode = normalizeClaudePermissionMode(input.permissionMode);
  if (permissionMode) args.push("--permission-mode", permissionMode);
  const model = text(input.model);
  if (model) args.push("--model", model);
  for (const extra of input.extraArgs ?? []) if (extra) args.push(extra);
  if (input.stdin) return args;
  const prompt = input.prompt;
  if (prompt.length <= maxInlinePromptCharacters) {
    args.push(prompt);
  } else if (text(input.promptPath)) {
    args.push(claudePromptFileInstruction(text(input.promptPath)));
  } else {
    throw new Error("The prompt is too long to pass on the command line and no prompt file was prepared.");
  }
  return args;
}

export type ClaudeCodeJsonResult = Readonly<{
  sessionId?: string;
  uuid?: string;
  result?: string;
  isError?: boolean;
  subtype?: string;
  totalCostUsd?: number;
}>;

/** Parse the documented JSON result shape; unknown fields are ignored, never invented. */
export function parseClaudeJsonOutput(stdout: string): ClaudeCodeJsonResult {
  const trimmed = stdout.trim();
  if (!trimmed) return {};
  const candidates = [trimmed];
  // A venv or wrapper may print a banner line before the JSON document.
  const lines = trimmed.split(/\r?\n/).filter(Boolean);
  if (lines.length > 1) candidates.push(lines[lines.length - 1]!);
  for (const candidate of candidates) {
    let value: unknown;
    try { value = JSON.parse(candidate); }
    catch { continue; }
    if (!value || typeof value !== "object" || Array.isArray(value)) continue;
    const record = value as Record<string, unknown>;
    const sessionId = typeof record.session_id === "string" ? record.session_id.trim() : undefined;
    const result = typeof record.result === "string" ? record.result : undefined;
    return {
      ...(sessionId ? { sessionId } : {}),
      ...(typeof record.uuid === "string" && record.uuid.trim() ? { uuid: record.uuid.trim() } : {}),
      ...(result === undefined ? {} : { result }),
      ...(record.is_error === true ? { isError: true } : {}),
      ...(typeof record.subtype === "string" ? { subtype: record.subtype } : {}),
      ...(typeof record.total_cost_usd === "number" ? { totalCostUsd: record.total_cost_usd } : {})
    };
  }
  return {};
}

export type ClaudeCodeFailureCategory =
  | "not-installed"
  | "auth"
  | "session-missing"
  | "invalid-session-id"
  | "workspace"
  | "timeout"
  | "terminated"
  | "cli-error"
  | "session-mismatch"
  | "unreadable-result";

export type ClaudeCodeFailure = Readonly<{
  category: ClaudeCodeFailureCategory;
  /** Actionable Chinese message shown in the WebGUI and written to state. */
  message: string;
  /** One concrete next step for the user. */
  nextStep: string;
}>;

const failureHints: Record<ClaudeCodeFailureCategory, string> = {
  "not-installed": "安装 Claude Code CLI 后点击“扫描”：npm install -g @anthropic-ai/claude-code。",
  auth: "在终端运行 claude auth login 完成登录，然后点击“刷新状态”。",
  "session-missing": "该会话在本机已不存在：在 Agent 路由里重新扫描并选择会话，不要在旧 ID 上继续投递。",
  "invalid-session-id": "清空或重新选择会话，让 RabiRoute 重新绑定完整会话 ID。",
  workspace: "修正工作目录为本机存在且可访问的目录，然后重新保存路由。",
  timeout: "确认该轮任务规模或调大超时（RABI_CLAUDE_TIMEOUT_MS），再核对原会话状态后重试。",
  terminated: "核对 Claude Code 进程被结束的原因（内存、手动停止或终端关闭）后重试。",
  "cli-error": "查看下方 CLI 原始错误并处理后重试；若为参数不兼容，请升级 Claude Code。",
  "session-mismatch": "停止在本路由继续投递，先核对 Claude Code 会话列表：这次消息可能进入了其他会话。",
  "unreadable-result": "打开下方输出预览核对该轮结果；不要直接重复投递。",
};

export function claudeFailure(category: ClaudeCodeFailureCategory, detail: string): ClaudeCodeFailure {
  const suffix = detail.trim();
  return {
    category,
    message: suffix ? `${categoryHeader(category)}：${suffix}` : categoryHeader(category),
    nextStep: failureHints[category]
  };
}

function categoryHeader(category: ClaudeCodeFailureCategory): string {
  switch (category) {
    case "not-installed": return "未找到 Claude Code CLI";
    case "auth": return "Claude Code 未登录或登录已过期";
    case "session-missing": return "绑定的 Claude Code 会话不存在";
    case "invalid-session-id": return "会话 ID 格式不合法";
    case "workspace": return "工作目录不可用";
    case "timeout": return "Claude Code 执行超时";
    case "terminated": return "Claude Code 进程被结束";
    case "cli-error": return "Claude Code 返回错误";
    case "session-mismatch": return "返回的会话 ID 与绑定不一致";
    case "unreadable-result": return "无法解析 Claude Code 的输出";
  }
}

export type ClaudeCodeFailureInput = Readonly<{
  code: number | null;
  signal: NodeJS.Signals | null;
  stdout: string;
  stderr: string;
  promptPath?: string;
}>;

const authSignals = [
  /invalid api key/i,
  /oauth token (?:has )?expired/i,
  /please (?:log|sign) ?in/i,
  /not (?:logged|signed) in/i,
  /authentication[_ ]error/i,
  /credit balance is too low/i,
  /failed to authenticate/i
];

const sessionMissingSignals = [
  /no conversation found with session id/i,
  /no session found/i,
  /session .* not found/i
];

const invalidSessionSignals = [
  /session id must be a valid uuid/i,
  /invalid session id/i
];

const workspaceSignals = [
  /working directory is a network path/i,
  /no such file or directory/i,
  /ENOENT/i,
  /not a directory/i
];

const wordCount = 20;

function evidence(input: ClaudeCodeFailureInput): string {
  const text = (input.stderr || input.stdout || "").trim();
  if (!text) return "";
  const lines = text.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
  return lines.slice(-wordCount).join(" | ").slice(0, 1_200);
}

/**
 * Classify a failed run into an actionable category. Ordering matters: an auth or
 * missing-session message is more specific than the generic exit code.
 */
export function classifyClaudeCodeFailure(input: ClaudeCodeFailureInput): ClaudeCodeFailure {
  const detail = evidence(input);
  const haystack = `${input.stderr}\n${input.stdout}`;
  if (input.signal) return claudeFailure("terminated", `signal ${input.signal}. ${detail}`);
  if (sessionMissingSignals.some(pattern => pattern.test(haystack))) return claudeFailure("session-missing", detail);
  if (invalidSessionSignals.some(pattern => pattern.test(haystack))) return claudeFailure("invalid-session-id", detail);
  if (authSignals.some(pattern => pattern.test(haystack))) return claudeFailure("auth", detail);
  if (workspaceSignals.some(pattern => pattern.test(haystack))) return claudeFailure("workspace", detail);
  if (input.code === null) return claudeFailure("cli-error", detail || "Claude Code 未返回退出码。");
  return claudeFailure("cli-error", `退出码 ${input.code}${detail ? `：${detail}` : ""}`);
}

/** Spawn failures surface as ENOENT before any CLI output exists. */
export function classifyClaudeSpawnError(error: unknown, command: string, cwd: string): ClaudeCodeFailure {
  const code = (error as { code?: unknown } | undefined)?.code;
  const message = error instanceof Error ? error.message : String(error);
  if (code === "ENOENT" && message.includes(cwd)) return claudeFailure("workspace", cwd);
  if (code === "ENOENT") return claudeFailure("not-installed", `${command}. ${message}`);
  if (code === "EACCES" || code === "EPERM") return claudeFailure("not-installed", `${command} 不可执行：${message}`);
  return claudeFailure("cli-error", message);
}

/** Session identity is the owner's answer, never our assumption. */
export function verifyClaudeSessionIdentity(expectedSessionId: string, returnedSessionId: string | undefined): ClaudeCodeFailure | undefined {
  const expected = expectedSessionId.trim();
  if (!expected) return returnedSessionId ? undefined : claudeFailure("unreadable-result", "CLI 没有返回会话 ID，无法确认消息进入了哪个会话。");
  if (!returnedSessionId) return claudeFailure("unreadable-result", `CLI 没有返回预期的会话 ID ${expected}。`);
  if (returnedSessionId.trim().toLowerCase() === expected.toLowerCase()) return undefined;
  return claudeFailure("session-mismatch", `预期 ${expected}，实际 ${returnedSessionId}。`);
}
