"""Why a notes job stopped, in words a student can act on, and what continuing costs.

The apps show `message` and offer `next`: they never work either out from a
status, an exception or a file. The codes are listed in docs/SERVE.md.
"""
from __future__ import annotations

from datetime import datetime, timezone
import errno
import json
from pathlib import Path

from . import batch
from .note_files import missing_course_place
from .providers import (ProviderAnswerError, ProviderAuthenticationError, ProviderCancelledError, ProviderError, ProviderQuotaError, ProviderRequest,
                        ProviderSuspendedError, ProviderTimeoutError, ProviderTransportError, ProviderUnavailableError, RequestedModel)
from .publication import PublicationError
from .published_lessons import published_lessons
from .quota_reset import in_words, quota_returns
from .utils import iso_utc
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
    'lesson_incomplete': 'L’agente ha scritto solo una parte della lezione.',
    'earlier_answer': 'C’è già una risposta pronta per questa lezione, scritta con istruzioni o modello diversi da quelli chiesti ora.',
    'files_changed': 'I file della lezione sono cambiati dopo la scrittura, e la risposta salvata non corrisponde più.',
    'word_failed': 'Gli appunti sono scritti, ma non è stato possibile creare o aggiornare il Word.',
    'course_word_missing': 'Gli appunti sono scritti, ma non trovo più il Word del corso. Se l’hai spostato, rimettilo dov’era oppure indica il file nelle impostazioni del corso.',
    'course_word_unreadable': 'Gli appunti sono scritti, ma il Word del corso non si apre: il file è rovinato, oppure protetto da una password.',
    'course_word_not_writable': 'Gli appunti sono scritti, ma non posso scrivere nel Word del corso: se è aperto in Word chiudilo, altrimenti controlla i permessi della cartella.',
    'disk_full': 'Lo spazio sul disco è finito: libera spazio.',
    'already_running': 'Questi appunti sono già in lavorazione in un’altra finestra: aspetta che finiscano.',
    'stopped': 'Il lavoro si è fermato per un errore imprevisto.',
}
KINDS = ((ProviderAnswerError, 'no_lesson_in_answer'), (ProviderQuotaError, 'quota_exhausted'), (ProviderAuthenticationError, 'sign_in_needed'), (ProviderSuspendedError, 'computer_slept'),
         (ProviderTransportError, 'offline'), (ProviderUnavailableError, 'agent_unavailable'), (ProviderTimeoutError, 'agent_timeout'),
         ((ProviderCancelledError, KeyboardInterrupt), 'interrupted'), (ProviderError, 'agent_error'),
         (NewGenerationNeeded, 'no_answer'), (PublicationError, 'word_failed'))


WHOLE = 'Per averne una versione completa serve «Genera da capo», che costa una richiesta all’agente.'
GONE = {'course_word_missing': 'Se non c’è più,',
        'course_word_unreadable': 'Se riesci ad aggiustarlo, premi poi Riprendi. Altrimenti spostalo o cambiagli nome:'}
ACTIVE = {'GENERATING', 'BUILDING_WORD', 'UPDATING_WORD', 'LOCAL_WORD_RETRY', 'RECOVERING_LOCALLY'}
# The saved answer gives no lesson, whatever is done with it again.
DENIED = {errno.EACCES, errno.EPERM, errno.EROFS, errno.EBUSY}
UNUSABLE = {'no_answer', 'no_lesson_in_answer', 'files_changed', 'lesson_incomplete'}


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


def plain(error: BaseException) -> str:
    """What a command says when the machine, not the lesson, is the problem. Other errors speak for themselves."""
    if cause(error) == 'disk_full':
        return CAUSES['disk_full'] + ' Quello che era già salvato è intatto: poi riprova.'
    if isinstance(error, OSError) and error.errno in DENIED and error.filename:
        return f'Non posso scrivere o leggere «{Path(error.filename).parent}»: se il file è aperto in un altro programma chiudilo, altrimenti controlla i permessi.'
    if isinstance(error, json.JSONDecodeError):
        return 'Un file di lavoro di MyNotes è rovinato, forse per una copia o una sincronizzazione interrotta. I tuoi Word non sono stati toccati.'
    return str(error)


def answer_saved(root: Path, style: dict) -> bool:
    """True when the notes this job asked for were already returned and paid for: finishing it asks the agent nothing."""
    from .batch_recovery import saved_answer
    from .note_repair import has_text
    for directory in batch._asked_with(root, style):
        if (directory / 'complete.json').is_file() or any(directory.glob('returned-writing-*.json')):
            return True
        for record in batch._attempts(directory, 'writing'):
            try:
                request = ProviderRequest('', {}, {}, RequestedModel(**record['requested']))
                if has_text((saved_answer(record, request) or {}).get('lessons')):
                    return True
            except (KeyError, TypeError):
                continue
    return False


def _quota_returns(root, style):
    """Read from the last refused request, so that the answer is the same whoever asks and whenever."""
    refused = [row for directory in batch._asked_with(root, style) for row in batch._attempts(directory, 'writing') if row.get('error')]
    last = max(refused, key=lambda row: str(row.get('ended_at')), default=None)
    when = last and iso_utc(last.get('ended_at'))
    return quota_returns(f"{last['error']}\n{last.get('stderr') or ''}", datetime.fromisoformat(when)) if when else None


def stop(workspace, batch_id: str, code: str, *, lectures: list[str] | None = None, detail: str = '') -> dict:
    """What an app needs to say about a stopped job and to offer the right button."""
    root = workspace.runs_dir / '_batches' / batch_id
    try:
        job = batch.load_batch_manifest(workspace, batch_id)
    except WorkflowError:  # It stopped before its request was saved, or that file was damaged: there is nothing to resume.
        job = {'lectures': lectures, 'style': None}
    known = job['style'] is not None
    saved = known and code not in UNUSABLE and answer_saved(root, job['style'])
    again = not saved and (not known or code in UNUSABLE or batch._spent(root, 'writing', job['style']))
    price = ('' if code == 'already_running' else
             ' Riprendere con quella non costa nulla. Per applicare le scelte nuove serve «Genera da capo», che costa una richiesta all’agente.'
             if code == 'earlier_answer' else
             ' ' + WHOLE if code == 'lesson_incomplete' else
             ' Riprendere non costa nulla: la risposta è già salvata.' if saved else
             ' Per avere gli appunti serve «Genera da capo», che costa una richiesta all’agente.' if again else
             ' Riprendere costa una richiesta all’agente: la risposta non era arrivata.')
    if not saved and price and code != 'lesson_incomplete' and any(lecture in published_lessons(workspace) for lecture in lectures or job['lectures']):
        price += ' Nel Word restano gli appunti di prima.'
    more, what = {}, CAUSES[code] + detail
    if code == 'quota_exhausted' and known:
        returns = _quota_returns(root, job['style'])
        more['retry_at'] = returns and f'{returns:%Y-%m-%dT%H:%M:%SZ}'
        what = in_words(returns, datetime.now(timezone.utc)) if returns else what
    if code in {'course_word_missing', 'course_word_unreadable'}:
        from .course_restore import can_restore
        course = batch_id.rsplit('-', 1)[0]
        more['can_restore'] = can_restore(workspace, course)
        if absent := missing_course_place(workspace, course):
            what = f'Gli appunti sono scritti. {absent} Il Word del corso è lì: quando torna, premi Riprendi.'
            price = ' Non costa nulla.' if saved else price
        else:
            price = (f' {GONE[code]} «Ripristina il Word» rimette al suo posto l’ultima copia conservata da MyNotes e aggiunge questa lezione. Non costa nulla.'
                     if more['can_restore'] else ' MyNotes non ne ha una copia.') if saved else price
    return {**more, 'code': code, 'message': what + price, 'batch_id': batch_id, 'lectures': lectures or job['lectures'], 'answer_saved': saved,
            'next': 'wait' if code == 'already_running' else 'regenerate' if again else 'resume',
            'cost': 'one_request' if not saved and code != 'already_running' else 'free'}
