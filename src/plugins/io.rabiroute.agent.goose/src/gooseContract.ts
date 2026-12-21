import fs from "node:fs";
import os from "node:os";
import path from "node:path";

/**
 * Pure goose contract layer.
 *
 * Everything here reads only documented goose locations and CLI surfaces and
 * stays free of host-api imports so it can be exercised by `node --test`
 * without a Manager.
 *
 * Ownership: the goose CLI (aaif-goose/goose) owns its sessions, credentials,
 * configuration and model turns. RabiRoute only reads their on-disk/CLI
 * contract, or asks the official CLI to continue a session. Nothing here
 * writes user-level configuration, the keyring, PATH or goose's own database.
 *
 * Sources verified 2026-12-09 against:
 * - https://goose-docs.ai/docs/guides/goose-cli-commands
 * - https://goose-docs.ai/docs/guides/running-tasks
 * - https://goose-docs.ai/docs/getting-started/installation
 * - https://goose-docs.ai/docs/guides/config-files
 * - https://goose-docs.ai/docs/guides/environment-variables
 * - crates/goose/src/config/paths.rs, crates/goose/src/session/session_manager.rs,
 *   crates/goose-cli/src/cli.rs, crates/goose-cli/src/commands/session.rs
 */

/** Upstream project: goose moved to the Agentic AI Foundation (Linux Foundation). */
export const GOOSE_REPOSITORY = "https://github.com/aaif-goose/goose";
export const GOOSE_DOCS_URL = "https://goose-docs.ai/docs/quickstart";
export const GOOSE_CLI_COMMANDS_DOC_URL = "https://goose-docs.ai/docs/guides/goose-cli-commands";
export const GOOSE_INSTALL_DOC_URL = "https://goose-docs.ai/docs/getting-started/installation";
export const GOOSE_CONFIG_DOC_URL = "https://goose-docs.ai/docs/guides/config-files";
export const GOOSE_ENVIRONMENT_DOC_URL = "https://goose-docs.ai/docs/guides/environment-variables";
export const GOOSE_PROVIDERS_DOC_URL = "https://goose-docs.ai/docs/getting-started/providers";

/** Official one-liners published by the installation guide. */
export const GOOSE_UNIX_INSTALL_COMMAND = "curl -fsSL https://github.com/aaif-goose/goose/releases/download/stable/download_cli.sh | bash";
export const GOOSE_WINDOWS_INSTALL_COMMAND = 'Invoke-WebRequest -Uri "https://raw.githubusercontent.com/aaif-goose/goose/main/download_cli.ps1" -OutFile "download_cli.ps1"; .\\download_cli.ps1';
export const GOOSE_WINDOWS_PACKAGE = "Block.goose";

/** SQLite session store relative to goose's data directory (since goose 1.10.0). */
export const GOOSE_SESSION_DB_RELATIVE = path.join("sessions", "sessions.db");
export const GOOSE_SESSION_STORE_VERSION = "1.10.0";

/** Windows command lines are limited to 32767 characters; the prompt travels on stdin instead. */
export const GOOSE_MAX_INLINE_PROMPT_LENGTH = 24_000;

/** Provider credential variables documented by the providers guide. Never read, only checked for presence. */
export const GOOSE_PROVIDER_KEY_VARIABLES: Readonly<Record<string, readonly string[]>> = {
  anthropic: ["ANTHROPIC_API_KEY"],
  openai: ["OPENAI_API_KEY"],
  google: ["GOOGLE_API_KEY", "GEMINI_API_KEY"],
  gemini: ["GEMINI_API_KEY", "GOOGLE_API_KEY"],
  geminicli: [],
  openrouter: ["OPENROUTER_API_KEY"],
  groq: ["GROQ_API_KEY"],
  xai: ["XAI_API_KEY"],
  deepseek: ["DEEPSEEK_API_KEY"],
  mistral: ["MISTRAL_API_KEY"],
  azure: ["AZURE_OPENAI_API_KEY"],
  azurefoundry: ["AZURE_FOUNDRY_API_KEY"],
  bedrock: ["AWS_ACCESS_KEY_ID", "AWS_PROFILE", "AWS_SESSION_TOKEN"],
  databricks: ["DATABRICKS_TOKEN"],
  ollama: [],
  litellm: ["LITELLM_API_KEY"],
  cerebras: ["CEREBRAS_API_KEY"],
  openai_compatible: ["OPENAI_API_KEY"]
};

type Environment = Record<string, string | undefined>;

export type GoosePaths = {
  /** Root that contains `config/` and `data/`; `GOOSE_PATH_ROOT` when it is an absolute path. */
  root: string;
  configDir: string;
  dataDir: string;
  configFile: string;
  secretsFile: string;
  sessionsDb: string;
  /** True when `GOOSE_PATH_ROOT` moved the whole tree. */
  relocated: boolean;
  /** True when the reported path came from a platform default rather than an existing file. */
  sessionsDbExists: boolean;
  configFileExists: boolean;
};

function isAbsolutePath(value: string | undefined): value is string {
  const trimmed = value?.trim();
  if (!trimmed) return false;
  return path.isAbsolute(trimmed);
}

function homeDir(env: Environment): string {
  return env.USERPROFILE?.trim() || env.HOME?.trim() || os.homedir();
}

function appDataDir(env: Environment): string {
  const appData = env.APPDATA?.trim();
  return appData && path.isAbsolute(appData) ? appData : path.join(homeDir(env), "AppData", "Roaming");
}

/**
 * goose resolves its own tree through `etcetera`:
 * `GOOSE_PATH_ROOT` (absolute) → `<root>/config` + `<root>/data`;
 * otherwise the platform application directories for author `Block`, app `goose`.
 *
 * The Windows configuration file is documented as
 * `%APPDATA%\Block\goose\config\config.yaml`, which fixes the Windows shape.
 * The macOS/Linux shapes follow `crates/goose/src/config/paths.rs`; the exact
 * data directory is reported back by the scan so a mismatch is visible instead
 * of silently reported as "no sessions".
 */
export function goosePathCandidates(options: Readonly<{ env?: Environment; platform?: NodeJS.Platform; home?: string }> = {}): GoosePaths[] {
  const env = options.env ?? process.env;
  const platform = options.platform ?? process.platform;
  const candidates: GoosePaths[] = [];
  const push = (root: string, configDir: string, dataDir: string, relocated: boolean) => {
    const normalizedConfig = path.resolve(configDir);
    const normalizedData = path.resolve(dataDir);
    candidates.push({
      root: path.resolve(root),
      configDir: normalizedConfig,
      dataDir: normalizedData,
      configFile: path.join(normalizedConfig, "config.yaml"),
      secretsFile: path.join(normalizedConfig, "secrets.yaml"),
      sessionsDb: path.join(normalizedData, GOOSE_SESSION_DB_RELATIVE),
      relocated,
      sessionsDbExists: false,
      configFileExists: false
    });
  };

  if (isAbsolutePath(env.GOOSE_PATH_ROOT)) {
    const root = path.resolve(env.GOOSE_PATH_ROOT.trim());
    push(root, path.join(root, "config"), path.join(root, "data"), true);
  }

  const home = options.home ?? homeDir(env);
  if (platform === "win32") {
    const appData = appDataDir(env);
    push(path.join(appData, "Block", "goose"), path.join(appData, "Block", "goose", "config"), path.join(appData, "Block", "goose", "data"), false);
    // Compatibility candidates: some releases kept sessions directly under the app root.
    push(path.join(appData, "Block", "goose"), path.join(appData, "Block", "goose", "config"), path.join(appData, "Block", "goose"), false);
    const localAppData = env.LOCALAPPDATA?.trim();
    if (localAppData && path.isAbsolute(localAppData)) {
      push(path.join(localAppData, "Block", "goose"), path.join(localAppData, "Block", "goose", "config"), path.join(localAppData, "Block", "goose", "data"), false);
    }
  } else if (platform === "darwin") {
    const base = path.join(home, "Library", "Application Support", "Block", "goose");
    push(base, path.join(base, "config"), path.join(base, "data"), false);
    push(base, path.join(base, "config"), base, false);
  } else {
    const xdgConfig = env.XDG_CONFIG_HOME?.trim() && path.isAbsolute(env.XDG_CONFIG_HOME.trim())
      ? path.resolve(env.XDG_CONFIG_HOME.trim()) : path.join(home, ".config");
    const xdgData = env.XDG_DATA_HOME?.trim() && path.isAbsolute(env.XDG_DATA_HOME.trim())
      ? path.resolve(env.XDG_DATA_HOME.trim()) : path.join(home, ".local", "share");
    push(path.join(xdgData, "goose"), path.join(xdgConfig, "goose"), path.join(xdgData, "goose"), false);
  }
  return candidates;
}

export type FileExists = (file: string) => boolean;

function defaultIsFile(file: string): boolean {
  try {
    return fs.statSync(file).isFile();
  } catch {
    return false;
  }
}

/**
 * Picks the goose tree RabiRoute will report and read.
 *
 * An existing `sessions.db` or `config.yaml` wins; otherwise the documented
 * platform default is reported so the card can name the exact expected path
 * before goose is installed.
 */
export function resolveGoosePaths(options: Readonly<{ env?: Environment; platform?: NodeJS.Platform; home?: string; isFile?: FileExists }> = {}): GoosePaths {
  const candidates = goosePathCandidates(options);
  const isFile = options.isFile ?? defaultIsFile;
  const decorated = candidates.map(candidate => ({
    ...candidate,
    sessionsDbExists: isFile(candidate.sessionsDb),
    configFileExists: isFile(candidate.configFile)
  }));
  return decorated.find(candidate => candidate.sessionsDbExists)
    ?? decorated.find(candidate => candidate.configFileExists)
    ?? decorated[0];
}

export type GooseConfig = {
  activeProvider?: string;
  providers: Record<string, { model?: string; configured?: boolean }>;
  legacyProvider?: string;
  legacyModel?: string;
  hasExtensions: boolean;
};

/** Indentation of a YAML line; only the leading spaces matter for this shallow read. */
function yamlIndent(line: string): number {
  return line.length - line.trimStart().length;
}

function unquoteYamlScalar(value: string): string {
  const trimmed = value.trim();
  if (trimmed.length >= 2 && (trimmed.startsWith('"') && trimmed.endsWith('"') || trimmed.startsWith("'") && trimmed.endsWith("'"))) {
    return trimmed.slice(1, -1).trim();
  }
  return trimmed;
}

/**
 * Reads only the documented provider keys from `config.yaml`.
 *
 * GEMINI CLI's config is a full YAML document, but this adapter needs five
 * scalars. A shallow reader avoids a YAML dependency in a plugin package and
 * cannot be tricked into writing anything back.
 */
export function readGooseConfigYaml(text: string): GooseConfig {
  const config: GooseConfig = { providers: {}, hasExtensions: false };
  const lines = text.split(/\r?\n/);
  let section: "providers" | undefined;
  let providerName: string | undefined;
  for (const raw of lines) {
    if (!raw.trim() || raw.trimStart().startsWith("#")) continue;
    const indent = yamlIndent(raw);
    const stripped = raw.trim();
    const separator = stripped.indexOf(":");
    if (separator <= 0) continue;
    const key = unquoteYamlScalar(stripped.slice(0, separator));
    const value = unquoteYamlScalar(stripped.slice(separator + 1));
    if (indent === 0) {
      section = undefined;
      providerName = undefined;
      if (key === "extensions") { config.hasExtensions = true; continue; }
      if (key === "providers") { section = "providers"; continue; }
      if (key === "active_provider" || key === "activeProvider") { if (value) config.activeProvider = value; continue; }
      if (key === "GOOSE_PROVIDER") { if (value) config.legacyProvider = value; continue; }
      if (key === "GOOSE_MODEL") { if (value) config.legacyModel = value; continue; }
      continue;
    }
    if (section !== "providers") continue;
    if (indent <= 2) {
      providerName = key;
      if (providerName && !config.providers[providerName]) config.providers[providerName] = {};
      continue;
    }
    if (!providerName) continue;
    const entry = config.providers[providerName]!;
    if (key === "model" && value) entry.model = value;
    else if (key === "configured") entry.configured = value.toLowerCase() === "true";
  }
  return config;
}

export type GooseConfigFile = {
  path: string;
  exists: boolean;
  readable: boolean;
  config?: GooseConfig;
};

export function readGooseConfigFile(file: string, isFile: FileExists = defaultIsFile): GooseConfigFile {
  if (!isFile(file)) return { path: file, exists: false, readable: false };
  try {
    const text = fs.readFileSync(file, "utf8");
    return { path: file, exists: true, readable: true, config: readGooseConfigYaml(text) };
  } catch {
    return { path: file, exists: true, readable: false };
  }
}

export type GooseAuthMethod = "config" | "environment" | "none";

export type GooseAuthState = {
  required: true;
  /** True when a provider and model are both known, or a provider key variable is present. */
  configured: boolean;
  /** Provider name only; never a credential value. */
  provider?: string;
  model?: string;
  method: GooseAuthMethod;
  loginCommand: string;
  loginUrl: string;
  message: string;
  /** Read-only facts that explain the verdict; never contains secret values. */
  details: string[];
};

function providerKeyVariables(provider: string | undefined): readonly string[] {
  if (!provider) return [];
  return GOOSE_PROVIDER_KEY_VARIABLES[provider.trim().toLowerCase()] ?? [];
}

/**
 * Decides whether a headless `goose run` has a usable provider configuration.
 *
 * goose stores the provider in `config.yaml` (`active_provider` + `providers`)
 * and still accepts `GOOSE_PROVIDER` / `GOOSE_MODEL` for that process. Model
 * credentials live in the OS keyring, `secrets.yaml`, or provider-specific
 * environment variables; only the presence of an environment variable is
 * reported here, never its value.
 */
export function readGooseAuthState(input: Readonly<{
  env?: Environment;
  config?: GooseConfigFile;
  keyringDisabled?: boolean;
}> = {}): GooseAuthState {
  const env = input.env ?? process.env;
  const configFile = input.config;
  const config = configFile?.config;
  const details: string[] = [];
  const loginCommand = "goose configure";

  const envProvider = env.GOOSE_PROVIDER?.trim();
  const envModel = env.GOOSE_MODEL?.trim();
  const activeProvider = envProvider || config?.activeProvider || config?.legacyProvider;
  const configuredEntry = activeProvider ? config?.providers[activeProvider] : undefined;
  const model = envModel || configuredEntry?.model || config?.legacyModel;
  const keyVariables = providerKeyVariables(activeProvider);
  const presentKeys = keyVariables.filter(name => Boolean(env[name]?.trim()));
  const providerExplicitlyConfigured = configuredEntry?.configured === true;

  if (!activeProvider) {
    details.push(configFile?.exists
      ? `配置文件存在（${configFile.readable ? "可读" : "不可读"}），但没有 active_provider。`
      : "没有找到 goose 配置文件。");
    details.push("未设置 GOOSE_PROVIDER 环境变量。");
    return {
      required: true,
      configured: false,
      method: "none",
      loginCommand,
      loginUrl: GOOSE_PROVIDERS_DOC_URL,
      message: "goose 还没有配置模型提供方。运行 goose configure 选择 provider 与 model。",
      details
    };
  }

  details.push(envProvider ? "provider 来自环境变量 GOOSE_PROVIDER。" : `provider 来自 config.yaml 的 active_provider：${activeProvider}。`);
  if (model) details.push(`model：${model}。`);
  if (presentKeys.length) details.push(`已发现凭据环境变量：${presentKeys.join("、")}（只检查是否存在）。`);
  if (providerExplicitlyConfigured) details.push("config.yaml 把该 provider 标记为 configured: true。");
  if (input.keyringDisabled) details.push("GOOSE_DISABLE_KEYRING 已设置：不会读取系统钥匙串。");

  const hasCredentialSignal = presentKeys.length > 0 || providerExplicitlyConfigured || Boolean(model);
  const configured = Boolean(model || providerExplicitlyConfigured || presentKeys.length);
  if (!configured) {
    details.push("没有读到 model，也没有 provider 凭据环境变量或 configured 标记。");
    return {
      required: true,
      configured: false,
      provider: activeProvider,
      method: "config",
      loginCommand,
      loginUrl: GOOSE_PROVIDERS_DOC_URL,
      message: `已选择 provider ${activeProvider}，但没有读到 model 或凭据。运行 goose configure 补全。`,
      details
    };
  }

  const method: GooseAuthMethod = envProvider || envModel ? "environment" : "config";
  details.push(hasCredentialSignal
    ? "凭据可能来自系统钥匙串、secrets.yaml 或 provider 环境变量；Rabi 不读取凭据值。"
    : "只确认了 provider/model 配置，未确认凭据。");
  return {
    required: true,
    configured: true,
    provider: activeProvider,
    ...(model ? { model } : {}),
    method,
    loginCommand,
    loginUrl: GOOSE_PROVIDERS_DOC_URL,
    message: model
      ? `已配置 provider ${activeProvider}，model ${model}。`
      : `已配置 provider ${activeProvider}。`,
    details
  };
}

export type GooseLaunch = { kind: "file"; command: string } | { kind: "command"; command: string };

export type LaunchProbeOptions = Readonly<{
  env?: Environment;
  platform?: NodeJS.Platform;
  isFile?: FileExists;
  configuredBin?: string;
}>;

/** Candidate executable paths published by the installers, newest layout first. */
export function gooseExecutableCandidates(options: Readonly<{ env?: Environment; platform?: NodeJS.Platform }> = {}): string[] {
  const env = options.env ?? process.env;
  const platform = options.platform ?? process.platform;
  const home = homeDir(env);
  if (platform === "win32") {
    const candidates = [
      path.join(home, ".local", "bin", "goose.exe"),
      path.join(home, ".local", "bin", "goose.cmd"),
      path.join(home, ".local", "bin", "goose.bat")
    ];
    const localAppData = env.LOCALAPPDATA?.trim();
    if (localAppData && path.isAbsolute(localAppData)) {
      candidates.push(path.join(localAppData, "Programs", "goose", "goose.exe"));
      candidates.push(path.join(localAppData, "Block", "goose", "goose.exe"));
    }
    const appData = env.APPDATA?.trim();
    if (appData && path.isAbsolute(appData)) candidates.push(path.join(appData, "npm", "goose.cmd"));
    return candidates;
  }
  return [
    path.join(home, ".local", "bin", "goose"),
    "/usr/local/bin/goose",
    "/opt/homebrew/bin/goose",
    "/usr/bin/goose"
  ];
}

function* pathExecutables(options: LaunchProbeOptions): Generator<string> {
  const env = options.env ?? process.env;
  const platform = options.platform ?? process.platform;
  const pathValue = Object.entries(env).find(([key]) => key.toLowerCase() === "path")?.[1] ?? "";
  const names = platform === "win32" ? ["goose.exe", "goose.cmd", "goose.bat", "goose"] : ["goose"];
  for (const entry of pathValue.split(platform === "win32" ? ";" : ":")) {
    const directory = entry.trim().replace(/^"(.*)"$/, "$1");
    if (!directory || !path.isAbsolute(directory)) continue;
    for (const name of names) {
      yield path.join(directory, name);
    }
  }
}

/** Finds `goose` on the configured PATH without spawning it (Windows searches PATHEXT names). */
export function findGooseOnPath(options: LaunchProbeOptions = {}): string | undefined {
  const isFile = options.isFile ?? defaultIsFile;
  for (const candidate of pathExecutables(options)) if (isFile(candidate)) return candidate;
  return undefined;
}

export function gooseLaunchCandidates(options: LaunchProbeOptions) {
  const env = options.env ?? process.env;
  const configured = options.configuredBin?.trim() || env.RABIROUTE_GOOSE_BIN?.trim() || env.GOOSE_BIN?.trim() || undefined;
  return configured
    ? { configured, candidates: [configured] }
    : { configured, candidates: [...new Set([...gooseExecutableCandidates(options), ...pathExecutables(options)])] };
}

/**
 * Resolves how to start goose.
 *
 * Preference order: explicit Route/`RABIROUTE_GOOSE_BIN` value, the installer's
 * default directory, another documented install location, then `goose` on PATH.
 * An explicit value is honoured even when it does not exist so the failure names
 * the configured path instead of silently running a different binary.
 */
export function resolveGooseLaunch(options: LaunchProbeOptions = {}): GooseLaunch {
  const { configured, candidates } = gooseLaunchCandidates(options);
  const command = configured ?? candidates.find(options.isFile ?? defaultIsFile);
  return command ? { kind: "file", command } : { kind: "command", command: "goose" };
}

export function isGooseCliInstalled(options: LaunchProbeOptions = {}): boolean {
  const { candidates } = gooseLaunchCandidates(options);
  return candidates.some(options.isFile ?? defaultIsFile);
}

/** `goose --version` prints `<something> <version>`; only the version is used. */
export function parseGooseVersion(stdout: string): string | undefined {
  const match = /(\d+\.\d+\.\d+)(?:[-+][0-9A-Za-z.-]+)?/.exec(stdout);
  return match?.[1];
}

export type GooseRunPlan = { args: string[]; mode: "resume" | "create" };

export type GooseArgInput = Readonly<{
  /** Resume this existing session ID. Sent together with `--resume`. */
  sessionId?: string;
  /** Create the session with this name when no ID is bound yet. */
  name?: string;
  provider?: string;
  model?: string;
  outputFormat?: string;
}>;

/**
 * Builds the headless invocation.
 *
 * Verified CLI contract (crates/goose-cli/src/cli.rs):
 * - `goose run` accepts `-n/--name`, `--session-id` and `--path`, mutually exclusive;
 * - `--session-id` must be combined with `--resume` ("Cannot use --session-id without --resume");
 * - the prompt arrives on stdin via `-i -`, so no message text enters argv;
 * - `--output-format json` returns one `{ messages, metadata }` object.
 */
export function buildGooseRunArgs(input: GooseArgInput): GooseRunPlan {
  const sessionId = input.sessionId?.trim();
  const name = input.name?.trim();
  if (sessionId && name) throw new Error("goose run 的 --session-id 与 -n 互斥；只能指定其中一个。");
  const args: string[] = ["run"];
  if (sessionId) args.push("--resume", "--session-id", sessionId);
  else args.push("-n", name || "Rabi Session");
  const provider = input.provider?.trim();
  const model = input.model?.trim();
  if (provider) args.push("--provider", provider);
  if (model) args.push("--model", model);
  args.push("-i", "-", "--output-format", input.outputFormat?.trim() || "json");
  return { args, mode: sessionId ? "resume" : "create" };
}

/** goose session IDs are opaque but must stay argv-safe; names are matched by the CLI. */
export function assertSafeGooseSessionId(value: string): string {
  const trimmed = value.trim();
  if (!trimmed) throw new Error("请先选择要投递的 goose 会话。");
  if (trimmed.length > 200 || !/^[A-Za-z0-9._:-]+$/.test(trimmed)) {
    throw new Error("goose 会话 ID 只能包含字母、数字、点、下划线、冒号和连字符。");
  }
  return trimmed;
}

export function assertSafeGooseSessionName(value: string): string {
  const collapsed = value.trim();
  if (!collapsed) return "Rabi Session";
  if (/[\u0000-\u001f\u007f]/.test(collapsed)) throw new Error("goose 会话名称不能包含控制字符或换行。");
  const normalized = collapsed.replace(/\s+/g, " ");
  if (normalized.length > 120) throw new Error("goose 会话名称最多 120 个字符。");
  return normalized;
}

/** `--provider` / `--model` values come from the card and must not reach a shell unescaped. */
export function assertSafeGooseOptionValue(label: string, value: string): string {
  const trimmed = value.trim();
  if (!trimmed) return "";
  if (trimmed.length > 200 || !/^[A-Za-z0-9._:/@-]+$/.test(trimmed)) {
    throw new Error(`goose 的 ${label} 只能包含字母、数字、点、下划线、斜杠、冒号、@ 和连字符。`);
  }
  return trimmed;
}

export function isWindowsCommandScript(command: string, platform: NodeJS.Platform = process.platform): boolean {
  if (platform !== "win32") return false;
  const extension = path.extname(command).toLowerCase();
  return extension === ".cmd" || extension === ".bat";
}

export type GooseSessionRow = {
  id: string;
  name: string;
  workingDir?: string;
  updatedAt?: string;
  userNamed: boolean;
  /** Which read produced this row; the CLI surface is authoritative, SQLite is the fallback. */
  source: "cli" | "sqlite";
};

function firstString(record: Record<string, unknown>, keys: readonly string[]): string | undefined {
  for (const key of keys) {
    const value = record[key];
    if (typeof value === "string" && value.trim()) return value.trim();
  }
  return undefined;
}

function timestampOf(value: unknown): string | undefined {
  if (typeof value === "string" && value.trim()) {
    const trimmed = value.trim();
    // goose writes `CURRENT_TIMESTAMP` text (UTC, no suffix) for some columns;
    // parsing that as local time would shift every recorded session.
    const sqliteUtc = /^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}:\d{2})(?:\.(\d{1,9}))?$/.exec(trimmed);
    if (sqliteUtc) {
      const parsed = new Date(`${sqliteUtc[1]}T${sqliteUtc[2]}.${(sqliteUtc[3] ?? "000").padEnd(3, "0").slice(0, 3)}Z`);
      return Number.isNaN(parsed.getTime()) ? trimmed : parsed.toISOString();
    }
    const parsed = new Date(trimmed);
    if (!Number.isNaN(parsed.getTime())) return parsed.toISOString();
    return trimmed;
  }
  if (typeof value === "number" && Number.isFinite(value) && value > 0) {
    const millis = value > 1_000_000_000_000 ? value : value * 1000;
    const parsed = new Date(millis);
    if (!Number.isNaN(parsed.getTime())) return parsed.toISOString();
  }
  return undefined;
}

/**
 * Parses `goose session list --format json` (`Session[]` serialized by serde).
 *
 * Unreadable rows are dropped and counted; nothing is invented from a text row.
 */
export function parseGooseSessionListJson(stdout: string): { rows: GooseSessionRow[]; dropped: number } {
  const text = stdout.trim();
  if (!text) return { rows: [], dropped: 0 };
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw new Error("goose 会话列表不是可解析的 JSON。");
  }
  if (!Array.isArray(value)) throw new Error("goose 会话列表格式不是数组。");
  const rows: GooseSessionRow[] = [];
  let dropped = 0;
  for (const item of value) {
    if (!item || typeof item !== "object" || Array.isArray(item)) { dropped += 1; continue; }
    const record = item as Record<string, unknown>;
    const id = firstString(record, ["id", "session_id", "sessionId"]);
    if (!id) { dropped += 1; continue; }
    const name = firstString(record, ["name", "session_name", "sessionName", "user_set_name"]) ?? id;
    const workingDir = firstString(record, ["working_dir", "workingDir", "cwd"]);
    const updatedAt = timestampOf(record.last_message_at)
      ?? timestampOf(record.updated_at)
      ?? timestampOf(record.updatedAt)
      ?? timestampOf(record.created_at);
    rows.push({
      id,
      name,
      ...(workingDir ? { workingDir } : {}),
      ...(updatedAt ? { updatedAt } : {}),
      userNamed: record.user_set_name === true || typeof record.user_set_name === "string",
      source: "cli"
    });
  }
  return { rows, dropped };
}

export type GooseRunOutput = {
  /** Last assistant-visible text, when the CLI returned the documented JSON object. */
  responseText?: string;
  /** `metadata.status` as reported by the CLI (for example `completed`). */
  status?: string;
  totalTokens?: number;
  costUsd?: number;
  /** Raw stdout retained for diagnostics when it was not the documented JSON object. */
  unparsedText?: string;
};

function contentToText(content: unknown): string {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    const parts: string[] = [];
    for (const part of content) {
      if (typeof part === "string") parts.push(part);
      else if (part && typeof part === "object") {
        const text = (part as { text?: unknown }).text;
        if (typeof text === "string") parts.push(text);
      }
    }
    return parts.join("\n");
  }
  if (content && typeof content === "object") {
    const text = (content as { text?: unknown }).text;
    if (typeof text === "string") return text;
  }
  return "";
}

/**
 * Parses `goose run --output-format json`.
 *
 * Shape read from crates/goose-cli/src/session/mod.rs (`JsonOutput { messages, metadata }`).
 * Diagnostics may precede the object on stdout, so the last balanced object is tried as well.
 */
export function parseGooseRunOutput(stdout: string): GooseRunOutput {
  const text = stdout.trim();
  if (!text) return {};
  const attempt = (candidate: string): GooseRunOutput | undefined => {
    try {
      const parsed = JSON.parse(candidate) as unknown;
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return undefined;
      const record = parsed as Record<string, unknown>;
      const messages = Array.isArray(record.messages) ? record.messages : undefined;
      const metadata = record.metadata && typeof record.metadata === "object" && !Array.isArray(record.metadata)
        ? record.metadata as Record<string, unknown> : undefined;
      let responseText: string | undefined;
      if (messages) {
        for (let index = messages.length - 1; index >= 0; index -= 1) {
          const message = messages[index];
          if (!message || typeof message !== "object") continue;
          const entry = message as Record<string, unknown>;
          const role = typeof entry.role === "string" ? entry.role.toLowerCase() : "";
          if (role && role !== "assistant") continue;
          const candidateText = contentToText(entry.content).trim();
          if (candidateText) { responseText = candidateText; break; }
        }
      }
      const status = metadata && typeof metadata.status === "string" ? metadata.status : undefined;
      const totalTokens = metadata && typeof metadata.total_tokens === "number" ? metadata.total_tokens : undefined;
      const costUsd = metadata && typeof metadata.cost_usd === "number" ? metadata.cost_usd : undefined;
      return {
        ...(responseText ? { responseText } : {}),
        ...(status ? { status } : {}),
        ...(totalTokens === undefined ? {} : { totalTokens }),
        ...(costUsd === undefined ? {} : { costUsd })
      };
    } catch {
      return undefined;
    }
  };
  const whole = attempt(text);
  if (whole) return whole;
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start >= 0 && end > start) {
    const embedded = attempt(text.slice(start, end + 1));
    if (embedded) return embedded;
  }
  return { unparsedText: text };
}

export type GooseFailureClass =
  | "not-installed"
  | "auth"
  | "config"
  | "session"
  | "workspace"
  | "timeout"
  | "input"
  | "turn"
  | "result";

export type GooseFailure = { class: GooseFailureClass; message: string; repair: string };

/**
 * Turns a native run into an actionable classification.
 *
 * Every branch matches text the CLI itself prints or an exit condition this
 * adapter caused (timeout, empty prompt). Nothing is inferred from a bare exit
 * code alone, because goose reports model/provider failures inside stderr text.
 */
export function classifyGooseFailure(input: Readonly<{
  exitCode: number | null;
  signal?: NodeJS.Signals | null;
  stderr?: string;
  stdout?: string;
  timedOut?: boolean;
  status?: string;
}>): GooseFailure | undefined {
  if (input.timedOut) {
    return {
      class: "timeout",
      message: "goose 在超时时间内没有结束，已终止本次进程。",
      repair: "确认该会话没有卡在等待交互式确认；必要时提高超时时间，或在 goose 配置里调整 GOOSE_MODE。"
    };
  }
  const stderr = (input.stderr ?? "").trim();
  const stdout = (input.stdout ?? "").trim();
  const lowered = `${stderr}\n${stdout}`.toLowerCase();
  const detail = firstLines(stderr) || firstLines(stdout);

  if (input.signal && input.exitCode === null) {
    return { class: "turn", message: `goose 被信号 ${input.signal} 终止。`, repair: "确认终止来源后重新投递。" };
  }
  const statusFailed = typeof input.status === "string" && /fail|error|cancel/i.test(input.status);
  const statusSucceeded = typeof input.status === "string" && /success|completed|finish|done/i.test(input.status);
  if (input.exitCode === 0 && !statusFailed) return undefined;

  if (/no session found|session not found|no session found to resume|unknown session/.test(lowered)) {
    return {
      class: "session",
      message: "goose 找不到该会话。",
      repair: "刷新扫描后重新选择会话；会话可能已被 goose session remove 删除。"
    };
  }
  if (/cannot use --session-id without --resume|invalid identifier/.test(lowered)) {
    return { class: "input", message: `goose 拒绝了本次参数：${detail}`, repair: "这是适配器的参数构造问题，请记录 issue 并附上该次状态文件。" };
  }
  if (/enoent|not recognized as an internal or external command|无法将.*识别为|no such file or directory/.test(lowered)) {
    return {
      class: "not-installed",
      message: "找不到 goose 可执行文件。",
      repair: `安装 goose CLI（Windows：${GOOSE_WINDOWS_INSTALL_COMMAND}），或在卡片里填写 goose 的完整路径。`
    };
  }
  if (/no provider|provider.*not (configured|set)|api key|api_key|authentication|unauthori[sz]ed|\b401\b|credential/.test(lowered)) {
    return {
      class: "auth",
      message: "goose 没有可用的模型凭据。",
      repair: "运行 goose configure 选择 provider 与 model，或在运行 Rabi 的环境里设置对应的 provider 凭据变量。"
    };
  }
  if (/fail(ed)? to (parse|load).*config|config.*(invalid|parse|yaml)|permission denied.*config/.test(lowered)) {
    return {
      class: "config",
      message: "goose 无法加载配置。",
      repair: `检查 ${GOOSE_CONFIG_DOC_URL} 描述的 config.yaml 是否为合法 YAML。`
    };
  }
  if (/no such file or directory.*(dir|cwd)|cannot (change|open).*(directory|dir)|working dir/.test(lowered)) {
    return {
      class: "workspace",
      message: "goose 无法进入该工作目录。",
      repair: "确认工作目录仍存在，然后在设置里重新选择项目目录。"
    };
  }
  if (input.exitCode === 0) {
    if (statusSucceeded || !statusFailed) return undefined;
    return {
      class: "result",
      message: `goose 报告的运行状态是 ${input.status}。`,
      repair: "查看该次投递的 stdout 预览与 goose 日志；模型侧失败通常需要在 goose 里重试或切换 provider。"
    };
  }
  return {
    class: "turn",
    message: detail || `goose 以退出码 ${input.exitCode ?? "未知"} 结束。`,
    repair: "查看该次投递的状态文件与 goose 日志，确认 provider、目录与会话后重试。"
  };
}

function firstLines(value: string, count = 4): string {
  return value.split(/\r?\n/).map(line => line.trim()).filter(Boolean).slice(0, count).join(" ");
}

/** The single actionable sentence a card or Manager can show for a failure. */
export function gooseActionableError(error: unknown): string {
  if (error instanceof Error && error.message.trim()) return error.message.trim();
  return String(error);
}

export function gooseInstallCommand(platform: NodeJS.Platform = process.platform): string {
  return platform === "win32" ? GOOSE_WINDOWS_INSTALL_COMMAND : GOOSE_UNIX_INSTALL_COMMAND;
}

/** First `goose info` line that names the session store, used only as a cross-check. */
export function parseGooseInfoSessionPath(stdout: string): string | undefined {
  for (const line of stdout.split(/\r?\n/)) {
    const match = /(?:session|sessions)\s*(?:db|database|file|path)?\s*[:=]\s*(.+)$/i.exec(line.trim());
    const candidate = match?.[1]?.trim();
    if (candidate && /sessions\.db$/i.test(candidate)) return candidate;
  }
  return undefined;
}
