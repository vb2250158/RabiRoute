import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { promisify } from "node:util";
import { openCodexRepairThroughExplorer } from "./windowsDesktopRepairLifecycle.js";
import { activeDesktopRepairDirectory, publishDesktopRepairRevision, reconcileDesktopRepairActivation, stageDesktopRepairActivation } from "./windowsDesktopRepairState.js";

const interactive = process.platform === "win32" && process.env.RABI_TEST_INTERACTIVE_WINDOWS_DESKTOP === "1";
const compiler = path.join(process.env.SystemRoot ?? "C:\\Windows", "Microsoft.NET", "Framework64", "v4.0.30319", "csc.exe");

test("an interrupted Desktop repair publishes only its original verified launch", async t => {
  const state = await mkdtemp(path.join(os.tmpdir(), "rabi-codex-activation-test-"));
  t.after(() => rm(state, { recursive: true, force: true }));
  const previous = "a".repeat(64), revision = "b".repeat(64);
  const launchId = randomUUID(), packageId = "OpenAI.Codex_1.0.0.0_x64__2p2nqsd0c76g0";
  await publishDesktopRepairRevision(state, previous);
  await stageDesktopRepairActivation(state, { revision, launchId, packageId });
  let returnedLaunchId = randomUUID();
  let disconnected = 0;
  const connect = async (directory: string, expectedLaunch: string) => {
    assert.equal(directory, path.join(state, `repair-${revision}`));
    assert.equal(expectedLaunch, launchId);
    return {
      owner: { launchId: returnedLaunchId, desktop: { package: packageId } },
      isCurrent: async () => true,
      socket: { close() { disconnected += 1; } }
    };
  };
  assert.equal(await reconcileDesktopRepairActivation(state, () => {}, connect), undefined);
  assert.equal(await activeDesktopRepairDirectory(state), path.join(state, `repair-${previous}`));
  returnedLaunchId = launchId;
  assert.equal(await reconcileDesktopRepairActivation(state, () => {}, connect), revision);
  assert.equal(await activeDesktopRepairDirectory(state), path.join(state, `repair-${revision}`));
  assert.equal(await reconcileDesktopRepairActivation(state, () => {}, connect), undefined);
  assert.equal(disconnected, 2);
});

test("the Explorer launch reports the child's start error instead of treating dispatch as a start", {
  skip: !interactive,
  timeout: 40_000
}, async () => {
  const executable = path.join(os.tmpdir(), `missing-codex-${randomUUID()}.exe`);
  await assert.rejects(
    openCodexRepairThroughExplorer(executable, { launcher: process.execPath, launchId: randomUUID() }),
    /Could not start Codex Desktop from Explorer:/
  );
});

test("the Explorer launch returns the PID of the started process", {
  skip: !interactive || !existsSync(compiler),
  timeout: 40_000
}, async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "rabi-codex-restart-test-"));
  const source = path.join(directory, "Fixture.cs");
  const executable = path.join(directory, "Fixture.exe");
  try {
    await writeFile(source, "internal static class Fixture { static void Main() {} }");
    await promisify(execFile)(compiler, ["/nologo", "/target:winexe", `/out:${executable}`, source], { windowsHide: true });
    const processId = await openCodexRepairThroughExplorer(executable, { launcher: process.execPath, launchId: randomUUID() });
    assert.ok(Number.isSafeInteger(processId) && processId > 0);
  } finally {
    await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});
