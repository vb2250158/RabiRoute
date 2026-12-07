using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Security.Principal;
using System.Text;

namespace RabiRoute.WindowsBootstrap;

internal enum ElevatedTaskState { Missing, Ready, Standard, Foreign }

internal sealed class WindowsHostElevationDriver : IDisposable
{
    private readonly string executable;
    private readonly string root;
    private readonly string sid;
    private readonly dynamic service;
    private readonly dynamic folder;
    private readonly string taskName;
    private string Owner => $"RabiRoute elevated Host; {sid}; {root}";

    internal WindowsHostElevationDriver(string executable)
    {
        this.executable = Path.GetFullPath(executable);
        root = Path.GetDirectoryName(this.executable)!;
        sid = WindowsIdentity.GetCurrent().User?.Value ?? throw new InvalidOperationException("Windows user SID is unavailable.");
        taskName = TaskName(root, sid);
        service = Activator.CreateInstance(Type.GetTypeFromProgID("Schedule.Service")!)!;
        service.Connect();
        folder = service.GetFolder("\\");
    }

    internal static string TaskName(string root, string sid) => "RabiRoute.Host.Elevated." +
        Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(sid + "\n" + Path.GetFullPath(root).TrimEnd('\\').ToUpperInvariant())))[..16];

    internal static bool IsElevated => new WindowsPrincipal(WindowsIdentity.GetCurrent()).IsInRole(WindowsBuiltInRole.Administrator);

    public ElevatedTaskState InspectTask()
    {
        dynamic task;
        try { task = folder.GetTask(taskName); }
        catch (FileNotFoundException) { return ElevatedTaskState.Missing; }
        catch (COMException error) when ((uint)error.HResult == 0x80070002) { return ElevatedTaskState.Missing; }
        try { return InspectTaskDefinition((object)task); }
        finally { Marshal.FinalReleaseComObject(task); }
    }

    private ElevatedTaskState InspectTaskDefinition(object registeredTask)
    {
        dynamic task = registeredTask;
        dynamic definition = task.Definition;
        if (!task.Enabled || definition.RegistrationInfo.Description != Owner || definition.Actions.Count != 1 ||
            definition.Principal.LogonType != 3 || definition.Triggers.Count != 1 || definition.Triggers.Item(1).Type != 9 ||
            UserSid((string)definition.Triggers.Item(1).UserId) != sid || definition.Settings.MultipleInstances != 2)
            return ElevatedTaskState.Foreign;

        dynamic action = definition.Actions.Item(1);
        if (UserSid((string)definition.Principal.UserId) != sid || action.Type != 0 ||
            !string.Equals(Path.GetFullPath((string)action.Path), executable, StringComparison.OrdinalIgnoreCase) ||
            (string)action.Arguments != "--elevated-task" ||
            !string.Equals(Path.GetFullPath((string)action.WorkingDirectory), root, StringComparison.OrdinalIgnoreCase))
            return ElevatedTaskState.Foreign;

        return (int)definition.Principal.RunLevel switch
        {
            0 => ElevatedTaskState.Standard,
            1 => ElevatedTaskState.Ready,
            _ => ElevatedTaskState.Foreign
        };
    }

    private static string UserSid(string value)
    {
        try { return value.StartsWith("S-1-", StringComparison.Ordinal) ? value : ((SecurityIdentifier)new NTAccount(value).Translate(typeof(SecurityIdentifier))).Value; }
        catch (IdentityNotMappedException) { return ""; }
    }

    internal void UseStandardLogonTask()
    {
        var state = InspectTask();
        if (state == ElevatedTaskState.Standard) return;
        if (state != ElevatedTaskState.Ready || !IsElevated)
            throw new UnauthorizedAccessException("Only the original elevated logon task can migrate its own run level.");
        dynamic task = folder.GetTask(taskName);
        try
        {
            if (InspectTaskDefinition((object)task) != ElevatedTaskState.Ready)
                throw new UnauthorizedAccessException("The legacy Host task changed before migration.");
            dynamic definition = task.Definition;
            definition.Principal.RunLevel = 0;
            dynamic registered = folder.RegisterTaskDefinition(taskName, definition, 4, sid, null, 3, null);
            Marshal.FinalReleaseComObject(registered);
        }
        finally { Marshal.FinalReleaseComObject(task); }
        if (InspectTask() != ElevatedTaskState.Standard)
            throw new InvalidOperationException("Standard Host task verification failed.");
    }

    internal void SetAutostart(bool enabled)
    {
        var state = InspectTask();
        if (state == ElevatedTaskState.Missing) return;
        if (state == ElevatedTaskState.Foreign) throw new UnauthorizedAccessException("Cannot update an unverified or non-owned Host task.");
        dynamic task = folder.GetTask(taskName);
        try
        {
            if (InspectTaskDefinition((object)task) != state)
                throw new UnauthorizedAccessException("The Host task changed before updating logon.");
            dynamic definition = task.Definition;
            if (definition.Triggers.Count != 1 || definition.Triggers.Item(1).Type != 9)
                throw new InvalidOperationException("Unexpected Host task trigger.");
            if ((bool)definition.Triggers.Item(1).Enabled == enabled) return;
            if (state == ElevatedTaskState.Ready && !IsElevated)
                throw new UnauthorizedAccessException("The existing Host task still uses its legacy elevated run level.");
            definition.Triggers.Item(1).Enabled = enabled;
            dynamic registered = folder.RegisterTaskDefinition(taskName, definition, 6, sid, null, 3, null);
            Marshal.FinalReleaseComObject(registered);
        }
        finally { Marshal.FinalReleaseComObject(task); }
    }

    internal void StartWithDesktopToken()
    {
        // Dispatch through the logged-in Explorer so this one-time migration
        // cannot pass the legacy task's elevated token into the Host Core.
        dynamic shell = Activator.CreateInstance(Type.GetTypeFromProgID("Shell.Application")!)!;
        try
        {
            dynamic windows = shell.Windows();
            var deadline = DateTime.UtcNow.AddSeconds(25);
            do
            {
                int handle = 0;
                dynamic desktop = windows.FindWindowSW(0, 0, 8, ref handle, 1);
                if (desktop is not null && handle != 0)
                {
                    desktop.Document.Application.ShellExecute(executable, "--legacy-standard-start", root, "open", 0);
                    return;
                }
                Thread.Sleep(500);
            } while (DateTime.UtcNow < deadline);
            throw new InvalidOperationException("The current Windows desktop shell is unavailable.");
        }
        finally { Marshal.FinalReleaseComObject(shell); }
    }

    public void Dispose()
    {
        Marshal.FinalReleaseComObject(folder);
        Marshal.FinalReleaseComObject(service);
    }
}
