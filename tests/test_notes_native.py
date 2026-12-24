"""Native notes screens drive the real engine: one generation, resume, approval and conflicts."""
import json
from pathlib import Path

import pytest

from native_notes_helpers import NotesSandbox, compile_driver, native

pytestmark = pytest.mark.skipif(not native, reason='macOS compiler required')

DRIVER = r'''
import Foundation

let root = ProcessInfo.processInfo.environment["NOTES_TEST_ROOT"]!
func lesson(_ number: Int?, transcript: Bool = true) -> NotesLessonChoice {
    NotesLessonChoice(id: "lesson-\(number ?? 0)", course: "DEMO", number: number, title: "Example",
                      transcriptPath: transcript ? "\(root)/transcripts/lesson-\(number ?? 0).txt" : nil)
}
func mode(_ value: String) { try! value.write(toFile: root + "/mode", atomically: true, encoding: .utf8) }
func agentCalls() -> Int { ((try? String(contentsOfFile: root + "/agent-calls", encoding: .utf8)) ?? "").split(separator: "\n").count }
func exists(_ document: NotesDocument?) -> Bool { document.map { FileManager.default.fileExists(atPath: $0.path) } ?? false }

@MainActor func until(_ what: String, _ condition: () -> Bool) async {
    for _ in 0..<600 { if condition() { return }; try? await Task.sleep(for: .milliseconds(50)) }
    preconditionFailure("Timed out: " + what)
}
@MainActor func opened(_ numbers: Int...) async -> NotesModel {
    let model = NotesModel(retryDelay: 0.05)
    await model.check(numbers.map { lesson($0) })?.value
    precondition(model.phase == .ready && model.error == nil, model.error ?? "not ready")
    return model
}

@main struct Driver {
    @MainActor static func main() async throws {
        switch CommandLine.arguments[1] {
        case "deliver":
            let model = NotesModel()
            let checking = model.check([lesson(1)])
            precondition(model.phase == .checking && !model.canStart)
            precondition(model.start(.new) == nil, "Nothing starts before the sources have been read")
            await checking?.value
            precondition(model.canStart && model.saved == nil && agentCalls() == 0, "The summary is free")
            precondition(model.sources["DEMO-L01"]?.transcript == ["lesson-1.txt"] && model.sources["DEMO-L01"]?.materials == [])
            precondition(model.agent?.label == "Claude Code · claude-sonnet-5 · Medium", model.agent?.label ?? "")
            let first = model.start(.new)
            precondition(model.phase == .starting)
            precondition(model.start(.new) == nil && model.start(.regenerate) == nil, "A double click starts nothing")
            await until("running") { model.run != nil }
            precondition(model.start(.new) == nil && model.check([lesson(2)]) == nil && model.reattach() == nil)
            await first?.value
            let outcome = model.outcome!
            precondition(model.phase == .finished && model.run == nil && outcome.kind == .delivered && outcome.title == "Appunti pronti")
            precondition(outcome.points.isEmpty && outcome.documents.count == 1 && exists(outcome.documents.first) && !outcome.canResume)

            let again = await opened(1)
            precondition(again.saved?.kind == .delivered && exists(again.saved?.documents.first), "Finished work is offered, not repeated")
            again.dismissOutcome()

        case "interrupt":
            mode("hang")
            let model = await opened(1)
            let running = model.start(.new)
            await until("writing") { model.run?.stage == "GENERATING" && agentCalls() == 1 }
            precondition(model.run?.stageLabel == "Scrivo gli appunti" && model.run?.lectures == ["DEMO-L01"])
            let stopping = model.interrupt()
            precondition(model.run?.stageLabel == "Interrompo il lavoro" && model.interrupt() == nil)
            await stopping?.value; await running?.value
            precondition(model.outcome?.kind == .stopped && model.outcome?.title == "Lavoro interrotto" && model.outcome!.canResume)

            mode("ok")
            let later = await opened(1)
            precondition(later.saved?.title == "Lavoro interrotto" && later.saved!.canResume && !later.canStart && later.start(.new) == nil)
            await later.start(.resume)?.value
            precondition(agentCalls() == 1, "A resume never repeats a paid request on its own")
            precondition(later.outcome?.kind == .stopped && later.outcome?.detail?.isEmpty == false && later.outcome!.canResume)
            await later.start(.regenerate)?.value
            precondition(agentCalls() == 2 && later.outcome?.kind == .delivered)
            let reopened = await opened(1)
            precondition(reopened.saved?.kind == .delivered, "The new version replaces the stopped attempt")

        case "quota":
            mode("quota")
            let model = await opened(1)
            await model.start(.new)?.value
            precondition(model.outcome?.title == "Quota dell’agente esaurita" && model.outcome!.canResume)
            precondition(!model.outcome!.detailIsReason || !model.outcome!.detail!.contains("usage limit"), "A known stop is explained in plain words")
            mode("ok")
            await model.start(.resume)?.value
            precondition(model.outcome?.kind == .delivered && exists(model.outcome?.documents.first))

        case "review":
            let model = await opened(2, 1)
            precondition(model.selection.compactMap(\.number) == [1, 2])
            mode("doubt")
            await model.start(.new)?.value
            let waiting = model.outcome!
            precondition(waiting.kind == .awaitingApproval && exists(waiting.documents.first) && waiting.documents.first?.path == waiting.candidate)
            precondition(waiting.points.allSatisfy { $0.hasPrefix("Lezione ") } && waiting.points.contains { $0.contains("Ask how long the lead time is.") }, "The engine's own points are listed: \(waiting.points)")
            precondition(!FileManager.default.fileExists(atPath: root + "/course/handout/DEMO_NOTES.docx"))
            let approval = model.approve()
            precondition(model.approve() == nil && model.start(.resume) == nil)
            await approval?.value
            precondition(model.outcome?.kind == .delivered && model.outcome?.points == waiting.points && model.error == nil)
            precondition(model.outcome?.documents.first?.path == root + "/course/handout/DEMO_NOTES.docx" && exists(model.outcome?.documents.first))
            let reopened = await opened(1, 2)
            precondition(reopened.saved?.kind != .awaitingApproval, "An approved preview is not offered again")
            precondition(agentCalls() == 2, "One request for each lesson")

        case "stale-approval":
            let model = await opened(1)
            await model.start(.new)?.value
            precondition(model.outcome?.kind == .awaitingApproval)
            try Data("changed".utf8).write(to: URL(fileURLWithPath: model.outcome!.candidate!))
            await model.approve()?.value
            precondition(model.outcome?.kind == .awaitingApproval && model.outcome!.canResume)
            precondition(model.error?.hasPrefix("Il Word del corso non è stato aggiornato e resta com’era.") == true)

        case "conflict":
            mode("reworded")
            let model = await opened(1)
            precondition(model.saved != nil)
            await model.start(.regenerate)?.value
            let outcome = model.outcome!
            precondition(outcome.kind == .notInCourseWord && !outcome.canResume, outcome.title)
            precondition(exists(outcome.documents.first) && outcome.documents.first?.title == "Word · Lezione 1")
            precondition(outcome.points.contains { $0.contains("MY OWN SENTENCE") }, outcome.points.description)

        case "merged":
            mode("reworded")
            let model = await opened(1)
            await model.start(.regenerate)?.value
            precondition(model.outcome!.kind == .delivered, model.outcome!.title)

        case "word-gone":
            let model = await opened(1)
            await model.start(.regenerate)?.value
            let outcome = model.outcome!
            precondition(outcome.kind == .notInCourseWord && outcome.canResume, outcome.title)
            precondition(exists(outcome.documents.first) && outcome.documents.first?.title == "Word · Lezione 1")

        case "missing":
            let model = await opened(1)
            await model.check([lesson(1), lesson(3, transcript: false)])?.value
            precondition(model.phase == .ready && !model.canStart && model.start(.new) == nil)
            precondition(model.sources["DEMO-L01"]?.transcript == ["lesson-1.txt"] && model.sources["DEMO-L03"]?.transcript == [])
            await model.check([lesson(nil)])?.value
            precondition(!model.canStart && model.start(.new) == nil)
            await model.check([lesson(1)])?.value
            precondition(model.canStart)

        case "sources":
            let model = await opened(1)
            precondition(model.sources["DEMO-L01"]?.materials == [])
            try "Reorder point and service level.".write(toFile: root + "/course/materials/Lecture 1.txt", atomically: true, encoding: .utf8)
            await model.check([lesson(1)])?.value
            precondition(model.sources["DEMO-L01"]?.materials == ["Lecture 1.txt"], "A file that was added is found without asking")
            await model.check([lesson(1)], rescan: true)?.value
            precondition(model.sources["DEMO-L01"]?.materials == ["Lecture 1.txt"] && model.canStart)
            // A corrected transcript is read again without losing the other files.
            try "Lesson 1 explains safety stock again.".write(toFile: root + "/transcripts/lesson-1.txt", atomically: true, encoding: .utf8)
            await model.check([lesson(1)])?.value
            precondition(model.canStart && model.sources["DEMO-L01"]?.materials == ["Lecture 1.txt"])
            // Another transcript chosen for the lesson replaces the prepared one.
            try "Lesson 1 explains lead time.".write(toFile: root + "/transcripts/better.txt", atomically: true, encoding: .utf8)
            var better = lesson(1); better.transcriptPath = root + "/transcripts/better.txt"
            await model.check([better])?.value
            precondition(model.canStart && model.sources["DEMO-L01"]?.transcript == ["better.txt"] && model.sources["DEMO-L01"]?.materials == ["Lecture 1.txt"])
            // Selections that change quickly end on the last one.
            let abandoned = model.check([lesson(1), lesson(2)]); let last = model.check([lesson(2)])
            await abandoned?.value; await last?.value
            precondition(model.selection == [lesson(2)] && model.canStart && agentCalls() == 0)

        case "leave":
            mode("slow")
            let model = await opened(1)
            model.start(.new)
            await until("running") { model.run != nil && agentCalls() == 1 }
            exit(0)  // The app closes while the agent writes.
        case "return":
            let model = NotesModel()
            let following = model.reattach()
            await until("reattached") { model.run != nil }
            precondition(model.run?.lectures == ["DEMO-L01"] && model.start(.new) == nil)
            await following?.value
            precondition(model.outcome?.kind == .delivered && agentCalls() == 1)

        case "elsewhere":
            mode("slow")
            let first = await opened(1), second = await opened(1)
            let running = first.start(.new)
            await until("running") { first.run != nil }
            await second.start(.new)?.value
            precondition(second.notice != nil && second.outcome?.kind == .delivered, "The second window follows the first job")
            await running?.value
            precondition(first.outcome?.kind == .delivered && agentCalls() == 1)

        case "history":
            func word() -> Data? { try? Data(contentsOf: URL(fileURLWithPath: root + "/course/handout/DEMO_NOTES.docx")) }
            let history = NotesHistoryModel()
            precondition(history.versions == nil && history.undo() == nil)
            await history.load("DEMO")
            precondition(history.versions == [] && history.error == nil, "An empty history is not an error")
            await history.undo()?.value
            precondition(history.error?.contains("resta com’è") == true && history.notice == nil && !history.busy)

            await (await opened(1)).start(.new)?.value
            let first = word()!
            await (await opened(2)).start(.new)?.value
            let second = word()!
            precondition(first != second)
            await history.load("DEMO")
            let before = history.versions![0]
            precondition(history.versions!.count == 1 && before.title == "Prima dell’aggiornamento: lezione 2" && before.contents == "Contiene: lezione 1")
            precondition(abs(before.created!.timeIntervalSinceNow) < 120, "Engine times are UTC")

            let undoing = history.undo()
            precondition(history.busy && history.undo() == nil && history.restore(before) == nil, "One change at a time")
            await undoing?.value
            precondition(word() == first && history.notice?.hasPrefix("Ultimo aggiornamento annullato.") == true && history.word?.hasSuffix("DEMO_NOTES.docx") == true)
            precondition(history.versions!.count == 2 && history.versions![0].title == "Prima di un annullamento")
            await history.restore(history.versions![0])?.value
            precondition(word() == second && history.versions!.count == 3 && history.versions![0].title == "Prima di un ripristino")

            // The person's own edits are never overwritten without a copy.
            let edited = try Data(contentsOf: URL(fileURLWithPath: before.path)) + Data([0])
            try edited.write(to: URL(fileURLWithPath: root + "/course/handout/DEMO_NOTES.docx"))
            await history.undo()?.value
            precondition(word() == edited && history.error != nil && history.notice == nil && history.versions!.count == 3)
            await history.restore(before)?.value
            precondition(word() == first && history.error == nil && history.versions!.count == 4)
            precondition(try! Data(contentsOf: URL(fileURLWithPath: history.versions![0].path)) == edited)

            // Undoing the very first update removes the Word but keeps its copy.
            await history.undo()?.value
            precondition(word() == nil && history.word == nil && history.notice?.contains("non esiste più") == true)
            await history.restore(history.versions![0])?.value
            precondition(word() == first && agentCalls() == 2)

            let copy = try NotesPreview.copy(before.path, named: "DEMO · 3/4: prova", in: URL(fileURLWithPath: root))
            precondition(copy.lastPathComponent == "DEMO · 3-4- prova.docx" && !FileManager.default.isWritableFile(atPath: copy.path))
            precondition(try! Data(contentsOf: copy) == first)
            await history.load("NONE")
            precondition(history.versions?.isEmpty != false && history.course == "NONE" && history.word == nil)

        case "broken":
            let model = NotesModel(retryDelay: 0.05)
            await model.check([lesson(1)])?.value
            precondition(model.phase == .ready && !model.canStart && model.error?.isEmpty == false)
            print(model.error!)

        case "transcript":
            let written = try TranscriptDocument.load(root + "/written.txt")
            precondition(written.hasTimings && !written.truncated && written.lines.map(\.stamp) == [nil, "0:01", "1:01:01", nil, nil], written.lines.description)
            precondition(written.lines[1].seconds == 1 && written.lines[1].speaker == "SPEAKER_00" && written.lines[1].voice == "Voce 1" && written.lines[1].uncertain && written.lines[1].text == "Perché la scorta: serve")
            precondition(written.lines[2].speaker == nil && !written.lines[2].uncertain && written.lines[2].text == "Il lead time")
            precondition(written.lines[3].text == "Nota: scritta a mano" && written.lines[3].speaker == nil, "Words typed by the person stay as they are")
            precondition(written.lines[4].text == "senza tempo")
            precondition(written.matches("PERCHE") == [1] && written.matches("scort") == [1] && written.matches("s") == [] && written.matches(" ") == [] && written.matches("assente") == [])
            precondition(TranscriptDocument.ranges(of: "aba", in: "ababa ABA").count == 2)

            let sentence = "Una frase abbastanza lunga da contare davvero. ", long = String(repeating: sentence, count: 200)
            let single = TranscriptDocument(long)
            precondition(single.lines.count > 5 && !single.hasTimings && single.lines.map(\.text).joined(separator: " ") == long.trimmingCharacters(in: .whitespaces))
            precondition(TranscriptDocument("").lines.isEmpty && TranscriptDocument("[non un tempo] testo").lines[0].text == "[non un tempo] testo")
            let old = try TranscriptDocument.load(root + "/latin.txt")
            precondition(old.lines.map(\.text) == ["Perché"])
            do { _ = try TranscriptDocument.load(root + "/absent.txt"); preconditionFailure() } catch {}

        case "shapes":
            func result(_ text: String) throws -> NotesOutcome { NotesOutcome(try JSONDecoder().decode(NotesResult.self, from: Data(text.utf8))) }
            let mixed = try result(#"{"status":"COMPLETED_WITH_WARNINGS","batch_id":"B","lectures":["DEMO-L01","DEMO-L02"],"warnings":["plain text",{"code":"X","message":"Check the formula"},{"lecture_id":"DEMO-L02","code":"Y","reason":"Check the table"},{"lecture_id":"DEMO-L02","code":"Y","reason":"Check the table"},{"code":"ONLY_CODE"}],"publication":{"status":"PUBLISHED","output":"/tmp/a.docx","conflicts":{}}}"#)
            precondition(mixed.kind == .delivered && mixed.points == ["plain text", "Check the formula", "Lezione 2: Check the table", "ONLY_CODE"], mixed.points.description)
            let partly = try result(#"{"status":"PARTIALLY_PUBLISHED","lectures":["DEMO-L01","DEMO-L02"],"warnings":[],"delivery":{"files":[{"kind":"standalone","lecture_id":"DEMO-L01","path":"/1"},{"kind":"standalone","lecture_id":"DEMO-L02","path":"/2"},{"kind":"cumulative","path":"/3"}]},"publication":{"status":"PARTIALLY_PUBLISHED","output":"/c","conflicts":{"DEMO-L02":[{"reason":"r"}]}}}"#)
            precondition(partly.kind == .delivered && partly.documents.map(\.path) == ["/c", "/2"] && partly.points.count == 1)
            let changed = try result(#"{"status":"DELIVERY_CHANGED","reported_status":"COMPLETED","lectures":["DEMO-L01"],"publication":{"status":"PUBLISHED","output":"/c"},"problem":{"message":"changed"}}"#)
            precondition(changed.kind == .delivered && changed.documents.map(\.path) == ["/c"])
            let killed = try result(#"{"status":"INTERRUPTED","reported_status":"GENERATING","batch_id":"B","lectures":["DEMO-L01"],"warnings":"unexpected","delivery":7}"#)
            precondition(killed.kind == .stopped && killed.canResume)
            let refused = try result(#"{"status":"NEEDS_SELECTION","batch_id":"B","lectures":["DEMO-L01"],"unresolved":[{"canonical_slide_id":"s","reason":"needs a readable image"}]}"#)
            precondition(refused.kind == .stopped && !refused.canResume && refused.detail == "needs a readable image" && refused.detailIsReason)
            let active = try result(#"{"status":"GENERATING","lectures":[]}"#), future = try result(#"{"status":"SOMETHING_NEW","batch_id":"B"}"#)
            precondition(active.kind == .runningElsewhere && future.canResume)
            precondition(NotesStage.label(nil) == "Preparo le fonti" && NotesStage.label("NEW_STAGE") == "Elaborazione in corso")
            precondition(NotesLecture.label(["DEMO-L03", "DEMO-L01", "DEMO-L02"]) == "Lezioni 1, 2 e 3")
            func row(_ id: String, _ number: Int?, course: String = "DEMO", cancelled: Bool = false) -> WorkspaceLesson {
                let registry = LibraryLesson(id: id, course: course, number: number, title: id, recordingIDs: [], transcriptIDs: [], eventIDs: [], notRecorded: false, hidden: false, revisionRequired: false, cancelled: cancelled)
                return WorkspaceLesson(id: id, transcripts: [CaptureTranscript(id: id, path: "/\(id).txt", title: id, status: "COMPLETED", createdAt: "")], registry: registry)
            }
            let choices = NotesLessonChoice.all([row("none", nil), row("ten", 10), row("two", 2), row("other", 1, course: "OLD"), row("off", 3, cancelled: true), WorkspaceLesson(id: "empty")], course: "DEMO")
            precondition(choices.map(\.id) == ["two", "ten", "none"] && choices[0].lecture == "DEMO-L02" && choices[0].transcriptPath == "/two.txt" && choices[2].lecture == nil)
        default: preconditionFailure()
        }
        print("PASS")
    }
}
'''


@pytest.fixture(scope='module')
def driver(tmp_path_factory):
    return compile_driver(tmp_path_factory.mktemp('notes-driver'), DRIVER, 'NotesEngine.swift', 'NotesModels.swift', 'NotesModel.swift', 'NotesHistory.swift', 'TranscriptDocument.swift')


def test_one_generation_is_delivered_and_a_double_click_starts_nothing(tmp_path, monkeypatch, driver):
    sandbox = NotesSandbox(tmp_path, monkeypatch)
    sandbox.run(driver, 'deliver')
    assert sandbox.agent_calls() == ['ok'] and len(sandbox.jobs()) == 1
    assert sandbox.word.is_file()


def test_interrupted_work_resumes_without_a_second_paid_request(tmp_path, monkeypatch, driver):
    sandbox = NotesSandbox(tmp_path, monkeypatch)
    sandbox.run(driver, 'interrupt')
    assert [job['params'].get('regenerate') for job in sandbox.jobs()] == [None, None, True]


def test_exhausted_quota_resumes_the_same_work(tmp_path, monkeypatch, driver):
    sandbox = NotesSandbox(tmp_path, monkeypatch)
    sandbox.run(driver, 'quota')
    first, second = sandbox.jobs()
    assert second['params']['resume'] == first['result']['data']['batch_id']


@pytest.mark.parametrize('scenario,lessons', [('review', (1, 2)), ('stale-approval', (1,))])
def test_course_word_waits_for_approval(tmp_path, monkeypatch, driver, scenario, lessons):
    sandbox = NotesSandbox(tmp_path, monkeypatch, lessons=lessons, review=True)
    sandbox.run(driver, scenario)
    assert len(sandbox.jobs('notes.publish')) == 1


def edit_first_paragraph(word, change):
    import docx
    document = docx.Document(str(word))
    paragraph = next(row for row in document.paragraphs if 'policy number 1' in row.text)
    paragraph.text = change(paragraph.text)
    document.save(str(word))


def test_personal_text_in_the_course_word_is_kept(tmp_path, monkeypatch, driver):
    sandbox = NotesSandbox(tmp_path, monkeypatch)
    sandbox.run(driver, 'deliver')
    # The student and the new version rewrite the same word: nobody can decide for them.
    edit_first_paragraph(sandbox.word, lambda text: text.replace('explains', 'MY OWN SENTENCE'))
    before = sandbox.word.read_bytes()
    sandbox.run(driver, 'conflict')
    assert sandbox.word.read_bytes() == before


def test_a_sentence_added_by_the_student_stays_inside_the_new_version(tmp_path, monkeypatch, driver):
    import docx
    sandbox = NotesSandbox(tmp_path, monkeypatch)
    sandbox.run(driver, 'deliver')
    edit_first_paragraph(sandbox.word, lambda text: text + ' MY OWN SENTENCE')
    sandbox.run(driver, 'merged')
    text = next(row.text for row in docx.Document(str(sandbox.word)).paragraphs if 'policy number 1' in row.text)
    assert 'describes again' in text and text.endswith('MY OWN SENTENCE')


def test_a_missing_course_word_leaves_the_lesson_word_and_can_be_resumed(tmp_path, monkeypatch, driver):
    sandbox = NotesSandbox(tmp_path, monkeypatch)
    sandbox.run(driver, 'deliver')
    sandbox.word.unlink()
    sandbox.run(driver, 'word-gone')
    assert not sandbox.word.exists()


@pytest.mark.parametrize('scenario', ['missing', 'sources'])
def test_sources_are_summarized_before_starting(tmp_path, monkeypatch, driver, scenario):
    sandbox = NotesSandbox(tmp_path, monkeypatch)
    sandbox.run(driver, scenario)
    assert sandbox.agent_calls() == [] and sandbox.jobs() == []


def test_work_survives_closing_the_app(tmp_path, monkeypatch, driver):
    sandbox = NotesSandbox(tmp_path, monkeypatch)
    sandbox.run(driver, 'leave')
    assert sandbox.jobs()[0]['state'] == 'RUNNING'
    sandbox.run(driver, 'return')
    assert len(sandbox.jobs()) == 1


def test_a_second_window_follows_the_running_job(tmp_path, monkeypatch, driver):
    sandbox = NotesSandbox(tmp_path, monkeypatch)
    sandbox.run(driver, 'elsewhere')
    assert len(sandbox.jobs()) == 1


def test_word_versions_can_be_undone_and_restored(tmp_path, monkeypatch, driver):
    NotesSandbox(tmp_path, monkeypatch).run(driver, 'history')


def test_transcript_reader_keeps_words_and_reads_timings(tmp_path, monkeypatch, driver):
    from mynotes.asr import timestamp, write_transcript_text
    sandbox = NotesSandbox(tmp_path, monkeypatch)
    segments = [{'start': timestamp(1), 'end': timestamp(4), 'speaker': 'SPEAKER_00', 'uncertainty_codes': ['LOW_AGREEMENT'], 'text': 'Perché la scorta: serve'},
                {'start': timestamp(3661), 'end': timestamp(3670), 'text': 'Il lead time'},
                {'text': 'segnaposto', 'timestamp_unavailable': True}]
    path = tmp_path / 'written.txt'
    write_transcript_text(path, {'timestamp_quality': 'indicative', 'segments': segments})
    path.write_text(path.read_text().replace('UNKNOWN: segnaposto', 'Nota: scritta a mano\n\nUNKNOWN: senza tempo'))
    (tmp_path / 'latin.txt').write_bytes('Perché'.encode('latin-1'))
    sandbox.run(driver, 'transcript')


def test_engine_problems_are_reported(tmp_path, monkeypatch, driver):
    sandbox = NotesSandbox(tmp_path, monkeypatch)
    assert 'non è raggiungibile' in sandbox.run(driver, 'broken', MYNOTES_PREFIX=tmp_path / 'absent')
    old = tmp_path / 'old/bin/mynotes'
    old.parent.mkdir(parents=True)
    old.write_text('#!/bin/sh\necho "mynotes: error: invalid choice: serve" >&2\nexit 2\n')
    old.chmod(0o700)
    assert 'invalid choice: serve' in sandbox.run(driver, 'broken', MYNOTES_PREFIX=tmp_path / 'old')


def test_result_shapes_stay_readable(tmp_path, monkeypatch, driver):
    NotesSandbox(tmp_path, monkeypatch).run(driver, 'shapes')
