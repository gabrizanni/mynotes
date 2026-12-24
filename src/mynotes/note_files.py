"""Stable course notebook and handout paths, independent of generated drafts."""
from __future__ import annotations

import os
from pathlib import Path
import re
from zipfile import BadZipFile, ZipFile

from .configuration import ConfigurationError, clean_path
from .utils import give_name, temporary_beside

NOTE_FORMATS = {'.docx', '.txt', '.md'}


def handout_path(course, workspace):
    explicit = course.get('files', {}).get('handout')
    if explicit:
        return Path(explicit)
    folder = course['folders'].get('handout')
    return (Path(folder) if folder else workspace.runs_dir / 'handouts') / f"{course['code']}_COURSE_NOTES.docx"


VOLUMES = Path('/Volumes')


def missing_disk(target):
    """What to tell the student when the disk or the cloud that holds this file is not there; None when it is."""
    target, clouds = Path(target), Path.home() / 'Library/CloudStorage'
    if target.is_relative_to(clouds) and target != clouds:
        root = clouds / target.relative_to(clouds).parts[0]
        name = root.name.split('-')[0].replace('GoogleDrive', 'Google Drive')
        return None if root.is_dir() else f'La cartella di {name} non è disponibile: apri {name} e accedi.'
    for base, depth in ((VOLUMES, 1), (Path('/run/media'), 2), (Path('/media'), 2), (Path('/mnt'), 1)):
        if target.is_relative_to(base) and len(target.relative_to(base).parts) > depth:
            root = base.joinpath(*target.relative_to(base).parts[:depth])
            # macOS can leave an empty folder with the name of a disk that is gone.
            there = root.is_dir() and (base != VOLUMES or os.path.ismount(root.resolve()))
            return None if there else f'Il disco «{root.name}» non è collegato.'
    if target.drive and not Path(target.anchor).exists():
        return f'Il disco {target.drive} non è collegato.'
    return None


def missing_place(target):
    """`missing_disk`, and the first folder of a path that is gone.

    A Word on a disk that is not connected has not disappeared, and creating its folders
    would leave two different files once the disk, or the cloud, is back. Of a link, the file it leads to counts.
    """
    target = Path(target).resolve() if Path(target).is_symlink() else Path(target)
    if absent := missing_disk(target):
        return absent
    home = Path.home()
    # The first folder tells: ~/OneDrive, ~/Dropbox, ~/Corsi. A course folder below it can be created again.
    root = home / target.relative_to(home).parts[0] if target.is_relative_to(home) and target != home else Path(*target.parts[:2])
    return None if root == target or root.is_dir() else (
        f'La cartella «{root.name}» non c’è: se è di un disco o di un cloud, ricollegalo; se l’hai eliminata, creala di nuovo.')


def main_part(archive):
    """Where the text is inside a Word file. Word online calls it document2.xml. None: it is not a Word."""
    return next((name for name in archive.namelist() if re.fullmatch(r'word/document\d*\.xml', name)), None)


def opens_as_word(path):
    """False for a file that Word would refuse: cut by a broken sync, empty, something else, or locked by a password."""
    try:
        with ZipFile(path) as parts:
            return main_part(parts) is not None
    except BadZipFile:
        return False


def is_open(path):
    """True while Word or LibreOffice has this document open: each leaves a small file beside it, and removes it on closing.

    Only a word to the student, never a reason to stop: after a crash that file can stay, and a cloud may not show it.
    """
    path = Path(os.path.realpath(path))
    # Word writes its "~$" over the first letters of a long name: "Statistica.docx" has "~$atistica.docx".
    cut = min(2, max(0, len(path.stem) - 6))
    return os.path.isfile(path) and any(os.path.exists(path.with_name(name)) for name in (
        f'~${path.name}', f'~${path.name[cut:]}', f'.~lock.{path.name}#'))


def missing_course_place(workspace, code):
    course = next((course for course in workspace.configuration_store().load()['courses'] if course['code'] == code), None)
    return course and missing_place(handout_path(course, workspace))


def file_path(value, *, handout=False):
    path = Path(clean_path(str(value))).resolve()
    allowed = {'.docx'} if handout else NOTE_FORMATS
    if path.suffix.casefold() not in allowed or path.is_dir():
        raise ConfigurationError('Il Word del corso deve essere un file .docx: se è un .doc o un .pages, aprilo e salvalo come .docx.' if handout
                                 else 'I tuoi appunti possono essere un file .docx, .txt o .md.')
    return path


def create_notebook(path, course):
    """Create only a new Word; an existing user notebook is never rewritten."""
    if path.exists():
        return False
    if path.suffix.casefold() != '.docx':
        raise ConfigurationError('A new personal notebook must be a .docx file; select an existing text file instead.')
    path.parent.mkdir(parents=True, exist_ok=True)
    from docx import Document
    document = Document()
    document.add_heading(course['name'], level=1)
    document.add_heading('Lezione 1', level=2)
    document.add_paragraph('')
    temporary = temporary_beside(path)
    try:
        document.save(temporary)
        try:
            give_name(temporary, path)  # Exclusive creation: never replace a concurrent user's file.
        except FileExistsError:
            return False
    finally:
        temporary.unlink(missing_ok=True)
    return True


def files_guidance(course, language):
    notes, handout = (course['files'][key] for key in ('personal_notes', 'handout'))
    automatic = course['publication']['mode'] == 'automatic'
    if language == 'it':
        action = 'Aggiornerò' if automatic else 'Dopo la tua approvazione aggiornerò'
        return (f'Scrivi i tuoi appunti in {notes}, separandoli con titoli come «Lezione 1», «Lezione 2». '
                'Puoi aggiungere «NOTA AI: chiarisci questo passaggio» per richiamare l’attenzione durante l’elaborazione. '
                f'{action} {handout} salvando un backup; puoi cambiare entrambi i nomi o chiedermi di annullare l’ultimo aggiornamento.')
    action = 'I will update' if automatic else 'After your approval, I will update'
    return (f'Write your notes in {notes}, using headings such as “Lesson 1”, “Lesson 2”. '
            'Add “NOTA AI: clarify this step” to highlight a point during preparation. '
            f'{action} {handout}, saving a backup; you can change either filename or ask me to undo the last update.')
