import fs from "node:fs";
import os from "node:os";
import path from "node:path";

/**
 * Pure Gemini CLI contract layer.
 *
 * Everything here reads only documented Gemini CLI locations and stays free of
 * host-api imports so it can be exercised by `node --test` without a Manager.
 *
 * Ownership: the Gemini CLI process owns its sessions, credentials and config.
 * RabiRoute only reads their on-disk contract, or asks the official CLI to
 * start/resume a session. Nothing here writes user-level configuration.
 */

/** Directories that belong to the already-adapted Google Antigravity products. */
export const ANTIGRAVITY_OWNED_DIRS = ["antigravity", "antigravity-cli", "config"] as const;

/** Files Gemini CLI itself creates directly under `~/.gemini`. */
export const GEMINI_CLI_OWNED_ENTRIES = [
  "settings.json",
  "projects.json",
  "oauth_creds.json",
  "google_accounts.json",
  "installation_id",
  "trustedFolders.json",
  "tmp",
  "history",
  "commands",
  "skills",
  "agents",
  "extensions",
  "policies",
  ".env"
] as const;

export const GEMINI_CLI_PACKAGE = "@google/gemini-cli";
export const GEMINI_CLI_INSTALL_COMMAND = `npm install -g ${GEMINI_CLI_PACKAGE}`;
export const GEMINI_CLI_DOC_URL = "https://github.com/google-gemini/gemini-cli#readme";
export const GEMINI_CLI_AUTH_DOC_URL = "https://raw.githubusercontent.com/google-gemini/gemini-cli/main/docs/get-started/authentication.mdx";
export const GEMINI_CLI_API_KEY_URL = "https://aistudio.google.com/app/apikey";
export const GEMINI_CLI_TRUSTED_APPROVAL_MODES = ["default", "auto_edit", "yolo", "plan"] as const;
export const GEMINI_CLI_OUTPUT_FORMATS = ["text", "json", "stream-json"] as const;

/** Headless exit codes published by the CLI (`packages/core/src/utils/exitCodes.ts`). */
export const GEMINI_CLI_EXIT_CODES = {
  SUCCESS: 0,
  FATAL_AUTHENTICATION_ERROR: 41,
  FATAL_INPUT_ERROR: 42,
  FATAL_CONFIG_ERROR: 52,
  FATAL_CANCELLATION_ERROR: 130
} as const;

/** Windows command lines are limited to 32767 characters; stay well below it. */
export const MAX_INLINE_PROMPT_LENGTH = 2000;

export type GeminiAuthMethod = "gemini-api-key" | "vertex-ai" | "google-api-key" | "google-cloud-assist" | "google-oauth" | "none";

export type GeminiAuthState = {
  required: boolean;
  loggedIn: boolean;
  method: GeminiAuthMethod;
  loginUrl?: string;
  message: string;
  /** Read-only facts that explain the verdict; never contains secret values. */
  details: string[];
};

export type GeminiSessionCandidate = {
  /** Full Gemini CLI session UUID; the only value `--resume` accepts as an identity. */
  id: string;
  name: string;
  projectPath?: string;
  projectSlug?: string;
  transcriptPath?: string;
  updatedAt?: string;
  /** Gemini CLI derives names automatically; a user edit is not detectable. */
  userNamed: boolean;
};

export type GeminiProjectCandidate = {
  label: string;
  path: string;
  slug: string;
  exists: boolean;
  sessionCount: number;
};

export type GeminiDiscovery = {
  geminiHome: string;
  geminiHomeExists: boolean;
  antigravityDirs: string[];
  geminiCliEntries: string[];
  looksLikeAntigravityOnly: boolean;
  projects: GeminiProjectCandidate[];
  sessions: GeminiSessionCandidate[];
  warnings: string[];
};

type Environment = Record<string, string | undefined>;

/**
 * Gemini CLI stores its global state under the OS home directory (`os.homedir()`
 * → `~/.gemini`). There is no environment override for that location, so callers
 * may only inject a different home for tests.
 */
export function resolveGeminiHome(_env: Environment = process.env, home: string = os.homedir()): string {
  return path.join(home, ".gemini");
}

/** Gemini CLI normalizes Windows paths to lowercase before comparing them. */
export function normalizeProjectPath(value: string | undefined): string {
  const trimmed = value?.trim();
  if (!trimmed) return "";
  const resolved = path.resolve(trimmed).replace(/\\/g, "/").replace(/\/+$/, "");
  return process.platform === "win32" ? resolved.toLowerCase() : resolved;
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

function safeReadFirstJsonLine(filePath: string): Record<string, unknown> | undefined {
  let file: number | undefined;
  try {
    file = fs.openSync(filePath, "r");
    const chunk = Buffer.allocUnsafe(8192);
    const decoder = new TextDecoder();
    let pending = "";
    while (true) {
      const bytes = fs.readSync(file, chunk);
      pending += decoder.decode(chunk.subarray(0, bytes), { stream: bytes > 0 });
      const lines = pending.split("\n");
      pending = lines.pop() ?? "";
      if (bytes === 0) lines.push(pending);
      const first = lines.find(line => line.trim());
      if (first) {
        const parsed = JSON.parse(first) as unknown;
        return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed as Record<string, unknown> : undefined;
      }
      if (bytes === 0) return;
    }
  } catch {
    return;
  } finally {
    if (file !== undefined) fs.closeSync(file);
  }
}

function listDirectory(directory: string): fs.Dirent[] {
  try {
    return fs.readdirSync(directory, { withFileTypes: true });
  } catch {
    return [];
  }
}

/** `~/.gemini` entries that belong to Antigravity rather than Gemini CLI. */
export function detectAntigravityDirectories(geminiHome: string): string[] {
  return ANTIGRAVITY_OWNED_DIRS.filter(name => {
    try {
      return fs.statSync(path.join(geminiHome, name)).isDirectory();
    } catch {
      return false;
    }
  });
}

/** Gemini CLI entries actually present, ignoring everything Antigravity owns. */
export function detectGeminiCliEntries(geminiHome: string): string[] {
  const present: string[] = [];
  for (const name of GEMINI_CLI_OWNED_ENTRIES) {
    try {
      fs.statSync(path.join(geminiHome, name));
      present.push(name);
    } catch {
      // absent
    }
  }
  return present;
}

type ProjectsRegistry = { projects?: Record<string, string> };

/**
 * `~/.gemini/projects.json` maps a normalized absolute project path to a slug.
 * Real files use lowercase Windows paths with backslashes; comparison always
 * goes through {@link normalizeProjectPath}.
 */
export function readProjectsRegistry(geminiHome: string): Record<string, string> {
  return projectsFromRegistry(safeReadJson<ProjectsRegistry>(path.join(geminiHome, "projects.json")));
}

function projectsFromRegistry(registry: ProjectsRegistry | undefined): Record<string, string> {
  if (!registry || typeof registry.projects !== "object" || registry.projects === null) return {};
  const projects: Record<string, string> = {};
  for (const [projectPath, slug] of Object.entries(registry.projects)) {
    if (typeof slug !== "string" || !/^[a-z0-9-]+$/.test(slug)) continue;
    projects[projectPath] = slug;
  }
  return projects;
}

function readProjectRootMarker(geminiHome: string, slug: string): string | undefined {
  const text = safeReadText(path.join(geminiHome, "tmp", slug, ".project_root"));
  const trimmed = text?.trim();
  return trimmed ? trimmed : undefined;
}

/** Latest recorded activity for a chat file; the file name is not an identity. */
function sessionTimestamp(metadata: Record<string, unknown>): string | undefined {
  for (const key of ["lastUpdated", "startTime"]) {
    const value = metadata[key];
    if (typeof value === "string" && value.trim()) return value.trim();
  }
  return undefined;
}

function fileTimestamp(filePath: string): string | undefined {
  try {
    return fs.statSync(filePath).mtime.toISOString();
  } catch {
    return undefined;
  }
}

function firstUserText(metadata: Record<string, unknown>): string {
  const summary = metadata.summary;
  if (typeof summary === "string" && summary.trim()) return summary.trim();
  const messages = metadata.messages;
  if (Array.isArray(messages)) {
    for (const message of messages) {
      if (!message || typeof message !== "object") continue;
      const record = message as Record<string, unknown>;
      if (record.type !== "user") continue;
      const text = contentToText(record.content).trim();
      if (text) return text;
    }
  }
  return "";
}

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

function chatFile(entry: fs.Dirent): boolean {
  return entry.isFile() && (entry.name.endsWith(".jsonl") || entry.name.endsWith(".json"));
}

function sessionCandidate(metadata: Record<string, unknown> | undefined, projectSlug: string, projectPath?: string) {
  const id = typeof metadata?.sessionId === "string" ? metadata.sessionId.trim() : "";
  // Subagent transcripts live beside the parent but are not resumable sessions.
  if (!id || !metadata || metadata.kind === "subagent") return undefined;
  return {
    id, name: trimSessionName(firstUserText(metadata), id.slice(0, 8)), projectPath: projectPath || undefined,
    projectSlug, updatedAt: sessionTimestamp(metadata), userNamed: false
  } satisfies GeminiSessionCandidate;
}

function byLastActivity(left: GeminiSessionCandidate, right: GeminiSessionCandidate) {
  return (right.updatedAt ?? "").localeCompare(left.updatedAt ?? "");
}

/**
 * Reads Gemini CLI sessions from `~/.gemini/tmp/<slug>/chats/`.
 *
 * `~/.gemini/config/` belongs to Antigravity and is never inspected: it holds
 * Antigravity project JSON files whose names look similar but are unrelated.
 */
export function readGeminiSessions(geminiHome: string, options: { includeConflicts?: boolean } = {}): { sessions: GeminiSessionCandidate[]; warnings: string[] } {
  const warnings: string[] = [];
  const registry = readProjectsRegistry(geminiHome);
  const slugToProjectPath = new Map<string, string>();
  for (const [projectPath, slug] of Object.entries(registry)) slugToProjectPath.set(slug, projectPath);
  const tmpDir = path.join(geminiHome, "tmp");
  const slugDirs = listDirectory(tmpDir).filter(entry => entry.isDirectory()).map(entry => entry.name);
  const sessions: GeminiSessionCandidate[] = [];
  const seen = new Set<string>();

  for (const slug of slugDirs) {
    const projectPath = readProjectRootMarker(geminiHome, slug) ?? slugToProjectPath.get(slug);
    const chatsDir = path.join(tmpDir, slug, "chats");
    for (const entry of listDirectory(chatsDir)) {
      if (!chatFile(entry)) continue;
      const filePath = path.join(chatsDir, entry.name);
      const metadata = entry.name.endsWith(".json") ? safeReadJson<Record<string, unknown>>(filePath) : safeReadFirstJsonLine(filePath);
      const session = sessionCandidate(metadata, slug, projectPath);
      if (!session || (!options.includeConflicts && seen.has(session.id))) continue;
      seen.add(session.id);
      session.updatedAt ??= fileTimestamp(filePath);
      sessions.push(options.includeConflicts ? { ...session, transcriptPath: filePath } : session);
    }
  }

  sessions.sort(byLastActivity);
  if (slugDirs.length > 0 && sessions.length === 0) {
    warnings.push("已发现 Gemini CLI 项目临时目录，但其中没有可续投的会话记录。");
  }
  const withoutProject = sessions.filter(session => !session.projectPath);
  if (withoutProject.length > 0) {
    warnings.push(`有 ${withoutProject.length} 个会话缺少项目目录记录，无法确定 --resume 的工作目录；请重新扫描或改用已登记的项目目录。`);
  }
  return { sessions, warnings };
}

async function optionalFile<T>(read: () => Promise<T>, signal?: AbortSignal): Promise<T | undefined> {
  signal?.throwIfAborted();
  try {
    const value = await read();
    signal?.throwIfAborted();
    return value;
  } catch {
    signal?.throwIfAborted();
    return undefined;
  }
}

async function readChatHeader(file: string, signal?: AbortSignal): Promise<Record<string, unknown> | undefined> {
  if (file.endsWith(".json")) return JSON.parse(await fs.promises.readFile(file, { encoding: "utf8", signal }));
  const handle = await fs.promises.open(file, "r");
  try {
    for await (const line of handle.readLines({ signal })) {
      signal?.throwIfAborted();
      if (line.trim()) return JSON.parse(line.trimStart());
    }
  } finally {
    await handle.close();
  }
}

/** Native reads retain conflicts so the caller can exclude every ambiguous ID. */
export async function readNativeGeminiSessions(home: string, signal?: AbortSignal): Promise<GeminiSessionCandidate[]> {
  const tmp = path.join(home, "tmp");
  const dirs = async (dir: string) => await optionalFile(() => fs.promises.readdir(dir, { withFileTypes: true }), signal) ?? [];
  const projects = (await dirs(tmp)).filter(entry => entry.isDirectory());
  if (!projects.length) return [];
  const registry = await optionalFile(async () => JSON.parse(
    await fs.promises.readFile(path.join(home, "projects.json"), { encoding: "utf8", signal })
  ) as ProjectsRegistry, signal);
  const roots = new Map(Object.entries(projectsFromRegistry(registry)).map(([root, slug]) => [slug, root]));
  const sessions: GeminiSessionCandidate[] = [];
  for (const { name: slug } of projects) {
    const dir = path.join(tmp, slug, "chats");
    const entries = (await dirs(dir)).filter(chatFile);
    if (!entries.length) continue;
    const marker = await optionalFile(() => fs.promises.readFile(path.join(tmp, slug, ".project_root"), { encoding: "utf8", signal }), signal);
    const root = marker?.trim() || roots.get(slug);
    for (let i = 0; i < entries.length; i += 4) {
      signal?.throwIfAborted();
      const batch = await Promise.all(entries.slice(i, i + 4).map(async entry => {
        const file = path.join(dir, entry.name);
        const metadata = await optionalFile(() => readChatHeader(file, signal), signal);
        const session = sessionCandidate(metadata, slug, root);
        if (!session) return;
        session.updatedAt ??= await optionalFile(async () => (await fs.promises.stat(file)).mtime.toISOString(), signal);
        return { ...session, transcriptPath: file };
      }));
      for (const session of batch) if (session) sessions.push(session);
    }
  }
  signal?.throwIfAborted();
  return sessions.sort(byLastActivity);
}

export function readGeminiProjects(geminiHome: string, sessions: readonly GeminiSessionCandidate[]): GeminiProjectCandidate[] {
  const registry = readProjectsRegistry(geminiHome);
  const byPath = new Map<string, GeminiProjectCandidate>();
  for (const [projectPath, slug] of Object.entries(registry)) {
    byPath.set(normalizeProjectPath(projectPath), {
      label: path.basename(projectPath) || projectPath,
      path: projectPath,
      slug,
      exists: fs.existsSync(projectPath),
      sessionCount: 0
    });
  }
  for (const entry of listDirectory(path.join(geminiHome, "tmp"))) {
    if (!entry.isDirectory()) continue;
    const marker = readProjectRootMarker(geminiHome, entry.name);
    if (!marker) continue;
    const normalized = normalizeProjectPath(marker);
    if (!normalized || byPath.has(normalized)) continue;
    byPath.set(normalized, {
      label: path.basename(marker.replace(/\\/g, "/")) || marker,
      path: marker,
      slug: entry.name,
      exists: fs.existsSync(marker),
      sessionCount: 0
    });
  }
  for (const session of sessions) {
    if (!session.projectPath) continue;
    const project = byPath.get(normalizeProjectPath(session.projectPath));
    if (project) project.sessionCount += 1;
  }
  return [...byPath.values()].sort((left, right) => right.sessionCount - left.sessionCount || left.label.localeCompare(right.label));
}

function isTruthyFlag(value: string | undefined): boolean {
  const normalized = value?.trim().toLowerCase();
  return normalized === "1" || normalized === "true" || normalized === "yes";
}

/**
 * Decides whether a headless run can authenticate without an interactive login.
 *
 * Headless mode reuses a cached credential when one exists; otherwise it needs
 * an environment-provided method (documented in the official authentication
 * guide). Nothing here reads or reports the secret value itself.
 */
export function readGeminiAuthState(geminiHome: string, env: Environment = process.env): GeminiAuthState {
  const details: string[] = [];
  const loginUrl = GEMINI_CLI_API_KEY_URL;

  if (env.GEMINI_API_KEY?.trim()) {
    details.push("已从环境变量 GEMINI_API_KEY 取得 Gemini API Key。");
    return { required: true, loggedIn: true, method: "gemini-api-key", loginUrl, message: "通过 Gemini API Key 认证（环境变量）。", details };
  }
  if (isTruthyFlag(env.GOOGLE_GENAI_USE_VERTEXAI)) {
    const hasProject = Boolean(env.GOOGLE_CLOUD_PROJECT?.trim() || env.GOOGLE_CLOUD_PROJECT_ID?.trim());
    const hasCredential = Boolean(env.GOOGLE_API_KEY?.trim() || env.GOOGLE_APPLICATION_CREDENTIALS?.trim());
    details.push(hasProject ? "已启用 Vertex AI 并设置云项目。" : "已启用 Vertex AI，但未设置 GOOGLE_CLOUD_PROJECT。");
    if (hasCredential) details.push("已发现 Vertex AI 凭据环境变量。");
    return {
      required: true,
      loggedIn: hasProject && hasCredential,
      method: "vertex-ai",
      loginUrl: "https://cloud.google.com/vertex-ai/docs/authentication",
      message: hasProject && hasCredential
        ? "通过 Vertex AI 认证（环境变量）。"
        : "已选择 Vertex AI，但缺少 GOOGLE_CLOUD_PROJECT 或凭据变量。",
      details
    };
  }
  if (isTruthyFlag(env.GOOGLE_GENAI_USE_GCA)) {
    details.push("已启用 Google Cloud Assist（GOOGLE_GENAI_USE_GCA）。");
    const project = env.GOOGLE_CLOUD_PROJECT?.trim() || env.GOOGLE_CLOUD_PROJECT_ID?.trim();
    if (project) details.push("已设置 GOOGLE_CLOUD_PROJECT。");
    return {
      required: true,
      loggedIn: Boolean(project),
      method: "google-cloud-assist",
      loginUrl: "https://cloud.google.com/gemini/docs/discover/set-up-gemini",
      message: project ? "通过 Google Cloud Assist 认证。" : "已选择 Google Cloud Assist，但缺少 GOOGLE_CLOUD_PROJECT。",
      details
    };
  }
  if (env.GOOGLE_API_KEY?.trim()) {
    details.push("已从环境变量 GOOGLE_API_KEY 取得云端 API Key。");
    return { required: true, loggedIn: true, method: "google-api-key", loginUrl, message: "通过 GOOGLE_API_KEY 认证（环境变量）。", details };
  }

  const oauthPath = path.join(geminiHome, "oauth_creds.json");
  const oauth = safeReadJson<Record<string, unknown>>(oauthPath);
  if (oauth) {
    const hasRefresh = typeof oauth.refresh_token === "string" && oauth.refresh_token.trim().length > 0;
    const hasAccess = typeof oauth.access_token === "string" && oauth.access_token.trim().length > 0;
    if (hasRefresh || hasAccess) {
      details.push("已发现缓存的 Google 账号凭据（oauth_creds.json）。");
      const accounts = safeReadJson<{ active?: unknown }>(path.join(geminiHome, "google_accounts.json"));
      const active = typeof accounts?.active === "string" ? accounts.active.trim() : "";
      if (active) details.push(`当前 Google 账号：${active}`);
      return {
        required: true,
        loggedIn: true,
        method: "google-oauth",
        loginUrl: "https://accounts.google.com/",
        message: active ? `已用 Google 账号 ${active} 登录。` : "已发现缓存的 Google 账号登录凭据。",
        details
      };
    }
    details.push("oauth_creds.json 存在但没有可用的刷新令牌，可能需要重新登录。");
  }

  const settings = safeReadJson<{ security?: { auth?: { selectedType?: unknown } } }>(path.join(geminiHome, "settings.json"));
  const selectedType = settings?.security?.auth?.selectedType;
  if (typeof selectedType === "string" && selectedType.trim()) {
    details.push(`settings.json 记录的认证方式为 ${selectedType.trim()}，但没有可用的登录凭据。`);
    return {
      required: true,
      loggedIn: false,
      method: "none",
      loginUrl,
      message: "已有认证方式配置，但未发现可用登录凭据。",
      details
    };
  }

  details.push("未发现缓存的 Google 账号凭据，也没有可用的认证环境变量。");
  return {
    required: true,
    loggedIn: false,
    method: "none",
    loginUrl,
    message: "未登录。运行一次 gemini 完成 Google 账号登录，或设置 GEMINI_API_KEY。",
    details
  };
}

export type GeminiLaunch = { kind: "node-entry"; executable: string; entryPath: string } | { kind: "command"; command: string };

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

/**
 * Resolves how to start Gemini CLI.
 *
 * Preference order:
 * 1. explicit `GEMINI_CLI_BIN`;
 * 2. the npm global layout launched through the current Node binary, so no
 *    `.cmd` shim and no shell quoting is involved;
 * 3. the npm `.cmd` shim (Windows) or `gemini` on PATH.
 */
export function resolveGeminiLaunch(options: LaunchProbeOptions = {}): GeminiLaunch {
  const env = options.env ?? process.env;
  const platform = options.platform ?? process.platform;
  const isFile = options.isFile ?? defaultIsFile;
  const execPath = options.execPath ?? process.execPath;

  const configured = env.GEMINI_CLI_BIN?.trim();
  if (configured) {
    if (isFile(configured)) return { kind: "command", command: configured };
    const nearbyEntry = path.join(path.dirname(path.dirname(configured)), "node_modules", GEMINI_CLI_PACKAGE, "bundle", "gemini.js");
    if (isFile(nearbyEntry)) return { kind: "node-entry", executable: execPath, entryPath: nearbyEntry };
    return { kind: "command", command: configured };
  }

  const candidates: string[] = [];
  if (platform === "win32") {
    const appData = env.APPDATA?.trim();
    if (appData) {
      candidates.push(path.join(appData, "npm", "node_modules", GEMINI_CLI_PACKAGE, "bundle", "gemini.js"));
      candidates.push(path.join(appData, "npm", "gemini.cmd"));
    }
    const localAppData = env.LOCALAPPDATA?.trim();
    if (localAppData) {
      candidates.push(path.join(localAppData, "npm", "node_modules", GEMINI_CLI_PACKAGE, "bundle", "gemini.js"));
    }
  } else {
    const prefix = env.npm_config_prefix?.trim();
    if (prefix) candidates.push(path.join(prefix, "lib", "node_modules", GEMINI_CLI_PACKAGE, "bundle", "gemini.js"));
    candidates.push("/usr/local/lib/node_modules/" + GEMINI_CLI_PACKAGE + "/bundle/gemini.js");
    candidates.push("/opt/homebrew/lib/node_modules/" + GEMINI_CLI_PACKAGE + "/bundle/gemini.js");
    candidates.push(path.join(env.HOME?.trim() || os.homedir(), ".npm-global", "lib", "node_modules", GEMINI_CLI_PACKAGE, "bundle", "gemini.js"));
  }

  for (const candidate of candidates) {
    if (candidate.endsWith(".js") && isFile(candidate)) return { kind: "node-entry", executable: execPath, entryPath: candidate };
  }
  for (const candidate of candidates) {
    if (!candidate.endsWith(".js") && isFile(candidate)) return { kind: "command", command: candidate };
  }
  return { kind: "command", command: platform === "win32" ? "gemini.cmd" : "gemini" };
}

/** Finds the npm shim or native executable on the configured PATH without spawning it. */
export function findGeminiOnPath(options: LaunchProbeOptions = {}): string | undefined {
  const env = options.env ?? process.env;
  const platform = options.platform ?? process.platform;
  const isFile = options.isFile ?? defaultIsFile;
  const pathValue = Object.entries(env).find(([key]) => key.toLowerCase() === "path")?.[1] ?? "";
  const names = platform === "win32" ? ["gemini.cmd", "gemini.exe", "gemini.bat", "gemini"] : ["gemini"];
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

/** True when the npm global layout or a PATH shim actually exists on this machine. */
export function isGeminiCliInstalled(options: LaunchProbeOptions = {}): boolean {
  const launch = resolveGeminiLaunch(options);
  if (launch.kind === "node-entry") return true;
  const env = options.env ?? process.env;
  const isFile = options.isFile ?? defaultIsFile;
  const candidates = [launch.command, findGeminiOnPath({ ...options, env, isFile })];
  return candidates.some(candidate => Boolean(candidate) && isFile(candidate!));
}

export type GeminiArgInput = Readonly<{
  prompt: string;
  /** Resume this existing session ID; mutually exclusive with `newSessionId`. */
  sessionId?: string;
  /** Create the session with this caller-provided ID (first delivery). */
  newSessionId?: string;
  model?: string;
  approvalMode?: string;
  skipTrust?: boolean;
  outputFormat?: string;
}>;

export type GeminiArgPlan = { args: string[]; mode: "resume" | "create" };

/**
 * Builds the headless invocation.
 *
 * `--resume`, `--session-id` and `--session-file` are mutually exclusive in the
 * CLI, so exactly one addressing flag is emitted. `--prompt` forces
 * non-interactive mode, and `--output-format json` returns one JSON object.
 */
export function buildGeminiArgs(input: GeminiArgInput): GeminiArgPlan {
  const sessionId = input.sessionId?.trim();
  const newSessionId = input.newSessionId?.trim();
  if (sessionId && newSessionId) {
    throw new Error("--resume and --session-id are mutually exclusive; provide only one session address.");
  }
  const args: string[] = [];
  const outputFormat = input.outputFormat?.trim() || "json";
  args.push("--output-format", outputFormat);
  const approvalMode = input.approvalMode?.trim();
  if (approvalMode) args.push(`--approval-mode=${approvalMode}`);
  if (input.skipTrust !== false) args.push("--skip-trust");
  const model = input.model?.trim();
  if (model) args.push("--model", model);
  if (sessionId) args.push("--resume", sessionId);
  else if (newSessionId) args.push("--session-id", newSessionId);
  args.push("--prompt", input.prompt);
  return { args, mode: sessionId ? "resume" : "create" };
}

export type GeminiHeadlessResult = {
  response?: string;
  error?: string;
  /** Machine-readable code carried inside the headless JSON error object. */
  errorCode?: number;
  /** Session ID the CLI reported for this run; verified against the requested ID. */
  sessionId?: string;
  stats?: unknown;
  /** True when stdout was not the documented JSON object. */
  unparsedText?: string;
};

/**
 * Parses the headless JSON object returned by the CLI.
 *
 * Measured shape (0.73.0): `{ session_id, response?, stats?, error? }`, where
 * `error` is `{ type, message, code }`. The CLI reports the failure *inside* a
 * successful exit, so callers must read `errorCode` instead of trusting the
 * process exit code alone.
 */
export function parseGeminiHeadlessOutput(stdout: string): GeminiHeadlessResult {
  const text = stdout.trim();
  if (!text) return {};
  const attempt = (candidate: string): GeminiHeadlessResult | undefined => {
    try {
      const parsed = JSON.parse(candidate) as unknown;
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return undefined;
      const record = parsed as Record<string, unknown>;
      const response = typeof record.response === "string" ? record.response : undefined;
      const sessionIdValue = record.session_id ?? record.sessionId;
      const sessionId = typeof sessionIdValue === "string" && sessionIdValue.trim() ? sessionIdValue.trim() : undefined;
      const errorValue = record.error;
      let error: string | undefined;
      let errorCode: number | undefined;
      if (typeof errorValue === "string") error = errorValue;
      else if (errorValue && typeof errorValue === "object") {
        const message = (errorValue as { message?: unknown }).message;
        error = typeof message === "string" ? message : JSON.stringify(errorValue);
        const code = (errorValue as { code?: unknown }).code;
        if (typeof code === "number") errorCode = code;
        else if (typeof code === "string" && /^\d+$/.test(code.trim())) errorCode = Number(code.trim());
      }
      return { response, error, errorCode, sessionId, stats: record.stats };
    } catch {
      return undefined;
    }
  };
  const whole = attempt(text);
  if (whole) return whole;
  // Diagnostics may precede the JSON object; try the last balanced object line.
  const lines = text.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    const parsed = attempt(lines[index]!);
    if (parsed) return parsed;
  }
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start >= 0 && end > start) {
    const parsed = attempt(text.slice(start, end + 1));
    if (parsed) return parsed;
  }
  return { unparsedText: text };
}

export type GeminiFailureClass =
  | "not-installed"
  | "auth"
  | "input"
  | "config"
  | "cancelled"
  | "timeout"
  | "session"
  | "turn"
  | "result";

export type GeminiFailure = { class: GeminiFailureClass; message: string; repair: string };

/**
 * Turns a native run into an actionable classification.
 *
 * The CLI can report a fatal error inside a `0` exit when headless output is a
 * JSON object, so `errorCode` from that object takes precedence over the process
 * exit code. `--resume` failures surface as plain text with exit code 1.
 */
export function classifyGeminiFailure(input: Readonly<{
  exitCode: number | null;
  stderr?: string;
  stdout?: string;
  timedOut?: boolean;
  errorCode?: number;
}>): GeminiFailure | undefined {
  if (input.timedOut) {
    return {
      class: "timeout",
      message: "Gemini CLI 在超时时间内没有结束。",
      repair: "确认该会话没有卡在等待确认的交互提示；必要时提高超时时间或改用 --approval-mode=yolo。"
    };
  }
  const detail = `${input.stderr ?? ""}`.trim() || `${input.stdout ?? ""}`.trim();
  const lowered = detail.toLowerCase();
  const code = input.errorCode ?? input.exitCode;
  if (code === GEMINI_CLI_EXIT_CODES.SUCCESS) return undefined;
  if (code === GEMINI_CLI_EXIT_CODES.FATAL_AUTHENTICATION_ERROR) {
    return {
      class: "auth",
      message: "Gemini CLI 没有可用的登录凭据。",
      repair: "运行一次 gemini 完成 Google 账号登录，或在运行 Rabi 的环境里设置 GEMINI_API_KEY。"
    };
  }
  if (code === GEMINI_CLI_EXIT_CODES.FATAL_INPUT_ERROR) {
    if (lowered.includes("session")) {
      return {
        class: "session",
        message: "Gemini CLI 无法定位该会话 ID。",
        repair: "在设置里重新扫描会话并重新选择；会话文件可能已被清理（默认保留 30 天）。"
      };
    }
    return {
      class: "input",
      message: "Gemini CLI 认为本次参数无效。",
      repair: "检查模型名、审批模式和会话 ID 的取值；重新扫描后再试。"
    };
  }
  if (code === GEMINI_CLI_EXIT_CODES.FATAL_CONFIG_ERROR) {
    return {
      class: "config",
      message: "Gemini CLI 配置无法加载。",
      repair: "检查 ~/.gemini/settings.json 是否为合法 JSON，必要时在 CLI 中运行 /settings 修复。"
    };
  }
  if (code === GEMINI_CLI_EXIT_CODES.FATAL_CANCELLATION_ERROR) {
    return { class: "cancelled", message: "Gemini CLI 被取消。", repair: "确认取消来源后重新投递。" };
  }
  if (lowered.includes("resuming session") || lowered.includes("no previous sessions found") || lowered.includes("invalid session identifier")) {
    return {
      class: "session",
      message: "Gemini CLI 无法恢复该会话：该目录下没有匹配的会话记录。",
      repair: "确认工作目录与会话所属项目一致，重新扫描后重新绑定；必要时先在 CLI 里新建会话。"
    };
  }
  if (lowered.includes("enoent") || lowered.includes("not found") || lowered.includes("不是内部或外部命令")) {
    return {
      class: "not-installed",
      message: "找不到 Gemini CLI 可执行入口。",
      repair: `执行 ${GEMINI_CLI_INSTALL_COMMAND}，或在设置里填写 gemini.cmd 的完整路径。`
    };
  }
  return {
    class: "turn",
    message: detail || `Gemini CLI 以退出码 ${input.exitCode ?? "未知"} 结束。`,
    repair: "查看该次投递记录的 stderr 摘要，确认登录、目录与会话后重试。"
  };
}

export function newSessionId(): string {
  return globalThis.crypto.randomUUID();
}

/**
 * Explains why `~/.gemini` contains Antigravity data but no Gemini CLI data.
 * Scans must return this instead of presenting Antigravity sessions.
 */
export function describeAntigravityOnlyHome(discovery: Pick<GeminiDiscovery, "geminiHomeExists" | "antigravityDirs" | "geminiCliEntries">): string | undefined {
  if (!discovery.geminiHomeExists) return undefined;
  if (discovery.geminiCliEntries.length > 0) return undefined;
  if (discovery.antigravityDirs.length === 0) return undefined;
  return `~/.gemini 下只有 Antigravity 的数据（${discovery.antigravityDirs.join("、")}），没有 Gemini CLI 的配置、项目或会话记录。这些目录属于已单独适配的 Antigravity，不会被当作 Gemini CLI 会话。`;
}

export function discoverGemini(geminiHome: string): GeminiDiscovery {
  const geminiHomeExists = fs.existsSync(geminiHome);
  const antigravityDirs = detectAntigravityDirectories(geminiHome);
  const geminiCliEntries = detectGeminiCliEntries(geminiHome);
  const warnings: string[] = [];
  let sessions: GeminiSessionCandidate[] = [];
  if (geminiHomeExists) {
    const scanned = readGeminiSessions(geminiHome);
    sessions = scanned.sessions;
    warnings.push(...scanned.warnings);
  }
  const projects = readGeminiProjects(geminiHome, sessions);
  const antigravityOnly = describeAntigravityOnlyHome({ geminiHomeExists, antigravityDirs, geminiCliEntries });
  if (antigravityOnly) warnings.push(antigravityOnly);
  return { geminiHome, geminiHomeExists, antigravityDirs, geminiCliEntries, looksLikeAntigravityOnly: Boolean(antigravityOnly), projects, sessions, warnings };
}
