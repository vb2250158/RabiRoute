$WindowsComputerAssemblyRule = 'apps/rabi-agent/dist/native/computer-*.dll'
$WindowsComputerAssemblyPath = '^apps/rabi-agent/dist/native/computer-[a-f0-9]{64}\.dll$'

function Get-WindowsReleaseOmittedPrefixes([hashtable]$Trusted, [string]$Selection) {
    $selected = @{}
    foreach ($id in @($Selection.Split(",") | ForEach-Object { $_.Trim() } | Where-Object { $_ })) {
        if (-not $Trusted.ContainsKey($id) -or $selected.ContainsKey($id)) {
            throw "Component selection contains an unknown or duplicate identity: $id"
        }
        $selected[$id] = $true
    }
    foreach ($id in $Trusted.Keys) {
        $component = $Trusted[$id]
        if ($selected.ContainsKey($id)) {
            $dependencies = @($component.requires | Where-Object { $_ })
            if ($component.parent -and $Trusted.ContainsKey([string]$component.parent)) { $dependencies += [string]$component.parent }
            foreach ($dependency in $dependencies) {
                if (-not $selected.ContainsKey([string]$dependency)) { throw "Component $id requires $dependency." }
            }
            continue
        }
        if ([bool]$component.required) { throw "Component $id is required and cannot be skipped." }
    }
    foreach ($id in $Trusted.Keys) {
        if (-not $selected.ContainsKey($id)) { $Trusted[$id].manifestPrefixes }
    }
}

function Test-WindowsReleaseComponentOmitted([string]$Relative, [string[]]$Prefixes) {
    foreach ($prefix in $Prefixes) {
        if ($prefix -ceq $WindowsComputerAssemblyRule) {
            if ($Relative -match $WindowsComputerAssemblyPath) { return $true }
        } elseif ($prefix.Contains('*')) {
            $pattern = '^' + [regex]::Escape($prefix).Replace('\*', '[^/]+')
            if (-not $prefix.EndsWith('/')) { $pattern += '$' }
            if ($Relative -match $pattern) { return $true }
        } elseif ([string]::Equals($Relative, $prefix, [StringComparison]::OrdinalIgnoreCase) -or
            ($prefix.EndsWith('/') -and $Relative.StartsWith($prefix, [StringComparison]::OrdinalIgnoreCase))) { return $true }
    }
    return $false
}
