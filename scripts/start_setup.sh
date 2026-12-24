#!/bin/sh
# First start, or update, on a Mac: get the private Python with the bundled uv, then run
# setup_runtime.py with it. The computer needs no Python, Homebrew or developer tools.
# The app runs this file and reads one JSON object per line, as setup_runtime.py prints them.
set -eu
root=$(cd "$(dirname "$0")/.." && pwd -P)
home=${MYNOTES_HOME:-$HOME/Library/Application Support/MyNotes}

stop() { # code, message
  printf '{"stage":"failed","message":"Setup paused; retry after resolving the problem.","error":"%s","code":"%s"}\n' "$2" "$1"
  exit 2
}
from_json() { /usr/bin/plutil -extract "$1" raw -o - "$root/$2" 2>/dev/null || true; }

printf '{"stage":"installation","message":"Checking the package"}\n'
# uv runs before setup_runtime.py can check the package, so it is checked here.
expected=$(from_json 'files.bin/uv' release-manifest.json)
actual=$(/usr/bin/shasum -a 256 "$root/bin/uv" 2>/dev/null | cut -d ' ' -f 1)
if [ -z "$expected" ] || [ "$expected" != "$actual" ]; then stop DAMAGED "The package is incomplete or damaged."; fi
version=$(from_json python_version setup-components.json)
[ -n "$version" ] || stop DAMAGED "The package does not say which Python it needs."

# The speech model and the Word renderer need about 5 GB the first time, an update much less.
needed=5000000
if [ -d "$home/tools/whisperkit-model" ] && [ -d "$home/tools/libreoffice" ]; then needed=1000000; fi
mkdir -p "$home" 2>/dev/null || stop NO_PERMISSION "The MyNotes folder cannot be created."
free=$(df -Pk "$home" | awk 'NR == 2 { print $4 }')
[ "$free" -ge "$needed" ] || stop DISK_FULL "Not enough free space."

export UV_PYTHON_INSTALL_DIR="$home/app/python" UV_CACHE_DIR="$home/cache/uv"
python=$("$root/bin/uv" python find --managed-python "$version" 2>/dev/null) || python=
if [ -z "$python" ]; then
  printf '{"stage":"installation","message":"Downloading the private Python","component":"python","phase":"download"}\n'
  "$root/bin/uv" python install --no-bin "$version" >&2 || stop OFFLINE "Python could not be downloaded."
  python=$("$root/bin/uv" python find --managed-python "$version") || stop OTHER "Python was installed but cannot be found."
fi
exec "$python" -I "$root/scripts/setup_runtime.py" --release-root "$root" "$@"
