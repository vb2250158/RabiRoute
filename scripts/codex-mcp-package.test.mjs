import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { createInterface } from "node:readline";
import test from "node:test";
import { buildCodexMcpBundle } from "./lib/codex-mcp-package.mjs";
import { hookRelease } from "./lib/agent-hook-releases.mjs";

const json = async file => JSON.parse(await readFile(file, "utf8"));
const name = "rabi-codex-context";
async function prepare(t) {
  const dir = await mkdtemp(path.join(tmpdir(), "Rabi MCP 目录 "));
  t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 4 }));
  const commandBundle = path.join(dir, "command");
  const source = path.join(commandBundle, "plugins", name);
  const catalog = await json(".agents/plugins/marketplace.json");
  catalog.plugins[0].source.path = "./plugins/" + name;
  await mkdir(path.join(commandBundle, ".agents/plugins"), { recursive: true });
  await writeFile(path.join(commandBundle, ".agents/plugins/marketplace.json"), JSON.stringify(catalog));
  await cp(path.join("src/plugins", name), source, { recursive: true });
  const output = path.join(dir, "desktop");
  const root = await buildCodexMcpBundle({ commandBundle, output });
  const hash = await hookRelease(root);
  assert.equal(await hookRelease(await buildCodexMcpBundle({ commandBundle, output })), hash);
  const { hooks } = await json(path.join(root, "hooks/hooks.json"));
  assert.equal((await json(path.join(source, "hooks/hooks.json"))).hooks.SessionStart[0].hooks[0].type, "command");
  const config = (await json(path.join(root, ".mcp.json"))).mcpServers.rabiroute_codex_hook;
  assert.equal(config.cwd, "./");
  assert.ok(config.env_vars.includes("RABIROUTE_MANAGER_URL"));
  return { dir, root, config, hooks };
}

test("Desktop MCP routes five typed events privately and returns native hook decisions", { timeout: 30000 }, async t => {
  const { dir, root, config, hooks } = await prepare(t);
  const events = [];
  const manager = createServer(async (req, res) => {
    res.setHeader("content-type", "application/json");
    if (req.url === "/meta") return res.end(JSON.stringify({
      health: { state: "healthy", live: true }, applicationGenerationId: "generation", managerInstanceId: "instance",
    }));
    assert.equal(req.url, "/api/codex-hook/context");
    assert.equal(req.headers["x-rabiroute-expected-application-generation-id"], "generation");
    assert.equal(req.headers["x-rabiroute-expected-manager-instance-id"], "instance");
    let body = "";
    req.setEncoding("utf8");
    for await (const chunk of req) body += chunk;
    const input = JSON.parse(body);
    events.push(input);
    const data = input.hook_event_name === "PreToolUse" ? { toolDecision: { permissionDecision: "deny", reason: "policy" } }
      : input.hook_event_name === "Stop" ? { followup: { decision: "block", reason: "checkpoint" } }
      : { additionalContext: input.hook_event_name + " 测试" };
    res.end(JSON.stringify({ code: 0, data }));
  });
  manager.listen(0, "127.0.0.1");
  await once(manager, "listening");
  t.after(() => { manager.close(); manager.closeAllConnections(); });
  const child = spawn(config.command, config.args, {
    cwd: root, windowsHide: true,
    env: { ...process.env, LOCALAPPDATA: dir, XDG_DATA_HOME: dir, HOME: dir,
      RABIROUTE_MANAGER_URL: "http://127.0.0.1:" + manager.address().port },
  });
  t.after(() => { if (child.exitCode === null) child.kill(); });
  let id = 0;
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  async function send(method, params) {
    child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: ++id, method, params }) + "\n");
    const reply = JSON.parse((await lines.next()).value);
    assert.equal(reply.id, id);
    return reply;
  }
  assert.equal((await send("initialize")).error.code, -32602);
  assert.ok((await send("initialize", { protocolVersion: "2025-06-18" })).result.capabilities.tools);
  assert.deepEqual((await send("tools/list")).result.tools, []);
  assert.equal((await send("tools/call", { name: "codex_event", arguments: {} })).error.code, -32602);
  const payload = {
    session_id: "test-session", turn_id: "test-turn", cwd: dir, source: "startup", model: "test", prompt: "hello",
    tool_name: "Bash", tool_input: { command: "test" }, tool_use_id: "test-id", tool_response: { ok: true },
    stop_hook_active: false, last_assistant_message: "done",
  };
  const invoke = async (hook_event_name, extra = {}) => {
    const [handler] = hooks[hook_event_name][0].hooks;
    assert.equal(handler.type, "mcp_tool");
    assert.equal(handler.server, "rabiroute_codex_hook");
    const args = { ...payload, hook_event_name, ...extra };
    const event = Object.fromEntries(Object.entries(handler.input.event).map(([key, placeholder]) => {
      assert.equal(placeholder, "${" + key + "}");
      assert.ok(Object.hasOwn(args, key));
      return [key, args[key]];
    }));
    const { result } = await send("tools/call", { name: handler.tool, arguments: { event } });
    assert.deepEqual(events.at(-1), { ...event, agentType: "codex" });
    assert.deepEqual(JSON.parse(result.content[0].text), result.structuredContent);
    return result.structuredContent;
  };
  for (const name of ["SessionStart", "UserPromptSubmit", "PostToolUse"]) {
    assert.equal((await invoke(name)).hookSpecificOutput.additionalContext, name + " 测试");
  }
  assert.equal((await invoke("PreToolUse")).hookSpecificOutput.permissionDecision, "deny");
  assert.deepEqual(await invoke("Stop"), { decision: "block", reason: "checkpoint" });
  assert.deepEqual(await invoke("Stop", { stop_hook_active: true }), {});
  assert.equal(events.length, 6);
  child.stdin.end();
  assert.equal((await once(child, "close"))[0], 0);

  // A detached client may close its read end first. No secondary protocol
  // error should be sent to the same broken output.
  const detached = spawn(config.command, config.args, { cwd: root, windowsHide: true, timeout: 10000 });
  detached.stdout.destroy();
  detached.stdin.write('{"jsonrpc":"2.0","id":1,"method":"ping"}\n');
  assert.equal((await once(detached, "close"))[0], 0);
});
