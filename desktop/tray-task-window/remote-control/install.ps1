$ErrorActionPreference = "Stop"
$root = Join-Path $env:LOCALAPPDATA "RabiRoute\components\remote-viewer"
$runtime = Join-Path $root "runtime"
$viewer = Join-Path $root "1.0.0"
if (!(Test-Path "$runtime\Scripts\python.exe")) {
    python -m venv $runtime
    if ($LASTEXITCODE) { throw "Python 3.13 is required" }
}
$python = Join-Path $runtime "Scripts\python.exe"
& $python -E -s -m pip install --only-binary=:all: -r "$PSScriptRoot\requirements.txt"
if ($LASTEXITCODE) { throw "Could not prepare viewer dependencies" }
$shared = Join-Path $PSScriptRoot "..\rabiroute_tray"
$widgets = Join-Path $viewer "rabiroute_tray"
foreach ($part in "__init__", "desktop_widgets", "widget_style", "widget_position", "agent_icon", "qt_async", "timeout_settings", "theme", "themes/__init__", "themes/light/palette", "themes/dark/palette") {
    $file = Join-Path $widgets "$part.py"
    New-Item -ItemType Directory -Force -Path (Split-Path $file) | Out-Null
    Copy-Item -LiteralPath "$shared\$part.py" -Destination $file
}
Copy-Item -LiteralPath "$PSScriptRoot\..\..\..\assets\rabiroute-icon.ico" -Destination $viewer
Push-Location $PSScriptRoot
try {
    & $python -E -s -B -c "import sys; sys.path.append(sys.argv[1]); import viewer" $viewer
    if ($LASTEXITCODE) { throw "Viewer preflight failed" }
    New-Item -ItemType Directory -Force -Path $viewer | Out-Null
    foreach ($name in "session.py","viewer.py") {
        $file = Join-Path $viewer $name
        Copy-Item -LiteralPath "$PSScriptRoot\$name" -Destination "$file.new"
        Move-Item -LiteralPath "$file.new" -Destination $file -Force
        if ((Get-FileHash $file).Hash -ne (Get-FileHash "$PSScriptRoot\$name").Hash) { throw "Viewer verification failed" }
    }
} finally {
    Pop-Location
}
Write-Output $viewer
