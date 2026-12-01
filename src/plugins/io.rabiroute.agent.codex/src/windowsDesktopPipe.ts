import { spawn } from "node:child_process";
import { readdir } from "node:fs/promises";
import path from "node:path";
import { Duplex } from "node:stream";

// Verify the server on the connected pipe handle. A separate probe followed by
// net.connect(name) could select a different server after a router restart.
const relay = String.raw`
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
Add-Type -Namespace Rabi -Name PipeOwner -MemberDefinition @'
[System.Runtime.InteropServices.DllImport("kernel32.dll", SetLastError=true)]
public static extern bool GetNamedPipeServerProcessId(Microsoft.Win32.SafeHandles.SafePipeHandle pipe, out uint pid);
'@
$pipe = [IO.Pipes.NamedPipeClientStream]::new('.', $env:RABI_DESKTOP_PIPE_NAME, 'InOut', 'Asynchronous')
try {
  $pipe.Connect(1500)
  [uint32]$serverId = 0
  if (![Rabi.PipeOwner]::GetNamedPipeServerProcessId($pipe.SafePipeHandle, [ref]$serverId)) { throw 'Cannot identify Desktop IPC server' }
  $server = Get-Process -Id $serverId
  $root = Split-Path -Parent $server.Path
  $package = Split-Path -Parent $root
  $windowsApps = Join-Path $env:ProgramFiles 'WindowsApps'
  if ($server.SessionId -ne [Diagnostics.Process]::GetCurrentProcess().SessionId -or
      (Split-Path -Parent $package) -ne $windowsApps -or (Split-Path -Leaf $package) -notlike 'OpenAI.Codex_*__2p2nqsd0c76g0' -or (Split-Path -Leaf $root) -ne 'app' -or
      $server.Path -notin (Join-Path $root 'ChatGPT.exe'),(Join-Path $root 'Codex.exe')) {
    throw ("Desktop IPC server is {0} (PID {1}); expected Codex Desktop" -f $server.ProcessName,$serverId)
  }
  [Console]::Error.WriteLine('READY')
  $outgoing = [Console]::OpenStandardInput().CopyToAsync($pipe)
  $incoming = $pipe.CopyToAsync([Console]::OpenStandardOutput())
  [Threading.Tasks.Task]::WaitAny([Threading.Tasks.Task[]]@($incoming,$outgoing)) | Out-Null
} catch { [Console]::Error.WriteLine($_.Exception.Message); exit 1 }
finally { $pipe.Dispose() }
`;

export async function connectWindowsDesktopPipe(pipePath: string): Promise<Duplex> {
  const prefix = "\\\\.\\pipe\\";
  if (!pipePath.toLowerCase().startsWith(prefix) || !pipePath.slice(prefix.length) || pipePath.slice(prefix.length).includes("\\")) {
    throw new Error("Expected a local Windows Desktop named pipe.");
  }
  // A directory snapshot can rule out a missing pipe, but cannot authenticate one.
  // If enumeration is unavailable, let the existing handle verifier try directly.
  const pipeName = pipePath.slice(prefix.length).toLowerCase();
  const names = await readdir(prefix).catch(() => undefined);
  if (names && !names.some(name => name.toLowerCase() === pipeName)) {
    throw new Error("Codex Desktop IPC pipe is not present.");
  }
  const shell = path.join(process.env.SystemRoot || "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  const child = spawn(shell, ["-NoProfile", "-NonInteractive", "-Command", relay], {
    windowsHide: true, env: { ...process.env, RABI_DESKTOP_PIPE_NAME: pipePath.slice(prefix.length) }, stdio: "pipe"
  });
  try {
    await new Promise<void>((resolve, reject) => {
      let diagnostic = "";
      const timer = setTimeout(() => reject(new Error("Desktop IPC owner verification timed out.")), 12_000);
      child.once("error", error => { clearTimeout(timer); reject(error); });
      child.once("exit", () => { clearTimeout(timer); reject(new Error(diagnostic.trim() || "Desktop IPC owner unavailable.")); });
      child.stderr.setEncoding("utf8").on("data", (chunk: string) => {
        diagnostic = (diagnostic + chunk).slice(-2048);
        if (diagnostic.trim() === "READY") { clearTimeout(timer); resolve(); }
      });
    });
    const stream = Duplex.from({ readable: child.stdout, writable: child.stdin });
    stream.once("close", () => child.kill());
    child.once("exit", () => stream.destroy());
    return stream;
  } catch (error) {
    child.kill();
    throw error;
  }
}
