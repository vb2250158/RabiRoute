function Build-AgentVideoRuntime([string]$Destination) {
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
        $file = [IO.File]::Create((Join-Path $Destination 'ffmpeg.exe.gz'))
        $compressed = [IO.Compression.GZipStream]::new($file, [IO.Compression.CompressionLevel]::Optimal)
        $input = $entry.Open()
        try { $input.CopyTo($compressed) }
        finally { $input.Dispose(); $compressed.Dispose(); $file.Dispose() }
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
