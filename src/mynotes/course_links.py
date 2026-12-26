"""Connect a supplied course folder with bounded, metadata-only discovery."""
from __future__ import annotations

import os
import unicodedata
from pathlib import Path
from typing import Any

from .configuration import AUDIO_TYPES, ConfigurationError
from .path_links import PathLinkError, resolve_course_directory
from .refusals import no_course, said
from .workspace import Workspace

MATERIAL_TYPES = {'.pdf', '.ppt', '.pptx', '.xlsx'}
NOTE_TYPES = {'.docx', '.txt', '.md', '.ipynb'}
# Sound too, but no converter here is known to read it: a folder of these must not look empty.
OTHER_AUDIO = {'.3g2', '.act', '.ape', '.awb', '.ds2', '.dss', '.dvf', '.m4p', '.mpeg', '.mpg', '.msv', '.ra', '.rm', '.spx', '.vox', '.wv'}
ROLE_NAMES = {
    'transcripts': {'trascrizioni', 'trascrizione', 'transcripts', 'transcript', 'transcriptions'},
    'personal_notes': {'appunti', 'notes', 'note', 'personal notes', 'class notes', 'appunti personali'},
    'recordings': {'registrazioni', 'registrazione', 'recordings', 'recording', 'audio', 'reg'},
}


def _role(name: str) -> str | None:
    value = unicodedata.normalize('NFKD', name).encode('ascii', 'ignore').decode().casefold().replace('_', ' ')
    for suffix in ('.alias', ' alias'):
        if value.endswith(suffix):
            value = value[:-len(suffix)]
    return next((role for role, names in ROLE_NAMES.items() if value.strip() in names), None)


def inspect_course_folder(path: Path, *, max_entries: int = 1000, max_files_per_role: int = 50) -> dict[str, Any]:
    """Inspect the supplied folder and immediate children, never file content."""
    if max_entries < 1 or max_files_per_role < 1:
        raise ValueError('inventory limits must be positive')
    root = resolve_course_directory(path)
    candidates: dict[str, set[str]] = {'personal_notes': set(), 'recordings': set(), 'transcripts': set()}
    files: dict[str, list[str]] = {'materials': [], 'personal_notes': [], 'recordings': [], 'transcripts': []}
    warnings: list[str] = []
    scanned = 0
    truncated = False
    children: list[tuple[Path, str | None]] = []

    def scan(directory: Path, role: str | None, *, first_level: bool = False) -> None:
        nonlocal scanned, truncated
        try:
            with os.scandir(directory) as entries:
                for entry in entries:
                    if scanned >= max_entries:
                        truncated = True
                        return
                    scanned += 1
                    if entry.name.startswith('.') or entry.name.startswith('~$'):
                        continue
                    item = Path(entry.path)
                    named_role = _role(entry.name)
                    if first_level and (entry.is_dir(follow_symlinks=False) or named_role is not None or entry.is_symlink()):
                        # Only explicitly named role links are followed outside
                        # the root; ordinary child directories stay in scope.
                        if entry.is_symlink() and named_role is None:
                            continue
                        try:
                            folder = resolve_course_directory(item)
                        except (PathLinkError, OSError) as error:
                            warnings.append(f'{item.name}: {error}')
                            continue
                        children.append((folder, named_role))
                        if named_role:
                            candidates[named_role].add(str(folder))
                        continue
                    if not entry.is_file(follow_symlinks=False):
                        continue
                    suffix = item.suffix.casefold()
                    # Discovery is metadata-only: these are candidates, not a
                    # certification that arbitrary JSON is a valid transcript.
                    transcript = suffix == '.json' or (suffix == '.txt' and role != 'personal_notes')
                    detected = ('transcripts' if transcript else 'materials' if suffix in MATERIAL_TYPES else 'personal_notes' if suffix in NOTE_TYPES else 'recordings' if suffix in AUDIO_TYPES else None)
                    if detected:
                        files[detected].append(str(item))
                        if detected in candidates:
                            candidates[detected].add(str(directory))
        except OSError as error:
            warnings.append(f'{directory.name}: inventory unavailable ({type(error).__name__}); choose an accessible folder.')

    scan(root, None, first_level=True)
    info = root.stat()
    visited = {(info.st_dev, info.st_ino)}
    for child, named_role in children:
        try:
            info = child.stat()
        except OSError as error:
            warnings.append(f'{child.name}: inventory unavailable ({type(error).__name__}); choose an accessible folder.')
            continue
        identity = (info.st_dev, info.st_ino)
        if identity not in visited and not truncated:
            visited.add(identity)
            scan(child, named_role)
    counts = {role: len(items) for role, items in files.items()}
    return {'resolved_folder': str(root), 'transcript_candidates_unverified': True,
            'files': {role: sorted(items)[:max_files_per_role] for role, items in files.items()},
            'file_counts': counts, 'file_list_truncated': [role for role, count in counts.items() if count > max_files_per_role],
            'role_candidates': {role: sorted(items) for role, items in candidates.items()},
            'entries_scanned': scanned, 'inventory_truncated': truncated, 'warnings': warnings}


def recordings_found(workspace: Workspace, folder: str | None, settings: dict[str, Any], whole: str | None = None) -> dict[str, Any] | None:
    """Whose the recordings of a folder are, as the library will show them: one folder may hold those of several courses,
    or be all of `whole`, but for the files that clearly name another."""
    from .ingestion import recording_files, recording_folders, recording_name_association
    from .recording_library import away, discover
    if not folder or away(workspace, [Path(folder)]):
        return None
    codes = [item['course_code'] or (whole if whole and recording_name_association(Path(item['path']), settings, home=(whole, True))[0] == whole else None)
             for item in discover(workspace, preview=folder, whole=whole)]
    by_course = {code: codes.count(code) for code in sorted({course['code'] for course in settings['courses']} & set(codes))}
    found = {'folder': str(folder), 'total': len(codes), 'by_course': by_course, 'unknown': len(codes) - sum(by_course.values()), **({'whole': True} if whole else {})}
    unread = [path.suffix.casefold() for place in recording_folders(Path(folder), True) for path in recording_files(place)
              if path.suffix.casefold() in OTHER_AUDIO.difference(settings['ingestion']['audio_extensions']) and not path.name.startswith('.') and os.path.isfile(path)]
    if unread:
        types = {suffix: unread.count(suffix) for suffix in sorted(set(unread))}
        some = 'un file audio' if len(unread) == 1 else f'{len(unread)} file audio'
        found.update(unsupported=types, message=f"MyNotes non legge {some} di questa cartella ({', '.join(types)}): "
                     f"{'convertilo' if len(unread) == 1 else 'convertili'} in M4A o MP3.")
    return found


def link_course_folder(workspace: Workspace, code: str, path: Path, *, dry_run: bool = False,
                       notes: Path | None = None, recordings: Path | None = None,
                       notes_file: Path | None = None, handout_file: Path | None = None,
                       publication_mode: str | None = None, recordings_of: str | None = None) -> dict[str, Any]:
    """Pin one notebook and handout; inspect existing source files by metadata only.

    `recordings_of`: 'course' when the student says that all the recordings of the folder are of this course, 'names' when only
    their names tell; left out, nothing changes for the same folder.
    """
    from .note_files import create_notebook, file_path, files_guidance, is_open, NOTE_FORMATS
    code = code.upper()
    if not workspace.is_initialized():
        raise ConfigurationError(no_course(code))
    store = workspace.configuration_store()
    settings = store.load()
    course = next((c for c in settings['courses'] if c['code'] == code), None)
    if course is None:
        raise ConfigurationError(no_course(code))
    if publication_mode is not None and publication_mode not in {'automatic', 'review'}:
        raise ConfigurationError('Publication mode must be automatic or review')
    try:
        inventory = inspect_course_folder(path)
        selected = {'materials': inventory['resolved_folder']}
        if len(inventory['role_candidates']['transcripts']) == 1:
            selected['transcripts'] = inventory['role_candidates']['transcripts'][0]
        ambiguity = {}
        pinned = course['files']['personal_notes']
        from . import course_word_moved
        root = Path(inventory['resolved_folder'])
        before, heard_in = (Path(course['folders'].get(role) or root).resolve() for role in ('materials', 'recordings'))
        # One thing changes in a folder already connected: what is not named stays as it is, and is never a question.
        one_thing = bool(course['folders'].get('materials')) and before == root and any(item is not None for item in (recordings, notes_file, handout_file))
        same_notebook = one_thing and notes is None and notes_file is None
        words = [Path(value) for value in inspect_course_folder(path, max_files_per_role=1000)['files']['personal_notes'] if value.casefold().endswith('.docx')]
        if other := course_word_moved.owner(workspace, settings['courses'], code, root, words):
            raise ConfigurationError(f"COURSE_FOLDER_TAKEN: Questa è la cartella del corso «{other['name']}». Scegli quella di «{course['name']}»: non ho cambiato nulla.")
        chosen = file_path(handout_file, handout=True) if handout_file is not None else None
        if chosen and (other := course_word_moved.word_of_another(workspace, settings['courses'], code, chosen)):
            raise ConfigurationError(f"«{chosen.name}» è già il Word del corso «{other}»: scegline un altro.")
        final, several, course_word = course_word_moved.look(workspace, course, root, words, chosen)
        course_word['open'] = is_open(final)
        if same_notebook and pinned and file_path(pinned) == chosen:
            pinned = ''  # The student's notes become the course Word: they are no longer the notebook.
        if several and not one_thing:
            ambiguity['handout_file'] = [str(item) for item in several]

        def written_by_mynotes(item):
            """The course Word, its copies, the Words of single lessons and all that is in their folder: never the student's notebook."""
            name = item.stem.casefold().replace('-', '_').replace(' ', '_')
            return (item.resolve() == final or item in several or item.name == final.name or f'{code.casefold()}_l' in name
                    or any(tag in name for tag in ('course_notes', 'generated_notes'))
                    or item.parent == final.parent != root and _role(item.parent.name) != 'personal_notes')
        by_folder = {}
        for item in map(Path, inventory['files']['personal_notes']):
            by_folder.setdefault(str(item.parent), []).append(written_by_mynotes(item))
        for role, explicit in [('personal_notes', notes), ('recordings', recordings)]:
            candidates = inventory['role_candidates'][role]
            if role == 'personal_notes':
                candidates = [folder for folder in candidates if not all(by_folder.get(folder, [False]))]
            if explicit is not None:
                selected[role] = str(resolve_course_directory(explicit))
                os.scandir(selected[role]).close()  # One that cannot be opened is said now, not found empty later.
            elif role == 'recordings' and course['folders'].get(role) and (
                    not heard_in.is_relative_to(before) or before == root and heard_in.is_dir()):
                selected[role] = str(heard_in)  # Chosen before. Only one inside the old course folder is looked for in the new one.
            elif role == 'personal_notes' and same_notebook and not pinned:
                pass
            elif role == 'personal_notes' and (notes_file is not None or pinned):
                selected[role] = str(Path(notes_file or pinned).expanduser().resolve().parent)
            elif len(candidates) == 1:
                selected[role] = candidates[0]
            elif len(candidates) > 1:
                ambiguity[role] = candidates
        incomplete = inventory['inventory_truncated'] or 'personal_notes' in inventory['file_list_truncated']
        if notes_file is not None or pinned:
            notebook = file_path(notes_file or pinned)
            if notes_file is None and not notebook.is_file():  # The folder was moved with the notebook in it.
                moved = [Path(value) for value in inventory['files']['personal_notes'] if Path(value).name == notebook.name and Path(value) != final]
                if len(moved) == 1:
                    notebook = moved[0]
                    selected['personal_notes'] = str(notebook.parent)
            if pinned and notes_file is None and not notebook.is_file() and not same_notebook:
                ambiguity['notes_file'] = [str(notebook)]
        elif same_notebook:
            notebook = None
        else:
            note_inventory = inspect_course_folder(Path(selected['personal_notes'])) if notes is not None else inventory
            incomplete = incomplete or note_inventory['inventory_truncated'] or 'personal_notes' in note_inventory['file_list_truncated']
            choices = [Path(value) for value in note_inventory['files']['personal_notes']
                       if Path(value).suffix.casefold() in NOTE_FORMATS and not written_by_mynotes(Path(value))]
            if len(choices) > 1:
                ambiguity['notes_file'] = [str(item) for item in choices]
            notebook = choices[0] if len(choices) == 1 else Path(selected.get('personal_notes', inventory['resolved_folder'])) / 'Appunti personali.docx'
        notebook = notebook and file_path(notebook)
        if notebook == final:
            raise ConfigurationError('Il quaderno personale e il Word del corso devono essere due file diversi: scegline un altro per uno dei due.')
        if not same_notebook and not notebook.exists() and notebook.suffix.casefold() != '.docx' and 'notes_file' not in ambiguity:
            raise ConfigurationError('Non trovo il quaderno scelto. Scegline uno che c’è, oppure un nuovo file Word.')
    except (PathLinkError, OSError) as error:
        raise ConfigurationError(said(error)) from error
    planned_files = {'personal_notes': str(notebook or ''), 'handout': str(final)}
    shared, own = False, recordings_of == 'course'
    if 'recordings' in selected:
        chosen_folder = Path(selected['recordings']).resolve()
        shared = any(item['folders']['recordings'] and Path(item['folders']['recordings']).resolve() == chosen_folder for item in settings['courses'] if item['code'] != code)
        if recordings_of is None:
            own = bool(course['folders']['own_recordings']) and Path(course['folders']['own_recordings']).resolve() == chosen_folder
    heard = recordings_found(workspace, selected.get('recordings'), settings, code if own and not shared else None)
    if heard and shared:
        heard['shared'] = True
    if ambiguity or not one_thing and (incomplete or inventory['warnings']):
        return {'status': 'NEEDS_SELECTION', 'recordings_found': heard, 'course': code, 'saved': False, 'proposed_connections': selected,
                'proposed_files': planned_files, 'course_word': course_word, 'ambiguities': ambiguity, 'inventory': inventory,
                'action': 'Scegli quale file o quale cartella usare. Un quaderno che non c’è più non viene ricreato da solo.'}
    if dry_run:
        return {'status': 'READY', 'recordings_found': heard, 'course': code, 'saved': False, 'connections': selected,
                'note_files': planned_files, 'course_word': course_word, 'inventory': inventory}

    explanation = []
    created = []
    left = []
    from .recording_library import our_folders
    ours = our_folders(workspace)
    def edit(settings):
        current = next((item for item in settings['courses'] if item['code'] == code), None)
        if current is None:
            raise ConfigurationError(no_course(code))
        if current['files'] != course['files']:
            raise ConfigurationError('I file di questo corso sono cambiati in un’altra finestra: riapri il corso e riprova. Non ho cambiato nulla.')
        created.append(not same_notebook and create_notebook(notebook, current))
        current['folders']['materials'] = selected['materials']
        if notebook:
            current['folders']['personal_notes'] = selected.get('personal_notes', str(notebook.parent))
        if 'recordings' in selected:
            previous, current['folders']['recordings'] = current['folders']['recordings'], selected['recordings']
            # Once declared, and then linked to another course too, it stays written: what was already of this course remains so.
            current['folders']['own_recordings'] = selected['recordings'] if own and (not shared or recordings_of is None) else ''
            used = {Path(item['folders']['recordings']).resolve() for item in settings['courses'] if item['folders']['recordings']}
            if previous and Path(previous).resolve() not in ours | used:
                # Nothing leaves when it moved with the course folder, or when the folder around it is linked now.
                if (recordings is not None or os.path.isdir(previous)) and Path(previous).resolve().parent not in used:
                    left.append(previous)
                settings['paths']['recording_dirs'] = [item for item in settings['paths']['recording_dirs'] if Path(item).resolve() != Path(previous).resolve()]
        current['files'] = planned_files
        if publication_mode:
            current['publication']['mode'] = publication_mode
        if notebook and not current['files_explained']:
            explanation.append(files_guidance(current, settings['personal']['interface_language']))
            current['files_explained'] = True
        if 'recordings' in selected and selected['recordings'] not in settings['paths']['recording_dirs']:
            settings['paths']['recording_dirs'].append(selected['recordings'])
        return settings
    saved = store.update(edit)
    course = next(item for item in saved['courses'] if item['code'] == code)
    if recordings_of == 'course' and heard and heard.get('whole'):
        from .lesson_registry import give_course
        give_course(workspace, code, Path(selected['recordings']))
    try:
        course_word_moved.follow(workspace, code, final)
    except (OSError, ValueError, RuntimeError):
        pass  # Something is being written: the next request settles the records.
    action = 'La cartella è collegata: le slide e gli appunti che contiene saranno usati per le lezioni di questo corso.'
    if left:
        action += (f' Le registrazioni in «{Path(left[0]).name}» non sono più nella Raccolta: i file sono rimasti dov’erano, e i testi già trascritti restano. '
                   'Per rivederle ricollega quella cartella.')
    return {'status': 'LINKED', 'recordings_found': heard, 'recordings_detached': left[0] if left else None, 'course': code, 'saved': True, 'connections': selected,
            'course_folders': course['folders'], 'note_files': course['files'], 'course_word': course_word, 'notebook_created': created[0],
            'publication_mode': course['publication']['mode'], 'guidance': explanation[0] if explanation else None,
            'inventory': inventory, 'action': action}
