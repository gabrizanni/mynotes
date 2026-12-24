"""Why a notes job stopped, in words a student can act on, and what continuing costs.

The apps show `message` and offer `next`: they never work either out from a
status, an exception or a file. The codes are listed in docs/SERVE.md.
"""
from __future__ import annotations

import errno
import json
from pathlib import Path

from . import batch
from .providers import (ProviderAnswerError, ProviderAuthenticationError, ProviderCancelledError, ProviderError, ProviderQuotaError, ProviderRequest,
                        ProviderSuspendedError, ProviderTimeoutError, ProviderTransportError, ProviderUnavailableError, RequestedModel)
from .publication import PublicationError
from .workflow import NewGenerationNeeded, WorkflowError

CAUSES = {
    'quota_exhausted': 'La quota dell’agente è finita.',
    'sign_in_needed': 'L’agente non è collegato al tuo account: accedi dalle Impostazioni.',
    'offline': 'L’agente non era raggiungibile: controlla la connessione.',
    'computer_slept': 'Il computer è andato in stop mentre l’agente scriveva.',
    'agent_unavailable': 'L’agente non è installato, oppure non offre più il modello scelto: controlla le Impostazioni.',
    'agent_timeout': 'L’agente non ha risposto in tempo.',
    'agent_error': 'L’agente si è fermato con un errore.',
    'interrupted': 'Il lavoro è stato interrotto.',
    'no_answer': 'L’agente aveva iniziato a scrivere, ma non ha consegnato gli appunti.',
    'no_lesson_in_answer': 'L’agente ha risposto, ma senza una lezione da mettere nel Word.',
    'files_changed': 'I file della lezione sono cambiati dopo la scrittura, e la risposta salvata non corrisponde più.',
    'word_failed': 'Gli appunti sono scritti, ma non è stato possibile creare o aggiornare il Word.',
    'course_word_missing': 'Non trovo più il Word del corso: rimetti il file dov’era.',
    'disk_full': 'Lo spazio sul disco è finito: libera spazio.',
    'already_running': 'Questi appunti sono già in lavorazione in un’altra finestra: aspetta che finiscano.',
    'stopped': 'Il lavoro si è fermato per un errore imprevisto.',
}
KINDS = ((ProviderAnswerError, 'no_lesson_in_answer'), (ProviderQuotaError, 'quota_exhausted'), (ProviderAuthenticationError, 'sign_in_needed'), (ProviderSuspendedError, 'computer_slept'),
         (ProviderTransportError, 'offline'), (ProviderUnavailableError, 'agent_unavailable'), (ProviderTimeoutError, 'agent_timeout'),
         ((ProviderCancelledError, KeyboardInterrupt), 'interrupted'), (ProviderError, 'agent_error'),
         (NewGenerationNeeded, 'no_answer'), (PublicationError, 'word_failed'))


ACTIVE = {'GENERATING', 'BUILDING_WORD', 'UPDATING_WORD', 'LOCAL_WORD_RETRY', 'RECOVERING_LOCALLY'}
# The saved answer gives no lesson, whatever is done with it again.
UNUSABLE = {'no_answer', 'no_lesson_in_answer', 'files_changed'}


def cause(error: BaseException) -> str:
    """The stable code of an error. What it was caused by counts: a full disk is a full disk at every step."""
    chain = [error]
    while (chain[-1].__cause__ or chain[-1].__context__) and len(chain) < 10:
        chain.append(chain[-1].__cause__ or chain[-1].__context__)
    if any(isinstance(link, OSError) and link.errno in {errno.ENOSPC, errno.EDQUOT} for link in chain):
        return 'disk_full'
    if any(isinstance(link, BlockingIOError) for link in chain):
        return 'already_running'
    return getattr(error, 'code', None) or next((code for kinds, code in KINDS if isinstance(error, kinds)), 'stopped')


def answer_saved(root: Path) -> bool:
    """True when the notes of this job were already returned and paid for: finishing it asks the agent nothing."""
    from .batch_recovery import saved_answer
    from .note_repair import has_text
    checkpoints = root / 'generation-checkpoints'
    if any(checkpoints.glob('*/returned-writing-*.json')) or any(checkpoints.glob('*/complete.json')):
        return True
    for directory in checkpoints.glob('*'):
        for record in batch._attempts(directory, 'writing'):
            try:
                request = ProviderRequest('', {}, {}, RequestedModel(**record['requested']))
                if has_text((saved_answer(record, request) or {}).get('lessons')):
                    return True
            except (KeyError, TypeError):
                continue
    return False


def stop(workspace, batch_id: str, code: str, *, lectures: list[str] | None = None) -> dict:
    """What an app needs to say about a stopped job and to offer the right button."""
    root = workspace.runs_dir / '_batches' / batch_id
    lectures = lectures or batch.load_batch_manifest(workspace, batch_id)['lectures']
    saved = code not in UNUSABLE and answer_saved(root)
    again = not saved and (code in UNUSABLE or batch._spent(root, 'writing'))
    price = ('' if code == 'already_running' else
             ' Riprendere non costa nulla: la risposta è già salvata.' if saved else
             ' Per avere gli appunti serve «Genera da capo», che costa una richiesta all’agente.' if again else
             ' Riprendere costa una richiesta all’agente: la risposta non era arrivata.')
    return {'code': code, 'message': CAUSES[code] + price, 'batch_id': batch_id, 'lectures': lectures, 'answer_saved': saved,
            'next': 'wait' if code == 'already_running' else 'regenerate' if again else 'resume',
            'cost': 'one_request' if not saved and code != 'already_running' else 'free'}
