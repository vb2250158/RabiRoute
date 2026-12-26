[CmdletBinding()]
param(
    [Parameter(Mandatory = $true)]
    [string]$CandidateRoot,
    [string]$InstallRoot = (Join-Path $env:LOCALAPPDATA "Programs\RabiRoute"),
    [switch]$Preview,
    # Cover Host bootstrap, Manager/Tray readiness and their health admission probes.
    [int]$ReadyTimeoutSeconds = 420
)

$ErrorActionPreference = "Stop"
$ProgressPreference = "SilentlyContinue"

function Get-DeveloperSwitchPlan($Previous, $Candidate, $Status, [string]$Reason) {
    $baseline = [System.Collections.Generic.Dictionary[string,string]]::new([StringComparer]::Ordinal)
    $candidateFiles = [System.Collections.Generic.HashSet[string]]::new([StringComparer]::Ordinal)
    $changed = [System.Collections.Generic.List[string]]::new()
    $comparable = $null -ne $Previous.files -and $null -ne $Candidate.files
    if ($comparable) {
        foreach ($file in $Previous.files) { $baseline[[string]$file.path] = [string]$file.sha256 }
        foreach ($file in $Candidate.files) {
            $path = [string]$file.path
            [void]$candidateFiles.Add($path)
            if ($baseline[$path] -cne [string]$file.sha256) { $changed.Add($path) }
        }
        foreach ($path in $baseline.Keys) { if (-not $candidateFiles.Contains($path)) { $changed.Add($path) } }
    }
    $components = $changed | ForEach-Object {
        switch -Regex ($_) {
            '^RabiRouteHost\.Core\.' { 'hostCore'; break }
            '^dist/plugins/' { 'plugins'; break }
            '^(?:ribiwebgui/dist|dist/web-patches)/' { 'web'; break }
            '^desktop-runtime/|^desktop/tray-task-window/' { 'tray'; break }
            '^apps/rabi-agent/' { 'node'; break }
            '^node\.exe$' { 'nodeRuntime'; break }
            '^scripts/(?:rabilink-|lib/rabilink-)' { 'relay'; break }
            '^dist/' { 'manager'; break }
            default { 'otherReleaseFiles' }
        }
    } | Group-Object | Sort-Object Name | ForEach-Object { @{ owner = $_.Name; changedFiles = $_.Count } }
    return [ordered]@{
        baselineReleaseId = [string]$Previous.releaseId
        candidateReleaseId = [string]$Candidate.releaseId
        applicationGenerationId = [string]$Status.applicationGenerationId
        managerInstanceId = [string]$Status.managerInstanceId
        managerPid = $Status.managerPid
        reason = $Reason
        comparisonAvailable = $comparable
        hostCoreChanged = if ($comparable) { @($changed | Where-Object { $_ -match '^RabiRouteHost\.Core\.' }).Count -gt 0 } else { $null }
        changedComponents = @($components)
        changedPathSample = @($changed | Sort-Object | Select-Object -First 12)
    }
}

function Get-InstallMutexName([string]$NormalizedInstallRoot) {
    $bytes = [Text.UTF8Encoding]::new($false).GetBytes($NormalizedInstallRoot.ToLowerInvariant())
    $sha = [Security.Cryptography.SHA256]::Create()
    try {
        $digest = ([BitConverter]::ToString($sha.ComputeHash($bytes))).Replace('-', '').ToLowerInvariant()
    }
    finally {
        $sha.Dispose()
    }
    return "Local\RabiRoute.Install.$($digest.Substring(0, 32))"
}

function Enter-InstallMutex([string]$NormalizedInstallRoot) {
    $mutex = [Threading.Mutex]::new($false, (Get-InstallMutexName $NormalizedInstallRoot))
    $acquired = $false
    try {
        try {
            $acquired = $mutex.WaitOne(0)
        }
        catch [Threading.AbandonedMutexException] {
            $acquired = $true
        }
        if (-not $acquired) {
            throw "Another RabiRoute install or Developer activation is already mutating this installation."
        }
        return $mutex
    }
    catch {
        if (-not $acquired) { $mutex.Dispose() }
        throw
    }
}

function Get-ContentToken([byte[]]$Content) {
    return [Convert]::ToBase64String($Content)
}

function Get-CurrentPointerReleaseId([string]$CurrentPath) {
    if (-not (Test-Path -LiteralPath $CurrentPath -PathType Leaf)) {
        throw "The installed current pointer is missing: $CurrentPath"
    }
    $pointer = [Text.UTF8Encoding]::new($false).GetString([IO.File]::ReadAllBytes($CurrentPath)) | ConvertFrom-Json
    $releaseId = [string]$pointer.releaseId
    if ($pointer.schemaVersion -ne 1 -or [string]$pointer.appId -ne "io.rabiroute.windows" -or
        [string]::IsNullOrWhiteSpace($releaseId)) {
        throw "The installed current pointer has an invalid application or release identity."
    }
    return $releaseId
}

function Assert-CurrentPointerToken([string]$CurrentPath, [string]$ExpectedToken) {
    if (-not (Test-Path -LiteralPath $CurrentPath -PathType Leaf)) {
        throw "The installed current pointer disappeared during Developer activation."
    }
    $actualToken = Get-ContentToken ([IO.File]::ReadAllBytes($CurrentPath))
    if ($actualToken -cne $ExpectedToken) {
        throw "The installed current pointer changed concurrently; refusing to overwrite it."
    }
}

function Assert-CurrentPointerReleaseId([string]$CurrentPath, [string]$ExpectedReleaseId) {
    $actualReleaseId = Get-CurrentPointerReleaseId $CurrentPath
    if ($actualReleaseId -cne $ExpectedReleaseId) {
        throw "The installed current pointer releaseId is '$actualReleaseId', expected '$ExpectedReleaseId'."
    }
}

function Invoke-HostJson([string]$HostExe, [string[]]$HostArguments) {
    $stdoutPath = Join-Path $env:TEMP ("rabiroute-host-{0}.stdout.json" -f [guid]::NewGuid().ToString("N"))
    $stderrPath = Join-Path $env:TEMP ("rabiroute-host-{0}.stderr.txt" -f [guid]::NewGuid().ToString("N"))
    try {
        $process = Start-Process -FilePath $HostExe -ArgumentList $HostArguments -Wait -PassThru -WindowStyle Hidden `
            -RedirectStandardOutput $stdoutPath -RedirectStandardError $stderrPath
        $stdout = if (Test-Path -LiteralPath $stdoutPath) { [IO.File]::ReadAllText($stdoutPath).Trim() } else { "" }
        $stderr = if (Test-Path -LiteralPath $stderrPath) { [IO.File]::ReadAllText($stderrPath).Trim() } else { "" }
        if (-not $stdout) { throw "Host returned no JSON. ExitCode=$($process.ExitCode); stderr=$stderr" }
        return [pscustomobject]@{ ExitCode = $process.ExitCode; Response = $stdout | ConvertFrom-Json }
    }
    finally {
        if (Test-Path -LiteralPath $stdoutPath) { [IO.File]::Delete($stdoutPath) }
        if (Test-Path -LiteralPath $stderrPath) { [IO.File]::Delete($stderrPath) }
    }
}

function Get-HostStatus([string]$HostExe) {
    return Invoke-HostJson $HostExe @("--command", "status", "--json")
}

function Stop-HostGeneration([string]$HostExe, [object]$Status) {
    if ($Status.Response.state -eq "stopped") { return }
    $fence = if ($Status.Response.applicationGenerationId) {
        [string]$Status.Response.applicationGenerationId
    } else {
        [string]$Status.Response.controlFenceGenerationId
    }
    if (-not $fence) { throw "The active Host did not publish a lifecycle fence." }
    $quit = Invoke-HostJson $HostExe @(
        "--command", "quit", "--application-generation-id", $fence, "--json"
    )
    if ($quit.ExitCode -ne 0 -or $quit.Response.ok -ne $true) {
        throw "Exact generation-fenced Host quit failed."
    }
    $deadline = [DateTime]::UtcNow.AddSeconds(45)
    do {
        $hostProcess = @(Get-CimInstance Win32_Process | Where-Object {
            $_.ExecutablePath -and [IO.Path]::GetFullPath($_.ExecutablePath).Equals(
                [IO.Path]::GetFullPath($HostExe), [StringComparison]::OrdinalIgnoreCase) -and
            $_.CommandLine -notlike "*--command*"
        })
        if ($hostProcess.Count -eq 0) { return }
        Start-Sleep -Milliseconds 250
    } while ([DateTime]::UtcNow -lt $deadline)
    throw "Host did not stop after the fenced quit."
}

function Set-CurrentPointer([string]$CurrentPath, [byte[]]$Content) {
    $temporary = "$CurrentPath.developer.$([guid]::NewGuid().ToString('N')).tmp"
    $backup = "$CurrentPath.developer.$([guid]::NewGuid().ToString('N')).bak"
    [IO.File]::WriteAllBytes($temporary, $Content)
    try {
        [IO.File]::Replace($temporary, $CurrentPath, $backup)
    }
    finally {
        if (Test-Path -LiteralPath $backup) { [IO.File]::Delete($backup) }
        if (Test-Path -LiteralPath $temporary) { [IO.File]::Delete($temporary) }
    }
}

function Get-ProcessExecutablePath([object]$Process) {
    if ($Process.ExecutablePath) { return [string]$Process.ExecutablePath }
    # CIM can omit the path for an elevated Host. Query only its image path,
    # retaining the exact-path and parent-process checks below.
    if (-not ("RabiRouteDeveloperProcessPath" -as [type])) {
        Add-Type -TypeDefinition @'
using System;
using System.Text;
using System.Runtime.InteropServices;
public static class RabiRouteDeveloperProcessPath {
    [DllImport("kernel32.dll", SetLastError=true)] static extern IntPtr OpenProcess(uint access, bool inherit, uint pid);
    [DllImport("kernel32.dll", SetLastError=true, CharSet=CharSet.Unicode)] static extern bool QueryFullProcessImageName(IntPtr process, uint flags, StringBuilder name, ref uint size);
    [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr handle);
    public static string Read(uint pid) {
        IntPtr process = OpenProcess(0x1000, false, pid);
        if (process == IntPtr.Zero) return null;
        try {
            uint length = 32768;
            var name = new StringBuilder((int)length);
            return QueryFullProcessImageName(process, 0, name, ref length) ? name.ToString() : null;
        } finally { CloseHandle(process); }
    }
}
'@
    }
    return [RabiRouteDeveloperProcessPath]::Read([uint32]$Process.ProcessId)
}

function Wait-Ready([string]$HostExe, [string]$CurrentPath, [string]$ExpectedReleaseId, [int]$TimeoutSeconds) {
    $deadline = [DateTime]::UtcNow.AddSeconds($TimeoutSeconds)
    $lastState = "unreachable"
    $lastError = $null
    do {
        Start-Sleep -Milliseconds 500
        try {
            $statusResult = Get-HostStatus $HostExe
            $status = $statusResult.Response
            $lastState = [string]$status.state
            if ($statusResult.ExitCode -ne 0 -or $status.ok -ne $true -or
                $status.state -notin @("healthy", "degraded") -or
                -not $status.applicationGenerationId -or -not $status.managerInstanceId -or
                -not $status.managerBaseUrl -or -not $status.managerPid -or -not $status.trayPid) { continue }
            $meta = Invoke-RestMethod -Uri ($status.managerBaseUrl.TrimEnd("/") + "/meta") -TimeoutSec 10
            if ($meta.applicationGenerationId -ne $status.applicationGenerationId -or
                $meta.managerInstanceId -ne $status.managerInstanceId -or
                $meta.managerBaseUrl -ne $status.managerBaseUrl -or
                [int]$meta.managerRuntime.pid -ne [int]$status.managerPid) { continue }
            $processes = @(Get-CimInstance Win32_Process)
            $hostProcesses = @($processes | Where-Object {
                $_.Name -eq [IO.Path]::GetFileName($HostExe) -and $_.CommandLine -notlike "*--command*"
            } | Where-Object {
                $imagePath = Get-ProcessExecutablePath $_
                $imagePath -and [IO.Path]::GetFullPath($imagePath).Equals(
                    [IO.Path]::GetFullPath($HostExe), [StringComparison]::OrdinalIgnoreCase)
            })
            $manager = @($processes | Where-Object { [int]$_.ProcessId -eq [int]$status.managerPid })
            $tray = @($processes | Where-Object { [int]$_.ProcessId -eq [int]$status.trayPid })
            if ($hostProcesses.Count -ne 1 -or $manager.Count -ne 1 -or $tray.Count -ne 1 -or
                [int]$manager[0].ParentProcessId -ne [int]$hostProcesses[0].ProcessId -or
                [int]$tray[0].ParentProcessId -ne [int]$hostProcesses[0].ProcessId) { continue }
            Assert-CurrentPointerReleaseId $CurrentPath $ExpectedReleaseId
            return [pscustomobject]@{
                Status = $status
                HostPid = [int]$hostProcesses[0].ProcessId
                ManagerCommandLine = [string]$manager[0].CommandLine
            }
        } catch {
            $lastError = $_.Exception.Message
        }
    } while ([DateTime]::UtcNow -lt $deadline)
    $errorSuffix = if ($lastError) { "; last error=$lastError" } else { "" }
    throw "Host did not publish a complete ready generation within $TimeoutSeconds seconds; last state=$lastState$errorSuffix."
}

function Write-ActivationResult($Manifest, $Ready, [bool]$Changed) {
    [pscustomobject]@{
        ok = $true
        channel = "developer"
        changed = $Changed
        releaseId = [string]$Manifest.releaseId
        payloadSha256 = [string]$Manifest.payloadSha256
        applicationGenerationId = [string]$Ready.Status.applicationGenerationId
        managerInstanceId = [string]$Ready.Status.managerInstanceId
        managerBaseUrl = [string]$Ready.Status.managerBaseUrl
        hostPid = [int]$Ready.HostPid
        managerPid = [int]$Ready.Status.managerPid
        trayPid = [int]$Ready.Status.trayPid
    } | ConvertTo-Json -Depth 4
}

$InstallRoot = [IO.Path]::GetFullPath($InstallRoot).TrimEnd("\")
$CandidateRoot = [IO.Path]::GetFullPath($CandidateRoot)
$versionsRoot = [IO.Path]::GetFullPath((Join-Path $InstallRoot "versions"))
$versionsPrefix = $versionsRoot.TrimEnd("\") + "\"
if (-not $CandidateRoot.StartsWith($versionsPrefix, [StringComparison]::OrdinalIgnoreCase)) {
    throw "Developer candidate must be an immutable child of the installed versions directory."
}
$hostExe = Join-Path $InstallRoot "RabiRouteHost.exe"
$currentPath = Join-Path $InstallRoot "current.json"
$manifestPath = Join-Path $CandidateRoot "release-manifest.json"
$installMutex = Enter-InstallMutex $InstallRoot
try {
    foreach ($required in @($hostExe, $currentPath, $manifestPath)) {
        if (-not (Test-Path -LiteralPath $required -PathType Leaf)) { throw "Required activation input is missing: $required" }
    }

    $manifest = Get-Content -Raw -LiteralPath $manifestPath | ConvertFrom-Json
    if ($manifest.schemaVersion -ne 1 -or [string]$manifest.appId -ne "io.rabiroute.windows" -or
        [string]$manifest.releaseId -ne (Split-Path -Leaf $CandidateRoot) -or
        [string]::IsNullOrWhiteSpace([string]$manifest.payloadSha256)) {
        throw "Developer candidate directory or manifest identity is invalid."
    }
    $previousPointerBytes = [IO.File]::ReadAllBytes($currentPath)
    $previousPointerToken = Get-ContentToken $previousPointerBytes
    $previousReleaseId = Get-CurrentPointerReleaseId $currentPath
    $previousPointer = [Text.UTF8Encoding]::new($false).GetString($previousPointerBytes) | ConvertFrom-Json
    $nextPointer = [ordered]@{
        schemaVersion = 1
        appId = "io.rabiroute.windows"
        releaseId = [string]$manifest.releaseId
        versionPath = "versions/$([string]$manifest.releaseId)"
        payloadSha256 = [string]$manifest.payloadSha256
    }
    # Setup owns component selection. A Developer switch only replaces the release.
    if ($previousPointer.PSObject.Properties["componentsInstalled"]) {
        if ($previousPointer.componentsInstalled -isnot [string]) { throw "Recorded component selection is invalid." }
        $nextPointer["componentsInstalled"] = $previousPointer.componentsInstalled
    }
    $nextPointerBytes = [Text.UTF8Encoding]::new($false).GetBytes(($nextPointer | ConvertTo-Json) + "`n")
    $candidatePointerToken = Get-ContentToken $nextPointerBytes

    $previousStatus = Get-HostStatus $hostExe
    if ($previousStatus.ExitCode -ne 0 -or $previousStatus.Response.ok -ne $true) {
        throw "Cannot query the current Host before Developer activation."
    }
    $expectedVersionPath = "versions/$([string]$manifest.releaseId)"
    $expectedCandidateRoot = Join-Path $versionsRoot ([string]$manifest.releaseId)
    $pointerMatches = $previousReleaseId -ceq $manifest.releaseId -and $previousPointer.versionPath -ceq $expectedVersionPath -and
        $previousPointer.payloadSha256 -ceq $manifest.payloadSha256 -and
        $CandidateRoot.Equals($expectedCandidateRoot, [StringComparison]::OrdinalIgnoreCase)
    $switchReason = if (-not $pointerMatches) { 'candidate-differs-from-current-pointer' } else { 'current-runtime-not-ready' }
    if ($pointerMatches -and $previousStatus.Response.state -in @("healthy", "degraded")) {
        $ready = Wait-Ready $hostExe $currentPath $manifest.releaseId $ReadyTimeoutSeconds
        Assert-CurrentPointerToken -CurrentPath $currentPath -ExpectedToken $previousPointerToken
        if ($ready.Status.applicationGenerationId -cne $previousStatus.Response.applicationGenerationId -or
            $ready.Status.managerInstanceId -cne $previousStatus.Response.managerInstanceId -or
            $ready.Status.managerPid -ne $previousStatus.Response.managerPid) {
            throw "The active Host generation changed during readback; query the current status before retrying."
        }
        $loadedReleaseMatches = $ready.Status.applicationReleaseId -ceq $manifest.releaseId
        if (-not $ready.Status.applicationReleaseId) {
            $managerEntry = [regex]::Escape((Join-Path $expectedCandidateRoot "dist\manager.js"))
            $loadedReleaseMatches = $ready.ManagerCommandLine -match ('(?:^|\s)(?:"{0}"|{0})(?:\s|$)' -f $managerEntry)
        }
        if ($loadedReleaseMatches) {
            if ($Preview) {
                @{ ok = $true; preview = $true; action = 'already-active'; switchPlan = (Get-DeveloperSwitchPlan $manifest $manifest $ready.Status 'candidate-already-loaded') } | ConvertTo-Json -Depth 6
            } else { Write-ActivationResult $manifest $ready $false }
            return
        }
        $switchReason = 'loaded-release-does-not-match-pointer'
    }
    $previousManifest = @{ releaseId = $previousReleaseId }
    if ($previousReleaseId -match '^[0-9]+\.[0-9]+\.[0-9]+-[a-f0-9]{12}$') {
        $baselinePath = Join-Path $versionsRoot "$previousReleaseId/release-manifest.json"
        try {
            $installedManifest = Get-Content -Raw -LiteralPath $baselinePath | ConvertFrom-Json
            if ($installedManifest.releaseId -ceq $previousReleaseId -and $installedManifest.payloadSha256 -ceq $previousPointer.payloadSha256) {
                $previousManifest = $installedManifest
            }
        } catch { Write-Verbose "The current release manifest is unavailable for comparison." }
    }
    $switchPlan = Get-DeveloperSwitchPlan $previousManifest $manifest $previousStatus.Response $switchReason
    if ($Preview) {
        @{ ok = $true; preview = $true; action = 'full-generation-switch'; switchPlan = $switchPlan } | ConvertTo-Json -Depth 6
        return
    }
    Write-Verbose ($switchPlan | ConvertTo-Json -Depth 5 -Compress)
    $sourcePatchPreflight = Join-Path $CandidateRoot "scripts\check-source-patch-upgrade.mjs"
    if (Test-Path -LiteralPath $sourcePatchPreflight -PathType Leaf) {
        & (Join-Path $CandidateRoot "node.exe") $sourcePatchPreflight $CandidateRoot (Join-Path $InstallRoot "data\.runtime\source-patches")
        if ($LASTEXITCODE -ne 0) { throw "Source patch upgrade preflight failed; the current Host has not been stopped." }
    }
    Stop-HostGeneration $hostExe $previousStatus
    Assert-CurrentPointerToken $currentPath $previousPointerToken

    $candidateStartAttempted = $false
    try {
        Set-CurrentPointer $currentPath $nextPointerBytes
        Assert-CurrentPointerToken $currentPath $candidatePointerToken
        Assert-CurrentPointerReleaseId $currentPath $manifest.releaseId
        $candidateStartAttempted = $true
        Start-Process -FilePath $hostExe -WorkingDirectory $InstallRoot -WindowStyle Hidden | Out-Null
        $ready = Wait-Ready $hostExe $currentPath $manifest.releaseId $ReadyTimeoutSeconds
    }
    catch {
        $candidateFailure = $_
        $candidateStopFailure = $null
        $pointerRollbackFailure = $null
        $rollbackFailure = $null
        if ($candidateStartAttempted) {
            try {
                $failedStatus = Get-HostStatus $hostExe
                if ($failedStatus.ExitCode -ne 0 -or $failedStatus.Response.ok -ne $true) {
                    throw "Cannot query the candidate Host before rollback."
                }
                Stop-HostGeneration $hostExe $failedStatus
            }
            catch {
                $candidateStopFailure = $_
            }
        }
        try {
            $currentAlreadyPrevious = $false
            $previousPointerMismatch = $null
            try {
                Assert-CurrentPointerToken $currentPath $previousPointerToken
                $currentAlreadyPrevious = $true
            }
            catch {
                $previousPointerMismatch = $_
            }
            if (-not $currentAlreadyPrevious) {
                # Only this activation's exact candidate bytes may be replaced.
                # A third value belongs to another writer and must fail closed.
                Assert-CurrentPointerToken $currentPath $candidatePointerToken
                Set-CurrentPointer $currentPath $previousPointerBytes
            }
            Assert-CurrentPointerReleaseId $currentPath $previousReleaseId
        }
        catch {
            $pointerRollbackFailure = $_
        }
        if (-not $candidateStopFailure -and -not $pointerRollbackFailure) {
            try {
                Start-Process -FilePath $hostExe -WorkingDirectory $InstallRoot -WindowStyle Hidden | Out-Null
                [void](Wait-Ready $hostExe $currentPath $previousReleaseId $ReadyTimeoutSeconds)
            }
            catch {
                $rollbackFailure = $_
            }
        }
        if ($candidateStopFailure -or $pointerRollbackFailure -or $rollbackFailure) {
            $candidateStopMessage = if ($candidateStopFailure) { $candidateStopFailure.Exception.Message } else { "none" }
            $pointerMessage = if ($pointerRollbackFailure) { $pointerRollbackFailure.Exception.Message } else { "none" }
            $runtimeMessage = if ($rollbackFailure) {
                $rollbackFailure.Exception.Message
            } elseif ($candidateStopFailure -or $pointerRollbackFailure) {
                "previous runtime restart skipped because rollback fencing was incomplete"
            } else {
                "none"
            }
            throw "Developer activation failed and rollback was incomplete. candidate=$($candidateFailure.Exception.Message) candidateStop=$candidateStopMessage pointer=$pointerMessage runtime=$runtimeMessage"
        }
        throw "Developer activation failed; releaseId '$previousReleaseId' was restored and its runtime recovered. candidate=$($candidateFailure.Exception.Message)"
    }

    Write-ActivationResult $manifest $ready $true
}
finally {
    $installMutex.ReleaseMutex()
    $installMutex.Dispose()
}
