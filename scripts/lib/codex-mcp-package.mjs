import { copyFile, cp, mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";

const name = "rabi-codex-context";
const server = "rabiroute_codex_hook";
const toolFields = ["turn_id", "tool_name", "tool_use_id", "tool_input"];
// A missing placeholder cancels the whole MCP call. Bind only fields available
// on the corresponding Codex hook and keep whole-value JSON types intact.
const fields = {
  SessionStart: ["source", "model"],
  UserPromptSubmit: ["turn_id", "prompt"],
  PreToolUse: toolFields,
  PostToolUse: [...toolFields, "tool_response"],
  Stop: ["turn_id", "stop_hook_active", "last_assistant_message"],
};

const readJson = async file => JSON.parse(await readFile(file, "utf8"));
const writeJson = (file, value) => writeFile(file, JSON.stringify(value, null, 2) + "\n");

// Produce an independent marketplace. Clients without mcp_tool support keep
// the existing command package unchanged, never two handlers for one event.
export async function buildCodexMcpBundle({ commandBundle, output, version = "0.4.5" }) {
  const source = path.join(commandBundle, "plugins", name);
  const plugin = path.join(output, "plugins", name);
  const metadata = path.join(".codex-plugin", "plugin.json");
  const marketplace = path.join(".agents", "plugins", "marketplace.json");
  const manifest = await readJson(path.join(source, metadata));
  const declaration = await readJson(path.join(source, "hooks/hooks.json"));
  if (manifest.name !== name || path.resolve(output) === path.resolve(commandBundle)) throw new Error("Expected separate Codex Hook bundles.");
  for (const [eventName, groups] of Object.entries(declaration.hooks)) {
    if (!Object.hasOwn(fields, eventName) || groups.length !== 1 || groups[0].hooks.length !== 1) {
      throw new Error("Review Codex MCP event mapping for " + eventName);
    }
    const event = Object.fromEntries(["hook_event_name", "session_id", "cwd", ...fields[eventName]]
      .map(field => [field, "${" + field + "}"]));
    const { timeout } = groups[0].hooks[0];
    groups[0].hooks = [{ type: "mcp_tool", server, tool: "codex_event", input: { event }, timeout }];
  }
  if (Object.keys(declaration.hooks).length !== Object.keys(fields).length) throw new Error("Incomplete Codex hook manifest.");
  for (const dir of [".codex-plugin", "hooks", "scripts"]) await mkdir(path.join(plugin, dir), { recursive: true });
  await cp(path.join(source, "skills"), path.join(plugin, "skills"), { recursive: true });
  await cp(path.join(source, "scripts/lib"), path.join(plugin, "scripts/lib"), { recursive: true });
  const entry = "codex-mcp-server.mjs";
  const code = await readFile(new URL(entry, import.meta.url), "utf8");
  await writeFile(path.join(plugin, "scripts", entry), code.replaceAll("\r\n", "\n"));
  await writeJson(path.join(plugin, metadata), { ...manifest, version, mcpServers: "./.mcp.json" });
  await writeJson(path.join(plugin, "hooks/hooks.json"), declaration);
  // Codex resolves an explicit relative MCP cwd against the plugin. The
  // default cwd is the project, and plugin variables are not expanded here.
  await writeJson(path.join(plugin, ".mcp.json"), {
    mcpServers: { [server]: {
      command: "node", args: ["./scripts/" + entry], cwd: "./",
      env_vars: ["RABIROUTE_HOST_EXE", "RABIROUTE_HOST_EXECUTABLE", "RABIROUTE_MANAGER_ENDPOINT_FILE",
        "RABIROUTE_MANAGER_URL", "RABI_MANAGER_URL", "RABI_CODEX_MANAGER_URL", "GATEWAY_MANAGER_URL",
        "RABIROUTE_TIMEOUT_OVERRIDES", "XDG_DATA_HOME"],
    } },
  });
  await mkdir(path.join(output, path.dirname(marketplace)), { recursive: true });
  await copyFile(path.join(commandBundle, marketplace), path.join(output, marketplace));
  return plugin;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [, , commandBundle, output] = process.argv;
  if (!commandBundle || !output) throw new Error("Usage: node scripts/lib/codex-mcp-package.mjs <command-bundle> <new-output>");
  console.log(await buildCodexMcpBundle({ commandBundle, output }));
}
