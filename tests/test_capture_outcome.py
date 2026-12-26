"""What a student reads about a recording that failed, and about the audio that was recovered."""
from pathlib import Path

import pytest

import mynotes
from mynotes import capture_outcome
from mynotes.capture_outcome import FAILURES, failure, recovery
from mynotes.refusals import for_students

ROOT = Path(mynotes.__file__).parents[2]


def attempt(reason, *, status='FAILED', segments=('one.caf',)):
    return failure({'status': status, 'reason': reason, 'segments': list(segments)})


@pytest.mark.parametrize('reason, code', [
    ('Allow microphone access from the Capture menu', 'RECORDING_NOT_ALLOWED'),
    ('Access is denied. (0x80070005 (E_ACCESSDENIED))', 'RECORDING_NOT_ALLOWED'),
    ('Element not found. (0x80070490)', 'RECORDING_NO_SOUND'),
    ('Resumed after interruption; audio contains a gap; Microphone recording interrupted', 'RECORDING_MICROPHONE_LOST'),
    ('Cannot reserve audio segment: No space left on device', 'RECORDING_DISK_FULL'),
    ('The disk is full: free some space. The recording is safe, and is saved by itself when there is room', 'RECORDING_DISK_FULL'),
    ('macOS sleeping or app terminating', 'RECORDING_COMPUTER_SLEPT'),
    ('Audio conversion failed; staged recording preserved for recovery', 'RECORDING_NOT_SAVED'),
    # What the system says in its own language is not a cause that MyNotes knows.
    ('The operation couldn’t be completed. (OSStatus error -10868.)', 'RECORDING_UNEXPLAINED'),
    ('', 'RECORDING_UNEXPLAINED'),
])
def test_the_reason_of_the_recorder_becomes_a_sentence_for_the_student(reason, code):
    assert (attempt(reason)['code'], attempt(reason)['audioSaved']) == (code, True)


def test_a_resumed_attempt_says_why_it_ended_not_why_it_was_resumed():
    assert attempt('Microphone recording interrupted; System sleep interrupted recording', status='INTERRUPTED')['code'] == 'RECORDING_COMPUTER_SLEPT'
    assert attempt('System sleep interrupted recording; Microphone recording interrupted', status='INTERRUPTED')['code'] == 'RECORDING_MICROPHONE_LOST'


def test_a_lesson_recorded_to_its_end_without_audio_is_a_silent_microphone():
    assert attempt('Scheduled end', segments=()) == {**attempt('Scheduled end', segments=()), 'code': 'RECORDING_NO_SOUND', 'audioSaved': False}
    assert attempt('Scheduled end')['code'] == 'RECORDING_UNEXPLAINED'


@pytest.mark.parametrize('status', ['COMPLETED', 'PARTIAL', 'MISSED', 'RECORDING', None])
def test_what_did_not_fail_has_no_failure(status):
    assert attempt('Microphone recording interrupted', status=status) is None


def test_every_reason_is_one_that_a_recorder_really_gives():
    sources = '\n'.join(path.read_text(encoding='utf-8') for path in [
        *(ROOT / 'capture/Sources/MyNotesCapture').glob('*.swift'), *(ROOT / 'windows/capture').glob('*.cs'),
        *(ROOT / 'src/mynotes').glob('capture_[elw]*.py'), ROOT / 'src/mynotes/refusals.py'])
    of_the_system = {'0x80070005', '0x80070490', '0x88890004', 'No space left on device', 'There is not enough space on the disk',
                     'Spazio su disco insufficiente', 'Il disco è pieno'}
    said = {words for _, _, phrases in FAILURES for words in phrases} - of_the_system
    assert not [words for words in said if words not in sources]


def test_every_sentence_is_for_a_student():
    told = [row[:2] for row in FAILURES] + [value for value in vars(capture_outcome).values()
                                            if isinstance(value, tuple) and len(value) == 2 and value[0].isupper()]
    assert len(told) == 17 and not [message for _, message in told if not for_students(message)]


@pytest.mark.parametrize('response, code', [
    ({'status': 'PARTIAL', 'message': 'Recovered 2/2 attempts'}, 'AUDIO_RECOVERED'),
    ({'status': 'PARTIAL', 'message': 'Audio saved'}, 'AUDIO_RECOVERED'),
    ({'status': 'FAILED', 'message': 'Recovered 1/2 attempts'}, 'AUDIO_RECOVERED_SOME'),
    ({'status': 'FAILED', 'message': 'Recovered 0/2 attempts'}, 'AUDIO_NOT_RECOVERED'),
    ({'status': 'FAILED', 'message': None}, 'AUDIO_NOT_RECOVERED'),
    ({'status': 'EXPORTING', 'message': 'Recovering staged audio'}, 'AUDIO_STILL_AT_IT'),
    ({'status': 'REJECTED', 'message': 'No eligible staged session'}, 'AUDIO_NOTHING_THERE'),
    ({'status': 'REJECTED', 'message': capture_outcome.NOTHING_THERE[1]}, 'AUDIO_NOTHING_THERE'),
    ({'status': 'REJECTED', 'message': 'Recover after the current recording finishes'}, 'AUDIO_RECORDING_NOW'),
    ({'status': 'REJECTED', 'message': 'Stop the recording before recovering staged audio'}, 'AUDIO_RECORDING_NOW'),
    ({'status': 'REJECTED', 'message': 'Multiple attempts exist; specify --session'}, 'AUDIO_SEVERAL_THERE'),
    (None, 'AUDIO_NO_ANSWER'),
])
def test_the_student_hears_how_the_recovery_ended(response, code):
    assert recovery(response)['code'] == code


def test_a_long_recovery_is_not_a_recorder_that_does_not_answer():
    assert recovery(None, exporting=True)['code'] == 'AUDIO_STILL_AT_IT'
