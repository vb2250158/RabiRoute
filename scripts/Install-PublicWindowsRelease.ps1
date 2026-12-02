# Checks the public Windows x64 channel. Pass -Install to open the verified Setup wizard.
[CmdletBinding()]
param([string]$InstallRoot, [switch]$Install)

$ErrorActionPreference = 'Stop'
$repository = 'vb2250158/RabiRoute'
if (-not $InstallRoot) {
    $uninstaller = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\{8AA50E6D-E598-4A16-AEE5-9117EC9D3756}_is1'
    $InstallRoot = (Get-ItemProperty -LiteralPath $uninstaller -ErrorAction SilentlyContinue).InstallLocation
    if (-not $InstallRoot) { $InstallRoot = Join-Path $env:LOCALAPPDATA 'Programs\RabiRoute' }
}
$InstallRoot = [IO.Path]::GetFullPath($InstallRoot).TrimEnd('\')
$pointerPath = Join-Path $InstallRoot 'current.json'
$current = $null
if (Test-Path -LiteralPath $pointerPath) {
    $pointer = Get-Content -LiteralPath $pointerPath -Raw -Encoding UTF8 | ConvertFrom-Json
    if ($pointer.appId -ne 'io.rabiroute.windows' -or $pointer.releaseId -notmatch '^(\d+\.\d+\.\d+)-[a-fA-F0-9]{12}$') {
        throw "Cannot identify the installed release at $pointerPath. Check the installation location."
    }
    $current = [version]$Matches[1]
} elseif ((Test-Path -LiteralPath $InstallRoot) -and (Get-ChildItem -LiteralPath $InstallRoot -Force | Select-Object -First 1)) {
    throw "No recognized installation pointer in non-empty destination: $InstallRoot"
}
$latestPage = Invoke-WebRequest "https://github.com/$repository/releases/latest" -Method Head -UseBasicParsing
$uri = $latestPage.BaseResponse.ResponseUri
if (-not $uri) { $uri = $latestPage.BaseResponse.RequestMessage.RequestUri }
if ($uri.AbsoluteUri -notmatch ('^https://github\.com/' + [regex]::Escape($repository) + '/releases/tag/v(\d+\.\d+\.\d+)$')) {
    throw 'The public Windows channel did not return a stable release tag.'
}
$latest = [version]$Matches[1]
$name = "RabiRoute-$latest-windows-x64-setup.exe"
$base = "https://github.com/$repository/releases/download/v$latest"
$action = if (-not $current) { 'install' } elseif ($current -lt $latest) { 'update' } else { 'keep' }
[pscustomobject]@{ action=$action; installed=[string]$current; available=[string]$latest; installRoot=$InstallRoot; installer="$base/$name" }
if (-not $Install -or $action -eq 'keep') { return }

$temp = New-Item -ItemType Directory -Path (Join-Path ([IO.Path]::GetTempPath()) ('RabiRoute-setup-' + [guid]::NewGuid().ToString('N')))
$setup = Join-Path $temp.FullName $name
$sums = Join-Path $temp.FullName 'SHA256SUMS.txt'
try {
    Invoke-WebRequest "$base/SHA256SUMS.txt" -UseBasicParsing -OutFile $sums
    $matchesForSetup = @(Select-String -LiteralPath $sums -Pattern ('^([0-9A-Fa-f]{64})\s+\*?' + [regex]::Escape($name) + '$'))
    if ($matchesForSetup.Count -ne 1) { throw "Missing or ambiguous checksum for $name" }
    Invoke-WebRequest "$base/$name" -UseBasicParsing -OutFile $setup
    if ((Get-FileHash -LiteralPath $setup).Hash -ne $matchesForSetup[0].Matches[0].Groups[1].Value) { throw "Checksum mismatch for $name" }
    $log = Join-Path ([IO.Path]::GetTempPath()) ('RabiRoute-setup-' + [guid]::NewGuid().ToString('N') + '.log')
    $process = Start-Process -FilePath $setup -ArgumentList ('/DIR="' + $InstallRoot + '" /LOG="' + $log + '"') -PassThru
    $process.WaitForExit()
    if ($process.ExitCode -ne 0) { throw "Setup exited with code $($process.ExitCode). Setup log: $log. Transaction details (if created): $InstallRoot\.rabiroute-install-transaction.json" }
    $installed = Get-Content -LiteralPath $pointerPath -Raw -Encoding UTF8 | ConvertFrom-Json
    if ($installed.appId -ne 'io.rabiroute.windows' -or $installed.releaseId -notmatch ('^' + [regex]::Escape([string]$latest) + '-[0-9a-f]{12}$')) {
        throw "Setup finished. The requested release could not be confirmed at $pointerPath."
    }
    Write-Output "Installed release $($installed.releaseId) at $InstallRoot."
} finally {
    foreach ($file in @($sums,$setup)) { if (Test-Path -LiteralPath $file) { Remove-Item -LiteralPath $file -Force } }
    if (-not (Get-ChildItem -LiteralPath $temp.FullName -Force)) { [IO.Directory]::Delete($temp.FullName) }
}
