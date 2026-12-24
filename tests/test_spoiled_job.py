"""A broken copy or sync spoils one file of a stopped job: Riprendi delivers the answer already paid for."""
import shutil

import pytest

from mynotes import batch, batch_documents
from student_helpers import Student, plain, section

SPOIL = {
    'gone': lambda path: path.unlink(),
    'half': lambda path: path.write_bytes(path.read_bytes()[:path.stat().st_size // 2]),
}
# Where the computer went off, after the agent had answered.
STOPS = {'the answer is only in its attempt': (batch, '_save_generation_phase'), 'before the local checks': (batch, '_validate_group'),
         'before the Word': (batch_documents, 'build_batch_documents')}


@pytest.mark.parametrize('stop', STOPS.values(), ids=STOPS)
def test_a_stopped_job_survives_any_spoiled_file(tmp_path, monkeypatch, stop):
    student = Student(tmp_path, monkeypatch)
    course = student.course()
    student.call('library.importTranscript', path=str(student.text('Uno.txt', 'TEXTUNO')), course=course, lesson=1)

    def off(*_, **__): raise KeyboardInterrupt
    with monkeypatch.context() as patch:
        patch.setattr(*stop, off)
        with pytest.raises(KeyboardInterrupt) as stopped:
            student.notes(course, 1)
    assert stopped.value.notes_stop['answer_saved'] and len(student.writer.requests) == 1
    root, saved = student.workspace.root, tmp_path / 'saved'
    shutil.copytree(root, saved, symlinks=True)
    job = root / 'runs/_batches' / stopped.value.notes_stop['batch_id']
    files = [path for path in sorted(job.rglob('*.json')) if path.is_file()]
    assert len(files) > 8
    only_copy = stop[1] == '_save_generation_phase'
    for path in files:
        for name, spoil in SPOIL.items():
            shutil.rmtree(root)
            shutil.copytree(saved, root, symlinks=True)
            spoil(path)
            reply = student.call('notes.run', course=course, resume=job.name)
            where = (str(path.relative_to(job)), name, reply.message)
            assert len(student.writer.requests) == 1, where
            if only_copy and path.parent.name == 'provider-attempts':
                assert plain(reply.message) and 'generarla da capo' in reply.message, where  # The text is really lost: it says so.
            else:
                assert reply.word and 'TEXTUNO' in section(reply.word, f'{course}-L01'), where
