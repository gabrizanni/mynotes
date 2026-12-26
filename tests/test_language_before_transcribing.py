"""A lecture in another language than the one of its course is heard before it is transcribed. Synthetic words and tones only."""
import array
from dataclasses import replace
import json
from pathlib import Path
import subprocess
import wave

import pytest

from mynotes import asr, asr_recovery, spoken_language
from mynotes.transcription import run_transcription
from mynotes.utils import file_sha256
from test_spoken_language import ENGLISH, ITALIAN
from test_transcription_reliability import Fake, setup  # noqa: F401  (setup is a fixture)

EN, IT = ('en', ENGLISH * 2), ('it', ITALIAN * 2)
TERMS = ('it', 'Il make or buy della supply chain: quando il lead time è lungo non basta il safety stock, perché il cash flow e il trade off sono questi')
SILENCE, NOISE = ('en', ''), ('en', 'Thank you')
RATE = 100


def lecture(path, seconds=600, loud=lambda second: True):
    with wave.open(str(path), 'wb') as out:
        out.setparams((1, 2, RATE, 0, 'NONE', 'not compressed'))
        out.writeframes(array.array('h', [(3000 if n % 2 else -3000) if loud(n // RATE) else 0 for n in range(seconds * RATE)]).tobytes())
    return path


class Listener(Fake):
    """Transcribes as told, and before that says what it hears in the samples."""

    def __init__(self, heard, **options):
        super().__init__(**options)
        self.heard, self.told, self.asked = heard, [], []

    def recognize(self, clips, output_dir, *, model):
        self.asked.append(len(clips))
        assert all(asr.audio_duration(clip) == pytest.approx(spoken_language.SECONDS, abs=.1) for clip in clips)
        if isinstance(self.heard, Exception):
            raise self.heard
        return self.heard

    def transcribe(self, audio, output_dir, **options):
        self.told.append(options['language'])
        return super().transcribe(audio, output_dir, **options)


@pytest.fixture
def lesson(setup):  # noqa: F811
    workspace, course, audio = setup
    course['languages']['lesson'] = course['transcription']['language'] = 'it'
    configuration = workspace.configuration_store().load()
    configuration['courses'] = [course]
    workspace.configuration_store().save(configuration)
    lecture(audio)

    def go(engine, recover_from=None, **changes):
        now = {**course, 'transcription': {**course['transcription'], 'primary_engine': engine.name, **changes}}
        return asr.transcribe_audio(workspace, 'DEMO-L01', now, audio, engines={engine.name: engine}, recover_from=recover_from)
    go.workspace, go.course, go.audio = workspace, course, audio
    return go


def test_a_lecture_in_another_language_is_transcribed_in_that_one_and_says_so(lesson):
    engine = Listener([EN, EN, SILENCE, EN, NOISE])
    result = lesson(engine)
    assert engine.told == ['en'] and result['language'] == 'en'
    check = result['language_check']
    assert (check['configured'], check['used']) == ('it', 'en') and len(check['samples']) == 5
    assert check['message'].startswith('Questa lezione è in inglese: l’ho trascritta in inglese.')
    assert 'market' not in json.dumps(check)  # What was said stays in the transcript.
    # The app shows the first lines of the text; the plan of the notes has nothing more to say.
    assert check['message'] in (lesson.workspace.runs_dir / 'DEMO-L01/asr/transcript.txt').read_text(encoding='utf-8')
    assert not spoken_language.warnings({'DEMO-L01': {'transcription': result, 'evidence': [{'id': 'T001', 'text': ENGLISH * 40}]}})
    # The course is the student's, and the key is the one of what was asked: the lesson counts as transcribed.
    assert lesson.workspace.configuration_store().load()['courses'][0]['transcription']['language'] == 'it'
    assert result['cache_key'] == asr.cache_identity(lesson.workspace, lesson.course, lesson.audio, engines={'fake': engine})[2]
    assert not list((lesson.workspace.runs_dir / 'DEMO-L01/asr').rglob('sample-*.wav'))


@pytest.mark.parametrize('heard', [
    [IT] * 5, [TERMS] * 5,
    [EN, EN, EN, EN, IT],                   # A lesson in two languages, or a video in the other one.
    [EN, EN, EN, EN, ('it', ENGLISH * 2)],  # What the engine says of itself, and the words, do not agree.
    [('en', ITALIAN * 2)] * 5,
    [EN, EN, SILENCE, SILENCE, NOISE],      # Too little to be sure.
    [('ru', 'Продолжение следует')] * 5, [('nn', 'Takk for at du så med oss i dag på denne sendingen fra oss alle her')] * 5,
    [SILENCE] * 5, []],
    ids='italian terms two_languages words_disagree wrong_name too_little no_words unknown_language silence nothing'.split())
def test_in_doubt_the_language_of_the_course_stays(lesson, heard):
    engine = Listener(heard)
    result = lesson(engine)
    assert engine.asked == [5] and engine.told == ['it'] and result['language'] == 'it'
    assert result['language_check']['used'] == 'it' and 'message' not in result['language_check']
    assert 'Questa lezione' not in (lesson.workspace.runs_dir / 'DEMO-L01/asr/transcript.txt').read_text(encoding='utf-8')


@pytest.mark.parametrize('italian, said', [(10, 'quasi tutta in inglese'), (30, 'in gran parte in inglese'), (90, None)])
def test_when_most_samples_are_in_another_language_the_notes_say_it_sooner(lesson, italian, said):
    """One sample in Italian and the lesson stays in Italian, with parts made up: before that costs a request the student is told."""
    result = lesson(Listener([EN, EN, EN, EN, IT]))
    warned = lambda told: spoken_language.warnings({'DEMO-L01': {'transcription': told, 'evidence': [{'id': 'T001', 'text': ENGLISH * 40 + ITALIAN * italian}]}})
    assert said in warned(result)[0]['reason'] if said else not warned(result)
    assert bool(warned({**result, 'language_check': None})) == (italian == 10)  # Without the samples, as before.


@pytest.mark.parametrize('failure', [asr.ASRError('ENGINE_ERROR: fixture'), OSError(28, 'No space left on device'), ValueError('report'), TypeError()], ids=repr)
def test_a_check_that_fails_never_stops_the_transcription(lesson, failure):
    engine = Listener(failure)
    result = lesson(engine)
    assert result['status'] == 'COMPLETED' and engine.told == ['it'] and 'language_check' not in result


def test_nothing_is_heard_when_there_is_nothing_to_check(lesson):
    auto = Listener([EN] * 5)
    assert lesson(auto, language='auto')['status'] == 'COMPLETED' and not auto.asked and auto.told == ['auto']
    lecture(lesson.audio, seconds=spoken_language.SHORTEST - 1)
    short = Listener([EN] * 5)
    assert 'language_check' not in lesson(short) and not short.asked and short.told == ['it']


def test_lessons_already_transcribed_are_left_alone(lesson):
    before = Fake()
    lesson(before)
    saved = (lesson.workspace.runs_dir / 'DEMO-L01/asr/transcript.json').read_bytes()
    engine = Listener([EN] * 5)
    engine_identity = {'fake': engine}
    path = lesson.workspace.runs_dir / 'DEMO-L01/asr/transcript.json'
    # The same engine of before, that now also recognizes the language: only its class differs in this test.
    manifest = {**json.loads(saved), 'cache_key': asr.cache_identity(lesson.workspace, lesson.course, lesson.audio, engines=engine_identity)[2]}
    path.write_text(json.dumps(manifest))
    assert lesson(engine)['cache_reused'] and not engine.asked and not engine.told


def test_correcting_the_course_as_proposed_does_not_transcribe_again(lesson):
    engine = Listener([EN] * 5)
    lesson(engine)
    assert lesson(engine, language='en')['cache_reused'] and engine.told == ['en']
    assert not lesson(engine, language='fr')['cache_reused']  # Any other change is a new request, as always.


def test_the_samples_are_taken_where_somebody_speaks(lesson, tmp_path):
    lecture(lesson.audio, loud=lambda second: 80 <= second < 240 or second >= 330 and second % 120 > 60)
    engine = Listener([IT] * 5)
    heard = lesson(engine)['language_check']['samples']
    assert [row['at_seconds'] // 120 for row in heard] == [0, 1, 2, 3, 4]  # One in each fifth of the lecture.
    with wave.open(str(lesson.audio)) as audio:
        assert all(spoken_language._loudness(audio, row['at_seconds']) > 1000 for row in heard)


def test_a_retry_uses_only_what_was_written_in_the_right_language(lesson):
    """The text of the first pass is kept for a retry: one in Italian must not come back as the English one."""
    engine = Listener(asr.ASRError('fixture'))
    fails = pytest.MonkeyPatch()
    fails.setattr(asr, 'merge_passes', lambda *_, **__: 1 / 0)
    with pytest.raises(ZeroDivisionError):
        lesson(engine)
    engine.heard = [EN] * 5
    with pytest.raises(ZeroDivisionError):
        lesson(engine)
    fails.undo()
    assert engine.told == ['it', 'en']
    result = lesson(engine)
    assert engine.told == ['it', 'en'] and result['language'] == 'en' and result['language_check']['used'] == 'en'


def test_the_text_saved_when_a_later_check_fails_says_it_too(lesson, monkeypatch):
    def broken(*_, **__):
        raise asr.ASRError('fixture')
    monkeypatch.setattr(asr, 'merge_passes', broken)

    class Told(Listener):
        name = 'argmax'

        def transcribe(self, audio, output_dir, **options):
            return replace(super().transcribe(audio, output_dir, **options), language=options['language'])
    result = lesson(Told([EN] * 5))
    assert result['completion_policy'] == 'text_saved' and result['language'] == 'en'
    assert result['language_check']['message'] in (lesson.workspace.runs_dir / 'DEMO-L01/asr/transcript.txt').read_text(encoding='utf-8')


def test_a_repair_keeps_what_its_attempt_had_heard(lesson, monkeypatch):
    engine = Listener([EN] * 5)
    engine.name = 'argmax'
    monkeypatch.setattr(asr, 'drop_files', lambda paths: 0)
    first = lesson(engine)
    attempt = lesson.workspace.runs_dir / 'DEMO-L01/asr/attempts' / first['attempt_id']
    receipt = {'directory': str(attempt), 'attempt_id': attempt.name}
    monkeypatch.setattr(asr_recovery, 'recovery_candidate', lambda directory: receipt)
    result = lesson(engine, recover_from=asr_recovery.attest_recovery(attempt.parent.parent, file_sha256(lesson.audio)))
    assert len(engine.asked) == 1 and engine.told == ['en']  # Neither heard nor transcribed again.
    assert result['language'] == 'en' and result['language_check'] == first['language_check']


def test_the_command_returns_it(lesson):
    result = run_transcription(lesson.workspace, 'DEMO-L01', lesson.audio, engines={'fake': Listener([EN] * 5)})
    assert result['language_check']['used'] == 'en' and result['language_check']['message']


def test_argmax_loads_its_model_once_for_all_the_samples(tmp_path, monkeypatch, ready_argmax):
    calls = []
    clips = [tmp_path / f'sample-{n}.wav' for n in (1, 2, 3)]

    def run(command):
        calls.append(command)
        out = Path(command[command.index('--report-path') + 1])
        out.mkdir(parents=True)
        for clip in clips[:2]:  # Nothing is written for one without words.
            (out / (clip.stem + '.json')).write_text(json.dumps({'language': 'en', 'segments': [
                {'start': 0, 'end': 2, 'text': 'The demand'}, {'start': 2, 'end': 4, 'text': 'of the market.'}]}))
        return subprocess.CompletedProcess(command, 0, '', '')
    monkeypatch.setattr(asr, '_run', run)
    engine = asr.ArgmaxEngine('/usr/bin/true', tmp_path / 'models', tmp_path / 'tokens')
    ready_argmax(engine, 'fixture')
    assert engine.recognize(clips, tmp_path / 'out', model='fixture') == [('en', 'The demand of the market.')] * 2 + [(None, '')]
    command, = calls
    assert command.count('--audio-path') == 3 and '--language' not in command and command[1] == 'transcribe'


def test_whispercpp_hears_the_samples_one_by_one(tmp_path, monkeypatch):
    (tmp_path / 'ggml-fixture.bin').touch()
    program = tmp_path / 'whisper-cli'
    program.write_bytes(b'fixture')
    clips = [lecture(tmp_path / f'sample-{n}.wav', 20) for n in (1, 2)]

    def run(command):
        assert command[command.index('--language') + 1] == 'auto'
        words = [{'text': ' The demand.', 'offsets': {'from': 0, 'to': 900}}] if 'sample-1' in command[command.index('--file') + 1] else []
        Path(command[command.index('--output-file') + 1]).with_suffix('.json').write_text(json.dumps({'result': {'language': 'en'}, 'transcription': words}))
    monkeypatch.setattr(asr, '_run', run)
    engine = asr.WhisperCppEngine(str(program), tmp_path)
    assert engine.recognize(clips, tmp_path / 'out', model='fixture') == [('en', 'The demand.'), (None, '')]
