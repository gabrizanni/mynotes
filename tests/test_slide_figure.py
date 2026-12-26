"""In the notes a figure is the graph alone where that is certain, the whole slide where it is not."""
from __future__ import annotations

import io
import json
import random
from pathlib import Path

import pytest
from PIL import Image
from pptx import Presentation

from mynotes import extraction, extraction_cache, publication, slide_figure

WIDTH, HEIGHT = 720, 405
RED, GREEN, BLUE, BLACK = (0.8, 0, 0), (0, 0.6, 0), (0, 0, 0.8), (0, 0, 0)  # Of the slide are red, of its figure the others.
BODY = 'Demand moves from one month to the next and the stock follows it'


def words(x, top, text, size=16, colour=BLACK):
    r, g, b = colour
    return f'BT {r} {g} {b} rg /F1 {size} Tf {x} {HEIGHT - top - size * 0.8} Td ({text}) Tj ET'


def box(left, top, right, bottom, colour=BLUE):
    r, g, b = colour
    return f'{r} {g} {b} rg {left} {HEIGHT - bottom} {right - left} {bottom - top} re f'


def picture(left, top, right, bottom, name):
    return f'q {right - left} 0 0 {bottom - top} {left} {HEIGHT - bottom} cm /{name} Do Q'


def chart(left, top, right, bottom):
    """Axes, bars, the numbers over them, the names under them, a legend and the source."""
    step = (right - left) / 5
    drawn = [box(left, top + 14, left + 1.5, bottom, BLACK), box(left, bottom - 1.5, right, bottom, BLACK)]
    for bar in range(4):
        x, high = left + 10 + bar * step, top + 20 + (3 - bar) * (bottom - top) / 6
        drawn += [box(x, high, x + step / 2, bottom - 1.5), words(x, high - 11, str(10 + bar), 9, GREEN), words(x, bottom + 3, f'Q{bar + 1}', 9, GREEN)]
    return [*drawn, box(right - 60, top, right - 52, top + 8, GREEN), words(right - 48, top, 'Stock', 9, GREEN),
            words(left, bottom + 18, 'Source: invented numbers', 8, GREEN)]


def furniture(number, title='What the stock does'):
    return [words(40, 16, title, 26, RED), box(0, 397, WIDTH, HEIGHT, RED), picture(650, 10, 700, 34, 'Logo'),
            words(690, 380, str(number), 10, RED), words(40, 380, 'A course of nobody', 10, RED)]


BULLETS = [words(40, 90 + 30 * row, text, 16, RED) for row, text in enumerate(('\\225 Orders come late', '\\225 The stock grows', '\\225 Then it is sold'))]


def write(path, *slides, images=()):
    logo = Image.new('RGB', (50, 24), (204, 0, 0))
    names, objects = [], [b'<< /Type /Catalog /Pages 2 0 R >>', b'', b'<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>']
    for name, image in (('Logo', logo), *images):
        data = io.BytesIO()
        image.save(data, 'JPEG', quality=95)
        objects.append(b'<< /Type /XObject /Subtype /Image /Width %d /Height %d /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length %d >>\nstream\n%s\nendstream'
                       % (*image.size, len(data.getvalue()), data.getvalue()))
        names.append(f'/{name} {len(objects)} 0 R')
    pages = []
    for slide in slides:
        content = '\n'.join(slide).encode('latin-1')
        objects.append(b'<< /Length %d >>\nstream\n%s\nendstream' % (len(content), content))
        objects.append(f'<< /Type /Page /Parent 2 0 R /MediaBox [0 0 {WIDTH} {HEIGHT}] /Contents {len(objects)} 0 R '
                       f'/Resources << /Font << /F1 3 0 R >> /XObject << {" ".join(names)} >> >> >>'.encode())
        pages.append(len(objects))
    objects[1] = f'<< /Type /Pages /Count {len(pages)} /Kids [{" ".join(f"{page} 0 R" for page in pages)}] >>'.encode()
    data, offsets = b'%PDF-1.4\n', []
    for number, value in enumerate(objects, 1):
        offsets.append(len(data))
        data += b'%d 0 obj\n%s\nendobj\n' % (number, value)
    table = b''.join(b'%010d 00000 n \n' % offset for offset in offsets)
    data += b'xref\n0 %d\n0000000000 65535 f \n%strailer\n<< /Size %d /Root 1 0 R >>\nstartxref\n%d\n%%%%EOF' % (len(objects) + 1, table, len(objects) + 1, len(data))
    path.write_bytes(data)
    return path


def text_slides(count, first=2):
    return [[*furniture(first + row, f'Another subject {"abcdef"[row]}'), *(words(40, 90 + 30 * line, f'{BODY} {"xyz"[line]}{"abcdef"[row]}', 16, RED) for line in range(3))]
            for row in range(count)]


def figures(path, folder):
    visuals = extraction.extract_pdf(path, folder)[1]
    return [visual['image_path'] and slide_figure.figure_of(Path(visual['image_path'])) for visual in visuals]


def ink(image, *, slide):
    """The points that belong to the slide, or those of its figure."""
    with Image.open(image) as opened:
        data = opened.convert('RGB').tobytes()
        pixels = zip(data[::3], data[1::3], data[2::3])
    return sum((red > 130 and green < 90 and blue < 90) if slide else (max(green, blue) > 90 and red < 60) for red, green, blue in pixels)


def clean(image):
    """Nothing reaches the edge: a label that does was cut."""
    with Image.open(image) as opened:
        wide, high = opened.size
        opened = opened.convert('L').point(lambda value: 255 if value < 200 else 0)
        return not any(opened.crop(edge).getbbox() for edge in ((0, 0, wide, 1), (0, 0, 1, high), (0, high - 1, wide, high), (wide - 1, 0, wide, high)))


@pytest.mark.parametrize('drawn, beside', [
    (chart(330, 90, 680, 330), BULLETS), (chart(60, 90, 660, 330), []), ([*chart(40, 100, 340, 320), *chart(390, 100, 690, 320)], []),
], ids=['beside a list', 'alone', 'two that go together'])
def test_the_graph_keeps_its_labels_and_leaves_the_slide(tmp_path, drawn, beside):
    source = write(tmp_path / 'deck.pdf', [*furniture(1), *beside, *drawn], *text_slides(4))
    alone = figures(source, tmp_path / 'visuals')
    assert alone[0] and not any(alone[1:])
    assert clean(alone[0]) and ink(alone[0], slide=False) and not ink(alone[0], slide=True)
    only = write(tmp_path / 'only.pdf', drawn)
    whole = extraction.extract_pdf(only, tmp_path / 'only')[1][0]['image_path']
    with Image.open(alone[0]) as crop, Image.open(whole) as slide:
        assert crop.width / slide.width <= 1
    # Each mark of the drawing is there: the same share of ink, at the scale of the crop.
    box = slide_box(source)
    scale = Image.open(alone[0]).width / (box[2] - box[0]) / (Image.open(whole).width / WIDTH)
    assert ink(alone[0], slide=False) == pytest.approx(ink(whole, slide=False) * scale ** 2, rel=0.03)


def slide_box(source, number=0):
    import pypdfium2 as pdfium
    document = pdfium.PdfDocument(source)
    try:
        found = [slide_figure.pieces(page) for page in document]
        return slide_figure.place(found[number], document[number].get_size(), *slide_figure.deck(found), document[number].render(scale=1).to_pil())[0]
    finally:
        document.close()


def noise(size=(160, 100)):
    chance = random.Random(7)
    return Image.frombytes('RGB', size, bytes(chance.randrange(256) for _ in range(size[0] * size[1] * 3)))


@pytest.mark.parametrize('slide', [
    [*furniture(1), picture(200, 90, 560, 330, 'Photo')],
    [*furniture(1), *chart(60, 90, 660, 330), words(40, 200, BODY, 16, RED)],
    [*furniture(1), *BULLETS],
    [*furniture(1), box(300, 200, 330, 220), box(340, 200, 370, 220), box(380, 200, 410, 220)],
    [picture(0, 0, 360, HEIGHT, 'Photo'), words(400, 60, 'A title', 26, RED), *chart(400, 120, 690, 320)],
    [*furniture(1), box(60, 80, 660, 340, (0.9, 0.9, 1)), *(words(80, 100 + 40 * row, f'\\225 {BODY}', 14) for row in range(5))],
    [*furniture(1), box(60, 150, 300, 290), box(300, 215, 384, 218), *(words(392, 160 + 40 * row, f'{row + 1}. A benefit', 16, RED) for row in range(3))],
    [*furniture(1), *chart(40, 130, 340, 320), *chart(390, 130, 690, 320), words(40, 90, '\\225 In levels'), words(390, 90, '\\225 In rates')],
], ids=['a photo', 'words over the graph', 'only a list', 'almost nothing', 'a picture as background', 'a list in a frame',
        'a list that an arrow points to', 'a heading over each graph'])
def test_in_doubt_the_whole_slide(tmp_path, slide):
    source = write(tmp_path / 'deck.pdf', slide, *text_slides(4), images=[('Photo', noise())])
    assert not any(figures(source, tmp_path / 'visuals'))


def test_a_logo_that_moves_and_a_title_of_three_lines_stay_out(tmp_path):
    title = [words(40, 12 + 27 * line, text, 22, RED) for line, text in enumerate(('What the stock does when', 'the orders of the shops', 'come late'))]
    slides = [[*title, picture(600 - 40 * number, 340, 650 - 40 * number, 364, 'Logo'), *chart(330, 100, 680, 310)] if number == 1 else
              [*text, picture(600 - 40 * number, 340, 650 - 40 * number, 364, 'Logo')] for number, text in enumerate([[], *text_slides(4)], 1)]
    alone = figures(write(tmp_path / 'deck.pdf', *slides), tmp_path / 'visuals')
    assert clean(alone[0]) and ink(alone[0], slide=False) and not ink(alone[0], slide=True)


def test_a_box_of_the_drawing_that_leaves_the_slide_stays_in(tmp_path):
    boxes = [box(120 + 180 * number, 280, 280 + 180 * number, 340) for number in range(3)]
    drawn = [box(0, 280, 100, 340, GREEN), words(4, 294, 'WHEN', 30, (1, 1, 1)), box(120, 100, 640, 260), *boxes]
    source = write(tmp_path / 'deck.pdf', [*furniture(1), *drawn], *text_slides(4))
    assert figures(source, tmp_path / 'visuals')[0] and slide_box(source)[0] == 0


def test_a_graph_that_grows_over_some_slides_is_not_the_template(tmp_path):
    grown = [[*furniture(number), *chart(60, 90, 660, 340)] for number in (1, 2, 3)]
    source = write(tmp_path / 'deck.pdf', *grown, *text_slides(6, first=4))
    alone = figures(source, tmp_path / 'visuals')
    assert all(alone[:3]) and all(clean(image) and not ink(image, slide=True) for image in alone[:3])
    assert len({ink(image, slide=False) for image in alone[:3]}) == 1


def test_the_whole_slide_and_what_is_said_of_it_do_not_change(tmp_path, monkeypatch):
    source = write(tmp_path / 'deck.pdf', [*furniture(1), *BULLETS, *chart(330, 90, 680, 330)], *text_slides(4))
    chunks, visuals = extraction.extract_pdf(source, tmp_path / 'visuals')
    assert slide_figure.figure_of(Path(visuals[0]['image_path']))
    before = {path.name: path.read_bytes() for path in (tmp_path / 'visuals').glob('page-???.png')}

    def broken(*_):
        raise ValueError('a page nobody foresaw')
    for name in ('place', 'deck'):
        with monkeypatch.context() as patch:
            patch.setattr(slide_figure, name, broken)
            again = extraction.extract_pdf(source, tmp_path / name)
        assert not list((tmp_path / name).glob('*.figure.png'))
        assert json.dumps([chunks, visuals]).replace('/visuals/', f'/{name}/') == json.dumps(again)
        assert before == {path.name: path.read_bytes() for path in (tmp_path / name).glob('page-???.png')}


def test_a_powerpoint_has_its_figure_too(tmp_path, monkeypatch):
    deck = Presentation()
    for _ in range(5):
        deck.slides.add_slide(deck.slide_layouts[6]).shapes.add_table(2, 2, 0, 0, 900000, 900000)
    deck.save(tmp_path / 'deck.pptx')
    rendered = write(tmp_path / 'rendered.pdf', [*furniture(1), *BULLETS, *chart(330, 90, 680, 330)], *text_slides(4))
    monkeypatch.setattr(extraction, '_render_pptx_as_pdf', lambda *_: rendered)
    visuals = extraction.extract_pptx(tmp_path / 'deck.pptx', tmp_path / 'visuals')[1]
    assert slide_figure.figure_of(Path(visuals[0]['image_path']))


def test_the_cache_brings_the_figure_back(tmp_path):
    source, cache = write(tmp_path / 'deck.pdf', [*furniture(1), *chart(60, 90, 660, 330)], *text_slides(4)), tmp_path / 'cache'
    first = extraction_cache.extract_cached(source, cache, visual_dir=tmp_path / 'first')
    second = extraction_cache.extract_cached(source, cache, visual_dir=tmp_path / 'second')
    assert set(first[1][0]) == set(second[1][0]) == {'page', 'source_file', 'image_path', 'visual_score', 'visual_decision', 'signals', 'reason'}
    alone = [slide_figure.figure_of(Path(result[1][0]['image_path'])) for result in (first, second)]
    assert alone[0].read_bytes() == alone[1].read_bytes()
    stored = next(cache.glob('*/assets/*.figure.png'))
    stored.write_bytes(b'damaged')
    third = extraction_cache.extract_cached(source, cache, visual_dir=tmp_path / 'third')
    assert slide_figure.figure_of(Path(third[1][0]['image_path'])).read_bytes() == alone[0].read_bytes()


def test_a_figure_that_is_no_longer_certain_goes_away(tmp_path, monkeypatch):
    source = write(tmp_path / 'deck.pdf', [*furniture(1), *chart(60, 90, 660, 330)], *text_slides(4))
    image = Path(extraction_cache.extract_cached(source, tmp_path / 'cache', visual_dir=tmp_path / 'visuals')[1][0]['image_path'])
    assert slide_figure.figure_of(image)
    monkeypatch.setattr(extraction, 'save_figures', lambda *_: None)
    extraction_cache.extract_cached(source, tmp_path / 'another-cache', visual_dir=tmp_path / 'visuals')
    assert image.is_file() and not slide_figure.figure_of(image)


def placed(visual):
    document = publication._new_document({}, {})
    publication.append_note_blocks(document, {'blocks': [{'kind': 'visual', 'visual_id': 'S001', 'text': 'The stock.', 'evidence_ids': ['S001']}],
                                              'visual_decisions': [{'evidence_id': 'S001', 'decision': 'include', 'reason': 'It shows it.'}]},
                                   {'visuals': [{'evidence_id': 'S001', 'source_file': 'deck.pdf', 'page': 1, **visual}]})
    shape = document.inline_shapes[0]
    relation = shape._inline.graphic.graphicData.pic.blipFill.blip.embed
    assert 'Figure — The stock. (deck.pdf, page 1)' in [paragraph.text for paragraph in document.paragraphs]
    return document.part.related_parts[relation].image, shape


@pytest.mark.parametrize('area', [(60, 90, 660, 330), (420, 150, 640, 300)], ids=['large', 'small'])
def test_the_word_shows_the_figure_as_sharp_as_the_slide(tmp_path, area):
    source = write(tmp_path / 'deck.pdf', [*furniture(1), *chart(*area)], *text_slides(4))
    whole = Path(extraction.extract_pdf(source, tmp_path / 'visuals')[1][0]['image_path'])
    alone, shape = placed({'image_path': str(whole)})
    assert alone.blob == slide_figure.figure_of(whole).read_bytes()
    slide, large = placed({'image_path': str(whole), 'original_image_path': str(tmp_path / 'gone.png')})
    assert slide.blob == whole.read_bytes()
    assert shape.width <= large.width and shape.height <= 1.31 * large.height
    assert alone.px_width / shape.width >= 0.999 * slide.px_width / large.width
    assert shape.width / large.width > 1.5 * (area[2] - area[0]) / WIDTH or shape.width == pytest.approx(large.width, rel=0.01)


def test_a_job_saved_before_and_a_slide_changed_since_keep_the_whole_slide(tmp_path):
    source = write(tmp_path / 'deck.pdf', [*furniture(1), *chart(60, 90, 660, 330)], *text_slides(4))
    original = Path(extraction.extract_pdf(source, tmp_path / 'visuals')[1][0]['image_path'])
    staged = tmp_path / 'job' / 'S001.png'
    staged.parent.mkdir()
    staged.write_bytes(original.read_bytes())
    job = {'image_path': str(staged), 'original_image_path': str(original)}
    assert placed(job)[0].blob == slide_figure.figure_of(original).read_bytes()
    Image.new('RGB', (1440, 810), 'white').save(staged)  # What the job saw is not what is in the folder of the slides now.
    assert placed(job)[0].blob == staged.read_bytes()
    slide_figure.figure_of(original).unlink()  # MyNotes 0.5.1 made none.
    staged.write_bytes(original.read_bytes())
    image, shape = placed(job)
    assert image.blob == original.read_bytes() and shape.width == publication.Inches(5.4)
