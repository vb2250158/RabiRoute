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
import { createConnection } from "node:net";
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
    import { appendFile, writeFile } from "node:fs/promises";
    setTimeout(() => process.exit(0), 30000).unref();
    await appendFile(new URL("./starts", import.meta.url), process.pid + "\\n");
    await delay(2500);
    await writeFile(new URL("./ready", import.meta.url), process.argv[4]);
    export async function processEvent({ id }, signal) {
      if (id === "cold") await writeFile(new URL("./expired", import.meta.url), id);
      if (id === "slow") await delay(1800, null, { signal });
      if (id === "ignores-abort") await delay(1800);
      if (id === "error") throw new Error("fixture");
      if (id === "last") setTimeout(() => process.exit(0), 50);
      return { id, pid: process.pid };
    }
  `);
  const invoke = (id, args = []) => new Promise((resolve, reject) => {
    const started = performance.now();
    const child = spawn(exe, [path.basename(script), ...args], { windowsHide: true, cwd: dir });
    const spawnMs = performance.now() - started;
    let out = "";
    child.stdout.on("data", chunk => out += chunk);
    child.on("error", reject);
    child.on("close", code => {
      const ms = performance.now() - started;
      t.diagnostic(id + ": spawn " + spawnMs.toFixed(1) + " ms, close " + ms.toFixed(1) + " ms, output " + out.length + " bytes");
      resolve({ ms, out, code });
    });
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
  // The adapter is still loading after the first launcher's foreground budget.
  const peers = await Promise.all(Array.from({ length: 3 }, (_, i) => invoke("peer" + i)));
  for (const peer of peers) assert.equal(peer.code, 0);
  // Wait for the deliberately slow fixture to signal readiness. This is not
  // part of any command's wall-clock budget.
  let name;
  for (let i = 0; i < 100; i++) {
    name = await readFile(path.join(dir, "ready"), "utf8").catch(() => "");
    if (name) break;
    await delay(100);
  }
  assert.match(name, /^rabi-hook-[0-9a-f-]+$/);
  const first = await invoke("first", ["--static-context", "UserPromptSubmit"]);
  const starts = (await readFile(path.join(dir, "starts"), "utf8")).trim().split("\n");
  assert.equal(starts.length, 1, "concurrent cold starts must share one worker");
  await assert.rejects(readFile(path.join(dir, "expired")), { code: "ENOENT" });
  const pid = Number(starts[0]);
  // Measure contention in the resident worker independently from Windows
  // process creation. Native cold, busy, warm and slow paths use the EXE.
  const send = id => new Promise((resolve, reject) => {
    const start = performance.now();
    let out = "";
    const client = createConnection("\\\\.\\pipe\\" + name, () => {
      client.write((Date.now() + 1000) + "\n" + JSON.stringify({ id }) + "\0");
    });
    client.setEncoding("utf8");
    client.setTimeout(2000, () => client.destroy(new Error("Worker did not respond")));
    client.on("data", chunk => { out += chunk; });
    client.once("error", reject);
    client.once("close", () => resolve({ out, ms: performance.now() - start }));
  });
  const burst = await Promise.all(["a", "b", "error", "c", "d", "e"].map(send));
  t.diagnostic("Windows Hook IPC burst ms: " + burst.map(result => result.ms.toFixed(1)).join(", "));
  assert.deepEqual(burst.map(result => JSON.parse(result.out)), [
    { id: "a", pid }, { id: "b", pid }, {}, { id: "c", pid }, { id: "d", pid }, { id: "e", pid },
  ]);
  const slow = await invoke("slow");
  const ignored = await send("ignores-abort");
  const last = await invoke("last");
  for (const result of [first, slow, ignored, last]) assert.ok(result.ms < 1000, String(result.ms));
  assert.equal(JSON.parse(first.out).id, "first");
  assert.deepEqual(JSON.parse(slow.out), {});
  assert.deepEqual(JSON.parse(ignored.out), {});
  assert.deepEqual(JSON.parse(last.out), { id: "last", pid });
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
