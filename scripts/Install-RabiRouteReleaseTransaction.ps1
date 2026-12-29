param(
    [Parameter(Mandatory = $true)][string]$InstallRoot,
    [string]$PortableZip = "",
    [string[]]$ComponentArchive = @(),
    [string]$ComponentArchiveJsonFile = "",
    [string]$ComponentsInstalled = "",
    [Parameter(Mandatory = $true)][string]$ExpectedReleaseId,
    [Parameter(Mandatory = $true)][string]$StopHostScript,
    [Parameter(Mandatory = $true)][string]$LegacyMigrationScript,
    [Parameter(Mandatory = $true)][string]$LegacyTaskMigrationScript,
    [Parameter(Mandatory = $true)][string]$AutostartScript,
    [ValidateSet("true", "false")][string]$AutostartEnabled = "false",
    [switch]$PreserveAutostart,
    [switch]$ReuseVerifiedRelease,
    [switch]$RecoverOnly,
    [ValidateSet("", "after-recovery", "after-stage", "after-legacy-task-remove", "after-legacy-task-remove-before-journal", "after-version-move-before-journal", "before-pointer", "after-bootstrap", "after-pointer", "after-autostart-before-journal", "after-autostart")][string]$FaultPoint = "",
    [string]$TestSelfTestScript,
    [string]$TestLegacyTaskStorePath,
    [switch]$RespectPowerShellExecutionPolicy
)

$ErrorActionPreference = "Stop"
$AppId = "io.rabiroute.windows"
. (Join-Path $PSScriptRoot "windows-release-component-selection.ps1")

$helperPowerShell = @("-NoProfile", "-NonInteractive")
if (-not $RespectPowerShellExecutionPolicy) { $helperPowerShell += @("-ExecutionPolicy", "Bypass") }
$helperPowerShell += "-File"

function Full([string]$Path) { [IO.Path]::GetFullPath($Path).TrimEnd('\') }
function Get-InstallMutexName([string]$NormalizedInstallRoot) {
    $bytes = [Text.UTF8Encoding]::new($false).GetBytes($NormalizedInstallRoot.ToLowerInvariant())
    $sha = [Security.Cryptography.SHA256]::Create()
    try { $digest = ([BitConverter]::ToString($sha.ComputeHash($bytes))).Replace('-','').ToLowerInvariant() }
    finally { $sha.Dispose() }
    return "Local\RabiRoute.Install.$($digest.Substring(0, 32))"
}
function Enter-InstallMutex([string]$NormalizedInstallRoot) {
    $mutex = [Threading.Mutex]::new($false, (Get-InstallMutexName $NormalizedInstallRoot))
    $acquired = $false
    try {
        try { $acquired = $mutex.WaitOne(0) }
        catch [Threading.AbandonedMutexException] { $acquired = $true }
        if (-not $acquired) { throw "Another RabiRoute install or Developer activation is already mutating this installation." }
        return $mutex
    } catch {
        if (-not $acquired) { $mutex.Dispose() }
        throw
    }
}
function Is-Under([string]$Child, [string]$Parent) {
    $c = (Full $Child) + '\'; $p = (Full $Parent) + '\'
    $c.StartsWith($p, [StringComparison]::OrdinalIgnoreCase)
}
function Move-DirectoryWithRetry([string]$Source, [string]$Destination, [string]$Label) {
    $lastFailure = $null
    for ($attempt = 1; $attempt -le 60; $attempt++) {
        try {
            [IO.Directory]::Move($Source, $Destination)
            return
        } catch { $lastFailure = $_.Exception }
        if (-not (Test-Path -LiteralPath $Source) -and (Test-Path -LiteralPath $Destination -PathType Container)) { return }
        Start-Sleep -Milliseconds 500
    }
    throw [IO.IOException]::new("$Label remained blocked after 30 seconds: $Source", $lastFailure)
}
function Write-Durable([string]$Path, [byte[]]$Bytes) {
    $stream = [IO.FileStream]::new($Path, [IO.FileMode]::Create, [IO.FileAccess]::Write, [IO.FileShare]::None, 4096, [IO.FileOptions]::WriteThrough)
    try { $stream.Write($Bytes, 0, $Bytes.Length); $stream.Flush($true) } finally { $stream.Dispose() }
}
function Replace-ReleaseFile([string]$Source, [string]$Destination) {
    for ($attempt = 1; $attempt -le 13; $attempt++) {
        try {
            [IO.File]::Replace($Source, $Destination, [System.Management.Automation.Language.NullString]::Value, $true)
            return
        } catch {
            $failure = $_.Exception
            while ($failure.InnerException) { $failure = $failure.InnerException }
            # These Win32 errors leave both original names intact. The 1176 and
            # 1177 failures may already have moved one file and need recovery.
            if ($attempt -eq 13 -or $failure -isnot [IO.IOException] -or $failure.HResult -notin @(0x80070020, 0x80070021, 0x80070497) -or
                -not [IO.File]::Exists($Source) -or -not [IO.File]::Exists($Destination)) { throw }
            Start-Sleep -Milliseconds 250
        }
    }
}
function Write-JsonDurable([string]$Path, [object]$Value) {
    $tmp = "$Path.$PID.$([guid]::NewGuid().ToString('N')).tmp"
    Write-Durable $tmp ([Text.UTF8Encoding]::new($false).GetBytes(($Value | ConvertTo-Json -Depth 20) + "`n"))
    if (Test-Path -LiteralPath $Path -PathType Leaf) {
        Replace-ReleaseFile $tmp $Path
    } else { [IO.File]::Move($tmp, $Path) }
}
function ConvertTo-WindowsArgument([AllowEmptyString()][string]$Value) {
    # Start-Process joins ArgumentList with spaces, so supply one CRT-quoted
    # command line. Backslashes only escape quotes (including our closing quote).
    $quoted = [Text.StringBuilder]::new()
    [void]$quoted.Append('"')
    $slashes = 0
    foreach ($character in $Value.ToCharArray()) {
        if ($character -eq '\') { $slashes++; continue }
        if ($character -eq '"') {
            [void]$quoted.Append(('\' * (2 * $slashes + 1)))
        } else {
            [void]$quoted.Append(('\' * $slashes))
        }
        [void]$quoted.Append($character)
        $slashes = 0
    }
    [void]$quoted.Append(('\' * (2 * $slashes)))
    [void]$quoted.Append('"')
    return $quoted.ToString()
}
function Repair-ChildProcessEnvironment {
    # .NET Framework enumerates case-sensitive names, but Start-Process copies
    # them into a case-insensitive dictionary when redirecting output. Validate
    # every group before changing this process; never choose between values.
    $groups = [Collections.Generic.Dictionary[string,object]]::new([StringComparer]::OrdinalIgnoreCase)
    foreach ($entry in [Environment]::GetEnvironmentVariables().GetEnumerator()) {
        $name = [string]$entry.Key
        if (-not $groups.ContainsKey($name)) { $groups.Add($name, [Collections.Generic.List[object]]::new()) }
        $groups[$name].Add($entry)
    }
    foreach ($entries in $groups.Values) {
        foreach ($entry in $entries) {
            if (-not [string]::Equals([string]$entry.Value, [string]$entries[0].Value, [StringComparison]::Ordinal)) {
                throw "Conflicting case-insensitive environment variable: $($entries[0].Key). Align its values in the launching environment and retry. Values are not logged."
            }
        }
    }
    foreach ($entries in $groups.Values) {
        # Windows removes one case-insensitive match at a time. Leave one
        # original entry untouched, including an explicitly empty value.
        for ($i = 1; $i -lt $entries.Count; $i++) {
            [Environment]::SetEnvironmentVariable([string]$entries[0].Key, $null, 'Process')
        }
    }
}
function Invoke-Checked([string]$File, [string[]]$Arguments, [string]$Label) {
    # All callers run after candidate/backup creation; never fall back to a
    # shared temp directory or a previous transaction's evidence directory.
    if (-not $transactionRoot -or -not (Test-Path -LiteralPath $transactionRoot -PathType Container)) {
        throw "$Label failed before launch: transaction evidence directory is unavailable."
    }
    $id = [guid]::NewGuid().ToString('N')
    $stdout = Join-Path $transactionRoot "$id.stdout.txt"
    $stderr = Join-Path $transactionRoot "$id.stderr.txt"
    $start = @{
        FilePath=$File; Wait=$true; PassThru=$true; WindowStyle='Hidden'
        RedirectStandardOutput=$stdout; RedirectStandardError=$stderr
    }
    if ($Arguments.Count) { $start.ArgumentList = (($Arguments | ForEach-Object { ConvertTo-WindowsArgument $_ }) -join ' ') }
    try {
        Repair-ChildProcessEnvironment
        $process = Start-Process @start
    }
    catch {
        $launchError = Join-Path $transactionRoot "$id.launch-error.txt"
        [IO.File]::WriteAllText($launchError, ($_.Exception.ToString() + "`n" + $_.InvocationInfo.PositionMessage + "`n" + $_.ScriptStackTrace))
        throw "$Label failed before exit. stdout=$stdout; stderr=$stderr; launchError=$launchError"
    }
    if ($null -eq $process.ExitCode) { throw "$Label failed with ExitCode=unknown. stdout=$stdout; stderr=$stderr" }
    if ($process.ExitCode -ne 0) {
        # The journal receives this summary, not potentially sensitive output.
        throw "$Label failed with ExitCode=$($process.ExitCode). stdout=$stdout; stderr=$stderr"
    }
}
function Invoke-BootstrapSelfTest([string]$Bootstrap, [string]$Label) {
    if ($TestSelfTestScript) {
        Invoke-Checked "powershell.exe" ($helperPowerShell + @($TestSelfTestScript,"-Bootstrap",$Bootstrap)) $Label
    } else { Invoke-Checked $Bootstrap @("--self-test") $Label }
}
function Invoke-LegacyTaskMigration([string]$Mode, [string]$BackupRoot = "") {
    $arguments = $helperPowerShell + @($LegacyTaskMigrationScript,"-Mode",$Mode)
    if ($RespectPowerShellExecutionPolicy) { $arguments += "-RespectPowerShellExecutionPolicy" }
    if ($BackupRoot) { $arguments += @("-BackupRoot",$BackupRoot) }
    if ($TestLegacyTaskStorePath) { $arguments += @("-TaskStorePath",$TestLegacyTaskStorePath) }
    & powershell.exe @arguments | Out-Null
    if ($LASTEXITCODE -ne 0) { throw "Legacy wearable task $Mode failed with ExitCode=$LASTEXITCODE." }
}
function Get-RecoveryTaskBackup($Previous, [string]$PreviousRoot) {
    $path = Full (Join-Path $PreviousRoot "backup\legacy-wearable-task")
    if ((Full ([string]$Previous.legacyTaskBackupRoot)) -ne $path) {
        throw "Transaction journal references an unsafe legacy task backup root."
    }
    return $path
}
function Invoke-Autostart([switch]$Preflight, [switch]$Restore, [string]$SnapshotRoot = "") {
    $arguments = $helperPowerShell + @($AutostartScript,"-InstallRoot",$install,"-Enabled",$AutostartEnabled)
    if ($Preflight) { $arguments += "-PreflightOnly" }
    if ($Restore) { $arguments += "-RestoreSnapshot" }
    elseif ($PreserveAutostart) { $arguments += "-PreserveAutostart" }
    if ($SnapshotRoot) { $arguments += @("-SnapshotRoot",$SnapshotRoot) }
    & powershell.exe @arguments | Out-Null
    $label = if ($Restore) { "Autostart rollback" } elseif ($Preflight) { "Autostart preflight" } else { "Autostart commit" }
    if ($LASTEXITCODE -ne 0) { throw "$label failed with ExitCode=$LASTEXITCODE." }
}
function Assert-NoReparse([string]$Root) {
    # Enumerate one directory at a time. Reject links before descending, even
    # for hidden entries. Avoid constructing a PowerShell provider object for
    # every file in every archive already expanded.
    $pending = [Collections.Generic.Stack[IO.DirectoryInfo]]::new()
    $pending.Push([IO.DirectoryInfo]::new($Root))
    while ($pending.Count) {
        $directory = $pending.Pop()
        if ($directory.Attributes -band [IO.FileAttributes]::ReparsePoint) {
            throw "Candidate contains a reparse point: $($directory.FullName)"
        }
        foreach ($entry in $directory.EnumerateFileSystemInfos()) {
            if ($entry.Attributes -band [IO.FileAttributes]::ReparsePoint) {
                throw "Candidate contains a reparse point: $($entry.FullName)"
            }
            if ($entry -is [IO.DirectoryInfo]) { $pending.Push($entry) }
        }
    }
}
function Get-Sha256File([string]$Path) {
    $stream = [IO.File]::OpenRead($Path)
    $sha = [Security.Cryptography.SHA256]::Create()
    try { return ([BitConverter]::ToString($sha.ComputeHash($stream))).Replace('-','').ToLowerInvariant() }
    finally { $sha.Dispose(); $stream.Dispose() }
}
# Use the framework ZIP reader directly. The Windows inbox tar on some builds
# loses characters when opening Unicode archive and destination paths.
function Expand-ReleaseArchive([string]$LiteralPath, [string]$DestinationPath) {
    [IO.Directory]::CreateDirectory($DestinationPath) | Out-Null
    Assert-NoReparse $DestinationPath
    Add-Type -AssemblyName System.IO.Compression.FileSystem
    [IO.Compression.ZipFile]::ExtractToDirectory($LiteralPath, $DestinationPath, [Text.Encoding]::UTF8)
    # The next archive checks this tree before writing. Read-Candidate checks
    # it after the last archive, before reading any of its contents.
}
function Read-Candidate([string]$Candidate, [string]$Expected) {
    Assert-NoReparse $Candidate
    $allowedRoot = [Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
    foreach ($name in @("RabiRouteHost.exe","current.json","versions","components.json")) { [void]$allowedRoot.Add($name) }
    foreach ($entry in Get-ChildItem -LiteralPath $Candidate -Force) {
        if (-not $allowedRoot.Contains($entry.Name)) { throw "Candidate distribution contains an unowned root entry: $($entry.Name)" }
    }
    $candidateVersions = @(Get-ChildItem -LiteralPath (Join-Path $Candidate "versions") -Directory -Force)
    if ($candidateVersions.Count -ne 1 -or $candidateVersions[0].Name -ne $Expected) { throw "Candidate versions/ must contain exactly the fenced release." }
    foreach ($private in @("data", "logs", "recordings", "transcripts")) {
        if (Test-Path -LiteralPath (Join-Path $Candidate $private)) { throw "Candidate contains private/runtime root: $private" }
    }
    $pointerPath = Join-Path $Candidate "current.json"
    $bootstrap = Join-Path $Candidate "RabiRouteHost.exe"
    if (-not (Test-Path -LiteralPath $pointerPath -PathType Leaf) -or -not (Test-Path -LiteralPath $bootstrap -PathType Leaf)) { throw "Candidate lacks bootstrap or current.json." }
    $pointer = Get-Content -LiteralPath $pointerPath -Raw -Encoding UTF8 | ConvertFrom-Json
    if ($pointer.schemaVersion -ne 1 -or [string]$pointer.appId -ne $AppId -or [string]$pointer.releaseId -ne $Expected) { throw "Candidate pointer identity mismatch." }
    $expectedVersionPath = "versions/$Expected"
    if ([string]$pointer.versionPath -ne $expectedVersionPath -or [IO.Path]::IsPathRooted([string]$pointer.versionPath)) { throw "Candidate versionPath is not canonical." }
    $version = Full (Join-Path $Candidate ([string]$pointer.versionPath))
    if (-not (Is-Under $version (Join-Path $Candidate "versions"))) { throw "Candidate versionPath escapes versions/." }
    $manifestPath = Join-Path $version "release-manifest.json"
    $manifest = Get-Content -LiteralPath $manifestPath -Raw -Encoding UTF8 | ConvertFrom-Json
    if ($manifest.schemaVersion -ne 1 -or [string]$manifest.appId -ne $AppId -or [string]$manifest.releaseId -ne $Expected -or [string]$manifest.payloadSha256 -ne [string]$pointer.payloadSha256) { throw "Pointer and release manifest do not fence the same payload." }
    $required = @("RabiRouteHost.Core.dll", "node.exe", "dist/manager.js", "ribiwebgui/dist/index.html", "desktop-runtime/main.py", "desktop-runtime/python/python.exe")
    # Components the user declined are allowed to be absent from the candidate.
    # The omission set is derived from components.json plus the installer's
    # component selection, so a skipped archive never weakens hashing for files
    # that were actually installed.
    $omittedPrefixes = @()
    if ($ComponentsInstalled) {
        $componentStatePath = Join-Path $Candidate "components.json"
        if (-not (Test-Path -LiteralPath $componentStatePath -PathType Leaf)) { throw "Component selection was supplied but components.json is missing from the release." }
        $componentState = Get-Content -LiteralPath $componentStatePath -Raw -Encoding UTF8 | ConvertFrom-Json
        $definitionPath = Join-Path $PSScriptRoot "windows-release-components.json"
        $definition = Get-Content -LiteralPath $definitionPath -Raw -Encoding UTF8 | ConvertFrom-Json
        if ($definition.schemaVersion -ne 1 -or $componentState.schemaVersion -ne 1 -or [string]$componentState.releaseId -cne $Expected) { throw "Component definition or release identity is invalid." }
        $trusted = @{}; $observed = @{}; $trustedPrefixes = [Collections.Generic.List[object]]::new()
        foreach ($component in @($definition.components)) {
            $id = [string]$component.id
            if ($id -cnotmatch '^[a-z][a-z0-9-]*$' -or $trusted.ContainsKey($id) -or $component.required -isnot [bool] -or $component.manifestPrefixes -isnot [array]) { throw "Trusted component definition is invalid." }
            foreach ($prefix in @($component.manifestPrefixes)) {
                if ($prefix -isnot [string] -or $prefix -cnotmatch '^[A-Za-z0-9@._*-]+(/[A-Za-z0-9@._*-]+)*/?$' -or $prefix.Split('/') -contains '.' -or $prefix.Split('/') -contains '..' -or
                    ($prefix.Contains('*') -and $prefix -cne $WindowsComputerAssemblyRule -and $prefix -cnotmatch '^dist/plugins/packages/[A-Za-z0-9._-]+/\*/[A-Za-z0-9@._/-]+$')) { throw "Trusted component prefix is invalid." }
                foreach ($other in $trustedPrefixes) {
                    if ([string]::Equals($prefix, $other.prefix, [StringComparison]::OrdinalIgnoreCase) -or
                        ($prefix -ceq $WindowsComputerAssemblyRule -and $other.prefix -match $WindowsComputerAssemblyPath) -or
                        ($other.prefix -ceq $WindowsComputerAssemblyRule -and $prefix -match $WindowsComputerAssemblyPath) -or
                        ($other.prefix.EndsWith('/') -and $prefix.StartsWith($other.prefix, [StringComparison]::OrdinalIgnoreCase) -and ($component.required -or (-not $other.required -and $component.parent -cne $other.id))) -or
                        ($prefix.EndsWith('/') -and $other.prefix.StartsWith($prefix, [StringComparison]::OrdinalIgnoreCase) -and ($other.required -or (-not $component.required -and $other.parent -cne $id)))) {
                        throw "Trusted component paths overlap."
                    }
                }
                $trustedPrefixes.Add(@{ prefix = $prefix; required = $component.required; id = $id; parent = $component.parent })
            }
            $trusted[$id] = $component
        }
        if (-not $trusted.ContainsKey("core") -or -not [bool]$trusted["core"].required -or @($trusted["core"].manifestPrefixes).Count -ne 0) { throw "Trusted core component is missing." }
        foreach ($component in @($componentState.components)) {
            $id = [string]$component.id
            if (-not $id -or $observed.ContainsKey($id) -or -not $trusted.ContainsKey($id)) { throw "Component manifest contains unknown or duplicate identity." }
            $expectedComponent = $trusted[$id]
            if ($component.required -isnot [bool] -or $component.required -ne $expectedComponent.required) { throw "Component required flag differs from trusted definition: $id" }
            $actualPrefixes = @($component.manifestPrefixes); $expectedPrefixes = @($expectedComponent.manifestPrefixes)
            if ($actualPrefixes.Count -ne $expectedPrefixes.Count) { throw "Component prefix count differs from trusted definition: $id" }
            for ($i = 0; $i -lt $expectedPrefixes.Count; $i++) {
                if ([string]$actualPrefixes[$i] -cne [string]$expectedPrefixes[$i]) { throw "Component prefix differs from trusted definition: $id" }
            }
            $observed[$id] = $true
        }
        if ($observed.Count -ne $trusted.Count) { throw "Component manifest is missing a trusted definition." }
        $omittedPrefixes = @(Get-WindowsReleaseOmittedPrefixes $trusted $ComponentsInstalled)
    }
    $seen = [Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
    foreach ($entry in @($manifest.files)) {
        $relative = [string]$entry.path
        if (-not $relative -or $relative.Contains('\') -or $relative.StartsWith('/') -or $relative.Split('/') -contains '..' -or -not $seen.Add($relative)) { throw "Manifest contains an unsafe or duplicate path: $relative" }
        $file = Full (Join-Path $version ($relative -replace '/', '\'))
        if (-not (Is-Under $file $version)) { throw "Manifest file escaped: $relative" }
        if (-not (Test-Path -LiteralPath $file -PathType Leaf)) {
            if (Test-WindowsReleaseComponentOmitted $relative $omittedPrefixes) { continue }
            throw "Manifest file is missing: $relative"
        }
        $item = Get-Item -LiteralPath $file
        if ($item.Length -ne [long]$entry.size) { throw "Manifest size mismatch: $relative" }
        if ((Get-Sha256File $file) -ne ([string]$entry.sha256).ToLowerInvariant()) { throw "Manifest hash mismatch: $relative" }
    }
    foreach ($relative in $required) {
        if (-not $seen.Contains($relative)) { throw "Required version payload file is missing from manifest: $relative" }
        if (Test-WindowsReleaseComponentOmitted $relative $omittedPrefixes) { throw "Required version payload file belongs to a skipped component: $relative" }
    }
    $actual = @(Get-ChildItem -LiteralPath $version -Recurse -File -Force | ForEach-Object { $_.FullName.Substring($version.Length + 1).Replace('\','/') } | Where-Object { $_ -ne 'release-manifest.json' })
    foreach ($relative in $actual) { if (-not $seen.Contains($relative)) { throw "Version payload contains an unmanifested file: $relative" } }
    $canonical = [Text.StringBuilder]::new()
    foreach ($entry in @($manifest.files)) {
        [void]$canonical.Append(([string]$entry.path) + "`0" + ([long]$entry.size) + "`0" + ([string]$entry.sha256).ToLowerInvariant() + "`n")
    }
    $bytes = [Text.UTF8Encoding]::new($false).GetBytes($canonical.ToString())
    $sha = [Security.Cryptography.SHA256]::Create()
    try { $computedPayload = ([BitConverter]::ToString($sha.ComputeHash($bytes))).Replace('-','').ToLowerInvariant() } finally { $sha.Dispose() }
    $computedRelease = "$([string]$manifest.packageVersion)-$($computedPayload.Substring(0,12))"
    if ($computedPayload -ne ([string]$manifest.payloadSha256).ToLowerInvariant() -or $computedRelease -ne $Expected) { throw "Canonical payload identity does not match manifest/releaseId." }
    return [pscustomobject]@{ pointer = $pointer; version = $version; bootstrap = $bootstrap }
}
function Assert-IdenticalRelease([string]$Verified, [string]$Existing) {
    # The existing directory belongs to the prior installation. Require an
    # exact match with the already verified, component-specific candidate.
    Assert-NoReparse $Existing
    $expected = @(Get-ChildItem -LiteralPath $Verified -Recurse -Force -File)
    $actual = @(Get-ChildItem -LiteralPath $Existing -Recurse -Force -File)
    if ($actual.Count -ne $expected.Count) { throw "Existing release has a different file set." }
    foreach ($file in $expected) {
        $relative = $file.FullName.Substring($Verified.Length + 1)
        $target = Join-Path $Existing $relative
        if (-not (Test-Path -LiteralPath $target -PathType Leaf) -or
            (Get-Item -LiteralPath $target).Length -ne $file.Length -or
            (Get-Sha256File $target) -ne (Get-Sha256File $file.FullName)) {
            throw "Existing release differs from the verified candidate: $relative"
        }
    }
}
function Assert-RecoveryPointer([string]$Path, [string]$ExpectedReleaseId = "") {
    $pointer = Get-Content -LiteralPath $Path -Raw -Encoding UTF8 | ConvertFrom-Json
    $releaseId = [string]$pointer.releaseId
    if ($pointer.schemaVersion -ne 1 -or [string]$pointer.appId -cne $AppId -or
        [string]::IsNullOrWhiteSpace($releaseId) -or $releaseId -match '[\\/:]' -or $releaseId -in @(".", "..") -or
        [string]$pointer.versionPath -cne "versions/$releaseId" -or [string]::IsNullOrWhiteSpace([string]$pointer.payloadSha256) -or
        ($ExpectedReleaseId -and $releaseId -cne $ExpectedReleaseId)) {
        throw "Recovery ownership pointer evidence is invalid: $Path"
    }
}
function Test-RecoveryFileEqual([string]$Left, [string]$Right) {
    return ((Get-Item -LiteralPath $Left).Length -eq (Get-Item -LiteralPath $Right).Length -and
        (Get-Sha256File $Left) -ceq (Get-Sha256File $Right))
}
function Assert-RecoveryOwnership([object]$Journal, [string]$Install, [string]$TransactionRoot) {
    # A rolled-back journal can still describe an incomplete rollback. Never
    # discard it, or replay it over a later release, based on state alone.
    if ($Journal.schemaVersion -ne 1 -or $Journal.hadPointer -isnot [bool] -or $Journal.hadBootstrap -isnot [bool] -or
        [string]::IsNullOrWhiteSpace([string]$Journal.releaseId)) {
        throw "Recovery ownership evidence is incomplete."
    }
    foreach ($item in @(
        [pscustomobject]@{ Name="current.json"; Had=$Journal.hadPointer; Pointer=$true },
        [pscustomobject]@{ Name="RabiRouteHost.exe"; Had=$Journal.hadBootstrap; Pointer=$false }
    )) {
        $current = Join-Path $Install $item.Name
        $backup = Join-Path (Join-Path $TransactionRoot "backup") $item.Name
        $candidate = Join-Path (Join-Path $TransactionRoot "candidate") $item.Name
        if ($item.Had) {
            if (-not (Test-Path -LiteralPath $backup -PathType Leaf)) { throw "Recovery ownership backup is missing: $($item.Name)" }
            if ($item.Pointer) { Assert-RecoveryPointer $backup }
        } elseif (Test-Path -LiteralPath $backup) {
            throw "Recovery ownership absence evidence conflicts with backup: $($item.Name)"
        }
        if (-not (Test-Path -LiteralPath $current)) {
            if (-not $item.Had) { continue }
            throw "Recovery ownership current file is missing: $($item.Name)"
        }
        if (-not (Test-Path -LiteralPath $current -PathType Leaf)) { throw "Recovery ownership current entry is not a file: $($item.Name)" }
        if ($item.Pointer) { Assert-RecoveryPointer $current }
        if ($item.Had -and (Test-RecoveryFileEqual $current $backup)) { continue }
        if (-not (Test-Path -LiteralPath $candidate -PathType Leaf)) { throw "Recovery ownership candidate is missing: $($item.Name)" }
        # The candidate pointer remains in staging even after the version moves.
        # Do not infer ownership from releaseId alone or from the incoming ZIP.
        Assert-RecoveryPointer (Join-Path (Join-Path $TransactionRoot "candidate") "current.json") ([string]$Journal.releaseId)
        if (-not (Test-RecoveryFileEqual $current $candidate)) {
            throw "Recovery ownership mismatch: $($item.Name) is neither the transaction backup nor candidate. Evidence retained."
        }
    }
}
function Restore-Previous([string]$Install, [string]$PointerBackup, [string]$BootstrapBackup, [bool]$HadPointer, [bool]$HadBootstrap) {
    $pointer = Join-Path $Install "current.json"; $bootstrap = Join-Path $Install "RabiRouteHost.exe"
    foreach ($item in @(
        [pscustomobject]@{ Had=$HadPointer; Backup=$PointerBackup; Destination=$pointer; Name="pointer" },
        [pscustomobject]@{ Had=$HadBootstrap; Backup=$BootstrapBackup; Destination=$bootstrap; Name="bootstrap" }
    )) {
        if (-not $item.Had) { Remove-Item -LiteralPath $item.Destination -Force -ErrorAction SilentlyContinue; continue }
        if (-not (Test-Path -LiteralPath $item.Backup -PathType Leaf)) { throw "Rollback $($item.Name) backup is missing." }
        # An identical verified destination is already restored, including when disk space is exhausted.
        if ((Test-Path -LiteralPath $item.Destination -PathType Leaf) -and (Test-RecoveryFileEqual $item.Destination $item.Backup)) { continue }
        $temporary = "$($item.Destination).restore.$PID.tmp"
        Write-Durable $temporary ([IO.File]::ReadAllBytes($item.Backup))
        if (Test-Path -LiteralPath $item.Destination -PathType Leaf) {
            Replace-ReleaseFile $temporary $item.Destination
        } else { [IO.File]::Move($temporary, $item.Destination) }
    }
}
function Assert-RestoredPointerReleaseId([string]$Install, [string]$PointerBackup, [bool]$HadPointer) {
    $pointerPath = Join-Path $Install "current.json"
    if (-not $HadPointer) {
        if (Test-Path -LiteralPath $pointerPath) { throw "Rollback left a current pointer where none existed before installation." }
        return
    }
    if (-not (Test-Path -LiteralPath $PointerBackup -PathType Leaf) -or -not (Test-Path -LiteralPath $pointerPath -PathType Leaf)) {
        throw "Rollback current pointer or its backup is missing."
    }
    $expected = [Text.UTF8Encoding]::new($false).GetString([IO.File]::ReadAllBytes($PointerBackup)) | ConvertFrom-Json
    $actual = [Text.UTF8Encoding]::new($false).GetString([IO.File]::ReadAllBytes($pointerPath)) | ConvertFrom-Json
    $expectedReleaseId = [string]$expected.releaseId
    if ($expected.schemaVersion -ne 1 -or [string]$expected.appId -ne $AppId -or [string]::IsNullOrWhiteSpace($expectedReleaseId)) {
        throw "Rollback pointer backup has an invalid application or release identity."
    }
    if ($actual.schemaVersion -ne 1 -or [string]$actual.appId -ne $AppId -or [string]$actual.releaseId -cne $expectedReleaseId) {
        throw "Rollback current pointer releaseId verification failed; expected '$expectedReleaseId'."
    }
}
function Get-RetiredLifecyclePaths {
    return @(
        "RabiRoute-Desktop.exe", "RabiRoute-Tray.exe", "RabiRoute-Tray.new.exe",
        "Start-RabiRoute-Tray.bat", "Start-RabiRoute-Health-Watchdog.bat", "Start-RabiRoute-MessageAdapter-Watchdog.bat",
        "scripts\Install-RabiRoute-HealthWatchdogTask.ps1", "scripts\watch-message-adapters.ps1",
        "scripts\watch-rabiroute-desktop-lifecycle.ps1", "scripts\watch-rabiroute-health-hidden.vbs", "scripts\watch-rabiroute-health.ps1"
    )
}
function Assert-QuarantineJournal([object[]]$Moves, [string]$Install, [string]$QuarantineRoot, [string]$TransactionRoot) {
    $transactionId = Split-Path -Leaf (Full $TransactionRoot)
    $expectedRoot = Full (Join-Path $Install (".rabiroute-quarantine\" + $transactionId + "\legacy-runtime"))
    if ((Full $QuarantineRoot) -ne $expectedRoot) { throw "Transaction journal references an unsafe quarantine root." }
    $allowed = [Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
    foreach ($relative in @((Get-RetiredLifecyclePaths) + @("node.exe", "runtime/node.exe"))) { [void]$allowed.Add($relative.Replace('\','/')) }
    foreach ($move in @($Moves)) {
        $relative = ([string]$move.relative).Replace('\','/')
        if (-not $allowed.Contains($relative)) { throw "Transaction journal references a non-retired quarantine entry: $relative" }
        $expectedSource = Full (Join-Path $Install ($relative -replace '/','\'))
        $expectedDestination = Full (Join-Path $expectedRoot (($relative -replace '/','\') + ".retired"))
        if ((Full ([string]$move.source)) -ne $expectedSource -or (Full ([string]$move.destination)) -ne $expectedDestination) {
            throw "Transaction journal quarantine mapping is not canonical: $relative"
        }
    }
    return $expectedRoot
}
function Restore-Quarantined([object[]]$Moves, [string]$Install, [string]$QuarantineRoot, [string]$TransactionRoot) {
    $QuarantineRoot = Assert-QuarantineJournal $Moves $Install $QuarantineRoot $TransactionRoot
    $items = @($Moves)
    [array]::Reverse($items)
    foreach ($move in $items) {
        $source = Full ([string]$move.source); $destination = Full ([string]$move.destination)
        if (-not (Is-Under $source $Install) -or -not (Is-Under $destination $QuarantineRoot)) { throw "Quarantine journal contains an unsafe path." }
        if (Test-Path -LiteralPath $destination -PathType Leaf) {
            if (Test-Path -LiteralPath $source) { throw "Cannot restore quarantined entry because its source is occupied: $source" }
            [IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($source)) | Out-Null
            [IO.File]::Move($destination, $source)
        } elseif (-not (Test-Path -LiteralPath $source -PathType Leaf)) { throw "Quarantined entry is missing at both source and destination: $source" }
    }
    if ($QuarantineRoot -and (Test-Path -LiteralPath $QuarantineRoot -PathType Container) -and -not (Get-ChildItem -LiteralPath $QuarantineRoot -Recurse -Force -File)) {
        Remove-Item -LiteralPath $QuarantineRoot -Recurse -Force
    }
}
function Test-OwnedLegacyStableNode([string]$Install) {
    # Optional retirement proof, never a new activation requirement. The old
    # stable copy belongs to the previous release, not the newly branded Node.
    try {
        $runtime = Join-Path $Install "runtime"
        $stable = Join-Path $runtime "node.exe"
        $pointerPath = Join-Path $Install "current.json"
        $versions = Join-Path $Install "versions"
        foreach ($path in @($Install, $runtime, $versions, $stable, $pointerPath)) {
            $item = Get-Item -LiteralPath $path -Force -ErrorAction Stop
            if (($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) { return $false }
        }
        if (-not (Test-Path -LiteralPath $stable -PathType Leaf)) { return $false }
        $pointer = Get-Content -LiteralPath $pointerPath -Raw -Encoding UTF8 | ConvertFrom-Json
        $releaseId = [string]$pointer.releaseId
        if ($pointer.schemaVersion -ne 1 -or [string]$pointer.appId -cne $AppId `
            -or -not $releaseId -or $releaseId -match '[\\/:]' -or $releaseId -in @('.', '..') `
            -or [string]$pointer.versionPath -cne "versions/$releaseId" `
            -or [string]$pointer.payloadSha256 -notmatch '^[a-fA-F0-9]{64}$') { return $false }
        $version = Join-Path $versions $releaseId
        $manifestPath = Join-Path $version "release-manifest.json"
        $node = Join-Path $version "node.exe"
        foreach ($path in @($version, $manifestPath, $node)) {
            $item = Get-Item -LiteralPath $path -Force -ErrorAction Stop
            if (($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) { return $false }
        }
        $manifest = Get-Content -LiteralPath $manifestPath -Raw -Encoding UTF8 | ConvertFrom-Json
        if ($manifest.schemaVersion -ne 1 -or [string]$manifest.appId -cne $AppId `
            -or [string]$manifest.releaseId -cne $releaseId `
            -or [string]$manifest.payloadSha256 -ine [string]$pointer.payloadSha256) { return $false }
        $seen = [Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
        $canonical = [Text.StringBuilder]::new()
        $nodeEntry = $null
        foreach ($entry in @($manifest.files)) {
            $relative = [string]$entry.path
            if (-not $relative -or $relative.Contains('\') -or $relative.StartsWith('/') `
                -or $relative.Split('/') -contains '..' -or -not $seen.Add($relative) `
                -or [string]$entry.sha256 -notmatch '^[a-fA-F0-9]{64}$' -or [long]$entry.size -lt 0) { return $false }
            [void]$canonical.Append($relative + "`0" + ([long]$entry.size) + "`0" + ([string]$entry.sha256).ToLowerInvariant() + "`n")
            if ($relative -ceq "node.exe") { $nodeEntry = $entry }
        }
        if ($null -eq $nodeEntry) { return $false }
        $sha = [Security.Cryptography.SHA256]::Create()
        try { $payload = ([BitConverter]::ToString($sha.ComputeHash([Text.UTF8Encoding]::new($false).GetBytes($canonical.ToString())))).Replace('-','').ToLowerInvariant() }
        finally { $sha.Dispose() }
        if ($payload -ine [string]$pointer.payloadSha256 `
            -or "$([string]$manifest.packageVersion)-$($payload.Substring(0,12))" -cne $releaseId) { return $false }
        return ((Get-Item -LiteralPath $node).Length -eq [long]$nodeEntry.size `
            -and (Get-Sha256File $node) -ieq [string]$nodeEntry.sha256 `
            -and (Get-Item -LiteralPath $stable).Length -eq [long]$nodeEntry.size `
            -and (Get-Sha256File $stable) -ieq [string]$nodeEntry.sha256)
    } catch { return $false }
}
function Get-LegacyQuarantinePlan([string]$Install, [string]$Version, [string]$QuarantineRoot) {
    $retired = @(Get-RetiredLifecyclePaths)
    $plan = [Collections.Generic.List[object]]::new()
    foreach ($relative in $retired) {
        $source = Join-Path $Install $relative
        if (Test-Path -LiteralPath $source -PathType Leaf) {
            $plan.Add([pscustomobject]@{ relative=$relative.Replace('\','/'); source=(Full $source); destination=(Full (Join-Path $QuarantineRoot ($relative + ".retired"))); status="planned" })
        }
    }
    $rootNode = Join-Path $Install "node.exe"
    if (Test-Path -LiteralPath $rootNode -PathType Leaf) {
        $packagePath = Join-Path $Install "package.json"
        $oldManager = Join-Path $Install "dist\manager.js"
        $newNode = Join-Path $Version "node.exe"
        $ownedPackage = $false
        if (Test-Path -LiteralPath $packagePath -PathType Leaf) {
            try { $ownedPackage = ((Get-Content -LiteralPath $packagePath -Raw -Encoding UTF8 | ConvertFrom-Json).name -eq "rabiroute") } catch { $ownedPackage = $false }
        }
        if (-not $ownedPackage -or -not (Test-Path -LiteralPath $oldManager -PathType Leaf) -or -not (Test-Path -LiteralPath $newNode -PathType Leaf)) {
            throw "Root node.exe is not provably the old RabiRoute Manager runtime; refusing to quarantine it."
        }
        $plan.Add([pscustomobject]@{ relative="node.exe"; source=(Full $rootNode); destination=(Full (Join-Path $QuarantineRoot "node.exe.retired")); status="planned" })
    }
    if (Test-OwnedLegacyStableNode $Install) {
        $plan.Add([pscustomobject]@{ relative="runtime/node.exe"; source=(Full (Join-Path $Install "runtime\node.exe")); destination=(Full (Join-Path $QuarantineRoot "runtime\node.exe.retired")); status="planned" })
    }
    foreach ($move in $plan) {
        if (Test-Path -LiteralPath $move.destination) { throw "Quarantine destination already exists: $($move.destination)" }
    }
    return @($plan)
}
function Remove-JournalVersionIfOwned([object]$Journal, [string]$Install) {
    $moveState = [string]$Journal.versionMoveState
    if (-not [bool]$Journal.versionCommitted -and $moveState -notin @("planned", "committed")) { return }
    $releaseId = [string]$Journal.releaseId
    if ([string]::IsNullOrWhiteSpace($releaseId) -or $releaseId -ne [IO.Path]::GetFileName($releaseId) -or $releaseId -in @(".", "..")) {
        throw "Transaction journal contains an unsafe releaseId."
    }
    $expected = Full (Join-Path (Join-Path $Install "versions") $releaseId)
    $destination = Full ([string]$Journal.destinationVersion)
    if ($destination -ne $expected) { throw "Transaction journal references a non-canonical version destination." }
    if (-not (Test-Path -LiteralPath $destination -PathType Container)) { return }
    $manifestPath = Join-Path $destination "release-manifest.json"
    if (-not (Test-Path -LiteralPath $manifestPath -PathType Leaf)) { throw "Journal-owned version lacks a release manifest; refusing recovery deletion." }
    $manifest = Get-Content -LiteralPath $manifestPath -Raw -Encoding UTF8 | ConvertFrom-Json
    if ($manifest.schemaVersion -ne 1 -or [string]$manifest.appId -ne $AppId -or [string]$manifest.releaseId -ne $releaseId) {
        throw "Journal-owned version identity does not match the pending transaction."
    }
    Remove-Item -LiteralPath $destination -Recurse -Force
}

$install = Full $InstallRoot
if (-not [IO.Path]::IsPathRooted($install) -or $install -eq (Full ([IO.Path]::GetPathRoot($install)))) { throw "InstallRoot must be an absolute application directory, not a drive root." }
foreach ($script in @($StopHostScript,$LegacyMigrationScript,$LegacyTaskMigrationScript,$AutostartScript)) { if (-not (Test-Path -LiteralPath $script -PathType Leaf)) { throw "Required transaction helper is missing: $script" } }
if (($FaultPoint -or $TestSelfTestScript -or $TestLegacyTaskStorePath) -and $env:RABIROUTE_INSTALL_TRANSACTION_TEST_MODE -ne "1") { throw "Test hooks are forbidden outside explicit transaction test mode." }
# A full portable ZIP or the per-component archives must be supplied. Component
# archives are extracted in order into the same candidate root; the split is
# disjoint, so ordering only affects progress reporting.
$releaseArchives = @()
if ($ComponentArchiveJsonFile) {
    $archiveJson = Get-Content -LiteralPath $ComponentArchiveJsonFile -Raw -Encoding UTF8
    if (-not $archiveJson.Trim().StartsWith("[") -or -not $archiveJson.Trim().EndsWith("]")) { throw "Component archive list must be a JSON array." }
    $parsedArchives = ConvertFrom-Json -InputObject $archiveJson
    if ($parsedArchives -isnot [array] -or $parsedArchives.Count -eq 0) { throw "Component archive list must be a nonempty JSON array." }
    foreach ($archive in $parsedArchives) {
        if ($archive -isnot [string] -or [string]::IsNullOrWhiteSpace($archive)) { throw "Component archive list contains an invalid path." }
        $releaseArchives += $archive
    }
}
if ($PortableZip) { $releaseArchives += $PortableZip }
$releaseArchives += @($ComponentArchive | Where-Object { $_ })
if ($releaseArchives.Count -eq 0) { throw "No release archive was supplied." }
foreach ($archive in $releaseArchives) { if (-not (Test-Path -LiteralPath $archive -PathType Leaf)) { throw "Release archive is missing: $archive" } }
$installMutex = Enter-InstallMutex $install
try {
# Fail closed before creating staging or stopping any process when a foreign
# same-name task occupies the retired product identity.
Invoke-LegacyTaskMigration "Inspect"
[IO.Directory]::CreateDirectory($install) | Out-Null
$journal = Join-Path $install ".rabiroute-install-transaction.json"
if (Test-Path -LiteralPath $journal) {
    $previous = Get-Content -LiteralPath $journal -Raw -Encoding UTF8 | ConvertFrom-Json
    if ([string]$previous.appId -ne $AppId) { throw "Foreign transaction journal blocks installation: $journal" }
    $previousRoot = Full ([string]$previous.transactionRoot)
    $stagingRoot = Join-Path $install ".install-staging"
    if (-not (Is-Under $previousRoot $stagingRoot)) { throw "Transaction journal references an unsafe staging root." }
    $priorPointer = Join-Path $previousRoot "backup\current.json"; $priorBootstrap = Join-Path $previousRoot "backup\RabiRouteHost.exe"
    # Validate both files before ANY recovery mutation, including helpers,
    # quarantine restoration, version deletion, or journal/staging cleanup.
    Assert-RecoveryOwnership $previous $install $previousRoot
    $needsTaskRestore = [string]$previous.legacyTaskMigrationState -in @("planned", "removed")
    if ($RespectPowerShellExecutionPolicy -and $needsTaskRestore) {
        Invoke-LegacyTaskMigration "Inspect" (Get-RecoveryTaskBackup $previous $previousRoot)
    }
    $needsPointerRestore = [string]$previous.state -in @("switching","switched","autostart-applying","autostart-applied","rolled-back")
    $initialPointerRecoveryFailure = $null
    if ($needsPointerRestore) {
        try {
            Restore-Previous $install $priorPointer $priorBootstrap ([bool]$previous.hadPointer) ([bool]$previous.hadBootstrap)
        } catch {
            $initialPointerRecoveryFailure = $_
        }
    }
    $autostartRecoveryFailure = $null
    if ([string]$previous.autostartState -in @("applying", "applied")) {
        try {
            $expectedAutostartSnapshot = Full (Join-Path $previousRoot "backup\autostart")
            if ((Full ([string]$previous.autostartSnapshotRoot)) -ne $expectedAutostartSnapshot) {
                throw "Transaction journal references an unsafe autostart snapshot root."
            }
            Invoke-Autostart -Restore -SnapshotRoot $expectedAutostartSnapshot
        } catch {
            $autostartRecoveryFailure = $_
        }
    }
    $pointerRecoveryFailure = $null
    try {
        if ($needsPointerRestore) {
            # Repeat after the autostart helper so even a failing helper cannot
            # leave current.json or the bootstrap on the candidate release.
            Restore-Previous $install $priorPointer $priorBootstrap ([bool]$previous.hadPointer) ([bool]$previous.hadBootstrap)
        }
        Assert-RestoredPointerReleaseId $install $priorPointer ([bool]$previous.hadPointer)
    } catch {
        $pointerRecoveryFailure = $_
    }
    if ($needsTaskRestore) {
        Invoke-LegacyTaskMigration "Restore" (Get-RecoveryTaskBackup $previous $previousRoot)
    }
    if ($previous.quarantineMoves) { Restore-Quarantined @($previous.quarantineMoves) $install ([string]$previous.quarantineRoot) $previousRoot }
    if (-not $pointerRecoveryFailure) { Remove-JournalVersionIfOwned $previous $install }
    if ($autostartRecoveryFailure -or $pointerRecoveryFailure) {
        $autostartMessage = if ($autostartRecoveryFailure) { $autostartRecoveryFailure.Exception.Message } else { "none" }
        $pointerMessage = if ($pointerRecoveryFailure) {
            $pointerRecoveryFailure.Exception.Message
        } elseif ($initialPointerRecoveryFailure) {
            "initial restore failed but the verified post-autostart restore recovered"
        } else {
            "none"
        }
        throw "Previous install recovery was incomplete. autostart=$autostartMessage pointer=$pointerMessage"
    }
    Remove-Item -LiteralPath $journal -Force
    Remove-Item -LiteralPath $previousRoot -Recurse -Force -ErrorAction SilentlyContinue
    if (Test-Path -LiteralPath $previousRoot) { Write-Verbose "Recovered install staging still contains files: $previousRoot" }
}
if ($RecoverOnly) {
    [pscustomobject]@{ ok=$true; state="recovered" } | ConvertTo-Json -Compress
    return
}
if ($FaultPoint -eq "after-recovery") { exit 95 }
$pointerPath = Join-Path $install "current.json"
$bootstrapPath = Join-Path $install "RabiRouteHost.exe"
# An existing folder can also hold a different application's pointer.
if (Test-Path -LiteralPath $pointerPath) { Assert-RecoveryPointer $pointerPath }
$transactionRoot = Join-Path $install (".install-staging\" + [guid]::NewGuid().ToString("N"))
$transactionId = Split-Path -Leaf $transactionRoot
$quarantineRoot = Join-Path $install (".rabiroute-quarantine\" + $transactionId + "\legacy-runtime")
$candidate = Join-Path $transactionRoot "candidate"
$backup = Join-Path $transactionRoot "backup"
[IO.Directory]::CreateDirectory($candidate) | Out-Null; [IO.Directory]::CreateDirectory($backup) | Out-Null
$hadPointer = Test-Path -LiteralPath $pointerPath -PathType Leaf; $hadBootstrap = Test-Path -LiteralPath $bootstrapPath -PathType Leaf
$pointerBackup = Join-Path $backup "current.json"; $bootstrapBackup = Join-Path $backup "RabiRouteHost.exe"
if ($hadPointer) { Write-Durable $pointerBackup ([IO.File]::ReadAllBytes($pointerPath)) }
if ($hadBootstrap) { Write-Durable $bootstrapBackup ([IO.File]::ReadAllBytes($bootstrapPath)) }
$switched = $false
$versionCommitted = $false
$reuseExisting = $false
$quarantineMoves = @()
$legacyTaskMigrationState = "not-started"
$legacyTaskBackupRoot = Join-Path $backup "legacy-wearable-task"
$autostartState = "not-started"
$autostartSnapshotRoot = Join-Path $backup "autostart"
$destinationVersion = Join-Path (Join-Path $install "versions") $ExpectedReleaseId
function Save-Journal([string]$State, [string]$VersionMoveState, [bool]$VersionIsCommitted, [string]$ErrorMessage = "") {
    # Crash recovery may remove only a directory moved by this transaction.
    if ($reuseExisting) { $VersionMoveState = "not-started"; $VersionIsCommitted = $false }
    $entry = [ordered]@{
        schemaVersion=1; appId=$AppId; state=$State; releaseId=$ExpectedReleaseId
        transactionRoot=$transactionRoot; destinationVersion=$destinationVersion
        versionMoveState=$VersionMoveState; versionCommitted=$VersionIsCommitted
        hadPointer=$hadPointer; hadBootstrap=$hadBootstrap
        quarantineRoot=$quarantineRoot; quarantineMoves=$quarantineMoves
        legacyTaskMigrationState=$legacyTaskMigrationState
        legacyTaskBackupRoot=$legacyTaskBackupRoot
        autostartState=$autostartState
        autostartSnapshotRoot=$autostartSnapshotRoot
    }
    if ($ErrorMessage) { $entry.error = $ErrorMessage }
    Write-JsonDurable $journal $entry
}
try {
    Save-Journal "staging" "not-started" $false
    foreach ($archive in $releaseArchives) {
        Expand-ReleaseArchive -LiteralPath $archive -DestinationPath $candidate
    }
    $release = Read-Candidate $candidate $ExpectedReleaseId
    if ($ReuseVerifiedRelease -and (Test-Path -LiteralPath $destinationVersion)) {
        Assert-IdenticalRelease $release.version $destinationVersion
        $reuseExisting = $true
    }
    if ($ComponentsInstalled) {
        $release.pointer | Add-Member -NotePropertyName componentsInstalled -NotePropertyValue $ComponentsInstalled -Force
        Write-JsonDurable (Join-Path $candidate "current.json") $release.pointer
    }
    if ($FaultPoint -eq "after-stage") { throw "Injected fault after-stage" }
    Invoke-BootstrapSelfTest $release.bootstrap "Candidate bootstrap self-test"
    if ($PreserveAutostart -and (-not $hadPointer -or -not $hadBootstrap)) {
        throw "Preserving autostart requires an existing managed installation."
    }
    Invoke-Autostart -Preflight -SnapshotRoot $autostartSnapshotRoot
    $autostartState = "captured"
    Save-Journal "autostart-snapshot-captured" "not-started" $false
    $legacyTaskMigrationState = "planned"
    Save-Journal "legacy-task-removal-planned" "not-started" $false
    Invoke-LegacyTaskMigration "Remove" $legacyTaskBackupRoot
    if ($FaultPoint -eq "after-legacy-task-remove-before-journal") { exit 96 }
    $legacyTaskMigrationState = "removed"
    Save-Journal "legacy-task-removed" "not-started" $false
    if ($FaultPoint -eq "after-legacy-task-remove") { throw "Injected fault after-legacy-task-remove" }
    Invoke-Checked "powershell.exe" ($helperPowerShell + @($StopHostScript,"-InstallRoot",$install,"-WorkingRoot",$transactionRoot)) "Fenced Host stop"
    Invoke-Checked "powershell.exe" ($helperPowerShell + @($LegacyMigrationScript,"-InstallRoot",$install)) "Legacy lifecycle migration"
    $quarantineMoves = @(Get-LegacyQuarantinePlan $install $release.version $quarantineRoot)
    if ($quarantineMoves.Count) {
        Save-Journal "quarantining" "not-started" $false
        foreach ($move in $quarantineMoves) {
            [IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName([string]$move.destination)) | Out-Null
            [IO.File]::Move([string]$move.source, [string]$move.destination)
            $move.status = "moved"
            Save-Journal "quarantining" "not-started" $false
        }
    }
    $versionsRoot = Join-Path $install "versions"; [IO.Directory]::CreateDirectory($versionsRoot) | Out-Null
    if ($reuseExisting) {
        Assert-IdenticalRelease $release.version $destinationVersion
    } else {
        if (Test-Path -LiteralPath $destinationVersion) { throw "Immutable release already exists; refusing to overwrite: $ExpectedReleaseId" }
        Save-Journal "version-move-planned" "planned" $false
        Move-DirectoryWithRetry $release.version $destinationVersion "Version directory commit"
        if ($FaultPoint -eq "after-version-move-before-journal") { exit 97 }
        $versionCommitted = $true
        Save-Journal "version-committed" "committed" $true
    }
    if ($FaultPoint -eq "before-pointer") { throw "Injected fault before-pointer" }
    Save-Journal "switching" "committed" $true
    Write-Durable "$bootstrapPath.new" ([IO.File]::ReadAllBytes($release.bootstrap))
    Write-Durable "$pointerPath.new" ([IO.File]::ReadAllBytes((Join-Path $candidate "current.json")))
    $switched = $true
    if ($hadBootstrap) {
        Replace-ReleaseFile "$bootstrapPath.new" $bootstrapPath
    } else { [IO.File]::Move("$bootstrapPath.new", $bootstrapPath) }
    if ($FaultPoint -eq "after-bootstrap") { throw "Injected fault after-bootstrap" }
    if ($hadPointer) {
        Replace-ReleaseFile "$pointerPath.new" $pointerPath
    } else { [IO.File]::Move("$pointerPath.new", $pointerPath) }
    Save-Journal "switched" "committed" $true
    if ($FaultPoint -eq "after-pointer") { throw "Injected fault after-pointer" }
    Invoke-BootstrapSelfTest $bootstrapPath "Installed bootstrap self-test"
    if (-not $PreserveAutostart) {
        $autostartState = "applying"
        Save-Journal "autostart-applying" "committed" $true
    }
    Invoke-Autostart -SnapshotRoot $autostartSnapshotRoot
    if ($FaultPoint -eq "after-autostart-before-journal") { exit 98 }
    $autostartState = if ($PreserveAutostart) { "preserved" } else { "applied" }
    Save-Journal "autostart-applied" "committed" $true
    if ($FaultPoint -eq "after-autostart") { throw "Injected fault after-autostart" }
    Remove-Item -LiteralPath $journal -Force
} catch {
    $failure = $_
    $initialPointerRollbackFailure = $null
    if ($switched) {
        try {
            Restore-Previous $install $pointerBackup $bootstrapBackup $hadPointer $hadBootstrap
        } catch {
            $initialPointerRollbackFailure = $_
        }
    }
    $autostartRollbackFailure = $null
    if ($autostartState -in @("applying", "applied")) {
        try {
            Invoke-Autostart -Restore -SnapshotRoot $autostartSnapshotRoot
            $autostartState = "restored"
        } catch {
            $autostartRollbackFailure = $_
        }
    }
    $pointerRollbackFailure = $null
    try {
        if ($switched) {
            # Re-apply the exact backup after autostart rollback, then verify
            # the logical release identity read from current.json.
            Restore-Previous $install $pointerBackup $bootstrapBackup $hadPointer $hadBootstrap
        }
        Assert-RestoredPointerReleaseId $install $pointerBackup $hadPointer
    } catch {
        $pointerRollbackFailure = $_
    }
    if ($versionCommitted -and -not $pointerRollbackFailure) { Remove-Item -LiteralPath $destinationVersion -Recurse -Force -ErrorAction SilentlyContinue }
    if ($quarantineMoves.Count) { Restore-Quarantined $quarantineMoves $install $quarantineRoot $transactionRoot }
    if ($legacyTaskMigrationState -in @("planned", "removed")) {
        Invoke-LegacyTaskMigration "Restore" $legacyTaskBackupRoot
        $legacyTaskMigrationState = "restored"
    }
    Remove-Item -LiteralPath "$pointerPath.new","$bootstrapPath.new" -Force -ErrorAction SilentlyContinue
    $failureMessage = $failure.Exception.Message
    if ($autostartRollbackFailure) {
        $failureMessage += " | autostart rollback: $($autostartRollbackFailure.Exception.Message)"
    }
    if ($pointerRollbackFailure) {
        $failureMessage += " | pointer rollback: $($pointerRollbackFailure.Exception.Message)"
    } elseif ($initialPointerRollbackFailure) {
        $failureMessage += " | initial pointer rollback retried and verified after autostart"
    }
    try {
        Save-Journal "rolled-back" ($(if ($versionCommitted) { "committed" } else { "not-started" })) $versionCommitted $failureMessage
    } catch {
        throw "Install transaction failed and could not record rollback. original=$failureMessage journal=$($_.Exception.Message)"
    }
    if ($autostartRollbackFailure -or $pointerRollbackFailure) {
        $autostartMessage = if ($autostartRollbackFailure) { $autostartRollbackFailure.Exception.Message } else { "none" }
        $pointerMessage = if ($pointerRollbackFailure) { $pointerRollbackFailure.Exception.Message } else { "none" }
        throw "Install transaction failed and rollback was incomplete. original=$($failure.Exception.Message) autostart=$autostartMessage pointer=$pointerMessage"
    }
    throw $failure
}

Remove-Item -LiteralPath $transactionRoot -Recurse -Force -ErrorAction SilentlyContinue
if (Test-Path -LiteralPath $transactionRoot) { Write-Verbose "Committed install staging still contains files: $transactionRoot" }
[pscustomobject]@{ ok=$true; releaseId=$ExpectedReleaseId; state="committed" } | ConvertTo-Json -Compress
}
finally {
    $installMutex.ReleaseMutex()
    $installMutex.Dispose()
}
