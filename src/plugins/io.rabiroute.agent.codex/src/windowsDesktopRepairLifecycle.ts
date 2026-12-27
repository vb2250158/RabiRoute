import { execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { createReadStream, watch } from "node:fs";
import { lstat, mkdtemp, readFile, rmdir, unlink } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";
import type { DesktopRepairTarget } from "./windowsDesktopRepairApproval.js";
import { connectRepairedCodexOwner } from "./windowsDesktopRepairOwnerConnection.js";
import { activeDesktopRepairDirectory } from "./windowsDesktopRepairState.js";

const run = promisify(execFile);
const shell = path.join(process.env.SystemRoot ?? "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");

export type WindowsCodexDesktopTarget = DesktopRepairTarget & { readonly relayPids?: readonly number[] };

const discoverDesktop = String.raw`
$ErrorActionPreference = 'Stop'
$session = [Diagnostics.Process]::GetCurrentProcess().SessionId
$sid = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
$packages = @(Get-AppxPackage -Name OpenAI.Codex | Where-Object { $_.PackageFamilyName -eq 'OpenAI.Codex_2p2nqsd0c76g0' -and $_.SignatureKind -eq 'Store' })
if (!$packages.Count -or $session -eq 0) { return }
if ($packages.Count -ne 1) { throw 'Cannot identify a unique Codex Desktop package.' }
$package = $packages[0]
$app = Join-Path $package.InstallLocation 'app'
$rows = @(Get-CimInstance Win32_Process -Filter "Name='ChatGPT.exe' OR Name='Codex.exe'")
$desktops = @($rows | Where-Object { $_.SessionId -eq $session -and $_.ExecutablePath -in (Join-Path $app 'ChatGPT.exe'),(Join-Path $app 'Codex.exe') })
$roots = @($desktops | Where-Object { $_.ParentProcessId -notin $desktops.ProcessId -and $_.CommandLine -notmatch '(?:^|\s)--type=' })
if ($roots.Count -gt 1) { [Console]::Write('multiple'); return }
if (!$roots.Count) { return }
$desktop = $roots[0]
$owner = Invoke-CimMethod -InputObject $desktop -MethodName GetOwnerSid
if ($owner.ReturnValue -ne 0 -or $owner.Sid -ne $sid) { return }
$repair = if ($env:RABI_CODEX_SWITCH_LAUNCHER) { $env:RABI_CODEX_SWITCH_LAUNCHER | ConvertFrom-Json }
$bin = Join-Path $env:LOCALAPPDATA 'OpenAI\Codex\bin'
$backends = @($rows | Where-Object {
  $_.SessionId -eq $session -and $_.ParentProcessId -in $desktops.ProcessId -and $_.CommandLine -match '\bapp-server\b' -and
  $_.ExecutablePath -and ((Split-Path -Parent (Split-Path -Parent $_.ExecutablePath)) -eq $bin -or
    $_.ExecutablePath -eq (Join-Path $app 'resources\codex.exe') -or $_.ExecutablePath -eq $repair.launcher)
})
if ($backends.Count -gt 1) { [Console]::Write('multiple'); return }
if (!$backends.Count) { return }
$parent = $desktops | Where-Object { $_.ProcessId -eq $backends[0].ParentProcessId }
if (!$parent -or $parent.CreationDate -lt $desktop.CreationDate -or $backends[0].CreationDate -lt $parent.CreationDate) { return }
$relayPids = @()
if ($repair -and $backends[0].ExecutablePath -eq $repair.launcher) {
  $launcher = $backends[0]
  $relays = @(Get-CimInstance Win32_Process -Filter ('ParentProcessId=' + $launcher.ProcessId) | Where-Object {
    $_.ExecutablePath -eq $repair.runtime -and $_.SessionId -eq $session -and $_.CreationDate -ge $launcher.CreationDate
  })
  if ($relays.Count -ne 1) { return }
  $relayPids = @($launcher.ProcessId, $relays[0].ProcessId)
  $backends = @($rows | Where-Object {
    $_.SessionId -eq $session -and $_.ParentProcessId -eq $relays[0].ProcessId -and $_.CreationDate -ge $relays[0].CreationDate -and
    $_.ExecutablePath -eq $repair.original -and $_.CommandLine -match '\bapp-server\b'
  })
  if ($backends.Count -ne 1) { return }
}
$backendOwner = Invoke-CimMethod -InputObject $backends[0] -MethodName GetOwnerSid
if ($backendOwner.ReturnValue -ne 0 -or $backendOwner.Sid -ne $sid) { return }
[pscustomobject]@{packageId=$package.PackageFullName; processId=$desktop.ProcessId; started=$desktop.CreationDate.ToUniversalTime().ToString('o'); desktop=$desktop.ExecutablePath; backendPid=$backends[0].ProcessId; backendStarted=$backends[0].CreationDate.ToUniversalTime().ToString('o'); original=$backends[0].ExecutablePath; bundled=(Join-Path $app 'resources\codex.exe'); needsRestart=$true; relayPids=$relayPids} | ConvertTo-Json -Compress
`;

async function sha256(file: string): Promise<string> {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(file, { highWaterMark: 2 * 1024 * 1024 })) hash.update(chunk);
  return hash.digest("hex");
}

export async function discoverWindowsCodexDesktopForRepair(): Promise<WindowsCodexDesktopTarget | undefined> {
  return discoverRunningDesktop();
}

/** An account switch may reuse an approved launcher. Repair installation only targets the original app. */
export async function discoverWindowsCodexDesktopForSwitch(): Promise<WindowsCodexDesktopTarget | undefined> {
  if (process.platform !== "win32") return undefined;
  const directory = await activeDesktopRepairDirectory();
  return discoverRunningDesktop(directory ? await readApprovedLauncher(directory) : undefined, 20_000);
}

// A full package and binary verification happens on discovery after restart.
// Re-check that very process before each continuation without hashing the app
// again for every task. A reused PID alone cannot satisfy this guard.
export async function sameDesktopBackend(owner: Pick<WindowsCodexDesktopTarget, "backendPid" | "backendStarted">,
  signal: AbortSignal): Promise<boolean> {
  if (process.platform !== "win32" || !Number.isSafeInteger(owner.backendPid) || owner.backendPid < 1) return false;
  const command = String.raw`
$ErrorActionPreference = 'Stop'
$row = Get-CimInstance Win32_Process -Filter ('ProcessId=' + [uint32]$env:RABI_CODEX_VERIFY_PID)
if ($row -and $row.SessionId -eq [Diagnostics.Process]::GetCurrentProcess().SessionId) {
  [Console]::Write($row.CreationDate.ToUniversalTime().ToString('o'))
}`;
  const { stdout } = await run(shell, ["-NoProfile", "-NonInteractive", "-Command", command], {
    env: { ...process.env, RABI_CODEX_VERIFY_PID: String(owner.backendPid) }, windowsHide: true, timeout: 4000, signal
  });
  return !!owner.backendStarted && stdout.trim() === owner.backendStarted;
}

async function discoverRunningDesktop(repair?: Awaited<ReturnType<typeof readApprovedLauncher>>, timeout = 10_000): Promise<WindowsCodexDesktopTarget | undefined> {
  if (process.platform !== "win32") return undefined;
  const { stdout } = await run(shell, ["-NoProfile", "-NonInteractive", "-Command", discoverDesktop], {
    env: { ...process.env, RABI_CODEX_SWITCH_LAUNCHER: repair && JSON.stringify(repair) }, timeout, windowsHide: true
  });
  if (stdout.trim() === "multiple") throw new Error("检测到多个运行中的 Codex 实例或后端，无法确定目标，已停止修复。");
  if (!stdout.trim()) return undefined;
  const { bundled, ...target } = JSON.parse(stdout) as Omit<WindowsCodexDesktopTarget, "backendDigest"> & { bundled: string };
  const [bundledHash, backendDigest] = await Promise.all([
    sha256(bundled), target.original === repair?.original ? repair.originalHash : sha256(target.original)
  ]);
  if (bundledHash !== backendDigest || (repair && repair.originalHash !== bundledHash)) return undefined;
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
$backend = Get-CimInstance Win32_Process -Filter ('ProcessId=' + [uint32]$target.backendPid)
if (!$backend -or $backend.SessionId -ne $session -or $backend.ExecutablePath -ne $target.original -or
    $backend.CreationDate.ToUniversalTime().ToString('o') -ne $target.backendStarted) { throw 'The confirmed Codex backend changed.' }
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
  if (!$proc.WaitForExit(10000)) { throw ('Codex Desktop did not exit gracefully: ' + $result) }
  [Console]::Write('exited')
} finally { [void][Rabi.CodexDesktopRestart]::RmEndSession($handle) }
`;

/** Only call for the exact Desktop process covered by the user's confirmation. */
export async function closeConfirmedWindowsCodexDesktop(target: WindowsCodexDesktopTarget): Promise<void> {
  const { stdout } = await run(shell, ["-NoProfile", "-NonInteractive", "-Command", closeDesktop], {
    env: { ...process.env, RABI_CODEX_RESTART_TARGET: JSON.stringify(target) }, timeout: 46_000, windowsHide: true
  });
  if (stdout.trim() !== "exited") throw new Error("Windows did not confirm the original Codex Desktop exited.");
}

const confirmStopped = String.raw`
$ErrorActionPreference = 'Stop'
$target = $env:RABI_CODEX_RESTART_TARGET | ConvertFrom-Json
$session = [Diagnostics.Process]::GetCurrentProcess().SessionId
$package = Get-AppxPackage -Name OpenAI.Codex | Where-Object { $_.PackageFullName -eq $target.packageId -and $_.SignatureKind -eq 'Store' }
if (!$package -or $session -eq 0) { return }
$app = Join-Path $package.InstallLocation 'app'
$executables = @((Join-Path $app 'ChatGPT.exe'), (Join-Path $app 'Codex.exe'))
$tracked = @($target.processId, $target.backendPid) + @($target.relayPids)
$until = [DateTime]::UtcNow.AddSeconds(6)
do {
  $pending = @(Get-Process -Id $tracked -ErrorAction SilentlyContinue)
  if (!$pending.Count) {
    $running = @(Get-CimInstance Win32_Process -Filter "SessionId=$session AND (Name='ChatGPT.exe' OR Name='Codex.exe')" |
      Where-Object { !$_.ExecutablePath -or $_.ExecutablePath -in $executables })
    if (!$running.Count) { [Console]::Write('stopped') }
    return
  }
  Start-Sleep -Milliseconds 200
} while ([DateTime]::UtcNow -lt $until)
`;

/** Confirm both sides of the original connection exited, and rule out a concurrent Desktop launch. */
export async function confirmWindowsCodexDesktopStopped(target: WindowsCodexDesktopTarget): Promise<boolean> {
  const { stdout } = await run(shell, ["-NoProfile", "-NonInteractive", "-Command", confirmStopped], {
    env: { ...process.env, RABI_CODEX_RESTART_TARGET: JSON.stringify(target) }, timeout: 18_000, windowsHide: true
  });
  return stdout.trim() === "stopped";
}

const verifyExplorer = String.raw`
$ErrorActionPreference = 'Stop'
$windows = (New-Object -ComObject Shell.Application).Windows()
$desktopWindow = 0
$desktop = $windows.FindWindowSW(0, 0, 8, [ref]$desktopWindow, 1)
if (!$desktop -or !$desktopWindow) { throw 'The interactive Windows desktop shell is unavailable.' }
Add-Type -Namespace Rabi -Name DesktopShell -MemberDefinition @'
[System.Runtime.InteropServices.DllImport("user32.dll")]
public static extern uint GetWindowThreadProcessId(System.IntPtr window, out uint processId);
'@
[uint32]$shellProcessId = 0
[void][Rabi.DesktopShell]::GetWindowThreadProcessId([IntPtr]$desktopWindow, [ref]$shellProcessId)
$shellProcess = Get-CimInstance Win32_Process -Filter ('ProcessId=' + $shellProcessId)
$session = [Diagnostics.Process]::GetCurrentProcess().SessionId
$sid = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
if (!$shellProcess -or $session -eq 0 -or $shellProcess.SessionId -ne $session -or $shellProcess.ExecutablePath -ne (Join-Path $env:WINDIR 'explorer.exe')) {
  throw 'The Windows desktop shell does not belong to this session.'
}
$owner = Invoke-CimMethod -InputObject $shellProcess -MethodName GetOwnerSid
if ($owner.ReturnValue -ne 0 -or $owner.Sid -ne $sid) { throw 'The Windows desktop shell belongs to another user.' }
`;

const openThroughExplorer = verifyExplorer + String.raw`
$desktop.Document.Application.ShellExecute(
  (Join-Path $PSHOME 'powershell.exe'),
  ('-NoProfile -NonInteractive -EncodedCommand ' + $env:RABI_CODEX_SHELL_LAUNCH),
  '', 'open', 0
)
[Console]::Write('dispatched')
`;

/** Start the repaired app from the user's own shell, so it keeps the process-only launcher settings. */
export async function openCodexRepairThroughExplorer(
  desktop: string, repair: { launcher: string; launchId: string; onlyIfStopped?: boolean }
): Promise<number> {
  const directory = await mkdtemp(path.join(os.tmpdir(), "rabi-codex-start-"));
  const receipt = path.join(directory, "result.json");
  const staged = path.join(directory, "result.tmp");
  const deadline = Date.now() + 30_000;
  const payload = Buffer.from(JSON.stringify({ desktop, ...repair, receipt, staged, deadline })).toString("base64");
  const script = `
$ErrorActionPreference = 'Stop'
$launch = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${payload}')) | ConvertFrom-Json
if ([DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds() -ge $launch.deadline -or
    ![IO.Directory]::Exists([IO.Path]::GetDirectoryName($launch.receipt))) { return }
try {
  if ($launch.onlyIfStopped) {
    $session = [Diagnostics.Process]::GetCurrentProcess().SessionId
    $running = Get-CimInstance Win32_Process -Filter "Name='ChatGPT.exe' OR Name='Codex.exe'" |
      Where-Object { $_.SessionId -eq $session -and $_.ExecutablePath -eq $launch.desktop } | Select-Object -First 1
    if ($running) { throw 'Codex Desktop started concurrently; use its existing owner.' }
  }
  $env:CODEX_CLI_PATH = $launch.launcher
  $env:RABI_CODEX_REPAIR_LAUNCH_ID = $launch.launchId
  $start = [Diagnostics.ProcessStartInfo]::new($launch.desktop)
  $start.WorkingDirectory = Split-Path -Parent $launch.desktop
  $start.UseShellExecute = $false
  $child = [Diagnostics.Process]::Start($start)
  $result = @{processId=$child.Id}
} catch {
  $result = @{error=$_.Exception.GetBaseException().Message}
}
[IO.File]::WriteAllText($launch.staged, ($result | ConvertTo-Json -Compress))
[IO.File]::Move($launch.staged, $launch.receipt)
`;
  const encoded = Buffer.from(script, "utf16le").toString("base64");
  try {
    const { stdout } = await run(shell, ["-NoProfile", "-NonInteractive", "-Command", openThroughExplorer], {
      env: { ...process.env, RABI_CODEX_SHELL_LAUNCH: encoded }, timeout: 22_000, windowsHide: true
    });
    if (stdout.trim() !== "dispatched") throw new Error("The Windows desktop shell did not accept the launch.");
    do {
      const result = await readFile(receipt, "utf8").catch(error => {
        if (error.code !== "ENOENT") throw error;
      });
      if (result) {
        const { processId, error } = JSON.parse(result) as { processId?: number; error?: string };
        if (!processId) throw new Error(`Could not start Codex Desktop from Explorer: ${error ?? "No process was created."}`);
        return processId;
      }
      await delay(200);
    } while (Date.now() < deadline);
    throw new Error("Explorer did not confirm that Codex Desktop started.");
  } finally {
    for (const file of [receipt, staged]) {
      await unlink(file).catch(error => { if (error.code !== "ENOENT") throw error; });
    }
    await rmdir(directory);
  }
}

// A switch always starts cold. Keep polling for the original activation instead of
// dispatching a second launch when Windows is slow to create its first window.
const switchWindowWaitSeconds = 24;
const recoverThroughExplorer = verifyExplorer + String.raw`
$package = Get-AppxPackage -Name OpenAI.Codex | Where-Object { $_.PackageFamilyName -eq 'OpenAI.Codex_2p2nqsd0c76g0' -and $_.SignatureKind -eq 'Store' } | Select-Object -First 1
if (!$package) { throw 'The Store installation of Codex Desktop is unavailable.' }
$app = Join-Path $package.InstallLocation 'app'
if ($env:RABI_CODEX_ONLY_IF_STOPPED -eq '1') {
  $running = Get-CimInstance Win32_Process -Filter "Name='ChatGPT.exe' OR Name='Codex.exe'" |
    Where-Object { $_.SessionId -eq $session -and $_.ExecutablePath -in (Join-Path $app 'ChatGPT.exe'),(Join-Path $app 'Codex.exe') } | Select-Object -First 1
  if ($running) { throw 'Codex Desktop started concurrently.' }
}
$desktop.Document.Application.ShellExecute(('shell:AppsFolder\' + $package.PackageFamilyName + '!App'), '', '', 'open', 1)
$waitSeconds = if ($env:RABI_CODEX_ONLY_IF_STOPPED -eq '1') { ${switchWindowWaitSeconds} } else { 8 }
$until = [DateTime]::UtcNow.AddSeconds($waitSeconds)
do {
  $visible = Get-Process -Name ChatGPT,Codex -ErrorAction SilentlyContinue | Where-Object {
    $_.SessionId -eq $session -and $_.MainWindowHandle -ne 0 -and $_.Path -in (Join-Path $app 'ChatGPT.exe'),(Join-Path $app 'Codex.exe')
  } | Select-Object -First 1
  if ($visible) { [Console]::Write('opened'); return }
  Start-Sleep -Milliseconds 250
} while ([DateTime]::UtcNow -lt $until)
throw 'Windows did not confirm that the Codex Desktop window reopened.'
`;

/** Use the normal Store activation to bring back the existing window or open a new one. */
export async function recoverWindowsCodexDesktop(signal?: AbortSignal, options?: { onlyIfStopped?: boolean }): Promise<void> {
  const { stdout } = await run(shell, ["-NoProfile", "-NonInteractive", "-Command", recoverThroughExplorer], {
    env: { ...process.env, RABI_CODEX_ONLY_IF_STOPPED: options?.onlyIfStopped ? "1" : undefined },
    timeout: (options?.onlyIfStopped ? switchWindowWaitSeconds : 8) * 1_000 + 10_000, windowsHide: true, signal
  });
  if (stdout.trim() !== "opened") throw new Error("Windows did not confirm that the Codex Desktop window reopened.");
}

const readConfiguredLaunchTarget = String.raw`
$ErrorActionPreference = 'Stop'
$session = [Diagnostics.Process]::GetCurrentProcess().SessionId
$package = Get-AppxPackage -Name OpenAI.Codex | Where-Object { $_.PackageFamilyName -eq 'OpenAI.Codex_2p2nqsd0c76g0' -and $_.SignatureKind -eq 'Store' } | Select-Object -First 1
if (!$package -or $session -eq 0) { throw 'The Codex Desktop Store installation is unavailable in this session.' }
$app = Join-Path $package.InstallLocation 'app'
$executables = @((Join-Path $app 'ChatGPT.exe'), (Join-Path $app 'Codex.exe'))
$desktop = $executables | Where-Object { Test-Path -LiteralPath $_ -PathType Leaf } | Select-Object -First 1
if (!$desktop) { throw 'Could not locate the Codex Desktop Store executable.' }
$running = @(Get-CimInstance Win32_Process -Filter "Name='ChatGPT.exe' OR Name='Codex.exe'" |
  Where-Object { $_.SessionId -eq $session -and $_.ExecutablePath -in $executables }).Count -gt 0
@{desktop=$desktop; running=$running; backend=(Join-Path $app 'resources\codex.exe')} | ConvertTo-Json -Compress
`;

/** Cold start using the already approved launcher; leave any running Desktop owner in place. */
export async function startConfiguredWindowsCodexDesktop(signal?: AbortSignal, options?: { onlyIfStopped?: boolean }): Promise<void> {
  const approvedDirectory = await activeDesktopRepairDirectory();
  if (!approvedDirectory) return recoverWindowsCodexDesktop(signal, options);
  const directory = approvedDirectory;
  const { stdout } = await run(shell, ["-NoProfile", "-NonInteractive", "-Command", readConfiguredLaunchTarget], {
    timeout: options?.onlyIfStopped ? 20_000 : 10_000, windowsHide: true, signal
  });
  const target = JSON.parse(stdout) as { desktop: string; running: boolean; backend: string };
  if (target.running && options?.onlyIfStopped) throw new Error("Codex Desktop started concurrently.");
  if (target.running) return recoverWindowsCodexDesktop(signal);
  const [{ launcher, originalHash }, installedHash] = await Promise.all([readApprovedLauncher(directory), sha256(target.backend)]);
  if (originalHash !== installedHash || !path.isAbsolute(target.desktop) || !path.isAbsolute(target.backend)) {
    throw new Error("The approved Codex Desktop launcher no longer matches the current application.");
  }
  await launchAndWaitForRepairedCodexDesktop(target.desktop, directory, { launcher, launchId: randomUUID(), onlyIfStopped: true }, signal);
}

async function readApprovedLauncher(directory: string) {
  const launcher = path.join(directory, "codex.exe");
  const [info, manifest, config] = await Promise.all([
    lstat(launcher), readFile(path.join(directory, "repair.json"), "utf8"), readFile(path.join(directory, "launcher.json"), "utf8")
  ]);
  const approved = JSON.parse(manifest) as { revision: string; launcher: string };
  const prepared = JSON.parse(config) as { original: string; runtime: string };
  if (!info.isFile() || approved.revision !== path.basename(directory).slice("repair-".length)
    || !path.isAbsolute(prepared.original) || !path.isAbsolute(prepared.runtime)) {
    throw new Error("The approved Codex Desktop launcher is unavailable for this installation.");
  }
  const [launcherHash, originalHash] = await Promise.all([sha256(launcher), sha256(prepared.original)]);
  if (launcherHash !== approved.launcher) {
    throw new Error("The approved Codex Desktop launcher no longer matches the current application.");
  }
  return { launcher, original: prepared.original, runtime: prepared.runtime, originalHash };
}

export async function launchAndWaitForRepairedCodexDesktop(
  desktop: string, directory: string, launch: Parameters<typeof openCodexRepairThroughExplorer>[1], signal?: AbortSignal
): Promise<void> {
  const lifetime = new AbortController();
  const deadline = AbortSignal.timeout(35_000);
  const waitSignal = AbortSignal.any([lifetime.signal, deadline, ...(signal ? [signal] : [])]);
  waitSignal.throwIfAborted();
  const connected = new Promise<void>((resolve, reject) => {
    let verifying = false, changed = false;
    const watcher = watch(directory, { recursive: true, persistent: false }, (_event, fileName) => {
      if (fileName && path.basename(fileName) !== "owner.json") return;
      changed = true;
      if (!verifying) void verify().catch(fail);
    });
    const onAbort = () => fail(waitSignal.reason);
    const cleanup = () => {
      watcher.close();
      waitSignal.removeEventListener("abort", onAbort);
    };
    const fail = (error: unknown) => { cleanup(); reject(error); };
    async function verify() {
      verifying = true;
      while (changed && !waitSignal.aborted) {
        changed = false;
        const connection = await connectRepairedCodexOwner(directory, launch.launchId);
        if (!connection) continue;
        connection.socket.close();
        cleanup();
        resolve();
        break;
      }
      verifying = false;
    }
    watcher.once("error", fail);
    waitSignal.addEventListener("abort", onAbort, { once: true });
  });
  try {
    // The watcher is installed before activation so a fast owner cannot be missed.
    await Promise.all([connected, openCodexRepairThroughExplorer(desktop, launch)]);
  } finally {
    lifetime.abort();
  }
}
