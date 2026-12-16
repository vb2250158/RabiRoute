import fs from "node:fs/promises";
import path from "node:path";

async function inspectEntry(file: string) {
  try { return await fs.lstat(file); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    return undefined;
  }
}

async function readFile(file: string) {
  const stat = await inspectEntry(file);
  if (!stat) return "";
  if (!stat.isFile() || stat.size > 1024 * 1024) throw new Error("Invalid Codex setup file");
  return fs.readFile(file, "utf8");
}

// Read only the explicit tables written by the installer. Ambiguous TOML is not positive evidence.
function table(text: string, group: string, name: string) {
  const sections = text.split(/(?=^[ \t]*\[)/m);
  const matches = sections.filter(section => {
    const header = section.split(/\r?\n/, 1)[0].trim().replace(/\s*#.*$/, "").trim();
    return [name, '"' + name + '"', "'" + name + "'"].some(key => header === "[" + group + "." + key + "]");
  });
  if (matches.length > 1) throw new Error("Duplicate Codex table");
  return matches[0] ?? "";
}

const pluginId = "rabi-codex-context@rabiroute-local";
const events = ["SessionStart", "UserPromptSubmit", "PreToolUse", "PostToolUse", "Stop"];
type Handler = { type?: string; command?: string; server?: string; tool?: string };
type HookRow = Handler & { eventName?: string; pluginId?: string; enabled?: boolean; trustStatus?: string; sourcePath?: string; handlerType?: string };
type HookSource = { file: string; version: string; kind: "command" | "mcpTool" };
const mcpTarget = (handler: Handler) => handler.server === "rabiroute_codex_hook" && handler.tool === "codex_event";

async function hookSources(home: string) {
  const root = path.join(home, "plugins", "cache", "rabiroute-local", "rabi-codex-context");
  const entries = await fs.readdir(root, { withFileTypes: true }).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "ENOENT") throw error;
    return [];
  });
  const versions = entries.filter(entry => entry.isDirectory() && /^\d+\.\d+\.\d+$/.test(entry.name));
  const results = await Promise.allSettled(versions.map(async (entry): Promise<HookSource> => {
    const file = (...parts: string[]) => readFile(path.join(root, entry.name, ...parts));
    const manifest = JSON.parse(await file(".codex-plugin", "plugin.json") || "{}");
    if (manifest.name !== "rabi-codex-context" || manifest.version !== entry.name) throw new Error("Invalid Codex Hook manifest");
    const declaration = JSON.parse(await file("hooks", "hooks.json") || "{}");
    const source = { file: await fs.realpath(path.join(root, entry.name, "hooks", "hooks.json")), version: entry.name };
    const handlers = (event: string) => declaration.hooks?.[event]?.flatMap((g: { hooks?: Handler[] }) => g.hooks ?? []) as Handler[] | undefined;
    if (manifest.mcpServers === "./.mcp.json") {
      const server = JSON.parse(await file(".mcp.json") || "{}").mcpServers?.rabiroute_codex_hook;
      if (events.every(event => {
        const hooks = handlers(event);
        return hooks?.length === 1 && hooks[0].type === "mcp_tool" && mcpTarget(hooks[0]);
      }) && server?.command === "node" && server.args?.[0] === "./scripts/codex-mcp-server.mjs" &&
          (await file("scripts", "codex-mcp-server.mjs")).trim()) return { ...source, kind: "mcpTool" };
    } else if (handlers("SessionStart")?.some(h => h.command?.includes("rabi-codex-hook.mjs")) &&
        (await file("scripts", "rabi-codex-hook.mjs")).trim()) return { ...source, kind: "command" };
    throw new Error("Incomplete Codex Hook package");
  }));
  // An unrelated stale cache entry must neither mask nor disable the active one.
  const sources = results.flatMap(result => result.status === "fulfilled" ? [result.value] : []);
  if (versions.length && !sources.length) throw new Error("No readable Codex Hook package");
  return sources;
}


// Codex owns both the command hash and the content hash. Never synthesize or
// persist either value. The Desktop executable understands its own trust format.
export type HookInventory = () => Promise<unknown>;

export async function metadataCommand() {
  // A repaired Desktop delegates app-server to its original Codex binary.
  // Do not run the repair wrapper for metadata or change queue ownership.
  const { activeDesktopRepairDirectory } = await import("../windowsDesktopRepairState.js");
  const directory = await activeDesktopRepairDirectory();
  if (directory && process.env.LOCALAPPDATA) {
    const launcher = JSON.parse(await readFile(path.join(directory, "launcher.json")) || "{}");
    const original = launcher.original;
    const root = path.join(process.env.LOCALAPPDATA, "OpenAI", "Codex", "bin");
    if (typeof original === "string" && path.isAbsolute(original) &&
        path.relative(root, path.dirname(path.dirname(original))) === "" &&
        /^[a-f0-9]+$/i.test(path.basename(path.dirname(original))) && path.basename(original) === "codex.exe" &&
        (await inspectEntry(original))?.isFile()) return original;
  }
  return (await (await import("./codexDesktopQueue.js")).discoverOwner()).exe;
}

export async function readCodexHooks(home: string, packageRoot: string, dataDir: string, signal?: AbortSignal) {
  signal?.throwIfAborted();
  const { CodexAppServerClient } = await import("../codexAppServerClient.js");
  const owner = process.platform === "win32"
    ? await metadataCommand()
    : undefined;
  signal?.throwIfAborted();
  const client = new CodexAppServerClient({
    command: owner ?? process.execPath,
    commandArgs: owner ? [] : [path.join(packageRoot, "node_modules", "@openai", "codex", "bin", "codex.js")],
    cwd: home, dataDir, env: { ...process.env, CODEX_HOME: home }, requestTimeoutMs: 10000
  });
  const close = () => client.close();
  signal?.addEventListener("abort", close, { once: true });
  try { return await client.request("hooks/list", { cwds: [home] }); }
  finally { signal?.removeEventListener("abort", close); close(); }
}

async function checkTrust(inventory: HookInventory, sources: HookSource[]) {
  const response = await inventory() as { data?: { hooks?: HookRow[]; errors?: unknown[] }[] };
  const listing = response.data?.[0];
  if (!Array.isArray(listing?.hooks) || listing.errors?.length) return { state: "unchecked" };
  const rows = listing.hooks.filter(row => row.pluginId === pluginId);
  if (rows.length !== events.length || rows.some(row => !row.sourcePath) || new Set(rows.map(row => row.sourcePath)).size !== 1 ||
      !events.every(event => rows.some(row => row.eventName?.toLowerCase().replaceAll("_", "") === event.toLowerCase()))) {
    return { state: "failed", reason: "not_loaded" };
  }
  const sourcePath = rows[0].sourcePath!;
  const absolute = path.isAbsolute(sourcePath);
  // Desktop expands Windows short names and may remove the extended path prefix.
  const active = absolute ? await fs.realpath(sourcePath).catch(() => undefined) : undefined;
  const source = absolute
    ? active && sources.find(candidate => !path.relative(candidate.file, active))
    : sources.length === 1 && sources[0].kind === "command" ? sources[0] : undefined;
  if (!source || rows.some(row => source.kind === "mcpTool"
      ? row.handlerType !== "mcpTool" || !mcpTarget(row)
      : row.handlerType && row.handlerType !== "command")) return { state: "failed", reason: "not_loaded" };
  if (rows.some(row => !row.trustStatus)) return { state: "unchecked" };
  if (rows.some(row => row.trustStatus !== "trusted")) return { state: "approval_required" };
  if (rows.some(row => row.enabled !== true)) return { state: "failed", reason: "disabled" };
  return absolute ? { state: "ready", version: source.version } : { state: "ready" };
}

export async function inspectCodexSetup(home: string, inventory?: HookInventory) {
  const failed = { state: "failed" };
  let text: string;
  try {
    text = await readFile(path.join(home, "config.toml"));
    if (/"""|'''/.test(text)) return { hooks: { state: "unchecked" }, mcp: { state: "unchecked" } };
  } catch { return { hooks: failed, mcp: failed }; }
  let hooks: { state: string; reason?: string; version?: string } = failed, mcp = failed;
  try {
    const plugin = table(text, "plugins", "rabi-codex-context@rabiroute-local");
    const enabled = /^\s*enabled\s*=\s*true\s*(?:#.*)?$/m.test(plugin);
    if (!enabled && plugin) hooks = { state: "failed", reason: "disabled" };
    else {
      const sources = enabled ? await hookSources(home) : [];
      if (!sources.length) hooks = { state: "missing" };
      else if (!inventory) hooks = { state: "unchecked" };
      else hooks = await checkTrust(inventory, sources).catch(() => ({ state: "unchecked" }));
    }
  } catch { /* Keep the other checks independent. */ }
  try {
    const server = table(text, "mcp_servers", "rabiroute");
    const configured = /^\s*(command|url)\s*=\s*["'][^"'\r\n]+["']\s*(?:#.*)?$/m.test(server)
      && !/^\s*enabled\s*=\s*false\s*(?:#.*)?$/m.test(server);
    mcp = { state: configured ? "ready" : "missing" };
  } catch { /* The configuration was ambiguous. */ }
  return { hooks, mcp };
}
