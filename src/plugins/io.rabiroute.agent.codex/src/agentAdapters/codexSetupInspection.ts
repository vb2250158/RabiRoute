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

async function hookInstalled(home: string) {
  const root = path.join(home, "plugins", "cache", "rabiroute-local", "rabi-codex-context");
  const entries = await fs.readdir(root, { withFileTypes: true }).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "ENOENT") throw error;
    return [];
  });
  for (const entry of entries) {
    if (!entry.isDirectory() || !/^\d+\.\d+\.\d+$/.test(entry.name)) continue;
    const file = (...parts: string[]) => readFile(path.join(root, entry.name, ...parts));
    const manifest = JSON.parse(await file(".codex-plugin", "plugin.json") || "{}");
    if (manifest.name !== "rabi-codex-context" || manifest.version !== entry.name) continue;
    const declaration = JSON.parse(await file("hooks", "hooks.json") || "{}");
    if (declaration.hooks?.SessionStart?.some((g: { hooks?: { command?: string }[] }) =>
      g.hooks?.some(h => h.command?.includes("rabi-codex-hook.mjs"))) && (await file("scripts", "rabi-codex-hook.mjs")).trim()) return true;
  }
  return false;
}


// Codex owns both the command hash and the content hash. Never synthesize or
// persist either value. The Desktop executable understands its own trust format.
const pluginId = "rabi-codex-context@rabiroute-local";
const events = ["sessionStart", "userPromptSubmit", "preToolUse", "postToolUse", "stop"];
type HookRow = { eventName?: string; pluginId?: string; enabled?: boolean; trustStatus?: string; sourcePath?: string };
export type HookInventory = () => Promise<unknown>;

async function metadataCommand() {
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

async function checkTrust(inventory: HookInventory) {
  const response = await inventory() as { data?: { hooks?: HookRow[]; errors?: unknown[] }[] };
  const listing = response.data?.[0];
  if (!Array.isArray(listing?.hooks) || listing.errors?.length) return { state: "unchecked" };
  const rows = listing.hooks.filter(row => row.pluginId === pluginId);
  if (rows.length !== events.length || rows.some(row => !row.sourcePath) || new Set(rows.map(row => row.sourcePath)).size !== 1 ||
      !events.every(event => rows.some(row => row.eventName?.toLowerCase().replaceAll("_", "") === event.toLowerCase()))) {
    return { state: "failed", reason: "not_loaded" };
  }
  if (rows.some(row => !row.trustStatus)) return { state: "unchecked" };
  if (rows.some(row => row.trustStatus !== "trusted")) return { state: "approval_required" };
  if (rows.some(row => row.enabled !== true)) return { state: "failed", reason: "disabled" };
  return { state: "ready" };
}

export async function inspectCodexSetup(home: string, inventory?: HookInventory) {
  const failed = { state: "failed" };
  let text: string;
  try {
    text = await readFile(path.join(home, "config.toml"));
    if (/"""|'''/.test(text)) return { hooks: { state: "unchecked" }, mcp: { state: "unchecked" } };
  } catch { return { hooks: failed, mcp: failed }; }
  let hooks: { state: string; reason?: string } = failed, mcp = failed;
  try {
    const plugin = table(text, "plugins", "rabi-codex-context@rabiroute-local");
    const enabled = /^\s*enabled\s*=\s*true\s*(?:#.*)?$/m.test(plugin);
    if (!enabled && plugin) hooks = { state: "failed", reason: "disabled" };
    else if (!enabled || !await hookInstalled(home)) hooks = { state: "missing" };
    else if (!inventory) hooks = { state: "unchecked" };
    else hooks = await checkTrust(inventory).catch(() => ({ state: "unchecked" }));
  } catch { /* Keep the other checks independent. */ }
  try {
    const server = table(text, "mcp_servers", "rabiroute");
    const configured = /^\s*(command|url)\s*=\s*["'][^"'\r\n]+["']\s*(?:#.*)?$/m.test(server)
      && !/^\s*enabled\s*=\s*false\s*(?:#.*)?$/m.test(server);
    mcp = { state: configured ? "ready" : "missing" };
  } catch { /* The configuration was ambiguous. */ }
  return { hooks, mcp };
}
