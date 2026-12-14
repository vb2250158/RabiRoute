import fs from "node:fs/promises";
import path from "node:path";

async function readFile(file: string) {
  const stat = await fs.lstat(file).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "ENOENT") throw error;
  });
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

export async function inspectCodexSetup(home: string) {
  const failed = { state: "failed" };
  let text: string;
  try {
    text = await readFile(path.join(home, "config.toml"));
    if (/"""|'''/.test(text)) return { hooks: { state: "unchecked" }, mcp: { state: "unchecked" } };
  } catch { return { hooks: failed, mcp: failed }; }
  let hooks = failed, mcp = failed;
  try {
    const plugin = table(text, "plugins", "rabi-codex-context@rabiroute-local");
    const enabled = /^\s*enabled\s*=\s*true\s*(?:#.*)?$/m.test(plugin);
    hooks = { state: enabled && await hookInstalled(home) ? "ready" : "missing" };
  } catch { /* Keep the other checks independent. */ }
  try {
    const server = table(text, "mcp_servers", "rabiroute");
    const configured = /^\s*(command|url)\s*=\s*["'][^"'\r\n]+["']\s*(?:#.*)?$/m.test(server)
      && !/^\s*enabled\s*=\s*false\s*(?:#.*)?$/m.test(server);
    mcp = { state: configured ? "ready" : "missing" };
  } catch { /* The configuration was ambiguous. */ }
  return { hooks, mcp };
}
