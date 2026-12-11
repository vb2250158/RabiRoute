import fs from "node:fs";
import os from "node:os";
import path from "node:path";

/**
 * Pure iFlow CLI contract layer.
 *
 * Everything here reads only the locations iFlow CLI itself writes, and stays
 * free of host-api imports so `node --test` can exercise it without a Manager.
 *
 * Ownership: the iFlow CLI owns its process, sessions, credentials and config.
 * RabiRoute only reads that on-disk contract, or asks the official CLI to run
 * one non-interactive turn. Nothing here writes user-level configuration.
 *
 * Every flag below is taken from the shipped npm package
 * `@iflow-ai/iflow-cli` bundle (yargs definition in `bundle/iflow.js`), not
 * from a documentation page: there is no public flag reference for this CLI.
 * Values that could not be observed on this machine are marked "unverified"
 * and are never silently substituted with a guess.
 */

export const IFLOW_CLI_PACKAGE = "@iflow-ai/iflow-cli";
export const IFLOW_CLI_INSTALL_COMMAND = `npm install -g ${IFLOW_CLI_PACKAGE}`;
export const IFLOW_DOC_URL = "https://github.com/iflow-ai/iflow-cli#readme";
export const IFLOW_NPM_URL = "https://www.npmjs.com/package/@iflow-ai/iflow-cli";
export const IFLOW_SITE_URL = "https://platform.iflow.cn/";

/** Global state directory the CLI derives from `os.homedir()` unless `IFLOW_HOME` is set. */
export const IFLOW_HOME_DIR = ".iflow";
export const IFLOW_HOME_ENV = "IFLOW_HOME";
export const IFLOW_API_KEY_ENV = "IFLOW_API_KEY";

/** Approval modes understood by the CLI's headless flags. */
export const IFLOW_APPROVAL_MODES = ["yolo", "default", "plan", "auto-edit"] as const;
export type IflowApprovalMode = typeof IFLOW_APPROVAL_MODES[number];

/** Windows command lines are limited to 32767 characters; stay well below it. */
export const MAX_INLINE_PROMPT_LENGTH = 2000;

export const IFLOW_PROMPT_PICKUP_VARIABLE = "RABIROUTE_IFLOW_PROMPT_FILE";

/** Files and directories the CLI itself creates directly under its home. */
export const IFLOW_OWNED_ENTRIES = [
  "settings.json",
  "config",
  "projects",
  "history",
  "tmp",
  "oauth_creds.json",
  "google_accounts.json",
  "trustedWorkspaces.json",
  "commands",
  "extensions",
  "plugins",
  "skills",
  "agents",
  "hooks",
  "cache",
  "logs",
  ".env"
] as const;

type Environment = Record<string, string | undefined>;

export type IflowHomeSource = "route" | "environment" | "default";

export type IflowHomeResolution = {
  home: string;
  source: IflowHomeSource;
};

/**
 * Resolves the CLI home in the same order the CLI itself applies: the route
 * value first, then the CLI's own `IFLOW_HOME` override, then `~/.iflow`.
 */
export function resolveIflowHome(
  options: Readonly<{ configured?: string; env?: Environment; home?: string }> = {}
): IflowHomeResolution {
  const configured = options.configured?.trim();
  if (configured) return { home: configured, source: "route" };
  const fromEnvironment = options.env?.[IFLOW_HOME_ENV]?.trim();
  if (fromEnvironment) return { home: fromEnvironment, source: "environment" };
  const userHome = options.home ?? os.homedir();
  return { home: path.join(userHome, IFLOW_HOME_DIR), source: "default" };
}

/** Windows paths are compared case-insensitively and without trailing separators. */
export function normalizeProjectPath(value: string | undefined, platform: NodeJS.Platform = process.platform): string {
  const trimmed = value?.trim();
  if (!trimmed) return "";
  const useWindows = platform === "win32";
  const resolver = useWindows ? path.win32 : path.posix;
  const resolved = resolver.resolve(trimmed).replace(/\\/g, "/").replace(/\/+$/, "");
  return useWindows ? resolved.toLowerCase() : resolved;
}

/**
 * Mirrors `ProjectNameGenerator.fromPath` from the shipped CLI bundle: the
 * project directory name is the absolute cwd with separators, drive colon and
 * spaces folded to `-`, every remaining non-word character folded to `-`, and
 * a leading `-` added. `D:\work\sample` becomes
 * `-D-work-sample`.
 *
 * The key is not reversible: the drive colon, backslashes and spaces all fold
 * to the same character. Callers must therefore compare computed keys instead
 * of parsing a real directory back out of a key.
 */
export function iflowProjectKey(projectPath: string, platform: NodeJS.Platform = process.platform): string {
  const resolver = platform === "win32" ? path.win32 : path.posix;
  let key = resolver
    .resolve(projectPath)
    .replace(/^\//, "")
    .replace(/\\/g, "-")
    .replace(/\//g, "-")
    .replace(/:/g, "-")
    .replace(/\s+/g, "-")
    .replace(/[^\w\-_.]/g, "-");
  if (!key.startsWith("-")) key = `-${key}`;
  key = key.replace(/-+/g, "-");
  return key || "-unnamed-project";
}

function safeReadText(filePath: string, maxBytes = 256 * 1024): string | undefined {
  try {
    const handle = fs.openSync(filePath, "r");
    try {
      const buffer = Buffer.alloc(maxBytes);
      const read = fs.readSync(handle, buffer, 0, maxBytes, 0);
      return buffer.subarray(0, read).toString("utf8");
    } finally {
      fs.closeSync(handle);
    }
  } catch {
    return undefined;
  }
}

function safeReadJson<T>(filePath: string, maxBytes = 256 * 1024): T | undefined {
  const text = safeReadText(filePath, maxBytes);
  if (text === undefined || !text.trim()) return undefined;
  try {
    return JSON.parse(text) as T;
  } catch {
    return undefined;
  }
}

function safeStat(filePath: string): fs.Stats | undefined {
  try {
    return fs.statSync(filePath);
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

export function detectIflowEntries(home: string): string[] {
  const present: string[] = [];
  for (const name of IFLOW_OWNED_ENTRIES) {
    if (safeStat(path.join(home, name))) present.push(name);
  }
  return present;
}

type ProjectRegistryEntry = {
  name?: unknown;
  path?: unknown;
  sessions?: unknown;
  createdAt?: unknown;
  lastActivity?: unknown;
};

export type IflowProjectRecord = {
  /** Slug the CLI uses as the project directory name. */
  key: string;
  /** Real absolute directory, only when the registry recorded a usable one. */
  path?: string;
  label: string;
  lastActivity?: string;
  /** Session IDs the registry claims for this project. */
  declaredSessions: string[];
};

/**
 * `~/.iflow/config/projects.json` maps project key -> { sessions[], lastActivity }.
 * The shipped writer stores the project key itself in `path`, so a usable real
 * directory is only reported when that value actually looks like an absolute
 * path.
 */
export function readIflowProjectRegistry(home: string): Record<string, IflowProjectRecord> {
  const raw = safeReadJson<Record<string, ProjectRegistryEntry>>(path.join(home, "config", "projects.json"));
  const records: Record<string, IflowProjectRecord> = {};
  if (!raw || typeof raw !== "object") return records;
  for (const [key, entry] of Object.entries(raw)) {
    if (!entry || typeof entry !== "object") continue;
    const declared = Array.isArray(entry.sessions)
      ? entry.sessions.filter((item): item is string => typeof item === "string" && item.trim() !== "")
      : [];
    const rawPath = typeof entry.path === "string" ? entry.path.trim() : "";
    const looksAbsolute = /^[A-Za-z]:[\\/]/.test(rawPath) || rawPath.startsWith("/") || rawPath.startsWith("\\\\");
    records[key] = {
      key,
      ...(looksAbsolute && rawPath !== key ? { path: rawPath } : {}),
      label: key,
      ...(typeof entry.lastActivity === "string" && entry.lastActivity.trim() ? { lastActivity: entry.lastActivity.trim() } : {}),
      declaredSessions: declared
    };
  }
  return records;
}

export function readIflowProjects(home: string): IflowProjectRecord[] {
  const registry = readIflowProjectRegistry(home);
  const projects = new Map<string, IflowProjectRecord>(Object.entries(registry));
  for (const entry of listDirectory(path.join(home, "projects"))) {
    if (!entry.isDirectory()) continue;
    if (projects.has(entry.name)) continue;
    projects.set(entry.name, { key: entry.name, label: entry.name, declaredSessions: [] });
  }
  return [...projects.values()].sort((left, right) =>
    (right.lastActivity ?? "").localeCompare(left.lastActivity ?? "") || left.key.localeCompare(right.key)
  );
}

export type IflowSessionCandidate = {
  /** Transcript file stem, e.g. `session-<uuid>`; this is the identity `--resume` receives. */
  id: string;
  name: string;
  projectKey: string;
  projectPath?: string;
  updatedAt?: string;
  /** iFlow CLI derives names from the first prompt; a user edit is not detectable. */
  userNamed: boolean;
  /** True when the display name came from a transcript record whose field names are inferred. */
  nameInferred: boolean;
  transcriptPath: string;
};

export function contentToText(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) {
    if (content && typeof content === "object") {
      const text = (content as { text?: unknown }).text;
      if (typeof text === "string") return text;
    }
    return "";
  }
  const parts: string[] = [];
  for (const part of content) {
    if (typeof part === "string") parts.push(part);
    else if (part && typeof part === "object") {
      const text = (part as { text?: unknown }).text;
      if (typeof text === "string") parts.push(text);
    }
  }
  return parts.join(" ");
}

export function trimSessionName(value: string, fallback: string): string {
  const collapsed = value.replace(/\s+/g, " ").trim();
  if (!collapsed) return fallback;
  return collapsed.length > 80 ? `${collapsed.slice(0, 77)}...` : collapsed;
}

function shortSessionLabel(sessionId: string): string {
  const bare = sessionId.replace(/^session-/, "");
  return bare.slice(0, 8) || sessionId.slice(0, 8);
}

/**
 * Extracts a display name and creation time from the first record of a session
 * transcript.
 *
 * The transcript is JSONL with at least `timestamp` per record (the CLI's own
 * session reader sorts on it). Prompt text lives in a `content` field, but the
 * exact envelope for user vs. assistant records was not observed on this
 * machine, so several documented-in-code field names are attempted and the
 * result is flagged as inferred.
 */
export function readIflowTranscriptHead(transcriptPath: string): { text: string; createdAt?: string; parsed: boolean } {
  const text = safeReadText(transcriptPath, 64 * 1024);
  if (text === undefined) return { text: "", parsed: false };
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    let record: unknown;
    try {
      record = JSON.parse(trimmed);
    } catch {
      continue;
    }
    if (!record || typeof record !== "object" || Array.isArray(record)) continue;
    const fields = record as Record<string, unknown>;
    const createdAt = typeof fields.timestamp === "string" && fields.timestamp.trim()
      ? fields.timestamp.trim()
      : typeof fields.createdAt === "string" && fields.createdAt.trim()
        ? fields.createdAt.trim()
        : undefined;
    const candidates = [fields.request, fields.summary, fields.title, fields.content, fields.message, fields.text];
    for (const candidate of candidates) {
      if (candidate && typeof candidate === "object" && !Array.isArray(candidate)) {
        const nested = candidate as Record<string, unknown>;
        const nestedText = contentToText(nested.content ?? nested.text ?? nested.parts);
        if (nestedText.trim()) return { text: nestedText, createdAt, parsed: true };
        continue;
      }
      const direct = contentToText(candidate);
      if (direct.trim()) return { text: direct, createdAt, parsed: true };
    }
    return { text: "", createdAt, parsed: true };
  }
  return { text: "", parsed: false };
}

/**
 * Enumerates resumable sessions.
 *
 * The CLI stores one transcript per session under
 * `~/.iflow/projects/<projectKey>/<sessionId>.jsonl`, and the file stem is the
 * session identity. Sessions listed in `config/projects.json` are included even
 * when the directory was filtered, so a stale registry entry still shows up and
 * can be reported as missing.
 */
export function readIflowSessions(home: string, options: Readonly<{ limit?: number; includeRegistryOnly?: boolean }> = {}): {
  sessions: IflowSessionCandidate[];
  warnings: string[];
} {
  const warnings: string[] = [];
  const registry = readIflowProjectRegistry(home);
  const projects = readIflowProjects(home);
  const sessions: IflowSessionCandidate[] = [];
  const seen = new Set<string>();
  let inferredNames = 0;

  const push = (session: IflowSessionCandidate): void => {
    if (seen.has(`${session.projectKey}\u0000${session.id}`)) return;
    seen.add(`${session.projectKey}\u0000${session.id}`);
    sessions.push(session);
  };

  for (const project of projects) {
    const projectDirectory = path.join(home, "projects", project.key);
    for (const entry of listDirectory(projectDirectory)) {
      if (!entry.isFile() || !entry.name.endsWith(".jsonl")) continue;
      const sessionId = entry.name.slice(0, -".jsonl".length);
      if (!sessionId) continue;
      const transcriptPath = path.join(projectDirectory, entry.name);
      const stats = safeStat(transcriptPath);
      const head = readIflowTranscriptHead(transcriptPath);
      if (head.parsed && !head.text) inferredNames += 1;
      push({
        id: sessionId,
        name: trimSessionName(head.text, shortSessionLabel(sessionId)),
        projectKey: project.key,
        ...(project.path ? { projectPath: project.path } : {}),
        updatedAt: stats ? stats.mtime.toISOString() : project.lastActivity,
        userNamed: false,
        nameInferred: !head.text,
        transcriptPath
      });
    }
    if (options.includeRegistryOnly === false) continue;
    for (const declared of project.declaredSessions) {
      if (seen.has(`${project.key}\u0000${declared}`)) continue;
      if (!/^[\w.-]+$/.test(declared)) continue;
      push({
        id: declared,
        name: shortSessionLabel(declared),
        projectKey: project.key,
        ...(project.path ? { projectPath: project.path } : {}),
        ...(project.lastActivity ? { updatedAt: project.lastActivity } : {}),
        userNamed: false,
        nameInferred: true,
        transcriptPath: path.join(home, "projects", project.key, `${declared}.jsonl`)
      });
    }
  }

  sessions.sort((left, right) => (right.updatedAt ?? "").localeCompare(left.updatedAt ?? ""));
  const bounded = options.limit && options.limit > 0 ? sessions.slice(0, options.limit) : sessions;
  if (bounded.some(session => !safeStat(session.transcriptPath))) {
    warnings.push("有会话只存在于 config/projects.json，磁盘上没有对应的 session 记录文件；投递前会被判为会话不存在。");
  }
  if (inferredNames > 0) {
    warnings.push(`有 ${inferredNames} 个会话无法从记录里读出首条提问，显示名退回会话短 ID。`);
  }
  if (Object.keys(registry).length === 0 && bounded.length > 0) {
    warnings.push("没有读到 config/projects.json，会话是从 projects 目录反推的，项目键与真实目录的对应关系需要人工确认。");
  }
  return { sessions: bounded, warnings };
}

export type IflowAuthMethod = "iflow-api-key" | "iflow-oauth" | "iflow-settings" | "none";

export type IflowAuthState = {
  required: boolean;
  loggedIn: boolean;
  method: IflowAuthMethod;
  loginUrl: string;
  message: string;
  /** Read-only facts that explain the verdict; never contains secret values. */
  details: string[];
};

function readIflowSelectedAuthType(home: string): string {
  const settings = safeReadJson<Record<string, unknown>>(path.join(home, "settings.json"));
  if (!settings) return "";
  const candidates: unknown[] = [
    settings.selectedAuthType,
    settings.authType,
    (settings.security as { auth?: { selectedType?: unknown } } | undefined)?.auth?.selectedType,
    (settings.auth as { selectedType?: unknown } | undefined)?.selectedType,
    (settings.auth as { type?: unknown } | undefined)?.type
  ];
  for (const candidate of candidates) {
    if (typeof candidate === "string" && candidate.trim()) return candidate.trim();
  }
  return "";
}

/**
 * Decides whether a headless run can authenticate.
 *
 * Headless mode reuses cached credentials when they exist; otherwise it needs an
 * environment-provided API key. Nothing here reads or reports a secret value —
 * only presence and document shape.
 */
export function readIflowAuthState(home: string, env: Environment = process.env): IflowAuthState {
  const details: string[] = [];
  const loginUrl = IFLOW_SITE_URL;

  if (env[IFLOW_API_KEY_ENV]?.trim()) {
    details.push(`已从环境变量 ${IFLOW_API_KEY_ENV} 取得 iFlow API Key。`);
    return {
      required: true,
      loggedIn: true,
      method: "iflow-api-key",
      loginUrl,
      message: "通过 iFlow API Key 认证（环境变量）。",
      details
    };
  }

  const oauth = safeReadJson<Record<string, unknown>>(path.join(home, "oauth_creds.json"));
  if (oauth) {
    const hasRefresh = typeof oauth.refresh_token === "string" && oauth.refresh_token.trim().length > 0;
    const hasAccess = typeof oauth.access_token === "string" && oauth.access_token.trim().length > 0;
    if (hasRefresh || hasAccess) {
      details.push("已发现缓存的登录凭据（oauth_creds.json）。");
      const accounts = safeReadJson<{ active?: unknown }>(path.join(home, "google_accounts.json"));
      const active = typeof accounts?.active === "string" ? accounts.active.trim() : "";
      if (active) details.push(`当前账号：${active}`);
      return {
        required: true,
        loggedIn: true,
        method: "iflow-oauth",
        loginUrl,
        message: active ? `已用账号 ${active} 登录。` : "已发现缓存的账号登录凭据。",
        details
      };
    }
    details.push("oauth_creds.json 存在但没有可用的访问或刷新令牌，可能需要重新登录。");
  }

  const selectedAuthType = readIflowSelectedAuthType(home);
  if (selectedAuthType) {
    details.push(`settings.json 记录的认证方式为 ${selectedAuthType}，但没有读到可用凭据。`);
    return {
      required: true,
      loggedIn: false,
      method: "iflow-settings",
      loginUrl,
      message: "已有认证方式配置，但没有可用的登录凭据；未确认该方式能否在非交互模式复用。",
      details
    };
  }

  details.push("未发现缓存的登录凭据，也没有设置 IFLOW_API_KEY。");
  return {
    required: true,
    loggedIn: false,
    method: "none",
    loginUrl,
    message: `未登录。运行一次 iflow 完成登录，或设置 ${IFLOW_API_KEY_ENV} 后再投递。`,
    details
  };
}

export type IflowLaunch = { kind: "node-entry"; executable: string; entryPath: string } | { kind: "command"; command: string };

type LaunchProbeOptions = Readonly<{
  env?: Environment;
  platform?: NodeJS.Platform;
  isFile?: (filePath: string) => boolean;
  execPath?: string;
}>;

function defaultIsFile(filePath: string): boolean {
  try {
    return fs.statSync(filePath).isFile();
  } catch {
    return false;
  }
}

/** Bundle entry names published by the package: 0.5.x ships `bundle/entry.js`, older tags `bundle/iflow.js`. */
const IFLOW_BUNDLE_ENTRIES = ["entry.js", "iflow.js"] as const;

function nodeModulesEntry(root: string): string | undefined {
  const base = path.join(root, "node_modules", "@iflow-ai", "iflow-cli", "bundle");
  for (const name of IFLOW_BUNDLE_ENTRIES) {
    const candidate = path.join(base, name);
    if (candidate) return candidate;
  }
  return undefined;
}

/**
 * Resolves how to start iFlow CLI.
 *
 * Preference order:
 * 1. explicit `IFLOW_CLI_BIN`;
 * 2. the npm global layout launched through the current Node binary, so no
 *    `.cmd` shim and no shell quoting is involved;
 * 3. the npm `.cmd` shim (Windows) or `iflow` on PATH.
 */
export function resolveIflowLaunch(options: LaunchProbeOptions = {}): IflowLaunch {
  const env = options.env ?? process.env;
  const platform = options.platform ?? process.platform;
  const isFile = options.isFile ?? defaultIsFile;
  const execPath = options.execPath ?? process.execPath;

  const configured = env.IFLOW_CLI_BIN?.trim();
  if (configured) {
    if (isFile(configured)) return { kind: "command", command: configured };
    const nearbyRoot = path.join(path.dirname(path.dirname(configured)));
    for (const name of IFLOW_BUNDLE_ENTRIES) {
      const nearbyEntry = path.join(nearbyRoot, "node_modules", "@iflow-ai", "iflow-cli", "bundle", name);
      if (isFile(nearbyEntry)) return { kind: "node-entry", executable: execPath, entryPath: nearbyEntry };
    }
    return { kind: "command", command: configured };
  }

  const jsCandidates: string[] = [];
  const commandCandidates: string[] = [];
  if (platform === "win32") {
    const appData = env.APPDATA?.trim();
    if (appData) {
      for (const name of IFLOW_BUNDLE_ENTRIES) {
        jsCandidates.push(path.join(appData, "npm", "node_modules", "@iflow-ai", "iflow-cli", "bundle", name));
      }
      commandCandidates.push(path.join(appData, "npm", "iflow.cmd"));
    }
    const localAppData = env.LOCALAPPDATA?.trim();
    if (localAppData) {
      for (const name of IFLOW_BUNDLE_ENTRIES) {
        jsCandidates.push(path.join(localAppData, "npm", "node_modules", "@iflow-ai", "iflow-cli", "bundle", name));
      }
    }
  } else {
    const prefix = env.npm_config_prefix?.trim();
    const roots = [
      ...(prefix ? [path.join(prefix, "lib")] : []),
      "/usr/local/lib",
      "/opt/homebrew/lib",
      path.join(env.HOME?.trim() || os.homedir(), ".npm-global", "lib")
    ];
    for (const root of roots) {
      const entry = nodeModulesEntry(root);
      if (entry) jsCandidates.push(entry);
    }
  }

  for (const candidate of jsCandidates) {
    if (isFile(candidate)) return { kind: "node-entry", executable: execPath, entryPath: candidate };
  }
  for (const candidate of commandCandidates) {
    if (isFile(candidate)) return { kind: "command", command: candidate };
  }
  return { kind: "command", command: platform === "win32" ? "iflow.cmd" : "iflow" };
}

/** Finds the npm shim or native executable on the configured PATH without spawning it. */
export function findIflowOnPath(options: LaunchProbeOptions = {}): string | undefined {
  const env = options.env ?? process.env;
  const platform = options.platform ?? process.platform;
  const isFile = options.isFile ?? defaultIsFile;
  const pathValue = Object.entries(env).find(([key]) => key.toLowerCase() === "path")?.[1] ?? "";
  const names = platform === "win32" ? ["iflow.cmd", "iflow.exe", "iflow.bat", "iflow"] : ["iflow"];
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

/**
 * Launch resolution including the PATH probe.
 *
 * `resolveIflowLaunch` never searches PATH, so a PATH-only installation would
 * look missing to a delivery that checked the returned command only. Delivery
 * and diagnostics use this wrapper; the bare resolver stays available for probes
 * that must not touch the file system beyond the documented npm layout.
 */
export function resolveIflowLaunchTarget(options: LaunchProbeOptions = {}): IflowLaunch {
  const launch = resolveIflowLaunch(options);
  if (launch.kind === "node-entry") return launch;
  const isFile = options.isFile ?? defaultIsFile;
  if (isFile(launch.command)) return launch;
  const onPath = findIflowOnPath(options);
  return onPath ? { kind: "command", command: onPath } : launch;
}

/** True when the npm global layout or a PATH shim actually exists on this machine. */
export function isIflowCliInstalled(options: LaunchProbeOptions = {}): boolean {  const launch = resolveIflowLaunch(options);
  if (launch.kind === "node-entry") return true;
  const env = options.env ?? process.env;
  const isFile = options.isFile ?? defaultIsFile;
  const candidates = [launch.command, findIflowOnPath({ ...options, env, isFile })];
  return candidates.some(candidate => Boolean(candidate) && isFile(candidate!));
}

/** JSON array or shell-like text, matching how the other CLI adapters accept custom argv. */
export function parseIflowArgumentTemplate(raw: string | undefined): string[] {
  const value = raw?.trim();
  if (!value) return [];
  try {
    const parsed = JSON.parse(value) as unknown;
    if (Array.isArray(parsed) && parsed.every(item => typeof item === "string")) return parsed;
  } catch {
    // Fall through to shell-like splitting.
  }
  return splitArguments(value);
}

function splitArguments(value: string): string[] {
  const args: string[] = [];
  let current = "";
  let quote: "'" | "\"" | null = null;
  let escaping = false;
  for (const char of value) {
    if (escaping) {
      current += char;
      escaping = false;
      continue;
    }
    if (char === "\\") {
      escaping = true;
      continue;
    }
    if ((char === "'" || char === "\"") && quote === null) {
      quote = char;
      continue;
    }
    if (quote === char) {
      quote = null;
      continue;
    }
    if (!quote && /\s/.test(char)) {
      if (current) {
        args.push(current);
        current = "";
      }
      continue;
    }
    current += char;
  }
  if (current) args.push(current);
  return args;
}

/**
 * Session-resume argv comes from configuration only.
 *
 * The shipped 0.5.19 bundle defines `-r, --resume` ("Resume conversation from a
 * specific session file") and treats a string value as the non-interactive
 * session address, which is the shape this adapter needs. That was read from the
 * published package, but no iFlow CLI is installed on the authoring machine, so
 * the flag has never been executed here: the adapter therefore ships an empty
 * default and refuses to deliver into a bound session until the user confirms
 * the template.
 */
export function resolveIflowResumeArgs(raw: string | undefined): string[] {
  return parseIflowArgumentTemplate(raw);
}

/** Headless prompt shape. `-p/--prompt` is the documented non-interactive entry. */
export function resolveIflowPromptArgs(raw: string | undefined): string[] {
  const parsed = parseIflowArgumentTemplate(raw);
  return parsed.length > 0 ? parsed : ["--prompt", "{prompt}"];
}

export const IFLOW_RESUME_ARG_PRESETS: readonly string[] = [
  '["--resume","{sessionId}"]',
  '["-r","{sessionId}"]'
];

export function parseIflowApprovalMode(value: string | undefined): IflowApprovalMode | "" {
  const normalized = value?.trim().toLowerCase();
  if (!normalized) return "";
  if (normalized === "yolo" || normalized === "yes" || normalized === "true") return "yolo";
  if (normalized === "default") return "default";
  if (normalized === "plan") return "plan";
  if (normalized === "auto-edit" || normalized === "autoedit" || normalized === "auto_edit") return "auto-edit";
  return "";
}

/** Approval flags are the CLI's own booleans; no `--approval-mode` value syntax exists. */
export function iflowApprovalArgs(mode: IflowApprovalMode | ""): string[] {
  switch (mode) {
    case "yolo": return ["--yolo"];
    case "default": return ["--default"];
    case "plan": return ["--plan"];
    case "auto-edit": return ["--autoEdit"];
    default: return [];
  }
}

export type IflowDeliveryFailureCode =
  | "IFLOW_HOME_MISSING"
  | "IFLOW_CLI_MISSING"
  | "IFLOW_NOT_LOGGED_IN"
  | "IFLOW_WORKSPACE_MISSING"
  | "IFLOW_WORKSPACE_NOT_FOUND"
  | "IFLOW_SESSION_NOT_FOUND"
  | "IFLOW_RESUME_UNVERIFIED"
  | "IFLOW_SPAWN_FAILED"
  | "IFLOW_TIMEOUT"
  | "IFLOW_CANCELLED"
  | "IFLOW_EXIT_ERROR";

export type IflowDeliveryFailure = Error & Readonly<{ code: IflowDeliveryFailureCode; repair: string }>;

export function iflowFailure(code: IflowDeliveryFailureCode, message: string, repair: string): IflowDeliveryFailure {
  return Object.assign(new Error(message), { code, repair });
}

export function isIflowDeliveryFailure(error: unknown): error is IflowDeliveryFailure {
  return error instanceof Error
    && typeof (error as { code?: unknown }).code === "string"
    && typeof (error as { repair?: unknown }).repair === "string";
}

export function iflowSessionRecordPath(home: string, projectKey: string, sessionId: string): string {
  return path.join(home, "projects", projectKey, `${sessionId}.jsonl`);
}

/**
 * Confirms the exact bound session exists for the workspace this delivery will
 * use. The project key is derived from the configured cwd, so a mismatched
 * directory is reported as a missing session instead of a silent new session.
 */
export function verifyIflowSessionRecord(
  home: string,
  projectKey: string,
  sessionId: string
): { path: string; exists: boolean; size: number } {
  const recordPath = iflowSessionRecordPath(home, projectKey, sessionId);
  const stats = safeStat(recordPath);
  return { path: recordPath, exists: Boolean(stats?.isFile()), size: stats?.isFile() ? stats.size : 0 };
}

export type IflowInvocation = Readonly<{
  command: string;
  args: string[];
  useCommandScript: boolean;
  mode: "resume" | "create";
  sessionId: string;
}>;

export type IflowInvocationInput = Readonly<{
  cliPath: string;
  workspace: string;
  sessionId: string;
  resumeArgs: readonly string[];
  promptArgs: readonly string[];
  approvalArgs?: readonly string[];
  model?: string;
  prompt: string;
  platform?: NodeJS.Platform;
}>;

/**
 * Builds the argv for one delivery.
 *
 * A bound session without a confirmed resume template is an error, never a
 * silent new session: creating a fresh conversation would lose the user's
 * context while looking like a successful delivery.
 */
export function buildIflowInvocation(input: IflowInvocationInput): IflowInvocation {
  const workspace = input.workspace.trim();
  const sessionId = input.sessionId.trim();
  if (!workspace) {
    throw iflowFailure(
      "IFLOW_WORKSPACE_MISSING",
      "未指定 iFlow 工作目录。",
      "在路线配置中选择项目目录（iflowCwd）；iFlow 的会话按工作目录分项目存放，没有目录就无法定位会话。"
    );
  }
  if (sessionId && input.resumeArgs.length === 0) {
    throw iflowFailure(
      "IFLOW_RESUME_UNVERIFIED",
      "已绑定 iFlow 会话，但没有配置经确认的会话续接参数，RabiRoute 不会改用新会话投递。",
      `先在有 CLI 的机器执行 iflow --help 确认续接参数（发行版 0.5.19 的包内定义为 -r/--resume <会话>），再把模板写入路线字段 iflowResumeArgs（IFLOW_RESUME_ARGS），例如 ["--resume","{sessionId}"]。`
    );
  }
  const expand = (template: string): string =>
    template.replace(/\{sessionId\}/g, sessionId).replace(/\{prompt\}/g, input.prompt).replace(/\{cwd\}/g, workspace);
  const args = [
    ...input.resumeArgs,
    ...input.promptArgs,
    ...(input.approvalArgs ?? []),
    ...(input.model?.trim() ? ["--model", input.model.trim()] : [])
  ].map(expand);
  // A prompt template without the placeholder still has to carry the message exactly once.
  if (!args.includes(input.prompt)) args.push(input.prompt);
  const extension = path.extname(input.cliPath).toLowerCase();
  const useCommandScript = (input.platform ?? process.platform) === "win32" && (extension === ".cmd" || extension === ".bat");
  return { command: input.cliPath, args, useCommandScript, mode: sessionId ? "resume" : "create", sessionId };
}

/** Fixed instruction a Windows `.cmd` shim receives; the real message stays in a private file. */
export const IFLOW_PROMPT_PICKUP_INSTRUCTION =
  `Read the UTF-8 task at the file path in environment variable ${IFLOW_PROMPT_PICKUP_VARIABLE}, then follow all instructions in that file.`;

export type IflowDeliveryPlan = Readonly<{
  launch: IflowLaunch;
  args: string[];
  useCommandScript: boolean;
  mode: "resume" | "create";
  sessionId: string;
  prompt: string;
  home: string;
  projectKey: string;
  workspace: string;
  sessionRecordPath: string;
  sessionRecordSize: number;
}>;

export type IflowDeliveryPlanInput = Readonly<{
  message: string;
  launch: IflowLaunch;
  home: string;
  workspace: string;
  sessionId: string;
  resumeTemplate: string;
  promptTemplate: string;
  approvalMode: string;
  model: string;
  sessionRecordExists?: (recordPath: string) => boolean;
  directoryExists?: (directory: string) => boolean;
}>;

/**
 * Validates the target and prepares argv without executing anything.
 *
 * Order is deliberate: an unconfirmed resume template is reported before the
 * session lookup, because "no confirmed way to address this session" is a
 * configuration gap the user must fix, not a missing session.
 */
export function planIflowDelivery(input: IflowDeliveryPlanInput): IflowDeliveryPlan {
  const workspace = input.workspace.trim();
  if (!workspace) {
    throw iflowFailure(
      "IFLOW_WORKSPACE_MISSING",
      "未指定 iFlow 工作目录。",
      "在路线配置中选择项目目录（iflowCwd）；iFlow 的会话按工作目录分项目存放。"
    );
  }
  const directoryExists = input.directoryExists ?? ((directory: string) => {
    try { return fs.statSync(directory).isDirectory(); } catch { return false; }
  });
  if (!directoryExists(workspace)) {
    throw iflowFailure(
      "IFLOW_WORKSPACE_NOT_FOUND",
      `iFlow 工作目录不存在：${workspace}`,
      "在路线配置中重新选择本机存在的项目目录；目录不在本机时先挂载或改用该机器上的路径。"
    );
  }

  const sessionId = input.sessionId.trim();
  const resumeArgs = resolveIflowResumeArgs(input.resumeTemplate);
  if (sessionId && resumeArgs.length === 0) {
    throw iflowFailure(
      "IFLOW_RESUME_UNVERIFIED",
      "已绑定 iFlow 会话，但没有配置经确认的会话续接参数，RabiRoute 不会改用新会话投递。",
      `先执行 iflow --help 确认会话续接参数（发行版 0.5.19 的包内定义为 -r/--resume <会话>），再把模板写入路线字段 iflowResumeArgs（IFLOW_RESUME_ARGS），例如 ["--resume","{sessionId}"]。`
    );
  }

  const projectKey = iflowProjectKey(workspace);
  const sessionRecordPath = sessionId ? iflowSessionRecordPath(input.home, projectKey, sessionId) : "";
  const recordExists = input.sessionRecordExists ?? ((recordPath: string) => {
    try { return fs.statSync(recordPath).isFile(); } catch { return false; }
  });
  if (sessionId && !recordExists(sessionRecordPath)) {
    throw iflowFailure(
      "IFLOW_SESSION_NOT_FOUND",
      `在 ${projectKey} 项目下找不到会话 ${sessionId} 的记录文件。`,
      `确认工作目录与会话所属项目一致（会话记录应位于 ${sessionRecordPath}）；必要时重新扫描会话后重新绑定。`
    );
  }

  const scriptLaunch = input.launch.kind === "command" && input.launch.command.toLowerCase().endsWith(".cmd")
    || input.launch.kind === "command" && input.launch.command.toLowerCase().endsWith(".bat");
  const longMessage = input.message.length > MAX_INLINE_PROMPT_LENGTH;
  const prompt = scriptLaunch || longMessage ? IFLOW_PROMPT_PICKUP_INSTRUCTION : input.message;
  const invocation = buildIflowInvocation({
    cliPath: input.launch.kind === "command" ? input.launch.command : input.launch.entryPath,
    workspace,
    sessionId,
    resumeArgs,
    promptArgs: resolveIflowPromptArgs(input.promptTemplate),
    approvalArgs: iflowApprovalArgs(parseIflowApprovalMode(input.approvalMode)),
    model: input.model,
    prompt
  });
  const size = sessionId ? verifyIflowSessionRecord(input.home, projectKey, sessionId).size : 0;
  return {
    launch: input.launch,
    args: invocation.args,
    useCommandScript: scriptLaunch,
    mode: invocation.mode,
    sessionId,
    prompt,
    home: input.home,
    projectKey,
    workspace,
    sessionRecordPath,
    sessionRecordSize: size
  };
}

export type IflowFailureClass =
  | "not-installed"
  | "auth"
  | "session"
  | "input"
  | "workspace"
  | "timeout"
  | "cancelled"
  | "turn";

export type IflowFailure = { class: IflowFailureClass; message: string; repair: string };

/**
 * Turns a native run into an actionable classification.
 *
 * The CLI has no documented machine-readable output mode in the shipped bundle,
 * so failures are read from the exit code plus stderr/stdout text only.
 */
export function classifyIflowFailure(input: Readonly<{
  exitCode: number | null;
  stderr?: string;
  stdout?: string;
  timedOut?: boolean;
  cancelled?: boolean;
}>): IflowFailure | undefined {
  if (input.cancelled) {
    return { class: "cancelled", message: "iFlow CLI 被取消。", repair: "确认取消来源后重新投递。" };
  }
  if (input.timedOut) {
    return {
      class: "timeout",
      message: "iFlow CLI 在超时时间内没有结束。",
      repair: "确认该会话没有卡在交互提示上；必要时提高超时时间或把审批模式改为 yolo。"
    };
  }
  if (input.exitCode === 0 || input.exitCode === null) return undefined;
  const detail = `${input.stderr ?? ""}`.trim() || `${input.stdout ?? ""}`.trim();
  const lowered = detail.toLowerCase();
  if (
    lowered.includes("not logged in")
    || lowered.includes("unauthorized")
    || lowered.includes("authentication")
    || lowered.includes("invalid api key")
    || lowered.includes("401")
    || lowered.includes("please set auth")
  ) {
    return {
      class: "auth",
      message: "iFlow CLI 没有可用的登录凭据。",
      repair: `运行一次 iflow 完成登录，或在运行 Rabi 的环境里设置 ${IFLOW_API_KEY_ENV}。`
    };
  }
  if (lowered.includes("session not found") || (lowered.includes("session") && lowered.includes("not found"))) {
    return {
      class: "session",
      message: "iFlow CLI 无法定位该会话。",
      repair: "在设置里重新扫描会话并重新选择；会话记录文件可能已被清理。"
    };
  }
  if (lowered.includes("enoent") || lowered.includes("不是内部或外部命令") || lowered.includes("command not found")) {
    return {
      class: "not-installed",
      message: "找不到 iFlow CLI 可执行入口。",
      repair: `执行 ${IFLOW_CLI_INSTALL_COMMAND}，或在设置里填写 iflow.cmd 的完整路径。`
    };
  }
  if (/node(?:\.exe)?: no such file|enoent.*node_modules|syntaxerror/.test(lowered)) {
    return {
      class: "not-installed",
      message: "iFlow CLI 的 Node 入口无法执行。",
      repair: "确认 Node.js ≥ 20 可用，并重新安装 iFlow CLI。"
    };
  }
  return {
    class: "turn",
    message: detail || `iFlow CLI 以退出码 ${input.exitCode} 结束。`,
    repair: "查看该次投递记录的 stdout/stderr 摘要，确认登录、目录与会话后重试。"
  };
}

export type IflowDiscovery = {
  home: string;
  homeSource: IflowHomeSource;
  homeExists: boolean;
  entries: string[];
  projects: IflowProjectRecord[];
  sessions: IflowSessionCandidate[];
  warnings: string[];
};

export function discoverIflow(
  resolution: IflowHomeResolution,
  options: Readonly<{ limit?: number }> = {}
): IflowDiscovery {
  const home = resolution.home;
  const homeExists = Boolean(safeStat(home));
  const warnings: string[] = [];
  const entries = homeExists ? detectIflowEntries(home) : [];
  const projects = homeExists ? readIflowProjects(home) : [];
  const scanned = homeExists ? readIflowSessions(home, options) : { sessions: [], warnings: [] };
  warnings.push(...scanned.warnings);
  if (!homeExists) {
    warnings.push(`未发现 iFlow CLI 数据目录（${home}）。先安装 CLI 并运行一次 iflow，才会出现项目与会话记录。`);
  } else if (entries.length === 0) {
    warnings.push(`iFlow 数据目录 ${home} 为空：CLI 装好但还没有运行过任何会话。`);
  }
  return { home, homeSource: resolution.source, homeExists, entries, projects, sessions: scanned.sessions, warnings };
}

/** Segments this package could not verify against a running CLI on the authoring machine. */
export function describeIflowUnverified(): string[] {
  return [
    "会话续接参数（-r/--resume <会话>）来自 npm 发行版 0.5.19 的包内定义，本机没有安装 CLI，未真实执行。",
    "同一会话连续两次投递未验证：需要本机安装 CLI 后跑两次跟踪会话记录文件。",
    "非交互模式的 stdout 结构未验证：本包只把它当文本摘要记录，不按 JSON 解析。",
    "登录状态只按凭据文件与环境变量判断；settings.json 里的认证方式字段名未经真实文件确认。"
  ];
}
