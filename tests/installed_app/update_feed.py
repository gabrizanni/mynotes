"""A list of releases as GitHub gives it, served on this computer: it offers one file as MyNotes 9.9.9, with its real size
and checksum. MyNotes reads it because MYNOTES_UPDATE_URL names it. For the proof of the update
(.github/workflows/update-proof.yml).

    python update_feed.py <file> <asset name> --log <file> [--seconds N]

The first line it prints is the address to give MyNotes. Each request is a line of the log.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

VERSION = "9.9.9"
PIECE = 1024 * 1024


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("file", type=Path)
    parser.add_argument("name")
    parser.add_argument("--log", type=Path, required=True)
    parser.add_argument("--seconds", type=float, default=0.0, help="how long the download takes, so that its progress is seen")
    arguments = parser.parse_args()

    size = arguments.file.stat().st_size
    digest = hashlib.sha256()
    with arguments.file.open("rb") as source:
        while piece := source.read(PIECE):
            digest.update(piece)
    path = f"/download/{arguments.name}"

    def note(line: str) -> None:
        with arguments.log.open("a", encoding="utf-8") as log:
            log.write(f"{time.strftime('%H:%M:%S')} {line}\n")

    class Releases(BaseHTTPRequestHandler):
        def do_GET(self) -> None:
            note(f"GET {self.path} as {self.headers.get('User-Agent')!r}, range {self.headers.get('Range')!r}")
            if self.path == "/releases":
                address = f"http://127.0.0.1:{self.server.server_port}{path}"
                asset = {"name": arguments.name, "size": size, "digest": f"sha256:{digest.hexdigest()}", "browser_download_url": address}
                body = json.dumps([{"tag_name": f"v{VERSION}", "draft": False, "assets": [asset]}]).encode()
                self.answer("application/json", len(body))
                self.wfile.write(body)
            elif self.path == path:
                self.answer("application/octet-stream", size)
                pause = arguments.seconds / (size // PIECE + 1)
                with arguments.file.open("rb") as source:
                    while piece := source.read(PIECE):
                        self.wfile.write(piece)
                        time.sleep(pause)
                note(f"sent {size} bytes of {arguments.name}")
            else:
                self.send_error(404)

        def answer(self, kind: str, length: int) -> None:
            self.send_response(200)
            self.send_header("Content-Type", kind)
            self.send_header("Content-Length", str(length))
            self.end_headers()

        def log_message(self, *_arguments) -> None:
            pass

    server = ThreadingHTTPServer(("127.0.0.1", 0), Releases)
    print(f"http://127.0.0.1:{server.server_port}/releases", flush=True)
    server.serve_forever()


if __name__ == "__main__":
    main()
