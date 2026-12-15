using System.Text.Json;
using System.Runtime.CompilerServices;
using System.Runtime.InteropServices;
using RabiRoute.WindowsBootstrap;

internal static class StartupPresentationTests
{
    internal static async Task RunAsync(Action<bool, string> check)
    {
        CheckStarlight(check);
        check(StartupPresentation.IsForegroundLaunch(Array.Empty<string>()), "plain user launch may show the native startup surface");
        foreach (var args in new[] { new[] { "--elevated-task" }, new[] { "--self-test" },
                     new[] { "--command", "status" }, new[] { "--command", "activate" }, new[] { "--register-elevated-host", "fixture" } })
            check(!StartupPresentation.IsForegroundLaunch(args), "commands and background elevated task never create a startup window");

        check(StartupPresentation.IsExplicitlyHiddenLaunch(1, 0), "explicit STARTUPINFO SW_HIDE does not create a foreground presentation");
        check(!StartupPresentation.IsExplicitlyHiddenLaunch(0, 0), "default startup info is not mistaken for an explicitly hidden launch");
        check(!StartupPresentation.IsExplicitlyHiddenLaunch(1, 1), "explicit normal display keeps the foreground presentation");

        foreach (var finalState in new[] { "healthy", "degraded" })
        {
            var surface = new Surface(); var probes = 0;
            var replies = new Queue<ReadOnlyHostStatusResult>(new[] {
                new ReadOnlyHostStatusResult(true, "{\"state\":\"stopped\"}", ReceivedResponse: false),
                Status("starting"), Status(finalState, trayState: "switching"),
                Status(finalState, "ready", 4243, "previous-manager"),
                Status(finalState, "ready", 4244, "current-manager") });
            await using var presentation = new StartupPresentation(surface,
                _ => { probes++; return Task.FromResult(replies.Dequeue()); }, (_, _) => Task.CompletedTask);
            await presentation.WaitForHandoffAsync();
            check(surface.Closed.IsCompleted && probes == 5, "healthy/degraded Manager keeps the logo open until its own Tray is ready");
            check(surface.Displays.Count == 5 && surface.Displays.All(item => !item.IsError)
                && surface.Displays[^1].Stage == StartupStage.Ready, "only readiness from the current Tray completes the logo");
        }

        foreach (var coreExitCode in new[] { 0, 2 })
        {
            var surface = new Surface(); var probes = 0;
            var replies = new Queue<ReadOnlyHostStatusResult>(new[] {
                Status("healthy", trayState: "switching"), Status("healthy", trayState: "switching"),
                Status("healthy", trayPid: 4244, trayBoundManagerInstanceId: "current-manager") });
            await using var presentation = new StartupPresentation(surface,
                _ => { probes++; return Task.FromResult(replies.Dequeue()); }, (_, _) => Task.CompletedTask);
            await presentation.FollowCoreExitAsync(coreExitCode);
            check(probes == 3 && surface.Closed.IsCompleted && surface.Displays[^1].Stage == StartupStage.Ready,
                $"when another launcher wins the Host mutex, Core exit {coreExitCode} still waits for that Host's Tray");
        }

        {
            var surface = new Surface { CloseOnError = true };
            await using var presentation = new StartupPresentation(surface,
                _ => Task.FromResult(Status("healthy", "unavailable")), (_, _) => Task.CompletedTask);
            await presentation.WaitForHandoffAsync();
            check(surface.Displays.Single().IsError && surface.Closed.IsCompleted,
                "a healthy Manager with an unavailable Tray shows a dismissible error");
        }

        {
            var surface = new Surface { CloseOnError = true }; var probes = 0;
            await using var presentation = new StartupPresentation(surface,
                _ => { probes++; return Task.FromResult(Status("faulted")); }, (_, _) => Task.CompletedTask);
            await presentation.WaitForHandoffAsync();
            check(surface.Displays.Single().IsError && probes == 1, "actual faulted Host is shown as an error, not READY or a retry request");
        }

        {
            var previousTimeouts = RabiRoute.WindowsHost.HostTimeouts.SnapshotJson();
            RabiRoute.WindowsHost.HostTimeouts.Configure("{\"timeoutOverrides\":{\"host.command.startGrace\":1}}");
            try
            {
                var surface = new Surface { CloseOnError = true };
                await using var presentation = new StartupPresentation(surface, async token =>
                {
                    await Task.Delay(20, token);
                    return new ReadOnlyHostStatusResult(false, "{\"state\":\"unknown\"}", ReceivedResponse: false);
                });
                await presentation.WaitForHandoffAsync().WaitAsync(TimeSpan.FromSeconds(5));
                check(surface.Displays.Single().IsError, "a silent handoff offers a dismissible diagnostic instead of leaving an unclosable window");
            }
            finally
            {
                RabiRoute.WindowsHost.HostTimeouts.Configure("{\"timeoutOverrides\":" + previousTimeouts + "}");
            }
        }

        {
            var surface = new Surface(); var entered = new TaskCompletionSource(); CancellationToken observed = default;
            await using var presentation = new StartupPresentation(surface, async token => {
                observed = token; entered.TrySetResult();
                await Task.Delay(Timeout.InfiniteTimeSpan, token); return Status("healthy");
            });
            var handoff = presentation.WaitForHandoffAsync(); await entered.Task;
            surface.Close(); await handoff;
            check(observed.IsCancellationRequested, "closing the window cancels only the native read observer, not Host startup");
        }

        {
            var surface = new Surface(); var probes = 0;
            await using var presentation = new StartupPresentation(surface,
                _ => { probes++; return Task.FromResult(Status("starting")); });
            var failure = presentation.ShowFailureAsync("Selected release is unavailable.");
            check(!failure.IsCompleted && surface.Displays.Single().IsError, "actual bootstrap failure remains visible until dismissal");
            surface.Close(); await failure;
            check(probes == 0, "showing a bootstrap failure does not start a Host or query business APIs");
        }

        {
            var pending = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
            var surface = new Surface { ReadyTask = pending.Task };
            await using var presentation = new StartupPresentation(surface, _ => Task.FromResult(Status("stopped")));
            check(!surface.Ready.IsCompleted, "an unpainted surface does not block creation of the presentation owner");
            await presentation.FollowCoreExitAsync(0);
            pending.TrySetException(new InvalidOperationException("Closed before first paint."));
            check(surface.Closed.IsCompleted, "Host completion dismisses a never-painted presentation");
        }
        {
            var surface = new Surface { ReadyTask = Task.FromException(new System.ComponentModel.Win32Exception("Fixture window failure.")) };
            await using var presentation = new StartupPresentation(surface, _ => Task.FromResult(Status("healthy")));
            check(surface.Closed.IsCompleted, "native initialization failure is observed and closes only its presentation");
        }
        {
            using var window = new StartupWindow();
            window.Close();
            await window.Closed;
            // Both possible races are valid: WM_PAINT may have completed, or closure may have won.
            try { await window.Ready; } catch (InvalidOperationException) { }
            check(window.Closed.IsCompleted, "close requested before HWND creation is retained and releases its owner");
        }

        var root = Path.Combine(Path.GetTempPath(), "rabiroute-startup-theme-" + Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(Path.Combine(root, "data", "desktop"));
        var file = Path.Combine(root, "data", "desktop", "startup-theme.json");
        try
        {
            var defaults = StartupTheme.Load(root);
            File.WriteAllText(file, "{bad");
            check(StartupTheme.Load(root) == defaults && File.ReadAllText(file) == "{bad", "bad optional theme keeps default presentation and original bytes");
            var palette = new { background = "#010203", foreground = "#040506", accent = "#070809" };
            var themeJson = JsonSerializer.Serialize(new { schemaVersion = 1, themeId = "fixture", light = palette, dark = palette, motion = "none", logoPath = Path.Combine(root, "fixture.ico") });
            File.WriteAllText(file, themeJson);
            var selected = StartupTheme.Load(root);
            check(selected.Background == 0x010203 && selected.Foreground == 0x040506 && selected.Accent == 0x070809
                && selected.Motion == "none", "native surface consumes the selected static theme without Manager or Qt");
            check(File.ReadAllText(file) == themeJson, "theme projection is read-only to the bootstrap");
            File.WriteAllText(file, themeJson.Replace("\"none\"", "\"aurora\""));
            check(StartupTheme.Load(root).Motion == "aurora", "theme workshop aurora is understood before the Manager starts");
            File.WriteAllText(file, "{\"schemaVersion\":999}");
            check(StartupTheme.Load(root) == defaults, "future optional presentation schema does not block Host startup");
            foreach (var malformedSchema in new[] { "\"1\"", "null", "{}" })
            {
                File.WriteAllText(file, "{\"schemaVersion\":" + malformedSchema + "}");
                check(StartupTheme.Load(root) == defaults, "invalid optional schema type cannot become a bootstrap error");
            }
            File.WriteAllText(file, JsonSerializer.Serialize(new { schemaVersion = 1, themeId = "dark",
                light = palette, dark = new { background = "#111213", foreground = "#f1f2f3", accent = "#212223" },
                frames = new object[] { new { logoPath = "fixture.ico", durationMs = 4294967296L }, new { durationMs = -1 }, "bad" } }));
            selected = StartupTheme.Load(root);
            check(selected.Background == 0x111213 && selected.Foreground == 0xf1f2f3, "explicit dark theme overrides OS palette selection");
            check(selected.Frames is [{ DurationMs: 4294967296L }], "custom frames preserve long durations and isolate malformed neighbors without a frame-count limit");
        }
        finally { Directory.Delete(root, recursive: true); }

        var firstFrame = System.Diagnostics.Stopwatch.StartNew();
        using (var window = new StartupWindow())
        {
            var waitingForTray = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
            var trayReady = new TaskCompletionSource<ReadOnlyHostStatusResult>(TaskCreationOptions.RunContinuationsAsynchronously);
            var probes = 0;
            await using var presentation = new StartupPresentation(window,
                token => probes++ == 0 ? Task.FromResult(Status("healthy", "switching")) : trayReady.Task.WaitAsync(token),
                (_, _) => { waitingForTray.TrySetResult(); return Task.CompletedTask; });
            await window.Ready;
            Console.WriteLine($"Native startup first frame: {firstFrame.Elapsed.TotalMilliseconds:0.0} ms; current fixture PID {Environment.ProcessId}; no child Host/Manager.");
            check(!window.Closed.IsCompleted, "real Win32 window completed its first paint in the current test process");
            var hwnd = FindStartupWindow();
            var style = unchecked((uint)GetWindowLong(hwnd, -16));
            check(hwnd != IntPtr.Zero && (style & 0x80CC0000) == 0x80000000, "startup is a borderless popup without a system menu or resize frame");
            var handoff = presentation.WaitForHandoffAsync();
            await waitingForTray.Task.WaitAsync(TimeSpan.FromSeconds(5));
            SendMessage(hwnd, 0x0112, new UIntPtr(0xF060), IntPtr.Zero);
            SendMessage(hwnd, 0x0010, UIntPtr.Zero, IntPtr.Zero);
            check(IsWindow(hwnd) && !window.Closed.IsCompleted, "native splash stays open with a healthy Manager and a pending Tray");
            trayReady.SetResult(Status("healthy", "ready", 4244, "current-manager"));
            await handoff.WaitAsync(TimeSpan.FromSeconds(5));
            check(!IsWindow(hwnd), "native splash closes after the Tray confirmation and final ready frame");
        }
        using (var window = new StartupWindow())
        {
            await window.Ready;
            var hwnd = FindStartupWindow();
            window.Present(new StartupDisplay("Fixture startup failure.", IsError: true));
            SendMessage(hwnd, 0x0010, UIntPtr.Zero, IntPtr.Zero);
            await window.Closed.WaitAsync(TimeSpan.FromSeconds(5));
            check(!IsWindow(hwnd), "the error surface can be dismissed");
        }

        var iconFile = BrandIcon(); var decodes = 0;
        using (var frames = StartupWindow.IconFrames.Load(new[] { new StartupIconFrame(iconFile, 100), new StartupIconFrame(iconFile, 400) },
            CancellationToken.None, decoder: file => { decodes++; return LoadImage(IntPtr.Zero, file, 1, 56, 56, 0x0010); }))
        {
            check(frames is not null && decodes == 1, "repeated ICO frames decode once and retain ordered independent durations");
            check(frames!.At(0) == frames.At(150) && frames.NextDelay(0) == 100 && frames.NextDelay(100) == 400
                && frames.NextDelay(499) == 1 && frames.NextDelay(500) == 100, "frame sequence timing wraps using the original per-frame durations");
        }
        using (var still = StartupWindow.IconFrames.Load(new[] { new StartupIconFrame(iconFile, 4294967296L), new StartupIconFrame("missing.ico", 10) }, CancellationToken.None, firstOnly: true))
            check(still is not null && still.NextDelay(0) == int.MaxValue, "reduced-motion first frame remains visible and long duration uses timer chunks, not a duration cap");

        using (var release = new ManualResetEventSlim())
        {
            var entered = new TaskCompletionSource(); var dismissed = new TaskCompletionSource(); IntPtr lateIcon = IntPtr.Zero;
            var theme = StartupTheme.Default with { Frames = new[] { new StartupIconFrame(iconFile, 100) } };
            using var window = new StartupWindow(theme, file => {
                entered.TrySetResult(); release.Wait();
                lateIcon = LoadImage(IntPtr.Zero, file, 1, 56, 56, 0x0010); return lateIcon;
            });
            window.Dismissed += () => dismissed.TrySetResult();
            try
            {
                await window.Ready; await entered.Task;
                check(!window.Closed.IsCompleted, "first native frame paints while its owned custom-frame decoder is still pending");
                window.Close(); await dismissed.Task;
                check(!window.Closed.IsCompleted, "closed window joins its in-flight icon owner before reporting resource completion");
            }
            finally { release.Set(); }
            await window.Closed;
            check(lateIcon != IntPtr.Zero && !IsLiveIcon(lateIcon), "an icon returned after dismissal is really destroyed before the owner closes");
        }
    }

    private static void CheckStarlight(Action<bool, string> check)
    {
        var scene = new Starlight();
        var sky = new int[StartupArtwork.Width * StartupArtwork.Height];
        scene.Background(sky, StartupTheme.Default with { Background = 0x101C24 });
        int[] Frame(int milliseconds, bool still = false)
        {
            var pixels = (int[])sky.Clone();
            scene.Paint(pixels, milliseconds, travel: true, still: still);
            return pixels;
        }

        var start = Frame(0);
        check(!scene.Light && !start.SequenceEqual(sky), "embedded dark artwork adds stars over the cached sky");
        check(!start.SequenceEqual(Frame(1600)) && start.SequenceEqual(Frame(6400)), "stars move and loop seamlessly");
        check(Frame(0, true).SequenceEqual(Frame(1600, true)), "reduced motion freezes both the orbit and the glints");
        foreach (var effect in new[] { "aurora", "breathe" })
        {
            scene.Background(sky, StartupTheme.Default with { Background = 0x101C24, Motion = effect });
            check(!start.SequenceEqual(Frame(0)) && !Frame(0).SequenceEqual(Frame(1600)), effect + " has distinct motion");
            check(Frame(0).SequenceEqual(Frame(6400)), effect + " loops without a jump");
            check(Frame(0, true).SequenceEqual(Frame(1600, true)), effect + " respects reduced motion");
        }
        scene.Background(sky, StartupTheme.Default with { Background = 0xFAFCFF });
        check(scene.Light && sky[0] != start[0], "switching to a light theme rebuilds the backdrop");
    }

    private static string BrandIcon([CallerFilePath] string source = "") => Path.GetFullPath(Path.Combine(Path.GetDirectoryName(source)!, "../../../assets/rabiroute-icon.ico"));
    private static IntPtr FindStartupWindow()
    {
        IntPtr result = IntPtr.Zero;
        EnumWindows((hwnd, _) =>
        {
            GetWindowThreadProcessId(hwnd, out var processId);
            if (processId != Environment.ProcessId) return true;
            var name = new System.Text.StringBuilder(100);
            GetClassName(hwnd, name, name.Capacity);
            if (!name.ToString().StartsWith("RabiRoute.Startup.", StringComparison.Ordinal)) return true;
            result = hwnd;
            return false;
        }, IntPtr.Zero);
        return result;
    }
    private static bool IsLiveIcon(IntPtr icon)
    {
        if (!GetIconInfo(icon, out var info)) return false;
        if (info.Mask != IntPtr.Zero) DeleteObject(info.Mask);
        if (info.Color != IntPtr.Zero) DeleteObject(info.Color);
        return true;
    }
    [StructLayout(LayoutKind.Sequential)] private struct IconInfo { internal int Icon; internal uint X, Y; internal IntPtr Mask, Color; }
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] private static extern IntPtr LoadImage(IntPtr instance, string name, uint type, int width, int height, uint flags);
    [DllImport("user32.dll")] private static extern bool GetIconInfo(IntPtr icon, out IconInfo info);
    [DllImport("gdi32.dll")] private static extern bool DeleteObject(IntPtr value);
    private delegate bool EnumWindowProc(IntPtr hwnd, IntPtr parameter);
    [DllImport("user32.dll")] private static extern bool EnumWindows(EnumWindowProc callback, IntPtr parameter);
    [DllImport("user32.dll")] private static extern uint GetWindowThreadProcessId(IntPtr hwnd, out uint processId);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] private static extern int GetClassName(IntPtr hwnd, System.Text.StringBuilder name, int size);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] private static extern int GetWindowLong(IntPtr hwnd, int index);
    [DllImport("user32.dll")] private static extern bool IsWindow(IntPtr hwnd);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] private static extern IntPtr SendMessage(IntPtr hwnd, uint message, UIntPtr word, IntPtr value);

    private static ReadOnlyHostStatusResult Status(string state, string? trayState = null, int? trayPid = null,
        string? trayBoundManagerInstanceId = null) => new(true, JsonSerializer.Serialize(new
        {
            ok = true, state, managerInstanceId = "current-manager", trayState, trayPid, trayBoundManagerInstanceId
        }));

    private sealed class Surface : IStartupWindow
    {
        private readonly TaskCompletionSource _closed = new(TaskCreationOptions.RunContinuationsAsynchronously);
        internal readonly List<StartupDisplay> Displays = new();
        internal bool CloseOnError;
        internal Task ReadyTask = Task.CompletedTask;
        public Task Ready => ReadyTask;
        public Task Closed => _closed.Task;
        public event Action? Dismissed;
        public void Present(StartupDisplay display)
        {
            Displays.Add(display);
            if ((display.IsError && CloseOnError) || display.Stage == StartupStage.Ready) Close();
        }
        public void ApplyTheme(StartupTheme theme) { }
        public void Close() { if (_closed.TrySetResult()) Dismissed?.Invoke(); }
        public void Dispose() => Close();
    }
}
