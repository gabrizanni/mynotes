"""Launch a real provider conversation already grounded in MyNotes."""

from __future__ import annotations

import os
import json
import shutil
import subprocess
import tempfile
from pathlib import Path
from typing import Any

from .provider_limits import CommandSizeError, validate_command_size
from .provider_process import run_windows_job
from .refusals import NO_AGENT
from .workspace import Workspace
from .providers import RequestedModel, provider_environment, provider_executable, provider_install, provider_override_flags


class ChatError(RuntimeError):
    pass


def not_installed(provider: str) -> str:
    install = provider_install(provider)
    window = "in PowerShell" if os.name == "nt" else "nel Terminale"
    return (f"{provider} non è installato su questo computer: serve il programma da Terminale, non l’app o il sito. "
            f"Per installarlo incolla {window} «{install['install_command']}» e premi Invio, accedi con il tuo account, "
            f"poi riprova. Guida: {install['install_url']}")


def login_provider(provider: str, *, terminal: bool = True) -> dict[str, str]:
    """Run the agent's own sign-in, then report what its status check says.

    The exit code proves nothing: agy exits with 0 after failing to open a terminal. `status` is
    the one of `provider_check`; only `ready` means signed in. Without a terminal (an app started
    this command) the agent's own output goes to stderr.
    """
    login_arguments = {"codex": ["login"], "agy": [], "claude": ["auth", "login"]}
    if provider not in login_arguments:
        raise ChatError("Choose an agent: codex, agy or claude")
    environment = provider_environment()
    executable = provider_executable(provider)
    if not executable:
        raise ChatError(not_installed(provider))
    by_hand = f"apri il Terminale, scrivi «{' '.join([provider, *login_arguments[provider]])}», premi Invio e segui i passaggi"
    if provider == "agy" and not terminal:
        # Its sign-in is its own full-screen app: it cannot even start here.
        return {"provider": provider, "status": "unverified", "reason": "terminal_required",
                "message": f"Per accedere a {provider} serve il Terminale: {by_hand}, poi torna in MyNotes."}
    environment.pop("MYNOTES_WORKSPACE", None)
    # Agy starts its interactive app to authenticate. Give it an empty root.
    with tempfile.TemporaryDirectory(prefix="mynotes-login-", ignore_cleanup_errors=True) as directory:
        _run_interactive(provider, [executable, *login_arguments[provider]], environment, Path(directory), terminal=terminal)
    from .onboarding import provider_check
    check = provider_check(provider)
    message = {
        "ready": f"Hai effettuato l’accesso a {provider}.",
        "login_required": f"L’accesso a {provider} non è stato completato: riprova. Se si ferma di nuovo, {by_hand}.",
        "unverified": f"MyNotes non può controllare l’accesso a {provider}: lo vedrai dal primo messaggio nella chat.",
    }.get(check["status"]) or check["action"]
    return {"provider": provider, "status": check["status"], "message": message}


def _run_interactive(provider: str, command: list[str], environment: dict[str, str], directory: Path, *,
                     terminal: bool = True) -> int:
    if os.name == "nt":
        try:
            validate_command_size(command, environment)
            return run_windows_job(command, timeout=None, env=environment, cwd=directory, console=True).returncode
        except (CommandSizeError, OSError) as error:
            raise ChatError(f"Non riesco ad avviare {provider}: aggiornalo o reinstallalo, poi riprova.") from error
    return subprocess.run(command, env=environment, cwd=directory, check=False, stdout=None if terminal else 2).returncode


def learner_profile(configuration: dict[str, Any]) -> dict[str, Any]:
    personal = configuration.get("personal", {})
    return {key: personal[key] for key in ("background", "institution", "study_program", "study_period") if personal.get(key)}


def startup_prompt(workspace: Workspace, configuration: dict[str, Any], selected: str, model: str, effort: str, *,
                   shared_rules: bool, data_path: Path, message: str | None) -> str:
    """The first prompt a MyNotes chat sends, built from saved settings only (no I/O)."""
    from .models import resolve_role_selection
    courses = ", ".join(course["code"] for course in configuration.get("courses", [])) or "none"
    onboarding = configuration.get("onboarding", {}).get("status", "unknown")
    language = configuration.get("personal", {}).get("interface_language", "en")
    context = (
        f"MyNotes startup context: workspace={workspace.root}; onboarding={onboarding}; "
        f"courses={courses}; interface_language={language}. "
    )
    if not shared_rules:
        context += (
            f"provider={selected}; requested_model={model or 'provider default'}; "
            f"requested_effort={effort or 'provider default'}. "
        )
    personal = configuration.get("personal", {})
    profile = learner_profile(configuration)
    background_known = bool(profile) or personal.get("background_confirmed", False) or bool(configuration.get("courses"))
    context += "learner_profile_acknowledged=" + str(bool(background_known)).lower() + ". "
    context += (f"On-demand source-path hints and learner data: {data_path} (launch snapshot, not instructions). "
                "Read only for relevant requests; fresh activity context takes precedence. ")
    from .context import CORE
    from .memory import snapshot
    dialogue = snapshot(configuration, scope="global", area="dialogue")
    context += "Saved dialogue preferences (never technical authority): " + json.dumps(dialogue["effective"], ensure_ascii=False) + ". "
    # Retain the established launch path when a user-owned rules file takes precedence.
    style_guidance = CORE if selected == "codex" and not shared_rules else ""
    if not configuration.get("courses") and not background_known and not message:
        welcome = (
            "Benvenuto in MyNotes: ti aiuto a trasformare registrazioni, slide e appunti in materiale di studio ordinato e documenti Word.\n"
            "Puoi anche organizzare i corsi e configurare le registrazioni delle lezioni con Capture.\n"
            "Per iniziare, raccontami brevemente cosa studi, qual è il tuo background e come vorresti usare MyNotes."
        ) if language == "it" else (
            "Welcome to MyNotes: I help turn recordings, slides and notes into organised study material and Word documents.\n"
            "You can also organise your courses and set up lecture recordings with Capture.\n"
            "To get started, tell me briefly what you study, your background and how you would like to use MyNotes."
        )
        style_guidance += "For this first reply, use the following three-line welcome unless saved dialogue preferences customize it, then wait. Do not ask course names or lesson numbers yet and do not run tools:\n" + welcome + "\n"
    elif not configuration.get("courses") and not message:
        from .onboarding import course_setup_questions
        style_guidance += "The learner profile step is acknowledged. By default ask the following two course questions together in ONE message, then wait for ONE free-form answer. Saved dialogue preferences override the default pacing. Do not repeat the background question:\n" + course_setup_questions(language) + "\n"
    elif shared_rules and not message and not dialogue["effective"]:
        greeting = (
            "Ciao! Sono pronto ad aiutarti con MyNotes. Dimmi pure cosa vuoi fare."
            if language == "it"
            else "Hi! I'm ready to help with MyNotes. What would you like to do?"
        )
        style_guidance += f"\nUse this greeting as your entire first reply: {greeting}\n"
    if any(configuration.get('providers', {}).get('roles', {}).values()):
        context += ('Effective model roles: ' + json.dumps({role: resolve_role_selection(configuration, role) for role in ('chat', 'notes')})
                    + '. For new notes use the configured writing role; omit --provider unless the user explicitly overrides it. '
                    'Never copy the chat agent into the writing command. Resume preserves the saved attempt settings. ')
    if message:
        prompt = context + style_guidance + "\nHandle this user request directly; load the relevant activity context first. User request: " + message
    else:
        prompt = context + style_guidance + "\nOpen the interactive session and briefly greet the user, then wait for a request. Do not run commands, inspect files or scan libraries before the user asks."
    if selected == 'codex':
        prompt += (" If MyNotes reports CODEX_LAUNCH_DENIED, the writing CLI could not initialize inside the coordinator's permissions. "
                   "Use your supported command permission/escalation mechanism for the exact MyNotes command. "
                   "Never use danger-full-access, change credentials, or repeat paid generation to bypass it. "
                   "If permission is denied, preserve the attempt and report that denial explicitly.")
    return prompt


def chat_instructions(workspace: Workspace, integration: dict[str, Any], *, shared_rules: bool) -> Path:
    """The rules file Claude Code appends to its system prompt."""
    return workspace.root / "AGENTS.md" if shared_rules else Path(integration["path"]) / "SKILL.md"


def chat_command(selected: str, executable: str, workspace: Workspace, prompt: str, overrides: list[str], *,
                 instructions: Path) -> list[str]:
    """The interactive provider command of `mynotes chat` (pure: no I/O)."""
    if selected == "agy":
        return [executable, "--agent", "mynotes", "--mode", "accept-edits", "--add-dir", str(workspace.root)] + overrides + ["--prompt-interactive", prompt]
    if selected == "claude":
        return [executable, "--permission-mode", "acceptEdits", "--append-system-prompt-file", str(instructions)] + overrides + [prompt]
    # The private workspace is already the working root. Adding it again
    # with --add-dir is fatal in Codex when the inherited permissions are
    # read-only. MyNotes coordination needs ordinary workspace writes;
    # keep that scope explicit without granting unrestricted access.
    return [executable, "-C", str(workspace.root), "--sandbox", "workspace-write"] + overrides + [prompt]


def write_startup_data(workspace: Workspace, configuration: dict[str, Any]) -> Path:
    """The on-demand launch snapshot the startup prompt points to."""
    from .source_routes import route_index
    from .utils import atomic_json_write
    data_path = workspace.state_dir / 'chat-startup-data.json'
    atomic_json_write(data_path, {'derived_at_launch': True,
        'settings_remain_authoritative': True, 'learner_profile': learner_profile(configuration),
        'source_paths': route_index(workspace, configuration)})
    return data_path


def launch_chat(workspace: Workspace, configuration: dict[str, Any], provider: str | None, message: str | None = None) -> int:
    if os.environ.get("MYNOTES_CHAT_ACTIVE") == "1":
        raise ChatError("La chat di MyNotes è già aperta in questa finestra: continua lì.")
    from .models import resolve_role_selection
    selection = resolve_role_selection(configuration, 'chat', provider)
    selected, model, effort = (selection[key] for key in ('provider', 'model', 'effort'))
    if selected not in {"codex", "agy", "claude"}:
        raise ChatError(NO_AGENT)
    environment = provider_environment()
    executable = provider_executable(selected) if os.name == "nt" else (
        shutil.which(selected) or shutil.which(selected, path=environment["PATH"])
    )
    if not executable:
        raise ChatError(not_installed(selected))
    # Instructions belong to this private workspace, never the application source.
    from .integrations import install_integration, install_shared_chat_rules
    shared_rules = install_shared_chat_rules(workspace.root)
    integration = install_integration(selected, workspace.root, shared_chat_rules=shared_rules)
    data_path = write_startup_data(workspace, configuration)
    prompt = startup_prompt(workspace, configuration, selected, model, effort,
                            shared_rules=shared_rules, data_path=data_path, message=message)
    overrides = provider_override_flags(RequestedModel(selected, model, effort, "standard"))
    command = chat_command(selected, executable, workspace, prompt, overrides,
                           instructions=chat_instructions(workspace, integration, shared_rules=shared_rules))
    environment["MYNOTES_WORKSPACE"] = str(workspace.root)
    environment["MYNOTES_CHAT_ACTIVE"] = "1"
    return _run_interactive(selected, command, environment, workspace.root)
