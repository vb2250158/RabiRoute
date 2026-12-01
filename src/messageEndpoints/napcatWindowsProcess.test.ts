import assert from "node:assert/strict";
import childProcess, { type ExecFileOptions } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { promisify } from "node:util";

test("NapCat scanning hides its PowerShell probe and preserves the discovered process", { skip: process.platform !== "win32" }, async t => {
  const calls: Array<{ command: string; options: ExecFileOptions }> = [];
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "napcat-hidden-probe-"));
  const execute = Object.assign(() => { throw new Error("Use the promisified probe"); }, {
    [promisify.custom]: async (command: string, _args: string[], options: ExecFileOptions) => {
      calls.push({ command, options });
      return { stdout: "QQ.exe\t4242\r\n", stderr: "" };
    }
  });
  const original = childProcess.execFile;
  Reflect.set(childProcess, "execFile", execute);
  syncBuiltinESMExports();
  t.after(() => {
    childProcess.execFile = original;
    syncBuiltinESMExports();
    fs.rmSync(root, { recursive: true, force: true });
  });
  const { scanNapcatEndpoint } = await import("../plugins/io.rabiroute.endpoint.napcat/src/messageEndpoints/napcatManager.js");
  const result = await scanNapcatEndpoint({
    rootDir: root,
    getRuntimes: () => [],
    normalizeNapCatInstances: () => [],
    appendLog: () => undefined,
    checkHttpEndpoint: async () => false
  });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].command, "powershell.exe");
  assert.equal(calls[0].options.windowsHide, true);
  assert.equal(calls[0].options.timeout, 3000);
  assert.equal(result.installed, true);
  assert.equal(result.requirements?.find(requirement => requirement.id === "process")?.detail, "QQ.exe(4242)");
});

test("NapCat's Windows launcher gives QQ an attachable console without a window", {
  skip: process.platform !== "win32", timeout: 20_000
}, async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "napcat console 测试-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const compiler = path.join(process.env.SystemRoot ?? "C:\\Windows", "Microsoft.NET", "Framework64", "v4.0.30319", "csc.exe");
  const qq = path.join(root, "QQ.exe");
  const boot = path.join(root, "NapCatWinBootMain.exe");
  const compile = (file: string, type: "exe" | "winexe", source: string) => {
    const sourceFile = file + ".cs";
    fs.writeFileSync(sourceFile, source);
    childProcess.execFileSync(compiler, ["/nologo", "/target:" + type, "/out:" + file, sourceFile], {
      windowsHide: true, timeout: 5000
    });
  };
  compile(qq, "winexe", `
using System;
using System.IO;
using System.Runtime.InteropServices;
class QQ {
  [DllImport("kernel32.dll")] static extern bool AttachConsole(uint id);
  [DllImport("kernel32.dll")] static extern bool AllocConsole();
  [DllImport("kernel32.dll")] static extern IntPtr GetConsoleWindow();
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr window);
  static void Main() {
    bool attached = AttachConsole(uint.MaxValue);
    if (!attached) AllocConsole();
    File.WriteAllLines("console.txt", new[] { attached.ToString(), IsWindowVisible(GetConsoleWindow()).ToString() });
  }
}
`);
  compile(boot, "exe", `
using System.Diagnostics;
using System.IO;
class Boot {
  static int Main(string[] args) {
    File.WriteAllLines("boot-args.txt", args);
    var info = new ProcessStartInfo(Path.GetFullPath("QQ.exe")) { UseShellExecute = false };
    using (var child = Process.Start(info)) { child.WaitForExit(); return child.ExitCode == 0 ? 23 : child.ExitCode; }
  }
}
`);
  const { launchNapcatProcess } = await import("../plugins/io.rabiroute.endpoint.napcat/src/messageEndpoints/napcatManager.js");
  const args = ["12345", 'quoted "text"\\'];
  const child = launchNapcatProcess({
    command: boot, commandPath: boot, args, cwd: root, commandLine: boot, redirectedFromOuterShell: false, warnings: []
  });
  child.ref();
  const [exitCode] = await once(child, "close", { signal: AbortSignal.timeout(12_000) });
  assert.equal(exitCode, 23);
  assert.deepEqual(fs.readFileSync(path.join(root, "console.txt"), "utf8").trimEnd().split(/\r?\n/), ["True", "False"]);
  assert.deepEqual(fs.readFileSync(path.join(root, "boot-args.txt"), "utf8").trimEnd().split(/\r?\n/), args);
});
