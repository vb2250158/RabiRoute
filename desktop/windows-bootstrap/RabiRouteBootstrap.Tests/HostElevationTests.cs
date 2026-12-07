namespace RabiRoute.WindowsBootstrap;

internal static class HostElevationTests
{
    internal static void Run(Action<bool, string> check)
    {
        if (OperatingSystem.IsWindows())
        {
            try
            {
                using var actual = new WindowsHostElevationDriver(Path.Combine(Path.GetTempPath(),
                    "RabiRoute-missing-task-" + Guid.NewGuid().ToString("N"), "RabiRouteHost.exe"));
                check(actual.InspectTask() == ElevatedTaskState.Missing,
                    "real Task Scheduler reports a missing task without treating it as an elevation failure");
            }
            catch (Exception error)
            {
                check(false, "missing Task Scheduler task: " + error.GetType().Name);
            }
        }
        check(VersionHostCoreLoader.CoreArguments(new[] { "--elevated-task" }).Length == 0,
            "bootstrap consumes its task marker before invoking the Core startup parser");
        var command = new[] { "--command", "status", "--json" };
        check(VersionHostCoreLoader.CoreArguments(command).SequenceEqual(command),
            "bootstrap preserves Core control command arguments");
        var invalid = new[] { "--elevated-task", "--unknown" };
        check(VersionHostCoreLoader.CoreArguments(invalid).SequenceEqual(invalid),
            "bootstrap does not hide unsupported argument combinations");
        check(!new ReadOnlyHostStatusResult(true, "{\"ok\":true,\"state\":\"stopped\"}").IsRunning,
            "a stopped Host is not treated as running");
        check(new ReadOnlyHostStatusResult(true, "{\"ok\":true,\"state\":\"starting\"}").IsRunning,
            "a starting Host still reports an active identity");
    }
}
