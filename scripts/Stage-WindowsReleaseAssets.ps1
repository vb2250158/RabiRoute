[CmdletBinding()]
param([Parameter(Mandatory)][string]$BuildRoot, [Parameter(Mandatory)][string]$Destination, [Parameter(Mandatory)][version]$Version)
$ErrorActionPreference = 'Stop'
if (Test-Path -LiteralPath $Destination) { throw "Select a new staging directory: $Destination" }
$componentIds = (Get-Content (Join-Path $PSScriptRoot 'windows-release-components.json') -Raw -Encoding UTF8 | ConvertFrom-Json).components.id
$required = @("RabiRoute-$Version-windows-x64-setup.exe", "RabiRoute-$Version-windows-x64-portable.zip") + @($componentIds | ForEach-Object { "component-$_.zip" })
$source = @{}
$sums = Join-Path $BuildRoot 'SHA256SUMS.txt'
foreach ($line in Get-Content -LiteralPath $sums) {
    if ($line -notmatch '^([a-f0-9]{64})  ([\w.-]+)$') { throw 'Invalid release checksum record.' }
    $name = $Matches[2]
    $digest = $Matches[1]
    if ($name -cnotin $required -or $source.ContainsKey($name)) { throw "Unexpected or duplicate release asset: $name" }
    $parent = if ($name.StartsWith('component-')) { Join-Path $BuildRoot 'components' } else { $BuildRoot }
    $file = Join-Path $parent $name
    if ((Get-FileHash -LiteralPath $file).Hash -ne $digest) { throw "Checksum mismatch: $name" }
    $source.Add($name, $file)
}
foreach ($name in $required) { if (-not $source.ContainsKey($name)) { throw "Missing release asset: $name" } }
$source.Add('SHA256SUMS.txt', $sums)
$null = New-Item -ItemType Directory -Path $Destination
foreach ($name in $source.Keys) { Copy-Item -LiteralPath $source[$name] -Destination (Join-Path $Destination $name) }
