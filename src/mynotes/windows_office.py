"""LibreOffice for a Windows computer without one: the official package, unpacked in the folder of MyNotes.

Nobody has to be an administrator, nothing is installed in Windows, and uninstalling MyNotes takes it away. Only the
tools of Windows itself read the package. `soffice.com` arrives last: a LibreOffice that has it is whole.
"""
from __future__ import annotations

import ctypes
import os
import shutil
import subprocess
import time
from pathlib import Path

from . import file_lock
from .downloads import Published, Tell, fetch, only_one, tell
from .refusals import Refusal
from .utils import replace_file

# The first address keeps only the newest versions; the second keeps them all, and is slower.
PACKAGE = Published(
    "LibreOffice",
    ("https://download.documentfoundation.org/libreoffice/stable/26.8.3/win/x86_64/LibreOffice_26.8.3_Win_x86-64.msi",
     "https://downloadarchive.documentfoundation.org/libreoffice/old/26.8.3.1/win/x86_64/LibreOffice_26.8.3.1_Win_x86-64.msi"),
    376_311_808, "0e6918c273eabbdbbd800ee0dacbbf130a14c13c2e4cec861b06dd59e015bf94")
UNPACKED = 2_000_000_000  # All its files, and the archive they come from, for as long as it takes to put them in order.
RENDERER = Path("program/soffice.com")
# Half of its size, which turning a document into a PDF never opens: dictionaries, guides, and the menus in every language (.mo).
LEFT_OUT = ("share/extensions/", "help/", "readmes/")
WAIT_SECONDS = 900


def office_directory() -> Path:
    from .onboarding import runtime_home
    return runtime_home() / "office"


def downloaded_renderer() -> str:
    return str(office_directory() / RENDERER)


def _downloads() -> Path:
    from .onboarding import runtime_home
    return runtime_home() / "downloads"


def _lock() -> Path:
    return _downloads() / "office.lock"


# The package is a database of Windows Installer: read here, never run.
def _query(package: Path, sql: str, columns: int, stream: Path | None = None) -> list[list[str]]:
    """The rows of a table; with `stream`, the content of the first row goes to that file."""
    library = ctypes.WinDLL("msi")
    database, view, record = ctypes.c_ulong(), ctypes.c_ulong(), ctypes.c_ulong()

    def done(code: int) -> None:
        if code:
            raise OSError(f"Windows Installer cannot read {package.name}: {code}")

    rows = []
    try:
        done(library.MsiOpenDatabaseW(str(package), None, ctypes.byref(database)))
        done(library.MsiDatabaseOpenViewW(database, sql, ctypes.byref(view)))
        done(library.MsiViewExecute(view, 0))
        while (code := library.MsiViewFetch(view, ctypes.byref(record))) != 259:  # ERROR_NO_MORE_ITEMS
            done(code)
            if stream:
                buffer, size = ctypes.create_string_buffer(1024 * 1024), ctypes.c_ulong()
                with stream.open("wb") as target:
                    while True:
                        size.value = len(buffer)
                        done(library.MsiRecordReadStream(record, 1, buffer, ctypes.byref(size)))
                        if not size.value:
                            return rows
                        target.write(buffer.raw[:size.value])
            row = []
            for column in range(1, columns + 1):
                text, size = ctypes.create_unicode_buffer(1024), ctypes.c_ulong(1024)
                done(library.MsiRecordGetStringW(record, column, text, ctypes.byref(size)))
                row.append(text.value)
            rows.append(row)
            library.MsiCloseHandle(record)
            record.value = 0
        return rows
    finally:
        for handle in (record, view, database):
            library.MsiCloseHandle(handle)


def places(files: list[list[str]], components: dict[str, str], directories: dict[str, list[str]]) -> dict[str, str]:
    """Where each file of the archive goes, from the folder of LibreOffice. Those left out are not here."""
    def named(value: str) -> str:
        return value.split("|")[-1]  # `SHORT~1|the long name`

    def folder(key: str) -> tuple[str, ...]:
        parent, default = directories[key]
        if not parent or parent == key:
            return ()
        own = named(default.split(":")[0])
        return folder(parent) + (() if own == "." else (own,))

    found = {}
    for key, component, name in files:
        where = folder(components[component])
        if ".dll_amd64." in key:
            # The C++ runtime. The installer of LibreOffice puts it in Windows, which may not have it: it works beside the program too.
            found[key] = "program/" + named(name)
        elif where[:1] == ("LibreOffice",):
            path = "/".join((*where[1:], named(name)))
            if not path.startswith(LEFT_OUT) and not path.endswith(".mo"):
                found[key] = path
    return found


def _move(source: Path, target: Path) -> None:
    try:
        os.replace(source, target)
    except PermissionError:  # An antivirus is reading it: in a moment it ends.
        replace_file(source, target)


def unpack(package: Path, office: Path, say: Tell = tell) -> None:
    """`office` changes only when all the new one is ready; what it takes to make it goes away whatever happens."""
    if office.is_dir() and any(office.iterdir()) and not (office / "program").is_dir():
        raise Refusal("DOWNLOAD_PLACE_TAKEN", f"Un altro file occupa il posto di {PACKAGE.name}: sposta «{office}», poi riprova.")
    work = package.with_name("unpacking")  # In the folder of the downloads, which uninstalling takes away.
    shutil.rmtree(work, ignore_errors=True)
    try:
        _unpack(package, work, say)
        if office.exists():
            _move(office, work / "old")  # One that is converting keeps its folder: then nothing changes.
        office.parent.mkdir(parents=True, exist_ok=True)
        _move(work / "office", office)
    finally:
        shutil.rmtree(work, ignore_errors=True)


def _unpack(package: Path, work: Path, say: Tell) -> None:
    from .provider_process import run_windows_job
    flat, archive, office = work / "files", work / "libreoffice.cab", work / "office"
    flat.mkdir(parents=True)
    files = _query(package, "SELECT `File`, `Component_`, `FileName` FROM `File`", 3)
    components = {key: folder for key, folder in _query(package, "SELECT `Component`, `Directory_` FROM `Component`", 2)}
    directories = {row[0]: row[1:] for row in _query(package, "SELECT `Directory`, `Directory_Parent`, `DefaultDir` FROM `Directory`", 3)}
    (cabinet,), = _query(package, "SELECT `Cabinet` FROM `Media`", 1)
    _query(package, f"SELECT `Data` FROM `_Streams` WHERE `Name`='{cabinet.removeprefix('#')}'", 1, archive)
    told = 0.0

    def progress() -> None:
        nonlocal told
        if time.monotonic() - told >= 1:
            told = time.monotonic()
            say("UNPACKING", done=len(os.listdir(flat)), total=len(files))

    expand = Path(os.environ["SystemRoot"]) / "System32/expand.exe"
    result = run_windows_job([str(expand), str(archive), "-F:*", str(flat)], timeout=1800, check_cancelled=progress)
    if result.returncode:
        raise OSError(f"expand.exe ended with {result.returncode}: {(result.stdout or '')[-500:]}")
    archive.unlink()
    where = places(files, components, directories)
    last = next(key for key, path in where.items() if path == RENDERER.as_posix())
    for parent in {(office / path).parent for path in where.values()}:
        parent.mkdir(parents=True, exist_ok=True)
    for key in [*(key for key in where if key != last), last]:
        _move(flat / key, office / where[key])


def _causes(error: BaseException | None):
    for _ in range(10):
        if error is None:
            return
        yield error
        error = error.__cause__ or error.__context__


def _works() -> bool:
    """False: none, or one that does not do its job. A full disk and a slow moment say nothing about LibreOffice."""
    from .office import OfficeError
    from .onboarding import verify_word_renderer
    from .publication import PublicationError
    from .refusals import disk_full
    for last in (False, True):
        try:
            return bool(verify_word_renderer(again=True))
        except (OfficeError, PublicationError, OSError, ValueError) as error:
            causes = list(_causes(error))
            if full := next((cause for cause in causes if disk_full(cause)), None):
                raise full
            # One busy moment is tried again before anything is downloaded.
            if last or not any(isinstance(cause, subprocess.TimeoutExpired) for cause in causes):
                return False
    return False


def install_office(say: Tell = tell) -> dict:
    """A LibreOffice that really makes a page: the one of this computer, or else the one that MyNotes brings."""
    from .office import find_soffice
    package = _downloads() / PACKAGE.urls[0].rsplit("/", 1)[1]

    def ready(downloaded: bool) -> dict:
        for left in (package, package.with_suffix(".download")):
            left.unlink(missing_ok=True)
        shutil.rmtree(package.with_name("unpacking"), ignore_errors=True)
        return {"status": "INSTALLED", "downloaded": downloaded, "executable": find_soffice()}

    with only_one(_lock(), PACKAGE.name):
        say("TRYING")
        if _works():
            return ready(False)
        fetch(PACKAGE, package, room=UNPACKED, say=say)
        # A package that was already here was not asked for its room.
        if shutil.disk_usage(package.parent).free < UNPACKED:
            raise Refusal("DOWNLOAD_NO_ROOM", f"Per scaricare {PACKAGE.name} servono {UNPACKED / 1e9:.1f} GB liberi sul disco: libera spazio, poi riprova.".replace(".0 GB", ",0 GB"))
        try:
            unpack(package, office_directory(), say)
        except (OSError, subprocess.SubprocessError) as error:
            from .refusals import disk_full
            if disk_full(error):
                raise
            raise Refusal("OFFICE_NOT_UNPACKED", "LibreOffice è scaricato, ma non riesco a prepararlo: chiudi gli altri programmi, poi riprova. Non si scarica di nuovo.") from error
        say("TRYING")
        if not _works():
            raise Refusal("OFFICE_NOT_STARTING", "LibreOffice è arrivato, ma su questo computer non si avvia: riavvia Windows, poi riprova. Gli appunti si fanno lo stesso.")
        return ready(True)


def wait_if_coming() -> None:
    """Whoever cannot do without LibreOffice waits for the one that is on its way, and says so. It never starts a download."""
    from .office import find_soffice
    if not file_lock.held(_lock()) or find_soffice():
        return
    tell("WAITING_FOR_OFFICE")
    until = time.monotonic() + WAIT_SECONDS
    while file_lock.held(_lock()) and time.monotonic() < until:
        time.sleep(1)
    tell("PREPARING")
