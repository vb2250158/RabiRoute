<#
.SYNOPSIS
    RabiRoute 每日 Windows 安装包发布：判断 → 隔离导出 → 一键构建 → 校验 → 发布 → 清理。
.DESCRIPTION
    读取发布状态，锁定本次构建的提交并核对发行资产。所有结论写入结构化 JSON 报告。
    统一用 pwsh 7 执行；不要用 Windows PowerShell 5.1。
.EXAMPLE
    pwsh -NoProfile -File scripts/daily-windows-release.ps1 -PlanOnly
#>
[CmdletBinding()]
param(
    [string]$Repo = (Split-Path -Parent $PSScriptRoot),
    [string]$WorkRoot,
    [switch]$PlanOnly,
    [switch]$SkipCleanup
)

$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest

$Repo = (Resolve-Path -LiteralPath $Repo -ErrorAction Stop).Path
if (-not $WorkRoot) { $WorkRoot = Join-Path (Split-Path -Parent $Repo) '.rabi-release\daily' }
$WorkRoot = [IO.Path]::GetFullPath($WorkRoot)
$worktreeRoot = [IO.Path]::GetFullPath((Join-Path $env:USERPROFILE '.codex\worktrees'))
$script:srcDir = $null
$script:sourceRegistered = $false

$script:Step = 'init'
$script:Report = [ordered]@{
    result      = 'FAILED'
    reason      = ''
    version     = ''
    headSha     = ''
    releaseUrl  = ''
    assets      = @()
    hashes      = @{}
    step        = 'init'
    error       = ''
    log         = ''
    finishedAt  = ''
}

function Write-Step([string]$Message) {
    $script:Step = $Message
    $script:Report.step = $Message
    Write-Host "[daily-release] $Message"
}

function Save-Report {
    param([string]$Path)
    $script:Report.finishedAt = (Get-Date).ToUniversalTime().ToString('o')
    $json = $script:Report | ConvertTo-Json -Depth 8
    [System.IO.File]::WriteAllText($Path, $json, (New-Object System.Text.UTF8Encoding($false)))
    Write-Host "REPORT_JSON=$json"
}

function Invoke-Native {
    param(
        [Parameter(Mandatory)][string]$FilePath,
        [string[]]$Arguments = @(),
        [string]$WorkingDirectory,
        [string]$LogPath,
        [int]$TimeoutSec = 3600
    )
    if (-not $LogPath) { throw 'Invoke-Native requires LogPath.' }
    $logDir = Split-Path -Parent $LogPath
    if (-not (Test-Path -LiteralPath $logDir)) {
        $null = New-Item -ItemType Directory -Path $logDir -Force
    }
    $argLine = ($Arguments | ForEach-Object { if ($_ -match '\s') { '"' + ($_ -replace '"','\"') + '"' } else { $_ } }) -join ' '
    Write-Host "[run] $FilePath $argLine"

    $psi = [System.Diagnostics.ProcessStartInfo]::new()
    $psi.FileName = $FilePath
    foreach ($a in $Arguments) { $psi.ArgumentList.Add($a) }
    $psi.WorkingDirectory = $WorkingDirectory
    $psi.UseShellExecute = $false
    $psi.RedirectStandardOutput = $true
    $psi.RedirectStandardError = $true
    $psi.StandardOutputEncoding = [System.Text.Encoding]::UTF8
    $psi.StandardErrorEncoding = [System.Text.Encoding]::UTF8

    $proc = [System.Diagnostics.Process]::new()
    $proc.StartInfo = $psi
    $outEvent = [System.IO.File]::Open($LogPath, [System.IO.FileMode]::Create, [System.IO.FileAccess]::Write, [System.IO.FileShare]::Read)
    try {
        $null = $proc.Start()
        # 异步抽取，避免大输出填满管道导致死锁
        $outTask = $proc.StandardOutput.ReadToEndAsync()
        $errTask = $proc.StandardError.ReadToEndAsync()
        if (-not $proc.WaitForExit($TimeoutSec * 1000)) {
            try { $proc.Kill($true) } catch { }
            $script:Report.log = $LogPath
            throw "Command timed out after ${TimeoutSec}s: $FilePath"
        }
        $bytes = [System.Text.Encoding]::UTF8.GetBytes($outTask.GetAwaiter().GetResult())
        $outEvent.Write($bytes, 0, $bytes.Length)
        $errBytes = [System.Text.Encoding]::UTF8.GetBytes($errTask.GetAwaiter().GetResult())
        if ($errBytes.Length -gt 0) {
            $separator = [System.Text.Encoding]::UTF8.GetBytes("`n--- STDERR ---`n")
            $outEvent.Write($separator, 0, $separator.Length)
            $outEvent.Write($errBytes, 0, $errBytes.Length)
        }
        $code = $proc.ExitCode
    } finally {
        $outEvent.Dispose()
        $proc.Dispose()
    }
    if ($code -ne 0) {
        $tail = Get-Content -LiteralPath $LogPath -Tail 40 -ErrorAction SilentlyContinue
        $script:Report.log = $LogPath
        $script:Report.error = ($tail -join "`n")
        throw "Command failed (exit $code): $FilePath $argLine`n$($tail -join "`n")"
    }
    return $code
}

function Get-ReleaseState {
    param([string]$Tag)
    # release not found 是正常情况，用单次调用避免 3 次重试浪费
    $psi = [System.Diagnostics.ProcessStartInfo]::new()
    $psi.FileName = 'gh'
    @('release','view',$Tag,'--json','tagName,isDraft,publishedAt,assets,url') | ForEach-Object { $psi.ArgumentList.Add($_) }
    $psi.UseShellExecute = $false
    $psi.RedirectStandardOutput = $true
    $psi.RedirectStandardError = $true
    $psi.WorkingDirectory = $Repo
    $p = [System.Diagnostics.Process]::new()
    $p.StartInfo = $psi
    try {
        $null = $p.Start()
        $outTask = $p.StandardOutput.ReadToEndAsync()
        $errTask = $p.StandardError.ReadToEndAsync()
        if (-not $p.WaitForExit(30000)) {
            try { $p.Kill($true) } catch { }
            throw "gh release view timed out for ${Tag}"
        }
        $out = $outTask.GetAwaiter().GetResult()
        $err = $errTask.GetAwaiter().GetResult()
        if ($p.ExitCode -ne 0) {
            $msg = $err.Trim()
            if ($msg -match '^release not found\.?$|^HTTP 404: Not Found \(https://api\.github\.com/repos/[^/]+/[^/]+/releases/tags/[^)]+\)$') {
                Write-Host "[gh] view ${Tag}: release not found"
                return $null
            }
            # 网络/鉴权失败不能当成"未发布"，否则会重复构建
            throw "gh release view failed for ${Tag}: $msg"
        }
        return ($out | ConvertFrom-Json)
    } finally {
        $p.Dispose()
    }
}

function Get-OriginTagCommit([string]$Tag) {
    $ref = "refs/tags/$Tag"
    $lines = @(& git -C $Repo ls-remote --tags origin $ref "$ref^{}")
    if ($LASTEXITCODE -ne 0) { throw "Could not read origin tag $Tag" }
    $target = @($lines | Where-Object { $_.EndsWith("`t$ref^{}") })
    if ($target.Count -eq 0) { $target = @($lines | Where-Object { $_.EndsWith("`t$ref") }) }
    if ($target.Count -gt 0) { return ($target[0] -split "`t")[0] }
    return ''
}

function Remove-OwnedWorktree {
    if ($SkipCleanup -or -not $script:sourceRegistered) { return }
    $entry = Get-Item -LiteralPath $script:srcDir -ErrorAction Stop
    $prefix = $worktreeRoot.TrimEnd('\') + '\'
    if (-not $entry.FullName.StartsWith($prefix, [StringComparison]::OrdinalIgnoreCase) -or
        $entry.Attributes.HasFlag([IO.FileAttributes]::ReparsePoint) -or
        $entry.Parent.Attributes.HasFlag([IO.FileAttributes]::ReparsePoint) -or
        -not (Test-Path -LiteralPath (Join-Path $entry.FullName '.git') -PathType Leaf)) {
        throw "Refusing to remove an unrecognized release worktree: $($entry.FullName)"
    }
    & git -C $Repo worktree remove --force $entry.FullName
    if ($LASTEXITCODE -ne 0) { throw "Could not remove owned worktree: $($entry.FullName)" }
    $script:sourceRegistered = $false
}

function Test-ReleaseComplete {
    param($State, [string[]]$ExpectedNames)
    if (-not $State -or $State.isDraft) { return $false }
    $uploaded = @($State.assets | Where-Object { $_.state -eq 'uploaded' } | ForEach-Object { $_.name })
    foreach ($n in $ExpectedNames) {
        if ($n -notin $uploaded) { return $false }
    }
    return $true
}

$reportPath = Join-Path $WorkRoot 'report.json'
if (-not (Test-Path -LiteralPath $WorkRoot)) {
    $null = New-Item -ItemType Directory -Path $WorkRoot -Force
}

try {
    # 0. 前置检查
    Write-Step 'preflight'
    if (-not (Test-Path -LiteralPath (Join-Path $Repo '.git'))) { throw "Not a git repository: $Repo" }
    $gh = Get-Command gh -ErrorAction SilentlyContinue
    if (-not $gh) { throw 'gh CLI not found in PATH.' }
    pwsh -NoProfile -Command 'exit 0' | Out-Null
    if ($LASTEXITCODE -ne 0) { throw 'pwsh 7 is required but not available.' }

    # 1. 判断是否需要发布
    Write-Step 'decide'
    Push-Location $Repo
    try {
        & git fetch origin --quiet
        if ($LASTEXITCODE -ne 0) { throw 'git fetch origin failed.' }
        $revision = @(& git rev-parse --verify 'origin/main^{commit}')
        if ($LASTEXITCODE -ne 0 -or $revision.Count -ne 1 -or $revision[0] -notmatch '^[a-f0-9]{40,64}$') {
            throw 'Could not determine the origin/main commit.'
        }
        $headSha = $revision[0]
        $pkgRaw = & git show "${headSha}:package.json"
        if ($LASTEXITCODE -ne 0 -or -not $pkgRaw) { throw 'Could not read package.json from the selected commit.' }
        $pkg = ($pkgRaw | Out-String | ConvertFrom-Json)
        $version = [string]$pkg.version
        if ($version -notmatch '^\d+\.\d+\.\d+$') { throw "Invalid Windows release version: $version" }
    } finally {
        Pop-Location
    }
    $tag = "v$version"
    $script:Report.version = $version
    $script:Report.headSha = $headSha

    $state = Get-ReleaseState -Tag $tag
    $existingTarget = Get-OriginTagCommit $tag
    if ($state -or ($existingTarget -and $existingTarget -ne $headSha)) {
        $script:Report.result = 'SKIPPED'
        $script:Report.reason = if ($state -and $state.isDraft) {
            "$tag 已有发行草稿，由草稿 owner 继续处理。"
        } elseif (($state -and $existingTarget -eq $headSha)) {
            "$tag 已发布，指向所选提交。"
        } else {
            "$tag 的现有发行或标签与所选提交不一致。"
        }
        if ($state) { $script:Report.releaseUrl = [string]$state.url }
        Write-Step 'done'
        Save-Report $reportPath
        exit 0
    }
    if ($PlanOnly) {
        $script:Report.result = 'READY'
        $script:Report.reason = "$tag 可从已锁定的提交构建。"
        Write-Step 'done'
        Save-Report $reportPath
        exit 0
    }

    Write-Step 'export'
    $runId = "$(Get-Date -Format 'yyyyMMdd-HHmmss')-$([guid]::NewGuid().ToString('N'))"
    $checkoutFolder = Join-Path $worktreeRoot "daily-windows-$version-$runId"
    $null = New-Item -ItemType Directory -Path $checkoutFolder
    $script:srcDir = Join-Path $checkoutFolder 'RabiRoute'
    $srcDir = $script:srcDir
    $outDir = Join-Path $WorkRoot "output-$version-$runId"
    $logDir = Join-Path $WorkRoot "logs-$version-$runId"
    & git -C $Repo worktree add --detach $srcDir $headSha
    if ($LASTEXITCODE -ne 0) { throw 'git worktree add failed.' }
    $script:sourceRegistered = $true
    $checkoutRevision = & git -C $srcDir rev-parse HEAD
    if ($LASTEXITCODE -ne 0 -or $checkoutRevision -ne $headSha) { throw 'Isolated source does not match the selected commit.' }

    # 3. 一键构建：build-windows-release.ps1 内部串起 npm ci / build / desktop / host / packaging
    Write-Step 'build'
    $buildLog = Join-Path $logDir 'build-windows-release.log'
    Invoke-Native -FilePath 'pwsh' `
        -Arguments @('-NoProfile','-File',(Join-Path $srcDir 'scripts/build-windows-release.ps1'),
                     '-Version',$version,'-IncludeSpeech',
                     '-OutputRoot',$outDir) `
        -WorkingDirectory $srcDir -LogPath $buildLog -TimeoutSec 5400

    # 4. 校验：SHA256SUMS.txt 逐项核对，得到完整资产清单
    Write-Step 'verify'
    $sumsPath = Join-Path $outDir 'SHA256SUMS.txt'
    if (-not (Test-Path -LiteralPath $sumsPath)) { throw "SHA256SUMS.txt missing: $sumsPath" }
    $sumsEntry = Get-Item -LiteralPath $sumsPath
    if ($sumsEntry.PSIsContainer -or $sumsEntry.Attributes.HasFlag([IO.FileAttributes]::ReparsePoint) -or
        $sumsEntry.Parent.Attributes.HasFlag([IO.FileAttributes]::ReparsePoint)) {
        throw 'The checksum manifest must be a file in the build output.'
    }
    $assetPaths = [ordered]@{}
    foreach ($line in (Get-Content -LiteralPath $sumsPath)) {
        if ($line -notmatch '^([a-f0-9]{64})\s{2}([A-Za-z0-9][A-Za-z0-9._-]+)$') {
            throw 'Unexpected line in SHA256SUMS.txt.'
        }
        $hash = $Matches[1]
        $name = $Matches[2]
        $topLevel = $name -in @("RabiRoute-$version-windows-x64-portable.zip", "RabiRoute-$version-windows-x64-setup.exe")
        if (-not $topLevel -and $name -notmatch '^component-[A-Za-z0-9._-]+\.zip$') {
            throw "Unexpected Windows release asset: $name"
        }
        if ($assetPaths.Contains($name)) { throw "Duplicate Windows release asset: $name" }
        $candidate = if ($topLevel) { Join-Path $outDir $name } else { Join-Path $outDir 'components' $name }
        if (-not (Test-Path -LiteralPath $candidate -PathType Leaf)) { throw "Missing Windows release asset: $name" }
        $entry = Get-Item -LiteralPath $candidate
        if ($entry.Attributes.HasFlag([IO.FileAttributes]::ReparsePoint) -or
            $entry.Parent.Attributes.HasFlag([IO.FileAttributes]::ReparsePoint)) {
            throw "Release asset must be a file in the build output: $name"
        }
        $actual = (Get-FileHash -LiteralPath $candidate -Algorithm SHA256).Hash.ToLowerInvariant()
        if ($actual -ne $hash.ToLowerInvariant()) { throw "SHA256 mismatch for $name" }
        $script:Report.hashes[$name] = $actual
        $assetPaths[$name] = $candidate
    }
    foreach ($name in @("RabiRoute-$version-windows-x64-portable.zip", "RabiRoute-$version-windows-x64-setup.exe")) {
        if (-not $assetPaths.Contains($name)) { throw "Required Windows release asset missing from checksums: $name" }
    }
    $assetPaths['SHA256SUMS.txt'] = $sumsPath
    $assetNames = @($assetPaths.Keys)
    $script:Report.assets = $assetNames

    Write-Step 'publish'
    $remote = @(& git -C $Repo ls-remote --exit-code --heads origin 'refs/heads/main')
    if ($LASTEXITCODE -ne 0 -or $remote.Count -ne 1) { throw 'Could not verify origin/main before publishing.' }
    $remoteHead = ($remote[0] -split "`t")[0]
    $state = Get-ReleaseState -Tag $tag
    $existingTarget = Get-OriginTagCommit $tag
    if ($remoteHead -ne $headSha -or $state -or ($existingTarget -and $existingTarget -ne $headSha)) {
        $script:Report.result = 'SKIPPED'
        $script:Report.reason = '构建完成后远端主线、发行记录或标签发生变化，保留本次构建产物。'
        Remove-OwnedWorktree
        Save-Report $reportPath
        exit 0
    }

    Push-Location $Repo
    try {
        $notesPath = Join-Path $logDir "notes-$version.md"
        $changelog = Join-Path $srcDir '版本更新日志.md'
        $section = ''
        if (Test-Path -LiteralPath $changelog) {
            $lines = Get-Content -LiteralPath $changelog -Encoding UTF8
            $start = -1
            for ($i = 0; $i -lt $lines.Count; $i++) {
                if ($lines[$i] -match "^##\s+$([regex]::Escape($version))\s+-") { $start = $i; break }
            }
            if ($start -ge 0) {
                $end = $start + 1
                while ($end -lt $lines.Count -and $lines[$end] -notmatch '^##\s+') { $end++ }
                $section = ($lines[$start..($end - 1)] -join "`n").Trim()
            }
        }
        $installTable = @(
            '',
            '| 文件 | 用途 |',
            '| --- | --- |',
            "| RabiRoute-$version-windows-x64-setup.exe | 安装版，运行后通过开始菜单启动 |",
            "| RabiRoute-$version-windows-x64-portable.zip | 便携版，解压后运行 RabiRouteHost.exe |",
            '| SHA256SUMS.txt | 各资产 SHA-256 校验值 |',
            '',
            "Full Changelog: https://github.com/vb2250158/RabiRoute/commits/$tag"
        ) -join "`n"
        [System.IO.File]::WriteAllText($notesPath, ($section + "`n" + $installTable), (New-Object System.Text.UTF8Encoding($false)))

        $publishLog = Join-Path $logDir 'gh-release-create.log'
        $args = @('release','create',$tag,'--target',$headSha,
                  '--title',"RabiRoute $tag",'--notes-file',$notesPath)
        $args += @($assetPaths.Values)
        Invoke-Native -FilePath 'gh' -Arguments $args -WorkingDirectory $Repo -LogPath $publishLog -TimeoutSec 1800
    } finally {
        Pop-Location
    }

    # 6. 发布后核验：必须非 Draft 且全部资产 uploaded
    Write-Step 'confirm'
    $final = Get-ReleaseState -Tag $tag
    if ((Get-OriginTagCommit $tag) -ne $headSha -or -not (Test-ReleaseComplete -State $final -ExpectedNames $assetNames)) {
        $names = if ($final) { @($final.assets | ForEach-Object { "$($_.name):$($_.state)" }) -join ', ' } else { 'release not found' }
        throw "Release $tag is not complete (draft or assets not uploaded). Assets: $names"
    }
    $script:Report.releaseUrl = [string]$final.url
    $script:Report.result = 'PUBLISHED'
    $script:Report.reason = "$tag 发布完成，共 $($assetNames.Count) 个资产，SHA-256 全部一致。"

    if (-not $SkipCleanup) {
        Write-Step 'cleanup'
        try { Remove-OwnedWorktree } catch { Write-Host "[cleanup] $($_.Exception.Message)" }
    }

    Write-Step 'done'
    Save-Report $reportPath
    exit 0
}
catch {
    $script:Report.result = 'FAILED'
    $script:Report.step = $script:Step
    $script:Report.error = $_.Exception.Message
    if (-not $script:Report.log) { $script:Report.log = '' }
    try { Remove-OwnedWorktree } catch { Write-Host "[cleanup] $($_.Exception.Message)" }
    Write-Host "[daily-release] FAILED at $($script:Step): $($_.Exception.Message)"
    Save-Report $reportPath
    exit 1
}
