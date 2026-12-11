import fs from "node:fs";
import os from "node:os";
import path from "node:path";

/**
 * Pure Qwen Code contract layer.
 *
 * Everything here reads only documented Qwen Code locations and stays free of
 * host-api imports so it can be exercised by `node --test` without a Manager.
 *
 * Ownership: the `qwen` process owns its sessions, credentials and settings.
 * RabiRoute only reads their on-disk contract, or asks the official CLI to
 * start/resume a session. Nothing here writes user-level configuration, and no
 * daemon (`qwen serve`) is started or adopted.
 *
 * Qwen Code is a fork of the Gemini CLI, so the shapes are close but the
 * published contracts differ. Facts asserted here were read from the 0.29.7
 * package and its source, and the runtime-relevant ones were measured; each
 * measured fact is marked "measured" in the comment above it.
 */

/** npm package and executable contract measured from the 0.29.7 tarball. */
export const QWEN_CODE_PACKAGE = "@qwen-code/qwen-code";
/** The published bundle entry (`bin: {"qwen": "cli-entry.js"}`), not `bundle/gemini.js`. */
export const QWEN_CODE_ENTRY_BASENAME = "cli-entry.js";
export const QWEN_CODE_INSTALL_COMMAND = `npm install -g ${QWEN_CODE_PACKAGE}`;
export const QWEN_CODE_DOC_URL = "https://github.com/QwenLM/qwen-code#readme";
export const QWEN_CODE_AUTH_DOC_URL = "https://qwenlm.github.io/qwen-code-docs/en/users/configuration/auth/";
export const QWEN_CODE_HEADLESS_DOC_URL = "https://qwenlm.github.io/qwen-code-docs/en/users/features/headless/";

/**
 * Approval modes published by `--approval-mode` (measured via `--help`).
 * Note the hyphen in `auto-edit`: Gemini CLI spells the same mode `auto_edit`,
 * so a copied Gemini value is rejected by this CLI.
 */
export const QWEN_CODE_APPROVAL_MODES = ["plan", "default", "auto-edit", "auto", "yolo"] as const;
export const QWEN_CODE_OUTPUT_FORMATS = ["text", "json", "stream-json"] as const;

/**
 * Authentication types published by `--auth-type` (measured via `--help`), each
 * paired with the environment variable that satisfies it (source: `config/auth.ts`).
 */
export const QWEN_AUTH_ENV_BY_TYPE: Readonly<Record<string, string>> = {
  openai: "OPENAI_API_KEY",
  "openai-responses": "OPENAI_API_KEY",
  anthropic: "ANTHROPIC_API_KEY",
  gemini: "GEMINI_API_KEY",
  "vertex-ai": "GOOGLE_API_KEY",
  "qwen-oauth": "",
  "qwen-subscription": ""
};

/**
 * Windows command lines are limited to 32767 characters; stay well below it so
 * the message never has to be escaped into the argv of a `.cmd` shim.
 */
export const MAX_INLINE_PROMPT_LENGTH = 2000;

/** Files Qwen Code itself creates directly under its global directory. */
export const QWEN_CODE_OWNED_ENTRIES = [
  "settings.json",
  "oauth_creds.json",
  "google_accounts.json",
  "installation_id",
  "projects",
  "tmp",
  "debug",
  "history",
  "commands",
  "skills",
  "extensions",
  "workflows",
  "memory.md"
] as const;

export type QwenAuthMethod = "openai" | "anthropic" | "gemini" | "vertex-ai" | "qwen-oauth" | "none";

export type QwenAuthState = {
  required: boolean;
  loggedIn: boolean;
  method: QwenAuthMethod;
  loginUrl?: string;
  message: string;
  /** Read-only facts that explain the verdict; never contains secret values. */
  details: string[];
};

export type QwenSessionCandidate = {
  /** Full session UUID; the only value `--resume` matches by identity. */
  id: string;
  name: string;
  projectPath?: string;
  projectSlug?: string;
  transcriptPath?: string;
  archived?: boolean;
  updatedAt?: string;
  /** True only when Qwen Code recorded a manual custom title. */
  userNamed: boolean;
};

export type QwenProjectCandidate = {
  label: string;
  path: string;
  slug: string;
  exists: boolean;
  sessionCount: number;
};

export type QwenDiscovery = {
  qwenHome: string;
  qwenHomeExists: boolean;
  runtimeBaseDir: string;
  qwenCliEntries: string[];
  projects: QwenProjectCandidate[];
  sessions: QwenSessionCandidate[];
  warnings: string[];
};

type Environment = Record<string, string | undefined>;

/**
 * Qwen Code resolves its global directory from `QWEN_HOME` before falling back
 * to `~/.qwen` (source: `config/storage.ts` `getGlobalQwenDir`). Unlike Gemini
 * CLI, that override exists, so RabiRoute honours it instead of guessing.
 */
export function resolveQwenHome(env: Environment = process.env, home: string = os.homedir()): string {
  const configured = env.QWEN_HOME?.trim();
  if (configured) {
    const expanded = configured === "~" ? home : configured.startsWith("~/") || configured.startsWith("~\\")
      ? path.join(home, configured.slice(2))
      : configured;
    return path.isAbsolute(expanded) ? path.resolve(expanded) : path.resolve(expanded);
  }
  return path.join(home, ".qwen");
}

/**
 * Runtime output (projects, chats, debug logs) can be relocated on its own with
 * `QWEN_RUNTIME_DIR`; otherwise it shares the global directory.
 */
export function resolveQwenRuntimeBaseDir(env: Environment = process.env, home: string = os.homedir()): string {
  const configured = env.QWEN_RUNTIME_DIR?.trim();
  if (configured) {
    const expanded = configured === "~" ? home : configured.startsWith("~/") || configured.startsWith("~\\")
      ? path.join(home, configured.slice(2))
      : configured;
    return path.resolve(expanded);
  }
  return resolveQwenHome(env, home);
}

/**
 * Qwen Code names one chats directory after the sanitized project root:
 * lowercase on Windows, every non-alphanumeric character replaced with `-`
 * (source: `utils/paths.ts` `sanitizeCwd`). The transform is not reversible, so
 * a chats directory alone can never be turned back into a project path.
 */
export function sanitizeProjectPath(projectRoot: string, platform: NodeJS.Platform = process.platform): string {
  const normalized = platform === "win32" ? projectRoot.toLowerCase() : projectRoot;
  return normalized.replace(/[^a-zA-Z0-9]/g, "-");
}

/** Path comparison shared by the resolver and the card warning. */
export function normalizeProjectPath(value: string | undefined): string {
  const trimmed = value?.trim();
  if (!trimmed) return "";
  const resolved = path.resolve(trimmed).replace(/\\/g, "/").replace(/\/+$/, "");
  return process.platform === "win32" ? resolved.toLowerCase() : resolved;
}

/** `--session-id` accepts only a UUID; anything else is rejected by the CLI (source: `config/session-id.ts`). */
export function isValidSessionId(value: string | undefined): boolean {
  const trimmed = value?.trim();
  if (!trimmed) return false;
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(trimmed);
}

export function newSessionId(): string {
  return globalThis.crypto.randomUUID();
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
    let firstLine = "";
    while (true) {
      const bytes = fs.readSync(file, chunk);
      const firstBreak = chunk.subarray(0, bytes).indexOf(10);
      firstLine += decoder.decode(chunk.subarray(0, firstBreak >= 0 ? firstBreak : bytes), { stream: bytes > 0 && firstBreak < 0 });
      if (firstBreak >= 0 || bytes === 0) break;
    }
    const parsed = JSON.parse(firstLine) as unknown;
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) return parsed as Record<string, unknown>;
  } catch {
    // A partially written line is expected while the CLI is appending.
  } finally {
    if (file !== undefined) fs.closeSync(file);
  }
  return undefined;
}

function listDirectory(directory: string): fs.Dirent[] {
  try {
    return fs.readdirSync(directory, { withFileTypes: true });
  } catch {
    return [];
  }
}

function isDirectory(candidate: string): boolean {
  try {
    return fs.statSync(candidate).isDirectory();
  } catch {
    return false;
  }
}

/** Qwen Code entries actually present in the global directory. */
export function detectQwenCliEntries(qwenHome: string): string[] {
  const present: string[] = [];
  for (const name of QWEN_CODE_OWNED_ENTRIES) {
    try {
      fs.statSync(path.join(qwenHome, name));
      present.push(name);
    } catch {
      // absent
    }
  }
  return present;
}

export function trimSessionName(value: string, fallback: string): string {
  const collapsed = value.replace(/\s+/g, " ").trim();
  if (!collapsed) return fallback;
  return collapsed.length > 80 ? `${collapsed.slice(0, 77)}...` : collapsed;
}

/** Sidecar Qwen Code writes beside a chat log (`<sessionId>.title.json`). */
type TitleSidecar = {
  version?: number;
  displayName?: string;
  source?: "manual" | "auto" | "prompt";
  updatedAt?: string;
};

export function readSessionTitleSidecar(chatsDir: string, sessionId: string): TitleSidecar | undefined {
  return safeReadJson<TitleSidecar>(path.join(chatsDir, `${sessionId}.title.json`));
}

/**
 * Chat logs live at `<runtimeBaseDir>/projects/<sanitized-cwd>/chats/<sessionId>.jsonl`
 * (source: `services/sessionService.ts` `getChatsDir`, `getChatFilePath`). The
 * file NAME is the session ID, so the identity survives a damaged first line.
 * `tmp/<project-hash>/chats` is also scanned because the older documented
 * layout still appears in comments and on upgraded machines.
 */
export function chatsDirectories(runtimeBaseDir: string): string[] {
  const directories: string[] = [];
  for (const entry of listDirectory(path.join(runtimeBaseDir, "projects"))) {
    if (!entry.isDirectory()) continue;
    directories.push(path.join(runtimeBaseDir, "projects", entry.name, "chats"));
  }
  for (const entry of listDirectory(path.join(runtimeBaseDir, "tmp"))) {
    if (!entry.isDirectory()) continue;
    directories.push(path.join(runtimeBaseDir, "tmp", entry.name, "chats"));
  }
  return directories;
}

type SessionFileFacts = {
  sessionId: string;
  chatsDir: string;
  projectSlug: string;
  filePath: string;
  name: string;
  projectPath?: string;
  updatedAt?: string;
  userNamed: boolean;
  /** Archive state: Qwen Code keeps archived transcripts in `chats/archive`. */
  archived?: boolean;
};

function readSessionFile(chatsDir: string, projectSlug: string, fileName: string): SessionFileFacts | undefined {
  const filePath = path.join(chatsDir, fileName);
  const candidates = [fileName.replace(/\.jsonl$/i, ""), fileName.replace(/\.json$/i, "")];
  const header = safeReadFirstJsonLine(filePath);
  const recordedId = typeof header?.sessionId === "string" ? header.sessionId.trim() : "";
  const sessionId = recordedId || candidates[0] || "";
  if (!sessionId) return undefined;
  const sidecar = readSessionTitleSidecar(chatsDir, sessionId);
  const cwd = typeof header?.cwd === "string" ? header.cwd.trim() : "";
  const prompt = typeof header?.prompt === "string" ? header.prompt.trim() : "";
  const startTime = typeof header?.startTime === "string" ? header.startTime.trim() : "";
  const sidecarUpdated = typeof sidecar?.updatedAt === "string" ? sidecar.updatedAt.trim() : "";
  let mtime = "";
  try {
    mtime = fs.statSync(filePath).mtime.toISOString();
  } catch {
    mtime = "";
  }
  return {
    sessionId,
    chatsDir,
    projectSlug,
    filePath,
    name: trimSessionName(sidecar?.displayName ?? prompt, sessionId.slice(0, 8)),
    ...(cwd ? { projectPath: cwd } : {}),
    ...(sidecarUpdated || startTime || mtime ? { updatedAt: sidecarUpdated || startTime || mtime } : {}),
    userNamed: sidecar?.source === "manual",
    archived: path.basename(chatsDir) === "archive" || chatsDir.includes(`${path.sep}archive${path.sep}`)
  };
}

/**
 * Reads resumable sessions. Archived transcripts are reported as such instead of
 * being dropped, because a bound ID pointing at an archived session must be
 * diagnosable rather than silently replaced.
 */
export function readQwenSessions(runtimeBaseDir: string, options: { includeConflicts?: boolean; includeArchived?: boolean } = {}): { sessions: QwenSessionCandidate[]; warnings: string[] } {
  const warnings: string[] = [];
  const sessions: QwenSessionCandidate[] = [];
  const seen = new Set<string>();
  const chatsRoots = chatsDirectories(runtimeBaseDir);
  // Archived transcripts live one level down; include them so the card can
  // explain an archived binding instead of pretending the session vanished.
  const allDirectories = [...chatsRoots, ...chatsRoots.map(directory => path.join(directory, "archive"))];

  for (const chatsDir of allDirectories) {
    const projectSlug = path.basename(path.dirname(chatsDir));
    for (const entry of listDirectory(chatsDir)) {
      if (!entry.isFile()) continue;
      if (!entry.name.toLowerCase().endsWith(".jsonl")) continue;
      const facts = readSessionFile(chatsDir, projectSlug, entry.name);
      if (!facts) continue;
      if (!options.includeConflicts && seen.has(facts.sessionId)) continue;
      seen.add(facts.sessionId);
      if (facts.archived && !options.includeArchived) continue;
      sessions.push({
        id: facts.sessionId,
        name: facts.name,
        ...(facts.projectPath ? { projectPath: facts.projectPath } : {}),
        projectSlug: facts.projectSlug,
        ...(options.includeConflicts ? { transcriptPath: facts.filePath } : {}),
        ...(facts.archived ? { archived: true } : {}),
        ...(facts.updatedAt ? { updatedAt: facts.updatedAt } : {}),
        userNamed: facts.userNamed
      });
    }
  }

  sessions.sort((left, right) => (right.updatedAt ?? "").localeCompare(left.updatedAt ?? ""));
  if (allDirectories.some(directory => listDirectory(directory).length > 0) && sessions.length === 0) {
    warnings.push("已发现 Qwen Code 会话目录，但其中没有可续投的会话记录（可能全部位于 archive）。");
  }
  const withoutProject = sessions.filter(session => !session.projectPath);
  if (withoutProject.length > 0) {
    warnings.push(`有 ${withoutProject.length} 个会话缺少项目目录记录，无法确定 --resume 的工作目录；请重新扫描或改用已登记的项目目录。`);
  }
  return { sessions, warnings };
}

/** Reports whether a session ID is currently archived on disk. */
export function isSessionArchived(runtimeBaseDir: string, sessionId: string): boolean {
  if (!isValidSessionId(sessionId)) return false;
  for (const chatsDir of chatsDirectories(runtimeBaseDir)) {
    const archiveDir = path.join(chatsDir, "archive");
    if (fs.existsSync(path.join(archiveDir, `${sessionId}.jsonl`))) return true;
  }
  return false;
}

export function readQwenProjects(runtimeBaseDir: string, sessions: readonly QwenSessionCandidate[]): QwenProjectCandidate[] {
  const byPath = new Map<string, QwenProjectCandidate>();
  for (const session of sessions) {
    if (!session.projectPath) continue;
    const key = normalizeProjectPath(session.projectPath);
    if (!key) continue;
    const existing = byPath.get(key);
    if (existing) {
      existing.sessionCount += 1;
      continue;
    }
    byPath.set(key, {
      label: path.basename(session.projectPath.replace(/\\/g, "/")) || session.projectPath,
      path: session.projectPath,
      slug: session.projectSlug ?? sanitizeProjectPath(session.projectPath),
      exists: fs.existsSync(session.projectPath),
      sessionCount: 1
    });
  }
  void runtimeBaseDir;
  return [...byPath.values()].sort(
    (left, right) => right.sessionCount - left.sessionCount || left.label.localeCompare(right.label)
  );
}

function authResult(method: QwenAuthMethod, message: string, details: string[], loggedIn = true): QwenAuthState {
  return {
    required: true,
    loggedIn,
    method,
    loginUrl: QWEN_CODE_AUTH_DOC_URL,
    message,
    details
  };
}

/**
 * Decides whether a headless run can authenticate without interactive login.
 *
 * Headless mode reuses cached credentials or an environment-provided API key
 * (source: `validateNonInterActiveAuth.ts` + `config/auth.ts`). Nothing here
 * reads or reports the secret value itself, and a configured-but-empty method
 * is never reported as signed in.
 */
export function readQwenAuthState(qwenHome: string, env: Environment = process.env): QwenAuthState {
  const details: string[] = [];

  for (const [authType, variable] of Object.entries(QWEN_AUTH_ENV_BY_TYPE)) {
    if (!variable) continue;
    if (!env[variable]?.trim()) continue;
    details.push(`已从环境变量 ${variable} 取得 ${authType} 认证所需凭据。`);
    if (authType === "vertex-ai") {
      const hasProject = Boolean(env.GOOGLE_CLOUD_PROJECT?.trim() || env.GOOGLE_CLOUD_PROJECT_ID?.trim());
      details.push(hasProject ? "已设置 GOOGLE_CLOUD_PROJECT。" : "已启用 Vertex AI，但未设置 GOOGLE_CLOUD_PROJECT。");
      return authResult("vertex-ai", hasProject ? "通过 Vertex AI 认证（环境变量）。" : "已选择 Vertex AI，但缺少 GOOGLE_CLOUD_PROJECT。", details, hasProject);
    }
    const method: QwenAuthMethod = authType === "openai" || authType === "openai-responses"
      ? "openai"
      : authType === "anthropic"
        ? "anthropic"
        : "gemini";
    return authResult(method, `通过 ${authType} 认证（环境变量 ${variable}）。`, details);
  }

  const oauth = safeReadJson<Record<string, unknown>>(path.join(qwenHome, "oauth_creds.json"));
  if (oauth) {
    const hasRefresh = typeof oauth.refresh_token === "string" && oauth.refresh_token.trim().length > 0;
    const hasAccess = typeof oauth.access_token === "string" && oauth.access_token.trim().length > 0;
    if (hasRefresh || hasAccess) {
      details.push("已发现缓存的 Qwen 账号凭据（oauth_creds.json）。");
      const accounts = safeReadJson<{ active?: unknown }>(path.join(qwenHome, "google_accounts.json"));
      const active = typeof accounts?.active === "string" ? accounts.active.trim() : "";
      if (active) details.push(`当前账号：${active}`);
      return authResult("qwen-oauth", active ? `已用 Qwen 账号 ${active} 登录。` : "已发现缓存的 Qwen 账号登录凭据。", details);
    }
    details.push("oauth_creds.json 存在但没有可用的访问令牌，可能需要重新登录。");
  }

  const settings = safeReadJson<{ security?: { auth?: { selectedType?: unknown; enforcedType?: unknown } } }>(
    path.join(qwenHome, "settings.json")
  );
  const selectedType = settings?.security?.auth?.selectedType;
  const enforcedType = settings?.security?.auth?.enforcedType;
  const configured = typeof selectedType === "string" && selectedType.trim()
    ? selectedType.trim()
    : typeof enforcedType === "string" && enforcedType.trim()
      ? enforcedType.trim()
      : "";
  if (configured) {
    details.push(`settings.json 记录的认证方式为 ${configured}，但没有可用的登录凭据。`);
    return authResult("none", "已有认证方式配置，但未发现可用登录凭据。", details, false);
  }

  details.push("未发现缓存的 Qwen 账号凭据，也没有可用的认证环境变量（OPENAI_API_KEY / ANTHROPIC_API_KEY / GEMINI_API_KEY / GOOGLE_API_KEY）。");
  return authResult("none", "未登录。运行一次 qwen 完成 Qwen 账号登录，或设置认证所需的环境变量。", details, false);
}

export type QwenLaunch =
  | { kind: "node-entry"; executable: string; entryPath: string }
  | { kind: "command"; command: string };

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

/** Candidate global install roots, in the order npm and the standalone script create them. */
function globalInstallRoots(env: Environment, platform: NodeJS.Platform, home: string): string[] {
  const roots: string[] = [];
  if (platform === "win32") {
    const appData = env.APPDATA?.trim();
    if (appData) roots.push(path.join(appData, "npm", "node_modules"));
    const localAppData = env.LOCALAPPDATA?.trim();
    if (localAppData) {
      roots.push(path.join(localAppData, "npm", "node_modules"));
      // The standalone PowerShell installer unpacks outside npm.
      roots.push(path.join(localAppData, "qwen-code", "node_modules"));
    }
  } else {
    const prefix = env.npm_config_prefix?.trim();
    if (prefix) roots.push(path.join(prefix, "lib", "node_modules"));
    roots.push("/usr/local/lib/node_modules");
    roots.push("/opt/homebrew/lib/node_modules");
    roots.push(path.join(home, ".npm-global", "lib", "node_modules"));
  }
  return roots;
}

/**
 * Resolves how to start Qwen Code.
 *
 * Preference order:
 * 1. explicit `QWEN_CODE_BIN`;
 * 2. the npm global layout launched through the current Node binary, so no
 *    `.cmd` shim and no shell quoting is involved;
 * 3. the standalone installer layout, same reasoning;
 * 4. the npm `.cmd` shim (Windows) or `qwen` on PATH.
 */
export function resolveQwenLaunch(options: LaunchProbeOptions = {}): QwenLaunch {
  const env = options.env ?? process.env;
  const platform = options.platform ?? process.platform;
  const isFile = options.isFile ?? defaultIsFile;
  const execPath = options.execPath ?? process.execPath;
  const home = options.home ?? os.homedir();

  const configured = env.QWEN_CODE_BIN?.trim();
  if (configured) {
    if (isFile(configured)) {
      // A configured shim is launched as-is; a configured bundle entry is
      // launched through Node so its argv never crosses a shell.
      return configured.toLowerCase().endsWith(".js")
        ? { kind: "node-entry", executable: execPath, entryPath: configured }
        : { kind: "command", command: configured };
    }
    const nearbyEntry = path.join(
      path.dirname(path.dirname(configured)),
      "node_modules",
      "@qwen-code",
      "qwen-code",
      QWEN_CODE_ENTRY_BASENAME
    );
    if (isFile(nearbyEntry)) return { kind: "node-entry", executable: execPath, entryPath: nearbyEntry };
    return { kind: "command", command: configured };
  }

  const entryCandidates: string[] = [];
  const shimCandidates: string[] = [];
  for (const root of globalInstallRoots(env, platform, home)) {
    entryCandidates.push(path.join(root, "@qwen-code", "qwen-code", QWEN_CODE_ENTRY_BASENAME));
    entryCandidates.push(path.join(root, QWEN_CODE_PACKAGE, QWEN_CODE_ENTRY_BASENAME));
  }
  if (platform === "win32") {
    const appData = env.APPDATA?.trim();
    if (appData) shimCandidates.push(path.join(appData, "npm", "qwen.cmd"));
    const localAppData = env.LOCALAPPDATA?.trim();
    if (localAppData) {
      shimCandidates.push(path.join(localAppData, "npm", "qwen.cmd"));
      shimCandidates.push(path.join(localAppData, "qwen-code", "qwen.cmd"));
    }
  }

  for (const candidate of entryCandidates) {
    if (isFile(candidate)) return { kind: "node-entry", executable: execPath, entryPath: candidate };
  }
  for (const candidate of shimCandidates) {
    if (isFile(candidate)) return { kind: "command", command: candidate };
  }
  return { kind: "command", command: platform === "win32" ? "qwen.cmd" : "qwen" };
}

/** Finds the npm shim or native executable on the configured PATH without spawning it. */
export function findQwenOnPath(options: LaunchProbeOptions = {}): string | undefined {
  const env = options.env ?? process.env;
  const platform = options.platform ?? process.platform;
  const isFile = options.isFile ?? defaultIsFile;
  const pathValue = Object.entries(env).find(([key]) => key.toLowerCase() === "path")?.[1] ?? "";
  const names = platform === "win32" ? ["qwen.cmd", "qwen.exe", "qwen.bat", "qwen"] : ["qwen"];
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

/** True when the npm global layout, the standalone layout or a PATH shim actually exists. */
export function isQwenCodeInstalled(options: LaunchProbeOptions = {}): boolean {
  const launch = resolveQwenLaunch(options);
  if (launch.kind === "node-entry") return true;
  const isFile = options.isFile ?? defaultIsFile;
  return [launch.command, findQwenOnPath(options)].some(candidate => Boolean(candidate) && isFile(candidate!));
}

export type QwenArgInput = Readonly<{
  prompt: string;
  /** Resume this existing session ID; mutually exclusive with `newSessionId`. */
  sessionId?: string;
  /** Create the session with this caller-provided UUID (first delivery). */
  newSessionId?: string;
  model?: string;
  approvalMode?: string;
  outputFormat?: string;
}>;

export type QwenArgPlan = { args: string[]; mode: "resume" | "create" };

/**
 * Builds the headless invocation.
 *
 * `--resume`, `--continue`, `--session-id` and `--fork-session` are mutually
 * exclusive in the CLI, so exactly one addressing flag is emitted. The message
 * travels through `--prompt` and not as a positional query: measured on 0.29.7,
 * a positional prompt is dropped once `--auth-type openai` is present, while
 * `--prompt` still runs. `--output-format json` returns the recorded frames.
 */
export function buildQwenArgs(input: QwenArgInput): QwenArgPlan {
  const sessionId = input.sessionId?.trim();
  const newSessionId = input.newSessionId?.trim();
  if (sessionId && newSessionId) {
    throw new Error("--resume and --session-id are mutually exclusive; provide only one session address.");
  }
  if (newSessionId && !isValidSessionId(newSessionId)) {
    throw new Error("--session-id requires a UUID; generate the first session ID with a UUID v4.");
  }
  const args: string[] = [];
  args.push("--output-format", input.outputFormat?.trim() || "json");
  const approvalMode = input.approvalMode?.trim();
  if (approvalMode) {
    // `--yolo` and `--approval-mode` reject each other, so only one is emitted.
    args.push(`--approval-mode=${approvalMode}`);
  }
  const model = input.model?.trim();
  if (model) args.push("--model", model);
  if (sessionId) args.push("--resume", sessionId);
  else if (newSessionId) args.push("--session-id", newSessionId);
  args.push("--prompt", input.prompt);
  return { args, mode: sessionId ? "resume" : "create" };
}

export type QwenHeadlessResult = {
  /** Final assistant text recorded in the closing `result` frame. */
  response?: string;
  error?: string;
  /** `subtype` of the result frame (for example `error_during_execution`). */
  errorSubtype?: string;
  /** Session ID the CLI reported for this run; verified against the requested ID. */
  sessionId?: string;
  /** True when the result frame explicitly reported failure. */
  isError?: boolean;
  stats?: unknown;
  /** True when stdout was not the documented JSON output. */
  unparsedText?: string;
};

type JsonFrame = Record<string, unknown>;

function asFrames(value: unknown): JsonFrame[] | undefined {
  if (Array.isArray(value)) {
    const frames = value.filter((item): item is JsonFrame => Boolean(item) && typeof item === "object" && !Array.isArray(item));
    return frames.length ? frames : undefined;
  }
  if (value && typeof value === "object") return [value as JsonFrame];
  return undefined;
}

/**
 * Parses the headless JSON output of Qwen Code.
 *
 * Measured shape (0.29.7): a JSON array of frames — `{type:"system",subtype:"init"}`,
 * `{type:"assistant"}`, and a closing `{type:"result",subtype,is_error,session_id,result?,error?}`.
 * The CLI reports a failure *inside* that closing frame and exits 1, so callers
 * must read `is_error` and `error.message` instead of trusting the exit code, and
 * there is NO numeric `error.code` to branch on (unlike Gemini CLI's `code: 41`).
 */
export function parseQwenHeadlessOutput(stdout: string): QwenHeadlessResult {
  const text = stdout.trim();
  if (!text) return {};

  const collect = (candidate: string): QwenHeadlessResult | undefined => {
    let parsed: unknown;
    try {
      parsed = JSON.parse(candidate) as unknown;
    } catch {
      return undefined;
    }
    const frames = asFrames(parsed);
    if (!frames) return undefined;
    const resultFrame = [...frames].reverse().find(frame => frame.type === "result") ?? undefined;
    const sessionIdValue = resultFrame?.session_id ?? frames.find(frame => typeof frame.session_id === "string")?.session_id;
    const sessionId = typeof sessionIdValue === "string" && sessionIdValue.trim() ? sessionIdValue.trim() : undefined;
    if (!resultFrame) {
      // Init frames alone still prove which session the run attached to.
      return sessionId ? { sessionId } : undefined;
    }
    const subtype = typeof resultFrame.subtype === "string" ? resultFrame.subtype : undefined;
    const isError = resultFrame.is_error === true || subtype?.startsWith("error") ? true
      : resultFrame.is_error === false || subtype === "success" ? false : undefined;
    const errorValue = resultFrame.error;
    let error: string | undefined;
    if (typeof errorValue === "string") error = errorValue;
    else if (errorValue && typeof errorValue === "object") {
      const message = (errorValue as { message?: unknown }).message;
      error = typeof message === "string" ? message : JSON.stringify(errorValue);
    }
    const resultText = typeof resultFrame.result === "string" ? resultFrame.result : undefined;
    return {
      ...(resultText === undefined ? {} : { response: resultText }),
      ...(error === undefined ? {} : { error }),
      ...(subtype === undefined ? {} : { errorSubtype: subtype }),
      ...(sessionId === undefined ? {} : { sessionId }),
      ...(isError === undefined ? {} : { isError }),
      stats: resultFrame.usage
    };
  };

  const whole = collect(text);
  if (whole) return whole;

  // Frames may be emitted one JSON object per line (stream-json) or preceded by
  // diagnostics; prefer the last complete line, then the widest balanced block.
  const lines = text.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    const parsed = collect(lines[index]!);
    if (parsed) return parsed;
  }
  const arrayStart = text.indexOf("[");
  const arrayEnd = text.lastIndexOf("]");
  if (arrayStart >= 0 && arrayEnd > arrayStart) {
    const parsed = collect(text.slice(arrayStart, arrayEnd + 1));
    if (parsed) return parsed;
  }
  const objectStart = text.indexOf("{");
  const objectEnd = text.lastIndexOf("}");
  if (objectStart >= 0 && objectEnd > objectStart) {
    const parsed = collect(text.slice(objectStart, objectEnd + 1));
    if (parsed) return parsed;
  }
  return { unparsedText: text };
}

export type QwenFailureClass =
  | "not-installed"
  | "auth"
  | "input"
  | "config"
  | "workspace"
  | "cancelled"
  | "timeout"
  | "session"
  | "recording"
  | "turn"
  | "result";

export type QwenFailure = { class: QwenFailureClass; message: string; repair: string };

/**
 * Turns a native run into an actionable classification.
 *
 * Measured on 0.29.7: every failure exits with code 1 (there is no 41/42/52
 * table like Gemini CLI), the reason lives in the JSON `error.message`, and a
 * missing `--resume` target is plain text with exit 1. Classification therefore
 * keys off the message text first and the exit code only as a fallback.
 */
export function classifyQwenFailure(input: Readonly<{
  exitCode: number | null;
  stderr?: string;
  stdout?: string;
  timedOut?: boolean;
  isError?: boolean;
  errorMessage?: string;
}>): QwenFailure | undefined {
  if (input.timedOut) {
    return {
      class: "timeout",
      message: "Qwen Code 在超时时间内没有结束。",
      repair: "先查看原会话是否等待审批或仍在执行，再按当前审批配置处理；确需等待更久时调整超时。"
    };
  }
  const detail = `${input.errorMessage ?? ""} ${input.stderr ?? ""}`.trim() || `${input.stdout ?? ""}`.trim();
  const lowered = detail.toLowerCase();
  const failed = input.isError === true || (input.exitCode ?? 0) !== 0;
  if (!failed) return undefined;

  if (lowered.includes("no auth type is selected") || lowered.includes("please configure an auth type")) {
    return {
      class: "auth",
      message: "Qwen Code 没有可用的认证方式。",
      repair: "运行一次 qwen 完成 Qwen 账号登录，或在运行 Rabi 的环境里设置认证所需 API Key（例如 OPENAI_API_KEY），也可用 --auth-type 指定 provider。"
    };
  }
  if (lowered.includes("the configured auth type is") || lowered.includes("re-authenticate")) {
    return {
      class: "auth",
      message: "Qwen Code 的强制认证方式与当前认证方式不一致。",
      repair: "检查 ~/.qwen/settings.json 的 security.auth.enforcedType，使其与当前登录或 API Key 方式一致。"
    };
  }
  if (lowered.includes("401") || lowered.includes("unauthorized") || lowered.includes("invalid api key") || lowered.includes("api key is not set")) {
    return {
      class: "auth",
      message: "Qwen Code 的凭据被拒绝或缺失。",
      repair: "确认对应 provider 的 API Key 仍有效，并在运行 Rabi 的环境里重新设置；Qwen 账号登录过期时重新运行一次 qwen。"
    };
  }
  if (lowered.includes("no saved session found with id") || lowered.includes("no previous sessions found") || lowered.includes("session not found") || lowered.includes("invalid session identifier")) {
    return {
      class: "session",
      message: "Qwen Code 无法恢复该会话：该工作目录下没有匹配的会话记录。",
      repair: "确认工作目录与会话所属项目一致（Qwen Code 按项目目录分组会话），重新扫描后重新绑定；必要时先在 CLI 里新建会话。"
    };
  }
  if (lowered.includes("chat recording") || lowered.includes("history is not saved")) {
    return {
      class: "recording",
      message: "Qwen Code 的会话记录被关闭，无法 --resume 到同一会话。",
      repair: "在 ~/.qwen/settings.json 或本次运行参数里启用会话记录（--chat-recording），否则每次投递都只能新建会话。"
    };
  }
  if (lowered.includes("no input provided via stdin")) {
    return {
      class: "input",
      message: "Qwen Code 没有收到提示词：本次参数形态没有把正文交给它。",
      repair: "用 --prompt 传正文（不要依赖位置参数），或把消息写入文件后由文件取件指令读取；确认没有同时传 --yolo 与 --approval-mode。"
    };
  }
  if (lowered.includes("cannot use both") || lowered.includes("must be a valid uuid") || lowered.includes("invalid --session-id") || lowered.includes("unknown argument") || lowered.includes("not enough arguments")) {
    return {
      class: "input",
      message: "Qwen Code 认为本次参数无效。",
      repair: "检查会话 ID 是否为合法 UUID、审批模式是否为 plan/default/auto-edit/auto/yolo，以及是否同时传了互斥参数。"
    };
  }
  if (lowered.includes("enotdir") || lowered.includes("no such file or directory, chdir") || lowered.includes("cwd")) {
    return {
      class: "workspace",
      message: "Qwen Code 无法进入指定的工作目录。",
      repair: "确认该目录存在且是目录；修正路由里的工作目录后重新投递。"
    };
  }
  if (lowered.includes("fatalconfigerror") || lowered.includes("failed to load settings") || lowered.includes("failed to initialize session service") || lowered.includes("invalid settings")) {
    return {
      class: "config",
      message: "Qwen Code 配置无法加载。",
      repair: "检查 ~/.qwen/settings.json 是否为合法 JSON，必要时在 CLI 中运行 /settings 或 /doctor 修复。"
    };
  }
  if (lowered.includes("enoent") || lowered.includes("not found") || lowered.includes("不是内部或外部命令") || lowered.includes("eacces")) {
    return {
      class: "not-installed",
      message: "找不到 Qwen Code 可执行入口。",
      repair: `执行 ${QWEN_CODE_INSTALL_COMMAND}，或在设置里填写 qwen.cmd / cli-entry.js 的完整路径。`
    };
  }
  if (lowered.includes("cancelled") || lowered.includes("aborted by user")) {
    return { class: "cancelled", message: "Qwen Code 被取消。", repair: "确认取消来源后重新投递。" };
  }
  return {
    class: "turn",
    message: detail || `Qwen Code 以退出码 ${input.exitCode ?? "未知"} 结束。`,
    repair: "查看该次投递记录的 stderr 摘要，确认登录、目录与会话后重试。"
  };
}

export function discoverQwen(env: Environment = process.env, home: string = os.homedir()): QwenDiscovery {
  const qwenHome = resolveQwenHome(env, home);
  const runtimeBaseDir = resolveQwenRuntimeBaseDir(env, home);
  const qwenHomeExists = isDirectory(qwenHome);
  const qwenCliEntries = detectQwenCliEntries(qwenHome);
  const warnings: string[] = [];
  let sessions: QwenSessionCandidate[] = [];
  if (qwenHomeExists) {
    const scanned = readQwenSessions(runtimeBaseDir);
    sessions = scanned.sessions;
    warnings.push(...scanned.warnings);
  }
  const projects = readQwenProjects(runtimeBaseDir, sessions);
  return { qwenHome, qwenHomeExists, runtimeBaseDir, qwenCliEntries, projects, sessions, warnings };
}

/**
 * Explains why a bound session cannot be resumed, without creating or replacing
 * anything. Used by the status payload and the settings card.
 */
export function describeSessionState(runtimeBaseDir: string, sessionId: string): "absent" | "bound" | "archived" | "invalid" {
  if (!sessionId.trim()) return "absent";
  if (!isValidSessionId(sessionId)) return "invalid";
  if (isSessionArchived(runtimeBaseDir, sessionId)) return "archived";
  for (const chatsDir of chatsDirectories(runtimeBaseDir)) {
    if (fs.existsSync(path.join(chatsDir, `${sessionId}.jsonl`))) return "bound";
  }
  return "absent";
}
