function Build-AgentDesktopEncoder([string]$Destination) {
    $source = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '../../apps/rabi-agent/desktop/video/desktop-video.cpp')).Path
    $vswhere = Join-Path ([Environment]::GetEnvironmentVariable('ProgramFiles(x86)')) 'Microsoft Visual Studio\Installer\vswhere.exe'
    $installation = & $vswhere -latest -products '*' -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64 -property installationPath
    if (!$installation) { throw 'Desktop video requires Visual Studio C++ x64 and the Windows 10 SDK.' }
    $vcvars = Join-Path $installation 'VC\Auxiliary\Build\vcvars64.bat'
    [IO.Directory]::CreateDirectory($Destination) | Out-Null
    $output = Join-Path (Resolve-Path -LiteralPath $Destination).Path 'RabiAgent.DesktopVideo.exe'
    $obj = Join-Path ([IO.Path]::GetTempPath()) ("desktop-video-" + [guid]::NewGuid().ToString('N') + '.obj')
    # Configure only the compiler process. Nothing from vcvars leaks into the
    # caller's build environment or the running Agent.
    $compiler = New-Object Diagnostics.ProcessStartInfo
    $compiler.FileName = $env:ComSpec
    $compiler.UseShellExecute = $false
    $compiler.CreateNoWindow = $true
    $compiler.EnvironmentVariables['RABI_VIDEO_VCVARS'] = $vcvars
    $compiler.EnvironmentVariables['RABI_VIDEO_SOURCE'] = $source
    $compiler.EnvironmentVariables['RABI_VIDEO_OUTPUT'] = $output
    $compiler.EnvironmentVariables['RABI_VIDEO_OBJECT'] = $obj
    $compiler.Arguments = '/d /s /c "call "%RABI_VIDEO_VCVARS%" >nul && cl.exe /nologo /std:c++17 /utf-8 /O2 /W4 /EHsc /MT /DUNICODE /D_UNICODE /D_WIN32_WINNT=0x0A00 /Fo"%RABI_VIDEO_OBJECT%" /Fe"%RABI_VIDEO_OUTPUT%" "%RABI_VIDEO_SOURCE%" /link /Brepro /INCREMENTAL:NO d3d11.lib dxgi.lib mfplat.lib mf.lib mfuuid.lib ole32.lib oleaut32.lib user32.lib winmm.lib evr.lib strmiids.lib"'
    try {
        $job = [Diagnostics.Process]::Start($compiler)
        $job.WaitForExit()
        if ($job.ExitCode -ne 0 -or !(Test-Path -LiteralPath $output -PathType Leaf)) {
            throw 'Building the x64 desktop encoder failed.'
        }
    } finally {
        if (Test-Path -LiteralPath $obj -PathType Leaf) { Remove-Item -LiteralPath $obj -Force }
    }
}

function Build-AgentVideoRuntime([string]$Destination) {
    Build-AgentDesktopEncoder -Destination $Destination
    $version = '9.1'
    $name = "ffmpeg-$version-essentials_build"
    $archiveHash = 'B9BBBB3ACECE000CBEEC994F856649354E52C773807841E78908374B24D658FD'
    $source = "https://www.gyan.dev/ffmpeg/builds/packages/$name.zip"
    $cache = Join-Path $env:LOCALAPPDATA 'RabiRoute/build-cache/ffmpeg'
    [IO.Directory]::CreateDirectory($cache) | Out-Null
    $archive = Join-Path $cache "$name.zip"
    if (!(Test-Path -LiteralPath $archive -PathType Leaf) -or (Get-FileHash -LiteralPath $archive -Algorithm SHA256).Hash -ne $archiveHash) {
        $download = Join-Path $cache ([guid]::NewGuid().ToString('N') + '.zip')
        try {
            Invoke-WebRequest -Uri $source -OutFile $download -UseBasicParsing -TimeoutSec 180
            if ((Get-FileHash -LiteralPath $download -Algorithm SHA256).Hash -ne $archiveHash) {
                throw 'FFmpeg download differs from the pinned vendor checksum.'
            }
            Move-Item -LiteralPath $download -Destination $archive -Force
        } finally {
            if (Test-Path -LiteralPath $download -PathType Leaf) { [IO.File]::Delete($download) }
        }
    }

    [IO.Directory]::CreateDirectory($Destination) | Out-Null
    Add-Type -AssemblyName System.IO.Compression.FileSystem
    $zip = [IO.Compression.ZipFile]::OpenRead($archive)
    try {
        $entry = $zip.GetEntry("$name/bin/ffmpeg.exe")
        if (!$entry) { throw 'The verified FFmpeg archive is missing its executable.' }
        $sha = [Security.Cryptography.SHA256]::Create()
        $input = $entry.Open()
        try { $binaryHash = [BitConverter]::ToString($sha.ComputeHash($input)).Replace('-', '').ToLowerInvariant() }
        finally { $input.Dispose(); $sha.Dispose() }
        [IO.Compression.ZipFileExtensions]::ExtractToFile($entry, (Join-Path $Destination 'ffmpeg.exe'), $true)
        foreach ($notice in @('LICENSE', 'README.txt')) {
            [IO.Compression.ZipFileExtensions]::ExtractToFile($zip.GetEntry("$name/$notice"), (Join-Path $Destination $notice), $true)
        }
        [ordered]@{
            version = $version
            size = $entry.Length
            sha256 = $binaryHash
            archive = $source
            archiveSha256 = $archiveHash.ToLowerInvariant()
            source = 'https://github.com/FFmpeg/FFmpeg/tree/74e4393595'
            vendor = 'https://github.com/GyanD/codexffmpeg/releases/tag/9.1'
        } | ConvertTo-Json -Compress | Set-Content -LiteralPath (Join-Path $Destination 'ffmpeg.json') -Encoding UTF8
    } finally { $zip.Dispose() }
}
