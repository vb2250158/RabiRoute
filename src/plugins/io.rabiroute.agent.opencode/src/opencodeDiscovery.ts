import fs from "node:fs";
import path from "node:path";
import { agentAdapterManifest } from "@rabiroute/host-api/shared/agentAdapterCapabilities";
import type { AgentScanResult } from "@rabiroute/host-api/agentAdapters/managerTypes";
import type { AgentAdapterDescriptor } from "@rabiroute/plugin-sdk";
import {
  opencodeAuthFile, opencodeDataDir, opencodeProbeTimeoutMs, readOpencodeAuthProviders, resolveOpencodeBin,
  spawnOpencode, type OpencodeProcessOutcome
} from "./opencodeCli.js";

export type OpencodeSessionRow = {
  id: string;
  title: string;
  directory?: string;
  updatedAt?: string;
  archived: boolean;
  model?: string;
};

export type OpencodeScanOptions = {
  manifest?: AgentAdapterDescriptor;
  cliBin?: string;
  limit?: number;
  offset?: number;
  query?: string;
  includeModels?: boolean;
  runner?: (input: { command: string; args: string[]; cwd?: string; stdin?: string; timeoutMs: number }) => Promise<OpencodeProcessOutcome>;
};

/** The scan always reports its own warnings and session page, even when they are empty. */
export type OpencodeScanResult = Omit<AgentScanResult, "warnings" | "projects" | "sessions" | "sessionPage"> & {
  warnings: string[];
  projects: NonNullable<AgentScanResult["projects"]>;
  sessions: NonNullable<AgentScanResult["sessions"]>;
  sessionPage: NonNullable<AgentScanResult["sessionPage"]>;
  binPath: string;
  version?: string;
  dataDir: string;
  authFile: string;
  authProviders: string[];
  loginCommand: string;
  sessionCount: number;
};

const MAX_SESSION_ROWS = 5000;
const DEFAULT_LIMIT = 100;

function sessionListQuery(): string {
  return "select id, title, directory, time_updated, time_archived, model from session where parent_id is null order by time_updated desc";
}

/** The CLI's own JSON surface is the scan contract; unreadable rows are dropped, never guessed. */
export function parseSessionRows(stdout: string): { rows: OpencodeSessionRow[]; dropped: number } {
  let value: unknown;
  try {
    value = JSON.parse(stdout.trim() || "[]");
  } catch {
    throw new Error("opencode 会话列表不是可解析的 JSON。");
  }
  if (!Array.isArray(value)) throw new Error("opencode 会话列表格式不是数组。");
  const rows: OpencodeSessionRow[] = [];
  let dropped = 0;
  for (const item of value) {
    if (!item || typeof item !== "object") { dropped += 1; continue; }
    const row = item as Record<string, unknown>;
    const id = typeof row.id === "string" ? row.id.trim() : "";
    if (!id) { dropped += 1; continue; }
    const updated = typeof row.time_updated === "number" ? row.time_updated : undefined;
    rows.push({
      id,
      title: typeof row.title === "string" && row.title.trim() ? row.title.trim() : id,
      directory: typeof row.directory === "string" && row.directory.trim() ? row.directory.trim() : undefined,
      updatedAt: updated ? new Date(updated).toISOString() : undefined,
      archived: typeof row.time_archived === "number",
      model: typeof row.model === "string" && row.model.trim() ? row.model.trim() : undefined
    });
  }
  return { rows, dropped };
}

export function filterSessionRows(rows: readonly OpencodeSessionRow[], query: string | undefined): OpencodeSessionRow[] {
  const needle = query?.trim().toLowerCase();
  if (!needle) return [...rows];
  return rows.filter(row => row.title.toLowerCase().includes(needle)
    || (row.directory ?? "").toLowerCase().includes(needle)
    || row.id.toLowerCase().includes(needle));
}

export function paginateSessionRows(rows: readonly OpencodeSessionRow[], offset: number, limit: number): {
  page: OpencodeSessionRow[]; hasMore: boolean; nextOffset?: number;
} {
  const start = Math.max(0, Math.trunc(offset) || 0);
  const size = Math.max(1, Math.min(MAX_SESSION_ROWS, Math.trunc(limit) || DEFAULT_LIMIT));
  const page = rows.slice(start, start + size);
  const hasMore = start + page.length < rows.length;
  return { page, hasMore, ...(hasMore ? { nextOffset: start + page.length } : {}) };
}

function normalizePath(value: string): string {
  return path.resolve(value).replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
}

/** Projects come from the sessions' own directories, so the list can never invent a workspace. */
export function projectsFromSessions(rows: readonly OpencodeSessionRow[]): Array<{ label: string; path: string; exists: boolean }> {
  const seen = new Map<string, { label: string; path: string; exists: boolean }>();
  for (const row of rows) {
    const directory = row.directory?.trim();
    if (!directory) continue;
    const key = normalizePath(directory);
    if (seen.has(key)) continue;
    seen.set(key, { label: path.basename(directory) || directory, path: directory, exists: fs.existsSync(directory) });
  }
  return [...seen.values()];
}

export function parseModelList(stdout: string): Array<{ id: string; name: string }> {
  return stdout.split(/\r?\n/)
    .map(line => line.trim())
    .filter(line => /^[^\s/]+\/[^\s]+$/.test(line))
    .map(line => ({ id: line, name: line }));
}

async function probeVersion(bin: string, run: NonNullable<OpencodeScanOptions["runner"]>): Promise<string | undefined> {
  try {
    const outcome = await run({ command: bin, args: ["--version"], timeoutMs: opencodeProbeTimeoutMs() });
    if (outcome.timedOut || outcome.code !== 0) return undefined;
    const value = outcome.stdout.split(/\r?\n/).map(line => line.trim()).filter(Boolean)[0];
    return value && /^\d+\.\d+\.\d+/.test(value) ? value : undefined;
  } catch {
    return undefined;
  }
}

/** A single read-only scan: no prompt, no session creation, no configuration change. */
export async function discoverOpencode(options: OpencodeScanOptions = {}): Promise<OpencodeScanResult> {
  const manifest = options.manifest ?? agentAdapterManifest("opencode");
  const run = options.runner ?? spawnOpencode;
  const dataDir = opencodeDataDir();
  const authFile = opencodeAuthFile(dataDir);
  const binPath = resolveOpencodeBin(options.cliBin);
  const warnings: string[] = [];
  const installed = binPath === "opencode" ? await onPath(run, binPath) : fs.existsSync(binPath);
  const version = installed ? await probeVersion(binPath, run) : undefined;
  const auth = readOpencodeAuthProviders(authFile);
  const loggedIn = auth.providers.length > 0;
  let rows: OpencodeSessionRow[] = [];
  let dropped = 0;
  let scanError: string | undefined;
  if (installed) {
    try {
      const outcome = await run({ command: binPath, args: ["db", sessionListQuery(), "--format", "json"], timeoutMs: opencodeProbeTimeoutMs() * 2 });
      if (outcome.timedOut) scanError = "读取 opencode 会话列表超时。";
      else if (outcome.code !== 0) scanError = firstText(outcome.stderr, outcome.stdout) || `opencode db 退出码 ${outcome.code}`;
      else ({ rows, dropped } = parseSessionRows(outcome.stdout));
    } catch (error) {
      scanError = error instanceof Error ? error.message : String(error);
    }
  }
  let models: Array<{ id: string; name: string }> = [];
  if (installed && options.includeModels !== false) {
    try {
      const outcome = await run({ command: binPath, args: ["models"], timeoutMs: opencodeProbeTimeoutMs() * 2 });
      if (!outcome.timedOut && outcome.code === 0) models = parseModelList(outcome.stdout);
    } catch { /* The model list is optional context; delivery never depends on it. */ }
  }
  const active = rows.filter(row => !row.archived);
  const filtered = filterSessionRows(active, options.query);
  const { page, hasMore, nextOffset } = paginateSessionRows(filtered, options.offset ?? 0, options.limit ?? DEFAULT_LIMIT);
  if (rows.length > MAX_SESSION_ROWS) warnings.push(`opencode 会话超过 ${MAX_SESSION_ROWS} 条，扫描只读取最近 ${MAX_SESSION_ROWS} 条。`);
  if (rows.length !== active.length) warnings.push(`已隐藏 ${rows.length - active.length} 条归档会话。`);
  if (dropped) warnings.push(`有 ${dropped} 条 opencode 会话缺少会话 ID，已跳过。`);
  if (!installed) warnings.push("未找到 opencode 可执行文件；请安装 opencode 或在卡片里填写 CLI 路径。");
  if (installed && !version) warnings.push("已找到 opencode，但无法读取版本号；请确认该路径可以直接执行。");
  if (!loggedIn) warnings.push(`未在 ${authFile} 读到任何 provider 凭据；请运行 ${loginCommandFor(binPath)} 登录。`);
  if (installed && scanError) warnings.push(`读取会话失败：${scanError}`);
  if (installed && !scanError && active.length === 0) warnings.push("opencode 中还没有会话；先在 opencode 里创建或使用一个会话。");
  if (manifest.maturity !== "verified") {
    warnings.push("该适配器尚未完成完整端到端验证，投递结果请在 opencode 里复核。");
  }
  return {
    type: manifest.type,
    label: manifest.label,
    maturity: manifest.maturity,
    transport: { ...manifest.transport },
    ...(manifest.host ? { host: { ...manifest.host } } : {}),
    installed,
    installCandidates: installed ? [{ label: path.basename(binPath) || binPath, path: binPath }] : [
      { label: "opencode 官网", url: "https://opencode.ai/docs/" },
      { label: "npm i -g opencode-ai", url: "https://www.npmjs.com/package/opencode-ai" }
    ],
    auth: {
      required: true,
      loggedIn,
      loginUrl: "https://opencode.ai/auth",
      message: loggedIn
        ? `已读取 ${auth.providers.length} 个 provider 凭据（${auth.providers.join("、")}）。`
        : `未在 ${authFile} 读到 provider 凭据；请在终端运行 ${loginCommandFor(binPath)}。`
    },
    projects: projectsFromSessions(active),
    sessions: page.map(row => ({
      id: row.id,
      name: row.title,
      ...(row.directory ? { projectPath: row.directory } : {}),
      ...(row.updatedAt ? { updatedAt: row.updatedAt } : {}),
      status: "available"
    })),
    sessionPage: { offset: Math.max(0, Math.trunc(options.offset ?? 0) || 0), limit: Math.max(1, Math.trunc(options.limit ?? DEFAULT_LIMIT) || DEFAULT_LIMIT), returned: page.length, hasMore, ...(nextOffset !== undefined ? { nextOffset } : {}) },
    models,
    warnings,
    binPath,
    ...(version ? { version } : {}),
    dataDir,
    authFile,
    authProviders: auth.providers,
    loginCommand: loginCommandFor(binPath),
    sessionCount: active.length
  };
}

function loginCommandFor(bin: string): string {
  const name = path.basename(bin).replace(/\.(exe|cmd|bat)$/i, "") || "opencode";
  return `${name} auth login`;
}

function firstText(...values: string[]): string {
  for (const value of values) {
    const text = value.split(/\r?\n/).map(line => line.trim()).filter(Boolean).slice(0, 4).join(" ");
    if (text) return text;
  }
  return "";
}

async function onPath(run: NonNullable<OpencodeScanOptions["runner"]>, command: string): Promise<boolean> {
  const locator = process.platform === "win32" ? "where.exe" : "which";
  try {
    const outcome = await run({ command: locator, args: [command], timeoutMs: opencodeProbeTimeoutMs() });
    return !outcome.timedOut && outcome.code === 0 && outcome.stdout.trim().length > 0;
  } catch {
    return false;
  }
}

/** Actionable text for a failed delivery or scan, reused by the card and the Manager. */
export function opencodeActionableError(error: unknown): string {
  const code = (error as { code?: unknown })?.code;
  const message = error instanceof Error ? error.message : String(error);
  switch (code) {
    case "OPENCODE_CLI_MISSING": return "未找到 opencode 可执行文件：请安装 opencode，或在卡片里填写 CLI 路径。";
    case "OPENCODE_SESSION_REQUIRED": return "请先在 Rabi 设置里选择要投递的 opencode 会话。";
    case "OPENCODE_SESSION_NOT_FOUND": return "opencode 找不到已保存的会话：请刷新扫描并重新选择会话。";
    case "OPENCODE_WORKDIR_MISSING": return "opencode 无法进入该会话的目录：请确认目录仍然存在，然后重新选择会话。";
    case "OPENCODE_AUTH_REQUIRED": return "opencode 凭据无效或已过期：请在终端重新运行 opencode auth login。";
    case "OPENCODE_TIMEOUT": return "opencode 投递超时，已终止本次进程；请确认模型额度与服务状态后重试。";
    case "OPENCODE_LOOKUP_FAILED": return "无法读取 opencode 会话目录：请确认 CLI 可用，或先填写工作目录。";
    case "OPENCODE_STATE_UNAVAILABLE": return "无法写入投递状态文件：请检查 Rabi 的数据目录权限。";
    default: return message;
  }
}
