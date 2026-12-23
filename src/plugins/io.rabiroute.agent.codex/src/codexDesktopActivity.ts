import { execFile } from "node:child_process";
import path from "node:path";
import { readCodexRolloutActivity } from "./codexRolloutActivity.js";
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

export type ObservedCodexTurn = { turnId: string; observedAtMs: number };

/** Reconcile only formerly observed turns. A new Desktop process can exclude
 * older rows from the candidate query even when their final record exists. */
export async function confirmedCodexEnds(
  pending: ReadonlyMap<string, ObservedCodexTurn>,
  lookup: (ids: string[]) => { id: string; rolloutPath: string }[],
  activeSince: (id: string) => number | null,
  signal?: AbortSignal
): Promise<string[]> {
  if (!pending.size) return [];
  const ids = [...pending.keys()];
  const ended: string[] = [];
  for (let offset = 0; offset < ids.length; offset += 8) {
    signal?.throwIfAborted();
    let batch: ReturnType<typeof lookup>;
    try { batch = lookup(ids.slice(offset, offset + 8)); }
    catch { continue; } // No owner evidence from a locked or unavailable index.
    const matches = await Promise.all(batch.map(async ({ id, rolloutPath }) => {
      const turn = pending.get(id);
      if (!turn || !rolloutPath) return;
      const latest = await readCodexRolloutActivity(rolloutPath, { threadId: id, includeTurnId: true });
      if (latest.state !== "inactive" || latest.turnId !== turn.turnId ||
          latest.observedAtMs < turn.observedAtMs || (activeSince(id) ?? 0) >= latest.observedAtMs) return;
      return id;
    }));
    for (const id of matches) if (id) ended.push(id);
  }
  return ended;
}
