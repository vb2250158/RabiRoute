import fs from "node:fs";
import os from "node:os";
import path from "node:path";

/**
 * Where Crush keeps its own state, mirrored from the owner's own source
 * (`internal/config/load.go`, `internal/projects/projects.go`, `internal/db/connect.go`).
 *
 * The two roots deliberately differ on Windows:
 * - configuration is XDG-style: `%USERPROFILE%\.config\crush` (never `%APPDATA%`);
 * - machine-owned data is `%LOCALAPPDATA%\crush`.
 *
 * Per-project databases are not under those roots: the owner defaults
 * `options.data_directory` to `.crush` inside the project itself.
 */
export const CRUSH_APP_NAME = "crush";
export const CRUSH_PROJECT_DATA_DIR_NAME = ".crush";
export const CRUSH_SESSION_DB_NAME = "crush.db";

export type CrushEnvironment = Readonly<Record<string, string | undefined>>;

export type CrushPaths = Readonly<{
  platform: string;
  home: string;
  configDir: string;
  dataDir: string;
  cacheDir: string;
  /** `<configDir>/crush.json`: legacy JSON config, deprecated but still read by Crush. */
  globalConfigFile: string;
  /** `<configDir>/crushrc`: the current Bash-based config; never executed by this adapter. */
  globalRcFile: string;
  /** `<dataDir>/crush.json`: machine-owned state written by Crush itself. */
  dataConfigFile: string;
  /** `<dataDir>/projects.json`: the owner's own project registry. */
  projectsFile: string;
}>;

function value(env: CrushEnvironment, name: string): string | undefined {
  const raw = env[name];
  const trimmed = typeof raw === "string" ? raw.trim() : "";
  return trimmed ? trimmed : undefined;
}

function userHome(env: CrushEnvironment, platform: string): string {
  if (platform === "win32") return value(env, "USERPROFILE") ?? os.homedir();
  return value(env, "HOME") ?? os.homedir();
}

/** Pure resolution so tests can pin an environment instead of the host one. */
export function resolveCrushPaths(options: { env?: CrushEnvironment; platform?: string; home?: string } = {}): CrushPaths {
  const env = options.env ?? process.env;
  const platform = options.platform ?? process.platform;
  const home = options.home?.trim() || userHome(env, platform);

  const explicitConfigDir = value(env, "CRUSH_GLOBAL_CONFIG");
  const configDir = explicitConfigDir
    ?? path.join(value(env, "XDG_CONFIG_HOME") ?? path.join(home, ".config"), CRUSH_APP_NAME);

  const explicitDataDir = value(env, "CRUSH_GLOBAL_DATA");
  const xdgDataHome = value(env, "XDG_DATA_HOME");
  const platformDataRoot = platform === "win32"
    ? value(env, "LOCALAPPDATA") ?? path.join(home, "AppData", "Local")
    : path.join(home, ".local", "share");
  const dataDir = explicitDataDir ?? (xdgDataHome ? path.join(xdgDataHome, CRUSH_APP_NAME) : path.join(platformDataRoot, CRUSH_APP_NAME));

  const xdgCacheHome = value(env, "XDG_CACHE_HOME");
  const cacheDir = value(env, "CRUSH_CACHE_DIR")
    ?? (xdgCacheHome
      ? path.join(xdgCacheHome, CRUSH_APP_NAME)
      : platform === "win32"
        ? path.join(platformDataRoot, CRUSH_APP_NAME, "cache")
        : path.join(home, ".cache", CRUSH_APP_NAME));

  return Object.freeze({
    platform,
    home,
    configDir,
    dataDir,
    cacheDir,
    globalConfigFile: path.join(configDir, `${CRUSH_APP_NAME}.json`),
    globalRcFile: path.join(configDir, "crushrc"),
    dataConfigFile: path.join(dataDir, `${CRUSH_APP_NAME}.json`),
    projectsFile: path.join(dataDir, "projects.json")
  });
}

/** The default `options.data_directory` for a project: `<project>/.crush`. */
export function crushProjectDataDir(projectPath: string): string {
  return path.join(projectPath, CRUSH_PROJECT_DATA_DIR_NAME);
}

/** `crush.db` lives inside whichever data directory the project uses. */
export function crushSessionDatabasePath(dataDir: string): string {
  return path.join(dataDir, CRUSH_SESSION_DB_NAME);
}

export type CrushProjectRow = Readonly<{
  path: string;
  dataDir: string;
  lastAccessed?: string;
}>;

export type CrushProjectsRead =
  | Readonly<{ ok: true; file: string; rows: CrushProjectRow[]; dropped: number }>
  | Readonly<{ ok: false; file: string; error: string }>;

function isoOrUndefined(input: unknown): string | undefined {
  if (typeof input !== "string" || !input.trim()) return undefined;
  const time = new Date(input.trim());
  return Number.isNaN(time.getTime()) ? undefined : time.toISOString();
}

/**
 * `projects.json` is `{"projects":[{"path","data_dir","last_accessed"}]}`, written
 * atomically by the owner. Unknown rows are dropped, never guessed.
 */
export function parseCrushProjects(text: string, file = ""): { rows: CrushProjectRow[]; dropped: number } {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error(`Crush 的项目清单不是可解析的 JSON：${file || "projects.json"}`);
  }
  const list = Array.isArray((parsed as { projects?: unknown })?.projects)
    ? (parsed as { projects: unknown[] }).projects
    : [];
  const rows: CrushProjectRow[] = [];
  let dropped = 0;
  for (const item of list) {
    if (!item || typeof item !== "object") { dropped += 1; continue; }
    const record = item as Record<string, unknown>;
    const projectPath = typeof record.path === "string" ? record.path.trim() : "";
    const dataDir = typeof record.data_dir === "string" ? record.data_dir.trim() : "";
    if (!projectPath) { dropped += 1; continue; }
    rows.push({
      path: projectPath,
      dataDir: dataDir || crushProjectDataDir(projectPath),
      ...(isoOrUndefined(record.last_accessed) ? { lastAccessed: isoOrUndefined(record.last_accessed) as string } : {})
    });
  }
  return { rows, dropped };
}

/** Reading the registry never creates it: a missing file means "no projects yet". */
export function readCrushProjects(file: string): CrushProjectsRead {
  let text: string;
  try {
    text = fs.readFileSync(file, "utf8");
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT") return { ok: true, file, rows: [], dropped: 0 };
    return { ok: false, file, error: (error as Error).message };
  }
  try {
    return { ok: true, file, ...parseCrushProjects(text, file) };
  } catch (error) {
    return { ok: false, file, error: error instanceof Error ? error.message : String(error) };
  }
}

/** Comparison key only: the original value is what gets stored and displayed. */
export function normalizeCrushPath(value: string | undefined): string {
  const trimmed = value?.trim();
  if (!trimmed) return "";
  const resolved = path.resolve(trimmed).replace(/\\/g, "/").replace(/\/+$/, "");
  return process.platform === "win32" ? resolved.toLowerCase() : resolved;
}

export function sameCrushPath(left: string | undefined, right: string | undefined): boolean {
  const a = normalizeCrushPath(left);
  const b = normalizeCrushPath(right);
  return Boolean(a && b && a === b);
}
