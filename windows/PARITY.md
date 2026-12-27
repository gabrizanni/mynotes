# Windows 11 x64 release acceptance

The student installs one MyNotes. The installer (`setup/MyNotes.iss`) puts the app of
[`desktop/`](../desktop/README.md) beside its engine and its recorder, and the Start menu opens that
app. Its interface is the one of the Mac.

Reference build is macOS v0.5.7. For each row record the tested commit,
Windows build and architecture, test run or manual evidence, and outcome.
A row is accepted only after every listed behavior has passed.

| macOS screen or flow | Shared command or state contract | Acceptance on Windows |
| --- | --- | --- |
| Setup and first launch | `init`, `doctor --json`, `preferences`, private workspace | Clean install as a standard user, complete onboarding in Italian and English, keep runtime and workspace separate, present useful remediation for missing tools or denied microphone. |
| Library and courses | `capture dashboard`, `transcription-queue lessons`, `course` | Create and edit courses and profiles, filter lessons, add a past lesson, mark cancelled and unrecorded lessons, hide or restore entries, inspect linked folders and materials. |
| Lesson detail | `transcription-queue lesson-edit` and library actions | Reassign, swap, merge or shift numbers with conflicts previewed, edit timezone, preserve recording identity, select independent audio and TXT inputs, import duplicates, move managed copies, and recover a cancelled or partially completed deletion. |
| Calendar | `capture import`, `subscribe`, `sync`, `source`, and `schedule.json` | Import a timetable, connect and disconnect a feed, set its import mode, render local dates and daylight-saving changes, edit one scheduled occurrence, and display synchronization failures. |
| Capture | Workspace request, response, runtime, session and audio sidecars | Start and stop manually, schedule with the window closed, prevent duplicate recordings, test microphone and playback, recover after restart or device loss, preserve a usable partial and label missed coverage honestly. |
| Activity | `transcription-queue status` and job actions | Enqueue one recording and a course batch, pause, resume, cancel, retry, recover and export. Verify duplicate inputs, pending course association, worker crash, and preservation of existing transcripts. |
| Offline transcription | ASR engine registry and normalized transcript format | Transcribe representative short and long lessons in Italian and English on CPU. Validate timestamps, speaker attribution, uncertainty indicators, TXT output, cache reuse and cancellation. Compare errors and elapsed time against the same audio on the Mac. |
| External chat | `chat --provider`, shared workspace rules, saved provider preferences | Use installed Codex, Antigravity and Claude Code on Windows. Verify account status, startup rules, model and reasoning selection, cancellation, and private cache paths. |
| Notes and Word | Existing preparation, notes, publication and undo commands | Build an editable Word with formulas, validate rendering, finish a retained attempt, preserve personal edits on the cumulative update, and verify preview, conflict, backup and undo behavior. |
| Distribution | Authenticode-signed x64 setup and SHA-256 | Install, upgrade and uninstall on two clean Windows 11 x64 systems. Defer upgrades during recording/export. Preserve notes and workspace, and remove the per-user scheduled task on uninstall. Test the public GitHub asset without signing into GitHub. |

Windows CI can cover builds, CLI and scripted fixtures. Require a Windows 11
desktop session for UI, and a physical Intel PC for microphone, standby and
Word checks. Record live provider acceptance separately from simulated CI.
Verify the signature and the SHA-256 of the exact downloaded executable before
recording an installation pass. Release only when all rows have passed on the
same candidate commit and both Windows and macOS CI checks are green.

## Candidate evidence

- The runtime baseline in [PR #19](https://github.com/gabrizanni/mynotes/pull/19)
  passed GitHub CI on macOS and Windows x64 before merging into `develop`.
- [PR #20](https://github.com/gabrizanni/mynotes/pull/20) holds the desktop,
  Capture, provider and installer work. The [first green installer run](https://github.com/gabrizanni/mynotes/actions/runs/45118709833)
  opened the installed WinUI desktop, created a course and checked navigation,
  rendered editable equations using LibreOffice, and exported a real transcript
  through the installed queue. It exercised the update lock and verified idle
  upgrade and uninstall with workspace data preserved. The hosted runner is
  Windows Server. Record interactive acceptance on Windows 11 separately.
- Sherpa identified two speakers and matched a reference excerpt locally with the
  upstream English fixture. Qualify the versions in the packaged Windows build
  and on the shared Italian and English comparison set before marking this row.
- The installed macOS 0.4 reference used Argmax/WhisperKit
  `large-v3-v20240930_626MB` to transcribe the 11.00 s public JFK fixture in
  2.04 s and the first 40.00 s of [Filippo Gioachin's LibriVox reading of
  Inferno, Primo Canto](https://librivox.org/la-divina-commedia-linferno-by-dante-alighieri/)
  in 4.55 s. These are individual engine calls on the development Mac.
  On the [Windows runner](https://github.com/gabrizanni/mynotes/actions/runs/45115994661),
  Whisper tiny transcribed those inputs in 1.50 s and 4.77 s and reported final
  timestamps of 10.50 s and 40.08 s. The Mac reported 11.00 s and 40.00 s.
  The runs used different hardware and models. Use the default Windows model
  and longer lesson fixtures for desktop acceptance.

## The first interface

The first candidates opened a WinUI interface. The WinUI sources and CI job have been retired.
The installer removes that interface and its Start menu link on upgrade. The first green installer
run above records the WinUI behavior.

The recorder, its scheduled task and the launcher `mynotes.exe` never depended on it: they are
installed, paused and removed as before. The app of today does the rest, except for this:

| Only in the first interface | Today |
| --- | --- |
| Voices of a course: on or off, and a sample of the teacher's voice | Off in new courses, as on the Mac and on Linux; saved choices stay. To change them: `mynotes course edit` |
| Import a timetable from a JSON file | Calendar link or lessons added by hand. From a terminal: `mynotes capture import` |
| Open the agent in a terminal | The assistant panel in the app. From a terminal: `mynotes chat` |
| Open a terminal to sign in to an agent | The app starts the sign-in of Codex and Claude Code. For Antigravity it says what to type in a terminal |

`mynotes` is `%LOCALAPPDATA%\Programs\MyNotes\runtime\mynotes.exe`; it is not on the `PATH`.

**WebView2.** The app draws its window with Microsoft Edge WebView2, a part of Windows 11. The
installer does not carry it. If it was removed, the app says so when it starts and links to
Microsoft's download; nothing else is needed after installing it.

**C++ runtime.** Windows 11 does not have the Microsoft Visual C++ runtime until some program brings it.
`setup/native_libraries.py` puts it beside the programs that need it, and stops the build when a program or a library of
the installer asks for something that neither the installer nor Windows has.

**The wizard.** `setup/wizard.py` draws its pictures from the logo, the fonts and the colors of the app, at build time.

## Interactive Windows acceptance

On a clean Windows 11 x64 desktop, without Visual Studio or its redistributable files, install the
package and leave "Open MyNotes" on. Then check by hand:

- a lesson is transcribed: the C++ runtime comes with the installer, and a new Windows does not have it;
- the installer is in the language of Windows and follows its light or dark mode, at the scale of the screen;
- the app opens, has the MyNotes icon, and the Start menu has one MyNotes that opens the same app;
- with the window closed its icon stays near the clock, "Quit MyNotes" ends it, and a notification
  arrives when notes are ready with the window in the background;
- with the window closed, a notification in the name of MyNotes says that a recording started and ended, without a
  sound and without taking the focus;
- with the app near the clock, a second run of the installer offers to close it, then goes on; so does uninstalling;
- notes started before quitting the app are finished, and an update started meanwhile waits.

Record the Windows build, installed package SHA-256, and app commit in the
acceptance record. Run the calendar and audio cases with MyNotes closed, and
test once with microphone permission denied and once after a sleep/resume
cycle. Listen to the recovered segment before judging audio readiness. Leave a
laptop alone past its sleep timeout while it records, plugged in and on battery:
`powercfg /requests` lists MyNotes during the recording and not after it, under
DISPLAY only on battery. Pull the cable once during the recording. Open the
cumulative Word in Microsoft Word and edit an equation, then repeat a lesson
update with a personal edit already in the document. Record live Codex, Agy,
and Claude Code outcomes separately.

For the published build, download `MyNotes-Setup-x64.exe` and its checksum in a
signed-out browser. Verify the downloaded files on a clean Windows computer
with `windows/setup/verify_release.ps1`, supplying the publisher certificate
thumbprint from the signing identity via a trusted channel. Install the
downloaded copy in the clean VM after the signature and SHA-256 pass.
