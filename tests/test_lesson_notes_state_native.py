"""A lesson whose notes are in the course Word says so, keeps its file and is never paid twice by mistake."""
import subprocess

import pytest

from native_notes_helpers import compile_driver, native

pytestmark = pytest.mark.skipif(not native, reason='macOS compiler required')

DRIVER = r'''
import Foundation

func row(_ id: String, _ number: Int, _ extra: String = "") -> String {
    #"{"id":"\#(id)","course":"DEMO","number":\#(number),"title":"\#(id)","recording_ids":["\#(id)-audio"],"transcript_ids":["\#(id)-txt"],"event_ids":[],"not_recorded":false,"hidden":false,"revision_required":false\#(extra)}"#
}
func lesson(_ json: String, audio status: String? = nil) throws -> WorkspaceLesson {
    let value = try JSONDecoder().decode(LibraryLesson.self, from: Data(json.utf8))
    let again = try JSONDecoder().decode(LibraryLesson.self, from: JSONEncoder().encode(value))
    precondition(again.courseWord == value.courseWord && again.inCourseWord == value.inCourseWord, "The change of state must be seen by the refresh")
    let audio = status.map { [CaptureRecording(id: value.recordingIDs[0], path: "/a.wav", title: "a", status: $0, courseCode: "DEMO", createdAt: "2026-11-02T10:00:00Z", sourceSelected: true, sourceExcluded: false)] } ?? []
    let text = CaptureTranscript(id: value.transcriptIDs[0], path: "/a.txt", title: "a", status: "COMPLETED", recordingID: nil, createdAt: "")
    return WorkspaceLesson.build(snapshot: nil, audio: audio, transcripts: [text], registry: [value])[0]
}

@main struct Driver {
    static func main() throws {
        let word = #","in_course_word":true,"notes_updated_at":"2026-12-24T08:14:33Z","course_word":"/Handouts/DEMO.docx""#
        let gone = #","in_course_word":true,"notes_updated_at":null,"course_word":null"#
        let ready = try lesson(row("a", 1, word)), missing = try lesson(row("b", 2, gone)), older = try lesson(row("c", 3))
        let without = try lesson(row("d", 4, #","in_course_word":false,"notes_updated_at":null,"course_word":null"#))
        precondition(ready.progressLabel == "Appunti pronti" && ready.courseWord == "/Handouts/DEMO.docx")
        precondition(CaptureDates.read(ready.registry?.notesUpdatedAt) != nil)
        precondition(missing.progressLabel == "Word non trovato" && missing.inCourseWord && missing.courseWord == nil)
        precondition(older.progressLabel == "Trascritta" && !older.inCourseWord && without.progressLabel == "Trascritta", "An older engine changes nothing")
        precondition(try! lesson(row("a", 1, word), audio: "RUNNING").progressLabel == "In trascrizione")
        precondition(try! lesson(row("a", 1, word), audio: "FAILED").progressLabel == "Da verificare")
        precondition(try! lesson(row("a", 1, word), audio: "WAITING").progressLabel == "Appunti pronti", "Audio kept in the cloud does not hide finished notes")
        let choices = NotesLessonChoice.all([older, missing, ready], course: "DEMO")
        precondition(choices.map(\.inCourseWord) == [true, true, false])

        func bare(_ date: String, _ updated: String, _ word: String) throws -> WorkspaceLesson {
            let value = try JSONDecoder().decode(LibraryLesson.self, from: Data(#"{"id":"n","course":"DEMO","number":3,"title":"Lezione 3","date":\#(date),"recording_ids":[],"transcript_ids":[],"event_ids":[],"not_recorded":false,"hidden":false,"revision_required":false,"in_course_word":true,"notes_updated_at":\#(updated),"course_word":\#(word)}"#.utf8))
            return WorkspaceLesson.build(snapshot: nil, audio: [], transcripts: [], registry: [value])[0]
        }
        let when = #""2026-12-24T08:14:33Z""#, file = #""/Handouts/DEMO.docx""#
        let written = try bare(when, when, file), adopted = try bare("null", "null", file), dated = try bare(#""2026-11-02T09:00:00Z""#, when, file)
        for one in [written, adopted, dated] {
            precondition(one.progressLabel == "Appunti pronti" && one.recordingLabel(nil) == "Appunti pronti" && !one.needsAttention, "Notes written from a text do not miss an audio")
            precondition(one.name == "Lezione 3" && one.courseWord != nil && NotesLessonChoice.all([one], course: "DEMO").isEmpty)
        }
        precondition(written.heldOn == nil && adopted.heldOn == nil && dated.heldOn != nil, "When the notes were written is not when the lesson was held")
        precondition(try! bare(when, when, "null").progressLabel == "Word non trovato")
        precondition(ready.name == "Lezione 1 · a" && WorkspaceLesson.name(nil, "x") == "x")

        // A new installation has no library folder: the text is known only through its recording.
        let fresh = try JSONDecoder().decode(LibraryLesson.self, from: Data(#"{"id":"f","course":"DEMO","number":5,"title":"f","recording_ids":["f-audio"],"transcript_ids":[],"event_ids":[],"not_recorded":false,"hidden":false,"revision_required":false,"in_course_word":false,"notes_updated_at":null,"course_word":null}"#.utf8))
        var done = CaptureRecording(id: "f-audio", path: "/f.m4a", title: "f", status: "COMPLETED", courseCode: "DEMO", createdAt: "2026-11-02T10:00:00Z", sourceSelected: true, sourceExcluded: false)
        done.transcriptText = "/jobs/f/transcript.txt"
        let imported = WorkspaceLesson.build(snapshot: nil, audio: [done], transcripts: [], registry: [fresh])[0]
        precondition(imported.progressLabel == "Trascritta" && imported.transcriptPath == "/jobs/f/transcript.txt" && imported.transcriptAudioID == "f-audio")
        precondition(NotesLessonChoice.all([imported], course: "DEMO").first?.transcriptPath != nil)

        precondition(EngineMessage.plain("mynotes: Il file è ancora in copia.") == "Il file è ancora in copia.")
        precondition(EngineMessage.plain("avviso\nmynotes: Riga uno\nriga due\n") == "Riga uno\nriga due")
        precondition(EngineMessage.plain("Vedi mynotes: qui") == "Vedi mynotes: qui")
        precondition(CaptureModel.importNotice([["duplicate": false]]) == "Audio importato nella raccolta.")
        precondition(CaptureModel.importNotice([["duplicate": false], ["duplicate": false], ["duplicate": true]]) == "2 audio importati nella raccolta. Un audio era già nella raccolta: non è stato copiato di nuovo.")
        let clock = WorkspaceCalendar(timezone: "Europe/Rome"), day = CaptureDates.read("2026-12-24T10:00:00Z")!
        precondition(clock.heading(day, format: "EEEE d MMMM") == "Giovedì 24 dicembre" && clock.heading(day, format: "MMMM yyyy") == "Dicembre 2026")
        print("PASS")
    }
}
'''


def test_lesson_state_follows_the_course_word(tmp_path):
    binary = compile_driver(tmp_path, DRIVER, 'CaptureModel.swift', 'NotesEngine.swift', 'NotesModels.swift', 'NotesModel.swift')
    done = subprocess.run([str(binary)], capture_output=True, text=True, timeout=30)
    assert done.returncode == 0 and 'PASS' in done.stdout, done.stderr
