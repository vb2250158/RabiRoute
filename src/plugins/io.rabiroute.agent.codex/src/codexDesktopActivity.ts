import { execFile } from "node:child_process";
import path from "node:path";
import { promisify } from "node:util";

const execute = promisify(execFile);

// Join the app-server to its original Desktop parent in the current Windows session.
// Codex Desktop can run its CLI from either package resources or its per-user binary cache.
const probe = String.raw`
$ErrorActionPreference = 'Stop'
$session = [Diagnostics.Process]::GetCurrentProcess().SessionId
$sid = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
$servers = @(Get-CimInstance Win32_Process -Filter "Name='codex.exe' AND SessionId=$session" | Where-Object {
  $_.CommandLine -match '(?:^|\s)app-server(?:\s|$)'
})
foreach ($server in $servers) {
  $parent = Get-CimInstance Win32_Process -Filter "ProcessId=$($server.ParentProcessId)"
  if (!$parent -or $parent.SessionId -ne $session -or $parent.Name -notin 'ChatGPT.exe','Codex.exe' -or $parent.CreationDate -gt $server.CreationDate) { continue }
  $owner = Invoke-CimMethod -InputObject $server -MethodName GetOwnerSid
  if ($owner.ReturnValue -ne 0 -or $owner.Sid -ne $sid) { continue }
  [pscustomobject]@{pid=$server.ProcessId; startedMs=([DateTimeOffset]$server.CreationDate).ToUnixTimeMilliseconds()} | ConvertTo-Json -Compress
}
`;

type DesktopOwner = { pid: number; startedMs: number };

export function createCodexDesktopActivityOwner() {
  let cached: DesktopOwner[] = [];
  let expiresAt = 0;
  let pending: Promise<DesktopOwner[]> | undefined;
  return async (): Promise<DesktopOwner[]> => {
    if (process.platform !== "win32") return [];
    if (Date.now() < expiresAt && cached.length && cached.every(owner => {
      try { return process.kill(owner.pid, 0); } catch { return false; }
    })) return cached;
    if (pending) return pending;
    const shell = path.join(process.env.SystemRoot || "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
    pending = execute(shell, ["-NoProfile", "-NonInteractive", "-Command", probe], { timeout: 8000, windowsHide: true })
      .then(({ stdout }) => {
        cached = stdout.trim().split(/\r?\n/).filter(Boolean).map(line => JSON.parse(line) as DesktopOwner);
        expiresAt = Date.now() + 60_000;
        return cached;
      }).finally(() => { pending = undefined; });
    return pending;
  };
}
