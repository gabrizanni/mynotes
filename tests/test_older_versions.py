"""What 0.4.1 left behind is found, said and finished by this version, without paying for it again.

The jobs are made by the engine of today and then put in the shape 0.4.1 saved: no `stop`, only a status and the name
of the error.
"""
import os

import pytest

from mynotes import batch, batch_documents
from mynotes.batch_recovery import batch_status
from mynotes.publication import PublicationError
from test_stops_and_resumes import DONE, desk  # noqa: F401 - the fixture

pytestmark = pytest.mark.skipif(os.name == 'nt', reason='the stand-in agent is a POSIX script')


def as_saved_by_041(desk, batch_id, status, kind, phase):
    path = desk.ws.runs_dir / '_batches' / batch_id / 'notes-run.json'
    state = batch._read(path)
    state.pop('stop', None)
    state.update(status=status, problem={'kind': kind, 'message': 'words of a developer', 'failed_phase': phase, 'saved_content_preserved': True})
    batch._save(path, state)


# what the agent does, where the job stopped, status and error 0.4.1 saved, what is said now, what the app offers, requests in all
OLDER = [
    ('write', 'word', 'STOPPED', 'PublicationError', 'BUILDING_WORD', 'word_failed', 'resume', 'free', 1),
    ('write', 'word', 'FAILED', 'WorkflowError', 'GENERATING', 'stopped', 'resume', 'free', 1),
    ('quota', 'agent', 'PAUSED_QUOTA', 'ProviderQuotaError', 'GENERATING', 'quota_exhausted', 'resume', 'one_request', 2),
    ('nothing', 'agent', 'FAILED', 'ProviderError', 'GENERATING', 'agent_error', 'regenerate', 'one_request', 2),
]


@pytest.mark.parametrize('does,where,status,kind,phase,code,offer,cost,calls', OLDER, ids=[f'{row[2]} {row[3]}' for row in OLDER])
def test_a_job_stopped_by_041_says_why_and_what_going_on_costs(desk, monkeypatch, does, where, status, kind, phase, code, offer, cost, calls):  # noqa: F811
    desk.does(does, 'write')
    with monkeypatch.context() as broken:
        if where == 'word':
            broken.setattr(batch_documents, 'build_batch_documents', lambda *a, **k: (_ for _ in ()).throw(PublicationError('no renderer')))
        job = desk.notes([1])['batch_id']
    as_saved_by_041(desk, job, status, kind, phase)
    stop = batch_status(desk.ws, job)['stop']
    assert (stop['code'], stop['next'], stop['cost']) == (code, offer, cost) and 'developer' not in stop['message']
    final = desk.notes([1], regenerate=True) if offer == 'regenerate' else desk.notes(resume=job)
    assert final['status'] in DONE and desk.calls() == calls
    assert batch_status(desk.ws, final['batch_id'])['stop'] is None
