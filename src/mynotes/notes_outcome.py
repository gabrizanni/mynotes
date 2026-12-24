"""Why a notes job stopped, in words a student can act on, and what continuing costs.

The apps show `message` and offer `next`: they never work either out from a
status, an exception or a file. The codes are listed in docs/SERVE.md.
"""
from __future__ import annotations

from datetime import datetime, timezone
import errno
from pathlib import Path

from . import batch
from .note_files import missing_course_place
from .providers import (ProviderAnswerError, ProviderAuthenticationError, ProviderCancelledError, ProviderEndlessError, ProviderError, ProviderQuotaError, ProviderRequest,
                        ProviderSuspendedError, ProviderTimeoutError, ProviderTransportError, ProviderUnavailableError, RequestedModel)
from .publication import PublicationError
from .published_lessons import published_lessons
from .quota_reset import in_words, quota_returns
from .refusals import DENIED
from .utils import iso_utc
from .workflow import NewGenerationNeeded, WorkflowError

CAUSES = {
    'quota_exhausted': 'La quota dell’assistente AI è finita.',
    'sign_in_needed': 'L’assistente AI non è collegato al tuo account: accedi dalle Impostazioni.',
    'offline': 'L’assistente AI non era raggiungibile: controlla la connessione.',
    'computer_slept': 'Il computer è andato in stop mentre l’assistente AI scriveva.',
    'agent_unavailable': 'L’assistente AI non è installato, va aggiornato, oppure non offre più il modello scelto: controlla le Impostazioni.',
    'agent_timeout': 'L’assistente AI non ha risposto in tempo.',
    'answer_endless': 'L’assistente AI continuava a scrivere senza arrivare alla fine, e l’ho fermato. Gli altri appunti sono salvi. Puoi riprovare; se ricapita, conviene scegliere un altro modello.',
    'agent_error': 'L’assistente AI si è fermato con un errore.',
    'interrupted': 'Il lavoro è stato interrotto.',
    'no_answer': 'L’assistente AI aveva iniziato a scrivere, ma non ha consegnato gli appunti.',
    'no_lesson_in_answer': 'L’assistente AI ha risposto, ma senza una lezione da mettere nel Word.',
    'lesson_incomplete': 'L’assistente AI ha scritto solo una parte della lezione.',
    'earlier_answer': 'C’è già una risposta pronta per questa lezione, scritta con istruzioni, modello o altre scelte diverse da quelle di ora.',
    'files_changed': 'I file della lezione sono cambiati dopo la scrittura, e la risposta salvata non corrisponde più.',
    'older_version': 'Questo lavoro è di una versione di MyNotes molto vecchia, e questa non può finirlo. Quello che era salvato resta conservato.',
    'changed_meanwhile': 'I file della lezione sono cambiati durante il lavoro.',
    'text_elsewhere': 'Il testo da cui sono scritti questi appunti ora è di un’altra lezione, perciò il Word non è stato toccato.',
    'word_failed': 'Gli appunti sono scritti, ma non è stato possibile creare o aggiornare il Word.',
    'course_word_missing': 'Gli appunti sono scritti, ma non trovo più il Word del corso. Se l’hai spostato, rimettilo dov’era oppure indica il file nelle impostazioni del corso.',
    'course_word_unreadable': 'Gli appunti sono scritti, ma il Word del corso non si apre: il file è rovinato, oppure protetto da una password.',
    'course_word_not_writable': 'Gli appunti sono scritti, ma non posso scrivere nel Word del corso: se è aperto in Word chiudilo, altrimenti controlla i permessi della cartella.',
    'disk_full': 'Lo spazio sul disco è finito: libera spazio.',
    'already_running': 'Questi appunti sono già in lavorazione in un’altra finestra: aspetta che finiscano.',
    'stopped': 'Il lavoro si è fermato per un errore imprevisto.',
}
KINDS = ((ProviderAnswerError, 'no_lesson_in_answer'), (ProviderQuotaError, 'quota_exhausted'), (ProviderAuthenticationError, 'sign_in_needed'), (ProviderSuspendedError, 'computer_slept'),
         (ProviderTransportError, 'offline'), (ProviderUnavailableError, 'agent_unavailable'), (ProviderTimeoutError, 'agent_timeout'), (ProviderEndlessError, 'answer_endless'),
         ((ProviderCancelledError, KeyboardInterrupt), 'interrupted'), (ProviderError, 'agent_error'),
         (NewGenerationNeeded, 'no_answer'), (PublicationError, 'word_failed'))


WHOLE = 'Per averne una versione completa serve un’altra richiesta all’assistente AI.'  # No button: each app has its own two.
GONE = {'course_word_missing': 'Se non c’è più,',
        'course_word_unreadable': 'Se riesci ad aggiustarlo, premi poi Riprendi. Altrimenti spostalo o cambiagli nome:'}
ACTIVE = {'GENERATING', 'BUILDING_WORD', 'UPDATING_WORD', 'LOCAL_WORD_RETRY', 'RECOVERING_LOCALLY'}
# The saved answer gives no lesson, whatever is done with it again.
UNUSABLE = {'no_answer', 'no_lesson_in_answer', 'files_changed', 'older_version', 'lesson_incomplete'}


def cause(error: BaseException) -> str:
    """The stable code of an error. What it was caused by counts: a full disk is a full disk at every step."""
    chain = [error]
    while (chain[-1].__cause__ or chain[-1].__context__) and len(chain) < 10:
        chain.append(chain[-1].__cause__ or chain[-1].__context__)
    if any(isinstance(link, OSError) and link.errno in {errno.ENOSPC, errno.EDQUOT} for link in chain):
        return 'disk_full'
    if any(isinstance(link, BlockingIOError) for link in chain):
        return 'already_running'
    if (code := getattr(error, 'code', None)) in CAUSES:
        return code
    return next((code for kinds, code in KINDS if isinstance(error, kinds)), 'stopped')


STATUSES = {'PAUSED_QUOTA': 'quota_exhausted', 'PAUSED_AUTH': 'sign_in_needed', 'PAUSED_NETWORK': 'offline', 'PAUSED_SLEEP': 'computer_slept',
            'TIMED_OUT': 'agent_timeout', 'INTERRUPTED': 'interrupted', 'FAILED': 'stopped', 'STOPPED': 'stopped', 'NEEDS_REVIEW': 'stopped'}


def cause_of_older(job: dict) -> str | None:
    """The code of a job stopped by a version that saved only its status and the name of the error. None: it did not stop."""
    code, kind = STATUSES.get(job.get('status')), (job.get('problem') or {})
    kind = kind.get('kind') if isinstance(kind, dict) else None
    if code != 'stopped':
        return code
    return next((known for kinds, known in KINDS for one in (kinds if isinstance(kinds, tuple) else (kinds,)) if one.__name__ == kind), code)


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


def _numbers(lectures):
    """`lezione 3`, or `lezioni 3, 4 e 5`."""
    numbers = [str(int(lecture.rsplit('-L', 1)[1])) for lecture in lectures]
    return f'lezione {numbers[0]}' if len(numbers) == 1 else f'lezioni {", ".join(numbers[:-1])} e {numbers[-1]}'


def _others(place, stopped, code, again, own):
    """What to say of the lessons that were asked together with the one that stopped."""
    left, written, paid, words = place['left'], place['written'], place['paid'], []
    if written:
        words.append(f'Le {_numbers(written)} sono già scritte.' if len(written) > 1 else f'La {_numbers(written)} è già scritta.')
    if left:
        many = len(left) > 1
        names, them = f'{"le" if many else "la"} {_numbers(left)}', 'le' if many else 'la'
        price = ('senza altri costi' if not paid else 'con un’altra richiesta all’assistente AI' if own and paid == 1 else 'con una richiesta all’assistente AI' if paid == 1 else
                 f'con {"altre " if own else ""}{paid} richieste all’assistente AI')
        words.append(f'Poi chiedi di nuovo {names}.' if code == 'already_running' else
                     f'{"Restano" if many else "Resta"} anche {names}, {price}: puoi scriver{them} dopo aver rifatto questa, oppure lasciando questa com’è.'
                     if code == 'lesson_incomplete' else
                     f'{"Restano" if many else "Resta"} {"anche " if stopped else ""}{names}, {price}: {them} scrive {"«Genera da capo»" if again else "Riprendi"}'
                     + (', subito dopo.' if stopped else '.'))
    return ''.join(' ' + word for word in words)


def stop(workspace, batch_id: str, code: str, *, lectures: list[str] | None = None, said: str | None = None, record: dict | None = None) -> dict:
    """What an app needs to say about a stopped job and to offer the right button. `said` names the lesson or the file, `record` the request it is of."""
    from .notes_chain import beside
    place = beside(workspace, batch_id, record)
    root = workspace.runs_dir / '_batches' / batch_id
    try:
        job = batch.load_batch_manifest(workspace, batch_id)
    except WorkflowError:  # It stopped before its request was saved, or that file was damaged: there is nothing to resume.
        job = {'lectures': lectures or [], 'style': None}
    known = job['style'] is not None
    stopped = [lecture for lecture in lectures or place['mine'] if lecture not in place['away']] if place else lectures or job['lectures']
    saved = known and code not in UNUSABLE and answer_saved(root, job['style'])
    again = not saved and (code in UNUSABLE or (batch._spent(root, 'writing', job['style']) if known else not place))
    many = len(stopped) if again and not place else 1  # Up to 0.4.1 one request had several lessons; now each has its own.
    price = ('' if code == 'already_running' else
             ' Riprendere con quella non costa nulla. Per applicare le scelte nuove serve «Genera da capo», che costa una richiesta all’assistente AI.'
             if code == 'earlier_answer' else
             ' ' + WHOLE if code == 'lesson_incomplete' else
             ' Riprendere non costa nulla: la risposta è già salvata.' if saved else
             f' Per avere gli appunti serve «Genera da capo», che costa {"una richiesta" if many == 1 else f"{many} richieste"} all’assistente AI.' if again else
             ' Riprendere costa una richiesta all’assistente AI: la risposta non era arrivata.')
    if not saved and price and code != 'lesson_incomplete' and any(lecture in published_lessons(workspace) for lecture in stopped):
        price += ' Nel Word restano gli appunti di prima.'
    more, what = {}, said or CAUSES[code]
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
    own = 0 if saved or code == 'already_running' or not stopped else many
    requests, message, missing = own, what + price, stopped
    if place:
        place['written'] = [lecture for lecture in place['written'] if lecture not in stopped]
        if place['left'] or place['written']:
            message = (f'{_numbers(stopped).capitalize()}. {message}' if stopped else what) + _others(place, stopped, code, again, own)
        requests = own + (0 if code == 'already_running' else place['paid'])
        missing = sorted({*stopped, *place['left']}, key=lambda lecture: int(lecture.rsplit('-L', 1)[1]))
        more.update(lecture_id=(stopped or missing)[0], written=place['written'])
    return {**more, 'code': code, 'message': message, 'batch_id': batch_id, 'lectures': missing, 'answer_saved': saved,
            'next': 'wait' if code == 'already_running' else 'regenerate' if again else 'resume',
            'cost': ('free', 'one_request', 'several_requests')[min(requests, 2)], 'requests': requests}
