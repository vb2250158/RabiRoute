/**
 * Aider CLI facts this adapter treats as its single programmable owner.
 *
 * Sources of record (read 2026-12-09; `aider-chat` 0.86.2 is the PyPI latest):
 * - https://aider.chat/docs/install.html — supported install paths
 *   (`aider-install`, the uv one-liners, `uv tool`, `pipx`, plain `pip`).
 * - https://aider.chat/docs/scripting.html — the official scripting contract:
 *   `--message`/`-m`, `--message-file`/`-f`, `--yes`, `--no-auto-commits`.
 * - https://aider.chat/docs/config/options.html — current options
 *   (`--yes-always`, `--no-check-update`, `--no-git`, `--input-history-file`,
 *   `--chat-history-file`, `--restore-chat-history`).
 * - https://github.com/Aider-AI/aider/blob/main/aider/args.py —
 *   `default_input_history_file` / `default_chat_history_file` are joined with
 *   the **git root** when the working directory is inside a repository and stay
 *   relative to the working directory otherwise.
 * - https://github.com/Aider-AI/aider/blob/main/aider/main.py —
 *   `--message`/`--message-file` run one `coder.run()` and exit; `--check-update`
 *   can install an upgrade; `setup_git()` asks "No git repo found, create one?"
 *   and `make_new_repo()` runs `git init` when the answer is yes.
 * - https://github.com/Aider-AI/aider/blob/main/aider/io.py — `confirm_ask()`
 *   answers yes to every question when `--yes-always` is active.
 * - https://github.com/Aider-AI/aider/blob/main/aider/onboarding.py —
 *   with no model and no provider key, aider offers the OpenRouter OAuth flow.
 * - https://github.com/Aider-AI/aider-install — `aider-install` is a thin
 *   wrapper around `uv tool install --force --python python3.12 --with pip
 *   aider-chat@latest`, so the launcher lands in uv's tool bin directory.
 *
 * Aider has **no session surface**. `--restore-chat-history` replays the local
 * chat history file into a brand new conversation: there is no session id, no
 * way to pick one of several sessions, and nothing the owner can address later.
 * This adapter therefore never binds a session and never shows a session picker.
 */
export const AIDER_CLI_COMMAND = "aider";
export const AIDER_DISTRIBUTION = "aider-chat";
export const AIDER_DOCS_HOME_URL = "https://aider.chat/docs/";
export const AIDER_INSTALL_DOC_URL = "https://aider.chat/docs/install.html";
export const AIDER_SCRIPTING_DOC_URL = "https://aider.chat/docs/scripting.html";
export const AIDER_OPTIONS_DOC_URL = "https://aider.chat/docs/config/options.html";
export const AIDER_KEYS_DOC_URL = "https://aider.chat/docs/config/api-keys.html";

/** Documented install entry points, offered as copyable text and never executed here. */
export const AIDER_INSTALL_COMMANDS = {
  recommended: "python -m pip install aider-install",
  recommendedStep2: "aider-install",
  uvTool: "uv tool install --force --python python3.12 --with pip aider-chat@latest",
  pipx: "pipx install aider-chat",
  pip: "python -m pip install -U --upgrade-strategy only-if-needed aider-chat",
  windowsOneLiner: "powershell -ExecutionPolicy ByPass -c \"irm https://aider.chat/install.ps1 | iex\"",
  version: "aider --version",
  help: "aider --help"
} as const;

/**
 * Aider writes both history files next to the git root when the working
 * directory is inside a repository, otherwise inside the working directory.
 */
export const AIDER_HISTORY_FILENAMES = {
  chat: ".aider.chat.history.md",
  input: ".aider.input.history"
} as const;

export const AIDER_CONFIG_FILENAME = ".aider.conf.yml";

/** Providers whose API key presence libaider/litellm checks before a request. */
export const AIDER_PROVIDERS = [
  { id: "openai", envKey: "OPENAI_API_KEY", prefixes: ["openai/", "gpt-", "gpt", "o1", "o3", "o4", "chatgpt-"] },
  { id: "anthropic", envKey: "ANTHROPIC_API_KEY", prefixes: ["claude", "sonnet", "opus", "haiku"] },
  { id: "deepseek", envKey: "DEEPSEEK_API_KEY", prefixes: ["deepseek"] },
  { id: "gemini", envKey: "GEMINI_API_KEY", prefixes: ["gemini/", "gemini-"] },
  { id: "groq", envKey: "GROQ_API_KEY", prefixes: ["groq/"] },
  { id: "xai", envKey: "XAI_API_KEY", prefixes: ["xai/", "grok"] },
  { id: "openrouter", envKey: "OPENROUTER_API_KEY", prefixes: ["openrouter/"] },
  { id: "azure", envKey: "AZURE_API_KEY", prefixes: ["azure/"] },
  { id: "cohere", envKey: "COHERE_API_KEY", prefixes: ["cohere/", "command"] },
  { id: "vertex_ai", envKey: "VERTEXAI_PROJECT", prefixes: ["vertex_ai/"] },
  { id: "bedrock", envKey: "AWS_ACCESS_KEY_ID", prefixes: ["bedrock/", "us.anthropic."] }
] as const;

/** Local runtimes that need an endpoint instead of a hosted provider key. */
export const AIDER_LOCAL_PROVIDERS = ["ollama/", "ollama_chat/", "lm_studio/"] as const;

export type AiderGitMode = "auto" | "git" | "no-git";

export type AiderModelSource = "route" | "env" | "config" | "none";

export type AiderKeySource = "env" | "config" | "env-file" | "inline-args" | "local-endpoint" | "none";

export type AiderCredentialFacts = Readonly<{
  /** Aider has no login state; this is only "a credential the CLI would accept is present". */
  configured: boolean;
  model: string;
  modelSource: AiderModelSource;
  provider: string;
  providerEnvKey: string;
  detectedProviders: readonly string[];
  missingKeys: readonly string[];
  keySource: AiderKeySource;
  /** True when the CLI would stop and ask (or start an OAuth flow) without these facts. */
  interactiveRisk: boolean;
  message: string;
}>;

export type AiderFailureClass =
  | "not-installed"
  | "credentials"
  | "workspace"
  | "config"
  | "args"
  | "git"
  | "provider"
  | "network"
  | "timeout"
  | "cancelled"
  | "turn";

export type AiderFailure = Readonly<{ class: AiderFailureClass; message: string; repair: string }>;

const ANSI_PATTERN = /\u001b\[[0-9;]*m/g;

export function stripAnsi(value: string): string {
  return value.replace(ANSI_PATTERN, "");
}

export function parseAiderGitMode(raw: string | undefined): AiderGitMode {
  const value = raw?.trim().toLowerCase() ?? "";
  if (value === "git" || value === "force-git") return "git";
  if (value === "no-git" || value === "nogit" || value === "none") return "no-git";
  return "auto";
}

/**
 * Extra argv is an explicit Route value and a JSON array, so a stray shell
 * fragment can never be interpreted by a command processor.
 */
export function parseAiderExtraArgs(raw: string | undefined): string[] {
  const value = raw?.trim();
  if (!value) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch (error) {
    throw new Error('Aider 额外参数必须是 JSON 字符串数组，例如 ["--no-stream"]。', { cause: error });
  }
  if (!Array.isArray(parsed) || !parsed.every(item => typeof item === "string")) {
    throw new Error('Aider 额外参数必须是 JSON 字符串数组，例如 ["--no-stream"]。');
  }
  return [...(parsed as string[])];
}

/** Reads one top-level `key: value` scalar from an aider YAML config. */
export function readAiderConfScalar(text: string, key: string): string {
  if (!text) return "";
  for (const line of text.split(/\r?\n/)) {
    // Only unindented keys: indented ones belong to a nested block such as `api-key:`.
    const match = /^([A-Za-z0-9_-]+)\s*:\s*(.*)$/.exec(line);
    if (!match) continue;
    if (match[1]?.trim() !== key) continue;
    const raw = match[2]?.trim() ?? "";
    // Strip a trailing YAML comment first: quoting may sit before the comment.
    const withoutComment = raw.replace(/\s+#.*$/, "").trim();
    const unquoted = /^'(.*)'$/.exec(withoutComment)?.[1] ?? /^"(.*)"$/.exec(withoutComment)?.[1] ?? withoutComment;
    return unquoted.trim();
  }
  return "";
}

/**
 * Providers named by `api-key:` list entries (`- provider=key`) or by the
 * legacy `<provider>-api-key:` scalars. Only the provider name is reported.
 */
export function readAiderConfProviders(text: string): string[] {
  if (!text) return [];
  const found = new Set<string>();
  let insideApiKeyBlock = false;
  for (const line of text.split(/\r?\n/)) {
    if (/^api-key\s*:/.test(line)) {
      insideApiKeyBlock = true;
      const inline = line.split(":").slice(1).join(":").trim();
      if (inline) found.add(inline.split("=")[0]?.trim().toLowerCase() ?? "");
      continue;
    }
    if (insideApiKeyBlock) {
      const item = /^\s*-\s*([A-Za-z0-9_]+)\s*=/.exec(line);
      if (item?.[1]) {
        found.add(item[1].toLowerCase());
        continue;
      }
      if (/^\S/.test(line)) insideApiKeyBlock = false;
    }
    const legacy = /^([a-z0-9_]+)-api-key\s*:/.exec(line);
    if (legacy?.[1]) found.add(legacy[1].toLowerCase());
  }
  found.delete("");
  return [...found];
}

/** Environment variable names assigned by a `.env` file; values are never returned. */
export function readEnvAssignmentNames(text: string): string[] {
  if (!text) return [];
  const names = new Set<string>();
  for (const line of text.split(/\r?\n/)) {
    const match = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=/.exec(line);
    if (match?.[1]) names.add(match[1].toUpperCase());
  }
  return [...names];
}

function providerForModel(model: string): { id: string; envKey: string } | { id: "local"; envKey: "" } | undefined {
  const lowered = model.trim().toLowerCase();
  if (!lowered) return undefined;
  for (const local of AIDER_LOCAL_PROVIDERS) {
    if (lowered.startsWith(local)) return { id: "local", envKey: "" };
  }
  for (const provider of AIDER_PROVIDERS) {
    if (provider.prefixes.some(prefix => lowered.startsWith(prefix))) {
      return { id: provider.id, envKey: provider.envKey };
    }
  }
  return undefined;
}

/** Route field wins, then `AIDER_MODEL`, then the YAML config file. */
export function resolveAiderModel(input: Readonly<{
  routeModel?: string;
  env?: Readonly<Record<string, string | undefined>>;
  confText?: string;
}>): { model: string; source: AiderModelSource } {
  const route = input.routeModel?.trim() ?? "";
  if (route) return { model: route, source: "route" };
  const envModel = input.env?.AIDER_MODEL?.trim() ?? "";
  if (envModel) return { model: envModel, source: "env" };
  const confModel = readAiderConfScalar(input.confText ?? "", "model");
  if (confModel) return { model: confModel, source: "config" };
  return { model: "", source: "none" };
}

/**
 * Presence-only credential check.
 *
 * Aider ships no login state, so this can never prove a key works. What it does
 * prove is that the CLI will not enter its interactive onboarding/OAuth path,
 * which is the failure mode an unattended delivery must avoid: with no model and
 * no key, `select_default_model()` offers the OpenRouter OAuth flow, and under
 * `--yes-always` that offer is auto-accepted.
 */
export function detectAiderCredentials(input: Readonly<{
  env?: Readonly<Record<string, string | undefined>>;
  model: string;
  modelSource: AiderModelSource;
  confText?: string;
  envFileTexts?: readonly string[];
  extraArgs?: readonly string[];
}>): AiderCredentialFacts {
  const env = input.env ?? {};
  const confText = input.confText ?? "";
  const envFileNames = new Set((input.envFileTexts ?? []).flatMap(readEnvAssignmentNames));
  const confProviders = readAiderConfProviders(confText);
  // Per-provider source, so the reported source explains which file actually
  // supplies the credential for *this* model, not just the first hit overall.
  const sourceByProvider = new Map<string, AiderKeySource>();
  for (const provider of AIDER_PROVIDERS) {
    if (env[provider.envKey]?.trim()) sourceByProvider.set(provider.id, "env");
  }
  for (const provider of AIDER_PROVIDERS) {
    if (!sourceByProvider.has(provider.id) && envFileNames.has(provider.envKey)) sourceByProvider.set(provider.id, "env-file");
  }
  for (const provider of confProviders) {
    if (!sourceByProvider.has(provider)) sourceByProvider.set(provider, "config");
  }
  const detectedProviders = [...sourceByProvider.keys()];

  const inlineArgs = (input.extraArgs ?? []).some(arg => /^--(api-key|set-env|openai-api-key|anthropic-api-key)$/.test(arg));
  if (inlineArgs && detectedProviders.length === 0) {
    detectedProviders.push("inline-args");
    sourceByProvider.set("inline-args", "inline-args");
  }

  const resolved = providerForModel(input.model);
  if (resolved?.id === "local") {
    return {
      configured: true,
      model: input.model,
      modelSource: input.modelSource,
      provider: "local",
      providerEnvKey: "",
      detectedProviders,
      missingKeys: [],
      keySource: "local-endpoint",
      interactiveRisk: false,
      message: `模型 ${input.model} 使用本地推理端点，不需要托管方 API key。`
    };
  }

  const provider = resolved?.id ?? "unknown";
  const providerEnvKey = resolved?.envKey ?? "";
  const providerKeyPresent = provider !== "unknown" && sourceByProvider.has(provider);
  const anyKeyPresent = detectedProviders.length > 0;
  const modelKnown = Boolean(input.model);
  const configured = provider === "unknown" ? modelKnown && anyKeyPresent : providerKeyPresent;
  const missingKeys = providerEnvKey && !providerKeyPresent ? [providerEnvKey] : [];
  const keySource: AiderKeySource = provider !== "unknown"
    ? (sourceByProvider.get(provider) ?? "none")
    : (sourceByProvider.get("inline-args") ?? [...sourceByProvider.values()][0] ?? "none");

  const message = (() => {
    if (!modelKnown) {
      return "未解析到 aider 使用的模型：Route 未填写、AIDER_MODEL 未设置，配置文件里也没有 model。无模型时 aider 会进入交互式模型选择/OpenRouter OAuth，无人值守会挂住。";
    }
    if (configured) {
      return `模型 ${input.model} 的凭据已在 ${keySource === "env" ? "环境变量" : keySource === "env-file" ? ".env 文件" : keySource === "config" ? ".aider.conf.yml" : "额外参数"} 中检测到；aider 没有登录态，能否真正调用由一次真实投递确认。`;
    }
    if (providerEnvKey) {
      return `模型 ${input.model} 属于 ${provider}，但没有检测到 ${providerEnvKey}（已检查环境变量、.aider.conf.yml 的 api-key 与 .env）。`;
    }
    return `无法从模型名 ${input.model} 推断提供商，也没有检测到已知的提供商 API key。请显式设置对应 API key 环境变量后重试。`;
  })();

  return {
    configured,
    model: input.model,
    modelSource: input.modelSource,
    provider,
    providerEnvKey,
    detectedProviders,
    missingKeys,
    keySource,
    // Aider only stops to ask when it has neither a model nor any key at all.
    interactiveRisk: !modelKnown || (providerKeyPresent ? false : !anyKeyPresent),
    message
  };
}

/**
 * Delivery argv. Aider reads the prompt through `--message-file`, so the message
 * body never crosses a Windows command-line length limit or any quoting layer.
 *
 * Two flags exist because `--yes-always` is what makes the run unattended:
 * - `--no-check-update`: `--check-update` (default true) can install a PyPI
 *   upgrade, and `confirm_ask()` answers yes under `--yes-always`.
 * - `--no-git` outside a repository: `setup_git()` asks "No git repo found,
 *   create one to track aider's changes?" and would run `git init` plus write
 *   `.aider*` into `.gitignore` for a directory the user never offered.
 */
export function buildAiderArgs(input: Readonly<{
  promptPath: string;
  model?: string;
  gitMode?: AiderGitMode;
  insideGitRepository?: boolean;
  extraArgs?: readonly string[];
}>): string[] {
  const args = ["--no-check-update", "--yes-always", "--no-auto-commits"];
  const model = input.model?.trim() ?? "";
  if (model) args.push("--model", model);
  const mode = input.gitMode ?? "auto";
  const disableGit = mode === "no-git" || (mode === "auto" && input.insideGitRepository !== true);
  if (disableGit) args.push("--no-git");
  args.push(...(input.extraArgs ?? []));
  // `--message-file` and its value stay last so an extra argument cannot swallow the path.
  args.push("--message-file", input.promptPath);
  return args;
}

/** `aider --version` prints `aider 0.86.2`. */
export function parseAiderVersion(output: string): string {
  const text = stripAnsi(output).trim();
  const match = /(\d+\.\d+(?:\.\d+)?(?:[.\-+][0-9A-Za-z.\-+]+)*)/.exec(text);
  return match?.[1] ?? "";
}

/**
 * Turns a native run into an actionable classification.
 *
 * Aider reports most failures as a Python traceback plus a `tool_error` line and
 * exits 1, so the message text carries more signal than the exit code.
 */
export function classifyAiderFailure(input: Readonly<{
  timedOut?: boolean;
  exitCode: number | null;
  signal?: NodeJS.Signals | null;
  stdout?: string;
  stderr?: string;
  workspaceExists?: boolean;
  spawnFailed?: string;
  credentialsConfigured?: boolean;
}>): AiderFailure | undefined {
  if (input.timedOut) {
    return {
      class: "timeout",
      message: "Aider 在超时时间内没有结束，已终止该次执行。",
      repair: "确认本轮没有卡在交互确认上（本端已加 --yes-always），必要时提高 AIDER_CLI_TIMEOUT_MS 或缩小任务范围。"
    };
  }
  if (input.spawnFailed) {
    return {
      class: "not-installed",
      message: `无法启动 aider：${input.spawnFailed}`,
      repair: `执行 ${AIDER_INSTALL_COMMANDS.recommended} 后再执行 ${AIDER_INSTALL_COMMANDS.recommendedStep2}，或在 Route 里填写 aider 可执行文件的完整路径。`
    };
  }
  const detail = stripAnsi(`${input.stderr ?? ""}`).trim() || stripAnsi(`${input.stdout ?? ""}`).trim();
  const lowered = detail.toLowerCase();
  if (input.exitCode === 0) return undefined;

  if (/no module named '?aider|不是内部或外部命令|command not found|enoent|no such file or directory|cannot find the file/.test(lowered)) {
    return {
      class: "not-installed",
      message: "找不到 aider 可执行入口。",
      repair: `按 ${AIDER_INSTALL_DOC_URL} 安装（推荐 ${AIDER_INSTALL_COMMANDS.recommended} 后运行 ${AIDER_INSTALL_COMMANDS.recommendedStep2}），或在 Route 里填写 aider 的完整路径。`
    };
  }
  if (input.workspaceExists === false) {
    return {
      class: "workspace",
      message: "Aider 工作目录不存在。",
      repair: "在 Route 里重新选择存在的项目目录；工作目录决定 aider 能读写的文件范围。"
    };
  }
  if (/unrecognized arguments|invalid choice|error: argument|the following arguments are required/.test(lowered)) {
    return {
      class: "args",
      message: "Aider 不接受本次命令行参数。",
      repair: "检查 Route 的额外参数（JSON 字符串数组）与本机 aider 版本；旧版本可能还没有 --yes-always/--no-check-update。"
    };
  }
  if (/error loading aider model settings|model settings|\.aider\.conf\.yml|invalid yaml|yaml.*error/.test(lowered)) {
    return {
      class: "config",
      message: "Aider 的配置或模型设置无法加载。",
      repair: "检查 .aider.conf.yml 与 .aider.model.settings.yml 是否为合法 YAML；修正后重新投递。"
    };
  }
  if (/not a git repository|unable to create git repo|git.*(error|fail)|bad git config/.test(lowered)) {
    return {
      class: "git",
      message: "Aider 的 git 集成失败。",
      repair: "确认工作目录是一个可用的 git 仓库，或把 Route 的 git 模式改成「禁用 git」后重试。"
    };
  }
  if (/api key|api_key|authenticationerror|unauthorized|invalid_api_key|missing_keys|insufficient credits|\\b401\\b|\\b402\\b/.test(lowered)) {
    return {
      class: "credentials",
      message: "Aider 的模型凭据缺失或被拒绝。",
      repair: `设置对应提供商的 API key 环境变量（见 ${AIDER_KEYS_DOC_URL}），或在 .aider.conf.yml 的 api-key 中配置；然后重启 RabiRoute 让 Manager 读到新的环境变量。`
    };
  }
  if (/ratelimit|rate limit|serviceunavailable|api provider's servers are down|overloaded|badgateway/.test(lowered)) {
    return {
      class: "provider",
      message: "模型提供商限流或暂时不可用。",
      repair: "稍后用同一提示词重试；持续出现时检查账户配额或换一个模型。"
    };
  }
  if (/apiconnectionerror|connection error|connection refused|getaddrinfo|ssl|proxy|timeout|timed out without returning/.test(lowered)) {
    return {
      class: "network",
      message: "连接模型提供商的网络失败。",
      repair: "确认本机能访问对应提供商（或本地推理端点），检查代理与 API base；网络恢复后重新投递。"
    };
  }
  if (/is a directory, but --no-git|is a directory, not provided alone|message file not found/.test(lowered)) {
    return {
      class: "workspace",
      message: "Aider 无法读取本轮工作目录或提示词文件。",
      repair: "重新投递一次；若持续出现，检查 Route 的工作目录与 Rabi 数据目录权限。"
    };
  }
  if (input.signal) {
    return {
      class: "cancelled",
      message: `Aider 被信号 ${input.signal} 终止。`,
      repair: "确认取消来源后重新投递；本端不会自动重放。"
    };
  }
  return {
    class: "turn",
    message: detail.split(/\r?\n/).filter(Boolean).slice(-3).join(" ").slice(0, 700) || `Aider 以退出码 ${input.exitCode ?? "未知"} 结束。`,
    repair: "查看该次投递的 stderr 摘要与回执账本，确认模型、凭据与工作目录后重试。"
  };
}

/** Keeps the last meaningful lines of an aider run for the state preview. */
export function aiderOutputSummary(output: string, maxLength = 1200): string {
  const text = stripAnsi(output).trim();
  if (text.length <= maxLength) return text;
  return `...${text.slice(text.length - maxLength)}`;
}

/**
 * Options whose next argv element carries a secret. Receipts and status payloads
 * are logs, so the value is masked while the provider/name prefix stays readable.
 */
const AIDER_SECRET_ARG_OPTIONS = new Set(["--api-key", "--set-env", "--openai-api-key", "--anthropic-api-key"]);

export function redactAiderArgs(args: readonly string[]): string[] {
  const result: string[] = [];
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index] ?? "";
    result.push(arg);
    if (!AIDER_SECRET_ARG_OPTIONS.has(arg) || index + 1 >= args.length) continue;
    const value = args[index + 1] ?? "";
    const separator = value.indexOf("=");
    result.push(separator >= 0 ? `${value.slice(0, separator)}=***` : "***");
    index += 1;
  }
  return result;
}

/** Read-only status of an aider prompt file; used by tests and diagnostics. */
export function describeAiderPromptPath(dataDir: string, id: string): string {
  const separator = dataDir.endsWith("\\") || dataDir.endsWith("/") ? "" : `${process.platform === "win32" ? "\\" : "/"}`;
  return `${dataDir}${separator}aider-prompts${separator}${id}.md`;
}
