#!/usr/bin/env bash
# The app as it lives on a Linux desktop, without the test driver: opened from the menu, closed, opened
# again, asked to record from outside its window, closed for good. Pictures of the whole screen.
# Ends with 1 when quitting and opening again at once does not give one window.
#   window.sh <file.desktop> <folder> <runtime.json of the recorder>
entry=$1 out=$2 runtime=$3
mkdir -p "$out"
say() { echo "$*" | tee -a "$out/window.txt"; }
shot() { sleep "$2"; import -window root "$out/$1.png"; }
app() { pgrep -xc mynotes-desktop; }
engine() { pgrep -fc 'mynotes serve'; }
windows() { wmctrl -l | grep -c ' MyNotes$'; }
recording() { python3 -c 'import json,sys; print(json.load(open(sys.argv[1])).get("recording"))' "$runtime" 2>/dev/null || echo unknown; }
binary=$(sed -n 's/^Exec=\([^ ]*\).*/\1/p' "$entry" | head -1)

# The app that the test driver leaves behind, if any, is not the one a student opens.
say "left by the walk: $(app) app"; pkill -x mynotes-desktop && sleep 4
desktop-file-validate "$entry" && say "menu entry: valid"
cat "$entry" >> "$out/window.txt"
gio launch "$entry" >/dev/null 2>&1 &
shot 01-from-the-menu 12
say "opened from the menu: $(windows) window, $(app) app"
wmctrl -l >> "$out/window.txt"

for keys in ctrl+alt+shift+r alt+shift+r; do
  wmctrl -a MyNotes; xdotool key "$keys"; shot "02-keys-${keys//+/-}" 6
  say "keys $keys: recording $(recording)"
  [ "$(recording)" = True ] && { ~/.local/bin/mynotes capture stop --json >/dev/null; sleep 12; }
done
"$binary" --action record-dialog >/dev/null 2>&1 &
shot 03-asked-from-outside 6
say "--action record-dialog: recording $(recording), $(app) app"
[ "$(recording)" = True ] && { "$binary" --action record-dialog >/dev/null 2>&1 & sleep 12; say "--action record-dialog again: recording $(recording)"; }
[ "$(recording)" = True ] && { ~/.local/bin/mynotes capture stop --json >/dev/null; sleep 12; }

wmctrl -c MyNotes
shot 04-closed 5
say "window closed: $(windows) window, $(app) app"
say "a place for icons near the clock: $(busctl --user list --no-pager | grep -c StatusNotifierWatcher)"
grep -h "Main window closed" "$HOME/$APP_DATA/logs/mynotes-desktop.log" | tail -1 | tee -a "$out/window.txt"
gio launch "$entry" >/dev/null 2>&1 &
shot 05-opened-again 10
say "opened again: $(windows) window, $(app) app"

pkill -x mynotes-desktop; sleep 6
say "quit: $(app) app, $(engine) engine"

# Quit and opened again at once: the engine of the one before may still be stopping, for seconds when it is busy.
export MYNOTES_DESKTOP_TRAY=0  # Closing the window quits.
"$binary" >/dev/null 2>&1 &
sleep 12
for pause in 0.3 1 3 busy; do
  [ "$pause" = busy ] && pkill -STOP -f 'mynotes serve'
  wmctrl -c MyNotes; sleep "${pause/busy/1}"; closing=$(app)
  "$binary" >/dev/null 2>&1 &
  shot "06-again-$pause" 14
  say "again after $pause: $(windows) window, $(app) app, $(engine) engine ($closing still closing)"
done
pkill -x mynotes-desktop; sleep 6
! grep '^again after' "$out/window.txt" | grep -v ': 1 window, 1 app, 1 engine'
