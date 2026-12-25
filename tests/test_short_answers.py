"""The writer returns the lesson; MyNotes works out pages, figures and coverage. No provider is contacted."""
import json
from pathlib import Path
import subprocess

from docx import Document
from PIL import Image
import pytest

from mynotes import agy_parts, agy_progressive, batch_documents, notes_run, providers, publication
from mynotes.evidence_refs import spread
from mynotes.providers import ProviderRequest, ProviderResponse, RequestedModel, _codex_schema
from mynotes.writing_request import FIELDS, KINDS, _joined, _rows, answer_schema, instructions, ranges, staged_context
from test_autonomous_organization import IntegratedWriter, prepared
from test_publication import fake_render

CLIS = ['codex', 'agy', 'claude']


@pytest.fixture
def workspace(tmp_path, monkeypatch):
    monkeypatch.setattr(publication, '_render_and_validate', fake_render)
    monkeypatch.setattr(batch_documents, '_render_and_validate', fake_render)
    ws = prepared(tmp_path)
    store = ws.configuration_store(); config = store.load()
    config['providers']['configured'] = {name: {'model': 'test-model', 'effort': 'medium'} for name in CLIS}
    store.save(config)
    path = ws.runs_dir / 'OPS-L01/source_pack.json'
    pack = json.loads(path.read_text())
    image = ws.runs_dir / 'OPS-L01/visuals/page.png'; image.parent.mkdir(exist_ok=True)
    Image.new('RGB', (200, 100), 'white').save(image)
    slide = next(row for row in pack['evidence'] if row['id'] == 'S002')
    pack['visuals'] = [{'evidence_id': 'S002', 'source_file': slide['source_file'], 'page': slide['page'], 'image_path': str(image),
                        'visual_decision': 'review', 'reason': 'Raster image'}]
    path.write_text(json.dumps(pack))
    return ws


def lesson(lecture, *blocks, turn='T001'):
    return {'lecture_id': lecture, 'notes': {'title': f'Title of {lecture}', 'blocks': [
        {'kind': 'overview', 'items': ['Queues']}, {'kind': 'heading', 'level': 3, 'text': 'Queues'}, *blocks,
        {'kind': 'qa', 'question': 'Why do queues form?', 'answer': 'Because demand varies.', 'evidence_ids': [turn]},
        {'kind': 'recap', 'text': f'In breve, {lecture} spiega le code.'}]}}


def passage(text, *sources):
    return {'kind': 'paragraph', 'text': text, 'evidence_ids': list(sources)}


FIRST = {'lessons': [lesson('OPS-L01', passage('Queues form when demand varies.', 'S001', 'T001'),
                            {'kind': 'visual', 'visual_id': 'S002', 'text': 'Waiting time grows with use.'},
                            passage('The chart of slide S002 shows waiting time.', 'S002', 'T001'))],
         'slides_not_explained': ['S003-S004']}


def deliver(workspace, monkeypatch, provider, answer, lessons, *, opens=(), again=True):
    """One real job through the provider's own adapter, with a synthetic process."""
    requests, prompts, real = [], [], subprocess.run
    monkeypatch.setattr(providers, 'provider_executable', lambda name, **_: '/synthetic/' + name)
    adapter = {'codex': providers.CodexAdapter, 'agy': providers.AgyAdapter, 'claude': providers.ClaudeAdapter}[provider]
    generate = adapter.generate
    monkeypatch.setattr(adapter, 'generate', lambda self, request: requests.append(request) or generate(self, request))
    def images(request):
        return [visual['image_path'] for visual in request.source_pack['visuals'] if visual['evidence_id'] in opens]
    def run(command, **options):
        if not str(command[0]).startswith('/synthetic/'):
            return real(command, **options)
        prompts.append(options['input'])
        if provider == 'claude':
            return subprocess.CompletedProcess(command, 0, json.dumps({'subtype': 'success', 'structured_output': answer}), '')
        sent = json.loads(Path(command[command.index('--output-schema') + 1]).read_text())
        blocks = sent['properties']['lessons']['items']['properties']['notes']['properties']['blocks']['items']['anyOf']
        assert len(blocks) == len(KINDS) and all(next(iter(kind['properties'])) == 'kind' for kind in blocks)  # Choose first, then write.
        Path(command[command.index('--output-last-message') + 1]).write_text(json.dumps(answer))
        events = [{'type': 'item.completed', 'item': {'type': 'image_view', 'path': path}} for path in images(requests[-1])]
        events += [{'type': 'item.completed', 'item': {'type': 'agent_message', 'text': json.dumps(answer)}}, {'type': 'turn.completed'}]
        return subprocess.CompletedProcess(command, 0, '\n'.join(map(json.dumps, events)), '')
    def session(command, prompt, accept, *, on_event, **_):
        prompts.append(prompt)
        events = [{'event': 'step_update', 'step_update': {'state': 'DONE', 'tool_name': 'view_file', 'tool_info': {'parameters': {'Path': path}, 'output': 'image'}}}
                  for path in images(requests[-1])]
        for event in events:
            on_event(event)
        result = {'status': 'SUCCESS', 'response': json.dumps(answer)}
        accept(result)
        return subprocess.CompletedProcess(command, 0, '\n'.join(map(json.dumps, [*events, {'event': 'result', 'result': result}])), '')
    monkeypatch.setattr(providers, 'run_leashed', run)
    monkeypatch.setattr(agy_parts, 'run_session', session)
    result = notes_run.run_notes(workspace, 'OPS', lessons, provider=provider)
    assert result['status'].startswith('COMPLETED'), result.get('problem')
    assert not again or notes_run.run_notes(workspace, 'OPS', resume=result['batch_id'])['reused']
    assert len(prompts) == 1
    monkeypatch.undo()
    return result, prompts[0]


def candidate(workspace, lecture):
    return json.loads((workspace.runs_dir / lecture / 'lecture_notes.candidate.json').read_text())


def pages(keys):
    return sorted(int(key.rsplit(':', 1)[1]) for key in keys)


@pytest.mark.parametrize('provider', CLIS)
def test_a_short_answer_becomes_the_whole_lesson(workspace, monkeypatch, provider):
    monkeypatch.setattr(publication, '_render_and_validate', fake_render)
    monkeypatch.setattr(batch_documents, '_render_and_validate', fake_render)
    result, prompt = deliver(workspace, monkeypatch, provider, FIRST, [1], opens=['S002'])
    assert result['status'] == 'COMPLETED' and not result['warnings']
    text = '\n'.join(p.text for p in Document(result['publication']['output']).paragraphs)
    assert 'Queues form when demand varies.' in text and 'Waiting time grows with use.' in text
    assert len(Document(result['publication']['output']).inline_shapes) == 1
    saved = candidate(workspace, 'OPS-L01')
    # Explained pages are settled with their speech; the others wait for the next lesson.
    assert pages(saved['slide_ownership']) == [1, 2] and pages(saved['pending_course_slides']) == [3, 4]
    assert all(choice['status'] == 'taught' and choice['uses']['OPS-L01']['evidence_ids'] == ['T001'] for choice in saved['slide_ownership'].values())
    assert [row for row in saved['notes']['visual_decisions'] if row['decision'] == 'include'][0]['inspected'] is True
    for register in ('organization', 'evidence_coverage', 'visual_decisions', 'coverage_role', 'sha256:'):
        assert register not in prompt


@pytest.mark.parametrize('provider', CLIS)
def test_the_next_lesson_takes_the_open_slides_and_does_not_repeat_the_others(workspace, monkeypatch, provider):
    def render():
        monkeypatch.setattr(publication, '_render_and_validate', fake_render)
        monkeypatch.setattr(batch_documents, '_render_and_validate', fake_render)
    render(); deliver(workspace, monkeypatch, provider, FIRST, [1], opens=['S002'])
    before = candidate(workspace, 'OPS-L01')['slide_ownership']
    requests = []
    class Reader:
        def generate(self, request):
            requests.append(request); names = {item['content']: item['id'] for item in request.source_pack['evidence'] if item['id'].startswith('S')}
            ids = [names[text] for text in sorted(names)]
            return ProviderResponse({'lessons': [lesson('OPS-L02', *(passage(f'Topic of {name}.', name, 'T001') for name in ids))],
                                     'slides_not_explained': []}, provider, 'test-model', 'medium')
    render(); result = notes_run.run_notes(workspace, 'OPS', [2], provider=provider, provider_adapter=Reader())
    assert result['status'].startswith('COMPLETED'), result.get('problem')
    saved = candidate(workspace, 'OPS-L02')
    assert pages(saved['slide_ownership']) == [3, 4] and not saved['pending_course_slides']
    assert candidate(workspace, 'OPS-L01')['slide_ownership'] == before


def write(workspace, answer, lessons=(1,), provider='codex'):
    class Writer:
        def generate(self, request):
            return ProviderResponse(json.loads(json.dumps(answer)), provider, 'test-model', 'high')
    result = notes_run.run_notes(workspace, 'OPS', list(lessons), provider=provider, provider_adapter=Writer(), regenerate=True)
    assert result['status'].startswith('COMPLETED'), result.get('problem')
    return {row['code']: row['reason'] for row in result['warnings']}


def test_only_a_slide_nobody_mentions_is_a_point(workspace):
    points = write(workspace, {**FIRST, 'slides_not_explained': ['S004']})
    assert '(1)' in points['slides_not_mentioned'] and 'p. 3' in points['slides_not_mentioned']
    assert 'slides_not_mentioned' not in write(workspace, FIRST)


def test_a_slide_that_is_only_announced_stays_open(workspace):
    announced = passage('Priority rules are left for the next lesson.', 'S003', 'T001')
    first = json.loads(json.dumps(FIRST)); first['lessons'][0]['notes']['blocks'].insert(3, announced)
    write(workspace, first)
    saved = candidate(workspace, 'OPS-L01')
    assert pages(saved['pending_course_slides']) == [3, 4]
    assert next(b for b in saved['notes']['blocks'] if b.get('text') == announced['text'])['coverage_role'] == 'reference'


def test_voices_that_nobody_knows_do_not_keep_every_turn_on_a_row_of_its_own():
    """How sure the voice is changes at every turn: with it, a lesson told apart by voice was over three times longer."""
    def turn(number, voice, **more):
        return {'id': f'T{number:03d}', 'text': 'a few words', 'start_seconds': number, 'speaker': voice, 'speaker_role': 'UNKNOWN',
                'speaker_role_source': 'unverified', 'speaker_role_confidence': 0.6 + number / 100, **more}

    turns = [turn(1, 'Speaker 1'), turn(2, 'Speaker 1'), turn(3, 'Speaker 2'), turn(4, 'Speaker 1')]
    assert [[row[0], row[3]] for row in _joined([row for item in turns for row in _rows(item)], set())] == [
        ['T001-T002', {'speaker': 'Speaker 1'}], ['T003', {'speaker': 'Speaker 2'}], ['T004', {'speaker': 'Speaker 1'}]]
    known = _rows(turn(5, 'Professor', speaker_role='PROFESSOR', speaker_role_source='diarization'))[0][3]
    assert known['speaker_role'] == 'PROFESSOR' and known['speaker_role_confidence'] == 0.65


def test_an_imported_transcript_is_one_source_on_several_rows(workspace):
    text = '\n'.join(f'[00:{n // 60:02d}:{n % 60:02d}] The professor explains queues, step {n}.' for n in range(900))
    rows = _rows({'id': 'T001', 'text': text})
    assert len(rows) > 10 and {row[0] for row in rows} == {'T001'} and ''.join(row[2] for row in rows) == text
    assert all(len(row[2]) <= 2001 and row[2].startswith('[00:') for row in rows)
    assert ''.join(row[2] for row in _rows({'id': 'S001', 'text': 'word ' * 3000})) == 'word ' * 3000
    # With one passage for the whole recording, an invented turn can only mean that one.
    first = json.loads(json.dumps(FIRST)); first['lessons'][0]['notes']['blocks'][2]['evidence_ids'] = ['S001', 'T031-T032']
    assert not {'unknown_reference', 'no_source'} & set(write(workspace, first))
    assert next(iter(candidate(workspace, 'OPS-L01')['slide_ownership'].values()))['status'] == 'taught'


def test_a_saved_transcript_costs_its_words_not_its_timestamps(tmp_path):
    from mynotes.asr import timestamp, write_transcript_text
    said = [('UNKNOWN', 'so the rate is 0.05', None), ('UNKNOWN', 'and K is 10: remember it', ['x']), ('Professor', '[laughs] right?', None),
            ('Professor', 'yes.', None), ('UNKNOWN', 'thank you', None)] * 40
    path = tmp_path / 'lesson.txt'
    write_transcript_text(path, {'segments': [{'start': timestamp(4 * n), 'end': timestamp(4 * n + 4), 'speaker': speaker, 'text': text, 'uncertainty_codes': codes}
                                              for n, (speaker, text, codes) in enumerate(said)]})
    whole = path.read_text(); sent = ''.join(row[2] for row in _rows({'id': 'T001', 'text': whole}))
    lines = sent.splitlines()
    assert len(sent) < 0.5 * len(whole) and len(lines) == len(said)
    assert all(line.endswith(text) and ('[passaggio incerto] ' in line) == bool(codes) for line, (_, text, codes) in zip(lines, said))
    assert lines[:6] == ['[min 0] UNKNOWN: so the rate is 0.05', '[passaggio incerto] and K is 10: remember it', 'Professor: [laughs] right?', 'yes.',
                         'UNKNOWN: thank you', 'so the rate is 0.05']
    assert lines[15].startswith('[min 1] ') and sent.count('[min ') == 14
    other = '[00:00:01] The professor explains.\n12:30 lunch: soup'  # Written by another program: as it is.
    assert _rows({'id': 'T001', 'text': other})[0][2] == other


def test_short_turns_share_a_row_without_losing_words_or_doubts():
    turns = [{'id': f'T{n:03d}', 'text': f'word {n}', 'start_seconds': 4 * n} for n in range(1, 101)]
    turns[9].update(uncertainty_codes=['engine_disagreement'])
    turns[59].update(speaker='Professor', speaker_role='PROFESSOR'); turns[60].update(speaker='Professor', speaker_role='PROFESSOR')
    turns.append({'id': 'S001', 'text': 'A slide', 'page': 1}); turns.append({'id': 'S002', 'text': 'Another', 'page': 2})
    rows = _joined([row for turn in turns for row in _rows(turn)], {'T001', 'T081'})  # T081 opens a second lesson.
    assert ' '.join(row[2] for row in rows) == ' '.join(turn['text'] for turn in turns)
    assert [i for row in rows for i in spread(row[0])] == [turn['id'] for turn in turns] and len(rows) < 15
    named = {row[0]: row for row in rows}
    assert named['T010'][3]['uncertainty_codes'] and named['T011-T059'][1] == 44 and named['S001'][2] == 'A slide'
    assert named['T060-T061'][3]['speaker'] == 'Professor' and any(row[0].startswith('T081') for row in rows)


def test_long_sources_reach_agy_whole_and_in_small_files(workspace, tmp_path, monkeypatch):
    requests = []
    class Reader:
        def generate(self, request):
            requests.append(request); return ProviderResponse(json.loads(json.dumps(FIRST)), 'agy', 'test-model', 'medium')
    notes_run.run_notes(workspace, 'OPS', [1], provider='agy', provider_adapter=Reader())
    request = requests[0]; text = 'A sentence of the lecture. ' * 4000
    next(row for row in request.source_pack['evidence'] if row['id'] == 'T001').update(text=text, content=text)
    monkeypatch.setattr(providers, 'provider_executable', lambda *a, **kw: '/bin/agy')
    assert '--json-schema' not in agy_progressive.command(request, request.response_schema, tmp_path / 'log')
    assert json.dumps(answer_schema(), separators=(',', ':')) in instructions(request)  # Agy answers in words: nothing else tells it the fields.
    prompt = staged_context(request, tmp_path)
    files = sorted((tmp_path / 'request-inputs').rglob('*.jsonl'))
    assert len(prompt.encode()) < 32000 and all(path.stat().st_size <= 20000 for path in files)
    assert json.loads(prompt.splitlines()[-1]) == {str(files[0].parent): [path.name for path in files]}  # Each folder is stated once.
    rows = [json.loads(line) for path in files for line in path.read_text().splitlines()]
    assert ''.join(row[2] for row in rows if row[0] == 'T001') == text
    assert {row[0] for row in rows} == {row['id'] for row in request.source_pack['evidence']}


def test_a_return_to_an_earlier_slide_is_news_not_a_second_explanation(workspace):
    second = workspace.runs_dir / 'OPS-L02/source_pack.json'  # The same deck is attached to both lessons.
    first, pack = json.loads((workspace.runs_dir / 'OPS-L01/source_pack.json').read_text()), json.loads(second.read_text())
    pack.update(evidence=[row for row in first['evidence'] if row['id'].startswith('S')] + pack['evidence'], sources=first['sources'])
    second.write_text(json.dumps(pack))
    write(workspace, FIRST)
    points = write(workspace, {'lessons': [lesson('OPS-L02', passage('A second case about queues.', 'S001', 'T001'), passage('Priority rules.', 'S003', 'T001'),
                                                  passage('An unspoken detail.', 'S004'))], 'slides_not_explained': []}, [2])
    assert not points
    saved = candidate(workspace, 'OPS-L02')
    roles = {b['text']: (b.get('coverage_role'), b.get('prior_lecture_id')) for b in saved['notes']['blocks'] if b['kind'] == 'paragraph'}
    assert roles['A second case about queues.'] == ('new_insight', 'OPS-L01') and roles['Priority rules.'] == ('full', None)
    assert any(text.endswith('An unspoken detail.') and text != 'An unspoken detail.' for text in roles)  # Labelled as slide material.
    assert pages(saved['slide_ownership']) == [3, 4]


@pytest.mark.parametrize('provider', ['codex', 'agy'])
def test_a_placed_figure_nobody_opened_is_a_point(workspace, monkeypatch, provider):
    monkeypatch.setattr(publication, '_render_and_validate', fake_render)
    monkeypatch.setattr(batch_documents, '_render_and_validate', fake_render)
    result, _ = deliver(workspace, monkeypatch, provider, FIRST, [1])
    assert [row['code'] for row in result['warnings']] == ['figure_not_inspected']


def test_a_full_answer_and_its_short_form_settle_the_same_pages(workspace):
    full = {}
    class Writer(IntegratedWriter):
        def generate(self, request):
            response = super().generate(request); full.update(json.loads(json.dumps(response.notes)))
            return response
    def settled():
        return {lecture: {key: (choice['owner'], choice['status']) for key, choice in candidate(workspace, lecture)['slide_ownership'].items()} for lecture in ('OPS-L01', 'OPS-L02')}
    def text(result):
        return [p.text for p in Document(result['publication']['output']).paragraphs]
    def supported(result, request):
        for row in result['lessons']:  # The page and the speech about it stand together, as both contracts ask.
            turns = [i for i in request.batch_context['lesson_evidence'][row['lecture_id']] if i.startswith('T')]
            for block in row['notes']['blocks']:
                if block['kind'] == 'paragraph': block['evidence_ids'] += turns
    first = notes_run.run_notes(workspace, 'OPS', [1, 2], provider='codex', provider_adapter=Writer(supported))
    before, words = settled(), text(first)
    keep = {'kind', 'evidence_ids', *FIELDS}
    short = {'slides_not_explained': [], 'lessons': [{'lecture_id': row['lecture_id'], 'notes': {
        'title': row['notes']['title'], 'blocks': [{k: v for k, v in block.items() if k in keep} for block in row['notes']['blocks']]}} for row in full['lessons']]}
    class Short:
        def generate(self, request): return ProviderResponse(short, 'codex', 'test-model', 'high')
    second = notes_run.run_notes(workspace, 'OPS', [1, 2], provider='codex', provider_adapter=Short(), regenerate=True)
    assert (settled(), text(second)) == (before, words)


@pytest.mark.parametrize('written,read', [('S003', ['S003']), ('T012-T014', ['T012', 'T013', 'T014']), ('T8..T10', ['T008', 'T009', 'T010']),
                                          ('S001, T002 – T003', ['S001', 'T002', 'T003']), ('T009-T007', ['T007', 'T008', 'T009']),
                                          ('t001-t002', ['T001', 'T002']), ('T012-S018', ['T012', 'S018'])])
def test_written_references(written, read):
    assert spread(written) == read


def test_ranges_are_read_back():
    ids = ['S001', 'S002', 'S003', 'S007', 'T009', 'T010']
    assert ranges(ids) == 'S001-S003, S007, T009-T010' and [i for i in spread(ranges(ids))] == ids


def test_every_agent_is_asked_for_the_fields_of_each_block():
    blocks = answer_schema()['properties']['lessons']['items']['properties']['notes']['properties']['blocks']['items']['anyOf']
    assert {row['properties']['kind']['enum'][0]: row['required'][1:] for row in blocks} == {kind: list(fields) for kind, fields in KINDS.items()}


def test_the_reading_list_is_asked_first_can_be_missing_and_stays_out_of_the_notes(workspace):
    """A small model that lists what the professor teaches before it writes leaves out less; Agy can forget it, and the lesson is good all the same."""
    schema = answer_schema()
    assert list(schema['properties'])[0] == 'teaching_points' and 'teaching_points' not in schema['required']
    write(workspace, {**FIRST, 'teaching_points': ['orders vary: demand does']})
    assert 'orders vary: demand does' not in ''.join(path.read_text() for path in workspace.runs_dir.rglob('lecture_notes*.json'))


def test_the_length_follows_the_recording(workspace):
    """Without it Terra wrote two thousand words for any lesson."""
    def asked(words, **style):
        pack = {'evidence': [{'id': 'T001', 'start_seconds': 0, 'text': 'word ' * words}, {'id': 'S001', 'page': 1, 'text': 'slide ' * 9000}]}
        batch = {'progressive_protocol': 3, 'lessons': ['OPS-L01'], 'lesson_evidence': {'OPS-L01': ['T001']}}
        return instructions(ProviderRequest('OPS-L01', {'name': 'Ops'}, {}, RequestedModel('codex', '', '', 'standard'), source_pack=pack, batch_context=batch, style=style))
    assert 'about 12000 words: explained in full it normally takes 2900 to 3800 words' in asked(12000)
    assert 'explained in full' not in asked(2000) and 'explained in full' not in asked(12000, writing_style='concise')


def test_strict_outputs_have_no_field_to_leave_empty():
    schema = _codex_schema(answer_schema())
    notes = schema['properties']['lessons']['items']['properties']['notes']['properties']
    kinds = {kind['properties']['kind']['enum'][0]: kind for kind in notes['blocks']['items']['anyOf']}
    assert set(kinds) == set(KINDS) and notes['blocks']['minItems'] == 1
    for kind in kinds.values():
        assert set(kind['required']) == set(kind['properties']) and '"null"' not in json.dumps(kind)
    def objects(node):
        if isinstance(node, dict):
            if node.get('type') == 'object': yield node
            for value in node.values(): yield from objects(value)
        elif isinstance(node, list):
            for value in node: yield from objects(value)
    assert all(node['additionalProperties'] is False and set(node['required']) == set(node['properties']) for node in objects(schema))


@pytest.mark.parametrize('missing', ['OPS-L01', 'OPS-L02'])
@pytest.mark.parametrize('provider', CLIS)
def test_a_lesson_the_model_left_out_never_holds_back_the_other(workspace, monkeypatch, provider, missing):
    there = 'OPS-L02' if missing == 'OPS-L01' else 'OPS-L01'
    answer = {'lessons': [lesson(there, passage(f'{there} explains why queues form.', 'S001'))], 'slides_not_explained': ['S002-S004']}
    result, _ = deliver(workspace, monkeypatch, provider, answer, [1, 2])
    assert result['status'] == 'COMPLETED_WITH_WARNINGS'
    assert [row['lecture_id'] for row in result['warnings'] if row['code'] == 'lesson_not_written'] == [missing]
    assert [row['lecture_id'] for row in result['delivery']['files'] if row['kind'] == 'standalone'] == [there]
    text = '\n'.join(p.text for p in Document(result['publication']['output']).paragraphs)
    assert f'{there} explains why' in text and f'START {missing}' not in text
    # The missing lesson is one ordinary request away, and the first one stays.
    monkeypatch.setattr(publication, '_render_and_validate', fake_render)
    monkeypatch.setattr(batch_documents, '_render_and_validate', fake_render)
    alone, _ = deliver(workspace, monkeypatch, provider, {'lessons': [lesson(missing, passage(f'{missing} explains the rest.', 'T001'))],
                                                          'slides_not_explained': ['S002-S004']}, [int(missing[-1])])
    text = '\n'.join(p.text for p in Document(alone['publication']['output']).paragraphs)
    assert f'{there} explains why' in text and f'{missing} explains the rest' in text


def test_an_answer_without_any_lesson_asks_for_a_new_generation(workspace):
    from mynotes.note_repair import tidy
    from mynotes.workflow import NewGenerationNeeded
    with pytest.raises(NewGenerationNeeded):
        tidy({'lessons': [{'lecture_id': 'OPS-L01', 'notes': {'title': 'x', 'blocks': []}}]}, {'OPS-L01': ['T001'], 'OPS-L02': ['T002']})


def test_a_short_lesson_with_wrong_references_is_still_a_lesson(workspace):
    from mynotes.note_repair import tidy
    short = {'lessons': [{'lecture_id': 'OPS-L01', 'notes': {'title': 'x', 'blocks': [passage('Queues form when demand varies.', 'S900')]}}]}
    note = tidy(short, {'OPS-L01': ['T001', 'T002', 'S001']})['lessons'][0]['notes']
    assert note['blocks'][0]['text'] == 'Queues form when demand varies.'
    assert [row['issue_code'] for row in note['review_issues']] == ['unknown_reference']


def test_the_name_of_a_kind_is_not_a_passage(workspace):
    from mynotes.note_repair import tidy
    blocks = [{'kind': 'bullets', 'text': 'paragraph', 'items': ['First tool.', 'Second tool.'], 'evidence_ids': ['T001']},
              {'kind': 'paragraph', 'text': 'bullets', 'evidence_ids': ['T001']}, passage('Queues form when demand varies.')]
    note = tidy({'lessons': [{'lecture_id': 'OPS-L01', 'notes': {'title': 'x', 'blocks': blocks}}]}, {'OPS-L01': ['T001', 'T002', 'S001']})['lessons'][0]['notes']
    assert [(block['kind'], block.get('text') or block.get('items')) for block in note['blocks']] == [
        ('bullets', ['First tool.', 'Second tool.']), ('paragraph', 'Queues form when demand varies.')]


def test_a_slide_only_announced_stays_open_in_whichever_lesson(workspace):
    for number in (1, 2):
        lessons = [lesson('OPS-L01', passage('Queues form.', 'S001', 'T001')), lesson('OPS-L02', passage('Stock protects.', 'S002', 'T002'), turn='T002')]
        lessons[number - 1]['notes']['blocks'].insert(3, passage('Next time: the third slide.', 'S003', f'T00{number}'))
        write(workspace, {'lessons': lessons, 'slides_not_explained': ['S003-S004']}, (1, 2))
        assert pages(candidate(workspace, 'OPS-L02')['slide_ownership']) + pages(candidate(workspace, 'OPS-L01')['slide_ownership']) == [2, 1]


@pytest.mark.parametrize('change', [Path.unlink, lambda path: Image.new('RGB', (300, 90), 'black').save(path)])
def test_a_slide_image_that_changes_while_writing_never_wastes_the_answer(workspace, monkeypatch, change):
    write = providers.CodexAdapter.generate
    def generate(self, request):
        response = write(self, request)
        change(workspace.runs_dir / 'OPS-L01/visuals/page.png')
        return response
    monkeypatch.setattr(providers.CodexAdapter, 'generate', generate)
    result, _ = deliver(workspace, monkeypatch, 'codex', FIRST, [1], opens=['S002'], again=False)
    word = next(row['path'] for row in result['delivery']['files'] if row['kind'] == 'standalone')
    assert 'Queues form when demand varies.' in '\n'.join(p.text for p in Document(word).paragraphs)
    assert 'source_changed' in {row['code'] for row in result['warnings']}
