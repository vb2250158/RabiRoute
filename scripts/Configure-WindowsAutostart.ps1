param(
    [Parameter(Mandatory = $true)]
    [string]$InstallRoot,
    [Parameter(Mandatory = $true)]
    [ValidateSet("true", "false")]
    [string]$Enabled,
    [switch]$PreflightOnly,
    [switch]$PreserveAutostart,
    [string]$SnapshotRoot,
    [switch]$RestoreSnapshot,
    [switch]$RemoveOwnedStartup
)

$ErrorActionPreference = "Stop"

function Resolve-FullPath([string]$Path) {
    return [IO.Path]::GetFullPath($Path).TrimEnd([IO.Path]::DirectorySeparatorChar, [IO.Path]::AltDirectorySeparatorChar)
}

function Test-SamePath([string]$Left, [string]$Right) {
    return [string]::Equals((Resolve-FullPath $Left), (Resolve-FullPath $Right), [StringComparison]::OrdinalIgnoreCase)
}

function Test-Under([string]$Child, [string]$Parent) {
    $childFull = (Resolve-FullPath $Child) + [IO.Path]::DirectorySeparatorChar
    $parentFull = (Resolve-FullPath $Parent) + [IO.Path]::DirectorySeparatorChar
    return $childFull.StartsWith($parentFull, [StringComparison]::OrdinalIgnoreCase)
}

function Get-Sha256Bytes([byte[]]$Bytes) {
    $sha = [Security.Cryptography.SHA256]::Create()
    try { return ([BitConverter]::ToString($sha.ComputeHash($Bytes))).Replace('-', '').ToLowerInvariant() }
    finally { $sha.Dispose() }
}

function Read-Shortcut([string]$Path) {
    $shell = New-Object -ComObject WScript.Shell
    $shortcut = $shell.CreateShortcut($Path)
    return [pscustomobject]@{
        TargetPath = [string]$shortcut.TargetPath
        Arguments = [string]$shortcut.Arguments
        WorkingDirectory = [string]$shortcut.WorkingDirectory
    }
}

function Get-ShortcutOwnership([string]$Path, [string[]]$AllowedTargets, [string]$ExpectedWorkingDirectory) {
    if (-not (Test-Path -LiteralPath $Path -PathType Leaf)) { return "absent" }
    try {
        $shortcut = Read-Shortcut $Path
        $targetAllowed = $false
        foreach ($candidate in $AllowedTargets) {
            if ($shortcut.TargetPath -and (Test-SamePath $shortcut.TargetPath $candidate)) {
                $targetAllowed = $true
                break
            }
        }
        if ($targetAllowed -and -not $shortcut.Arguments.Trim() -and
            $shortcut.WorkingDirectory -and (Test-SamePath $shortcut.WorkingDirectory $ExpectedWorkingDirectory)) {
            return "owned"
        }
    } catch {
        return "foreign"
    }
    return "foreign"
}

function Write-BytesDurably([string]$Path, [byte[]]$Bytes) {
    $stream = [IO.FileStream]::new($Path, [IO.FileMode]::CreateNew, [IO.FileAccess]::Write, [IO.FileShare]::None)
    try {
        $stream.Write($Bytes, 0, $Bytes.Length)
        $stream.Flush($true)
    } finally {
        $stream.Dispose()
    }
}

function Replace-File([string]$TemporaryPath, [string]$DestinationPath) {
    $lastFailure = $null
    for ($attempt = 1; $attempt -le 20; $attempt++) {
        try {
            if (Test-Path -LiteralPath $DestinationPath -PathType Leaf) {
                $replaceBackup = "$DestinationPath.$PID.$([guid]::NewGuid().ToString('N')).replace-backup"
                try {
                    [IO.File]::Replace($TemporaryPath, $DestinationPath, $replaceBackup, $true)
                } finally {
                    Remove-Item -LiteralPath $replaceBackup -Force -ErrorAction SilentlyContinue
                }
            } else {
                [IO.File]::Move($TemporaryPath, $DestinationPath)
            }
            return
        } catch {
            $lastFailure = $_.Exception
            if ($attempt -lt 20) { Start-Sleep -Milliseconds 250 }
        }
    }
    throw $lastFailure
}

function Write-JsonDurably([string]$Path, [object]$Value) {
    $temporary = "$Path.$PID.$([guid]::NewGuid().ToString('N')).tmp"
    Write-BytesDurably $temporary ([Text.UTF8Encoding]::new($false).GetBytes((($Value | ConvertTo-Json -Depth 20) + "`n")))
    Replace-File $temporary $Path
}

$install = Resolve-FullPath $InstallRoot
if (-not [IO.Path]::IsPathRooted($install) -or $install -eq [IO.Path]::GetPathRoot($install).TrimEnd('\')) {
    throw "InstallRoot must be an absolute application directory, not a drive root."
}
$appData = [Environment]::GetEnvironmentVariable("APPDATA")
if (-not $appData) { throw "APPDATA is unavailable; cannot manage the current-user login entry." }

$settingsPath = Join-Path $install "data\desktop\settings.json"
$startupDirectory = Join-Path $appData "Microsoft\Windows\Start Menu\Programs\Startup"
$startupPath = Join-Path $startupDirectory "RabiRoute.lnk"
$legacyStartupPath = Join-Path $startupDirectory "RabiRoute Desktop.lnk"
$hostPath = Join-Path $install "RabiRouteHost.exe"
$currentSid = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
$taskHash = [Security.Cryptography.SHA256]::Create()
try { $taskSuffix = ([BitConverter]::ToString($taskHash.ComputeHash([Text.Encoding]::UTF8.GetBytes($currentSid + "`n" + $install.TrimEnd('\').ToUpperInvariant())))).Replace('-', '').Substring(0, 16) }
finally { $taskHash.Dispose() }
$elevatedTaskName = 'RabiRoute.Host.Elevated.' + $taskSuffix
$elevatedTask = Get-ScheduledTask -TaskName $elevatedTaskName -TaskPath '\' -ErrorAction SilentlyContinue
$allowedTargets = @(
    $hostPath,
    (Join-Path $install "RabiRoute-Desktop.exe"),
    (Join-Path $install "RabiRoute-Tray.exe"),
    (Join-Path $install "Start-RabiRoute-Desktop.bat")
)

function Assert-SnapshotRoot([string]$Root) {
    if ([string]::IsNullOrWhiteSpace($Root)) { throw "SnapshotRoot is required for autostart snapshot operations." }
    $fullRoot = Resolve-FullPath $Root
    $stagingRoot = Join-Path $install ".install-staging"
    if (-not (Test-Under $fullRoot $stagingRoot)) { throw "Autostart snapshot root must stay under the install transaction staging root." }
    return $fullRoot
}

function Get-PreservedTaskHash {
    if (-not $elevatedTask) { return "" }
    $ownerPrefix = "RabiRoute elevated Host; $currentSid; "
    $description = [string]$elevatedTask.Description
    $actions = @($elevatedTask.Actions)
    if (-not $description.StartsWith($ownerPrefix, [StringComparison]::Ordinal) -or
        -not [string]::Equals($description.Substring($ownerPrefix.Length), $install, [StringComparison]::OrdinalIgnoreCase) -or
        $actions.Count -ne 1 -or
        $actions[0].Arguments -cne "--elevated-task" -or
        -not $actions[0].Execute -or -not (Test-SamePath $actions[0].Execute $hostPath) -or
        -not $actions[0].WorkingDirectory -or -not (Test-SamePath $actions[0].WorkingDirectory $install)) {
        throw "Existing elevated Host task is not owned by this installation."
    }
    $definition = Export-ScheduledTask -TaskName $elevatedTaskName -TaskPath '\'
    return Get-Sha256Bytes ([Text.Encoding]::UTF8.GetBytes($definition))
}

function Assert-PreservedAutostart([string]$Root) {
    $metadata = Get-Content -LiteralPath (Join-Path (Assert-SnapshotRoot $Root) "snapshot.json") -Raw -Encoding UTF8 | ConvertFrom-Json
    if ($metadata.schemaVersion -ne 1 -or -not (Test-SamePath ([string]$metadata.installRoot) $install) -or
        $metadata.elevatedTask.name -cne $elevatedTaskName -or $null -eq $metadata.elevatedTask.definitionSha256) {
        throw "Autostart snapshot identity does not match this installation."
    }
    foreach ($item in $autostartEntries) {
        $entry = $metadata.entries.PSObject.Properties[$item.Name].Value
        $exists = Test-Path -LiteralPath $item.Path -PathType Leaf
        if ($null -eq $entry -or $exists -ne [bool]$entry.existed -or
            ($exists -and (Get-Sha256Bytes ([IO.File]::ReadAllBytes($item.Path))) -ne [string]$entry.sha256)) {
            throw "Autostart state changed during the upgrade: $($item.Name)."
        }
    }
    if ((Get-PreservedTaskHash) -ne [string]$metadata.elevatedTask.definitionSha256) {
        throw "Elevated Host task definition changed during the upgrade."
    }
}

$autostartEntries = @(
    [pscustomobject]@{ Name="settings"; Path=$settingsPath },
    [pscustomobject]@{ Name="startup"; Path=$startupPath },
    [pscustomobject]@{ Name="legacyStartup"; Path=$legacyStartupPath }
)

function Save-Snapshot([string]$Root) {
    $root = Assert-SnapshotRoot $Root
    if (Test-Path -LiteralPath $root) { throw "Autostart snapshot root already exists." }
    [IO.Directory]::CreateDirectory($root) | Out-Null
    $entries = [ordered]@{}
    foreach ($item in $autostartEntries) {
        $exists = Test-Path -LiteralPath $item.Path -PathType Leaf
        $backupName = "$($item.Name).bin"
        $bytes = if ($exists) { [IO.File]::ReadAllBytes($item.Path) } else { $null }
        if ($exists) { Write-BytesDurably (Join-Path $root $backupName) $bytes }
        $entries[$item.Name] = [ordered]@{
            existed=$exists
            backupName=$backupName
            sha256=$(if ($exists) { Get-Sha256Bytes $bytes } else { "" })
        }
    }
    Write-JsonDurably (Join-Path $root "snapshot.json") ([ordered]@{
        schemaVersion=1
        installRoot=$install
        entries=$entries
        elevatedTask=@{
            name=$elevatedTaskName; existed=[bool]$elevatedTask
            triggerEnabled=$(if ($elevatedTask) { [bool]$elevatedTask.Triggers[0].Enabled } else { $false })
            definitionSha256=$(if ($PreserveAutostart) { Get-PreservedTaskHash })
        }
    })
}

function Restore-Snapshot([string]$Root) {
    $root = Assert-SnapshotRoot $Root
    $metadataPath = Join-Path $root "snapshot.json"
    if (-not (Test-Path -LiteralPath $metadataPath -PathType Leaf)) { throw "Autostart snapshot metadata is missing." }
    $metadata = Get-Content -LiteralPath $metadataPath -Raw -Encoding UTF8 | ConvertFrom-Json
    if ($metadata.schemaVersion -ne 1 -or -not (Test-SamePath ([string]$metadata.installRoot) $install)) {
        throw "Autostart snapshot identity does not match this installation."
    }
    if ((Get-ShortcutOwnership $startupPath $allowedTargets $install) -eq "foreign") {
        throw "Startup\RabiRoute.lnk changed after the transaction snapshot; refusing rollback overwrite."
    }
    if ((Get-ShortcutOwnership $legacyStartupPath $allowedTargets $install) -eq "foreign") {
        throw "Startup\RabiRoute Desktop.lnk changed after the transaction snapshot; refusing rollback overwrite."
    }
    foreach ($item in @(
        [pscustomobject]@{ Name="settings"; Path=$settingsPath },
        [pscustomobject]@{ Name="startup"; Path=$startupPath },
        [pscustomobject]@{ Name="legacyStartup"; Path=$legacyStartupPath }
    )) {
        $entry = $metadata.entries.PSObject.Properties[$item.Name].Value
        if ([bool]$entry.existed) {
            $backupPath = Join-Path $root ([string]$entry.backupName)
            if (-not (Test-Path -LiteralPath $backupPath -PathType Leaf)) { throw "Autostart snapshot backup is missing: $($item.Name)" }
            $bytes = [IO.File]::ReadAllBytes($backupPath)
            if ((Get-Sha256Bytes $bytes) -ne [string]$entry.sha256) { throw "Autostart snapshot backup hash mismatch: $($item.Name)" }
            [IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($item.Path)) | Out-Null
            $temporary = "$($item.Path).$PID.$([guid]::NewGuid().ToString('N')).restore"
            Write-BytesDurably $temporary $bytes
            Replace-File $temporary $item.Path
        } else {
            Remove-Item -LiteralPath $item.Path -Force -ErrorAction SilentlyContinue
        }
    }
}

function Invoke-ElevatedHostAutostart([string]$EnabledValue) {
    # Windows PowerShell does not wait for a GUI-subsystem executable invoked with &.
    $process = Start-Process -FilePath $hostPath -ArgumentList @('--command', 'elevated-autostart', '--enabled', $EnabledValue) -WorkingDirectory $install -WindowStyle Hidden -Wait -PassThru
    if ($null -eq $process.ExitCode -or $process.ExitCode -ne 0) { throw "Elevated Host autostart command failed (ExitCode=$($process.ExitCode))." }
}

function Restore-ElevatedTaskSnapshot([string]$Root) {
    $metadata = Get-Content -LiteralPath (Join-Path (Assert-SnapshotRoot $Root) 'snapshot.json') -Raw -Encoding UTF8 | ConvertFrom-Json
    if ($metadata.elevatedTask -and $metadata.elevatedTask.existed) {
        if ($metadata.elevatedTask.name -cne $elevatedTaskName -or -not $elevatedTask) { throw 'Elevated Host task identity changed; refusing snapshot restore.' }
        $enabledValue = if ($metadata.elevatedTask.triggerEnabled) { 'true' } else { 'false' }
        Invoke-ElevatedHostAutostart $enabledValue
    }
}

$startupOwnership = Get-ShortcutOwnership $startupPath $allowedTargets $install
$legacyOwnership = Get-ShortcutOwnership $legacyStartupPath $allowedTargets $install
if ($startupOwnership -eq "foreign") { throw "Startup\RabiRoute.lnk is not owned by this RabiRoute installation; refusing to overwrite it." }
if ($legacyOwnership -eq "foreign") { throw "Startup\RabiRoute Desktop.lnk is not owned by this RabiRoute installation; refusing to delete it." }
if ($RestoreSnapshot) {
    Restore-Snapshot $SnapshotRoot
    Restore-ElevatedTaskSnapshot $SnapshotRoot
    [pscustomobject]@{ ok = $true; restored = $true; snapshotRoot = (Resolve-FullPath $SnapshotRoot) } | ConvertTo-Json -Compress
    exit 0
}
if ($PreflightOnly) {
    if ($SnapshotRoot) { Save-Snapshot $SnapshotRoot }
    [pscustomobject]@{ ok = $true; preflight = $true; startup = $startupOwnership; legacyStartup = $legacyOwnership } | ConvertTo-Json -Compress
    exit 0
}
if ($RemoveOwnedStartup) {
    if ($startupOwnership -eq "owned") { Remove-Item -LiteralPath $startupPath -Force }
    if ($legacyOwnership -eq "owned") { Remove-Item -LiteralPath $legacyStartupPath -Force }
    if ((Get-ShortcutOwnership $startupPath $allowedTargets $install) -ne "absent" -or
        (Get-ShortcutOwnership $legacyStartupPath $allowedTargets $install) -ne "absent") {
        throw "Owned RabiRoute Startup shortcut removal could not be verified."
    }
    [pscustomobject]@{ ok = $true; removedOwnedStartup = $true } | ConvertTo-Json -Compress
    exit 0
}

if ($PreserveAutostart) {
    Assert-PreservedAutostart $SnapshotRoot
    [pscustomobject]@{ ok = $true; autostartPreserved = $true } | ConvertTo-Json -Compress
    exit 0
}

$settings = [pscustomobject][ordered]@{}
if (Test-Path -LiteralPath $settingsPath -PathType Leaf) {
    $parsed = Get-Content -LiteralPath $settingsPath -Raw -Encoding UTF8 | ConvertFrom-Json
    if ($null -eq $parsed -or $parsed -isnot [pscustomobject]) {
        throw "Desktop settings must contain one JSON object."
    }
    $settings = $parsed
}
if (-not (Test-Path -LiteralPath $hostPath -PathType Leaf)) { throw "RabiRouteHost.exe is unavailable after payload installation." }

$settingsExisted = Test-Path -LiteralPath $settingsPath -PathType Leaf
$settingsBytes = if ($settingsExisted) { [IO.File]::ReadAllBytes($settingsPath) } else { $null }
$startupExisted = Test-Path -LiteralPath $startupPath -PathType Leaf
$startupBytes = if ($startupExisted) { [IO.File]::ReadAllBytes($startupPath) } else { $null }
$legacyExisted = Test-Path -LiteralPath $legacyStartupPath -PathType Leaf
$legacyBytes = if ($legacyExisted) { [IO.File]::ReadAllBytes($legacyStartupPath) } else { $null }
$settingsTemporary = "$settingsPath.$PID.$([guid]::NewGuid().ToString('N')).tmp"
$shortcutTemporary = "$startupPath.$PID.$([guid]::NewGuid().ToString('N')).tmp.lnk"

try {
    [IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($settingsPath)) | Out-Null
    [IO.Directory]::CreateDirectory($startupDirectory) | Out-Null
    if ($settings.PSObject.Properties.Name -contains "autostart") {
        $settings.autostart = ($Enabled -eq "true")
    } else {
        $settings | Add-Member -NotePropertyName autostart -NotePropertyValue ($Enabled -eq "true")
    }
    $json = ($settings | ConvertTo-Json -Depth 100) + "`n"
    Write-BytesDurably $settingsTemporary ([Text.UTF8Encoding]::new($false).GetBytes($json))
    Replace-File $settingsTemporary $settingsPath

    if ($elevatedTask) {
        Invoke-ElevatedHostAutostart $Enabled
        if ($startupOwnership -eq 'owned') { Remove-Item -LiteralPath $startupPath -Force }
    } elseif ($Enabled -eq "true") {
        $shell = New-Object -ComObject WScript.Shell
        $shortcut = $shell.CreateShortcut($shortcutTemporary)
        $shortcut.TargetPath = $hostPath
        $shortcut.Arguments = ""
        $shortcut.WorkingDirectory = $install
        $shortcut.IconLocation = (Join-Path $install "assets\rabiroute-icon.ico") + ",0"
        $shortcut.Save()
        Replace-File $shortcutTemporary $startupPath
    } elseif ($startupOwnership -eq "owned") {
        Remove-Item -LiteralPath $startupPath -Force
    }
    if ($legacyOwnership -eq "owned") { Remove-Item -LiteralPath $legacyStartupPath -Force }

    $verified = Get-Content -LiteralPath $settingsPath -Raw -Encoding UTF8 | ConvertFrom-Json
    if ($verified.autostart -isnot [bool] -or $verified.autostart -ne ($Enabled -eq "true")) {
        throw "Desktop autostart setting verification failed."
    }
    $projected = Get-ShortcutOwnership $startupPath @($hostPath) $install
    if (($Enabled -eq "true" -and -not $elevatedTask -and $projected -ne "owned") -or (($Enabled -eq "false" -or $elevatedTask) -and $projected -ne "absent")) {
        throw "Host-only startup shortcut verification failed."
    }
    if ((Get-ShortcutOwnership $legacyStartupPath $allowedTargets $install) -ne "absent") {
        throw "Legacy desktop startup shortcut remained after reconciliation."
    }
} catch {
    $originalFailure = $_.Exception
    $rollbackFailures = [Collections.Generic.List[Exception]]::new()
    # Restore all owned projections even when the task command itself fails.
    $restoreActions = @(
        { if ($elevatedTask) {
            $previousEnabled = if ($elevatedTask.Triggers[0].Enabled) { 'true' } else { 'false' }
            Invoke-ElevatedHostAutostart $previousEnabled
        } },
        { if ($settingsExisted) { [IO.File]::WriteAllBytes($settingsPath, $settingsBytes) } elseif (Test-Path -LiteralPath $settingsPath) { Remove-Item -LiteralPath $settingsPath -Force -ErrorAction Stop } },
        { if ($startupExisted) { [IO.File]::WriteAllBytes($startupPath, $startupBytes) } elseif (Test-Path -LiteralPath $startupPath) { Remove-Item -LiteralPath $startupPath -Force -ErrorAction Stop } },
        { if ($legacyExisted) { [IO.File]::WriteAllBytes($legacyStartupPath, $legacyBytes) } elseif (Test-Path -LiteralPath $legacyStartupPath) { Remove-Item -LiteralPath $legacyStartupPath -Force -ErrorAction Stop } }
    )
    foreach ($restoreAction in $restoreActions) {
        try { & $restoreAction } catch { $rollbackFailures.Add($_.Exception) }
    }
    if ($rollbackFailures.Count) {
        $rollbackFailures.Insert(0, $originalFailure)
        throw [AggregateException]::new('Autostart update failed; one or more restoration actions also failed.', $rollbackFailures.ToArray())
    }
    throw $originalFailure
} finally {
    Remove-Item -LiteralPath $settingsTemporary -Force -ErrorAction SilentlyContinue
    Remove-Item -LiteralPath $shortcutTemporary -Force -ErrorAction SilentlyContinue
}

[pscustomobject]@{ ok = $true; autostart = ($Enabled -eq "true"); settingsPath = $settingsPath; startupPath = $startupPath } | ConvertTo-Json -Compress
