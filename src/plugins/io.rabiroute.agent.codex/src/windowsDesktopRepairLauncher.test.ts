import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync } from "node:fs";
import { mkdtemp, rmdir, unlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createInterface } from "node:readline";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const compiler = path.join(process.env.SystemRoot ?? "C:\\Windows", "Microsoft.NET", "Framework64", "v4.0.30319", "csc.exe");

test("the native Codex launcher preserves arguments and flushes a request before Desktop closes stdin", {
  skip: process.platform !== "win32" || !existsSync(compiler), timeout: 15_000
}, async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "rabi-codex-launcher-test-"));
  const launcher = path.join(directory, "codex.exe");
  const config = path.join(directory, "launcher.json");
  const entry = path.join(directory, "fixture 启动.cjs");
  const source = fileURLToPath(new URL("../assets/windows/CodexDesktopRepairLauncher.cs", import.meta.url));
  let child: ReturnType<typeof spawn> | undefined;
  try {
    await promisify(execFile)(compiler, ["/nologo", "/target:exe", "/r:System.Web.Extensions.dll", `/out:${launcher}`, source], { windowsHide: true });
    await writeFile(entry, `process.stdout.write(JSON.stringify(process.argv.slice(2))+"\\n");
process.stdin.pipe(process.stdout,{end:false});process.stdin.on("end",()=>process.exitCode=17);`);
    await writeFile(config, JSON.stringify({ runtime: process.execPath, entry, original: process.execPath }));
    const args = ["-c", "quoted=\"value\"", "app-server", "c:\\ends with slash\\", "中文", ""];
    const running = spawn(launcher, args, { windowsHide: true, stdio: "pipe" });
    child = running;
    const exit = once(running, "exit");
    exit.catch(() => {});
    const lines = createInterface({ input: running.stdout });
    const received = new Promise<string[]>(resolve => {
      const values: string[] = [];
      lines.on("line", line => {
        values.push(line);
        if (values.length === 2) resolve(values);
      });
    });
    running.stdin.write("short desktop initialize\n");
    let timeout: NodeJS.Timeout | undefined;
    try {
      const [argLine, response] = await Promise.race([received, new Promise<never>((_, reject) => {
        timeout = setTimeout(() => reject(new Error("Short Desktop request was not flushed before EOF.")), 5_000);
      })]);
      assert.deepEqual(JSON.parse(argLine), [process.execPath, "--", ...args]);
      assert.equal(response, "short desktop initialize");
    } finally { clearTimeout(timeout); }
    running.stdin.end();
    assert.equal((await exit)[0], 17);
  } finally {
    if (child && child.exitCode === null && child.signalCode === null) {
      const closed = once(child, "exit").catch(() => {});
      child.kill();
      await closed;
    }
    for (const file of [launcher, config, entry]) await unlink(file).catch(error => { if (error.code !== "ENOENT") throw error; });
    await rmdir(directory);
  }
});
