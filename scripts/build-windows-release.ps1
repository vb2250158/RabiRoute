param(
    [string]$Version,
    [string]$NodeVersion = "22.17.1",
    [string]$OutputRoot,
    [string]$DesktopRuntimeRoot,
    [string]$HostRuntimeRoot,
    [string]$ReuseInstalledHostRoot,
    [string]$ExpectedInstalledBootstrapSha256,
    [string]$TrackedFilesManifest,
    [string]$CompanionFfmpegPath,
    [string]$CompanionFfmpegSha256,
    [switch]$SkipBuild,
    [switch]$SkipDesktopBuild,
    [switch]$IncludeSpeech,
    [switch]$SkipInstaller,
    [switch]$SkipSmokeTest,
    [switch]$DistributionOnly,
    [switch]$RespectPowerShellExecutionPolicy
)

$ErrorActionPreference = "Stop"
$ProgressPreference = "SilentlyContinue"

$scriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$repo = [System.IO.Path]::GetFullPath((Join-Path $scriptDir ".."))
if (-not $OutputRoot) { $OutputRoot = Join-Path $env:LOCALAPPDATA "RabiRoute\build\windows-release" }
$OutputRoot = [System.IO.Path]::GetFullPath($OutputRoot)
$payload = Join-Path $OutputRoot "version-payload"
$distribution = Join-Path $OutputRoot "distribution"
$package = Get-Content -LiteralPath (Join-Path $repo "package.json") -Raw -Encoding UTF8 | ConvertFrom-Json
if (-not $Version) { $Version = [string]$package.version }
if ($Version -ne [string]$package.version) {
    throw "Release version $Version does not match package.json version $($package.version)."
}

function Write-Step([string]$Message) { Write-Host "[windows-release] $Message" }

function Assert-LocalDirectory([string]$PathValue) {
    if ($PathValue.StartsWith("\\")) {
        throw "Windows release build paths must be on a local disk: $PathValue"
    }
    $root = [System.IO.Path]::GetPathRoot($PathValue).TrimEnd("\")
    $disk = Get-CimInstance Win32_LogicalDisk -Filter "DeviceID='$root'" -ErrorAction SilentlyContinue
    if (-not $disk -or $disk.DriveType -eq 4) {
        throw "Windows release build paths must be on a local disk: $PathValue"
    }
}

function Remove-PayloadEntry([string]$PathValue) {
    $payloadRoot = [System.IO.Path]::GetFullPath($payload).TrimEnd("\", "/")
    $candidate = [System.IO.Path]::GetFullPath($PathValue)
    $payloadPrefix = $payloadRoot + [System.IO.Path]::DirectorySeparatorChar
    if (-not $candidate.StartsWith($payloadPrefix, [System.StringComparison]::OrdinalIgnoreCase)) {
        throw "Refusing to remove a path outside the release payload: $candidate"
    }
    if (-not (Test-Path -LiteralPath $candidate)) { return }

    $item = Get-Item -LiteralPath $candidate -Force
    if (($item.Attributes -band [System.IO.FileAttributes]::ReparsePoint) -ne 0) {
        # Windows PowerShell 5.1 Remove-Item can remove a junction and then throw
        # NullReferenceException. DirectoryInfo.Delete removes only the link.
        $item.Delete()
    } else {
        Remove-Item -LiteralPath $candidate -Recurse -Force
    }
    if (Test-Path -LiteralPath $candidate) {
        throw "Release payload entry was not removed: $candidate"
    }
}

Assert-LocalDirectory $OutputRoot
Assert-LocalDirectory $repo
. (Join-Path $scriptDir 'lib/build-output-boundary.ps1')
if (-not $DesktopRuntimeRoot) {
    $DesktopRuntimeRoot = Join-Path $env:TEMP ("rabiroute-desktop-runtime-" + [guid]::NewGuid().ToString("N"))
}
if (-not $HostRuntimeRoot) {
    $HostRuntimeRoot = Join-Path $env:LOCALAPPDATA ("RabiRoute\build\release-host-" + [guid]::NewGuid().ToString("N"))
}
$desktopRuntime = Assert-BuildOutputBoundary -OutputRoot $DesktopRuntimeRoot -RepositoryRoot $repo `
    -InputPaths @($HostRuntimeRoot, $ReuseInstalledHostRoot)
$hostRuntime = Assert-BuildOutputBoundary -OutputRoot $HostRuntimeRoot -RepositoryRoot $repo `
    -InputPaths @($DesktopRuntimeRoot, $ReuseInstalledHostRoot)
$installerBase = "RabiRoute-$Version-windows-x64-setup"
$setupDefines = @()
if ($RespectPowerShellExecutionPolicy) {
    $installerBase = "RabiRoute-$Version-windows-x64-managed-setup"
    $setupDefines = @('/DRespectPowerShellExecutionPolicy=1')
}
$releaseLeaves = @('version-payload', 'distribution', 'components', 'build-backups',
    "RabiRoute-$Version-windows-x64-portable.zip", "$installerBase.exe", 'SHA256SUMS.txt')
$OutputRoot = Assert-BuildOutputBoundary -OutputRoot $OutputRoot -RepositoryRoot $repo `
    -InputPaths @($desktopRuntime, $hostRuntime, $ReuseInstalledHostRoot, $TrackedFilesManifest) -OwnedLeaves $releaseLeaves
if ($DistributionOnly -and (Test-Path -LiteralPath $OutputRoot) -and (Get-ChildItem -LiteralPath $OutputRoot -Force | Select-Object -First 1)) {
    throw "Use an empty output directory for a local distribution. Existing archives and installers are left untouched."
}

$excludedRuntimeFiles = [System.Collections.Generic.HashSet[string]]::new(
    [System.StringComparer]::OrdinalIgnoreCase)
foreach ($legacyRuntimeFile in @(
    "scripts/Install-RabiRoute-HealthWatchdogTask.ps1",
    "scripts/watch-message-adapters.ps1",
    "scripts/watch-rabiroute-desktop-lifecycle.ps1",
    "scripts/watch-rabiroute-health-hidden.vbs",
    "scripts/watch-rabiroute-health.ps1"
)) {
    [void]$excludedRuntimeFiles.Add($legacyRuntimeFile)
}

$requiredPortableRuntimeFiles = @(
    "packages/rabi-companion/presets.json",
    "packages/rabi-companion/scene-rules.json",
    "packages/rabi-companion/observation.json",
    "scripts/Resolve-RabiRouteManagerUrl.ps1",
    "scripts/resolve-manager.mjs",
    "scripts/start-rabilink-host-upgrade.ps1",
    "scripts/rabilink-host-upgrade.mjs",
    "scripts/rabiroute-update-worker.mjs",
    "scripts/windows-release-components.json",
    "scripts/upgrade-persona-message-config.mjs",
    "scripts/lib/discover-manager-url.mjs",
    "scripts/lib/windows-host-discovery.mjs",
    "apps/rabi-agent/lib/manager-client.mjs",
    "apps/rabi-agent/lib/manager-cli.mjs",
    "apps/rabi-agent/rabi-cli.mjs",
    "apps/rabi-agent/lib/operation-sdk.mjs",
    "apps/rabi-agent/lib/operation-cli.mjs",
    "apps/rabi-agent/lib/operation-result.mjs",
    "apps/rabi-agent/lib/operation-tool-definitions.mjs",
    "apps/rabi-agent/lib/host-endpoint.mjs",
    "apps/rabi-mcp/knowledge-mcp.mjs",
    "apps/rabi-mcp/package.json",
    "apps/rabi-mcp/lib/operation-tools.mjs",
    "apps/rabi-mcp/lib/api-tools.mjs",
    "apps/rabi-mcp/lib/manager-client.mjs",
    "apps/rabi-mcp/lib/host-endpoint.mjs",
    "apps/rabi-mcp/lib/manager-discovery.mjs",
    "apps/rabi-mcp/lib/endpoint-session.mjs",
    "apps/rabi-mcp/lib/knowledge-mcp-server.mjs",
    "apps/rabi-mcp/lib/computer-handoff.mjs",
    "apps/rabi-mcp/lib/knowledge-http-server.mjs",
    "src/plugins/xiaoai-rabiroute/bridge-endpoint.mjs",
    # MCP knowledge tools reuse these canonical contracts independently of Relay.
    "packages/rabi-knowledge-contract/schema.mjs",
    "packages/rabi-knowledge-contract/tools.mjs",
    "packages/rabi-knowledge-contract/receipt.mjs",
    "packages/rabi-api-contract/request.mjs",
    "packages/assistant-runtime/src/visual-canvas.js",
    # PC persona/profile owners need these even when Relay no longer imports them.
    "packages/rabilink-agent-contract/profile.mjs",
    "packages/rabilink-agent-contract/state.mjs",
    "packages/rabilink-agent-contract/persona.mjs",
    "apps/rabi-mcp/lib/knowledge-tools.mjs",
    "apps/rabi-mcp/lib/knowledge-receipt.mjs",
    "scripts/windows/home-assistant/Install-HomeAssistantOs.ps1",
    "scripts/windows/home-assistant/HomeAssistantOsAuthorization.ps1",
    "scripts/lib/release-tracked-manifest.ps1",
    "scripts/lib/copy-installed-host.ps1",
    "scripts/lib/copy-agent-native-assets.ps1",
    "scripts/rabilink-relay-runtime-files.json",
    "scripts/lib/rabilink-relay-runtime-paths.ps1",
    "scripts/lib/rabilink-relay-runtime-paths.json",
    "docs/aiui-agent-profile-http.md",
    "docs/aiui-agent-profile-http_en.md",
    "docs/rabilink-knowledge-operation-receipts.md",
    "docs/rabilink-knowledge-operation-receipts_en.md",
    "docs/knowledge-grant-phone-ui.md",
    "docs/knowledge-grant-phone-ui_en.md"
)
. (Join-Path $scriptDir 'lib/rabilink-relay-runtime-paths.ps1')
$relayRuntimePathRules = Get-Content -LiteralPath (Join-Path $scriptDir 'lib/rabilink-relay-runtime-paths.json') -Raw -Encoding UTF8 | ConvertFrom-Json
$relayRuntimeFiles = Get-Content -LiteralPath (Join-Path $repo 'scripts/rabilink-relay-runtime-files.json') -Raw -Encoding UTF8 | ConvertFrom-Json
foreach ($relative in $relayRuntimeFiles) {
    if (-not (Test-RelayRuntimePath -Relative $relative -Rules $relayRuntimePathRules)) { throw 'Unsafe Relay runtime manifest path' }
    $requiredPortableRuntimeFiles += $relative
}

$trackedManifestEntries = $null
. (Join-Path $scriptDir 'lib/release-tracked-manifest.ps1')
if ($TrackedFilesManifest) {
    $trackedManifestEntries = Read-ReleaseTrackedManifest $TrackedFilesManifest $repo
    $trackedHashes = [Collections.Generic.Dictionary[string,string]]::new([StringComparer]::OrdinalIgnoreCase)
    foreach ($entry in $trackedManifestEntries) { $trackedHashes.Add($entry.path, $entry.sha256) }
}

# Runtime selection is owned by the same plugin copier as native/standalone packages.
# Repository source exports retain tests; Windows runtime payloads use its explicit runtime rule.
$runtimeExclusionsJson = & node.exe (Join-Path $repo 'plugins/contracts/plugin-sdk/public-source.mjs') --runtime-exclusions $repo $TrackedFilesManifest
if ($LASTEXITCODE -ne 0) { throw 'Plugin runtime source selection failed.' }
$runtimeSourceExclusions = [Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
$runtimeExclusionPaths = $runtimeExclusionsJson | ConvertFrom-Json
foreach ($relative in $runtimeExclusionPaths) { [void]$runtimeSourceExclusions.Add([string]$relative) }

function Copy-TrackedTree([string]$RelativeRoot) {
    $prefix = ($RelativeRoot.TrimEnd("\", "/") -replace "\\", "/") + "/"
    if ($null -ne $trackedManifestEntries) {
        $files = @($trackedManifestEntries | Where-Object { $_.path.StartsWith($prefix, [System.StringComparison]::OrdinalIgnoreCase) } | ForEach-Object { $_.path })
    } else {
        $files = & git -C $repo ls-files -- "$prefix*"
        if ($LASTEXITCODE -ne 0) { throw "git ls-files failed for $RelativeRoot" }
    }
    foreach ($relative in $files) {
        if (-not $relative.StartsWith($prefix, [System.StringComparison]::OrdinalIgnoreCase)) { continue }
        if ($excludedRuntimeFiles.Contains($relative) -or $runtimeSourceExclusions.Contains($relative)) { continue }
        $source = Resolve-ReleaseTrackedSourcePath $relative $repo
        if ($null -ne $trackedManifestEntries) {
            $expectedHash = $trackedHashes[$relative]
            if ((Get-FileHash -LiteralPath $source -Algorithm SHA256).Hash -ne $expectedHash) { throw "Tracked hash changed before copy: $relative" }
        }
        $destination = Join-Path $payload ($relative -replace "/", "\")
        New-Item -ItemType Directory -Force -Path (Split-Path -Parent $destination) | Out-Null
        Copy-Item -LiteralPath $source -Destination $destination -Force
        if ($null -ne $trackedManifestEntries -and (Get-FileHash -LiteralPath $destination -Algorithm SHA256).Hash -ne $expectedHash) { throw "Tracked copy hash mismatch: $relative" }
    }
}

function Resolve-Iscc {
    $command = Get-Command ISCC.exe -ErrorAction SilentlyContinue
    if ($command) { return $command.Source }
    $candidates = @(
        "$env:LOCALAPPDATA\Programs\Inno Setup 6\ISCC.exe",
        "${env:ProgramFiles(x86)}\Inno Setup 6\ISCC.exe",
        "$env:ProgramFiles\Inno Setup 6\ISCC.exe"
    )
    foreach ($candidate in $candidates) {
        if ($candidate -and (Test-Path -LiteralPath $candidate)) { return $candidate }
    }
    return $null
}

function Get-PortableRelativePath([string]$RootPath, [string]$FilePath) {
    $rootFull = [System.IO.Path]::GetFullPath($RootPath).TrimEnd("\", "/")
    $fileFull = [System.IO.Path]::GetFullPath($FilePath)
    $prefix = $rootFull + [System.IO.Path]::DirectorySeparatorChar
    if (-not $fileFull.StartsWith($prefix, [System.StringComparison]::OrdinalIgnoreCase)) {
        throw "Portable archive source escaped its distribution root: $fileFull"
    }
    return $fileFull.Substring($prefix.Length).Replace("\", "/")
}

function New-PortableArchive([string]$SourceRoot, [string]$DestinationPath) {
    Add-Type -AssemblyName System.IO.Compression
    Add-Type -AssemblyName System.IO.Compression.FileSystem
    $sourceFull = [System.IO.Path]::GetFullPath($SourceRoot)
    $destinationFull = [System.IO.Path]::GetFullPath($DestinationPath)
    if (Test-Path -LiteralPath $destinationFull) {
        Remove-Item -LiteralPath $destinationFull -Force
    }

    $stream = [System.IO.File]::Open(
        $destinationFull,
        [System.IO.FileMode]::CreateNew,
        [System.IO.FileAccess]::Write,
        [System.IO.FileShare]::None)
    $archive = [System.IO.Compression.ZipArchive]::new(
        $stream,
        [System.IO.Compression.ZipArchiveMode]::Create,
        $false)
    try {
        foreach ($sourceFile in @(Get-ChildItem -LiteralPath $sourceFull -Recurse -Force -File | Sort-Object FullName)) {
            $entryName = Get-PortableRelativePath -RootPath $sourceFull -FilePath $sourceFile.FullName
            [void][System.IO.Compression.ZipFileExtensions]::CreateEntryFromFile(
                $archive,
                $sourceFile.FullName,
                $entryName,
                [System.IO.Compression.CompressionLevel]::Optimal)
        }
    }
    finally {
        $archive.Dispose()
        $stream.Dispose()
    }
}

function Assert-PortableArchiveRoundTrip([string]$SourceRoot, [string]$ArchivePath) {
    $sourceFull = [System.IO.Path]::GetFullPath($SourceRoot)
    $verificationRoot = Join-Path $OutputRoot ("portable-roundtrip-" + [guid]::NewGuid().ToString("N"))
    $verificationFull = [System.IO.Path]::GetFullPath($verificationRoot)
    $outputPrefix = [System.IO.Path]::GetFullPath($OutputRoot).TrimEnd("\", "/") + [System.IO.Path]::DirectorySeparatorChar
    if (-not $verificationFull.StartsWith($outputPrefix, [System.StringComparison]::OrdinalIgnoreCase)) {
        throw "Portable archive verification root escaped the release output: $verificationFull"
    }
    if (Test-Path -LiteralPath $verificationFull) {
        throw "Portable archive verification root already exists: $verificationFull"
    }

    try {
        [System.IO.Compression.ZipFile]::ExtractToDirectory($ArchivePath, $verificationFull, [Text.Encoding]::UTF8)
        $expected = @{}
        foreach ($sourceFile in @(Get-ChildItem -LiteralPath $sourceFull -Recurse -Force -File)) {
            $relative = Get-PortableRelativePath -RootPath $sourceFull -FilePath $sourceFile.FullName
            if ($expected.ContainsKey($relative)) {
                throw "Portable distribution contains a case-insensitive duplicate path: $relative"
            }
            $expected[$relative] = $sourceFile
        }
        $actual = @{}
        foreach ($archiveFile in @(Get-ChildItem -LiteralPath $verificationFull -Recurse -Force -File)) {
            $relative = Get-PortableRelativePath -RootPath $verificationFull -FilePath $archiveFile.FullName
            if ($actual.ContainsKey($relative)) {
                throw "Portable archive contains a case-insensitive duplicate path: $relative"
            }
            $actual[$relative] = $archiveFile
        }

        $missing = @($expected.Keys | Where-Object { -not $actual.ContainsKey($_) } | Sort-Object)
        $unexpected = @($actual.Keys | Where-Object { -not $expected.ContainsKey($_) } | Sort-Object)
        if ($expected.Count -ne $actual.Count -or $missing.Count -gt 0 -or $unexpected.Count -gt 0) {
            throw "Portable archive round-trip does not match the complete distribution. Missing: $($missing -join ', '); unexpected: $($unexpected -join ', ')."
        }

        foreach ($relative in @($expected.Keys | Sort-Object)) {
            $sourceFile = $expected[$relative]
            $archiveFile = $actual[$relative]
            if ([int64]$sourceFile.Length -ne [int64]$archiveFile.Length) {
                throw "Portable archive round-trip changed file size: $relative"
            }
            $sourceHash = (Get-FileHash -Algorithm SHA256 -LiteralPath $sourceFile.FullName).Hash
            $archiveHash = (Get-FileHash -Algorithm SHA256 -LiteralPath $archiveFile.FullName).Hash
            if ($sourceHash -ne $archiveHash) {
                throw "Portable archive round-trip changed file content: $relative"
            }
        }
    }
    finally {
        if (Test-Path -LiteralPath $verificationFull) {
            Remove-Item -LiteralPath $verificationFull -Recurse -Force
        }
    }
}

Set-Location $repo
if (-not $SkipBuild) {
    Write-Step "Installing locked dependencies and building backend + WebGUI"
    & npm.cmd ci
    if ($LASTEXITCODE -ne 0) { throw "npm ci failed." }
    & npm.cmd run build
    if ($LASTEXITCODE -ne 0) { throw "npm run build failed." }
}

function Copy-RequiredPortableRuntimeFiles {
    foreach ($relative in $requiredPortableRuntimeFiles) {
        $source = Join-Path $repo ($relative -replace "/", "\")
        if (-not (Test-Path -LiteralPath $source -PathType Leaf)) {
            throw "Required portable runtime file is missing: $relative"
        }
        $destination = Join-Path $payload ($relative -replace "/", "\")
        New-Item -ItemType Directory -Force -Path (Split-Path -Parent $destination) | Out-Null
        Copy-Item -LiteralPath $source -Destination $destination -Force
        if (-not (Test-Path -LiteralPath $destination -PathType Leaf)) {
            throw "Required portable runtime file was not copied: $relative"
        }
    }
}
Assert-LocalDirectory $desktopRuntime

Assert-LocalDirectory $hostRuntime

if (-not $SkipDesktopBuild) {
    Write-Step "Building the modular RabiRoute Desktop host runtime"
    & (Join-Path $repo "scripts\build-desktop-runtime.ps1") -OutputRoot $desktopRuntime -CompanionFfmpegPath $CompanionFfmpegPath -CompanionFfmpegSha256 $CompanionFfmpegSha256
    if ($LASTEXITCODE -ne 0) { throw "Desktop build failed." }
}

if ($ReuseInstalledHostRoot) {
    if (-not $ExpectedInstalledBootstrapSha256) { throw 'An expected bootstrap hash is required when reusing an installed Host.' }
    Assert-LocalDirectory ([IO.Path]::GetFullPath($ReuseInstalledHostRoot))
    . (Join-Path $scriptDir 'lib/copy-installed-host.ps1')
    Write-Step "Copying the explicitly selected installed Host snapshot"
    Copy-InstalledHostSnapshot -InstallRoot $ReuseInstalledHostRoot -Destination $hostRuntime -ExpectedBootstrapSha256 $ExpectedInstalledBootstrapSha256
} else {
    if ($ExpectedInstalledBootstrapSha256) { throw 'An expected bootstrap hash requires an installed Host root.' }
    Write-Step "Building the unique Windows application Host"
    & (Join-Path $repo "scripts\build-windows-host.ps1") -OutputRoot $hostRuntime
    if ($LASTEXITCODE -ne 0) { throw "Windows Host build failed." }
}

if ($IncludeSpeech -and -not $SkipBuild) {
    Write-Step "Building the RabiSpeech Windows process host"
    & (Join-Path $repo "src\plugins\rabi-speech\scripts\build-windows-host.ps1") -ApplicationRoot $repo
    if ($LASTEXITCODE -ne 0) { throw "RabiSpeech Windows host build failed." }
} elseif (-not $IncludeSpeech) {
    Write-Step "Skipping optional RabiSpeech runtime; use -IncludeSpeech to add it"
}

$required = @(
    "dist\manager.js",
    "dist\plugins\profiles\desktop.json",
    "ribiwebgui\dist\index.html",
    "desktop-runtime\main.py",
    "desktop-runtime\python\python.exe",
    "RabiRouteHost.exe",
    "RabiRouteHost.Core.dll"
)
$speechHostRelative = "src\plugins\rabi-speech\runtime\RabiSpeech.exe"
if ($IncludeSpeech) { $required += $speechHostRelative }
if ($CompanionFfmpegPath) {
    $required += @("desktop-runtime\companion-capture\runtime.py",
        "desktop-runtime\companion-capture\python\python.exe", "desktop-runtime\companion-capture\process_loopback.exe",
        "desktop-runtime\companion-capture\build-receipt.json")
}
foreach ($relative in $required) {
    $requiredPath = if ($relative -eq "RabiRouteHost.exe") {
        Join-Path $hostRuntime $relative
    } elseif ($relative -eq "RabiRouteHost.Core.dll") {
        Join-Path $hostRuntime ("version\" + $relative)
    } elseif ($relative.StartsWith("desktop-runtime\")) {
        Join-Path $desktopRuntime ($relative.Substring("desktop-runtime\".Length))
    } else {
        Join-Path $repo $relative
    }
    if (-not (Test-Path -LiteralPath $requiredPath)) {
        throw "Required build output is missing: $relative"
    }
}

Write-Step "Creating a privacy-safe runtime payload"
. (Join-Path $scriptDir 'lib/release-output-lifecycle.ps1')
$null = Assert-BuildOutputBoundary -OutputRoot $OutputRoot -RepositoryRoot $repo `
    -InputPaths @($desktopRuntime, $hostRuntime, $ReuseInstalledHostRoot, $TrackedFilesManifest) -OwnedLeaves $releaseLeaves
Reset-ReleasePayloadOutput -OutputRoot $OutputRoot -ProtectedRoots @($desktopRuntime, $hostRuntime) -Version $Version
New-Item -ItemType Directory -Force -Path $payload | Out-Null

foreach ($relative in @("dist", "ribiwebgui\dist")) {
    $destination = Join-Path $payload $relative
    New-Item -ItemType Directory -Force -Path (Split-Path -Parent $destination) | Out-Null
    Copy-Item -LiteralPath (Join-Path $repo $relative) -Destination $destination -Recurse -Force
}

# Compiled test files are useful in CI but are not runtime assets.
Get-ChildItem -LiteralPath (Join-Path $payload "dist") -Recurse -File -Filter "*.test.js" |
    Remove-Item -Force

# dist/web-patches holds source-mode Web hot patch candidates produced by
# `npm run build`. They are not release runtime assets, and their hashed
# directory names push staged install paths past MAX_PATH (Expand-Archive then
# fails closed during Setup). Ship the directory empty.
$webPatchCandidates = Join-Path $payload "dist\web-patches"
if (Test-Path -LiteralPath $webPatchCandidates -PathType Container) {
    Get-ChildItem -LiteralPath $webPatchCandidates -Force | Remove-Item -Recurse -Force
}

$versionLogBaseName = -join @(
    [char]0x7248,
    [char]0x672C,
    [char]0x66F4,
    [char]0x65B0,
    [char]0x65E5,
    [char]0x5FD7
)
foreach ($relative in @(
    "package.json",
    "package-lock.json",
    "LICENSE",
    "README.md",
    "README_zh.md",
    "INSTALL.md",
    "INSTALL_en.md",
    ($versionLogBaseName + ".md"),
    ($versionLogBaseName + "_en.md")
)) {
    Copy-Item -LiteralPath (Join-Path $repo $relative) -Destination (Join-Path $payload $relative) -Force
}

Copy-Item -LiteralPath $desktopRuntime -Destination (Join-Path $payload "desktop-runtime") -Recurse -Force
$hostVersionRoot = Join-Path $hostRuntime "version"
$canonicalManifestName = "release-manifest.json"
foreach ($hostVersionEntry in Get-ChildItem -LiteralPath $hostVersionRoot -Force) {
    # The Host runtime has its own narrow self-test manifest. It must never
    # become the identity manifest for the complete Windows release payload.
    if ($hostVersionEntry.Name -eq $canonicalManifestName) { continue }
    Copy-Item -LiteralPath $hostVersionEntry.FullName -Destination (Join-Path $payload $hostVersionEntry.Name) -Recurse -Force
}

foreach ($tree in @(
    "assets",
    "docs",
    "skills",
    "examples\data",
    "apps\rabi-agent",
    "src\plugins",
    "plugins",
    "scripts"
)) {
    Copy-TrackedTree $tree
}

foreach ($relative in @(
    "scripts\compile-hot-patch.mjs",
    "scripts\compile-hot-patch-worker.mjs",
    "scripts\lib\source-patch-dependencies.mjs",
    "scripts\build-source-patches.mjs",
    "scripts\lib\hot-patch-compiler.mjs",
    "source-patches\modules.json",
    "docs\source-hot-patches.md",
    "docs\source-hot-patches_en.md",
    "skills\source-hot-patch-development\SKILL.md"
)) {
    $source = Join-Path $repo $relative
    if (-not (Test-Path -LiteralPath $source -PathType Leaf)) { throw "Required hot patch release file is missing: $relative" }
    $destination = Join-Path $payload $relative
    New-Item -ItemType Directory -Force -Path (Split-Path -Parent $destination) | Out-Null
    Copy-Item -LiteralPath $source -Destination $destination -Force
}

Copy-RequiredPortableRuntimeFiles
. (Join-Path $scriptDir 'lib/copy-agent-native-assets.ps1')
Copy-AgentNativeAssets -AgentRoot (Join-Path $repo 'apps/rabi-agent') -PayloadRoot $payload
foreach ($relative in @("apps\rabi-agent\runtime", "apps\rabi-agent\dist\agent-hooks")) {

    $source = Join-Path $repo $relative
    if (-not (Test-Path -LiteralPath $source -PathType Container)) { throw "Instance Agent runtime was not built: $relative" }
    $destination = Join-Path $payload $relative
    New-Item -ItemType Directory -Force -Path $destination | Out-Null
    foreach ($sourceEntry in Get-ChildItem -LiteralPath $source -Force) {
        Copy-Item -LiteralPath $sourceEntry.FullName -Destination $destination -Recurse -Force
    }
}

. (Join-Path $scriptDir 'lib/build-agent-video-runtime.ps1')
Build-AgentVideoRuntime -Destination (Join-Path $payload 'apps/rabi-agent/dist/desktop-video/win-x64')

if ($IncludeSpeech) {
    $speechHostDestination = Join-Path $payload $speechHostRelative
    New-Item -ItemType Directory -Force -Path (Split-Path -Parent $speechHostDestination) | Out-Null
    Copy-Item -LiteralPath (Join-Path $repo $speechHostRelative) -Destination $speechHostDestination -Force
}

Write-Step "Installing production-only npm dependencies into the payload"
& npm.cmd ci --omit=dev --ignore-scripts --prefix $payload
if ($LASTEXITCODE -ne 0) { throw "Production npm install failed." }

# Materialize every local file: dependency from npm's files/exports contract;
# the tracked resource snapshot may omit new, not-yet-tracked package assets.
& node.exe (Join-Path $scriptDir 'lib/materialize-local-dependencies.mjs') $repo $payload
if ($LASTEXITCODE -ne 0) { throw "Local dependency materialization or exported-entry validation failed." }

$payloadReparsePoints = Get-ChildItem -LiteralPath $payload -Recurse -Force | Where-Object {
    ($_.Attributes -band [System.IO.FileAttributes]::ReparsePoint) -ne 0
}
if ($payloadReparsePoints) {
    throw "Release payload contains non-portable reparse points: $($payloadReparsePoints.FullName -join ', ')"
}

Write-Step "Embedding Node.js $NodeVersion x64"
$nodeArchive = Join-Path $env:TEMP "node-v$NodeVersion-win-x64.zip"
$nodeExtract = Join-Path $env:TEMP "rabiroute-node-$NodeVersion"
if (Test-Path -LiteralPath $nodeExtract) { Remove-Item -LiteralPath $nodeExtract -Recurse -Force }
if (-not (Test-Path -LiteralPath $nodeArchive)) {
    Invoke-WebRequest -UseBasicParsing -Uri "https://nodejs.org/dist/v$NodeVersion/node-v$NodeVersion-win-x64.zip" -OutFile $nodeArchive
}
Expand-Archive -LiteralPath $nodeArchive -DestinationPath $nodeExtract -Force
& (Join-Path $scriptDir "Set-WindowsExecutableIdentity.ps1") `
    -Source (Join-Path $nodeExtract "node-v$NodeVersion-win-x64\node.exe") `
    -Destination (Join-Path $payload "node.exe") -Description "RabiRoute Runtime" -OriginalFilename "RabiRoute.Runtime.exe"

# The standard speech path uses the portable Python even without optional models.
# Brand both interpreters before manifest hashing, including reused desktop builds.
foreach ($identity in @(
    @{ File = "python.exe"; Description = "RabiSpeech" },
    @{ File = "pythonw.exe"; Description = "RabiRoute Desktop" }
)) {
    $interpreter = Join-Path $payload ("desktop-runtime\python\" + $identity.File)
    $branded = $interpreter + ".identity.exe"
    try {
        & (Join-Path $scriptDir "Set-WindowsExecutableIdentity.ps1") `
            -Source $interpreter -Destination $branded -Description $identity.Description -OriginalFilename $identity.File
        Move-Item -LiteralPath $branded -Destination $interpreter -Force
    } finally { if (Test-Path -LiteralPath $branded) { Remove-Item -LiteralPath $branded -Force } }
}

$retiredLifecyclePayloadPaths = @(
    "RabiRoute-Desktop.exe",
    "RabiRoute-Tray.exe",
    "RabiRoute-Tray.new.exe",
    "Start-RabiRoute-Tray.bat",
    "Start-RabiRoute-Health-Watchdog.bat",
    "Start-RabiRoute-MessageAdapter-Watchdog.bat",
    "scripts\Install-RabiRoute-HealthWatchdogTask.ps1",
    "scripts\watch-message-adapters.ps1",
    "scripts\watch-rabiroute-desktop-lifecycle.ps1",
    "scripts\watch-rabiroute-health-hidden.vbs",
    "scripts\watch-rabiroute-health.ps1"
)
$retiredLifecyclePayload = @($retiredLifecyclePayloadPaths | Where-Object {
    Test-Path -LiteralPath (Join-Path $payload $_) -PathType Leaf
})
if ($retiredLifecyclePayload.Count -gt 0) {
    throw "Release payload contains retired lifecycle entries: $($retiredLifecyclePayload -join ', ')"
}

$forbiddenFiles = Get-ChildItem -LiteralPath $payload -Recurse -Force -File | Where-Object {
    $payloadRelative = $_.FullName.Substring($payload.Length).TrimStart("\", "/")
    $payloadRelative -match '(?i)^(data|logs|recordings|transcripts)([\\/]|$)' -or
    ($_.Name -match '^\.env($|\.)' -and $_.Name -ne '.env.example') -or
    $_.Name -match '(?i)(token|cookie|secret).*\.json$'
}
if ($forbiddenFiles) {
    throw "Private/runtime files entered the payload: $($forbiddenFiles.FullName -join ', ')"
}

$rg = Get-Command rg.exe -ErrorAction SilentlyContinue
if ($rg) {
    $firstPartyRoots = @(
        (Join-Path $payload "dist"),
        (Join-Path $payload "ribiwebgui\dist"),
        (Join-Path $payload "docs"),
        (Join-Path $payload "skills"),
        (Join-Path $payload "examples"),
        (Join-Path $payload "src\plugins"),
        (Join-Path $payload "scripts"),
        (Join-Path $payload "desktop-runtime")
    ) | Where-Object { Test-Path -LiteralPath $_ }
    $leaks = & $rg.Source -a -l -F $repo @firstPartyRoots 2>$null
    if ($LASTEXITCODE -eq 0 -and $leaks) {
        throw "Build-machine path found in release payload: $($leaks -join ', ')"
    }
}

# The update catalog metadata under dist/plugins is part of the Web backend fingerprint.
& node.exe (Join-Path $scriptDir "build-update-runtime.mjs") $payload $NodeVersion
if ($LASTEXITCODE -ne 0) { throw "Update compatibility metadata creation failed." }

Write-Step "Archiving the standard Web snapshot against the final packaged backend"
$webSnapshotJson = & node.exe (Join-Path $repo "scripts/build-packaged-web-release.mjs") --package-root $payload
if ($LASTEXITCODE -ne 0) { throw "Packaged Web snapshot construction failed." }
$webSnapshot = ($webSnapshotJson -join "`n") | ConvertFrom-Json
if ($webSnapshot.revision -notmatch '^[a-f0-9]{64}$' -or $webSnapshot.backend -notmatch '^[a-f0-9]{64}$') {
    throw "Invalid packaged Web snapshot identity."
}
$webArchive = Join-Path $payload 'ribiwebgui/web-release.zip'
New-PortableArchive -SourceRoot $webSnapshot.candidateRoot -DestinationPath $webArchive
Assert-PortableArchiveRoundTrip -SourceRoot $webSnapshot.candidateRoot -ArchivePath $webArchive
$webInfo = [ordered]@{ schemaVersion=1; revision=$webSnapshot.revision; backend=$webSnapshot.backend;
    manifest='web-release.json'; archive='web-release.zip'; archiveSha256=(Get-FileHash -LiteralPath $webArchive -Algorithm SHA256).Hash.ToLowerInvariant() }
[IO.File]::WriteAllText((Join-Path $payload 'ribiwebgui/web-release-info.json'), ($webInfo | ConvertTo-Json))
# Keep the hashed source cache out of Setup's staging paths. The verified archive
# above retains the standard manifest and every Web/docs byte at a short path.
Get-ChildItem -LiteralPath (Join-Path $payload 'dist/web-patches') -Force | ForEach-Object { Remove-PayloadEntry $_.FullName }

Write-Step "Creating the canonical release manifest"
$releaseManifestPath = Join-Path $payload $canonicalManifestName
if (Test-Path -LiteralPath $releaseManifestPath) {
    throw "A scoped runtime manifest entered the release payload before canonical manifest creation: $releaseManifestPath"
}
& node.exe (Join-Path $repo "scripts\create-windows-release-manifest.mjs") --payload $payload --version $Version
if ($LASTEXITCODE -ne 0) {
    throw "Release manifest creation failed."
}
$releaseManifest = Get-Content -LiteralPath $releaseManifestPath -Raw -Encoding UTF8 | ConvertFrom-Json
if (-not $releaseManifest.releaseId -or -not $releaseManifest.payloadSha256) {
    throw "Release manifest did not publish a release identity."
}
if ([string]$releaseManifest.packageVersion -ne [string]$Version) {
    throw "Release manifest packageVersion $($releaseManifest.packageVersion) does not match $Version."
}
if ([string]$releaseManifest.appId -ne "io.rabiroute.windows") {
    throw "Release manifest appId $($releaseManifest.appId) is not io.rabiroute.windows."
}

$manifestPaths = [System.Collections.Generic.HashSet[string]]::new(
    [System.StringComparer]::OrdinalIgnoreCase)
foreach ($entry in @($releaseManifest.files)) {
    $releasePath = [string]$entry.path
    if (-not $releasePath -or -not $manifestPaths.Add($releasePath)) {
        throw "Release manifest contains an empty or duplicate file path: $releasePath"
    }
}
$payloadPaths = [System.Collections.Generic.HashSet[string]]::new(
    [System.StringComparer]::OrdinalIgnoreCase)
foreach ($payloadFile in Get-ChildItem -LiteralPath $payload -Recurse -File -Force) {
    if ($payloadFile.FullName -eq $releaseManifestPath) { continue }
    $releasePath = $payloadFile.FullName.Substring($payload.Length + 1).Replace("\", "/")
    [void]$payloadPaths.Add($releasePath)
}
$missingManifestPaths = @($payloadPaths | Where-Object { -not $manifestPaths.Contains($_) })
$unexpectedManifestPaths = @($manifestPaths | Where-Object { -not $payloadPaths.Contains($_) })
if ($manifestPaths.Count -ne $payloadPaths.Count -or $missingManifestPaths.Count -gt 0 -or $unexpectedManifestPaths.Count -gt 0) {
    throw "Canonical release manifest does not cover the complete payload. Missing: $($missingManifestPaths -join ', '); unexpected: $($unexpectedManifestPaths -join ', ')."
}
foreach ($requiredManifestPath in @(
    "RabiRouteHost.Core.dll",
    "node.exe",
    "dist/manager.js",
    "ribiwebgui/dist/index.html",
    "ribiwebgui/web-release.json",
    "ribiwebgui/web-release.zip",
    "ribiwebgui/web-release-info.json",
    "desktop-runtime/main.py",
    "desktop-runtime/python/python.exe"
)) {
    if (-not $manifestPaths.Contains($requiredManifestPath)) {
        throw "Canonical release manifest is missing required runtime file: $requiredManifestPath"
    }
}

Write-Step "Constructing the versioned portable distribution"
New-Item -ItemType Directory -Force -Path (Join-Path $distribution "versions") | Out-Null
$distributionVersion = Join-Path $distribution ("versions\" + [string]$releaseManifest.releaseId)
[IO.Directory]::Move($payload, $distributionVersion)
Copy-Item -LiteralPath (Join-Path $hostRuntime "RabiRouteHost.exe") -Destination (Join-Path $distribution "RabiRouteHost.exe") -Force
$pointer = [ordered]@{
    schemaVersion = 1
    appId = "io.rabiroute.windows"
    releaseId = [string]$releaseManifest.releaseId
    versionPath = "versions/$([string]$releaseManifest.releaseId)"
    payloadSha256 = [string]$releaseManifest.payloadSha256
}
[IO.File]::WriteAllText(
    (Join-Path $distribution "current.json"),
    (($pointer | ConvertTo-Json -Depth 4) + "`n"),
    [Text.UTF8Encoding]::new($false))

$distributionReparsePoints = Get-ChildItem -LiteralPath $distribution -Recurse -Force | Where-Object {
    ($_.Attributes -band [System.IO.FileAttributes]::ReparsePoint) -ne 0
}
if ($distributionReparsePoints) {
    throw "Portable distribution contains non-portable reparse points: $($distributionReparsePoints.FullName -join ', ')"
}
if (-not $SkipSmokeTest) {
    Write-Step "Smoke testing bootstrap -> current.json -> immutable Core"
    $smokeProcess = Start-Process -FilePath (Join-Path $distribution "RabiRouteHost.exe") -ArgumentList "--self-test" -WorkingDirectory $distribution -WindowStyle Hidden -Wait -PassThru
    if ($smokeProcess.ExitCode -ne 0) { throw "Versioned distribution self-test failed with exit code $($smokeProcess.ExitCode)." }
}

Write-Step "Verifying Web compatibility with the delivered runtime"
& (Join-Path $distributionVersion "node.exe") (Join-Path $scriptDir "build-packaged-web-release.mjs") --package-root $distributionVersion --verify
if ($LASTEXITCODE -ne 0) { throw "The Web snapshot does not match the final distribution." }

# A local Host switch consumes this exact verified directory. Archive and installer
# checks below remain mandatory for the corresponding release artifacts.
if ($DistributionOnly) {
    Write-Step "Verified local distribution $($pointer.releaseId) in $distribution"
    return
}

$portableName = "RabiRoute-$Version-windows-x64-portable.zip"
$portablePath = Join-Path $OutputRoot $portableName
$componentOutput = Join-Path $OutputRoot "components"
Write-Step "Splitting the distribution into installer components"
& node.exe (Join-Path $scriptDir "split-windows-release-components.mjs") --distribution $distribution --output $componentOutput | Where-Object { $_ -notmatch '^\{' } | ForEach-Object { Write-Host $_ }
if ($LASTEXITCODE -ne 0) { throw "Component split failed." }
$componentDefinesPath = Join-Path $componentOutput "installer-components.iss"

Write-Step "Creating $portableName"
New-PortableArchive -SourceRoot $distribution -DestinationPath $portablePath
Write-Step "Verifying the portable archive round-trip"
Assert-PortableArchiveRoundTrip -SourceRoot $distribution -ArchivePath $portablePath

$installerPath = $null
if (-not $SkipInstaller) {
    $iscc = Resolve-Iscc
    if (-not $iscc) { throw "Inno Setup 6 (ISCC.exe) was not found." }
    Write-Step "Compiling $installerBase.exe"
    & $iscc "/DAppVersion=$Version" "/DComponentDefinitions=$componentDefinesPath" "/DReleaseId=$([string]$releaseManifest.releaseId)" "/DOutputDir=$OutputRoot" "/DOutputBaseFilename=$installerBase" @setupDefines (Join-Path $repo "installer\RabiRoute.iss")
    if ($LASTEXITCODE -ne 0) { throw "Inno Setup compilation failed." }
    $installerPath = Join-Path $OutputRoot "$installerBase.exe"
    if (-not (Test-Path -LiteralPath $installerPath)) { throw "Installer output was not found: $installerPath" }
}

$artifacts = @($portablePath)
if (-not $SkipInstaller) {
    # The installer fetches optional modules from the matching release, so the
    # per-component archives are release assets of their own.
    $artifacts += @(Get-ChildItem -LiteralPath $componentOutput -Filter "component-*.zip" -File | Sort-Object Name | ForEach-Object { $_.FullName })
}
if ($installerPath) { $artifacts += $installerPath }
$checksumPath = Join-Path $OutputRoot "SHA256SUMS.txt"
$checksumLines = foreach ($artifact in $artifacts) {
    $hash = (Get-FileHash -Algorithm SHA256 -LiteralPath $artifact).Hash.ToLowerInvariant()
    "$hash  $(Split-Path -Leaf $artifact)"
}
[System.IO.File]::WriteAllLines($checksumPath, $checksumLines, [System.Text.UTF8Encoding]::new($false))

Write-Step "Release artifacts are ready in $OutputRoot"
Get-Item -LiteralPath ($artifacts + $checksumPath) | Select-Object Name, Length, FullName
