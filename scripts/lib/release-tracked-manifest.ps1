# Both Git and explicit snapshot entries use the same path and reparse-point checks.
function Resolve-ReleaseTrackedSourcePath([string]$RelativePath, [string]$SourceRoot) {
    $relative = $RelativePath
    $allowedSourcePath = $relative -match '^(assets|docs|skills|examples/data|apps/rabi-agent|src/plugins|plugins|scripts)/' -or $relative -match '^packages/(rabi-knowledge-contract/(schema|tools|receipt)|rabi-api-contract/request|rabilink-agent-contract/(profile|state|persona))\.mjs$' -or $relative -eq 'packages/assistant-runtime/src/visual-canvas.js' -or $relative -match '^apps/rabi-mcp/(package\.json|knowledge-mcp\.mjs|lib/[A-Za-z0-9._-]+\.mjs|README(?:_en)?\.md)$'
    if (!$allowedSourcePath -or $relative -match '[\\:\x00-\x1f\x7f]' -or $relative -match '(^|/)\.env[^/]*($|/)' -or ($relative -match '(^|/)data(/|$)' -and !$relative.StartsWith('examples/data/')) -or $relative -match '(^|/)(\.|\.\.|\.git|node_modules|logs|recordings|transcripts|\.env)(/|$)' -or $relative -match '(^|/)[^/]+[. ](/|$)' -or $relative.Contains('//') -or $relative.EndsWith('/')) { throw 'Unsafe or duplicate tracked path' }
    $cursor = [IO.Path]::GetFullPath($SourceRoot).TrimEnd('\', '/')
    if ([IO.File]::GetAttributes($cursor) -band [IO.FileAttributes]::ReparsePoint) { throw 'Source root is a reparse point' }
    # Recheck the entire path at copy time. Use literal filesystem metadata
    # without constructing a PowerShell provider object for each ancestor.
    foreach ($segment in $relative.Split('/')) {
        $cursor = [IO.Path]::Combine($cursor, $segment)
        try { $attributes = [IO.File]::GetAttributes($cursor) }
        catch [IO.FileNotFoundException] { throw "Missing tracked file: $relative" }
        catch [IO.DirectoryNotFoundException] { throw "Missing tracked file: $relative" }
        if ($attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'Tracked path contains a reparse point' }
    }
    if ($attributes -band [IO.FileAttributes]::Directory) { throw 'Tracked entry is not a file' }
    return $cursor
}

# Explicit snapshots only; this helper does not enumerate untracked files.
function Read-ReleaseTrackedManifest([string]$ManifestPath, [string]$SourceRoot) {
    $manifest = Get-Content -LiteralPath $ManifestPath -Raw -Encoding UTF8 | ConvertFrom-Json
    if ($manifest.version -ne 1 -or $null -eq $manifest.files -or $manifest.files -isnot [array] -or $manifest.files.Count -eq 0) { throw 'Invalid tracked manifest contract' }
    $root = [IO.Path]::GetFullPath($SourceRoot).TrimEnd('\', '/')
    if ([IO.File]::GetAttributes($root) -band [IO.FileAttributes]::ReparsePoint) { throw 'Source root is a reparse point' }
    $seen = [Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
    $result = [Collections.Generic.List[object]]::new()
    foreach ($entry in $manifest.files) {
        $relative = [string]$entry.path
        if (!$seen.Add($relative)) { throw 'Unsafe or duplicate tracked path' }
        if ([string]$entry.sha256 -notmatch '^[a-fA-F0-9]{64}$') { throw 'Invalid tracked hash' }
        $cursor = Resolve-ReleaseTrackedSourcePath $relative $root
        if ((Get-FileHash -LiteralPath $cursor -Algorithm SHA256).Hash -ne $entry.sha256) { throw "Tracked hash mismatch: $relative" }
        $result.Add([pscustomobject]@{ path = $relative; sha256 = [string]$entry.sha256 })
    }
    return ,$result.ToArray()
}
