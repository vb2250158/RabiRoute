param(
    [string]$ServerIp = "",
    [string]$Username = "Administrator",
    [string]$KeyPath = "",
    [string]$Domain = "",
    [string]$RemoteRoot = "C:\opt\rabilink-relay",
    [string]$CaddyVersion = "2.8.4",
    [int]$PublicHttpPort = 0,
    [switch]$RuntimeOnly = $true,
    [ValidatePattern('^code-[0-9]{8}-[0-9]{6}$')][string]$ReusePrivateStateBackup,
    [switch]$PrepareOnly
)

$ErrorActionPreference = "Stop"

$repoRoot = Split-Path -Parent $PSScriptRoot
. (Join-Path $PSScriptRoot 'lib/rabilink-relay-runtime-paths.ps1')
$relayRuntimePathRules = Get-Content -LiteralPath (Join-Path $PSScriptRoot 'lib/rabilink-relay-runtime-paths.json') -Raw -Encoding UTF8 | ConvertFrom-Json
$configPath = Join-Path $repoRoot "data\rabilink-relay\config.json"
$relayConfig = $null
if (Test-Path -LiteralPath $configPath) {
    $relayConfig = Get-Content -LiteralPath $configPath -Raw | ConvertFrom-Json
}

function Get-ConfigString {
    param(
        [object]$Config,
        [string]$Name
    )

    if ($null -eq $Config) {
        return ""
    }
    $property = $Config.PSObject.Properties[$Name]
    if ($null -eq $property -or $null -eq $property.Value) {
        return ""
    }
    return [string]$property.Value
}

if ([string]::IsNullOrWhiteSpace($ServerIp)) {
    $ServerIp = Get-ConfigString -Config $relayConfig -Name "serverIp"
}
if ([string]::IsNullOrWhiteSpace($KeyPath)) {
    $KeyPath = Get-ConfigString -Config $relayConfig -Name "sshKeyPath"
}
if ([string]::IsNullOrWhiteSpace($KeyPath)) {
    $KeyPath = "$HOME\.ssh\id_ed25519"
}
if ([string]::IsNullOrWhiteSpace($Domain)) {
    $Domain = Get-ConfigString -Config $relayConfig -Name "publicHost"
}
if ([string]::IsNullOrWhiteSpace($Domain)) {
    $publicBaseUrl = Get-ConfigString -Config $relayConfig -Name "publicBaseUrl"
    if (-not [string]::IsNullOrWhiteSpace($publicBaseUrl)) {
        $Domain = ([Uri]$publicBaseUrl).Host
    }
}
if ([string]::IsNullOrWhiteSpace($ServerIp)) {
    throw "ServerIp is required. Pass -ServerIp <public-ip-or-host>."
}
if ([string]::IsNullOrWhiteSpace($Domain)) {
    throw "Domain is required. Pass -Domain <public-domain> or set data\rabilink-relay\config.json publicBaseUrl/publicHost."
}
function Invoke-RemotePowerShell {
    param(
        [string]$Command
    )

    $encoded = [Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes($Command))
    & ssh -i $KeyPath -o StrictHostKeyChecking=accept-new "$Username@$ServerIp" "powershell -NoProfile -EncodedCommand $encoded"
    if ($LASTEXITCODE -ne 0) {
        throw "Remote PowerShell failed with exit code $LASTEXITCODE"
    }
}

function New-AsciiFile {
    param(
        [string]$Path,
        [string]$Content
    )

    [IO.File]::WriteAllText($Path, $Content, [Text.Encoding]::ASCII)
}

$relayScript = Join-Path $repoRoot "scripts\rabilink-relay-server.mjs"
$deviceLogStoreScript = Join-Path $repoRoot "scripts\rabilink-device-log-store.mjs"
$proxyRequestQueueScript = Join-Path $repoRoot "scripts\rabilink-proxy-request-queue.mjs"
$webguiDist = Join-Path $repoRoot "ribiwebgui\dist"
$webguiAssets = Join-Path $repoRoot "assets"
$openApiFile = Join-Path $repoRoot "data\rabilink-relay\rokid-rabilink-plugin.CURRENT.openapi.json"
$manualAuthOpenApiFile = Join-Path $repoRoot "data\rabilink-relay\rokid-rabilink-plugin.MANUAL_AUTH.openapi.json"
$agentTokenOpenApiFile = Join-Path $repoRoot "data\rabilink-relay\rokid-rabilink-plugin.AGENT_TOKEN.openapi.json"
$speechOpenApiFile = Join-Path $repoRoot "examples\rabilink-relay\rabilink-speech-api.openapi.json"
if (-not (Test-Path -LiteralPath $relayScript)) {
    throw "Relay server script was not found: $relayScript"
}
if (-not (Test-Path -LiteralPath $deviceLogStoreScript)) {
    throw "Relay device log store script was not found: $deviceLogStoreScript"
}
if (-not (Test-Path -LiteralPath $proxyRequestQueueScript)) {
    throw "Relay proxy request queue script was not found: $proxyRequestQueueScript"
}
if (-not $RuntimeOnly -and -not (Test-Path -LiteralPath (Join-Path $webguiDist "index.html"))) {
    throw "RabiRoute WebGUI build was not found: $webguiDist. Run the WebGUI build before deploying."
}
if (-not $RuntimeOnly -and -not (Test-Path -LiteralPath $webguiAssets)) {
    throw "RabiRoute WebGUI asset directory was not found: $webguiAssets"
}
if (-not $RuntimeOnly -and -not (Test-Path -LiteralPath $openApiFile)) {
    throw "RabiLink OpenAPI document was not found: $openApiFile"
}
if (-not $RuntimeOnly -and -not (Test-Path -LiteralPath $manualAuthOpenApiFile)) {
    throw "RabiLink manual auth OpenAPI document was not found: $manualAuthOpenApiFile"
}
if (-not $RuntimeOnly -and -not (Test-Path -LiteralPath $agentTokenOpenApiFile)) {
    throw "RabiLink agent token OpenAPI document was not found: $agentTokenOpenApiFile"
}
if (-not $RuntimeOnly -and -not (Test-Path -LiteralPath $speechOpenApiFile)) {
    throw "RabiSpeech OpenAPI document was not found: $speechOpenApiFile"
}
if (-not $PrepareOnly -and -not (Test-Path -LiteralPath $KeyPath)) {
    throw "SSH key was not found: $KeyPath"
}

$bundleRoot = Join-Path $env:TEMP ("rabilink-relay-deploy-" + [DateTime]::Now.ToString("yyyyMMdd-HHmmss") + "-" + [Guid]::NewGuid().ToString('N'))
$bundleZip = "$bundleRoot.zip"
New-Item -ItemType Directory -Path $bundleRoot -Force | Out-Null
New-Item -ItemType Directory -Path (Join-Path $bundleRoot "logs") -Force | Out-Null
$bundleDataRoot = Join-Path $bundleRoot "data"
New-Item -ItemType Directory -Path $bundleDataRoot -Force | Out-Null
# One explicit runtime closure drives staging and remote backup; never copy only the entry.
$runtimeManifest = Join-Path $PSScriptRoot "rabilink-relay-runtime-files.json"
$relayRuntimeFiles = [string[]](Get-Content -LiteralPath $runtimeManifest -Raw | ConvertFrom-Json)
if ($relayRuntimeFiles.Count -eq 0) { throw "Relay runtime manifest is empty." }
foreach ($relative in $relayRuntimeFiles) {
    if (-not (Test-RelayRuntimePath -Relative $relative -Rules $relayRuntimePathRules)) { throw "Invalid Relay runtime manifest entry." }
    if (-not (Test-Path -LiteralPath (Join-Path $repoRoot $relative) -PathType Leaf)) { throw "Required Relay runtime module is missing: $relative" }
}
New-Item -ItemType Directory -Force -Path (Join-Path $bundleRoot "scripts") | Out-Null
Copy-Item -LiteralPath $runtimeManifest -Destination (Join-Path $bundleRoot "scripts/rabilink-relay-runtime-files.json") -Force
foreach ($relative in $relayRuntimeFiles) {
    $destination = Join-Path $bundleRoot $relative
    New-Item -ItemType Directory -Force -Path (Split-Path $destination) | Out-Null
    Copy-Item -LiteralPath (Join-Path $repoRoot $relative) -Destination $destination -Force
}
foreach ($relative in @('scripts/lib/rabilink-relay-runtime-paths.ps1', 'scripts/lib/rabilink-relay-runtime-paths.json', 'scripts/lib/rabilink-relay-service.ps1')) {
    $destination = Join-Path $bundleRoot $relative
    New-Item -ItemType Directory -Force -Path (Split-Path $destination) | Out-Null
    Copy-Item -LiteralPath (Join-Path $repoRoot $relative) -Destination $destination -Force
}
New-Item -ItemType Directory -Force -Path (Join-Path $bundleRoot "node_modules") | Out-Null
Copy-Item -LiteralPath (Join-Path $repoRoot "node_modules/ws") -Destination (Join-Path $bundleRoot "node_modules/ws") -Recurse -Force
if (-not $RuntimeOnly) {
New-Item -ItemType Directory -Path (Join-Path $bundleRoot "ribiwebgui") -Force | Out-Null
Copy-Item -LiteralPath $webguiDist -Destination (Join-Path $bundleRoot "ribiwebgui\dist") -Recurse -Force
Copy-Item -LiteralPath $webguiAssets -Destination (Join-Path $bundleRoot "assets") -Recurse -Force
Copy-Item -LiteralPath $openApiFile -Destination (Join-Path $bundleDataRoot "rokid-rabilink-plugin.CURRENT.openapi.json") -Force
Copy-Item -LiteralPath $manualAuthOpenApiFile -Destination (Join-Path $bundleDataRoot "rokid-rabilink-plugin.MANUAL_AUTH.openapi.json") -Force
Copy-Item -LiteralPath $agentTokenOpenApiFile -Destination (Join-Path $bundleDataRoot "rokid-rabilink-plugin.AGENT_TOKEN.openapi.json") -Force
Copy-Item -LiteralPath $speechOpenApiFile -Destination (Join-Path $bundleDataRoot "rabilink-speech-api.openapi.json") -Force
}

$wsVersion = (Get-Content -Raw -LiteralPath (Join-Path $repoRoot "node_modules/ws/package.json") | ConvertFrom-Json).version
$sourcePackageVersion = (Get-Content -Raw -LiteralPath (Join-Path $repoRoot "package.json") | ConvertFrom-Json).version
if ($sourcePackageVersion -notmatch '^\d+\.\d+\.\d+$') { throw "Invalid source package version." }
New-AsciiFile -Path (Join-Path $bundleRoot "package.json") -Content @"
{
  "name": "rabilink-relay",
  "dependencies": { "ws": "$wsVersion" },
  "version": "$sourcePackageVersion",
  "private": true,
  "type": "module",
  "scripts": {
    "start": "node scripts/rabilink-relay-server.mjs"
  }
}
"@

New-AsciiFile -Path (Join-Path $bundleRoot "start-rabilink-relay.ps1") -Content @"
param([switch]`$Once)
`$ErrorActionPreference = 'Stop'
. (Join-Path `$PSScriptRoot 'scripts/lib/rabilink-relay-service.ps1')
Start-RelayServiceOwner -Root `$PSScriptRoot -Once:`$Once
"@

$publicHttpCaddyBlock = ""
if ($PublicHttpPort -gt 0) {
    $publicHttpCaddyBlock = @"

http://:$PublicHttpPort {
    encode gzip

    handle /health {
        reverse_proxy __RABILINK_RELAY_UPSTREAM__
    }

    handle /rokid/rabilink* {
        reverse_proxy __RABILINK_RELAY_UPSTREAM__
    }

    handle /api/rabilink/* {
        reverse_proxy __RABILINK_RELAY_UPSTREAM__
    }

    handle /mobile-settings/* {
        reverse_proxy __RABILINK_RELAY_UPSTREAM__
    }

    handle /openapi* {
        reverse_proxy __RABILINK_RELAY_UPSTREAM__
    }

    handle /share/* {
        reverse_proxy __RABILINK_RELAY_UPSTREAM__
    }

    handle /worker/* {
        reverse_proxy __RABILINK_RELAY_UPSTREAM__
    }

    handle /manage* {
        reverse_proxy __RABILINK_RELAY_UPSTREAM__
    }


    handle {
        respond 404
    }
}
"@
}

New-AsciiFile -Path (Join-Path $bundleRoot "Caddyfile.template") -Content @"
{
    admin off
    auto_https disable_redirects
}

http://$Domain {
    encode gzip

    handle /health {
        reverse_proxy __RABILINK_RELAY_UPSTREAM__
    }

    handle /rokid/rabilink* {
        reverse_proxy __RABILINK_RELAY_UPSTREAM__
    }

    handle /api/rabilink/* {
        reverse_proxy __RABILINK_RELAY_UPSTREAM__
    }

    handle /mobile-settings/* {
        reverse_proxy __RABILINK_RELAY_UPSTREAM__
    }

    handle /openapi* {
        reverse_proxy __RABILINK_RELAY_UPSTREAM__
    }

    handle /share/* {
        reverse_proxy __RABILINK_RELAY_UPSTREAM__
    }

    handle /worker/* {
        reverse_proxy __RABILINK_RELAY_UPSTREAM__
    }

    handle /manage* {
        reverse_proxy __RABILINK_RELAY_UPSTREAM__
    }


    handle {
        respond 404
    }
}

http://:80 {
    encode gzip

    handle /health {
        reverse_proxy __RABILINK_RELAY_UPSTREAM__
    }

    handle /rokid/rabilink* {
        reverse_proxy __RABILINK_RELAY_UPSTREAM__
    }

    handle /api/rabilink/* {
        reverse_proxy __RABILINK_RELAY_UPSTREAM__
    }

    handle /mobile-settings/* {
        reverse_proxy __RABILINK_RELAY_UPSTREAM__
    }

    handle /openapi* {
        reverse_proxy __RABILINK_RELAY_UPSTREAM__
    }

    handle /share/* {
        reverse_proxy __RABILINK_RELAY_UPSTREAM__
    }

    handle /worker/* {
        reverse_proxy __RABILINK_RELAY_UPSTREAM__
    }

    handle /manage* {
        reverse_proxy __RABILINK_RELAY_UPSTREAM__
    }


    handle {
        respond 404
    }
}

https://$Domain {
    encode gzip

    handle /health {
        reverse_proxy __RABILINK_RELAY_UPSTREAM__
    }

    handle /rokid/rabilink* {
        reverse_proxy __RABILINK_RELAY_UPSTREAM__
    }

    handle /api/rabilink/* {
        reverse_proxy __RABILINK_RELAY_UPSTREAM__
    }

    handle /mobile-settings/* {
        reverse_proxy __RABILINK_RELAY_UPSTREAM__
    }

    handle /openapi* {
        reverse_proxy __RABILINK_RELAY_UPSTREAM__
    }

    handle /share/* {
        reverse_proxy __RABILINK_RELAY_UPSTREAM__
    }

    handle /worker/* {
        reverse_proxy __RABILINK_RELAY_UPSTREAM__
    }

    handle /manage* {
        reverse_proxy __RABILINK_RELAY_UPSTREAM__
    }


    handle {
        respond 404
    }
}
$publicHttpCaddyBlock
"@

# Before the backend is ready, the full bundle contains a valid unavailable response.
New-AsciiFile -Path (Join-Path $bundleRoot 'Caddyfile') -Content ((Get-Content -LiteralPath (Join-Path $bundleRoot 'Caddyfile.template') -Raw).Replace('reverse_proxy __RABILINK_RELAY_UPSTREAM__', 'respond 503'))
New-AsciiFile -Path (Join-Path $bundleRoot "start-caddy.ps1") -Content @"
param([string]`$Executable = 'C:\caddy\caddy.exe', [string]`$ArgumentPrefix = '', [switch]`$Once)
`$ErrorActionPreference = 'Stop'
. (Join-Path `$PSScriptRoot 'scripts/lib/rabilink-relay-service.ps1')
Start-RelayCaddyOwner -Root `$PSScriptRoot -Executable `$Executable -ArgumentPrefix `$ArgumentPrefix -Once:`$Once
"@

New-AsciiFile -Path (Join-Path $bundleRoot "health-check.ps1") -Content @"
`$ErrorActionPreference = 'Stop'
. (Join-Path `$PSScriptRoot 'scripts/lib/rabilink-relay-service.ps1')
`$endpoint = Get-RelayEndpoint -Root `$PSScriptRoot
if (-not `$endpoint) { throw 'No live owned Relay endpoint.' }
`$localHealth = Invoke-RestMethod -Uri ('http://127.0.0.1:' + `$endpoint.port + '/health') -MaximumRedirection 0 -TimeoutSec 5
if (`$localHealth.ok -ne `$true) { throw "local health did not return ok=true" }
`$domainHealth = Invoke-RestMethod -Uri "http://$Domain/health" -TimeoutSec 15
if (`$domainHealth.ok -ne `$true) { throw "domain health did not return ok=true" }
"@

if ($RuntimeOnly) {
    foreach ($file in @('Caddyfile', 'Caddyfile.template')) {
        Remove-Item -LiteralPath (Join-Path $bundleRoot $file) -Force
    }
}

$relayLayoutFunctions = @'
function Get-RelayFileHash {
    param([string]$LiteralPath)
    $stream = [IO.File]::OpenRead($LiteralPath)
    $algorithm = [Security.Cryptography.SHA256]::Create()
    try { return @{ Hash = [BitConverter]::ToString($algorithm.ComputeHash($stream)).Replace('-', '') } }
    finally { $algorithm.Dispose(); $stream.Dispose() }
}
function Resolve-RelayLayoutPath {
    param([string]$Root, [string]$Relative)
    $rootPath = [IO.Path]::GetFullPath($Root).TrimEnd('\', '/')
    if (-not [IO.Path]::IsPathRooted($Root) -or $rootPath -eq [IO.Path]::GetPathRoot($rootPath).TrimEnd('\', '/')) {
        throw "Relay root must be an absolute service directory."
    }
    $target = [IO.Path]::GetFullPath((Join-Path $rootPath $Relative))
    if (-not $target.StartsWith($rootPath + [IO.Path]::DirectorySeparatorChar, [StringComparison]::OrdinalIgnoreCase)) {
        throw "Relay layout target escapes the service directory."
    }
    if ((Test-Path -LiteralPath $target) -and (((Get-Item -LiteralPath $target -Force).Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0)) { throw "Relay layout cannot traverse a linked target." }
    $ancestor = Split-Path $target
    while ($ancestor -and ($ancestor -eq $rootPath -or $ancestor.StartsWith($rootPath + [IO.Path]::DirectorySeparatorChar, [StringComparison]::OrdinalIgnoreCase))) {
        if (Test-Path -LiteralPath $ancestor) {
            if (((Get-Item -LiteralPath $ancestor -Force).Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) { throw "Relay layout cannot traverse a linked directory." }
        }
        $ancestor = Split-Path $ancestor
    }
    return $target
}
function Get-LegacyRelayRuntimeFiles {
    param([string]$Root, [string[]]$RuntimeFiles)
    $legacy = @($RuntimeFiles | Where-Object { $_.StartsWith('scripts/') } | ForEach-Object { $_.Substring(8) } |
        Where-Object { $_ -match $relayRuntimePathRules.legacy })
    $legacy += @('rabilink-knowledge-grant.mjs', 'rabilink-knowledge-grant-ui.mjs')
    $retiredNames = @('rabilink-agent-profile', 'rabilink-agent-profile-state', 'rabilink-agent-profile-ui-receipt', 'rabilink-aiui-persona', 'rabilink-profile-skills-editor', 'rabilink-profile-mcp-editor', 'rabilink-knowledge-access', 'rabilink-knowledge-grant', 'rabilink-knowledge-grant-ui', 'rabilink-knowledge-operations')
    foreach ($name in $retiredNames) { $legacy += @("$name.mjs", "scripts/$name.mjs") }
    $legacy += @('lib/rabilink-asr-priority.mjs', 'scripts/lib/rabilink-asr-priority.mjs', 'packages/rabilink-agent-contract/profile.mjs', 'packages/rabilink-agent-contract/state.mjs', 'packages/rabilink-agent-contract/persona.mjs', 'packages/rabilink-agent-contract/request-csrf.mjs', 'packages/rabi-knowledge-contract/schema.mjs', 'packages/rabi-knowledge-contract/tools.mjs', 'packages/rabi-knowledge-contract/receipt.mjs')
    $repoManifest = Resolve-RelayLayoutPath -Root $Root -Relative 'scripts/rabilink-relay-runtime-files.json'
    if (Test-Path -LiteralPath $repoManifest -PathType Leaf) {
        foreach ($relative in [string[]](Get-Content -LiteralPath $repoManifest -Raw | ConvertFrom-Json)) {
            if (-not (Test-RelayRuntimePath -Relative $relative -Rules $relayRuntimePathRules)) { throw "Invalid prior Relay runtime manifest entry." }
            if ($relative -notin $RuntimeFiles) { $legacy += $relative }
        }
    }
    $oldManifest = Resolve-RelayLayoutPath -Root $Root -Relative 'rabilink-relay-runtime-files.json'
    if (Test-Path -LiteralPath $oldManifest -PathType Leaf) {
        foreach ($relative in [string[]](Get-Content -LiteralPath $oldManifest -Raw | ConvertFrom-Json)) {
            if ($relative -notmatch $relayRuntimePathRules.legacy) { throw "Invalid legacy Relay runtime manifest entry." }
            $legacy += $relative
        }
    }
    return @($legacy | Sort-Object -Unique)
}
function Backup-RelayRuntimeLayout {
    param([string]$Root, [string]$BackupRoot, [string[]]$Files)
    foreach ($relative in ($Files | Sort-Object -Unique)) {
        $source = Resolve-RelayLayoutPath -Root $Root -Relative $relative
        if (Test-Path -LiteralPath $source -PathType Leaf) {
            $backupFile = Resolve-RelayLayoutPath -Root $BackupRoot -Relative $relative
            New-Item -ItemType Directory -Force -Path (Split-Path $backupFile) | Out-Null
            Copy-Item -LiteralPath $source -Destination $backupFile -Force
            if ((Get-RelayFileHash -LiteralPath $source).Hash -ne (Get-RelayFileHash -LiteralPath $backupFile).Hash) { throw "Relay backup readback mismatch: $relative" }
        }
    }
}
function Remove-LegacyRelayRuntimeLayout {
    param([string]$Root, [string[]]$LegacyFiles)
    $removed = @()
    foreach ($relative in @($LegacyFiles + @('scripts/rabilink-knowledge-grant.mjs', 'scripts/rabilink-knowledge-grant-ui.mjs'))) {
        if (-not (Test-RelayRuntimePath -Relative $relative -Rules $relayRuntimePathRules -Legacy)) { throw "Invalid legacy Relay runtime manifest entry." }
        $target = Resolve-RelayLayoutPath -Root $Root -Relative $relative
        if (Test-Path -LiteralPath $target -PathType Leaf) {
            Remove-Item -LiteralPath $target -Force
            $removed += $relative
        }
    }
    $oldManifest = Resolve-RelayLayoutPath -Root $Root -Relative 'rabilink-relay-runtime-files.json'
    if (Test-Path -LiteralPath $oldManifest -PathType Leaf) { Remove-Item -LiteralPath $oldManifest -Force }
    return $removed
}
function Backup-RelayPrivateState {
    param([string]$Root, [string]$BackupRoot, [string]$ReuseRoot)
    $dataPath = Resolve-RelayLayoutPath -Root $Root -Relative 'data'
    if (-not (Test-Path -LiteralPath $dataPath)) { return }
    if ($ReuseRoot -and -not (Test-Path -LiteralPath (Join-Path $ReuseRoot 'code-layout.json') -PathType Leaf)) {
        throw 'Relay private state reuse requires a completed backup.'
    }
    $pending = New-Object 'System.Collections.Generic.Queue[string]'
    $pending.Enqueue('data')
    while ($pending.Count -gt 0) {
        $relativeDirectory = $pending.Dequeue()
        $directory = Resolve-RelayLayoutPath -Root $Root -Relative $relativeDirectory
        foreach ($entry in Get-ChildItem -LiteralPath $directory -Force) {
            if (($entry.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) { throw "Relay state backup cannot traverse links." }
            $relative = $relativeDirectory + '/' + $entry.Name
            if ($entry.PSIsContainer) { $pending.Enqueue($relative); continue }
            if ($ReuseRoot) {
                $prior = Resolve-RelayLayoutPath -Root $ReuseRoot -Relative $relative
                $priorFile = Get-Item -LiteralPath $prior -Force -ErrorAction SilentlyContinue
                if ($priorFile -and -not $priorFile.PSIsContainer -and ($priorFile.Attributes -band [IO.FileAttributes]::ReparsePoint) -eq 0 `
                    -and $priorFile.Length -eq $entry.Length -and (Get-RelayFileHash -LiteralPath $prior).Hash -eq (Get-RelayFileHash -LiteralPath $entry.FullName).Hash) {
                    # Link to a previous snapshot, never to a file the live Relay can write.
                    $destination = Resolve-RelayLayoutPath -Root $BackupRoot -Relative $relative
                    New-Item -ItemType Directory -Force -Path (Split-Path $destination) | Out-Null
                    New-Item -ItemType HardLink -Path $destination -Target $prior | Out-Null
                    continue
                }
            }
            Backup-RelayRuntimeLayout -Root $Root -BackupRoot $BackupRoot -Files @($relative)
        }
    }
}
function Restore-RelayRuntimeLayout {
    param([string]$Root, [string]$BackupRoot)
    $manifestPath = Resolve-RelayLayoutPath -Root $BackupRoot -Relative 'code-layout.json'
    $manifest = Get-Content -LiteralPath $manifestPath -Raw | ConvertFrom-Json
    if ($manifest.version -ne 1) { throw "Unsupported Relay rollback snapshot." }
    foreach ($row in $manifest.files) {
        if ($row.path -match '^(data|logs)/') { throw "Rollback must not overwrite live private state." }
        [void](Resolve-RelayLayoutPath -Root $Root -Relative $row.path)
        $source = Resolve-RelayLayoutPath -Root $BackupRoot -Relative $row.path
        if ((Get-RelayFileHash -LiteralPath $source).Hash -ne $row.sha256) { throw "Rollback snapshot hash mismatch." }
    }
    foreach ($relative in $manifest.absent) {
        if ($relative -match '^(data|logs)/') { throw "Rollback must not remove live private state." }
        [void](Resolve-RelayLayoutPath -Root $Root -Relative $relative)
    }
    foreach ($row in $manifest.files) {
        $source = Resolve-RelayLayoutPath -Root $BackupRoot -Relative $row.path
        $target = Resolve-RelayLayoutPath -Root $Root -Relative $row.path
        New-Item -ItemType Directory -Force -Path (Split-Path $target) | Out-Null
        Copy-Item -LiteralPath $source -Destination $target -Force
        if ((Get-RelayFileHash -LiteralPath $target).Hash -ne $row.sha256) { throw "Rollback readback hash mismatch." }
    }
    foreach ($relative in $manifest.absent) {
        if ($relative -match '^(data|logs)/') { throw "Rollback must not remove live private state." }
        $target = Resolve-RelayLayoutPath -Root $Root -Relative $relative
        if (Test-Path -LiteralPath $target -PathType Leaf) { Remove-Item -LiteralPath $target -Force }
    }
}
'@


$relayServiceFunctions = Get-Content -LiteralPath (Join-Path $PSScriptRoot 'lib/rabilink-relay-service.ps1') -Raw

# Embed the same format rules/functions so rollback does not depend on replaced live files.
$relayRuntimeRulesLiteral = ($relayRuntimePathRules | ConvertTo-Json -Compress).Replace("'", "''")
$relayLayoutFunctions = '$relayRuntimePathRules = ConvertFrom-Json ' + "'" + $relayRuntimeRulesLiteral + "'`r`n" + (Get-Content -LiteralPath (Join-Path $PSScriptRoot 'lib/rabilink-relay-runtime-paths.ps1') -Raw) + "`r`n" + $relayLayoutFunctions
New-AsciiFile -Path (Join-Path $bundleRoot 'rollback-rabilink-relay.ps1') -Content @"
param([Parameter(Mandatory=`$true)][string]`$Root, [Parameter(Mandatory=`$true)][string]`$BackupRoot)
`$ErrorActionPreference = 'Stop'
$relayLayoutFunctions
$relayServiceFunctions
`$task = Get-ScheduledTask -TaskName 'RabiLinkRelay' -ErrorAction SilentlyContinue
`$caddyTask = Get-ScheduledTask -TaskName 'RabiLinkCaddy' -ErrorAction SilentlyContinue
Assert-RelayScheduledTaskRoot -Task `$task -Root `$Root -Launcher 'start-rabilink-relay.ps1'
Assert-RelayScheduledTaskRoot -Task `$caddyTask -Root `$Root -Launcher 'start-caddy.ps1'
if (`$task) { Stop-ScheduledTask -TaskName 'RabiLinkRelay' -ErrorAction SilentlyContinue }
if (`$caddyTask) { Stop-ScheduledTask -TaskName 'RabiLinkCaddy' -ErrorAction SilentlyContinue }
Stop-RelayServiceProcesses -Root `$Root -Role relay
Stop-RelayServiceProcesses -Root `$Root -Role caddy
Restore-RelayRuntimeLayout -Root `$Root -BackupRoot `$BackupRoot
Unregister-ScheduledTask -TaskName 'RabiLinkRelay' -Confirm:`$false -ErrorAction SilentlyContinue
`$taskXml = Resolve-RelayLayoutPath -Root `$BackupRoot -Relative 'relay-task.xml'
if (Test-Path -LiteralPath `$taskXml) {
    Register-ScheduledTask -TaskName 'RabiLinkRelay' -Xml (Get-Content -LiteralPath `$taskXml -Raw) -Force | Out-Null
    Start-ScheduledTask -TaskName 'RabiLinkRelay'
}
Unregister-ScheduledTask -TaskName 'RabiLinkCaddy' -Confirm:`$false -ErrorAction SilentlyContinue
`$caddyXml = Resolve-RelayLayoutPath -Root `$BackupRoot -Relative 'caddy-task.xml'
if (Test-Path -LiteralPath `$caddyXml) {
    Register-ScheduledTask -TaskName 'RabiLinkCaddy' -Xml (Get-Content -LiteralPath `$caddyXml -Raw) -Force | Out-Null
    Start-ScheduledTask -TaskName 'RabiLinkCaddy'
}
Write-Host 'Relay code and original tasks restored. Live data was not rolled back.'
"@
$deploymentArtifactFiles = @(Get-ChildItem -LiteralPath $bundleRoot -Recurse -File | ForEach-Object { $_.FullName.Substring($bundleRoot.Length + 1).Replace('\', '/') } | Where-Object { $_ -notmatch '^(data|logs)/' })

if (Test-Path -LiteralPath $bundleZip) {
    Remove-Item -LiteralPath $bundleZip -Force
}
Compress-Archive -Path (Join-Path $bundleRoot "*") -DestinationPath $bundleZip -Force
if ($PrepareOnly) {
    [pscustomobject]@{ Prepared = $true; RuntimeOnly = [bool]$RuntimeOnly; BundleRoot = $bundleRoot; BundleZip = $bundleZip }
    return
}

$remotePublicHttpFirewall = ""
$remotePublicHttpNetstat = ""
if ($PublicHttpPort -gt 0) {
    $remotePublicHttpFirewall = "netsh advfirewall firewall add rule name=`"RabiLink Relay $PublicHttpPort`" dir=in action=allow protocol=TCP localport=$PublicHttpPort | Out-Null"
    $remotePublicHttpNetstat = "netstat -ano | findstr `":$PublicHttpPort `"`""
}

Write-Host "[deploy] Uploading bundle to $ServerIp" -ForegroundColor Cyan
$sftpBatchPath = Join-Path $env:TEMP ("rabilink-relay-sftp-" + [DateTime]::Now.ToString("yyyyMMdd-HHmmss") + ".txt")
try {
    Set-Content -LiteralPath $sftpBatchPath -Encoding ASCII -Value @(
        "put `"$bundleZip`" /C:/Windows/Temp/rabilink-relay.zip"
    )
    & sftp -b $sftpBatchPath -i $KeyPath -o StrictHostKeyChecking=accept-new "$Username@$ServerIp"
    if ($LASTEXITCODE -ne 0) {
        throw "sftp failed with exit code $LASTEXITCODE"
    }
} finally {
    if (Test-Path -LiteralPath $sftpBatchPath) {
        Remove-Item -LiteralPath $sftpBatchPath -Force
    }
}

# These same bounded migration functions are exercised locally by the closure test.
$relayRuntimeLiteral = ($relayRuntimeFiles | ForEach-Object { "'$_'" }) -join ", "
$deploymentArtifactLiteral = ($deploymentArtifactFiles | ForEach-Object { "'$_'" }) -join ", "
$runtimeOnlyLiteral = if ($RuntimeOnly) { '$true' } else { '$false' }
$remoteSetup = @"
`$runtimeOnly = $runtimeOnlyLiteral
`$ErrorActionPreference = "Stop"
$relayLayoutFunctions
$relayServiceFunctions
`$remoteRoot = "$RemoteRoot"
`$zipPath = "C:\Windows\Temp\rabilink-relay.zip"
`$stagingRoot = Join-Path `$env:TEMP ("rabilink-relay-stage-" + [Guid]::NewGuid().ToString("N"))
New-Item -ItemType Directory -Force -Path `$remoteRoot | Out-Null
`$backupRoot = Join-Path `$remoteRoot ("backups\code-" + [DateTime]::Now.ToString("yyyyMMdd-HHmmss"))
`$reuseRoot = if ('$ReusePrivateStateBackup') { Resolve-RelayLayoutPath -Root `$remoteRoot -Relative 'backups/$ReusePrivateStateBackup' }
New-Item -ItemType Directory -Force -Path `$backupRoot | Out-Null
`$runtimeFiles = @($relayRuntimeLiteral)
`$legacyRuntimeFiles = @(Get-LegacyRelayRuntimeFiles -Root `$remoteRoot -RuntimeFiles `$runtimeFiles)
`$previousTask = Get-ScheduledTask -TaskName 'RabiLinkRelay' -ErrorAction SilentlyContinue
if (`$previousTask) { Export-ScheduledTask -TaskName 'RabiLinkRelay' | Set-Content -LiteralPath (Join-Path `$backupRoot 'relay-task.xml') -Encoding UTF8 }
`$taskName = "RabiLinkRelay"
`$previousCaddyTask = Get-ScheduledTask -TaskName 'RabiLinkCaddy' -ErrorAction SilentlyContinue
foreach (`$row in @(@{task=`$previousTask; script='start-rabilink-relay.ps1'}, @{task=`$previousCaddyTask; script='start-caddy.ps1'})) {
    Assert-RelayScheduledTaskRoot -Task `$row.task -Root `$remoteRoot -Launcher `$row.script
}
`$caddyTemplateMigration = `$null
if (`$runtimeOnly -and `$previousCaddyTask) {
    `$templatePath = Join-Path `$remoteRoot 'Caddyfile.template'
    if (Test-Path -LiteralPath `$templatePath) { `$caddyTemplateMigration = ConvertTo-RelayCaddyTemplate (Get-Content -LiteralPath `$templatePath -Raw) }
    else { `$caddyTemplateMigration = ConvertTo-RelayCaddyTemplate (Get-Content -LiteralPath (Join-Path `$remoteRoot 'Caddyfile') -Raw) }
    if (-not `$caddyTemplateMigration.Contains('__RABILINK_RELAY_UPSTREAM__')) { throw 'Existing Caddy template requires explicit migration.' }
}
if (`$previousCaddyTask) { Export-ScheduledTask -TaskName 'RabiLinkCaddy' | Set-Content -LiteralPath (Join-Path `$backupRoot 'caddy-task.xml') -Encoding UTF8 }
Stop-ScheduledTask -TaskName `$taskName -ErrorAction SilentlyContinue
Stop-RelayServiceProcesses -Root `$remoteRoot -Role relay
if (`$previousCaddyTask) { Stop-ScheduledTask -TaskName 'RabiLinkCaddy' -ErrorAction SilentlyContinue }
Stop-RelayServiceProcesses -Root `$remoteRoot -Role caddy
`$codeFiles = @(@($deploymentArtifactLiteral) + `$runtimeFiles + `$legacyRuntimeFiles + @('rabilink-relay-runtime-files.json', 'scripts/rabilink-relay-runtime-files.json', 'start-rabilink-relay.ps1', 'health-check.ps1', 'Caddyfile', 'Caddyfile.template', 'start-caddy.ps1', 'package.json'))
`$wsDirectory = Resolve-RelayLayoutPath -Root `$remoteRoot -Relative 'node_modules/ws'
if (Test-Path -LiteralPath `$wsDirectory) {
    `$codeFiles += @(Get-ChildItem -LiteralPath `$wsDirectory -Recurse -File | ForEach-Object { `$_.FullName.Substring(`$remoteRoot.TrimEnd('\', '/').Length + 1).Replace('\', '/') })
}
try {
    Backup-RelayPrivateState -Root `$remoteRoot -BackupRoot `$backupRoot -ReuseRoot `$reuseRoot
    Backup-RelayRuntimeLayout -Root `$remoteRoot -BackupRoot `$backupRoot -Files `$codeFiles
} catch {
    if (`$previousTask) { Start-ScheduledTask -TaskName 'RabiLinkRelay' -ErrorAction SilentlyContinue }
    if (`$previousCaddyTask) { Start-ScheduledTask -TaskName 'RabiLinkCaddy' -ErrorAction SilentlyContinue }
    throw
}
`$codeLayout = @{ version = 1; files = @(); absent = @() }
foreach (`$relative in (`$codeFiles | Sort-Object -Unique)) {
    `$source = Resolve-RelayLayoutPath -Root `$remoteRoot -Relative `$relative
    if (Test-Path -LiteralPath `$source -PathType Leaf) { `$codeLayout.files += @{ path = `$relative; sha256 = (Get-RelayFileHash -LiteralPath `$source).Hash } }
    else { `$codeLayout.absent += `$relative }
}
`$codeLayout | ConvertTo-Json -Depth 5 | Set-Content -LiteralPath (Join-Path `$backupRoot 'code-layout.json') -Encoding UTF8
if (-not `$runtimeOnly -and (Test-Path -LiteralPath (Join-Path `$remoteRoot "ribiwebgui"))) {
    Copy-Item -LiteralPath (Join-Path `$remoteRoot "ribiwebgui") -Destination (Join-Path `$backupRoot "ribiwebgui") -Recurse -Force
}
try {
    New-Item -ItemType Directory -Path `$stagingRoot | Out-Null
    Expand-Archive -Path `$zipPath -DestinationPath `$stagingRoot
    foreach (`$relative in `$runtimeFiles) {
        if (-not (Test-Path -LiteralPath (Join-Path `$stagingRoot `$relative) -PathType Leaf)) { throw "Relay runtime module missing from staged archive: `$relative" }
    }
    Get-ChildItem -LiteralPath `$stagingRoot -Force | Where-Object { -not `$runtimeOnly -or `$_.Name -notin @('data', 'logs') } | ForEach-Object {
        Copy-Item -LiteralPath `$_.FullName -Destination `$remoteRoot -Recurse -Force
    }
} finally {
    if (Test-Path -LiteralPath `$stagingRoot) {
        `$stagingPath = [IO.Path]::GetFullPath(`$stagingRoot)
        `$tempPrefix = [IO.Path]::GetFullPath(`$env:TEMP).TrimEnd('\', '/') + [IO.Path]::DirectorySeparatorChar
        if (-not `$stagingPath.StartsWith(`$tempPrefix, [StringComparison]::OrdinalIgnoreCase)) { throw "Relay staging cleanup escapes TEMP." }
        Remove-Item -LiteralPath `$stagingRoot -Recurse -Force
    }
}
New-Item -ItemType Directory -Force -Path "`$remoteRoot\logs" | Out-Null
if (`$null -ne `$caddyTemplateMigration) { [IO.File]::WriteAllText((Join-Path `$remoteRoot 'Caddyfile.template'), `$caddyTemplateMigration, (New-Object Text.UTF8Encoding(`$false))) }

if (-not `$runtimeOnly) {
if (Get-Service W3SVC -ErrorAction SilentlyContinue) {
    Stop-Service W3SVC -Force -ErrorAction SilentlyContinue
    Set-Service W3SVC -StartupType Disabled
}

Stop-ScheduledTask -TaskName "RabiLinkCaddy" -ErrorAction SilentlyContinue
Stop-RelayServiceProcesses -Root `$remoteRoot -Role caddy

`$caddyDir = "C:\caddy"
`$caddyExe = Join-Path `$caddyDir "caddy.exe"
New-Item -ItemType Directory -Force -Path `$caddyDir | Out-Null
$remotePublicHttpFirewall
if (-not (Test-Path -LiteralPath `$caddyExe)) {
    `$caddyZip = "C:\Windows\Temp\caddy.zip"
    Invoke-WebRequest -Uri "https://github.com/caddyserver/caddy/releases/download/v$CaddyVersion/caddy_${CaddyVersion}_windows_amd64.zip" -OutFile `$caddyZip
    Expand-Archive -Path `$caddyZip -DestinationPath `$caddyDir -Force
}
}

Unregister-ScheduledTask -TaskName `$taskName -Confirm:`$false -ErrorAction SilentlyContinue
`$removedLegacyFiles = @(Remove-LegacyRelayRuntimeLayout -Root `$remoteRoot -LegacyFiles `$legacyRuntimeFiles)
@{ timestamp = [DateTime]::UtcNow.ToString('o'); entry = 'scripts/rabilink-relay-server.mjs'; backupRoot = `$backupRoot; removedLegacyFiles = `$removedLegacyFiles } |
    ConvertTo-Json -Depth 4 | Set-Content -LiteralPath (Join-Path `$remoteRoot 'logs/relay-layout-migration.json') -Encoding UTF8
`$relayStartScript = Join-Path `$remoteRoot "start-rabilink-relay.ps1"
`$relayTaskArguments = '-NoProfile -ExecutionPolicy Bypass -File "{0}"' -f `$relayStartScript
`$action = New-ScheduledTaskAction -Execute "powershell.exe" -Argument `$relayTaskArguments
`$trigger = New-ScheduledTaskTrigger -AtStartup
`$serviceTaskSettings = New-ScheduledTaskSettingsSet -ExecutionTimeLimit ([TimeSpan]::Zero) -RestartCount 999 -RestartInterval (New-TimeSpan -Minutes 1) -StartWhenAvailable
Register-ScheduledTask -TaskName `$taskName -Action `$action -Trigger `$trigger -Settings `$serviceTaskSettings -User "SYSTEM" -RunLevel Highest -Description "RabiLink relay Node.js service" -Force | Out-Null
Start-ScheduledTask -TaskName `$taskName

`$localHealth = `$null
`$endpoint = `$null
for (`$i = 0; `$i -lt 30; `$i += 1) {
    `$endpoint = Get-RelayEndpoint -Root `$remoteRoot
    if (`$endpoint) {
        try { `$localHealth = Invoke-RestMethod -Uri ('http://127.0.0.1:' + `$endpoint.port + '/health') -MaximumRedirection 0 -TimeoutSec 5; if (`$localHealth.ok -eq `$true) { break } } catch { }
    }
    Start-Sleep -Seconds 1
}
if (-not `$endpoint -or `$localHealth.ok -ne `$true) { throw 'RabiLink relay did not pass owned endpoint health check.' }
Start-Sleep -Seconds 5
`$stableEndpoint = Get-RelayEndpoint -Root `$remoteRoot
if (-not `$stableEndpoint -or `$stableEndpoint.run -ne `$endpoint.run) { throw 'Relay owner changed during stabilization.' }
`$localHealth = Invoke-RestMethod -Uri ('http://127.0.0.1:' + `$stableEndpoint.port + '/health') -MaximumRedirection 0 -TimeoutSec 5

if (-not `$runtimeOnly -or `$previousCaddyTask) {
`$caddyExe = "C:\caddy\caddy.exe"
if (-not (Test-Path -LiteralPath `$caddyExe)) { throw "Managed Caddy executable is missing." }
Stop-RelayServiceProcesses -Root `$remoteRoot -Role caddy
`$caddyTaskName = "RabiLinkCaddy"
Stop-ScheduledTask -TaskName `$caddyTaskName -ErrorAction SilentlyContinue
Unregister-ScheduledTask -TaskName `$caddyTaskName -Confirm:`$false -ErrorAction SilentlyContinue
`$caddyStartScript = Join-Path `$remoteRoot "start-caddy.ps1"
`$caddyTaskArguments = '-NoProfile -ExecutionPolicy Bypass -File "{0}"' -f `$caddyStartScript
`$caddyAction = New-ScheduledTaskAction -Execute "powershell.exe" -Argument `$caddyTaskArguments
`$caddyTrigger = New-ScheduledTaskTrigger -AtStartup
Register-ScheduledTask -TaskName `$caddyTaskName -Action `$caddyAction -Trigger `$caddyTrigger -Settings `$serviceTaskSettings -User "SYSTEM" -RunLevel Highest -Description "RabiLink Caddy reverse proxy" -Force | Out-Null
Start-ScheduledTask -TaskName `$caddyTaskName
Start-Sleep -Seconds 5
}

Write-Host "localHealthOk=`$(`$localHealth.ok)"
schtasks /Query /TN `$taskName
schtasks /Query /TN "RabiLinkCaddy"
netstat -ano | findstr ":80 "
netstat -ano | findstr ":443 "
$remotePublicHttpNetstat
"@

Write-Host "[deploy] Configuring remote server" -ForegroundColor Cyan
$remoteSetupPath = Join-Path $env:TEMP ("rabilink-relay-remote-setup-" + [DateTime]::Now.ToString("yyyyMMdd-HHmmss") + ".ps1")
$remoteSetupTarget = "C:\Windows\Temp\rabilink-relay-setup.ps1"
try {
    Set-Content -LiteralPath $remoteSetupPath -Encoding ASCII -Value $remoteSetup
    $setupSftpBatchPath = Join-Path $env:TEMP ("rabilink-relay-setup-sftp-" + [DateTime]::Now.ToString("yyyyMMdd-HHmmss") + ".txt")
    try {
        Set-Content -LiteralPath $setupSftpBatchPath -Encoding ASCII -Value @(
            "put `"$remoteSetupPath`" /C:/Windows/Temp/rabilink-relay-setup.ps1"
        )
        & sftp -b $setupSftpBatchPath -i $KeyPath -o StrictHostKeyChecking=accept-new "$Username@$ServerIp"
        if ($LASTEXITCODE -ne 0) {
            throw "setup sftp failed with exit code $LASTEXITCODE"
        }
    } finally {
        if (Test-Path -LiteralPath $setupSftpBatchPath) {
            Remove-Item -LiteralPath $setupSftpBatchPath -Force
        }
    }

    & ssh -i $KeyPath -o StrictHostKeyChecking=accept-new "$Username@$ServerIp" "powershell -NoProfile -ExecutionPolicy Bypass -File `"$remoteSetupTarget`""
    if ($LASTEXITCODE -ne 0) {
        throw "Remote setup script failed with exit code $LASTEXITCODE"
    }
} finally {
    if (Test-Path -LiteralPath $remoteSetupPath) {
        Remove-Item -LiteralPath $remoteSetupPath -Force
    }
}

Write-Host "[deploy] Public health check" -ForegroundColor Cyan
$publicHealthUrl = "http://$Domain/health"
try {
    $domainHealth = Invoke-RestMethod -Uri "http://$Domain/health" -TimeoutSec 20
    if ($domainHealth.ok -ne $true) {
        throw "domain health did not return ok=true"
    }
    $domainHealth | ConvertTo-Json -Depth 4
} catch {
    Write-Host "[deploy] domain HTTP health check failed or returned non-Relay content; trying IP fallback" -ForegroundColor Yellow
    $ipHealth = Invoke-RestMethod -Uri "http://$ServerIp/health" -TimeoutSec 10
    if ($ipHealth.ok -ne $true) {
        throw "IP health did not return ok=true"
    }
    $ipHealth | ConvertTo-Json -Depth 4
    $publicHealthUrl = "http://$ServerIp/health"
}

Write-Host "[deploy] Done: $publicHealthUrl" -ForegroundColor Green
