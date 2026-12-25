"""Defects found by an independent review of the notes engine, one case each."""
import json
import subprocess
import zipfile

from docx import Document
from lxml import etree
import pytest

from mynotes import batch_documents, notes_run, providers, publication
from mynotes.course_update import _own_comments
from mynotes.providers import ProviderResponse
from mynotes.simple_notes import usable_answer
from mynotes.note_repair import name_slides, tidy
from mynotes.sourcepack import build_source_pack
from test_autonomous_organization import IntegratedWriter, prepared
from test_publication import fake_render

W = '{http://schemas.openxmlformats.org/wordprocessingml/2006/main}'


@pytest.fixture
def workspace(tmp_path, monkeypatch):
    monkeypatch.setattr(publication, '_render_and_validate', fake_render)
    monkeypatch.setattr(batch_documents, '_render_and_validate', fake_render)
    return prepared(tmp_path)


def write(workspace, transform=None, lessons=(1, 2), **options):
    writer = IntegratedWriter(transform or (lambda result, request: None))
    result = notes_run.run_notes(workspace, 'OPS', None if 'resume' in options else list(lessons),
                                 provider='codex', provider_adapter=writer, **options)
    return result, len(writer.calls)


def course_text(result):
    return '\n'.join(p.text for p in Document(result['publication']['output']).paragraphs)


def test_two_lessons_with_sources_that_are_not_slides(workspace, tmp_path):
    for number in (1, 2):
        handout = Document(); handout.add_paragraph(f'Handout {number}: queues explain waiting times.')
        handout.save(tmp_path / f'handout{number}.docx')
        (tmp_path / f'l{number}.txt').write_text(f'Today topic {number}: queues and waiting times.\n')
        build_source_pack(workspace, f'OPS-L0{number}', audio=None, transcript_path=tmp_path / f'l{number}.txt',
                          materials=[tmp_path / f'handout{number}.docx'])
    class Writer:
        def generate(self, request):
            def block(kind, lecture, **fields):
                return {'kind': kind, 'coverage_role': 'full', 'evidence_ids': request.batch_context['lesson_evidence'][lecture][:2], **fields}
            return ProviderResponse({'organization': [], 'lessons': [{'lecture_id': lecture, 'notes': {
                'title': lecture, 'summary': '', 'bullets': [], 'table': [], 'formula': None, 'formulas': [], 'sections': [],
                'evidence_coverage': [], 'visual_decisions': [], 'model_knowledge': [], 'review_questions': [],
                'blocks': [block('overview', lecture, items=['Queues']), block('paragraph', lecture, text=f'Full explanation of {lecture}.'),
                           block('qa', lecture, question='Why?', answer='Because.'), block('recap', lecture, text=f'In short, {lecture}.')]}}
                for lecture in request.batch_context['lessons']]}, 'codex', 'test-model', 'high')
    result = notes_run.run_notes(workspace, 'OPS', [1, 2], provider='codex', provider_adapter=Writer())
    assert result['status'].startswith('COMPLETED'), result.get('problem')


def test_the_same_unsourced_passage_in_two_lessons_is_a_point(workspace):
    def repeat(result, request):
        for row in result['lessons']:
            row['notes']['blocks'].insert(1, {'kind': 'paragraph', 'text': 'The same sentence in both lessons, word by word.', 'evidence_ids': []})
    result, _ = write(workspace, repeat)
    assert 'repeated_passage' in {row['code'] for row in result['warnings']}


def test_a_refusal_never_replaces_a_good_lesson(workspace):
    good, _ = write(workspace)
    before = course_text(good)
    def refuse(result, request):
        for row in result['lessons']:
            row['notes'].update(blocks=[], summary='I cannot complete this request: the files could not be opened.')
    result, _ = write(workspace, refuse, regenerate=True)
    assert result['status'] == 'FAILED' and 'could not be opened' in result['problem']['message']
    assert result['problem']['next_action'].endswith('--regenerate') and course_text(good) == before


def test_slides_the_model_never_mentions_are_named(workspace):
    def forget(result, request):
        result['organization'] = []
        note = result['lessons'][1]['notes']
        note['blocks'] = [{**block, 'evidence_ids': ['T002']} for block in note['blocks']]
    result, _ = write(workspace, forget)
    assert [row['lecture_id'] for row in result['warnings'] if row['code'] == 'slides_not_mentioned'] == ['OPS-L02']


def test_an_unforeseen_error_leaves_a_stopped_job(workspace, monkeypatch):
    monkeypatch.setattr(notes_run, 'update_course', lambda *a, **k: (_ for _ in ()).throw(zipfile.BadZipFile('not a Word file')), raising=False)
    monkeypatch.setattr('mynotes.course_update.update_course', lambda *a, **k: (_ for _ in ()).throw(zipfile.BadZipFile('not a Word file')))
    result, _ = write(workspace)
    assert result['status'] not in {'GENERATING', 'RUNNING'} and result['problem']['kind'] == 'BadZipFile'


def test_short_lesson_names_are_matched_by_number(workspace):
    def rename(result, request):
        for row in result['lessons']:
            row['lecture_id'] = row['lecture_id'].replace('L0', 'L')
        result['lessons'].reverse()
        for row in result.get('organization', []):
            row['owner'] = 'OPS-L01' if row['owner'].endswith('1') else 'OPS-L02'
    result, _ = write(workspace, rename)
    assert 'lesson_name' not in {row['code'] for row in result['warnings']}
    text = course_text(result)
    assert text.index('Lecture OPS-L01 explains') < text.index('START OPS-L02') < text.index('Lecture OPS-L02 explains')


def test_tool_notes_and_a_wrong_issue_list_stay_out_of_the_lesson(workspace):
    def add(result, request):
        result['lessons'][0]['notes'].update(thoughts='First I will scan the transcript.', review_issues='none')
    result, _ = write(workspace, add)
    assert 'scan the transcript' not in course_text(result)
    assert any('scan the transcript' in row['reason'] for row in result['warnings'])


@pytest.mark.parametrize('provider,failure', [('codex', 'reconnected'), ('codex', 'failed after'), ('claude', 'error'), ('claude', 'exit code')])
def test_a_complete_answer_survives_a_provider_failure(workspace, monkeypatch, provider, failure):
    store = workspace.configuration_store(); config = store.load()
    config['providers']['configured'][provider] = {'model': 'test-model', 'effort': 'medium'}; store.save(config)
    monkeypatch.setattr(providers, 'provider_executable', lambda name, **_: '/synthetic/' + name)
    requests, calls, real = [], [], subprocess.run
    adapter = providers.CodexAdapter if provider == 'codex' else providers.ClaudeAdapter
    generate = adapter.generate
    monkeypatch.setattr(adapter, 'generate', lambda self, request: requests.append(request) or generate(self, request))
    def run(command, **options):
        if not str(command[0]).startswith('/synthetic/'):
            return real(command, **options)
        calls.append(command)
        notes = IntegratedWriter().generate(requests[-1]).notes
        if provider == 'claude':
            answer = {'subtype': 'success' if failure == 'exit code' else 'error_during_execution', 'is_error': failure == 'error', 'structured_output': notes}
            return subprocess.CompletedProcess(command, int(failure == 'exit code'), json.dumps(answer), '')
        open(command[command.index('--output-last-message') + 1], 'w').write(json.dumps(notes))
        message = {'type': 'item.completed', 'item': {'type': 'agent_message', 'text': json.dumps(notes)}}
        events = ([{'type': 'error', 'message': 'Reconnecting... 1/5'}, message, {'type': 'turn.completed'}] if failure == 'reconnected'
                  else [message, {'type': 'turn.failed', 'error': {'message': 'stream disconnected'}}])
        return subprocess.CompletedProcess(command, int(failure == 'failed after'), '\n'.join(map(json.dumps, events)), '')
    monkeypatch.setattr(providers, 'run_leashed', run)
    result = notes_run.run_notes(workspace, 'OPS', [1, 2], provider=provider)
    if failure != 'reconnected':
        assert 'provider_interrupted' in {row['code'] for row in result['warnings']}
    assert result['status'].startswith('COMPLETED') and len(calls) == 1, result.get('problem')


def test_an_answer_typed_by_hand_keeps_every_word():
    blocks = [{'kind': 'paragraph', 'text': 'The "bias", or "offset": $\\theta$, $\\nu$, $\\frac{1}{2}$, \\alpha; don\'t say "error"', 'evidence_ids': ['T001']},
              {'kind': 'bullets', 'items': ['A "fast" rule', 'Second\nline, 5$\nand 6$'], 'evidence_ids': ['T001']},
              {'kind': 'formula', 'label': 'Gradient', 'expression': '\\nabla f \\neq \\beta \\to \\rho', 'evidence_ids': ['T001']}]
    answer = {'lessons': [{'lecture_id': 'OPS-L01', 'notes': {'title': 'Queues', 'blocks': blocks}}], 'slides_not_explained': []}
    right = json.dumps(answer)
    careless = right.replace('\\\\', '\\').replace('\\"', '"').replace("don't", "don\\'t")
    with pytest.raises(ValueError):
        json.loads(careless)
    for text in (right, careless, right.replace('\\\\', '\\'), f'```json\n{careless}\n```'):
        assert usable_answer([{'status': 'SUCCESS', 'response': text}])[0] == answer


def test_one_forgotten_brace_does_not_cost_a_new_request():
    blocks = [{'kind': 'paragraph', 'text': 'Queues [and] {stacks}', 'evidence_ids': ['T001']}, {'kind': 'bullets', 'items': ['One', 'Two'], 'evidence_ids': ['T001']}]
    answer = {'lessons': [{'lecture_id': 'OPS-L01', 'notes': {'title': 'Queues', 'blocks': blocks}}], 'slides_not_explained': ['S002']}
    right = json.dumps(answer)
    read = lambda text: usable_answer([{'status': 'SUCCESS', 'response': text}])
    for forgotten in (right.replace(']}}],', ']}],'), right.replace('["T001"]}]}}', '["T001"]]}}')):  # The lesson's own, the last block's.
        assert forgotten != right and read(forgotten)[0] == answer
    # The bracket of a list that ends where the next name begins: a real answer of 13,000 tokens was thrown away for it.
    for forgotten in (right.replace(']}}], "slides', ']}}, "slides'), json.dumps(answer, indent=1).replace('  }\n ],\n "slides', '  }\n ,\n "slides'),
                      right.replace('"items": ["One", "Two"],', '"items": ["One", "Two",')):
        assert forgotten not in (right, json.dumps(answer, indent=1)) and read(forgotten)[0] == answer
    # Two forgotten, one too many, or an answer cut there: what was meant is a guess.
    for text in (right.replace('}]}}],', ']}],'), right.replace(']}}],', ']}],', 1)[:-3], right.replace(']}}],', ']]}}],'), right.replace('"Two"]', '"Two"]]'),
                 right.replace(']}}], "slides', ']}, "slides'), right.replace('"Two"],', '"Two",').replace(']}}], "slides', ']}}, "slides')):
        assert text != right and read(text) is None, text


def test_the_shape_the_tool_refused_is_put_right_here():
    rows = [['Model', 'Year'], ['GPT-1', '2018']]
    answer = [{'type': 'heading', 'level': 3, 'text': 'Models'}, {'type': 'paragraph', 'text': 'The professor compares the models by year.', 'evidence_ids': ['T001']},
              {'kind': 'table', 'headers': rows[0], 'rows': json.dumps(rows[1:]), 'evidence_ids': ['T001']},
              {'kind': 'table', 'label': 'Years', 'rows': json.dumps(rows), 'evidence_ids': ['T001']}, {'kind': 'formula', 'expression': 'W+BA', 'evidence_ids': ['T001']}]
    blocks = tidy({'lessons': [{'lecture_id': 'OPS-L01', 'notes': {'title': 'Models', 'blocks': answer}}]}, {'OPS-L01': ['T001']})['lessons'][0]['notes']['blocks']
    assert [block['kind'] for block in blocks] == ['heading', 'paragraph', 'table', 'table', 'formula']
    assert blocks[2]['rows'] == blocks[3]['rows'] == rows and 'label' not in blocks[2]


def test_a_figure_cites_the_slide_it_comes_from():
    answer = [{'kind': 'paragraph', 'text': 'The professor explains the cost curve step by step.', 'evidence_ids': ['T001']},
              {'kind': 'visual', 'visual_id': 'S002', 'text': 'The cost curve'}, {'kind': 'visual', 'visual_id': 'S003', 'text': 'The same curve later', 'evidence_ids': ['T001']}]
    blocks = tidy({'lessons': [{'lecture_id': 'OPS-L01', 'notes': {'title': 'Costs', 'blocks': answer}}]}, {'OPS-L01': ['T001', 'S002', 'S003']})['lessons'][0]['notes']['blocks']
    assert [block['evidence_ids'] for block in blocks] == [['T001'], ['S002'], ['T001', 'S003']]


def test_the_student_reads_the_number_of_a_slide_and_never_its_code():
    pages = {'S027': 7, 'S028': 8, 'S029': 9, 'S100': 40, 'S101': 41}
    said = {'Decay (slide S027), steps (S028).': 'Decay (slide 7), steps (slide 8).',
            'Vedi le slide S027 e S028, poi S029-S100.': 'Vedi le slide 7 e 8, poi slide 9-40.',
            'Nella diapositiva S101.': 'Nella diapositiva 41.', 'Slides S027, S028 and S029': 'Slides 7, 8 and 9',
            'The Mercedes S100 and AWS S3.': 'The Mercedes S100 and AWS S3.', 'Slide S999 is not there.': 'Slide S999 is not there.'}
    blocks = [{'kind': 'paragraph', 'text': text, 'evidence_ids': ['S027']} for text in said]
    blocks += [{'kind': 'table', 'rows': [['S027', '1']], 'evidence_ids': ['S028']}, {'kind': 'visual', 'visual_id': 'S029', 'text': 'From S029', 'evidence_ids': ['S029']},
               {'kind': 'formula', 'expression': 'S027 + 1', 'label': 'Decay, S027', 'evidence_ids': []}]
    named = name_slides({'blocks': blocks}, pages)['blocks']
    assert [block['text'] for block in named[:len(said)]] == list(said.values()) and named[0]['evidence_ids'] == ['S027']
    assert named[-3] == {'kind': 'table', 'rows': [['slide 7', '1']], 'evidence_ids': ['S028']}
    assert named[-2] == {'kind': 'visual', 'visual_id': 'S029', 'text': 'From slide 9', 'evidence_ids': ['S029']}
    assert (named[-1]['expression'], named[-1]['label']) == ('S027 + 1', 'Decay, slide 7')


def test_an_answer_inside_prose_is_read_and_a_cut_one_is_not():
    answer = json.dumps({'lessons': [{'lecture_id': 'OPS-L01', 'notes': {'blocks': [{'kind': 'paragraph', 'text': 'Queues.'}]}}]})
    for text in (f'```json\n{answer}\n```', f'Here are the notes: {answer}', f'{answer}\nDone.'):
        assert usable_answer([{'status': 'SUCCESS', 'response': text}])[0]['lessons'][0]['lecture_id'] == 'OPS-L01'
    assert usable_answer([{'status': 'SUCCESS', 'response': 'Here: ' + answer[:-3]}]) is None
    assert usable_answer([{'status': 'SUCCESS', 'response': 'Here: ' + answer[:-3].replace('Queues.', 'The "best" \\alpha.')}]) is None
    assert usable_answer([{'status': 'SUCCESS', 'response': '{"lessons": [{"lecture_id": "OPS-L01", "notes": {"blocks": []}}]}'}]) is None


def test_deleting_a_mynotes_comment_is_not_a_personal_edit(workspace):
    def unknown_source(result, request):
        result['lessons'][0]['notes']['blocks'][1]['evidence_ids'].append('S999')
    first, _ = write(workspace, unknown_source)
    path = first['publication']['output']
    assert _own_comments(Document(path))
    with zipfile.ZipFile(path) as archive:
        parts = {name: archive.read(name) for name in archive.namelist()}
    body = etree.fromstring(parts['word/document.xml'])
    for mark in list(body.iter(W + 'commentReference', W + 'commentRangeStart', W + 'commentRangeEnd')):
        gone = mark.getparent() if mark.tag.endswith('Reference') else mark
        gone.getparent().remove(gone)
    parts['word/document.xml'] = etree.tostring(body)
    with zipfile.ZipFile(path, 'w', zipfile.ZIP_DEFLATED) as archive:
        for name, content in parts.items():
            archive.writestr(name, content)
    def rewrite(result, request):
        for row in result['lessons']:
            for block in row['notes']['blocks']:
                if block['kind'] == 'paragraph':
                    block['text'] = 'Second version. ' + block['text']
    second, _ = write(workspace, rewrite, regenerate=True)
    assert second['publication']['status'] == 'PUBLISHED' and 'Second version. Lecture OPS-L01' in course_text(second)


@pytest.mark.parametrize('model,effort,flags', [
    ('gemini-4-hydrogen-medium', 'medium', ['--model', 'gemini-4-hydrogen-medium']),
    ('gemini-4-hydrogen-high', 'medium', ['--model', 'gemini-4-hydrogen-high']),
    ('gemini-pro-orchestrator', 'high', ['--model', 'gemini-pro-orchestrator', '--effort', 'high'])])
def test_agy_gets_no_second_effort(model, effort, flags):
    # Agy 1.6.3: "--effort is not supported for model ..." and "conflicts with --effort=medium".
    assert providers.provider_override_flags(providers.RequestedModel('agy', model, effort, 'standard')) == flags


def test_a_model_agy_no_longer_offers_costs_nothing_and_says_what_to_do(workspace, monkeypatch):
    store = workspace.configuration_store(); config = store.load()
    config['providers']['configured']['agy'] = {'model': 'gemini-3.8-flash-high', 'effort': 'high'}; store.save(config)
    monkeypatch.setattr(providers, 'provider_executable', lambda name, **_: '/synthetic/' + name)
    def session(args, prompt, accept, **options):
        accept({'status': 'ERROR', 'response': '', 'error': 'invalid model selection (--model "gemini-3.8-flash-high"): not recognized'})
        return subprocess.CompletedProcess(args, 1, '', '')
    monkeypatch.setattr('mynotes.agy_parts.run_session', session)
    result = notes_run.run_notes(workspace, 'OPS', [1], provider='agy')
    assert result['status'] == 'FAILED' and 'non offre più il modello scelto' in result['problem']['message']
    assert not list((workspace.runs_dir / '_batches').glob('*/invocation-guards/*')) and not list(workspace.runs_dir.glob('_batches/invocation-guards/*'))


@pytest.mark.parametrize('recap,wrong', [
    ('LLMs learn from large text collections through self-supervised prediction. They turn text into tokens and use attention to interpret them in context.', True),
    ('Gli LLM apprendono da grandi quantità di testo e lo trasformano in token. Embedding e attention mechanism adattano il significato al contesto della frase.', False)])
def test_a_short_recap_in_the_wrong_language_is_a_point(workspace, recap, wrong):
    def set_recap(result, request):
        next(block for block in result['lessons'][0]['notes']['blocks'] if block['kind'] == 'recap')['text'] = recap
    configuration = workspace.configuration_store().load()
    configuration['style']['profile']['recap_language'] = 'it'; workspace.configuration_store().save(configuration)
    result, _ = write(workspace, set_recap)
    assert any(row['lecture_id'] == 'OPS-L01' and 'riepilogo sembra in inglese' in row['reason'] for row in result['warnings']) is wrong


def test_the_reason_of_a_figure_is_never_its_caption(tmp_path):
    from PIL import Image
    image = tmp_path / 'slide.png'; Image.new('RGB', (200, 100), 'white').save(image)
    pack = {'evidence': [{'id': 'S001', 'kind': 'slide', 'content': '1\nTransformer architecture\nAttention is all you need', 'source_file': 'deck.pdf', 'page': 1}],
            'visuals': [{'evidence_id': 'S001', 'image_path': str(image), 'source_file': 'deck.pdf', 'page': 1}]}
    note = {'blocks': [{'kind': 'visual', 'visual_id': 'S001', 'evidence_ids': ['S001'], 'coverage_role': 'full'}],
            'visual_decisions': [{'evidence_id': 'S001', 'decision': 'include', 'inspected': False, 'reason': 'Not inspected, should not be included.'}]}
    document = publication._new_document({'code': 'OPS', 'name': 'Operations'}, {})
    publication.append_note_blocks(document, note, pack)
    text = '\n'.join(p.text for p in document.paragraphs)
    assert 'Transformer architecture' in text and 'should not be included' not in text
