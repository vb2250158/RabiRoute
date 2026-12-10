[CmdletBinding()]
param(
    [string]$ProjectDir,
    [string]$JavaHome = $env:JAVA_HOME,
    [string]$OutputPath,
    [switch]$SkipBuild,
    [string]$MobileWakeAar,
    [string]$MobileWakeModelDir,
    [switch]$WithoutMobileWake
)

$ErrorActionPreference = "Stop"

if (-not $ProjectDir) {
    $ProjectDir = Split-Path -Parent $PSScriptRoot
}

function Invoke-Checked {
    param(
        [Parameter(Mandatory = $true)]
        [string]$FilePath,
        [Parameter(ValueFromRemainingArguments = $true)]
        [string[]]$Arguments
    )

    & $FilePath @Arguments
    if ($LASTEXITCODE -ne 0) {
        throw "Command failed with exit code $LASTEXITCODE`: $FilePath $($Arguments -join ' ')"
    }
}

function Resolve-AndroidSdk {
    param([string]$Root)

    foreach ($candidate in @($env:ANDROID_SDK_ROOT, $env:ANDROID_HOME)) {
        if ($candidate -and (Test-Path -LiteralPath $candidate -PathType Container)) {
            return (Resolve-Path -LiteralPath $candidate).Path
        }
    }

    $propertiesPath = Join-Path $Root "local.properties"
    if (Test-Path -LiteralPath $propertiesPath -PathType Leaf) {
        $sdkLine = Get-Content -LiteralPath $propertiesPath |
            Where-Object { $_ -match "^\s*sdk\.dir\s*=" } |
            Select-Object -First 1
        if ($sdkLine) {
            $sdkValue = ($sdkLine -replace "^\s*sdk\.dir\s*=\s*", "") -replace "\\\\", "\"
            $candidate = if ([IO.Path]::IsPathRooted($sdkValue)) {
                $sdkValue
            } else {
                Join-Path $Root $sdkValue
            }
            if (Test-Path -LiteralPath $candidate -PathType Container) {
                return (Resolve-Path -LiteralPath $candidate).Path
            }
        }
    }

    throw "Android SDK not found. Set ANDROID_SDK_ROOT/ANDROID_HOME or configure local.properties."
}

function Resolve-BuildTool {
    param(
        [string]$SdkRoot,
        [string]$Name
    )

    $tool = Get-ChildItem -LiteralPath (Join-Path $SdkRoot "build-tools") -Directory |
        Sort-Object {
            try { [version]$_.Name } catch { [version]"0.0" }
        } -Descending |
        ForEach-Object {
            $candidate = Join-Path $_.FullName $Name
            if (Test-Path -LiteralPath $candidate -PathType Leaf) {
                Get-Item -LiteralPath $candidate
            }
        } |
        Select-Object -First 1
    if (-not $tool) {
        throw "Android build tool not found: $Name"
    }
    return $tool.FullName
}

function Test-SlimApkModelAssets {
    param(
        [string]$Apk,
        [string]$Root,
        [bool]$ExpectMobileWake,
        [switch]$CheckAlignedSize
    )

    $wakeEntries = @{}
    if ($ExpectMobileWake) {
        # Pin the packaged runtime and models as well as the inputs verified in app/mobile-wake.gradle.
        $wakeEntries = @{
            'lib/arm64-v8a/libsherpa-onnx-jni.so' = 'f99de9819a32c67c4011989e3cb7f0bb4a04d11ee128095da3402307a149a6eb'
            'assets/mobile-wake/encoder-epoch-13-avg-2-chunk-8-left-64.int8.onnx' = '2ca84d6bfe73e1ea3c9c49f600f7cad1c9ddd423c53c906b8bfe802444dd78d5'
            'assets/mobile-wake/decoder-epoch-13-avg-2-chunk-8-left-64.onnx' = '63a22dd60f40fff082ac3e09afa507f6787da36df76ded2fbe145fa233e22c21'
            'assets/mobile-wake/joiner-epoch-13-avg-2-chunk-8-left-64.int8.onnx' = '190d4067b4cc20b72a42a1916e69d92052000fb7051a427ebb1bc72a69207dc1'
            'assets/mobile-wake/tokens.txt' = '2d3f32311f9b692b964da3c90e830258d3e78e013cb0c992dbfb15cd5a1a71b0'
        }
        foreach ($name in @('Apache-2.0.txt', 'NOTICE.txt')) {
            $notice = Join-Path $Root "app/src/mobileWake/notice/$name"
            $wakeEntries["assets/mobile-wake/$name"] = (Get-FileHash -LiteralPath $notice -Algorithm SHA256).Hash
        }
    }
    $wakeEntryNames = @($wakeEntries.Keys)
    $seen = @{}
    $compressedBytes = 0L
    $expandedBytes = 0L
    $glassBytes = 0L
    $archive = [IO.Compression.ZipFile]::OpenRead($Apk)
    try {
        foreach ($entry in $archive.Entries) {
            $name = $entry.FullName
            if ($name -ceq 'assets/rabi-glass-debug.apk') {
                if ($glassBytes -ne 0 -or $entry.CompressedLength -le 0 -or
                    $entry.CompressedLength -gt 8MB -or $entry.Length -gt 20MB) {
                    throw 'The bundled Rabi Glass APK is duplicated or exceeds its 8 MiB compressed or 20 MiB expanded limit.'
                }
                $glassBytes = $entry.CompressedLength
            } elseif ($name -cin $wakeEntryNames) {
                if ($seen.ContainsKey($name)) {
                    throw "The APK contains a duplicate keyword wake entry: $name"
                }
                $compressedBytes += $entry.CompressedLength
                $expandedBytes += $entry.Length
                if ($compressedBytes -gt 16MB -or $expandedBytes -gt 30MB) {
                    throw 'The keyword wake payload exceeds its 16 MiB compressed or 30 MiB expanded limit.'
                }
                $stream = $entry.Open()
                try {
                    $hash = (Get-FileHash -InputStream $stream -Algorithm SHA256).Hash
                } finally {
                    $stream.Dispose()
                }
                if ($hash -ne $wakeEntries[$name]) {
                    throw "APK keyword wake entry checksum mismatch: $name"
                }
                $seen[$name] = $true
            } elseif ($name -match '(^|[/\\])(models?|weights?|mobile-wake)([/\\]|$)' -or
                $name -match '(whisper|sensevoice|firered|qwen|workdir_asr|sherpa|onnxruntime|\.(onnx|ort|gguf|safetensors|tflite|pdmodel|pdiparams)$)') {
                throw "The slim package unexpectedly contains a model asset: $name"
            }
        }
    } finally {
        $archive.Dispose()
    }
    foreach ($name in $wakeEntryNames) {
        if (-not $seen.ContainsKey($name)) {
            throw "APK keyword wake entry missing: $name. Build with both keyword wake inputs or use -WithoutMobileWake for a no-wake export."
        }
    }
    if ($glassBytes -eq 0) {
        throw 'The slim package is missing the bundled Rabi Glass APK.'
    }
    if ($CheckAlignedSize) {
        $baseBytes = (Get-Item -LiteralPath $Apk).Length - $compressedBytes - $glassBytes
        if ($baseBytes -gt 70MB) {
            throw "The slim package exceeds 70 MiB excluding the separately limited keyword wake and Rabi Glass payloads ($baseBytes bytes)."
        }
    }
    [pscustomobject]@{
        enabled = $ExpectMobileWake
        entries = $seen.Count
        compressedBytes = $compressedBytes
        expandedBytes = $expandedBytes
        bundledGlassCompressedBytes = $glassBytes
    }
}

$ProjectDir = (Resolve-Path -LiteralPath $ProjectDir).Path
$sdkRoot = Resolve-AndroidSdk -Root $ProjectDir
$aapt = Resolve-BuildTool -SdkRoot $sdkRoot -Name "aapt.exe"
$zipalign = Resolve-BuildTool -SdkRoot $sdkRoot -Name "zipalign.exe"
$apksigner = Resolve-BuildTool -SdkRoot $sdkRoot -Name "apksigner.bat"
$apkanalyzer = Get-ChildItem -LiteralPath (Join-Path $sdkRoot "cmdline-tools") -Directory |
    Sort-Object Name -Descending |
    ForEach-Object {
        $candidate = Join-Path $_.FullName "bin\apkanalyzer.bat"
        if (Test-Path -LiteralPath $candidate -PathType Leaf) {
            Get-Item -LiteralPath $candidate
        }
    } |
    Select-Object -First 1
$gradle = Join-Path $ProjectDir "gradlew.bat"

if (-not $JavaHome -or -not (Test-Path -LiteralPath (Join-Path $JavaHome "bin\java.exe") -PathType Leaf)) {
    throw "JDK 17 was not found. Pass -JavaHome <JDK 17> or set JAVA_HOME."
}
if (-not $apkanalyzer) {
    throw "apkanalyzer.bat was not found under the configured Android SDK cmdline-tools."
}
$JavaHome = (Resolve-Path -LiteralPath $JavaHome).Path

if (($SkipBuild -or $WithoutMobileWake) -and ($MobileWakeAar -or $MobileWakeModelDir)) {
    throw 'Pass keyword wake input paths only when building a keyword wake APK.'
}
if (-not $SkipBuild) {
    $gradleArguments = @('--project-dir', $ProjectDir, ':app:testDebugUnitTest', ':app:assembleDebug', '-PmobileSlim', '--rerun-tasks', '--no-daemon')
    if (-not $WithoutMobileWake) {
        if (-not $MobileWakeAar -or -not (Test-Path -LiteralPath $MobileWakeAar -PathType Leaf) -or
            -not $MobileWakeModelDir -or -not (Test-Path -LiteralPath $MobileWakeModelDir -PathType Container)) {
            throw 'Supply the verified -MobileWakeAar and -MobileWakeModelDir inputs, or explicitly select -WithoutMobileWake.'
        }
        $gradleArguments += "-PmobileWakeAar=$((Resolve-Path -LiteralPath $MobileWakeAar).Path)"
        $gradleArguments += "-PmobileWakeModelDir=$((Resolve-Path -LiteralPath $MobileWakeModelDir).Path)"
    }
    $previousJavaHome = $env:JAVA_HOME
    try {
        $env:JAVA_HOME = $JavaHome
        Invoke-Checked $gradle @gradleArguments
    } finally {
        $env:JAVA_HOME = $previousJavaHome
    }
}

$sourceApk = Join-Path $ProjectDir "app\build\outputs\apk\debug\app-debug.apk"
if (-not (Test-Path -LiteralPath $sourceApk -PathType Leaf)) {
    throw "Slim APK was not produced: $sourceApk"
}

$badging = (& $aapt dump badging $sourceApk) -join "`n"
if ($LASTEXITCODE -ne 0) {
    throw "aapt could not read the APK manifest."
}
if ($badging -notmatch "package: name='com\.rabi\.link' versionCode='(\d+)' versionName='([^']+)'") {
    throw "Unexpected package metadata; expected com.rabi.link with version fields."
}
$versionCode = $Matches[1]
$versionName = $Matches[2]
if ($badging -notmatch "sdkVersion:'31'") {
    throw "Unexpected minSdk; the mobile package must remain minSdk 31."
}
if ($badging -notmatch "targetSdkVersion:'34'") {
    throw "Unexpected targetSdk; the mobile package must remain targetSdk 34."
}
if ($badging -notmatch "(?m)^native-code: 'arm64-v8a'$") {
    throw "The mobile package must contain only the arm64-v8a ABI."
}

Add-Type -AssemblyName System.IO.Compression.FileSystem
$null = Test-SlimApkModelAssets -Apk $sourceApk -Root $ProjectDir -ExpectMobileWake (-not $WithoutMobileWake)

$previousJavaHome = $env:JAVA_HOME
try {
    $env:JAVA_HOME = $JavaHome
    $residentServiceDex = (& $apkanalyzer.FullName dex code `
        --class "com.rabi.link.RabiConversationService" $sourceApk) -join "`n"
    if ($LASTEXITCODE -ne 0) {
        throw "apkanalyzer could not inspect the resident conversation service."
    }
    $rokidProbeEntryDex = (& $apkanalyzer.FullName dex code `
        --class "com.rabi.link.modules.rokid.RokidProbeActivity" $sourceApk) -join "`n"
    if ($LASTEXITCODE -ne 0) {
        throw "apkanalyzer could not inspect the dependency-safe Rokid diagnostics entry."
    }
} finally {
    $env:JAVA_HOME = $previousJavaHome
}
if ($residentServiceDex -match "Lcom/rokid/security/" -or
    $residentServiceDex -match "Lcom/rabi/link/modules/rokid/RokidNativeVoiceBridge;") {
    throw "The resident conversation service directly links an optional Rokid SDK class."
}
if ($residentServiceDex -notmatch "RabiGlassBridgeFactory" -or
    $residentServiceDex -notmatch "RabiGlassBridge") {
    throw "The resident conversation service is missing the dependency-safe optional bridge boundary."
}
if ($rokidProbeEntryDex -match "Lcom/rokid/security/" -or
    $rokidProbeEntryDex -match "Lcom/rokid/ai/" -or
    $rokidProbeEntryDex -match "Lcom/rabi/link/modules/rokid/RokidNativeVoiceBridge;" -or
    $rokidProbeEntryDex -match "Lcom/rabi/link/modules/rokid/RokidAiSdkVoiceBridge;") {
    throw "The mobile-safe Rokid diagnostics entry directly links an optional SDK class."
}

if (-not $OutputPath) {
    $OutputPath = Join-Path (Split-Path -Parent $sourceApk) "RabiLink-Android-$versionName-verified.apk"
} elseif (-not [IO.Path]::IsPathRooted($OutputPath)) {
    $OutputPath = Join-Path $ProjectDir $OutputPath
}
$outputDir = Split-Path -Parent $OutputPath
New-Item -ItemType Directory -Path $outputDir -Force | Out-Null
$alignedApk = Join-Path $outputDir ".$([IO.Path]::GetFileNameWithoutExtension($OutputPath)).aligned.apk"

$debugKeystore = Join-Path $ProjectDir "secrets\rokid\signing\debug.keystore"
if (-not (Test-Path -LiteralPath $debugKeystore -PathType Leaf)) {
    $debugKeystore = Join-Path $env:USERPROFILE ".android\debug.keystore"
}
if (-not (Test-Path -LiteralPath $debugKeystore -PathType Leaf)) {
    throw "Android debug keystore not found: $debugKeystore"
}

$previousJavaHome = $env:JAVA_HOME
try {
    $env:JAVA_HOME = $JavaHome
    $sourceCertificates = (& $apksigner verify --print-certs $sourceApk) -join "`n"
    if ($LASTEXITCODE -ne 0) { throw "Source APK signature is invalid." }
    $sourceFingerprint = [regex]::Match($sourceCertificates, 'Signer #1 certificate SHA-256 digest: ([a-fA-F0-9]+)').Groups[1].Value
    Invoke-Checked $zipalign "-f" "-p" "4" $sourceApk $alignedApk
    Invoke-Checked $apksigner "sign" `
        "--ks" $debugKeystore `
        "--ks-key-alias" "androiddebugkey" `
        "--ks-pass" "pass:android" `
        "--key-pass" "pass:android" `
        "--min-sdk-version" "24" `
        "--v1-signing-enabled" "false" `
        "--v2-signing-enabled" "true" `
        "--v3-signing-enabled" "true" `
        "--v4-signing-enabled" "false" `
        "--out" $OutputPath `
        $alignedApk

    $verification = (& $apksigner verify --min-sdk-version 24 --verbose --print-certs $OutputPath) -join "`n"
    if ($LASTEXITCODE -ne 0) {
        throw "apksigner rejected the exported APK."
    }
    $exportFingerprint = [regex]::Match($verification, 'Signer #1 certificate SHA-256 digest: ([a-fA-F0-9]+)').Groups[1].Value
    if (-not $sourceFingerprint -or $sourceFingerprint -ne $exportFingerprint) {
        throw "Export changed the APK signing identity. Use the same original key as the Gradle build."
    }
    if ($verification -notmatch "Verified using v2 scheme .*: true" -or
        $verification -notmatch "Verified using v3 scheme .*: true") {
        throw "The exported APK does not contain both v2 and v3 signatures."
    }
    Invoke-Checked $zipalign "-c" "-p" "4" $OutputPath
    $assets = Test-SlimApkModelAssets -Apk $OutputPath -Root $ProjectDir -ExpectMobileWake (-not $WithoutMobileWake) -CheckAlignedSize
} finally {
    $env:JAVA_HOME = $previousJavaHome
    if (Test-Path -LiteralPath $alignedApk -PathType Leaf) {
        Remove-Item -LiteralPath $alignedApk -Force
    }
}

$outputItem = Get-Item -LiteralPath $OutputPath
$sha256 = (Get-FileHash -LiteralPath $OutputPath -Algorithm SHA256).Hash
[pscustomobject]@{
    ok = $true
    packageName = "com.rabi.link"
    versionName = $versionName
    versionCode = [int]$versionCode
    abi = "arm64-v8a"
    modelAssets = if ($WithoutMobileWake) { 'absent' } else { 'keyword-wake-only' }
    mobileWake = @{
        enabled = $assets.enabled
        entries = $assets.entries
        compressedBytes = $assets.compressedBytes
        expandedBytes = $assets.expandedBytes
    }
    bundledGlassCompressedBytes = $assets.bundledGlassCompressedBytes
    optionalSdkIsolation = @{
        residentService = "passed"
        diagnosticsEntry = "passed"
    }
    signatures = @("v2", "v3")
    sizeBytes = $outputItem.Length
    sha256 = $sha256
    outputPath = $outputItem.FullName
} | ConvertTo-Json -Depth 4
