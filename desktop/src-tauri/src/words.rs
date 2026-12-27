//! The few words that Rust itself shows (tray menu, notification), in the language of the window.

use std::sync::atomic::{AtomicBool, Ordering};

/// The window says its language as soon as it opens; until then these words are English.
static ITALIAN: AtomicBool = AtomicBool::new(false);

pub fn set_language(lang: &str) {
    ITALIAN.store(lang == "it", Ordering::Relaxed);
}

pub struct Words {
    pub open: &'static str,
    pub record: &'static str,
    pub stop: &'static str,
    pub quit: &'static str,
    pub recording: &'static str,
    pub waiting: &'static str,
    pub saving: &'static str,
    pub idle: &'static str,
    pub notes_ready: &'static str,
    pub notes_ready_body: &'static str,
    pub update_out: &'static str,
    pub update_out_body: &'static str,
}

const EN: Words = Words {
    open: "Open MyNotes",
    record: "Record a lesson…",
    stop: "Stop recording",
    quit: "Quit MyNotes",
    recording: "Recording",
    waiting: "Waiting for the microphone",
    saving: "Saving the recording…",
    idle: "Not recording",
    notes_ready: "Notes ready",
    notes_ready_body: "The course Word is up to date in MyNotes.",
    update_out: "A new MyNotes is out",
    update_out_body: "Open MyNotes to update it.",
};

const IT: Words = Words {
    open: "Apri MyNotes",
    record: "Registra una lezione…",
    stop: "Ferma la registrazione",
    quit: "Esci da MyNotes",
    recording: "In registrazione",
    waiting: "Aspetto il microfono",
    saving: "Salvataggio della registrazione…",
    idle: "Nessuna registrazione",
    notes_ready: "Appunti pronti",
    notes_ready_body: "Il Word del corso è aggiornato in MyNotes.",
    update_out: "È uscita una versione nuova di MyNotes",
    update_out_body: "Apri MyNotes per aggiornarlo.",
};

pub fn words() -> &'static Words {
    if ITALIAN.load(Ordering::Relaxed) {
        &IT
    } else {
        &EN
    }
}
