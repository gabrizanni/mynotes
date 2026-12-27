"""The update of a Mac, as the engine does it: `mynotes serve`, asked as the app asks it, finds MyNotes 9.9.9 in a list of
releases on this computer (update_feed.py), downloads its disk image, checks it and opens it. Then the volume must be
mounted. For .github/workflows/update-proof.yml, on a Mac of GitHub: it opens a disk image there.

    uv run python tests/installed_app/update_mac.py <new folder for the evidence>

Ends with an error at the first thing that does not go as it should.
"""
from __future__ import annotations

import hashlib
import json
import os
import plistlib
import queue
import subprocess
import sys
import threading
import time
from pathlib import Path

FEED = Path(__file__).resolve().parent / "update_feed.py"
NAME = "MyNotes-9.9.9-macOS-arm64.dmg"
VOLUME = "MyNotes 9.9.9 proof"
MOUNT = Path("/Volumes") / VOLUME
INSIDE = "MyNotes.txt"
PYTHON = [sys.executable, "-I", "-X", "utf8", "-m", "mynotes"]


def disk_image(folder: Path) -> Path:
    """A small real disk image, in the place of the one of a new MyNotes."""
    content = folder / "content"
    content.mkdir()
    (content / INSIDE).write_text("This disk image stands for the new MyNotes.\n", encoding="utf-8")
    image = folder / NAME
    subprocess.run(["hdiutil", "create", "-quiet", "-volname", VOLUME, "-srcfolder", str(content), "-format", "UDZO", str(image)], check=True)
    return image


def mounted() -> dict[str, list[str]]:
    """The disk images that are open, and where each one is mounted."""
    answer = subprocess.run(["hdiutil", "info", "-plist"], capture_output=True, check=True).stdout
    return {os.path.realpath(image.get("image-path", "")): [part["mount-point"] for part in image.get("system-entities", []) if "mount-point" in part]
            for image in plistlib.loads(answer).get("images", [])}


def sha256(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


class Engine:
    """`mynotes serve --stdio`: one JSON object per line (docs/SERVE.md)."""

    def __init__(self, env: dict[str, str], log: Path) -> None:
        self.process = subprocess.Popen([*PYTHON, "serve", "--stdio"], stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                                        stderr=log.open("w", encoding="utf-8"), env=env, text=True, encoding="utf-8")
        self.lines: queue.Queue = queue.Queue()
        self.told: list[dict] = []
        self.number = 0
        threading.Thread(target=self._read, daemon=True).start()

    def _read(self) -> None:
        for line in self.process.stdout:
            self.lines.put(json.loads(line))
        self.lines.put(None)

    def _next(self) -> dict:
        message = self.lines.get(timeout=180)
        if message is None:
            raise RuntimeError("The engine stopped")
        return message

    def call(self, method: str, params: dict | None = None) -> dict:
        self.number += 1
        request = {"jsonrpc": "2.0", "id": self.number, "method": method, **({"params": params} if params else {})}
        self.process.stdin.write(json.dumps(request) + "\n")
        self.process.stdin.flush()
        while True:
            message = self._next()
            if message.get("id") == self.number:
                if "error" in message:
                    raise RuntimeError(f"{method}: {message['error']}")
                return message["result"]
            self.told.append(message)

    def finished(self, job: str) -> tuple[dict, list[str]]:
        """How a job ended, and the stages it went through."""
        while True:
            of_job = [note for note in self.told if note.get("params", {}).get("jobId") == job]
            for note in of_job:
                if note.get("method") == "job.finished":
                    stages = [note["params"].get("stage") for note in of_job if note.get("method") == "job.progress"]
                    return note["params"], list(dict.fromkeys(stages))
            self.told.append(self._next())

    def stop(self) -> None:
        self.process.stdin.close()
        try:
            self.process.wait(timeout=30)
        except subprocess.TimeoutExpired:
            self.process.kill()


def main() -> None:
    out = Path(sys.argv[1]).resolve()
    out.mkdir(parents=True)
    pictures = 0

    def say(line: str) -> None:
        print(line, flush=True)
        with (out / "walk.txt").open("a", encoding="utf-8") as walk:
            walk.write(f"{line}\n")

    def picture(name: str) -> None:
        nonlocal pictures
        pictures += 1
        subprocess.run(["screencapture", "-x", str(out / f"{pictures:02d}-{name}.png")], check=False, timeout=60)

    def expect(truth: bool, what: str) -> None:
        say(f"{'ok  ' if truth else 'FAIL'} {what}")
        if not truth:
            picture("failed")
            raise SystemExit(f"The proof stops at: {what}")

    image = disk_image(out)
    feed = subprocess.Popen([sys.executable, str(FEED), str(image), NAME, "--log", str(out / "feed.txt")], stdout=subprocess.PIPE, text=True)
    engine = None
    try:
        address = feed.stdout.readline().strip()
        home, workspace = out / "home", out / "workspace"
        env = {**os.environ, "MYNOTES_UPDATE_URL": address, "MYNOTES_HOME": str(home), "MYNOTES_WORKSPACE": str(workspace)}
        subprocess.run([*PYTHON, "init", "--workspace", str(workspace)], env=env, check=True)
        engine = Engine(env, out / "engine.txt")
        hello = engine.call("system.hello", {"protocol": 1})
        say(f"engine {hello.get('version')}, list of releases at {address}")
        downloaded = home / "updates" / NAME

        found = engine.call("update.check")["data"]
        say(f"update.check: {json.dumps(found)}")
        expect(found.get("status") == "NEWER" and found.get("version") == "9.9.9" and found.get("canInstall") is True,
               "9.9.9 is offered, and MyNotes can install it")
        expect(found.get("url") == address.replace("/releases", f"/download/{NAME}"), "its file is the one of this computer's list")
        picture("offered")

        job = engine.call("update.download")["jobId"]
        ended, stages = engine.finished(job)
        say(f"update.download: {json.dumps(ended)}, stages {stages}")
        expect(ended["state"] == "COMPLETED" and ended["result"]["data"]["status"] == "DOWNLOADED", "the download job ends well")
        expect("CHECKING" in stages, "the file is checked")
        expect(downloaded.is_file() and sha256(downloaded) == sha256(image), "the downloaded file is the published one, byte for byte")
        expect(os.path.realpath(downloaded) not in mounted() and not MOUNT.exists(), "nothing is mounted yet")
        picture("downloaded")

        opened = engine.call("update.open")["data"]
        say(f"update.open: {json.dumps(opened)}")
        expect(opened.get("status") == "OPENED", "update.open answers that it opened the file")
        for _ in range(90):
            if str(MOUNT) in mounted().get(os.path.realpath(downloaded), []) and (MOUNT / INSIDE).is_file():
                break
            time.sleep(1)
        expect(str(MOUNT) in mounted().get(os.path.realpath(downloaded), []) and (MOUNT / INSIDE).is_file(),
               f"the downloaded disk image is mounted at {MOUNT}")
        time.sleep(5)
        picture("mounted")
        # Only told: whether macOS also shows a window of the volume.
        try:
            windows = subprocess.run(["osascript", "-e", 'tell application "Finder" to get name of every window'],
                                     capture_output=True, text=True, timeout=30)
            say(f"windows of the Finder: {windows.stdout.strip() or windows.stderr.strip() or 'none'}")
        except subprocess.TimeoutExpired:
            say("windows of the Finder: macOS did not let them be read")
    finally:
        if engine:
            engine.stop()
        feed.terminate()
        if MOUNT.exists():
            subprocess.run(["hdiutil", "detach", "-quiet", str(MOUNT)], check=False)


if __name__ == "__main__":
    main()
