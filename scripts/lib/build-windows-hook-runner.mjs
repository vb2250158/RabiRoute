import { execFileSync } from "node:child_process";
import { globSync, existsSync, mkdtempSync, rmSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

// One launcher for command adapters. Portable packages keep their direct Node entry.
export function buildWindowsHookRunner(destination) {
  if (process.platform !== "win32" || process.arch !== "x64") return false;
  const programFiles = process.env["ProgramFiles(x86)"];
  const compiler = globSync("Microsoft Visual Studio/*/*/VC/Tools/MSVC/*/bin/Hostx64/x64/cl.exe", { cwd: programFiles }).map(file => path.resolve(programFiles, file)).sort().pop();
  if (!compiler) return false;
  const vc = path.resolve(path.dirname(compiler), "../../..");
  const sdk = path.join(programFiles, "Windows Kits/10");
  const version = readdirSync(path.join(sdk, "Lib")).sort().reverse().find(v =>
    existsSync(path.join(sdk, "Lib", v, "um/x64/kernel32.lib")) && existsSync(path.join(sdk, "Include", v, "um/Windows.h")));
  if (!version) return false;
  const dir = mkdtempSync(path.join(tmpdir(), "rabi-hook-build-"));
  try {
    execFileSync(compiler, ["/nologo", "/O1", "/MT", "/W3", "/Brepro", "/I" + path.join(vc, "include"),
      ...["ucrt", "um", "shared"].map(part => "/I" + path.join(sdk, "Include", version, part)),
      fileURLToPath(new URL("./windows-hook-runner.c", import.meta.url)), "/Fe:" + path.resolve(destination),
      "/link", "advapi32.lib", "/Brepro", "/LIBPATH:" + path.join(vc, "lib/x64"),
      ...["um", "ucrt"].map(part => "/LIBPATH:" + path.join(sdk, "Lib", version, part, "x64"))
    ], { cwd: dir, windowsHide: true, stdio: "inherit" });
    return true;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
