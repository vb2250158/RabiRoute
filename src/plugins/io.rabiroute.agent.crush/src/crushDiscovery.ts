import fs from "node:fs";
import path from "node:path";
import { agentAdapterManifest } from "@rabiroute/host-api/shared/agentAdapterCapabilities";
import type { AgentScanResult } from "@rabiroute/host-api/agentAdapters/managerTypes";
import type { AgentAdapterDescriptor } from "@rabiroute/plugin-sdk";
import {
  buildSessionListArguments, buildVersionArguments, parseCrushVersion, parseSessionListJson,
  resolveCrushBin, crushProbeTimeoutMs, spawnCrush, type CrushRunner
} from "./crushCli.js";
import { readCrushProjects, resolveCrushPaths, type CrushEnvironment, type CrushPaths } from "./crushPaths.js";
import {
  readCrushSessionDatabase, sessionRowFromRecord, sortCrushSessions, toCrushScanSessions,
  type CrushSessionRow
} from "./crushSessions.js";

/** Provider credential environment variables documented by Crush; only presence is ever read. */
export const CRUSH_PROVIDER_ENV_VARS = [
  "HYPER_API_KEY", "ANTHROPIC_API_KEY", "OPENAI_API_KEY", "GEMINI_API_KEY", "OPENROUTER_API_KEY",
  "ZAI_API_KEY", "ZHIPU_API_KEY", "MINIMAX_API_KEY", "CEREBRAS_API_KEY", "GROQ_API_KEY",
  "DEEPSEEK_API_KEY", "MOONSHOT_API_KEY", "XAI_API_KEY", "FIREWORKS_API_KEY", "NEBIUS_API_KEY",
  "CORTECS_API_KEY", "VENICE_API_KEY", "SCW_SECRET_KEY", "HF_TOKEN", "AWS_ACCESS_KEY_ID",
  "AZURE_OPENAI_API_KEY", "VERTEXAI_PROJECT"
] as const;

export type CrushCredentialSource = "config-json" | "data-json" | "crushrc" | "environment";

export type CrushAuthState = Readonly<{
  configured: boolean;
  providers: string[];
  /** Selected models as declared by the legacy JSON config, e.g. `large:anthropic/claude-sonnet-4`. */
  models: string[];
  envKeys: string[];
  sources: CrushCredentialSource[];
  /** True when the only evidence is text inside the Bash `crushrc`, which is never executed here. */
  heuristic: boolean;
  configFile: string;
  rcFile: string;
  dataConfigFile: string;
  detail: string;
}>;

type JsonConfigRead = Readonly<{ file: string; readable: boolean; providers: string[]; models: string[] }>;

function readJsonConfig(file: string, env: CrushEnvironment): JsonConfigRead {
  let data: unknown;
  try {
    data = JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return { file, readable: false, providers: [], models: [] };
  }
  const root = (data && typeof data === "object" && !Array.isArray(data)) ? data as Record<string, unknown> : {};
  const providers: string[] = [];
  const rawProviders = root.providers;
  if (rawProviders && typeof rawProviders === "object" && !Array.isArray(rawProviders)) {
    for (const [name, entry] of Object.entries(rawProviders as Record<string, unknown>)) {
      if (!name.trim()) continue;
      if (!entry || typeof entry !== "object") continue;
      const record = entry as Record<string, unknown>;
      const apiKey = typeof record.api_key === "string" ? record.api_key.trim() : "";
      const baseUrl = typeof record.base_url === "string" ? record.base_url.trim() : "";
      const declared = typeof record.type === "string" ? record.type.trim() : "";
      // `$VAR` is expanded by Crush at load time; the variable name is checked, never its value.
      const expands = /^\$\{?([A-Z][A-Z0-9_]*)\}?$/.exec(apiKey);
      if (expands && !env[expands[1] ?? ""]?.trim()) continue;
      if (apiKey || baseUrl || declared) providers.push(name.trim());
    }
  }
  const models: string[] = [];
  const rawModels = root.models;
  if (rawModels && typeof rawModels === "object" && !Array.isArray(rawModels)) {
    for (const [slot, entry] of Object.entries(rawModels as Record<string, unknown>)) {
      if (!entry || typeof entry !== "object") continue;
      const record = entry as Record<string, unknown>;
      const provider = typeof record.provider === "string" ? record.provider.trim() : "";
      const model = typeof record.model === "string" ? record.model.trim() : "";
      if (provider || model) models.push(`${slot}:${provider}${provider && model ? "/" : ""}${model}`);
    }
  }
  return { file, readable: true, providers, models };
}

/**
 * Crush reads `crushrc` (Bash) as trusted code; this adapter never executes it.
 * A textual hit is reported as a hint so the card can tell the user why it is
 * uncertain, instead of claiming a provider is configured.
 */
function readRcHint(file: string): { readable: boolean; hit: boolean } {
  let text: string;
  try {
    text = fs.readFileSync(file, "utf8");
  } catch {
    return { readable: false, hit: false };
  }
  return { readable: true, hit: /(^|\s)provider\s+(add|set)\b|--api-key\b|provider\s+login\b/m.test(text) };
}

/** Read-only credential detection: file contents and environment names, never values. */
export function detectCrushAuth(paths: CrushPaths, env: CrushEnvironment = process.env): CrushAuthState {
  const globalConfig = readJsonConfig(paths.globalConfigFile, env);
  const dataConfig = readJsonConfig(paths.dataConfigFile, env);
  const rc = readRcHint(paths.globalRcFile);
  const envKeys = CRUSH_PROVIDER_ENV_VARS.filter(name => Boolean(env[name]?.trim()));
  const providers = [...new Set([...globalConfig.providers, ...dataConfig.providers])].sort();
  const sources: CrushCredentialSource[] = [];
  if (globalConfig.providers.length) sources.push("config-json");
  if (dataConfig.providers.length) sources.push("data-json");
  if (envKeys.length) sources.push("environment");
  if (rc.hit) sources.push("crushrc");
  const configured = providers.length > 0 || envKeys.length > 0;
  const parts: string[] = [];
  if (providers.length) parts.push(`配置文件里的 provider：${providers.join("、")}`);
  if (envKeys.length) parts.push(`环境变量：${envKeys.join("、")}`);
  if (rc.readable) parts.push(rc.hit ? "crushrc 里出现 provider 配置行（未执行，仅作提示）" : "crushrc 存在但没有 provider 配置行");
  if (dataConfig.models.length) parts.push(`已选模型：${dataConfig.models.join("、")}`);
  const detail = configured
    ? `已发现 Crush provider 凭据：${parts.join("；")}。`
    : `${parts.length ? `${parts.join("；")}。` : ""}未发现 Crush provider 凭据；请运行 crush 并在模型选择器里粘贴 API key，或设置 provider 的 API key 环境变量。`;
  return {
    configured,
    providers,
    models: [...new Set([...globalConfig.models, ...dataConfig.models])].sort(),
    envKeys,
    sources,
    heuristic: configured === false && rc.hit,
    configFile: paths.globalConfigFile,
    rcFile: paths.globalRcFile,
    dataConfigFile: paths.dataConfigFile,
    detail
  };
}

export type CrushScanOptions = {
  manifest?: AgentAdapterDescriptor;
  cliBin?: string;
  limit?: number;
  offset?: number;
  query?: string;
  /** Skip the session read; the install/auth/project part of the scan still runs. */
  includeSessions?: boolean;
  runner?: CrushRunner;
  paths?: CrushPaths;
  env?: CrushEnvironment;
};

export type CrushScanResult = Omit<AgentScanResult, "warnings" | "projects" | "sessions" | "sessionPage"> & {
  warnings: string[];
  projects: NonNullable<AgentScanResult["projects"]>;
  sessions: NonNullable<AgentScanResult["sessions"]>;
  sessionPage: NonNullable<AgentScanResult["sessionPage"]>;
  binPath: string;
  version?: string;
  dataDir: string;
  projectsFile: string;
  configFile: string;
  rcFile: string;
  authProviders: string[];
  authModels: string[];
  authSources: CrushCredentialSource[];
  authHeuristic: boolean;
  loginCommand: string;
  sessionCount: number;
  /** Where the session rows came from, so an empty list is never mistaken for "no sessions". */
  sessionSource: "sqlite" | "cli" | "mixed" | "none";
};

const MAX_SESSION_ROWS = 5000;
const DEFAULT_LIMIT = 100;

export function loginCommandFor(bin: string): string {
  const name = path.basename(bin).replace(/\.(exe|cmd|bat)$/i, "") || "crush";
  return `${name} login`;
}

export function filterCrushSessions(rows: readonly CrushSessionRow[], query: string | undefined): CrushSessionRow[] {
  const needle = query?.trim().toLowerCase();
  if (!needle) return [...rows];
  return rows.filter(row => row.title.toLowerCase().includes(needle)
    || row.projectPath.toLowerCase().includes(needle)
    || row.id.toLowerCase().includes(needle));
}

export function paginateCrushSessions(rows: readonly CrushSessionRow[], offset: number, limit: number): {
  page: CrushSessionRow[]; hasMore: boolean; nextOffset?: number;
} {
  const start = Math.max(0, Math.trunc(offset) || 0);
  const size = Math.max(1, Math.min(MAX_SESSION_ROWS, Math.trunc(limit) || DEFAULT_LIMIT));
  const page = rows.slice(start, start + size);
  const hasMore = start + page.length < rows.length;
  return { page, hasMore, ...(hasMore ? { nextOffset: start + page.length } : {}) };
}

export type CrushProjectCandidateRow = Readonly<{ projectPath: string; dataDir: string }>;

function candidatesForScan(paths: CrushPaths): CrushProjectCandidateRow[] {
  const registry = readCrushProjects(paths.projectsFile);
  if (!registry.ok) return [];
  return registry.rows.map(row => ({ projectPath: row.path, dataDir: row.dataDir }));
}

async function readSessionsViaCli(
  bin: string,
  project: CrushProjectCandidateRow,
  run: CrushRunner
): Promise<{ rows: CrushSessionRow[]; error?: string }> {
  try {
    const outcome = await run({
      command: bin,
      args: buildSessionListArguments(project.projectPath),
      cwd: project.projectPath,
      timeoutMs: crushProbeTimeoutMs() * 2
    });
    if (outcome.timedOut) return { rows: [], error: `读取 ${project.projectPath} 的会话超时。` };
    if (outcome.code !== 0) {
      return { rows: [], error: firstText(outcome.stderr, outcome.stdout) || `crush session list 退出码 ${outcome.code}` };
    }
    const listed = parseSessionListJson(outcome.stdout);
    const context = { projectPath: project.projectPath, dataDir: project.dataDir, databasePath: path.join(project.dataDir, "crush.db") };
    const rows: CrushSessionRow[] = [];
    for (const item of listed.rows) {
      const row = sessionRowFromRecord(
        { id: item.uuid, title: item.title, parent_session_id: "", created_at: epochFromIso(item.created), updated_at: epochFromIso(item.modified) },
        context
      );
      if (row) rows.push(row);
    }
    return { rows };
  } catch (error) {
    return { rows: [], error: error instanceof Error ? error.message : String(error) };
  }
}

function epochFromIso(value: string | undefined): number | undefined {
  if (!value) return undefined;
  const time = Date.parse(value);
  return Number.isFinite(time) ? Math.floor(time / 1000) : undefined;
}

function firstText(...values: string[]): string {
  for (const value of values) {
    const text = value.split(/\r?\n/).map(line => line.trim()).filter(Boolean).slice(0, 4).join(" ");
    if (text) return text;
  }
  return "";
}

async function onPath(run: CrushRunner, command: string): Promise<boolean> {
  const locator = process.platform === "win32" ? "where.exe" : "which";
  try {
    const outcome = await run({ command: locator, args: [command], timeoutMs: crushProbeTimeoutMs() });
    return !outcome.timedOut && outcome.code === 0 && outcome.stdout.trim().length > 0;
  } catch {
    return false;
  }
}

async function probeVersion(bin: string, run: CrushRunner): Promise<string | undefined> {
  try {
    const outcome = await run({ command: bin, args: buildVersionArguments(), timeoutMs: crushProbeTimeoutMs() });
    if (outcome.timedOut || outcome.code !== 0) return undefined;
    return parseCrushVersion(`${outcome.stdout}\n${outcome.stderr}`);
  } catch {
    return undefined;
  }
}

/** A single read-only scan: no prompt, no session creation, no configuration change. */
export async function discoverCrush(options: CrushScanOptions = {}): Promise<CrushScanResult> {
  const manifest = options.manifest ?? agentAdapterManifest("crush");
  const run = options.runner ?? spawnCrush;
  const paths = options.paths ?? resolveCrushPaths({ ...(options.env ? { env: options.env } : {}) });
  const binPath = resolveCrushBin(options.cliBin);
  const warnings: string[] = [];
  const installed = binPath === "crush" ? await onPath(run, binPath) : fs.existsSync(binPath);
  const version = installed ? await probeVersion(binPath, run) : undefined;
  const auth = detectCrushAuth(paths, options.env ?? process.env);

  let rows: CrushSessionRow[] = [];
  let dropped = 0;
  const readErrors: string[] = [];
  let cliUsed = 0;
  let sqliteUsed = 0;
  if (installed && options.includeSessions !== false) {
    for (const project of candidatesForScan(paths)) {
      const read = await readCrushSessionDatabase(project.dataDir, project.projectPath);
      if (read.ok) {
        rows.push(...read.rows);
        dropped += read.dropped;
        sqliteUsed += 1;
        continue;
      }
      // A database the current runtime cannot open read-only still has an official read path.
      const viaCli = await readSessionsViaCli(binPath, project, run);
      if (viaCli.error) readErrors.push(`${project.projectPath}：${viaCli.error}`);
      else { rows.push(...viaCli.rows); cliUsed += 1; }
    }
  }
  const sorted = sortCrushSessions(rows).slice(0, MAX_SESSION_ROWS);
  const filtered = filterCrushSessions(sorted, options.query);
  const { page, hasMore, nextOffset } = paginateCrushSessions(filtered, options.offset ?? 0, options.limit ?? DEFAULT_LIMIT);
  const sessionSource: CrushScanResult["sessionSource"] = sqliteUsed && cliUsed ? "mixed" : sqliteUsed ? "sqlite" : cliUsed ? "cli" : "none";

  if (!installed) warnings.push("未找到 Crush 可执行文件；请先安装 Crush，或在卡片里填写 CLI 路径。");
  if (installed && !version) warnings.push("已找到 Crush，但无法读取版本号；请确认该路径可以直接执行。");
  if (!auth.configured) warnings.push("未发现 Crush provider 凭据；请运行 crush 在模型选择器里粘贴 API key，或设置 provider 的 API key 环境变量。");
  if (auth.heuristic) warnings.push("只在 crushrc 里看到 provider 配置行；这是文本提示，Rabi 不会执行该脚本，请以 Crush 自己的登录状态为准。");
  if (readErrors.length) warnings.push(`部分项目读取会话失败：${readErrors.join("；")}。失败的会话不会被列表当作已删除。`);
  if (installed && !readErrors.length && rows.length === 0) {
    warnings.push("Crush 还没有会话数据；先在 Crush 里用一次，会话才会出现在这里。本适配器不会替你创建会话。");
  }
  if (rows.length > MAX_SESSION_ROWS) warnings.push(`Crush 会话超过 ${MAX_SESSION_ROWS} 条，扫描只读取最近 ${MAX_SESSION_ROWS} 条。`);
  if (dropped) warnings.push(`有 ${dropped} 条 Crush 会话缺少会话 ID，已跳过。`);
  if (manifest.maturity !== "verified") {
    warnings.push("该适配器尚未完成完整端到端验证，投递结果请在 Crush 里复核。");
  }

  const projects = (() => {
    const seen = new Map<string, { label: string; path: string; exists: boolean }>();
    const registry = readCrushProjects(paths.projectsFile);
    const projectRows = registry.ok ? registry.rows : [];
    for (const row of projectRows) {
      const key = row.path.toLowerCase().replace(/\\/g, "/").replace(/\/+$/, "");
      if (!key || seen.has(key)) continue;
      seen.set(key, { label: path.basename(row.path) || row.path, path: row.path, exists: fs.existsSync(row.path) });
    }
    for (const session of rows) {
      const key = session.projectPath.toLowerCase().replace(/\\/g, "/").replace(/\/+$/, "");
      if (!key || seen.has(key)) continue;
      seen.set(key, { label: path.basename(session.projectPath) || session.projectPath, path: session.projectPath, exists: fs.existsSync(session.projectPath) });
    }
    return [...seen.values()];
  })();

  const installCandidates = installed
    ? [{ label: path.basename(binPath) || binPath, path: binPath }]
    : [
      { label: "Crush 文档（安装与上手）", url: "https://crush.charm.land/installation" },
      { label: "brew install charmbracelet/tap/crush", url: "https://crush.charm.land/installation" },
      { label: "npm install -g @charmland/crush", url: "https://www.npmjs.com/package/@charmland/crush" },
      { label: "winget install charmbracelet.crush", url: "https://crush.charm.land/installation" }
    ];

  return {
    type: manifest.type,
    label: manifest.label,
    maturity: manifest.maturity,
    transport: { ...manifest.transport },
    ...(manifest.host ? { host: { ...manifest.host } } : {}),
    installed,
    installCandidates,
    auth: {
      required: true,
      loggedIn: auth.configured,
      loginUrl: "https://crush.charm.land/providers/index",
      message: auth.detail
    },
    projects,
    sessions: toCrushScanSessions(page),
    sessionPage: {
      offset: Math.max(0, Math.trunc(options.offset ?? 0) || 0),
      limit: Math.max(1, Math.trunc(options.limit ?? DEFAULT_LIMIT) || DEFAULT_LIMIT),
      returned: page.length,
      hasMore,
      ...(nextOffset !== undefined ? { nextOffset } : {})
    },
    models: [],
    warnings,
    binPath,
    ...(version ? { version } : {}),
    dataDir: paths.dataDir,
    projectsFile: paths.projectsFile,
    configFile: paths.globalConfigFile,
    rcFile: paths.globalRcFile,
    authProviders: auth.providers,
    authModels: auth.models,
    authSources: auth.sources,
    authHeuristic: auth.heuristic,
    loginCommand: loginCommandFor(binPath),
    sessionCount: sorted.length,
    sessionSource
  };
}

/** Actionable text for a failed delivery or scan, reused by the card and the Manager. */
export function crushActionableError(error: unknown): string {
  const code = (error as { code?: unknown })?.code;
  const message = error instanceof Error ? error.message : String(error);
  switch (code) {
    case "CRUSH_CLI_MISSING": return "未找到 Crush 可执行文件：请安装 Crush，或在卡片里填写 CLI 路径。";
    case "CRUSH_SESSION_REQUIRED": return "请先在 Rabi 设置里选择要投递的 Crush 会话。";
    case "CRUSH_SESSION_NOT_FOUND": return "Crush 找不到已保存的会话：请刷新扫描并重新选择会话。";
    case "CRUSH_SESSION_AMBIGUOUS": return "该会话 ID 前缀匹配到多个会话：请从下拉里重新选择完整会话。";
    case "CRUSH_SESSION_IS_CHILD": return "该会话是子会话，无法续接：请选择顶层会话。";
    case "CRUSH_WORKDIR_MISSING": return "Crush 无法进入该会话所在的项目目录：请确认目录仍然存在。";
    case "CRUSH_PROVIDER_REQUIRED": return "Crush 还没有配置 provider：请先运行 crush 完成模型与 API key 配置。";
    case "CRUSH_AUTH_REQUIRED": return "Crush 凭据无效或已过期：请重新运行 crush 或更新 provider 的 API key。";
    case "CRUSH_TIMEOUT": return "Crush 投递超时，已终止本次进程；请确认模型额度与服务状态后重试。";
    case "CRUSH_STATE_UNAVAILABLE": return "无法写入投递状态文件：请检查 Rabi 的数据目录权限。";
    default: return message;
  }
}
