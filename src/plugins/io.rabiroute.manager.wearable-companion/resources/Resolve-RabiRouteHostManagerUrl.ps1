function Resolve-RabiRouteHostManagerIdentity {
    [CmdletBinding()]
    param(
        [Parameter(Mandatory)][string]$ManagerUrl,
        [Parameter(Mandatory)][string]$ApplicationGenerationId,
        [Parameter(Mandatory)][string]$ManagerInstanceId
    )

    $candidate = $ManagerUrl.Trim()
    $generation = $ApplicationGenerationId.Trim()
    $manager = $ManagerInstanceId.Trim()
    if (-not $candidate -or -not $generation -or -not $manager) {
        throw "Manager URL and both lifecycle identity fields are required."
    }
    try { $uri = [Uri]$candidate } catch { throw "Manager URL is invalid." }
    if ($uri.Scheme -ne "http" -or $uri.Host -notin @("127.0.0.1", "localhost", "::1", "[::1]") -or
        -not [string]::IsNullOrEmpty($uri.UserInfo) -or $uri.AbsolutePath -ne "/") {
        throw "Manager URL must be an HTTP loopback authority without credentials or a path."
    }
    $baseUrl = $uri.GetLeftPart([UriPartial]::Authority).TrimEnd("/")
    $headers = @{
        "x-rabiroute-expected-application-generation-id" = $generation
        "x-rabiroute-expected-manager-instance-id" = $manager
    }
    # No work is admitted until the same Host identity is confirmed again.
    $unavailable = [InvalidOperationException]::new("RabiRoute Manager /meta is temporarily unavailable.")
    $unavailable.Data["RabiRoute.Companion.ProbeUnavailable"] = $true
    try {
        $meta = Invoke-RestMethod -Uri "$baseUrl/meta" -Method Get -Headers $headers -TimeoutSec 5 -MaximumRedirection 0 -NoProxy -ErrorAction Stop
    } catch {
        $failure = $_.Exception
        $status = if ($failure.PSObject.Properties["Response"] -and $failure.Response) {
            [int]$failure.Response.StatusCode
        } elseif ($failure.PSObject.Properties["StatusCode"] -and $failure.StatusCode) {
            [int]$failure.StatusCode
        } else { 0 }
        if ($status -in 408, 429 -or ($status -ge 500 -and $status -lt 600)) { throw $unavailable }
        if ($status -eq 0) {
            for ($cause = $failure; $null -ne $cause; $cause = $cause.InnerException) {
                if ($cause -is [System.Net.Http.HttpRequestException] -or $cause -is [TimeoutException] -or
                    $cause -is [OperationCanceledException] -or $cause -is [System.Net.Sockets.SocketException]) {
                    throw $unavailable
                }
            }
        }
        throw "RabiRoute Manager did not return a fenced identity document."
    }
    if ([string]$meta.managerBaseUrl -ne $baseUrl -or
        [string]$meta.applicationGenerationId -ne $generation -or
        [string]$meta.managerInstanceId -ne $manager) {
        throw "RabiRoute Manager identity does not match the Host-owned application generation."
    }
    if ($meta.health.live -isnot [bool] -or !$meta.health.live -or $meta.health.state -notin @("healthy", "degraded")) {
        throw $unavailable
    }
    return [pscustomobject]@{
        ManagerBaseUrl = $baseUrl
        ApplicationGenerationId = $generation
        ManagerInstanceId = $manager
        Headers = $headers
    }
}
