$ErrorActionPreference = "Stop"
$root = Join-Path $env:LOCALAPPDATA "RabiRoute\components\remote-viewer"
$runtime = Join-Path $root "runtime"
$viewer = Join-Path $root "1.1.0"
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
    $qsb = & $python -E -s -B -c "from pathlib import Path; import PySide6; print(Path(PySide6.__file__).parent / 'qsb.exe')"
    if ($LASTEXITCODE -or !(Test-Path -LiteralPath $qsb)) { throw "Missing Qt shader tools" }
    foreach ($shader in "video.vert","video.frag") {
        $file = Join-Path $viewer "$shader.qsb"
        & $qsb --hlsl 50 -o "$file.new" "$PSScriptRoot\$shader"
        if ($LASTEXITCODE) { throw "Shader compilation failed" }
        Move-Item -LiteralPath "$file.new" -Destination $file -Force
    }
    foreach ($name in "session.py","video_layer.py","viewer.py") {
        $file = Join-Path $viewer $name
        Copy-Item -LiteralPath "$PSScriptRoot\$name" -Destination "$file.new"
        Move-Item -LiteralPath "$file.new" -Destination $file -Force
        if ((Get-FileHash $file).Hash -ne (Get-FileHash "$PSScriptRoot\$name").Hash) { throw "Viewer verification failed" }
    }
} finally {
    Pop-Location
}
Write-Output $viewer
