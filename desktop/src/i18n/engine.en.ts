/**
 * The engine's refusals in English, by their code (`error.data.code`, docs/SERVE.md). The engine writes its own
 * sentences in Italian, so there is no Italian table. tests/test_engine_codes.py fails when a code is not here.
 *
 * `name` is the file, folder or course the engine names, `lesson` the lesson's number: null when it names none.
 */
type Words = string | ((name: string | null, lesson: number | null) => string);

const named = (name: string | null, fallback: string) => (name ? `“${name}”` : fallback);
const numbered = (lesson: number | null) => (lesson === null ? "This lesson" : `Lesson ${lesson}`);

export const refusalsInEnglish: Readonly<Record<string, Words>> = {
  // Settings and work folder.
  SETTINGS_DAMAGED: "MyNotes can't use its settings, but it kept a copy. Reopen MyNotes and put it back. Your lessons and Word files are untouched.",
  SETTINGS_LOST: "MyNotes can't use its settings and has no copy of them. Reopen MyNotes to start with new ones. Your lessons and Word files are untouched.",
  SETTINGS_NEWER: "These settings were saved by a newer MyNotes. Update MyNotes on this computer, then try again. Nothing was changed.",
  SETTINGS_UNREADABLE: "This computer doesn't let MyNotes read its settings. Check the permissions of its folder, then try again.",
  WORKSPACE_GONE: "MyNotes' work folder isn't where it was. If you moved it, put it back and try again. MyNotes deleted nothing.",
  WORKSPACE_UNREACHABLE: "MyNotes' work folder is on a disk or in a cloud that isn't connected. Connect it, then try again. Nothing was lost.",
  CONFIGURATION_CONFLICT: "The settings changed in another window. Reopen them and make your change again: nothing was saved.",
  MEMORY_CONFLICT: "Your preferences changed in another window. Reopen them and make your change again: nothing was saved.",
  AGENT_NOT_CHOSEN: "You haven't chosen the AI assistant that writes the notes yet: choose it in Settings, then try again. Your lessons are untouched.",

  // Files and the computer.
  DISK_FULL: "The disk is full: free some space, then try again. What was already saved is intact.",
  NO_PERMISSION: (name) => `MyNotes can't read or write in ${named(name, "that folder")}. If the file is open in another program, close it; otherwise check the folder's permissions.`,
  FILE_GONE: (name) => `${name ? `“${name}”` : "A file"} isn't there any more: it may have been moved, renamed or deleted. Put it back, or choose it again.`,
  FILE_DAMAGED: "One of MyNotes' own files is damaged, perhaps by a copy or a sync that stopped halfway. Your Word files weren't touched.",
  SAVING_ELSEWHERE: "Another MyNotes window is saving: try again in a few seconds.",
  DOWNLOAD_RUNNING: "This download is already going on: wait for it to finish.",
  DOWNLOAD_NO_ROOM: "There isn't enough free space on the disk for this download: free some space, then try again.",
  DOWNLOAD_STOPPED: "The download stopped: check your connection, then try again. It goes on from where it was.",
  DOWNLOAD_DAMAGED: "The download arrived damaged and MyNotes removed it: try again.",
  DOWNLOAD_PLACE_TAKEN: (name) => `Another file is in the place of the download: move ${named(name, "it")}, then try again.`,
  UPDATE_UNREACHABLE: "GitHub isn't answering: check the connection or try again later, or download it with the browser.",
  UPDATE_NOT_THERE: "There is no new version that MyNotes can download by itself. Download it with the browser.",
  UPDATE_NOT_READY: "The file of the new version isn't there any more: download it again.",
  UPDATE_NOT_OPENED: "The file is downloaded but it didn't open: download it with the browser and open it from there.",
  OFFICE_NOT_UNPACKED: "LibreOffice is downloaded, but MyNotes couldn't get it ready: close your other programs, then try again. It won't be downloaded again.",
  OFFICE_NOT_STARTING: "LibreOffice is here, but it doesn't start on this computer: restart Windows, then try again. Your notes are written anyway.",
  JOB_INTERRUPTED: "The work stopped before the end. What was already saved is intact: try again.",
  ANSWER_TOO_LARGE: "There is too much to show at once. Nothing was lost.",
  FEEDBACK_INVALID: "MyNotes can't prepare this report, so nothing was sent. Your words are still here: copy them, then try again.",
  FEEDBACK_PRIVATE: "The technical data have your name, one of your folders or one of your courses in them, so nothing was sent. Turn off “Attach technical data” and send only your words.",
  UNEXPECTED: "MyNotes stopped because of an unexpected error. What was already saved is intact: try again. If it happens again, close and reopen MyNotes.",

  // Courses, lessons and the course Word.
  COURSE_NOT_FOUND: (name) => `The course ${named(name, "you chose")} isn't there: it may have been removed. Add it again with the same name and you find its lessons.`,
  COURSE_CONFLICT: "This course changed in another window. Reopen it and make your change again: nothing was saved.",
  COURSE_FOLDER_TAKEN: (name) => `This is the folder of ${name ? `the course “${name}”` : "another course"}. Choose the one of this course: nothing was changed.`,
  LESSON_NEEDS_REVIEW: (_name, lesson) => `${numbered(lesson)} changed after its last notes. Open it, confirm which transcript to write from, then ask for the notes again. The Word wasn't touched.`,
  LESSON_RENUMBERED: (_name, lesson) => `${numbered(lesson)} has another number now. Open it, confirm which transcript to write from, then ask for the notes with the new number. The Word wasn't touched.`,
  LESSON_REMOVED: (_name, lesson) => `${numbered(lesson)} was removed from the course. Restore it from the removed lessons to write its notes. The Word wasn't touched.`,
  WORD_CHANGED: "The course Word isn't the one of the last update, so nothing was changed: going back would remove your edits too. If it's open, close it.",
  PREVIEW_OUTDATED: "The course Word or the notes changed in the meantime. Resume to build the pages again: your notes are saved and it costs nothing. The Word is as it was.",
  NOT_WAITING: "The notes of this lesson aren't waiting for an answer any more: they may be in the Word already, or being written again. Nothing was changed.",
  NOTHING_TO_UNDO: "There is no update to undo in this course's Word.",
  BACKUP_GONE: "That saved copy isn't there any more, or it's damaged. The Word is as it was.",

  // Recordings and transcription.
  AUDIO_UNAVAILABLE: (name) => `${name ? `The recording “${name}”` : "The recording"} can't be used now: it may still be saving, or its file may have moved. Check it, then try again.`,
  AUDIO_DAMAGED: "The audio file is incomplete or damaged: copy it again from the recorder or the phone.",
  AUDIO_NOT_CONVERTED: "MyNotes can't read this audio file. Try again; if it happens again, export it as M4A or MP3.",
  AUDIO_CHANGED: "The audio file changed during the transcription. If you were copying it, wait for it to finish, then try again.",
  INVALID_AUDIO: "This file has no audio that can be played: check that you chose the right one.",
  SOURCE_CHANGED: "The audio changed while it was being copied: wait until it's saved, then try again.",
  INPUT_CHANGED: "The audio changed during the transcription: try again. The earlier transcript is intact.",
  NO_SPEECH: "There are no words in this recording. Listen to it: if you can hear the voice, try again.",
  AMBIGUOUS_RECORDING: "This lesson has more than one recording: open it and choose the one to use.",
  SOURCE_SELECTION: "This lesson has more than one recording: open it and choose the one to use.",
  RECORDING_NOT_FOUND: "This recording isn't in the library any more. Refresh the page, then choose another one.",
  OUTSIDE_COLLECTION: (name) => `${named(name, "That file")} isn't in the folder of the recordings. Move it there and choose it again, or add a copy of it to the lesson.`,
  OTHER_AUDIO: (name) => `${named(name, "That file")} isn't the audio of this lesson: choose the right one. Nothing was changed.`,
  AUDIO_IN_USE: (name) => `${named(name, "That file")} belongs to another lesson: move it out of that lesson, then try again.`,
  RECORDING_IN_QUEUE: "This recording is waiting to be transcribed: take it out of the queue, then choose the file.",
  TRANSCRIPT_INVALID: "The saved transcript is damaged: transcribe this recording again. The audio is safe.",
  TRANSCRIPTION_BLOCKED: "This recording can't be transcribed yet: open the lesson to see what is missing.",
  BUSY: "Another transcription is running: this one starts when it ends.",
  INTERRUPTED: "The transcription stopped before the end: try again. The audio is safe.",
  ENGINE_MISSING: "The transcription engine isn't complete on this computer: check Transcription in Settings, then try again.",
  ENGINE_TIMEOUT: "The transcription engine didn't answer in time: try again. The audio is safe.",
  ENGINE_FAILED: "The transcription engine stopped with an error. Try again; if it happens again, check Transcription in Settings.",

  // The recorder.
  RECORDER_OFF: "The recorder is off: turn it on in Settings, then try again. Nothing was started.",

  // Why a recording failed, and how the recovery of its audio ended (capture_outcome.py).
  RECORDING_NOT_ALLOWED: "MyNotes wasn't allowed to use the microphone: allow it in the computer's Privacy settings.",
  RECORDING_MICROPHONE_LOST: "The microphone came off or stopped working: reconnect it, then test it from Settings.",
  RECORDING_NO_SOUND: "No sound came from the microphone: check that it's connected, then test it from Settings.",
  RECORDING_DISK_FULL: "The disk filled up while MyNotes was recording: free some space before the next lesson.",
  RECORDING_COMPUTER_SLEPT: "The computer went to sleep, or was turned off, while MyNotes was recording: keep it open and awake during a lesson.",
  RECORDING_STOPPED: "The recorder closed while it was recording.",
  RECORDING_FILE_THERE: "The recordings folder already has an audio of this lesson, and MyNotes doesn't replace it by itself.",
  RECORDING_NOT_SAVED: "The lesson was recorded, but MyNotes couldn't make an audio file of it.",
  RECORDING_UNEXPLAINED: "The recording stopped because of an error MyNotes doesn't recognise: test the microphone from Settings.",
  AUDIO_RECOVERED: "The audio is back: you find it in the Library.",
  AUDIO_RECOVERED_SOME: "Part of the audio is back, in the Library. The rest is still on this computer: try again.",
  AUDIO_NOT_RECOVERED: "The audio couldn't be recovered. It is still on this computer: you can try again.",
  AUDIO_NOTHING_THERE: "There is no other audio to recover.",
  AUDIO_RECORDING_NOW: "A recording is under way: recover the audio when it ends.",
  AUDIO_SEVERAL_THERE: "A lesson has more than one interrupted recording: open it and recover the audio from there.",
  AUDIO_STILL_AT_IT: "The recovery is still going: when it ends, the audio appears in the Library.",
  AUDIO_NO_ANSWER: "The recorder didn't answer: check in Settings that it is on, then try again.",

  // The agent that writes the notes (notes_outcome.py).
  quota_exhausted: "The AI assistant's usage limit is reached. Try again when it comes back.",
  sign_in_needed: "The AI assistant isn't connected to your account: sign in from Settings.",
  offline: "The AI assistant couldn't be reached: check your connection.",
  computer_slept: "The computer slept while the AI assistant was writing.",
  agent_unavailable: "The AI assistant isn't installed, or no longer offers the model you chose: check Settings.",
  agent_timeout: "The AI assistant didn't answer in time.",
  answer_endless: "The AI assistant kept writing without reaching the end, so it was stopped. Your other notes are safe. You can try again; if it happens again, another model is a better choice.",
  agent_error: "The AI assistant stopped with an error.",
  interrupted: "The work was interrupted.",
  no_answer: "The AI assistant had started writing, but never delivered the notes.",
  no_lesson_in_answer: "The AI assistant answered, but without a lesson to put in the Word.",
  lesson_incomplete: "The AI assistant wrote only a part of the lesson.",
  earlier_answer: "An answer for this lesson is ready already, written with other instructions or another model.",
  older_version: "This work was started by a much older version of MyNotes, and this one can't finish it. What was saved is kept.",
  files_changed: "The lesson's files changed after the writing, so the saved answer no longer matches them.",
  changed_meanwhile: "The lesson's files changed while the notes were being made.",
  text_elsewhere: "The text these notes were written from belongs to another lesson now, so the Word wasn't touched.",
  word_failed: "The notes are written, but the Word couldn't be made or updated.",
  course_word_missing: "The course Word isn't where it was. If you moved it, put it back, or choose the file in the course's settings.",
  course_word_unreadable: "The course Word doesn't open: the file is damaged, or locked by a password.",
  course_word_not_writable: "MyNotes can't write in the course Word. If it's open in Word, close it; otherwise check the folder's permissions.",
  disk_full: "The disk is full: free some space first.",
  already_running: "These notes are already being written in another window: wait for them to finish.",
  stopped: "The work stopped because of an unexpected error.",
};

/** Null for a code without words of its own: the screen says what did not work. */
export function refusalInEnglish(code: string | null, name: string | null = null, lesson: number | null = null): string | null {
  const words = code !== null && Object.hasOwn(refusalsInEnglish, code) ? refusalsInEnglish[code] : undefined;
  return typeof words === "function" ? words(name, lesson) : (words ?? null);
}
