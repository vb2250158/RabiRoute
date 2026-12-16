using System.Diagnostics;
using System.ComponentModel;
using System.Collections.Concurrent;
using System.Text.Json;
using System.Text.Json.Serialization;
using System.Runtime.CompilerServices;
using System.Threading.Channels;

namespace RabiRoute.WindowsHost;

internal sealed record ManagerReady(
    [property: JsonPropertyName("protocolVersion")] int ProtocolVersion,
    [property: JsonPropertyName("applicationGenerationId")] string ApplicationGenerationId,
    [property: JsonPropertyName("managerInstanceId")] string ManagerInstanceId,
    [property: JsonPropertyName("pid")] uint Pid,
    [property: JsonPropertyName("baseUrl")] string BaseUrl,
    [property: JsonPropertyName("readyAt")] string ReadyAt);

internal static class ManagerReadiness
{
    internal const string Prefix = "RABIROUTE_MANAGER_READY:";

    internal static ManagerReady? Parse(string line, string expectedGenerationId, uint expectedPid)
    {
        if (!line.StartsWith(Prefix, StringComparison.Ordinal)) return null;
        ManagerReady? ready;
        try
        {
            ready = JsonSerializer.Deserialize<ManagerReady>(line[Prefix.Length..]);
        }
        catch (JsonException)
        {
            return null;
        }
        if (ready is null ||
            ready.ProtocolVersion != 1 ||
            ready.ApplicationGenerationId != expectedGenerationId ||
            ready.Pid != expectedPid ||
            string.IsNullOrWhiteSpace(ready.ManagerInstanceId) ||
            !DateTimeOffset.TryParse(ready.ReadyAt, out _) ||
            !Uri.TryCreate(ready.BaseUrl, UriKind.Absolute, out var endpoint) ||
            endpoint.Scheme != Uri.UriSchemeHttp ||
            !System.Net.IPAddress.TryParse(endpoint.Host, out var address) ||
            !System.Net.IPAddress.IsLoopback(address) ||
            endpoint.Port <= 0)
        {
            return null;
        }
        return ready;
    }
}

internal static class StableNodeRuntime
{
    internal const string RuntimeDirectoryName = "runtime";
    internal const string RuntimeFileName = "RabiRoute.Runtime.exe";

    internal static string Resolve(string packageRoot, string stateRoot)
    {
        // The sealed payload retains node.exe for release/developer tooling.
        var packaged = Path.GetFullPath(Path.Combine(packageRoot, "node.exe"));
        RequireRegularFile(packaged, "versioned Node.js runtime");

        var stableRoot = Path.GetFullPath(Path.Combine(stateRoot, RuntimeDirectoryName));
        var expectedStableRoot = Path.Combine(Path.GetFullPath(stateRoot), RuntimeDirectoryName);
        if (!string.Equals(stableRoot, expectedStableRoot, StringComparison.OrdinalIgnoreCase))
            throw new InvalidDataException("The stable Node.js runtime path escaped the RabiRoute state root.");

        if (Directory.Exists(stableRoot)) RequireRegularDirectory(stableRoot, "stable runtime directory");
        else Directory.CreateDirectory(stableRoot);
        RequireRegularDirectory(stableRoot, "stable runtime directory");

        var stable = Path.Combine(stableRoot, RuntimeFileName);
        if (File.Exists(stable))
        {
            RequireRegularFile(stable, "stable Node.js runtime");
            if (FilesMatch(packaged, stable)) return stable;
        }

        var temporary = Path.Combine(stableRoot, $".{RuntimeFileName}.{Environment.ProcessId}.{Guid.NewGuid():N}.tmp");
        try
        {
            using (var source = new FileStream(packaged, FileMode.Open, FileAccess.Read, FileShare.Read))
            using (var destination = new FileStream(
                temporary,
                FileMode.CreateNew,
                FileAccess.Write,
                FileShare.None,
                1024 * 1024,
                FileOptions.WriteThrough))
            {
                source.CopyTo(destination);
                destination.Flush(flushToDisk: true);
            }
            if (!FilesMatch(packaged, temporary))
                throw new InvalidDataException("The stable Node.js runtime copy did not match the validated release runtime.");
            File.Move(temporary, stable, overwrite: true);
            RequireRegularFile(stable, "stable Node.js runtime");
            return stable;
        }
        finally
        {
            try { if (File.Exists(temporary)) File.Delete(temporary); } catch { }
        }
    }

    private static bool FilesMatch(string left, string right)
    {
        var leftInfo = new FileInfo(left);
        var rightInfo = new FileInfo(right);
        if (leftInfo.Length != rightInfo.Length) return false;
        using var leftStream = File.OpenRead(left);
        using var rightStream = File.OpenRead(right);
        return System.Security.Cryptography.SHA256.HashData(leftStream)
            .AsSpan()
            .SequenceEqual(System.Security.Cryptography.SHA256.HashData(rightStream));
    }

    private static void RequireRegularDirectory(string path, string label)
    {
        if (!Directory.Exists(path)) throw new DirectoryNotFoundException($"The {label} is missing: {path}");
        if ((File.GetAttributes(path) & FileAttributes.ReparsePoint) != 0)
            throw new InvalidDataException($"The {label} must not be a reparse point.");
    }

    private static void RequireRegularFile(string path, string label)
    {
        if (!File.Exists(path)) throw new FileNotFoundException($"The {label} is missing.", path);
        if ((File.GetAttributes(path) & FileAttributes.ReparsePoint) != 0)
            throw new InvalidDataException($"The {label} must not be a reparse point.");
    }
}

internal sealed class HostLog : IAsyncDisposable
{
    private const long DefaultMaximumFileBytes = 2 * 1024 * 1024;
    private const int RetainedFileCount = 4;
    private readonly string _root;
    private readonly long _maximumFileBytes;
    private readonly Channel<string> _entries;
    private readonly Task _writer;

    internal HostLog(string? root = null, long maximumFileBytes = DefaultMaximumFileBytes)
    {
        _root = root ?? Path.Combine(
            Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
            "RabiRoute",
            "diagnostics",
            "host");
        _maximumFileBytes = Math.Max(1024, maximumFileBytes);
        _entries = Channel.CreateBounded<string>(new BoundedChannelOptions(1024)
        {
            SingleReader = true,
            SingleWriter = false,
            FullMode = BoundedChannelFullMode.DropOldest,
            AllowSynchronousContinuations = false
        });
        _writer = Task.Run(WriterLoopAsync);
    }

    internal void Write(string message)
    {
        try
        {
            _entries.Writer.TryWrite($"[{DateTimeOffset.Now:O}] {message}{Environment.NewLine}");
        }
        catch
        {
            // Diagnostics are best-effort and must never become lifecycle authority.
        }
    }

    private async Task WriterLoopAsync()
    {
        try
        {
            while (await _entries.Reader.WaitToReadAsync())
            {
                var batch = new System.Text.StringBuilder();
                while (_entries.Reader.TryRead(out var entry) && batch.Length < 64 * 1024)
                {
                    batch.Append(entry);
                }
                if (batch.Length == 0) continue;
                try
                {
                    Directory.CreateDirectory(_root);
                    var path = Path.Combine(_root, $"host-{DateTimeOffset.Now:yyyyMMdd}.log");
                    var text = batch.ToString();
                    RotateIfNeeded(path, System.Text.Encoding.UTF8.GetByteCount(text));
                    await File.AppendAllTextAsync(path, text, System.Text.Encoding.UTF8);
                }
                catch
                {
                    // Disk exhaustion, ACL failures and transient filesystem stalls are
                    // isolated from the Host. The bounded channel caps memory use.
                    await Task.Delay(TimeSpan.FromMilliseconds(250));
                }
            }
        }
        catch
        {
            // No logging failure may terminate or stall the lifecycle owner.
        }
    }

    private void RotateIfNeeded(string path, int incomingBytes)
    {
        if (!File.Exists(path) || new FileInfo(path).Length + incomingBytes <= _maximumFileBytes) return;
        for (var index = RetainedFileCount - 1; index >= 1; index--)
        {
            var source = index == 1 ? path : $"{path}.{index - 1}";
            var destination = $"{path}.{index}";
            if (File.Exists(source)) File.Move(source, destination, true);
        }
    }

    public async ValueTask DisposeAsync()
    {
        try { _entries.Writer.TryComplete(); } catch { }
        try { await Task.WhenAny(_writer, Task.Delay(HostTimeouts.Get("host.log.flush", TimeSpan.FromSeconds(2)))); } catch { }
    }
}

internal interface IApplicationGeneration : IAsyncDisposable
{
    string Id { get; }
    ManagerReady Ready { get; }
    Task<string> Failure { get; }
    string HealthState { get; }
    uint TrayPid { get; }
    string TrayBoundManagerInstanceId { get; }
    IReadOnlyList<uint> JobMemberPids { get; }
    TrayRuntimeStatus TrayStatus => new("ready", Pid: TrayPid, ManagerInstanceId: TrayBoundManagerInstanceId);
    Task<TraySwitchResult> SwitchTrayAsync(string selection, Action statusChanged, CancellationToken token) =>
        Task.FromResult(new TraySwitchResult(false, "unsupported", "Tray switching is unavailable."));
    Task<HostResponse> ForwardSourcePatchAsync(JsonElement payload, bool reconcile, CancellationToken cancellationToken, bool webPatch = false);
    Task StopAndVerifyEmptyAsync(string reason, CancellationToken cancellationToken);
}

internal sealed class ApplicationGeneration : IApplicationGeneration
{
    internal static TimeSpan ManagerReadyTimeout => HostTimeouts.Get("host.manager.ready", TimeSpan.FromMinutes(3));
    internal static TimeSpan TrayReadyTimeout => HostTimeouts.Get("host.tray.ready", TimeSpan.FromMinutes(2));

    private static readonly TimeSpan HealthProbeInterval = TimeSpan.FromSeconds(2);
    private const int ConsecutiveProbeFailureLimit = 3;
    private readonly WindowsJob _job;
    private readonly NativeChildProcess _manager;
    private readonly TrayRuntimeSlot _tray;
    private readonly Task<int> _managerExit;
    private readonly HostLog _log;
    private readonly string _controlToken;
    private readonly ManagerLifecycleClient _managerLifecycle = new();
    private readonly CancellationTokenSource _monitorCancellation = new();
    private readonly Action<string> _healthChanged;
    private readonly Action<string> _failureObserved;
    private volatile string _healthState = "healthy";
    private int _stopping;
    private int _disposed;

    private ApplicationGeneration(
        string id,
        ManagerReady ready,
        WindowsJob job,
        NativeChildProcess manager,
        TrayRuntimeSlot tray,
        Task<int> managerExit,
        string controlToken,
        Action<string> healthChanged,
        Action<string> failureObserved,
        HostLog log)
    {
        Id = id;
        Ready = ready;
        _job = job;
        _manager = manager;
        _tray = tray;
        _managerExit = managerExit;
        _controlToken = controlToken;
        _healthChanged = healthChanged;
        _failureObserved = failureObserved;
        _log = log;
        Failure = ObserveFailureSafelyAsync();
    }

    public string Id { get; }
    public ManagerReady Ready { get; }
    public Task<string> Failure { get; }
    public string HealthState => _healthState;
    public Task<HostResponse> ForwardSourcePatchAsync(JsonElement payload, bool reconcile, CancellationToken cancellationToken, bool webPatch = false)
    {
        if (Volatile.Read(ref _stopping) != 0)
            return Task.FromResult(new HostResponse(false, "source_patch_unconfirmed", "The source patch generation is stopping; query the original operation."));
        return SourcePatchTransport.SendAsync(Ready, _controlToken, payload, reconcile, cancellationToken, webPatch);
    }
    public TrayRuntimeStatus TrayStatus => _tray.Status;
    public uint TrayPid => TrayStatus.Pid ?? 0;
    public string TrayBoundManagerInstanceId => TrayStatus.ManagerInstanceId ?? "";
    public Task<TraySwitchResult> SwitchTrayAsync(string selection, Action statusChanged, CancellationToken token) =>
        _tray.SwitchAsync(selection, statusChanged, token);
    public IReadOnlyList<uint> JobMemberPids
    {
        get
        {
            try { return _job.MemberProcessIds(); }
            catch (ObjectDisposedException) { return Array.Empty<uint>(); }
            catch (InvalidOperationException) { return Array.Empty<uint>(); }
            catch (Win32Exception) { return Array.Empty<uint>(); }
        }
    }

    internal static IReadOnlyList<string> BuildTrayArguments(
        string trayMain,
        ManagerReady ready,
        string generationId,
        string hostExecutable,
        string lifecyclePipe) =>
        new[]
        {
            "-B",
            trayMain,
            "--surface-child",
            "--manager-url", ready.BaseUrl,
            "--application-generation-id", generationId,
            "--manager-instance-id", ready.ManagerInstanceId,
            "--host-executable", hostExecutable,
            "--host-lifecycle-pipe", lifecyclePipe
        };

    internal static IReadOnlyDictionary<string, string?> BuildTrayEnvironment(
        string packageRoot,
        string stateRoot,
        string generationId) =>
        new Dictionary<string, string?>
        {
            ["PYTHONDONTWRITEBYTECODE"] = "1",
            ["RABIROUTE_TIMEOUT_OVERRIDES"] = HostTimeouts.SnapshotJson(),
            ["RABIROUTE_HOSTED"] = "1",
            ["RABIROUTE_APPLICATION_GENERATION_ID"] = generationId,
            ["RABIROUTE_HOST_CONTROL_TOKEN"] = null,
            ["RABIROUTE_HOST_EXECUTABLE"] = null,
            ["RABIROUTE_PACKAGE_ROOT"] = packageRoot,
            ["RABIROUTE_STATE_ROOT"] = stateRoot
        };

    internal static IReadOnlyDictionary<string, string?> BuildAcceptanceTrayEnvironment(
        string packageRoot, string stateRoot, string generationId)
    {
        var environment = new Dictionary<string, string?>(BuildTrayEnvironment(packageRoot, stateRoot, generationId));
        environment["RABIROUTE_HOST_ACCEPTANCE"] = "1";
        environment["RABIROUTE_ACCEPTANCE_TEMP_PARENT"] = Path.GetDirectoryName(Path.TrimEndingDirectorySeparator(Path.GetFullPath(stateRoot)));
        return environment;
    }

    internal static IReadOnlyDictionary<string, string?> BuildManagerEnvironment(
        string packageRoot, string stateRoot, string generationId, string controlToken, string managerPortPolicy,
        bool acceptanceMode)
    {
        var environment = new Dictionary<string, string?>
        {
            ["GATEWAY_MANAGER_PORT"] = managerPortPolicy,
            ["RABIROUTE_HOSTED"] = "1",
            ["RABIROUTE_APPLICATION_GENERATION_ID"] = generationId,
            ["RABIROUTE_HOST_CONTROL_TOKEN"] = controlToken,
            ["RABIROUTE_MANAGER_INSTANCE_LOCK_DIR"] = acceptanceMode ? Path.Combine(stateRoot, "acceptance-lock") : null,
            ["RABIROUTE_MANAGER_TEST_OWNERSHIP_NAMESPACE"] = acceptanceMode ? HostIdentity.AcceptanceNames(stateRoot).Pipe : null,
            ["RABIROUTE_MANAGER_ACCEPTANCE_MODE"] = acceptanceMode ? "1" : null,
            ["RABIROUTE_HOST_ACCEPTANCE"] = acceptanceMode ? "1" : null,
            ["RABIROUTE_PACKAGE_ROOT"] = packageRoot,
            ["RABIROUTE_STATE_ROOT"] = stateRoot,
            ["RABIROUTE_HOST_EXECUTABLE"] = Environment.ProcessPath ?? Path.Combine(stateRoot, "RabiRouteHost.exe")
        };
        if (acceptanceMode)
        {
            environment["RABIROUTE_MANAGER_READ_ONLY"] = "1";
            environment["RABIROUTE_MANAGER_AUTOSTART"] = "0";
            environment["RABIROUTE_ACCEPTANCE_TEMP_PARENT"] = Path.GetDirectoryName(Path.TrimEndingDirectorySeparator(Path.GetFullPath(stateRoot)));
        }
        return environment;
    }

    internal static async Task<ApplicationGeneration> StartAsync(
        string packageRoot,
        string stateRoot,
        string generationId,
        HostLog log,
        Action<string> healthChanged,
        Action<string> failureObserved,
        CancellationToken cancellationToken,
        bool acceptanceMode = false)
    {
        if (string.IsNullOrWhiteSpace(generationId)) throw new ArgumentException("Application generation id is required.", nameof(generationId));
        var controlToken = Convert.ToHexString(System.Security.Cryptography.RandomNumberGenerator.GetBytes(32));
        var job = new WindowsJob(generationId);
        NativeChildProcess? manager = null;
        TrayRuntimeSlot? tray = null;
        try
        {
            var node = StableNodeRuntime.Resolve(packageRoot, stateRoot);
            log.Write($"generation={generationId} stable Node.js runtime={node}");
            var managerEntry = Path.Combine(packageRoot, "dist", "manager.js");
            if (!File.Exists(managerEntry)) throw new FileNotFoundException("Manager build is missing.", managerEntry);
            var managerPortPolicy = ManagerPortPreference.ResolveStartupPolicy(stateRoot, log);
            manager = NativeChildProcess.StartSuspendedInJob(
                job,
                node,
                new[] { managerEntry },
                stateRoot,
                BuildManagerEnvironment(packageRoot, stateRoot, generationId, controlToken, managerPortPolicy, acceptanceMode),
                isolatedEnvironment: acceptanceMode);
            log.Write($"generation={generationId} manager pid={manager.ProcessId} started suspended, assigned to Job, then resumed");

            var readiness = new TaskCompletionSource<ManagerReady>(TaskCreationOptions.RunContinuationsAsynchronously);
            var managerOutput = PumpManagerOutputAsync(manager, generationId, readiness, log);
            var managerErrors = PumpLinesAsync(manager.StandardError, "manager stderr", generationId, log);
            var managerExit = manager.WaitForExitAsync(cancellationToken);
            var timeout = Task.Delay(ManagerReadyTimeout, cancellationToken);
            var first = await Task.WhenAny(readiness.Task, managerExit, timeout);
            cancellationToken.ThrowIfCancellationRequested();
            if (first == managerExit)
            {
                throw new InvalidOperationException($"Manager exited before READY with code {await managerExit}.");
            }
            if (first == timeout)
            {
                throw new TimeoutException($"Manager did not publish structured READY within {ManagerReadyTimeout.TotalSeconds:0} seconds.");
            }
            var ready = await readiness.Task;
            log.Write($"generation={generationId} manager READY instance={ready.ManagerInstanceId} endpoint={ready.BaseUrl}");

            using (var admission = new ManagerLifecycleClient())
            {
                var admissionDeadline = DateTimeOffset.UtcNow + HostTimeouts.Get("host.process.admission", TimeSpan.FromSeconds(30));
                ManagerProbeResult? lastProbe = null;
                while (DateTimeOffset.UtcNow < admissionDeadline)
                {
                    cancellationToken.ThrowIfCancellationRequested();
                    if (manager.HasExited)
                    {
                        throw new InvalidOperationException("Manager exited before required-readiness admission.");
                    }
                    lastProbe = await admission.ProbeAsync(ready, generationId, cancellationToken);
                    if (lastProbe.State is ManagerProbeState.Healthy or ManagerProbeState.Degraded)
                    {
                        log.Write($"generation={generationId} Manager required-readiness admitted state={lastProbe.State}");
                        break;
                    }
                    await Task.Delay(TimeSpan.FromMilliseconds(250), cancellationToken);
                }
                if (lastProbe?.State is not (ManagerProbeState.Healthy or ManagerProbeState.Degraded))
                {
                    throw new InvalidOperationException($"Manager did not pass required-readiness admission: {lastProbe?.Message ?? "no health response"}");
                }
            }

            tray = new TrayRuntimeSlot(packageRoot, stateRoot, generationId, ready, job, log, acceptanceMode);
            using (var trayStartCancellation = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken))
            {
                var trayStart = tray.StartAsync(trayStartCancellation.Token);
                if (await Task.WhenAny(managerExit, trayStart) == managerExit)
                {
                    trayStartCancellation.Cancel();
                    try { await trayStart; } catch (OperationCanceledException) { }
                    throw new InvalidOperationException($"Manager exited while waiting for Tray READY with code {await managerExit}.");
                }
                await trayStart;
            }

            using (var finalAdmission = new ManagerLifecycleClient())
            {
                var admissionDeadline = DateTimeOffset.UtcNow + HostTimeouts.Get("host.process.admission", TimeSpan.FromSeconds(30));
                ManagerProbeResult? finalProbe = null;
                do
                {
                    cancellationToken.ThrowIfCancellationRequested();
                    if (manager.HasExited || !tray.IsReady) break;
                    finalProbe = await finalAdmission.ProbeAsync(ready, generationId, cancellationToken);
                    if (finalProbe.State is ManagerProbeState.Healthy or ManagerProbeState.Degraded) break;
                    await Task.Delay(TimeSpan.FromMilliseconds(250), cancellationToken);
                } while (DateTimeOffset.UtcNow < admissionDeadline);
                if (finalProbe?.State is not (ManagerProbeState.Healthy or ManagerProbeState.Degraded) ||
                    manager.HasExited || !tray.IsReady)
                {
                    throw new InvalidOperationException($"Manager failed final generation admission: {finalProbe?.Message ?? "process exited"}");
                }
            }
            ManagerPortPreference.SaveSuccessfulEndpoint(stateRoot, ready.BaseUrl, log);
            return new ApplicationGeneration(
                generationId,
                ready,
                job,
                manager,
                tray,
                managerExit,
                controlToken,
                healthChanged,
                failureObserved,
                log);
        }
        catch (Exception exception)
        {
            async Task RetireFailedStartupAsync()
            {
                job.Terminate();
                var roots = new[] { manager }.OfType<NativeChildProcess>().ToArray();
                await job.WaitForEmptyAsync(roots, CancellationToken.None);
                if (tray is not null) await tray.DisposeAsync();
                manager?.Dispose();
                job.Dispose();
            }
            try { await RetireFailedStartupAsync(); }
            catch (Exception cleanupError)
            {
                log.Write($"generation={generationId} startup cleanup unconfirmed: {cleanupError}");
                throw new GenerationExitUnconfirmedException(generationId, RetireFailedStartupAsync, cleanupError);
            }
            if (cancellationToken.IsCancellationRequested)
            {
                throw new OperationCanceledException("Application generation startup was canceled.", exception, cancellationToken);
            }
            throw;
        }
    }

    internal async Task StopAsync(string reason)
    {
        if (Interlocked.Exchange(ref _stopping, 1) != 0) return;
        _log.Write($"generation={Id} stopping reason={reason}");
        _monitorCancellation.Cancel();
        try { await _tray.StopAsync(); }
        catch (Exception exception) { _log.Write($"generation={Id} Tray stop failed: {exception.Message}"); }
        try
        {
            if (!_manager.HasExited)
            {
                var accepted = await _managerLifecycle.RequestShutdownAsync(Ready, _controlToken, CancellationToken.None);
                _log.Write($"generation={Id} Manager graceful shutdown accepted={accepted}");
                if (accepted)
                {
                    await Task.WhenAny(_manager.WaitForExitAsync(), Task.Delay(HostTimeouts.Get("host.manager.exit", TimeSpan.FromSeconds(12))));
                }
            }
        }
        catch (Exception exception)
        {
            _log.Write($"generation={Id} Manager graceful shutdown failed: {exception.Message}");
        }
        try
        {
            if (!_manager.HasExited || _job.MemberProcessIds().Count != 0)
            {
                _log.Write($"generation={Id} forcing remaining generation processes through the Job boundary");
                _job.Terminate(reason == "explicit-quit" ? 0u : 1u);
            }
        }
        catch (Exception exception) { _log.Write($"generation={Id} job termination failed: {exception.Message}"); }
    }

    public async Task StopAndVerifyEmptyAsync(string reason, CancellationToken cancellationToken)
    {
        await StopAsync(reason);
        if (_job.MemberProcessIds().Count != 0) _job.Terminate(1);
        await _job.WaitForEmptyAsync(new[] { _manager }, cancellationToken);
    }

    private async Task<string> ObserveFailureAsync()
    {
        var unhealthy = ObserveManagerHealthAsync(_monitorCancellation.Token);
        var completed = await Task.WhenAny(_managerExit, _tray.Failure, unhealthy);
        if (completed == unhealthy) return await unhealthy;
        return completed == _managerExit
            ? $"manager-exited:{await _managerExit}"
            : await _tray.Failure;
    }

    private async Task<string> ObserveFailureSafelyAsync()
    {
        string reason;
        try { reason = await ObserveFailureAsync(); }
        catch (OperationCanceledException) when (_monitorCancellation.IsCancellationRequested)
        {
            reason = "generation-monitor-cancelled";
        }
        catch (Exception exception)
        {
            reason = $"generation-monitor-failed:{exception.GetType().Name}:{exception.Message}";
        }
        _failureObserved(reason);
        return reason;
    }

    private async Task<string> ObserveManagerHealthAsync(CancellationToken cancellationToken)
    {
        var consecutiveFailures = 0;
        string? lastFailure = null;
        string? loggedState = null;
        while (true)
        {
            await Task.Delay(HealthProbeInterval, cancellationToken);
            var probe = await _managerLifecycle.ProbeAsync(Ready, Id, cancellationToken);
            if (probe.State == ManagerProbeState.Failed)
            {
                consecutiveFailures++;
                lastFailure = probe.Message;
                _log.Write($"generation={Id} Manager health probe failed {consecutiveFailures}/{ConsecutiveProbeFailureLimit}: {probe.Message}");
                if (consecutiveFailures >= ConsecutiveProbeFailureLimit)
                {
                    return $"manager-unhealthy:{lastFailure}";
                }
                continue;
            }

            consecutiveFailures = 0;
            lastFailure = null;
                _healthState = probe.State == ManagerProbeState.Degraded ? "degraded" : "healthy";
                _healthChanged(_healthState);
            if (!string.Equals(loggedState, _healthState, StringComparison.Ordinal))
            {
                _log.Write($"generation={Id} Manager health state={_healthState}");
                loggedState = _healthState;
            }
        }
    }

    private static async Task PumpManagerOutputAsync(
        NativeChildProcess manager,
        string generationId,
        TaskCompletionSource<ManagerReady> readiness,
        HostLog log)
    {
        try
        {
            while (await manager.StandardOutput.ReadLineAsync() is { } line)
            {
                log.Write($"generation={generationId} manager stdout: {line}");
                var parsed = ManagerReadiness.Parse(line, generationId, manager.ProcessId);
                if (parsed is not null) readiness.TrySetResult(parsed);
            }
        }
        catch (ObjectDisposedException) { }
        catch (IOException exception) { log.Write($"generation={generationId} manager stdout closed: {exception.Message}"); }
    }

    internal static async Task PumpLinesAsync(StreamReader reader, string source, string generationId, HostLog log)
    {
        try
        {
            while (await reader.ReadLineAsync() is { } line)
            {
                log.Write($"generation={generationId} {source}: {line}");
            }
        }
        catch (ObjectDisposedException) { }
        catch (IOException exception) { log.Write($"generation={generationId} {source} closed: {exception.Message}"); }
    }

    public async ValueTask DisposeAsync()
    {
        if (Interlocked.Exchange(ref _disposed, 1) != 0) return;
        try { _monitorCancellation.Cancel(); } catch { }
        try { _managerLifecycle.Dispose(); } catch { }
        try { await _tray.DisposeAsync(); } catch { }
        try { _manager.Dispose(); } catch { }
        try { _job.Dispose(); } catch { }
        try { _monitorCancellation.Dispose(); } catch { }
    }
}

internal sealed record QueuedCommand(
    string Command,
    string? ApplicationGenerationId,
    HostOperationContext Operation,
    TaskCompletionSource<HostResponse> Completion,
    TaskCompletionSource<bool> ResponseSent,
    JsonElement? SourcePatch = null,
    IdentityResetRequest? IdentityReset = null,
    string? TrayRelease = null);

internal sealed record PendingIdentityReset(
    HostOperationContext Operation,
    IdentityResetRequest Request,
    IdentityResetReceipt Receipt,
    string? RequestedGenerationId);

internal sealed record PendingTransition(
    HostOperationContext Operation,
    QueuedCommand? ClientCommand,
    string? RequestedGenerationId,
    bool AuditPersisted);

internal sealed record LifecyclePublication(
    string State,
    string? ControlFenceGenerationId,
    string? ApplicationGenerationId = null,
    string? ManagerInstanceId = null,
    string? ManagerBaseUrl = null,
    uint? ManagerPid = null,
    uint? TrayPid = null,
    string? TrayBoundManagerInstanceId = null,
    IReadOnlyList<uint>? JobMemberPids = null,
    TrayRuntimeStatus? TrayStatus = null);

internal static class GenerationFence
{
    internal static bool AllowsQuit(string? activeGenerationId, string? requestedGenerationId) =>
        !string.IsNullOrWhiteSpace(activeGenerationId) &&
         !string.IsNullOrWhiteSpace(requestedGenerationId) &&
         string.Equals(requestedGenerationId, activeGenerationId, StringComparison.Ordinal);
}

internal sealed class HostRuntime
{
    private static readonly TimeSpan[] RestartBackoff =
    {
        TimeSpan.FromSeconds(1),
        TimeSpan.FromSeconds(2),
        TimeSpan.FromSeconds(4),
        TimeSpan.FromSeconds(8),
        TimeSpan.FromSeconds(16)
    };

    private readonly string _packageRoot;
    private readonly string _stateRoot;
    private readonly string? _applicationReleaseId;
    private readonly HostLog _log;
    private readonly IHostLifecycleAudit _audit;
    private readonly string? _controlPipeName;
    private readonly Channel<QueuedCommand> _commands;
    private readonly Func<string, Action<string>, Action<string>, CancellationToken, Task<IApplicationGeneration>> _startGeneration;
    private readonly ConcurrentDictionary<string, QueuedCommand> _acceptedMutations = new(StringComparer.Ordinal);
    private readonly object _mutationAcceptanceGate = new();
    private readonly RestartFailureWindow _failureWindow = new(RestartBackoff.Length, RestartFailureWindow.DefaultWindow);
    private readonly object _publicationGate = new();
    private readonly ManagerEndpointCache _endpointCache;
    private bool _endpointPublicationPending;
    private readonly ConditionalWeakTable<HostOperationContext, TerminalAuditMarker> _terminalAuditOperations = new();
    private string _state = "starting";
    private IApplicationGeneration? _generation;
    private GenerationExitUnconfirmedException? _unconfirmedExit;
    private PendingTransition? _pendingTransition;
    private string? _fenceGenerationId;
    private volatile LifecyclePublication _publication = new("starting", null, null);
    private bool _acceptingMutations = true;
    private int _sourcePatchInFlight;
    private readonly IdentityResetLifecycle _identityReset;
    private PendingIdentityReset? _pendingIdentityReset;
    private bool _identityRecoveryRequired = true;
    private bool _identityOfflineVerified = true;

    internal HostRuntime(string packageRoot, string stateRoot, HostLog log, IHostLifecycleAudit? audit = null,
        Channel<QueuedCommand>? commands = null,
        Func<string, Action<string>, Action<string>, CancellationToken, Task<IApplicationGeneration>>? startGeneration = null,
        string? controlPipeName = null, bool acceptanceMode = false)
    {
        _commands = commands ?? Channel.CreateUnbounded<QueuedCommand>();
        _startGeneration = startGeneration ?? (async (id, health, failed, token) =>
            await ApplicationGeneration.StartAsync(packageRoot, stateRoot, id, log, health, failed, token, acceptanceMode));
        _packageRoot = packageRoot;
        _stateRoot = stateRoot;
        var activePackagePath = Path.TrimEndingDirectorySeparator(Path.GetFullPath(packageRoot));
        var versionsPath = Path.GetFullPath(Path.Combine(stateRoot, "versions"));
        if (string.Equals(Path.GetDirectoryName(activePackagePath), versionsPath, StringComparison.OrdinalIgnoreCase))
            _applicationReleaseId = Path.GetFileName(activePackagePath);
        _controlPipeName = controlPipeName;
        _endpointCache = new ManagerEndpointCache(Path.Combine(stateRoot, "manager-endpoint.json"));
        _log = log;
        _audit = audit ?? new HostLifecycleAudit();
        _identityReset = new IdentityResetLifecycle(packageRoot, stateRoot, log);
    }

    internal async Task<int> RunAsync(CancellationToken cancellationToken)
    {
        using var controlAcceptCancellation = new CancellationTokenSource();
        using var controlHandlerCancellation = new CancellationTokenSource();
        var controlServer = RunControlServerAsync(controlAcceptCancellation.Token, controlHandlerCancellation.Token);
        try
        {
            return await RunLifecycleLoopAsync(cancellationToken);
        }
        finally
        {
            controlAcceptCancellation.Cancel();
            if (_pendingIdentityReset is { } stoppedIdentityReset)
            {
                _identityReset.WriteStatus(stoppedIdentityReset.Request, "failed", stoppedIdentityReset.Receipt, "host_stopped_before_replacement_ready");
                AppendTerminalAudit(stoppedIdentityReset.Operation, IdentityResetLifecycle.Command, "host_stopped_before_replacement_ready",
                    stoppedIdentityReset.RequestedGenerationId, "cancelled", "stopped");
            }
            lock (_mutationAcceptanceGate) _acceptingMutations = false;
            await CompletePendingForHostShutdownAsync("host_shutdown");
            await CompleteAcceptedMutationsForHostShutdownAsync("host_shutdown");
            if (await Task.WhenAny(controlServer, Task.Delay(HostTimeouts.Get("host.control.exit", TimeSpan.FromSeconds(7)))) != controlServer)
            {
                controlHandlerCancellation.Cancel();
            }
            try { await controlServer; } catch (OperationCanceledException) { }
        }
    }

    internal async Task<int> RunLifecycleLoopAsync(CancellationToken cancellationToken)
    {
            while (!cancellationToken.IsCancellationRequested || _unconfirmedExit is not null)
            {
                try
                {
                    if (_identityRecoveryRequired && !await RecoverIdentityResetBeforeStartupAsync(cancellationToken))
                    {
                        PublishState("faulted");
                        if (await WaitInFaultedStateAsync(cancellationToken) == "quit") return 0;
                        continue;
                    }
                    if (_unconfirmedExit is not null)
                    {
                        if (await WaitInFaultedStateAsync(CancellationToken.None) == "quit") return 0;
                        await RetryRetainedExitAsync();
                        _failureWindow.Clear();
                        if (cancellationToken.IsCancellationRequested) return 0;
                    }
                    PublishState("starting");
                    var startup = await StartGenerationOrCommandAsync(cancellationToken);
                    if (startup.Command == "quit") return 0;
                    if (startup.Command == "restart")
                    {
                        _failureWindow.Clear();
                        continue;
                    }
                    var admittedGeneration = startup.Generation ?? throw new InvalidOperationException("Generation startup returned no result.");
                    if (admittedGeneration.Failure.IsCompleted)
                    {
                        await StopAndDisposeGenerationAsync(admittedGeneration, "generation-failed-at-ready-admission");
                        throw new InvalidOperationException($"Generation failed at READY admission: {await admittedGeneration.Failure}");
                    }
                    if (!AdoptGeneration(admittedGeneration))
                    {
                        await StopAndDisposeGenerationAsync(admittedGeneration, "generation-failed-after-ready-admission");
                        throw new InvalidOperationException($"Generation failed immediately after READY admission: {await admittedGeneration.Failure}");
                    }
                    CompleteIdentityResetAtReady();
                    if (_pendingTransition is not null)
                    {
                        var transition = _pendingTransition;
                        var startedPersisted = transition.ClientCommand is null
                            ? AppendTerminalAudit(
                                transition.Operation,
                                "restart",
                                "replacement_generation_ready",
                                transition.RequestedGenerationId,
                                "completed",
                                CurrentState())
                            : AppendAudit(
                                transition.Operation,
                                "transition_ready",
                                "restart",
                                "replacement_generation_ready",
                                transition.RequestedGenerationId,
                                "ready",
                                CurrentState(),
                                ElapsedMilliseconds(transition.Operation));
                        _pendingTransition = null;
                        if (transition.ClientCommand?.Command == "activate" &&
                            TryGetPublishedManagerUrl(admittedGeneration.Id, out var recoveredManagerUrl))
                        {
                            TryOpenManager(recoveredManagerUrl);
                        }
                        transition.ClientCommand?.Completion.TrySetResult(
                            CurrentResponse(true, "The replacement application generation is ready.") with
                            {
                                AuditPersisted = transition.AuditPersisted && startedPersisted
                            });
                    }
                    var outcome = await WaitForCommandOrFailureAsync(admittedGeneration, cancellationToken);
                    if (outcome == "quit") return 0;
                    if (outcome == "restart")
                    {
                        _failureWindow.Clear();
                        continue;
                    }
                    var failures = _failureWindow.Record(DateTimeOffset.UtcNow);
                    if (_failureWindow.IsOpen(DateTimeOffset.UtcNow))
                    {
                        PublishState("faulted");
                        FailIdentityResetAtCircuitOpen();
                        FailPendingTransition("replacement_generation_circuit_open");
                        _log.Write($"restart circuit opened after {failures} failed generations");
                        var faultCommand = await WaitInFaultedStateAsync(cancellationToken);
                        if (faultCommand == "quit") return 0;
                        _failureWindow.Clear();
                        continue;
                    }
                    PublishState("backoff");
                    _log.Write($"generation failed; bounded restart {failures}/{RestartBackoff.Length} in {RestartBackoff[failures - 1].TotalSeconds}s");
                    var interrupted = await WaitBackoffOrCommandAsync(RestartBackoff[failures - 1], cancellationToken);
                    if (interrupted == "quit") return 0;
                    if (interrupted == "restart") _failureWindow.Clear();
                }
                catch (OperationCanceledException) when (cancellationToken.IsCancellationRequested)
                {
                    if (_generation is not null)
                    {
                        try { await StopAndDisposeGenerationAsync(_generation, "host-cancellation"); }
                        catch (GenerationExitUnconfirmedException exception) { RetainUnconfirmedExit(exception); }
                    }
                    if (_unconfirmedExit is not null) continue;
                    await CompletePendingForHostShutdownAsync("host_cancellation");
                    return 0;
                }
                catch (GenerationExitUnconfirmedException exception)
                {
                    RetainUnconfirmedExit(exception);
                }
                catch (Exception exception)
                {
                    _log.Write($"generation start failed: {exception}");
                    if (_pendingIdentityReset is { } failedIdentityReset)
                    {
                        _identityReset.WriteStatus(failedIdentityReset.Request, "failed", failedIdentityReset.Receipt, "replacement_generation_start_failed");
                        AppendAudit(failedIdentityReset.Operation, "generation_start_failed", IdentityResetLifecycle.Command, "replacement_generation_start_failed",
                            failedIdentityReset.RequestedGenerationId, "recovering", CurrentState(), ElapsedMilliseconds(failedIdentityReset.Operation));
                    }
                    if (_generation is not null)
                    {
                        try { await StopAndDisposeGenerationAsync(_generation, "generation-admission-failed"); }
                        catch (GenerationExitUnconfirmedException exitFailure)
                        {
                            RetainUnconfirmedExit(exitFailure);
                            continue;
                        }
                    }
                    if (_pendingTransition is not null)
                    {
                        var transition = _pendingTransition;
                        var persisted = AppendAudit(transition.Operation, "generation_start_failed", "restart", "replacement_generation_failed", transition.RequestedGenerationId, "recovering", _state, ElapsedMilliseconds(transition.Operation));
                        _pendingTransition = transition with { AuditPersisted = transition.AuditPersisted && persisted };
                        if (transition.ClientCommand is not null)
                        {
                            FailPendingTransition("replacement_generation_start_failed");
                            BeginInternalRecovery("client_replacement_failed");
                        }
                    }
                    var failures = _failureWindow.Record(DateTimeOffset.UtcNow);
                    if (_failureWindow.IsOpen(DateTimeOffset.UtcNow))
                    {
                        PublishState("faulted");
                        FailIdentityResetAtCircuitOpen();
                        FailPendingTransition("replacement_generation_start_circuit_open");
                        _log.Write($"restart circuit opened after {failures} failed generation starts");
                        var faultCommand = await WaitInFaultedStateAsync(cancellationToken);
                        if (faultCommand == "quit") return 0;
                        _failureWindow.Clear();
                    }
                    else
                    {
                        PublishState("backoff");
                        var interrupted = await WaitBackoffOrCommandAsync(RestartBackoff[failures - 1], cancellationToken);
                        if (interrupted == "quit") return 0;
                        if (interrupted == "restart") _failureWindow.Clear();
                    }
                }
                finally
                {
                    if (_generation is not null && _unconfirmedExit is null)
                    {
                        await RetireIterationAsync(_generation);
                    }
                }
            }
            return 0;
    }

    private async Task<(IApplicationGeneration? Generation, string? Command)> StartGenerationOrCommandAsync(
        CancellationToken cancellationToken)
    {
        using var startupCancellation = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken);
        var startupGenerationId = Guid.NewGuid().ToString("N");
        _fenceGenerationId = startupGenerationId;
        RefreshPublication();
        var startup = _startGeneration(
            startupGenerationId,
            health => PublishGenerationHealth(startupGenerationId, health),
            reason => PublishGenerationFailure(startupGenerationId, reason),
            startupCancellation.Token);
        while (true)
        {
            var next = await AwaitStartupOrCommandAsync(startup, _commands.Reader, cancellationToken);
            if (next.StartupCompleted)
            {
                return (await startup, null);
            }

            var command = next.Command!;
            if (command.Command == "quit")
            {
                if (!CanQuit(command))
                {
                    command.Completion.TrySetResult(Response(false, "stale_generation", "There is no matching active application generation."));
                    continue;
                }
                await CancelPendingTransitionAsync("fenced_quit_during_startup");
                try { await CancelAndDisposeStartupAsync(startup, startupCancellation, "explicit-quit"); }
                catch (GenerationExitUnconfirmedException) { RejectUnconfirmedCommand(command); throw; }
                PublishState("stopped");
                command.Completion.TrySetResult(Response(true, _state));
                await WaitForResponseSentAsync(command);
                return (null, "quit");
            }
            if (command.Command == "restart")
            {
                if (!CanQuit(command))
                {
                    command.Completion.TrySetResult(Response(false, "stale_generation", "There is no matching active application generation."));
                    continue;
                }
                BeginClientRecovery(command);
                try { await CancelAndDisposeStartupAsync(startup, startupCancellation, "explicit-restart"); }
                catch (GenerationExitUnconfirmedException) { RejectUnconfirmedCommand(command); throw; }
                return (null, "restart");
            }
            command.Completion.TrySetResult(Response(false, _state, "The application is starting; no surface is available to activate."));
        }
    }

    internal static async Task<(bool StartupCompleted, T? Command)> AwaitStartupOrCommandAsync<T>(
        Task startup,
        ChannelReader<T> commands,
        CancellationToken cancellationToken) where T : class
    {
        using var commandCancellation = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken);
        var commandWait = commands.ReadAsync(commandCancellation.Token).AsTask();
        var completed = await Task.WhenAny(startup, commandWait);
        if (completed == startup && !commandWait.IsCompleted)
        {
            commandCancellation.Cancel();
            try { await commandWait; } catch (OperationCanceledException) when (commandCancellation.IsCancellationRequested) { }
            return (true, null);
        }
        return (false, await commandWait);
    }

    internal static async Task CancelAndObserveStartupAsync(
        Task startup,
        CancellationTokenSource startupCancellation)
    {
        var canceledActiveStartup = !startup.IsCompleted;
        startupCancellation.Cancel();
        try
        {
            await startup;
        }
        catch (OperationCanceledException) when (canceledActiveStartup && startupCancellation.IsCancellationRequested)
        {
            // StartAsync normalizes cancellation-time startup and cleanup failures to
            // OCE. Already-completed or independently faulted startups still escape.
        }
    }

    private static async Task CancelAndDisposeStartupAsync(
        Task<IApplicationGeneration> startup,
        CancellationTokenSource startupCancellation,
        string reason)
    {
        var canceledActiveStartup = !startup.IsCompleted;
        startupCancellation.Cancel();
        try
        {
            var completedGeneration = await startup;
            try
            {
                await completedGeneration.StopAndVerifyEmptyAsync(reason, CancellationToken.None);
            }
            catch (Exception exception)
            {
                async Task RetireCanceledStartupAsync()
                {
                    await completedGeneration.StopAndVerifyEmptyAsync(reason, CancellationToken.None);
                    await completedGeneration.DisposeAsync();
                }
                throw new GenerationExitUnconfirmedException(completedGeneration.Id, RetireCanceledStartupAsync, exception);
            }
            await completedGeneration.DisposeAsync();
        }
        catch (OperationCanceledException) when (canceledActiveStartup && startupCancellation.IsCancellationRequested)
        {
        }
        catch (Exception exception) when (exception is not GenerationExitUnconfirmedException && string.Equals(reason, "explicit-quit", StringComparison.Ordinal))
        {
            // Exact fenced quit remains terminal when the racing startup had
            // already failed; StartAsync owns partial-generation cleanup.
        }
    }

    private async Task<string> WaitForCommandOrFailureAsync(IApplicationGeneration generation, CancellationToken cancellationToken)
    {
        while (true)
        {
            var next = await AwaitFailureOrCommandAsync(generation.Failure, _commands.Reader, cancellationToken);
            if (next.FailureCompleted)
            {
                var failure = await generation.Failure;
                var recovery = InternalOperation();
                var failurePersisted = AppendAudit(recovery, "failure_detected", "restart", failure, generation.Id, "recovering", CurrentState(), 0);
                _log.Write($"generation={generation.Id} unexpected failure={failure}; rebuilding the complete generation");
                await StopAndDisposeGenerationAsync(generation, failure);
                var stoppedPersisted = AppendAudit(recovery, "generation_stopped", "restart", failure, generation.Id, "recovering", "stopped", ElapsedMilliseconds(recovery));
                _pendingTransition = new PendingTransition(recovery, null, generation.Id, failurePersisted && stoppedPersisted);
                return failure;
            }
            var command = next.Command!;
            switch (command.Command)
            {
                case "status":
                    command.Completion.TrySetResult(CurrentResponse(true) with { ApplicationReleaseId = _applicationReleaseId });
                    break;
                case "activate":
                    if (TryGetPublishedManagerUrl(generation.Id, out var managerUrl))
                    {
                        TryOpenManager(managerUrl);
                        command.Completion.TrySetResult(CurrentResponse(true));
                    }
                    else
                    {
                        command.Completion.TrySetResult(Response(false, CurrentState(), "The active Manager endpoint has been revoked."));
                    }
                    break;
                case "source-patch":
                case "source-patch-reconcile":
                case "web-patch":
                case "web-patch-reconcile":
                    if (!CanQuit(command) || command.SourcePatch is not { } sourcePatch || !SourcePatchTransport.Matches(generation.Ready, sourcePatch, SourcePatchTransport.IsWebCommand(command.Command)))
                    {
                        command.Completion.TrySetResult(Response(false, "stale_generation", "The source patch request does not match the active application and Manager."));
                        break;
                    }
                    if (Interlocked.Increment(ref _sourcePatchInFlight) > 4)
                    {
                        Interlocked.Decrement(ref _sourcePatchInFlight);
                        command.Completion.TrySetResult(Response(false, "busy", "Source patch forwarding is full; this request was not forwarded."));
                        break;
                    }
                    _ = ForwardSourcePatchCommandAsync(generation, command, sourcePatch, cancellationToken);
                    break;
                case TrayRelease.Command:
                    if (!CanQuit(command) || generation.Failure.IsCompleted)
                    {
                        command.Completion.TrySetResult(Response(false, "stale_generation", "The Tray switch does not match the active application generation."));
                        break;
                    }
                    _ = SwitchTrayAsync(generation, command, cancellationToken);
                    break;
                case "restart":
                    if (!CanQuit(command))
                    {
                        command.Completion.TrySetResult(Response(false, "stale_generation", "The restart request does not match the active application generation."));
                        break;
                    }
                    _pendingTransition = new PendingTransition(command.Operation, command, command.ApplicationGenerationId, true);
                    try { await StopAndDisposeGenerationAsync(generation, "explicit-restart"); }
                    catch (GenerationExitUnconfirmedException) { RejectUnconfirmedCommand(command); throw; }
                    return "restart";
                case IdentityResetLifecycle.Command:
                    var resetOutcome = await ExecuteIdentityResetAsync(command, generation, cancellationToken);
                    if (resetOutcome == "identity-reset-failed") return await WaitInFaultedStateAsync(cancellationToken);
                    if (resetOutcome is not null) return resetOutcome;
                    break;
                case "quit":
                    if (!CanQuit(command))
                    {
                        command.Completion.TrySetResult(Response(false, "stale_generation", "The quit request does not match the active application generation."));
                        break;
                    }
                    await CancelPendingTransitionAsync("fenced_quit_active_generation");
                    try { await StopAndDisposeGenerationAsync(generation, "explicit-quit"); }
                    catch (GenerationExitUnconfirmedException) { RejectUnconfirmedCommand(command); throw; }
                    PublishState("stopped");
                    command.Completion.TrySetResult(Response(true, _state));
                    await WaitForResponseSentAsync(command);
                    return "quit";
                default:
                    command.Completion.TrySetResult(Response(false, _state, "Unknown host command."));
                    break;
            }
        }
    }

    internal static async Task<(bool FailureCompleted, T? Command)> AwaitFailureOrCommandAsync<T>(
        Task failure,
        ChannelReader<T> commands,
        CancellationToken cancellationToken) where T : class
    {
        using var commandCancellation = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken);
        var commandWait = commands.ReadAsync(commandCancellation.Token).AsTask();
        var completed = await Task.WhenAny(failure, commandWait);
        if (completed == commandWait) return (false, await commandWait);
        commandCancellation.Cancel();
        try
        {
            // A channel item may have been committed concurrently with failure.
            // Preserve and process it instead of losing the request after ReadAsync.
            return (false, await commandWait);
        }
        catch (OperationCanceledException) when (commandCancellation.IsCancellationRequested)
        {
            return (true, null);
        }
    }

    private async Task SwitchTrayAsync(IApplicationGeneration generation, QueuedCommand command, CancellationToken cancellationToken)
    {
        try
        {
            var result = await generation.SwitchTrayAsync(command.TrayRelease!, RefreshPublication, cancellationToken);
            var state = CurrentTrayResponse(result.Ok, result.Message);
            command.Completion.TrySetResult(state.ApplicationGenerationId != generation.Id
                ? state with { Ok = false, State = "stale_generation" }
                : state with
            {
                State = result.Ok ? state.State : result.State
            });
        }
        catch (OperationCanceledException)
        {
            command.Completion.TrySetResult(CurrentTrayResponse(false, "The application generation stopped during Tray switching."));
        }
        catch (Exception error)
        {
            _log.Write($"generation={generation.Id} Tray switch outcome could not be confirmed: {error.Message}");
            command.Completion.TrySetResult(CurrentTrayResponse(false, "Query Host status for the active Tray release."));
        }
    }

    private async Task ForwardSourcePatchCommandAsync(IApplicationGeneration generation, QueuedCommand command, JsonElement payload, CancellationToken cancellationToken)
    {
        try
        {
            var result = await generation.ForwardSourcePatchAsync(payload, command.Command is "source-patch-reconcile" or "web-patch-reconcile", cancellationToken, SourcePatchTransport.IsWebCommand(command.Command));
            command.Completion.TrySetResult(result);
        }
        catch
        {
            command.Completion.TrySetResult(new HostResponse(false, "source_patch_unconfirmed", "Source patch forwarding did not confirm an outcome; query the original operation."));
        }
        finally { Interlocked.Decrement(ref _sourcePatchInFlight); }
    }

    private async Task<string?> WaitBackoffOrCommandAsync(TimeSpan delay, CancellationToken cancellationToken)
    {
        var deadline = DateTimeOffset.UtcNow + delay;
        while (true)
        {
            var remaining = deadline - DateTimeOffset.UtcNow;
            if (remaining <= TimeSpan.Zero) return null;
            using var commandCancellation = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken);
            var commandWait = _commands.Reader.ReadAsync(commandCancellation.Token).AsTask();
            var completed = await Task.WhenAny(Task.Delay(remaining, cancellationToken), commandWait);
            if (completed != commandWait)
            {
                commandCancellation.Cancel();
                try { await commandWait; } catch (OperationCanceledException) { }
                return null;
            }
            var command = await commandWait;
            if (command.Command == "quit")
            {
                if (!CanQuit(command))
                {
                    command.Completion.TrySetResult(Response(false, "stale_generation", "There is no matching active application generation."));
                    continue;
                }
                await CancelPendingTransitionAsync("fenced_quit_during_backoff");
                PublishState("stopped");
                command.Completion.TrySetResult(CurrentResponse(true));
                await WaitForResponseSentAsync(command);
                return "quit";
            }
            if (command.Command == "restart")
            {
                if (!CanQuit(command))
                {
                    command.Completion.TrySetResult(Response(false, "stale_generation", "There is no matching active application generation."));
                    continue;
                }
                BeginClientRecovery(command);
                return "restart";
            }
            if (command.Command == "status")
            {
                command.Completion.TrySetResult(CurrentResponse(true));
                continue;
            }
            command.Completion.TrySetResult(Response(false, _state, "The application is recovering; no surface is available to activate."));
        }
    }

    private async Task<string> WaitInFaultedStateAsync(CancellationToken cancellationToken)
    {
        while (true)
        {
            var command = await _commands.Reader.ReadAsync(cancellationToken);
            if (command.Command == "quit")
            {
                if (!CanQuit(command))
                {
                    command.Completion.TrySetResult(Response(false, "stale_generation", "There is no matching active application generation."));
                    continue;
                }
                try
                {
                    await RetryRetainedExitAsync();
                    if (_generation is not null) await StopAndDisposeGenerationAsync(_generation, "explicit-quit");
                }
                catch (GenerationExitUnconfirmedException exception)
                {
                    RetainUnconfirmedExit(exception);
                    RejectUnconfirmedCommand(command);
                    continue;
                }
                await CancelPendingTransitionAsync("fenced_quit_faulted_host");
                PublishState("stopped");
                command.Completion.TrySetResult(Response(true, _state));
                await WaitForResponseSentAsync(command);
                return "quit";
            }
            if (command.Command == "restart")
            {
                if (!CanQuit(command))
                {
                    command.Completion.TrySetResult(Response(false, "stale_generation", "There is no matching active application generation."));
                    continue;
                }
                BeginClientRecovery(command);
                return "restart";
            }
            if (command.Command == IdentityResetLifecycle.Command)
            {
                var resetOutcome = await ExecuteIdentityResetAsync(command, _generation, cancellationToken);
                if (resetOutcome == "restart") return "restart";
                continue;
            }
            if (command.Command == "activate")
            {
                // Capture the retained fence inside the lifecycle owner. A
                // shortcut may recover a faulted generation, never replace a
                // healthy one or bypass the existing peer/audit admission.
                var recovery = command with { ApplicationGenerationId = _publication.ControlFenceGenerationId };
                if (!CanQuit(recovery))
                {
                    command.Completion.TrySetResult(CurrentResponse(false, "No retained generation is available for recovery."));
                    continue;
                }
                BeginClientRecovery(recovery);
                return "restart";
            }
            if (command.Command == "status")
            {
                command.Completion.TrySetResult(Response(true, _state));
                continue;
            }
            command.Completion.TrySetResult(Response(false, _state, "Unknown host command."));
        }
    }

    private HostResponse Response(bool ok, string state, string? message = null)
    {
        var publication = _publication;
        return new(
            ok,
            state,
            message,
            publication.ApplicationGenerationId,
            publication.ControlFenceGenerationId,
            publication.ManagerInstanceId,
            publication.ManagerBaseUrl,
            publication.ManagerPid,
            publication.TrayPid,
            publication.TrayBoundManagerInstanceId,
            publication.JobMemberPids);
    }

    private HostResponse CurrentResponse(bool ok, string? message = null)
    {
        var publication = _publication;
        return new HostResponse(
            ok,
            publication.State,
            message,
            publication.ApplicationGenerationId,
            publication.ControlFenceGenerationId,
            publication.ManagerInstanceId,
            publication.ManagerBaseUrl,
            publication.ManagerPid,
            publication.TrayPid,
            publication.TrayBoundManagerInstanceId,
            publication.JobMemberPids);
    }

    private HostResponse CurrentTrayResponse(bool ok, string? message = null)
    {
        lock (_publicationGate)
        {
            var tray = _publication.TrayStatus;
            return CurrentResponse(ok, message) with { TrayRelease = tray?.Release, TrayState = tray?.State };
        }
    }

    private string CurrentState()
    {
        var publication = _publication;
        return publication.State;
    }

    private bool CanQuit(QueuedCommand command) => GenerationFence.AllowsQuit(
        _publication.ControlFenceGenerationId,
        command.ApplicationGenerationId);

    private void PublishState(string state)
    {
        lock (_publicationGate)
        {
            _state = state;
            RefreshPublicationLocked();
        }
    }

    internal static bool IsPublishedGenerationState(string state) =>
        string.Equals(state, "healthy", StringComparison.Ordinal) ||
        string.Equals(state, "degraded", StringComparison.Ordinal);

    private void RefreshPublication()
    {
        lock (_publicationGate) RefreshPublicationLocked();
    }

    private void RefreshPublicationLocked()
    {
        // Required-ready degraded generations still own a valid Manager endpoint.
        // Keep the fenced identity published until the generation is stopping.
        var active = IsPublishedGenerationState(_state) ? _generation : null;
        var tray = active?.TrayStatus;
        _publication = active is null
            ? new LifecyclePublication(_state, _fenceGenerationId)
            : new LifecyclePublication(
                active.HealthState,
                _fenceGenerationId,
                active.Id,
                active.Ready.ManagerInstanceId,
                active.Ready.BaseUrl,
                active.Ready.Pid,
                tray?.Pid,
                tray?.ManagerInstanceId,
                active.JobMemberPids.ToArray(),
                tray);
        PublishEndpointLocked();
    }

    private void PublishEndpointLocked()
    {
        try
        {
            _endpointCache.Publish(_publication);
            _endpointPublicationPending = false;
        }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException)
        {
            if (!_endpointPublicationPending)
                _log.Write($"Manager endpoint cache publication failed ({error.GetType().Name}); live Host status remains available.");
            _endpointPublicationPending = true;
        }
    }

    private bool AdoptGeneration(IApplicationGeneration generation)
    {
        lock (_publicationGate)
        {
            if (!CanAdoptGeneration(generation.Failure)) return false;
            _generation = generation;
            _fenceGenerationId = generation.Id;
            _state = "healthy";
            RefreshPublicationLocked();
            return true;
        }
    }

    private bool TryGetPublishedManagerUrl(string generationId, out string managerUrl)
    {
        lock (_publicationGate)
        {
            return TrySelectPublishedManagerUrl(_publication, generationId, out managerUrl);
        }
    }

    internal static bool CanAdoptGeneration(Task failure) => !failure.IsCompleted;

    internal static bool TrySelectPublishedManagerUrl(
        LifecyclePublication publication,
        string generationId,
        out string managerUrl)
    {
        if (string.Equals(publication.ApplicationGenerationId, generationId, StringComparison.Ordinal) &&
            publication.ManagerBaseUrl is not null &&
            (string.Equals(publication.State, "healthy", StringComparison.Ordinal) ||
             string.Equals(publication.State, "degraded", StringComparison.Ordinal)))
        {
            managerUrl = publication.ManagerBaseUrl;
            return true;
        }
        managerUrl = string.Empty;
        return false;
    }

    private void PublishGenerationHealth(string generationId, string healthState)
    {
        lock (_publicationGate)
        {
            if (!string.Equals(_publication.ApplicationGenerationId, generationId, StringComparison.Ordinal)) return;
            // A reader can briefly block the READY rename. Retry only the current
            // publication on its next good probe, even if health did not change.
            if (!_endpointPublicationPending && _publication.State == healthState) return;
            _publication = _publication with { State = healthState };
            PublishEndpointLocked();
        }
    }

    private void PublishGenerationFailure(string generationId, string reason)
    {
        lock (_publicationGate)
        {
            if (!string.Equals(_fenceGenerationId, generationId, StringComparison.Ordinal)) return;
            _state = "stopping";
            _publication = new LifecyclePublication("stopping", _fenceGenerationId);
            PublishEndpointLocked();
        }
        _log.Write($"generation={generationId} revoked published endpoint before failure completion reason={reason}");
    }

    private void RetainUnconfirmedExit(GenerationExitUnconfirmedException exception)
    {
        _unconfirmedExit = exception;
        _log.Write($"generation={exception.GenerationId} retained exit owner: {exception}");
        PublishState("faulted");
        if (_pendingTransition?.ClientCommand is { } command) RejectUnconfirmedCommand(command);
        else FailPendingTransition("generation_exit_unconfirmed");
    }

    private async Task RetryRetainedExitAsync()
    {
        if (_unconfirmedExit is not { } retained) return;
        try { await retained.RetryAsync(); }
        catch (Exception exception)
        {
            throw new GenerationExitUnconfirmedException(retained.GenerationId, retained.RetryAsync, exception);
        }
        _unconfirmedExit = null;
    }

    internal async Task RetireIterationAsync(IApplicationGeneration generation)
    {
        try { await StopAndDisposeGenerationAsync(generation, "host-loop-finally"); }
        catch (GenerationExitUnconfirmedException exception) { RetainUnconfirmedExit(exception); }
    }

    private void RejectUnconfirmedCommand(QueuedCommand command)
    {
        var persisted = AppendTerminalAudit(command.Operation, command.Command, "generation_exit_unconfirmed",
            command.ApplicationGenerationId, "failed", "faulted");
        if (_pendingTransition?.ClientCommand == command) _pendingTransition = null;
        command.Completion.TrySetResult(Response(false, "generation_exit_unconfirmed",
            "The original generation has not confirmed exit; its cleanup owner is retained.") with
            { OperationId = command.Operation.OperationId, AuditPersisted = persisted });
    }

    private async Task StopAndDisposeGenerationAsync(IApplicationGeneration generation, string reason)
    {
        PublishState("stopping");
        try
        {
            await generation.StopAndVerifyEmptyAsync(reason, CancellationToken.None);
        }
        catch (Exception exception)
        {
            throw new GenerationExitUnconfirmedException(generation.Id,
                () => StopAndDisposeGenerationAsync(generation, reason), exception);
        }
        await generation.DisposeAsync();
        lock (_publicationGate)
        {
            if (ReferenceEquals(_generation, generation)) _generation = null;
            RefreshPublicationLocked();
        }
    }

    private async Task<string?> ExecuteIdentityResetAsync(QueuedCommand command, IApplicationGeneration? generation, CancellationToken cancellationToken)
    {
        if (!CanQuit(command) || command.IdentityReset is not { } request)
        {
            command.Completion.TrySetResult(Response(false, "stale_generation", "Identity reset requires the exact current Host generation fence."));
            return null;
        }
        if (_unconfirmedExit is not null)
        {
            command.Completion.TrySetResult(Response(false, "generation_exit_unconfirmed",
                "Confirm the retained generation exit through fenced recovery before resetting identity."));
            return null;
        }
        try
        {
            _identityReset.Queue(request);
            if (!AppendAudit(command.Operation, "queued", command.Command, "fenced_identity_reset_queued", command.ApplicationGenerationId, "queued", CurrentState(), ElapsedMilliseconds(command.Operation)))
                throw new InvalidOperationException("Identity reset queue audit was not persisted.");
        }
        catch
        {
            try { _identityReset.RejectUnstartedQueue(request); }
            catch { _log.Write($"identity operationId={request.OperationId} rejected queue recovery marker could not be finalized"); }
            command.Completion.TrySetResult(Response(false, "identity_reset_rejected", "Identity reset could not be durably queued; the running identity was not changed."));
            return null;
        }
        command.Completion.TrySetResult(Response(true, "queued", "Identity reset was queued; query this operation after the replacement Manager is ready."));
        if (!await command.ResponseSent.Task.WaitAsync(cancellationToken))
        {
            _identityReset.WriteStatus(request, "failed", message: "queued_ack_not_confirmed");
            _identityReset.RemoveActive(request);
            AppendTerminalAudit(command.Operation, command.Command, "queued_ack_not_confirmed", command.ApplicationGenerationId, "rejected", "failed");
            return null;
        }
        _identityRecoveryRequired = true;
        PublishState("stopping");
        try
        {
            if (generation is not null)
            {
                _identityOfflineVerified = false;
                await generation.StopAndVerifyEmptyAsync("explicit-instance-identity-reset", cancellationToken);
                _identityOfflineVerified = true;
                await generation.DisposeAsync();
                lock (_publicationGate)
                {
                    if (ReferenceEquals(_generation, generation)) _generation = null;
                    RefreshPublicationLocked();
                }
            }
            if (!_identityOfflineVerified) throw new InvalidOperationException("Identity reset offline boundary has not been verified.");
            var stoppedPersisted = AppendAudit(command.Operation, "generation_stopped", command.Command, "identity_offline_boundary", command.ApplicationGenerationId, "stopped", "stopped", ElapsedMilliseconds(command.Operation));
            if (!stoppedPersisted) throw new InvalidOperationException("Identity reset offline audit was not persisted.");
        }
        catch
        {
            PublishState("faulted");
            _identityReset.WriteStatus(request, "failed", message: "generation_stop_unconfirmed");
            AppendTerminalAudit(command.Operation, command.Command, "generation_stop_unconfirmed", command.ApplicationGenerationId, "failed", "faulted");
            return "identity-reset-failed";
        }
        IdentityResetReceipt receipt;
        try
        {
            try { receipt = await _identityReset.RunOfflineAsync(request, recover: false, cancellationToken); }
            catch (OperationCanceledException) when (cancellationToken.IsCancellationRequested) { throw; }
            catch
            {
                if (!AppendAudit(command.Operation, "recovery_requested", command.Command, "offline_identity_reset_unconfirmed", command.ApplicationGenerationId, "recovering", "stopped", ElapsedMilliseconds(command.Operation)))
                    throw new InvalidOperationException("Identity reset recovery audit was not persisted.");
                receipt = await _identityReset.RunOfflineAsync(request, recover: true, cancellationToken);
            }
            _identityRecoveryRequired = false;
            _pendingIdentityReset = new(command.Operation, request, receipt, command.ApplicationGenerationId);
            return "restart";
        }
        catch (OperationCanceledException) when (cancellationToken.IsCancellationRequested)
        {
            _identityReset.WriteStatus(request, "failed", message: "host_cancelled_during_offline_identity_operation");
            AppendTerminalAudit(command.Operation, command.Command, "host_cancelled_during_offline_identity_operation", command.ApplicationGenerationId, "cancelled", "stopped");
            throw;
        }
        catch
        {
            PublishState("faulted");
            _identityReset.WriteStatus(request, "failed", message: "offline_identity_recovery_unconfirmed");
            AppendTerminalAudit(command.Operation, command.Command, "offline_identity_recovery_unconfirmed", command.ApplicationGenerationId, "failed", "faulted");
            return "identity-reset-failed";
        }
    }

    private async Task<bool> RecoverIdentityResetBeforeStartupAsync(CancellationToken cancellationToken)
    {
        try
        {
            var request = _identityReset.ReadPendingRequest();
            if (request is null) { _identityRecoveryRequired = false; return true; }
            _fenceGenerationId ??= Guid.NewGuid().ToString("N");
            PublishState("stopping");
            // A failed active stop must never be mistaken for an offline Host.
            if (_generation is not null)
            {
                await _generation.StopAndVerifyEmptyAsync("identity-reset-recovery", cancellationToken);
                _identityOfflineVerified = true;
            }
            if (_generation is not null)
            {
                await _generation.DisposeAsync();
                _generation = null;
                RefreshPublication();
            }
            if (!_identityOfflineVerified) return false;
            var operation = InternalOperation() with { OperationId = request.OperationId };
            if (!AppendAudit(operation, "recovery_requested", IdentityResetLifecycle.Command, "host_start_identity_recovery", _fenceGenerationId, "recovering", "stopped", 0)) return false;
            _identityReset.WriteStatus(request, "queued", message: "host_start_identity_recovery");
            var receipt = await _identityReset.RunOfflineAsync(request, recover: true, cancellationToken);
            _pendingIdentityReset = new(operation, request, receipt, _fenceGenerationId);
            _identityRecoveryRequired = false;
            return true;
        }
        catch (OperationCanceledException) when (cancellationToken.IsCancellationRequested) { throw; }
        catch
        {
            _fenceGenerationId ??= Guid.NewGuid().ToString("N");
            _log.Write("identity recovery did not confirm a safe offline state; Manager startup is blocked");
            return false;
        }
    }

    private void CompleteIdentityResetAtReady()
    {
        if (_pendingIdentityReset is not { } pending) return;
        var auditPersisted = AppendTerminalAudit(pending.Operation, IdentityResetLifecycle.Command, "replacement_generation_ready", pending.RequestedGenerationId,
            pending.Receipt.Outcome == "committed" ? "completed" : "rolled_back", pending.Receipt.Outcome);
        if (!auditPersisted) throw new InvalidOperationException("Identity reset terminal audit was not persisted.");
        _identityReset.Complete(pending.Request, pending.Receipt);
        _pendingIdentityReset = null;
    }

    private void FailIdentityResetAtCircuitOpen()
    {
        if (_pendingIdentityReset is not { } pending) return;
        _identityReset.WriteStatus(pending.Request, "failed", pending.Receipt, "replacement_generation_circuit_open");
        var persisted = AppendTerminalAudit(pending.Operation, IdentityResetLifecycle.Command, "replacement_generation_circuit_open", pending.RequestedGenerationId, "failed", "faulted");
        // The offline owner has already confirmed a committed or rolled-back
        // identity. Preserve its evidence, but do not let a failed READY block
        // a later explicit reset with a fresh operation (notably foreign rollback).
        if (persisted && !File.Exists(Path.Combine(_stateRoot, "data", "rabilink", "identity-reset-pending.json")))
        {
            _identityReset.RemoveActive(pending.Request);
            _identityRecoveryRequired = false;
        }
        else _identityRecoveryRequired = true;
        _pendingIdentityReset = null;
    }

    internal async Task RunControlServerAsync(
        CancellationToken acceptCancellationToken,
        CancellationToken handlerCancellationToken)
    {
        const int maximumConcurrentConnections = 8;
        using var slots = new SemaphoreSlim(maximumConcurrentConnections, maximumConcurrentConnections);
        var handlers = new List<Task>();
        try
        {
            while (!acceptCancellationToken.IsCancellationRequested)
            {
                await slots.WaitAsync(acceptCancellationToken);
                System.IO.Pipes.NamedPipeServerStream? server = null;
                try
                {
                    server = HostProtocol.CreateServer(_controlPipeName);
                    await server.WaitForConnectionAsync(acceptCancellationToken);
                }
                catch (OperationCanceledException) when (acceptCancellationToken.IsCancellationRequested)
                {
                    if (server is not null) await server.DisposeAsync();
                    slots.Release();
                    throw;
                }
                catch (Exception exception)
                {
                    if (server is not null) await server.DisposeAsync();
                    slots.Release();
                    _log.Write($"Host control listener failed; rebuilding listener: {exception.Message}");
                    await Task.Delay(TimeSpan.FromMilliseconds(250), acceptCancellationToken);
                    continue;
                }
                await ObserveCompletedHandlersAsync(handlers);
                handlers.Add(HandleControlConnectionAsync(server, slots, handlerCancellationToken));
                server = null;
            }
        }
        finally
        {
            try { await Task.WhenAll(handlers); }
            catch (OperationCanceledException) when (handlerCancellationToken.IsCancellationRequested) { }
            catch (Exception exception) { _log.Write($"Host control handler failed during shutdown: {exception.Message}"); }
        }
    }

    private async Task HandleControlConnectionAsync(
        System.IO.Pipes.NamedPipeServerStream server,
        SemaphoreSlim slots,
        CancellationToken cancellationToken)
    {
        await using (server)
        {
            TaskCompletionSource<bool>? responseSent = null;
            QueuedCommand? queuedCommand = null;
            HostOperationContext? operation = null;
            string requestedCommand = "unreadable";
            string? requestedGenerationId = null;
            bool requestedAuditPersisted = false;
            bool requestedAuditAppended = false;
            bool terminalAuditAppended = false;
            bool queuedAckWritten = false;
            var acceptedAt = DateTimeOffset.UtcNow;
            try
            {
                using var readCancellation = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken);
                readCancellation.CancelAfter(HostTimeouts.Get("host.control.read", TimeSpan.FromSeconds(5)));
                var request = await HostProtocol.ReadAsync<HostRequest>(server, readCancellation.Token);
                requestedGenerationId = request.ApplicationGenerationId;
                requestedCommand = string.IsNullOrWhiteSpace(request.Command)
                    ? "empty"
                    : request.Command.Trim().ToLowerInvariant();
                if (!RequiresDurableAudit(requestedCommand) && request.IdentityReset is null)
                {
                    await HostProtocol.WriteAsync(server, CurrentTrayResponse(true), cancellationToken);
                    return;
                }
                operation = CaptureOperation();
                if (requestedCommand == TrayRelease.Command
                    ? !TrayRelease.IsSelection(request.TrayRelease) || request.SourcePatch is not null || request.WebPatch is not null || request.IdentityReset is not null
                    : request.TrayRelease is not null)
                    throw new InvalidDataException("Tray switch request envelope is invalid.");
                IdentityResetRequest? identityReset = null;
                if (requestedCommand == IdentityResetLifecycle.Command)
                {
                    if (request.IdentityReset is not { } resetPayload || request.SourcePatch is not null || request.WebPatch is not null)
                        throw new InvalidDataException("Identity reset request envelope is invalid.");
                    identityReset = IdentityResetLifecycle.ParseRequest(resetPayload);
                    operation = operation with { OperationId = identityReset.OperationId };
                }
                else if (request.IdentityReset is not null)
                {
                    throw new InvalidDataException("Identity reset payload requires its own command.");
                }
                requestedAuditPersisted = AppendAudit(
                    operation,
                    "requested",
                    requestedCommand,
                    "request_received",
                    request.ApplicationGenerationId,
                    "received",
                    CurrentState(),
                    0);
                requestedAuditAppended = true;
                if (string.IsNullOrWhiteSpace(request.Command))
                {
                    var emptyResponse = CurrentResponse(false, "Host command must not be empty.");
                    await WriteAuditedResponseAsync(server, operation, requestedCommand, "invalid_operation", request.ApplicationGenerationId, emptyResponse, requestedAuditPersisted, () => terminalAuditAppended = true, cancellationToken);
                    return;
                }
                var normalizedCommand = requestedCommand;
                if (normalizedCommand != "status" && !IsAuthorizedMutationActor(operation.ActorKind))
                {
                    var denied = Response(false, "unauthorized", "The lifecycle mutation peer could not be proven as the packaged Host CLI.");
                    await WriteAuditedResponseAsync(server, operation, normalizedCommand, "peer_not_authorized", request.ApplicationGenerationId, denied, requestedAuditPersisted, () => terminalAuditAppended = true, cancellationToken);
                    return;
                }
                if (!AuditAllowsDispatch(normalizedCommand, requestedAuditPersisted))
                {
                    var denied = Response(false, "audit_unavailable", "The lifecycle mutation was rejected because its durable audit record could not be persisted.");
                    await WriteAuditedResponseAsync(server, operation, normalizedCommand, "audit_fail_closed", request.ApplicationGenerationId, denied, false, () => terminalAuditAppended = true, cancellationToken);
                    return;
                }
                var completion = new TaskCompletionSource<HostResponse>(TaskCreationOptions.RunContinuationsAsynchronously);
                responseSent = new TaskCompletionSource<bool>(TaskCreationOptions.RunContinuationsAsynchronously);
                queuedCommand = new QueuedCommand(
                        normalizedCommand,
                        request.ApplicationGenerationId,
                        operation,
                        completion,
                        responseSent,
                        SourcePatchTransport.IsWebCommand(normalizedCommand) ? request.WebPatch : request.SourcePatch,
                        identityReset,
                        request.TrayRelease);
                var mutationAccepted = false;
                lock (_mutationAcceptanceGate)
                {
                    if (_acceptingMutations)
                    {
                        mutationAccepted = _acceptedMutations.TryAdd(operation.OperationId, queuedCommand);
                    }
                }
                if (!mutationAccepted)
                {
                    var stopped = Response(false, "stopped", "The Host is shutting down and no longer accepts lifecycle mutations.");
                    await WriteAuditedResponseAsync(server, operation, normalizedCommand, "host_shutdown", request.ApplicationGenerationId, stopped, requestedAuditPersisted, () => terminalAuditAppended = true, cancellationToken);
                    return;
                }
                try
                {
                    await _commands.Writer.WriteAsync(queuedCommand, cancellationToken);
                }
                catch
                {
                    _acceptedMutations.TryRemove(operation.OperationId, out _);
                    queuedCommand = null;
                    throw;
                }
                var response = await completion.Task.WaitAsync(cancellationToken);
                if (normalizedCommand == IdentityResetLifecycle.Command && response.Ok && response.State == "queued")
                {
                    // The lifecycle owner records the terminal result after offline
                    // commit and replacement READY. This acknowledgement is not it.
                    terminalAuditAppended = true;
                    await HostProtocol.WriteAsync(server, response with { OperationId = operation.OperationId, AuditPersisted = requestedAuditPersisted }, cancellationToken);
                    queuedAckWritten = true;
                    return;
                }
                await WriteAuditedResponseAsync(
                    server,
                    operation,
                    normalizedCommand,
                    ReasonFor(normalizedCommand, request.ApplicationGenerationId, response),
                    request.ApplicationGenerationId,
                    response,
                    requestedAuditPersisted,
                    () => terminalAuditAppended = true,
                    cancellationToken);
            }
            catch (OperationCanceledException exception) when (!cancellationToken.IsCancellationRequested)
            {
                _log.Write($"host control request timed out: {exception.Message}");
                operation ??= CaptureOperation();
                if (operation is not null && RequiresDurableAudit(requestedCommand) && !terminalAuditAppended)
                {
                    if (!requestedAuditAppended)
                    {
                        requestedAuditPersisted = AppendAudit(operation, "requested", requestedCommand, "request_unreadable", requestedGenerationId, "received", CurrentState(), 0);
                        requestedAuditAppended = true;
                    }
                    AppendTerminalAudit(operation, requestedCommand, "request_timeout", requestedGenerationId, "rejected", CurrentState());
                    terminalAuditAppended = true;
                }
            }
            catch (Exception exception)
            {
                _log.Write($"host control request failed: {exception.Message}");
                operation ??= CaptureOperation();
                if (operation is not null && RequiresDurableAudit(requestedCommand) && !terminalAuditAppended)
                {
                    if (!requestedAuditAppended)
                    {
                        requestedAuditPersisted = AppendAudit(operation, "requested", requestedCommand, "request_unreadable", requestedGenerationId, "received", CurrentState(), 0);
                        requestedAuditAppended = true;
                    }
                    AppendTerminalAudit(operation, requestedCommand, "invalid_operation", requestedGenerationId, "rejected", CurrentState());
                    terminalAuditAppended = true;
                }
            }
            finally
            {
                responseSent?.TrySetResult(requestedCommand != IdentityResetLifecycle.Command || queuedAckWritten);
                if (queuedCommand is not null)
                {
                    _acceptedMutations.TryRemove(queuedCommand.Operation.OperationId, out _);
                }
                slots.Release();
            }

            HostOperationContext CaptureOperation()
            {
                var peer = HostControlPeerInspector.CaptureConnection(server);
                return new HostOperationContext(Guid.NewGuid().ToString("N"), acceptedAt, peer, ResolveActorKind(peer));
            }
        }
    }

    private async Task WriteAuditedResponseAsync(
        Stream server,
        HostOperationContext operation,
        string command,
        string reason,
        string? requestedGenerationId,
        HostResponse response,
        bool requestedAuditPersisted,
        Action markTerminalAuditAppended,
        CancellationToken cancellationToken)
    {
        var completedPersisted = AppendTerminalAudit(
            operation,
            command,
            reason,
            requestedGenerationId,
            response.Ok ? "completed" : "rejected",
            response.State);
        if (completedPersisted) markTerminalAuditAppended();
        await HostProtocol.WriteAsync(
            server,
            response with
            {
                OperationId = operation.OperationId,
                AuditPersisted = FinalAuditPersisted(requestedAuditPersisted, completedPersisted, response.AuditPersisted)
            },
            cancellationToken);
    }

    private bool AppendAudit(
        HostOperationContext operation,
        string phase,
        string command,
        string reason,
        string? requestedGenerationId,
        string result,
        string resultState,
        long durationMs)
    {
        var persisted = _audit.Append(new HostAuditEvent(
            1,
            DateTimeOffset.UtcNow,
            phase,
            operation.OperationId,
            operation.ActorKind,
            command,
            reason,
            requestedGenerationId,
            _publication.ApplicationGenerationId,
            result,
            resultState,
            durationMs,
            operation.Peer));
        if (!persisted)
        {
            _log.Write($"lifecycle audit persistence failed phase={phase} operationId={operation.OperationId}");
        }
        return persisted;
    }

    internal bool AppendTerminalAudit(
        HostOperationContext operation,
        string command,
        string reason,
        string? requestedGenerationId,
        string result,
        string resultState)
    {
        var marker = _terminalAuditOperations.GetValue(operation, static _ => new TerminalAuditMarker());
        lock (marker)
        {
            if (marker.Persisted) return true;
            marker.Event ??= new HostAuditEvent(
                1,
                DateTimeOffset.UtcNow,
                "completed",
                operation.OperationId,
                operation.ActorKind,
                command,
                reason,
                requestedGenerationId,
                _publication.ApplicationGenerationId,
                result,
                resultState,
                ElapsedMilliseconds(operation),
                operation.Peer);
            var persisted = _audit.Append(marker.Event);
            if (!persisted)
            {
                _log.Write($"lifecycle audit persistence failed phase=completed operationId={operation.OperationId}");
            }
            if (persisted) marker.Persisted = true;
            return persisted;
        }
    }

    private sealed class TerminalAuditMarker
    {
        internal HostAuditEvent? Event { get; set; }
        internal bool Persisted { get; set; }
    }

    internal static bool FinalAuditPersisted(bool requested, bool terminal, bool? upstream) =>
        requested && terminal && upstream != false;

    private string ReasonFor(
        string command,
        string? requestedGenerationId,
        HostResponse? response = null)
    {
        if (response?.State == "stale_generation") return "generation_mismatch";
        return command switch
        {
            "status" => "status_query",
            "activate" => "activate_surface",
            "restart" => "restart_request",
            "source-patch" => "source_patch_request",
            "source-patch-reconcile" => "source_patch_reconcile",
            "web-patch" => "web_patch_request",
            "web-patch-reconcile" => "web_patch_reconcile",
            IdentityResetLifecycle.Command => "fenced_identity_reset_request",
            "quit" when !string.IsNullOrWhiteSpace(requestedGenerationId) => "fenced_cli_exit",
            "quit" => "generation_mismatch",
            _ => "invalid_operation"
        };
    }

    private static long ElapsedMilliseconds(HostOperationContext operation) =>
        Math.Max(0, (long)(DateTimeOffset.UtcNow - operation.AcceptedAt).TotalMilliseconds);

    internal static bool AuditAllowsDispatch(string command, bool requestedAuditPersisted) =>
        string.Equals(command, "status", StringComparison.Ordinal) || requestedAuditPersisted;

    internal static bool RequiresDurableAudit(string command) =>
        !string.Equals(command, "status", StringComparison.Ordinal);

    private HostOperationContext InternalOperation() => new(
        Guid.NewGuid().ToString("N"),
        DateTimeOffset.UtcNow,
        new HostControlPeerSnapshot(null, null, null, Environment.ProcessPath, null, null, null, null, Array.Empty<string>()),
        "host-runtime");

    private void FailPendingTransition(string reason)
    {
        if (_pendingTransition is null) return;
        var transition = _pendingTransition;
        _pendingTransition = null;
        var failedPersisted = transition.ClientCommand is null
            ? AppendTerminalAudit(transition.Operation, "restart", reason, transition.RequestedGenerationId, "failed", _state)
            : AppendAudit(
                transition.Operation,
                "transition_failed",
                "restart",
                reason,
                transition.RequestedGenerationId,
                "failure_ready",
                _state,
                ElapsedMilliseconds(transition.Operation));
        transition.ClientCommand?.Completion.TrySetResult(
            Response(false, _state, "The replacement application generation could not become ready.") with
            {
                AuditPersisted = transition.AuditPersisted && failedPersisted
            });
    }

    private async Task CancelPendingTransitionAsync(string reason)
    {
        if (_pendingTransition is null) return;
        var transition = _pendingTransition;
        _pendingTransition = null;
        var cancelledPersisted = transition.ClientCommand is null
            ? AppendTerminalAudit(transition.Operation, "restart", reason, transition.RequestedGenerationId, "cancelled", _state)
            : AppendAudit(
                transition.Operation,
                "transition_cancelled",
                "restart",
                reason,
                transition.RequestedGenerationId,
                "cancellation_ready",
                _state,
                ElapsedMilliseconds(transition.Operation));
        transition.ClientCommand?.Completion.TrySetResult(
            Response(false, "cancelled", "The recovery operation was cancelled by an exact generation-fenced quit.") with
            {
                AuditPersisted = transition.AuditPersisted && cancelledPersisted
            });
        if (transition.ClientCommand is not null)
        {
            await WaitForResponseSentAsync(transition.ClientCommand);
        }
    }

    private async Task CompletePendingForHostShutdownAsync(string reason)
    {
        if (_pendingTransition is null) return;
        var transition = _pendingTransition;
        _pendingTransition = null;
        if (transition.ClientCommand is null)
        {
            AppendTerminalAudit(
                transition.Operation,
                "restart",
                reason,
                transition.RequestedGenerationId,
                "cancelled",
                "stopped");
            return;
        }
        var cancelledPersisted = AppendAudit(
            transition.Operation,
            "transition_cancelled",
            "restart",
            reason,
            transition.RequestedGenerationId,
            "cancellation_ready",
            "stopped",
            ElapsedMilliseconds(transition.Operation));
        transition.ClientCommand.Completion.TrySetResult(
            Response(false, "stopped", "The Host stopped before the replacement application generation became ready.") with
            {
                AuditPersisted = transition.AuditPersisted && cancelledPersisted
            });
        await WaitForResponseSentAsync(transition.ClientCommand);
    }

    private async Task CompleteAcceptedMutationsForHostShutdownAsync(string reason)
    {
        while (true)
        {
            var accepted = _acceptedMutations.Values.ToArray();
            if (accepted.Length == 0) return;
            foreach (var command in accepted)
            {
                if (!command.Completion.Task.IsCompleted)
                {
                    command.Completion.TrySetResult(
                        Response(false, "stopped", "The Host stopped before the lifecycle mutation completed."));
                }
            }
            await Task.WhenAll(accepted.Select(command => command.ResponseSent.Task));
            foreach (var command in accepted)
            {
                _acceptedMutations.TryRemove(command.Operation.OperationId, out _);
            }
        }
    }

    private void BeginInternalRecovery(string reason)
    {
        var operation = InternalOperation();
        var persisted = AppendAudit(operation, "recovery_requested", "restart", reason, _fenceGenerationId, "recovering", _state, 0);
        _pendingTransition = new PendingTransition(operation, null, _fenceGenerationId, persisted);
    }

    private async Task ObserveCompletedHandlersAsync(List<Task> handlers)
    {
        for (var index = handlers.Count - 1; index >= 0; index--)
        {
            var handler = handlers[index];
            if (!handler.IsCompleted) continue;
            handlers.RemoveAt(index);
            try { await handler; }
            catch (OperationCanceledException) { }
            catch (Exception exception) { _log.Write($"Host control handler failed: {exception.Message}"); }
        }
    }

    private void BeginClientRecovery(QueuedCommand command)
    {
        if (_pendingTransition is not null)
        {
            var previous = _pendingTransition;
            var supersededPersisted = previous.ClientCommand is null
                ? AppendTerminalAudit(previous.Operation, "restart", "explicit_fenced_restart", previous.RequestedGenerationId, "superseded", _state)
                : AppendAudit(
                    previous.Operation,
                    "transition_superseded",
                    "restart",
                    "explicit_fenced_restart",
                    previous.RequestedGenerationId,
                    "supersession_ready",
                    _state,
                    ElapsedMilliseconds(previous.Operation));
            previous.ClientCommand?.Completion.TrySetResult(
                Response(false, "superseded", "A newer exact generation-fenced restart superseded this recovery operation.") with
                {
                    AuditPersisted = previous.AuditPersisted && supersededPersisted
                });
        }
        var requestedPersisted = AppendAudit(command.Operation, "recovery_requested", "restart", "fenced_restart", command.ApplicationGenerationId, "recovering", _state, ElapsedMilliseconds(command.Operation));
        _pendingTransition = new PendingTransition(command.Operation, command, command.ApplicationGenerationId, requestedPersisted);
    }

    private string ResolveActorKind(HostControlPeerSnapshot peer)
    {
        if (HostControlPeerInspector.ActorKind(peer) != "host-cli") return "unresolved";
        var publication = _publication;
        if (publication.TrayPid is not null && peer.ParentPid == publication.TrayPid)
        {
            var expectedTray = publication.TrayStatus?.Executable;
            if (!string.IsNullOrWhiteSpace(peer.ParentImagePath) &&
                string.Equals(Path.GetFullPath(peer.ParentImagePath), expectedTray, StringComparison.OrdinalIgnoreCase))
            {
                return "tray-via-host-cli";
            }
        }
        var parentName = string.IsNullOrWhiteSpace(peer.ParentImagePath)
            ? string.Empty
            : Path.GetFileName(peer.ParentImagePath);
        if (parentName.Contains("setup", StringComparison.OrdinalIgnoreCase) ||
            parentName.StartsWith("unins", StringComparison.OrdinalIgnoreCase))
        {
            return "installer-observed-parent-via-host-cli";
        }
        return "interactive-host-cli";
    }

    private static bool IsAuthorizedMutationActor(string actorKind) =>
        actorKind is "tray-via-host-cli" or "installer-observed-parent-via-host-cli" or "interactive-host-cli";

    private static async Task WaitForResponseSentAsync(QueuedCommand command)
    {
        await command.ResponseSent.Task;
    }

    private static void TryOpenManager(string baseUrl)
    {
        try { Process.Start(new ProcessStartInfo(baseUrl) { UseShellExecute = true }); }
        catch { }
    }
}
