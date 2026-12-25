"""Why a recording did not come out, and how the recovery of its audio ended, in the student's words.

The recorders of the Mac, Windows and Linux keep the reason of each attempt for the log: their own English, or what
the system said in its language. Here the reasons they are known to give become a code and a sentence. One that is
not known says so: MyNotes never guesses a cause.
"""
from __future__ import annotations

import re

# Code, what to tell the student, what a recorder writes. tests/test_capture_outcome.py finds each one in its recorder.
FAILURES = (
    ('RECORDING_NOT_ALLOWED', 'MyNotes non aveva il permesso di usare il microfono: dallo nelle impostazioni Privacy del computer.',
     ('Allow microphone access from the Capture menu', '0x80070005')),
    ('RECORDING_MICROPHONE_LOST', 'Il microfono si è staccato o ha smesso di funzionare: ricollegalo, poi provalo dalle Impostazioni.',
     ('Microphone recorder stopped', 'The recorder stopped unexpectedly', 'The microphone recorder did not start', 'Recorder unavailable',
      'Audio recording failed', 'Microphone recording interrupted', '0x88890004', 'Il microfono non si è avviato', 'Il microfono ha smesso di registrare')),
    ('RECORDING_NO_SOUND', 'Dal microfono non è arrivato alcun suono: controlla che sia collegato, poi provalo dalle Impostazioni.',
     ('No recorded segments', 'No valid staged audio segments', '0x80070490')),  # Windows has no microphone, or none that is on.
    ('RECORDING_DISK_FULL', 'Lo spazio sul disco è finito mentre MyNotes registrava: liberane un po’ prima della prossima lezione.',
     ('No space left on device', 'The disk is full', 'There is not enough space on the disk', 'Lo spazio sul disco è finito',
      'Spazio su disco insufficiente', 'Il disco è pieno')),
    ('RECORDING_COMPUTER_SLEPT', 'Il computer è andato in stop, o si è spento, mentre MyNotes registrava: durante una lezione lascialo aperto e acceso.',
     ('macOS sleeping or app terminating', 'System sleep interrupted recording', 'Windows sleep interrupted recording')),
    ('RECORDING_STOPPED', 'Il registratore si è chiuso mentre registrava.',
     ('App restarted during recording', 'Capture restarted during recording or export', 'Capture shut down')),
    ('RECORDING_FILE_THERE', 'Nella cartella delle registrazioni c’è già un audio di questa lezione, e MyNotes non lo sostituisce da solo.',
     ('Existing output retained', 'Existing recording retained')),
    ('RECORDING_NOT_SAVED', 'La lezione è stata registrata, ma MyNotes non è riuscito a farne un file audio.',
     ('Audio conversion failed', 'Capture export exceeded the time limit', 'Audio export failed', 'Exported audio duration did not match',
      'Could not initialize audio export', 'Could not create output track', 'Cannot publish audio without overwriting',
      'Missing or unreadable segment', 'No readable segments')),
)
UNEXPLAINED = ('RECORDING_UNEXPLAINED', 'La registrazione si è fermata per un errore che MyNotes non riconosce: prova il microfono dalle Impostazioni.')
ENDED_WELL = ('Scheduled end', 'Stopped manually')

# How a recovery ended.
RECOVERED = ('AUDIO_RECOVERED', 'L’audio è recuperato: lo trovi nella Raccolta.')
RECOVERED_SOME = ('AUDIO_RECOVERED_SOME', 'Una parte dell’audio è recuperata e la trovi nella Raccolta. Il resto è ancora su questo computer: riprova.')
NOT_RECOVERED = ('AUDIO_NOT_RECOVERED', 'L’audio non si è potuto recuperare. È ancora su questo computer: puoi riprovare.')
NOTHING_THERE = ('AUDIO_NOTHING_THERE', 'Non c’è altro audio da recuperare.')
RECORDING_NOW = ('AUDIO_RECORDING_NOW', 'C’è una registrazione in corso: recupera l’audio quando finisce.')
SEVERAL_THERE = ('AUDIO_SEVERAL_THERE', 'Una lezione ha più registrazioni interrotte: aprila e recupera l’audio da lì.')
STILL_AT_IT = ('AUDIO_STILL_AT_IT', 'Il recupero è ancora in corso: quando finisce, l’audio compare nella Raccolta.')
NO_ANSWER = ('AUDIO_NO_ANSWER', 'Il registratore non ha risposto: controlla nelle Impostazioni che sia attivo, poi riprova.')
REFUSED = {
    'Recover after the current recording finishes': RECORDING_NOW, 'Stop the recording before recovering staged audio': RECORDING_NOW,
    'Multiple attempts exist; specify --session': SEVERAL_THERE, 'No eligible staged session': NOTHING_THERE,
    **{told[1]: told for told in (RECORDING_NOW, SEVERAL_THERE, NOTHING_THERE)},  # The recorder of Linux is in Python too.
}


def _told(told: tuple[str, str]) -> dict:
    code, message = told
    return {'code': code, 'message': message}


def failure(session: dict) -> dict | None:
    """Why this attempt failed, and whether some of its audio is still here. None for one that did not fail."""
    if session.get('status') not in {'FAILED', 'INTERRUPTED'}:
        return None
    reason, heard = str(session.get('reason') or ''), bool(session.get('segments'))
    # An attempt that was resumed keeps the reasons it had: the last one is why it ended.
    said = max((reason.rfind(words), -at, told) for at, (*told, phrases) in enumerate(FAILURES) for words in phrases)
    if said[0] >= 0:
        told = tuple(said[2])
    elif not heard and reason.endswith(ENDED_WELL):  # It ran to the end, and the microphone gave nothing.
        told = next((code, message) for code, message, _ in FAILURES if code == 'RECORDING_NO_SOUND')
    else:
        told = UNEXPLAINED
    return {**_told(told), 'audioSaved': heard}


def recovery(response: dict | None, *, exporting: bool = False) -> dict:
    """What the recorder answered to `capture recover`. None when it has not yet: a long lesson takes minutes."""
    if response is None:
        return _told(STILL_AT_IT if exporting else NO_ANSWER)
    status, message = response.get('status'), str(response.get('message') or '')
    if status in {'PARTIAL', 'COMPLETED', 'EXISTING'}:
        return _told(RECOVERED)
    if status in {'EXPORTING', 'PENDING'}:
        return _told(STILL_AT_IT)
    if some := re.match(r'Recovered (\d+)/', message):
        return _told(RECOVERED_SOME if int(some[1]) else NOT_RECOVERED)
    return _told(REFUSED.get(message, NOT_RECOVERED))
