using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Text;
using System.Threading.Tasks;
using System.Web.Script.Serialization;

internal static class CodexDesktopRepairLauncher
{
    private sealed class LauncherConfiguration
    {
        public string runtime { get; set; }
        public string entry { get; set; }
        public string original { get; set; }
    }

    private static int Main(string[] args)
    {
        try
        {
            var configPath = Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "launcher.json");
            var config = new JavaScriptSerializer().Deserialize<LauncherConfiguration>(File.ReadAllText(configPath));
            var runtime = RequireFile(config.runtime);
            var entry = RequireFile(Path.GetFullPath(Path.Combine(AppDomain.CurrentDomain.BaseDirectory, config.entry)));
            var original = RequireFile(config.original);
            var current = Process.GetCurrentProcess().MainModule.FileName;
            if (String.Equals(Path.GetFullPath(original), current, StringComparison.OrdinalIgnoreCase))
                throw new InvalidDataException("The Codex repair launcher cannot launch itself as the original backend.");
            var runnerArgs = new List<string> { entry, original, "--" };
            runnerArgs.AddRange(args);

            var start = new ProcessStartInfo(runtime, JoinArguments(runnerArgs));
            start.UseShellExecute = false;
            start.CreateNoWindow = true;
            start.RedirectStandardInput = true;
            start.RedirectStandardOutput = true;
            start.RedirectStandardError = true;
            using (var child = Process.Start(start))
            {
                var input = ForwardInput(child.StandardInput.BaseStream);
                var output = child.StandardOutput.BaseStream.CopyToAsync(Console.OpenStandardOutput());
                var error = child.StandardError.BaseStream.CopyToAsync(Console.OpenStandardError());
                child.WaitForExit();
                Task.WaitAll(output, error);
                if (input.IsFaulted) return 1;
                return child.ExitCode;
            }
        }
        catch (Exception error)
        {
            Console.Error.WriteLine("Codex repair launcher: " + error.Message);
            return 1;
        }
    }

    private static string RequireFile(string path)
    {
        if (String.IsNullOrEmpty(path) || !Path.IsPathRooted(path) || !File.Exists(path))
            throw new InvalidDataException("A configured launcher file is unavailable.");
        return path;
    }

    private static async Task ForwardInput(Stream destination)
    {
        try
        {
            var source = Console.OpenStandardInput();
            var buffer = new byte[8192];
            int count;
            while ((count = await source.ReadAsync(buffer, 0, buffer.Length)) != 0)
            {
                await destination.WriteAsync(buffer, 0, count);
                // Desktop leaves stdin open between requests and waits for each
                // response. Flush even a short request instead of waiting for EOF.
                await destination.FlushAsync();
            }
        }
        catch (IOException) { /* The child can exit before Desktop closes input. */ }
        catch (ObjectDisposedException) { }
        finally { destination.Dispose(); }
    }

    private static string JoinArguments(IEnumerable<string> args)
    {
        var result = new List<string>();
        foreach (var argument in args) result.Add(Quote(argument));
        return String.Join(" ", result.ToArray());
    }

    // CreateProcess receives one string. Encode each argument for the Windows
    // C runtime, including quotes and trailing backslashes inside quoted paths.
    private static string Quote(string text)
    {
        var result = new StringBuilder("\"");
        int slashes = 0;
        foreach (char character in text)
        {
            if (character == '\\') { slashes++; continue; }
            result.Append('\\', character == '"' ? 2 * slashes + 1 : slashes);
            result.Append(character);
            slashes = 0;
        }
        result.Append('\\', 2 * slashes);
        result.Append('"');
        return result.ToString();
    }
}
