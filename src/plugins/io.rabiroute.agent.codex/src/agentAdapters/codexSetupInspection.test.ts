import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { inspectCodexSetup } from "./codexSetupInspection.js";
import { updateHooks } from "./codexHookInstallation.js";

test("Codex checks enabled Hook files and the exact Rabi MCP table independently", async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "codex-setup-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const file = path.join(root, "config.toml");
  const plugin = '[plugins."rabi-codex-context@rabiroute-local"]\nenabled = true\n';
  const mcp = '[mcp_servers.rabiroute]\ncommand = "node"\n';
  const inspect = () => inspectCodexSetup(root);
  assert.equal((await inspect()).hooks.state, "missing");
  await fs.writeFile(file, plugin + mcp);
  assert.deepEqual(await inspect(), { hooks: { state: "missing" }, mcp: { state: "ready" } });
  const cache = path.join(root, "plugins/cache/rabiroute-local/rabi-codex-context/1.0.0");
  for (const dir of [".codex-plugin", "hooks", "scripts"]) await fs.mkdir(path.join(cache, dir), { recursive: true });
  await fs.writeFile(path.join(cache, ".codex-plugin/plugin.json"), JSON.stringify({ name: "rabi-codex-context", version: "1.0.0" }));
  await fs.writeFile(path.join(cache, "hooks/hooks.json"), JSON.stringify({ hooks: { SessionStart: [{ hooks: [{ command: "node rabi-codex-hook.mjs" }] }] } }));
  await fs.writeFile(path.join(cache, "scripts/rabi-codex-hook.mjs"), "throw Error()");
  await fs.writeFile(file, plugin + mcp + "enabled = false\n");
  assert.deepEqual(await inspect(), { hooks: { state: "unchecked" }, mcp: { state: "missing" } });
  const rows = ["sessionStart", "userPromptSubmit", "preToolUse", "postToolUse", "stop"].map(eventName =>
    ({ eventName, pluginId: "rabi-codex-context@rabiroute-local", enabled: true, trustStatus: "trusted", sourcePath: "hooks.json" }));
  const check = async () => (await inspectCodexSetup(root, async () => ({ data: [{ hooks: rows }] }))).hooks;
  assert.deepEqual(await check(), { state: "ready" });
  rows[4].trustStatus = "modified";
  assert.deepEqual(await check(), { state: "approval_required" });
  rows[4].trustStatus = "trusted";
  rows[4].enabled = false;
  assert.deepEqual(await check(), { state: "failed", reason: "disabled" });
  rows.pop();
  assert.deepEqual(await check(), { state: "failed", reason: "not_loaded" });
  await fs.writeFile(file, plugin.replace("true", "false") + mcp.replace("rabiroute", "rabiroute_other"));
  assert.deepEqual(await inspect(), { hooks: { state: "failed", reason: "disabled" }, mcp: { state: "missing" } });
  await fs.writeFile(file, plugin + mcp);
  await fs.writeFile(path.join(cache, "hooks/hooks.json"), "{");
  assert.deepEqual(await inspect(), { hooks: { state: "failed" }, mcp: { state: "ready" } });
});

test("Desktop MCP Hook inspection matches all five loaded handlers to the active cache, independently of general MCP", async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "codex-mcp-setup-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const pluginId = "rabi-codex-context@rabiroute-local";
  const cache = path.join(root, "plugins/cache/rabiroute-local/rabi-codex-context/0.4.5");
  for (const dir of [".codex-plugin", "hooks", "scripts", "../0.4.3"]) await fs.mkdir(path.join(cache, dir), { recursive: true });
  await fs.writeFile(path.join(root, "config.toml"), '[plugins."' + pluginId + '"]\nenabled = true\n');
  await fs.writeFile(path.join(cache, ".codex-plugin/plugin.json"), JSON.stringify({
    name: "rabi-codex-context", version: "0.4.5", mcpServers: "./.mcp.json"
  }));
  const target = { server: "rabiroute_codex_hook", tool: "codex_event" };
  const events = ["SessionStart", "UserPromptSubmit", "PreToolUse", "PostToolUse", "Stop"];
  const sourcePath = path.join(await fs.realpath(cache), "hooks", "hooks.json");
  const hooks = Object.fromEntries(events.map(event => [event, [{ hooks: [{ type: "mcp_tool", ...target }] }]]));
  await fs.writeFile(sourcePath, JSON.stringify({ hooks }));
  await fs.writeFile(path.join(cache, ".mcp.json"), JSON.stringify({
    mcpServers: { [target.server]: { command: "node", args: ["./scripts/codex-mcp-server.mjs"], cwd: "./" } }
  }));
  await fs.writeFile(path.join(cache, "scripts/codex-mcp-server.mjs"), 'throw Error("inspection must not execute the server")');
  const rows = events.map(name => ({ eventName: name[0].toLowerCase() + name.slice(1), pluginId, sourcePath,
    enabled: true, trustStatus: "trusted", handlerType: "mcpTool", ...target }));
  const inspect = () => inspectCodexSetup(root, async () => ({ data: [{ hooks: rows, errors: [] }] }));
  assert.deepEqual(await inspect(), { hooks: { state: "ready", version: "0.4.5" }, mcp: { state: "missing" } });
  rows[1].trustStatus = "untrusted";
  assert.equal((await inspect()).hooks.state, "approval_required");
  rows[1].trustStatus = "trusted";
  for (const bad of [{ tool: "other" }, { server: "wrong" }, { handlerType: "command" }, { sourcePath: path.join(root, "other") }]) {
    Object.assign(rows[2], bad);
    assert.deepEqual((await inspect()).hooks, { state: "failed", reason: "not_loaded" });
    Object.assign(rows[2], target, { handlerType: "mcpTool", sourcePath });
  }
  delete hooks.Stop;
  await fs.writeFile(sourcePath, JSON.stringify({ hooks }));
  assert.equal((await inspect()).hooks.state, "failed");
});

test("only a capable verified Desktop selects the fast Hook package and a trusted newer or unreviewed plugin is preserved", async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "codex-hook-selection-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const packageRoot = path.join(root, "release");
  const name = "rabi-codex-context", pluginId = name + "@rabiroute-local";
  for (const [variant, version] of [["", "0.4.4"], ["codex-mcp", "0.4.5"]]) {
    const source = path.join(packageRoot, "dist", "agent-hooks", variant);
    const manifest = path.join(source, "plugins", name, ".codex-plugin");
    const market = path.join(source, ".agents", "plugins");
    await fs.mkdir(manifest, { recursive: true });
    await fs.mkdir(market, { recursive: true });
    await fs.writeFile(path.join(manifest, "plugin.json"), JSON.stringify({
      name, version, repository: "https://github.com/vb2250158/RabiRoute"
    }));
    await fs.writeFile(path.join(market, "marketplace.json"), JSON.stringify({
      name: "rabiroute-local", plugins: [{ name, source: { source: "local", path: "./plugins/" + name } }]
    }));
  }
  let current: string | undefined;
  const calls: string[][] = [];
  let binary = "codex-cli 0.144.1";
  const run = async (args: string[]) => {
    calls.push(args);
    if (args[0] === "--version") return binary;
    if (args[2] === "list") return JSON.stringify({ marketplaces: current ? [{ name: "rabiroute-local", root: current }] : [] });
    if (args[2] === "add") { current = args[3]; return ""; }
    if (args[1] !== "add" || !current) throw new Error("Unexpected mutation");
    const market = JSON.parse(await fs.readFile(path.join(current, ".agents/plugins/marketplace.json"), "utf8"));
    const source = path.join(current, market.plugins[0].source.path, ".codex-plugin/plugin.json");
    return JSON.stringify({ pluginId, version: JSON.parse(await fs.readFile(source, "utf8")).version });
  };
  const update = (state: string, version?: string) => updateHooks({
    stateRoot: root, packageRoot, inspect: async () => ({ hooks: { state, version } })
  }, run);
  assert.match((await update("missing")).message, /0\.4\.4/);
  binary = "codex-cli 0.178.0-alpha.5";
  assert.match((await update("ready", "0.4.4")).message, /0\.4\.5/);
  calls.length = 0;
  await update("approval_required");
  assert.equal(calls.length, 0);
  await update("ready", "0.4.5");
  await update("ready", "0.4.10");
  binary = "codex-cli 0.144.1";
  await update("ready", "0.4.5");
  assert.ok(calls.every(args => args[0] === "--version"));
});
