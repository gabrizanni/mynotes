# Development principles

**In breve.** Dalla lezione esce sempre un Word. Il lavoro dell'utente non si
perde mai. Prima l'affidabilità, poi la velocità, poi le funzioni nuove. Una
sola scrittura per lezione, con gli abbonamenti già attivi. Un solo motore,
regole semplici, pulsanti che funzionano, prove su dati realistici.

These principles guide every change. When two of them conflict, the one higher
in the list wins. A change that breaks one needs an explicit decision by the
maintainer, written in the pull request.

1. **A Word file always comes out.** An imperfect document today is worth more
   than a perfect one that never arrives. A local check may stop delivery only
   when there is no usable text, when the DOCX cannot be opened, or when
   delivering would damage existing work. Everything else is repaired locally or
   delivered with a short list of points to review. The result is always DOCX;
   Markdown is never a substitute.
2. **The user's work is never lost.** Recordings, transcripts, personal edits
   and responses already generated are preserved. Every change to a course
   document has a backup and an undo.
3. **Faithful to the lesson.** Nothing is invented. Uncertain or unsupported
   content is marked, not presented as fact. Notes stop where the teacher
   stopped, the next lesson resumes there, and a shared deck is not repeated.
4. **Reliability, then speed, then features.** The target is one lesson in about
   eight minutes at medium effort. Success is measured on real runs that deliver
   a document, not only on passing tests.
5. **One generation per lesson.** A saved response is recovered before anything
   is generated again. No automatic paid repeats, no metered API: only the
   subscriptions the user already has.
6. **Private and local first.** Audio is transcribed on the computer. Study data
   stays out of this public repository, its tests and its logs.
7. **Simple before clever.** Remove a rule before adding one. A new check needs a
   failure that really happened, and starts as a warning.
8. **One engine, thin interfaces.** Rules live in the Python engine. Interfaces
   call it and never copy its logic. Their tests use the data shapes the real
   engine returns.
9. **Every visible control works.** An unfinished function is not shown. An error
   says what happened, what is safe and what to do next, in plain language.
10. **Proven before done.** Run the change, use realistic data, get an independent
    review, and state what was not tested.
