"""Minimal first-use defaults and honest, read-only component diagnostics."""
from __future__ import annotations

import copy
import hashlib
import json
import os
import re
import shutil
import subprocess
import tempfile
from pathlib import Path
from typing import Any

from . import refusals
from .office import find_soffice
from .platform_paths import default_runtime_home, documents_home, is_linux
from .provider_process import run_windows_job
from .utils import atomic_json_write, file_sha256
from .workspace import Workspace

def runtime_home() -> Path:
    return Path(os.environ.get("MYNOTES_HOME") or default_runtime_home()).expanduser()  # Empty is not the current folder.


def _managed_registry() -> tuple[dict[str, Any], str | None]:
    """Validate diagnostic container types without repairing user files."""
    path = runtime_home() / "tools.json"
    try:
        data = json.loads(path.read_text())
    except FileNotFoundError:
        return {}, None
    except (OSError, ValueError):
        return {}, "Managed component registry cannot be read as JSON."
    if not isinstance(data, dict):
        return {}, "Managed component registry must be a JSON object."
    if "schema_version" in data and data["schema_version"] != 1:
        return {}, "Managed component registry uses an unsupported schema version."
    for key in ("argmax", "whispercpp", "soffice", "model_cache"):
        if key in data and (not isinstance(data[key], str) or not data[key] or "\x00" in data[key]):
            return {}, f"Managed component registry has an invalid {key} path."
    if "execution_proof" in data and not isinstance(data["execution_proof"], dict):
        return {}, "Managed component execution proof must be a JSON object."
    return data, None


def managed_tools() -> dict[str, Any]:
    return _managed_registry()[0]


def managed_tool(name: str) -> str | None:
    value = managed_tools().get(name)
    return value if isinstance(value, str) and Path(value).is_file() and os.access(value, os.X_OK) else None


def documents_root() -> Path:
    home = os.environ.get("MYNOTES_USER_HOME")
    usual = (Path(home).expanduser() if home else Path.home()) / "Documents/MyNotes"
    # Courses already there keep their company when OneDrive takes Documents later.
    return usual if home or usual.exists() else documents_home() / "MyNotes"


def _prepare_defaults(settings: dict, provider: str | None = None) -> dict:
    completed = settings["onboarding"]["completed_groups"]
    docs = documents_root()
    if "paths" not in completed and not settings["paths"]["recording_dirs"]:
        folder = docs / "Recordings"
        folder.mkdir(parents=True, exist_ok=True)
        settings["paths"]["recording_dirs"] = [str(folder)]
    if provider:
        from .configuration import SUPPORTED_PROVIDERS
        if provider not in SUPPORTED_PROVIDERS:
            raise ValueError(f"Unsupported provider: {provider}")
        settings["providers"]["default"] = provider
        settings["providers"]["configured"].setdefault(provider, {})
    # Preparing a computer is not an answer about the learner. Repair the old
    # automatic completion only on an empty profile with no existing courses.
    personal = settings["personal"]
    known_profile = personal.get("background_confirmed") or any(
        personal.get(key) for key in ("background", "institution", "study_program", "study_period")
    ) or bool(settings["courses"])
    if known_profile and "personal" not in completed:
        completed.append("personal")
    elif not known_profile and "personal" in completed:
        completed.remove("personal")
    for group in ("paths", "style"):
        if group not in completed:
            completed.append(group)
    if settings["providers"]["default"] and "providers" not in completed:
        completed.append("providers")
    remaining = [g for g in ("personal", "courses", "providers") if g not in completed]
    settings["onboarding"].update(status="in_progress" if remaining else "complete", next_group=remaining[0] if remaining else None)
    return settings


def prepare_conversation(workspace: Workspace, provider: str | None = None) -> dict:
    """Set machine defaults atomically, leaving first-course answers pending."""
    workspace.initialize()
    return workspace.configuration_store().update(lambda settings: _prepare_defaults(settings, provider))


def prepare_setup_preferences(workspace: Workspace, provider: str | None) -> dict:
    """Change setup defaults and return a scoped, concurrent-safe undo receipt. No provider: the saved one stays."""
    workspace.initialize()
    before = {}
    def edit(settings):
        before.update({key: copy.deepcopy(settings[key]) for key in ("providers", "paths", "onboarding")})
        return _prepare_defaults(settings, provider)
    written = workspace.configuration_store().update(edit)
    content = (json.dumps(written, ensure_ascii=False, indent=2, sort_keys=True) + "\n").encode("utf-8")
    return {"before": before, "written_sha256": hashlib.sha256(content).hexdigest()}


def restore_setup_preferences(workspace: Workspace, receipt: dict) -> bool:
    """Undo setup defaults only if no later user edit changed the configuration.

    Course data is never backed up or replaced; the receipt contains only the
    provider/path/onboarding fields touched by setup.
    """
    restored = []
    def edit(settings):
        if file_sha256(workspace.configuration_path) == receipt["written_sha256"]:
            for key in ("providers", "paths", "onboarding"):
                settings[key] = copy.deepcopy(receipt["before"][key])
            restored.append(True)
        return settings
    workspace.configuration_store().update(edit)
    return bool(restored)


def course_setup_questions(language: str) -> str:
    if language == "it":
        return (
            "1. Che corso è e cosa ti serve per studiarlo? Raccontami nome e argomento, come sono le lezioni (teoria, esercizi o casi), come sarà l’esame e cosa trovi più difficile.\n"
            "2. Come vorresti gli appunti? Più discorsivi o schematici, sintetici o approfonditi; nessuna immagine, poche essenziali o più figure spiegate? Indica anche la lingua delle lezioni e degli appunti, ed eventuali preferenze su esempi, formule, riepiloghi e domande di ripasso.\n"
            "Puoi rispondere a entrambe in un unico messaggio, come ti viene naturale."
        )
    return (
        "1. What course is this, and what do you need to study it? Tell me its name and subject, whether lessons focus on theory, exercises or cases, the exam format and what you find difficult.\n"
        "2. How would you like your notes? More prose or outlines, concise or detailed; no images, a few essential ones or more explained figures? Include the lecture and notes languages, plus any preferences for examples, formulas, recaps and review questions.\n"
        "You can answer both in one message, in your own words."
    )


def add_first_course(workspace: Workspace, name: str, notes_language: str | None = None, materials: str | None = None, recordings: str | None = None,
                     context_answer: str | None = None, course_settings: dict | None = None, lesson_language: str | None = None) -> dict:
    from .capture_courses import added, course_languages, named, new_code, spoken_language
    from .configuration import ConfigurationError, clean_path, merge_course, normalize_course, normalize_style_profile
    from .path_links import PathLinkError, resolve_course_directory
    patch = copy.deepcopy(course_settings) if course_settings is not None else {}
    allowed = {"kind", "languages", "assessment", "preparation", "difficult_topics", "style", "preferences"}
    if not isinstance(patch, dict) or set(patch) - allowed:
        raise ConfigurationError("Course settings may include kind, languages, assessment, preparation, difficult_topics, style and preferences")
    for field in ("assessment", "preparation"):
        if field in patch and not isinstance(patch[field], str):
            raise ConfigurationError(f"Course {field} must be text")
    if "style" in patch:
        patch["style"] = normalize_style_profile(patch["style"], partial=True)
    if context_answer is not None:
        if not isinstance(context_answer, str) or not context_answer.strip():
            raise ConfigurationError("Course context answer must be non-empty text")
        patch["context"] = context_answer
    normalize_course({"code": "COURSE", "name": name, **patch})
    def apply_answer(course):
        updated = merge_course(course, patch)
        if isinstance(patch.get("languages"), dict) and "lesson" in patch["languages"]:
            updated["transcription"]["language"] = updated["languages"]["lesson"]
        return updated
    try:
        materials = str(resolve_course_directory(Path(clean_path(materials)))) if materials else None
        recordings = str(resolve_course_directory(Path(clean_path(recordings)))) if recordings else None
    except PathLinkError as error:
        from .configuration import ConfigurationError
        raise ConfigurationError(refusals.said(error)) from error
    workspace.initialize()
    selected = []
    def edit(settings):
        if existing := named(settings, name):
            selected.append((existing["code"], False))
            return settings
        settings = _prepare_defaults(settings)
        code = new_code(settings, name)
        root = documents_root() / code
        material_dir = Path(clean_path(materials)) if materials else root / "Materials"
        note_dir = root / "Personal Notes"
        material_dir.mkdir(parents=True, exist_ok=True)
        note_dir.mkdir(parents=True, exist_ok=True)
        (root / "Handouts").mkdir(parents=True, exist_ok=True)
        course = normalize_course({"code": code, "name": name, "languages": course_languages(lesson_language, notes_language),
                                   "folders": {"materials": str(material_dir), "personal_notes": str(note_dir), "handout": str(root / "Handouts")}})
        if lesson_language or notes_language:
            course["transcription"]["language"] = spoken_language(lesson_language)
        course = apply_answer(course)
        if recordings:
            course['folders']['recordings'] = recordings
        tools = managed_tools()
        course["transcription"]["tools"].update({k: tools[k] for k in ("argmax", "model_cache") if isinstance(tools.get(k), str)})
        if is_linux() and isinstance(tools.get("whispercpp"), str):
            course["transcription"]["tools"]["whispercpp"] = tools["whispercpp"]
        settings["courses"].append(course)
        if recordings:
            folder = clean_path(recordings)
            Path(folder).mkdir(parents=True, exist_ok=True)
            if folder not in settings["paths"]["recording_dirs"]:
                settings["paths"]["recording_dirs"].append(folder)
        completed = settings["onboarding"]["completed_groups"]
        if "courses" not in completed:
            completed.append("courses")
        remaining = [g for g in ("personal", "courses", "providers") if g not in completed]
        settings["onboarding"].update(status="in_progress" if remaining else "complete", next_group=remaining[0] if remaining else None)
        selected.append((code, True))
        return settings
    updated = workspace.configuration_store().update(edit)
    code, created = selected[0]
    return added(next(course for course in updated["courses"] if course["code"] == code), created)


def _provider_probe(command: list[str], *, timeout: float, env: dict[str, str]):
    if os.name == "nt":
        return run_windows_job(command, timeout=timeout, env=env)
    return subprocess.run(command, capture_output=True, text=True, timeout=timeout, env=env)


def provider_check(provider: str | None) -> dict:
    if not provider:
        return {"status": "missing", "action": "Scegli l’assistente AI che scrive gli appunti nelle Impostazioni."}
    from .providers import provider_executable, provider_environment, provider_install, provider_update
    install = provider_install(provider)
    executable = provider_executable(provider)
    if not executable:
        return {"status": "missing", "provider": provider, **install,
                "action": f"Installa il programma da Terminale di {provider} (l’app o il sito non bastano), accedi con il tuo account, poi controlla di nuovo."}
    result = {"status": "unverified", "provider": provider, "executable": executable, **install, **provider_update(provider, executable),
              "action": f"Apri {provider} e accedi con il tuo account, poi controlla di nuovo. Il controllo non costa nulla."}
    try:
        version = _provider_probe([executable, "--version"], timeout=10, env=provider_environment())
        if version.returncode:
            return {**result, "status": "incompatible", "action": f"Aggiorna {provider} dal suo sito, poi controlla di nuovo."}
        result["version"] = (version.stdout or version.stderr).strip()[:200]
        # Help probes verify the interfaces actually used by chat/generation.
        # A successful --version alone establishes neither API compatibility nor auth.
        probes = {
            "codex": [(["--help"], ("--sandbox", "--cd")),
                      (["exec", "--help"], ("--output-schema", "--output-last-message", "--json", "--ephemeral", "--sandbox", "--skip-git-repo-check", "--ignore-user-config"))],
            "claude": [(["--help"], ("--print", "--output-format", "--permission-mode", "--no-session-persistence", "--json-schema", "--append-system-prompt-file", "--add-dir",
                                        "--setting-sources", "--strict-mcp-config", "--tools"))],
            "agy": [(["--help"], ("--agent", "--mode", "--add-dir", "--prompt-interactive", "--print", "--output-format", "--json-schema", "--settings"))],
        }
        missing = []
        result["compatibility_verified"] = False
        for arguments, required in probes.get(provider, []):
            help_result = _provider_probe([executable, *arguments], timeout=10, env=provider_environment())
            help_text = help_result.stdout + help_result.stderr
            if help_result.returncode:
                missing.extend(required)
            else:
                for flag in required:
                    present = re.search(re.escape(flag) + r"(?=[\s=,\[<]|$)", help_text)
                    # Claude documents this supported hidden flag in the help
                    # text as a combined spelling, rather than its own row.
                    if provider == "claude" and flag == "--append-system-prompt-file":
                        present = present or re.search(r"--append-system-prompt\[-file\](?=[\s=,\[<]|$)", help_text)
                    if not present:
                        missing.append(flag)
        if missing:
            return {**result, "status": "incompatible", "missing_capabilities": sorted(set(missing)),
                    "action": f"Aggiorna {provider} dal suo sito, poi controlla di nuovo."}
        result["compatibility_verified"] = True
        command = {"codex": ["login", "status"], "claude": ["auth", "status"]}.get(provider)
        if command:
            auth = _provider_probe([executable, *command], timeout=15, env=provider_environment())
            if provider == "claude":
                payload = json.loads(auth.stdout)
                if not isinstance(payload, dict) or type(payload.get("loggedIn")) is not bool:
                    return {**result, "authentication_error": "Agent returned an invalid authentication status.", "action": f"Non riesco a capire se hai fatto l’accesso: apri {provider}, controlla, poi riprova."}
                ready = auth.returncode == 0 and payload.get("loggedIn") is True
            else:
                ready = auth.returncode == 0 and "logged in" in (auth.stdout + auth.stderr).lower()
            result.update(status="ready" if ready else "login_required", action="Tutto pronto." if ready else f"Accedi a {provider} con il tuo account, poi controlla di nuovo.")
    except (OSError, subprocess.TimeoutExpired, ValueError):
        pass
    return result


def agent_check(workspace: Workspace, provider: str | None) -> dict:
    """The agent's state, with its last usable answer: agy cannot say whether it is signed in."""
    from .usage import last_success
    return {**provider_check(provider), "last_success_at": last_success(workspace, provider)}


def _check(ready: bool, action: str, **extra: Any) -> dict:
    return {"status": "ready" if ready else "missing", "action": action, **extra}


def doctor(workspace: Workspace, provider: str | None = None) -> dict:
    """Report readiness without changing settings or sending provider prompts."""
    tools, registry_error = _managed_registry()
    settings, problem = {}, {}
    try:
        workspace.check()
        if workspace.is_initialized() or workspace.configuration_store().history():
            settings = workspace.configuration_store().load()
    except Exception as error:
        problem = refusals.record(error)
    proof = tools.get("execution_proof", {})
    managed_soffice = managed_tool("soffice")
    if os.name == "nt":
        from .asr import default_engines
        from .windows_speech import DEFAULT_MODEL, current_proof
        whisper = default_engines(workspace, {"primary_engine": "whispercpp"}).get("whispercpp")
        asr_executable = whisper.executable if whisper else None
        weights = whisper.model_dir / f"ggml-{DEFAULT_MODEL}.bin" if whisper else None
        model_ready = bool(weights and weights.is_file())
        asr_verified = bool(weights and current_proof(asr_executable, weights))
        asr_action = "Manca il programma che trascrive: installa di nuovo MyNotes. Corsi e lezioni restano."
        if asr_executable:
            asr_action = ("Il programma che trascrive c’è: provalo dalle Impostazioni." if model_ready
                          else "Manca il modello che trascrive: scaricalo dalle Impostazioni.")
        soffice = find_soffice(managed_soffice)
        word_verified = bool(soffice and _current_word_proof(soffice))
        word_action = "LibreOffice c’è: provalo dalle Impostazioni." if soffice else "Manca LibreOffice, che controlla l’impaginazione del Word: scaricalo dalle Impostazioni."
    elif is_linux():
        from .asr import default_engines
        from .windows_speech import DEFAULT_MODEL, current_proof
        whisper = default_engines(workspace, {"primary_engine": "whispercpp"}).get("whispercpp")
        asr_executable = whisper.executable if whisper else None
        weights = whisper.model_dir / f"ggml-{DEFAULT_MODEL}.bin" if whisper else None
        model_ready = bool(weights and weights.is_file())
        asr_verified = bool(weights and current_proof(asr_executable, weights))
        asr_action = "Manca il programma che trascrive: installa whisper-cli, come spiega la guida per Linux."
        if asr_executable:
            asr_action = ("Il programma che trascrive c’è: provalo dalle Impostazioni." if model_ready
                          else "Manca il modello che trascrive: scaricalo dalle Impostazioni.")
        soffice = find_soffice(managed_soffice)
        word_verified = bool(soffice and _current_word_proof(soffice))
        word_action = ("LibreOffice c’è: provalo dalle Impostazioni." if soffice
                       else "Installa LibreOffice Writer dal programma dei pacchetti del computer: serve a controllare l’impaginazione del Word.")
    else:
        asr_executable = managed_tool("argmax") or shutil.which("argmax-cli")
        model_cache = Path(tools.get("model_cache", workspace.root / "local-models"))
        from .asr import _ready_model
        from .configuration import course_template
        model_ready = _ready_model(model_cache / "whisperkit", model_cache / "tokenizers", course_template()["transcription"]["primary_model"]) is not None
        asr_verified = bool(asr_executable and proof.get("transcription") is True
                            and proof.get("model_cache") == str(model_cache)
                            and proof.get("argmax_sha256") == file_sha256(Path(asr_executable)))
        soffice = managed_soffice or shutil.which("soffice")
        word_verified = bool(soffice and proof.get("word") is True and proof.get("soffice_sha256") == file_sha256(Path(soffice)))
        word_action = "Apri le Impostazioni e installa LibreOffice: serve a controllare l’impaginazione del Word."
        asr_action = "Apri le Impostazioni e installa il programma che trascrive: serve per le registrazioni."
    from .models import resolve_role_selection
    checks = {
        "installation": _check(workspace.is_initialized() and not problem, problem.get("message", "Completa la configurazione iniziale di MyNotes."), workspace=str(workspace.root),
                               configuration_error=problem.get("message"), **({"code": problem["code"]} if "code" in problem else {})),
        "agent": agent_check(workspace, resolve_role_selection(settings, 'chat', provider)['provider']),
        "transcription": _check(bool(asr_executable and model_ready and asr_verified), asr_action, executable=asr_executable, model_present=model_ready, execution_verified=asr_verified),
        "word": _check(bool(soffice and word_verified), word_action, executable=soffice, execution_verified=word_verified),
        "capture": {"status": "optional", "action": "Prova il microfono: registra qualche secondo, riascolta e conferma che si sente."},
    }
    if registry_error:
        for component in ("transcription", "word"):
            checks[component].update(status="missing", execution_verified=False, registry_error=registry_error, action="L’elenco dei componenti installati è rovinato: apri le Impostazioni e ripara i componenti. Il file rovinato è conservato.")
    evidence = workspace.state_dir / "capture/audio-readiness.json"
    try:
        record = json.loads(evidence.read_text())
        if not isinstance(record, dict) or not isinstance(record.get("path"), str):
            raise ValueError("La prova del microfono salvata non si legge: ripetila.")
        audio = Path(record["path"])
        from .capture import capture_executable
        binary = capture_executable()
        if record.get("audible_confirmed") is True and record.get("validated") is True and audio.is_file() and record.get("sha256") == file_sha256(audio) and record.get("capture_binary_sha256") == file_sha256(binary):
            checks["capture"] = {"status": "ready", "action": "Il microfono è stato provato e si sente.", "path": str(audio)}
    except (OSError, ValueError, KeyError, TypeError) as error:
        if evidence.exists():
            checks["capture"]["evidence_error"] = refusals.said(error)
    ready = all(checks[k]["status"] == "ready" for k in ("installation", "agent", "transcription", "word"))
    return {"ready": ready, "checks": checks, "capture_optional": True, "managed_registry_error": registry_error}


def confirm_capture_audio(workspace: Workspace, audio: Path, *, audible: bool) -> dict:
    """Store explicit listening acknowledgement only after native audio validation."""
    if not audible:
        raise ValueError("Ascolta la prova del microfono prima di confermare che si sente.")
    audio = audio.expanduser().resolve()
    sessions = workspace.state_dir / "capture/sessions"
    verified_session = False
    for metadata in sessions.glob("*.json"):
        try:
            record = json.loads(metadata.read_text())
            if record.get("isTest") is True and record.get("status") == "COMPLETED" and record.get("outputPath") and Path(record["outputPath"]).resolve() == audio:
                verified_session = True
                break
        except (OSError, ValueError):
            continue
    if not verified_session:
        raise ValueError("Per confermare serve una prova del microfono finita: ripetila dalle Impostazioni.")
    if os.name == "nt" or is_linux():
        from .audio_probe import valid_audio
        audio_is_valid = valid_audio(audio)
    else:
        checked = subprocess.run(["/usr/bin/afinfo", str(audio)], capture_output=True, text=True, timeout=15)
        audio_is_valid = checked.returncode == 0 and audio.is_file() and audio.stat().st_size > 0
    if not audio_is_valid:
        raise ValueError("La prova del microfono non contiene audio: ripetila.")
    from .capture import capture_executable
    binary = capture_executable()
    evidence = {"path": str(audio), "validated": True, "audible_confirmed": True, "sha256": file_sha256(audio), "capture_binary_sha256": file_sha256(binary)}
    atomic_json_write(workspace.state_dir / "capture/audio-readiness.json", evidence)
    return evidence


APP_IDENTIFIER = "io.github.gabrizanni.mynotes.desktop"


def setup_cli(workspace: Workspace, provider: str | None = None) -> int:
    if os.name == "nt" or is_linux():
        raise ValueError("Da qui non posso aprire la preparazione guidata: è nell’app di MyNotes. Nel Terminale scegli l’assistente AI con «mynotes codex», "
                         "«mynotes agy» o «mynotes claude»; «mynotes doctor» dice che cosa manca.")
    settings = prepare_conversation(workspace, provider)
    selected = provider or settings["providers"]["default"]
    native_env = ["--env", f"MYNOTES_PROVIDER={selected}"] if selected else []
    # By identifier: the app of 0.4 is called MyNotes too, and would put its own engine back.
    chosen = os.environ.get("MYNOTES_SETUP_APP")
    app = ["-a", chosen] if chosen else ["-b", APP_IDENTIFIER]
    try:
        subprocess.run(["open", *app, "--env", f"MYNOTES_WORKSPACE={workspace.root}", "--env", f"MYNOTES_HOME={runtime_home()}", *native_env], check=True)
    except subprocess.CalledProcessError as error:
        raise ValueError("Metti MyNotes nella cartella Applicazioni, poi aprilo per completare la preparazione.") from error
    return 0



def _word_proof_path() -> Path:
    return runtime_home() / "checks/word-renderer.json"


def _word_renderer_identity(executable: str) -> dict:
    renderer = Path(executable).resolve()
    worker = renderer.with_name("soffice.bin")
    identity = {"soffice_sha256": file_sha256(renderer)}  # Not where it is: an update of MyNotes moves it.
    if worker.is_file():
        identity["worker_sha256"] = file_sha256(worker)
    return identity


def _current_word_proof(executable: str) -> dict | None:
    try:
        proof = json.loads(_word_proof_path().read_text(encoding="utf-8"))
        signature = _word_renderer_identity(executable)
        if isinstance(proof, dict) and proof.get("word") is True and all(
            proof.get(key) == value for key, value in signature.items()
        ) and proof.get("worker_sha256") == signature.get("worker_sha256"):
            return proof
    except (OSError, ValueError):
        pass
    return None


def verify_word_renderer(*, again: bool = False) -> dict:
    """Exercise the same local DOCX rendering gate used before publication. `again`: whatever it did the last time."""
    from docx import Document
    from .publication import _render_and_validate, append_equation

    executable = find_soffice(managed_tool("soffice"))
    if not executable:
        raise ValueError("Per controllare il Word serve LibreOffice: scaricalo dalle Impostazioni, poi riprova.")
    existing = None if again else _current_word_proof(executable)
    if existing:
        return existing
    signature = _word_renderer_identity(executable)
    with tempfile.TemporaryDirectory(prefix="mynotes-word-check-") as temporary:
        root = Path(temporary)
        document = Document()
        document.add_heading("MyNotes setup test", 0)
        document.add_paragraph("Your local Word renderer is working.")
        append_equation(document, "x^2 + y^2 = z^2")
        document.save(root / "check.docx")
        rendered = _render_and_validate(root / "check.docx", root / "render")
        if _word_renderer_identity(executable) != signature:
            raise ValueError("LibreOffice è stato aggiornato durante il controllo: riprova.")
    proof = {**signature, "word": True, "word_pages": len(rendered["pages"])}
    atomic_json_write(_word_proof_path(), proof)
    return proof


def _verify_linux_components(workspace: Workspace, sample: Path | None) -> dict:
    """Linux setup: whisper.cpp on the bundled public sample, then the Word gate."""
    from .asr import default_engines
    from .windows_speech import DEFAULT_MODEL, current_proof, verify_transcription
    whisper = default_engines(workspace, {"primary_engine": "whispercpp"}).get("whispercpp")
    if not whisper or not find_soffice(managed_tool("soffice")):
        raise ValueError("Mancano dei componenti: installali di nuovo dalle Impostazioni.")
    transcription = current_proof(whisper.executable, whisper.model_dir / f"ggml-{DEFAULT_MODEL}.bin")
    if transcription is None:
        if sample is None:
            raise ValueError("Supply the bundled speech sample to verify local transcription.")
        transcription = verify_transcription(whisper.executable, whisper.model_dir, audio=sample)
    word = verify_word_renderer()
    return {"transcription": True, "word": True, "asr_engine_version": "sha256:" + transcription["identity"]["executable_sha256"],
            "word_pages": word["word_pages"], "test_inputs": "public whisper.cpp speech sample and generated Word; no personal sources"}


def verify_local_components(workspace: Workspace, sample: Path | None = None) -> dict:
    """Run real local ASR and Word conversion on generated public test inputs."""
    if is_linux():
        return _verify_linux_components(workspace, sample)
    from docx import Document
    from .asr import ArgmaxEngine, normalize_audio
    from .publication import _render_and_validate
    tools = managed_tools()
    argmax, soffice = managed_tool("argmax"), managed_tool("soffice")
    if not argmax or not soffice or not tools.get("model_cache"):
        raise ValueError("Mancano dei componenti: installali di nuovo dalle Impostazioni.")
    signature = {"argmax_sha256": file_sha256(Path(argmax)), "soffice_sha256": file_sha256(Path(soffice)), "model_cache": tools["model_cache"]}
    proof = tools.get("execution_proof", {})
    if all(proof.get(k) == v for k, v in signature.items()) and proof.get("transcription") is True and proof.get("word") is True:
        return proof
    check_root = runtime_home() / "checks"
    check_root.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=check_root, prefix="local-smoke-") as temporary:
        root = Path(temporary)
        subprocess.run(["/usr/bin/say", "-o", str(root / "spoken.aiff"), "My Notes records lectures and prepares clear study notes."], check=True, capture_output=True, timeout=30)
        audio = normalize_audio(root / "spoken.aiff", root / "spoken.wav")
        cache = Path(tools["model_cache"])
        engine = ArgmaxEngine(argmax, cache / "whisperkit", cache / "tokenizers")
        result = engine.transcribe(audio, root / "transcript", model="large-v3-v20240930_626MB", language="en", vocabulary=[], prompt="")
        if not result.segments or not any(segment.get("text", "").strip() for segment in result.segments):
            raise ValueError("La prova di trascrizione non ha dato testo: ripara i componenti dalle Impostazioni.")
        document = Document()
        document.add_heading("MyNotes setup test", 0)
        document.add_paragraph("Your local Word renderer is working.")
        document.save(root / "check.docx")
        rendered = _render_and_validate(root / "check.docx", root / "render")
        proof = {**signature, "transcription": True, "word": True, "asr_engine_version": result.version, "word_pages": len(rendered["pages"]), "test_inputs": "system speech and generated Word; no personal sources"}
    tools["execution_proof"] = proof
    atomic_json_write(runtime_home() / "tools.json", tools)
    return proof
