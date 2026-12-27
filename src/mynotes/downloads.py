"""Bring a published file to this computer: it goes on from where it stopped, and it is checked before anyone uses it."""
from __future__ import annotations

import http.client
import json
import shutil
import sys
import time
from collections.abc import Callable, Iterator
from contextlib import contextmanager
from dataclasses import dataclass
from pathlib import Path
from urllib.request import Request, urlopen

from . import file_lock
from .refusals import Refusal
from .utils import file_sha256, replace_file

ROUNDS = 3
SILENCE_SECONDS = 60
PAUSE_SECONDS = 3.0
Tell = Callable[..., None]


@dataclass(frozen=True)
class Published:
    """One file with a fixed version. `urls` are tried in order: each gives the same bytes."""
    name: str  # In a sentence for the student.
    urls: tuple[str, ...]
    size: int
    sha256: str


class _Lost(Exception):
    """This address did not answer, stopped halfway or gave something else: the next one may do better."""


def tell(stage: str, **detail) -> None:
    """A line of progress: `mynotes serve` passes it to the app (serve_jobs.py)."""
    print(json.dumps({"stage": stage, **detail}, ensure_ascii=False), file=sys.stderr, flush=True)


@contextmanager
def only_one(lock: Path, name: str) -> Iterator[None]:
    lock.parent.mkdir(parents=True, exist_ok=True)
    with lock.open("a+b") as lease:
        try:
            file_lock.flock(lease, file_lock.LOCK_EX | file_lock.LOCK_NB)
        except BlockingIOError as error:
            raise Refusal("DOWNLOAD_RUNNING", f"Sto già scaricando {name}: aspetta che finisca.") from error
        yield


def _receive(url: str, item: Published, part: Path, say: Tell) -> None:
    done = part.stat().st_size if part.is_file() else 0
    headers = {"User-Agent": "MyNotes", **({"Range": f"bytes={done}-"} if done else {})}
    try:
        source = urlopen(Request(url, headers=headers), timeout=SILENCE_SECONDS)
    except (OSError, http.client.HTTPException) as error:
        raise _Lost(str(error)) from error
    with source:
        if source.status == 206 and done and source.headers.get("Content-Range") == f"bytes {done}-{item.size - 1}/{item.size}":
            mode = "ab"
        # The page where a hotel or a university asks to sign in answers 200 too: it must not take the place of what came before.
        elif source.status == 200 and source.headers.get("Content-Length", "" if done else str(item.size)) == str(item.size):
            done, mode = 0, "wb"
        else:
            raise _Lost(f"unexpected answer {source.status}")
        told = 0.0
        with part.open(mode) as target:
            while True:
                try:
                    chunk = source.read(1024 * 1024)
                except (OSError, http.client.HTTPException) as error:
                    raise _Lost(str(error)) from error
                if not chunk:
                    break
                done += len(chunk)
                if done > item.size:
                    raise _Lost("more than expected")
                target.write(chunk)
                if time.monotonic() - told >= 1:
                    told = time.monotonic()
                    say("DOWNLOADING", done=done, total=item.size)


def fetch(item: Published, target: Path, *, room: int = 0, say: Tell = tell) -> Path:
    """`target`, whole and with the expected content. An interruption leaves what had come, and the next call goes on from there.

    `room`: the bytes needed on the disk beside the file itself, to use it.
    """
    if target.is_file() and target.stat().st_size == item.size and file_sha256(target) == item.sha256:
        return target
    target.parent.mkdir(parents=True, exist_ok=True)
    part = target.with_suffix(".download")
    if part.is_symlink() or (part.exists() and not part.is_file()):
        raise Refusal("DOWNLOAD_PLACE_TAKEN", f"Un altro file occupa il posto di {item.name}: sposta «{part}», poi riprova.")
    if part.is_file() and part.stat().st_size > item.size:
        part.unlink()
    here = part.stat().st_size if part.is_file() else 0
    if shutil.disk_usage(target.parent).free < item.size - here + room:
        needed = f"{(item.size + room) / 1e9 + 0.05:.1f}".replace(".", ",")
        raise Refusal("DOWNLOAD_NO_ROOM", f"Per scaricare {item.name} servono {needed} GB liberi sul disco: libera spazio, poi riprova.")
    say("DOWNLOADING", done=here, total=item.size)
    lost: _Lost | None = None
    for number in range(ROUNDS * len(item.urls)):
        if part.is_file() and part.stat().st_size == item.size:
            break
        if number and number % len(item.urls) == 0:
            time.sleep(PAUSE_SECONDS)
        try:
            _receive(item.urls[number % len(item.urls)], item, part, say)
        except _Lost as error:
            lost = error
    if not part.is_file() or part.stat().st_size != item.size:
        raise Refusal("DOWNLOAD_STOPPED", f"Il download di {item.name} si è interrotto: controlla la connessione, poi riprova. Riparte da dove era arrivato.") from lost
    say("CHECKING")
    if file_sha256(part) != item.sha256:
        part.unlink()
        raise Refusal("DOWNLOAD_DAMAGED", f"Il download di {item.name} è rovinato e l’ho tolto: riprova.")
    replace_file(part, target)
    return target
