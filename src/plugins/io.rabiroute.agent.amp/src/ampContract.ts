import fs from "node:fs";
import os from "node:os";
import path from "node:path";

/**
 * Pure Amp CLI contract layer.
 *
 * Ownership: the Amp CLI process owns the turn, the thread record lives in
 * Amp's cloud (`https://ampcode.com/threads/T-…`) and Amp owns credentials and
 * settings under `~/.config/amp`. RabiRoute only resolves the executable, mints
 * or continues one thread through the documented CLI, and reads/writes its own
 * local ledger. Nothing here writes user-level configuration or env vars.
 *
 * Everything in this module is free of host-api imports so it runs under
 * `node --test` without a Manager.
 *
 * Verified against the official docs and the published `@ampcode/sdk` package
 * (see README "官方合同"):
 * - install: `curl -fsSL https://ampcode.com/install.sh | bash` (into
 *   `~/.amp/bin`), or the npm package `@ampcode/cli` (old alias
 *   `@sourcegraph/amp`). The published CLI is a single-file executable.
 * - execute mode: `amp --execute --stream-json` runs one turn locally and
 *   prints NDJSON; `amp -ox` runs the turn in a cloud orb instead.
 * - thread addressing: `amp threads continue <T-id> --execute --stream-json`
 *   (the official SDK builds exactly this argv), with the prompt on stdin.
 * - thread creation without a turn: `amp threads new [--visibility <v>]`
 *   prints the new thread ID.
 * - non-interactive credentials: `AMP_API_KEY` (`sgamp_` access token).
 */

export const AMP_CLI_PACKAGE = "@ampcode/cli";
export const AMP_CLI_LEGACY_PACKAGE = "@sourcegraph/amp";
export const AMP_DIRECT_INSTALL_COMMAND = "curl -fsSL https://ampcode.com/install.sh | bash";
export const AMP_NPM_INSTALL_COMMAND = `npm install -g ${AMP_CLI_PACKAGE}`;
export const AMP_DOC_URL = "https://ampcode.com/docs/cli";
export const AMP_EXECUTE_DOC_URL = "https://ampcode.com/docs/cli/execute-mode";
export const AMP_THREADS_DOC_URL = "https://ampcode.com/docs/threads";
export const AMP_SETTINGS_DOC_URL = "https://ampcode.com/docs/cli/settings";
export const AMP_THREAD_URL_PREFIX = "https://ampcode.com/threads/";
export const AMP_ACCESS_TOKEN_PREFIX = "sgamp_";

/** Thread visibility accepted by `amp threads new --visibility`. */
export const AMP_VISIBILITIES = ["private", "workspace", "unlisted", "group"] as const;
export type AmpVisibility = (typeof AMP_VISIBILITIES)[number];

/** Agent modes published by the SDK; `--mode` also accepts a model id. */
export const AMP_MODES = ["low", "medium", "high", "ultra"] as const;

/**
 * Amp thread IDs are opaque and always start with `T-`; the docs show
 * `T-abc123-def456` and `T-…`. Only the documented prefix and charset are
 * enforced — the trailing part is never parsed or guessed.
 */
const AMP_THREAD_ID_PATTERN = /^T-[A-Za-z0-9][A-Za-z0-9._-]*$/;
const AMP_THREAD_URL_PATTERN = /ampcode\.com\/threads\/(T-[A-Za-z0-9._-]+)/i;
/** `threads/T-….md` and `…/T-….json` are documented export URLs for the same thread. */
const AMP_THREAD_EXPORT_SUFFIX = /\.(?:md|json)$/i;

export type Environment = Record<string, string | undefined>;

type ProbeOptions = Readonly<{
  env?: Environment;
  platform?: NodeJS.Platform;
  home?: string;
  isFile?: (filePath: string) => boolean;
}>;

function defaultIsFile(filePath: string): boolean {
  try {
    return fs.statSync(filePath).isFile();
  } catch {
    return false;
  }
}

function defaultIsDirectory(directory: string): boolean {
  try {
    return fs.statSync(directory).isDirectory();
  } catch {
    return false;
  }
}

/** Accepts a bare thread ID or a pasted `ampcode.com/threads/T-…` URL. */
export function normalizeAmpThreadId(value: unknown): string {
  if (typeof value !== "string") return "";
  const trimmed = value.trim();
  if (!trimmed) return "";
  const fromUrl = AMP_THREAD_URL_PATTERN.exec(trimmed);
  const candidate = (fromUrl?.[1] ?? trimmed).replace(AMP_THREAD_EXPORT_SUFFIX, "");
  return AMP_THREAD_ID_PATTERN.test(candidate) ? candidate : "";
}

export function isAmpThreadId(value: unknown): value is string {
  return normalizeAmpThreadId(value) !== "";
}

export function ampThreadUrl(threadId: string): string {
  const normalized = normalizeAmpThreadId(threadId);
  return normalized ? `${AMP_THREAD_URL_PREFIX}${normalized}` : "";
}

/** Amp normalizes Windows paths before comparing them; keep the same rule. */
export function normalizeAmpWorkspace(value: string | undefined): string {
  const trimmed = value?.trim();
  if (!trimmed) return "";
  try {
    const resolved = path.resolve(trimmed).replace(/\\/g, "/").replace(/\/+$/, "");
    return process.platform === "win32" ? resolved.toLowerCase() : resolved;
  } catch {
    return "";
  }
}

/**
 * Amp reads user settings from the documented config directory:
 * `%USERPROFILE%\.config\amp` on Windows and `$XDG_CONFIG_HOME|~/.config`/amp
 * elsewhere. This is *not* the installer home (`~/.amp`).
 */
export function resolveAmpConfigDir(env: Environment = process.env, home: string = os.homedir()): string {
  const xdg = env.XDG_CONFIG_HOME?.trim();
  const base = xdg && path.isAbsolute(xdg) ? xdg : path.join(home, ".config");
  return path.join(base, "amp");
}

/** The direct installer places the binary in `AMP_HOME|~/.amp`/bin. */
export function resolveAmpInstallHome(env: Environment = process.env, home: string = os.homedir()): string {
  const configured = env.AMP_HOME?.trim();
  return configured ? path.normalize(configured) : path.join(home, ".amp");
}

/** Candidate executables, most specific first. Reading this never spawns the CLI. */
export function ampCandidatePaths(options: ProbeOptions = {}): string[] {
  const env = options.env ?? process.env;
  const platform = options.platform ?? process.platform;
  const home = options.home ?? os.homedir();
  const candidates: string[] = [];
  const push = (value: string | undefined): void => {
    if (!value) return;
    const normalized = path.normalize(value);
    if (!candidates.some(item => item.toLowerCase() === normalized.toLowerCase())) candidates.push(normalized);
  };

  const installHome = resolveAmpInstallHome(env, home);
  const binaryName = platform === "win32" ? "amp.exe" : "amp";
  push(path.join(installHome, "bin", binaryName));
  push(path.join(installHome, "bin", "amp"));

  if (platform === "win32") {
    const npmRoots: Array<string | undefined> = [
      env.APPDATA?.trim() ? path.join(env.APPDATA.trim(), "npm") : undefined,
      env.LOCALAPPDATA?.trim() ? path.join(env.LOCALAPPDATA.trim(), "npm") : undefined,
      env.ProgramFiles?.trim() ? path.join(env.ProgramFiles.trim(), "nodejs") : undefined,
      env.npm_config_prefix?.trim()
    ];
    for (const root of npmRoots) {
      if (!root) continue;
      for (const name of ["amp.cmd", "amp.exe", "amp.ps1", "amp"]) push(path.join(root, name));
      push(path.join(root, "node_modules", "@ampcode", "cli", "bin", "amp.exe"));
      push(path.join(root, "node_modules", "@sourcegraph", "amp", "bin", "amp.exe"));
    }
    return candidates;
  }

  const prefix = env.npm_config_prefix?.trim();
  if (prefix) push(path.join(prefix, "bin", "amp"));
  push(path.join(home, ".local", "bin", "amp"));
  push("/usr/local/bin/amp");
  push("/opt/homebrew/bin/amp");
  push(path.join(home, ".bun", "bin", "amp"));
  return candidates;
}

/** Finds a launcher on the configured PATH without spawning it. */
export function findAmpOnPath(options: ProbeOptions = {}): string | undefined {
  const env = options.env ?? process.env;
  const platform = options.platform ?? process.platform;
  const isFile = options.isFile ?? defaultIsFile;
  const pathValue = Object.entries(env).find(([key]) => key.toLowerCase() === "path")?.[1] ?? "";
  const names = platform === "win32" ? ["amp.exe", "amp.cmd", "amp.bat", "amp"] : ["amp"];
  for (const directory of pathValue.split(platform === "win32" ? ";" : ":")) {
    const trimmed = directory.trim().replace(/^"(.*)"$/, "$1");
    if (!trimmed) continue;
    for (const name of names) {
      const candidate = path.join(trimmed, name);
      if (isFile(candidate)) return candidate;
    }
  }
  return undefined;
}

export type AmpLaunchSource = "configured" | "detected" | "path" | "default";
export type AmpLaunch = Readonly<{
  command: string;
  found: boolean;
  source: AmpLaunchSource;
}>;

/**
 * Resolves how to start the Amp CLI.
 *
 * Preference order: explicit `AMP_CLI_BIN`; the direct-installer home; the npm
 * global layout; PATH; finally a bare command name so the failure names what is
 * missing instead of pretending a path exists.
 */
export function resolveAmpLaunch(options: ProbeOptions = {}): AmpLaunch {
  const env = options.env ?? process.env;
  const platform = options.platform ?? process.platform;
  const isFile = options.isFile ?? defaultIsFile;

  const configured = env.AMP_CLI_BIN?.trim();
  if (configured) {
    return { command: path.normalize(configured), found: isFile(configured), source: "configured" };
  }
  for (const candidate of ampCandidatePaths({ ...options, env, platform })) {
    if (isFile(candidate)) return { command: candidate, found: true, source: "detected" };
  }
  const onPath = findAmpOnPath({ ...options, env, platform, isFile });
  if (onPath) return { command: onPath, found: true, source: "path" };
  return { command: platform === "win32" ? "amp.cmd" : "amp", found: false, source: "default" };
}

export function isAmpCliInstalled(options: ProbeOptions = {}): boolean {
  return resolveAmpLaunch(options).found;
}

export type AmpAuthEvidence = Readonly<{
  /** `AMP_API_KEY` is the documented non-interactive credential. */
  apiKeyPresent: boolean;
  apiKeyLooksLikeAccessToken: boolean;
  configDir: string;
  configDirExists: boolean;
  settingsFiles: string[];
  installHome: string;
  installHomeExists: boolean;
}>;

/**
 * Read-only credential *evidence*, never a secret value and never a login.
 *
 * A saved `amp login` session keeps a short-lived token inside the CLI; it is
 * not documented as a readable file, so this evidence cannot prove a login on
 * its own. Scan uses `amp account list` separately for that answer.
 */
export function readAmpAuthEvidence(options: ProbeOptions = {}): AmpAuthEvidence {
  const env = options.env ?? process.env;
  const home = options.home ?? os.homedir();
  const isDirectory = (directory: string): boolean => {
    try {
      return fs.statSync(directory).isDirectory();
    } catch {
      return false;
    }
  };
  const configDir = resolveAmpConfigDir(env, home);
  const installHome = resolveAmpInstallHome(env, home);
  const key = env.AMP_API_KEY?.trim() ?? "";
  const settingsFiles: string[] = [];
  for (const name of ["settings.json", "settings.jsonc"]) {
    const candidate = path.join(configDir, name);
    try {
      if (fs.statSync(candidate).isFile()) settingsFiles.push(candidate);
    } catch {
      // absent
    }
  }
  return {
    apiKeyPresent: key.length > 0,
    apiKeyLooksLikeAccessToken: key.startsWith(AMP_ACCESS_TOKEN_PREFIX),
    configDir,
    configDirExists: isDirectory(configDir),
    settingsFiles,
    installHome,
    installHomeExists: isDirectory(installHome)
  };
}

export type AmpAccountListReading = Readonly<{
  /** True only when the text shows at least one saved account row. */
  hasAccounts: boolean;
  accountRows: number;
  /** Set when the CLI explicitly reported that nothing is stored. */
  emptyHint?: string;
  /** Non-empty when the text could not be interpreted at all. */
  unparsedHint?: string;
}>;

/**
 * `amp account list` is documented but its output format is not. This reading
 * stays conservative: it only claims a saved account when a row carries an
 * account identifier, and it never reports the identifier itself.
 */
export function parseAmpAccountList(stdout: string): AmpAccountListReading {
  const lines = stdout.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
  if (lines.length === 0) return { hasAccounts: false, accountRows: 0, unparsedHint: "amp account list 没有输出。" };
  const emptyHint = lines.find(line => /no (?:saved )?accounts|not (?:logged|signed) in|no active account|no accounts found/i.test(line));
  if (emptyHint) return { hasAccounts: false, accountRows: 0, emptyHint };
  const accountRows = lines.filter(line => /@/.test(line) || /\b(?:user|account|email)\b/i.test(line)).length;
  if (accountRows === 0) return { hasAccounts: false, accountRows: 0, unparsedHint: lines[0]!.slice(0, 200) };
  return { hasAccounts: true, accountRows };
}

/** `amp --version` prints one line; keep the first non-empty one. */
export function parseAmpVersion(stdout: string): string {
  return stdout.split(/\r?\n/).map(line => line.trim()).find(Boolean) ?? "";
}

export type AmpExecuteInput = Readonly<{
  threadId: string;
  mode?: string;
  model?: string;
  allowAllTools?: boolean;
  /** Default true: keep the bound thread active so the next delivery can continue it. */
  keepThreadActive?: boolean;
}>;

export type AmpExecutePlan = Readonly<{ args: string[]; threadId: string }>;

/** Normalizes a `--visibility` value; unknown values emit no flag. */
export function normalizeAmpVisibility(value: string | undefined): AmpVisibility | "" {
  const trimmed = value?.trim().toLowerCase();
  if (!trimmed) return "";
  return (AMP_VISIBILITIES as readonly string[]).includes(trimmed) ? (trimmed as AmpVisibility) : "";
}

/**
 * Builds the one real delivery argv.
 *
 * The prompt is never part of argv: the official SDK writes the prompt to the
 * child's stdin and this adapter does the same, so Windows command-line length
 * and quoting cannot corrupt a message.
 */
export function buildAmpExecuteArgs(input: AmpExecuteInput): AmpExecutePlan {
  const threadId = normalizeAmpThreadId(input.threadId);
  if (!threadId) {
    throw new Error(`Amp 线程 ID 无效：${JSON.stringify(input.threadId ?? "")}。线程 ID 形如 T-abc123-def456，可直接粘贴 ampcode.com/threads/… 链接。`);
  }
  const args: string[] = ["threads", "continue", threadId, "--execute", "--stream-json"];
  if (input.keepThreadActive !== false) args.push("--no-archive-after-execute");
  const mode = input.mode?.trim();
  if (mode) args.push("--mode", mode);
  const model = input.model?.trim();
  if (model) args.push("--model", model);
  if (input.allowAllTools) args.push("--dangerously-allow-all");
  return { args, threadId };
}

export type AmpThreadNewPlan = Readonly<{ args: string[]; visibility: AmpVisibility | "" }>;

/** `amp threads new` mints a thread without running a turn. */
export function buildAmpThreadNewArgs(input: { visibility?: string } = {}): AmpThreadNewPlan {
  const visibility = normalizeAmpVisibility(input.visibility);
  const args = ["threads", "new"];
  if (visibility) args.push("--visibility", visibility);
  return { args, visibility };
}

export type AmpMcpServer = Readonly<{ name: string; status: string }>;

export type AmpStreamReading = Readonly<{
  messageCount: number;
  skippedLines: number;
  threadId?: string;
  cwd?: string;
  tools: string[];
  mcpServers: AmpMcpServer[];
  assistantTexts: string[];
  finalResult?: string;
  errorText?: string;
  isError: boolean;
  subtype?: string;
  permissionDenials: string[];
  numTurns?: number;
  durationMs?: number;
  /** Non-empty when stdout was not the documented NDJSON stream. */
  unparsedText?: string;
}>;

function assistantText(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  const parts: string[] = [];
  for (const block of content) {
    if (!block || typeof block !== "object") continue;
    const record = block as Record<string, unknown>;
    if (record.type !== "text") continue;
    if (typeof record.text === "string" && record.text.trim()) parts.push(record.text);
  }
  return parts.join("\n");
}

/**
 * Reads the documented `--stream-json` NDJSON contract:
 * every line is `{ type: system|assistant|user|result, session_id: string, … }`;
 * `result` carries `subtype: success|error_during_execution|error_max_turns`
 * plus `is_error`, `result` or `error`, and optional `permission_denials`.
 */
export function parseAmpStreamJson(stdout: string): AmpStreamReading {
  const lines = stdout.split(/\r?\n/).filter(line => line.trim() !== "");
  const tools: string[] = [];
  const mcpServers: AmpMcpServer[] = [];
  const assistantTexts: string[] = [];
  let messageCount = 0;
  let skippedLines = 0;
  let threadId: string | undefined;
  let cwd: string | undefined;
  let finalResult: string | undefined;
  let errorText: string | undefined;
  let subtype: string | undefined;
  let isError = false;
  let permissionDenials: string[] = [];
  let numTurns: number | undefined;
  let durationMs: number | undefined;

  for (const line of lines) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch {
      skippedLines += 1;
      continue;
    }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      skippedLines += 1;
      continue;
    }
    const record = parsed as Record<string, unknown>;
    messageCount += 1;
    if (typeof record.session_id === "string" && record.session_id.trim()) threadId = record.session_id.trim();
    const type = typeof record.type === "string" ? record.type : "";
    if (type === "system") {
      if (typeof record.cwd === "string" && record.cwd.trim()) cwd = record.cwd.trim();
      if (Array.isArray(record.tools)) {
        for (const tool of record.tools) if (typeof tool === "string" && tool.trim()) tools.push(tool);
      }
      if (Array.isArray(record.mcp_servers)) {
        for (const server of record.mcp_servers) {
          if (!server || typeof server !== "object") continue;
          const entry = server as Record<string, unknown>;
          if (typeof entry.name !== "string") continue;
          mcpServers.push({ name: entry.name, status: typeof entry.status === "string" ? entry.status : "unknown" });
        }
      }
      continue;
    }
    if (type === "assistant") {
      const message = record.message;
      if (message && typeof message === "object") {
        const text = assistantText((message as Record<string, unknown>).content);
        if (text) assistantTexts.push(text);
      }
      continue;
    }
    if (type === "result") {
      if (typeof record.subtype === "string") subtype = record.subtype;
      isError = record.is_error === true;
      if (typeof record.result === "string") finalResult = record.result;
      if (typeof record.error === "string") errorText = record.error;
      if (Array.isArray(record.permission_denials)) {
        permissionDenials = record.permission_denials.filter((item): item is string => typeof item === "string");
      }
      if (typeof record.num_turns === "number") numTurns = record.num_turns;
      if (typeof record.duration_ms === "number") durationMs = record.duration_ms;
    }
  }

  const reading: AmpStreamReading = {
    messageCount,
    skippedLines,
    tools: [...new Set(tools)],
    mcpServers,
    assistantTexts,
    isError,
    permissionDenials,
    ...(threadId === undefined ? {} : { threadId }),
    ...(cwd === undefined ? {} : { cwd }),
    ...(finalResult === undefined ? {} : { finalResult }),
    ...(errorText === undefined ? {} : { errorText }),
    ...(subtype === undefined ? {} : { subtype }),
    ...(numTurns === undefined ? {} : { numTurns }),
    ...(durationMs === undefined ? {} : { durationMs }),
    ...(messageCount === 0 && stdout.trim() ? { unparsedText: stdout.trim().slice(0, 1200) } : {})
  };
  return reading;
}

export type AmpFailureKind =
  | "not-installed"
  | "not-logged-in"
  | "thread-not-found"
  | "workspace-missing"
  | "timeout"
  | "approval-required"
  | "cli-error";

export type AmpFailure = Readonly<{
  kind: AmpFailureKind;
  /** Actionable sentence shown in the card and the delivery error. */
  message: string;
  /** The CLI's own error text, verbatim (truncated), never invented. */
  detail?: string;
  repair: string;
}>;

function failureText(stderr: string | undefined, stdout: string | undefined, extra: string | undefined): string {
  return [stderr, stdout, extra].filter((item): item is string => typeof item === "string" && item.trim() !== "").join("\n").trim();
}

function clip(value: string, maxLength = 800): string {
  return value.length <= maxLength ? value : `${value.slice(0, maxLength)}...`;
}

function classifyText(detail: string): AmpFailure | undefined {
  const lowered = detail.toLowerCase();
  if (!lowered) return undefined;
  if (/not logged in|not signed in|please (?:run |log ?in)|amp login|unauthorized|authentication (?:required|failed)|invalid api key|missing api key|api[_ -]?key|access token|sgamp_|\b401\b|\b403\b|forbidden/i.test(lowered)) {
    return {
      kind: "not-logged-in",
      message: "Amp CLI 没有可用的登录凭据。",
      repair: "在终端运行一次 `amp login`，或在运行 Rabi 的环境里设置 Amp 访问令牌 AMP_API_KEY（sgamp_ 前缀）。访问令牌在 Amp 的 Settings 里创建。",
      detail: clip(detail)
    };
  }
  if (/thread[^.\n]{0,40}(?:not found|does not exist|unknown|invalid|expired|archived)|(?:not found|unknown|invalid|expired)[^.\n]{0,20}thread|T-[A-Za-z0-9._-]+[^.\n]{0,40}(?:not found|does not exist)/i.test(lowered)) {
    return {
      kind: "thread-not-found",
      message: "Amp 找不到该线程 ID。",
      repair: "在设置里重新粘贴 ampcode.com/threads/… 链接或线程 ID，或清空会话后由本端在同一次投递里新建线程。",
      detail: clip(detail)
    };
  }
  if (/needs? approval|requires? approval|tool call[^.\n]{0,30}approval|permission denied|not permitted|approval required/i.test(lowered)) {
    return {
      kind: "approval-required",
      message: "Amp 这一步需要工具审批，非交互投递因此中止。",
      repair: "在 Amp 设置里调整 `amp.mcpPermissions` / `amp.tools.disable`，或在本路由显式打开「允许所有工具」(`--dangerously-allow-all`) 后再投递；Rabi 不会自动放宽权限。",
      detail: clip(detail)
    };
  }
  if (/enoent|command not found|is not recognized as an internal or external command|cannot find the (?:path|file)|no such file or directory/i.test(lowered)) {
    return {
      kind: "not-installed",
      message: "找不到 amp 可执行入口。",
      repair: `执行 ${AMP_DIRECT_INSTALL_COMMAND}（安装到 ~/.amp/bin），或 ${AMP_NPM_INSTALL_COMMAND}，然后在设置里刷新或在「CLI 可执行路径」填写完整路径。`,
      detail: clip(detail)
    };
  }
  return undefined;
}

/**
 * Turns one native run into an actionable classification.
 *
 * `--stream-json` reports the failure inside a `result` message with
 * `is_error: true` and the process exits 1, so the stream is read first and the
 * process text is only a fallback.
 */
export function classifyAmpFailure(input: Readonly<{
  exitCode: number | null;
  stderr?: string;
  stdout?: string;
  timedOut?: boolean;
  stream?: AmpStreamReading;
}>): AmpFailure | undefined {
  if (input.timedOut) {
    return {
      kind: "timeout",
      message: "Amp CLI 在超时时间内没有结束，本次投递结果未知。",
      repair: "确认该线程没有停在等待审批的交互提示；必要时提高本路由的超时时间，或先在 Amp 里人工结束该轮次后再投递。"
    };
  }
  const detail = failureText(input.stderr, input.stdout, input.stream?.errorText);
  const streamFailure = input.stream?.isError
    ? classifyText(`${input.stream.errorText ?? ""}\n${input.stream.permissionDenials.join("\n")}`) ?? {
      kind: "cli-error" as const,
      message: `Amp CLI 报告本轮失败（${input.stream.subtype ?? "error"}）。`,
      repair: "查看本次投递收据的 stdout/stderr 摘要，确认登录、线程与目录后重试。",
      ...(detail ? { detail: clip(detail) } : {})
    }
    : undefined;
  const textFailure = streamFailure ?? classifyText(detail);
  if (input.exitCode === 0 && !textFailure) return undefined;
  if (textFailure) {
    return textFailure.detail || !detail ? textFailure : { ...textFailure, detail: clip(detail) };
  }
  return {
    kind: "cli-error",
    message: detail ? "Amp CLI 返回了错误。" : `Amp CLI 以退出码 ${input.exitCode ?? "未知"} 结束，且没有可读的错误文本。`,
    repair: "打开本次投递的收据文件确认 stdout/stderr，再检查登录、线程 ID 与工作目录；Rabi 不会自动重复投递。",
    ...(detail ? { detail: clip(detail) } : {})
  };
}

export type AmpFailureError = Error & { code: AmpFailureKind; ampFailure: AmpFailure };

export function ampFailureError(failure: AmpFailure): AmpFailureError {
  const error = new Error(`${failure.message} ${failure.repair}`) as AmpFailureError;
  error.code = failure.kind;
  error.ampFailure = failure;
  return error;
}

// A Windows `.cmd`/`.bat` launcher re-parses argv on its way to the binary, so the
// shim is started through cmd.exe with escaped configuration arguments. Message
// content never enters this codec: prompts always travel on stdin.
const CMD_META = /([()\][%!^"`<>&|;, *?])/g;

function commandScriptArgument(value: string): string {
  const quoted = `"${value.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\*)$/, '$1$1')}"`;
  return quoted.replace(CMD_META, "^$1").replace(CMD_META, "^$1");
}

export function isWindowsCommandScript(command: string, platform: NodeJS.Platform = process.platform): boolean {
  if (platform !== "win32") return false;
  const extension = path.extname(command).toLowerCase();
  return extension === ".cmd" || extension === ".bat";
}

export type AmpInvocation = Readonly<{
  command: string;
  args: string[];
  /** True when the child must receive the raw command line unchanged. */
  verbatim: boolean;
  scriptShim: boolean;
}>;

/** Ready-to-spawn invocation for a possibly `.cmd`-shimmed launcher. */
export function buildAmpInvocation(
  binary: string,
  args: readonly string[],
  options: { platform?: NodeJS.Platform; comSpec?: string } = {}
): AmpInvocation {
  const platform = options.platform ?? process.platform;
  if (!isWindowsCommandScript(binary, platform)) {
    return { command: binary, args: [...args], verbatim: false, scriptShim: false };
  }
  const commandLine = [binary.replace(CMD_META, "^$1"), ...args.map(commandScriptArgument)].join(" ");
  return {
    command: options.comSpec || process.env.ComSpec || "cmd.exe",
    args: ["/d", "/s", "/c", `"${commandLine}"`],
    verbatim: true,
    scriptShim: true
  };
}


/** Missing working directory is a configuration error, not a CLI error. */
export function assertAmpWorkspace(workspace: string): void {
  const trimmed = workspace.trim();
  if (!trimmed) return;
  if (!fs.existsSync(trimmed)) {
    throw ampFailureError({
      kind: "workspace-missing",
      message: `Amp 工作目录不存在：${trimmed}`,
      repair: "在设置里重新选择项目目录，或先创建该目录再投递。"
    });
  }
}

export function ampInstallCandidates(launch: AmpLaunch): Array<{ label: string; path?: string; url?: string }> {
  const candidates: Array<{ label: string; path?: string; url?: string }> = [];
  if (launch.found) candidates.push({ label: path.basename(launch.command), path: launch.command });
  candidates.push({ label: AMP_DIRECT_INSTALL_COMMAND, url: "https://ampcode.com/install.sh" });
  candidates.push({ label: AMP_NPM_INSTALL_COMMAND, url: AMP_DOC_URL });
  candidates.push({ label: "Amp CLI 文档", url: AMP_DOC_URL });
  candidates.push({ label: "Execute mode（-x / --stream-json）", url: AMP_EXECUTE_DOC_URL });
  candidates.push({ label: "Threads 与会话续接", url: AMP_THREADS_DOC_URL });
  return candidates;
}
