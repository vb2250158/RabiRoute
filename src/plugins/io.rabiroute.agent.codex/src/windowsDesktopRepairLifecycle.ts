import { execFile, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import type { DesktopRepairTarget } from "./windowsDesktopRepairApproval.js";

const run = promisify(execFile);
const shell = path.join(process.env.SystemRoot ?? "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");

export type WindowsCodexDesktopTarget = DesktopRepairTarget & Readonly<{
  desktop: string;
  original: string;
}>;

const discoverDesktop = String.raw`
$ErrorActionPreference = 'Stop'
$session = [Diagnostics.Process]::GetCurrentProcess().SessionId
$sid = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
$package = Get-AppxPackage -Name OpenAI.Codex | Where-Object { $_.PackageFamilyName -eq 'OpenAI.Codex_2p2nqsd0c76g0' -and $_.SignatureKind -eq 'Store' } | Select-Object -First 1
if (!$package -or $session -eq 0) { return }
$app = Join-Path $package.InstallLocation 'app'
$rows = @(Get-CimInstance Win32_Process -Filter "Name='ChatGPT.exe' OR Name='Codex.exe'")
$desktops = @($rows | Where-Object { $_.SessionId -eq $session -and $_.ExecutablePath -in (Join-Path $app 'ChatGPT.exe'),(Join-Path $app 'Codex.exe') })
$roots = @($desktops | Where-Object { $_.ParentProcessId -notin $desktops.ProcessId -and $_.CommandLine -notmatch '(?:^|\s)--type=' })
if ($roots.Count -ne 1) { return }
$desktop = $roots[0]
$owner = Invoke-CimMethod -InputObject $desktop -MethodName GetOwnerSid
if ($owner.ReturnValue -ne 0 -or $owner.Sid -ne $sid) { return }
$bin = Join-Path $env:LOCALAPPDATA 'OpenAI\Codex\bin'
$backends = @(Get-CimInstance Win32_Process -Filter "Name='codex.exe'" | Where-Object {
  $_.SessionId -eq $session -and $_.ParentProcessId -in $desktops.ProcessId -and $_.CommandLine -match '\bapp-server\b' -and
  $_.ExecutablePath -and ((Split-Path -Parent (Split-Path -Parent $_.ExecutablePath)) -eq $bin -or $_.ExecutablePath -eq (Join-Path $app 'resources\codex.exe'))
})
if ($backends.Count -ne 1) { return }
[pscustomobject]@{packageId=$package.PackageFullName; processId=$desktop.ProcessId; started=$desktop.CreationDate.ToUniversalTime().ToString('o'); desktop=$desktop.ExecutablePath; original=$backends[0].ExecutablePath; bundled=(Join-Path $app 'resources\codex.exe'); needsRestart=$true} | ConvertTo-Json -Compress
`;

async function sha256(file: string): Promise<string> {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest("hex");
}

export async function discoverWindowsCodexDesktopForRepair(): Promise<WindowsCodexDesktopTarget | undefined> {
  if (process.platform !== "win32") return undefined;
  const { stdout } = await run(shell, ["-NoProfile", "-NonInteractive", "-Command", discoverDesktop], { timeout: 10_000, windowsHide: true });
  if (!stdout.trim()) return undefined;
  const { bundled, ...target } = JSON.parse(stdout) as Omit<WindowsCodexDesktopTarget, "backendDigest"> & { bundled: string };
  const [bundledHash, backendDigest] = await Promise.all([sha256(bundled), sha256(target.original)]);
  if (bundledHash !== backendDigest) return undefined;
  return { ...target, backendDigest };
}

const closeDesktop = String.raw`
$ErrorActionPreference = 'Stop'
$target = $env:RABI_CODEX_RESTART_TARGET | ConvertFrom-Json
$row = Get-CimInstance Win32_Process -Filter ('ProcessId=' + [uint32]$target.processId)
$session = [Diagnostics.Process]::GetCurrentProcess().SessionId
$sid = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
$package = Get-AppxPackage -Name OpenAI.Codex | Where-Object { $_.PackageFamilyName -eq 'OpenAI.Codex_2p2nqsd0c76g0' -and $_.SignatureKind -eq 'Store' -and $_.PackageFullName -eq $target.packageId } | Select-Object -First 1
if (!$row -or !$package -or $session -eq 0 -or $row.SessionId -ne $session -or $row.CreationDate.ToUniversalTime().ToString('o') -ne $target.started) { throw 'The confirmed Codex Desktop process changed.' }
$app = Join-Path $package.InstallLocation 'app'
$owner = Invoke-CimMethod -InputObject $row -MethodName GetOwnerSid
if ($owner.ReturnValue -ne 0 -or $owner.Sid -ne $sid -or $row.ExecutablePath -ne $target.desktop -or $row.ExecutablePath -notin (Join-Path $app 'ChatGPT.exe'),(Join-Path $app 'Codex.exe')) { throw 'The confirmed process is not this user''s Codex Desktop.' }
Add-Type -Namespace Rabi -Name CodexDesktopRestart -MemberDefinition @'
[System.Runtime.InteropServices.StructLayout(System.Runtime.InteropServices.LayoutKind.Sequential)]
public struct ProcessIdentity { public int id; public System.Runtime.InteropServices.ComTypes.FILETIME started; }
[System.Runtime.InteropServices.DllImport("rstrtmgr.dll", CharSet=System.Runtime.InteropServices.CharSet.Unicode)]
public static extern int RmStartSession(out uint handle, uint flags, System.Text.StringBuilder key);
[System.Runtime.InteropServices.DllImport("rstrtmgr.dll", CharSet=System.Runtime.InteropServices.CharSet.Unicode)]
public static extern int RmRegisterResources(uint handle, uint files, string[] paths, uint applications, ProcessIdentity[] identities, uint services, string[] names);
[System.Runtime.InteropServices.DllImport("rstrtmgr.dll")]
public static extern int RmShutdown(uint handle, uint flags, System.IntPtr callback);
[System.Runtime.InteropServices.DllImport("rstrtmgr.dll")]
public static extern int RmEndSession(uint handle);
'@
$proc = [Diagnostics.Process]::GetProcessById([int]$target.processId)
$verifiedTicks = $row.CreationDate.ToUniversalTime().ToFileTimeUtc()
$actualTicks = $proc.StartTime.ToUniversalTime().ToFileTimeUtc()
if ([Math]::Abs($verifiedTicks - $actualTicks) -gt 100) { throw 'The confirmed Codex Desktop process was replaced.' }
$identity = [Rabi.CodexDesktopRestart+ProcessIdentity]::new()
$identity.id = $proc.Id
$started = [Runtime.InteropServices.ComTypes.FILETIME]::new()
$started.dwLowDateTime = [BitConverter]::ToInt32([BitConverter]::GetBytes($actualTicks), 0)
$started.dwHighDateTime = [BitConverter]::ToInt32([BitConverter]::GetBytes($actualTicks), 4)
$identity.started = $started
[uint32]$handle = 0
$result = [Rabi.CodexDesktopRestart]::RmStartSession([ref]$handle, 0, [Text.StringBuilder]::new(33))
if ($result -ne 0) { throw ('Windows could not begin the Codex Desktop restart: ' + $result) }
try {
  $result = [Rabi.CodexDesktopRestart]::RmRegisterResources($handle, 0, $null, 1, [Rabi.CodexDesktopRestart+ProcessIdentity[]]@($identity), 0, $null)
  if ($result -ne 0) { throw ('Windows could not register the confirmed Codex process: ' + $result) }
  $result = [Rabi.CodexDesktopRestart]::RmShutdown($handle, 0, [IntPtr]::Zero)
  if ($result -ne 0 -or !$proc.WaitForExit(10000)) { throw ('Codex Desktop did not exit gracefully: ' + $result) }
  [Console]::Write('exited')
} finally { [void][Rabi.CodexDesktopRestart]::RmEndSession($handle) }
`;

/** Only call with the exact process approved by the repair guide. */
export async function closeConfirmedWindowsCodexDesktop(target: WindowsCodexDesktopTarget): Promise<void> {
  const { stdout } = await run(shell, ["-NoProfile", "-NonInteractive", "-Command", closeDesktop], {
    env: { ...process.env, RABI_CODEX_RESTART_TARGET: JSON.stringify(target) }, timeout: 46_000, windowsHide: true
  });
  if (stdout.trim() !== "exited") throw new Error("Windows did not confirm the original Codex Desktop exited.");
}

export function openWindowsCodexDesktop(target: WindowsCodexDesktopTarget, repair?: { launcher: string; launchId: string }): Promise<number> {
  const env = { ...process.env };
  delete env.CODEX_CLI_PATH;
  delete env.RABI_CODEX_REPAIR_LAUNCH_ID;
  if (repair) {
    env.CODEX_CLI_PATH = repair.launcher;
    env.RABI_CODEX_REPAIR_LAUNCH_ID = repair.launchId;
  }
  // The launch override belongs only to this process tree. The official app
  // and VS Code can still start independently through their normal shortcuts.
  const child = spawn(target.desktop, [], { env, cwd: path.dirname(target.desktop), detached: true, stdio: "ignore" });
  return new Promise((resolve, reject) => {
    child.once("error", reject);
    child.once("spawn", () => { child.unref(); resolve(child.pid!); });
  });
}
