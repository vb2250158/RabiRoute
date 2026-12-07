import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdtemp, rmdir, unlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { promisify } from "node:util";
import { openCodexRepairThroughExplorer } from "./windowsDesktopRepairLifecycle.js";

const interactive = process.platform === "win32" && process.env.RABI_TEST_INTERACTIVE_WINDOWS_DESKTOP === "1";
const compiler = path.join(process.env.SystemRoot ?? "C:\\Windows", "Microsoft.NET", "Framework64", "v4.0.30319", "csc.exe");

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
    for (const file of [executable, source]) {
      await unlink(file).catch(error => { if (error.code !== "ENOENT") throw error; });
    }
    await rmdir(directory);
  }
});
