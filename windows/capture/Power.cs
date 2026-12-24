using System.ComponentModel;
using System.Runtime.InteropServices;
using Microsoft.Win32.SafeHandles;

namespace MyNotes.Capture;

/// <summary>
/// Until it is disposed Windows does not fall asleep by itself; the screen may turn off and the lid still works.
/// The request belongs to a handle, not to a thread: the worker may change thread at every await.
/// https://learn.microsoft.com/windows/win32/api/winbase/nf-winbase-powersetrequest
/// </summary>
internal sealed class StayAwake : IDisposable
{
    // POWER_REQUEST_TYPE, POWER_REQUEST_CONTEXT_VERSION and POWER_REQUEST_CONTEXT_SIMPLE_STRING of the Windows headers.
    private const int SystemRequired = 1, ExecutionRequired = 3;
    private const uint ContextVersion = 0, SimpleString = 1;

    // Any handle that is closed with CloseHandle and is invalid at -1, as PowerCreateRequest documents.
    private readonly SafeWaitHandle request;
    private readonly List<int> held = [];

    /// <summary>What Windows refused, if anything. The recording goes on all the same.</summary>
    internal string? Problem { get; }

    internal StayAwake()
    {
        var context = new ReasonContext { Version = ContextVersion, Flags = SimpleString, Reason = "MyNotes is recording a lesson" };
        request = PowerCreateRequest(ref context);
        if (request.IsInvalid)
        {
            Problem = "PowerCreateRequest: " + new Win32Exception(Marshal.GetLastPInvokeError()).Message;
            return;
        }
        foreach (var type in new[] { SystemRequired, ExecutionRequired })
        {
            if (PowerSetRequest(request, type))
                held.Add(type);
            else
                Problem = $"PowerSetRequest {type}: " + new Win32Exception(Marshal.GetLastPInvokeError()).Message;
        }
    }

    public void Dispose()
    {
        foreach (var type in held)
            PowerClearRequest(request, type);
        held.Clear();
        request.Dispose();
    }

    /// <summary>REASON_CONTEXT with the simple string; the last two fields keep the size of its union.</summary>
    [StructLayout(LayoutKind.Sequential)]
    private struct ReasonContext
    {
        internal uint Version;
        internal uint Flags;
        [MarshalAs(UnmanagedType.LPWStr)] internal string Reason;
        private readonly ulong unusedIdAndCount;
        private readonly nint unusedStrings;
    }

    [DllImport("kernel32.dll", ExactSpelling = true, SetLastError = true)]
    private static extern SafeWaitHandle PowerCreateRequest(ref ReasonContext context);

    [DllImport("kernel32.dll", ExactSpelling = true, SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool PowerSetRequest(SafeWaitHandle request, int type);

    [DllImport("kernel32.dll", ExactSpelling = true, SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool PowerClearRequest(SafeWaitHandle request, int type);
}
