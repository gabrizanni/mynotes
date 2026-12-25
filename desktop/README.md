# The MyNotes app (`desktop/`)

A calm, button-driven window for MyNotes: record lectures, transcribe them on this computer and
grow one Word per course, without a terminal. Tauri 2 shell, React 19 + TypeScript
(strict) UI, plain CSS with design tokens. English and Italian.

> Status: this is the app of MyNotes 0.5.3. On the Mac it is the only one, delivered in the DMG that
> `scripts/build_dmg.py` makes with the whole engine inside. Inside the app the screens talk to the
> real `mynotes serve --stdio`; in a browser they run against the fixture mock. On Linux it comes
> as a `.deb` and an AppImage ([Linux](../docs/LINUX.md)). On Windows it comes with its engine in one installer (`windows/setup/MyNotes.iss`),
> not public yet: what is still to be tried on a real computer is in
> [`windows/PARITY.md`](../windows/PARITY.md).
>
> The app is called MyNotes and has the version of the engine (`package.json`; a test compares them).
> Two names keep `desktop` on purpose: the identifier `io.github.gabrizanni.mynotes.desktop`, to
> which settings and permissions belong, and the program `mynotes-desktop`, because `mynotes` is the
> command of the engine.

Product and UX spec: [`docs/UX-SPEC.md`](docs/UX-SPEC.md).

## Run it

Requirements: Node 22.12 or newer, Rust stable (for `src-tauri`), and the Tauri Linux system
libraries (`webkit2gtk-4.1`, `libsoup3`, GTK 3, `libayatana-appindicator3` for the tray) when
building the shell on Linux. The contract tests and the self-check also need `uv` and a checkout
that contains `mynotes serve` (this repository).

```sh
npm ci
npm run dev            # Vite on http://localhost:1420 with the mock backend (fixtures)
npm run typecheck      # tsc, strict + noUncheckedIndexedAccess, app and tooling
npm run lint           # typescript-eslint, no-explicit-any is an error
npm test               # Vitest + Testing Library (jsdom)
npm run test:contract  # the app's zod schemas against the real `mynotes serve` (see below)
npm run test:e2e       # Playwright, mocked end-to-end flows (headless Chromium)
npm run shots          # Playwright screenshots → tests/shots/<name>-<lang>-<theme>.png
(cd src-tauri && cargo fmt --check && cargo clippy --all-targets -- -D warnings && cargo test)
```

Useful URL parameters in the browser: `?lang=it`, `?theme=dark`, `?scenario=recording`
(fixture scenario), `?simulate=0` (freeze mock timers). The component gallery lives at
`/__gallery`.

### Which backend the app starts

The shell starts `mynotes serve --stdio` itself, with the `PATH` of your login shell (so agent
CLIs and `uv` are found when the app is launched from a dock or launcher). It looks, in order:

| Variable | Effect |
| --- | --- |
| `MYNOTES_DESKTOP_PYTHON` | this interpreter: `<python> -I -X utf8 -m mynotes serve --stdio` |
| `MYNOTES_DESKTOP_REPO` | a source checkout: `uv run --project <repo> mynotes serve --stdio` |
| (none) | the installed runtime: `~/.local/share/mynotes/app/current/venv/bin/python` on Linux, `~/Library/Application Support/MyNotes/…` on macOS; on Windows `runtime\python.exe` beside the folder of this app or in it, then the installed one, `%LOCALAPPDATA%\Programs\MyNotes\runtime\python.exe` (`windows/setup/MyNotes.iss`). `MYNOTES_HOME` overrides the macOS and Linux runtime home |

A variable that points nowhere is an error, never a silent fallback. The backend resolves its
workspace as the CLI does (`MYNOTES_WORKSPACE`, then the default). Without a runtime the supervisor
reports `failed` with code `NOT_INSTALLED` (`backend://status`, `src/rpc/native.ts`): the cue for
the onboarding to run setup (`src/rpc/setup.ts`). An installed MyNotes older than the one the app
carries gives `ENGINE_OUTDATED`: the window names both versions and offers the update.

`npm run tauri dev` opens the real window against `MYNOTES_DESKTOP_REPO=/path/to/checkout`.

### Headless self-check

`mynotes-desktop --self-check` (or `MYNOTES_DESKTOP_SELF_CHECK=1`) opens no window and loads no
webview: it locates Python, starts the supervisor, waits for `system.hello`, calls
`capture.dashboard`, shuts down and checks that no backend process is left, then prints one JSON
line and exits 0 or 1.

```sh
(cd src-tauri && cargo build)
MYNOTES_DESKTOP_REPO=/path/to/checkout MYNOTES_WORKSPACE=/tmp/ws src-tauri/target/debug/mynotes-desktop --self-check
```

### Contract tests

`npm run test:contract` starts the real server from `MYNOTES_SERVE_REPO` (default: this
repository) on a temporary workspace with a private `HOME` and no agent CLIs on `PATH`, builds a
course, a schedule, a recordings folder and one finished job through the API, then calls every
method of `src/rpc/schema.ts` that needs no agent, recorder or network through the app's own
`RpcClient` (Node stdio transport, `tests/contract/stdioTransport.ts`). Every method of the table
is classified once: called with the params the app sends, called in a sequence with checks on the
result (`JOB_METHODS`, and `LESSON_METHODS`: importing audio, editing, moving, removing and
restoring lessons through the screens' own code), `NOT_CALLED` with its reason, answered by the
shell, or `PENDING_METHODS` (modelled but not in SERVE.md yet; the suite fails the day the
server knows them). The `EXPECTED` table pins which answers the schemas accept; a `drift` entry
fails the suite once the schema is fixed, so the entry goes away with the fix.

The mock fixtures use the same wire shapes as the server (job records, watch snapshots, the
`{exitCode, data}` envelope, lesson rows named `lesson-<hex>` whose `date` is a timestamp). Features read the app's `Job` view, built from records and job
notifications in one place, `src/rpc/jobs.ts`. Job-lane methods the app waits on
(`capture.connect`, `.sync`, `.enable`, `.disable`, `notes.publish`) go through `runJob`
there: it starts the job and resolves with the `{exitCode, data}` of its `job.finished`, or
throws the command's error. The mock runs them as jobs too, and their answers live in
`tests/fixtures/rpc/<method>.result.json`.

`MYNOTES_CONTRACT_RECORD=1 npm run test:contract` writes every real answer, temporary paths
replaced by `/tmp/mynotes-contract`, to `tests/fixtures/rpc-real/`. They do not overwrite
`tests/fixtures/rpc/`: those fixtures carry the screens' scenarios (a lesson recording, a notes
run), which an empty fixture workspace cannot produce.

### Build the installers

The package for students on a Mac is made by `uv run python scripts/build_dmg.py`, from the root of
the repository: it puts the engine inside the app. The one for Windows is made on Windows by
`windows/setup/build_candidate.py`, which builds this app and puts it beside the engine; CI
(`.github/workflows/windows-candidate.yml`) installs, updates and uninstalls it. The bundles below
have the app alone, so they need a MyNotes that is already installed or `MYNOTES_DESKTOP_PAYLOAD`.

```sh
npm run tauri build -- --bundles deb        # or appimage; Linux
npm run tauri build -- --bundles dmg        # macOS (APPLE_SIGNING_IDENTITY=- for an ad-hoc signature)
```

Tauri's own Windows installers (`msi`, `nsis`) are left out on purpose: they have no engine, and
NSIS would install into `%LOCALAPPDATA%\MyNotes`, the folder of the student's work.

CI (`.github/workflows/desktop.yml`) builds these bundles unsigned, with SHA-256 files, and runs a
real-app smoke test on Linux (Xvfb, `webkit2gtk-driver`, `tauri-driver`, `tests/wdio/smoke.ts`).

### Desktop integration

- **Single instance.** A second launch focuses the window; `--action record-dialog` is
  forwarded to it as the `app://action` event (`src/rpc/native.ts`).
- **Closing the window.** On a Mac it only hides the window, with its page as it is: the Dock icon or a second
  launch shows it again, and only Quit (⌘Q) ends the app. A window in full screen is closed, and built again. On
  Windows and Linux closing it destroys the main webview. With a tray, MyNotes keeps
  running (recording state, notifications) and "Open MyNotes" or a second launch builds the
  window again from `tauri.conf.json`; an action asked for meanwhile waits up to 30 seconds for
  the new webview (`take_pending_action`). There, without a tray, closing the window quits the app, so the
  recording capsule can never keep an app alive that nothing can show or quit. Recordings run
  in the Capture service and continue either way.
- **Global shortcut.** `Alt+Shift+R` (`⌥⇧⌘R` on macOS) starts a recording on macOS, Windows and
  X11; pressed again, it stops it. A lesson that the timetable records is only shown, on Today:
  the recorder would not take it up again. Wayland gives apps no global shortcuts, and there the
  app names none (`record_shortcut`): bind the action in the compositor instead, for example on
  Hyprland `bind = SUPER SHIFT, R, exec, mynotes-desktop --action record-dialog`. The action, like
  "Record a lesson…" in the tray, starts a recording or shows the one under way, and never stops it.
- **Tray.** On by default on Linux and Windows (red dot and "Stop recording" while a lesson
  records), off on macOS where Capture owns the menu bar; `MYNOTES_DESKTOP_TRAY=1` or `0`
  overrides. Linux needs a StatusNotifierItem host (waybar's `tray` module on Hyprland).
- **Recording capsule.** A small always-on-top window (`capsule.html`) appears only while a
  lesson records or is saved.
- **Window size** is restored, never larger than the screen the window opens on; Wayland does
  not allow restoring the position. If the window stays blank on some Wayland GPUs, start with
  `WEBKIT_DISABLE_DMABUF_RENDERER=1`.
- A system notification says "Notes ready" when a notes job completes while the window is not
  focused.
- **Playback.** Recordings play through Tauri's asset protocol, whose scope starts empty.
  Before playing, the webview asks Rust (`audio_source`): the file must be an audio file
  inside a recording folder the backend reports (`paths.recording_dirs`, course recording
  folders, the Capture output folder and microphone tests, the library's managed folder), and
  only that file is added to the scope. The CSP adds the asset origin to `media-src` only.
  WebKitGTK's players open no such address (WebKit bug 146351): on Linux the page reads the file
  and plays its copy, so `tauri.linux.conf.json` allows `asset:` in `connect-src` and `blob:` in
  `media-src`. Recordings are AAC: the .deb recommends `gstreamer1.0-libav`, which plays them. It
  recommends LibreOffice too, which makes the Word: without it the first start downloads one. The AppImage
  sees no plugin of the computer, and a lesson with a recording left its window blank: it carries
  the plugins of the build machine (`bundleMediaFramework`), without an AAC decoder. Where the
  player does not know AAC the page asks the engine for a WAV (`library.playable`), and Rust adds
  only the folder of that copy.
- **Links and settings.** Install guides open in the browser through Rust (`open_external`:
  https only, on the guides' hosts). "Open settings" opens the microphone privacy pane on
  macOS and Windows and the first sound settings program found on Linux (GNOME Settings, KDE
  System Settings, then pavucontrol).
- **Links in a reply of the assistant.** The reply is not trusted. A file opens through the same
  check as every other file (`open_path`: a document or a recording, never something that
  runs); a web page through `open_web_link` (http and https only), with its host beside the link.
- **When the backend gives up.** After 5 stops in 2 minutes, or a protocol mismatch, the
  window shows why, the backend's last stderr lines, "Try again" and "Copy details" instead of
  pages whose every call fails. A window error that would leave the page blank shows a plain
  error screen with "Reload window"; inside the app every window error is also written to the
  app log.

## Architecture

```
desktop/
  src/
    design/        tokens.css (light + dark), fonts.css, base.css, theme.ts, cx.ts,
                   contrast.ts + contrastPairs.ts (WCAG check, see contrast.test.ts)
    components/    one folder per component: Name.tsx + Name.module.css + index.ts
    rpc/           schema.ts (zod, per method), client.ts, transports/{tauri,mock}.ts
    state/         store.ts, slices/<topic>.ts, routes.ts, hooks.tsx, sync.ts
    i18n/          en/<feature>.ts (source), it/<feature>.ts (typed against en)
    features/      one folder per screen: today/ (done), calendar/, courses/, library/,
                   activity/, lesson/, settings/, onboarding/, assistant/, capture/, gallery/
    app/           Shell (sidebar · page · assistant dock), Routes, shortcuts, the backend
                   failure screen, crashGuard.ts (no blank window); boot is src/main.tsx
  src-tauri/       Rust shell: backend/{protocol,methods,locate,supervisor}.rs, commands.rs,
                   events.rs, actions.rs, paths.rs, external.rs, tray.rs, capsule.rs,
                   installer.rs, selfcheck.rs
  tests/
    fixtures/rpc/  mock answers per RPC method, plus scenario patches
    unit/          shared test helpers (unit tests sit next to their code)
    e2e/           Playwright flows against the mock
    screenshots/   screenshot scenes (output goes to tests/shots/, git-ignored)
```

**Data flow.** `rpc/client.ts` checks every call's params and result with zod (unknown fields
pass through, unknown statuses never crash). The transport is Tauri inside the app
(`invoke("rpc_call")`, which Rust checks against an allowlist) and the fixture mock everywhere
else. `state/sync.ts` subscribes once (`watch.subscribe`) and then applies the server's
notifications (`capture.changed`, `job.progress`, …) to the store. Components read the store
with `useAppState(selector)` and act through `useActions()`.

**Rust.** `backend/protocol.rs` implements JSON-RPC 2.0 line framing (one message per line,
16 MiB cap, CRLF tolerated, UTF-8 split across reads, oversize lines skipped) and the
`system.hello` version check. `backend/methods.rs` is the protocol-1 method table with lanes,
tested against `mynotes serve --list-methods --json`. `backend/locate.rs` finds Python and the
login-shell `PATH`. `backend/supervisor.rs` runs the child in its own process group (Unix) or
Job Object (Windows), pings it every 15 s, restarts it with backoff from 0.5 s to 30 s, stops
after 5 crashes in 2 minutes with the last stderr lines, fails pending calls with
`BACKEND_RESTARTED`, and on exit closes stdin before signalling the group. Its loop runs on
the Tokio runtime handed to it at construction (Tauri's), so `start` and `restart` are safe
from any thread: the sync `backend_restart` command and the installer's thread call them. The
Windows job object kills the server's tree with the app but allows breakaway, which
`mynotes serve` asks for its jobs and queue runner only (docs/SERVE.md, "Jobs").
`events.rs` turns notifications into Tauri events, tray and capsule state, the folders
`open_path` and `audio_source` accept, and the notes-ready notification. `actions.rs` routes
tray items, second launches and the global shortcut to the main window and recreates it when
it was closed. `installer.rs` runs the setup of the payload (`start_setup.sh` on the Mac, `setup_runtime.py` with
the system Python on Linux) and streams its progress; `setup_run`
starts it on a blocking worker, never on the main thread. The webview gets no opener, shell
or filesystem permission; `open_path`/`reveal_path`/`audio_source` validate paths in Rust
first (`paths.rs`), `open_external`/`open_web_link`/`open_system_settings` check their target
(`external.rs`), and `capabilities/` grants each window only its commands.

**Proved where.** The Rust and TypeScript tests run on Linux in CI. On Windows CI installs the app,
starts it (`--self-check`, then its window) and checks that it reaches its engine and that an update
waits for it. A job outliving the app through the job objects, notifications and the settings URLs
are covered by tests of the flags and targets, not by a run on Windows.

## Add a screen

1. **Folder.** Build it in `src/features/<feature>/`; export the page from `index.tsx`. Keep a
   pure view-model in `model.ts` (like `features/today/model.ts`) and test it.
2. **Route.** If the screen needs a new URL, add a variant to `Route` in
   `src/state/routes.ts` (parse + format), then a case in `src/app/Routes.tsx`. The switch is
   exhaustive, so `tsc` lists what is missing.
3. **Strings.** Add them to `src/i18n/en/<feature>.ts`, then the same keys to
   `src/i18n/it/<feature>.ts`. A missing Italian key fails `npm run typecheck`. Parameterized
   strings are functions; plurals use `plural(lang, n, { one, other })`.
4. **Data.** Read with `useAppState`; if the screen needs a new backend call, add it to
   `methods` in `src/rpc/schema.ts`, write `tests/fixtures/rpc/<method>.json`, and put state
   and actions in the matching slice (`src/state/slices/<topic>.ts`). A new topic gets its own
   slice file, registered in `state/types.ts` and `state/app.ts`. A method that changes
   something also needs its line in `src/rpc/outcome.ts` (below); a test fails without it.
5. **States.** Scenario patches (`<method>@<scenario>.json`, JSON merge patch) drive the other
   states. Add scenes to `tests/screenshots/scenes.ts` and run `npm run shots`.

## Conventions

- **Lesson ids and dates** go through `src/rpc/lessons.ts`. A library row's `id` is the registry's
  (`library.editLesson`, import targets); transcription and notes take the lecture id
  `COURSE-LNN`. `date` carries an offset: read it with `backendDate`, which never throws, and
  compare days with `localDay`. Never slice or concatenate the string.
- **Outcomes.** A call that resolves is done. `src/rpc/outcome.ts` lists, for every method that
  changes something, the statuses that mean done; the client rejects any other status or exit
  code, so a screen says "done" after `await` and "it didn't work" in `catch`. The few screens
  that act on a refusal read it with `refusalOf(error)`.
- **Files** reach the engine by absolute path: use `PathDropZone` or `pickFiles`. A `File` from
  the page only has a name, which works in the browser mock and nowhere else.
- Components and tokens only: no raw colors, sizes or shadows outside `src/design/tokens.css`.
  Use `--space-*`, `--radius-*`, `--text-*`, `--shadow-e*`, `--duration-*`.
- Palette, roles and measured contrast: [`docs/DESIGN-TOKENS.md`](docs/DESIGN-TOKENS.md). A new
  color on a new surface gets a pair in `src/design/contrastPairs.ts`; `npm test` fails below
  WCAG AA.
- EB Garamond only at 24 px and up (page titles, hero), in ink; Figtree for all UI text. Times
  use Figtree tabular figures (`--text-time`, `.type-time`); JetBrains Mono is for diagnostics
  only.
- One lavender primary button per screen (`variant="primary"`). Buttons have radius 12; pills
  are for chips and the recording capsule only. No dark blocks: `Card variant="inverse"` is the
  light feature surface. Links use `--color-link`; "on" controls use `--color-control-strong`.
- Coral (`--color-accent-coral`) is ornament only: never text, never the only state cue.
- Status reaches the UI through `StatusChip` (icon + label) and its map in
  `components/StatusChip/statusMap.ts`; backend codes never appear in the UI.
- Progress is real or absent: `ProgressBar` only for measured bytes or items, `StageStepper`
  with elapsed time otherwise. No invented percentages, no level bars without a level feed.
- Every interactive element is a `<button>` or `<a>` with an accessible name; focus uses the
  global ring from `base.css`; motion respects `prefers-reduced-motion` through the tokens.
- TypeScript strict, `noUncheckedIndexedAccess`, no `any`; `try/catch` around RPC calls in
  actions; no `console.log`.
- Screenshots are named `<name>-<lang>-<theme>.png` (for example `today-recording-it-dark.png`).

## Public tree

`desktop/` is audited by `uv run python scripts/check_public_tree.py --desktop-source`: only the
listed source suffixes are allowed, fonts and icons are pinned by SHA-256, `node_modules`,
`target` and `dist` are skipped, and `package-lock.json` integrity hashes are stripped before
the private-word scan.

After changing a dependency, `uv run python scripts/build_desktop_notices.py` rewrites
`THIRD_PARTY.md`, the packages inside the app and their licenses.
