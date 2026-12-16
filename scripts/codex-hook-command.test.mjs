import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { existsSync } from "node:fs";
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";

// Exercise the packaged command through the same shell as Codex Desktop.
// Invoking the executable directly misses shell parsing and PLUGIN_ROOT expansion.
test("Codex Windows hooks forward stdin and stdout through PowerShell from a different cwd", {
  skip: process.platform !== "win32" || process.arch !== "x64",
}, async t => {
  const bundle = path.resolve("dist/agent-hooks/plugins/rabi-codex-context");
  if (!existsSync(path.join(bundle, "scripts/rabi-hook.exe"))) return t.skip("Build the Windows Hook packages first");
  const cwd = await mkdtemp(path.join(tmpdir(), "Rabi Codex 测试 & "));
  t.after(() => rm(cwd, { recursive: true, force: true, maxRetries: 4 }));
  const root = path.join(cwd, "plugin");
  await mkdir(path.join(root, "scripts"), { recursive: true });
  for (const file of ["scripts/windows-hook-worker.mjs", "scripts/rabi-hook.exe"]) {
    await copyFile(path.join(bundle, file), path.join(root, file));
  }
  const manifest = JSON.parse(await readFile(path.join(bundle, "hooks/hooks.json"), "utf8"));

  // Warm up with empty stdin. A cold start can outlive an event's budget;
  // an expired event must never be replayed.
  const receipt = path.join(root, "scripts/ready");
  await writeFile(path.join(root, "scripts/rabi-codex-hook.mjs"), `
    import { writeFile } from "node:fs/promises";
    setTimeout(() => process.exit(1), 60000).unref();
    await writeFile(new URL("./ready", import.meta.url), String(process.pid));
    export async function processEvent({ hook_event_name, prompt }) {
      if (hook_event_name === "Stop") setTimeout(() => process.exit(0), 1000);
      return { hook_event_name, prompt, pid: process.pid };
    }
  `);
  const warmup = spawn(path.join(root, "scripts/rabi-hook.exe"), [path.join(root, "scripts/rabi-codex-hook.mjs")],
    { cwd, windowsHide: true, timeout: 5000 });
  warmup.stdin.end();
  assert.equal((await once(warmup, "close"))[0], 0);
  let pid;
  for (let i = 0; i < 200 && !pid; i++) {
    pid = Number(await readFile(receipt, "utf8").catch(() => ""));
    if (!pid) await delay(50);
  }
  assert.ok(pid, "the worker did not start");
  const shell = spawnSync("where.exe", ["pwsh.exe"], { windowsHide: true }).status === 0 ? "pwsh.exe" : "powershell.exe";
  for (const event of ["SessionStart", "UserPromptSubmit", "PreToolUse", "PostToolUse", "Stop"]) {
    const { commandWindows, command } = manifest.hooks[event][0].hooks[0];
    assert.ok(commandWindows && command, event);
    const input = { hook_event_name: event, prompt: event + " 测试" };
    const start = performance.now();
    const run = spawnSync(shell, ["-NoProfile", "-Command", commandWindows], {
      cwd, env: { ...process.env, PLUGIN_ROOT: root }, windowsHide: true, encoding: "utf8",
      input: JSON.stringify(input), timeout: 15000,
    });
    t.diagnostic(shell + " " + event + " " + Math.round(performance.now() - start) + "ms");
    assert.equal(run.status, 0, run.error?.message ?? run.stderr);
    assert.equal(run.stderr, "");
    assert.ok(run.stdout.trim(), event + " returned no response");
    assert.deepEqual(JSON.parse(run.stdout), { ...input, pid });
  }
});
