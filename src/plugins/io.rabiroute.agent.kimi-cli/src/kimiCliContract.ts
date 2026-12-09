import fs from "node:fs";
import os from "node:os";
import path from "node:path";

/**
 * Pure Kimi Code CLI contract layer.
 *
 * Everything here reads only documented Kimi Code locations and stays free of
 * host-api imports so it can be exercised by `node --test` without a Manager.
 *
 * Ownership: the Kimi Code CLI process owns its sessions, credentials and
 * configuration. RabiRoute only reads their on-disk contract, or asks the
 * official CLI to start/resume a session. Nothing here writes user-level
 * configuration.
 *
 * Upstream identity (verified 2026-12): the maintained product is **Kimi Code
 * CLI** (`MoonshotAI/kimi-code`, npm `@moonshot-ai/kimi-code`, binary `kimi`).
 * The older Python `MoonshotAI/kimi-cli` repository is archived and is only
 * reached through `kimi migrate`; this package never reads its `~/.kimi` data.
 */

export const KIMI_CODE_PACKAGE = "@moonshot-ai/kimi-code";
export const KIMI_CODE_NODE_ENGINE = ">=22.19.0";
export const KIMI_CODE_INSTALL_COMMAND = `npm install -g ${KIMI_CODE_PACKAGE}`;
export const KIMI_CODE_INSTALL_SCRIPT_PS1 = "irm https://code.kimi.com/kimi-code/install.ps1 | iex";
export const KIMI_CODE_INSTALL_SCRIPT_SH = "curl -fsSL https://code.kimi.com/kimi-code/install.sh | bash";
export const KIMI_CODE_DOC_URL = "https://github.com/MoonshotAI/kimi-code#readme";
export const KIMI_CODE_COMMAND_DOC_URL = "https://moonshotai.github.io/kimi-code/zh/reference/kimi-command";
export const KIMI_CODE_SESSION_DOC_URL = "https://moonshotai.github.io/kimi-code/zh/guides/sessions";
export const KIMI_CODE_DATA_DOC_URL = "https://moonshotai.github.io/kimi-code/zh/configuration/data-locations";
export const KIMI_CODE_WEB_DOC_URL = "https://moonshotai.github.io/kimi-code/zh/guides/web";
export const KIMI_CODE_LOGIN_HINT = "在终端运行 kimi login 完成设备码登录，或在 Kimi Code CLI 里输入 /login。";

/** `-p` output formats published by the CLI. Only `--prompt` accepts this flag. */
export const KIMI_CODE_OUTPUT_FORMATS = ["text", "stream-json"] as const;

/** Exit codes published by the CLI reference. */
export const KIMI_CODE_EXIT_CODES = {
  SUCCESS: 0,
  FAILURE: 1,
  SESSION_OCCUPIED: 4
} as const;

/** Entries Kimi Code keeps directly under `$KIMI_CODE_HOME`. */
export const KIMI_CODE_DATA_ENTRIES = [
  "config.toml",
  "tui.toml",
  "mcp.json",
  "AGENTS.md",
  "skills",
  "plugins",
  "session_index.jsonl",
  "database",
  "credentials",
  "sessions",
  "worktrees",
  "locks",
  "bin",
  "logs",
  "updates",
  "user-history",
  "region"
] as const;

/** Directories plus the one index file a session scan needs. Never written by RabiRoute. */
export const KIMI_CODE_SESSION_SOURCES = ["sessions", "session_index.jsonl", "credentials", "config.toml"] as const;

/** Windows command lines are limited to 32767 characters; stay well below it. */
export const MAX_INLINE_PROMPT_LENGTH = 2000;

export type Environment = Record<string, string | undefined>;

export type KimiAuthMethod = "managed-oauth" | "config-api-key" | "env-api-key" | "external-provider" | "none";

export type KimiAuthState = {
  required: boolean;
  loggedIn: boolean;
  method: KimiAuthMethod;
  loginUrl?: string;
  message: string;
  /** Read-only facts that explain the verdict; never contains secret values. */
  details: string[];
  /** A new session needs a configured default model; `-m` can supply one per delivery. */
  hasDefaultModel: boolean;
  defaultModel?: string;
};

export type KimiSessionCandidate = {
  /** Full Kimi Code session ID; the only value `--session` accepts as an identity. */
  id: string;
  name: string;
  projectPath?: string;
  /** Kimi Code bucket under `sessions/`; `wd_…` implicit workspace or `wm_…` explicit project. */
  workspaceId?: string;
  updatedAt?: string;
  archived?: boolean;
  /** Kimi Code derives the title from the first prompt; a user edit is not detectable. */
  userNamed: boolean;
};

export type KimiProjectCandidate = {
  label: string;
  path: string;
  exists: boolean;
  sessionCount: number;
};

export type KimiDiscovery = {
  kimiHome: string;
  kimiHomeExists: boolean;
  dataEntries: string[];
  projects: KimiProjectCandidate[];
  sessions: KimiSessionCandidate[];
  warnings: string[];
};

export type KimiSessionState = "bound" | "absent" | "invalid";

/**
 * `$KIMI_CODE_HOME` moves the whole data root; without it the CLI uses
 * `~/.kimi-code`. There is no separate environment override for the sessions
 * directory, so callers may only inject a different home for tests.
 */
export function resolveKimiHome(env: Environment = process.env, home: string = os.homedir()): string {
  const configured = env.KIMI_CODE_HOME?.trim();
  return configured ? path.resolve(configured) : path.join(home, ".kimi-code");
}

/**
 * The official install script puts the binary in
 * `$KIMI_INSTALL_DIR/bin/kimi.exe` (default `%USERPROFILE%\.kimi-code`).
 * That default equals the data root, so the two paths are usually identical.
 */
export function resolveKimiInstallDir(env: Environment = process.env, home: string = os.homedir()): string {
  const configured = env.KIMI_INSTALL_DIR?.trim();
  return configured ? path.resolve(configured) : resolveKimiHome(env, home);
}

/** Kimi Code compares working directories after resolving platform path aliases. */
export function normalizeProjectPath(value: string | undefined): string {
  const trimmed = value?.trim();
  if (!trimmed) return "";
  const resolved = path.resolve(trimmed).replace(/\\/g, "/").replace(/\/+$/, "");
  return process.platform === "win32" ? resolved.toLowerCase() : resolved;
}

export function sameDir(left: string | undefined, right: string | undefined): boolean {
  const normalizedLeft = normalizeProjectPath(left);
  const normalizedRight = normalizeProjectPath(right);
  return Boolean(normalizedLeft) && normalizedLeft === normalizedRight;
}

function safeReadText(filePath: string): string | undefined {
  try {
    return fs.readFileSync(filePath, "utf8");
  } catch {
    return undefined;
  }
}

function safeReadJson<T>(filePath: string): T | undefined {
  const text = safeReadText(filePath);
  if (text === undefined || !text.trim()) return undefined;
  try {
    return JSON.parse(text) as T;
  } catch {
    return undefined;
  }
}

function listDirectory(directory: string): fs.Dirent[] {
  try {
    return fs.readdirSync(directory, { withFileTypes: true });
  } catch {
    return [];
  }
}

function statMs(target: string): number | undefined {
  try {
    return fs.statSync(target).mtimeMs;
  } catch {
    return undefined;
  }
}

/** Entries Kimi Code actually created under the data root, for installation evidence. */
export function detectKimiDataEntries(kimiHome: string): string[] {
  const present: string[] = [];
  for (const name of KIMI_CODE_DATA_ENTRIES) {
    try {
      fs.statSync(path.join(kimiHome, name));
      present.push(name);
    } catch {
      // absent
    }
  }
  return present;
}

/**
 * Minimal read-only view of `config.toml`.
 *
 * Kimi Code requires provider credentials inside this file (`[providers.<name>.env]`);
 * `KIMI_API_KEY` alone in the shell is deliberately ignored by the CLI. The
 * parser only extracts what the card needs to explain auth, and never echoes a
 * secret value.
 */
export type KimiConfigFacts = {
  exists: boolean;
  defaultModel?: string;
  providers: Array<{ id: string; hasInlineKey: boolean; apiKeyEnv?: string }>;
  hasPlanDefault: boolean;
};

export function readKimiConfigFacts(kimiHome: string): KimiConfigFacts {
  const filePath = path.join(kimiHome, "config.toml");
  const text = safeReadText(filePath);
  if (text === undefined) return { exists: false, providers: [], hasPlanDefault: false };
  const providers = new Map<string, { id: string; hasInlineKey: boolean; apiKeyEnv?: string }>();
  let defaultModel: string | undefined;
  let currentProvider: { id: string; hasInlineKey: boolean; apiKeyEnv?: string } | undefined;
  let hasPlanDefault = false;
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const section = /^\[(.+)\]$/.exec(line);
    if (section) {
      const name = section[1]!.trim();
      const provider = /^providers\.([A-Za-z0-9_-]+)$/.exec(name);
      if (provider) {
        const id = provider[1]!;
        currentProvider = providers.get(id) ?? { id, hasInlineKey: false };
        providers.set(id, currentProvider);
      } else {
        currentProvider = undefined;
        if (/^plan$/i.test(name) || name.startsWith("plan.")) hasPlanDefault = true;
      }
      continue;
    }
    const assignment = /^([A-Za-z0-9_-]+)\s*=\s*(.+)$/.exec(line);
    if (!assignment) continue;
    const key = assignment[1]!;
    const rawValue = assignment[2]!.trim();
    const stringValue = /^["'](.*)["']$/.exec(rawValue)?.[1]?.trim();
    if (!currentProvider) {
      if (key === "default_model" && stringValue) defaultModel = stringValue;
      continue;
    }
    if (key === "api_key" && rawValue.replace(/["']/g, "").trim()) currentProvider.hasInlineKey = true;
    if (key === "api_key_env" && stringValue) currentProvider.apiKeyEnv = stringValue;
  }
  return {
    exists: true,
    ...(defaultModel ? { defaultModel } : {}),
    providers: [...providers.values()],
    hasPlanDefault
  };
}

/** Credential files Kimi Code writes after `kimi login` / `/login` (managed OAuth). */
export function listKimiCredentialFiles(kimiHome: string): string[] {
  const directory = path.join(kimiHome, "credentials");
  return listDirectory(directory)
    .filter(entry => entry.isFile() && entry.name.toLowerCase().endsWith(".json"))
    .map(entry => entry.name);
}

/**
 * Decides whether a headless run can authenticate without an interactive login.
 *
 * Nothing here reads or reports a secret value: only file presence, provider
 * names, and whether a configured `api_key_env` variable is currently set.
 */
export function readKimiAuthState(kimiHome: string, env: Environment = process.env): KimiAuthState {
  const details: string[] = [];
  const config = readKimiConfigFacts(kimiHome);
  const loginUrl = "https://www.kimi.com/code";
  const hasDefaultModel = Boolean(config.defaultModel) || Boolean(env.KIMI_MODEL_NAME?.trim());
  const modelFacts = {
    hasDefaultModel,
    ...(config.defaultModel ? { defaultModel: config.defaultModel } : {})
  };

  const modelApiKey = env.KIMI_MODEL_API_KEY?.trim();
  const modelName = env.KIMI_MODEL_NAME?.trim();
  if (modelName && modelApiKey) {
    details.push("已从 KIMI_MODEL_* 环境变量取得临时供应商与 API Key。");
    return {
      required: true,
      loggedIn: true,
      method: "env-api-key",
      loginUrl,
      message: `通过 KIMI_MODEL_* 环境变量认证（模型 ${modelName}）。`,
      details,
      ...modelFacts
    };
  }

  const credentialFiles = listKimiCredentialFiles(kimiHome);
  if (credentialFiles.length > 0) {
    details.push(`已发现 ${credentialFiles.length} 个托管凭据文件（credentials/*.json）。`);
    return {
      required: true,
      loggedIn: true,
      method: "managed-oauth",
      loginUrl,
      message: "已用 Kimi Code 账号登录（托管 OAuth 凭据）。",
      details,
      ...modelFacts
    };
  }

  for (const provider of config.providers) {
    if (provider.hasInlineKey) {
      details.push(`config.toml 的 [providers.${provider.id}] 里存有 api_key。`);
      return {
        required: true,
        loggedIn: true,
        method: "config-api-key",
        loginUrl,
        message: `通过 config.toml 的供应商 ${provider.id} API Key 认证。`,
        details,
        ...modelFacts
      };
    }
    if (provider.apiKeyEnv) {
      const value = env[provider.apiKeyEnv]?.trim();
      if (value) {
        details.push(`[providers.${provider.id}] 使用 api_key_env=${provider.apiKeyEnv}，该变量已设置。`);
        return {
          required: true,
          loggedIn: true,
          method: "env-api-key",
          loginUrl,
          message: `通过环境变量 ${provider.apiKeyEnv} 认证（供应商 ${provider.id}）。`,
          details,
          ...modelFacts
        };
      }
      details.push(`[providers.${provider.id}] 使用 api_key_env=${provider.apiKeyEnv}，但该变量当前没有值。`);
    }
  }
  if (config.providers.length > 0) {
    details.push(`config.toml 已配置 ${config.providers.length} 个供应商，但没有可直接使用的凭据。`);
  }

  // The CLI does not read bare KIMI_API_KEY from the shell; explain that instead of
  // reporting a false "signed in" state.
  if (env.KIMI_API_KEY?.trim()) {
    details.push("环境变量 KIMI_API_KEY 存在，但 Kimi Code CLI 不会从 shell 读取它；请写入 config.toml 的 [providers.<name>.env] 或使用 api_key_env。");
  }
  if (!config.exists) details.push("未发现 config.toml。");
  if (!hasDefaultModel) details.push("config.toml 未设置 default_model；新建会话时 CLI 需要它，或在 Rabi 路由里填写模型。");

  return {
    required: true,
    loggedIn: false,
    method: "none",
    loginUrl,
    message: `未登录。${KIMI_CODE_LOGIN_HINT}`,
    details,
    ...modelFacts
  };
}

export function trimSessionName(value: string, fallback: string): string {
  const collapsed = value.replace(/\s+/g, " ").trim();
  if (!collapsed) return fallback;
  return collapsed.length > 80 ? `${collapsed.slice(0, 77)}...` : collapsed;
}

function toIsoTime(value: unknown, fallbackMs?: number): string | undefined {
  if (typeof value === "number" && Number.isFinite(value)) {
    // Session summaries store epoch milliseconds; accept seconds defensively.
    const ms = value < 1e12 ? value * 1000 : value;
    return new Date(ms).toISOString();
  }
  if (typeof value === "string" && value.trim()) {
    const parsed = Date.parse(value.trim());
    if (!Number.isNaN(parsed)) return new Date(parsed).toISOString();
    return value.trim();
  }
  return fallbackMs === undefined ? undefined : new Date(fallbackMs).toISOString();
}

type SessionStateFile = {
  title?: unknown;
  lastPrompt?: unknown;
  cwd?: unknown;
  environmentCwd?: unknown;
  createdAt?: unknown;
  updatedAt?: unknown;
  archived?: unknown;
  id?: unknown;
};

type SessionIndexRow = {
  sessionId?: unknown;
  sessionDir?: unknown;
  workDir?: unknown;
  projectRoot?: unknown;
};

/** Reads `session_index.jsonl` as a hint only; the session directory is authoritative. */
export function readSessionIndexRows(kimiHome: string): Map<string, { workDir?: string; projectRoot?: string; sessionDir?: string }> {
  const rows = new Map<string, { workDir?: string; projectRoot?: string; sessionDir?: string }>();
  const text = safeReadText(path.join(kimiHome, "session_index.jsonl"));
  if (!text) return rows;
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    let parsed: SessionIndexRow;
    try {
      parsed = JSON.parse(trimmed) as SessionIndexRow;
    } catch {
      // A partially written line is expected while the CLI appends.
      continue;
    }
    const sessionId = typeof parsed.sessionId === "string" ? parsed.sessionId.trim() : "";
    if (!sessionId) continue;
    rows.set(sessionId, {
      ...(typeof parsed.sessionDir === "string" && parsed.sessionDir.trim() ? { sessionDir: parsed.sessionDir.trim() } : {}),
      ...(typeof parsed.workDir === "string" && parsed.workDir.trim() ? { workDir: parsed.workDir.trim() } : {}),
      ...(typeof parsed.projectRoot === "string" && parsed.projectRoot.trim() ? { projectRoot: parsed.projectRoot.trim() } : {})
    });
  }
  return rows;
}

/**
 * Reads Kimi Code sessions from `$KIMI_CODE_HOME/sessions/<workspaceId>/<sessionId>/`.
 *
 * `state.json` is the CLI's own metadata file and is authoritative for the cwd,
 * title and timestamps. `session_index.jsonl` only fills gaps. Nothing is
 * written: the CLI asks users not to edit these files.
 */
export function readKimiSessions(kimiHome: string): { sessions: KimiSessionCandidate[]; warnings: string[] } {
  const warnings: string[] = [];
  const indexRows = readSessionIndexRows(kimiHome);
  const sessionsRoot = path.join(kimiHome, "sessions");
  const sessions: KimiSessionCandidate[] = [];
  const seen = new Set<string>();

  for (const workspaceEntry of listDirectory(sessionsRoot)) {
    if (!workspaceEntry.isDirectory()) continue;
    const workspaceId = workspaceEntry.name;
    for (const sessionEntry of listDirectory(path.join(sessionsRoot, workspaceId))) {
      if (!sessionEntry.isDirectory()) continue;
      const sessionId = sessionEntry.name;
      if (!isValidKimiSessionId(sessionId)) continue;
      if (seen.has(sessionId)) continue;
      const sessionDir = path.join(sessionsRoot, workspaceId, sessionId);
      const statePath = [path.join(sessionDir, "state.json"), path.join(sessionDir, "session-meta", "state.json")]
        .find(candidate => Boolean(safeReadText(candidate))) ?? path.join(sessionDir, "state.json");
      const state = safeReadJson<SessionStateFile>(statePath);
      const indexRow = indexRows.get(sessionId);
      const projectPath = firstNonEmpty(
        typeof state?.cwd === "string" ? state.cwd : undefined,
        typeof state?.environmentCwd === "string" ? state.environmentCwd : undefined,
        indexPathHint(indexRow?.workDir ?? indexRow?.projectRoot)
      );
      const name = trimSessionName(
        firstNonEmpty(
          typeof state?.title === "string" ? state.title : undefined,
          typeof state?.lastPrompt === "string" ? state.lastPrompt : undefined
        ),
        sessionId.slice(0, 8)
      );
      seen.add(sessionId);
      sessions.push({
        id: sessionId,
        name,
        ...(projectPath ? { projectPath } : {}),
        workspaceId,
        updatedAt: toIsoTime(state?.updatedAt, statMs(statePath) ?? statMs(sessionDir)),
        archived: state?.archived === true,
        userNamed: false
      });
    }
  }

  sessions.sort((left, right) => (right.updatedAt ?? "").localeCompare(left.updatedAt ?? ""));
  if (sessions.length === 0 && fs.existsSync(sessionsRoot)) {
    warnings.push("已发现 Kimi Code 的 sessions 目录，但其中没有可续投的会话记录。");
  }
  const withoutProject = sessions.filter(session => !session.projectPath);
  if (withoutProject.length > 0) {
    warnings.push(`有 ${withoutProject.length} 个会话缺少工作目录记录，无法核对 --session 的目标目录；请重新扫描或先在该目录运行一次 kimi。`);
  }
  return { sessions, warnings };
}

function indexPathHint(value: string | undefined): string | undefined {
  if (!value) return undefined;
  // Bucket names (`wd_…`, `wm_…`) are not paths; only absolute hints are usable.
  return path.isAbsolute(value) ? value : undefined;
}

function firstNonEmpty(...values: Array<string | undefined>): string {
  for (const value of values) {
    const trimmed = value?.trim();
    if (trimmed) return trimmed;
  }
  return "";
}

export function readKimiProjects(kimiHome: string, sessions: readonly KimiSessionCandidate[]): KimiProjectCandidate[] {
  const byPath = new Map<string, KimiProjectCandidate>();
  for (const session of sessions) {
    if (!session.projectPath) continue;
    const normalized = normalizeProjectPath(session.projectPath);
    if (!normalized) continue;
    const existing = byPath.get(normalized);
    if (existing) {
      existing.sessionCount += 1;
      continue;
    }
    byPath.set(normalized, {
      label: path.basename(session.projectPath.replace(/\\/g, "/")) || session.projectPath,
      path: session.projectPath,
      exists: fs.existsSync(session.projectPath),
      sessionCount: 1
    });
  }
  void kimiHome;
  return [...byPath.values()].sort((left, right) => right.sessionCount - left.sessionCount || left.label.localeCompare(right.label));
}

export function isValidKimiSessionId(value: string | undefined): boolean {
  const trimmed = value?.trim();
  if (!trimmed) return false;
  if (trimmed.length < 6 || trimmed.length > 128) return false;
  if (/\s/.test(trimmed)) return false;
  return /^[A-Za-z0-9_.:-]+$/.test(trimmed);
}

/**
 * Classifies one bound session ID without creating anything.
 *
 * A non-empty but malformed ID is `invalid`; a well-formed ID with no session
 * directory is `absent`. Both must fail closed instead of silently opening a
 * new session, because `--continue` would do exactly that.
 */
export function describeKimiSessionState(kimiHome: string, sessionId: string | undefined): KimiSessionState {
  const trimmed = sessionId?.trim();
  if (!trimmed) return "absent";
  if (!isValidKimiSessionId(trimmed)) return "invalid";
  const sessionsRoot = path.join(kimiHome, "sessions");
  for (const workspaceEntry of listDirectory(sessionsRoot)) {
    if (!workspaceEntry.isDirectory()) continue;
    const candidate = path.join(sessionsRoot, workspaceEntry.name, trimmed);
    try {
      if (fs.statSync(candidate).isDirectory()) return "bound";
    } catch {
      // keep looking
    }
  }
  return "absent";
}

export function isKimiCliDataHome(kimiHome: string): boolean {
  return detectKimiDataEntries(kimiHome).length > 0;
}

export type KimiLaunch = { kind: "node-entry"; executable: string; entryPath: string } | { kind: "command"; command: string };

type LaunchProbeOptions = Readonly<{
  env?: Environment;
  platform?: NodeJS.Platform;
  isFile?: (filePath: string) => boolean;
  execPath?: string;
  home?: string;
}>;

function defaultIsFile(filePath: string): boolean {
  try {
    return fs.statSync(filePath).isFile();
  } catch {
    return false;
  }
}

/**
 * Resolves how to start Kimi Code CLI.
 *
 * Preference order:
 * 1. explicit `KIMI_CLI_BIN`;
 * 2. the official install-script binary at `$KIMI_INSTALL_DIR/bin/kimi(.exe)`;
 * 3. the npm global layout launched through the current Node binary, so no
 *    `.cmd` shim and no shell quoting is involved;
 * 4. the npm `.cmd` shim (Windows) or `kimi` on PATH.
 */
export function resolveKimiLaunch(options: LaunchProbeOptions = {}): KimiLaunch {
  const env = options.env ?? process.env;
  const platform = options.platform ?? process.platform;
  const isFile = options.isFile ?? defaultIsFile;
  const execPath = options.execPath ?? process.execPath;
  const home = options.home ?? os.homedir();

  const configured = env.KIMI_CLI_BIN?.trim();
  if (configured) {
    if (isFile(configured)) {
      // Prefer the package entry beside an npm shim so the CLI starts through Node
      // without cmd quoting. Layouts differ (`<prefix>/npm/kimi.cmd` plus
      // `<prefix>/npm/node_modules/…`, or `<prefix>/node_modules/…`), so probe both.
      const shimDir = path.dirname(configured);
      for (const candidate of [
        path.join(shimDir, "node_modules", KIMI_CODE_PACKAGE, "dist", "main.mjs"),
        path.join(path.dirname(shimDir), "node_modules", KIMI_CODE_PACKAGE, "dist", "main.mjs")
      ]) {
        if (isFile(candidate)) return { kind: "node-entry", executable: execPath, entryPath: candidate };
      }
      return { kind: "command", command: configured };
    }
    const nearbyEntry = path.join(path.dirname(path.dirname(configured)), "node_modules", KIMI_CODE_PACKAGE, "dist", "main.mjs");
    if (isFile(nearbyEntry)) return { kind: "node-entry", executable: execPath, entryPath: nearbyEntry };
    return { kind: "command", command: configured };
  }

  const installDir = resolveKimiInstallDir(env, home);
  const nativeBinary = path.join(installDir, "bin", platform === "win32" ? "kimi.exe" : "kimi");
  if (isFile(nativeBinary)) return { kind: "command", command: nativeBinary };

  const candidates: string[] = [];
  if (platform === "win32") {
    const appData = env.APPDATA?.trim();
    if (appData) {
      candidates.push(path.join(appData, "npm", "node_modules", KIMI_CODE_PACKAGE, "dist", "main.mjs"));
      candidates.push(path.join(appData, "npm", "kimi.cmd"));
    }
    const localAppData = env.LOCALAPPDATA?.trim();
    if (localAppData) {
      candidates.push(path.join(localAppData, "npm", "node_modules", KIMI_CODE_PACKAGE, "dist", "main.mjs"));
    }
  } else {
    const prefix = env.npm_config_prefix?.trim();
    if (prefix) candidates.push(path.join(prefix, "lib", "node_modules", KIMI_CODE_PACKAGE, "dist", "main.mjs"));
    candidates.push(`/usr/local/lib/node_modules/${KIMI_CODE_PACKAGE}/dist/main.mjs`);
    candidates.push(`/opt/homebrew/lib/node_modules/${KIMI_CODE_PACKAGE}/dist/main.mjs`);
    candidates.push(path.join(env.HOME?.trim() || home, ".npm-global", "lib", "node_modules", KIMI_CODE_PACKAGE, "dist", "main.mjs"));
  }

  for (const candidate of candidates) {
    if (candidate.endsWith(".mjs") && isFile(candidate)) return { kind: "node-entry", executable: execPath, entryPath: candidate };
  }
  for (const candidate of candidates) {
    if (!candidate.endsWith(".mjs") && isFile(candidate)) return { kind: "command", command: candidate };
  }
  return { kind: "command", command: platform === "win32" ? "kimi.cmd" : "kimi" };
}

/** Finds the npm shim or native executable on the configured PATH without spawning it. */
export function findKimiOnPath(options: LaunchProbeOptions = {}): string | undefined {
  const env = options.env ?? process.env;
  const platform = options.platform ?? process.platform;
  const isFile = options.isFile ?? defaultIsFile;
  const pathValue = Object.entries(env).find(([key]) => key.toLowerCase() === "path")?.[1] ?? "";
  const names = platform === "win32" ? ["kimi.exe", "kimi.cmd", "kimi.bat", "kimi"] : ["kimi"];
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

/** True when the install-script binary, the npm layout or a PATH shim actually exists. */
export function isKimiCliInstalled(options: LaunchProbeOptions = {}): boolean {
  const launch = resolveKimiLaunch(options);
  if (launch.kind === "node-entry") return true;
  const isFile = options.isFile ?? defaultIsFile;
  const candidates = [launch.command, findKimiOnPath(options)];
  return candidates.some(candidate => Boolean(candidate) && isFile(candidate!));
}

export type KimiArgInput = Readonly<{
  prompt: string;
  /** Resume this existing session ID; omitted for the first delivery of a new session. */
  sessionId?: string;
  model?: string;
}>;

export type KimiArgPlan = { args: string[]; mode: "resume" | "create" };

/**
 * Builds the print-mode invocation.
 *
 * Documented constraints this encoder honours:
 * - `--output-format` is only valid together with `--prompt`;
 * - print mode already runs with the `auto` permission mode, and `--yolo`,
 *   `--auto` and `--plan` are rejected in combination with `--prompt`;
 * - `--session <id>` resumes by exact ID, while `--continue` resumes "the most
 *   recent session in this directory" and silently starts a new one when none
 *   exists, so this adapter never emits `--continue`.
 */
export function buildKimiArgs(input: KimiArgInput): KimiArgPlan {
  const sessionId = input.sessionId?.trim();
  const args: string[] = ["--output-format", "stream-json"];
  const model = input.model?.trim();
  if (model) args.push("--model", model);
  if (sessionId) args.push("--session", sessionId);
  args.push("--prompt", input.prompt);
  return { args, mode: sessionId ? "resume" : "create" };
}

export type KimiHeadlessResult = {
  /** Last assistant message without tool calls: the answer a user should read. */
  response?: string;
  /** Session ID reported by `session.resume_hint`; verified against the requested ID. */
  sessionId?: string;
  version?: string;
  /** Machine-readable error line (`{type:"error"}`), or the CLI's own text. */
  error?: string;
  errorCode?: string;
  /** Count of retry notices; a non-zero value means the run recovered from a model error. */
  retries: number;
  toolCalls: number;
  /** True when stdout was not the documented JSON line stream. */
  unparsedText?: string;
};

/**
 * Parses the `--output-format stream-json` line stream.
 *
 * Measured shape (2.9.1): one JSON object per line on stdout —
 * `{role:"meta",type:"system.version"}`, assistant/tool messages, retry meta,
 * `{role:"meta",type:"session.resume_hint",session_id,command,content}` and, when
 * the session is locked by another process, `{type:"error",code,message}`.
 * Thinking and tool progress go to stderr and never pollute this stream.
 */
export function parseKimiStreamJson(stdout: string): KimiHeadlessResult {
  const text = stdout.trim();
  const result: KimiHeadlessResult = { retries: 0, toolCalls: 0 };
  if (!text) return result;
  let sawJson = false;
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      continue;
    }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) continue;
    sawJson = true;
    const record = parsed as Record<string, unknown>;
    const role = typeof record.role === "string" ? record.role : "";
    const type = typeof record.type === "string" ? record.type : "";
    if (role === "assistant") {
      const toolCalls = Array.isArray(record.tool_calls) ? record.tool_calls.length : 0;
      if (toolCalls > 0) {
        result.toolCalls += toolCalls;
        continue;
      }
      const content = typeof record.content === "string" ? record.content : "";
      if (content.trim()) result.response = content;
      continue;
    }
    if (role === "meta" && type === "session.resume_hint") {
      const sessionId = typeof record.session_id === "string" ? record.session_id.trim() : "";
      if (sessionId) result.sessionId = sessionId;
      continue;
    }
    if (role === "meta" && type === "system.version") {
      const version = typeof record.version === "string" ? record.version.trim() : "";
      if (version) result.version = version;
      continue;
    }
    if (role === "meta" && type === "turn.step.retrying") {
      result.retries += 1;
      continue;
    }
    if (type === "error") {
      const message = typeof record.message === "string" ? record.message : JSON.stringify(record);
      result.error = message;
      const code = record.code;
      if (typeof code === "string" && code.trim()) result.errorCode = code.trim();
      else if (typeof code === "number") result.errorCode = String(code);
      continue;
    }
  }
  if (!sawJson) return { ...result, unparsedText: text };
  return result;
}

/**
 * Text mode prints the resume hint on stderr instead of stdout. Kept as a
 * fallback so a text-format run still proves which session it used.
 */
export function parseKimiSessionHintFromStderr(stderr: string): string | undefined {
  const match = /To resume this session:\s*kimi\s+(?:-r|--resume|--session)\s+([A-Za-z0-9_.:-]+)/i.exec(stderr);
  return match?.[1]?.trim() || undefined;
}

export type KimiFailureClass =
  | "not-installed"
  | "auth"
  | "config"
  | "model"
  | "input"
  | "session"
  | "occupied"
  | "workspace"
  | "timeout"
  | "turn"
  | "result";

export type KimiFailure = { class: KimiFailureClass; message: string; repair: string };

/**
 * Turns a native run into an actionable classification.
 *
 * The CLI documents three exit codes: `0` success, `1` argument/auth/execution
 * failure, `4` the session is locked by another process. `stream-json` also
 * reports an error object, which carries a stable code string.
 */
export function classifyKimiFailure(input: Readonly<{
  exitCode: number | null;
  stderr?: string;
  stdout?: string;
  timedOut?: boolean;
  errorCode?: string;
  errorMessage?: string;
}>): KimiFailure | undefined {
  if (input.timedOut) {
    return {
      class: "timeout",
      message: "Kimi Code CLI 在超时时间内没有结束。",
      repair: "确认该会话没有卡在等待审阅的计划或交互提示；必要时提高超时时间，或在 CLI 里退出占用该会话的进程。"
    };
  }
  const code = input.errorCode?.trim();
  if (code && /occupied|session_occupied|locked/i.test(code)) {
    return {
      class: "occupied",
      message: `目标会话正被另一个 Kimi Code 进程占用（${code}）。`,
      repair: "关闭占用该会话的终端或 kimi web 实例，等它退出后重新投递；不要在占用期间新建同名会话。"
    };
  }
  const combined = `${input.errorMessage ?? ""}\n${input.stderr ?? ""}\n${input.stdout ?? ""}`.trim();
  const lowered = combined.toLowerCase();
  if (input.exitCode === KIMI_CODE_EXIT_CODES.SUCCESS && !input.errorMessage) return undefined;

  if (input.exitCode === KIMI_CODE_EXIT_CODES.SESSION_OCCUPIED) {
    return {
      class: "occupied",
      message: "目标会话正被另一个 Kimi Code 进程占用（退出码 4）。",
      repair: "关闭占用该会话的终端或 kimi web 实例，等它退出后重新投递；该会话的历史仍可用。"
    };
  }
  if (/git bash|kimi_shell_path|bash\.exe/.test(lowered)) {
    return {
      class: "config",
      message: "Kimi Code CLI 找不到可用的 Git Bash。",
      repair: "安装 Git for Windows；若 Git Bash 在自定义位置，设置 KIMI_SHELL_PATH 指向 bash.exe 的绝对路径。"
    };
  }
  if (/session .* not found|no sessions to continue|resume this session from|working directory .* no longer exists|session .* not found in/.test(lowered)) {
    return {
      class: "session",
      message: "Kimi Code CLI 无法定位或恢复该会话。",
      repair: "在设置里重新扫描并重新选择会话；确认工作目录与该会话创建时一致。已绑定的会话不会被静默替换成新会话。"
    };
  }
  if (/default_model|no model|model .* not configured|missing model|configured model/.test(lowered)) {
    return {
      class: "model",
      message: "Kimi Code CLI 没有可用的模型配置。",
      repair: "在 ~/.kimi-code/config.toml 设置 default_model，或在 Rabi 路由里填写模型（对应 -m）。"
    };
  }
  if (/not logged in|unauthorized|401|403|credential|authentication|api[_ ]key|please log ?in/.test(lowered)) {
    return {
      class: "auth",
      message: "Kimi Code CLI 没有可用的登录凭据。",
      repair: `${KIMI_CODE_LOGIN_HINT} API Key 需要写进 ~/.kimi-code/config.toml 的 [providers.<name>] 段，命令行环境变量不会被读取。`
    };
  }
  if (/enoent|not recognized|不是内部或外部命令|command not found/.test(lowered)) {
    return {
      class: "not-installed",
      message: "找不到 Kimi Code CLI 可执行入口。",
      repair: `执行 ${KIMI_CODE_INSTALL_COMMAND}，或用官方脚本安装，然后在设置里填写 kimi.exe 的完整路径。`
    };
  }
  if (/unknown option|invalid option|too many arguments|unexpected argument|mutually exclusive/.test(lowered)) {
    return {
      class: "input",
      message: "Kimi Code CLI 认为本次参数无效。",
      repair: "检查模型名与会话 ID 的取值；-p 不能与 --yolo/--auto/--plan 组合。重新扫描后再试。"
    };
  }
  if (/config\.toml|invalid config|toml/.test(lowered)) {
    return {
      class: "config",
      message: "Kimi Code CLI 配置无法加载。",
      repair: "在终端运行 kimi doctor 校验 ~/.kimi-code/config.toml 与 tui.toml，修复后再投递。"
    };
  }
  return {
    class: "turn",
    message: (input.errorMessage || input.stderr || "").trim().slice(0, 800) || `Kimi Code CLI 以退出码 ${input.exitCode ?? "未知"} 结束。`,
    repair: "查看该次投递的 stderr 摘要，确认登录、工作目录与会话后重试。"
  };
}

export function newSessionId(): string {
  return globalThis.crypto.randomUUID();
}

export function discoverKimi(env: Environment = process.env, home: string = os.homedir()): KimiDiscovery {
  const kimiHome = resolveKimiHome(env, home);
  const kimiHomeExists = fs.existsSync(kimiHome);
  const dataEntries = detectKimiDataEntries(kimiHome);
  const warnings: string[] = [];
  let sessions: KimiSessionCandidate[] = [];
  if (kimiHomeExists) {
    const scanned = readKimiSessions(kimiHome);
    sessions = scanned.sessions;
    warnings.push(...scanned.warnings);
    if (dataEntries.length === 0) {
      warnings.push("~/.kimi-code 存在但没有任何 Kimi Code 数据文件；这可能是残留目录，CLI 尚未真正运行过。");
    }
  }
  const projects = readKimiProjects(kimiHome, sessions);
  return { kimiHome, kimiHomeExists, dataEntries, projects, sessions, warnings };
}

/**
 * Explains the archived legacy product so a user does not confuse it with the
 * maintained one. `~/.kimi` belongs to the Python `kimi-cli` that upstream
 * archived; this package never reads it.
 */
export function describeLegacyHome(legacyHome: string): string | undefined {
  try {
    if (!fs.statSync(legacyHome).isDirectory()) return undefined;
  } catch {
    return undefined;
  }
  return `发现旧版 Python kimi-cli 的数据目录 ${legacyHome}（上游已归档）。本包只适配维护中的 Kimi Code CLI（~/.kimi-code）；历史会话需要在 CLI 里运行 kimi migrate 迁移。`;
}
