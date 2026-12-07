# Dot-sourced by Install-HomeAssistantOs.ps1. Only the helper in Program Files is a task action.
$haPowerShell = Join-Path ([Environment]::SystemDirectory) 'WindowsPowerShell\v1.0\powershell.exe'
$haProgramRoot = Join-Path ([Environment]::GetFolderPath('ProgramFiles')) 'RabiRoute HAOS'
$haDigest = [Security.Cryptography.SHA256]::Create()
try {
    $haBytes = [Text.Encoding]::UTF8.GetBytes($ownerSid + "`n" + $Root.ToUpperInvariant())
    $haId = [BitConverter]::ToString($haDigest.ComputeHash($haBytes)).Replace('-', '').Substring(0, 32)
} finally { $haDigest.Dispose() }
$haGrantDir = Join-Path $haProgramRoot $haId
$haScript = Join-Path $haGrantDir 'Install-HomeAssistantOs.ps1'
$haGrant = Join-Path $haGrantDir 'grant.json'
$haTask = 'RabiRoute.HomeAssistantOs.Scoped.' + $haId
$haDescription = "RabiRoute HAOS Start and Observe; $ownerSid; $Root"
$haRequest = Join-Path $Root 'haos-task-request.json'
$haTaskArguments = '-NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy Bypass -File "' + $haScript +
    '" -Root "' + $Root + '" -BrokerWorker'

function Assert-HaProtectedItem([string]$Path, [bool]$Directory) {
    $item = Get-Item -LiteralPath $Path -Force -ErrorAction Stop
    if ($item.PSIsContainer -ne $Directory -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
        throw 'Invalid protected HAOS path.'
    }
    $acl = Get-Acl -LiteralPath $Path
    $systemSid = 'S-1-5-18'
    $adminsSid = 'S-1-5-32-544'
    if ($acl.GetOwner([Security.Principal.SecurityIdentifier]).Value -notin @($systemSid, $adminsSid)) {
        throw 'Untrusted owner of protected HAOS path.'
    }
    $writeRights = [Security.AccessControl.FileSystemRights]::Write -bor [Security.AccessControl.FileSystemRights]::Delete -bor
        [Security.AccessControl.FileSystemRights]::DeleteSubdirectoriesAndFiles -bor
        [Security.AccessControl.FileSystemRights]::ChangePermissions -bor [Security.AccessControl.FileSystemRights]::TakeOwnership
    foreach ($entry in $acl.GetAccessRules($true, $true, [Security.Principal.SecurityIdentifier])) {
        if ($entry.AccessControlType -eq 'Allow' -and ($entry.FileSystemRights -band $writeRights) -and
            $entry.IdentityReference.Value -notin @($systemSid, $adminsSid)) {
            throw 'Protected HAOS files must be read-only for ordinary users.'
        }
    }
}

function New-HaProtectedDirectory([string]$Path, [string]$ReaderSid) {
    if (Test-Path -LiteralPath $Path) { Assert-HaProtectedItem $Path $true; return }
    $security = New-Object Security.AccessControl.DirectorySecurity
    $security.SetSecurityDescriptorSddlForm("O:BAG:BAD:P(A;OICI;FA;;;SY)(A;OICI;FA;;;BA)(A;OICI;0x1200a9;;;$ReaderSid)")
    [void][IO.Directory]::CreateDirectory($Path, $security)
    Assert-HaProtectedItem $Path $true
}

function Write-HaNewFile([string]$Path, [byte[]]$Bytes, [switch]$Protected) {
    $stream = if ($Protected) {
        $security = New-Object Security.AccessControl.FileSecurity
        $security.SetSecurityDescriptorSddlForm("O:BAG:BAD:P(A;;FA;;;SY)(A;;FA;;;BA)(A;;0x1200a9;;;$ownerSid)")
        [IO.FileStream]::new($Path, [IO.FileMode]::CreateNew, [Security.AccessControl.FileSystemRights]::Write,
            [IO.FileShare]::None, 4096, [IO.FileOptions]::WriteThrough, $security)
    } else {
        [IO.File]::Open($Path, [IO.FileMode]::CreateNew, [IO.FileAccess]::Write, [IO.FileShare]::None)
    }
    try { $stream.Write($Bytes, 0, $Bytes.Length); $stream.Flush($true) }
    finally { $stream.Dispose() }
}

function Write-HaProtectedJson([string]$Path, $Value) {
    $temporary = Join-Path $haGrantDir ([guid]::NewGuid().ToString('N') + '.pending')
    Write-HaNewFile $temporary ([Text.Encoding]::UTF8.GetBytes(($Value | ConvertTo-Json -Depth 5 -Compress))) -Protected
    try { [IO.File]::Move($temporary, $Path) }
    finally { if ([IO.File]::Exists($temporary)) { [IO.File]::Delete($temporary) } }
}

function Read-HaGrant {
    Assert-HaProtectedItem $haProgramRoot $true
    Assert-HaProtectedItem $haGrantDir $true
    Assert-HaProtectedItem $haGrant $false
    Assert-HaProtectedItem $haScript $false
    Assert-HaProtectedItem (Join-Path $haGrantDir 'HomeAssistantOsAuthorization.ps1') $false
    $value = Get-Content -LiteralPath $haGrant -Raw -Encoding UTF8 | ConvertFrom-Json
    if ($value.schemaVersion -ne 1 -or $value.sid -cne $ownerSid -or $value.root -ine $Root -or
        $value.vmId -notmatch '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$') {
        throw 'HAOS grant belongs to another deployment.'
    }
    return $value
}

function Assert-HaTaskSecurity {
    $scheduler = New-Object -ComObject Schedule.Service
    $scheduler.Connect()
    $registered = $scheduler.GetFolder('\').GetTask($haTask)
    $security = [Security.AccessControl.RawSecurityDescriptor]::new([string]$registered.GetSecurityDescriptor(7))
    $administrativeSids = @('S-1-5-18', 'S-1-5-32-544')
    if ($security.Owner.Value -notin $administrativeSids -or -not $security.DiscretionaryAcl) {
        throw 'The HAOS task must be owned by Windows administrators.'
    }
    $readAndExecute = [Convert]::ToInt32('a01200a9', 16)
    foreach ($entry in $security.DiscretionaryAcl) {
        if ($entry.AceQualifier -ne 'AccessAllowed' -or $entry.SecurityIdentifier.Value -in $administrativeSids) { continue }
        if ($entry.SecurityIdentifier.Value -cne $ownerSid -or ($entry.AccessMask -band (-bnot $readAndExecute))) {
            throw 'The HAOS task grants write access outside its administrative owner.'
        }
    }
}

function Test-HaBroker {
    if (-not (Test-Path -LiteralPath $haGrant -PathType Leaf)) { return $false }
    [void](Read-HaGrant)
    $task = Get-ScheduledTask -TaskPath '\' -TaskName $haTask -ErrorAction SilentlyContinue
    if (-not $task) { return $false }
    $taskSid = [string]$task.Principal.UserId
    if ($taskSid -notmatch '^S-1-') {
        $taskSid = ([Security.Principal.NTAccount]::new($taskSid)).Translate([Security.Principal.SecurityIdentifier]).Value
    }
    if ($task.Description -cne $haDescription -or $taskSid -cne $ownerSid -or $task.Principal.RunLevel -ne 'Highest' -or
        $task.Principal.LogonType -ne 'Interactive' -or @($task.Triggers | Where-Object { $_ }).Count -ne 0 -or
        $task.Settings.MultipleInstances -ne 'IgnoreNew' -or $task.Actions.Count -ne 1 -or
        $task.Actions[0].Execute -ine $haPowerShell -or $task.Actions[0].Arguments -cne $haTaskArguments -or
        $task.Actions[0].WorkingDirectory -ine $haGrantDir) { throw 'Unexpected HAOS task definition.' }
    if ($task.State -eq 'Disabled') { throw 'The enrolled HAOS task is disabled.' }
    Assert-HaTaskSecurity
    return $true
}

function Register-HaBroker([string]$VmId) {
    if ([IO.File]::Exists($haGrant)) {
        $prior = Read-HaGrant
        if ($prior.vmId -ine $VmId) { throw 'HAOS grant is pinned to a different VM.' }
    } else {
        Write-HaProtectedJson $haGrant @{ schemaVersion = 1; sid = $ownerSid; root = $Root; vmId = $VmId }
    }
    if (Test-HaBroker) { return }
    $service = New-Object -ComObject Schedule.Service
    $service.Connect()
    $definition = $service.NewTask(0)
    $definition.RegistrationInfo.Description = $haDescription
    $definition.Principal.UserId = $ownerSid
    $definition.Principal.LogonType = 3
    $definition.Principal.RunLevel = 1
    $definition.Settings.MultipleInstances = 2
    $definition.Settings.ExecutionTimeLimit = 'PT5M'
    $definition.Settings.Hidden = $true
    $definition.Settings.DisallowStartIfOnBatteries = $false
    $definition.Settings.StopIfGoingOnBatteries = $false
    $action = $definition.Actions.Create(0)
    $action.Path = $haPowerShell
    $action.Arguments = $haTaskArguments
    $action.WorkingDirectory = $haGrantDir
    $folder = $service.GetFolder('\')
    $security = "O:BAG:BAD:P(A;;GA;;;SY)(A;;GA;;;BA)(A;;GRGX;;;$ownerSid)"
    [void]$folder.RegisterTaskDefinition($haTask, $definition, 18, $ownerSid, $null, 3, $security)
    if (-not (Test-HaBroker)) { throw 'HAOS task verification failed.' }
}

function Invoke-HaProtectedChild([string]$Action, [string]$Id, [string]$StartedAt, [string]$VmId) {
    $arguments = @('-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', $haScript,
        '-Root', $Root, '-Operation', $Action, '-OperationId', $Id, '-OperationStartedAt', $StartedAt)
    if ($VmId) { $arguments += @('-BrokerVmId', $VmId) }
    $lines = @(& $haPowerShell @arguments)
    return @{ schemaVersion = 1; action = $Action; operationId = $Id; startedAt = $StartedAt;
        exitCode = $LASTEXITCODE; lines = $lines }
}

function Read-HaBrokerResult([string]$File) {
    Assert-HaProtectedItem $haProgramRoot $true
    Assert-HaProtectedItem $haGrantDir $true
    Assert-HaProtectedItem $File $false
    $receipt = Get-Content -LiteralPath $File -Raw -Encoding UTF8 | ConvertFrom-Json
    if ($receipt.schemaVersion -ne 1 -or $receipt.operationId -cne $OperationId -or
        $receipt.startedAt -cne $OperationStartedAt -or $receipt.action -cne $Operation) {
        throw 'The HAOS result does not belong to the requested operation.'
    }
    if ($receipt.exitCode -ne 0) { throw 'The HAOS task did not complete successfully.' }
    $receipt.lines | Write-Output
}

function Get-HaResponsePath([string]$Id) { return (Join-Path $haGrantDir ("result-$Id.json")) }

function Invoke-HaBrokerEnrollment {
    if ($Operation -notin @('Install', 'Start')) { throw 'HAOS enrollment requires an explicit Install or Start.' }
    New-HaProtectedDirectory $haProgramRoot 'BU'
    New-HaProtectedDirectory $haGrantDir $ownerSid
    foreach ($name in @('Install-HomeAssistantOs.ps1', 'HomeAssistantOsAuthorization.ps1')) {
        $target = Join-Path $haGrantDir $name
        if (-not [IO.File]::Exists($target)) {
            Write-HaNewFile $target ([IO.File]::ReadAllBytes((Join-Path $PSScriptRoot $name))) -Protected
        }
        Assert-HaProtectedItem $target $false
    }
    $result = Invoke-HaProtectedChild $Operation $OperationId $OperationStartedAt ''
    $typed = @($result.lines | Where-Object { $_ -is [string] -and $_.StartsWith('RABIROUTE_HA_RESULT:') })
    if ($result.exitCode -eq 0 -and $typed.Count -eq 1) {
        $outcome = $typed[0].Substring('RABIROUTE_HA_RESULT:'.Length) | ConvertFrom-Json
        if ($outcome.installed -and $outcome.outcome -in @('ready', 'deferred')) {
            Import-Module Hyper-V
            $vm = Get-VM -Name 'RabiRoute-HomeAssistant'
            $disks = @(Get-VMHardDiskDrive -VM $vm)
            if ($vm.Notes -ne "RabiRoute Home Assistant OS: $Root" -or $disks.Count -ne 1 -or
                -not (Test-InstallationDisk $disks[0].Path (Join-Path $Root 'home-assistant.vhdx') $true)) {
                throw 'HAOS authorization requires the owned VM and disk.'
            }
            Register-HaBroker ([string]$vm.Id)
        }
    }
    Write-HaProtectedJson (Get-HaResponsePath $OperationId) $result
    if (-not $BrokerEnrollmentSid) { Read-HaBrokerResult (Get-HaResponsePath $OperationId) }
}

function Request-HaBrokerEnrollment {
    $parameters = '-NoProfile -NonInteractive -ExecutionPolicy Bypass -File "' + $haEntryScript +
        '" -Operation ' + $Operation + ' -Root "' + $Root + '" -OperationId ' + $OperationId +
        ' -OperationStartedAt "' + $OperationStartedAt + '" -BrokerEnrollmentSid ' + $ownerSid
    try {
        $process = Start-Process -FilePath $haPowerShell -ArgumentList $parameters -Verb RunAs -WindowStyle Hidden -PassThru
    } catch {
        if ($_.Exception.NativeErrorCode -eq 1223 -or $_.Exception.InnerException.NativeErrorCode -eq 1223) {
            throw 'haos_authorization_required: Windows authorization was cancelled.'
        }
        throw
    }
    try {
        if (-not $process.WaitForExit(1700000)) { throw 'HAOS authorization is still pending; inspect the original operation.' }
        if ($process.ExitCode -eq 77) { throw 'haos_authorization_required: approve under the same Windows account.' }
        if ($process.ExitCode -ne 0) { throw 'HAOS authorization or enrollment failed.' }
        Read-HaBrokerResult (Get-HaResponsePath $OperationId)
    } finally { $process.Dispose() }
}

function Read-HaBrokerRequest {
    $item = Get-Item -LiteralPath $haRequest -Force -ErrorAction Stop
    if ($item.PSIsContainer -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint)) { throw 'Invalid HAOS request path.' }
    $stream = [IO.File]::OpenRead($haRequest)
    try {
        if ($stream.Length -le 0 -or $stream.Length -gt 1024) { throw 'Invalid HAOS request size.' }
        $reader = New-Object IO.StreamReader($stream)
        try { $request = $reader.ReadToEnd() | ConvertFrom-Json }
        finally { $reader.Dispose() }
    } finally { $stream.Dispose() }
    if ($request.schemaVersion -ne 1 -or $request.action -cnotin @('Start', 'Observe') -or
        $request.operationId -cnotmatch '^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$' -or
        $request.startedAt -cnotmatch '^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3,7}Z$' -or
        [Math]::Abs(([DateTimeOffset]::Parse($request.startedAt).UtcDateTime - [DateTime]::UtcNow).TotalSeconds) -gt 60) {
        throw 'Expired or invalid HAOS request.'
    }
    return $request
}

function Invoke-HaBrokerWorker {
    if ($haEntryScript -ine $haScript) { throw 'The authorized HAOS task must use the protected script.' }
    $grant = Read-HaGrant
    $request = Read-HaBrokerRequest
    $response = Get-HaResponsePath $request.operationId
    $claim = Join-Path $haGrantDir ("claim-$($request.operationId)")
    # Claim before the native dispatch. A restarted or repeated task cannot replay a claimed request.
    Write-HaNewFile $claim ([byte[]]@()) -Protected
    Get-ChildItem -LiteralPath $haGrantDir -File | Where-Object {
        $_.Name -match '^(claim-[a-f0-9-]{36}|result-[a-f0-9-]{36}\.json)$' -and
        $_.LastWriteTimeUtc -lt [DateTime]::UtcNow.AddDays(-1)
    } | ForEach-Object { [IO.File]::Delete($_.FullName) }
    $result = Invoke-HaProtectedChild $request.action $request.operationId $request.startedAt $grant.vmId
    Write-HaProtectedJson $response $result
}

function Invoke-HaBrokerRequest {
    $gate = [Threading.Mutex]::new($false, "Local\RabiRoute.HomeAssistantOs.Client.$haId")
    $acquired = $false
    $opened = $false
    try {
        try { $acquired = $gate.WaitOne(0) } catch [Threading.AbandonedMutexException] { $acquired = $true }
        if (-not $acquired) { throw 'An HAOS request is already active.' }
        $task = Get-ScheduledTask -TaskName $haTask -TaskPath '\'
        if ($task.State -in @('Running', 'Queued')) { throw 'An earlier HAOS request is still active.' }
        if ([IO.File]::Exists($haRequest)) {
            $stale = Get-Item -LiteralPath $haRequest -Force
            if (($stale.Attributes -band [IO.FileAttributes]::ReparsePoint) -or
                $stale.LastWriteTimeUtc -gt [DateTime]::UtcNow.AddMinutes(-1)) { throw 'An earlier HAOS request must finish before retrying.' }
            [IO.File]::Delete($haRequest)
        }
        $request = @{ schemaVersion = 1; action = $Operation; operationId = $OperationId; startedAt = $OperationStartedAt }
        Write-HaNewFile $haRequest ([Text.Encoding]::UTF8.GetBytes(($request | ConvertTo-Json -Compress)))
        $opened = $true
        $response = Get-HaResponsePath $OperationId
        Start-ScheduledTask -TaskPath '\' -TaskName $haTask
        $deadline = [DateTime]::UtcNow.AddSeconds($(if ($Operation -eq 'Observe') { 48 } else { 290 }))
        do {
            if ([IO.File]::Exists($response)) { Read-HaBrokerResult $response; return }
            Start-Sleep -Milliseconds 300
        } while ([DateTime]::UtcNow -lt $deadline)
        throw 'The original HAOS task result is pending or unavailable.'
    } finally {
        if ($opened -and [IO.File]::Exists($haRequest)) { [IO.File]::Delete($haRequest) }
        if ($acquired) { $gate.ReleaseMutex() }
        $gate.Dispose()
    }
}
