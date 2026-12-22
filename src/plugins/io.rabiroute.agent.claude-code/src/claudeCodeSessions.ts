/**
 * Discovery for the Claude Code CLI owner.
 *
 * Verified against the published documentation (2026-12):
 * - Installation: `npm install -g @anthropic-ai/claude-code` (native binary, `claude` on PATH).
 * - Login: `claude auth status` prints JSON and exits 0 only when signed in.
 * - Transcripts: `~/.claude/projects/<project>/<session-id>.jsonl`, `<project>` being the
 *   working directory with non-alphanumeric characters replaced by `-`; `CLAUDE_CONFIG_DIR`
 *   relocates the whole `~/.claude` root.
 *
 * The transcript entry format is explicitly documented as internal and version dependent, so
 * this module only extracts tolerant, display-level facts (ID, cwd, title) and treats the
 * session ID as the only identity. Delivery always goes through `--resume <id>`, never through
 * these files.
 */

import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { execFile } from "node:child_process";
import { getTimeoutMs } from "@rabiroute/host-api/shared/timeoutSettings";
import { isClaudeSessionId } from "./claudeCodeConfig.js";

export type ClaudeCommandResult = Readonly<{
  code: number | null;
  signal: NodeJS.Signals | null;
  stdout: string;
  stderr: string;
  error?: string;
}>;

export type ClaudeCommandRunner = (bin: string, args: readonly string[], timeoutMs: number) => Promise<ClaudeCommandResult>;

/** The CLI owner is always the installed native binary; discovery never executes prompts. */
export const defaultClaudeCommandRunner: ClaudeCommandRunner = (bin, args, timeoutMs) =>
  new Promise(resolve => {
    execFile(
      bin,
      [...args],
      { timeout: timeoutMs, windowsHide: true, maxBuffer: 4 * 1024 * 1024, env: process.env },
      (error, stdout, stderr) => {
        const failure = error as (NodeJS.ErrnoException & { code?: number | string; signal?: NodeJS.Signals }) | null;
        resolve({
          code: typeof failure?.code === "number" ? failure.code : failure ? null : 0,
          signal: failure?.signal ?? null,
          stdout: String(stdout ?? ""),
          stderr: String(stderr ?? ""),
          ...(error ? { error: error.message } : {})
        });
      }
    );
  });

export type ClaudeHomeInfo = Readonly<{ root: string; projectsRoot: string; source: "CLAUDE_CONFIG_DIR" | "home" }>;

export function resolveClaudeHome(env: Readonly<Record<string, string | undefined>>, homedir = os.homedir()): ClaudeHomeInfo {
  const configured = env.CLAUDE_CONFIG_DIR?.trim();
  const root = configured ? path.resolve(configured) : path.join(homedir, ".claude");
  return { root, projectsRoot: path.join(root, "projects"), source: configured ? "CLAUDE_CONFIG_DIR" : "home" };
}

export function resolveHomeClaudeJsonPath(homedir = os.homedir()): string {
  return path.join(homedir, ".claude.json");
}

/**
 * Every candidate is an existing executable path. None of them is trusted as the CLI until it
 * answers like Claude Code: the Desktop Electron launcher also ships a `claude.exe`, and its
 * version string ("1.52386.3") must never be reported as an installed CLI.
 */
export function claudeBinCandidates(
  env: Readonly<Record<string, string | undefined>>,
  platform: NodeJS.Platform = process.platform,
  homedir = os.homedir()
): string[] {
  const candidates: string[] = [];
  const push = (value: string | undefined) => {
    const trimmed = value?.trim();
    if (trimmed && !candidates.includes(trimmed)) candidates.push(trimmed);
  };
  push(env.RABI_CLAUDE_BIN);
  push(env.CLAUDE_CODE_BIN);
  const appData = env.APPDATA ?? path.join(homedir, "AppData", "Roaming");
  const localAppData = env.LOCALAPPDATA ?? path.join(homedir, "AppData", "Local");
  if (platform === "win32") {
    for (const name of ["claude.cmd", "claude.exe", "claude.ps1", "claude"]) push(path.join(appData, "npm", name));
    for (const name of ["claude.exe", "claude"]) push(path.join(localAppData, "Programs", "claude", name));
    // `%LOCALAPPDATA%\AnthropicClaude\claude.exe` is Claude Desktop's own launcher, not the CLI.
  }
  for (const name of ["claude.exe", "claude"]) push(path.join(homedir, ".local", "bin", name));
  for (const name of ["claude.exe", "claude"]) push(path.join(homedir, ".claude", "local", name));
  return candidates;
}

/** `claude --version` prints its own version; the Desktop launcher prints only an app version. */
export function isClaudeCliVersionOutput(output: string): boolean {
  const text = output.trim();
  const match = text.match(/\b(\d+)\.(\d+)\.\d+\b/);
  if (!match) return false;
  if (/claude\s*code/i.test(text)) return true;
  // A bare version is only accepted for the 2.x CLI line; Desktop launchers use 1.x app versions.
  return Number(match[1]) >= 2;
}

/** Decisive CLI-only marker: the Desktop launcher does not implement these flags. */
export function isClaudeCliHelpOutput(output: string): boolean {
  const text = output;
  return /--print\b/.test(text) && /--resume\b/.test(text) && /--output-format\b/.test(text);
}

export type ClaudeCliProbe = Readonly<{ bin: string; version: string | null; confirmedBy: "version" | "help" }>;

export async function probeClaudeCli(
  bin: string,
  run: ClaudeCommandRunner = defaultClaudeCommandRunner
): Promise<ClaudeCliProbe | null> {
  const version = await run(bin, ["--version"], getTimeoutMs("agent.claudeCode.version", 3_000));
  const versionText = `${version.stdout}\n${version.stderr}`;
  const versionMatch = version.code === 0 ? versionText.match(/(\d+\.\d+\.\d+(?:[-+][\w.]+)?)/) : null;
  if (versionMatch && isClaudeCliVersionOutput(versionText)) {
    return { bin, version: versionMatch[1]!, confirmedBy: "version" };
  }
  const help = await run(bin, ["--help"], getTimeoutMs("agent.claudeCode.help", 3_000));
  if (help.code === 0 && isClaudeCliHelpOutput(`${help.stdout}\n${help.stderr}`)) {
    return { bin, version: null, confirmedBy: "help" };
  }
  return null;
}

export function isExistingFile(candidate: string): boolean {
  try { return fs.statSync(candidate).isFile(); } catch { return false; }
}

export async function detectClaudeCliBins(options: {
  env?: Readonly<Record<string, string | undefined>>;
  platform?: NodeJS.Platform;
  homedir?: string;
  run?: ClaudeCommandRunner;
  isFile?: (candidate: string) => boolean;
} = {}): Promise<string[]> {
  const env = options.env ?? process.env;
  const platform = options.platform ?? process.platform;
  const isFile = options.isFile ?? isExistingFile;
  const found: string[] = [];
  const add = (value: string | undefined) => {
    const trimmed = value?.trim();
    if (trimmed && !found.includes(trimmed)) found.push(trimmed);
  };
  for (const candidate of claudeBinCandidates(env, platform, options.homedir ?? os.homedir())) {
    if (isFile(candidate)) add(candidate);
  }
  const run = options.run ?? defaultClaudeCommandRunner;
  const whereCommand = platform === "win32" ? "where.exe" : "which";
  for (const name of platform === "win32" ? ["claude.exe", "claude.cmd", "claude"] : ["claude"]) {
    const result = await run(whereCommand, [name], getTimeoutMs("agent.claudeCode.detectBin", 2_500));
    if (result.code !== 0) continue;
    for (const line of result.stdout.split(/\r?\n/)) {
      const value = line.trim();
      if (value && !/\.ps1$/i.test(value)) add(value);
    }
  }
  return found;
}

export async function readClaudeCliVersion(bin: string, run: ClaudeCommandRunner = defaultClaudeCommandRunner): Promise<string | null> {
  const result = await run(bin, ["--version"], getTimeoutMs("agent.claudeCode.version", 3_000));
  if (result.code !== 0) return null;
  const match = `${result.stdout}\n${result.stderr}`.match(/(\d+\.\d+\.\d+(?:[-+][\w.]+)?)/);
  return match?.[1] ?? null;
}

/** First candidate that answers like the CLI wins; rejected executables are reported, not used. */
export async function resolveClaudeCli(
  candidates: readonly string[],
  run: ClaudeCommandRunner = defaultClaudeCommandRunner
): Promise<{ probe: ClaudeCliProbe | null; rejected: string[] }> {
  const rejected: string[] = [];
  let probe: ClaudeCliProbe | null = null;
  for (const candidate of candidates) {
    probe = await probeClaudeCli(candidate, run);
    if (probe) break;
    rejected.push(candidate);
  }
  return { probe, rejected };
}

export type ClaudeAuthStatus = Readonly<{
  loggedIn: boolean;
  /** Documented values: none, claude.ai, oauth_token, api_key, api_key_helper, third_party. */
  authMethod?: string;
  configDirectory?: string;
  loginExpiresAt?: string | null;
  source: "auth-status" | "credentials-file" | "unknown";
  message: string;
}>;

const credentialFiles = [".credentials.json", "credentials.json"] as const;

function credentialsPresent(root: string, isFile: (candidate: string) => boolean): boolean {
  return credentialFiles.some(name => isFile(path.join(root, name)));
}

/**
 * `claude auth status --json` is the owner's own answer. A version without that subcommand
 * falls back to the documented credentials file, and the result says which source answered.
 */
export async function readClaudeAuthStatus(options: {
  bin?: string;
  home: ClaudeHomeInfo;
  run?: ClaudeCommandRunner;
  isFile?: (candidate: string) => boolean;
}): Promise<ClaudeAuthStatus> {
  const isFile = options.isFile ?? isExistingFile;
  const run = options.run ?? defaultClaudeCommandRunner;
  const bin = options.bin?.trim();
  if (bin) {
    const result = await run(bin, ["auth", "status", "--json"], getTimeoutMs("agent.claudeCode.authStatus", 8_000));
    const payload = parseJsonObject(result.stdout) ?? parseJsonObject(result.stderr);
    if (payload) {
      const authMethod = typeof payload.authMethod === "string" ? payload.authMethod : undefined;
      const loggedIn = (result.code === 0 && authMethod !== "none") || payload.loggedIn === true;
      return {
        loggedIn,
        ...(authMethod ? { authMethod } : {}),
        ...(typeof payload.configDirectory === "string" ? { configDirectory: payload.configDirectory } : {}),
        ...(payload.loginExpiresAt === null || typeof payload.loginExpiresAt === "string" ? { loginExpiresAt: payload.loginExpiresAt } : {}),
        source: "auth-status",
        message: loggedIn
          ? `Claude Code 已登录${authMethod ? `（${authMethod}）` : ""}。`
          : "Claude Code 未登录；在终端运行 claude auth login 完成登录。"
      };
    }
  }
  if (credentialsPresent(options.home.root, isFile)) {
    return {
      loggedIn: true,
      source: "credentials-file",
      message: "发现本地凭据文件；该版本没有 auth status 输出，登录状态以凭据文件为准。"
    };
  }
  return {
    loggedIn: false,
    source: "unknown",
    message: bin
      ? "未能读取登录状态；在终端运行 claude auth login，然后点击刷新状态。"
      : "未找到 Claude Code CLI，无法确认登录状态。"
  };
}

function parseJsonObject(value: string | undefined): Record<string, unknown> | undefined {
  const trimmed = value?.trim();
  if (!trimmed) return undefined;
  for (const candidate of [trimmed, ...trimmed.split(/\r?\n/).filter(Boolean).reverse()]) {
    try {
      const parsed = JSON.parse(candidate) as unknown;
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) return parsed as Record<string, unknown>;
    } catch { /* try the next candidate */ }
  }
  return undefined;
}

/**
 * Documented project directory naming: the working directory with non-alphanumeric
 * characters replaced by `-`; names over 200 characters are truncated and hashed.
 * Only used for tests and diagnostics — discovery reads the directory names that exist.
 */
export function encodeClaudeProjectDirectoryName(cwd: string): string {
  const encoded = path.resolve(cwd).replace(/[^A-Za-z0-9]/g, "-");
  if (encoded.length <= 200) return encoded;
  const hash = crypto.createHash("sha256").update(path.resolve(cwd)).digest("hex").slice(0, 16);
  return `${encoded.slice(0, 200)}-${hash}`;
}

export type ClaudeTranscriptFacts = Readonly<{
  sessionId?: string;
  cwd?: string;
  name?: string;
  nameSource?: "custom-title" | "session-name" | "summary" | "first-prompt";
  lastTimestamp?: string;
}>;

const userPromptSkip = [
  /^<(?:command-name|local-command-stdout|local-command-caveat|bash-input|bash-stdout|system-reminder)/i,
  /^Caveat: The messages below were generated/i
];

function collapse(value: string, maxLength = 80): string {
  const compact = value.replace(/\s+/g, " ").trim();
  return compact.length <= maxLength ? compact : `${compact.slice(0, maxLength)}…`;
}

export function claudeMessageText(message: unknown): string | undefined {
  if (typeof message === "string") return message;
  if (!message || typeof message !== "object" || Array.isArray(message)) return undefined;
  const content = (message as { content?: unknown }).content;
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return undefined;
  const parts: string[] = [];
  for (const block of content) {
    if (block && typeof block === "object" && (block as { type?: unknown }).type === "text"
      && typeof (block as { text?: unknown }).text === "string") {
      parts.push((block as { text: string }).text);
    }
  }
  return parts.length ? parts.join("\n") : undefined;
}

/**
 * Tolerant head parser. The transcript format is internal to Claude Code, so every field is
 * optional and the caller keeps the file name as the authoritative session ID.
 */
export function summarizeClaudeTranscript(lines: readonly string[]): ClaudeTranscriptFacts {
  const facts: { sessionId?: string; cwd?: string; name?: string; nameSource?: ClaudeTranscriptFacts["nameSource"]; lastTimestamp?: string } = {};
  let firstPrompt: string | undefined;
  let summary: string | undefined;
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    let entry: Record<string, unknown>;
    try {
      const parsed = JSON.parse(trimmed) as unknown;
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) continue;
      entry = parsed as Record<string, unknown>;
    } catch { continue; }
    if (entry.isSidechain || entry.isMeta) continue;
    if (typeof entry.sessionId === "string") {
      if (facts.sessionId && facts.sessionId !== entry.sessionId.trim()) continue;
      facts.sessionId = entry.sessionId.trim();
    }
    if (typeof entry.cwd === "string" && !facts.cwd) facts.cwd = entry.cwd.trim();
    if (typeof entry.timestamp === "string") facts.lastTimestamp = entry.timestamp;
    if (typeof entry.customTitle === "string" && entry.customTitle.trim()) {
      facts.name = collapse(entry.customTitle);
      facts.nameSource = "custom-title";
    } else if (facts.nameSource !== "custom-title" && typeof entry.sessionName === "string" && entry.sessionName.trim()) {
      facts.name = collapse(entry.sessionName);
      facts.nameSource = "session-name";
    }
    if (typeof entry.summary === "string" && entry.summary.trim() && !summary) summary = entry.summary;
    if (!firstPrompt && entry.type === "user" && entry.isSidechain !== true) {
      const candidate = claudeMessageText(entry.message);
      if (candidate && candidate.trim() && !userPromptSkip.some(pattern => pattern.test(candidate.trim()))) {
        firstPrompt = candidate;
      }
    }
  }
  if (!facts.name) {
    if (summary) { facts.name = collapse(summary); facts.nameSource = "summary"; }
    else if (firstPrompt) { facts.name = collapse(firstPrompt); facts.nameSource = "first-prompt"; }
  }
  return facts;
}

async function readHead(filePath: string, maxBytes = 96 * 1024): Promise<string[]> {
  const handle = await fsp.open(filePath, "r");
  try {
    const buffer = Buffer.alloc(maxBytes);
    const { bytesRead } = await handle.read(buffer, 0, maxBytes, 0);
    return buffer.subarray(0, bytesRead).toString("utf8").split(/\r?\n/);
  } finally {
    await handle.close();
  }
}

export type ClaudeSessionRecord = Readonly<{
  id: string;
  name: string;
  projectPath?: string;
  updatedAt?: string;
  nameSource?: ClaudeTranscriptFacts["nameSource"];
  transcriptPath: string;
}>;

export type ClaudeSessionScan = Readonly<{
  sessions: ClaudeSessionRecord[];
  total: number;
  hasMore: boolean;
  nextOffset?: number;
  unreadableProjects: string[];
  transcriptRoot: string;
}>;

export type ClaudeSessionScanOptions = Readonly<{
  limit?: number;
  offset?: number;
  query?: string;
  maxTranscripts?: number;
  signal?: AbortSignal;
  /** Resolve a full ID without opening every other transcript or applying a recency cap. */
  exactId?: string;
  accept?: (session: ClaudeSessionRecord) => boolean;
}>;

/**
 * Read-only session discovery. Ordering uses the transcript modification time, which the CLI
 * updates on every turn; nothing here creates a session, writes a file or executes a prompt.
 */
export async function readClaudeSessions(projectsRoot: string, options: ClaudeSessionScanOptions = {}): Promise<ClaudeSessionScan> {
  const limit = Math.max(1, Math.min(options.limit ?? 100, 500));
  const exact = options.exactId;
  if (exact !== undefined && (!isClaudeSessionId(exact) || exact !== exact.trim())) throw new Error("Invalid Claude Code session ID.");
  const offset = Math.max(0, Math.floor(options.offset ?? 0));
  const query = options.query?.trim().toLowerCase() ?? "";
  const maxTranscripts = Math.max(limit, options.maxTranscripts ?? 2_000);
  const unreadableProjects: string[] = [];
  let directories: string[] = [];
  try {
    directories = (await fsp.readdir(projectsRoot, { withFileTypes: true }))
      .filter(entry => entry.isDirectory())
      .map(entry => path.join(projectsRoot, entry.name));
  } catch {
    return { sessions: [], total: 0, hasMore: false, unreadableProjects, transcriptRoot: projectsRoot };
  }
  const files: Array<{ filePath: string; mtimeMs: number; projectDir: string }> = [];
  for (const directory of directories) {
    options.signal?.throwIfAborted();
    let entries: string[];
    try {
      entries = exact ? [exact + ".jsonl"] : await fsp.readdir(directory);
    } catch {
      unreadableProjects.push(path.basename(directory));
      continue;
    }
    for (const entry of entries) {
      if (!entry.toLowerCase().endsWith(".jsonl")) continue;
      const filePath = path.join(directory, entry);
      try {
        const stats = await fsp.lstat(filePath);
        if (!stats.isFile()) continue;
        files.push({ filePath, mtimeMs: stats.mtimeMs, projectDir: directory });
      } catch { /* a torn file is skipped, the rest of the scan continues */ }
    }
  }
  files.sort((left, right) => right.mtimeMs - left.mtimeMs);
  const scanned = files.slice(0, maxTranscripts);
  const sessions: ClaudeSessionRecord[] = [];
  for (const file of scanned) {
    options.signal?.throwIfAborted();
    const id = path.basename(file.filePath, path.extname(file.filePath));
    let facts: ClaudeTranscriptFacts = {};
    try {
      facts = summarizeClaudeTranscript(await readHead(file.filePath));
    } catch { /* unreadable transcript head is not a session failure */ }
    if (facts.sessionId && facts.sessionId !== id) continue;
    const sessionId = id;
    const name = facts.name || `Claude Code ${sessionId.slice(0, 8)}`;
    const record: ClaudeSessionRecord = {
      id: sessionId,
      name,
      ...(facts.cwd ? { projectPath: facts.cwd } : {}),
      updatedAt: new Date(file.mtimeMs).toISOString(),
      ...(facts.nameSource ? { nameSource: facts.nameSource } : {}),
      transcriptPath: file.filePath
    };
    if (query) {
      const haystack = `${record.id}\n${record.name}\n${record.projectPath ?? ""}`.toLowerCase();
      if (!haystack.includes(query)) continue;
    }
    if (!options.accept || options.accept(record)) sessions.push(record);
  }
  const page = sessions.slice(offset, offset + limit);
  const total = sessions.length;
  const nextOffset = offset + page.length;
  return {
    sessions: page,
    total,
    hasMore: nextOffset < total,
    ...(nextOffset < total ? { nextOffset } : {}),
    unreadableProjects,
    transcriptRoot: projectsRoot
  };
}

export type ClaudeProjectRecord = Readonly<{ path: string; exists: boolean }>;

/** Project candidates come from transcript cwds and the CLI's own `~/.claude.json` records. */
export async function readClaudeProjects(options: {
  claudeJsonPath: string;
  sessionProjects?: readonly (string | undefined)[];
  isDirectory?: (candidate: string) => boolean;
}): Promise<ClaudeProjectRecord[]> {
  const isDirectory = options.isDirectory ?? ((candidate: string) => {
    try { return fs.statSync(candidate).isDirectory(); } catch { return false; }
  });
  const paths = new Map<string, string>();
  const add = (value: string | undefined) => {
    const trimmed = value?.trim();
    if (!trimmed) return;
    const key = process.platform === "win32" ? trimmed.toLowerCase() : trimmed;
    if (!paths.has(key)) paths.set(key, trimmed);
  };
  for (const project of options.sessionProjects ?? []) add(project);
  try {
    const raw = await fsp.readFile(options.claudeJsonPath, "utf8");
    const parsed = JSON.parse(raw) as unknown;
    const projects = parsed && typeof parsed === "object" ? (parsed as { projects?: unknown }).projects : undefined;
    if (projects && typeof projects === "object" && !Array.isArray(projects)) {
      for (const key of Object.keys(projects as Record<string, unknown>)) add(key);
    }
  } catch { /* no CLI-written project index yet */ }
  return [...paths.values()]
    .map(item => ({ path: item, exists: isDirectory(item) }))
    .sort((left, right) => left.path.localeCompare(right.path));
}

export type ClaudeDesktopPresence = Readonly<{ installed: boolean; dataRoot?: string }>;

/**
 * Claude Desktop keeps its own Cowork/local-agent session store. It is reported only so the
 * card can explain that those sessions are not addressable through the CLI.
 */
export function readClaudeDesktopPresence(
  env: Readonly<Record<string, string | undefined>>,
  platform: NodeJS.Platform = process.platform,
  homedir = os.homedir(),
  isDirectory: (candidate: string) => boolean = candidate => {
    try { return fs.statSync(candidate).isDirectory(); } catch { return false; }
  }
): ClaudeDesktopPresence {
  const localAppData = env.LOCALAPPDATA ?? path.join(homedir, "AppData", "Local");
  const appData = env.APPDATA ?? path.join(homedir, "AppData", "Roaming");
  const candidates = platform === "win32"
    ? [path.join(appData, "Claude"), path.join(localAppData, "AnthropicClaude")]
    : platform === "darwin"
      ? [path.join(homedir, "Library", "Application Support", "Claude")]
      : [path.join(homedir, ".config", "Claude")];
  const dataRoot = candidates.find(isDirectory);
  return dataRoot ? { installed: true, dataRoot } : { installed: false };
}
