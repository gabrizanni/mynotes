# The desktop of Windows for the walk (desktop/tests/installed/app.ts): what a hand does outside the page, and what an eye sees there.
#   pwsh desk.ps1 -Do shot -Value picture.png
# `processes`, `controls`, `press` and `accept` are for another program than MyNotes, named in -Value: the installer it opens.
param(
    [Parameter(Mandatory)][ValidateSet('shot', 'window', 'front', 'close', 'choose', 'keys', 'tray', 'documents', 'screen', 'fresh', 'quit', 'processes', 'controls', 'press', 'accept')][string]$Do,
    [string]$Value = '',
    [string]$Other = ''
)
$ErrorActionPreference = 'Stop'
$Program = 'mynotes-desktop'
Add-Type -AssemblyName System.Windows.Forms, System.Drawing
Add-Type @'
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;
public static class Desk {
    public delegate bool Each(IntPtr window, IntPtr value);
    [StructLayout(LayoutKind.Sequential)] public struct Rect { public int Left, Top, Right, Bottom; }
    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)] public struct Mode {
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 32)] public string Device;
        public short Spec, Driver, Size, Extra; public int Fields, X, Y, Orientation, Fixed;
        public short Color, Duplex, YResolution, TrueType, Collate;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 32)] public string Form;
        public short LogPixels; public int Bits, Width, Height, Flags, Frequency, A, B, C, D, E, F, G, H;
    }
    [DllImport("user32.dll")] static extern bool EnumWindows(Each each, IntPtr value);
    [DllImport("user32.dll")] static extern bool EnumChildWindows(IntPtr parent, Each each, IntPtr value);
    [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr window, out uint process);
    [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr window);
    [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr window, out Rect rect);
    [DllImport("user32.dll")] public static extern int GetDlgCtrlID(IntPtr window);
    [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr window);
    [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
    [DllImport("user32.dll")] public static extern IntPtr SendMessage(IntPtr window, uint message, IntPtr a, IntPtr b);
    [DllImport("user32.dll")] public static extern int GetMenuItemCount(IntPtr menu);
    [DllImport("user32.dll")] public static extern bool GetMenuItemRect(IntPtr window, IntPtr menu, uint item, out Rect rect);
    [DllImport("user32.dll")] public static extern void mouse_event(uint flags, int x, int y, int data, IntPtr extra);
    [DllImport("user32.dll")] public static extern void keybd_event(byte key, byte scan, uint flags, IntPtr extra);
    [DllImport("user32.dll")] public static extern bool PostMessage(IntPtr window, uint message, IntPtr a, IntPtr b);
    [DllImport("user32.dll", CharSet = CharSet.Unicode, EntryPoint = "SendMessageW")] public static extern IntPtr SendText(IntPtr window, uint message, IntPtr a, string b);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr window, StringBuilder text, int size);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr window, StringBuilder text, int size);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern bool EnumDisplaySettings(string device, int number, ref Mode mode);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int ChangeDisplaySettings(ref Mode mode, int flags);
    [DllImport("shell32.dll", CharSet = CharSet.Unicode)] static extern int SHSetKnownFolderPath(ref Guid folder, uint flags, IntPtr token, string path);
    public static string Class(IntPtr window) { var text = new StringBuilder(256); GetClassName(window, text, 256); return text.ToString(); }
    public static string Title(IntPtr window) { var text = new StringBuilder(256); GetWindowText(window, text, 256); return text.ToString(); }
    public static uint Owner(IntPtr window) { uint process; GetWindowThreadProcessId(window, out process); return process; }
    public static IntPtr[] Windows() { var all = new List<IntPtr>(); EnumWindows((w, v) => { all.Add(w); return true; }, IntPtr.Zero); return all.ToArray(); }
    public static IntPtr[] Inside(IntPtr parent) { var all = new List<IntPtr>(); EnumChildWindows(parent, (w, v) => { all.Add(w); return true; }, IntPtr.Zero); return all.ToArray(); }
    public static int Screen(int width, int height) {
        var mode = new Mode(); mode.Size = (short)Marshal.SizeOf(typeof(Mode));
        for (int at = 0; EnumDisplaySettings(null, at, ref mode); at++)
            if (mode.Width == width && mode.Height == height) return ChangeDisplaySettings(ref mode, 0);
        return -100;
    }
    public static int Documents(string path) { var id = new Guid("FDD39AD0-238F-46AF-ADB4-6C85480369C7"); return SHSetKnownFolderPath(ref id, 0, IntPtr.Zero, path); }
}
'@

function Get-Ours([string]$Class = '') {
    $ids = @(Get-Process $Program -ErrorAction SilentlyContinue | ForEach-Object Id)
    [Desk]::Windows() | Where-Object { $ids -contains [Desk]::Owner($_) -and (!$Class -or [Desk]::Class($_) -eq $Class) }
}
function Get-Main { Get-Ours | Where-Object { [Desk]::IsWindowVisible($_) -and [Desk]::Title($_) -eq 'MyNotes' } | Select-Object -First 1 }
function Get-Named([string]$Name) {
    $ids = @(Get-Process -Name $Name -ErrorAction SilentlyContinue | ForEach-Object Id)
    [Desk]::Windows() | Where-Object { $ids -contains [Desk]::Owner($_) -and [Desk]::IsWindowVisible($_) }
}
function Wait-For([scriptblock]$What, [string]$Name, [int]$Seconds = 20) {
    for ($at = 0; $at -lt $Seconds * 5; $at++) { $found = & $What; if ($found) { return $found }; Start-Sleep -Milliseconds 200 }
    throw "There is no $Name"
}
function Save-Screen([string]$Path) {
    $area = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds
    $picture = New-Object System.Drawing.Bitmap $area.Width, $area.Height
    $canvas = [System.Drawing.Graphics]::FromImage($picture)
    $canvas.CopyFromScreen($area.Location, [System.Drawing.Point]::Empty, $area.Size)
    $picture.Save($Path, [System.Drawing.Imaging.ImageFormat]::Png)
    $canvas.Dispose(); $picture.Dispose()
}
function Invoke-Click([int]$X, [int]$Y) {
    [Desk]::SetCursorPos($X, $Y) | Out-Null
    Start-Sleep -Milliseconds 150
    [Desk]::mouse_event(2, 0, 0, 0, [IntPtr]::Zero); [Desk]::mouse_event(4, 0, 0, 0, [IntPtr]::Zero)
}
function Stop-Everything {
    Get-Process $Program, 'MyNotes.Capture' -ErrorAction SilentlyContinue | Stop-Process -Force
    Get-Process python, whisper-cli, soffice.bin -ErrorAction SilentlyContinue | Where-Object { $_.Path -like "$env:LOCALAPPDATA\Programs\MyNotes\*" -or $_.Path -like "$env:LOCALAPPDATA\MyNotes\office\*" } | Stop-Process -Force
    for ($at = 0; $at -lt 50 -and (Get-Process $Program, msedgewebview2 -ErrorAction SilentlyContinue); $at++) { Start-Sleep -Milliseconds 200 }
}

switch ($Do) {
    'shot' { Save-Screen $Value }
    'window' {
        $window = Get-Main
        $front = [Desk]::GetForegroundWindow()
        $rect = New-Object Desk+Rect
        if ($window) { [Desk]::GetWindowRect($window, [ref]$rect) | Out-Null }
        $screen = [System.Windows.Forms.Screen]::PrimaryScreen
        @{ open = [bool]$window; left = $rect.Left; top = $rect.Top; right = $rect.Right; bottom = $rect.Bottom
           work = @{ left = $screen.WorkingArea.Left; top = $screen.WorkingArea.Top; right = $screen.WorkingArea.Right; bottom = $screen.WorkingArea.Bottom }
           front = "$([Desk]::Title($front)) [$([Desk]::Class($front))]"
           running = @(Get-Process $Program -ErrorAction SilentlyContinue).Count
           engine = @(Get-Process python -ErrorAction SilentlyContinue | Where-Object Path -like "$env:LOCALAPPDATA\Programs\MyNotes\*").Count
           all = @(Get-Ours | Where-Object { [Desk]::IsWindowVisible($_) } | ForEach-Object { "$([Desk]::Title($_)) [$([Desk]::Class($_))]" })
        } | ConvertTo-Json -Compress
    }
    'front' {
        # Windows lets a program come forward only after a key: the one that does nothing.
        [Desk]::keybd_event(0x12, 0, 0, [IntPtr]::Zero); [Desk]::keybd_event(0x12, 0, 2, [IntPtr]::Zero)
        [Desk]::SetForegroundWindow((Wait-For { Get-Main } 'window of MyNotes')) | Out-Null
    }
    'close' { [Desk]::PostMessage((Wait-For { Get-Main } 'window of MyNotes'), 0x10, [IntPtr]::Zero, [IntPtr]::Zero) | Out-Null }
    'choose' {
        # The window of Windows for a file or a folder: the path is typed, then its first button.
        $dialog = Wait-For { Get-Ours '#32770' | Where-Object { [Desk]::IsWindowVisible($_) } | Select-Object -First 1 } 'window to choose a file'
        $field = Wait-For { [Desk]::Inside($dialog) | Where-Object { [Desk]::Class($_) -eq 'Edit' -and [Desk]::GetDlgCtrlID($_) -in 1148, 1152 } | Select-Object -First 1 } 'field for the name'
        Start-Sleep -Milliseconds 800
        [Desk]::SendText($field, 0x0C, [IntPtr]::Zero, $Value) | Out-Null
        if ($Other) { Start-Sleep -Milliseconds 300; Save-Screen $Other }
        $button = [Desk]::Inside($dialog) | Where-Object { [Desk]::GetDlgCtrlID($_) -eq 1 -and [Desk]::Class($_) -eq 'Button' } | Select-Object -First 1
        Write-Output "$([Desk]::Title($dialog)) / $([Desk]::Title($button))"
        [Desk]::PostMessage($button, 0xF5, [IntPtr]::Zero, [IntPtr]::Zero) | Out-Null
        for ($at = 0; $at -lt 50 -and [Desk]::IsWindowVisible($dialog); $at++) { Start-Sleep -Milliseconds 200 }
        if ([Desk]::IsWindowVisible($dialog)) { throw 'The window to choose a file is still open' }
    }
    'keys' {
        $codes = @($Value.Split('+') | ForEach-Object { switch ($_) { 'ctrl' { 0x11 } 'alt' { 0x12 } 'shift' { 0x10 } 'enter' { 0x0D } 'esc' { 0x1B } default { [int][char]$_.ToUpper() } } })
        foreach ($code in $codes) { [Desk]::keybd_event($code, 0, 0, [IntPtr]::Zero); Start-Sleep -Milliseconds 40 }
        [array]::Reverse($codes)
        foreach ($code in $codes) { [Desk]::keybd_event($code, 0, 2, [IntPtr]::Zero) }
    }
    'tray' {
        # What the taskbar tells the program when its icon gets a right click (tray-icon, WM_USER_TRAYICON).
        $icon = Get-Ours 'tray_icon_app' | Select-Object -First 1
        if (!$icon) { throw 'MyNotes has no icon near the clock' }
        $area = [System.Windows.Forms.Screen]::PrimaryScreen.WorkingArea
        [Desk]::SetCursorPos($area.Right - 220, $area.Bottom - 20) | Out-Null
        [Desk]::PostMessage($icon, 6002, [IntPtr]1, [IntPtr]0x205) | Out-Null
        $menu = Wait-For { [Desk]::Windows() | Where-Object { [Desk]::Class($_) -eq '#32768' -and [Desk]::IsWindowVisible($_) } | Select-Object -First 1 } 'menu of the icon'
        Start-Sleep -Milliseconds 400
        if ($Value) { Save-Screen $Value }
        # MyNotes' menu, by position: what it is doing, a line, Open, Record, Stop, a line, Quit.
        $handle = [Desk]::SendMessage($menu, 0x01E1, [IntPtr]::Zero, [IntPtr]::Zero)
        $rect = New-Object Desk+Rect
        $item = @{ open = 2; record = 3; stop = 4; quit = 6 }[$Other]
        if ($null -ne $item) {
            if ([Desk]::GetMenuItemCount($handle) -ne 7 -or ![Desk]::GetMenuItemRect([IntPtr]::Zero, $handle, $item, [ref]$rect)) { throw "The menu has no '$Other' where it was" }
            Invoke-Click ([int](($rect.Left + $rect.Right) / 2)) ([int](($rect.Top + $rect.Bottom) / 2))
        } else {
            [Desk]::GetWindowRect($menu, [ref]$rect) | Out-Null
            Invoke-Click ($rect.Left - 200) ($rect.Top - 60)
        }
    }
    'documents' {
        New-Item -ItemType Directory -Force $Value | Out-Null
        $answer = [Desk]::Documents($Value)
        if ($answer -ne 0) { throw "Windows did not move Documents: $answer" }
        [Environment]::GetFolderPath('MyDocuments')
    }
    'screen' {
        $size = $Value.Split('x')
        $answer = [Desk]::Screen([int]$size[0], [int]$size[1])
        Start-Sleep 1
        if ($answer -ne 0) { throw "This screen has no ${Value}: $answer" }
    }
    'quit' { Stop-Everything }
    'processes' {
        $found = @(Get-CimInstance Win32_Process | Where-Object Name -like $Value | ForEach-Object {
            @{ id = [int]$_.ProcessId; parent = [int]$_.ParentProcessId; name = $_.Name; command = "$($_.CommandLine)" } })
        ConvertTo-Json -InputObject $found -Compress
    }
    'controls' {
        # For the log: the windows of the program and what is written in them.
        foreach ($window in Get-Named $Value) {
            "$([Desk]::Class($window)) '$([Desk]::Title($window))'"
            [Desk]::Inside($window) | Where-Object { [Desk]::IsWindowVisible($_) -and [Desk]::Title($_) } | ForEach-Object { "  $([Desk]::Class($_)) '$([Desk]::Title($_))'" }
        }
    }
    'press' {
        # A real click on the button that says `$Other, as the student does it. Nothing is written while it is not there.
        foreach ($window in Get-Named $Value) {
            $button = [Desk]::Inside($window) | Where-Object { [Desk]::IsWindowVisible($_) -and ([Desk]::Title($_) -replace '&', '') -eq $Other } | Select-Object -First 1
            if (!$button) { continue }
            $front = [Desk]::GetForegroundWindow()
            $said = "'$([Desk]::Title($window))'; in front before the click: '$([Desk]::Title($front))' [$([Desk]::Class($front))]"
            [Desk]::keybd_event(0x12, 0, 0, [IntPtr]::Zero); [Desk]::keybd_event(0x12, 0, 2, [IntPtr]::Zero)
            [Desk]::SetForegroundWindow($window) | Out-Null
            Start-Sleep -Milliseconds 500
            $rect = New-Object Desk+Rect
            [Desk]::GetWindowRect($button, [ref]$rect) | Out-Null
            Invoke-Click ([int](($rect.Left + $rect.Right) / 2)) ([int](($rect.Top + $rect.Bottom) / 2))
            Write-Output $said
            break
        }
    }
    'accept' {
        # The first button of a question of the installer (a task dialog: TDM_CLICK_BUTTON, IDOK), when its words are not to be found.
        Get-Named $Value | Where-Object { [Desk]::Class($_) -eq '#32770' } | ForEach-Object { [Desk]::PostMessage($_, 0x466, [IntPtr]1, [IntPtr]::Zero) | Out-Null }
    }
    'fresh' {
        # A computer that never had MyNotes open; `$Other` are the folders to keep, such as the speech model.
        Stop-Everything
        Get-ScheduledTask 'MyNotes Capture*' -ErrorAction SilentlyContinue | Unregister-ScheduledTask -Confirm:$false
        $id = 'io.github.gabrizanni.mynotes.desktop'
        foreach ($folder in "$env:LOCALAPPDATA\$id", "$env:APPDATA\$id", (Join-Path $env:USERPROFILE 'Documents\MyNotes'), (Join-Path ([Environment]::GetFolderPath('MyDocuments')) 'MyNotes')) {
            if (Test-Path $folder) { Remove-Item $folder -Recurse -Force }
        }
        Remove-Item (Join-Path $env:USERPROFILE '.local\bin\claude.exe'), (Join-Path $env:USERPROFILE '.local\bin\agent.py') -Force -ErrorAction SilentlyContinue
        Get-ChildItem "$env:LOCALAPPDATA\MyNotes" -ErrorAction SilentlyContinue | Where-Object { $Other.Split(',') -notcontains $_.Name } | Remove-Item -Recurse -Force
    }
}
