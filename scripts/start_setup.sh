#!/bin/sh
# First start, or update, on a Mac and on Linux: get the private Python with the bundled uv, then run
# setup_runtime.py with it. The computer needs no Python, Homebrew or developer tools.
# The app runs this file and reads one JSON object per line, as setup_runtime.py prints them.
set -eu
root=$(cd "$(dirname "$0")/.." && pwd -P)
case $(uname) in
  Darwin) mac=yes; home=${MYNOTES_HOME:-$HOME/Library/Application Support/MyNotes} ;;
  *) mac=; home=${MYNOTES_HOME:-$HOME/.local/share/mynotes} ;;
esac

stop() { # code, message
  printf '{"stage":"failed","message":"Setup paused; retry after resolving the problem.","error":"%s","code":"%s"}\n' "$2" "$1"
  exit 2
}
# Opened from the downloaded disk image, or from the read-only copy that macOS makes of it: what is installed from
# there stops when the disk is ejected, and macOS blocks its programs.
if [ "$mac" ]; then
  case $root in
    */AppTranslocation/*) stop FROM_DISK_IMAGE "MyNotes is not in the Applications folder." ;;
    /Volumes/*) [ -w "$root" ] || stop FROM_DISK_IMAGE "MyNotes is not in the Applications folder." ;;
  esac
fi
if [ "$mac" ]; then
  value_of() { /usr/bin/plutil -extract "$1" raw -o - "$root/$2" 2>/dev/null || true; }
  hash_of() { /usr/bin/shasum -a 256 "$1" 2>/dev/null | cut -d ' ' -f 1; }
else # The package writes one key on each line.
  value_of() { sed -n 's|^ *"'"${1#files.}"'": *"\([^"]*\)".*|\1|p' "$root/$2" 2>/dev/null | head -n 1; }
  hash_of() { sha256sum "$1" 2>/dev/null | cut -d ' ' -f 1; }
fi

printf '{"stage":"installation","message":"Checking the package"}\n'
# uv runs before setup_runtime.py can check the package, so it is checked here.
expected=$(value_of 'files.bin/uv' release-manifest.json)
actual=$(hash_of "$root/bin/uv")
if [ -z "$expected" ] || [ "$expected" != "$actual" ]; then stop DAMAGED "The package is incomplete or damaged."; fi
version=$(value_of python_version setup-components.json)
[ -n "$version" ] || stop DAMAGED "The package does not say which Python it needs."

# The speech model and the Word renderer need about 5 GB the first time, an update much less.
needed=5000000
if [ -d "$home/tools/whisperkit-model" ] && [ -d "$home/tools/libreoffice" ]; then needed=1000000; fi
if [ -z "$mac" ] && [ -d "$home/speech-models" ]; then
  if [ -d "$home/tools/libreoffice" ] || command -v soffice >/dev/null || command -v libreoffice >/dev/null; then needed=1000000; fi
fi
mkdir -p "$home/app" 2>/dev/null && [ -w "$home" ] && [ -w "$home/app" ] || stop NO_PERMISSION "The MyNotes folder cannot be written."
# After an interruption, what is already here does not have to fit again.
got=$( (du -sk "$home/tools" "$home/downloads" "$home/speech-models" 2>/dev/null || true) | awk '{ sum += $1 } END { print sum + 0 }')
if [ $((needed - got)) -gt 1000000 ]; then needed=$((needed - got)); else needed=1000000; fi
free=$(df -Pk "$home" | awk 'NR == 2 { print $4 }')
[ "$free" -ge "$needed" ] || stop DISK_FULL "Not enough free space."

export UV_PYTHON_INSTALL_DIR="$home/app/python" UV_CACHE_DIR="$home/cache/uv"
python=$("$root/bin/uv" python find --managed-python "$version" 2>/dev/null) || python=
if [ -z "$python" ]; then
  printf '{"stage":"installation","message":"Downloading the private Python","component":"python","phase":"download"}\n'
  if ! why=$("$root/bin/uv" python install --no-bin "$version" 2>&1); then
    printf '%s\n' "$why" >&2
    case $why in
      *"No space left"*) stop DISK_FULL "Not enough free space for Python." ;;
      *"Permission denied"*) stop NO_PERMISSION "Python cannot be written in the MyNotes folder." ;;
      *) stop OFFLINE "Python could not be downloaded." ;;
    esac
  fi
  python=$("$root/bin/uv" python find --managed-python "$version") || stop OTHER "Python was installed but cannot be found."
fi
exec "$python" -I "$root/scripts/setup_runtime.py" --release-root "$root" "$@"
