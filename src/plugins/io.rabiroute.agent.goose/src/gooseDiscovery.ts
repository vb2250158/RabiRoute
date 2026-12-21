import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import {
  GOOSE_CLI_COMMANDS_DOC_URL,
  GOOSE_INSTALL_DOC_URL,
  GOOSE_SESSION_STORE_VERSION,
  assertSafeGooseSessionId,
  buildGooseRunArgs,
  classifyGooseFailure,
  gooseInstallCommand,
  gooseLaunchCandidates,
  goosePathCandidates,
  parseGooseSessionListJson,
  parseGooseVersion,
  readGooseAuthState,
  readGooseConfigYaml,
  resolveGoosePaths,
  type GooseAuthState,
  type GooseConfigFile,
  type GooseFailure,
  type GoosePaths,
  type GooseSessionRow
} from "./gooseContract.js";

/**
 * Read-only goose discovery.
 *
 * Two documented surfaces are read, in this order:
 * 1. the official CLI (`goose session list --format json`), which is the
 *    supported contract;
 * 2. goose's own SQLite store (`<data>/sessions/sessions.db`, since 1.10.0),
 *    opened read-only, used when the CLI is unavailable or fails.
 *
 * Neither path creates a session, runs a prompt or writes the database.
 */

export type GooseProcessOutcome = {
  stdout: string;
  stderr: string;
  code: number | null;
  signal: NodeJS.Signals | null;
  timedOut: boolean;
};

export type GooseProbeRunner = (input: {
  command: string;
  args: string[];
  cwd?: string;
  timeoutMs: number;
}) => Promise<GooseProcessOutcome>;

type Environment = Record<string, string | undefined>;

export type GooseSessionSource = "cli" | "sqlite" | "none";

export type GooseProject = { label: string; path: string; exists: boolean };

export type GooseDiscovery = {
  installed: boolean;
  launchKind: "file" | "command";
  binPath: string;
  version?: string;
  paths: GoosePaths;
  config: GooseConfigFile;
  auth: GooseAuthState;
  sessions: GooseSessionRow[];
  projects: GooseProject[];
  sessionSource: GooseSessionSource;
  dropped: number;
  warnings: string[];
  sqliteError?: string;
  cliError?: string;
  sessionDbPresent: boolean;
  installCommand: string;
};

export type GooseDiscoveryOptions = Readonly<{
  env?: Environment;
  platform?: NodeJS.Platform;
  isFile?: (file: string) => boolean | Promise<boolean>;
  signal?: AbortSignal;
  runner?: GooseProbeRunner;
  /** Explicit Route CLI path; wins over environment/default discovery. */
  bin?: string;
  includeVersion?: boolean;
  sessionLimit?: number;
  allCliSessions?: boolean;
}>;

const MAX_SESSIONS = 2000;
const DEFAULT_SESSION_LIMIT = 500;

/** SQLite rows are stored as `CURRENT_TIMESTAMP` text, which is UTC without a suffix. */
export function sqliteTimestampToIso(value: unknown): string | undefined {
  if (typeof value === "number" && Number.isFinite(value) && value > 0) {
    const millis = value > 1_000_000_000_000 ? value : value * 1000;
    const parsed = new Date(millis);
    return Number.isNaN(parsed.getTime()) ? undefined : parsed.toISOString();
  }
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  const sqliteUtc = /^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}:\d{2})(?:\.(\d{1,9}))?$/.exec(trimmed);
  if (sqliteUtc) {
    const parsed = new Date(`${sqliteUtc[1]}T${sqliteUtc[2]}.${(sqliteUtc[3] ?? "000").padEnd(3, "0").slice(0, 3)}Z`);
    return Number.isNaN(parsed.getTime()) ? trimmed : parsed.toISOString();
  }
  const parsed = new Date(trimmed);
  return Number.isNaN(parsed.getTime()) ? trimmed : parsed.toISOString();
}

type SqliteDatabase = {
  prepare(sql: string): { all(...params: unknown[]): unknown[] };
  close(): void;
};

export type SqliteOpen = (file: string) => SqliteDatabase;

/**
 * Opens goose's store read-only through `node:sqlite`.
 *
 * The adapter never uses a write connection: goose owns this database, and a
 * concurrent write from RabiRoute would race goose's own migrations.
 */
export const openGooseDatabaseSync: SqliteOpen = (file) => {
  const module = loadSqliteModule();
  return new module.DatabaseSync(file, { readOnly: true });
};

let cachedSqliteModule: { DatabaseSync: new (file: string, options?: { readOnly?: boolean }) => SqliteDatabase } | undefined;

function loadSqliteModule(): { DatabaseSync: new (file: string, options?: { readOnly?: boolean }) => SqliteDatabase } {
  if (cachedSqliteModule) return cachedSqliteModule;
  // `node:sqlite` is built in from Node 22.5; the repository requires >= 22.13.
  try {
    const requireModule = createRequire(import.meta.url);
    const loaded = requireModule("node:sqlite") as { DatabaseSync?: new (file: string, options?: { readOnly?: boolean }) => SqliteDatabase };
    if (typeof loaded?.DatabaseSync === "function") {
      cachedSqliteModule = { DatabaseSync: loaded.DatabaseSync };
      return cachedSqliteModule;
    }
  } catch {
    // Fall through to the explicit error below.
  }
  throw new Error("当前 Node 不包含 node:sqlite，无法只读读取 goose 会话库。");
}

/** Column set of the `sessions` table, so a schema change degrades instead of throwing. */
function tableColumns(database: SqliteDatabase, table: string): Set<string> {
  try {
    const rows = database.prepare(`PRAGMA table_info(${table})`).all();
    const names = new Set<string>();
    for (const row of rows) {
      if (row && typeof row === "object") {
        const name = (row as { name?: unknown }).name;
        if (typeof name === "string" && name.trim()) names.add(name.trim());
      }
    }
    return names;
  } catch {
    return new Set(["id", "name", "working_dir", "created_at", "updated_at"]);
  }
}

function pickColumn(columns: Set<string>, candidates: readonly string[]): string | undefined {
  return candidates.find(name => columns.has(name));
}

/**
 * Reads goose sessions straight from the SQLite store without writing it.
 *
 * Schema read from crates/goose/src/session/session_manager.rs:
 * `sessions(id, name, user_set_name, session_type, working_dir, created_at,
 * updated_at, last_message_at, ...)`. Missing optional columns degrade to
 * `undefined` instead of failing the whole scan.
 */
export function readGooseSessionsFromSqlite(
  dbPath: string,
  options: Readonly<{ limit?: number; open?: SqliteOpen; isFile?: (file: string) => boolean }> = {}
): { rows: GooseSessionRow[]; skipped: number } {
  const isFile = options.isFile ?? ((file: string) => { try { return fs.statSync(file).isFile(); } catch { return false; } });
  if (!isFile(dbPath)) throw new Error(`goose 会话库不存在：${dbPath}`);
  const database = (options.open ?? openGooseDatabaseSync)(dbPath);
  try {
    const columns = tableColumns(database, "sessions");
    const idColumn = pickColumn(columns, ["id"]);
    if (!idColumn) throw new Error("goose 会话库缺少 sessions.id 列。");
    const nameColumn = pickColumn(columns, ["name"]);
    const userNamedColumn = pickColumn(columns, ["user_set_name"]);
    const workingDirColumn = pickColumn(columns, ["working_dir"]);
    const updatedColumn = pickColumn(columns, ["last_message_at", "updated_at", "created_at"]);
    const select = [
      `${idColumn} as id`,
      nameColumn ? `${nameColumn} as name` : undefined,
      userNamedColumn ? `${userNamedColumn} as user_set_name` : undefined,
      workingDirColumn ? `${workingDirColumn} as working_dir` : undefined,
      updatedColumn ? `${updatedColumn} as updated_at` : undefined
    ].filter(Boolean).join(", ");
    const order = pickColumn(columns, ["last_message_at", "updated_at", "created_at"]);
    const limit = Math.max(1, Math.min(MAX_SESSIONS, Math.trunc(options.limit ?? DEFAULT_SESSION_LIMIT) || DEFAULT_SESSION_LIMIT));
    const sql = `select ${select} from sessions${order ? ` order by ${order} desc` : ""} limit ${limit}`;
    const raw = database.prepare(sql).all();
    const rows: GooseSessionRow[] = [];
    let skipped = 0;
    for (const item of raw) {
      if (!item || typeof item !== "object") { skipped += 1; continue; }
      const record = item as Record<string, unknown>;
      const id = typeof record.id === "string" ? record.id.trim() : "";
      if (!id) { skipped += 1; continue; }
      const rawName = typeof record.name === "string" ? record.name.trim() : "";
      const workingDir = typeof record.working_dir === "string" && record.working_dir.trim() ? record.working_dir.trim() : undefined;
      const updatedAt = sqliteTimestampToIso(record.updated_at);
      rows.push({
        id,
        name: rawName || id,
        ...(workingDir ? { workingDir } : {}),
        ...(updatedAt ? { updatedAt } : {}),
        userNamed: typeof record.user_set_name === "string" && record.user_set_name.trim().length > 0,
        source: "sqlite"
      });
    }
    return { rows, skipped };
  } finally {
    try { database.close(); } catch { /* A read-only handle that already closed is not an error here. */ }
  }
}

export function buildGooseSessionListArgs(limit?: number): string[] {
  const args = ["session", "list", "--format", "json"];
  const safeLimit = Number.isFinite(limit) && (limit ?? 0) > 0 ? Math.min(MAX_SESSIONS, Math.trunc(limit!)) : undefined;
  if (safeLimit) args.push("--limit", String(safeLimit));
  return args;
}

/** Reads sessions through the official CLI; parse failures are reported, never guessed. */
export async function readGooseSessionsFromCli(binPath: string, options: Readonly<{
  runner: GooseProbeRunner;
  cwd?: string;
  timeoutMs: number;
  limit?: number;
}>): Promise<{ rows: GooseSessionRow[]; dropped: number }> {
  const outcome = await options.runner({
    command: binPath,
    args: buildGooseSessionListArgs(options.limit),
    ...(options.cwd ? { cwd: options.cwd } : {}),
    timeoutMs: options.timeoutMs
  });
  if (outcome.timedOut) throw new Error("读取 goose 会话列表超时。");
  if (outcome.code !== 0) {
    const detail = (outcome.stderr || outcome.stdout).split(/\r?\n/).map(line => line.trim()).filter(Boolean).slice(0, 3).join(" ");
    throw new Error(detail || `goose session list 退出码 ${outcome.code}`);
  }
  return parseGooseSessionListJson(outcome.stdout);
}

/** The CLI surface wins; SQLite rows fill in sessions the CLI did not return. */
export function mergeGooseSessions(primary: readonly GooseSessionRow[], secondary: readonly GooseSessionRow[]): GooseSessionRow[] {
  const merged = new Map<string, GooseSessionRow>();
  for (const row of primary) if (!merged.has(row.id)) merged.set(row.id, row);
  for (const row of secondary) if (!merged.has(row.id)) merged.set(row.id, row);
  return [...merged.values()].sort((left, right) => (right.updatedAt ?? "").localeCompare(left.updatedAt ?? ""));
}

function normalizePath(value: string): string {
  const resolved = path.resolve(value).replace(/\\/g, "/").replace(/\/+$/, "");
  return process.platform === "win32" ? resolved.toLowerCase() : resolved;
}

/** Projects come from the sessions' own working directories; nothing is invented. */
export function gooseProjectsFromSessions(sessions: readonly GooseSessionRow[]): GooseProject[] {
  const seen = new Map<string, GooseProject>();
  for (const session of sessions) {
    const workingDir = session.workingDir?.trim();
    if (!workingDir) continue;
    const key = normalizePath(workingDir);
    if (!key || seen.has(key)) continue;
    seen.set(key, { label: path.basename(workingDir) || workingDir, path: workingDir, exists: fs.existsSync(workingDir) });
  }
  return [...seen.values()];
}

async function probeVersion(binPath: string, runner: GooseProbeRunner, timeoutMs: number): Promise<string | undefined> {
  try {
    const outcome = await runner({ command: binPath, args: ["--version"], timeoutMs });
    if (outcome.timedOut || outcome.code !== 0) return undefined;
    return parseGooseVersion(`${outcome.stdout}\n${outcome.stderr}`);
  } catch {
    return undefined;
  }
}

async function fileExists(file: string): Promise<boolean> {
  try { return (await fs.promises.stat(file)).isFile(); } catch { return false; }
}

/** Probe in small batches, but always choose by candidate order, never completion time. */
async function probeFiles(files: readonly string[], options: GooseDiscoveryOptions, firstOnly = false) {
  const check = options.isFile ?? fileExists;
  const found = new Set<string>();
  for (let i = 0; i < files.length; i += 4) {
    options.signal?.throwIfAborted();
    const batch = files.slice(i, i + 4);
    const matches = await Promise.all(batch.map(file => check(file)));
    options.signal?.throwIfAborted();
    for (const [index, file] of batch.entries()) {
      if (matches[index]) found.add(file);
      if (firstOnly && found.size) return found;
    }
  }
  return found;
}

async function readConfig(paths: GoosePaths, signal?: AbortSignal): Promise<GooseConfigFile> {
  const file = { path: paths.configFile, exists: paths.configFileExists };
  if (!file.exists) return { ...file, readable: false };
  try {
    const text = await fs.promises.readFile(file.path, { encoding: "utf8", signal });
    return { ...file, readable: true, config: readGooseConfigYaml(text) };
  } catch {
    signal?.throwIfAborted();
    return { ...file, readable: false };
  }
}

/**
 * One read-only scan: executable, configuration, provider, projects and sessions.
 *
 * Nothing here starts a model turn, creates a session, or writes goose's files.
 */
export async function discoverGoose(options: GooseDiscoveryOptions = {}): Promise<GooseDiscovery> {
  const env = options.env ?? process.env;
  const platform = options.platform ?? process.platform;
  const runner = options.runner;
  const { configured, candidates } = gooseLaunchCandidates({ env, platform, configuredBin: options.bin });
  const [executable] = await probeFiles(candidates, options, true);
  const installed = executable !== undefined;
  const command = configured ?? executable ?? "goose";
  const locations = goosePathCandidates({ env, platform });
  const files = await probeFiles([...new Set(locations.flatMap(entry => [entry.sessionsDb, entry.configFile]))], options);
  const isFile = (file: string) => files.has(file);
  const paths = resolveGoosePaths({ env, platform, isFile });
  const config = await readConfig(paths, options.signal);
  options.signal?.throwIfAborted();
  const auth = readGooseAuthState({ env, config, keyringDisabled: Boolean(env.GOOSE_DISABLE_KEYRING?.trim()) });
  const warnings: string[] = [];
  const probeTimeout = Number(env.RABIROUTE_GOOSE_PROBE_TIMEOUT_MS);
  const timeoutMs = Number.isFinite(probeTimeout) && probeTimeout > 0 ? probeTimeout : 15_000;
  const sessionLimit = options.sessionLimit ?? DEFAULT_SESSION_LIMIT;

  let cliRows: GooseSessionRow[] = [];
  let cliDropped = 0;
  let cliError: string | undefined;
  if (installed && runner) {
    try {
      const read = await readGooseSessionsFromCli(command, { runner, timeoutMs, limit: options.allCliSessions ? undefined : sessionLimit });
      cliRows = read.rows;
      cliDropped = read.dropped;
    } catch (error) {
      cliError = error instanceof Error ? error.message : String(error);
    }
  }

  options.signal?.throwIfAborted();
  let sqliteRows: GooseSessionRow[] = [];
  let sqliteError: string | undefined;
  if (paths.sessionsDbExists) {
    try {
      const read = readGooseSessionsFromSqlite(paths.sessionsDb, { limit: sessionLimit, isFile });
      sqliteRows = read.rows;
    } catch (error) {
      sqliteError = error instanceof Error ? error.message : String(error);
    }
  }

  const sessions = mergeGooseSessions(cliRows, sqliteRows);
  const sessionSource: GooseSessionSource = cliRows.length ? "cli" : sqliteRows.length ? "sqlite" : "none";
  const version = installed && runner && options.includeVersion !== false ? await probeVersion(command, runner, timeoutMs) : undefined;
  options.signal?.throwIfAborted();

  if (!installed) {
    warnings.unshift(`未找到 goose 可执行文件。安装 goose CLI（Windows PowerShell）：${gooseInstallCommand(platform)}；装好后重启 RabiRoute 再点刷新。`);
  }
  if (installed && runner && cliError) warnings.push(`goose session list 读取失败：${cliError}`);
  if (sqliteError) warnings.push(`读取 ${paths.sessionsDb} 失败：${sqliteError}`);
  if (!paths.sessionsDbExists && paths.relocated) {
    warnings.push(`GOOSE_PATH_ROOT 指向 ${paths.root}，但那里没有 sessions/sessions.db。`);
  }
  if (!config.exists) warnings.push(`没有找到 goose 配置文件（期望 ${paths.configFile}）。运行 goose configure 完成 provider 设置。`);
  if (config.exists && !config.readable) warnings.push(`goose 配置文件存在但无法读取：${paths.configFile}`);
  if (!auth.configured) warnings.push(auth.message);
  if (installed && !version && options.includeVersion !== false && !cliError) {
    warnings.push("已找到 goose，但没有读到版本号；请确认该路径可以直接执行。");
  }
  if (cliDropped) warnings.push(`有 ${cliDropped} 条 goose 会话缺少会话 ID，已跳过。`);
  if (sessions.length === 0) {
    warnings.push(`还没有读到任何 goose 会话。先在 goose 里创建并使用一个会话，然后刷新扫描（会话库期望路径：${paths.sessionsDb}）。`);
  }
  if (env.GOOSE_DISABLE_KEYRING?.trim()) {
    warnings.push("GOOSE_DISABLE_KEYRING 已设置：本次 goose 子进程不会读取系统钥匙串，请确认凭据来自环境变量或 secrets.yaml。");
  } else if (auth.configured) {
    warnings.push("goose 默认用系统钥匙串读取凭据；无人值守投递若卡在授权弹窗，可对该进程设置 GOOSE_DISABLE_KEYRING=1 并改用凭据环境变量。");
  }

  return {
    installed,
    launchKind: configured || installed ? "file" : "command",
    binPath: command,
    ...(version ? { version } : {}),
    paths,
    config,
    auth,
    sessions,
    projects: gooseProjectsFromSessions(sessions),
    sessionSource,
    dropped: cliDropped,
    warnings: warnings.filter(Boolean),
    ...(sqliteError ? { sqliteError } : {}),
    ...(cliError ? { cliError } : {}),
    sessionDbPresent: paths.sessionsDbExists,
    installCommand: gooseInstallCommand(platform)
  };
}

/** Explains what a failed delivery means for this Agent, for cards and Manager errors. */
export function gooseFailureFromError(error: unknown): GooseFailure {
  const code = (error as { code?: unknown })?.code;
  const message = error instanceof Error ? error.message : String(error);
  switch (code) {
    case "GOOSE_CLI_MISSING":
      return { class: "not-installed", message: "找不到 goose 可执行文件。", repair: `安装 goose CLI 或在卡片里填写完整路径。安装文档：${GOOSE_INSTALL_DOC_URL}` };
    case "GOOSE_SESSION_REQUIRED":
      return { class: "input", message: "还没有绑定 goose 会话。", repair: "在 Rabi 设置里刷新扫描并选择会话，或填写新会话名称后保存。" };
    case "GOOSE_SESSION_NOT_FOUND":
      return { class: "session", message: "goose 找不到该会话。", repair: "刷新扫描后重新选择；也可以先运行一次 goose session list 确认会话仍然存在。" };
    case "GOOSE_WORKDIR_MISSING":
      return { class: "workspace", message: "工作目录不存在或无法进入。", repair: "在设置里重新选择项目目录，或清空目录让适配器使用会话自己的 working_dir。" };
    case "GOOSE_AUTH_REQUIRED":
      return { class: "auth", message: "goose 没有可用的模型凭据。", repair: "运行 goose configure 或设置 provider 凭据环境变量后重试。" };
    case "GOOSE_TIMEOUT":
      return { class: "timeout", message: "goose 投递超时，已终止本次进程。", repair: "确认该会话没有等待交互式确认；必要时提高超时时间。" };
    case "GOOSE_OUTPUT_UNREADABLE":
      return { class: "result", message: "goose 的输出不是预期的 JSON。", repair: `确认 goose 版本支持 --output-format json（${GOOSE_CLI_COMMANDS_DOC_URL}），并把状态文件里的 stdout 预览附给维护者。` };
    case "GOOSE_STATE_UNAVAILABLE":
      return { class: "result", message: "无法写入投递状态文件。", repair: "检查 Rabi 数据目录的写入权限。" };
    default:
      return { class: "turn", message, repair: "查看状态文件与 goose 日志，确认 provider、目录与会话后重试。" };
  }
}

/** Shared diagnostic sentence used by the card and the Manager status operation. */
export function describeGooseSessionStore(paths: GoosePaths): string {
  return paths.sessionsDbExists
    ? `会话库（只读）：${paths.sessionsDb}`
    : `会话库期望路径：${paths.sessionsDb}（goose ${GOOSE_SESSION_STORE_VERSION}+ 使用 SQLite 存储）`;
}
