/**
 * Read-only discovery for a local Qoder installation.
 *
 * Two Qoder distributions exist side by side on Windows and neither one is a
 * superset of the other: the global build keeps its user data in `~/.qoder`
 * (product `qoder`, CLI `qodercli`) and the China build in `~/.qoder-cn`
 * (product `qodercn`, CLI `qoderclicn`). A scan that only looks at one of them
 * silently reports "not signed in" for the other, so every probe here is
 * variant-scoped and results always carry the variant that produced them.
 *
 * Everything in this module is a pure function over an injected {@link QoderProbe}
 * boundary. It never starts the IDE, never writes to the Qoder trees and never
 * launches the CLI: discovery is a read of files Qoder already owns.
 */

export type QoderVariant = "global" | "cn";

/** Route-level selection. `auto` probes both distributions. */
export type QoderVariantSelection = QoderVariant | "auto";

export type QoderHomeSource = "configured" | "environment" | "default";

export type QoderDirectoryEntry = Readonly<{
  name: string;
  isDirectory: boolean;
  isFile?: boolean;
  size: number;
  mtimeMs: number;
}>;

/** Read-only filesystem and process boundary; the only side effects allowed are reads. */
export type QoderProbe = Readonly<{
  platform: NodeJS.Platform;
  env: Readonly<Record<string, string | undefined>>;
  homeDirectory: string;
  sessionFiles?(directory: string, projects: boolean): Promise<readonly QoderDirectoryEntry[]>;
  sessionHead?(filename: string, maxBytes: number): Promise<string | undefined>;
  listDirectory(path: string): readonly QoderDirectoryEntry[] | undefined;
  readTextFile(path: string, maxBytes: number): string | undefined;
  fileUpdatedAt?(path: string): number | undefined;
  fileExists(path: string): boolean;
  directoryExists(path: string): boolean;
  processAlive(pid: number): boolean;
  resolveCommand(name: string): string | undefined;
}>;

export type QoderVariantProfile = Readonly<{
  variant: QoderVariant;
  label: string;
  /** Value Qoder writes into `.qoder-app-status.json.product`. */
  product: string;
  homeDirectoryName: string;
  /** Environment override for the user data directory. */
  homeEnvironmentVariable: string;
  configDirectoryEnvironmentVariable: string;
  /** Environment override for the CLI executable, as honoured by the shipped dispatcher. */
  cliEnvironmentVariable: string;
  /** Name the shipped dispatcher resolves from PATH. */
  cliCommand: string;
  /** Path the shipped dispatcher falls back to inside the user data directory. */
  cliRelativePath: readonly string[];
  /** Dispatcher entry the IDE installer drops for this distribution. */
  dispatcherRelativePath: readonly string[];
  documentationUrl: string;
}>;

export const qoderVariants: readonly QoderVariant[] = ["global", "cn"];

export const qoderVariantProfiles: Readonly<Record<QoderVariant, QoderVariantProfile>> = {
  global: {
    variant: "global",
    label: "Qoder 国际版",
    product: "qoder",
    homeDirectoryName: ".qoder",
    homeEnvironmentVariable: "QODER_HOME",
    configDirectoryEnvironmentVariable: "QODER_CONFIG_DIR",
    cliEnvironmentVariable: "QODER_CLI_BIN",
    cliCommand: "qodercli",
    cliRelativePath: ["bin", "qodercli", "qodercli.exe"],
    dispatcherRelativePath: ["entry", "qoder.cmd"],
    documentationUrl: "https://qoder.com"
  },
  cn: {
    variant: "cn",
    label: "Qoder 国内版",
    product: "qodercn",
    homeDirectoryName: ".qoder-cn",
    homeEnvironmentVariable: "QODERCN_HOME",
    configDirectoryEnvironmentVariable: "QODERCN_CONFIG_DIR",
    cliEnvironmentVariable: "QODERCN_CLI_BIN",
    cliCommand: "qoderclicn",
    cliRelativePath: ["bin", "qoderclicn", "qoderclicn.exe"],
    dispatcherRelativePath: ["entry", "qodercn.cmd"],
    documentationUrl: "https://qoder.cn"
  }
};

/** Installed IDE executables, most specific first. Unused paths are simply reported as absent. */
export function qoderIdeCandidates(probe: QoderProbe, variant: QoderVariant): string[] {
  const env = probe.env;
  const localAppData = env.LOCALAPPDATA?.trim() || "";
  const programFiles = env.ProgramFiles?.trim() || env.PROGRAMFILES?.trim() || "";
  const programFilesX86 = env["ProgramFiles(x86)"]?.trim() || "";
  const candidates = variant === "cn"
    ? [
        localAppData ? joinPath(localAppData, "Programs", "Qoder CN", "Qoder CN.exe") : "",
        programFiles ? joinPath(programFiles, "Qoder CN", "Qoder CN.exe") : "",
        programFilesX86 ? joinPath(programFilesX86, "Qoder CN", "Qoder CN.exe") : ""
      ]
    : [
        programFiles ? joinPath(programFiles, "Qoder", "Qoder.exe") : "",
        localAppData ? joinPath(localAppData, "Programs", "Qoder", "Qoder.exe") : ""
      ];
  return candidates.filter(Boolean);
}

function joinPath(...parts: readonly string[]): string {
  return parts
    .filter(part => part.length > 0)
    .map((part, index) => (index === 0 ? part.replace(/[\\/]+$/, "") : part.replace(/^[\\/]+|[\\/]+$/g, "")))
    .join("\\");
}

export function qoderHomeFor(probe: QoderProbe, variant: QoderVariant): string {
  return joinPath(probe.homeDirectory, qoderVariantProfiles[variant].homeDirectoryName);
}

export type QoderHomeCandidate = Readonly<{
  variant: QoderVariant;
  home: string;
  source: QoderHomeSource;
  exists: boolean;
}>;

/**
 * Candidate user data directories in the documented precedence order:
 * explicit route configuration, environment override, then both well-known
 * default directories. The defaults are always kept so a user who selected one
 * variant still sees a warning about the other one being signed in.
 */
export function resolveQoderHomeCandidates(options: Readonly<{
  probe: QoderProbe;
  selection?: QoderVariantSelection;
  configuredHome?: string;
  configuredVariant?: QoderVariant;
}>): QoderHomeCandidate[] {
  const { probe } = options;
  const selection: QoderVariantSelection = options.configuredVariant ?? options.selection ?? "auto";
  const variants = selection === "auto" ? qoderVariants : [selection];
  const configuredHome = options.configuredHome?.trim();
  const candidates: QoderHomeCandidate[] = [];
  const seen = new Set<string>();
  const push = (variant: QoderVariant, home: string, source: QoderHomeSource): void => {
    if (!home) return;
    const key = home.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    candidates.push({ variant, home, source, exists: probe.directoryExists(home) });
  };
  for (const variant of variants) {
    const profile = qoderVariantProfiles[variant];
    if (configuredHome) push(variant, configuredHome, "configured");
    const fromEnvironment = probe.env[profile.configDirectoryEnvironmentVariable]?.trim() || probe.env[profile.homeEnvironmentVariable]?.trim();
    if (fromEnvironment) push(variant, fromEnvironment, "environment");
    push(variant, qoderHomeFor(probe, variant), "default");
  }
  return candidates;
}

export type QoderAppStatus = Readonly<{
  loggedIn: boolean;
  /** Account display name only. The recorded e-mail address is never surfaced or forwarded. */
  name?: string;
  version?: string;
  product?: string;
  snapshotAt?: string;
  /** True when the snapshot carries an address; the value itself stays on disk. */
  hasEmail: boolean;
}>;

/** Malformed status is `undefined`, never a fabricated signed-in account. */
export function parseQoderAppStatus(raw: string | undefined): QoderAppStatus | undefined {
  if (!raw) return undefined;
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return undefined;
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const record = value as Record<string, unknown>;
  const text = (key: string): string | undefined =>
    typeof record[key] === "string" && (record[key] as string).trim() ? (record[key] as string).trim() : undefined;
  return {
    loggedIn: record.logged_in === true,
    ...(text("name") ? { name: text("name") } : {}),
    ...(text("version") ? { version: text("version") } : {}),
    ...(text("product") ? { product: text("product") } : {}),
    ...(text("snapshot_at") ? { snapshotAt: text("snapshot_at") } : {}),
    hasEmail: Boolean(text("email"))
  };
}

export type QoderCliResolution = Readonly<{
  path: string;
  source: "environment" | "path" | "home";
}>;

/**
 * Mirrors the resolution order of the dispatcher Qoder ships in
 * `entry/qoder(-cn).cmd`: its own environment override, then PATH, then the
 * per-user bin directory. A machine without any of the three has no CLI.
 */
export function resolveQoderCli(probe: QoderProbe, variant: QoderVariant, home: string, configuredBin?: string): QoderCliResolution | undefined {
  const configured = configuredBin?.trim();
  if (configured && probe.fileExists(configured)) return { path: configured, source: "environment" };
  const profile = qoderVariantProfiles[variant];
  const fromEnvironment = probe.env[profile.cliEnvironmentVariable]?.trim();
  if (fromEnvironment && probe.fileExists(fromEnvironment)) return { path: fromEnvironment, source: "environment" };
  const fromPath = probe.resolveCommand(profile.cliCommand);
  if (fromPath && probe.fileExists(fromPath)) return { path: fromPath, source: "path" };
  const fromHome = joinPath(home, ...profile.cliRelativePath);
  if (probe.fileExists(fromHome)) return { path: fromHome, source: "home" };
  return undefined;
}

export type QoderIdeResolution = Readonly<{
  path: string;
}>;

export function resolveQoderIde(probe: QoderProbe, variant: QoderVariant): QoderIdeResolution | undefined {
  for (const candidate of qoderIdeCandidates(probe, variant)) {
    if (probe.fileExists(candidate)) return { path: candidate };
  }
  return undefined;
}

/**
 * The Qoder IDE publishes a per-instance local MCP router. The file records a
 * PID that goes stale as soon as the IDE exits, so the file alone never proves
 * the IDE is running.
 */
export type QoderRouterRecord = Readonly<{
  pid?: number;
  baseUrl?: string;
  startedAt?: number;
}>;

export function parseQoderRouterRecord(raw: string | undefined): QoderRouterRecord | undefined {
  if (!raw) return undefined;
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return undefined;
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const record = value as Record<string, unknown>;
  const baseUrl = typeof record.baseUrl === "string" ? record.baseUrl.trim() : "";
  const pid = typeof record.pid === "number" && Number.isInteger(record.pid) && record.pid > 0 ? record.pid : undefined;
  const startedAt = typeof record.startedAt === "number" && Number.isFinite(record.startedAt) ? record.startedAt : undefined;
  if (!baseUrl && pid === undefined) return undefined;
  return { ...(pid === undefined ? {} : { pid }), ...(baseUrl ? { baseUrl } : {}), ...(startedAt === undefined ? {} : { startedAt }) };
}

/**
 * `C:\Users\me\repo` is stored as `C--Users-me-repo`, and a UNC path loses a
 * separator. The mapping is not injective (any real hyphen is indistinguishable
 * from a separator), so this is only a fallback for a directory whose session
 * log could not be read. Callers must label the resulting path accordingly.
 */
export function decodeQoderProjectKey(projectKey: string): string | undefined {
  const key = projectKey.trim();
  if (!key) return undefined;
  const drive = /^([A-Za-z])--/.exec(key);
  if (drive) return `${drive[1]}:\\${key.slice(drive[0].length).replace(/-/g, "\\")}`;
  if (key.startsWith("--")) return `\\\\${key.slice(2).replace(/-/g, "\\")}`;
  return undefined;
}

export type QoderProjectPathSource = "session-log" | "directory-name";

export type QoderSessionRecord = Readonly<{
  id: string;
  name: string;
  projectPath?: string;
  projectPathSource?: QoderProjectPathSource;
  projectKey: string;
  variant: QoderVariant;
  home: string;
  updatedAt: string;
  segmentCount: number;
}>;

export type QoderProjectRecord = Readonly<{
  label: string;
  path: string;
  exists: boolean;
  variant: QoderVariant;
  home: string;
  pathSource: QoderProjectPathSource;
}>;

export type QoderSessionScan = Readonly<{
  sessions: QoderSessionRecord[];
  projects: QoderProjectRecord[];
  warnings: string[];
  truncated: boolean;
}>;

const SESSION_LOG_READ_BYTES = 8192;

/** First `session.config.loaded` line carries the real project root Qoder resolved. */
export function readQoderProjectRootFromSegment(text: string | undefined): string | undefined {
  if (!text) return undefined;
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    let value: unknown;
    try {
      value = JSON.parse(trimmed);
    } catch {
      continue;
    }
    if (!value || typeof value !== "object") continue;
    const record = value as Record<string, unknown>;
    if (record.type !== "session.config.loaded") continue;
    const data = record.data;
    if (!data || typeof data !== "object") continue;
    const payload = data as Record<string, unknown>;
    for (const key of ["project_root", "target_dir"]) {
      const candidate = payload[key];
      if (typeof candidate === "string" && candidate.trim()) return candidate.trim();
    }
  }
  return undefined;
}

export type QoderSessionScanOptions = Readonly<{
  limit?: number;
}>;

/**
 * Sessions are read from `logs/sessions/<projectKey>/<sessionId>/segments/*.jsonl`,
 * which is where Qoder records a headless run. `projects/` only holds per-project
 * memory and (for persistent runs) one `<sessionId>.jsonl` transcript, so it
 * contributes project candidates but is never required for session discovery.
 */
export function scanQoderSessions(probe: QoderProbe, variant: QoderVariant, home: string, options: QoderSessionScanOptions = {}): QoderSessionScan {
  const limit = Math.max(1, options.limit ?? 400);
  const warnings: string[] = [];
  const sessions: QoderSessionRecord[] = [];
  const projectByPath = new Map<string, QoderProjectRecord>();
  const inferredProjectNames: string[] = [];
  const sessionsRoot = joinPath(home, "logs", "sessions");
  const projectsRoot = joinPath(home, "projects");

  const addProject = (project: QoderProjectRecord): void => {
    const key = normalizeComparablePath(project.path);
    if (!key) return;
    const existing = projectByPath.get(key);
    // A session log proves the path; a decoded directory name only suggests it.
    if (existing && existing.pathSource === "session-log" && project.pathSource === "directory-name") return;
    projectByPath.set(key, project);
  };

  for (const projectEntry of probe.listDirectory(sessionsRoot) ?? []) {
    if (!projectEntry.isDirectory) continue;
    const projectKey = projectEntry.name;
    const projectSessionsRoot = joinPath(sessionsRoot, projectKey);
    for (const sessionEntry of probe.listDirectory(projectSessionsRoot) ?? []) {
      if (!sessionEntry.isDirectory) continue;
      const segmentsRoot = joinPath(projectSessionsRoot, sessionEntry.name, "segments");
      const segments = (probe.listDirectory(segmentsRoot) ?? []).filter(entry => !entry.isDirectory && entry.name.endsWith(".jsonl"));
      if (segments.length === 0) continue;
      const newest = segments.reduce((left, right) => (right.mtimeMs > left.mtimeMs ? right : left));
      const loggedRoot = readQoderProjectRootFromSegment(
        probe.readTextFile(joinPath(segmentsRoot, newest.name), SESSION_LOG_READ_BYTES)
      );
      const decoded = loggedRoot ? undefined : decodeQoderProjectKey(projectKey);
      const projectPath = loggedRoot ?? decoded;
      const projectPathSource: QoderProjectPathSource = loggedRoot ? "session-log" : "directory-name";
      const updatedAt = new Date(newest.mtimeMs).toISOString();
      sessions.push({
        id: sessionEntry.name,
        name: qoderSessionDisplayName(projectPath, sessionEntry.name),
        ...(projectPath ? { projectPath } : {}),
        ...(projectPath ? { projectPathSource } : {}),
        projectKey,
        variant,
        home,
        updatedAt,
        segmentCount: segments.length
      });
      if (projectPath) {
        addProject({
          label: baseName(projectPath) || projectPath,
          path: projectPath,
          exists: probe.directoryExists(projectPath),
          variant,
          home,
          pathSource: projectPathSource
        });
        if (projectPathSource === "directory-name") {
          warnings.push(`${qoderVariantProfiles[variant].label}：会话 ${sessionEntry.name.slice(0, 8)} 的项目路径由目录名推断（${projectKey}），目录名中的连字符可能造成歧义。`);
        }
      }
    }
  }

  for (const projectEntry of probe.listDirectory(projectsRoot) ?? []) {
    if (!projectEntry.isDirectory) continue;
    const decoded = decodeQoderProjectKey(projectEntry.name);
    if (!decoded) continue;
    addProject({
      label: baseName(decoded) || decoded,
      path: decoded,
      exists: probe.directoryExists(decoded),
      variant,
      home,
      pathSource: "directory-name"
    });
    inferredProjectNames.push(projectEntry.name);
  }

  sessions.sort((left, right) => right.updatedAt.localeCompare(left.updatedAt));
  const truncated = sessions.length > limit;
  if (truncated) warnings.push(`${qoderVariantProfiles[variant].label}：发现 ${sessions.length} 个会话，本次只返回最近 ${limit} 个。`);
  if (inferredProjectNames.length) {
    // Qoder stores a path with both separators collapsed into '-', so the reverse mapping
    // cannot tell a real hyphen from a separator. Only directories with a session log
    // carry a trustworthy project root.
    warnings.push(`${qoderVariantProfiles[variant].label}：${inferredProjectNames.length} 个项目的路径由 projects 目录名推断，含连字符的目录名可能不准确（${inferredProjectNames.slice(0, 2).join("、")}${inferredProjectNames.length > 2 ? " 等" : ""}）。`);
  }
  return {
    sessions: truncated ? sessions.slice(0, limit) : sessions,
    projects: [...projectByPath.values()],
    warnings: [...new Set(warnings)],
    truncated
  };
}

/** Qoder publishes no user-visible session title, so the name is project + short id. */
export function qoderSessionDisplayName(projectPath: string | undefined, sessionId: string): string {
  const project = projectPath ? baseName(projectPath) : "";
  const shortId = sessionId.slice(0, 8);
  if (!project) return shortId;
  // A project directory named after the session id would otherwise read "d6a8bf2e · d6a8bf2e".
  return project.toLowerCase() === shortId.toLowerCase() ? project : `${project} · ${shortId}`;
}

function baseName(value: string): string {
  const normalized = value.replace(/\\/g, "/").replace(/\/+$/, "");
  const parts = normalized.split("/");
  return parts[parts.length - 1] ?? "";
}

export function normalizeComparablePath(value: string | undefined): string {
  if (!value) return "";
  return value.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
}

export type QoderVariantProbe = Readonly<{
  variant: QoderVariant;
  label: string;
  home: string;
  homeSource: QoderHomeSource;
  homeExists: boolean;
  product: string;
  documentationUrl: string;
  ide?: QoderIdeResolution;
  cli?: QoderCliResolution;
  dispatcher?: string;
  appStatus?: QoderAppStatus;
  loggedIn: boolean;
  accountName?: string;
  clientVersion?: string;
  snapshotAt?: string;
  routerEndpoint?: string;
  routerHealthy?: boolean;
  sessions: QoderSessionRecord[];
  projects: QoderProjectRecord[];
  warnings: string[];
}>;

export type QoderProbeOptions = Readonly<{
  probe: QoderProbe;
  selection?: QoderVariantSelection;
  configuredHome?: string;
  configuredVariant?: QoderVariant;
  configuredCliBin?: string;
  limit?: number;
  /** Status/health reads installation facts only; it must not walk session logs. */
  skipSessions?: boolean;
}>;

/** Aggregate probe used by both the Manager scan and the CLI resolver. */
export function probeQoderVariants(options: QoderProbeOptions): QoderVariantProbe[] {
  const { probe } = options;
  const results: QoderVariantProbe[] = [];
  for (const candidate of resolveQoderHomeCandidates({
    probe,
    selection: options.selection,
    configuredHome: options.configuredHome,
    configuredVariant: options.configuredVariant
  })) {
    const profile = qoderVariantProfiles[candidate.variant];
    const warnings: string[] = [];
    if (!candidate.exists) {
      warnings.push(`${profile.label}的用户数据目录不存在：${candidate.home}`);
    }
    const appStatus = parseQoderAppStatus(probe.readTextFile(joinPath(candidate.home, ".qoder-app-status.json"), 16 * 1024));
    if (candidate.exists && !appStatus) warnings.push(`${profile.label}：${candidate.home} 下没有可读取的 .qoder-app-status.json，登录状态未知。`);
    if (appStatus && appStatus.product && appStatus.product !== profile.product) {
      warnings.push(`${profile.label}：状态文件的 product 为 ${appStatus.product}，与预期 ${profile.product} 不一致。`);
    }
    const ide = resolveQoderIde(probe, candidate.variant);
    const cli = resolveQoderCli(probe, candidate.variant, candidate.home, options.configuredCliBin);
    const dispatcherPath = joinPath(candidate.home, ...profile.dispatcherRelativePath);
    const dispatcher = probe.fileExists(dispatcherPath) ? dispatcherPath : undefined;
    if (ide && !cli) {
      warnings.push(`${profile.label}：已安装 IDE，但未找到命令行 ${profile.cliCommand}；RabiRoute 只能投递到 CLI 会话，请先安装 CLI。`);
    }
    if (!ide && !cli) warnings.push(`${profile.label}：未发现 IDE 与 CLI。`);
    const sessionScan = candidate.exists && !options.skipSessions
      ? scanQoderSessions(probe, candidate.variant, candidate.home, { limit: options.limit })
      : { sessions: [], projects: [], warnings: [], truncated: false };
    results.push({
      variant: candidate.variant,
      label: profile.label,
      home: candidate.home,
      homeSource: candidate.source,
      homeExists: candidate.exists,
      product: profile.product,
      documentationUrl: profile.documentationUrl,
      ...(ide ? { ide } : {}),
      ...(cli ? { cli } : {}),
      ...(dispatcher ? { dispatcher } : {}),
      ...(appStatus ? { appStatus } : {}),
      loggedIn: appStatus?.loggedIn === true,
      ...(appStatus?.name ? { accountName: appStatus.name } : {}),
      ...(appStatus?.version ? { clientVersion: appStatus.version } : {}),
      ...(appStatus?.snapshotAt ? { snapshotAt: appStatus.snapshotAt } : {}),
      sessions: sessionScan.sessions,
      projects: sessionScan.projects,
      warnings: [...warnings, ...sessionScan.warnings]
    });
  }
  return results;
}

/** Picks the variant a delivery must use. Explicit selection wins; otherwise the newest signed-in one. */
export function selectDeliveryVariant(
  probes: readonly QoderVariantProbe[],
  selection: QoderVariantSelection,
  preferredVariant?: QoderVariant
): QoderVariantProbe | undefined {
  if (selection !== "auto") return probes.find(probe => probe.variant === selection);
  if (preferredVariant) {
    const preferred = probes.find(probe => probe.variant === preferredVariant);
    if (preferred) return preferred;
  }
  const signedIn = probes.filter(probe => probe.homeExists && probe.loggedIn);
  return signedIn[0] ?? probes.find(probe => probe.homeExists) ?? probes[0];
}
