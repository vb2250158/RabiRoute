# Isolated QA of update decisions, the download/Setup handoff and release staging.
$ErrorActionPreference = 'Stop'
$base = Join-Path ([IO.Path]::GetTempPath()) ('rabi-install-qa-' + [guid]::NewGuid().ToString('N'))
$null = New-Item -ItemType Directory $base
$root = Join-Path $base 'custom install'
$helper = Join-Path $PSScriptRoot 'Install-PublicWindowsRelease.ps1'
$payload = Join-Path $base 'setup.fixture'
Set-Content $payload 'test setup' -NoNewline
$hash = (Get-FileHash $payload).Hash
$name = 'RabiRoute-1.2.3-windows-x64-setup.exe'
$mode = 'success'
$observed = @{ launches = 0 }
function Set-Pointer([string]$Version) {
    $null = New-Item -ItemType Directory $root -Force
    @{appId='io.rabiroute.windows';releaseId="$Version-123456abcdef"} | ConvertTo-Json | Set-Content (Join-Path $root 'current.json')
}
function Invoke-WebRequest($Uri,$Method,[switch]$UseBasicParsing,$OutFile) {
    if ($Method -eq 'Head') { return @{BaseResponse=@{ResponseUri=[uri]'https://github.com/vb2250158/RabiRoute/releases/tag/v1.2.3'}} }
    if ($Uri -like '*/SHA256SUMS.txt') { Set-Content $OutFile "$hash  $name"; return }
    if ($Uri -notlike "*/$name") { throw "Unknown test URL: $Uri" }
    Copy-Item $payload $OutFile
    if ($mode -eq 'corrupt') { Add-Content $OutFile 'damaged' }
}
function Start-Process($FilePath,$ArgumentList,[switch]$PassThru) {
    if ($ArgumentList -notlike "*/DIR=`"$root`"*") { throw 'Setup did not receive the selected installation directory.' }
    $observed.launches++
    if ($mode -eq 'success') { Set-Pointer '1.2.3' }
    $mock = [pscustomobject]@{ExitCode=$(if ($mode -eq 'failed') { 3 } else { 0 })}
    $mock | Add-Member ScriptMethod WaitForExit {}
    return $mock
}
function Expect-Failure([scriptblock]$Action,[string]$Expected) {
    try { & $Action | Out-Null } catch { if ($_.Exception.Message -like "*$Expected*") { return }; throw }
    throw "Expected failure containing: $Expected"
}
try {
    if ((& $helper -InstallRoot $root).action -ne 'install' -or (Test-Path $root)) { throw 'New installation check had side effects.' }
    Set-Pointer '1.3.0'
    if ((& $helper -InstallRoot $root -Install).action -ne 'keep' -or $observed.launches) { throw 'Newer installation would be downgraded.' }
    Set-Pointer '1.2.3'
    if ((& $helper -InstallRoot $root -Install).action -ne 'keep' -or $observed.launches) { throw 'Same version would be reinstalled.' }
    Set-Pointer '1.1.0'
    if ((& $helper -InstallRoot $root).action -ne 'update') { throw 'Update not detected.' }
    $mode = 'corrupt'
    Expect-Failure { & $helper -InstallRoot $root -Install } 'Checksum mismatch'
    if ($observed.launches) { throw 'Corrupt download launched Setup.' }
    $mode = 'failed'
    Expect-Failure { & $helper -InstallRoot $root -Install } 'Setup log:'
    $mode = 'no-switch'
    Expect-Failure { & $helper -InstallRoot $root -Install } 'could not be confirmed'
    $mode = 'success'
    $null = & $helper -InstallRoot $root -Install
    if ((& $helper -InstallRoot $root).action -ne 'keep' -or $observed.launches -ne 3) { throw 'Successful adoption was not verified.' }
    Set-Content (Join-Path $root 'current.json') '{}'
    Expect-Failure { & $helper -InstallRoot $root } 'Cannot identify'
    Write-Output 'PASS: first install, current/newer/older versions, custom path, corrupt download, failed Setup, unadopted and adopted versions, unknown pointer.'

    $build = New-Item -ItemType Directory (Join-Path $base 'build')
    $components = New-Item -ItemType Directory (Join-Path $build 'components')
    $ids = (Get-Content (Join-Path $PSScriptRoot 'windows-release-components.json') -Encoding UTF8 -Raw | ConvertFrom-Json).components.id
    $names = @($name,'RabiRoute-1.2.3-windows-x64-portable.zip') + @($ids | ForEach-Object { "component-$_.zip" })
    $sums = foreach ($file in $names) {
        $dir = if ($file.StartsWith('component-')) { $components } else { $build }
        $path = Join-Path $dir $file
        Set-Content $path $file -NoNewline
        "$((Get-FileHash $path).Hash)  $file"
    }
    $sumPath = Join-Path $build 'SHA256SUMS.txt'
    Set-Content $sumPath $sums
    $stage = Join-Path $PSScriptRoot 'Stage-WindowsReleaseAssets.ps1'
    $dest = Join-Path $base 'verified'
    & $stage $build $dest '1.2.3'
    if (Compare-Object (@($names) + 'SHA256SUMS.txt') @(Get-ChildItem $dest -Name)) { throw 'Flat release asset set incomplete.' }
    $bad = Join-Path $base 'invalid'
    Set-Content $sumPath $sums[0]
    Expect-Failure { & $stage $build $bad '1.2.3' } 'Missing release asset'
    Set-Content $sumPath $sums
    Add-Content (Join-Path $components 'component-core.zip') 'corrupt'
    Expect-Failure { & $stage $build $bad '1.2.3' } 'Checksum mismatch'
    if (Test-Path $bad) { throw 'Invalid asset set was staged.' }
    Write-Output 'PASS: complete release assets, missing component, corrupted component.'

    $builder = Join-Path $PSScriptRoot 'build-windows-release.ps1'
    $tokens = $null
    $errors = $null
    $ast = [Management.Automation.Language.Parser]::ParseFile($builder, [ref]$tokens, [ref]$errors)
    if ($errors.Count) { throw $errors[0] }
    foreach ($name in @('Get-PortableRelativePath','New-PortableArchive','Assert-PortableArchiveRoundTrip')) {
        $definition = $ast.Find({param($node) $node -is [Management.Automation.Language.FunctionDefinitionAst] -and $node.Name -eq $name}, $false)
        . ([scriptblock]::Create($definition.Extent.Text))
    }
    $OutputRoot = $base
    $source = Join-Path $base 'portable'
    $nested = Join-Path $source '资源\多层路径'
    $null = New-Item -Path $nested -ItemType Directory -Force
    Set-Content (Join-Path $nested '启动说明.txt') '示例' -Encoding UTF8
    $zip = Join-Path $base 'portable.zip'
    New-PortableArchive $source $zip
    Assert-PortableArchiveRoundTrip $source $zip
    Write-Output 'PASS: portable ZIP extracted and matched the original Unicode paths and file digests.'
} finally {
    $parent = [IO.Path]::GetFullPath([IO.Path]::GetTempPath()).TrimEnd('\')
    if ([IO.Path]::GetDirectoryName($base) -eq $parent -and [IO.Path]::GetFileName($base) -match '^rabi-install-qa-[a-f0-9]{32}$') {
        Remove-Item -LiteralPath $base -Recurse -Force
    }
}
