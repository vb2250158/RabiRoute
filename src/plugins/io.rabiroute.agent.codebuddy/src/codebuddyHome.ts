import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";

/**
 * Tencent CodeBuddy CLI (npm `@tencent-ai/codebuddy-code`, command `codebuddy`).
 *
 * This is a different product from WorkBuddy (`~/.workbuddy`, desktop workbench
 * plus HTTP session gateway). Only the CodeBuddy CLI owns `~/.codebuddy`, and the
 * package resolves that home and its executable on its own; nothing here reads or
 * writes the WorkBuddy package or its configuration.
 */
export function codebuddyHomeDir(): string {
  const configured = process.env.RABI_CODEBUDDY_HOME?.trim() || process.env.CODEBUDDY_CONFIG_DIR?.trim();
  return configured ? path.resolve(configured) : path.join(os.homedir(), ".codebuddy");
}

export function codebuddyProjectsDir(home = codebuddyHomeDir()): string {
  return path.join(home, "projects");
}

export function codebuddyLiveSessionsDir(home = codebuddyHomeDir()): string {
  return path.join(home, "sessions");
}

export function codebuddyLogsDir(home = codebuddyHomeDir()): string {
  return path.join(home, "logs");
}

/** A discovered executable plus the package version that owns it. */
export type CodebuddyCliEntry = Readonly<{
  /** Absolute path to the executable or the extension-less node entry. */
  path: string;
  version: string;
  /** Where the candidate came from, for user-facing diagnostics. */
  source: string;
  /** True when the entry is a node script and must run through process.execPath. */
  node: boolean;
}>;

const PACKAGE_DIRECTORIES = ["node_modules", "@tencent-ai", "codebuddy-code"] as const;

function readPackageVersion(packageRoot: string): string | undefined {
  try {
    const manifest = JSON.parse(fs.readFileSync(path.join(packageRoot, "package.json"), "utf8")) as {
      name?: unknown;
      version?: unknown;
    };
    if (manifest.name !== "@tencent-ai/codebuddy-code" || typeof manifest.version !== "string") return undefined;
    return manifest.version;
  } catch {
    return undefined;
  }
}

/**
 * A package root is a candidate only when its own manifest names this product and
 * the declared executable bytes exist. Interrupted npm installs leave directory
 * remnants without a manifest; they must never be reported as installed.
 */
export function readCodebuddyPackageRoot(packageRoot: string, source: string): CodebuddyCliEntry | undefined {
  const version = readPackageVersion(packageRoot);
  if (!version) return undefined;
  const executable = path.join(packageRoot, "bin", "codebuddy");
  if (!fs.existsSync(executable)) return undefined;
  return Object.freeze({ path: executable, version, source, node: true });
}

function packageRootUnder(parent: string): string {
  return path.join(parent, ...PACKAGE_DIRECTORIES);
}

function compareVersions(left: string, right: string): number {
  const parse = (value: string): number[] => value.split(/[.-]/).map(part => Number.parseInt(part, 10) || 0);
  const a = parse(left);
  const b = parse(right);
  const length = Math.max(a.length, b.length);
  for (let index = 0; index < length; index += 1) {
    const delta = (b[index] ?? 0) - (a[index] ?? 0);
    if (delta !== 0) return delta;
  }
  return 0;
}

function executableCandidatesOnPath(): string[] {
  const extensions = process.platform === "win32" ? [".cmd", ".exe", ".bat"] : [""];
  const commands = process.platform === "win32" ? ["codebuddy", "codebuddy-code"] : ["codebuddy", "codebuddy-code"];
  const found: string[] = [];
  const lookup = process.platform === "win32" ? "where.exe" : "which";
  for (const command of commands) {
    try {
      const output = execFileSync(lookup, [command], { timeout: 2000, windowsHide: true, encoding: "utf8" });
      for (const line of output.split(/\r?\n/)) {
        const value = line.trim();
        if (!value) continue;
        const extension = path.extname(value).toLowerCase();
        if (process.platform === "win32" && !extensions.includes(extension)) continue;
        if (fs.existsSync(value)) found.push(value);
      }
    } catch {
      // Not on PATH; other discovery roots still apply.
    }
  }
  return found;
}

function entryFromExecutable(executable: string, source: string): CodebuddyCliEntry | undefined {
  if (!fs.existsSync(executable)) return undefined;
  // A `.cmd` shim lives beside the package directory it re-exports.
  const packageRoot = path.join(path.dirname(executable), ...PACKAGE_DIRECTORIES);
  const version = readPackageVersion(packageRoot);
  if (!version) return undefined;
  return Object.freeze({ path: executable, version, source, node: false });
}

function rabiRouteSupportInstalls(): CodebuddyCliEntry[] {
  const localAppData = process.env.LOCALAPPDATA?.trim();
  if (!localAppData) return [];
  const support = path.join(localAppData, "RabiRoute", "support");
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(support, { withFileTypes: true });
  } catch {
    return [];
  }
  const found: CodebuddyCliEntry[] = [];
  for (const entry of entries) {
    if (!entry.isDirectory() || !entry.name.startsWith("codebuddy-")) continue;
    const resolved = readCodebuddyPackageRoot(
      packageRootUnder(path.join(support, entry.name)),
      `RabiRoute 配套安装 ${entry.name}`
    );
    if (resolved) found.push(resolved);
  }
  return found;
}

function npmCacheInstalls(): CodebuddyCliEntry[] {
  const localAppData = process.env.LOCALAPPDATA?.trim();
  if (!localAppData) return [];
  const cacheRoot = path.join(localAppData, "npm-cache", "_npx");
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(cacheRoot, { withFileTypes: true });
  } catch {
    return [];
  }
  const found: CodebuddyCliEntry[] = [];
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const resolved = readCodebuddyPackageRoot(packageRootUnder(path.join(cacheRoot, entry.name)), "npx 缓存安装");
    if (resolved) found.push(resolved);
  }
  return found;
}

function homeLocalInstall(home: string): CodebuddyCliEntry | undefined {
  const native = path.join(home, "bin", process.platform === "win32" ? "codebuddy.exe" : "codebuddy");
  if (fs.existsSync(native)) {
    const version = readPackageVersion(home) ?? "unknown";
    return Object.freeze({ path: native, version, source: "CodeBuddy 原生安装", node: false });
  }
  return undefined;
}

/**
 * Every executable this machine actually has, ordered by the source a user would
 * expect: an explicit Route value, then PATH, then the managed RabiRoute support
 * install, then the npm global prefix and npx cache.
 */
export function discoverCodebuddyCliCandidates(home = codebuddyHomeDir()): CodebuddyCliEntry[] {
  const ordered: CodebuddyCliEntry[] = [];
  const configured = process.env.CODEBUDDY_CLI_BIN?.trim();
  if (configured) {
    const resolved = path.resolve(configured);
    const asPackageRoot = readCodebuddyPackageRoot(resolved, "Route 指定的 CLI");
    const entry = asPackageRoot ?? entryFromExecutable(resolved, "Route 指定的 CLI")
      ?? (fs.existsSync(resolved)
        ? Object.freeze({ path: resolved, version: "unknown", source: "Route 指定的 CLI", node: path.extname(resolved) === "" })
        : undefined);
    if (entry) ordered.push(entry);
  }
  for (const executable of executableCandidatesOnPath()) {
    const entry = entryFromExecutable(executable, "PATH 中的 codebuddy");
    if (entry) ordered.push(entry);
  }
  const managed = rabiRouteSupportInstalls().sort((left, right) => compareVersions(left.version, right.version));
  ordered.push(...managed);
  const appData = process.env.APPDATA?.trim();
  if (appData) {
    const globalRoot = packageRootUnder(path.join(appData, "npm"));
    const entry = readCodebuddyPackageRoot(globalRoot, "npm 全局安装");
    if (entry) ordered.push(entry);
  }
  const local = homeLocalInstall(home);
  if (local) ordered.push(local);
  ordered.push(...npmCacheInstalls().sort((left, right) => compareVersions(left.version, right.version)));

  const seen = new Set<string>();
  const unique: CodebuddyCliEntry[] = [];
  for (const entry of ordered) {
    const key = path.resolve(entry.path).toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    unique.push(entry);
  }
  return unique;
}

export function resolveCodebuddyCli(home = codebuddyHomeDir()): CodebuddyCliEntry | undefined {
  return discoverCodebuddyCliCandidates(home)[0];
}

/** The command line the adapter would spawn, exposed for diagnostics and tests. */
export function codebuddyCommandFor(entry: Pick<CodebuddyCliEntry, "path" | "node">): { command: string; argsPrefix: string[] } {
  return entry.node ? { command: process.execPath, argsPrefix: [entry.path] } : { command: entry.path, argsPrefix: [] };
}
