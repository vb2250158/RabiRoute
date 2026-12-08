# Runs only on the disposable Windows VM used by the release workflow.
[CmdletBinding()]
param(
    [Parameter(Mandatory)][string]$Assets,
    [Parameter(Mandatory)][version]$Version,
    [Parameter(Mandatory)][ValidateSet('clean','upgrade')][string]$Scenario
)

$ErrorActionPreference = 'Stop'
if ($env:GITHUB_ACTIONS -ne 'true' -or $env:RUNNER_ENVIRONMENT -ne 'github-hosted' -or $env:RUNNER_OS -ne 'Windows') {
    throw 'Run this install test on a disposable GitHub-hosted Windows runner.'
}
$root = Join-Path $env:RUNNER_TEMP 'Rabi Setup QA'
if (Test-Path -LiteralPath $root) { throw "Installation destination must be empty: $root" }

function Confirm-InstalledRuntime([version]$Expected) {
    $pointer = Get-Content (Join-Path $root 'current.json') -Raw | ConvertFrom-Json
    if ($pointer.appId -ne 'io.rabiroute.windows' -or $pointer.releaseId -notmatch ('^' + [regex]::Escape([string]$Expected) + '-[0-9a-f]{12}$')) {
        throw "Setup did not install the expected release $Expected"
    }
    $hostExe = Join-Path $root 'RabiRouteHost.exe'
    # The historical portable baseline may use a bootstrap that prompts on hidden plain startup.
    Start-Process $hostExe -ArgumentList '--command', 'activate' -WorkingDirectory $root -WindowStyle Hidden
    $deadline = [datetime]::UtcNow.AddMinutes(3)
    do {
        try {
            $state = (& $hostExe --command status --json | Out-String) | ConvertFrom-Json
            if ($state.applicationGenerationId -and $state.managerInstanceId -and $state.managerBaseUrl) {
                $meta = Invoke-RestMethod "$($state.managerBaseUrl)/meta" -TimeoutSec 5
                if ($meta.health.live -and $meta.version -eq [string]$Expected -and $meta.applicationGenerationId -eq $state.applicationGenerationId -and $meta.managerInstanceId -eq $state.managerInstanceId) {
                    $page = Invoke-WebRequest $state.managerBaseUrl -UseBasicParsing -TimeoutSec 5
                    if ($page.StatusCode -eq 200 -and $page.Content -match '(?i)<html') { return $state.applicationGenerationId }
                }
            }
        } catch { Write-Verbose $_ }
        Start-Sleep -Seconds 2
    } while ([datetime]::UtcNow -lt $deadline)
    throw "The installed $Expected Host, Manager and WebGUI did not become ready."
}

if ($Scenario -eq 'upgrade') {
    $releases = gh release list --repo $env:GITHUB_REPOSITORY --exclude-drafts --exclude-pre-releases --limit 100 --json tagName | ConvertFrom-Json
    if ($LASTEXITCODE) { throw 'Could not list public releases.' }
    $previous = $releases | Where-Object { $_.tagName -match '^v(\d+\.\d+\.\d+)$' -and [version]$Matches[1] -lt $Version } |
        Sort-Object { [version]$_.tagName.Substring(1) } -Descending | Select-Object -First 1
    if (-not $previous) { throw 'No earlier public release found for the upgrade test.' }
    $oldVersion = $previous.tagName.Substring(1)
    $name = "RabiRoute-$oldVersion-windows-x64-portable.zip"
    $old = Join-Path $env:RUNNER_TEMP 'previous-release'
    gh release download $previous.tagName --repo $env:GITHUB_REPOSITORY --dir $old --pattern $name --pattern SHA256SUMS.txt
    if ($LASTEXITCODE) { throw 'Could not obtain the previous release.' }
    $archive = Join-Path $old $name
    $hash = (Get-FileHash -LiteralPath $archive).Hash
    if (-not (Select-String -LiteralPath (Join-Path $old 'SHA256SUMS.txt') -Pattern ("^$hash\s+\*?" + [regex]::Escape($name) + '$'))) { throw 'Previous portable release checksum mismatch.' }
    # Establish a real previous runtime without relying on its historical installer.
    [IO.Compression.ZipFile]::ExtractToDirectory($archive, $root)
    $previousGeneration = Confirm-InstalledRuntime $oldVersion
    Write-Host "The verified $oldVersion portable release is running in $root."
    $marker = Join-Path $root 'data\upgrade-qa.txt'
    $value = [guid]::NewGuid().ToString()
    Set-Content -LiteralPath $marker -Value $value -NoNewline
}
$setup = Join-Path $Assets "RabiRoute-$Version-windows-x64-setup.exe"
$log = Join-Path $env:RUNNER_TEMP "setup-$Version.log"
$modular = Test-Path -LiteralPath (Join-Path $Assets 'component-role-plans.zip') -PathType Leaf
$arguments = '/VERYSILENT /SUPPRESSMSGBOXES /NORESTART /DIR="{0}" /LOG="{1}"' -f $root, $log
if (-not $modular) { $arguments += ' /COMPONENTS="core,desktop,agentcodex,agentcli"' }
elseif ($Scenario -eq 'upgrade') {
    $arguments += ' /COMPONENTS="core,desktop,agents\agent_codex,messages\endpoint_webhook,roles\role_plans,remote_controller"'
}
$process = Start-Process $setup -ArgumentList $arguments -PassThru
if (-not $process.WaitForExit(900000)) { throw "Setup timed out. See $log" }
if ($process.ExitCode) { throw "Setup failed with code $($process.ExitCode). See $log" }
$generation = Confirm-InstalledRuntime $Version
if ($modular) {
    $pointer = Get-Content (Join-Path $root 'current.json') -Raw | ConvertFrom-Json
    $payload = Join-Path $root $pointer.versionPath
    $packageRoot = Join-Path $payload 'dist/plugins/packages'
    $expectController = $Scenario -eq 'upgrade'
    foreach ($relative in @('apps/rabi-agent/dist/native/RabiAgent.Computer.exe','apps/rabi-agent/desktop/computer.ps1','apps/rabi-agent/dist/desktop-video/win-x64/ffmpeg.exe')) {
        if ((Test-Path -LiteralPath (Join-Path $payload $relative) -PathType Leaf) -ne $expectController) {
            throw "Unexpected Remote Controller installation state for $relative."
        }
    }
    $optional = (Get-Content (Join-Path $PSScriptRoot 'windows-release-components.json') -Raw -Encoding UTF8 | ConvertFrom-Json).components |
      Where-Object { -not $_.required }
    $expected = if ($Scenario -eq 'upgrade') { @('agent-codex','endpoint-webhook','roles','role-plans') } else { @() }
    foreach ($component in $optional) {
        foreach ($prefix in $component.manifestPrefixes) {
            if ($prefix -notmatch '^dist/plugins/packages/([^/]+)/$') { continue }
            $present = Test-Path -LiteralPath (Join-Path $packageRoot $Matches[1]) -PathType Container
            if ($present -ne ($component.id -in $expected)) { throw "Unexpected installation state for $($component.id)." }
        }
    }
}
if ($Scenario -eq 'upgrade' -and ($generation -eq $previousGeneration -or (Get-Content -LiteralPath $marker -Raw) -ne $value)) {
    throw 'Upgrade did not adopt the new generation or retain existing data.'
}
Write-Host "$Scenario passed for $Version. Host, Manager and WebGUI are ready."
