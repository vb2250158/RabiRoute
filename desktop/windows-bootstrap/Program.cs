namespace RabiRoute.WindowsBootstrap;

internal static class Program
{
    internal static string[] EffectiveArguments(string[] args, string? inheritedAcceptance) =>
        inheritedAcceptance == "1" && !args.Contains("--acceptance", StringComparer.OrdinalIgnoreCase)
            ? args.Concat(new[] { "--acceptance" }).ToArray() : args;

    [STAThread]
    private static async Task<int> Main(string[] args)
    {
        args = EffectiveArguments(args, Environment.GetEnvironmentVariable("RABIROUTE_HOST_ACCEPTANCE"));
        var foregroundLaunch = StartupPresentation.IsForegroundLaunch(args) && !StartupPresentation.IsExplicitlyHiddenLaunch();
        await using var startup = await StartupPresentation.TryStartAsync(foregroundLaunch);
        try
        {
            if (ReadOnlyHostStatusProbe.IsStatusInvocation(args))
            {
                RabiRoute.WindowsHost.HostTimeouts.Load(Path.GetFullPath(AppContext.BaseDirectory));
                var response = await ReadOnlyHostStatusProbe.QueryAsync();
                if (args.Contains("--json", StringComparer.OrdinalIgnoreCase))
                {
                    BootstrapConsole.AttachToParent();
                    Console.WriteLine(response.Json);
                }
                return response.Ok ? 0 : 2;
            }
            var installRoot = Path.GetFullPath(AppContext.BaseDirectory);
            var selfTest = args.Contains("--self-test", StringComparer.OrdinalIgnoreCase);
            var release = ReleasePointerResolver.Resolve(installRoot, allowFlatSelfTest: selfTest);
            if (startup is not null)
            {
                RabiRoute.WindowsHost.HostTimeouts.Load(release.StateRoot);
                startup.ApplyTheme(release.StateRoot);
            }
            if (args.Length == 4 && args[0] == "--command" && args[1] == "elevated-autostart" && args[2] == "--enabled" && args[3] is "true" or "false")
            {
                using var elevation = new WindowsHostElevationDriver(Path.Combine(installRoot, "RabiRouteHost.exe"));
                elevation.SetAutostart(args[3] == "true");
                return 0;
            }
            if (args.Contains("--register-elevated-host", StringComparer.OrdinalIgnoreCase)) return 77;
            var elevated = WindowsHostElevationDriver.IsElevated;
            if (args.Length == 1 && args[0] == "--elevated-task" && elevated)
            {
                using var legacyTask = new WindowsHostElevationDriver(Path.Combine(installRoot, "RabiRouteHost.exe"));
                legacyTask.UseStandardLogonTask();
                legacyTask.StartWithDesktopToken();
                return 0;
            }
            if (args.Length == 1 && args[0] == "--legacy-standard-start")
            {
                if (elevated) return 77;
                args = [];
            }
            if (args.Length == 0 || (args.Length == 1 && args[0] == "--elevated-task"))
                Environment.SetEnvironmentVariable("RABIROUTE_HOST_ELEVATED", elevated ? "1" : "0");
            startup?.Present("正在启动 RabiRoute 宿主…", StartupStage.Launching);
            var running = VersionHostCoreLoader.LoadAndRunAsync(release, args);
            startup?.ObserveHost();
            var exitCode = await running;
            if (startup is not null) await startup.FollowCoreExitAsync(exitCode);
            return exitCode;
        }
        catch (Exception error)
        {
            if (startup is not null) await startup.ShowFailureAsync(error.Message);
            if (args.Contains("--json", StringComparer.OrdinalIgnoreCase))
            {
                BootstrapConsole.AttachToParent();
                Console.Error.WriteLine(System.Text.Json.JsonSerializer.Serialize(new
                {
                    ok = false,
                    state = "release_invalid",
                    message = error.Message
                }));
            }
            return 80;
        }
    }
}
