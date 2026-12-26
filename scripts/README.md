# Scripts

- `check_public_tree.py` validates the explicit public release allowlist and scans for private references.
- `build_dmg.py` makes the Mac package on an Apple Silicon Mac with Swift, Node and Rust: it builds the release, `desktop/`, uv and Argmax, puts the whole release inside **MyNotes**, signs it ad-hoc and writes `dist/MyNotes-<version>-macOS-arm64.dmg` with its SHA-256. `--offline` uses the cache, `--reuse-release` a release ZIP just built. It publishes nothing.
- `start_setup.sh` is what the app runs at the first start and for an update: it checks uv and the free space, gets the private Python and starts `setup_runtime.py` with it. It prints one JSON object per line.
- `setup_runtime.py` installs the locked packages, the recorder, local transcription and LibreOffice, tries them and only then switches to the new version. Without `--provider` it is an update and keeps the saved choices. The student installs and signs in to the agent.
- `build_linux_payload.py` makes the same payload for Linux x86-64 ([Linux](../docs/LINUX.md)).
- `build_desktop_notices.py` lists the npm packages and Rust crates inside MyNotes, with their declared licenses, in `desktop/THIRD_PARTY.md`; run it after a dependency change (`--check` only compares the lock files).
- `third_party_sources.py` builds the source archive of the copyleft libraries inside the Windows installer: attach it to every release that has the `.exe`. `--up-to-0.5.5` makes again the one of the releases that had x264 and x265. The PyAV of the installer is compiled by `windows/setup/build_pyav.py` from what `windows/setup/pyav.json` pins, in the workflow `pyav-windows.yml`; to change version, change `uv.lock` and that file together.
- `build_release.py` checks the lockfile, builds wheel/sdist, validates public files and creates the versioned manual-install release ZIP.
- `install-mynotes.sh` installs a standalone release into versioned external directories and creates a guarded launcher; this advanced ZIP path requires Python and uv.
- `build_capture.py` compiles and signs the native recorder; `--native-only` builds the packaging machine's architecture.
- `test_capture_native.py` runs standalone native recorder/recovery and synthetic audio regressions.
- `capture_install_guard.py` protects updates and rollback with the same lease as recording/export; it stops and restarts only the recorder installed for its own Capture home.
- `validate_word_pipeline.py` verifies a synthetic Word pipeline separately from provider quality.
- `bench_backend.py` measures CLI cold starts, import time, the former polling cycle and the `mynotes serve` round trips on a synthetic workspace; `--compare` prints a before/after table. No provider, network, ASR or Word renderer is used.
- `cli_snapshot.py` records the exit code, stdout and stderr of deterministic commands on a synthetic workspace, so two checkouts can be compared with `diff -u`.
- `site_release.py <tag>` writes the version, links, sizes and SHA-256 of a GitHub release into the pages of `site/`; run it after every release. `--check` changes nothing and fails if they differ, `--url https://…` sets the public address, `--ready` also fails while that address is missing. It needs `gh` and publishes nothing.
- `build_base_template.py` extracts only Word design definitions from an operator-supplied reference into a content-free template; the reference is excluded from distribution.

Keep scripts generic: no personal paths, credentials, calendar tokens or course-processing content. Packaging downloads must be versioned and verified, and must not read tools from a personal legacy project. [What was tried](../docs/VALIDATION.md).
