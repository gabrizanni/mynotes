"""The generator of desktop/THIRD_PARTY.md: which dependencies count, and what it says about them."""
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))

from build_desktop_notices import PLATFORMS, applies, by_license, declared_license, linked_names, npm_packages

LINUX, MACOS, WINDOWS = PLATFORMS


def test_target_tables_apply_per_platform():
    linux_only = 'cfg(any(target_os = "linux", target_os = "dragonfly"))'
    desktop = 'cfg(not(any(target_os = "android", target_os = "ios")))'
    assert [applies(linux_only, current) for current in PLATFORMS] == [True, False, False]
    assert [applies(desktop, current) for current in PLATFORMS] == [True, True, True]
    assert [applies('cfg(all(unix, not(target_vendor = "apple")))', current) for current in PLATFORMS] == [True, False, False]
    assert [applies("x86_64-pc-windows-msvc", current) for current in PLATFORMS] == [False, False, True]


def test_only_linked_dependencies_count():
    manifest = {"dependencies": {"serde": "1", "renamed": {"package": "real-name", "version": "1"}},
                "build-dependencies": {"cc": "1"}, "dev-dependencies": {"tempfile": "3"},
                "target": {"cfg(windows)": {"dependencies": {"windows-sys": "0.61"}}}}
    assert linked_names(manifest, LINUX) == {"serde", "real-name"}
    assert linked_names(manifest, WINDOWS) == {"serde", "real-name", "windows-sys"}


def test_npm_tooling_is_left_out_and_a_missing_license_is_not_guessed():
    packages = npm_packages({"packages": {
        "": {"name": "app"},
        "node_modules/@scope/shipped": {"version": "1.0.0", "license": "ISC"},
        "node_modules/a/node_modules/silent": {"version": "2.0.0"},
        "node_modules/tool": {"version": "3.0.0", "license": "MIT", "dev": True},
        "node_modules/types": {"version": "4.0.0", "license": "MIT", "devOptional": True},
    }})
    assert packages == [("@scope/shipped", "1.0.0", "ISC"), ("silent", "2.0.0", "To verify")]
    assert declared_license({"license-file": "COPYING"}) == "To verify (its license file: COPYING)"
    assert by_license(packages).splitlines() == ["- **ISC** (1): @scope/shipped\N{NO-BREAK SPACE}1.0.0",
                                                 "- **To verify** (1): silent\N{NO-BREAK SPACE}2.0.0"]
