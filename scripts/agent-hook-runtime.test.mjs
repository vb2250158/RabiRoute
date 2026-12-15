import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { syncHookRuntime } from "./sync-agent-hook-runtime.mjs";
import { HOOK_BUDGET_MS, hookSignal, withinHook } from "../apps/rabi-agent/lib/agent-hook-policy.mjs";
import { createHookClient } from "./lib/agent-hook-runtime.mjs";

test("all distributed Hook runtimes use the same policy and one-second command ceiling", async () => {
  await syncHookRuntime(true);
  assert.ok(HOOK_BUDGET_MS < 1000);
  for (const file of ["codex-context/hooks/hooks.json", "workbuddy-context/hooks/hooks.json", "antigravity-context/hooks.json"]) {
    const { hooks } = JSON.parse(await readFile(new URL("../src/plugins/rabi-" + file, import.meta.url)));
    for (const groups of Object.values(hooks)) {
      for (const group of groups) for (const hook of group.hooks) assert.equal(hook.timeout, 1);
    }
  }
});

test("one signal covers slow discovery, even when a provider ignores cancellation", async () => {
  let release;
  const wait = new Promise(resolve => { release = resolve; });
  const keepAlive = setTimeout(release, 1400);
  let calls = 0;
  const client = createHookClient("fixture", async () => { calls++; await wait; return { managerBaseUrl: "http://127.0.0.1:1" }; });
  const start = performance.now();
  try {
    await assert.rejects(client.submitHook({ eventName: "Stop" }, { env: {} }), { name: "TimeoutError" });
    assert.ok(performance.now() - start < 1000);
    assert.equal(calls, 1);
  } finally { clearTimeout(keepAlive); release(); }
});

test("a cancelled host callback cannot dispatch a new request", async () => {
  const signal = hookSignal(AbortSignal.abort());
  await assert.rejects(withinHook(signal, () => assert.fail("unexpected dispatch")), { name: "AbortError" });
});

import { buildWindowsHookRunner } from "./lib/build-windows-hook-runner.mjs";
import { copyFile, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";

test("Windows command returns during cold start, reuses a worker and isolates each event", {
  skip: process.platform !== "win32",
}, async t => {
  const dir = await mkdtemp(path.join(tmpdir(), "Rabi Hook "));
  const exe = path.join(dir, "rabi-hook.exe");
  const script = path.join(dir, "fixture.mjs");
  t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 4 }));
  if (!buildWindowsHookRunner(exe)) return t.skip("MSVC unavailable");
  await copyFile(new URL("./lib/windows-hook-worker.mjs", import.meta.url), path.join(dir, "windows-hook-worker.mjs"));
  await writeFile(script, `
    import { setTimeout as delay } from "node:timers/promises";
    import { writeFile } from "node:fs/promises";
    await delay(1100);
    export async function processEvent({ id }, signal) {
      if (id === "cold") await writeFile(new URL("./ready", import.meta.url), "ready");
      if (id === "slow") await delay(1800, null, { signal });
      if (id === "last") setTimeout(() => process.exit(0), 50);
      return { id, pid: process.pid };
    }
  `);
  const invoke = (id, args = []) => new Promise((resolve, reject) => {
    const started = performance.now();
    const child = spawn(exe, [path.basename(script), ...args], { windowsHide: true, cwd: dir });
    let out = "";
    child.stdout.on("data", chunk => out += chunk);
    child.on("error", reject);
    child.on("close", code => resolve({ ms: performance.now() - started, out, code }));
    child.stdin.end(JSON.stringify({ id }));
  });
  const index = 'Global "skills"\n目录\\example';
  await writeFile(script + ".index", index);
  const cold = await invoke("cold", ["--static-context", "SessionStart"]);
  assert.equal(cold.code, 0);
  assert.deepEqual(JSON.parse(cold.out), {
    continue: true, hookSpecificOutput: { hookEventName: "SessionStart", additionalContext: index },
  });
  assert.ok(cold.ms < 1000, String(cold.ms));
  // Wait for the deliberately slow fixture to signal readiness. This is not
  // part of any command's wall-clock budget.
  for (let i = 0; i < 100; i++) {
    if (await readFile(path.join(dir, "ready"), "utf8").catch(() => "") === "ready") break;
    await delay(100);
  }
  const first = await invoke("first", ["--static-context", "UserPromptSubmit"]);
  const slow = await invoke("slow");
  const last = await invoke("last");
  for (const result of [first, slow, last]) assert.ok(result.ms < 1000, String(result.ms));
  assert.equal(JSON.parse(first.out).id, "first");
  assert.deepEqual(JSON.parse(slow.out), {});
  assert.deepEqual(JSON.parse(last.out), { id: "last", pid: JSON.parse(first.out).pid });
});

test("business updates leave all four reviewed bridges unchanged and package drift is rejected", async t => {
  const { hookPackages, checkHookReleases, materializeHookText } = await import("./lib/agent-hook-releases.mjs");
  const { copyPluginPublicSource } = await import("../plugins/contracts/plugin-sdk/public-source.mjs");
  const output = await mkdtemp(path.join(tmpdir(), "rabi-reviewed-bridges-"));
  t.after(() => rm(output, { recursive: true, force: true }));
  for (const name of hookPackages) {
    await copyPluginPublicSource(path.resolve("src/plugins", name), path.join(output, "plugins", name), { replace: true });
  }
  await materializeHookText(output, false);
  await checkHookReleases(output, false);
  await writeFile(path.join(output, "manager.js"), "// Manager only");
  await checkHookReleases(output, false);
  const entry = path.join(output, "plugins/rabi-codex-context/scripts/lib/agent-hook-runtime.mjs");
  const source = await readFile(entry, "utf8");
  await writeFile(entry, source.replace(/\r?\n/g, "\r\n"));
  await materializeHookText(output, false);
  await checkHookReleases(output, false);
  await writeFile(entry, source + "\n// unexpected change");
  await assert.rejects(checkHookReleases(output, false), /rabi-codex-context/);
});
