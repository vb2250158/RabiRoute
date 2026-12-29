import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { writeManifest } from "./create-windows-release-manifest.mjs";

const transaction = fileURLToPath(new URL("./Install-RabiRouteReleaseTransaction.ps1", import.meta.url));
const transactionContract = fs.readFileSync(transaction, "utf8");
const uninstallTransaction = fileURLToPath(new URL("./Uninstall-RabiRouteReleaseTransaction.ps1", import.meta.url));
const uninstallContract = fs.readFileSync(uninstallTransaction, "utf8");
const legacyTaskMigration = fileURLToPath(new URL("./Migrate-LegacyWearableHealthTask.ps1", import.meta.url));
const autostartConfigurator = fileURLToPath(new URL("./Configure-WindowsAutostart.ps1", import.meta.url));
const stopContract = fs.readFileSync(new URL("./Stop-RabiRouteHostFenced.ps1", import.meta.url), "utf8");
const installer = fs.readFileSync(new URL("../installer/RabiRoute.iss", import.meta.url), "utf8");
const build = fs.readFileSync(new URL("./build-windows-release.ps1", import.meta.url), "utf8");
const powershell = path.join(process.env.SystemRoot ?? "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");

// Windows PowerShell initializes its own module roots, independent of parent key casing.
function windowsPowerShellEnvironment(overrides = {}) {
  const env = { ...process.env, ...overrides };
  for (const key of Object.keys(env)) if (key.toLowerCase() === "psmodulepath") delete env[key];
  return env;
}


// This watchdog covers sequential PowerShell launches and rollback. A single
// production directory move may legitimately wait 30 seconds; this is not a
// product latency limit.
const transactionWatchdogMs = 180_000;

function requireFixtureProcessExit(fixture, result, operation) {
  if (result.error || result.signal || result.status === null) {
    fixture.unconfirmedProcess = {
      operation, fixtureRoot: fixture.root, pid: result.pid ?? null,
      status: result.status, signal: result.signal ?? null,
      error: result.error ? {
        name: result.error.name, code: result.error.code, message: result.error.message,
      } : null,
      stdout: result.stdout ?? "", stderr: result.stderr ?? "",
    };
    throw new Error(
      `${operation} did not confirm process exit; fixture retained.\n${JSON.stringify(fixture.unconfirmedProcess, null, 2)}`,
      { cause: result.error },
    );
  }
  return result;
}

function cleanupFixture(fixture, processOwner) {
  if (fixture.unconfirmedProcess || (processOwner && processOwner.exitCode === null && processOwner.signalCode === null)) {
    const pid = fixture.unconfirmedProcess?.pid ?? processOwner?.pid ?? "unknown";
    console.error(`Fixture retained while process exit is unconfirmed (PID=${pid}): ${fixture.root}`);
    return;
  }
  fs.rmSync(fixture.root, { recursive: true, force: true });
}

test("component extraction rejects a nested junction before writing the next archive", { skip: process.platform !== "win32" }, () => {
  const fixture = { root: fs.mkdtempSync(path.join(os.tmpdir(), "rabiroute-scan-")) };
  const target = path.join(fixture.root, "outside");
  const candidate = path.join(fixture.root, "candidate");
  const parent = path.join(candidate, "plugins", "sample");
  const link = path.join(parent, "web");
  try {
    fs.mkdirSync(parent, { recursive: true });
    fs.mkdirSync(target);
    fs.writeFileSync(path.join(parent, "entry.js"), "export {}");
    fs.symlinkSync(target, link, "junction");
    const child = spawnSync(powershell, ["-NoProfile", "-NonInteractive", "-Command", String.raw`
$ErrorActionPreference = "Stop"
$errors = $null
$ast = [System.Management.Automation.Language.Parser]::ParseFile($env:RABI_INSTALL_TEST, [ref]$null, [ref]$errors)
if ($errors.Count) { throw "Unable to parse installer" }
foreach ($name in @("Assert-NoReparse","Expand-ReleaseArchive")) {
    $def = $ast.Find({param($n) $n -is [System.Management.Automation.Language.FunctionDefinitionAst] -and $n.Name -eq $name}, $true)
    . ([scriptblock]::Create($def.Extent.Text))
}
Assert-NoReparse $env:RABI_EMPTY_TEST
try {
    Expand-ReleaseArchive -LiteralPath "never-open-this.zip" -DestinationPath $env:RABI_CANDIDATE_TEST
    throw "Accepted a junction"
} catch {
    if ($_.Exception.Message -notlike "Candidate contains a reparse point:*web") { throw }
    Write-Output "junction rejected"
}
`], { encoding: "utf8", windowsHide: true, timeout: transactionWatchdogMs,
      env: windowsPowerShellEnvironment({ RABI_INSTALL_TEST: transaction, RABI_EMPTY_TEST: target, RABI_CANDIDATE_TEST: candidate }) });
    requireFixtureProcessExit(fixture, child, "Nested junction check");
    assert.equal(child.status, 0, child.stderr || child.stdout);
    assert.equal(child.stdout.trim(), "junction rejected");
    assert.deepEqual(fs.readdirSync(target), []);
  } finally {
    if (!fixture.unconfirmedProcess && fs.lstatSync(link, { throwIfNoEntry: false })?.isSymbolicLink()) fs.unlinkSync(link);
    cleanupFixture(fixture);
  }
});

test("release replacement retries a held Windows file and preserves both files if the lock persists", { skip: process.platform !== "win32" }, () => {
  const fixture = { root: fs.mkdtempSync(path.join(os.tmpdir(), "rabiroute-replace-lock-")) };
  const script = String.raw`
$ErrorActionPreference = 'Stop'
$errors = $null
$ast = [System.Management.Automation.Language.Parser]::ParseFile($env:RABI_RELEASE_TEST_INSTALLER, [ref]$null, [ref]$errors)
if ($errors.Count) { throw 'The Windows installer failed to parse' }
$definition = $ast.Find({
    param($node)
    $node -is [System.Management.Automation.Language.FunctionDefinitionAst] -and $node.Name -eq 'Replace-ReleaseFile'
}, $true)
if (-not $definition) { throw 'The installer does not expose its atomic replacement helper' }
. ([scriptblock]::Create($definition.Extent.Text))
$source = Join-Path $env:RABI_RELEASE_TEST_ROOT 'journal.new'
$destination = Join-Path $env:RABI_RELEASE_TEST_ROOT 'journal.json'
[IO.File]::WriteAllText($source, 'next')
[IO.File]::WriteAllText($destination, 'original')
$lock = [IO.File]::Open($destination, 'Open', 'Read', 'Read')
$waits = 0
$releaseOnRetry = $false
function Start-Sleep([int]$Milliseconds) {
    if ($Milliseconds -ne 250) { throw 'Unexpected replacement retry interval' }
    $script:waits++
    if ($script:releaseOnRetry) { $script:lock.Dispose() }
}
try {
    $blocked = $false
    try { Replace-ReleaseFile $source $destination } catch { $blocked = $true }
    if (-not $blocked -or $waits -ne 12) { throw 'A persistent sharing lock did not use bounded retries' }
    if ([IO.File]::ReadAllText($destination) -cne 'original' -or [IO.File]::ReadAllText($source) -cne 'next') {
        throw 'A blocked replacement moved or changed a journal file'
    }
    $waits = 0
    $releaseOnRetry = $true
    Replace-ReleaseFile $source $destination
    if ($waits -ne 1 -or [IO.File]::Exists($source) -or [IO.File]::ReadAllText($destination) -cne 'next') {
        throw 'Retry did not atomically publish the original staged bytes'
    }
} finally { $lock.Dispose() }
Write-Output 'replaced'
`;
  try {
    const result = requireFixtureProcessExit(fixture, spawnSync(powershell, [
      "-NoProfile", "-NonInteractive", "-EncodedCommand", Buffer.from(script, "utf16le").toString("base64"),
    ], {
      encoding: "utf8", timeout: 20_000,
      env: windowsPowerShellEnvironment({ RABI_RELEASE_TEST_INSTALLER: transaction, RABI_RELEASE_TEST_ROOT: fixture.root }),
    }), "Atomic replacement fixture");
    assert.equal(result.status, 0, result.stderr || result.stdout);
    assert.equal(result.stdout.trim(), "replaced");
  } finally {
    cleanupFixture(fixture);
  }
});

function runQuitFenceResolver(status) {
  const start = stopContract.indexOf("function Resolve-HostQuitFence");
  const end = stopContract.indexOf("function Invoke-HostJson", start);
  assert.ok(start >= 0 && end > start, "Stop helper must expose one pure quit-fence resolver");
  const resolver = stopContract.slice(start, end);
  const script = `${resolver}\n` +
    `$status = @'\n${JSON.stringify(status)}\n'@ | ConvertFrom-Json\n` +
    "try { Resolve-HostQuitFence $status | ConvertTo-Json -Compress } " +
    "catch { [Console]::Error.WriteLine($_.Exception.Message); exit 7 }\n";
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "rabiroute-stop-fence-"));
  const probe = path.join(root, "probe.ps1");
  fs.writeFileSync(probe, script, "utf8");
  try {
    return spawnSync(powershell, ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", probe], {
      encoding: "utf8",
      env: windowsPowerShellEnvironment(),
    });
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

test("fenced stop selects the state-owned generation and fails closed on incomplete or transitional status", { skip: process.platform !== "win32" }, () => {
  for (const [state, applicationGenerationId] of [["healthy", "healthy-a"], ["degraded", "degraded-a"], ["faulted", "faulted-a"]]) {
    const result = runQuitFenceResolver({ state, applicationGenerationId, controlFenceGenerationId: "control-b" });
    assert.equal(result.status, 0, result.stderr || result.stdout);
    assert.deepEqual(JSON.parse(result.stdout), { generationId: applicationGenerationId, source: "applicationGenerationId" });
  }

  const faulted = runQuitFenceResolver({ state: "faulted", applicationGenerationId: null, controlFenceGenerationId: "faulted-control" });
  assert.equal(faulted.status, 0, faulted.stderr || faulted.stdout);
  assert.deepEqual(JSON.parse(faulted.stdout), { generationId: "faulted-control", source: "controlFenceGenerationId" });

  for (const [status, expected] of [
    [{ state: "healthy", applicationGenerationId: null, controlFenceGenerationId: "must-not-fallback" }, /omitted applicationGenerationId/],
    [{ state: "faulted", applicationGenerationId: null, controlFenceGenerationId: null }, /omitted controlFenceGenerationId/],
    [{ state: "starting", applicationGenerationId: "starting-a", controlFenceGenerationId: "control-a" }, /Unsupported Host state/],
  ]) {
    const result = runQuitFenceResolver(status);
    assert.equal(result.status, 7);
    assert.match(result.stderr, expected);
  }
});

function makeFixture(scenario = "success", packageVersion = "9.9.9", installName = "install", extraFiles = []) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "rabiroute-release-transaction-"));
  const install = path.join(root, installName);
  const distribution = path.join(root, "distribution");
  const version = path.join(distribution, "version-build");
  fs.mkdirSync(version, { recursive: true });
  for (const relative of [
    "RabiRouteHost.Core.dll", "node.exe", "dist/manager.js", "ribiwebgui/dist/index.html",
    "desktop-runtime/main.py", "desktop-runtime/python/python.exe",
    ...extraFiles,
  ]) {
    const destination = path.join(version, ...relative.split("/"));
    fs.mkdirSync(path.dirname(destination), { recursive: true });
    fs.writeFileSync(destination, `candidate:${relative}`);
  }
  const manifest = writeManifest(version, packageVersion);
  const immutable = path.join(distribution, "versions", manifest.releaseId);
  fs.mkdirSync(path.dirname(immutable), { recursive: true });
  fs.renameSync(version, immutable);
  fs.writeFileSync(path.join(distribution, "RabiRouteHost.exe"), "candidate-bootstrap");
  fs.writeFileSync(path.join(distribution, "current.json"), `${JSON.stringify({
    schemaVersion: 1, appId: "io.rabiroute.windows", releaseId: manifest.releaseId,
    versionPath: `versions/${manifest.releaseId}`, payloadSha256: manifest.payloadSha256,
  })}\n`);
  if (scenario === "bad-core") fs.appendFileSync(path.join(immutable, "RabiRouteHost.Core.dll"), "tampered");
  if (scenario === "missing-node") fs.rmSync(path.join(immutable, "node.exe"));
  if (scenario === "extra-root") fs.writeFileSync(path.join(distribution, "foreign.exe"), "not manifest owned");
  if (scenario === "forged-identity") {
    const forged = "f".repeat(64);
    const manifestPath = path.join(immutable, "release-manifest.json");
    const editedManifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
    editedManifest.payloadSha256 = forged;
    fs.writeFileSync(manifestPath, `${JSON.stringify(editedManifest)}\n`);
    const pointerPath = path.join(distribution, "current.json");
    const editedPointer = JSON.parse(fs.readFileSync(pointerPath, "utf8"));
    editedPointer.payloadSha256 = forged;
    fs.writeFileSync(pointerPath, `${JSON.stringify(editedPointer)}\n`);
  }
  fs.mkdirSync(install, { recursive: true });
  fs.writeFileSync(path.join(install, "RabiRouteHost.exe"), "old-bootstrap");
  const previousReleaseId = "8.8.8-existing";
  const previousPointer = `${JSON.stringify({
    schemaVersion: 1, appId: "io.rabiroute.windows", releaseId: previousReleaseId,
    versionPath: `versions/${previousReleaseId}`, payloadSha256: "previous-payload",
  })}\n`;
  fs.writeFileSync(path.join(install, "current.json"), previousPointer);
  const currentSid = "S-1-5-21-1000";
  const runner = "Z:\\DigitalLife\\RabiRoute\\examples\\android-rabi-link-probe\\scripts\\Start-RabiLinkWearableCompanion.ps1";
  const taskStore = path.join(root, "task-store.json");
  const appData = path.join(root, "appdata");
  fs.mkdirSync(appData, { recursive: true });
  const legacyTaskRecord = {
    taskName: "RabiLinkWearableHealthCompanion", taskPath: "\\",
    principal: { userId: currentSid, logonType: "InteractiveToken", runLevel: "Limited" },
    triggers: [{ type: "Logon", userId: currentSid }],
    actions: [{
      execute: "C:\\Program Files\\PowerShell\\7\\pwsh.exe",
      arguments: `-NoLogo -NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File "${runner}" -ManagerUrl "http://127.0.0.1:8790" -RoleId "YeYu"`,
      workingDirectory: path.win32.dirname(runner),
    }],
    description: "RabiLink 小米手表/手环健康 ADB Companion；配置真源在手机端。",
    state: "Running", xml: "<Task version=\"1.4\"><RegistrationInfo><Description>RabiLink legacy</Description></RegistrationInfo></Task>",
  };
  fs.writeFileSync(taskStore, `${JSON.stringify({ schemaVersion: 1, currentSid, tasks: [legacyTaskRecord] })}\n`);
  const helper = path.join(root, "helper.ps1");
  fs.writeFileSync(helper, "param([Parameter(ValueFromRemainingArguments=$true)]$Rest)\nexit 0\n");
  const zip = path.join(root, "portable.zip");
  const zipped = spawnSync(powershell, ["-NoProfile", "-NonInteractive", "-Command", "Compress-Archive -Path (Join-Path $env:RABIROUTE_TEST_DISTRIBUTION '*') -DestinationPath $env:RABIROUTE_TEST_ZIP -Force"], {
    encoding: "utf8",
    env: windowsPowerShellEnvironment({ RABIROUTE_TEST_DISTRIBUTION: distribution, RABIROUTE_TEST_ZIP: zip }),
  });
  requireFixtureProcessExit({ root }, zipped, "ZIP fixture preparation");
  assert.equal(zipped.status, 0, zipped.stderr || zipped.stdout);
  return {
    root, install, zip, helper, taskStore, appData, legacyTaskRecord,
    releaseId: manifest.releaseId, previousReleaseId, previousPointer,
  };
}

function run(fixture, fault = "", {
  autostartScript = fixture.helper,
  autostartEnabled = "false",
  preserveAutostart = false,
  reuseVerified = false,
  recoverOnly = false,
  extraEnv = {},
} = {}) {
  const args = ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", transaction,
    "-InstallRoot", fixture.install, "-PortableZip", fixture.zip, "-ExpectedReleaseId", fixture.releaseId,
    "-StopHostScript", fixture.helper, "-LegacyMigrationScript", fixture.helper,
    "-LegacyTaskMigrationScript", legacyTaskMigration, "-TestLegacyTaskStorePath", fixture.taskStore,
    "-AutostartScript", autostartScript, "-AutostartEnabled", autostartEnabled, "-TestSelfTestScript", fixture.helper];
  if (fault) args.push("-FaultPoint", fault);
  if (preserveAutostart) args.push("-PreserveAutostart");
  if (reuseVerified) args.push("-ReuseVerifiedRelease");
  if (recoverOnly) args.push("-RecoverOnly");
  return requireFixtureProcessExit(fixture, spawnSync(powershell, args, {
    encoding: "utf8",
    env: windowsPowerShellEnvironment({
      APPDATA: fixture.appData,
      RABIROUTE_INSTALL_TRANSACTION_TEST_MODE: "1",
      ...extraEnv,
    }),
    timeout: transactionWatchdogMs,
  }), "Install transaction");
}

test("recovery-only uses ownership checks and never starts another install", { skip: process.platform !== "win32" }, () => {
  const fixture = makeFixture();
  try {
    const pointer = fs.readFileSync(path.join(fixture.install, "current.json"));
    const fresh = run(fixture, "", { recoverOnly: true });
    assert.equal(fresh.status, 0, fresh.stderr || fresh.stdout);
    assert.equal(JSON.parse(fresh.stdout.trim().split(/\r?\n/).at(-1)).state, "recovered");
    assert.deepEqual(fs.readFileSync(path.join(fixture.install, "current.json")), pointer);
    const failed = run(fixture, "after-stage");
    assert.notEqual(failed.status, 0);
    assert.ok(fs.existsSync(path.join(fixture.install, ".rabiroute-install-transaction.json")));
    const recovered = run(fixture, "", { recoverOnly: true });
    assert.equal(recovered.status, 0, recovered.stderr || recovered.stdout);
    assert.deepEqual(fs.readFileSync(path.join(fixture.install, "current.json")), pointer);
    assert.ok(!fs.existsSync(path.join(fixture.install, ".rabiroute-install-transaction.json")));
    assert.ok(!fs.existsSync(path.join(fixture.install, "versions", fixture.releaseId)));
  } finally { cleanupFixture(fixture); }
});

function autostartRestoreFailureWrapper(fixture) {
  const wrapper = path.join(fixture.root, "autostart-restore-failure.ps1");
  fs.writeFileSync(wrapper, `param(
  [string]$InstallRoot,
  [string]$Enabled,
  [switch]$PreflightOnly,
  [switch]$RestoreSnapshot,
  [string]$SnapshotRoot
)
if ($RestoreSnapshot) {
  if ($env:RABIROUTE_TEST_CORRUPT_CURRENT -eq '1') {
    [IO.File]::WriteAllText((Join-Path $InstallRoot 'current.json'), '{"schemaVersion":1,"appId":"io.rabiroute.windows","releaseId":"wrong-release"}')
  }
  exit 87
}
$arguments = @('-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-File',$env:RABIROUTE_TEST_REAL_AUTOSTART,'-InstallRoot',$InstallRoot,'-Enabled',$Enabled)
if ($PreflightOnly) { $arguments += '-PreflightOnly' }
if ($SnapshotRoot) { $arguments += @('-SnapshotRoot',$SnapshotRoot) }
& powershell.exe @arguments
exit $LASTEXITCODE
`);
  return wrapper;
}

function configureAutostart(fixture, enabled) {
  return requireFixtureProcessExit(fixture, spawnSync(powershell, [
    "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", autostartConfigurator,
    "-InstallRoot", fixture.install, "-Enabled", enabled,
  ], { encoding: "utf8", env: windowsPowerShellEnvironment({ APPDATA: fixture.appData }), timeout: 30_000 }), "Configure fixture autostart");
}

function createShortcut(fixture, shortcutPath, targetPath) {
  const script = [
    "$shell = New-Object -ComObject WScript.Shell",
    "$shortcut = $shell.CreateShortcut($env:RABIROUTE_TEST_SHORTCUT)",
    "$shortcut.TargetPath = $env:RABIROUTE_TEST_TARGET",
    "$shortcut.Arguments = ''",
    "$shortcut.WorkingDirectory = $env:RABIROUTE_TEST_INSTALL",
    "$shortcut.Save()",
  ].join("; ");
  return requireFixtureProcessExit(fixture, spawnSync(powershell, ["-NoProfile", "-NonInteractive", "-Command", script], {
    encoding: "utf8",
    env: windowsPowerShellEnvironment({
      RABIROUTE_TEST_SHORTCUT: shortcutPath,
      RABIROUTE_TEST_TARGET: targetPath,
      RABIROUTE_TEST_INSTALL: fixture.install,
    }),
  }), "Create fixture shortcut");
}

function runUninstall(fixture, preflight = true, { failDeleteAt = 0, failStage = "", stopScript = fixture.helper } = {}) {
  const args = ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", uninstallTransaction,
    "-InstallRoot", fixture.install, "-StopHostScript", stopScript,
    "-LegacyTaskMigrationScript", legacyTaskMigration, "-AutostartScript", autostartConfigurator,
    "-TestLegacyTaskStorePath", fixture.taskStore];
  if (preflight) args.push("-PreflightOnly");
  if (failDeleteAt) args.push("-TestFailDeleteAt", String(failDeleteAt));
  if (failStage) args.push("-TestFailStage", failStage);
  return requireFixtureProcessExit(fixture, spawnSync(powershell, args, {
    encoding: "utf8",
    env: windowsPowerShellEnvironment({ APPDATA: fixture.appData, RABIROUTE_INSTALL_TRANSACTION_TEST_MODE: "1" }),
    timeout: transactionWatchdogMs,
  }), "Uninstall transaction");
}

function seedRecoveryBackups(fixture, transactionRoot) {
  fs.mkdirSync(path.join(transactionRoot, "backup"), { recursive: true });
  for (const name of ["current.json", "RabiRouteHost.exe"]) {
    fs.copyFileSync(path.join(fixture.install, name), path.join(transactionRoot, "backup", name));
  }
}

function snapshotTree(root) {
  const entries = {};
  function visit(directory) {
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
      const file = path.join(directory, entry.name);
      const relative = path.relative(root, file);
      const stat = fs.statSync(file);
      entries[relative] = entry.isDirectory() ? { directory: true } : {
        bytes: fs.readFileSync(file).toString("base64"), mtimeMs: stat.mtimeMs,
      };
      if (entry.isDirectory()) visit(file);
    }
  }
  visit(root);
  return entries;
}

function readLegacyTasks(fixture) {
  return JSON.parse(fs.readFileSync(fixture.taskStore, "utf8")).tasks;
}

function seedLegacyFlatEntries(fixture) {
  const retired = [
    "RabiRoute-Desktop.exe", "RabiRoute-Tray.exe", "RabiRoute-Tray.new.exe",
    "Start-RabiRoute-Tray.bat", "Start-RabiRoute-Health-Watchdog.bat", "Start-RabiRoute-MessageAdapter-Watchdog.bat",
    "scripts/Install-RabiRoute-HealthWatchdogTask.ps1", "scripts/watch-message-adapters.ps1",
    "scripts/watch-rabiroute-desktop-lifecycle.ps1", "scripts/watch-rabiroute-health-hidden.vbs", "scripts/watch-rabiroute-health.ps1",
  ];
  for (const relative of retired) {
    const destination = path.join(fixture.install, ...relative.split("/"));
    fs.mkdirSync(path.dirname(destination), { recursive: true });
    fs.writeFileSync(destination, `legacy:${relative}`);
  }
  fs.writeFileSync(path.join(fixture.install, "RabiRoute-Desktop.exe.backup"), "foreign suffix");
  fs.writeFileSync(path.join(fixture.install, "node.exe"), "legacy root node");
  fs.writeFileSync(path.join(fixture.install, "package.json"), '{"name":"rabiroute"}\n');
  fs.mkdirSync(path.join(fixture.install, "dist"), { recursive: true });
  fs.writeFileSync(path.join(fixture.install, "dist", "manager.js"), "legacy manager");
  return retired;
}

for (const scenario of ["bad-core", "missing-node", "extra-root", "forged-identity"]) {
  test(`transaction rejects ${scenario} before replacing the installed bootstrap`, { skip: process.platform !== "win32" }, () => {
    const fixture = makeFixture(scenario);
    try {
      const result = run(fixture);
      assert.notEqual(result.status, 0);
      assert.equal(fs.readFileSync(path.join(fixture.install, "RabiRouteHost.exe"), "utf8"), "old-bootstrap");
      assert.equal(fs.readFileSync(path.join(fixture.install, "current.json"), "utf8"), fixture.previousPointer);
      assert.equal(readLegacyTasks(fixture).length, 1);
      assert.equal(readLegacyTasks(fixture)[0].state, "Running");
    } finally { cleanupFixture(fixture); }
  });
}

for (const fault of ["after-stage", "after-legacy-task-remove", "after-bootstrap", "after-pointer"]) test(`transaction preserves the old version and legacy task across ${fault}`, { skip: process.platform !== "win32" }, () => {
  const fixture = makeFixture();
  try {
    const result = run(fixture, fault);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, new RegExp(`Injected fault ${fault}`));
    assert.equal(fs.readFileSync(path.join(fixture.install, "RabiRouteHost.exe"), "utf8"), "old-bootstrap");
    assert.equal(fs.readFileSync(path.join(fixture.install, "current.json"), "utf8"), fixture.previousPointer);
    assert.equal(readLegacyTasks(fixture).length, 1);
    assert.equal(readLegacyTasks(fixture)[0].state, "Running");
  } finally { cleanupFixture(fixture); }
});

test("post-autostart install failure restores the prior settings and owned Startup link", { skip: process.platform !== "win32" }, () => {
  const fixture = makeFixture();
  const settingsPath = path.join(fixture.install, "data", "desktop", "settings.json");
  const startupPath = path.join(fixture.appData, "Microsoft", "Windows", "Start Menu", "Programs", "Startup", "RabiRoute.lnk");
  try {
    const seeded = configureAutostart(fixture, "true");
    assert.equal(seeded.status, 0, seeded.stderr || seeded.stdout);
    const settingsBefore = fs.readFileSync(settingsPath);
    const startupBefore = fs.readFileSync(startupPath);

    const failed = run(fixture, "after-autostart", { autostartScript: autostartConfigurator, autostartEnabled: "false" });
    assert.notEqual(failed.status, 0);
    assert.match(failed.stderr, /Injected fault after-autostart/);
    assert.deepEqual(fs.readFileSync(settingsPath), settingsBefore);
    assert.deepEqual(fs.readFileSync(startupPath), startupBefore);
  } finally { cleanupFixture(fixture); }
});

test("upgrade preserves exact settings and owned Startup link across commit and rollback", { skip: process.platform !== "win32" }, () => {
  for (const fault of ["after-autostart", ""]) {
    const fixture = makeFixture();
    try {
      const seeded = configureAutostart(fixture, "true");
      assert.equal(seeded.status, 0, seeded.stderr || seeded.stdout);
      const settings = path.join(fixture.install, "data", "desktop", "settings.json");
      const startup = path.join(fixture.appData, "Microsoft", "Windows", "Start Menu", "Programs", "Startup", "RabiRoute.lnk");
      const settingsBefore = Buffer.from('{ "autostart": true, "fixture": "keep" }\r\n');
      fs.writeFileSync(settings, settingsBefore);
      const shortcutBefore = fs.readFileSync(startup);
      const result = run(fixture, fault, { autostartScript: autostartConfigurator, preserveAutostart: true });
      if (fault) {
        assert.notEqual(result.status, 0);
        assert.match(result.stderr, /Injected fault after-autostart/);
        assert.equal(fs.readFileSync(path.join(fixture.install, "current.json"), "utf8"), fixture.previousPointer);
      } else {
        assert.equal(result.status, 0, result.stderr || result.stdout);
      }
      assert.deepEqual(fs.readFileSync(settings), settingsBefore);
      assert.deepEqual(fs.readFileSync(startup), shortcutBefore);
    } finally { cleanupFixture(fixture); }
  }
});

test("an autostart rollback failure cannot prevent current pointer and bootstrap restoration", { skip: process.platform !== "win32" }, () => {
  const fixture = makeFixture();
  try {
    const failed = run(fixture, "after-autostart", {
      autostartScript: autostartRestoreFailureWrapper(fixture),
      autostartEnabled: "false",
      extraEnv: {
        RABIROUTE_TEST_REAL_AUTOSTART: autostartConfigurator,
        RABIROUTE_TEST_CORRUPT_CURRENT: "1",
      },
    });
    assert.notEqual(failed.status, 0);
    assert.match(failed.stderr, /Autostart rollback failed with ExitCode=87/);
    assert.equal(fs.readFileSync(path.join(fixture.install, "RabiRouteHost.exe"), "utf8"), "old-bootstrap");
    assert.equal(fs.readFileSync(path.join(fixture.install, "current.json"), "utf8"), fixture.previousPointer);
    assert.equal(JSON.parse(fs.readFileSync(path.join(fixture.install, "current.json"), "utf8")).releaseId, fixture.previousReleaseId);
    const journal = JSON.parse(fs.readFileSync(path.join(fixture.install, ".rabiroute-install-transaction.json"), "utf8"));
    assert.equal(journal.autostartState, "applied");
  } finally { cleanupFixture(fixture); }
});

test("power loss after autostart commit restores settings and both owned Startup links on recovery", { skip: process.platform !== "win32" }, () => {
  const fixture = makeFixture();
  const startupDirectory = path.join(fixture.appData, "Microsoft", "Windows", "Start Menu", "Programs", "Startup");
  const settingsPath = path.join(fixture.install, "data", "desktop", "settings.json");
  const startupPath = path.join(startupDirectory, "RabiRoute.lnk");
  const legacyStartupPath = path.join(startupDirectory, "RabiRoute Desktop.lnk");
  try {
    assert.equal(configureAutostart(fixture, "true").status, 0);
    const legacySeed = createShortcut(fixture, legacyStartupPath, path.join(fixture.install, "RabiRoute-Desktop.exe"));
    assert.equal(legacySeed.status, 0, legacySeed.stderr || legacySeed.stdout);
    const before = {
      settings: fs.readFileSync(settingsPath),
      startup: fs.readFileSync(startupPath),
      legacyStartup: fs.readFileSync(legacyStartupPath),
    };

    const interrupted = run(fixture, "after-autostart-before-journal", { autostartScript: autostartConfigurator, autostartEnabled: "false" });
    assert.equal(interrupted.status, 98, interrupted.stderr || interrupted.stdout);
    assert.equal(fs.existsSync(startupPath), false);
    assert.equal(fs.existsSync(legacyStartupPath), false);

    const recovered = run(fixture, "after-recovery", { autostartScript: autostartConfigurator, autostartEnabled: "false" });
    assert.equal(recovered.status, 95, recovered.stderr || recovered.stdout);
    assert.deepEqual(fs.readFileSync(settingsPath), before.settings);
    assert.deepEqual(fs.readFileSync(startupPath), before.startup);
    assert.deepEqual(fs.readFileSync(legacyStartupPath), before.legacyStartup);
    assert.equal(fs.readFileSync(path.join(fixture.install, "RabiRouteHost.exe"), "utf8"), "old-bootstrap");
    assert.equal(fs.readFileSync(path.join(fixture.install, "current.json"), "utf8"), fixture.previousPointer);
    assert.equal(readLegacyTasks(fixture)[0].state, "Running");
  } finally { cleanupFixture(fixture); }
});

test("power loss after legacy task removal is recovered before retry and final success retires it", { skip: process.platform !== "win32" }, () => {
  const fixture = makeFixture();
  try {
    const interrupted = run(fixture, "after-legacy-task-remove-before-journal");
    assert.equal(interrupted.status, 96, interrupted.stderr || interrupted.stdout);
    assert.equal(readLegacyTasks(fixture).length, 0);
    const pending = JSON.parse(fs.readFileSync(path.join(fixture.install, ".rabiroute-install-transaction.json"), "utf8"));
    assert.equal(pending.legacyTaskMigrationState, "planned");
    assert.ok(fs.existsSync(path.join(pending.legacyTaskBackupRoot, "task-backup.json")));
    const retry = run(fixture);
    assert.equal(retry.status, 0, retry.stderr || retry.stdout);
    assert.equal(readLegacyTasks(fixture).length, 0);
    assert.equal(fs.existsSync(path.join(fixture.install, ".rabiroute-install-transaction.json")), false);
  } finally { cleanupFixture(fixture); }
});

test("foreign same-name wearable task blocks before install mutation", { skip: process.platform !== "win32" }, () => {
  const fixture = makeFixture();
  const store = JSON.parse(fs.readFileSync(fixture.taskStore, "utf8"));
  store.tasks[0].actions[0].arguments = store.tasks[0].actions[0].arguments.replace("127.0.0.1:8790", "127.0.0.1:45678");
  fs.writeFileSync(fixture.taskStore, `${JSON.stringify(store)}\n`, "utf8");
  const before = fs.readFileSync(fixture.taskStore);
  try {
    const result = run(fixture);
    assert.notEqual(result.status, 0);
    assert.deepEqual(fs.readFileSync(fixture.taskStore), before);
    assert.equal(fs.existsSync(path.join(fixture.install, ".rabiroute-install-transaction.json")), false);
    assert.equal(fs.readFileSync(path.join(fixture.install, "RabiRouteHost.exe"), "utf8"), "old-bootstrap");
    assert.equal(fs.readFileSync(path.join(fixture.install, "current.json"), "utf8"), fixture.previousPointer);
  } finally { cleanupFixture(fixture); }
});

test("a completed rollback journal is deterministically recovered on retry", { skip: process.platform !== "win32" }, () => {
  const fixture = makeFixture();
  try {
    assert.notEqual(run(fixture, "after-pointer").status, 0);
    const retry = run(fixture);
    assert.equal(retry.status, 0, retry.stderr || retry.stdout);
    assert.equal(JSON.parse(fs.readFileSync(path.join(fixture.install, "current.json"), "utf8")).releaseId, fixture.releaseId);
  } finally { cleanupFixture(fixture); }
});

test("stale rolled-back recovery refuses a later successfully published third release without mutation", { skip: process.platform !== "win32" }, () => {
  const fixture = makeFixture();
  const later = makeFixture("success", "10.0.0");
  try {
    seedLegacyFlatEntries(fixture);
    assert.notEqual(run(fixture, "after-pointer").status, 0);
    const journalPath = path.join(fixture.install, ".rabiroute-install-transaction.json");
    const journalBytes = fs.readFileSync(journalPath);
    const journal = JSON.parse(journalBytes);
    const savedRoot = path.join(fixture.root, "retained-transaction");
    fs.cpSync(journal.transactionRoot, savedRoot, { recursive: true });
    fs.rmSync(journalPath);
    const published = run({ ...fixture, zip: later.zip, releaseId: later.releaseId });
    assert.equal(published.status, 0, published.stderr || published.stdout);
    fs.cpSync(savedRoot, journal.transactionRoot, { recursive: true });
    fs.writeFileSync(journalPath, journalBytes);
    const before = snapshotTree(fixture.root);
    const rejected = run(fixture, "after-recovery");
    assert.notEqual(rejected.status, 0);
    assert.notEqual(rejected.status, 95);
    assert.match(rejected.stderr, /Recovery ownership mismatch/);
    assert.deepEqual(snapshotTree(fixture.root), before);
  } finally {
    cleanupFixture(fixture);
    cleanupFixture(later);
  }
});

for (const scenario of ["bad-pointer", "same-release-different-pointer", "bootstrap-drift", "missing-pointer", "missing-pointer-backup", "missing-bootstrap-backup", "missing-candidate", "invalid-backup", "missing-hadPointer"]) {
  test(`recovery rejects ${scenario} before any helper, restore or cleanup mutation`, { skip: process.platform !== "win32" }, () => {
    const fixture = makeFixture();
    try {
      seedLegacyFlatEntries(fixture);
      const interrupted = run(fixture, "after-autostart-before-journal", { autostartScript: autostartConfigurator });
      assert.equal(interrupted.status, 98, interrupted.stderr || interrupted.stdout);
      const journalPath = path.join(fixture.install, ".rabiroute-install-transaction.json");
      const journal = JSON.parse(fs.readFileSync(journalPath));
      const pointerPath = path.join(fixture.install, "current.json");
      if (scenario === "bad-pointer") fs.writeFileSync(pointerPath, "{broken");
      if (scenario === "same-release-different-pointer") fs.appendFileSync(pointerPath, " ");
      if (scenario === "bootstrap-drift") fs.writeFileSync(path.join(fixture.install, "RabiRouteHost.exe"), "third-bootstrap");
      if (scenario === "missing-pointer") fs.rmSync(pointerPath);
      if (scenario === "missing-pointer-backup") fs.rmSync(path.join(journal.transactionRoot, "backup", "current.json"));
      if (scenario === "missing-bootstrap-backup") fs.rmSync(path.join(journal.transactionRoot, "backup", "RabiRouteHost.exe"));
      if (scenario === "missing-candidate") fs.rmSync(path.join(journal.transactionRoot, "candidate", "current.json"));
      if (scenario === "invalid-backup") fs.writeFileSync(path.join(journal.transactionRoot, "backup", "current.json"), "{}");
      if (scenario === "missing-hadPointer") {
        delete journal.hadPointer;
        fs.writeFileSync(journalPath, JSON.stringify(journal));
      }
      const before = snapshotTree(fixture.root);
      const rejected = run(fixture, "after-recovery", { autostartScript: autostartConfigurator });
      assert.notEqual(rejected.status, 0);
      assert.notEqual(rejected.status, 95);
      assert.deepEqual(snapshotTree(fixture.root), before);
    } finally { cleanupFixture(fixture); }
  });
}

for (const scenario of ["backup-pointer-candidate-bootstrap", "candidate-pointer-backup-bootstrap", "absent-pointer-candidate-bootstrap", "first-install-candidate", "first-install-restored"]) {
  test(`recovery accepts the evidenced intermediate state ${scenario}`, { skip: process.platform !== "win32" }, () => {
    const fixture = makeFixture();
    try {
      const noPointer = scenario.startsWith("first-install") || scenario === "absent-pointer-candidate-bootstrap";
      const noBootstrap = scenario.startsWith("first-install");
      if (noPointer) fs.rmSync(path.join(fixture.install, "current.json"));
      if (noBootstrap) fs.rmSync(path.join(fixture.install, "RabiRouteHost.exe"));
      const interrupted = run(fixture, "after-autostart-before-journal");
      assert.equal(interrupted.status, 98, interrupted.stderr || interrupted.stdout);
      const journalPath = path.join(fixture.install, ".rabiroute-install-transaction.json");
      const journal = JSON.parse(fs.readFileSync(journalPath));
      if (scenario === "backup-pointer-candidate-bootstrap") fs.copyFileSync(path.join(journal.transactionRoot, "backup", "current.json"), path.join(fixture.install, "current.json"));
      if (scenario === "candidate-pointer-backup-bootstrap") fs.copyFileSync(path.join(journal.transactionRoot, "backup", "RabiRouteHost.exe"), path.join(fixture.install, "RabiRouteHost.exe"));
      if (scenario === "absent-pointer-candidate-bootstrap" || scenario === "first-install-restored") fs.rmSync(path.join(fixture.install, "current.json"));
      if (scenario === "first-install-restored") fs.rmSync(path.join(fixture.install, "RabiRouteHost.exe"));
      journal.state = "rolled-back"; // Recovery must not assume this means complete.
      fs.writeFileSync(journalPath, JSON.stringify(journal));
      const recovered = run(fixture, "after-recovery");
      assert.equal(recovered.status, 95, recovered.stderr || recovered.stdout);
      assert.equal(fs.existsSync(path.join(fixture.install, "current.json")), !noPointer);
      assert.equal(fs.existsSync(path.join(fixture.install, "RabiRouteHost.exe")), !noBootstrap);
      if (!noPointer) assert.equal(fs.readFileSync(path.join(fixture.install, "current.json"), "utf8"), fixture.previousPointer);
      if (!noBootstrap) assert.equal(fs.readFileSync(path.join(fixture.install, "RabiRouteHost.exe"), "utf8"), "old-bootstrap");
      assert.equal(fs.existsSync(journalPath), false);
    } finally { cleanupFixture(fixture); }
  });
}

test("power loss after immutable version move is reconciled before retry", { skip: process.platform !== "win32" }, () => {
  const fixture = makeFixture();
  try {
    const interrupted = run(fixture, "after-version-move-before-journal");
    assert.equal(interrupted.status, 97, interrupted.stderr || interrupted.stdout);
    assert.ok(fs.existsSync(path.join(fixture.install, "versions", fixture.releaseId)));
    const retry = run(fixture);
    assert.equal(retry.status, 0, retry.stderr || retry.stdout);
    assert.equal(JSON.parse(fs.readFileSync(path.join(fixture.install, "current.json"), "utf8")).releaseId, fixture.releaseId);
    assert.equal(fs.existsSync(path.join(fixture.install, ".rabiroute-install-transaction.json")), false);
  } finally { cleanupFixture(fixture); }
});

test("update recovery accepts only identical retained payloads and never owns their deletion", { skip: process.platform !== "win32" }, () => {
  const fixture = makeFixture();
  try {
    const saved = path.join(fixture.install, "versions", fixture.releaseId);
    const first = run(fixture);
    assert.equal(first.status, 0, first.stderr);
    const previous = snapshotTree(saved);
    assert.notEqual(run(fixture, "after-pointer", { reuseVerified: true }).status, 0);
    assert.deepEqual(snapshotTree(saved), previous);
    const reused = run(fixture, "", { reuseVerified: true });
    assert.equal(reused.status, 0, reused.stderr);
    assert.deepEqual(snapshotTree(saved), previous);
    fs.appendFileSync(path.join(saved, "node.exe"), "changed");
    assert.notEqual(run(fixture, "", { reuseVerified: true }).status, 0);
    assert.match(fs.readFileSync(path.join(saved, "node.exe"), "utf8"), /changed$/);
  } finally { cleanupFixture(fixture); }
});

test("a colliding immutable version is never removed by rollback recovery", { skip: process.platform !== "win32" }, () => {
  const fixture = makeFixture();
  const collision = path.join(fixture.install, "versions", fixture.releaseId);
  fs.mkdirSync(collision, { recursive: true });
  fs.writeFileSync(path.join(collision, "foreign.keep"), "pre-existing");
  try {
    assert.notEqual(run(fixture).status, 0);
    assert.equal(fs.readFileSync(path.join(collision, "foreign.keep"), "utf8"), "pre-existing");
    assert.notEqual(run(fixture).status, 0);
    assert.equal(fs.readFileSync(path.join(collision, "foreign.keep"), "utf8"), "pre-existing");
  } finally { cleanupFixture(fixture); }
});

test("a flat install can migrate to a version pointer without deleting foreign flat files", { skip: process.platform !== "win32" }, () => {
  const fixture = makeFixture();
  fs.rmSync(path.join(fixture.install, "current.json"));
  fs.writeFileSync(path.join(fixture.install, "legacy-flat.keep"), "rollback evidence");
  try {
    const result = run(fixture);
    assert.equal(result.status, 0, result.stderr || result.stdout);
    assert.equal(JSON.parse(fs.readFileSync(path.join(fixture.install, "current.json"), "utf8")).releaseId, fixture.releaseId);
    assert.equal(fs.readFileSync(path.join(fixture.install, "legacy-flat.keep"), "utf8"), "rollback evidence");
  } finally { cleanupFixture(fixture); }
});

test("successful migration quarantines exact retired entries and the proven old root node only", { skip: process.platform !== "win32" }, () => {
  const fixture = makeFixture();
  const retired = seedLegacyFlatEntries(fixture);
  try {
    const result = run(fixture);
    assert.equal(result.status, 0, result.stderr || result.stdout);
    for (const relative of retired) assert.equal(fs.existsSync(path.join(fixture.install, ...relative.split("/"))), false, relative);
    assert.equal(fs.existsSync(path.join(fixture.install, "node.exe")), false);
    assert.equal(fs.readFileSync(path.join(fixture.install, "RabiRoute-Desktop.exe.backup"), "utf8"), "foreign suffix");
    const quarantined = fs.readdirSync(path.join(fixture.install, ".rabiroute-quarantine"), { recursive: true }).map(String);
    assert.ok(quarantined.some((entry) => entry.endsWith("RabiRoute-Desktop.exe.retired")));
    assert.ok(quarantined.some((entry) => entry.endsWith("node.exe.retired")));
  } finally { cleanupFixture(fixture); }
});

test("post-switch rollback restores every quarantined legacy entry", { skip: process.platform !== "win32" }, () => {
  const fixture = makeFixture();
  const retired = seedLegacyFlatEntries(fixture);
  try {
    const result = run(fixture, "after-pointer");
    assert.notEqual(result.status, 0);
    for (const relative of retired) assert.ok(fs.existsSync(path.join(fixture.install, ...relative.split("/"))), relative);
    assert.equal(fs.readFileSync(path.join(fixture.install, "node.exe"), "utf8"), "legacy root node");
    assert.equal(fs.readFileSync(path.join(fixture.install, "RabiRoute-Desktop.exe.backup"), "utf8"), "foreign suffix");
  } finally { cleanupFixture(fixture); }
});

test("an unproven foreign root node blocks migration without mutation", { skip: process.platform !== "win32" }, () => {
  const fixture = makeFixture();
  fs.writeFileSync(path.join(fixture.install, "node.exe"), "foreign node");
  try {
    const result = run(fixture);
    assert.notEqual(result.status, 0);
    assert.equal(fs.readFileSync(path.join(fixture.install, "node.exe"), "utf8"), "foreign node");
    assert.equal(fs.readFileSync(path.join(fixture.install, "RabiRouteHost.exe"), "utf8"), "old-bootstrap");
  } finally { cleanupFixture(fixture); }
});

test("power-loss journal restores a move that completed before its status flush", { skip: process.platform !== "win32" }, () => {
  const fixture = makeFixture("bad-core");
  const source = path.join(fixture.install, "RabiRoute-Desktop.exe");
  fs.writeFileSync(source, "legacy desktop");
  const transactionRoot = path.join(fixture.install, ".install-staging", "power-loss-fixture");
  const quarantineRoot = path.join(fixture.install, ".rabiroute-quarantine", "power-loss-fixture", "legacy-runtime");
  const destination = path.join(quarantineRoot, "RabiRoute-Desktop.exe.retired");
  fs.mkdirSync(path.dirname(destination), { recursive: true });
  fs.mkdirSync(transactionRoot, { recursive: true });
  seedRecoveryBackups(fixture, transactionRoot);
  fs.renameSync(source, destination);
  fs.writeFileSync(path.join(fixture.install, ".rabiroute-install-transaction.json"), `${JSON.stringify({
    schemaVersion: 1, appId: "io.rabiroute.windows", state: "quarantining", releaseId: fixture.releaseId,
    transactionRoot, destinationVersion: path.join(fixture.install, "versions", fixture.releaseId),
    versionCommitted: false, hadPointer: true, hadBootstrap: true, quarantineRoot,
    quarantineMoves: [{ relative: "RabiRoute-Desktop.exe", source, destination, status: "planned" }],
  })}\n`);
  try {
    const result = run(fixture);
    assert.notEqual(result.status, 0);
    assert.equal(fs.readFileSync(source, "utf8"), "legacy desktop");
    assert.equal(fs.existsSync(destination), false);
  } finally { cleanupFixture(fixture); }
});

test("recovery rejects a journal-controlled quarantine root without moving either file", { skip: process.platform !== "win32" }, () => {
  const fixture = makeFixture("bad-core");
  const source = path.join(fixture.install, "RabiRoute-Desktop.exe");
  const transactionRoot = path.join(fixture.install, ".install-staging", "unsafe-quarantine-fixture");
  const foreignRoot = path.join(fixture.root, "foreign-quarantine");
  const destination = path.join(foreignRoot, "RabiRoute-Desktop.exe.retired");
  fs.mkdirSync(transactionRoot, { recursive: true });
  seedRecoveryBackups(fixture, transactionRoot);
  fs.mkdirSync(foreignRoot, { recursive: true });
  fs.writeFileSync(destination, "foreign evidence");
  fs.writeFileSync(path.join(fixture.install, ".rabiroute-install-transaction.json"), `${JSON.stringify({
    schemaVersion: 1, appId: "io.rabiroute.windows", state: "quarantining", releaseId: fixture.releaseId,
    transactionRoot, destinationVersion: path.join(fixture.install, "versions", fixture.releaseId),
    versionMoveState: "not-started", versionCommitted: false, hadPointer: true, hadBootstrap: true,
    quarantineRoot: foreignRoot,
    quarantineMoves: [{ relative: "RabiRoute-Desktop.exe", source, destination, status: "planned" }],
  })}\n`);
  try {
    const result = run(fixture);
    assert.notEqual(result.status, 0);
    assert.equal(fs.existsSync(source), false);
    assert.equal(fs.readFileSync(destination, "utf8"), "foreign evidence");
  } finally { cleanupFixture(fixture); }
});

test("installation into an existing directory preserves a foreign current.json", { skip: process.platform !== "win32" }, () => {
  const fixture = makeFixture();
  const pointer = path.join(fixture.install, "current.json");
  const foreignPointer = JSON.stringify({ appId: "other.application", version: "1.0.0" });
  fs.writeFileSync(pointer, foreignPointer);
  try {
    const result = run(fixture);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /Recovery ownership pointer evidence is invalid/);
    assert.equal(fs.readFileSync(pointer, "utf8"), foreignPointer);
    assert.equal(fs.existsSync(path.join(fixture.install, ".install-staging")), false);
  } finally {
    cleanupFixture(fixture);
  }
});

test("transaction promotes one immutable release and preserves foreign/data entries", { skip: process.platform !== "win32" }, () => {
  const fixture = makeFixture();
  fs.mkdirSync(path.join(fixture.install, "data"));
  fs.writeFileSync(path.join(fixture.install, "foreign.keep"), "owned by user");
  try {
    const result = run(fixture);
    assert.equal(result.status, 0, result.stderr || result.stdout);
    const pointer = JSON.parse(fs.readFileSync(path.join(fixture.install, "current.json"), "utf8"));
    assert.equal(pointer.releaseId, fixture.releaseId);
    assert.equal(pointer.versionPath, `versions/${fixture.releaseId}`);
    assert.equal(fs.readFileSync(path.join(fixture.install, "RabiRouteHost.exe"), "utf8"), "candidate-bootstrap");
    assert.equal(readLegacyTasks(fixture).length, 0);
    assert.ok(fs.existsSync(path.join(fixture.install, "data")));
    assert.equal(fs.readFileSync(path.join(fixture.install, "foreign.keep"), "utf8"), "owned by user");
  } finally { cleanupFixture(fixture); }
});

test("uninstall validates every manifest byte before deleting owned code", { skip: process.platform !== "win32" }, () => {
  const fixture = makeFixture();
  try {
    assert.equal(run(fixture).status, 0);
    assert.equal(runUninstall(fixture).status, 0);
    const activeFile = path.join(fixture.install, "versions", fixture.releaseId, "dist", "manager.js");
    fs.appendFileSync(activeFile, "tampered");
    const rejected = runUninstall(fixture, false);
    assert.notEqual(rejected.status, 0);
    assert.ok(fs.existsSync(activeFile));
    assert.ok(fs.existsSync(path.join(fixture.install, "current.json")));
    assert.ok(fs.existsSync(path.join(fixture.install, "RabiRouteHost.exe")));
  } finally { cleanupFixture(fixture); }
});

test("uninstall removes only a fully validated active version and preserves foreign roots", { skip: process.platform !== "win32" }, () => {
  const fixture = makeFixture();
  try {
    assert.equal(run(fixture).status, 0);
    const stableRuntime = path.join(fixture.install, "runtime", "RabiRoute.Runtime.exe");
    fs.mkdirSync(path.dirname(stableRuntime), { recursive: true });
    fs.copyFileSync(path.join(fixture.install, "versions", fixture.releaseId, "node.exe"), stableRuntime);
    fs.mkdirSync(path.join(fixture.install, "data"), { recursive: true });
    fs.writeFileSync(path.join(fixture.install, "foreign.keep"), "user-owned");
    const removed = runUninstall(fixture, false);
    assert.equal(removed.status, 0, removed.stderr || removed.stdout);
    assert.equal(fs.existsSync(path.join(fixture.install, "current.json")), false);
    assert.equal(fs.existsSync(path.join(fixture.install, "RabiRouteHost.exe")), false);
    assert.equal(fs.existsSync(stableRuntime), false);
    assert.ok(fs.existsSync(path.join(fixture.install, "data")));
    assert.equal(fs.readFileSync(path.join(fixture.install, "foreign.keep"), "utf8"), "user-owned");
  } finally { cleanupFixture(fixture); }
});

test("uninstall removes the owned Host-only Startup link", { skip: process.platform !== "win32" }, () => {
  const fixture = makeFixture();
  const startupPath = path.join(fixture.appData, "Microsoft", "Windows", "Start Menu", "Programs", "Startup", "RabiRoute.lnk");
  try {
    const installed = run(fixture, "", { autostartScript: autostartConfigurator, autostartEnabled: "true" });
    assert.equal(installed.status, 0, installed.stderr || installed.stdout);
    assert.ok(fs.existsSync(startupPath));

    const removed = runUninstall(fixture, false);
    assert.equal(removed.status, 0, removed.stderr || removed.stdout);
    assert.equal(fs.existsSync(startupPath), false);
  } finally { cleanupFixture(fixture); }
});

test("foreign same-name Startup link blocks uninstall before Host stop, task removal, or code mutation", { skip: process.platform !== "win32" }, () => {
  const fixture = makeFixture();
  const startupPath = path.join(fixture.appData, "Microsoft", "Windows", "Start Menu", "Programs", "Startup", "RabiRoute.lnk");
  const stopMarker = path.join(fixture.root, "stop-invoked.txt");
  const recordingStop = path.join(fixture.root, "record-stop.ps1");
  try {
    assert.equal(run(fixture).status, 0);
    fs.mkdirSync(path.dirname(startupPath), { recursive: true });
    const shortcut = createShortcut(fixture, startupPath, path.join(fixture.root, "foreign", "NapCat.exe"));
    assert.equal(shortcut.status, 0, shortcut.stderr || shortcut.stdout);
    fs.writeFileSync(recordingStop, "[IO.File]::WriteAllText($env:RABIROUTE_TEST_STOP_MARKER, 'called')\nexit 0\n", "utf8");

    const store = JSON.parse(fs.readFileSync(fixture.taskStore, "utf8"));
    store.tasks = [fixture.legacyTaskRecord];
    fs.writeFileSync(fixture.taskStore, `${JSON.stringify(store)}\n`, "utf8");
    const taskBefore = fs.readFileSync(fixture.taskStore);
    const activeFile = path.join(fixture.install, "versions", fixture.releaseId, "dist", "manager.js");
    const rejected = requireFixtureProcessExit(fixture, spawnSync(powershell, [
      "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", uninstallTransaction,
      "-InstallRoot", fixture.install, "-StopHostScript", recordingStop,
      "-LegacyTaskMigrationScript", legacyTaskMigration, "-AutostartScript", autostartConfigurator,
      "-TestLegacyTaskStorePath", fixture.taskStore,
    ], {
      encoding: "utf8",
      env: windowsPowerShellEnvironment({
        APPDATA: fixture.appData,
        RABIROUTE_INSTALL_TRANSACTION_TEST_MODE: "1",
        RABIROUTE_TEST_STOP_MARKER: stopMarker,
      }),
      timeout: transactionWatchdogMs,
    }), "Uninstall foreign Startup transaction");
    assert.notEqual(rejected.status, 0);
    assert.equal(fs.existsSync(stopMarker), false);
    assert.deepEqual(fs.readFileSync(fixture.taskStore), taskBefore);
    assert.ok(fs.existsSync(activeFile));
    assert.ok(fs.existsSync(path.join(fixture.install, "current.json")));
    assert.equal(fs.existsSync(path.join(fixture.install, ".rabiroute-uninstall-transaction.json")), false);
  } finally { cleanupFixture(fixture); }
});

test("uninstall safely retires a managed legacy wearable task", { skip: process.platform !== "win32" }, () => {
  const fixture = makeFixture();
  try {
    assert.equal(run(fixture).status, 0);
    const store = JSON.parse(fs.readFileSync(fixture.taskStore, "utf8"));
    store.tasks = [fixture.legacyTaskRecord];
    fs.writeFileSync(fixture.taskStore, `${JSON.stringify(store)}\n`, "utf8");
    const removed = runUninstall(fixture, false);
    assert.equal(removed.status, 0, removed.stderr || removed.stdout);
    assert.equal(readLegacyTasks(fixture).length, 0);
    assert.equal(fs.existsSync(path.join(fixture.install, "current.json")), false);
  } finally { cleanupFixture(fixture); }
});

test("uninstall resumes after an owned-file deletion interruption and retains the wearable task backup until commit", { skip: process.platform !== "win32" }, () => {
  const fixture = makeFixture();
  try {
    assert.equal(run(fixture).status, 0);
    const store = JSON.parse(fs.readFileSync(fixture.taskStore, "utf8"));
    store.tasks = [fixture.legacyTaskRecord];
    fs.writeFileSync(fixture.taskStore, `${JSON.stringify(store)}\n`, "utf8");

    const interrupted = runUninstall(fixture, false, { failDeleteAt: 2 });
    assert.notEqual(interrupted.status, 0);
    const journalPath = path.join(fixture.install, ".rabiroute-uninstall-transaction.json");
    assert.ok(fs.existsSync(journalPath));
    const journal = JSON.parse(fs.readFileSync(journalPath, "utf8"));
    assert.ok(fs.existsSync(path.join(journal.taskBackupRoot, "task-backup.json")));
    assert.equal(readLegacyTasks(fixture).length, 0);

    const retry = runUninstall(fixture, false);
    assert.equal(retry.status, 0, retry.stderr || retry.stdout);
    assert.equal(fs.existsSync(journalPath), false);
    assert.equal(fs.existsSync(journal.taskBackupRoot), false);
    assert.equal(fs.existsSync(path.join(fixture.install, "current.json")), false);
    assert.equal(fs.existsSync(path.join(fixture.install, "RabiRouteHost.exe")), false);
    assert.equal(fs.existsSync(path.join(fixture.install, "versions", fixture.releaseId)), false);
    assert.equal(readLegacyTasks(fixture).length, 0);
  } finally { cleanupFixture(fixture); }
});

for (const stage of ["manifest", "pointer", "bootstrap"]) {
  test(`uninstall retry converges after ${stage} removal is interrupted`, { skip: process.platform !== "win32" }, () => {
    const fixture = makeFixture();
    try {
      assert.equal(run(fixture).status, 0);
      const interrupted = runUninstall(fixture, false, { failStage: stage });
      assert.notEqual(interrupted.status, 0);
      assert.ok(fs.existsSync(path.join(fixture.install, ".rabiroute-uninstall-transaction.json")));

      const retry = runUninstall(fixture, false);
      assert.equal(retry.status, 0, retry.stderr || retry.stdout);
      assert.equal(fs.existsSync(path.join(fixture.install, ".rabiroute-uninstall-transaction.json")), false);
      assert.equal(fs.existsSync(path.join(fixture.install, "current.json")), false);
      assert.equal(fs.existsSync(path.join(fixture.install, "RabiRouteHost.exe")), false);
      assert.equal(fs.existsSync(path.join(fixture.install, "versions", fixture.releaseId)), false);
    } finally { cleanupFixture(fixture); }
  });
}

for (const stage of ["cleanup", "cleanup-after-root"]) {
  test(`committed uninstall cleanup resumes after ${stage} interruption without orphaning task backup state`, { skip: process.platform !== "win32" }, () => {
    const fixture = makeFixture();
    try {
      assert.equal(run(fixture).status, 0);
      const interrupted = runUninstall(fixture, false, { failStage: stage });
      assert.notEqual(interrupted.status, 0);
      const journalPath = path.join(fixture.install, ".rabiroute-uninstall-transaction.json");
      assert.ok(fs.existsSync(journalPath));
      const journal = JSON.parse(fs.readFileSync(journalPath, "utf8"));
      assert.equal(journal.state, "committed");
      assert.equal(fs.existsSync(journal.transactionRoot), stage === "cleanup");
      if (stage === "cleanup") assert.ok(fs.existsSync(path.join(journal.taskBackupRoot, "task-backup.json")));

      const retry = runUninstall(fixture, false);
      assert.equal(retry.status, 0, retry.stderr || retry.stdout);
      assert.equal(fs.existsSync(journalPath), false);
      assert.equal(fs.existsSync(journal.transactionRoot), false);
      assert.equal(fs.existsSync(journal.taskBackupRoot), false);
    } finally { cleanupFixture(fixture); }
  });
}

for (const stage of ["manifest", "pointer", "bootstrap"]) {
  test(`uninstall retains its journal when ${stage} deletion really fails and the target remains`, { skip: process.platform !== "win32" }, async () => {
    const fixture = makeFixture();
    let lockProcess;
    try {
      assert.equal(run(fixture).status, 0);
      const prepared = runUninstall(fixture, false, { failDeleteAt: 1 });
      assert.notEqual(prepared.status, 0);
      const journalPath = path.join(fixture.install, ".rabiroute-uninstall-transaction.json");
      assert.ok(fs.existsSync(journalPath));
      const target = stage === "manifest"
        ? path.join(fixture.install, "versions", fixture.releaseId, "release-manifest.json")
        : path.join(fixture.install, stage === "pointer" ? "current.json" : "RabiRouteHost.exe");
      const ready = path.join(fixture.root, `${stage}-lock-ready.txt`);
      const lockScript = path.join(fixture.root, `${stage}-lock.ps1`);
      fs.writeFileSync(lockScript, [
        "param([string]$Target, [string]$Ready)",
        "$stream = [IO.FileStream]::new($Target, [IO.FileMode]::Open, [IO.FileAccess]::Read, [IO.FileShare]::None)",
        // Keep the owned lock through the full transaction watchdog and cleanup.
        `try { [IO.File]::WriteAllText($Ready, 'ready'); Start-Sleep -Milliseconds ${transactionWatchdogMs + 5_000} } finally { $stream.Dispose() }`,
      ].join("\r\n"), "utf8");
      lockProcess = spawn(powershell, [
        "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", lockScript,
        "-Target", target, "-Ready", ready,
      ], { stdio: "ignore", windowsHide: true, env: windowsPowerShellEnvironment() });
      for (let attempt = 0; attempt < 100 && !fs.existsSync(ready); attempt += 1) await delay(25);
      assert.ok(fs.existsSync(ready), "exclusive file lock did not become ready");

      const rejected = runUninstall(fixture, false);
      assert.notEqual(rejected.status, 0);
      assert.ok(fs.existsSync(target), `${stage} target must remain after the real deletion failure`);
      assert.ok(fs.existsSync(journalPath));
      const journal = JSON.parse(fs.readFileSync(journalPath, "utf8"));
      const flag = stage === "manifest" ? "manifestRemoved" : stage === "pointer" ? "pointerRemoved" : "bootstrapRemoved";
      assert.equal(journal[flag], false);

      lockProcess.kill();
      await once(lockProcess, "exit");
      lockProcess = undefined;
      const retry = runUninstall(fixture, false);
      assert.equal(retry.status, 0, retry.stderr || retry.stdout);
      assert.equal(fs.existsSync(journalPath), false);
      assert.equal(fs.existsSync(target), false);
    } finally {
      if (lockProcess && lockProcess.exitCode === null) {
        lockProcess.kill();
        await Promise.race([once(lockProcess, "exit"), delay(5_000)]);
      }
      cleanupFixture(fixture, lockProcess);
    }
  });
}

test("foreign same-name wearable task blocks uninstall without task or code mutation", { skip: process.platform !== "win32" }, () => {
  const fixture = makeFixture();
  try {
    assert.equal(run(fixture).status, 0);
    const store = JSON.parse(fs.readFileSync(fixture.taskStore, "utf8"));
    const foreign = structuredClone(fixture.legacyTaskRecord);
    foreign.actions[0].arguments = foreign.actions[0].arguments.replace('"YeYu"', '"Foreign"');
    store.tasks = [foreign];
    fs.writeFileSync(fixture.taskStore, `${JSON.stringify(store)}\n`, "utf8");
    const before = fs.readFileSync(fixture.taskStore);
    const activeFile = path.join(fixture.install, "versions", fixture.releaseId, "dist", "manager.js");
    const rejected = runUninstall(fixture, false);
    assert.notEqual(rejected.status, 0);
    assert.deepEqual(fs.readFileSync(fixture.taskStore), before);
    assert.ok(fs.existsSync(activeFile));
    assert.ok(fs.existsSync(path.join(fixture.install, "current.json")));
  } finally { cleanupFixture(fixture); }
});

test("fenced installer stop identifies the Host started with the activate command", { skip: process.platform !== "win32" }, () => {
  const program = String.raw`
$ErrorActionPreference = 'Stop'
$tokens = $null
$errors = $null
$ast = [Management.Automation.Language.Parser]::ParseFile($env:RABI_TEST_STOP_HELPER, [ref]$tokens, [ref]$errors)
if ($errors) { throw 'Stop helper did not parse' }
$definition = $ast.Find({ param($node) $node -is [Management.Automation.Language.FunctionDefinitionAst] -and $node.Name -eq 'Get-OriginalHostProcesses' }, $true)
. ([ScriptBlock]::Create($definition.Extent.Text))
$hostPath = 'C:\Program Files\RabiRoute\RabiRouteHost.exe'
$creation = [datetime]'2026-01-01T00:00:00Z'
function Get-CimInstance($ClassName, $Filter, $ErrorAction) {
    $pidText = ($Filter -split '=')[1].Trim()
    if ($pidText -in '100', '200') {
        return [pscustomobject]@{ ProcessId = [uint32]$pidText; ParentProcessId = 300; CreationDate = $creation }
    }
    return [pscustomobject]@{ ProcessId = 300; Name = 'RabiRouteHost.exe'; ExecutablePath = $hostPath;
        CommandLine = $hostCommandLine; CreationDate = $creation }
}
$status = [pscustomobject]@{ managerPid = 100; trayPid = 200 }
foreach ($command in @('', ' --command activate', ' "--command" "ACTIVATE" --json')) {
    $hostCommandLine = '"' + $hostPath + '"' + $command
    $owners = @(Get-OriginalHostProcesses $status $hostPath)
    if ($owners.Count -ne 3 -or $owners[0].role -ne 'Host' -or $owners[0].processId -ne 300) { throw 'Original Host identity was lost' }
}
foreach ($command in @('status', 'quit', 'restart', 'activate-something-else')) {
    $hostCommandLine = '"' + $hostPath + '" --command ' + $command
    $rejected = $false
    try { Get-OriginalHostProcesses $status $hostPath | Out-Null }
    catch { if ($_.Exception.Message -notmatch 'Cannot identify the original Host process') { throw }; $rejected = $true }
    if (!$rejected) { throw ('Accepted short-lived command: ' + $command) }
}
`;
  const result = spawnSync(powershell, ["-NoProfile", "-NonInteractive", "-EncodedCommand", Buffer.from(program, "utf16le").toString("base64")], {
    env: windowsPowerShellEnvironment({ RABI_TEST_STOP_HELPER: fileURLToPath(new URL("./Stop-RabiRouteHostFenced.ps1", import.meta.url)) }),
    encoding: "utf8",
    timeout: 15_000,
  });
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stderr + result.stdout);
});

test("managed Setup selects an isolated artifact and keeps component and checksum inputs", () => {
  assert.match(build, /\[switch\]\$RespectPowerShellExecutionPolicy/);
  assert.match(build, /\$installerBase = "RabiRoute-\$Version-windows-x64-setup"\s+\$setupDefines = @\(\)\s+if \(\$RespectPowerShellExecutionPolicy\) \{\s+\$installerBase = "RabiRoute-\$Version-windows-x64-managed-setup"\s+\$setupDefines = @\('\/DRespectPowerShellExecutionPolicy=1'\)/);
  assert.match(build, /\$releaseLeaves = @\([^)]*"\$installerBase\.exe"[\s\S]*?-OwnedLeaves \$releaseLeaves/);
  assert.match(build, /& \$iscc [^\n]*\/DComponentDefinitions=\$componentDefinesPath[^\n]*\/DOutputBaseFilename=\$installerBase" @setupDefines /);
  assert.match(build, /\$installerPath = Join-Path \$OutputRoot "\$installerBase\.exe"[\s\S]*?\$artifacts \+= \$installerPath/);
  assert.match(installer, /^PrivilegesRequired=lowest$/m);
  assert.match(installer, /#ifdef RespectPowerShellExecutionPolicy\s+#define ShellPolicyArgs ""\s+#define TransactionPolicyArgs " -RespectPowerShellExecutionPolicy"\s+#else\s+#define ShellPolicyArgs " -ExecutionPolicy Bypass"\s+#define TransactionPolicyArgs ""\s+#endif/);
  assert.match(installer, /-NonInteractive\{#ShellPolicyArgs\} -File [^\n]*\n[^\n]*Arguments \+ '\{#TransactionPolicyArgs\}'/);
  assert.match(installer, /RunPowerShell\('Install-RabiRouteReleaseTransaction\.ps1'/);
  assert.match(installer, /RunPowerShell\('Uninstall-RabiRouteReleaseTransaction\.ps1'/);
});

test("managed Setup gives troubleshooting guidance only at the install script boundary", () => {
  const hint = "受管安装未完成。请查看安装日志，核对 Windows PowerShell 执行策略和原事务状态。";
  const transaction = installer.slice(installer.indexOf("function InstallTransaction"), installer.indexOf("function PrepareToInstall"));
  const prepare = installer.slice(installer.indexOf("function PrepareToInstall"), installer.indexOf("procedure CurStepChanged"));
  assert.equal(installer.split(hint).length - 1, 1);
  assert.match(transaction, /^function InstallTransaction\(var FailureMessage: String\): Boolean;/);
  assert.match(transaction, /ExtractTransactionFiles;\s+ExtractReleaseArchives;[\s\S]+?ComponentArguments[\s\S]+?' -ReuseVerifiedRelease';\s+#ifdef RespectPowerShellExecutionPolicy\s+FailureMessage := '[^']+';\s+#endif\s+Result := RunPowerShell\('Install-RabiRouteReleaseTransaction\.ps1', Arguments, ResultCode\);\s+end;/);
  assert.ok(transaction.includes("FailureMessage := '" + hint + "';"));
  assert.match(prepare, /if not AcquireSelectedComponents then exit;\s+if InstallTransaction\(Result\) then Result := '';\s+except\s+Log\('Installation stopped: ' \+ GetExceptionMessage\);\s+end;/);
});

test("managed Setup covers every transaction child including rollback and the legacy task action", () => {
  for (const [source, helpers] of [
    [transactionContract, ["TestSelfTestScript", "LegacyTaskMigrationScript", "AutostartScript", "StopHostScript", "LegacyMigrationScript"]],
    [uninstallContract, ["LegacyTaskMigrationScript", "AutostartScript", "StopHostScript"]],
  ]) {
    assert.match(source, /\[switch\]\$RespectPowerShellExecutionPolicy/);
    assert.match(source, /\$helperPowerShell = @\("-NoProfile", "-NonInteractive"\)\s+if \(-not \$RespectPowerShellExecutionPolicy\) \{ \$helperPowerShell \+= @\("-ExecutionPolicy", "Bypass"\) \}\s+\$helperPowerShell \+= "-File"/);
    assert.equal(source.match(/\bBypass\b/gi)?.length, 1);
    assert.equal(source.match(/\bpowershell\.exe\b/gi)?.length, helpers.length);
    assert.deepEqual([...source.matchAll(/\$helperPowerShell \+ @\(\$(\w+)/g)].map(match => match[1]), helpers);
    assert.match(source, /\$LegacyTaskMigrationScript,"-Mode",\$Mode\)\s+if \(\$RespectPowerShellExecutionPolicy\) \{ \$arguments \+= "-RespectPowerShellExecutionPolicy" \}/);
  }
  const migration = fs.readFileSync(legacyTaskMigration, "utf8");
  assert.match(migration, /Assert-ManagedTask \$candidates\[0\] \(Get-CurrentSid\)\s+(?:#[^\n]*\n\s*)*if \(\$RespectPowerShellExecutionPolicy\) \{\s+throw/);
  assert.match(migration, /if \(\$RespectPowerShellExecutionPolicy -and \$BackupRoot\) \{ \[void\]\(Read-Backup\) \}/);
  assert.match(migration, /if \(\$RespectPowerShellExecutionPolicy -and \(\$metadata\.wasPresent -isnot \[bool\] -or \$metadata\.wasPresent\)\) \{\s+throw/);
  assert.match(transactionContract, /Invoke-LegacyTaskMigration "Inspect"\s+\[IO\.Directory\]::CreateDirectory\(\$install\)/);
  assert.match(transactionContract, /Assert-RecoveryOwnership \$previous[\s\S]*?Invoke-LegacyTaskMigration "Inspect" \(Get-RecoveryTaskBackup[\s\S]*?Restore-Previous \$install[\s\S]*?Invoke-LegacyTaskMigration "Restore"[\s\S]*?if \(\$RecoverOnly\)/);
  assert.match(uninstallContract, /Invoke-LegacyTaskMigration "Inspect"\s+Invoke-Autostart "Preflight"[\s\S]*?\$journal = Read-ValidatedJournal[\s\S]*?Invoke-LegacyTaskMigration "Inspect" \$journal\.taskBackupRoot[\s\S]*?& powershell\.exe @stopArguments/);
  assert.match(uninstallContract, /\$journal\.taskBackupRoot "task-backup\.json"[^\n]+-or\s+\(Test-Path[^\n]+\$journal\.taskBackupRoot "task\.xml"/);
});

test("installer embeds component archives and trusted rules without flat overwrite or unfenced quit", () => {
  assert.match(installer, /^#include ComponentDefinitions\s*$/m);
  assert.match(build, /\/DComponentDefinitions=\$componentDefinesPath/);
  assert.match(installer, /Source: "\.\.\\scripts\\windows-release-components\.json"; Flags: dontcopy/);
  assert.match(installer, /-ComponentArchiveJsonFile/);
  assert.doesNotMatch(installer, /SourceDir|recursesubdirs|InstallDelete|allow-unfenced-quit/);
  assert.match(installer, /ResultCode := -1/);
  assert.match(installer, /ExecAndLogOutput\([\s\S]*ewWaitUntilTerminated, ResultCode, nil\) and \(ResultCode = 0\)/);
  assert.match(installer, /if not Result then Log\(Format\('[^']*ResultCode=%d/);
  assert.match(installer, /^SetupLogging=yes$/m);
  assert.match(installer, /^DisableDirPage=no$/m);
  assert.match(installer, /PrepareToInstall[\s\S]*Result := '暂时无法完成安装，请稍后重试。';[\s\S]*if InstallTransaction\(Result\) then Result := '';/);
  assert.match(installer, /Install-RabiRouteReleaseTransaction\.ps1/);
  assert.match(installer, /Uninstall-RabiRouteReleaseTransaction\.ps1/);
  assert.match(installer, /RunUninstallTransaction[\s\S]*-AutostartScript[\s\S]*Configure-WindowsAutostart\.ps1/);
  assert.match(installer, /Migrate-LegacyWearableHealthTask\.ps1/);
  assert.match(stopContract, /--application-generation-id/);
  assert.doesNotMatch(stopContract, /allow-unfenced-quit|Stop-Process|taskkill/i);
  assert.match(build, /version-payload/);
  assert.match(build, /distribution/);
  assert.match(build, /RabiRouteHost\.Core\.dll/);
  assert.match(build, /versionPath = "versions\/\$\(/);
  for (const retired of [
    "RabiRoute-Desktop.exe", "RabiRoute-Tray.exe", "RabiRoute-Tray.new.exe",
    "Start-RabiRoute-Tray.bat", "Start-RabiRoute-Health-Watchdog.bat", "Start-RabiRoute-MessageAdapter-Watchdog.bat",
    "Install-RabiRoute-HealthWatchdogTask.ps1", "watch-message-adapters.ps1",
    "watch-rabiroute-desktop-lifecycle.ps1", "watch-rabiroute-health-hidden.vbs", "watch-rabiroute-health.ps1",
  ]) assert.ok(transactionContract.includes(retired), retired);
  assert.match(transactionContract, /\.retired/);
  assert.match(transactionContract, /Save-Journal "version-move-planned" "planned"/);
  assert.doesNotMatch(transactionContract, /bootstrap\.replace|pointer\.replace|temporary\.replaced/);
  assert.match(transactionContract, /function Move-DirectoryWithRetry/);
  assert.match(transactionContract, /Move-DirectoryWithRetry \$release\.version \$destinationVersion/);
  assert.match(transactionContract, /NullString\]::Value, \$true\)/);
  assert.match(transactionContract, /after-version-move-before-journal/);
  assert.match(transactionContract, /after-legacy-task-remove-before-journal/);
  assert.match(transactionContract, /legacyTaskMigrationState/);
  assert.match(transactionContract, /Assert-QuarantineJournal/);
  assert.match(uninstallContract, /Read-ValidatedOwnedRelease/);
  assert.match(uninstallContract, /Remove-StableNodeRuntime/);
  assert.match(uninstallContract, /Manifest content mismatch/);
  assert.match(uninstallContract, /Active release file set does not match its manifest/);
});

function seedOwnedLegacyStableRuntime(fixture) {
  const staging = path.join(fixture.install, "versions", "old-stable-build");
  for (const relative of ["RabiRouteHost.Core.dll", "node.exe", "dist/manager.js", "ribiwebgui/dist/index.html", "desktop-runtime/main.py", "desktop-runtime/python/python.exe"]) {
    const file = path.join(staging, ...relative.split("/"));
    fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, `previous-before-branding:${relative}`);
  }
  const manifest = writeManifest(staging, "8.8.8"), version = path.join(fixture.install, "versions", manifest.releaseId);
  fs.renameSync(staging, version);
  fixture.previousReleaseId = manifest.releaseId;
  fixture.previousPointer = `${JSON.stringify({ schemaVersion: 1, appId: "io.rabiroute.windows", releaseId: manifest.releaseId,
    versionPath: `versions/${manifest.releaseId}`, payloadSha256: manifest.payloadSha256 })}\n`;
  fs.writeFileSync(path.join(fixture.install, "current.json"), fixture.previousPointer);
  const stable = path.join(fixture.install, "runtime", "node.exe");
  fs.mkdirSync(path.dirname(stable), { recursive: true }); fs.copyFileSync(path.join(version, "node.exe"), stable);
  return { stable, version, bytes: fs.readFileSync(stable) };
}

test("legacy stable runtime migration quarantines only the previous manifest-owned copy before branded uninstall", { skip: process.platform !== "win32" }, () => {
  const fixture = makeFixture(), legacy = seedOwnedLegacyStableRuntime(fixture);
  try {
    fs.writeFileSync(path.join(fixture.install, "runtime", "foreign.keep"), "private foreign runtime data");
    const installed = run(fixture); assert.equal(installed.status, 0, installed.stderr || installed.stdout);
    assert.equal(fs.existsSync(legacy.stable), false);
    const quarantine = path.join(fixture.install, ".rabiroute-quarantine");
    const retired = fs.readdirSync(quarantine, { recursive: true }).map(String).filter(relative => relative.endsWith(path.join("runtime", "node.exe.retired")));
    assert.equal(retired.length, 1); assert.deepEqual(fs.readFileSync(path.join(quarantine, retired[0])), legacy.bytes);
    assert.deepEqual(fs.readFileSync(path.join(legacy.version, "node.exe")), legacy.bytes, "immutable rollback release remains unchanged");
    const branded = path.join(fixture.install, "runtime", "RabiRoute.Runtime.exe");
    fs.copyFileSync(path.join(fixture.install, "versions", fixture.releaseId, "node.exe"), branded);
    const removed = runUninstall(fixture, false); assert.equal(removed.status, 0, removed.stderr || removed.stdout);
    assert.equal(fs.existsSync(branded), false); assert.equal(fs.existsSync(legacy.stable), false);
    assert.equal(fs.readFileSync(path.join(fixture.install, "runtime", "foreign.keep"), "utf8"), "private foreign runtime data");
    assert.deepEqual(fs.readFileSync(path.join(quarantine, retired[0])), legacy.bytes, "existing inert retired evidence is retained");
  } finally { cleanupFixture(fixture); }
});

for (const fault of ["after-pointer", "after-version-move-before-journal"]) {
  test(`legacy stable runtime rollback restores original bytes and pointer after ${fault}`, { skip: process.platform !== "win32" }, () => {
    const fixture = makeFixture(), legacy = seedOwnedLegacyStableRuntime(fixture);
    try {
      const before = fs.readFileSync(path.join(fixture.install, "current.json"));
      const failed = run(fixture, fault); assert.notEqual(failed.status, 0);
      if (fault === "after-version-move-before-journal") {
        assert.equal(failed.status, 97); assert.equal(fs.existsSync(legacy.stable), false);
        const recovered = run(fixture, "", { recoverOnly: true }); assert.equal(recovered.status, 0, recovered.stderr || recovered.stdout);
      }
      assert.deepEqual(fs.readFileSync(legacy.stable), legacy.bytes);
      assert.deepEqual(fs.readFileSync(path.join(fixture.install, "current.json")), before);
      assert.deepEqual(fs.readFileSync(path.join(legacy.version, "node.exe")), legacy.bytes);
      assert.equal(fs.existsSync(path.join(fixture.install, "versions", fixture.releaseId)), false);
    } finally { cleanupFixture(fixture); }
  });
}

for (const kind of ["foreign-bytes", "unknown-pointer", "tampered-previous-payload", "reparse-runtime", "reparse-stable-entry", "reparse-stable-file"]) {
  test(`legacy stable runtime preserves ${kind} without adding an activation gate`, { skip: process.platform !== "win32" }, context => {
    const fixture = makeFixture(), legacy = seedOwnedLegacyStableRuntime(fixture);
    let external;
    try {
      if (kind === "foreign-bytes") fs.writeFileSync(legacy.stable, Buffer.alloc(legacy.bytes.length, 120));
      if (kind === "unknown-pointer") fs.writeFileSync(path.join(fixture.install, "current.json"), '{"schemaVersion":1,"appId":"io.rabiroute.windows","releaseId":"unknown","versionPath":"versions/unknown","payloadSha256":"unproven"}');
      if (kind === "tampered-previous-payload") fs.appendFileSync(path.join(legacy.version, "node.exe"), "tampered");
      if (kind === "reparse-runtime") {
        external = path.join(fixture.root, "explicit-external-runtime");
        fs.renameSync(path.dirname(legacy.stable), external); fs.symlinkSync(external, path.dirname(legacy.stable), "junction");
      }
      if (kind === "reparse-stable-entry") {
        // Directory junctions require no Windows file-symlink privilege. Keep
        // a real reparse entry at the exact retired path and preserve its target.
        external = path.join(fixture.root, "external-stable-entry"); fs.mkdirSync(external);
        fs.renameSync(legacy.stable, path.join(external, "node.exe")); fs.symlinkSync(external, legacy.stable, "junction");
      }
      if (kind === "reparse-stable-file") {
        external = path.join(fixture.root, "external-node.exe"); fs.renameSync(legacy.stable, external);
        try { fs.symlinkSync(external, legacy.stable, "file"); }
        catch (error) {
          if (error.code !== "EPERM") throw error;
          fs.renameSync(external, legacy.stable);
          context.skip("Windows denied file-symlink creation (EPERM); file-symlink guard was not dynamically exercised. Original failing evidence is retained separately.");
          return;
        }
      }
      const retained = kind === "reparse-stable-entry" ? path.join(legacy.stable, "node.exe") : legacy.stable;
      const before = fs.readFileSync(retained);
      const installed = run(fixture); assert.equal(installed.status, 0, installed.stderr || installed.stdout);
      assert.deepEqual(fs.readFileSync(retained), before);
      assert.equal(fs.existsSync(path.join(fixture.install, ".rabiroute-quarantine")), false);
      if (external) assert.equal(fs.lstatSync(kind === "reparse-runtime" ? path.dirname(legacy.stable) : legacy.stable).isSymbolicLink(), true);
      const branded = path.join(fixture.install, "runtime", "RabiRoute.Runtime.exe");
      fs.copyFileSync(path.join(fixture.install, "versions", fixture.releaseId, "node.exe"), branded);
      const brandedBytes = fs.readFileSync(branded);
      const removed = runUninstall(fixture, false); assert.equal(removed.status, 0, removed.stderr || removed.stdout);
      assert.deepEqual(fs.readFileSync(retained), before, "unknown or foreign stable path remains outside uninstall ownership");
      if (kind === "reparse-runtime") assert.deepEqual(fs.readFileSync(branded), brandedBytes, "do not traverse or clean the external runtime target");
      else assert.equal(fs.existsSync(branded), false);
    } finally { cleanupFixture(fixture); }
  });
}

test("legacy stable runtime uninstall removes both proven active names and preserves unrelated files", { skip: process.platform !== "win32" }, () => {
  const fixture = makeFixture();
  try {
    const installed = run(fixture); assert.equal(installed.status, 0, installed.stderr || installed.stdout);
    const runtime = path.join(fixture.install, "runtime"); fs.mkdirSync(runtime);
    for (const name of ["node.exe", "RabiRoute.Runtime.exe"]) fs.copyFileSync(path.join(fixture.install, "versions", fixture.releaseId, "node.exe"), path.join(runtime, name));
    fs.writeFileSync(path.join(runtime, "foreign.keep"), "foreign");
    const removed = runUninstall(fixture, false); assert.equal(removed.status, 0, removed.stderr || removed.stdout);
    for (const name of ["node.exe", "RabiRoute.Runtime.exe"]) assert.equal(fs.existsSync(path.join(runtime, name)), false);
    assert.equal(fs.readFileSync(path.join(runtime, "foreign.keep"), "utf8"), "foreign");
  } finally { cleanupFixture(fixture); }
});


test("PowerShell 5.1 -File consumes structured component paths across all selections", { skip: process.platform !== "win32", timeout: 180_000 }, async () => {
  const { default: yazl } = await import("yazl");
  const rules = JSON.parse(fs.readFileSync(new URL("./windows-release-components.json", import.meta.url), "utf8"));
  async function archive(filename, files, emptyDirectory) {
    const zip = new yazl.ZipFile();
    for (const [source, relative] of files) zip.addFile(source, relative);
    if (emptyDirectory) zip.addEmptyDirectory(emptyDirectory);
    await new Promise((resolve, reject) => { const out = fs.createWriteStream(filename); zip.outputStream.pipe(out); out.on("close", resolve); out.on("error", reject); zip.outputStream.on("error", reject); zip.end(); });
  }
  const controllerPath = "apps/rabi-agent/dist/native/RabiAgent.Computer.exe";
  for (const selected of [[], ["agent-codex"], ["agent-cli"], ["agent-codex", "agent-cli"], ["remote-controller"]]) {
    const f = makeFixture("success", "9.9.9", "已安装 with spaces", [controllerPath]);
    try {
      const distribution = path.join(f.root, "distribution"), archiveDir = path.join(f.root, "路径 with spaces");
      fs.mkdirSync(archiveDir);
      const componentState = { schemaVersion: 1, releaseId: f.releaseId, components: rules.components.map(({ id, required, manifestPrefixes }) => ({ id, required, manifestPrefixes })) };
      fs.writeFileSync(path.join(distribution, "components.json"), JSON.stringify(componentState));
      const core = [], desktop = [], controller = [];
      function walk(dir) { for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const file = path.join(dir, entry.name); if (entry.isDirectory()) walk(file); else {
          const relative = path.relative(distribution, file).split(path.sep).join("/");
          if (relative.endsWith("/" + controllerPath)) controller.push([file, relative]);
          else (relative.includes("/desktop-runtime/") ? desktop : core).push([file, relative]);
        }
      } }
      walk(distribution);
      const archives = [path.join(archiveDir, "核心 core.zip"), path.join(archiveDir, "桌面 desktop.zip")];
      await archive(archives[0], core); await archive(archives[1], desktop);
      for (const id of selected) {
        const file = path.join(archiveDir, `${id}.zip`);
        if (id === "remote-controller") await archive(file, controller);
        else await archive(file, [], `versions/${f.releaseId}/fixture-${id}/`);
        archives.push(file);
      }
      const archiveList = path.join(archiveDir, "组件 archives.json"); fs.writeFileSync(archiveList, JSON.stringify(archives), "utf8");
      const args = ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", transaction, "-InstallRoot", f.install,
        "-ComponentArchiveJsonFile", archiveList, "-ComponentsInstalled", ["core", "desktop", ...selected].join(","), "-ExpectedReleaseId", f.releaseId,
        "-StopHostScript", f.helper, "-LegacyMigrationScript", f.helper, "-LegacyTaskMigrationScript", legacyTaskMigration,
        "-TestLegacyTaskStorePath", f.taskStore, "-AutostartScript", f.helper, "-AutostartEnabled", "false", "-TestSelfTestScript", f.helper,
        "-FaultPoint", "after-stage"];
      const result = requireFixtureProcessExit(f, spawnSync(powershell, args, { encoding: "utf8", env: windowsPowerShellEnvironment({ APPDATA: f.appData, RABIROUTE_INSTALL_TRANSACTION_TEST_MODE: "1" }), timeout: transactionWatchdogMs }), "component transaction");
      assert.notEqual(result.status, 0); assert.match(result.stderr, /Injected fault after-stage/, result.stderr || result.stdout);
      assert.equal(fs.readFileSync(path.join(f.install, "current.json"), "utf8"), f.previousPointer);
      if (!selected.length) {
        const invocation = '& $env:RABI_TEST_TRANSACTION -InstallRoot $env:RABI_TEST_INSTALL -ComponentArchive @($env:RABI_TEST_CORE, $env:RABI_TEST_DESKTOP) -ComponentsInstalled "core,desktop" -ExpectedReleaseId $env:RABI_TEST_RELEASE -StopHostScript $env:RABI_TEST_HELPER -LegacyMigrationScript $env:RABI_TEST_HELPER -LegacyTaskMigrationScript $env:RABI_TEST_TASK_HELPER -TestLegacyTaskStorePath $env:RABI_TEST_TASK_STORE -AutostartScript $env:RABI_TEST_HELPER -AutostartEnabled false -TestSelfTestScript $env:RABI_TEST_HELPER -FaultPoint after-stage';
        const direct = requireFixtureProcessExit(f, spawnSync(powershell, ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "RemoteSigned", "-Command", invocation], { encoding: "utf8", env: windowsPowerShellEnvironment({ APPDATA: f.appData, RABIROUTE_INSTALL_TRANSACTION_TEST_MODE: "1", RABI_TEST_TRANSACTION: transaction, RABI_TEST_INSTALL: f.install, RABI_TEST_CORE: archives[0], RABI_TEST_DESKTOP: archives[1], RABI_TEST_RELEASE: f.releaseId, RABI_TEST_HELPER: f.helper, RABI_TEST_TASK_HELPER: legacyTaskMigration, RABI_TEST_TASK_STORE: f.taskStore }), timeout: transactionWatchdogMs }), "programmatic component transaction");
        assert.notEqual(direct.status, 0); assert.match(direct.stderr, /Injected fault after-stage/, direct.stderr || direct.stdout);
      }
      if (!selected.length || selected.includes("remote-controller")) {
        const installation = requireFixtureProcessExit(f, spawnSync(powershell, args.slice(0, -2), {
          encoding: "utf8", env: windowsPowerShellEnvironment({ APPDATA: f.appData, RABIROUTE_INSTALL_TRANSACTION_TEST_MODE: "1" }),
          timeout: transactionWatchdogMs,
        }), "component install");
        assert.equal(installation.status, 0, installation.stderr || installation.stdout);
        const pointerPath = path.join(f.install, "current.json");
        const pointer = JSON.parse(fs.readFileSync(pointerPath, "utf8"));
        assert.equal(pointer.componentsInstalled, ["core", "desktop", ...selected].join(","));
        assert.equal(fs.existsSync(path.join(f.install, pointer.versionPath, controllerPath)), selected.includes("remote-controller"));
        const removed = runUninstall(f, false);
        assert.equal(removed.status, 0, removed.stderr || removed.stdout);
        assert.equal(fs.existsSync(pointerPath), false);
      }
    } finally { cleanupFixture(f); }
  }
});
