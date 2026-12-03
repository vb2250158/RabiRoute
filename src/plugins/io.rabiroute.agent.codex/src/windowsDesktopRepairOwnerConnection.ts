import { execFile } from "node:child_process";
import { once } from "node:events";
import { lstat, readFile, readdir } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { WebSocket } from "ws";

type RepairedDesktopOwner = {
  schemaVersion: 1;
  desktop: { pid: number; started: string; package: string };
  launchId?: string;
  launcherPid: number;
  relayPid: number;
  port: number;
  backendPid: number;
};

const run = promisify(execFile);
const shell = path.join(process.env.SystemRoot ?? "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
const verifyOwner = String.raw`
$ErrorActionPreference = 'Stop'
$expected = $env:RABI_CODEX_OWNER | ConvertFrom-Json
$filter = @($expected.desktop.pid, $expected.launcherPid, $expected.relayPid, $expected.backendPid) |
  ForEach-Object { 'ProcessId=' + [uint32]$_ }
$rows = @{}
Get-CimInstance Win32_Process -Filter ($filter -join ' OR ') |
  ForEach-Object { $rows[[uint32]$_.ProcessId] = $_ }
$desktop = $rows[[uint32]$expected.desktop.pid]
$launcher = $rows[[uint32]$expected.launcherPid]
$relay = $rows[[uint32]$expected.relayPid]
$backend = $rows[[uint32]$expected.backendPid]
$session = [Diagnostics.Process]::GetCurrentProcess().SessionId
$package = Get-AppxPackage -Name OpenAI.Codex | Where-Object { $_.PackageFamilyName -eq 'OpenAI.Codex_2p2nqsd0c76g0' -and $_.SignatureKind -eq 'Store' -and $_.PackageFullName -eq $expected.desktop.package } | Select-Object -First 1
if (!$desktop -or !$launcher -or !$relay -or !$backend -or !$package -or $session -eq 0) { throw 'The recorded Codex Desktop owner no longer exists.' }
$app = Join-Path $package.InstallLocation 'app'
if ($desktop.ExecutablePath -notin (Join-Path $app 'ChatGPT.exe'),(Join-Path $app 'Codex.exe') -or $desktop.CreationDate.ToUniversalTime().ToString('o') -ne $expected.desktop.started -or $desktop.SessionId -ne $session) { throw 'The registered Desktop process changed.' }
$sid = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
$owner = Invoke-CimMethod -InputObject $desktop -MethodName GetOwnerSid
if ($owner.ReturnValue -ne 0 -or $owner.Sid -ne $sid) { throw 'The Codex Desktop owner belongs to another user.' }
if ($launcher.ExecutablePath -ne $env:RABI_CODEX_LAUNCHER -or $launcher.ParentProcessId -ne $desktop.ProcessId -or $launcher.CreationDate -lt $desktop.CreationDate -or $launcher.SessionId -ne $session) { throw 'The verified repair launcher changed.' }
if ($relay.ExecutablePath -ne $env:RABI_CODEX_RELAY_RUNTIME -or $relay.ParentProcessId -ne $launcher.ProcessId -or $relay.CreationDate -lt $launcher.CreationDate -or $relay.SessionId -ne $session) { throw 'The verified Desktop relay changed.' }
if ($backend.ExecutablePath -ne $env:RABI_CODEX_BACKEND -or $backend.ParentProcessId -ne $relay.ProcessId -or $backend.CreationDate -lt $relay.CreationDate -or $backend.SessionId -ne $session) { throw 'The Desktop App Server process changed.' }
$netstat = Join-Path $env:SystemRoot 'System32\netstat.exe'
$listener = '^\s*TCP\s+127\.0\.0\.1:' + [uint16]$expected.port + '\s+0\.0\.0\.0:0\s+LISTENING\s+(\d+)\s*$'
$ports = @(& $netstat -ano -p TCP | ForEach-Object { if ($_ -match $listener) { [uint32]$Matches[1] } } | Select-Object -Unique)
if ($LASTEXITCODE -ne 0 -or $ports.Count -eq 0) {
  $ports = @(Get-NetTCPConnection -LocalAddress 127.0.0.1 -LocalPort $expected.port -State Listen | Select-Object -ExpandProperty OwningProcess -Unique)
}
if ($ports.Count -ne 1 -or $ports[0] -ne $backend.ProcessId) { throw 'The loopback listener does not belong to the Desktop App Server.' }
[Console]::Write('verified')
`;

function parseOwner(bytes: string): RepairedDesktopOwner {
  const owner = JSON.parse(bytes) as Partial<RepairedDesktopOwner>;
  if (owner.schemaVersion !== 1 || !owner.desktop || !/^OpenAI\.Codex_.*__2p2nqsd0c76g0$/.test(owner.desktop.package)
    || Number.isNaN(Date.parse(owner.desktop.started)) || ![owner.desktop.pid, owner.launcherPid, owner.relayPid, owner.backendPid, owner.port]
      .every(value => Number.isSafeInteger(value) && Number(value) > 0) || owner.port! > 65535) {
    throw new Error("Invalid repaired Codex Desktop owner record.");
  }
  return owner as RepairedDesktopOwner;
}

async function readRegularFile(file: string): Promise<string> {
  const info = await lstat(file);
  if (!info.isFile() || info.size > 4096) throw new Error("Invalid Codex Desktop repair state file.");
  return readFile(file, "utf8");
}

export type RepairedDesktopConnection = { owner: RepairedDesktopOwner; socket: WebSocket; isCurrent(): Promise<boolean> };

/** Connect only to a single live owner of this confirmed launcher directory. */
export async function connectRepairedCodexOwner(launchDirectory: string, launchId?: string): Promise<RepairedDesktopConnection | undefined> {
  if (process.platform !== "win32" || !path.isAbsolute(launchDirectory)) return undefined;
  const owners = path.join(launchDirectory, "owners");
  const readOwnerFolders = async () => (await readdir(owners, { withFileTypes: true }))
    .filter(entry => entry.isDirectory() && /^app-server-[a-zA-Z0-9]{6}$/.test(entry.name))
    .map(entry => entry.name).sort();
  const folders = await readOwnerFolders().catch(() => []);
  if (!folders.length) return undefined;
  const configFile = path.join(launchDirectory, "launcher.json");
  const configBytes = await readRegularFile(configFile);
  const config = JSON.parse(configBytes) as { runtime?: string; original?: string };
  if (!config.runtime || !config.original || !path.isAbsolute(config.runtime) || !path.isAbsolute(config.original)) {
    throw new Error("The confirmed Codex launcher configuration is invalid.");
  }
  const live = new Array<{ owner: RepairedDesktopOwner; token: string; verify: () => Promise<void>; isCurrent: () => Promise<boolean> }>();
  for (const entry of folders) {
    const directory = path.join(owners, entry);
    try {
      const ownerFile = path.join(directory, "owner.json");
      const tokenFile = path.join(directory, "token");
      const ownerBytes = await readRegularFile(ownerFile);
      const owner = parseOwner(ownerBytes);
      if (launchId !== undefined && owner.launchId !== launchId) continue;
      const token = await readRegularFile(tokenFile);
      if (!/^[a-zA-Z0-9_-]{43}$/.test(token)) continue;
      const verify = async () => {
        const { stdout } = await run(shell, ["-NoProfile", "-NonInteractive", "-Command", verifyOwner], {
          env: { ...process.env, RABI_CODEX_OWNER: JSON.stringify(owner), RABI_CODEX_LAUNCHER: path.join(launchDirectory, "codex.exe"),
            RABI_CODEX_RELAY_RUNTIME: config.runtime, RABI_CODEX_BACKEND: config.original }, timeout: 10_000, windowsHide: true
        });
        if (stdout.trim() !== "verified") throw new Error("Cannot verify repaired Codex Desktop process ownership.");
      };
      await verify();
      const isCurrent = async () => {
        const [currentFolders, currentConfig, currentOwner, currentToken] = await Promise.all([
          readOwnerFolders(), readRegularFile(configFile), readRegularFile(ownerFile), readRegularFile(tokenFile)
        ]);
        return currentFolders.join("\n") === folders.join("\n") && currentConfig === configBytes
          && currentOwner === ownerBytes && currentToken === token;
      };
      live.push({ owner, token, verify, isCurrent });
    } catch { /* An old or incomplete process record is never an owner candidate. */ }
  }
  if (live.length !== 1) return undefined;
  const { owner, token, verify, isCurrent } = live[0];
  const socket = new WebSocket(`ws://127.0.0.1:${owner.port}`, {
    headers: { Authorization: `Bearer ${token}` }, followRedirects: false, handshakeTimeout: 5_000
  });
  try {
    await once(socket, "open");
    await verify();
    if (!await isCurrent()) throw new Error("The verified Codex Desktop owner record changed during connection.");
    return { owner, socket, isCurrent };
  } catch (error) {
    socket.terminate();
    throw error;
  }
}
