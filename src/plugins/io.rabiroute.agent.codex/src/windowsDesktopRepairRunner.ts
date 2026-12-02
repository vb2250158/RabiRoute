import { execFile, spawn } from "node:child_process";
import { once } from "node:events";
import { mkdir, rename, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { isDesktopAppServerCommand, startSharedDesktopAppServer } from "./windowsDesktopSharedAppServer.js";
import { relayDesktopStdio } from "./windowsDesktopStdioRelay.js";

const run = promisify(execFile);
const shell = path.join(process.env.SystemRoot ?? "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
const trace = (message: string) => {
  if (process.env.RABI_CODEX_REPAIR_TRACE === "1") process.stderr.write(`[RabiRoute Codex repair] ${message}\n`);
};
const ownerProbe = String.raw`
$ErrorActionPreference = 'Stop'
$self = [Diagnostics.Process]::GetCurrentProcess()
$sid = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
$launcher = Get-CimInstance Win32_Process -Filter ('ProcessId=' + $env:RABI_CODEX_LAUNCHER_PID)
$desktop = if ($launcher) { Get-CimInstance Win32_Process -Filter ('ProcessId=' + $launcher.ParentProcessId) }
$package = Get-AppxPackage -Name OpenAI.Codex | Where-Object { $_.PackageFamilyName -eq 'OpenAI.Codex_2p2nqsd0c76g0' -and $_.SignatureKind -eq 'Store' } | Select-Object -First 1
if (!$launcher -or !$desktop -or !$package -or $desktop.CreationDate -gt $launcher.CreationDate) { throw 'Codex Desktop launcher owner is unavailable.' }
$app = Join-Path $package.InstallLocation 'app'
if ($desktop.ExecutablePath -notin (Join-Path $app 'ChatGPT.exe'),(Join-Path $app 'Codex.exe') -or $desktop.SessionId -ne $self.SessionId -or $desktop.SessionId -eq 0) { throw 'The launcher does not belong to this Windows Codex Desktop session.' }
$owner = Invoke-CimMethod -InputObject $desktop -MethodName GetOwnerSid
if ($owner.ReturnValue -ne 0 -or $owner.Sid -ne $sid) { throw 'Codex Desktop launcher owner differs from this Windows user.' }
[pscustomobject]@{pid=$desktop.ProcessId; started=$desktop.CreationDate.ToUniversalTime().ToString('o'); package=$package.PackageFullName} | ConvertTo-Json -Compress
`;

async function verifyListener(port: number, processId: number): Promise<void> {
  const { stdout } = await run(shell, ["-NoProfile", "-NonInteractive", "-Command", String.raw`
$ErrorActionPreference = 'Stop'
$owners = @(Get-NetTCPConnection -LocalAddress 127.0.0.1 -LocalPort $env:RABI_CODEX_PORT -State Listen | Select-Object -ExpandProperty OwningProcess -Unique)
if ($owners.Count -ne 1 -or $owners[0] -ne [uint32]$env:RABI_CODEX_BACKEND_PID) { throw 'The loopback listener has a different owner.' }
[Console]::Write('verified')
`], { env: { ...process.env, RABI_CODEX_PORT: String(port), RABI_CODEX_BACKEND_PID: String(processId) }, windowsHide: true, timeout: 8_000 });
  if (stdout.trim() !== "verified") throw new Error("Codex App Server listener could not be verified.");
}

async function runOriginal(executable: string, args: string[]): Promise<number> {
  const child = spawn(executable, args, { stdio: "inherit", windowsHide: true, env: { ...process.env, CODEX_CLI_PATH: executable } });
  const [status] = await once(child, "exit");
  return typeof status === "number" ? status : 1;
}

async function runDesktopRepair(executable: string, args: string[]): Promise<number> {
  if (!path.isAbsolute(executable)) throw new Error("The original Codex executable path is missing.");
  const launchId = process.env.RABI_CODEX_REPAIR_LAUNCH_ID;
  delete process.env.RABI_CODEX_REPAIR_LAUNCH_ID;
  if (!isDesktopAppServerCommand(args)) return runOriginal(executable, args);

  let backend: Awaited<ReturnType<typeof startSharedDesktopAppServer>> | undefined;
  let socket: Awaited<ReturnType<Awaited<ReturnType<typeof startSharedDesktopAppServer>>["connect"]>>;
  let desktop: { pid: number; started: string; package: string };
  try {
    const { stdout } = await run(shell, ["-NoProfile", "-NonInteractive", "-Command", ownerProbe], {
      env: { ...process.env, RABI_CODEX_LAUNCHER_PID: String(process.ppid) }, windowsHide: true, timeout: 8_000
    });
    desktop = JSON.parse(stdout);
    trace("Verified the Desktop process owner.");
    const privateDirectory = path.join(path.dirname(fileURLToPath(import.meta.url)), "owners");
    await mkdir(privateDirectory, { recursive: true });
    backend = await startSharedDesktopAppServer({ executable, desktopArgs: args, cwd: process.cwd(),
      env: { ...process.env, CODEX_CLI_PATH: executable }, privateDirectory, verifyListener });
    socket = await backend.connect();
    trace("Authenticated to the verified App Server.");
  } catch (error) {
    // Nothing has consumed Desktop's input yet. Preserve ordinary operation
    // if this package cannot run the optional repaired App Server.
    await backend?.close().catch(() => {});
    trace(`Launcher startup failed. ${error instanceof Error ? error.message.split(/\r?\n/)[0] : "Unknown error"}`);
    return runOriginal(executable, args);
  }

  const owner = path.join(backend.credentialDirectory, "owner.json");
  const nextOwner = owner + ".tmp";
  let published = false;
  let initializeId: string | number | undefined;
  try {
    await relayDesktopStdio(socket, process.stdin, process.stdout, {
      desktop(line) {
        if (published) return;
        const message: { method?: string; id?: unknown } = JSON.parse(line);
        if (message.method !== "initialize" || (typeof message.id !== "string" && typeof message.id !== "number")) return;
        initializeId = message.id;
        trace("Received Desktop's initialization request.");
      },
      async server(line) {
        if (published || initializeId === undefined) return;
        const response: { id?: unknown; result?: unknown; error?: unknown } = JSON.parse(line);
        if (response.id !== initializeId) return;
        if (response.result === undefined || response.error !== undefined) {
          trace("App Server rejected Desktop initialization.");
          return;
        }
        const descriptor = { schemaVersion: 1, desktop, launchId, launcherPid: process.ppid, relayPid: process.pid, port: backend.port, backendPid: backend.pid };
        await writeFile(nextOwner, JSON.stringify(descriptor), { flag: "wx", mode: 0o600 });
        await rename(nextOwner, owner);
        published = true;
        trace("Published the initialized Desktop owner.");
      }
    });
    return 0;
  } finally {
    for (const file of [owner, nextOwner]) await unlink(file).catch(error => { if (error.code !== "ENOENT") throw error; });
    await backend.close();
  }
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  const [original, separator, ...args] = process.argv.slice(2);
  if (!original || separator !== "--") throw new Error("Invalid Codex Desktop repair launcher arguments.");
  process.exitCode = await runDesktopRepair(original, args);
}
