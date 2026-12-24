"""What the student reads when a transcription fails: one sentence and a stable code.

The technical detail stays in the attempt's `status.json` and logs.
"""
from __future__ import annotations

import re

DAMAGED = 'Il file audio è incompleto o rovinato: copialo di nuovo dal registratore o dal telefono.'
KEPT = ' La registrazione è conservata.'
CAUSES = (  # The first that matches the error of an attempt, also one saved by an earlier version.
    ('DISK_FULL', r'No space left|\bErrno (28|69|122)\b|DISK_FULL', 'Lo spazio sul disco è finito: libera spazio e riprova.' + KEPT),
    ('AUDIO_DAMAGED', r'AUDIO_DAMAGED|INVALID_AUDIO|normalization failed.*(Invalid data|1094995529|End of file)', DAMAGED),
    ('AUDIO_NOT_CONVERTED', r'AUDIO_NOT_CONVERTED|normalization (failed|did not)',
     'Non riesco a leggere questo file audio. Riprova; se succede ancora, esportalo di nuovo in m4a o mp3.' + KEPT),
    ('AUDIO_CHANGED', r'^(SOURCE|INPUT)_CHANGED', 'Il file audio è cambiato durante la trascrizione. Se lo stavi copiando, aspetta che finisca e riprova.'),
    ('NO_SPEECH', r'finished without a readable timestamped transcript|no readable transcript segments',
     'Il motore non ha trovato parole in questa registrazione. Ascoltala: se la voce si sente, riprova.' + KEPT),
    ('INTERRUPTED', r'Worker stopped before completion|interrupted by SIGTERM', 'La trascrizione si è interrotta prima di finire: riprova.' + KEPT),
    ('ENGINE_TIMEOUT', r'^TIMEOUT:', 'Il motore di trascrizione non ha risposto in tempo e l’ho fermato: riprova.' + KEPT),
    ('BUSY', r'^BUSY: (a legacy|all configured)', 'In attesa: altre trascrizioni occupano i posti disponibili.'),
    ('ENGINE_FAILED', r'^ENGINE_|^CONFIGURATION|^Local tool|Argmax|FluidAudio|Whisper\.cpp|Sherpa|ASR engine|requested JSON',
     'Il motore di trascrizione si è fermato per un errore. Riprova; se succede ancora, controlla i componenti nelle impostazioni.' + KEPT),
)


def failure(error) -> dict:
    """The fields of a command that failed: the sentence, and a code when the cause is known."""
    code, sentence = explain(error)
    known = code in {row[0] for row in CAUSES}
    return {'message': sentence, 'code': code} if known else {'message': str(error)}


def explain(error) -> tuple[str | None, str]:
    """(stable code or None, sentence). A sentence written for the student is returned as it is, without its technical prefix."""
    text = str(error).strip()
    for code, pattern, sentence in CAUSES:
        if re.search(pattern, text, re.S):
            return code, sentence
    prefix = re.match(r'([A-Z][A-Z_]{3,}): (.+)', text, re.S)
    return (prefix[1], prefix[2]) if prefix else (None, text)
