"""Usable text always reaches a Word file; defects become a short list of points."""
from copy import deepcopy
import json
from pathlib import Path
import random
import re
import zipfile

from docx import Document
import pytest

from mynotes import batch_documents, notes_run, office, publication
from mynotes.note_repair import page_list, tidy
from mynotes.providers import ProviderError, notes_schema
from mynotes.review_points import attach, collecting, degrade, drain, summary
from mynotes.workflow import WorkflowError
from test_autonomous_organization import IntegratedWriter, prepared
from test_notes_delivery_regressions import pdf_fixture
from test_publication import fake_render

KINDS = ['overview', 'heading', 'paragraph', 'bullets', 'formula', 'table', 'visual', 'qa', 'recap', 'unknown', None]


@pytest.fixture
def run(tmp_path, monkeypatch):
    monkeypatch.setattr(publication, '_render_and_validate', fake_render)
    monkeypatch.setattr(batch_documents, '_render_and_validate', fake_render)
    def deliver(transform, *, scope='lecture', name='one'):
        root = tmp_path / name; root.mkdir()
        ws = prepared(root)
        config = ws.configuration_store().load(); config['style']['profile']['slide_scope'] = scope
        ws.configuration_store().save(config)
        writer = IntegratedWriter(transform)
        result = notes_run.run_notes(ws, 'OPS', [1, 2], provider='codex', provider_adapter=writer)
        assert result['status'] in {'COMPLETED', 'COMPLETED_WITH_WARNINGS'}, result.get('problem')
        assert len(writer.calls) == 1 and len(result['delivery']['files']) == 3
        result['text'] = {}
        for row in result['delivery']['files']:
            document = Document(row['path'])
            result['text'][row.get('lecture_id', 'course')] = '\n'.join(
                [p.text for p in document.paragraphs] + [c.text for t in document.tables for r in t.rows for c in r.cells])
        return result
    return deliver


def codes(result):
    return {row['code'] for row in result['warnings']}


def corrupt(value, rng, path=()):
    """Break the shape of a random part, as a model or a transport could."""
    choice = rng.choice(['drop', 'null', 'text', 'ids', 'kind', 'markup', 'wrap', 'repeat', 'number'])
    if isinstance(value, dict) and value:
        key = rng.choice(list(value))
        if key in {'lessons', 'notes', 'lecture_id'} or (key == 'blocks' or rng.random() < .6) and isinstance(value[key], (dict, list)):
            corrupt(value[key], rng, (*path, key))
        elif choice == 'drop':
            value.pop(key)
        elif choice == 'ids' and 'evidence_ids' in value:
            value['evidence_ids'] = rng.choice([[], ['S999'], ['S1'], None, 'S001', [None, 7, 'T001'], ['T002', 'T002']])
        elif choice == 'kind' and 'kind' in value:
            value['kind'] = rng.choice(KINDS)
        elif choice == 'markup':
            value[key] = rng.choice(['**open', '[[term:', '[[term:a]] b]]', 'a\\nb', '| a | b |\n| c |', '```', '$\\unknown{x}$', '\x00\x0c text', '\\u00e8'])
        else:
            value[key] = rng.choice([None, '', 7, [], {}, ['x'], [['a', 'b'], ['c']], 'plain text', True])
    elif isinstance(value, list) and value:
        index = rng.randrange(len(value))
        if rng.random() < .75 and isinstance(value[index], (dict, list)):
            corrupt(value[index], rng, (*path, index))
        elif choice == 'repeat':
            value.append(deepcopy(value[index]))
        elif choice in {'drop', 'null'} and path[-1:] != ('lessons',):
            value.pop(index)
        elif path[-1:] != ('lessons',):
            value[index] = rng.choice([None, 'loose text', 3, {}, []])


@pytest.mark.parametrize('seed', range(24))
def test_corrupted_answers_still_reach_an_openable_word(run, seed):
    rng = random.Random(seed)
    kept = {}
    def damage(result, request):
        for row in result['lessons']:
            kept[row['lecture_id']] = f'Sentence that must survive in {row["lecture_id"]}.'
        for _ in range(12):
            corrupt(result, rng)
        for row in result['lessons']:
            blocks = row['notes'].get('blocks')
            row['notes']['blocks'] = [*(blocks if isinstance(blocks, list) else []),
                                      {'kind': 'paragraph', 'text': kept[row['lecture_id']], 'evidence_ids': []}]
    result = run(damage, scope=rng.choice(['all_supplied', 'lecture']))
    for lecture, sentence in kept.items():
        assert sentence in result['text'][lecture] and sentence in result['text']['course']
        assert any(row['code'] == 'no_source' and row['lecture_id'] == lecture for row in result['warnings'])
    # A list that nobody reads protects nobody.
    assert all(row['reason'] for row in result['warnings'])
    assert len(result['warnings']) == len({(row.get('lecture_id'), row['code'], row['reason']) for row in result['warnings']})


def marked(schema, words, path=''):
    """An answer with one unique word in every free text field, also in fields the schema does not have."""
    if 'enum' in schema or 'pattern' in schema:
        return None
    if schema['type'] == 'object':
        row = {key: marked(value, words, f'{path}/{key}') for key, value in schema['properties'].items()}
        return {**{key: value for key, value in row.items() if value is not None},
                'surprise': marked({'type': 'string'}, words, f'{path}/surprise')}
    if schema['type'] == 'array':
        return [row for row in (marked(schema['items'], words, f'{path}[{n}]') for n in range(2)) if row is not None]
    if 'string' in schema['type']:
        number = len(words)
        words[f'{path} {number}'] = 'Zq' + ''.join(chr(97 + int(digit)) for digit in f'{number:03}')
        return words[f'{path} {number}']


def every_word(path):
    """All the text of a Word file, comments included, without the spaces and marks around it."""
    with zipfile.ZipFile(path) as archive:
        parts = [archive.read(name).decode() for name in archive.namelist() if re.fullmatch(r'word/(document|comments)\.xml', name)]
    return ''.join(re.findall(r'<(?:w|m):t(?: [^>]*)?>([^<]*)<', ''.join(parts)))


@pytest.mark.parametrize('ordered', [True, False])
def test_every_returned_word_is_in_the_word_or_named_in_a_point(run, ordered):
    schema, words = notes_schema(), {}
    kinds = schema['properties']['blocks']['items']['properties']['kind']['enum']
    def fill(result, request):
        for row in result['lessons'][:1]:
            blocks = [{**marked(schema['properties']['blocks']['items'], words, f'/blocks/{kind}'), 'kind': kind, 'evidence_ids': ['T001']}
                      for kind in [*kinds, 'an unknown kind']]
            ledgers = {key: row['notes'][key] for key in ('evidence_coverage', 'visual_decisions')}  # Page and figure records, not text.
            fields = {key: value for key, value in schema['properties'].items() if key != 'blocks' and key not in ledgers}
            note = marked({**schema, 'properties': fields}, words)
            row['notes'] = {**note, **ledgers, 'blocks': blocks if ordered else []}
            if not ordered:
                for key in [key for key in words if key.startswith('/blocks')]:
                    words.pop(key)
    result = run(fill)
    assert len(words) > (100 if ordered else 20)
    points = ' '.join(row['reason'] for row in result['warnings'])
    for row in result['delivery']['files']:
        if row.get('lecture_id') != 'OPS-L02':
            text = every_word(row['path']) + points
            assert [key for key, word in words.items() if word not in text] == [], row.get('lecture_id', 'course')


def test_the_lesson_is_not_written_twice():
    paragraph = {'kind': 'paragraph', 'text': 'Pooling the queues reduces the average waiting time.', 'evidence_ids': ['T001']}
    note = {'title': 'Queues', 'summary': 'Pooling reduces waiting.', 'bullets': ['The average waiting time reduces.', 'Pooling costs flexibility.'],
            'blocks': [{'kind': 'overview', 'items': ['1. Pooling'], 'evidence_ids': []}, {'kind': 'heading', 'text': '1.1 Pooling', 'level': 3},
                       {'kind': 'heading', 'text': '5 forces', 'level': 3}, paragraph,
                       {'kind': 'recap', 'text': 'In breve:\n1. Una fila sola\n2. Meno attesa'}]}
    result = tidy({'lessons': [{'lecture_id': 'OPS-L01', 'notes': note}]}, {'OPS-L01': ['T001']})['lessons'][0]['notes']
    assert [block.get('text') or block['items'] for block in result['blocks']] == [
        ['Pooling'], 'Pooling', '5 forces', paragraph['text'], ['Pooling costs flexibility.'], 'In breve:\n1. Una fila sola\n2. Meno attesa']
    assert [row['issue_code'] for row in result['review_issues']] == ['outside_main_text']


def test_a_lesson_without_text_is_never_delivered(tmp_path):
    ws = prepared(tmp_path)
    def empty(result, request):
        result['lessons'][0]['notes'].update(summary='', blocks=[{'kind': 'heading', 'text': 'Only a title', 'evidence_ids': []}])
    result = notes_run.run_notes(ws, 'OPS', [1], provider='codex', provider_adapter=IntegratedWriter(empty))
    assert result['status'] == 'FAILED' and 'non ha un testo da mettere negli appunti' in result['problem']['message']
    assert not list(ws.root.rglob('*.docx'))


def test_a_source_edited_during_the_writing_is_a_point(run, tmp_path):
    def edited(result, request):
        for path in tmp_path.rglob('*.pdf'):
            path.write_bytes(path.read_bytes() + b'%')
    rows = run(edited)['warnings']
    assert [row['reason'].count('versione precedente') for row in rows if row['code'] == 'source_changed'] == [1]


def test_personal_edits_are_kept_and_the_new_version_is_announced(tmp_path, monkeypatch):
    monkeypatch.setattr(publication, '_render_and_validate', fake_render)
    monkeypatch.setattr(batch_documents, '_render_and_validate', fake_render)
    ws = prepared(tmp_path)
    first = notes_run.run_notes(ws, 'OPS', [1, 2], provider='codex', provider_adapter=IntegratedWriter())
    course = Path(first['publication']['output']); document = Document(course)
    written = [b['text'] for b in json.loads((ws.runs_dir / 'OPS-L01/lecture_notes.candidate.json').read_text())['notes']['blocks'] if b['kind'] == 'paragraph']
    passage = next(p for p in document.paragraphs if p.text in written)
    passage.add_run(' My own remark.'); document.save(course)
    def rewritten(result, request):
        for block in result['lessons'][0]['notes']['blocks']:
            if block['kind'] == 'paragraph': block['text'] = 'A different wording of the same explanation.'
    second = notes_run.run_notes(ws, 'OPS', [1, 2], provider='codex', regenerate=True, provider_adapter=IntegratedWriter(rewritten))
    assert 'My own remark.' in '\n'.join(p.text for p in Document(course).paragraphs)
    assert len(second['delivery']['files']) == 3
    assert [row['lecture_id'] for row in second['warnings'] if row['code'] == 'personal_edits_kept'] == ['OPS-L01']


def test_declared_supplement_without_a_passage_is_one_point_not_a_crash(run):
    """The page was in the ledger but no passage cited it: min() of no positions."""
    def ledger_only(result, request):
        note = result['lessons'][0]['notes']
        note['blocks'] = [b for b in note['blocks'] if not (b['kind'] == 'paragraph' and b['evidence_ids'] == ['S002'])]
        result['organization'][1].update(status='supplement', evidence_ids=[])
    result = run(ledger_only)
    rows = [row for row in result['warnings'] if row['code'] == 'slides_not_explained']
    assert [row['lecture_id'] for row in rows] == ['OPS-L01'] and rows[0]['reason'].endswith('(1): deck.pdf p. 2.')


@pytest.mark.parametrize('defect', ['unknown_page', 'duplicate', 'missing', 'unproven_title', 'not_a_list'])
def test_unusable_page_decisions_never_stop_the_lesson(run, defect):
    def wrong(result, request):
        rows = result['organization']
        if defect == 'unknown_page': rows.append({**rows[0], 'canonical_slide_id': 'S900'})
        if defect == 'duplicate': rows.append({**rows[0], 'owner': 'OPS-L02'})
        if defect == 'missing': rows.pop(0)
        if defect == 'unproven_title':
            rows[0].update(status='material', evidence_ids=[],
                           structural_review={'kind': 'title', 'reason': 'Title page', 'image_sha256': '0' * 64})
        if defect == 'not_a_list': result['organization'] = 'none'
    result = run(wrong)
    assert 'source slide S001' in result['text']['OPS-L01']
    assert 'slides_not_explained' not in codes(result)  # The passage is there, whatever the ledger says.


def test_a_later_lesson_cannot_take_a_settled_page(tmp_path, monkeypatch):
    monkeypatch.setattr(publication, '_render_and_validate', fake_render)
    monkeypatch.setattr(batch_documents, '_render_and_validate', fake_render)
    ws = prepared(tmp_path)
    # The same deck is attached to both lessons.
    first, second = (ws.runs_dir / f'OPS-L0{n}/source_pack.json' for n in (1, 2))
    packs = [json.loads(path.read_text()) for path in (first, second)]
    packs[1]['evidence'] = packs[0]['evidence'][:4] + packs[1]['evidence']; packs[1]['sources'] = packs[0]['sources']
    second.write_text(json.dumps(packs[1]))
    assert notes_run.run_notes(ws, 'OPS', [1], provider='codex', provider_adapter=IntegratedWriter())['status'].startswith('COMPLETED')
    before = json.loads((ws.runs_dir / 'OPS-L01/lecture_notes.candidate.json').read_text())['slide_ownership']
    def claims_everything(result, request):
        note = result['lessons'][0]['notes']
        for choice in request.batch_context['ownership']:
            result['organization'].append({'canonical_slide_id': choice['canonical_slide_id'], 'owner': 'OPS-L02',
                                           'status': 'taught', 'reason': 'Claimed again', 'evidence_ids': ['T001']})
        note['blocks'].insert(1, {'kind': 'paragraph', 'text': 'The second lesson returns to the first topic.',
                                  'evidence_ids': ['S001', 'T001'], 'coverage_role': 'full'})
        if not any(b['kind'] == 'overview' for b in note['blocks']):
            note['blocks'].insert(0, {'kind': 'overview', 'items': ['Topic'], 'evidence_ids': ['S001']})
    class Later(IntegratedWriter):
        def generate(self, request):
            # Every page is settled: the synthetic writer needs one page to write about.
            request.batch_context['ownership'][0]['owner'], owner = 'OPS-L02', request.batch_context['ownership'][0]['owner']
            try: return super().generate(request)
            finally: request.batch_context['ownership'][0]['owner'] = owner
    later = notes_run.run_notes(ws, 'OPS', [2], provider='codex', provider_adapter=Later(claims_everything))
    assert later['status'].startswith('COMPLETED'), later.get('problem')
    candidate = json.loads((ws.runs_dir / 'OPS-L02/lecture_notes.candidate.json').read_text())
    assert not set(candidate['slide_ownership']) & set(before)
    assert any('returns to the first topic' in b.get('text', '') for b in candidate['notes']['blocks'])


def test_answer_with_a_provider_error_after_the_text_is_delivered_and_marked(tmp_path, monkeypatch):
    import subprocess
    from PIL import Image
    from mynotes import agy_parts, batch, simple_notes
    monkeypatch.setattr(publication, '_render_and_validate', fake_render)
    monkeypatch.setattr(batch_documents, '_render_and_validate', fake_render)
    ws = prepared(tmp_path); config = ws.configuration_store().load()
    pack_path = ws.runs_dir / 'OPS-L01/source_pack.json'; pack = json.loads(pack_path.read_text())
    image = pack_path.parent / 'slide.png'; Image.new('RGB', (300, 200), 'white').save(image)
    pack['visuals'] = [{'evidence_id': 'S001', 'source_file': 'deck.pdf', 'page': 1, 'image_path': str(image), 'visual_decision': 'candidate'}]
    pack_path.write_text(json.dumps(pack))
    config['providers']['configured']['agy'] = {'model': 'gemini-test', 'effort': 'medium'}; ws.configuration_store().save(config)
    calls, active, stopped = [], [], [True]
    original = simple_notes.generate
    monkeypatch.setattr(simple_notes, 'generate', lambda request: (active.append(request), original(request))[1])
    monkeypatch.setattr('mynotes.providers.provider_executable', lambda name: '/synthetic/' + name)
    monkeypatch.setattr('mynotes.agy_progressive.command', lambda *a: ['synthetic'])
    monkeypatch.setattr(simple_notes, '_stage_agy_writer', lambda *a: None)
    def session(command, prompt, accept, **kwargs):
        calls.append(1)
        envelope = {'status': 'ERROR', 'error': 'connection lost', 'response': json.dumps(IntegratedWriter().generate(active[-1]).notes)}
        events = [{'event': 'init', 'conversation_id': 'one'}, {'event': 'result', 'result': envelope}]
        for event in events: kwargs['on_event'](event)
        assert accept(envelope) is None
        output = '\n'.join(map(json.dumps, events))
        if stopped[0]:
            from mynotes.providers import ProviderCancelledError
            error = ProviderCancelledError('Closed by the user'); error.output = output; error.stderr = ''
            raise error
        return subprocess.CompletedProcess(command, 1, output, '')
    monkeypatch.setattr(agy_parts, 'run_session', session)
    first = notes_run.run_notes(ws, 'OPS', [1, 2], provider='agy')
    assert first['status'] == 'INTERRUPTED'
    # An updated engine works in a new folder. The text was already there:
    # resuming reads it again, with its images, instead of paying twice.
    digest = batch.file_sha256
    monkeypatch.setattr(batch, 'file_sha256', lambda path: 'updated' if Path(path).name == 'providers.py' else digest(path))
    second = notes_run.run_notes(ws, 'OPS', resume=first['batch_id'])
    assert second['status'] == 'COMPLETED_WITH_WARNINGS', second.get('problem')
    assert calls == [1] and 'provider_interrupted' in codes(second)
    assert len(list(ws.runs_dir.glob('_batches/*/generation-checkpoints/*/visuals/*.png'))) == 2


def test_misplaced_text_moves_and_nothing_is_dropped():
    blocks = [{'kind': 'paragraph', 'text': 'caff\\u00e8 [[term:]] ok', 'evidence_ids': ['S1', 'S404']},
              {'kind': 'qa', 'question': 'Why?', 'text': 'Because.', 'evidence_ids': ['S001']},
              {'kind': 'recap', 'answer': 'In short: [[term:mean|means]], [[term:P(A|B)]].', 'evidence_ids': ['S001']},
              {'kind': 'bullets', 'text': 'Prices', 'rows': [['A', 'B'], ['C']], 'evidence_ids': ['S001']},
              {'kind': 'qa', 'question': 'Unanswered?', 'evidence_ids': ['S001']}]
    note = tidy({'lessons': [{'lecture_id': 'ops-l01', 'notes': {'blocks': blocks}}]}, {'OPS-L01': ['S001']})['lessons'][0]['notes']
    assert [b['kind'] for b in note['blocks']] == ['paragraph', 'paragraph', 'table', 'qa', 'recap']
    assert note['blocks'][0]['text'] == 'caffè  ok' and note['blocks'][0]['evidence_ids'] == ['S001']
    assert note['blocks'][2]['rows'] == [['A', 'B'], ['C', '']]
    assert note['blocks'][3]['answer'] == 'Because.' and note['blocks'][4]['text'] == 'In short: [[term:means]], [[term:P(A|B)]].'
    assert {row['issue_code'] for row in note['review_issues']} == {'unknown_reference', 'table_cells', 'question_without_answer'}
    assert any('Unanswered?' in row['reason'] for row in note['review_issues'])


def test_strict_callers_still_get_the_error():
    with pytest.raises(WorkflowError): degrade(WorkflowError('strict'), 'code', 'reason')
    with collecting(False), pytest.raises(WorkflowError): degrade(WorkflowError('strict'), 'code', 'reason')


def test_points_reach_the_lesson_once_and_silent_repairs_stay_silent():
    note = {'blocks': [{'kind': 'paragraph'}, {'kind': 'table'}]}
    with collecting() as outer:
        with collecting():
            degrade(ProviderError('bookkeeping'))
            degrade(ProviderError('cells'), 'table', 'Check the table.', block=note['blocks'][1])
            degrade(ProviderError('cells'), 'table', 'Check the table.', block=note['blocks'][1])
            degrade(ProviderError('pages'), 'pages', 'Pages without text.')
        attach(note)
        assert outer == [] and drain('OPS-L01') == []
    assert [row['reason'] for row in note['review_issues']] == ['Check the table.', 'Pages without text.']
    assert note['blocks'][0]['review_comments'] == ['Pages without text.'] and note['blocks'][1]['review_comments'] == ['Check the table.']


def test_final_list_is_short():
    lesson = {'lecture_id': 'OPS-L01', 'code': 'layout_margin', 'reason': 'Page 3'}
    assert summary([lesson, dict(lesson), {'code': 'layout_margin', 'reason': 'Page 40'}, {'code': 'limits', 'message': 'Limits'}]) == [
        lesson, {'code': 'limits', 'message': 'Limits', 'reason': 'Limits'}]
    assert page_list([{'source_file': '/x/deck.pdf', 'page': p} for p in (9, 1, 2, 3)] + [{'source_file': 'b.pdf', 'page': 1}]) == 'b.pdf p. 1; deck.pdf p. 1–3, 9'
    assert page_list([{'source_file': 'deck.pdf', 'page': p} for p in range(1, 40, 2)]) == 'deck.pdf p. 1, 3, 5, 7, 9, 11 e altre'


@pytest.mark.parametrize('x,text,code', [(540, 'Outside the margin', 'layout_margin'), (50, '', 'layout_empty_page')])
def test_layout_defects_are_points_with_the_page(tmp_path, monkeypatch, x, text, code):
    pdf = tmp_path / 'render.pdf'; pdf_fixture(pdf, x=x, text=text)
    monkeypatch.setattr(publication, '_soffice', lambda: 'fixture-renderer')
    monkeypatch.setattr(publication, 'convert_to_pdf', lambda *a, **k: pdf)
    with collecting():
        assert publication._render_and_validate(tmp_path / 'input.docx', tmp_path)['pages']
        row, = drain('OPS-L01')
    assert row['code'] == code and 'pagina 1' in row['reason']


def test_the_same_lesson_is_converted_once_and_keeps_its_points(tmp_path, monkeypatch):
    made = []
    def convert(_soffice, docx, output_dir, **_):
        output_dir.mkdir(parents=True, exist_ok=True); made.append(docx.name)
        pdf_fixture(output_dir / f'{docx.stem}.pdf', x=540, text='Outside the margin'); return output_dir / f'{docx.stem}.pdf'
    monkeypatch.setattr(publication, '_soffice', lambda: 'fixture-renderer')
    monkeypatch.setattr(publication, 'convert_to_pdf', convert)
    def lesson(name, words, title='Notes'):
        document = publication._new_document({'code': 'OPS', 'name': 'Operations'}, {}); document.add_paragraph(words)
        publication._new_numbered_list(document)  # Each list gets a random name, which nobody sees.
        document.core_properties.title = title; document.save(tmp_path / f'{name}.docx'); return tmp_path / f'{name}.docx'
    def codes(path):
        with collecting():
            result = publication._render_and_validate(path, tmp_path / path.stem)
            assert Path(result['pdf']).is_file() and Path(result['pdf']).stem == path.stem and result['pages']
            return [row['code'] for row in drain()]
    assert codes(lesson('one', 'Same words.')) == codes(lesson('two', 'Same words.', 'Saved later')) == ['layout_margin']
    assert made == ['one.docx']
    assert codes(lesson('three', 'Other words.')) == ['layout_margin'] and made == ['one.docx', 'three.docx']
    Path(tmp_path / 'three/three.pdf').unlink()  # A page count without its PDF proves nothing: convert again.
    codes(lesson('four', 'Other words.')); assert made[-1] == 'four.docx'


def test_missing_office_is_a_point_but_a_document_it_rejects_still_blocks(tmp_path, monkeypatch):
    monkeypatch.setattr(publication, '_soffice', lambda: None)
    with collecting():
        assert publication._render_and_validate(tmp_path / 'input.docx', tmp_path)['pdf'] is None
        assert [row['code'] for row in drain()] == ['layout_not_checked']
    def broken(*args, **kwargs): raise office.OfficeError('source file could not be loaded')
    monkeypatch.setattr(publication, '_soffice', lambda: 'fixture-renderer')
    monkeypatch.setattr(publication, 'convert_to_pdf', broken)
    with collecting(), pytest.raises(publication.PublicationError, match='could not be loaded'):
        publication._render_and_validate(tmp_path / 'input.docx', tmp_path)


def test_a_block_that_cannot_be_laid_out_keeps_its_words():
    document = publication._new_document({'code': 'OPS', 'name': 'Operations'}, {})
    blocks = [{'kind': 'paragraph', 'text': 'Before.', 'evidence_ids': []},
              {'kind': 'table', 'rows': [['a', 'b'], ['c']], 'evidence_ids': []},
              {'kind': 'visual', 'visual_id': 'S009', 'text': 'Caption kept.', 'evidence_ids': []},
              {'kind': 'paragraph', 'text': r'Then $\oops{x}$ and $x_{1$ stay.', 'evidence_ids': []}]
    with collecting():
        publication.append_note_blocks(document, {'blocks': blocks}, {'visuals': []})
        points = drain()
    text = '\n'.join(p.text for p in document.paragraphs)
    assert all(part in text for part in ('Before.', 'a | b', 'Caption kept.', '$x_{1$', 'stay.'))
    assert {row['code'] for row in points} == {'plain_text', 'figure_missing', 'formula'}
    assert len(list(document.comments)) == 3


@pytest.mark.parametrize('source,symbols', [(r'a \qquad \eta \oplus \bar{x} \iff y', 'η⊕⇔'), (r'x \, y \; z', 'xyz'), (r'x \Longleftrightarrow \dfrac{4}{3}', '⟺43'), (r'\varphi \leftarrow \nabla f', 'φ←∇')])
def test_common_symbols_are_native_equations(source, symbols):
    document = Document(); publication.append_equation(document, source)
    text = ''.join(node.text or '' for node in document.element.iter() if node.tag.endswith('}t'))
    assert all(symbol in text for symbol in symbols) and '\\' not in text and ',' not in text and ';' not in text
