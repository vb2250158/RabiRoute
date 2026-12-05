param(
    [Parameter(Mandatory)][string]$OutputRoot,
    [Parameter(Mandatory)][string]$FfmpegPath,
    [ValidatePattern('^[A-Fa-f0-9]{64}$')][string]$FfmpegSha256,
    [string]$PythonLauncher = "py.exe",
    [string]$PythonArchive
)

$ErrorActionPreference = "Stop"
$repository = Split-Path -Parent $PSScriptRoot
$source = Join-Path $repository "desktop\companion-capture-adapter"
$pythonHash = "608619F8619075629C9C69F361352A0DA6ED7E62F83A0E19C63E0EA32EB7629D"
$pythonUrl = "https://www.python.org/ftp/python/3.10.11/python-3.10.11-embed-amd64.zip"
$cache = Join-Path $env:LOCALAPPDATA "RabiRoute\build-cache"
if (-not $PythonArchive) {
    $cachedArchive = Join-Path $cache "python-3.10.11-embed-amd64.zip"
    if (Test-Path -LiteralPath $cachedArchive -PathType Leaf) { $PythonArchive = $cachedArchive }
} else {
    $PythonArchive = (Get-Item -LiteralPath $PythonArchive).FullName
}
$ffmpeg = (Get-Item -LiteralPath $FfmpegPath).FullName
. (Join-Path $PSScriptRoot 'lib\build-output-boundary.ps1')
$OutputRoot = Assert-BuildOutputBoundary -OutputRoot $OutputRoot -RepositoryRoot $repository -InputPaths @($cache, $ffmpeg, $PythonArchive)
if (Test-Path -LiteralPath $OutputRoot) { throw "Build output must be a new directory: $OutputRoot" }

$ffmpegHash = (Get-FileHash -LiteralPath $ffmpeg -Algorithm SHA256).Hash
if ($FfmpegSha256 -and $ffmpegHash -ne $FfmpegSha256) {
    throw "Managed FFmpeg failed SHA-256 verification: $ffmpeg"
}
$ffmpegVersion = & $ffmpeg -version
if ($LASTEXITCODE -ne 0) { throw "Managed FFmpeg could not run: $ffmpeg" }
$filters = & $ffmpeg -hide_banner -filters
if ($LASTEXITCODE -ne 0 -or -not ($filters -match '^\s*\S+\s+gfxcapture\s')) {
    throw "Managed FFmpeg lacks gfxcapture: $ffmpeg"
}
$encoders = & $ffmpeg -hide_banner -encoders
if ($LASTEXITCODE -ne 0 -or -not ($encoders -match '^\s*V\S*\s+h264_nvenc\s')) {
    throw "Managed FFmpeg lacks h264_nvenc: $ffmpeg"
}
$muxers = & $ffmpeg -hide_banner -muxers
if ($LASTEXITCODE -ne 0 -or -not ($muxers -match '^\s*E\s+segment\s')) {
    throw "Managed FFmpeg lacks the segment muxer: $ffmpeg"
}

$vswhere = Join-Path ([Environment]::GetEnvironmentVariable("ProgramFiles(x86)")) "Microsoft Visual Studio\Installer\vswhere.exe"
$visualStudio = & $vswhere -latest -products "*" -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64 -property installationPath
if ($LASTEXITCODE -ne 0 -or -not $visualStudio) { throw "Visual Studio x64 build tools are required." }
$vcvars = Join-Path $visualStudio "VC\Auxiliary\Build\vcvars64.bat"
if (-not (Test-Path -LiteralPath $vcvars -PathType Leaf)) { throw "Missing x64 compiler setup: $vcvars" }

New-Item -ItemType Directory -Path $OutputRoot | Out-Null
$python = Join-Path $OutputRoot "python"
$site = Join-Path $python "Lib\site-packages"
$build = Join-Path $OutputRoot "_build"
New-Item -ItemType Directory -Path $build | Out-Null
if (-not $PythonArchive) {
    $PythonArchive = Join-Path $build "python-3.10.11-embed-amd64.zip"
    Invoke-WebRequest -UseBasicParsing -Uri $pythonUrl -OutFile $PythonArchive
}
if ((Get-FileHash -LiteralPath $PythonArchive -Algorithm SHA256).Hash -ne $pythonHash) {
    throw "Python 3.10.11 x64 archive failed SHA-256 verification: $PythonArchive"
}
Expand-Archive -LiteralPath $PythonArchive -DestinationPath $python
@("python310.zip", ".", "Lib\site-packages") |
    Set-Content -LiteralPath (Join-Path $python "python310._pth") -Encoding Ascii
$pipArgs = @("--require-hashes", "--only-binary=:all:", "--no-deps", "--no-compile", "--target", $site,
    "-r", (Join-Path $source "requirements.txt"))
& $PythonLauncher -3.10 -m pip --isolated install --index-url https://pypi.org/simple --disable-pip-version-check @pipArgs
if ($LASTEXITCODE -ne 0) { throw "Installing the pinned capture dependencies failed." }
$wheelBin = Join-Path $site "bin"
if (Test-Path -LiteralPath $wheelBin -PathType Container) {
    foreach ($file in Get-ChildItem -LiteralPath $wheelBin -File) { Remove-Item -LiteralPath $file.FullName }
    Remove-Item -LiteralPath $wheelBin
}

foreach ($name in @("runtime.py", "capture.py", "capture_primitives.py", "selection.py", "store.py", "requirements.txt")) {
    Copy-Item -LiteralPath (Join-Path $source $name) -Destination $OutputRoot
}

$oldVcvars = $env:RABI_CAPTURE_VCVARS
$oldLoopbackSource = $env:RABI_CAPTURE_LOOPBACK_SOURCE
$env:RABI_CAPTURE_VCVARS = $vcvars
$env:RABI_CAPTURE_LOOPBACK_SOURCE = Join-Path $source "process_loopback.cpp"
Push-Location -LiteralPath $OutputRoot
try {
    & $env:ComSpec /d /v:off /c 'call "%RABI_CAPTURE_VCVARS%" && cl.exe /nologo /EHsc /std:c++17 /O2 /MT /Fo_build\process_loopback.obj /Feprocess_loopback.exe "%RABI_CAPTURE_LOOPBACK_SOURCE%" /link Ole32.lib Mmdevapi.lib'
    if ($LASTEXITCODE -ne 0 -or -not (Test-Path -LiteralPath "process_loopback.exe" -PathType Leaf)) {
        throw "Building the x64 process audio helper failed."
    }
} finally {
    Pop-Location
    $env:RABI_CAPTURE_VCVARS = $oldVcvars
    $env:RABI_CAPTURE_LOOPBACK_SOURCE = $oldLoopbackSource
}

$runtimePython = Join-Path $python "python.exe"
$entry = Join-Path $OutputRoot "runtime.py"
$loopback = Join-Path $OutputRoot "process_loopback.exe"
$reply = '{"id":"build-smoke","op":"hello"}' |
    & $runtimePython -B -I $entry --private-root $build --ffmpeg $ffmpeg --loopback $loopback
if ($LASTEXITCODE -ne 0) { throw "The isolated runtime did not start." }
$hello = $reply | ConvertFrom-Json
if (-not $hello.ok -or $hello.id -ne "build-smoke" -or $hello.data.version -ne 1) {
    throw "The isolated runtime failed the stdio protocol smoke test."
}
foreach ($file in Get-ChildItem -LiteralPath $build -File) { Remove-Item -LiteralPath $file.FullName }
Remove-Item -LiteralPath $build

# Some wheels already contain bytecode even when pip runs with --no-compile.
# Match the release candidate's cache exclusion before hashing the runtime.
Assert-BuildPathWithoutReparse $OutputRoot -Recurse
$bytecode = Get-ChildItem -LiteralPath $OutputRoot -Force -Recurse | Where-Object {
    ($_.PSIsContainer -and $_.Name -eq "__pycache__") -or
    (-not $_.PSIsContainer -and $_.Extension -eq ".pyc")
} | Sort-Object -Property { $_.FullName.Length } -Descending
foreach ($entry in $bytecode) {
    $target = [IO.Path]::GetFullPath($entry.FullName)
    if ($target -eq $OutputRoot -or -not (Test-BuildPathWithin $target $OutputRoot)) {
        throw "Refusing to remove bytecode outside the new capture runtime: $target"
    }
    Remove-Item -LiteralPath $target -Force -Recurse:$entry.PSIsContainer
}

$sums = Join-Path $OutputRoot "SHA256SUMS"
Get-ChildItem -LiteralPath $OutputRoot -Recurse -File | Sort-Object -Property FullName | ForEach-Object {
    $relative = $_.FullName.Substring($OutputRoot.Length + 1).Replace('\', '/')
    $hash = (Get-FileHash -LiteralPath $_.FullName -Algorithm SHA256).Hash.ToLowerInvariant()
    "$hash  $relative"
} | Set-Content -LiteralPath $sums -Encoding Ascii
[ordered]@{
    protocolVersion = 1
    pythonVersion = "3.10.11"
    pythonArchiveSha256 = $pythonHash
    python = "python/python.exe"
    entry = "runtime.py"
    loopback = "process_loopback.exe"
    ffmpegProbe = $ffmpegVersion[0]
    ffmpegSha256 = $ffmpegHash
    ffmpegHashVerified = [bool]$FfmpegSha256
    ffmpegFeatures = @("gfxcapture", "h264_nvenc", "segment")
    filesManifest = "SHA256SUMS"
    filesManifestSha256 = (Get-FileHash -LiteralPath $sums -Algorithm SHA256).Hash
} | ConvertTo-Json | Set-Content -LiteralPath (Join-Path $OutputRoot "build-receipt.json") -Encoding Ascii
Write-Host "[build-companion-capture-runtime] Built and checked: $OutputRoot"
