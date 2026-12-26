#!/bin/bash
# The app of the DMG as it lives in the Dock of a Mac: opened, its window closed, opened again, quit. For a Mac of GitHub: it
# opens a window and closes it. Opening an app that runs already sends it the same event as a click in the Dock.
# Ends with 1 at the first thing that does not go as a student expects.
#   window_mac.sh <file.dmg> <folder>
set -u
out=$2; mkdir -p "$out"
volume=$(hdiutil attach -nobrowse -readonly "$1" | sed -n 's/.*\(\/Volumes\/.*\)/\1/p' | tail -1)
cp -R "$volume/MyNotes.app" "$out/MyNotes.app"; hdiutil detach -quiet "$volume"
app=$out/MyNotes.app
cat > "$out/desk.swift" <<'SWIFT'
import AppKit
let running = NSRunningApplication.runningApplications(withBundleIdentifier: "io.github.gabrizanni.mynotes.desktop").first
switch CommandLine.arguments[1] {
case "quit": _ = running?.terminate()  // What the Dock and the end of the session ask, as Quit does.
case "running": print(running == nil ? 0 : 1)
default:
    let all = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]] ?? []
    print(all.filter { $0[kCGWindowOwnerPID as String] as? pid_t == running?.processIdentifier && $0[kCGWindowLayer as String] as? Int == 0 }.count)
}
SWIFT
xcrun swiftc -o "$out/desk" "$out/desk.swift" || exit 1
close() { osascript -e 'tell application "System Events" to tell (first process whose bundle identifier is "io.github.gabrizanni.mynotes.desktop") to click (first button of window 1 whose subrole is "AXCloseButton")' >/dev/null; }
# expect <what> <windows|running> <how many> <seconds to wait>
expect() {
  local found
  for _ in $(seq "$4"); do found=$("$out/desk" "$2"); [ "$found" = "$3" ] && { echo "$1: yes"; return; }; sleep 1; done
  echo "$1: NO ($2 $found, not $3)"; screencapture -x "$out/failed.png"; tail -20 "$HOME/Library/Logs/io.github.gabrizanni.mynotes.desktop/"*.log 2>/dev/null; exit 1
}
open "$app"; expect "opened, there is a window" windows 1 90
close; expect "closed, the window is away" windows 0 15
sleep 5; expect "MyNotes is still in the Dock" running 1 1
open "$app"; expect "clicked in the Dock, the window is back" windows 1 15
close; expect "closed again" windows 0 15
"$out/desk" quit; expect "quit with its window closed, MyNotes ends" running 0 20
open "$app"; expect "opened from nothing" windows 1 60
"$out/desk" quit; expect "quit with its window open, MyNotes ends" running 0 20
