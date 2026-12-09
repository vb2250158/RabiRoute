import fs from "node:fs";
import os from "node:os";
import path from "node:path";

/**
 * Everything the OpenClaw/QClaw probe reports. Every field is derived from the
 * filesystem layout only: this module never starts a process, never writes and
 * never reads user credentials.
 */
export type OpenClawRuntimeLayout = {
  /** A QClaw installation (or an explicit runtime root override) was found. */
  installed: boolean;
  /** `<QClaw>/v<version>`; the directory that also holds `QClaw.exe`. */
  versionDir: string | null;
  /** `.qclaw-version`, the desktop application version. */
  appVersion: string | null;
  /** `<versionDir>/resources/openclaw` — the bundled OpenClaw management root. */
  runtimeRoot: string | null;
  /** `<runtimeRoot>/node_modules/openclaw/openclaw.mjs` — the real CLI entry. */
  cliEntry: string | null;
  /** `<versionDir>/resources/node/node.exe` — the standalone Node supplied by QClaw. */
  nodeBinary: string | null;
  /** `<runtimeRoot>/config/bin/openclaw.cmd` — needs Electron-injected env, probe only. */
  cliWrapper: string | null;
  /** `name`+`version` from `<runtimeRoot>/node_modules/openclaw/package.json`. */
  runtimeVersion: string | null;
  /** True only when the CLI entry exists; false means archives are still packed. */
  unpacked: boolean;
  /** `<versionDir>/resources/openclaw_*.tar` shards that still need unpacking. */
  pendingArchives: string[];
  /** `~/.openclaw` — OpenClaw state/config directory. Read-only for this adapter. */
  configDir: string | null;
  /** `~/.openclaw/identity/device-auth.json` — pairing credential presence only. */
  deviceAuthPath: string | null;
  /** `~/.openclaw/identity/device.json` — device identity presence only. */
  devicePath: string | null;
  /** Configuration file that carries `gateway.*`; absent means never configured. */
  configFile: string | null;
  /** Roots that were actually inspected, in probe order. */
  searchedRoots: string[];
};

export type OpenClawProbeFs = Readonly<{
  exists(target: string): boolean;
  readFile(target: string): string | null;
  readdir(target: string): string[];
  homedir(): string;
}>;

export type OpenClawProbeOptions = Readonly<{
  env?: NodeJS.ProcessEnv;
  fs?: OpenClawProbeFs;
  runtimeRoot?: string;
}>;

const VERSION_DIR_MARKERS = [".qclaw-version", "QClaw.exe", "QClaw"];
const CLI_ENTRY_RELATIVE = path.join("node_modules", "openclaw", "openclaw.mjs");
const CLI_ENTRY_FLAT = "openclaw.mjs";
const RUNTIME_PACKAGE_RELATIVE = path.join("node_modules", "openclaw", "package.json");
const NODE_BINARY_RELATIVE = path.join("..", "node", process.platform === "win32" ? "node.exe" : "node");
const CLI_WRAPPER_RELATIVE = path.join("config", "bin", process.platform === "win32" ? "openclaw.cmd" : "openclaw");

export function nodeOpenClawProbeFs(): OpenClawProbeFs {
  return {
    exists(target) {
      try { return fs.existsSync(target); } catch { return false; }
    },
    readFile(target) {
      try { return fs.readFileSync(target, "utf8"); } catch { return null; }
    },
    readdir(target) {
      try {
        return fs.readdirSync(target, { withFileTypes: true })
          .filter(entry => entry.isDirectory() || entry.isSymbolicLink())
          .map(entry => entry.name);
      } catch { return []; }
    },
    homedir: () => os.homedir()
  };
}

/** Candidate QClaw install roots, most specific first. */
export function qclawInstallRoots(env: NodeJS.ProcessEnv = process.env): string[] {
  const roots: string[] = [];
  const push = (value: string | undefined) => {
    const trimmed = value?.trim();
    if (trimmed && !roots.includes(trimmed)) roots.push(trimmed);
  };
  if (process.platform === "win32") {
    push(path.join(env.ProgramFiles || "C:\\Program Files", "QClaw"));
    push(path.join(env["ProgramFiles(x86)"] || "C:\\Program Files (x86)", "QClaw"));
    push(path.join(env.LOCALAPPDATA || "", "Programs", "QClaw"));
    push(path.join(env.LOCALAPPDATA || "", "QClaw"));
    push(path.join(env.ProgramData || "C:\\ProgramData", "QClaw"));
  } else {
    push("/opt/qclaw");
    push("/Applications/QClaw.app/Contents/Resources");
  }
  return roots;
}

/** Read a `.qclaw-version` style marker, tolerating BOM and whitespace. */
export function readVersionMarker(value: string | null): string | null {
  const trimmed = value?.replace(/^\uFEFF/, "").trim();
  return trimmed ? trimmed : null;
}

/** Version directories sort newest first by their numeric segments. */
export function sortVersionDirectories(names: readonly string[]): string[] {
  const parse = (name: string): number[] => (name.match(/\d+/g) ?? []).map(part => Number(part));
  return [...names].sort((left, right) => {
    const a = parse(left);
    const b = parse(right);
    for (let index = 0; index < Math.max(a.length, b.length); index += 1) {
      const delta = (b[index] ?? -1) - (a[index] ?? -1);
      if (delta !== 0) return delta;
    }
    return left.localeCompare(right);
  });
}

function listRuntimeArchives(versionDir: string, probeFs: OpenClawProbeFs): string[] {
  const resources = path.join(versionDir, "resources");
  const archives: string[] = [];
  for (let index = 0; index < 20; index += 1) {
    const candidate = path.join(resources, `openclaw_${index}.tar`);
    if (probeFs.exists(candidate)) archives.push(candidate);
  }
  const legacy = path.join(resources, "openclaw.tar");
  if (probeFs.exists(legacy)) archives.push(legacy);
  return archives;
}

function pickVersionDir(root: string, probeFs: OpenClawProbeFs): string | null {
  const children = sortVersionDirectories(probeFs.readdir(root));
  for (const child of children) {
    const candidate = path.join(root, child);
    if (VERSION_DIR_MARKERS.some(marker => probeFs.exists(path.join(candidate, marker)))) return candidate;
  }
  // An install root may already be the version directory itself.
  if (VERSION_DIR_MARKERS.some(marker => probeFs.exists(path.join(root, marker)))) return root;
  return null;
}

function resolveRuntimeRoot(versionDir: string | null, override: string | undefined, probeFs: OpenClawProbeFs): string | null {
  const trimmed = override?.trim();
  if (trimmed) return trimmed;
  if (!versionDir) return null;
  const bundled = path.join(versionDir, "resources", "openclaw");
  return probeFs.exists(bundled) ? bundled : null;
}

function firstExisting(probeFs: OpenClawProbeFs, candidates: readonly string[]): string | null {
  for (const candidate of candidates) if (probeFs.exists(candidate)) return candidate;
  return null;
}

/**
 * Locate the bundled OpenClaw runtime. The reported `unpacked` flag is the one
 * fact that separates "QClaw installed" from "runtime ready": the installer may
 * leave `openclaw_*.tar` shards that still have to be extracted before the CLI
 * entry appears under `node_modules/openclaw`.
 */
export function locateOpenClawRuntime(options: OpenClawProbeOptions = {}): OpenClawRuntimeLayout {
  const env = options.env ?? process.env;
  const probeFs = options.fs ?? nodeOpenClawProbeFs();
  const home = probeFs.homedir();
  const overrideRoot = (options.runtimeRoot ?? env.RABIROUTE_OPENCLAW_RUNTIME_ROOT ?? env.OPENCLAW_RUNTIME_ROOT)?.trim() || undefined;
  const searchedRoots: string[] = [];

  let versionDir: string | null = null;
  let appVersion: string | null = null;
  if (overrideRoot) {
    // An explicit root may point either at `resources/openclaw` or at a version directory.
    const sibling = path.dirname(path.dirname(overrideRoot));
    if (VERSION_DIR_MARKERS.some(marker => probeFs.exists(path.join(sibling, marker)))) versionDir = sibling;
  }
  if (!versionDir) {
    for (const root of qclawInstallRoots(env)) {
      searchedRoots.push(root);
      const found = pickVersionDir(root, probeFs);
      if (found) { versionDir = found; break; }
    }
  }
  if (versionDir) {
    appVersion = readVersionMarker(probeFs.readFile(path.join(versionDir, ".qclaw-version")));
    if (!searchedRoots.includes(versionDir)) searchedRoots.push(versionDir);
  }

  const runtimeRoot = resolveRuntimeRoot(versionDir, overrideRoot, probeFs);
  const cliEntry = runtimeRoot
    ? firstExisting(probeFs, [path.join(runtimeRoot, CLI_ENTRY_RELATIVE), path.join(runtimeRoot, CLI_ENTRY_FLAT)])
    : null;
  const runtimePackage = runtimeRoot ? readRuntimePackage(probeFs.readFile(path.join(runtimeRoot, RUNTIME_PACKAGE_RELATIVE))) : null;
  const nodeBinary = runtimeRoot ? firstExisting(probeFs, [path.join(runtimeRoot, NODE_BINARY_RELATIVE)]) : null;
  const cliWrapper = runtimeRoot ? firstExisting(probeFs, [path.join(runtimeRoot, CLI_WRAPPER_RELATIVE)]) : null;
  const pendingArchives = versionDir ? listRuntimeArchives(versionDir, probeFs) : [];
  const configDir = path.join(home, ".openclaw");
  const configFile = path.join(configDir, "openclaw.json");
  const deviceAuthPath = path.join(configDir, "identity", "device-auth.json");
  const devicePath = path.join(configDir, "identity", "device.json");

  return {
    installed: Boolean(runtimeRoot || versionDir),
    versionDir,
    appVersion,
    runtimeRoot,
    cliEntry,
    nodeBinary,
    cliWrapper,
    runtimeVersion: runtimePackage,
    unpacked: Boolean(cliEntry),
    pendingArchives,
    configDir,
    deviceAuthPath,
    devicePath,
    configFile,
    searchedRoots
  };
}

/** `name@version` of the real OpenClaw package, not the QClaw management wrapper. */
export function readRuntimePackage(raw: string | null): string | null {
  const trimmed = raw?.trim();
  if (!trimmed) return null;
  try {
    const parsed = JSON.parse(trimmed) as { name?: unknown; version?: unknown };
    const version = typeof parsed.version === "string" ? parsed.version.trim() : "";
    return version || null;
  } catch {
    return null;
  }
}

/** Read only the gateway block; secrets in the file are never returned. */
export function readGatewayConfig(raw: string | null): { port: number | null; bind: string | null; authMode: string | null } {
  const trimmed = raw?.trim();
  if (!trimmed) return { port: null, bind: null, authMode: null };
  try {
    const parsed = JSON.parse(trimmed) as { gateway?: { port?: unknown; bind?: unknown; auth?: { mode?: unknown } } };
    const port = typeof parsed.gateway?.port === "number" && Number.isInteger(parsed.gateway.port)
      ? parsed.gateway.port : null;
    const bind = typeof parsed.gateway?.bind === "string" ? parsed.gateway.bind : null;
    const authMode = typeof parsed.gateway?.auth?.mode === "string" ? parsed.gateway.auth.mode : null;
    return { port, bind, authMode };
  } catch {
    return { port: null, bind: null, authMode: null };
  }
}

export const DEFAULT_OPENCLAW_GATEWAY_PORT = 18789;

/** Gateway websocket URL, honouring an explicit route value before the config file. */
export function resolveGatewayUrl(input: {
  configuredUrl?: string;
  configPort?: number | null;
  port?: number;
  host?: string;
} = {}): string {
  const configured = input.configuredUrl?.trim();
  if (configured) return configured;
  const port = input.port ?? input.configPort ?? DEFAULT_OPENCLAW_GATEWAY_PORT;
  return `ws://${input.host ?? "127.0.0.1"}:${port}`;
}
