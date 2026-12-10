param(
  [string]$Python = "py -3.10",
  [string]$ApplicationRoot = $env:RABIROUTE_PACKAGE_ROOT
)

$ErrorActionPreference = "Stop"
$root = [IO.Path]::GetFullPath((Split-Path -Parent $PSScriptRoot))
$repo = if ($ApplicationRoot -and $ApplicationRoot.Trim()) {
  [IO.Path]::GetFullPath($ApplicationRoot)
} else {
  # The only implicit build layout is this canonical source checkout.
  [IO.Path]::GetFullPath((Join-Path $root "..\..\.."))
}
$buildDeps = Join-Path $root ".builddeps"
$runtime = Join-Path $root "runtime"
$entry = Join-Path $PSScriptRoot "windows_host.py"
$probeConfig = Join-Path $root "config.example.json"
$patcher = Join-Path $repo "scripts\lib\patch-windows-executable.py"
$icon = Join-Path $repo "assets\rabiroute-icon.ico"

foreach ($required in @($entry, $probeConfig, $patcher, $icon)) {
  if (-not (Test-Path -LiteralPath $required -PathType Leaf)) {
    throw "RabiSpeech Windows host build input is missing: $required. Pass -ApplicationRoot <RabiRoute source or SDK tools root>."
  }
}

$pythonArgs = $Python -split "\s+"
$pythonExe = $pythonArgs[0]
$prefixArgs = @($pythonArgs | Select-Object -Skip 1)
& $pythonExe @prefixArgs -c "import sys; assert (3, 10) <= sys.version_info[:2] < (3, 13)"
if ($LASTEXITCODE -ne 0) { throw "RabiSpeech Windows host requires Python 3.10-3.12." }

New-Item -ItemType Directory -Force -Path $buildDeps, $runtime | Out-Null
$previousPythonPath = $env:PYTHONPATH
$previousPythonHome = $env:PYTHONHOME
$previousPath = $env:PATH
$previousDependenciesRoot = $env:RABISPEECH_DEPS_ROOT
$previousServiceRoot = $env:RABISPEECH_ROOT
$previousConfig = $env:RABISPEECH_CONFIG
$probeDependenciesRoot = if ($previousDependenciesRoot) {
  [IO.Path]::GetFullPath($previousDependenciesRoot)
} else {
  $installedDependencies = Join-Path $root ".deps"
  # Source release builds install the launcher before the runtime dependencies.
  if (Test-Path -LiteralPath $installedDependencies) { $installedDependencies } else { $buildDeps }
}
try {
  $env:PYTHONPATH = $buildDeps + $(if ($previousPythonPath) { ";$previousPythonPath" } else { "" })
  # A missing optional build tool is a normal probe result. Emitting an import
  # traceback makes Windows PowerShell 5 stop before the installer branch.
  & $pythonExe @prefixArgs -c "import importlib.util; raise SystemExit(0 if importlib.util.find_spec('PyInstaller') else 1)"
  if ($LASTEXITCODE -ne 0) {
    & $pythonExe @prefixArgs -m pip install --upgrade --target $buildDeps "pyinstaller==6.16.0"
    if ($LASTEXITCODE -ne 0) { throw "Failed to install the RabiSpeech Windows host build dependency." }
  }

  $pythonExecutable = (& $pythonExe @prefixArgs -c "import sys; print(sys.executable)").Trim()
  $pythonHome = (& $pythonExe @prefixArgs -c "import sys; print(sys.base_prefix)").Trim()
  if (-not (Test-Path -LiteralPath $pythonExecutable -PathType Leaf)) {
    throw "Resolved Python executable is missing: $pythonExecutable"
  }

  $hostExe = Join-Path $runtime "RabiSpeech.exe"
  & $pythonExe @prefixArgs $patcher `
    --source $pythonExecutable `
    --destination $hostExe `
    --icon $icon
  if ($LASTEXITCODE -ne 0) { throw "RabiSpeech Windows host resource patch failed." }

  $env:PYTHONHOME = $pythonHome
  $env:PATH = "$pythonHome;$previousPath"
  $env:RABISPEECH_ROOT = $root
  $env:RABISPEECH_DEPS_ROOT = $probeDependenciesRoot
  $env:RABISPEECH_CONFIG = $probeConfig
  $probeOutput = & $hostExe $entry --probe
  if ($LASTEXITCODE -ne 0 -or -not $probeOutput) {
    throw "RabiSpeech Windows host probe did not return runtime information (exit $LASTEXITCODE)."
  }
  $probe = $probeOutput | ConvertFrom-Json
  if ([IO.Path]::GetFullPath([string]$probe.service_root) -ne $root) {
    throw "RabiSpeech Windows host probe resolved the wrong runtime root."
  }
  if ([IO.Path]::GetFullPath([string]$probe.dependencies) -ne $probeDependenciesRoot) {
    throw "RabiSpeech Windows host probe resolved the wrong dependencies root."
  }
} finally {
  $env:PYTHONPATH = $previousPythonPath
  $env:PYTHONHOME = $previousPythonHome
  $env:PATH = $previousPath
  $env:RABISPEECH_DEPS_ROOT = $previousDependenciesRoot
  $env:RABISPEECH_ROOT = $previousServiceRoot
  $env:RABISPEECH_CONFIG = $previousConfig
}

$hostExe = Join-Path $runtime "RabiSpeech.exe"
if (-not (Test-Path -LiteralPath $hostExe -PathType Leaf)) {
  throw "RabiSpeech Windows host output is missing: $hostExe"
}

Get-Item -LiteralPath $hostExe | Select-Object FullName, Length, LastWriteTime
