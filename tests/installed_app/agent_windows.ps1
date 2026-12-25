# Puts `claude.exe` where Claude Code's own installer puts it, which is not on the PATH of a program opened from the
# Start menu. It is a few lines that run agent_windows.py: MyNotes on Windows starts only a real .exe.
#   powershell.exe -File agent_windows.ps1 -Python <python.exe>
param([Parameter(Mandatory)][string]$Python)
$ErrorActionPreference = 'Stop'
$folder = Join-Path $env:USERPROFILE '.local\bin'
New-Item -ItemType Directory -Force $folder | Out-Null
$agent = Join-Path $folder 'agent.py'
Copy-Item (Join-Path $PSScriptRoot 'agent_windows.py') $agent -Force
$source = @"
using System;
using System.Diagnostics;
using System.Linq;
public static class Program {
    static string Quoted(string value) {
        return "\"" + System.Text.RegularExpressions.Regex.Replace(value, @"(\\*)(""|$)", m => m.Groups[1].Value + m.Groups[1].Value + (m.Groups[2].Value == "\"" ? "\\\"" : "")) + "\"";
    }
    public static int Main(string[] arguments) {
        var start = new ProcessStartInfo(@"$Python", "-I -X utf8 " + string.Join(" ", new[] { @"$agent" }.Concat(arguments).Select(Quoted)));
        start.UseShellExecute = false;
        using (var process = Process.Start(start)) { process.WaitForExit(); return process.ExitCode; }
    }
}
"@
Add-Type -TypeDefinition $source -OutputAssembly (Join-Path $folder 'claude.exe') -OutputType ConsoleApplication -ReferencedAssemblies System.Core
& (Join-Path $folder 'claude.exe') --version
