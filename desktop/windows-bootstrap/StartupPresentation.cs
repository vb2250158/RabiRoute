using System.Text.Json;
using System.Runtime.InteropServices;
using System.Diagnostics;

namespace RabiRoute.WindowsBootstrap;

internal enum StartupStage { Checking, Connecting, Launching, Starting, Ready }

internal sealed record StartupDisplay(string Message, StartupStage Stage = StartupStage.Checking, bool IsError = false)
{
    internal static StartupDisplay Ready { get; } = new("RabiRoute 已就绪", StartupStage.Ready);
}

internal interface IStartupWindow : IDisposable
{
    Task Ready { get; }
    Task Closed { get; }
    event Action? Dismissed;
    void Present(StartupDisplay display);
    void ApplyTheme(StartupTheme theme);
    void Close();
}

/** Presentation only: the selected Host core still owns startup, recovery and exit. */
internal sealed class StartupPresentation : IAsyncDisposable
{
    private readonly IStartupWindow _window;
    private readonly Func<CancellationToken, Task<ReadOnlyHostStatusResult>> _probe;
    private readonly Func<TimeSpan, CancellationToken, Task> _delay;
    private readonly CancellationTokenSource _lifetime = new();
    private Task? _monitor;
    private readonly Task _windowReady;

    internal StartupPresentation(IStartupWindow window,
        Func<CancellationToken, Task<ReadOnlyHostStatusResult>> probe,
        Func<TimeSpan, CancellationToken, Task>? delay = null)
    {
        _window = window;
        _probe = probe;
        _delay = delay ?? Task.Delay;
        window.Dismissed += OnDismissed;
        _windowReady = ObserveWindowReadyAsync();
    }

    internal static bool IsForegroundLaunch(string[] args) => args.Length == 0;

    internal static Task<StartupPresentation?> TryStartAsync(bool foregroundLaunch)
    {
        if (!foregroundLaunch) return Task.FromResult<StartupPresentation?>(null);
        StartupWindow? window = null;
        try
        {
            window = new StartupWindow();
            // First paint is a presentation signal, never a prerequisite for Host startup.
            // Hidden launchers may receive no WM_PAINT until they are shown or closed.
            return Task.FromResult<StartupPresentation?>(new StartupPresentation(window, ReadOnlyHostStatusProbe.QueryAsync));
        }
        catch (Exception error) when (error is System.ComponentModel.Win32Exception or InvalidOperationException)
        {
            // A presentation failure must not prevent the original Host startup.
            window?.Dispose();
            return Task.FromResult<StartupPresentation?>(null);
        }
    }

    internal static bool IsExplicitlyHiddenLaunch()
    {
        GetStartupInfo(out var launch);
        return IsExplicitlyHiddenLaunch(launch.Flags, launch.ShowWindow);
    }

    internal static bool IsExplicitlyHiddenLaunch(uint flags, ushort showWindow) => (flags & 1) != 0 && showWindow == 0;

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    private struct StartupInfo
    {
        internal uint Size;
        internal IntPtr Reserved, Desktop, Title;
        internal uint X, Y, Width, Height, CharactersX, CharactersY, FillAttribute, Flags;
        internal ushort ShowWindow, ReservedBytes;
        internal IntPtr ReservedData, StandardInput, StandardOutput, StandardError;
    }

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode)]
    private static extern void GetStartupInfo(out StartupInfo startupInfo);

    private async Task ObserveWindowReadyAsync()
    {
        try { await _window.Ready; }
        catch (Exception error) when (error is System.ComponentModel.Win32Exception or InvalidOperationException)
        {
            _window.Close(); // Observe presentation failure without interrupting the Host.
        }
    }

    internal void ApplyTheme(string stateRoot) => _window.ApplyTheme(StartupTheme.Load(stateRoot));

    internal void Present(string message, StartupStage stage) => _window.Present(new StartupDisplay(message, stage));

    internal void ObserveHost() => _monitor ??= MonitorAsync();

    internal async Task WaitForHandoffAsync()
    {
        ObserveHost();
        await Task.WhenAny(_monitor!, _window.Closed);
    }

    internal async Task FollowCoreExitAsync(int exitCode)
    {
        if (_window.Closed.IsCompleted) return;

        // A competing launcher can acquire the Host mutex between discovery and Core entry.
        if (exitCode is 0 or 2 && (await _probe(CancellationToken.None)).IsRunning)
        {
            await WaitForHandoffAsync();
            return;
        }

        if (exitCode == 0) _window.Close();
        else await ShowFailureAsync($"RabiRoute 宿主已退出（{exitCode}）。请查看宿主日志。");
    }

    internal async Task ShowFailureAsync(string message)
    {
        _lifetime.Cancel();
        _window.Present(new StartupDisplay(message, IsError: true));
        await _window.Closed;
    }

    private void OnDismissed() => _lifetime.Cancel();

    private async Task MonitorAsync()
    {
        var statusSilence = Stopwatch.StartNew();
        // Give a handed-off launcher a way out if its Host never opens the status pipe.
        var statusSilenceLimit = RabiRoute.WindowsHost.HostTimeouts.Get("host.command.startGrace", TimeSpan.FromSeconds(90));
        try
        {
            while (!_lifetime.IsCancellationRequested)
            {
                var result = await _probe(_lifetime.Token);
                _lifetime.Token.ThrowIfCancellationRequested();
                if (result.ReceivedResponse)
                {
                    statusSilence.Restart();
                    using var document = JsonDocument.Parse(result.Json);
                    var root = document.RootElement;
                    var state = ReadString(root, "state");
                    var trayState = ReadString(root, "trayState");
                    var hostReady = root.TryGetProperty("ok", out var ok) && ok.ValueKind == JsonValueKind.True
                        && state is "healthy" or "degraded";
                    if (hostReady && HasReadyTray(root, trayState))
                    {
                        _window.Present(StartupDisplay.Ready);
                        await _window.Closed;
                        return;
                    }
                    if (result.Ok && state == "stopped")
                    {
                        _window.Close();
                        return;
                    }
                    var message = state switch
                    {
                        _ when hostReady && trayState == "unavailable" => "RabiRoute 托盘未能启动。可关闭此窗口并查看宿主日志。",
                        _ when hostReady => "正在等待 RabiRoute 托盘…",
                        "starting" => "正在启动 RabiRoute 服务…",
                        "recovering" or "backoff" => "RabiRoute 正在恢复服务…",
                        "stopping" => "RabiRoute 正在退出…",
                        "faulted" => "RabiRoute 启动未完成，请查看宿主日志。可关闭此窗口并在后台处理。",
                        _ => "正在等待 RabiRoute 就绪…"
                    };
                    _window.Present(new StartupDisplay(message, StartupStage.Starting,
                        IsError: state == "faulted" || (hostReady && trayState == "unavailable")));
                }
                else
                {
                    if (statusSilence.Elapsed < statusSilenceLimit)
                        Present("正在连接 RabiRoute 宿主…", StartupStage.Connecting);
                    else
                        _window.Present(new StartupDisplay("长时间未收到 RabiRoute 启动状态。请查看宿主日志。", IsError: true));
                }
                await _delay(TimeSpan.FromMilliseconds(500), _lifetime.Token);
            }
        }
        catch (OperationCanceledException) when (_lifetime.IsCancellationRequested) { }
        catch (Exception error) when (error is IOException or JsonException or InvalidDataException)
        {
            _window.Present(new StartupDisplay("暂时无法读取启动状态，可关闭此窗口并继续后台启动。", IsError: true));
            await _window.Closed;
        }
    }

    private static string? ReadString(JsonElement root, string name) =>
        root.TryGetProperty(name, out var value) && value.ValueKind == JsonValueKind.String ? value.GetString() : null;

    private static bool HasReadyTray(JsonElement root, string? trayState)
    {
        // Older Core versions only published the Tray PID and its bound Manager after Tray READY.
        if (trayState is not (null or "ready")) return false;
        var managerInstanceId = ReadString(root, "managerInstanceId");
        return !string.IsNullOrWhiteSpace(managerInstanceId)
            && managerInstanceId == ReadString(root, "trayBoundManagerInstanceId")
            && root.TryGetProperty("trayPid", out var pid) && pid.ValueKind == JsonValueKind.Number
            && pid.TryGetUInt32(out var trayPid) && trayPid != 0;
    }

    public async ValueTask DisposeAsync()
    {
        _window.Dismissed -= OnDismissed;
        _lifetime.Cancel();
        _window.Dispose();
        if (_monitor is not null) await _monitor;
        await _window.Closed;
        await _windowReady;
        _lifetime.Dispose();
    }
}
