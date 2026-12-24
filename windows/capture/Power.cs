using System.ComponentModel;
using System.Runtime.InteropServices;
using Microsoft.Win32.SafeHandles;

namespace MyNotes.Capture;

/// <summary>
/// Until it is disposed Windows does not fall asleep by itself; closing the lid still suspends it.
/// The request belongs to a handle, not to a thread: the worker may change thread at every await.
/// https://learn.microsoft.com/windows/win32/api/winbase/nf-winbase-powersetrequest
/// </summary>
internal sealed class StayAwake : IDisposable
{
    // POWER_REQUEST_TYPE, POWER_REQUEST_CONTEXT_VERSION and POWER_REQUEST_CONTEXT_SIMPLE_STRING of the Windows headers.
    private const int DisplayRequired = 0, SystemRequired = 1, ExecutionRequired = 3;
    private const uint ContextVersion = 0, SimpleString = 1;

    // Any handle that is closed with CloseHandle and is invalid at -1, as PowerCreateRequest documents.
    private readonly SafeWaitHandle request;
    private readonly List<int> held = [];

    /// <summary>False when Windows does not know, as on a computer without a battery.</summary>
    internal static bool OnBattery => GetSystemPowerStatus(out var status) && status.AcLineStatus == 0;

    internal bool ScreenOn { get; }

    /// <summary>What Windows refused, if anything. The recording goes on all the same.</summary>
    internal string? Problem { get; }

    internal StayAwake(bool screenOn)
    {
        ScreenOn = screenOn;
        var context = new ReasonContext { Version = ContextVersion, Flags = SimpleString, Reason = "MyNotes is recording a lesson" };
        request = PowerCreateRequest(ref context);
        if (request.IsInvalid)
        {
            Problem = "PowerCreateRequest: " + new Win32Exception(Marshal.GetLastPInvokeError()).Message;
            return;
        }
        int[] types = screenOn ? [SystemRequired, ExecutionRequired, DisplayRequired] : [SystemRequired, ExecutionRequired];
        foreach (var type in types)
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

    /// <summary>SYSTEM_POWER_STATUS: 0 is on battery, 1 plugged in, 255 unknown. The rest only keeps its size.</summary>
    [StructLayout(LayoutKind.Sequential)]
    private readonly struct PowerStatus
    {
        internal readonly byte AcLineStatus;
        private readonly byte batteryFlag, batteryLifePercent, systemStatusFlag;
        private readonly uint batteryLifeTime, batteryFullLifeTime;
    }

    [DllImport("kernel32.dll", ExactSpelling = true, SetLastError = true)]
    private static extern SafeWaitHandle PowerCreateRequest(ref ReasonContext context);

    [DllImport("kernel32.dll", ExactSpelling = true, SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool PowerSetRequest(SafeWaitHandle request, int type);

    [DllImport("kernel32.dll", ExactSpelling = true, SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool PowerClearRequest(SafeWaitHandle request, int type);

    [DllImport("kernel32.dll", ExactSpelling = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool GetSystemPowerStatus(out PowerStatus status);
}
