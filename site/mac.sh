#!/bin/sh
# MyNotes for Mac, installed from the Terminal:   curl -fsSL https://mynotes-student.vercel.app/mac.sh | sh
#
# What it does: downloads the latest MyNotes from its GitHub releases, checks the file against the fingerprint
# published with it, and puts the app in Applications. Run again to update. Courses, recordings and Word files stay.
#
# What you accept: macOS asks nothing about what curl downloads, so Apple checks nothing. MyNotes is not notarized
# by Apple: running this means that you trust who makes it (https://github.com/gabrizanni/mynotes).
set -eu

site=${MYNOTES_SITE:-https://mynotes-student.vercel.app}
releases=https://github.com/gabrizanni/mynotes/releases
italian=
work=
folder=

say() { if [ "$italian" ]; then printf '%s\n' "$1"; else printf '%s\n' "$2"; fi; }
fail() { say "$1" "$2" >&2; exit 1; }

tidy() {
  if [ -n "$work" ]; then
    hdiutil detach "$work/disk" -quiet >/dev/null 2>&1 || true
    rm -rf "$work"
  fi
  if [ -n "$folder" ]; then rm -rf "$folder/.MyNotes-new.app"; fi
}

# Everything is in a function that the last line calls: half a download of this script does nothing.
main() {
  case $(defaults read -g AppleLocale 2>/dev/null || true) in it*) italian=yes ;; esac
  { [ "$(uname)" = Darwin ] && [ "$(uname -m)" = arm64 ]; } || fail "Serve un Mac con Apple Silicon (M1 o successivo)." "You need a Mac with Apple Silicon (M1 or later)."
  [ "$(sw_vers -productVersion | cut -d . -f 1)" -ge 14 ] || fail "Serve macOS 14 o successivo." "You need macOS 14 or later."

  folder=${MYNOTES_INSTALL_DIR:-/Applications}
  if [ ! -w "$folder" ]; then folder=$HOME/Applications; mkdir -p "$folder"; fi
  app=$folder/MyNotes.app
  if pgrep -f "$app/Contents/MacOS/" >/dev/null 2>&1; then
    fail "MyNotes è aperta. Chiudila e incolla di nuovo il comando." "MyNotes is open. Quit it, then paste the command again."
  fi

  trap tidy EXIT
  trap 'exit 1' INT TERM
  work=$(mktemp -d "${TMPDIR:-/tmp}/mynotes.XXXXXX")

  url=$(curl -fsS --retry 3 -o /dev/null -w '%{redirect_url}' "$site/download/mac/") || url=
  case $url in
    "$releases"/download/*-macOS-arm64.dmg) ;;
    *) fail "Non trovo il file per Mac. Controlla la connessione, oppure scaricalo da $releases" "I cannot find the Mac file. Check the connection, or download it from $releases" ;;
  esac
  say "Scarico MyNotes…" "Downloading MyNotes…"
  curl -fL --retry 3 --progress-bar -o "$work/MyNotes.dmg" "$url" || fail "Il download si è interrotto: incolla di nuovo il comando." "The download stopped: paste the command again."
  expected=$(curl -fsSL --retry 3 "$url.sha256" | cut -d ' ' -f 1) || expected=
  actual=$(shasum -a 256 "$work/MyNotes.dmg" | cut -d ' ' -f 1)
  { [ -n "$expected" ] && [ "$expected" = "$actual" ]; } || fail "Il file scaricato non corrisponde a quello pubblicato: mi fermo." "The downloaded file does not match the published one: stopping."

  mkdir "$work/disk"
  hdiutil attach "$work/MyNotes.dmg" -nobrowse -readonly -quiet -mountpoint "$work/disk"
  rm -rf "$folder/.MyNotes-new.app"
  ditto "$work/disk/MyNotes.app" "$folder/.MyNotes-new.app"
  codesign --verify --strict "$folder/.MyNotes-new.app"
  # The old app goes only now that the new one is complete, and comes back if the new one cannot take its place.
  if [ -e "$app" ]; then mv "$app" "$work/old.app"; fi
  if ! mv "$folder/.MyNotes-new.app" "$app"; then
    if [ -e "$work/old.app" ]; then mv "$work/old.app" "$app"; fi
    fail "Non riesco a scrivere in $folder." "I cannot write in $folder."
  fi

  # An earlier try with the downloaded file may have left marked copies that macOS keeps stopping.
  for part in "$HOME/Library/Application Support/MyNotes/tools" "$HOME/Library/Application Support/MyNotes/app"; do
    if [ -d "$part" ]; then /usr/bin/xattr -dr com.apple.quarantine "$part" 2>/dev/null || true; fi
  done

  say "Fatto: MyNotes è in $folder." "Done: MyNotes is in $folder."
  if [ -z "${MYNOTES_INSTALL_NO_OPEN:-}" ]; then open "$app"; fi
}

main "$@"
